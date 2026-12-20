import { describe, expect, it } from "vitest";
import { createToolRegistry, materializeTools } from "@xrkseek/core-tools";
import { createBareFaceRuntime } from "./helpers/bare-runtime.js";
import type { AgentHandle } from "@xrkseek/core-agent";
import { dispatchFaceMethod } from "../src/dispatch.js";
import {
  sessionCreatedByBoss,
} from "../src/session-opener.js";

/**
 * The per-session Face tools that used to be missing whenever Host drove a turn
 * without Face `resolveAgent` (`createDrain` — slash `agent.steer`, cron admits,
 * subagent + job notices, cross-session `thread_message`). Symptom: the model
 * sees them in the system prompt, calls one, and gets `Unknown tool:
 * presence_set`.
 */
const FACE_SESSION_TOOLS = [
  "canvas_delete",
  "canvas_list",
  "canvas_patch",
  "canvas_read",
  "canvas_upsert",
  "get_goal",
  "update_goal",
  "presence_set",
  "team_list",
  "team_save",
  "team_import",
  "team_ready",
  "thread_delete",
  "thread_list",
  "thread_message",
  "workspace_list",
  // workspace_create stays on 向阳 admin — coding 经理席 is create-light.
  "workspace_session_prompt",
];

/** Agent shaped like the Host factory's: tools + a jobs registry. */
function hostShapedAgent(tools: ReturnType<typeof createToolRegistry>): AgentHandle {
  return {
    tools,
    jobs: {
      list: () => [],
      onJobsChanged: () => () => {},
    },
    admit() {},
    pendingAdmits: () => [],
    isBusy: () => false,
    abort() {},
    setApprovalHandler() {},
  } as unknown as AgentHandle;
}

describe("FaceRuntime.bindSessionAgent", () => {
  it("binds the full Face tool set on a Host-resolved agent", () => {
    const runtime = createBareFaceRuntime({ defaultAgentPreset: "harness" });
    const tools = createToolRegistry();
    // Host rebuilds the agent on the drain path — no resolveAgent in sight.
    runtime.bindSessionAgent("sess-host", hostShapedAgent(tools));
    expect(FACE_SESSION_TOOLS.filter((name) => !tools.get(name))).toEqual([]);
  });

  it("keeps minimal badge off peer workspace/thread tools", () => {
    const runtime = createBareFaceRuntime({ defaultAgentPreset: "minimal" });
    const tools = createToolRegistry();
    runtime.bindSessionAgent("sess-min", hostShapedAgent(tools));
    expect(tools.get("workspace_list")).toBeUndefined();
    expect(tools.get("thread_message")).toBeUndefined();
    // PI / minimal = fs+session only — no presence / peer tools.
    expect(tools.get("presence_set")).toBeUndefined();
  });

  it("is idempotent per registry and keeps tool identity (no stale settle)", async () => {
    const runtime = createBareFaceRuntime();
    const tools = createToolRegistry();
    runtime.bindSessionAgent("sess-a", hostShapedAgent(tools));
    const table = materializeTools(tools);
    const presence = tools.get("presence_set");
    const settings = tools.get("settings_get");

    // A second pass (Face resolveAgent after Host's bind) must not re-mint
    // definitions — settle answers "Stale tool call" when identity moves.
    runtime.bindSessionAgent("sess-a", hostShapedAgent(tools));
    expect(tools.get("presence_set")).toBe(presence);
    expect(tools.get("settings_get")).toBe(settings);

    const settled = await table.settle({
      call: {
        id: "c1",
        name: "presence_set",
        arguments: { emotionId: "33", tips: "绑好了" },
      },
    });
    expect(settled.result.content).not.toContain("Stale tool call");
    expect(settled.result.isError).toBeFalsy();
    expect(runtime.presence.get("sess-a")?.emotionId).toBe("33");
  });

  it("subscribes job notices for Host-resolved agents too", () => {
    const runtime = createBareFaceRuntime();
    const tools = createToolRegistry();
    let subscribed = 0;
    const agent = {
      ...hostShapedAgent(tools),
      jobs: {
        list: () => [],
        onJobsChanged: () => {
          subscribed += 1;
          return () => {};
        },
      },
    } as unknown as AgentHandle;

    runtime.bindSessionAgent("sess-jobs", agent);
    expect(subscribed).toBe(1);
    // Re-resolve replaces the subscription, never stacks a second listener.
    runtime.bindSessionAgent("sess-jobs", agent);
    expect(subscribed).toBe(2);
  });

  it("gives peer-collab children ownLane thread tools (not parent pin of peers)", () => {
    const runtime = createBareFaceRuntime({ defaultAgentPreset: "harness" });
    const tools = createToolRegistry();
    runtime.subagents.attach({
      childSessionId: "sess-child",
      parentSessionId: "sess-parent",
      role: "worker",
      status: "idle",
      startedAt: 0,
      mode: "in-process",
      toolSurface: "minimal",
    } as never);
    runtime.bindSessionAgent("sess-child", hostShapedAgent(tools));
    // Own 主线 via todo_write; discovery/mail via list/message — not messageOnly.
    expect(tools.get("thread_upsert")).toBeUndefined();
    expect(tools.get("thread_list")).toBeDefined();
    expect(tools.get("thread_message")).toBeDefined();
    expect(tools.get("team_save")).toBeUndefined();
    expect(tools.get("team_import")).toBeUndefined();
    expect(tools.get("ask")).toBeDefined();
    expect(tools.get("ask_user")).toBeUndefined();
    expect(tools.get("settings_mutate")).toBeUndefined();
    expect(tools.get("canvas_upsert")).toBeUndefined();
    expect(tools.get("propose_skill")).toBeUndefined();
    expect(tools.get("workspace_create")).toBeUndefined();
    expect(tools.get("workspace_list")).toBeUndefined();
    expect(tools.get("workspace_session_prompt")).toBeUndefined();
    expect(tools.get("presence_set")).toBeDefined();
    expect(tools.get("team_list")).toBeDefined();
  });

  it("strips voice tools when seat was opened by another seat (not 老板-created)", async () => {
    const runtime = createBareFaceRuntime({ defaultAgentPreset: "harness" });
    const openerRes = await dispatchFaceMethod(runtime, "session.create", "o", {});
    expect(openerRes.result.ok).toBe(true);
    if (!openerRes.result.ok) return;
    const openerId = (openerRes.result.value as { sessionId: string }).sessionId;
    const coding = runtime.workspaces.create(
      `${runtime.workspaceRoot}/voice-peer`,
    ).workspace;
    const peerRes = await dispatchFaceMethod(runtime, "session.create", "p", {
      workspaceId: coding.workspaceId,
      inheritFrom: openerId,
    });
    expect(peerRes.result.ok).toBe(true);
    if (!peerRes.result.ok) return;
    const peerId = (peerRes.result.value as { sessionId: string }).sessionId;
    expect(sessionCreatedByBoss(runtime, peerId)).toBe(false);
    expect(sessionCreatedByBoss(runtime, openerId)).toBe(true);

    const tools = createToolRegistry();
    tools.register({
      name: "text_to_speech",
      description: "speak",
      parameters: { type: "object", properties: {} },
      execute: async () => ({ content: "ok" }),
    });
    tools.register({
      name: "voice_transcribe",
      description: "listen",
      parameters: { type: "object", properties: {} },
      execute: async () => ({ content: "ok" }),
    });
    runtime.bindSessionAgent(peerId, hostShapedAgent(tools));
    expect(tools.get("text_to_speech")).toBeUndefined();
    expect(tools.get("voice_transcribe")).toBeUndefined();
  });

  it("keeps minimal-badge children off peer thread tools", () => {
    const runtime = createBareFaceRuntime({ defaultAgentPreset: "minimal" });
    const tools = createToolRegistry();
    runtime.subagents.attach({
      childSessionId: "sess-min-child",
      parentSessionId: "sess-min-parent",
      role: "worker",
      status: "idle",
      startedAt: 0,
      mode: "in-process",
      toolSurface: "minimal",
    } as never);
    runtime.bindSessionAgent("sess-min-child", hostShapedAgent(tools));
    expect(tools.get("thread_upsert")).toBeUndefined();
    expect(tools.get("thread_message")).toBeUndefined();
  });

  it("gives custom agent-home identity seats team_list + team_self (not full mint)", () => {
    const runtime = createBareFaceRuntime({ defaultAgentPreset: "harness" });
    const member = runtime.agentRoster.upsertAtScope(
      runtime.workspaces.defaultId(),
      "global",
      {
        name: "Home Scout",
        playbook: "Stay home.",
        role: "worker",
      },
    );
    expect(member).toBeTruthy();
    runtime.sessionIdentities.bind({
      sessionId: "sess-home",
      memberId: member!.id,
      workspaceId: runtime.workspaces.defaultId(),
    });
    const tools = createToolRegistry();
    runtime.bindSessionAgent("sess-home", hostShapedAgent(tools));
    expect(tools.get("team_list")).toBeDefined();
    expect(tools.get("team_self")).toBeDefined();
    expect(tools.get("team_save")).toBeUndefined();
    expect(tools.get("team_import")).toBeUndefined();
    expect(tools.get("team_remove")).toBeUndefined();
  });

  it("catalog seed identity seat is listOnly without team_self", () => {
    const runtime = createBareFaceRuntime({ defaultAgentPreset: "harness" });
    runtime.sessionIdentities.bind({
      sessionId: "sess-catalog-home",
      memberId: "mem_seed_worker",
      workspaceId: runtime.workspaces.defaultId(),
    });
    const tools = createToolRegistry();
    runtime.bindSessionAgent("sess-catalog-home", hostShapedAgent(tools));
    expect(tools.get("team_list")).toBeDefined();
    expect(tools.get("team_self")).toBeUndefined();
    expect(tools.get("team_save")).toBeUndefined();
  });

  it("catalog agent-home without identity is listOnly without team_self", async () => {
    const { mkdirSync } = await import("node:fs");
    const path = await import("node:path");
    const runtime = createBareFaceRuntime({ defaultAgentPreset: "harness" });
    const home = path.join(runtime.productDir!, "agent-homes", "mem_seed_worker");
    mkdirSync(home, { recursive: true });
    const { workspace } = runtime.workspaces.ensureAgentHome({
      absPath: home,
      memberId: "mem_seed_worker",
      title: "施工员",
    });
    runtime.workspaces.attachSession("sess-cron-home", workspace.workspaceId);
    // No sessionIdentities — legacy cron / attach-only.
    const tools = createToolRegistry();
    runtime.bindSessionAgent("sess-cron-home", hostShapedAgent(tools));
    expect(tools.get("team_list")).toBeDefined();
    expect(tools.get("team_self")).toBeUndefined();
    expect(tools.get("team_save")).toBeUndefined();
    expect(tools.get("team_import")).toBeUndefined();
  });

  it("custom agent-home without identity still gets team_self", async () => {
    const { mkdirSync } = await import("node:fs");
    const path = await import("node:path");
    const runtime = createBareFaceRuntime({ defaultAgentPreset: "harness" });
    const member = runtime.agentRoster.upsertAtScope(
      runtime.workspaces.defaultId(),
      "global",
      {
        name: "Cron Scout",
        playbook: "Stay home.",
        role: "worker",
      },
    );
    expect(member).toBeTruthy();
    const home = path.join(runtime.productDir!, "agent-homes", member!.id);
    mkdirSync(home, { recursive: true });
    const { workspace } = runtime.workspaces.ensureAgentHome({
      absPath: home,
      memberId: member!.id,
      title: "Cron Scout",
    });
    runtime.workspaces.attachSession("sess-custom-cron-home", workspace.workspaceId);
    const tools = createToolRegistry();
    runtime.bindSessionAgent("sess-custom-cron-home", hostShapedAgent(tools));
    expect(tools.get("team_list")).toBeDefined();
    expect(tools.get("team_self")).toBeDefined();
    expect(tools.get("team_save")).toBeUndefined();
  });

  it("gives member_id children team_self even when office is off (minimal)", () => {
    const runtime = createBareFaceRuntime({ defaultAgentPreset: "minimal" });
    const member = runtime.agentRoster.upsertAtScope(
      runtime.workspaces.defaultId(),
      "global",
      {
        name: "Thin Scout",
        playbook: "Thin.",
        role: "worker",
      },
    );
    expect(member).toBeTruthy();
    runtime.subagents.attach({
      childSessionId: "sess-mem-child",
      parentSessionId: "sess-mem-parent",
      role: "worker",
      status: "idle",
      startedAt: 0,
      mode: "in-process",
      toolSurface: "minimal",
      memberId: member!.id,
    } as never);
    const tools = createToolRegistry();
    runtime.bindSessionAgent("sess-mem-child", hostShapedAgent(tools));
    expect(tools.get("team_list")).toBeDefined();
    expect(tools.get("team_self")).toBeDefined();
    expect(tools.get("team_save")).toBeUndefined();
  });

  it("catalog member_id children stay listOnly without team_self", () => {
    const runtime = createBareFaceRuntime({ defaultAgentPreset: "minimal" });
    runtime.subagents.attach({
      childSessionId: "sess-catalog-child",
      parentSessionId: "sess-catalog-parent",
      role: "worker",
      status: "idle",
      startedAt: 0,
      mode: "in-process",
      toolSurface: "minimal",
      memberId: "mem_seed_worker",
    } as never);
    const tools = createToolRegistry();
    runtime.bindSessionAgent("sess-catalog-child", hostShapedAgent(tools));
    expect(tools.get("team_list")).toBeDefined();
    expect(tools.get("team_self")).toBeUndefined();
    expect(tools.get("team_save")).toBeUndefined();
  });

  it("keeps 轻工具面 (opencode-compat) off IM orchestration desk tools", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const {
      OPENCODE_COMPAT_WORKSPACE_ID,
      OPENCODE_COMPAT_WORKSPACE_TITLE,
    } = await import("../src/channel-workspace.js");
    const { pinSessionAgentPreset } = await import(
      "../src/session-agent-preset.js"
    );
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-light-bind-"));
    const runtime = createBareFaceRuntime({
      productDir,
      workspaceRoot: productDir,
      defaultAgentPreset: "shell",
    });
    const desk = path.join(productDir, "opencode-compat-workspace");
    runtime.workspaces.ensureReserved(
      OPENCODE_COMPAT_WORKSPACE_ID,
      desk,
      OPENCODE_COMPAT_WORKSPACE_TITLE,
      { kind: "channel" },
    );
    runtime.workspaces.attachSession("sess-light", OPENCODE_COMPAT_WORKSPACE_ID);
    pinSessionAgentPreset(runtime, "sess-light", "shell");
    const tools = createToolRegistry();
    runtime.bindSessionAgent("sess-light", hostShapedAgent(tools));
    expect(tools.get("team_save")).toBeUndefined();
    expect(tools.get("team_list")).toBeUndefined();
    expect(tools.get("workspace_list")).toBeUndefined();
    expect(tools.get("workspace_session_prompt")).toBeUndefined();
    expect(tools.get("thread_message")).toBeUndefined();
    // Coding shell path: ask_user (not IM desk). Registry may already hold a
    // standing stub — only assert the orchestration desk stayed off.
    expect(tools.get("presence_set")).toBeUndefined();
  });

  it("keeps IM channel on orchestration desk tools", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const { ensureImWorkspace } = await import("../src/im-workspace-ensure.js");
    const { IM_WORKSPACE_ID } = await import("../src/channel-workspace.js");
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-im-bind-"));
    const runtime = createBareFaceRuntime({
      productDir,
      workspaceRoot: productDir,
      defaultAgentPreset: "im",
    });
    await ensureImWorkspace(runtime);
    runtime.workspaces.attachSession("sess-im", IM_WORKSPACE_ID);
    const tools = createToolRegistry();
    runtime.bindSessionAgent("sess-im", hostShapedAgent(tools));
    expect(tools.get("workspace_list")).toBeDefined();
    expect(tools.get("team_list")).toBeDefined();
    expect(tools.get("thread_message")).toBeDefined();
  });

  it("outsource desk locale skips company office tools but keeps desk_self", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const { workspaceCreateChannelFace } = await import("../src/workspace-face.js");
    const { pinSessionAgentPreset } = await import("../src/session-agent-preset.js");
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-out-locale-"));
    const runtime = createBareFaceRuntime({
      productDir,
      workspaceRoot: productDir,
      defaultAgentPreset: "harness",
    });
    const minted = await workspaceCreateChannelFace(runtime, {
      title: "异平台桌",
      toolSurface: "custom",
    });
    expect(minted.ok).toBe(true);
    if (!minted.ok) return;
    const channelId = (
      minted.value as { workspace: { workspaceId: string } }
    ).workspace.workspaceId;
    runtime.ensureSession("out-desk");
    runtime.workspaces.attachSession("out-desk", channelId);
    pinSessionAgentPreset(runtime, "out-desk", "harness");
    const tools = createToolRegistry();
    runtime.bindSessionAgent("out-desk", hostShapedAgent(tools));
    expect(tools.get("desk_self")).toBeDefined();
    expect(tools.get("team_save")).toBeUndefined();
    expect(tools.get("team_list")).toBeUndefined();
    expect(tools.get("presence_set")).toBeUndefined();
    expect(tools.get("thread_upsert")).toBeUndefined();
    expect(tools.get("workspace_list")).toBeUndefined();
    expect(tools.get("propose_skill")).toBeUndefined();
  });

  it("template-minted desk (轻聊/调研/轻编码) keeps panel freedom — no desk_self", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const { workspaceCreateChannelFace } = await import("../src/workspace-face.js");
    const { pinSessionAgentPreset } = await import("../src/session-agent-preset.js");
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-tpl-desk-"));
    const runtime = createBareFaceRuntime({
      productDir,
      workspaceRoot: productDir,
      defaultAgentPreset: "harness",
    });
    const minted = await workspaceCreateChannelFace(runtime, {
      title: "轻聊",
      toolSurface: "opencode-compat",
      injectProfile: "sandbox-zero",
      template: "chat",
      tools: { mode: "allow", names: ["read_file", "web_search"] },
    });
    expect(minted.ok).toBe(true);
    if (!minted.ok) return;
    const channelId = (
      minted.value as { workspace: { workspaceId: string } }
    ).workspace.workspaceId;
    runtime.ensureSession("tpl-chat");
    runtime.workspaces.attachSession("tpl-chat", channelId);
    pinSessionAgentPreset(runtime, "tpl-chat", "shell");
    const tools = createToolRegistry();
    for (const name of ["read_file", "web_search", "bash"]) {
      tools.register({
        name,
        description: name,
        parameters: { type: "object", properties: {} },
        execute: async () => ({ content: "ok" }),
      } as never);
    }
    runtime.bindSessionAgent("tpl-chat", hostShapedAgent(tools));
    expect(tools.get("desk_self")).toBeUndefined();
    expect(tools.get("read_file")).toBeDefined();
    expect(tools.get("web_search")).toBeDefined();
    expect(tools.get("bash")).toBeUndefined();
  });

  it("outsource desk locale strips company preset tools registered before bind", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const { workspaceCreateChannelFace } = await import("../src/workspace-face.js");
    const { pinSessionAgentPreset } = await import("../src/session-agent-preset.js");
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-out-strip-"));
    const runtime = createBareFaceRuntime({
      productDir,
      workspaceRoot: productDir,
      defaultAgentPreset: "harness",
    });
    const minted = await workspaceCreateChannelFace(runtime, {
      title: "异平台剥离",
      toolSurface: "custom",
    });
    expect(minted.ok).toBe(true);
    if (!minted.ok) return;
    const channelId = (
      minted.value as { workspace: { workspaceId: string } }
    ).workspace.workspaceId;
    runtime.ensureSession("out-strip");
    runtime.workspaces.attachSession("out-strip", channelId);
    pinSessionAgentPreset(runtime, "out-strip", "harness");
    const tools = createToolRegistry();
    for (const name of [
      "settings_get",
      "settings_mutate",
      "propose_skill",
      "team_list",
      "a2a_call",
      "subagent",
      "bash",
    ]) {
      tools.register({
        name,
        description: name,
        parameters: { type: "object", properties: {} },
        execute: async () => ({ content: [] }),
      } as never);
    }
    runtime.bindSessionAgent("out-strip", hostShapedAgent(tools));
    expect(tools.get("settings_get")).toBeUndefined();
    expect(tools.get("settings_mutate")).toBeUndefined();
    expect(tools.get("propose_skill")).toBeUndefined();
    expect(tools.get("team_list")).toBeUndefined();
    expect(tools.get("a2a_call")).toBeDefined();
    expect(tools.get("bash")).toBeDefined();
  });

  it("worn channel child keeps parent cwd tools site but gets no desk_self", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const { workspaceCreateChannelFace } = await import("../src/workspace-face.js");
    const { pinSessionAgentPreset } = await import("../src/session-agent-preset.js");
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-wear-bind-"));
    const codingRoot = mkdtempSync(path.join(tmpdir(), "xrk-wear-code-"));
    const runtime = createBareFaceRuntime({
      productDir,
      workspaceRoot: productDir,
      defaultAgentPreset: "harness",
    });
    const { workspace: coding } = runtime.workspaces.create(codingRoot);
    const minted = await workspaceCreateChannelFace(runtime, {
      title: "穿面外包",
      toolSurface: "opencode-compat",
      tools: { mode: "deny", names: ["web_search"] },
    });
    expect(minted.ok).toBe(true);
    if (!minted.ok) return;
    const channelId = (
      minted.value as { workspace: { workspaceId: string } }
    ).workspace.workspaceId;

    runtime.ensureSession("wear-parent");
    runtime.workspaces.attachSession("wear-parent", coding.workspaceId);
    runtime.ensureSession("wear-child");
    runtime.workspaces.attachSession("wear-child", coding.workspaceId);
    runtime.subagents.attach({
      parentSessionId: "wear-parent",
      childSessionId: "wear-child",
      mode: "continuable",
      label: "穿面外包",
      channelWorkspaceId: channelId,
    });
    pinSessionAgentPreset(runtime, "wear-child", "shell");

    const tools = createToolRegistry();
    tools.register({
      name: "web_search",
      description: "search",
      parameters: { type: "object", properties: {} },
      execute: async () => ({ content: "ok" }),
    });
    tools.register({
      name: "bash",
      description: "shell",
      parameters: { type: "object", properties: {} },
      execute: async () => ({ content: "ok" }),
    });
    runtime.bindSessionAgent("wear-child", hostShapedAgent(tools));
    expect(runtime.workspaces.workspaceIdOf("wear-child")).toBe(coding.workspaceId);
    expect(tools.get("desk_self")).toBeUndefined();
    expect(tools.get("team_save")).toBeUndefined();
    expect(tools.get("web_search")).toBeUndefined();
    expect(tools.get("bash")).toBeDefined();
  });
});
