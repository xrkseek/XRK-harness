import { describe, expect, it } from "vitest";
import { admitPrompt, createMemorySessionStore } from "@xrkseek/core-session";
import { createFaceRuntime } from "../src/runtime.js";
import { dispatchFaceMethod } from "../src/dispatch.js";
import { idleFaceDrain } from "./helpers/bare-runtime.js";

describe("subagent completion delivery", () => {
  it("steers parent notice when a continuable child drain goes idle", async () => {
    const store = createMemorySessionStore();
    const admits: { sessionId: string; delivery?: string; content: string }[] =
      [];
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: idleFaceDrain,
      resolveAgent: async (sessionId) =>
        ({
          admit: (content, opts) => {
            admits.push({
              sessionId,
              delivery: opts?.delivery,
              content: String(content),
            });
            return admitPrompt(store, sessionId, content, opts);
          },
          pendingAdmits: () => [],
          continueTurn: async () => ({}) as never,
          run: async () => ({}) as never,
          isBusy: () => true,
          abort() {},
          setApprovalHandler() {},
        }) as never,
    });

    const parent = await dispatchFaceMethod(runtime, "session.create", "p", {});
    if (!parent.result.ok) throw new Error("parent create failed");
    const parentId = (parent.result.value as { sessionId: string }).sessionId;

    const child = await dispatchFaceMethod(runtime, "session.create", "c", {
      parentSessionId: parentId,
      label: "research",
    });
    if (!child.result.ok) throw new Error("child create failed");
    const childId = (child.result.value as { sessionId: string }).sessionId;

    store.append(childId, {
      type: "assistant/message",
      ts: 1,
      turnId: "t1",
      stepId: "s1",
      content: "child body only",
      reasoning: "child private reasoning must not enter parent",
    });

    runtime.onSessionDrainStatus(childId, false);
    await new Promise<void>((resolve) => {
      queueMicrotask(() => queueMicrotask(resolve));
    });

    expect(runtime.subagents.getByChild(childId)?.mode).toBe("continuable");
    expect(admits).toHaveLength(1);
    expect(admits[0]).toMatchObject({
      sessionId: parentId,
      delivery: "steer",
    });
    expect(admits[0]!.content).toContain("child body only");
    expect(admits[0]!.content).not.toContain(
      "child private reasoning must not enter parent",
    );
  });

  it("steers a long idle answer without the old 2k hard clip", async () => {
    const store = createMemorySessionStore();
    const admits: string[] = [];
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: idleFaceDrain,
      resolveAgent: async (sessionId) =>
        ({
          admit: (content) => {
            admits.push(String(content));
            return admitPrompt(store, sessionId, content);
          },
          pendingAdmits: () => [],
          continueTurn: async () => ({}) as never,
          run: async () => ({}) as never,
          isBusy: () => true,
          abort() {},
          setApprovalHandler() {},
        }) as never,
    });

    const parent = await dispatchFaceMethod(runtime, "session.create", "p", {});
    if (!parent.result.ok) throw new Error("parent create failed");
    const parentId = (parent.result.value as { sessionId: string }).sessionId;

    const child = await dispatchFaceMethod(runtime, "session.create", "c", {
      parentSessionId: parentId,
      label: "writer",
    });
    if (!child.result.ok) throw new Error("child create failed");
    const childId = (child.result.value as { sessionId: string }).sessionId;

    const long = `body-${"x".repeat(3500)}`;
    store.append(childId, {
      type: "assistant/message",
      ts: 1,
      turnId: "t1",
      stepId: "s1",
      content: long,
    });

    runtime.onSessionDrainStatus(childId, false);
    await new Promise<void>((resolve) => {
      queueMicrotask(() => queueMicrotask(resolve));
    });

    expect(admits).toHaveLength(1);
    expect(admits[0]).toContain(long);
    expect(admits[0]).not.toMatch(/\n…\n\nFollow up/);
  });

  it("wakes an idle parent so a finished child is not stranded", async () => {
    const store = createMemorySessionStore();
    const admits: { sessionId: string; delivery?: string }[] = [];
    const wakes: string[] = [];
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: {
        wake(sessionId: string) {
          wakes.push(sessionId);
        },
        async cancel() {},
        isActive() {
          return false;
        },
      },
      resolveAgent: async (sessionId) =>
        ({
          admit: (content, opts) => {
            admits.push({ sessionId, delivery: opts?.delivery });
            return admitPrompt(store, sessionId, content, opts);
          },
          pendingAdmits: () => [],
          continueTurn: async () => ({}) as never,
          run: async () => ({}) as never,
          // Idle parent = it spawned background children and ended its turn.
          // The completion must still wake it, or the result is stranded.
          isBusy: () => false,
          abort() {},
          setApprovalHandler() {},
        }) as never,
    });

    const parent = await dispatchFaceMethod(runtime, "session.create", "p", {});
    if (!parent.result.ok) throw new Error("parent create failed");
    const parentId = (parent.result.value as { sessionId: string }).sessionId;

    const child = await dispatchFaceMethod(runtime, "session.create", "c", {
      parentSessionId: parentId,
      label: "research",
    });
    if (!child.result.ok) throw new Error("child create failed");
    const childId = (child.result.value as { sessionId: string }).sessionId;

    store.append(childId, {
      type: "assistant/message",
      ts: 1,
      turnId: "t1",
      stepId: "s1",
      content: "child result",
    });

    runtime.onSessionDrainStatus(childId, false);
    await new Promise<void>((resolve) => {
      queueMicrotask(() => queueMicrotask(resolve));
    });

    expect(admits).toHaveLength(1);
    expect(admits[0]).toMatchObject({
      sessionId: parentId,
      delivery: "steer",
    });
    expect(wakes).toContain(parentId);
  });

  it("does not wake a still-running parent (steer stays in-turn, no extra 轮次)", async () => {
    const store = createMemorySessionStore();
    const admits: { sessionId: string; delivery?: string }[] = [];
    const wakes: string[] = [];
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: {
        wake(sessionId: string) {
          wakes.push(sessionId);
        },
        async cancel() {},
        isActive() {
          // Parent is mid one-shot wait / live turn.
          return true;
        },
      },
      resolveAgent: async (sessionId) =>
        ({
          admit: (content, opts) => {
            admits.push({ sessionId, delivery: opts?.delivery });
            return admitPrompt(store, sessionId, content, opts);
          },
          pendingAdmits: () => [],
          continueTurn: async () => ({}) as never,
          run: async () => ({}) as never,
          isBusy: () => true,
          abort() {},
          setApprovalHandler() {},
        }) as never,
    });

    const parent = await dispatchFaceMethod(runtime, "session.create", "p", {});
    if (!parent.result.ok) throw new Error("parent create failed");
    const parentId = (parent.result.value as { sessionId: string }).sessionId;

    const child = await dispatchFaceMethod(runtime, "session.create", "c", {
      parentSessionId: parentId,
      label: "oneshot",
      mode: "one-shot",
    });
    if (!child.result.ok) throw new Error("child create failed");
    const childId = (child.result.value as { sessionId: string }).sessionId;

    store.append(childId, {
      type: "assistant/message",
      ts: 1,
      turnId: "t1",
      stepId: "s1",
      content: "干员回传测试OK",
    });

    runtime.onSessionDrainStatus(childId, false);
    await new Promise<void>((resolve) => {
      queueMicrotask(() => queueMicrotask(resolve));
    });

    expect(admits).toHaveLength(1);
    expect(admits[0]).toMatchObject({
      sessionId: parentId,
      delivery: "steer",
    });
    expect(wakes).not.toContain(parentId);
  });

  it("steers one-shot children on idle (single-channel handoff)", async () => {
    const store = createMemorySessionStore();
    const admits: string[] = [];
    const wakes: string[] = [];
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: {
        wake(sessionId: string) {
          wakes.push(sessionId);
        },
        async cancel() {},
        isActive() {
          return false;
        },
      },
      resolveAgent: async (sessionId) =>
        ({
          admit: (content, opts) => {
            admits.push(String(content));
            return admitPrompt(store, sessionId, content, opts);
          },
          pendingAdmits: () => [],
          continueTurn: async () => ({}) as never,
          run: async () => ({}) as never,
          isBusy: () => false,
          abort() {},
          setApprovalHandler() {},
        }) as never,
    });

    const parent = await dispatchFaceMethod(runtime, "session.create", "p", {});
    if (!parent.result.ok) throw new Error("parent create failed");
    const parentId = (parent.result.value as { sessionId: string }).sessionId;

    const child = await dispatchFaceMethod(runtime, "session.create", "c", {
      parentSessionId: parentId,
      mode: "one-shot",
      label: "worker",
    });
    if (!child.result.ok) throw new Error("child create failed");
    const childId = (child.result.value as { sessionId: string }).sessionId;

    store.append(childId, {
      type: "assistant/message",
      ts: 1,
      turnId: "t1",
      stepId: "s1",
      content: "one-shot answer",
    });

    runtime.onSessionDrainStatus(childId, false);
    await new Promise<void>((resolve) => {
      queueMicrotask(() => queueMicrotask(resolve));
    });

    expect(admits).toHaveLength(1);
    expect(admits[0]).toContain("one-shot answer");
    expect(wakes).toContain(parentId);
  });

  it("one-shot interrupt still couriers a stop notice (not silent suppress)", async () => {
    const store = createMemorySessionStore();
    const admits: string[] = [];
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: idleFaceDrain,
      resolveAgent: async (sessionId) =>
        ({
          admit: (content) => {
            admits.push(String(content));
            return admitPrompt(store, sessionId, content);
          },
          pendingAdmits: () => [],
          continueTurn: async () => ({}) as never,
          run: async () => ({}) as never,
          isBusy: () => true,
          abort() {},
          setApprovalHandler() {},
        }) as never,
    });

    const parent = await dispatchFaceMethod(runtime, "session.create", "p", {});
    if (!parent.result.ok) throw new Error("parent create failed");
    const parentId = (parent.result.value as { sessionId: string }).sessionId;
    const child = await dispatchFaceMethod(runtime, "session.create", "c", {
      parentSessionId: parentId,
      mode: "one-shot",
      label: "worker",
    });
    if (!child.result.ok) throw new Error("child create failed");
    const childId = (child.result.value as { sessionId: string }).sessionId;

    store.append(childId, {
      type: "assistant/message",
      ts: 1,
      turnId: "t1",
      stepId: "s1",
      content: "partial before kill",
      interrupted: true,
    });

    runtime.notifyOwnedSubagentStopped(childId, "parent");
    await new Promise<void>((resolve) => {
      queueMicrotask(() => queueMicrotask(resolve));
    });
    expect(admits).toHaveLength(1);
    expect(admits[0]).toContain("interrupted by the parent");
    expect(admits[0]).toContain("partial before kill");

    // Idle after interrupt must not also fire a "finished a turn" notice.
    runtime.onSessionDrainStatus(childId, false);
    await new Promise<void>((resolve) => {
      queueMicrotask(() => queueMicrotask(resolve));
    });
    expect(admits).toHaveLength(1);
  });

  it("steers after a one-shot is promoted to continuable", async () => {
    const store = createMemorySessionStore();
    const admits: string[] = [];
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: idleFaceDrain,
      resolveAgent: async (sessionId) =>
        ({
          admit: (content, opts) => {
            admits.push(String(content));
            return admitPrompt(store, sessionId, content, opts);
          },
          pendingAdmits: () => [],
          continueTurn: async () => ({}) as never,
          run: async () => ({}) as never,
          isBusy: () => true,
          abort() {},
          setApprovalHandler() {},
        }) as never,
    });

    const parent = await dispatchFaceMethod(runtime, "session.create", "p", {});
    if (!parent.result.ok) throw new Error("parent create failed");
    const parentId = (parent.result.value as { sessionId: string }).sessionId;

    const child = await dispatchFaceMethod(runtime, "session.create", "c", {
      parentSessionId: parentId,
      mode: "one-shot",
      label: "worker",
    });
    if (!child.result.ok) throw new Error("child create failed");
    const childId = (child.result.value as { sessionId: string }).sessionId;

    expect(runtime.subagents.promoteToContinuable(childId)?.mode).toBe(
      "continuable",
    );
    store.append(childId, {
      type: "assistant/message",
      ts: 1,
      turnId: "t1",
      stepId: "s1",
      content: "late body after wait gave up",
    });
    runtime.onSessionDrainStatus(childId, false);
    await new Promise<void>((resolve) => {
      queueMicrotask(() => queueMicrotask(resolve));
    });

    expect(admits).toHaveLength(1);
    expect(admits[0]).toContain("late body after wait gave up");
  });

  it("drops stale in-flight idle notify after child re-enters drain (no dup)", async () => {
    const store = createMemorySessionStore();
    const admits: string[] = [];
    let releaseParent!: () => void;
    const parentGate = new Promise<void>((resolve) => {
      releaseParent = resolve;
    });
    let resolveCalls = 0;
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: idleFaceDrain,
      resolveAgent: async (sessionId) => {
        resolveCalls += 1;
        if (resolveCalls === 1) await parentGate;
        return {
          admit: (content, opts) => {
            admits.push(String(content));
            return admitPrompt(store, sessionId, content, opts);
          },
          pendingAdmits: () => [],
          continueTurn: async () => ({}) as never,
          run: async () => ({}) as never,
          isBusy: () => true,
          abort() {},
          setApprovalHandler() {},
        } as never;
      },
    });

    const parent = await dispatchFaceMethod(runtime, "session.create", "p", {});
    if (!parent.result.ok) throw new Error("parent create failed");
    const parentId = (parent.result.value as { sessionId: string }).sessionId;
    const child = await dispatchFaceMethod(runtime, "session.create", "c", {
      parentSessionId: parentId,
      label: "research",
    });
    if (!child.result.ok) throw new Error("child create failed");
    const childId = (child.result.value as { sessionId: string }).sessionId;

    store.append(childId, {
      type: "assistant/message",
      ts: 1,
      turnId: "t1",
      stepId: "s1",
      content: "first-idle-body",
    });
    runtime.onSessionDrainStatus(childId, false);
    // Quick re-wake before the first resolveAgent settles.
    runtime.onSessionDrainStatus(childId, true);
    store.append(childId, {
      type: "assistant/message",
      ts: 2,
      turnId: "t2",
      stepId: "s2",
      content: "second-idle-body",
    });
    runtime.onSessionDrainStatus(childId, false);

    releaseParent();

    await new Promise<void>((resolve) => {
      queueMicrotask(() => queueMicrotask(() => queueMicrotask(resolve)));
    });

    expect(admits).toHaveLength(1);
    expect(admits[0]).toContain("second-idle-body");
    expect(admits[0]).not.toContain("first-idle-body");
  });

  it("retries once when resolveAgent fails on the same idle stretch", async () => {
    const store = createMemorySessionStore();
    const admits: string[] = [];
    let attempts = 0;
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: idleFaceDrain,
      resolveAgent: async (sessionId) => {
        attempts += 1;
        if (attempts === 1) throw new Error("transient resolve fail");
        return {
          admit: (content, opts) => {
            admits.push(String(content));
            return admitPrompt(store, sessionId, content, opts);
          },
          pendingAdmits: () => [],
          continueTurn: async () => ({}) as never,
          run: async () => ({}) as never,
          isBusy: () => false,
          abort() {},
          setApprovalHandler() {},
        } as never;
      },
    });

    const parent = await dispatchFaceMethod(runtime, "session.create", "p", {});
    if (!parent.result.ok) throw new Error("parent create failed");
    const parentId = (parent.result.value as { sessionId: string }).sessionId;
    const child = await dispatchFaceMethod(runtime, "session.create", "c", {
      parentSessionId: parentId,
      label: "research",
    });
    if (!child.result.ok) throw new Error("child create failed");
    const childId = (child.result.value as { sessionId: string }).sessionId;

    store.append(childId, {
      type: "assistant/message",
      ts: 1,
      turnId: "t1",
      stepId: "s1",
      content: "recovered-body",
    });
    runtime.onSessionDrainStatus(childId, false);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });

    expect(attempts).toBe(2);
    expect(admits).toHaveLength(1);
    expect(admits[0]).toContain("recovered-body");
  });

  it("notifies again on a later idle stretch after running:true", async () => {
    const store = createMemorySessionStore();
    const admits: string[] = [];
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: idleFaceDrain,
      resolveAgent: async (sessionId) =>
        ({
          admit: (content, opts) => {
            admits.push(String(content));
            return admitPrompt(store, sessionId, content, opts);
          },
          pendingAdmits: () => [],
          continueTurn: async () => ({}) as never,
          run: async () => ({}) as never,
          isBusy: () => true,
          abort() {},
          setApprovalHandler() {},
        }) as never,
    });

    const parent = await dispatchFaceMethod(runtime, "session.create", "p", {});
    if (!parent.result.ok) throw new Error("parent create failed");
    const parentId = (parent.result.value as { sessionId: string }).sessionId;
    const child = await dispatchFaceMethod(runtime, "session.create", "c", {
      parentSessionId: parentId,
      label: "research",
    });
    if (!child.result.ok) throw new Error("child create failed");
    const childId = (child.result.value as { sessionId: string }).sessionId;

    store.append(childId, {
      type: "assistant/message",
      ts: Date.now() - 5_000,
      turnId: "t1",
      stepId: "s1",
      content: "turn-a",
    });
    runtime.onSessionDrainStatus(childId, false);
    await new Promise<void>((resolve) => {
      queueMicrotask(() => queueMicrotask(resolve));
    });
    expect(admits).toHaveLength(1);

    runtime.onSessionDrainStatus(childId, true);
    store.append(childId, {
      type: "assistant/message",
      ts: Date.now() + 1,
      turnId: "t2",
      stepId: "s2",
      content: "turn-b",
    });
    runtime.onSessionDrainStatus(childId, false);
    await new Promise<void>((resolve) => {
      queueMicrotask(() => queueMicrotask(resolve));
    });

    expect(admits).toHaveLength(2);
    expect(admits[1]).toContain("turn-b");
  });

  it("suppresses parent steer when interrupt races cancel→idle", async () => {
    const store = createMemorySessionStore();
    const admits: { sessionId: string; content: string }[] = [];
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: idleFaceDrain,
      resolveAgent: async (sessionId) =>
        ({
          admit: (content, opts) => {
            admits.push({ sessionId, content: String(content) });
            return admitPrompt(store, sessionId, content, opts);
          },
          pendingAdmits: () => [],
          continueTurn: async () => ({}) as never,
          run: async () => ({}) as never,
          isBusy: () => true,
          abort() {},
          setApprovalHandler() {},
        }) as never,
    });

    const parent = await dispatchFaceMethod(runtime, "session.create", "p", {});
    if (!parent.result.ok) throw new Error("parent create failed");
    const parentId = (parent.result.value as { sessionId: string }).sessionId;
    const child = await dispatchFaceMethod(runtime, "session.create", "c", {
      parentSessionId: parentId,
      label: "research",
    });
    if (!child.result.ok) throw new Error("child create failed");
    const childId = (child.result.value as { sessionId: string }).sessionId;

    store.append(childId, {
      type: "assistant/message",
      ts: 1,
      turnId: "t1",
      stepId: "s1",
      content: "should not steer after interrupt",
    });

    // interrupt arms suppress *before* cancel drains the child idle.
    const stopped = await dispatchFaceMethod(runtime, "subagent.interrupt", "i", {
      parentSessionId: parentId,
      childSessionId: childId,
      mode: "continuable",
    });
    expect(stopped.result.ok).toBe(true);
    runtime.onSessionDrainStatus(childId, false);
    await new Promise<void>((resolve) => {
      queueMicrotask(() => queueMicrotask(resolve));
    });
    expect(admits).toHaveLength(1);
    expect(admits[0]!.content).toContain("stopped by the user");
    expect(admits[0]!.content).not.toContain("finished a turn");

    // Resume clears suppress; a later natural idle may notify again once the
    // child produces new stretch activity (durable handoff otherwise blocks).
    runtime.onSessionDrainStatus(childId, true);
    store.append(childId, {
      type: "assistant/message",
      ts: Date.now() + 1,
      turnId: "t2",
      stepId: "s2",
      content: "should not steer after interrupt",
    });
    runtime.onSessionDrainStatus(childId, false);
    await new Promise<void>((resolve) => {
      queueMicrotask(() => queueMicrotask(resolve));
    });
    expect(admits).toHaveLength(2);
    expect(admits[1]!.content).toContain("should not steer after interrupt");
  });

  it("parent session.cancel does not abort a delegated worker", async () => {
    // Workers are independent sessions. Parent Stop must not cancel them or
    // suppress a later completion notice.
    const store = createMemorySessionStore();
    const admits: string[] = [];
    const aborts: { sessionId: string; cause: unknown }[] = [];
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: idleFaceDrain,
      resolveAgent: async (sessionId) =>
        ({
          admit: (content) => {
            admits.push(String(content));
            return admitPrompt(store, sessionId, content);
          },
          pendingAdmits: () => [],
          continueTurn: async () => ({}) as never,
          run: async () => ({}) as never,
          isBusy: () => false,
          abort(cause?: unknown) {
            aborts.push({ sessionId, cause });
          },
          setApprovalHandler() {},
        }) as never,
    });

    const parent = await dispatchFaceMethod(runtime, "session.create", "p", {});
    if (!parent.result.ok) throw new Error("parent create failed");
    const parentId = (parent.result.value as { sessionId: string }).sessionId;
    const child = await dispatchFaceMethod(runtime, "session.create", "c", {
      parentSessionId: parentId,
      label: "bg-worker",
    });
    if (!child.result.ok) throw new Error("child create failed");
    const childId = (child.result.value as { sessionId: string }).sessionId;

    store.append(childId, {
      type: "assistant/message",
      ts: 1,
      turnId: "t1",
      stepId: "s1",
      content: "truncated mid-sentence should not steer on parent Stop",
      interrupted: true,
    });

    const cancel = await dispatchFaceMethod(runtime, "session.cancel", "x", {
      sessionId: parentId,
    });
    expect(cancel.result.ok).toBe(true);
    // Cascade runs fire-and-forget; give the child cancel a tick, then simulate
    // the cancel→idle race that used to re-admit a completion notice.
    await new Promise<void>((resolve) => {
      queueMicrotask(() => queueMicrotask(resolve));
    });
    runtime.onSessionDrainStatus(childId, false);
    await new Promise<void>((resolve) => {
      queueMicrotask(() => queueMicrotask(resolve));
    });

    expect(aborts.some((a) => a.sessionId === childId)).toBe(false);
    expect(admits.some((body) => body.includes("finished a turn") || body.includes("bg-worker"))).toBe(
      true,
    );
  });

  it("still steers parent when child ends abnormally without suppress", async () => {
    const store = createMemorySessionStore();
    const admits: string[] = [];
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: idleFaceDrain,
      resolveAgent: async (sessionId) =>
        ({
          admit: (content) => {
            admits.push(String(content));
            return admitPrompt(store, sessionId, content);
          },
          pendingAdmits: () => [],
          continueTurn: async () => ({}) as never,
          run: async () => ({}) as never,
          isBusy: () => false,
          abort() {},
          setApprovalHandler() {},
        }) as never,
    });

    const parent = await dispatchFaceMethod(runtime, "session.create", "p", {});
    if (!parent.result.ok) throw new Error("parent create failed");
    const parentId = (parent.result.value as { sessionId: string }).sessionId;
    const child = await dispatchFaceMethod(runtime, "session.create", "c", {
      parentSessionId: parentId,
      label: "fragile",
    });
    if (!child.result.ok) throw new Error("child create failed");
    const childId = (child.result.value as { sessionId: string }).sessionId;

    store.append(childId, {
      type: "assistant/message",
      ts: 1,
      turnId: "t1",
      stepId: "s1",
      content: "half written before crash",
      interrupted: true,
    });
    store.append(childId, {
      type: "turn/end",
      ts: 2,
      turnId: "t1",
      reason: { kind: "aborted", reason: { kind: "legacy" } },
    });

    runtime.onSessionDrainStatus(childId, false);
    await new Promise<void>((resolve) => {
      queueMicrotask(() => queueMicrotask(resolve));
    });

    expect(admits).toHaveLength(1);
    expect(admits[0]).toContain("ended abnormally");
    expect(admits[0]).toContain("half written before crash");
  });

  it("names the child's actual route in the notice (a quota wall must not be anonymous)", async () => {
    const store = createMemorySessionStore();
    const admits: string[] = [];
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: idleFaceDrain,
      resolveAgent: async (sessionId) =>
        ({
          admit: (content) => {
            admits.push(String(content));
            return admitPrompt(store, sessionId, content);
          },
          pendingAdmits: () => [],
          continueTurn: async () => ({}) as never,
          run: async () => ({}) as never,
          isBusy: () => false,
          abort() {},
          setApprovalHandler() {},
        }) as never,
    });

    const parent = await dispatchFaceMethod(runtime, "session.create", "p", {});
    if (!parent.result.ok) throw new Error("parent create failed");
    const parentId = (parent.result.value as { sessionId: string }).sessionId;
    const child = await dispatchFaceMethod(runtime, "session.create", "c", {
      parentSessionId: parentId,
      label: "metered",
    });
    if (!child.result.ok) throw new Error("child create failed");
    const childId = (child.result.value as { sessionId: string }).sessionId;

    // The route the child actually runs on. The notice must echo this exact
    // pair: a parent told only "ended with error (QUOTA)" cannot name the
    // model it has to move the child off.
    runtime.sessionModels.set(childId, {
      provider: "demo-provider",
      model: "demo-model",
      reasoningEffort: "max",
    });
    store.append(childId, {
      type: "assistant/message",
      ts: 1,
      turnId: "t1",
      stepId: "s1",
      content: "partial work",
      interrupted: true,
    });
    store.append(childId, {
      type: "turn/end",
      ts: 2,
      turnId: "t1",
      reason: {
        kind: "error",
        error: { name: "LlmError", code: "QUOTA" },
      },
    });

    runtime.onSessionDrainStatus(childId, false);
    await new Promise<void>((resolve) => {
      queueMicrotask(() => queueMicrotask(resolve));
    });

    expect(admits).toHaveLength(1);
    expect(admits[0]).toContain("ended with error (QUOTA)");
    expect(admits[0]).toContain("Route: demo-provider/demo-model · effort max");
    expect(admits[0]).toContain("Quota exhausted — do not resend on this route");
  });

  it("does not re-steer completion after Host restart when parent log already has handoff", async () => {
    const store = createMemorySessionStore();
    const admits: string[] = [];
    const makeRuntime = () =>
      createFaceRuntime({
        store,
        workspaceRoot: process.cwd(),
        drain: idleFaceDrain,
        resolveAgent: async (sessionId) =>
          ({
            admit: (content, opts) => {
              admits.push(String(content));
              return admitPrompt(store, sessionId, content, opts);
            },
            pendingAdmits: () => [],
            continueTurn: async () => ({}) as never,
            run: async () => ({}) as never,
            isBusy: () => true,
            abort() {},
            setApprovalHandler() {},
          }) as never,
      });

    const runtime1 = makeRuntime();
    const parent = await dispatchFaceMethod(runtime1, "session.create", "p", {});
    if (!parent.result.ok) throw new Error("parent create failed");
    const parentId = (parent.result.value as { sessionId: string }).sessionId;
    const child = await dispatchFaceMethod(runtime1, "session.create", "c", {
      parentSessionId: parentId,
      label: "research",
    });
    if (!child.result.ok) throw new Error("child create failed");
    const childId = (child.result.value as { sessionId: string }).sessionId;

    const t0 = Date.now() - 30_000;
    store.append(childId, {
      type: "turn/start",
      ts: t0,
      turnId: "t1",
    });
    store.append(childId, {
      type: "assistant/message",
      ts: t0 + 1,
      turnId: "t1",
      stepId: "s1",
      content: "first stretch",
    });
    store.append(childId, {
      type: "turn/end",
      ts: t0 + 2,
      turnId: "t1",
      reason: { kind: "completed" },
    });

    runtime1.onSessionDrainStatus(childId, false);
    await new Promise<void>((resolve) => {
      queueMicrotask(() => queueMicrotask(resolve));
    });
    expect(admits).toHaveLength(1);

    // Simulate Host restart: new runtime, same durable store (memory sets empty).
    const runtime2 = makeRuntime();
    const prior = runtime1.subagents.getByChild(childId);
    if (!prior) throw new Error("missing child link");
    runtime2.subagents.attach({ ...prior });
    runtime2.onSessionDrainStatus(childId, false);
    await new Promise<void>((resolve) => {
      queueMicrotask(() => queueMicrotask(resolve));
    });
    expect(admits).toHaveLength(1);
  });

  it("allows a second completion after a new child turn/start", async () => {
    const store = createMemorySessionStore();
    const admits: string[] = [];
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      drain: idleFaceDrain,
      resolveAgent: async (sessionId) =>
        ({
          admit: (content, opts) => {
            admits.push(String(content));
            return admitPrompt(store, sessionId, content, opts);
          },
          pendingAdmits: () => [],
          continueTurn: async () => ({}) as never,
          run: async () => ({}) as never,
          isBusy: () => true,
          abort() {},
          setApprovalHandler() {},
        }) as never,
    });

    const parent = await dispatchFaceMethod(runtime, "session.create", "p", {});
    if (!parent.result.ok) throw new Error("parent create failed");
    const parentId = (parent.result.value as { sessionId: string }).sessionId;
    const child = await dispatchFaceMethod(runtime, "session.create", "c", {
      parentSessionId: parentId,
      label: "research",
    });
    if (!child.result.ok) throw new Error("child create failed");
    const childId = (child.result.value as { sessionId: string }).sessionId;

    const t1 = Date.now() - 60_000;
    store.append(childId, {
      type: "turn/start",
      ts: t1,
      turnId: "t1",
    });
    store.append(childId, {
      type: "assistant/message",
      ts: t1 + 1,
      turnId: "t1",
      stepId: "s1",
      content: "stretch one",
    });
    runtime.onSessionDrainStatus(childId, false);
    await new Promise<void>((resolve) => {
      queueMicrotask(() => queueMicrotask(resolve));
    });
    expect(admits).toHaveLength(1);

    // New stretch: running clears memory; newer child activity opens a window.
    runtime.onSessionDrainStatus(childId, true);
    const t2 = Date.now() + 5;
    store.append(childId, {
      type: "turn/start",
      ts: t2,
      turnId: "t2",
    });
    store.append(childId, {
      type: "assistant/message",
      ts: t2 + 1,
      turnId: "t2",
      stepId: "s2",
      content: "stretch two",
    });
    runtime.onSessionDrainStatus(childId, false);
    await new Promise<void>((resolve) => {
      queueMicrotask(() => queueMicrotask(resolve));
    });
    expect(admits).toHaveLength(2);
    expect(admits[1]).toContain("stretch two");
  });
});
