import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createMemorySessionStore } from "@xrkseek/core-session";
import type { AgentHandle } from "@xrkseek/core-agent";
import { createFaceRuntime } from "../src/runtime.js";
import { dispatchFaceMethod } from "../src/dispatch.js";
import type { FaceDrain } from "../src/context.js";
import { resolveSessionCwd } from "../src/session-cwd.js";

function stubAgent(
  admits: Array<{
    delivery: string;
    content: unknown;
    source?: unknown;
  }> = [],
): AgentHandle {
  return {
    admit(content, options) {
      const delivery = options?.delivery ?? "queue";
      admits.push({
        delivery,
        content,
        ...(options?.source !== undefined ? { source: options.source } : {}),
      });
      return {
        admitId: options?.admitId ?? "admit_stub",
        sessionId: "stub",
        content,
        delivery,
      };
    },
    pendingAdmits() {
      return [];
    },
    abort() {},
    isBusy() {
      return false;
    },
    setApprovalHandler() {},
    async continueTurn() {
      return { text: "", events: [] };
    },
    async run() {
      return { text: "", events: [] };
    },
  } as AgentHandle;
}

function drain(active = new Set<string>()): FaceDrain {
  return {
    wake() {},
    async cancel(id) {
      active.delete(id);
    },
    isActive(id) {
      return active.has(id);
    },
  };
}

describe("Face subagent", () => {
  it("create-with-parent + list/history/prompt/interrupt", async () => {
    const store = createMemorySessionStore();
    // Split parent/child stubs: human follow-ups also mirror a steer notice
    // onto the parent inbox (0.6.18+).
    const childAdmits: Array<{ delivery: string; content: unknown }> = [];
    const parentAdmits: Array<{ delivery: string; content: unknown }> = [];
    const agents = new Map<string, AgentHandle>();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: drain(),
      resolveAgent: async (sessionId) => {
        const agent = agents.get(sessionId);
        if (!agent) throw new Error(`no stub agent for ${sessionId}`);
        return agent;
      },
    });

    const parent = await dispatchFaceMethod(runtime, "session.create", "p", {});
    expect(parent.result.ok).toBe(true);
    if (!parent.result.ok) return;
    const parentId = (parent.result.value as { sessionId: string }).sessionId;
    agents.set(parentId, stubAgent(parentAdmits));

    const child = await dispatchFaceMethod(runtime, "session.create", "c", {
      parentSessionId: parentId,
      label: "worker",
    });
    expect(child.result.ok).toBe(true);
    if (!child.result.ok) return;
    const childId = (child.result.value as { sessionId: string }).sessionId;
    agents.set(childId, stubAgent(childAdmits));

    const listed = await dispatchFaceMethod(runtime, "subagent.list", "l", {
      parentSessionId: parentId,
    });
    expect(listed.result.ok).toBe(true);
    if (!listed.result.ok) return;
    const catalog = listed.result.value as {
      parentAvailable: boolean;
      entries: { kind: string; id: string; mode: string; label?: string }[];
    };
    expect(catalog.parentAvailable).toBe(true);
    expect(catalog.entries).toHaveLength(1);
    expect(catalog.entries[0]).toMatchObject({
      kind: "child",
      id: childId,
      mode: "continuable",
      label: "worker",
    });

    const hist = await dispatchFaceMethod(runtime, "subagent.history", "h", {
      parentSessionId: parentId,
      childSessionId: childId,
      mode: "continuable",
    });
    expect(hist.result.ok).toBe(true);

    const missing = await dispatchFaceMethod(runtime, "subagent.history", "h2", {
      parentSessionId: parentId,
      childSessionId: "nope",
      mode: "continuable",
    });
    expect(missing.result.ok).toBe(false);
    if (!missing.result.ok) {
      expect(missing.result.error.code).toBe("subagent-not-found");
      expect(missing.result.error.message).toContain("No child nope");
    }

    const prompted = await dispatchFaceMethod(runtime, "subagent.prompt", "pr", {
      parentSessionId: parentId,
      childSessionId: childId,
      mode: "continuable",
      content: [{ type: "text", text: "go" }],
    });
    // resolveAgent throws — prompt still admits then wakes; agent resolve may fail async
    expect(prompted.result.ok).toBe(true);
    if (prompted.result.ok) {
      expect(
        (prompted.result.value as { messageId: string }).messageId,
      ).toBeTruthy();
    }

    const steered = await dispatchFaceMethod(runtime, "subagent.prompt", "pr-steer", {
      parentSessionId: parentId,
      childSessionId: childId,
      mode: "continuable",
      delivery: "steer",
      content: [{ type: "text", text: "插话" }],
      requestId: "client-echo-steer",
    });
    expect(steered.result.ok).toBe(true);
    expect(childAdmits.map((a) => a.delivery)).toEqual(["steer", "steer"]);
    // Human UI seat channel prefixes the durable child admit.
    expect(String(childAdmits[1]?.content)).toContain("插话");
    // Parent mirror waits for prompt/promoted (enters a step) — not mere admit.
    await Promise.resolve();
    await Promise.resolve();
    expect(parentAdmits).toEqual([]);
    const admitIds = [...runtime.admitRpcMap.keys()];
    expect(admitIds.length).toBe(2);
    for (const admitId of admitIds) {
      store.append(childId, {
        type: "prompt/promoted",
        ts: Date.now(),
        admitId,
      });
    }
    await Promise.resolve();
    await Promise.resolve();
    expect(parentAdmits.map((a) => a.delivery)).toEqual(["steer", "steer"]);
    // Mirror names the child + parent-inbox forward source (not completion handoff).
    expect(String(parentAdmits[0]?.content)).toContain("go");
    expect(String(parentAdmits[0]?.content)).toMatch(/Forwarded to subagent `/);
    expect(String(parentAdmits[1]?.content)).toContain("插话");
    expect(parentAdmits[0]?.source).toMatchObject({
      kind: "handoff",
      via: "parent-inbox",
    });
    // Client beginSubmission id must land in admitRpcMap (not Face unary rpcId),
    // or local steer echoes stay unmatched ("发送中" + copy-only).
    expect([...runtime.admitRpcMap.values()]).toContain("client-echo-steer");
    expect([...runtime.admitRpcMap.values()]).not.toContain("pr-steer");

    // Double-admitted human retry (phone + gateway): the user's text lands as
    // two admits, and only the *second* one is promoted. The mirror is armed
    // against the first, so an admitId-keyed map stranded it — the manager saw
    // nothing while the child clearly read the message.
    parentAdmits.length = 0;
    const single = await dispatchFaceMethod(
      runtime,
      "subagent.prompt",
      "pr-retry",
      {
        parentSessionId: parentId,
        childSessionId: childId,
        mode: "continuable",
        content: [{ type: "text", text: "只发一次" }],
      },
    );
    expect(single.result.ok).toBe(true);
    store.append(childId, {
      type: "prompt/admitted",
      ts: Date.now(),
      admitId: "admit_gateway_retry",
      content: "只发一次",
    });
    store.append(childId, {
      type: "prompt/promoted",
      ts: Date.now(),
      admitId: "admit_gateway_retry",
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(parentAdmits.map((a) => a.delivery)).toEqual(["steer"]);
    expect(String(parentAdmits[0]?.content)).toContain("只发一次");

    // Multi-device: a phone that opens the child directly sends
    // `session.prompt` and never touches `subagent.prompt`. The old arm lived
    // only on the delegation RPC, so that path mirrored nothing even though the
    // child plainly read the message — the manager saw silence on the desktop.
    // The arm now lives inside `session.prompt` itself, keyed by the admitId it
    // just minted (no `rpcAdmitMap` lookup, so no chance of a missing key).
    parentAdmits.length = 0;
    const phoneRpc = "5f0d2c1e-9f6a-4b7d-8c3a-2e1b0a9d8c7f";
    const phone = await dispatchFaceMethod(runtime, "session.prompt", phoneRpc, {
      sessionId: childId,
      mode: "steer",
      content: [{ type: "text", text: "手机直接进子会话" }],
    });
    expect(phone.result.ok).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    // Same deferral as the delegation path: nothing lands before a step starts.
    expect(parentAdmits).toEqual([]);
    const phoneAdmit = runtime.rpcAdmitMap.get(phoneRpc);
    expect(phoneAdmit).toBeTruthy();
    if (!phoneAdmit) return;
    store.append(childId, {
      type: "prompt/promoted",
      ts: Date.now(),
      admitId: phoneAdmit,
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(parentAdmits.map((a) => a.delivery)).toEqual(["steer"]);
    expect(String(parentAdmits[0]?.content)).toContain("手机直接进子会话");

    // Parent-channel tools already surface through the tool result; entering
    // the child with a tool-/orch- rpc must stay silent on the parent seat.
    parentAdmits.length = 0;
    const internal = await dispatchFaceMethod(
      runtime,
      "session.prompt",
      "tool-9c1b2a",
      {
        sessionId: childId,
        mode: "steer",
        content: [{ type: "text", text: "工具自己发的" }],
      },
    );
    expect(internal.result.ok).toBe(true);
    const internalAdmit = runtime.rpcAdmitMap.get("tool-9c1b2a");
    expect(internalAdmit).toBeTruthy();
    if (!internalAdmit) return;
    store.append(childId, {
      type: "prompt/promoted",
      ts: Date.now(),
      admitId: internalAdmit,
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(parentAdmits).toEqual([]);

    const stopped = await dispatchFaceMethod(runtime, "subagent.interrupt", "i", {
      parentSessionId: parentId,
      childSessionId: childId,
      mode: "continuable",
    });
    expect(stopped.result.ok).toBe(true);
    if (stopped.result.ok) {
      expect(stopped.result.value).toEqual({ accepted: true });
    }
  });

  it("session.fork registers a continuable child", async () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const parent = await dispatchFaceMethod(runtime, "session.create", "p", {});
    if (!parent.result.ok) throw new Error("parent");
    const parentId = (parent.result.value as { sessionId: string }).sessionId;
    store.append(parentId, { type: "turn/start", ts: 1, turnId: "t1" });
    store.append(parentId, {
      type: "user/message",
      ts: 2,
      turnId: "t1",
      content: "hi",
    });
    store.append(parentId, {
      type: "turn/end",
      ts: 3,
      turnId: "t1",
      reason: { kind: "completed" },
    });
    const forked = await dispatchFaceMethod(runtime, "session.fork", "f", {
      sessionId: parentId,
      // `subagent.list` is tool-delegated children only; a plain UI fork
      // (default linkMode "fork") is deliberately not listed there.
      linkMode: "continuable",
    });
    expect(forked.result.ok).toBe(true);
    if (!forked.result.ok) return;
    const childId = (forked.result.value as { sessionId: string }).sessionId;
    const listed = await dispatchFaceMethod(runtime, "subagent.list", "l", {
      parentSessionId: parentId,
    });
    expect(listed.result.ok).toBe(true);
    if (listed.result.ok) {
      const entries = (
        listed.result.value as { entries: { id: string }[] }
      ).entries;
      expect(entries.map((e) => e.id)).toContain(childId);
    }
  });

  it("child create inherits parent workspace when sessionCwds is empty", async () => {
    const hostRoot = mkdtempSync(path.join(tmpdir(), "xrk-host-root-"));
    const project = mkdtempSync(path.join(tmpdir(), "xrk-parent-proj-"));
    try {
      const store = createMemorySessionStore();
      const runtime = createFaceRuntime({
        store,
        workspaceRoot: hostRoot,
        drain: drain(),
        resolveAgent: async () => stubAgent(),
      });
      const parent = await dispatchFaceMethod(runtime, "session.create", "p", {
        cwd: project,
      });
      expect(parent.result.ok).toBe(true);
      if (!parent.result.ok) return;
      const parentId = (parent.result.value as { sessionId: string }).sessionId;
      const parentWs = runtime.workspaces.workspaceIdOf(parentId);
      expect(parentWs).toBeTruthy();
      expect(parentWs).not.toBe(runtime.workspaces.defaultId());
      runtime.sessionCwds.delete(parentId);

      const child = await dispatchFaceMethod(runtime, "session.create", "c", {
        parentSessionId: parentId,
        label: "worker",
        mode: "one-shot",
      });
      expect(child.result.ok).toBe(true);
      if (!child.result.ok) return;
      const childId = (child.result.value as { sessionId: string }).sessionId;
      expect(runtime.workspaces.workspaceIdOf(childId)).toBe(parentWs);
      expect(resolveSessionCwd(runtime, childId)).toBe(path.resolve(project));
    } finally {
      rmSync(hostRoot, { recursive: true, force: true });
      rmSync(project, { recursive: true, force: true });
    }
  });
});
