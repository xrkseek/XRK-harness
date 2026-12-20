import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createMemorySessionStore } from "@xrkseek/core-session";
import { createReplayAdapter } from "@xrkseek/llm-replay";
import { createMinimalComposition } from "@xrkseek/preset-minimal";
import { createFaceRuntime } from "../src/runtime.js";
import { dispatchFaceMethod } from "../src/dispatch.js";
import type { FaceDrain } from "../src/context.js";
import { flushPersistWorkspaceDoc } from "../src/workspace-store.js";

function drain(): FaceDrain {
  return {
    wake() {},
    async cancel() {},
    isActive() {
      return false;
    },
  };
}

describe("Face workspace U2", () => {
  it(
    "describe · listProduct · previewInject",
    async () => {
      const root = await mkdtemp(path.join(tmpdir(), "xrk-face-ws-"));
      await mkdir(path.join(root, ".agents"), { recursive: true });
      await writeFile(
        path.join(root, ".agents", "AGENTS.md"),
        "# Product workspace",
        "utf8",
      );

      const store = createMemorySessionStore();
      const runtime = createFaceRuntime({
        store,
        workspaceRoot: root,
        productDir: path.join(root, ".xrk"),
        drain: drain(),
        resolveAgent: async (sessionId) =>
          createMinimalComposition({
            workspaceRoot: root,
            sessionStore: store,
            sessionId,
            assemble: true,
            llm: createReplayAdapter([{ content: "x" }]),
            workspaceInject: false,
          }).createAgent(),
      });

      const desc = await dispatchFaceMethod(runtime, "workspace.describe", "d1", {});
      expect(desc.result.ok).toBe(true);
      if (desc.result.ok) {
        const v = desc.result.value as {
          root: string;
          productDir: string;
          productExists: boolean;
          agentsExists: boolean;
        };
        expect(v.root).toBe(path.resolve(root));
        expect(v.productDir.replace(/\\/g, "/")).toContain("/.xrk");
        // Face boot seeds 向阳空间 under productDir, which creates that tree.
        expect(typeof v.productExists).toBe("boolean");
        expect(v.agentsExists).toBe(true);
      }

      const preview = await dispatchFaceMethod(
        runtime,
        "workspace.previewInject",
        "p1",
        { includeText: true },
      );
      expect(preview.result.ok).toBe(true);
      if (preview.result.ok) {
        const v = preview.result.value as {
          blockCount: number;
          totalChars: number;
          blocks: { heading: string; preview?: string }[];
        };
        expect(v.blockCount).toBeGreaterThan(0);
        expect(v.blocks[0]?.preview).toContain("Workspace root");
      }
    },
    20_000,
  );

  it("workspace.list returns DSH registry shape (not product tree)", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-face-ws-list-"));
    const store = createMemorySessionStore();
    store.create("sess_a");
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: root,
      productDir: path.join(root, ".xrk"),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });

    const listed = await dispatchFaceMethod(runtime, "workspace.list", "wl1", {});
    expect(listed.result.ok).toBe(true);
    if (!listed.result.ok) return;
    const v = listed.result.value as {
      items: {
        workspaceId: string;
        path: string;
        title: string;
        sessionIds: string[];
      }[];
      archivedSessionIds: string[];
    };
    expect(v.archivedSessionIds).toEqual([]);
    // ws_default = 向阳空间 under productDir; launch workspaceRoot is a second row.
    expect(v.items.length).toBeGreaterThanOrEqual(1);
    const xy = v.items.find((w) => w.workspaceId === "ws_default");
    expect(xy?.title).toBe("Xiangyang");
    expect(xy?.path.replace(/\\/g, "/")).toContain("/xiangyang-workspace");
    expect(xy?.sessionIds).toEqual([]);
    expect(
      v.items.some((w) => path.resolve(w.path) === path.resolve(root)),
    ).toBe(true);
    expect(v).not.toHaveProperty("entries");
    expect(v).not.toHaveProperty("exists");
  });

  it("does not register packaged resources/host as a coding workspace", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-face-ws-pkg-"));
    const hostCwd = path.join(root, "resources", "host");
    await mkdir(hostCwd, { recursive: true });
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: hostCwd,
      productDir: path.join(root, ".xrk"),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });

    const listed = await dispatchFaceMethod(runtime, "workspace.list", "wl-pkg", {});
    expect(listed.result.ok).toBe(true);
    if (!listed.result.ok) return;
    const v = listed.result.value as {
      items: { workspaceId: string; path: string; title: string }[];
    };
    expect(v.items.some((w) => w.workspaceId === "ws_default")).toBe(true);
    expect(
      v.items.some(
        (w) => path.resolve(w.path) === path.resolve(hostCwd) || w.title === "host",
      ),
    ).toBe(false);
  });

  it("workspace.create rejects paths that are not fully qualified", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-face-ws-fq-"));
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: root,
      productDir: path.join(root, ".xrk"),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });

    const relative = await dispatchFaceMethod(runtime, "workspace.create", "bad1", {
      path: "relative-only",
    });
    expect(relative.result.ok).toBe(false);
    if (!relative.result.ok) {
      expect(relative.result.error.code).toBe("bad-request");
      expect(relative.result.error.message).toMatch(/not fully qualified/);
    }

    const bareDrive = await dispatchFaceMethod(runtime, "workspace.create", "bad2", {
      path: "C:",
    });
    expect(bareDrive.result.ok).toBe(false);
  });

  it("workspace.create · rename · archiveSession + session cwd attach", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-face-ws-reg-"));
    const other = await mkdtemp(path.join(tmpdir(), "xrk-face-ws-other-"));
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: root,
      productDir: path.join(root, ".xrk"),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });

    const created = await dispatchFaceMethod(runtime, "workspace.create", "wc1", {
      path: other,
    });
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    const ws = (
      created.result.value as {
        workspace: { workspaceId: string; path: string; title: string };
        created: boolean;
      }
    ).workspace;
    expect(created.result.value).toMatchObject({ created: true });
    expect(ws.path).toBe(path.resolve(other));

    const renamed = await dispatchFaceMethod(runtime, "workspace.rename", "wr1", {
      workspaceId: ws.workspaceId,
      title: "Other Box",
    });
    expect(renamed.result.ok).toBe(true);

    const sess = await dispatchFaceMethod(runtime, "session.create", "sc1", {
      workspaceId: ws.workspaceId,
    });
    expect(sess.result.ok).toBe(true);
    if (!sess.result.ok) return;
    const sessionId = (sess.result.value as { sessionId: string }).sessionId;
    expect(runtime.sessionCwds.get(sessionId)).toBe(path.resolve(other));

    const listed = await dispatchFaceMethod(runtime, "session.list", "sl1", {});
    expect(listed.result.ok).toBe(true);
    if (listed.result.ok) {
      const item = (
        listed.result.value as {
          items: {
            sessionId: string;
            cwd: string;
            workspaceId?: string;
            workspaceTitle?: string;
          }[];
        }
      ).items.find((i) => i.sessionId === sessionId);
      expect(item?.cwd).toBe(path.resolve(other));
      expect(item?.workspaceId).toBe(ws.workspaceId);
      expect(item?.workspaceTitle).toBe("Other Box");
    }

    const preview = await dispatchFaceMethod(
      runtime,
      "workspace.previewInject",
      "pi1",
      { sessionId, includeText: true },
    );
    expect(preview.result.ok).toBe(true);
    if (preview.result.ok) {
      const blocks = (
        preview.result.value as { blocks: { preview?: string }[] }
      ).blocks;
      expect(blocks[0]?.preview).toContain(path.resolve(other));
      expect(blocks[0]?.preview).toContain("Other Box");
    }

    const archived = await dispatchFaceMethod(
      runtime,
      "workspace.archiveSession",
      "wa1",
      { sessionId },
    );
    expect(archived.result.ok).toBe(true);
    if (archived.result.ok) {
      expect(
        (archived.result.value as { archivedSessionIds: string[] })
          .archivedSessionIds,
      ).toContain(sessionId);
    }

    // Archive keeps membership: unarchive restores the workspace slot.
    const listedAfterArchive = await dispatchFaceMethod(
      runtime,
      "workspace.list",
      "wl-arch",
      {},
    );
    expect(listedAfterArchive.result.ok).toBe(true);
    if (listedAfterArchive.result.ok) {
      const items = (
        listedAfterArchive.result.value as {
          items: { sessionIds: string[] }[];
          archivedSessionIds: string[];
        }
      );
      expect(items.archivedSessionIds).toContain(sessionId);
      expect(items.items.some((w) => w.sessionIds.includes(sessionId))).toBe(
        false,
      );
    }

    const unarchived = await dispatchFaceMethod(
      runtime,
      "workspace.unarchiveSession",
      "wu1",
      { sessionId },
    );
    expect(unarchived.result.ok).toBe(true);
    if (unarchived.result.ok) {
      expect(
        (unarchived.result.value as { archivedSessionIds: string[] })
          .archivedSessionIds,
      ).not.toContain(sessionId);
    }

    const listedAfterUnarchive = await dispatchFaceMethod(
      runtime,
      "workspace.list",
      "wl-unar",
      {},
    );
    expect(listedAfterUnarchive.result.ok).toBe(true);
    if (listedAfterUnarchive.result.ok) {
      const items = (
        listedAfterUnarchive.result.value as {
          items: { sessionIds: string[]; workspaceId: string }[];
        }
      );
      expect(
        items.items.some(
          (w) =>
            w.workspaceId === ws.workspaceId &&
            w.sessionIds.includes(sessionId),
        ),
      ).toBe(true);
    }
  });

  it("workspace.delete · insertBefore · insertSessionBefore", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-face-ws-ord-"));
    const other = await mkdtemp(path.join(tmpdir(), "xrk-face-ws-ord2-"));
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: root,
      productDir: path.join(root, ".xrk"),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });

    const created = await dispatchFaceMethod(runtime, "workspace.create", "c", {
      path: other,
    });
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    const extraId = (
      created.result.value as { workspace: { workspaceId: string } }
    ).workspace.workspaceId;

    const a = await dispatchFaceMethod(runtime, "session.create", "s1", {});
    const b = await dispatchFaceMethod(runtime, "session.create", "s2", {
      workspaceId: extraId,
    });
    expect(a.result.ok && b.result.ok).toBe(true);
    if (!a.result.ok || !b.result.ok) return;
    const sidA = (a.result.value as { sessionId: string }).sessionId;
    const sidB = (b.result.value as { sessionId: string }).sessionId;

    const moved = await dispatchFaceMethod(
      runtime,
      "workspace.insertSessionBefore",
      "is",
      { sessionId: sidB, beforeSessionId: sidA },
    );
    expect(moved.result.ok).toBe(true);

    const reordered = await dispatchFaceMethod(
      runtime,
      "workspace.insertBefore",
      "ib",
      { workspaceId: extraId, beforeId: "ws_default" },
    );
    expect(reordered.result.ok).toBe(true);
    if (reordered.result.ok) {
      const workspaceIds = (
        reordered.result.value as { workspaceIds: string[] }
      ).workspaceIds;
      expect(workspaceIds[0]).toBe(extraId);
    }

    const deleted = await dispatchFaceMethod(runtime, "workspace.delete", "d", {
      workspaceId: extraId,
    });
    expect(deleted.result.ok).toBe(true);
    if (deleted.result.ok) {
      // sidB was moved onto ws_default by insertSessionBefore — nothing to park.
      expect(deleted.result.value).toEqual({ deleted: true });
    }

    const listed = await dispatchFaceMethod(runtime, "workspace.list", "l", {});
    expect(listed.result.ok).toBe(true);
    if (listed.result.ok) {
      const items = (
        listed.result.value as { items: { workspaceId: string }[] }
      ).items;
      // extra (other) gone; 向阳空间 + launch workspaceRoot remain.
      expect(items.some((w) => w.workspaceId === "ws_default")).toBe(true);
      expect(items.some((w) => w.workspaceId === extraId)).toBe(false);
    }

    // 向阳空间 (`ws_default`) is reserved — cannot delete.
    const deleteDefault = await dispatchFaceMethod(
      runtime,
      "workspace.delete",
      "d2",
      { workspaceId: "ws_default" },
    );
    expect(deleteDefault.result.ok).toBe(false);

    const afterDefault = await dispatchFaceMethod(runtime, "workspace.list", "l2", {});
    expect(afterDefault.result.ok).toBe(true);
    if (afterDefault.result.ok) {
      const items = (
        afterDefault.result.value as { items: { workspaceId: string }[] }
      ).items;
      expect(items.some((w) => w.workspaceId === "ws_default")).toBe(true);
    }
  });

  it("workspace.create persists to workspaces.json and reloads", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-face-ws-persist-"));
    const other = await mkdtemp(path.join(tmpdir(), "xrk-face-ws-persist-o-"));
    const store = createMemorySessionStore();
    const first = createFaceRuntime({
      store,
      workspaceRoot: root,
      productDir: path.join(root, ".xrk"),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const created = await dispatchFaceMethod(first, "workspace.create", "p1", {
      path: other,
    });
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    const title = (
      created.result.value as { workspace: { title: string; workspaceId: string } }
    ).workspace.title;
    await dispatchFaceMethod(first, "workspace.rename", "p2", {
      workspaceId: (
        created.result.value as { workspace: { workspaceId: string } }
      ).workspace.workspaceId,
      title: "Kept Workspace",
    });

    const { readFile } = await import("node:fs/promises");
    const raw = await readFile(path.join(root, ".xrk", "workspaces.json"), "utf8");
    expect(raw).toContain("Kept Workspace");

    const second = createFaceRuntime({
      store: createMemorySessionStore(),
      workspaceRoot: root,
      productDir: path.join(root, ".xrk"),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const listed = await dispatchFaceMethod(second, "workspace.list", "p3", {});
    expect(listed.result.ok).toBe(true);
    if (!listed.result.ok) return;
    const items = (
      listed.result.value as { items: { title: string; path: string }[] }
    ).items;
    expect(items.some((w) => w.title === "Kept Workspace")).toBe(true);
    expect(items.some((w) => w.path === path.resolve(other))).toBe(true);
    expect(title).toBe(path.basename(other));
  });

  it("persists session↔workspace membership so cwd survives Face rebuild (DSH header.cwd analogue)", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-face-cwd-"));
    const other = path.join(root, "agt-project");
    await mkdir(other, { recursive: true });
    const productDir = path.join(root, ".xrk");

    const store = createMemorySessionStore();
    const first = createFaceRuntime({
      store,
      workspaceRoot: root,
      productDir,
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const created = await dispatchFaceMethod(first, "workspace.create", "c1", {
      path: other,
    });
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    const workspaceId = (
      created.result.value as { workspace: { workspaceId: string } }
    ).workspace.workspaceId;
    const sess = await dispatchFaceMethod(first, "session.create", "c2", {
      workspaceId,
    });
    expect(sess.result.ok).toBe(true);
    if (!sess.result.ok) return;
    const sessionId = (sess.result.value as { sessionId: string }).sessionId;
    // session.create fire-and-forgets a debounced persist — flush before rebuild.
    await flushPersistWorkspaceDoc();

    // Simulate Host restart: new FaceRuntime, same store + productDir.
    first.sessionCwds.clear();
    const second = createFaceRuntime({
      store,
      workspaceRoot: root,
      productDir,
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    expect(second.sessionCwds.get(sessionId)).toBe(path.resolve(other));
    const listed = await dispatchFaceMethod(second, "session.list", "c3", {});
    expect(listed.result.ok).toBe(true);
    if (!listed.result.ok) return;
    const item = (
      listed.result.value as { items: { sessionId: string; cwd: string }[] }
    ).items.find((i) => i.sessionId === sessionId);
    expect(item?.cwd).toBe(path.resolve(other));
  });

  it("persists archivedSessionIds across Face rebuild", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-face-archive-"));
    const productDir = path.join(root, ".xrk");
    const store = createMemorySessionStore();
    const first = createFaceRuntime({
      store,
      workspaceRoot: root,
      productDir,
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const sess = await dispatchFaceMethod(first, "session.create", "a1", {});
    expect(sess.result.ok).toBe(true);
    if (!sess.result.ok) return;
    const sessionId = (sess.result.value as { sessionId: string }).sessionId;

    const archived = await dispatchFaceMethod(
      first,
      "workspace.archiveSession",
      "a2",
      { sessionId },
    );
    expect(archived.result.ok).toBe(true);

    const second = createFaceRuntime({
      store,
      workspaceRoot: root,
      productDir,
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const listed = await dispatchFaceMethod(second, "workspace.list", "a3", {});
    expect(listed.result.ok).toBe(true);
    if (!listed.result.ok) return;
    const v = listed.result.value as { archivedSessionIds: string[] };
    expect(v.archivedSessionIds).toEqual([sessionId]);
  });

  it("persists pinnedSessionIds across Face rebuild", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-face-pin-"));
    const productDir = path.join(root, ".xrk");
    const store = createMemorySessionStore();
    const first = createFaceRuntime({
      store,
      workspaceRoot: root,
      productDir,
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const sess = await dispatchFaceMethod(first, "session.create", "p1", {});
    expect(sess.result.ok).toBe(true);
    if (!sess.result.ok) return;
    const sessionId = (sess.result.value as { sessionId: string }).sessionId;

    const pinned = await dispatchFaceMethod(
      first,
      "workspace.pinSession",
      "p2",
      { sessionId },
    );
    expect(pinned.result.ok).toBe(true);
    if (!pinned.result.ok) return;
    expect(
      (pinned.result.value as { pinnedSessionIds: string[] }).pinnedSessionIds,
    ).toEqual([sessionId]);

    // Pin drops archive membership when both would otherwise collide.
    const archived = await dispatchFaceMethod(
      first,
      "workspace.archiveSession",
      "p3",
      { sessionId },
    );
    expect(archived.result.ok).toBe(true);
    if (!archived.result.ok) return;
    const afterArchive = archived.result.value as {
      archivedSessionIds: string[];
      pinnedSessionIds: string[];
    };
    expect(afterArchive.archivedSessionIds).toEqual([sessionId]);
    expect(afterArchive.pinnedSessionIds).toEqual([]);

    const repinned = await dispatchFaceMethod(
      first,
      "workspace.pinSession",
      "p4",
      { sessionId },
    );
    expect(repinned.result.ok).toBe(true);
    if (!repinned.result.ok) return;
    const afterPin = repinned.result.value as {
      archivedSessionIds: string[];
      pinnedSessionIds: string[];
    };
    expect(afterPin.archivedSessionIds).toEqual([]);
    expect(afterPin.pinnedSessionIds).toEqual([sessionId]);

    const second = createFaceRuntime({
      store,
      workspaceRoot: root,
      productDir,
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const listed = await dispatchFaceMethod(second, "workspace.list", "p5", {});
    expect(listed.result.ok).toBe(true);
    if (!listed.result.ok) return;
    const v = listed.result.value as {
      archivedSessionIds: string[];
      pinnedSessionIds: string[];
    };
    expect(v.archivedSessionIds).toEqual([]);
    expect(v.pinnedSessionIds).toEqual([sessionId]);
  });

  it("persists pinnedWorkspaceIds across Face rebuild", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-face-wspin-"));
    const productDir = path.join(root, ".xrk");
    const store = createMemorySessionStore();
    const first = createFaceRuntime({
      store,
      workspaceRoot: root,
      productDir,
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const created = await dispatchFaceMethod(first, "workspace.create", "w1", {
      path: root,
    });
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    // Default workspace already owns root; create returns it or a sibling.
    const listed0 = await dispatchFaceMethod(first, "workspace.list", "w2", {});
    expect(listed0.result.ok).toBe(true);
    if (!listed0.result.ok) return;
    const items0 = (listed0.result.value as { items: { workspaceId: string }[] }).items;
    const target =
      items0.find((w) => w.workspaceId !== "ws_default")?.workspaceId ??
      items0[0]?.workspaceId;
    expect(target).toBeTruthy();
    if (!target) return;

    const pinned = await dispatchFaceMethod(first, "workspace.pinWorkspace", "w3", {
      workspaceId: target,
    });
    expect(pinned.result.ok).toBe(true);
    if (!pinned.result.ok) return;
    expect(
      (pinned.result.value as { pinnedWorkspaceIds: string[] }).pinnedWorkspaceIds,
    ).toEqual([target]);
    expect(
      (pinned.result.value as { workspaceIds: string[] }).workspaceIds[0],
    ).toBe(target);

    const second = createFaceRuntime({
      store,
      workspaceRoot: root,
      productDir,
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const listed = await dispatchFaceMethod(second, "workspace.list", "w4", {});
    expect(listed.result.ok).toBe(true);
    if (!listed.result.ok) return;
    const v = listed.result.value as {
      pinnedWorkspaceIds: string[];
      items: { workspaceId: string }[];
    };
    expect(v.pinnedWorkspaceIds).toEqual([target]);
    expect(v.items[0]?.workspaceId).toBe(target);
  });

  it("session.delete requires archive then wipes the durable log", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-face-del-"));
    const store = createMemorySessionStore();
    const hostFrames: { type: string }[] = [];
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: root,
      productDir: path.join(root, ".xrk"),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    runtime.bus.subscribeHost((_rpcId, frame) => {
      hostFrames.push({ type: frame.type });
    });

    const sess = await dispatchFaceMethod(runtime, "session.create", "d1", {});
    expect(sess.result.ok).toBe(true);
    if (!sess.result.ok) return;
    const sessionId = (sess.result.value as { sessionId: string }).sessionId;

    const liveDelete = await dispatchFaceMethod(runtime, "session.delete", "d2", {
      sessionId,
    });
    expect(liveDelete.result.ok).toBe(false);
    if (!liveDelete.result.ok) {
      expect(
        { code: liveDelete.result.error.code, message: liveDelete.result.error.message },
        "live delete rejection",
      ).toEqual({
        code: "session-not-archived",
        message: "only archived sessions can be deleted",
      });
    }
    expect(store.has(sessionId)).toBe(true);

    const archived = await dispatchFaceMethod(
      runtime,
      "workspace.archiveSession",
      "d3",
      { sessionId },
    );
    expect(archived.result.ok).toBe(true);

    const deleted = await dispatchFaceMethod(runtime, "session.delete", "d4", {
      sessionId,
    });
    expect(deleted.result.ok).toBe(true);
    expect(store.has(sessionId)).toBe(false);
    expect(runtime.workspaces.isArchived(sessionId)).toBe(false);
    expect(hostFrames.some((f) => f.type === "host/session-removed")).toBe(true);
    expect(
      hostFrames.some((f) => f.type === "host/archived-sessions-changed"),
    ).toBe(true);
  });

  it("workspace.delete archives released sessions for Settings purge", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-face-ws-del-arch-"));
    const other = await mkdtemp(path.join(tmpdir(), "xrk-face-ws-del-arch2-"));
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: root,
      productDir: path.join(root, ".xrk"),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });

    const created = await dispatchFaceMethod(runtime, "workspace.create", "c", {
      path: other,
    });
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    const extraId = (
      created.result.value as { workspace: { workspaceId: string } }
    ).workspace.workspaceId;

    const sess = await dispatchFaceMethod(runtime, "session.create", "s", {
      workspaceId: extraId,
    });
    expect(sess.result.ok).toBe(true);
    if (!sess.result.ok) return;
    const sessionId = (sess.result.value as { sessionId: string }).sessionId;

    const deleted = await dispatchFaceMethod(runtime, "workspace.delete", "d", {
      workspaceId: extraId,
    });
    expect(deleted.result.ok).toBe(true);
    if (!deleted.result.ok) return;
    expect(deleted.result.value).toEqual({
      deleted: true,
      archivedSessionIds: [sessionId],
    });
    expect(runtime.workspaces.isArchived(sessionId)).toBe(true);
    expect(store.has(sessionId)).toBe(true);
  });

  it("session.delete clears registry-only archive ghosts", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-face-del-ghost-"));
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: root,
      productDir: path.join(root, ".xrk"),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });

    const ghostId = "sess_ghost_archive_only";
    runtime.workspaces.archiveSession(ghostId);
    expect(runtime.workspaces.isArchived(ghostId)).toBe(true);
    expect(store.has(ghostId)).toBe(false);

    const deleted = await dispatchFaceMethod(runtime, "session.delete", "g1", {
      sessionId: ghostId,
    });
    expect(deleted.result.ok).toBe(true);
    expect(runtime.workspaces.isArchived(ghostId)).toBe(false);
  });

  it("workspace.archiveSession forgets wait-yield docks before deferred cancel", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-face-arch-wait-"));
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: root,
      productDir: path.join(root, ".xrk"),
      drain: drain(),
      resolveAgent: async () =>
        ({
          admit: () => {
            throw new Error("unused");
          },
          pendingAdmits: () => [],
          continueTurn: async () => ({}) as never,
          run: async () => ({}) as never,
          isBusy: () => false,
          abort() {},
          setApprovalHandler() {},
        }) as never,
    });

    const sess = await dispatchFaceMethod(runtime, "session.create", "aw1", {});
    expect(sess.result.ok).toBe(true);
    if (!sess.result.ok) return;
    const sessionId = (sess.result.value as { sessionId: string }).sessionId;
    const att = runtime.waitYield.attach(sessionId, {
      kind: "wait_agent",
      label: "child",
    });
    expect(runtime.waitYield.snapshotLive()).toHaveLength(1);

    const archived = await dispatchFaceMethod(
      runtime,
      "workspace.archiveSession",
      "aw2",
      { sessionId },
    );
    expect(archived.result.ok).toBe(true);
    expect(att.signal.aborted).toBe(true);
    expect(runtime.waitYield.snapshotLive()).toEqual([]);
    expect(runtime.waitYield.isAttached(sessionId)).toBe(false);
  });

  it("workspace.archiveSession cancels the session turn", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-face-arch-stop-"));
    const store = createMemorySessionStore();
    let aborted = 0;
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: root,
      productDir: path.join(root, ".xrk"),
      drain: drain(),
      resolveAgent: async () =>
        ({
          admit: () => {
            throw new Error("unused");
          },
          pendingAdmits: () => [],
          continueTurn: async () => ({}) as never,
          run: async () => ({}) as never,
          isBusy: () => true,
          abort() {
            aborted += 1;
          },
          setApprovalHandler() {},
        }) as never,
    });

    const sess = await dispatchFaceMethod(runtime, "session.create", "as1", {});
    expect(sess.result.ok).toBe(true);
    if (!sess.result.ok) return;
    const sessionId = (sess.result.value as { sessionId: string }).sessionId;

    const archived = await dispatchFaceMethod(
      runtime,
      "workspace.archiveSession",
      "as2",
      { sessionId },
    );
    expect(archived.result.ok).toBe(true);
    expect(runtime.workspaces.isArchived(sessionId)).toBe(true);
    expect(store.has(sessionId)).toBe(true);
    // Idle archive defers sessionCancel onto setImmediate — wait for abort.
    const deadline = Date.now() + 2000;
    while (aborted === 0 && Date.now() < deadline) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    expect(aborted).toBeGreaterThan(0);
  });

  it("workspace.archiveSession refuses while a turn is active without force", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-face-arch-refuse-"));
    const store = createMemorySessionStore();
    let aborted = 0;
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: root,
      productDir: path.join(root, ".xrk"),
      drain: {
        wake() {},
        async cancel() {},
        isActive() {
          return true;
        },
      },
      resolveAgent: async () =>
        ({
          admit: () => {
            throw new Error("unused");
          },
          pendingAdmits: () => [],
          continueTurn: async () => ({}) as never,
          run: async () => ({}) as never,
          isBusy: () => true,
          abort() {
            aborted += 1;
          },
          setApprovalHandler() {},
        }) as never,
    });

    const sess = await dispatchFaceMethod(runtime, "session.create", "ar1", {});
    expect(sess.result.ok).toBe(true);
    if (!sess.result.ok) return;
    const sessionId = (sess.result.value as { sessionId: string }).sessionId;

    const refused = await dispatchFaceMethod(
      runtime,
      "workspace.archiveSession",
      "ar2",
      { sessionId },
    );
    expect(refused.result.ok).toBe(false);
    if (refused.result.ok) return;
    expect(refused.result.error.code).toBe("session-active");
    expect(refused.result.error.details).toMatchObject({
      sessionId,
      activity: [{ kind: "turn", id: sessionId }],
    });
    expect(runtime.workspaces.isArchived(sessionId)).toBe(false);
    expect(aborted).toBe(0);

    const forced = await dispatchFaceMethod(
      runtime,
      "workspace.archiveSession",
      "ar3",
      { sessionId, force: true },
    );
    expect(forced.result.ok).toBe(true);
    expect(aborted).toBeGreaterThan(0);
    expect(runtime.workspaces.isArchived(sessionId)).toBe(true);
    if (forced.result.ok) {
      const v = forced.result.value as {
        stoppedActivity?: { kind: string }[];
      };
      expect(v.stoppedActivity?.some((a) => a.kind === "turn")).toBe(true);
    }
  });
});
