import { describe, expect, it } from "vitest";
import { createMemorySessionStore } from "@xrkseek/core-session";
import { createBareFaceRuntime, idleFaceDrain } from "./helpers/bare-runtime.js";
import {
  countSessionsUsingModel,
  noteModelSessionLive,
} from "../src/model-session-cap.js";
import { dispatchFaceMethod } from "../src/dispatch.js";
import { buildSessionStatusSnapshot } from "../src/session-status.js";
import { bindSubagentTools } from "../src/subagent-tools.js";
import { createToolRegistry } from "@xrkseek/core-tools";

describe("subagent model route", () => {
  it("freezes the parent's effective route into the child at spawn", async () => {
    const runtime = createBareFaceRuntime({ store: createMemorySessionStore() });
    const parent = runtime.ensureSession("parent-route");

    const created = await dispatchFaceMethod(runtime, "session.create", "c", {
      parentSessionId: parent,
      label: "child",
    });
    expect(created.result.ok).toBe(true);
    const childId = String(
      (created.result.value as { sessionId: string }).sessionId,
    );

    // The parent never pinned anything. With no routable catalog Face leaves
    // the effective route empty (no DeepSeek hard-pick) and freezes that into
    // the child so a later parent default cannot drift the child.
    expect(runtime.sessionModels.get(parent)).toBeUndefined();
    const childRoute = runtime.sessionModels.get(childId);
    expect(childRoute).toEqual({ provider: "", model: "" });
  });

  it("reports each child's effective route in the catalog and Status", async () => {
    const runtime = createBareFaceRuntime({ store: createMemorySessionStore() });
    const parent = runtime.ensureSession("parent-visible");
    runtime.sessionModels.set(parent, {
      provider: "deepseek",
      model: "deepseek-chat",
    });
    const child = runtime.ensureSession("child-visible");
    runtime.sessionModels.set(child, { provider: "deepseek", model: "deepseek-flash" });
    runtime.subagents.attach({
      parentSessionId: parent,
      childSessionId: child,
      mode: "continuable",
      label: "c",
    });

    const listed = await dispatchFaceMethod(runtime, "subagent.list", "l", {
      parentSessionId: parent,
    });
    expect(listed.result.ok).toBe(true);
    const entries = (
      listed.result.value as { entries: Array<{ id: string; model?: string }> }
    ).entries;
    expect(entries.find((e) => e.id === child)?.model).toBe(
      "deepseek/deepseek-flash",
    );

    const live = buildSessionStatusSnapshot(runtime, parent).subagents.live;
    expect(live.find((row) => row.id === child)?.model).toBe(
      "deepseek/deepseek-flash",
    );

    const tools = createToolRegistry();
    bindSubagentTools(tools, { runtime, parentSessionId: parent });
    const agents = await tools.get("list_agents")!.execute({});
    expect(agents.content).toContain("deepseek/deepseek-flash");
  });

  it("stress: parent model switch leaves a live child on its spawn pin", () => {
    const store = createMemorySessionStore();
    const active = new Set<string>();
    const runtime = createBareFaceRuntime({
      store,
      drain: {
        ...idleFaceDrain,
        isActive(sessionId: string) {
          return active.has(sessionId);
        },
      },
    });
    runtime.settingsNamespaces.ensure("agent-loop").user = {
      maxConcurrentModelSessions: 2,
    };
    const parent = runtime.ensureSession("parent-switch");
    const child = runtime.ensureSession("child-pin");
    runtime.sessionModels.set(parent, {
      provider: "deepseek",
      model: "deepseek-chat",
    });
    runtime.sessionModels.set(child, {
      provider: "deepseek",
      model: "deepseek-flash",
    });
    runtime.subagents.attach({
      parentSessionId: parent,
      childSessionId: child,
      mode: "continuable",
      label: "c",
    });
    active.add(parent);
    active.add(child);
    noteModelSessionLive(runtime, parent, true);
    noteModelSessionLive(runtime, child, true);

    runtime.sessionModels.set(parent, {
      provider: "openai",
      model: "gpt-4o",
    });
    noteModelSessionLive(runtime, parent, true);

    expect(runtime.sessionModels.get(child)).toEqual({
      provider: "deepseek",
      model: "deepseek-flash",
    });
    expect(countSessionsUsingModel(runtime, "openai", "gpt-4o")).toBe(1);
    expect(countSessionsUsingModel(runtime, "deepseek", "deepseek-flash")).toBe(1);
    expect(countSessionsUsingModel(runtime, "deepseek", "deepseek-chat")).toBe(0);
  });
});
