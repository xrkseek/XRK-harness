import { describe, expect, it } from "vitest";
import { createMemorySessionStore } from "@xrkseek/core-session";
import { createPolicyEngine, denyProviderIds } from "@xrkseek/policy";
import { createFaceRuntime } from "../src/runtime.js";
import { dispatchFaceMethod } from "../src/dispatch.js";
import type { FaceDrain } from "../src/context.js";
import {
  modelSelectionFromPrefix,
  resolveForkCut,
} from "../src/fork-cut.js";

function drain(): FaceDrain {
  return {
    wake() {},
    async cancel() {},
    isActive() {
      return false;
    },
  };
}

function appendCompletedTurn(
  store: ReturnType<typeof createMemorySessionStore>,
  sessionId: string,
  turn: number,
  prompt: string,
  opts?: {
    readonly provider?: string;
    readonly model?: string;
    readonly reasoningEffort?: string;
  },
): void {
  const turnId = `t${turn}`;
  const base = turn * 100;
  store.append(sessionId, {
    type: "turn/start",
    ts: base,
    turnId,
  });
  store.append(sessionId, {
    type: "user/message",
    ts: base + 1,
    turnId,
    content: prompt,
  });
  if (opts?.provider && opts?.model) {
    store.append(sessionId, {
      type: "request/header",
      ts: base + 2,
      turnId,
      reason: turn === 1 ? "initial" : "change",
      header: {
        config: {
          provider: opts.provider,
          model: opts.model,
          ...(opts.reasoningEffort
            ? { reasoningEffort: opts.reasoningEffort }
            : {}),
        },
      },
    });
  }
  store.append(sessionId, {
    type: "assistant/message",
    ts: base + 3,
    turnId,
    stepId: `s${turn}`,
    content: `reply ${turn}`,
  });
  store.append(sessionId, {
    type: "turn/end",
    ts: base + 4,
    turnId,
    reason: { kind: "completed" },
  });
}

describe("resolveForkCut", () => {
  it("maps atSeq to the first turn/end at or after the wire seq", () => {
    const events = [
      { type: "turn/start", ts: 1, turnId: "t1" },
      { type: "user/message", ts: 2, turnId: "t1", content: "a" },
      { type: "turn/end", ts: 3, turnId: "t1", reason: { kind: "completed" } },
      { type: "prompt/admitted", ts: 4, admitId: "q1", content: "b", delivery: "queue" },
      { type: "turn/start", ts: 5, turnId: "t2" },
      { type: "user/message", ts: 6, turnId: "t2", content: "b" },
      { type: "turn/end", ts: 7, turnId: "t2", reason: { kind: "completed" } },
    ] as const;
    // Wire seq of user/message in turn 1 is 2 → cut through first turn/end (index 2).
    expect(resolveForkCut(events, { atSeq: 2 })).toEqual({
      ok: true,
      cut: 3,
      atSeq: 2,
    });
    // Omitted / past-end → last completed turn (excludes nothing after last end).
    expect(resolveForkCut(events, {})).toEqual({ ok: true, cut: 7 });
    expect(resolveForkCut(events, { atSeq: 99 })).toEqual({
      ok: true,
      cut: 7,
      atSeq: 99,
    });
  });

  it("rejects atSeq below 1 (Face seq is 1-based)", () => {
    const events = [
      { type: "turn/start", ts: 1, turnId: "t1" },
      { type: "turn/end", ts: 2, turnId: "t1", reason: { kind: "completed" } },
    ] as const;
    const r = resolveForkCut(events, { atSeq: 0 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("invalid-payload");
  });

  it("excludes an open trailing turn when atSeq is omitted", () => {
    const events = [
      { type: "turn/start", ts: 1, turnId: "t1" },
      { type: "user/message", ts: 2, turnId: "t1", content: "a" },
      { type: "turn/end", ts: 3, turnId: "t1", reason: { kind: "completed" } },
      { type: "turn/start", ts: 4, turnId: "t2" },
      { type: "user/message", ts: 5, turnId: "t2", content: "open" },
    ] as const;
    expect(resolveForkCut(events, {})).toEqual({ ok: true, cut: 3 });
  });

  it("rejects an in-log anchor whose turn is still open", () => {
    const events = [
      { type: "turn/start", ts: 1, turnId: "t1" },
      { type: "user/message", ts: 2, turnId: "t1", content: "a" },
      { type: "turn/end", ts: 3, turnId: "t1", reason: { kind: "completed" } },
      { type: "turn/start", ts: 4, turnId: "t2" },
      { type: "user/message", ts: 5, turnId: "t2", content: "open" },
    ] as const;
    const r = resolveForkCut(events, { atSeq: 5 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("fork-unavailable");
  });

  it("beforeSeq drops the open turn whose turn/start sits before the user row", () => {
    const events = [
      { type: "turn/start", ts: 1, turnId: "t1" },
      { type: "user/message", ts: 2, turnId: "t1", content: "hello" },
      { type: "turn/end", ts: 3, turnId: "t1", reason: { kind: "completed" } },
    ] as const;
    // Edit the first user message: exclusive offset is the user row (seq 2 → 1).
    expect(resolveForkCut(events, { beforeSeq: 1 })).toEqual({
      ok: true,
      cut: 0,
      beforeSeq: 1,
    });
  });

  it("beforeSeq keeps a prior completed human turn and drops a later abort-only turn", () => {
    const events = [
      { type: "turn/start", ts: 1, turnId: "t1" },
      { type: "user/message", ts: 2, turnId: "t1", content: "a" },
      { type: "turn/end", ts: 3, turnId: "t1", reason: { kind: "completed" } },
      { type: "turn/start", ts: 4, turnId: "t2" },
      { type: "turn/end", ts: 5, turnId: "t2", reason: { kind: "interrupted" } },
      { type: "turn/start", ts: 6, turnId: "t3" },
      { type: "user/message", ts: 7, turnId: "t3", content: "edit me" },
    ] as const;
    expect(resolveForkCut(events, { beforeSeq: 6 })).toEqual({
      ok: true,
      cut: 3,
      beforeSeq: 6,
    });
  });

  it("beforeSeq on an unframed prefix stays a raw exclusive offset", () => {
    const events = [
      { type: "user/message", ts: 1, turnId: "t1", content: "one" },
      { type: "assistant/message", ts: 2, turnId: "t1", stepId: "s1", content: "two" },
    ] as const;
    expect(resolveForkCut(events, { beforeSeq: 1 })).toEqual({
      ok: true,
      cut: 1,
      beforeSeq: 1,
    });
  });
});

describe("Face session.fork", () => {
  it("cuts at turn/end and excludes later inputs and model settings", async () => {
    const store = createMemorySessionStore();
    // Unique child id — forkLineage persists under product home (attach is
    // idempotent on child; fixed ids collide across runs).
    const childId = `fork-turn-cut-${Date.now().toString(36)}`;
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });

    const created = await dispatchFaceMethod(runtime, "session.create", "c1", {
      agentPreset: "minimal",
    });
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    const parentId = (created.result.value as { sessionId: string }).sessionId;

    appendCompletedTurn(store, parentId, 1, "A", {
      provider: "inherited-provider",
      model: "inherited-model",
      reasoningEffort: "high",
    });
    const afterFirst = store.get(parentId).events.length;
    // Post-turn inbox + later model change must not enter the child.
    store.append(parentId, {
      type: "prompt/admitted",
      ts: 50,
      admitId: "later-b",
      content: "B",
      delivery: "queue",
    });
    appendCompletedTurn(store, parentId, 2, "B", {
      provider: "later-provider",
      model: "later-model",
    });
    runtime.sessionModels.set(parentId, {
      provider: "later-provider",
      model: "later-model",
    });

    const assistantSeq = (() => {
      const events = store.get(parentId).events;
      for (let i = 0; i < events.length; i++) {
        if (
          events[i]!.type === "assistant/message" &&
          (events[i] as { turnId?: string }).turnId === "t1"
        ) {
          return i + 1;
        }
      }
      return 1;
    })();

    const forked = await dispatchFaceMethod(runtime, "session.fork", "f1", {
      sessionId: parentId,
      atSeq: assistantSeq,
      newSessionId: childId,
    });
    expect(forked.result.ok).toBe(true);
    if (!forked.result.ok) return;
    const child = forked.result.value as {
      sessionId: string;
      parentSessionId: string;
      eventCount: number;
      atSeq: number;
    };
    expect(child.parentSessionId).toBe(parentId);
    expect(child.sessionId).toBe(childId);
    // Prefix length + session/end-seed inheritance marker.
    expect(child.eventCount).toBe(afterFirst + 1);
    expect(child.atSeq).toBe(assistantSeq);
    expect(runtime.forkLineage.getByChild(child.sessionId)).toEqual({
      parentSessionId: parentId,
      childSessionId: child.sessionId,
      atSeq: assistantSeq,
    });

    const childEvents = store.get(child.sessionId).events;
    expect(childEvents.some((e) => e.type === "prompt/admitted")).toBe(false);
    expect(
      childEvents.some(
        (e) =>
          e.type === "user/message" &&
          (e as { content?: string }).content === "B",
      ),
    ).toBe(false);
    expect(modelSelectionFromPrefix(childEvents)).toEqual({
      provider: "inherited-provider",
      model: "inherited-model",
      reasoningEffort: "high",
    });
    expect(runtime.sessionModels.get(child.sessionId)).toEqual({
      provider: "inherited-provider",
      model: "inherited-model",
      reasoningEffort: "high",
    });

    const omittedId = `fork-last-turn-${Date.now().toString(36)}`;
    const omitted = await dispatchFaceMethod(runtime, "session.fork", "f2", {
      sessionId: parentId,
      newSessionId: omittedId,
    });
    expect(omitted.result.ok).toBe(true);
    if (omitted.result.ok) {
      const v = omitted.result.value as { eventCount: number };
      // Last completed turn includes turn 2 + session/end-seed.
      expect(v.eventCount).toBe(store.get(parentId).events.length + 1);
    }

    const open = await dispatchFaceMethod(runtime, "session.fork", "f3", {
      sessionId: parentId,
      atSeq: store.get(parentId).events.length + 10,
      newSessionId: `fork-past-end-${Date.now().toString(36)}`,
    });
    expect(open.result.ok).toBe(true);

    const clash = await dispatchFaceMethod(runtime, "session.fork", "f4", {
      sessionId: parentId,
      newSessionId: childId,
    });
    expect(clash.result.ok).toBe(false);
    if (!clash.result.ok) {
      expect(clash.result.error.code).toBe("session-conflict");
    }
  });

  it("keeps legacy beforeSeq as a raw exclusive offset", async () => {
    const store = createMemorySessionStore();
    const childId = `fork-raw-${Date.now().toString(36)}`;
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const created = await dispatchFaceMethod(runtime, "session.create", "c", {
      agentPreset: "minimal",
    });
    if (!created.result.ok) return;
    const parentId = (created.result.value as { sessionId: string }).sessionId;
    store.append(parentId, {
      type: "user/message",
      ts: 1,
      turnId: "t1",
      content: "one",
    });
    store.append(parentId, {
      type: "assistant/message",
      ts: 2,
      turnId: "t1",
      stepId: "s1",
      content: "two",
    });
    const partial = await dispatchFaceMethod(runtime, "session.fork", "f", {
      sessionId: parentId,
      beforeSeq: 1,
      newSessionId: childId,
    });
    expect(partial.result.ok).toBe(true);
    if (partial.result.ok) {
      const v = partial.result.value as { eventCount: number; beforeSeq: number };
      // Raw offset 1 + session/end-seed.
      expect(v.eventCount).toBe(2);
      expect(v.beforeSeq).toBe(1);
    }
  });

  it("beforeSeq edit-resubmit prefers the parent's live model over the seed prefix", async () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const created = await dispatchFaceMethod(runtime, "session.create", "c", {
      agentPreset: "minimal",
    });
    if (!created.result.ok) return;
    const parentId = (created.result.value as { sessionId: string }).sessionId;

    appendCompletedTurn(store, parentId, 1, "prior", {
      provider: "broken-provider",
      model: "broken-model",
    });
    // Failed follow-up user message (edit target). Wire seq = events.length
    // after append (1-based); edit-resubmit uses beforeSeq = seq - 1.
    store.append(parentId, {
      type: "user/message",
      ts: 200,
      turnId: "t-fail",
      content: "retry me",
    });
    const editSeq = store.get(parentId).events.length;
    // Composer recovery: operator switched away from the broken route.
    runtime.sessionModels.set(parentId, {
      provider: "recovery-provider",
      model: "recovery-model",
      reasoningEffort: "low",
    });

    const forked = await dispatchFaceMethod(runtime, "session.fork", "f-edit", {
      sessionId: parentId,
      beforeSeq: editSeq - 1,
      newSessionId: "fork-edit-resubmit",
    });
    expect(forked.result.ok).toBe(true);
    if (!forked.result.ok) return;
    expect(runtime.sessionModels.get("fork-edit-resubmit")).toEqual({
      provider: "recovery-provider",
      model: "recovery-model",
      reasoningEffort: "low",
    });
    // Prefix alone would still name the broken route — live must win.
    const childEvents = store.get("fork-edit-resubmit").events;
    expect(modelSelectionFromPrefix(childEvents)).toEqual({
      provider: "broken-provider",
      model: "broken-model",
    });
  });

  it("beforeSeq falls back to the seed prefix when the parent has no live override", async () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const created = await dispatchFaceMethod(runtime, "session.create", "c", {
      agentPreset: "minimal",
    });
    if (!created.result.ok) return;
    const parentId = (created.result.value as { sessionId: string }).sessionId;

    appendCompletedTurn(store, parentId, 1, "prior", {
      provider: "prefix-provider",
      model: "prefix-model",
    });
    store.append(parentId, {
      type: "user/message",
      ts: 200,
      turnId: "t-edit",
      content: "edit me",
    });
    const editSeq = store.get(parentId).events.length;
    runtime.sessionModels.delete(parentId);

    const forked = await dispatchFaceMethod(runtime, "session.fork", "f-prefix", {
      sessionId: parentId,
      beforeSeq: editSeq - 1,
      newSessionId: "fork-edit-prefix",
    });
    expect(forked.result.ok).toBe(true);
    if (!forked.result.ok) return;
    expect(runtime.sessionModels.get("fork-edit-prefix")).toEqual({
      provider: "prefix-provider",
      model: "prefix-model",
    });
  });

  it("rejects fork when the log has no completed turn", async () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const created = await dispatchFaceMethod(runtime, "session.create", "c", {});
    if (!created.result.ok) return;
    const parentId = (created.result.value as { sessionId: string }).sessionId;
    const forked = await dispatchFaceMethod(runtime, "session.fork", "f", {
      sessionId: parentId,
    });
    expect(forked.result.ok).toBe(false);
    if (!forked.result.ok) {
      expect(forked.result.error.code).toBe("fork-unavailable");
    }
  });

  it("marks UI forks as origin=fork and keeps them out of delegated lists", async () => {
    const store = createMemorySessionStore();
    // Unique child id — forkLineage persists under product home and reuses
    // fixed ids across runs (attach is idempotent on child).
    const childId = `ui-fork-${Date.now().toString(36)}`;
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const created = await dispatchFaceMethod(runtime, "session.create", "c", {});
    if (!created.result.ok) return;
    const parentId = (created.result.value as { sessionId: string }).sessionId;
    appendCompletedTurn(store, parentId, 1, "A");
    const forked = await dispatchFaceMethod(runtime, "session.fork", "f", {
      sessionId: parentId,
      newSessionId: childId,
    });
    expect(forked.result.ok).toBe(true);
    if (!forked.result.ok) return;
    // UI fork must not enter the subagent/delegation graph.
    expect(runtime.subagents.getByChild(childId)).toBeUndefined();
    expect(runtime.subagents.listDelegated(parentId)).toEqual([]);
    expect(runtime.forkLineage.getByChild(childId)?.parentSessionId).toBe(
      parentId,
    );
    const listed = await dispatchFaceMethod(runtime, "session.list", "l", {});
    expect(listed.result.ok).toBe(true);
    if (!listed.result.ok) return;
    const items = (
      listed.result.value as {
        items: {
          sessionId: string;
          origin?: string;
          parentSessionId?: string;
          mainlineId?: string;
        }[];
      }
    ).items;
    const child = items.find((i) => i.sessionId === childId);
    expect(child?.origin).toBe("fork");
    expect(child?.parentSessionId).toBe(parentId);
  });

  it("copies 主线 bind to the UI fork child and leaves the parent bound", async () => {
    const store = createMemorySessionStore();
    const childId = `fork-thread-${Date.now().toString(36)}`;
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const created = await dispatchFaceMethod(runtime, "session.create", "c", {
      agentPreset: "minimal",
    });
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    const parentId = (created.result.value as { sessionId: string }).sessionId;
    appendCompletedTurn(store, parentId, 1, "hello");
    const wsId = runtime.workspaces.workspaceIdOf(parentId) ?? runtime.workspaces.defaultId();
    const thread = runtime.sessionThreads.upsert(wsId, { title: "mainline-a" });
    expect(thread).toBeTruthy();
    if (!thread) return;
    runtime.sessionThreads.switchTo(wsId, parentId, thread.id);
    // Parent mood ball + 支线: fork must inherit pin, caption, and emotionId.
    runtime.sessionThreads.setSideline(wsId, parentId, "working", {
      emotionId: "31",
    });
    runtime.presence.set(parentId, { emotionId: "31", tips: "working" });

    const forked = await dispatchFaceMethod(runtime, "session.fork", "f", {
      sessionId: parentId,
      newSessionId: childId,
    });
    expect(forked.result.ok).toBe(true);
    if (!forked.result.ok) return;

    expect(runtime.sessionThreads.bindOf(wsId, parentId)).toEqual(
      expect.objectContaining({
        threadId: thread.id,
        sideline: "working",
        emotionId: "31",
      }),
    );
    expect(runtime.sessionThreads.bindOf(wsId, childId)).toEqual(
      expect.objectContaining({
        threadId: thread.id,
        sideline: "working",
        emotionId: "31",
      }),
    );
    expect(runtime.presence.get(childId)).toEqual(
      expect.objectContaining({ emotionId: "31", tips: "working" }),
    );

    // UI fork is not on the subagent graph (home Overview, not 委派方).
    expect(runtime.subagents.getByChild(childId)).toBeUndefined();
  });

  it("truncates a continuable subagent child in place without touching the parent", async () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const parent = await dispatchFaceMethod(runtime, "session.create", "c", {
      agentPreset: "minimal",
    });
    expect(parent.result.ok).toBe(true);
    if (!parent.result.ok) return;
    const parentId = (parent.result.value as { sessionId: string }).sessionId;
    const child = await dispatchFaceMethod(runtime, "session.create", "c2", {
      agentPreset: "minimal",
      parentSessionId: parentId,
      mode: "continuable",
      label: "worker",
    });
    expect(child.result.ok).toBe(true);
    if (!child.result.ok) return;
    const childId = (child.result.value as { sessionId: string }).sessionId;
    appendCompletedTurn(store, childId, 1, "keep");
    appendCompletedTurn(store, childId, 2, "drop");
    appendCompletedTurn(store, parentId, 1, "parent stays");
    const parentBefore = store.get(parentId).events.length;

    const cut = await dispatchFaceMethod(runtime, "session.truncate", "t-sub", {
      sessionId: childId,
      beforeSeq: 1,
    });
    expect(cut.result.ok).toBe(true);
    if (!cut.result.ok) return;
    expect(
      store.get(childId).events.some(
        (e) =>
          e.type === "user/message" &&
          (e as { content?: string }).content === "drop",
      ),
    ).toBe(false);
    expect(store.get(parentId).events.length).toBe(parentBefore);
    expect(runtime.subagents.getByChild(childId)?.parentSessionId).toBe(parentId);
  });
});

describe("Face session.truncate", () => {
  it("cuts the same session in place without creating a child", async () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const created = await dispatchFaceMethod(runtime, "session.create", "c", {
      agentPreset: "minimal",
    });
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    const sessionId = (created.result.value as { sessionId: string }).sessionId;
    appendCompletedTurn(store, sessionId, 1, "keep");
    appendCompletedTurn(store, sessionId, 2, "drop");
    const before = store.get(sessionId).events.length;

    const cut = await dispatchFaceMethod(runtime, "session.truncate", "t1", {
      sessionId,
      beforeSeq: 1,
    });
    expect(cut.result.ok).toBe(true);
    if (!cut.result.ok) return;
    const value = cut.result.value as {
      sessionId: string;
      eventCount: number;
      projections?: { asOfSeq: number; values: Record<string, unknown> };
    };
    expect(value.sessionId).toBe(sessionId);
    expect(value.eventCount).toBeLessThan(before);
    // Always ship a projections block so clients can reseal (even wipe-empty).
    expect(value.projections).toEqual(
      expect.objectContaining({ asOfSeq: expect.any(Number), values: expect.any(Object) }),
    );
    expect(store.list()).toEqual([sessionId]);
    expect(
      store.get(sessionId).events.some(
        (e) =>
          e.type === "user/message" &&
          (e as { content?: string }).content === "drop",
      ),
    ).toBe(false);
  });

  it("keeps prior 轮次 after mid-session edit-resubmit truncate", async () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const created = await dispatchFaceMethod(runtime, "session.create", "c", {
      agentPreset: "minimal",
    });
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    const sessionId = (created.result.value as { sessionId: string }).sessionId;

    const appendTurnWithStep = (turn: number, prompt: string): number => {
      const turnId = `t${turn}`;
      const base = turn * 100;
      store.append(sessionId, { type: "turn/start", ts: base, turnId });
      store.append(sessionId, {
        type: "user/message",
        ts: base + 1,
        turnId,
        content: prompt,
      });
      const userSeq = store.get(sessionId).events.length;
      store.append(sessionId, {
        type: "step/start",
        ts: base + 2,
        turnId,
        stepId: `s${turn}`,
      });
      store.append(sessionId, {
        type: "assistant/message",
        ts: base + 3,
        turnId,
        stepId: `s${turn}`,
        content: `reply ${turn}`,
      });
      store.append(sessionId, {
        type: "step/end",
        ts: base + 4,
        turnId,
        stepId: `s${turn}`,
      });
      store.append(sessionId, {
        type: "turn/end",
        ts: base + 5,
        turnId,
        reason: { kind: "completed" },
      });
      return userSeq;
    };

    appendTurnWithStep(1, "first");
    const secondUserSeq = appendTurnWithStep(2, "edit me");
    appendTurnWithStep(3, "drop me");
    const all = store.get(sessionId).events;
    for (let i = 0; i < all.length; i++) {
      runtime.projections.drive(sessionId, all[i]!, i + 1);
    }
    runtime.wireIds.primeFromLog(sessionId, all);
    expect(runtime.wireIds.turn(sessionId, "t2")).toBe(2);

    const beforeOutline = runtime.projections.snapshot(sessionId).values
      .turnOutline as readonly { round: number; prompt: string }[];
    expect(beforeOutline.map((row) => row.round)).toEqual([1, 2, 3]);

    // Edit-resubmit turn-2 opener: exclusive beforeSeq = userSeq - 1.
    const cut = await dispatchFaceMethod(runtime, "session.truncate", "t-mid", {
      sessionId,
      beforeSeq: secondUserSeq - 1,
    });
    expect(cut.result.ok).toBe(true);
    if (!cut.result.ok) return;

    const after = runtime.projections.snapshot(sessionId).values;
    const outline = after.turnOutline as readonly {
      round: number;
      turn: number;
      prompt: string;
    }[];
    const stats = after.sessionStats as { turns: number; steps: number };
    expect(outline.map((row) => row.prompt)).toEqual(["first"]);
    expect(outline.map((row) => row.round)).toEqual([1]);
    expect(stats.turns).toBe(1);
    expect(stats.steps).toBe(1);
    // Next live turn must continue as 第 2 轮, not restart at 1.
    expect(runtime.wireIds.turn(sessionId, "t-resubmit")).toBe(2);

    const hist = await dispatchFaceMethod(runtime, "session.history", "h-mid", {
      sessionId,
      maxMessages: 1,
    });
    expect(hist.result.ok).toBe(true);
    if (!hist.result.ok) return;
    const histOutline = (
      hist.result.value as {
        projections?: { values?: { turnOutline?: unknown } };
      }
    ).projections?.values?.turnOutline as
      | readonly { round: number; prompt: string }[]
      | undefined;
    expect(histOutline?.map((row) => row.round)).toEqual([1]);
    expect(histOutline?.[0]?.prompt).toBe("first");
  });

  it("resets wire turn numbers so edit-resubmit of the first opener is 第 1 轮 again", async () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const created = await dispatchFaceMethod(runtime, "session.create", "c", {
      agentPreset: "minimal",
    });
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    const sessionId = (created.result.value as { sessionId: string }).sessionId;
    appendCompletedTurn(store, sessionId, 1, "edit me");
    // Simulate live wiring of the first turn (maps t1 → wire 1).
    runtime.wireIds.primeFromLog(sessionId, store.get(sessionId).events);
    expect(runtime.wireIds.turn(sessionId, "t1")).toBe(1);
    runtime.toolDisclosure.expand(sessionId, ["mcp__s__fat"]);
    expect(runtime.toolDisclosure.count(sessionId)).toBe(1);

    // Edit-resubmit the opener: exclusive beforeSeq = userSeq - 1 → 1.
    const cut = await dispatchFaceMethod(runtime, "session.truncate", "t2", {
      sessionId,
      beforeSeq: 1,
    });
    expect(cut.result.ok).toBe(true);
    if (!cut.result.ok) return;
    // Seed events (e.g. permission/preset) may remain; turn log is empty.
    expect(
      store.get(sessionId).events.some((e) => e.type === "turn/start"),
    ).toBe(false);
    // Next turnId must renumber from 1, not continue as 2.
    expect(runtime.wireIds.turn(sessionId, "t-resubmit")).toBe(1);
    expect(runtime.toolDisclosure.count(sessionId)).toBe(0);
  });

  it("rehydrates durable path grants after truncate and clears Once grants", async () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const created = await dispatchFaceMethod(runtime, "session.create", "c", {
      agentPreset: "minimal",
    });
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    const sessionId = (created.result.value as { sessionId: string }).sessionId;
    const durable = runtime.pathAllowlist.addPermanent(
      sessionId,
      "C:\\tmp\\durable-grant",
      { persist: true, store },
    );
    runtime.pathAllowlist.addOnce(sessionId, "C:\\tmp\\once-grant");
    // Keep the grant in the prefix; drop only a later turn.
    const keepThrough = store.get(sessionId).events.length;
    appendCompletedTurn(store, sessionId, 1, "later turn");

    const cut = await dispatchFaceMethod(runtime, "session.truncate", "t3", {
      sessionId,
      beforeSeq: keepThrough + 1,
    });
    expect(cut.result.ok).toBe(true);
    if (!cut.result.ok) return;
    // Durable path/allowlisted in the kept prefix survives; Once does not.
    expect(runtime.pathAllowlist.list(sessionId)).toContain(durable);
    expect(
      runtime.pathAllowlist.list(sessionId).some((p) => p.includes("once-grant")),
    ).toBe(false);

    runtime.pathAllowlist.forget(sessionId);
    expect(runtime.pathAllowlist.list(sessionId)).toEqual([]);
    // Drain/cron path: hydrate without session.history (same as Host getter).
    runtime.pathAllowlist.hydrate(runtime.store, sessionId);
    expect(runtime.pathAllowlist.list(sessionId)).toContain(durable);

    runtime.pathAllowlist.forget(sessionId);
    const hist = await dispatchFaceMethod(runtime, "session.history", "h1", {
      sessionId,
    });
    expect(hist.result.ok).toBe(true);
    expect(runtime.pathAllowlist.list(sessionId)).toContain(durable);
  });

  it("clears peer-collab arms on truncate (waiter and as-peer)", async () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: drain(),
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const created = await dispatchFaceMethod(runtime, "session.create", "c", {
      agentPreset: "minimal",
    });
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    const sessionId = (created.result.value as { sessionId: string }).sessionId;
    appendCompletedTurn(store, sessionId, 1, "keep");
    appendCompletedTurn(store, sessionId, 2, "drop");

    // Us waiting on a peer → later idle must not steer into the cut transcript.
    runtime.peerCollabWaiters.arm({
      peerSessionId: "peer-other",
      waiterSessionId: sessionId,
      seqAtSend: 1,
      mode: "async",
    });
    // Peer waiting on us → must not hang after edit-resubmit truncate.
    runtime.peerCollabWaiters.arm({
      peerSessionId: sessionId,
      waiterSessionId: "waiter-a",
      seqAtSend: 2,
      mode: "sync-promoted",
    });

    const cut = await dispatchFaceMethod(runtime, "session.truncate", "t-peer", {
      sessionId,
      beforeSeq: 1,
    });
    expect(cut.result.ok).toBe(true);
    expect(runtime.peerCollabWaiters.listForPeer("peer-other")).toHaveLength(0);
    expect(runtime.peerCollabWaiters.listForPeer(sessionId)).toHaveLength(0);
  });

  it("publishes empty session/queue and idle status when truncating a live turn", async () => {
    const store = createMemorySessionStore();
    let active = true;
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: {
        wake() {},
        async cancel() {
          active = false;
        },
        isActive() {
          return active;
        },
      },
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    const created = await dispatchFaceMethod(runtime, "session.create", "c", {
      agentPreset: "minimal",
    });
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    const sessionId = (created.result.value as { sessionId: string }).sessionId;
    appendCompletedTurn(store, sessionId, 1, "keep");
    appendCompletedTurn(store, sessionId, 2, "drop");

    const mux: Array<{ type?: string; sessionId?: string; items?: unknown[] }> = [];
    const host: Array<{ type?: string; sessionId?: string; running?: boolean }> = [];
    runtime.bus.subscribeMux((_id, frame) => {
      mux.push(frame as (typeof mux)[number]);
    });
    runtime.bus.subscribeHost((_id, frame) => {
      host.push(frame as (typeof host)[number]);
    });

    const cut = await dispatchFaceMethod(runtime, "session.truncate", "t-live", {
      sessionId,
      beforeSeq: 1,
    });
    expect(cut.result.ok).toBe(true);
    expect(active).toBe(false);
    expect(
      host.some(
        (f) =>
          f.type === "host/session-status"
          && f.sessionId === sessionId
          && f.running === false,
      ),
    ).toBe(true);
    const queue = mux.find(
      (f) => f.type === "session/queue" && f.sessionId === sessionId,
    );
    expect(queue).toBeDefined();
    expect(queue?.items).toEqual([]);
  });
});

describe("Face policy provider.use", () => {
  it("selectModel denied by policy", async () => {
    const store = createMemorySessionStore();
    const policy = createPolicyEngine({
      rules: [denyProviderIds(["deepseek"], { reason: "no deepseek" })],
    });
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: drain(),
      policy,
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });

    const created = await dispatchFaceMethod(runtime, "session.create", "c", {
      agentPreset: "minimal",
    });
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    const sessionId = (created.result.value as { sessionId: string }).sessionId;

    const denied = await dispatchFaceMethod(runtime, "session.selectModel", "m1", {
      sessionId,
      provider: "deepseek",
      model: "deepseek-v4-flash",
    });
    expect(denied.result.ok).toBe(false);
    if (!denied.result.ok) {
      expect(denied.result.error.code).toBe("policy-denied");
      expect(denied.result.error.details).toMatchObject({
        kind: "provider.use",
      });
    }
  });
});
