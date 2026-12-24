import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createMemorySessionStore, readSessionEvents } from "@xrkseek/core-session";
import { createToolRegistry } from "@xrkseek/core-tools";
import { createFaceRuntime } from "../src/runtime.js";
import {
  bindSubagentTools,
  childOwnedEvents,
  childResumeHint,
  subagentDepth,
} from "../src/subagent-tools.js";
import {
  formatChildOutcome,
  lastAssistantBodyText,
  lastModelRetryNotice,
} from "../src/adapt/subagent-notice.js";
import { FaceSubagentRegistry } from "../src/subagent-registry.js";
import type { FaceDrain } from "../src/context.js";
import type { AgentHandle } from "@xrkseek/core-agent";
import { ensureImWorkspace } from "../src/im-workspace-ensure.js";
import { IM_WORKSPACE_ID } from "../src/im-workspace.js";
import { noteModelSessionLive } from "../src/model-session-cap.js";

function stubAgent(): AgentHandle {
  return {
    admit(content, options) {
      return {
        admitId: options?.admitId ?? "a",
        sessionId: "s",
        content,
        delivery: options?.delivery ?? "queue",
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

function drain(): FaceDrain {
  return {
    wake() {},
    async cancel() {},
    isActive() {
      return false;
    },
    async run() {},
  };
}

describe("subagent tools", () => {
  it("tracks lineage depth and registers control tools", async () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      productDir: mkdtempSync(path.join(tmpdir(), "xrk-sa-depth-")),
      drain: drain(),
      resolveAgent: async () => stubAgent(),
      defaultAgentPreset: "harness",
    });
    const parent = runtime.ensureSession("parent");
    runtime.sessionAgentPresets.set(parent, "harness");
    const child = runtime.ensureSession("child");
    runtime.sessionAgentPresets.set(child, "harness");
    const grand = runtime.ensureSession("grand");
    runtime.sessionAgentPresets.set(grand, "harness");
    runtime.subagents.attach({
      parentSessionId: parent,
      childSessionId: child,
      mode: "continuable",
      label: "c",
    });
    runtime.subagents.attach({
      parentSessionId: child,
      childSessionId: grand,
      mode: "one-shot",
      label: "g",
    });
    expect(subagentDepth(runtime, parent)).toBe(0);
    expect(subagentDepth(runtime, child)).toBe(1);
    expect(subagentDepth(runtime, grand)).toBe(2);

    // UI/rewind fork lineage must not consume tool depth budget.
    const forked = runtime.ensureSession("forked");
    runtime.subagents.attach({
      parentSessionId: parent,
      childSessionId: forked,
      mode: "fork",
      label: "rewind",
    });
    expect(subagentDepth(runtime, forked)).toBe(0);
    expect(runtime.subagents.listDelegated(parent).map((l) => l.childSessionId)).toEqual([
      child,
    ]);

    const tools = createToolRegistry();
    bindSubagentTools(tools, { runtime, parentSessionId: parent });
    expect(tools.get("subagent")).toBeTruthy();
    // Parallel sibling `subagent` calls in one turn must not serialize as
    // exclusive barriers (Status otherwise shows only one running).
    expect(tools.get("subagent")!.isConcurrencySafe?.({})).toBe(true);
    expect(tools.get("list_agents")).toBeTruthy();
    expect(tools.get("send_message")).toBeTruthy();
    expect(tools.get("team_graph")).toBeTruthy();
    expect(tools.get("followup_task")).toBeTruthy();
    expect(tools.get("wait_agent")).toBeTruthy();
    expect(tools.get("interrupt_agent")).toBeTruthy();
    expect(tools.get("close_agent")).toBeTruthy();
    expect(tools.get("ralph")).toBeTruthy();

    const listOut = await tools.get("list_agents")!.execute({});
    expect(listOut.content).toMatch(/quota .+ sessions /);
    expect(listOut.content).toContain(child);
    // parent_inbox is the one signal the retired `analytics` tool owned.
    expect(listOut.content).toMatch(/parent_inbox queue=0 steer=0/);

    const linked = await tools.get("team_graph")!.execute({
      action: "link",
      from: parent,
      to: child,
      label: "pair",
    });
    expect(linked.isError).not.toBe(true);
    const viewed = await tools.get("team_graph")!.execute({ action: "view" });
    expect(viewed.content).toMatch(/team graph/);
    expect(viewed.content).toContain(child);
    expect(viewed.content).toMatch(/d=1/);
    const neighbors = await tools.get("team_graph")!.execute({
      action: "neighbors",
      node_id: parent,
      kind: "peer",
    });
    expect(neighbors.content).toContain(child);

    const waitBad = await tools.get("wait_agent")!.execute({
      agent_id: "missing",
    });
    expect(waitBad.isError).toBe(true);

    // Already-idle child with no completed turn must not look like success
    // (dispose / never-started used to report "completed" with no isError).
    const waitIdle = await tools.get("wait_agent")!.execute({
      agent_id: child,
      timeout_ms: 1000,
    });
    expect(waitIdle.isError).toBe(true);
    expect(waitIdle.content).toMatch(/wait_agent ended without a completed turn/);

    // Depth is informational only; spawn still works under the model cap.
    const deeper = createToolRegistry();
    bindSubagentTools(deeper, {
      runtime,
      parentSessionId: grand,
    });
    expect(deeper.get("subagent")).toBeTruthy();
  });

  it("refuses spawn when the model session route is full", async () => {
    const store = createMemorySessionStore();
    const active = new Set<string>();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      productDir: mkdtempSync(path.join(tmpdir(), "xrk-sa-active-")),
      drain: {
        wake() {},
        async cancel() {},
        isActive(sessionId: string) {
          return active.has(sessionId);
        },
        async run() {},
      },
      resolveAgent: async () => stubAgent(),
      defaultAgentPreset: "harness",
    });
    runtime.settingsNamespaces.ensure("agent-loop").user = {
      maxConcurrentModelSessions: 2,
    };
    const parent = runtime.ensureSession("parent");
    runtime.sessionAgentPresets.set(parent, "harness");
    runtime.sessionModels.set(parent, {
      provider: "deepseek",
      model: "deepseek-flash",
    });
    const childA = runtime.ensureSession("child-a");
    const childB = runtime.ensureSession("child-b");
    runtime.sessionModels.set(childA, {
      provider: "deepseek",
      model: "deepseek-flash",
    });
    runtime.sessionModels.set(childB, {
      provider: "deepseek",
      model: "deepseek-flash",
    });
    runtime.subagents.attach({
      parentSessionId: parent,
      childSessionId: childA,
      mode: "continuable",
      label: "a",
    });
    runtime.subagents.attach({
      parentSessionId: parent,
      childSessionId: childB,
      mode: "continuable",
      label: "b",
    });
    active.add(childA);
    active.add(childB);
    noteModelSessionLive(runtime, childA, true);
    noteModelSessionLive(runtime, childB, true);

    const tools = createToolRegistry();
    bindSubagentTools(tools, {
      runtime,
      parentSessionId: parent,
    });
    const out = await tools.get("subagent")!.execute({ prompt: "third" });
    expect(out.isError).toBe(true);
    expect(out.content).toMatch(/model session cap/);
  });

  it("refuses spawn when the session badge has subagents off", async () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      productDir: mkdtempSync(path.join(tmpdir(), "xrk-sa-frugal-")),
      drain: drain(),
      resolveAgent: async () => stubAgent(),
      defaultAgentPreset: "frugal",
    });
    const parent = runtime.ensureSession("parent");
    runtime.sessionAgentPresets.set(parent, "frugal");
    const tools = createToolRegistry();
    // Simulate a stale AgentHandle that still carries the tool.
    bindSubagentTools(tools, { runtime, parentSessionId: parent });
    const out = await tools.get("subagent")!.execute({ prompt: "nope" });
    expect(out.isError).toBe(true);
    expect(out.content).toMatch(/subagents off/);
    expect(out.content).toMatch(/frugal/);
  });

  it("advertises provider/model pin fields on the subagent tool schema", () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      productDir: mkdtempSync(path.join(tmpdir(), "xrk-sa-model-schema-")),
      drain: drain(),
      resolveAgent: async () => stubAgent(),
      defaultAgentPreset: "harness",
    });
    const parent = runtime.ensureSession("parent");
    runtime.sessionAgentPresets.set(parent, "harness");
    const tools = createToolRegistry();
    bindSubagentTools(tools, { runtime, parentSessionId: parent });
    const def = tools.get("subagent")!;
    const props = (def.parameters as { properties: Record<string, unknown> }).properties;
    expect(props.provider).toBeTruthy();
    expect(props.model).toBeTruthy();
    expect(props.reasoning_effort).toBeTruthy();
    expect(
      (props.provider as { description?: string }).description,
    ).toMatch(/provider/i);
    // Live roster stays on collab board / team_list result — not in tools[].
    expect(def.dynamicSchema?.()?.description).toContain("collab board");
    expect(def.dynamicSchema?.()?.description).not.toContain("mem_seed_researcher");
  });

  it("wait_agent soft-detaches when the wait budget ends while children still run", async () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      productDir: mkdtempSync(path.join(tmpdir(), "xrk-sa-budget-")),
      drain: {
        wake() {},
        async cancel() {},
        isActive() {
          return true;
        },
        async run() {
          await new Promise(() => {});
        },
      },
      resolveAgent: async () => stubAgent(),
      defaultAgentPreset: "harness",
    });
    const parent = runtime.ensureSession("parent");
    runtime.sessionAgentPresets.set(parent, "harness");
    const child = runtime.ensureSession("child");
    runtime.subagents.attach({
      parentSessionId: parent,
      childSessionId: child,
      mode: "one-shot",
      label: "c",
    });

    const tools = createToolRegistry();
    bindSubagentTools(tools, { runtime, parentSessionId: parent });
    const out = await tools.get("wait_agent")!.execute({
      agent_id: child,
      timeout_ms: 40,
    });
    const text = String(out.content);
    expect(out.isError).toBeFalsy();
    expect(text).toMatch(/wait budget ended|detached/i);
    expect(text).toContain("steer handoff");
    expect(runtime.subagents.getByChild(child)?.mode).toBe("continuable");
  });

  it("wait_agent soft-detaches on session.yieldWait (children keep running)", async () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      productDir: mkdtempSync(path.join(tmpdir(), "xrk-sa-yield-")),
      drain: {
        wake() {},
        async cancel() {},
        isActive() {
          return true;
        },
        async run() {
          await new Promise(() => {});
        },
      },
      resolveAgent: async () => stubAgent(),
      defaultAgentPreset: "harness",
    });
    const parent = runtime.ensureSession("parent");
    runtime.sessionAgentPresets.set(parent, "harness");
    const child = runtime.ensureSession("child");
    runtime.subagents.attach({
      parentSessionId: parent,
      childSessionId: child,
      mode: "one-shot",
      label: "c",
    });

    const tools = createToolRegistry();
    bindSubagentTools(tools, { runtime, parentSessionId: parent });
    const waitPromise = tools.get("wait_agent")!.execute({
      agent_id: child,
      timeout_ms: 30_000,
    });
    // Yield after the wait body has attached to the hub.
    for (let i = 0; i < 50 && !runtime.waitYield.isAttached(parent); i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(runtime.waitYield.isAttached(parent)).toBe(true);
    expect(runtime.waitYield.yield(parent)).toBe(true);

    const out = await waitPromise;
    const text = String(out.content);
    expect(text).toMatch(/detached/);
    expect(text).toContain("steer handoff");
    expect(out.isError).toBeFalsy();
    // one-shot promoted so courier can still report back
    expect(runtime.subagents.getByChild(child)?.mode).toBe("continuable");
  });

  it("wait_agent reports status only (answer via steer handoff)", async () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      productDir: mkdtempSync(path.join(tmpdir(), "xrk-sa-status-")),
      drain: drain(),
      resolveAgent: async () => stubAgent(),
      defaultAgentPreset: "harness",
    });
    const parent = runtime.ensureSession("parent");
    runtime.sessionAgentPresets.set(parent, "harness");
    const child = runtime.ensureSession("child");
    runtime.subagents.attach({
      parentSessionId: parent,
      childSessionId: child,
      mode: "continuable",
      label: "c",
    });
    const fat = "结论段落。".repeat(4_000);
    store.append(child, {
      type: "assistant/message",
      ts: Date.now(),
      turnId: "t1",
      stepId: "s1",
      content: fat,
    } as never);

    const tools = createToolRegistry();
    bindSubagentTools(tools, { runtime, parentSessionId: parent });
    const out = await tools.get("wait_agent")!.execute({
      agent_id: child,
      timeout_ms: 1_000,
    });
    const text = String(out.content);
    expect(text).toMatch(/wait_agent/);
    expect(text).toContain("steer handoff");
    expect(text).not.toContain(fat.slice(0, 40));
    expect(text).not.toContain("read_file");
  });

  it("wait_agent does not inline a short child answer", async () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      productDir: mkdtempSync(path.join(tmpdir(), "xrk-sa-short-")),
      drain: drain(),
      resolveAgent: async () => stubAgent(),
      defaultAgentPreset: "harness",
    });
    const parent = runtime.ensureSession("parent");
    runtime.sessionAgentPresets.set(parent, "harness");
    const child = runtime.ensureSession("child");
    runtime.subagents.attach({
      parentSessionId: parent,
      childSessionId: child,
      mode: "continuable",
      label: "c",
    });
    store.append(child, {
      type: "assistant/message",
      ts: Date.now(),
      turnId: "t1",
      stepId: "s1",
      content: "结论只有一行。",
    } as never);

    const tools = createToolRegistry();
    bindSubagentTools(tools, { runtime, parentSessionId: parent });
    const out = await tools.get("wait_agent")!.execute({
      agent_id: child,
      timeout_ms: 1_000,
    });
    expect(String(out.content)).not.toContain("结论只有一行。");
    expect(String(out.content)).toContain("steer handoff");
  });

  it("refuses a task_id another child already owns", async () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      productDir: mkdtempSync(path.join(tmpdir(), "xrk-sa-taskid-")),
      drain: drain(),
      resolveAgent: async () => stubAgent(),
      defaultAgentPreset: "harness",
    });
    const parent = runtime.ensureSession("parent");
    runtime.sessionAgentPresets.set(parent, "harness");
    const first = runtime.ensureSession("child-a");
    runtime.agentTeamTasks.open({
      parentSessionId: parent,
      title: "first",
      childSessionId: first,
      taskId: "shared-id",
    });

    const tools = createToolRegistry();
    bindSubagentTools(tools, { runtime, parentSessionId: parent });
    const out = await tools.get("subagent")!.execute({
      prompt: "second child",
      task_id: "shared-id",
    });
    expect(out.isError).toBe(true);
    expect(out.content).toMatch(/already bound to child/);
    // Refused before allocation: no child session was created for it.
    expect(store.list().sort()).toEqual([parent, first].sort());
  });

  it("detach drops the link so a discarded spawn leaves no catalog entry", () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      productDir: mkdtempSync(path.join(tmpdir(), "xrk-sa-detach-")),
      drain: drain(),
      resolveAgent: async () => stubAgent(),
      defaultAgentPreset: "harness",
    });
    const parent = runtime.ensureSession("parent");
    const child = runtime.ensureSession("child");
    runtime.subagents.attach({
      parentSessionId: parent,
      childSessionId: child,
      mode: "continuable",
      label: "c",
    });
    expect(runtime.subagents.listDelegated(parent)).toHaveLength(1);
    expect(runtime.subagents.detach(child)).toBe(true);
    expect(runtime.subagents.listDelegated(parent)).toHaveLength(0);
    expect(runtime.subagents.getByChild(child)).toBeUndefined();
    // Idempotent: a second detach is a no-op, not a throw.
    expect(runtime.subagents.detach(child)).toBe(false);
  });

  it("round-trips the seed boundary through the registry sidecar", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "xrk-sa-seed-persist-"));
    try {
      const file = path.join(dir, "subagents.json");
      const first = new FaceSubagentRegistry(file);
      first.attach({
        parentSessionId: "p",
        childSessionId: "c",
        mode: "continuable",
        label: "seeded",
      });
      first.setSeedEventCount("c", 42);
      const reloaded = new FaceSubagentRegistry(file);
      expect(reloaded.getByChild("c")?.seedEventCount).toBe(42);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("promotes a live one-shot to continuable and persists the mode", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "xrk-sa-promote-"));
    try {
      const file = path.join(dir, "subagents.json");
      const reg = new FaceSubagentRegistry(file);
      reg.attach({
        parentSessionId: "p",
        childSessionId: "c",
        mode: "one-shot",
        label: "worker",
      });
      expect(reg.promoteToContinuable("c")?.mode).toBe("continuable");
      // Idempotent for already-continuable.
      expect(reg.promoteToContinuable("c")?.mode).toBe("continuable");
      expect(new FaceSubagentRegistry(file).getByChild("c")?.mode).toBe(
        "continuable",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("round-trips the spawn role so tool projection survives a restart", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "xrk-sa-role-persist-"));
    try {
      const file = path.join(dir, "subagents.json");
      const first = new FaceSubagentRegistry(file);
      first.attach({
        parentSessionId: "p",
        childSessionId: "c",
        mode: "one-shot",
        label: "review",
        role: "reviewer",
      });
      expect(new FaceSubagentRegistry(file).getByChild("c")?.role).toBe(
        "reviewer",
      );

      // A corrupt / unknown persisted role degrades to "no projection"
      // instead of throwing at registry load.
      const bad = path.join(dir, "bad.json");
      writeFileSync(
        bad,
        JSON.stringify({
          links: [
            {
              parentSessionId: "p",
              childSessionId: "x",
              mode: "one-shot",
              label: "x",
              role: "wizard",
            },
          ],
        }),
        "utf8",
      );
      expect(new FaceSubagentRegistry(bad).getByChild("x")?.role).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("salvages a timed-out child's answer and names the resume verbs", () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      productDir: mkdtempSync(path.join(tmpdir(), "xrk-sa-salvage-")),
      drain: drain(),
      resolveAgent: async () => stubAgent(),
      defaultAgentPreset: "harness",
    });
    const parent = runtime.ensureSession("parent");
    runtime.sessionAgentPresets.set(parent, "harness");
    const child = runtime.ensureSession("child");
    runtime.sessionAgentPresets.set(child, "harness");
    runtime.subagents.attach({
      parentSessionId: parent,
      childSessionId: child,
      mode: "continuable",
      label: "c",
    });
    // Seeded parent prefix plus the child's own answer: only the latter counts.
    store.append(child, {
      type: "assistant/message",
      ts: Date.now(),
      turnId: "parent-turn",
      stepId: "p1",
      content: "父会话上一轮的回答",
    } as never);
    runtime.subagents.setSeedEventCount(child, store.get(child).events.length);
    store.append(child, {
      type: "assistant/message",
      ts: Date.now() + 1,
      turnId: "child-turn",
      stepId: "c1",
      content: "子代理在超时前写完的结论",
    } as never);

    expect(lastAssistantBodyText(childOwnedEvents(runtime, child))).toBe(
      "子代理在超时前写完的结论",
    );

    const hint = childResumeHint(child);
    expect(hint).toContain("session_read");
    expect(hint).toContain("followup_task");
    expect(hint).toContain("wait_agent");
    expect(hint).toContain(child);

    // A child that never answered has nothing to salvage: cancel stays right.
    const mute = runtime.ensureSession("mute");
    runtime.subagents.attach({
      parentSessionId: parent,
      childSessionId: mute,
      mode: "continuable",
      label: "m",
    });
    expect(lastAssistantBodyText(childOwnedEvents(runtime, mute))).toBe("");
  });

  it("foreground wait timeout stays status-only (answer via later steer)", async () => {
    const store = createMemorySessionStore();
    const fat = "超时前长答。".repeat(4_000);
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      productDir: mkdtempSync(path.join(tmpdir(), "xrk-sa-timeout-steer-")),
      drain: {
        wake() {},
        async cancel() {},
        isActive() {
          return true;
        },
        // Join hangs so the foreground wait hits its deadline; the child's
        // answer is already on disk — courier delivers it as steer, not in
        // the tool result (single-channel report-back).
        async run(sessionId: string) {
          store.append(sessionId, {
            type: "assistant/message",
            ts: Date.now(),
            turnId: "t1",
            stepId: "s1",
            content: fat,
          } as never);
          await new Promise(() => {});
        },
      },
      resolveAgent: async () => stubAgent(),
      defaultAgentPreset: "harness",
    });
    const parent = runtime.ensureSession("parent");
    runtime.sessionAgentPresets.set(parent, "harness");
    const tools = createToolRegistry();
    bindSubagentTools(tools, {
      runtime,
      parentSessionId: parent,
      foregroundWaitMs: 40,
    });
    const out = await tools.get("subagent")!.execute({
      prompt: "write a long answer",
      run_in_background: false,
    });
    // Soft-detach: still-running timeout is not isError (avoids list_agents polls).
    expect(out.isError).toBeFalsy();
    const text = String(out.content);
    expect(text).toMatch(/timed out waiting/i);
    expect(text).toContain("child still running");
    expect(text).toContain("steer");
    expect(text).not.toContain(fat.slice(0, 40));
    // Foreground one-shot must promote so a later idle still steers.
    const children = runtime.subagents.listDelegated(parent);
    expect(children).toHaveLength(1);
    expect(children[0]!.mode).toBe("continuable");
  });

  it("tells a rate-limited child apart from a wedged one", () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      productDir: mkdtempSync(path.join(tmpdir(), "xrk-sa-retry-")),
      drain: drain(),
      resolveAgent: async () => stubAgent(),
      defaultAgentPreset: "harness",
    });
    const parent = runtime.ensureSession("parent");
    runtime.sessionAgentPresets.set(parent, "harness");
    const child = runtime.ensureSession("child");
    runtime.sessionAgentPresets.set(child, "harness");
    runtime.subagents.attach({
      parentSessionId: parent,
      childSessionId: child,
      mode: "continuable",
      label: "c",
    });
    store.append(child, {
      type: "llm/retry",
      ts: Date.now(),
      turnId: "t1",
      stepId: "s1",
      retryId: "r1",
      retry: 3,
      maxRetries: 5,
      delayMs: 12_000,
      mode: "normal",
      failure: { message: "rate limited", code: "RATE_LIMIT", status: 429 },
      provider: "test-provider",
    } as never);

    const notice = lastModelRetryNotice(childOwnedEvents(runtime, child));
    expect(notice).toContain("3/5");
    expect(notice).toContain("RATE_LIMIT");
    expect(notice).toContain("status 429");
    expect(notice).toContain("12s backoff");

    // Once the backoff elapsed the retry is history, not a live diagnosis.
    store.append(child, {
      type: "llm/retry-started",
      ts: Date.now() + 1,
      turnId: "t1",
      stepId: "s1",
      retryId: "r1",
      retry: 3,
    } as never);
    expect(lastModelRetryNotice(childOwnedEvents(runtime, child))).toBeUndefined();
  });

  it("separates a finished child from one the parent wait cut off", () => {
    const store = createMemorySessionStore();
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      productDir: mkdtempSync(path.join(tmpdir(), "xrk-sa-outcome-")),
      drain: drain(),
      resolveAgent: async () => stubAgent(),
      defaultAgentPreset: "harness",
    });
    const parent = runtime.ensureSession("parent");
    runtime.sessionAgentPresets.set(parent, "harness");
    const done = runtime.ensureSession("done");
    const killed = runtime.ensureSession("killed");
    const open = runtime.ensureSession("open");

    const now = 1_800_000_000_000;
    store.append(done, {
      type: "turn/end",
      ts: now - 5_000,
      turnId: "t1",
      reason: { kind: "completed" },
    } as never);
    store.append(killed, {
      type: "turn/end",
      ts: now - 120_000,
      turnId: "t2",
      reason: { kind: "aborted", reason: { kind: "parent" } },
    } as never);
    store.append(open, {
      type: "assistant/chunk",
      ts: now - 30_000,
      turnId: "t3",
      stepId: "s1",
      kind: "text",
      text: "still working",
    } as never);

    expect(formatChildOutcome(readSessionEvents(store, done), now)).toMatch(
      /^finished/,
    );
    expect(formatChildOutcome(readSessionEvents(store, killed), now)).toBe(
      "aborted by parent · last event 2m ago",
    );
    expect(formatChildOutcome(readSessionEvents(store, open), now)).toBe(
      "turn still open · last event 30s ago",
    );
  });

  it("spawns into workspace_id with harness badge from an IM parent", async () => {
    const codingRoot = mkdtempSync(path.join(tmpdir(), "xrk-sa-im-code-"));
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-sa-im-home-"));
    try {
      const store = createMemorySessionStore();
      const runtime = createFaceRuntime({
        store,
        workspaceRoot: process.cwd(),
        productDir,
        drain: drain(),
        resolveAgent: async () => stubAgent(),
        defaultAgentPreset: "harness",
      });
      const { workspace: coding } = runtime.workspaces.create(codingRoot);
      await ensureImWorkspace(runtime);
      const parent = runtime.ensureSession("im-parent");
      runtime.workspaces.attachSession(parent, IM_WORKSPACE_ID);
      runtime.sessionAgentPresets.set(parent, "im");
      expect(runtime.workspaces.workspaceIdOf(parent)).toBe(IM_WORKSPACE_ID);

      const tools = createToolRegistry();
      bindSubagentTools(tools, { runtime, parentSessionId: parent });
      const props = (tools.get("subagent")!.parameters as {
        properties: Record<string, unknown>;
      }).properties;
      expect(props.workspace_id).toBeTruthy();
      expect(props.cwd).toBeTruthy();
      expect(props.agent_preset).toBeTruthy();

      const refused = await tools.get("subagent")!.execute({
        prompt: "nope",
        workspace_id: coding.workspaceId,
        inherit_context: true,
      });
      expect(refused.isError).toBe(true);
      expect(refused.content).toMatch(/inherit_context=false/);

      const out = await tools.get("subagent")!.execute({
        prompt: "implement the feature",
        workspace_id: coding.workspaceId,
        run_in_background: true,
        description: "coding task",
      });
      expect(out.isError).not.toBe(true);
      const childId = String(out.content).match(/`([^`]+)`/)?.[1];
      expect(childId).toBeTruthy();
      expect(runtime.workspaces.workspaceIdOf(childId!)).toBe(
        coding.workspaceId,
      );
      expect(runtime.sessionAgentPresets.get(childId!)).toBe("harness");
    } finally {
      // Windows can leave a handle briefly open under full-suite load.
      for (const dir of [codingRoot, productDir]) {
        try {
          rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
        } catch {
          /* best-effort temp cleanup */
        }
      }
    }
  });

  it("refuses workspace_id from a coding (non-IM) parent", async () => {
    const codingRoot = mkdtempSync(path.join(tmpdir(), "xrk-sa-code-"));
    const peerRoot = mkdtempSync(path.join(tmpdir(), "xrk-sa-peer-"));
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-sa-home-"));
    try {
      const store = createMemorySessionStore();
      const runtime = createFaceRuntime({
        store,
        workspaceRoot: process.cwd(),
        productDir,
        drain: drain(),
        resolveAgent: async () => stubAgent(),
        defaultAgentPreset: "harness",
      });
      const { workspace: coding } = runtime.workspaces.create(codingRoot);
      const { workspace: peer } = runtime.workspaces.create(peerRoot);
      const parent = runtime.ensureSession("code-parent");
      runtime.workspaces.attachSession(parent, coding.workspaceId);
      runtime.sessionAgentPresets.set(parent, "harness");

      const tools = createToolRegistry();
      bindSubagentTools(tools, { runtime, parentSessionId: parent });
      const out = await tools.get("subagent")!.execute({
        prompt: "elsewhere",
        workspace_id: peer.workspaceId,
        run_in_background: true,
      });
      expect(out.isError).toBe(true);
      expect(out.content).toMatch(/channel_id/);
      expect(out.content).toMatch(/workspace_id\/cwd only allowed from a channel/);
    } finally {
      rmSync(codingRoot, { recursive: true, force: true });
      rmSync(peerRoot, { recursive: true, force: true });
      rmSync(productDir, { recursive: true, force: true });
    }
  });

  it("outsource locale subagent has no member_id / team_graph", async () => {
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-sa-out-locale-"));
    try {
      const store = createMemorySessionStore();
      const runtime = createFaceRuntime({
        store,
        workspaceRoot: process.cwd(),
        productDir,
        drain: drain(),
        resolveAgent: async () => stubAgent(),
        defaultAgentPreset: "harness",
      });
      const parent = runtime.ensureSession("out-parent");
      runtime.sessionAgentPresets.set(parent, "harness");
      const tools = createToolRegistry();
      bindSubagentTools(tools, {
        runtime,
        parentSessionId: parent,
        locale: "outsource",
      });
      expect(tools.get("subagent")).toBeDefined();
      expect(tools.get("team_graph")).toBeUndefined();
      expect(tools.get("list_agents")).toBeDefined();
      const props = (tools.get("subagent")!.parameters as {
        properties: Record<string, unknown>;
      }).properties;
      expect(props.member_id).toBeUndefined();
      expect(props.channel_id).toBeUndefined();
      expect(props.workspace_id).toBeUndefined();
      const refuse = await tools.get("subagent")!.execute({
        prompt: "x",
        member_id: "mem_seed_worker",
        run_in_background: true,
      });
      expect(refuse.isError).toBe(true);
      expect(refuse.content).toMatch(/thin/);
    } finally {
      rmSync(productDir, { recursive: true, force: true });
    }
  });

  it("refuses member_id + channel_id together", async () => {
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-sa-mutex-"));
    try {
      const store = createMemorySessionStore();
      const runtime = createFaceRuntime({
        store,
        workspaceRoot: process.cwd(),
        productDir,
        drain: drain(),
        resolveAgent: async () => stubAgent(),
        defaultAgentPreset: "harness",
      });
      const parent = runtime.ensureSession("mutex-parent");
      runtime.sessionAgentPresets.set(parent, "harness");
      const tools = createToolRegistry();
      bindSubagentTools(tools, { runtime, parentSessionId: parent });
      const out = await tools.get("subagent")!.execute({
        prompt: "both",
        member_id: "mem_seed_worker",
        channel_id: "ws_anything",
        run_in_background: true,
      });
      expect(out.isError).toBe(true);
      expect(out.content).toMatch(/mutually exclusive/);
    } finally {
      rmSync(productDir, { recursive: true, force: true });
    }
  });

  it("refuses protocol-reserve channel_id; wears user outsource desk on parent cwd", async () => {
    const codingRoot = mkdtempSync(path.join(tmpdir(), "xrk-sa-wear-code-"));
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-sa-wear-home-"));
    try {
      const store = createMemorySessionStore();
      const runtime = createFaceRuntime({
        store,
        workspaceRoot: process.cwd(),
        productDir,
        drain: drain(),
        resolveAgent: async () => stubAgent(),
        defaultAgentPreset: "harness",
      });
      const { workspace: coding } = runtime.workspaces.create(codingRoot);
      const parent = runtime.ensureSession("wear-parent");
      runtime.workspaces.attachSession(parent, coding.workspaceId);
      runtime.sessionAgentPresets.set(parent, "harness");

      const tools = createToolRegistry();
      bindSubagentTools(tools, { runtime, parentSessionId: parent });

      const { OPENCODE_COMPAT_WORKSPACE_ID } = await import(
        "../src/channel-workspace.js"
      );
      const reserve = await tools.get("subagent")!.execute({
        prompt: "light",
        channel_id: OPENCODE_COMPAT_WORKSPACE_ID,
        run_in_background: true,
      });
      expect(reserve.isError).toBe(true);
      expect(reserve.content).toMatch(/protocol reserve|add an outsource/);

      const { workspaceCreateChannelFace } = await import(
        "../src/workspace-face.js"
      );
      const minted = await workspaceCreateChannelFace(runtime, {
        title: "轻外包",
        toolSurface: "opencode-compat",
      });
      expect(minted.ok).toBe(true);
      if (!minted.ok) return;
      const channelId = (
        minted.value as { workspace: { workspaceId: string } }
      ).workspace.workspaceId;

      const out = await tools.get("subagent")!.execute({
        prompt: "thin job",
        channel_id: channelId,
        description: "wear-light",
        run_in_background: true,
      });
      expect(out.isError).toBeFalsy();
      const children = runtime.subagents.listDelegated(parent);
      expect(children.length).toBe(1);
      const childId = children[0]!.childSessionId;
      expect(children[0]!.channelWorkspaceId).toBe(channelId);
      expect(children[0]!.memberId).toBeUndefined();
      expect(runtime.workspaces.workspaceIdOf(childId)).toBe(coding.workspaceId);
      // opencode-compat → toolSurfaceProfile.preferPreset (frugal), not shell.
      expect(runtime.sessionAgentPresets.get(childId)).toBe("frugal");
      // Wear paints 外包负责人 look — not cream blob agent fallback.
      expect(children[0]!.appearance?.color).toBe("mint");
      expect(children[0]!.appearance?.kitHeld).toBe("spark");

      const { buildSessionStatusSnapshot } = await import(
        "../src/session-status.js"
      );
      const snap = buildSessionStatusSnapshot(runtime, childId);
      expect(snap.companionBall?.color).toBe("mint");
      expect(snap.delegate?.childSeat).toBe("channel");

      const { resolveSessionInjectProfile } = await import(
        "../src/resolve-inject-profile.js"
      );
      expect(resolveSessionInjectProfile(runtime, childId)).toBe("sandbox-zero");

      const { formatSeatIdentity } = await import("../src/seat-identity.js");
      expect(formatSeatIdentity(runtime, childId)).toMatch(/worn on caller site/);
    } finally {
      rmSync(codingRoot, { recursive: true, force: true });
      rmSync(productDir, { recursive: true, force: true });
    }
  });
});
