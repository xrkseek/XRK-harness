import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createMemorySessionStore } from "@xrkseek/core-session";
import { createFaceRuntime } from "../src/runtime.js";
import { dispatchFaceMethod } from "../src/dispatch.js";

function drain() {
  return {
    wake() {},
    async cancel() {},
    isActive() {
      return false;
    },
  };
}

describe("workspace.delete channel cleanup", () => {
  it("drops deploy manifest, minted sandbox dir and channelLeads dressing", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-ch-del-"));
    const runtime = createFaceRuntime({
      store: createMemorySessionStore(),
      workspaceRoot: root,
      productDir: root,
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const created = await dispatchFaceMethod(runtime, "workspace.createChannel", "cc", {
      title: "清理桌",
    });
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    const { workspace } = created.result.value as {
      workspace: { workspaceId: string; path: string };
    };
    const wsId = workspace.workspaceId;

    const slot = runtime.settingsNamespaces.ensure("ui-presence");
    Object.assign(slot.user as Record<string, unknown>, {
      channelLeads: JSON.stringify({
        [wsId]: { shape: "cloud", color: "sky" },
        keep: { shape: "blob" },
      }),
    });

    const deployFile = path.join(root, "channel-deploys", `${wsId}.json`);
    expect(existsSync(deployFile)).toBe(true);
    expect(existsSync(workspace.path)).toBe(true);

    const deleted = await dispatchFaceMethod(runtime, "workspace.delete", "dd", {
      workspaceId: wsId,
    });
    expect(deleted.result.ok).toBe(true);

    expect(existsSync(deployFile)).toBe(false);
    expect(existsSync(workspace.path)).toBe(false);

    const raw = (slot.user as Record<string, unknown>).channelLeads;
    const map = JSON.parse(String(raw)) as Record<string, unknown>;
    expect(map[wsId]).toBeUndefined();
    expect(map.keep).toBeTruthy();
  });

  it("never removes a channel desk whose path is outside channel-sandboxes", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-ch-del2-"));
    const outside = await mkdtemp(path.join(tmpdir(), "xrk-ch-out-"));
    const runtime = createFaceRuntime({
      store: createMemorySessionStore(),
      workspaceRoot: root,
      productDir: root,
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    // Hand-register a channel-kind workspace pointing OUTSIDE channel-sandboxes.
    const { workspace } = runtime.workspaces.createChannel({
      absPath: outside,
      title: "外置桌",
    });
    const deleted = await dispatchFaceMethod(runtime, "workspace.delete", "dd2", {
      workspaceId: workspace.workspaceId,
    });
    expect(deleted.result.ok).toBe(true);
    // Directory must survive — cleanup is locked to channel-sandboxes root.
    expect(existsSync(outside)).toBe(true);
  });
});
