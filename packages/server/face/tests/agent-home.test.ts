import { describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { createBareFaceRuntime } from "./helpers/bare-runtime.js";
import {
  agentHomeDir,
  mintAgentHomeForMember,
  unbindAgentHomeForMember,
} from "../src/agent-home.js";
import {
  refuseCrossAgentHomeLane,
  refuseCrossAgentHomeWorkspace,
} from "../src/agent-home-boundary.js";
import { canvasWorkspaceIdForSession } from "../src/canvas-tools.js";
import { sessionCreate } from "../src/handlers/session.js";
import { workspaceDeleteFace } from "../src/workspace-face.js";

describe("agent-home + identity session", () => {
  it("mints agent-home workspace and AGENTS.md on explicit add", async () => {
    const runtime = createBareFaceRuntime();
    const member = runtime.agentRoster.upsertAtScope(runtime.workspaces.defaultId(), "global", {
      name: "Scout",
      playbook: "You are Scout. Gather facts only.",
      role: "researcher",
    });
    expect(member).toBeTruthy();
    const home = await mintAgentHomeForMember(
      runtime,
      member!,
      runtime.workspaces.defaultId(),
    );
    const row = runtime.workspaces.get(home.workspaceId);
    expect(row?.kind).toBe("agent-home");
    expect(row?.boundMemberId).toBe(member!.id);
    const dir = agentHomeDir(member!.id, runtime.agentRoster.home);
    expect(existsSync(path.join(dir, "AGENTS.md"))).toBe(true);
    expect(readFileSync(path.join(dir, "AGENTS.md"), "utf8")).toContain("Scout");
  });

  it("creates a top-level identity session on agent-home", async () => {
    const runtime = createBareFaceRuntime();
    const member = runtime.agentRoster.upsertAtScope(runtime.workspaces.defaultId(), "global", {
      name: "Worker",
      playbook: "Ship carefully.",
      role: "worker",
    });
    expect(member).toBeTruthy();
    const home = await mintAgentHomeForMember(
      runtime,
      member!,
      runtime.workspaces.defaultId(),
    );
    const created = await sessionCreate(runtime, "t1", {
      workspaceId: home.workspaceId,
      memberId: member!.id,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const sessionId = String(
      (created.value as { sessionId?: string }).sessionId ?? "",
    );
    expect(runtime.sessionIdentities.get(sessionId)?.memberId).toBe(member!.id);
    expect(runtime.subagents.getByChild(sessionId)).toBeUndefined();
  });

  it("rejects identity create when workspace is not that member home", async () => {
    const runtime = createBareFaceRuntime();
    const member = runtime.agentRoster.upsertAtScope(runtime.workspaces.defaultId(), "global", {
      name: "Worker",
      playbook: "Ship carefully.",
      role: "worker",
    });
    expect(member).toBeTruthy();
    await mintAgentHomeForMember(
      runtime,
      member!,
      runtime.workspaces.defaultId(),
    );
    const other = path.join(runtime.productDir!, "other-project");
    mkdirSync(other, { recursive: true });
    const project = runtime.workspaces.create(other);
    const created = await sessionCreate(runtime, "t2", {
      workspaceId: project.workspace.workspaceId,
      memberId: member!.id,
    });
    expect(created.ok).toBe(false);
  });

  it("ungroups identity sessions on agent-home delete (not archive)", async () => {
    const runtime = createBareFaceRuntime();
    const member = runtime.agentRoster.upsertAtScope(runtime.workspaces.defaultId(), "global", {
      name: "Clerk",
      playbook: "File things.",
      role: "worker",
    });
    expect(member).toBeTruthy();
    const home = await mintAgentHomeForMember(
      runtime,
      member!,
      runtime.workspaces.defaultId(),
    );
    const created = await sessionCreate(runtime, "t3", {
      workspaceId: home.workspaceId,
      memberId: member!.id,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const sessionId = String(
      (created.value as { sessionId?: string }).sessionId ?? "",
    );
    expect(runtime.workspaces.workspaceIdOf(sessionId)).toBe(home.workspaceId);

    const deleted = await workspaceDeleteFace(runtime, {
      workspaceId: home.workspaceId,
    });
    expect(deleted.ok).toBe(true);
    expect(runtime.workspaces.get(home.workspaceId)).toBeUndefined();
    expect(runtime.workspaces.workspaceIdOf(sessionId)).toBeUndefined();
    // Keep identity so session.list memberId routes the orphan to 干员「未分组」.
    expect(runtime.sessionIdentities.get(sessionId)?.memberId).toBe(member!.id);
    const listed = runtime.workspaces.list(runtime.store.list());
    expect(listed.archivedSessionIds).not.toContain(sessionId);
    // Unbound → 干员「未分组」; still absent from every workspace row.
    expect(listed.items.every((row) => !row.sessionIds.includes(sessionId))).toBe(
      true,
    );
  });

  it("ungroups identity sessions when unbinding agent-home for a member", async () => {
    const runtime = createBareFaceRuntime();
    const member = runtime.agentRoster.upsertAtScope(runtime.workspaces.defaultId(), "global", {
      name: "Scout",
      playbook: "Look around.",
      role: "researcher",
    });
    expect(member).toBeTruthy();
    const home = await mintAgentHomeForMember(
      runtime,
      member!,
      runtime.workspaces.defaultId(),
    );
    const created = await sessionCreate(runtime, "t4", {
      workspaceId: home.workspaceId,
      memberId: member!.id,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const sessionId = String(
      (created.value as { sessionId?: string }).sessionId ?? "",
    );
    await unbindAgentHomeForMember(runtime, member!.id);
    expect(runtime.workspaces.get(home.workspaceId)).toBeUndefined();
    expect(runtime.sessionIdentities.get(sessionId)?.memberId).toBe(member!.id);
    expect(runtime.workspaces.workspaceIdOf(sessionId)).toBeUndefined();
    expect(
      runtime.workspaces.list(runtime.store.list()).archivedSessionIds,
    ).not.toContain(sessionId);
  });

  it("keeps boundMemberAppearance on workspace-changed after identity session create", async () => {
    const runtime = createBareFaceRuntime();
    const member = runtime.agentRoster.upsertAtScope(runtime.workspaces.defaultId(), "global", {
      name: "Looker",
      playbook: "Wear a face.",
      role: "worker",
      appearance: { shape: "gem", color: "coral" },
    });
    expect(member).toBeTruthy();
    const frames: Array<{ type: string; workspace?: { boundMemberAppearance?: { shape: string; color: string } } }> = [];
    runtime.bus.subscribeHost((_id, frame) => {
      if (frame.type === "host/workspace-changed") frames.push(frame);
    });
    const home = await mintAgentHomeForMember(
      runtime,
      member!,
      runtime.workspaces.defaultId(),
    );
    const created = await sessionCreate(runtime, "t-look", {
      workspaceId: home.workspaceId,
      memberId: member!.id,
    });
    expect(created.ok).toBe(true);
    const afterCreate = frames.filter(
      (f) => f.type === "host/workspace-changed",
    );
    expect(afterCreate.length).toBeGreaterThanOrEqual(2);
    const last = afterCreate[afterCreate.length - 1]!;
    expect(last.workspace?.boundMemberAppearance?.shape).toBe("gem");
    expect(last.workspace?.boundMemberAppearance?.color).toBe("coral");
  });

  it("look-only workspace-changed keeps sessionIds (findAgentHomeByMember has none)", async () => {
    const { publishWorkspaceChanged } = await import("../src/workspace-member-look.js");
    const runtime = createBareFaceRuntime();
    const member = runtime.agentRoster.upsertAtScope(runtime.workspaces.defaultId(), "global", {
      name: "Painter",
      playbook: "Paint.",
      role: "worker",
      appearance: { shape: "orb", color: "sage" },
    });
    expect(member).toBeTruthy();
    const home = await mintAgentHomeForMember(
      runtime,
      member!,
      runtime.workspaces.defaultId(),
    );
    const created = await sessionCreate(runtime, "t-look-ids", {
      workspaceId: home.workspaceId,
      memberId: member!.id,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const sessionId = String(
      (created.value as { sessionId?: string }).sessionId ?? "",
    );
    const frames: Array<{ type: string; workspace?: { sessionIds?: string[] } }> = [];
    runtime.bus.subscribeHost((_id, frame) => {
      if (frame.type === "host/workspace-changed") frames.push(frame);
    });
    const bare = runtime.workspaces.findAgentHomeByMember(member!.id);
    expect(bare).toBeTruthy();
    expect("sessionIds" in (bare as object)).toBe(false);
    publishWorkspaceChanged(runtime, bare!);
    const last = frames[frames.length - 1]!;
    expect(last.workspace?.sessionIds).toContain(sessionId);
  });

  it("refuses cross-lane messaging between coding project and agent-home sessions", async () => {
    const runtime = createBareFaceRuntime();
    const member = runtime.agentRoster.upsertAtScope(runtime.workspaces.defaultId(), "global", {
      name: "Peer",
      playbook: "Collaborate.",
      role: "worker",
    });
    expect(member).toBeTruthy();
    const home = await mintAgentHomeForMember(
      runtime,
      member!,
      runtime.workspaces.defaultId(),
    );
    const homeSession = await sessionCreate(runtime, "t5a", {
      workspaceId: home.workspaceId,
      memberId: member!.id,
    });
    expect(homeSession.ok).toBe(true);
    if (!homeSession.ok) return;
    const homeId = String(
      (homeSession.value as { sessionId?: string }).sessionId ?? "",
    );

    const other = path.join(runtime.productDir!, "coding-peer");
    mkdirSync(other, { recursive: true });
    const project = runtime.workspaces.create(other);
    const projectSession = await sessionCreate(runtime, "t5b", {
      workspaceId: project.workspace.workspaceId,
    });
    expect(projectSession.ok).toBe(true);
    if (!projectSession.ok) return;
    const projectId = String(
      (projectSession.value as { sessionId?: string }).sessionId ?? "",
    );

    expect(refuseCrossAgentHomeLane(runtime, projectId, homeId)).toMatch(
      /cannot message agent-home/,
    );
    expect(refuseCrossAgentHomeLane(runtime, homeId, projectId)).toMatch(
      /cannot message this project seat/,
    );
    expect(refuseCrossAgentHomeLane(runtime, homeId, homeId)).toBeUndefined();
    expect(refuseCrossAgentHomeLane(runtime, projectId, projectId)).toBeUndefined();
    expect(
      refuseCrossAgentHomeWorkspace(runtime, projectId, home.workspaceId),
    ).toMatch(/cannot target agent-home/);
    expect(
      refuseCrossAgentHomeWorkspace(
        runtime,
        homeId,
        project.workspace.workspaceId,
      ),
    ).toMatch(/cannot target this project workspace/);
    expect(
      refuseCrossAgentHomeWorkspace(runtime, homeId, home.workspaceId),
    ).toBeUndefined();
  });

  it("allows messaging both ways between 向阳 and agent-home", async () => {
    const runtime = createBareFaceRuntime();
    const member = runtime.agentRoster.upsertAtScope(runtime.workspaces.defaultId(), "global", {
      name: "Bridge",
      playbook: "Talk to Xiangyang.",
      role: "worker",
    });
    expect(member).toBeTruthy();
    const home = await mintAgentHomeForMember(
      runtime,
      member!,
      runtime.workspaces.defaultId(),
    );
    const homeSession = await sessionCreate(runtime, "t6a", {
      workspaceId: home.workspaceId,
      memberId: member!.id,
    });
    expect(homeSession.ok).toBe(true);
    if (!homeSession.ok) return;
    const homeId = String(
      (homeSession.value as { sessionId?: string }).sessionId ?? "",
    );

    const xyId = runtime.workspaces.defaultId();
    const xySession = await sessionCreate(runtime, "t6b", {
      workspaceId: xyId,
    });
    expect(xySession.ok).toBe(true);
    if (!xySession.ok) return;
    const xySess = String(
      (xySession.value as { sessionId?: string }).sessionId ?? "",
    );

    expect(refuseCrossAgentHomeLane(runtime, homeId, xySess)).toBeUndefined();
    expect(refuseCrossAgentHomeLane(runtime, xySess, homeId)).toBeUndefined();
  });

  it("refuses agentPreset.select on agent-home (roster basePreset only)", async () => {
    const runtime = createBareFaceRuntime();
    const member = runtime.agentRoster.upsertAtScope(
      runtime.workspaces.defaultId(),
      "global",
      {
        name: "Locked",
        playbook: "Stay on roster surface.",
        role: "worker",
        basePreset: "shell",
      },
    );
    expect(member).toBeTruthy();
    const home = await mintAgentHomeForMember(
      runtime,
      member!,
      runtime.workspaces.defaultId(),
    );
    const created = await sessionCreate(runtime, "preset-lock", {
      workspaceId: home.workspaceId,
      memberId: member!.id,
      agentPreset: "frugal",
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const sessionId = String(
      (created.value as { sessionId?: string }).sessionId ?? "",
    );
    // Create ignored client picker — pinned to roster shell.
    expect(runtime.sessionAgentPresets.get(sessionId)).toBe("shell");

    const { dispatchFaceMethod } = await import("../src/dispatch.js");
    const sel = await dispatchFaceMethod(runtime, "agentPreset.select", "pl", {
      sessionId,
      agentPreset: "frugal",
    });
    expect(sel.result.ok).toBe(false);
    if (sel.result.ok) return;
    expect(sel.result.error.message).toMatch(/roster basePreset/i);
    expect(runtime.sessionAgentPresets.get(sessionId)).toBe("shell");
  });

  it("canvasWorkspaceIdForSession recovers agent-home when membership is missing", async () => {
    const { canvasWorkspaceIdForSession } = await import(
      "../src/canvas-tools.js"
    );
    const runtime = createBareFaceRuntime();
    const member = runtime.agentRoster.upsertAtScope(
      runtime.workspaces.defaultId(),
      "global",
      {
        name: "CanvasSeat",
        playbook: "Keep canvas on the home.",
        role: "worker",
      },
    );
    expect(member).toBeTruthy();
    const home = await mintAgentHomeForMember(
      runtime,
      member!,
      runtime.workspaces.defaultId(),
    );
    // Identity bound, no workspace membership — must not fall to 向阳 defaultId.
    const unboundId = `sess_canvas_unbound_${Date.now().toString(36)}`;
    runtime.sessionIdentities.bind({
      sessionId: unboundId,
      memberId: member!.id,
      workspaceId: home.workspaceId,
    });
    expect(runtime.workspaces.workspaceIdOf(unboundId)).toBeUndefined();
    expect(canvasWorkspaceIdForSession(runtime, unboundId)).toBe(
      home.workspaceId,
    );
    expect(canvasWorkspaceIdForSession(runtime, unboundId)).not.toBe(
      runtime.workspaces.defaultId(),
    );
  });

  it("resolveSessionCwd recovers agent-home path when membership is missing", async () => {
    const { resolveSessionCwd, resolveParentWorkspaceAttach } = await import(
      "../src/session-cwd.js"
    );
    const runtime = createBareFaceRuntime();
    const member = runtime.agentRoster.upsertAtScope(
      runtime.workspaces.defaultId(),
      "global",
      {
        name: "CwdSeat",
        playbook: "Tools run under the home.",
        role: "worker",
      },
    );
    expect(member).toBeTruthy();
    const home = await mintAgentHomeForMember(
      runtime,
      member!,
      runtime.workspaces.defaultId(),
    );
    const unboundId = `sess_cwd_unbound_${Date.now().toString(36)}`;
    runtime.sessionIdentities.bind({
      sessionId: unboundId,
      memberId: member!.id,
      workspaceId: home.workspaceId,
    });
    expect(runtime.workspaces.workspaceIdOf(unboundId)).toBeUndefined();
    const homePath = runtime.workspaces.get(home.workspaceId)?.path;
    expect(homePath).toBeTruthy();
    expect(resolveSessionCwd(runtime, unboundId)).toBe(
      path.resolve(homePath!),
    );
    expect(resolveSessionCwd(runtime, unboundId)).not.toBe(
      path.resolve(runtime.workspaceRoot),
    );
    expect(resolveParentWorkspaceAttach(runtime, unboundId)).toEqual({
      workspaceId: home.workspaceId,
    });
  });
});
