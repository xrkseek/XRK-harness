/**
 * 座位 → 人：策展记忆的 agent 层跟着「人」走，不跟着「座位」走。
 * 同一个干员在自家办公室与被派出去，必须解析到同一个 memberId。
 */
import { describe, expect, it } from "vitest";
import { mkdirSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createMemorySessionStore } from "@xrkseek/core-session";
import { createFaceRuntime } from "../src/runtime.js";
import { dispatchFaceMethod } from "../src/dispatch.js";
import {
  resolvePaintSeatMemberId,
  resolveSpawnInheritMemberId,
  sessionSeatMemberId,
} from "../src/agent-home-boundary.js";
import {
  GLOBAL_ROSTER_ID,
  MANAGER_MEMBER_ID,
  SUNFLOWER_MEMBER_ID,
} from "../src/agent-roster-store.js";
import { XIANGYANG_WORKSPACE_ID } from "../src/xiangyang-workspace.js";
import type { FaceDrain } from "../src/context.js";

function drain(): FaceDrain {
  return {
    wake() {},
    async cancel() {},
    isActive() {
      return false;
    },
  };
}

async function runtimeAt() {
  const root = await mkdtemp(path.join(tmpdir(), "xrk-seatmem-"));
  const runtime = createFaceRuntime({
    store: createMemorySessionStore(),
    workspaceRoot: root,
    productDir: root,
    drain: drain(),
    resolveAgent: async () => {
      throw new Error("unused");
    },
  });
  return { root, runtime };
}

describe("sessionSeatMemberId", () => {
  it("干员办公室与它的派出席解析到同一个人", async () => {
    const { root, runtime } = await runtimeAt();
    runtime.agentRoster.upsert(GLOBAL_ROSTER_ID, {
      id: "mem_coach",
      name: "陪练员",
      playbook: "Coach.",
      role: "worker",
      kind: "advanced",
      ready: true,
    });
    const home = path.join(root, "agent-homes", "mem_coach");
    mkdirSync(home, { recursive: true });
    const { workspace } = runtime.workspaces.ensureAgentHome({
      absPath: home,
      memberId: "mem_coach",
      title: "陪练员",
    });

    // 座位 A：坐在自己办公室里。
    const office = await dispatchFaceMethod(runtime, "session.create", "o", {
      workspaceId: workspace.workspaceId,
      memberId: "mem_coach",
    });
    if (!office.result.ok) throw new Error("office create failed");
    const officeId = (office.result.value as { sessionId: string }).sessionId;
    expect(sessionSeatMemberId(runtime, officeId)).toBe("mem_coach");

    // 座位 B：被派出干活（cwd 仍是父工作区）。
    const dispatched = await dispatchFaceMethod(runtime, "session.create", "d", {
      workspaceId: workspace.workspaceId,
      agentPreset: "harness",
    });
    if (!dispatched.result.ok) throw new Error("child create failed");
    const childId = (dispatched.result.value as { sessionId: string }).sessionId;
    runtime.subagents.attach({
      parentSessionId: officeId,
      childSessionId: childId,
      mode: "continuable",
      label: "陪练员",
      role: "worker",
      memberId: "mem_coach",
    });
    expect(sessionSeatMemberId(runtime, childId)).toBe("mem_coach");
  });

  it("干员家无身份座位（如 cron）跟 boundMember，不冒领经理", async () => {
    const { root, runtime } = await runtimeAt();
    runtime.agentRoster.upsert(GLOBAL_ROSTER_ID, {
      id: "mem_builder",
      name: "施工员",
      playbook: "Build.",
      role: "worker",
      kind: "advanced",
      ready: true,
    });
    const home = path.join(root, "agent-homes", "mem_builder");
    mkdirSync(home, { recursive: true });
    const { workspace } = runtime.workspaces.ensureAgentHome({
      absPath: home,
      memberId: "mem_builder",
      title: "施工员",
    });
    const blank = await dispatchFaceMethod(runtime, "session.create", "cron", {
      workspaceId: workspace.workspaceId,
      agentPreset: "harness",
    });
    if (!blank.result.ok) throw new Error("blank create failed");
    const blankId = (blank.result.value as { sessionId: string }).sessionId;
    // session.create on agent-home without memberId auto-binds boundMember
    // (same contract Host cron must honor after attachSession).
    expect(runtime.sessionIdentities.get(blankId)?.memberId).toBe("mem_builder");
    expect(sessionSeatMemberId(runtime, blankId)).toBe("mem_builder");
    expect(sessionSeatMemberId(runtime, blankId)).not.toBe(MANAGER_MEMBER_ID);
  });

  it("项目工作区顶层会话是经理；向阳是向日葵，两者不混", async () => {
    const { root, runtime } = await runtimeAt();
    const { workspace } = runtime.workspaces.create(path.join(root, "proj"));
    const created = await dispatchFaceMethod(runtime, "session.create", "p", {
      workspaceId: workspace.workspaceId,
      agentPreset: "harness",
    });
    if (!created.result.ok) throw new Error("project create failed");
    const projectId = (created.result.value as { sessionId: string }).sessionId;
    expect(sessionSeatMemberId(runtime, projectId)).toBe(MANAGER_MEMBER_ID);

    const xy = await dispatchFaceMethod(runtime, "session.create", "xy", {
      workspaceId: XIANGYANG_WORKSPACE_ID,
    });
    expect(xy.result.ok).toBe(true);
    if (!xy.result.ok) return;
    const xyId = (xy.result.value as { sessionId: string }).sessionId;
    expect(sessionSeatMemberId(runtime, xyId)).toBe(SUNFLOWER_MEMBER_ID);
    // 向日葵绝不能继承经理那一层。
    expect(sessionSeatMemberId(runtime, xyId)).not.toBe(MANAGER_MEMBER_ID);
  });

  it("没有身份的派生子会话不冒领经理的 agent 层", async () => {
    const { root, runtime } = await runtimeAt();
    const { workspace } = runtime.workspaces.create(path.join(root, "proj"));
    const parent = await dispatchFaceMethod(runtime, "session.create", "p", {
      workspaceId: workspace.workspaceId,
      agentPreset: "harness",
    });
    if (!parent.result.ok) throw new Error("parent create failed");
    const parentId = (parent.result.value as { sessionId: string }).sessionId;
    const child = await dispatchFaceMethod(runtime, "session.create", "c", {
      workspaceId: workspace.workspaceId,
      agentPreset: "harness",
    });
    if (!child.result.ok) throw new Error("child create failed");
    const childId = (child.result.value as { sessionId: string }).sessionId;
    runtime.subagents.attach({
      parentSessionId: parentId,
      childSessionId: childId,
      mode: "one-shot",
      label: "tool child",
      role: "worker",
    });
    // 父会话是经理，但子会话本身不是「某个人」——不该读写经理的记忆层。
    expect(sessionSeatMemberId(runtime, parentId)).toBe(MANAGER_MEMBER_ID);
    expect(sessionSeatMemberId(runtime, childId)).toBeUndefined();
  });

  it("委派树共享一个 session 工作台，兄弟会话各自独立", async () => {
    const { root, runtime } = await runtimeAt();
    const { workspace } = runtime.workspaces.create(path.join(root, "proj"));
    const mk = async (ref: string) => {
      const made = await dispatchFaceMethod(runtime, "session.create", ref, {
        workspaceId: workspace.workspaceId,
        agentPreset: "harness",
      });
      if (!made.result.ok) throw new Error(`${ref} create failed`);
      return (made.result.value as { sessionId: string }).sessionId;
    };
    const rootA = await mk("a");
    const childA = await mk("ac");
    const grandA = await mk("ag");
    runtime.subagents.attach({
      parentSessionId: rootA,
      childSessionId: childA,
      mode: "continuable",
      label: "child",
      role: "worker",
    });
    runtime.subagents.attach({
      parentSessionId: childA,
      childSessionId: grandA,
      mode: "continuable",
      label: "grand",
      role: "worker",
    });
    const rootB = await mk("b");

    // 树 A：根、子、孙同一个工作台。
    expect(runtime.subagents.humanFacingSessionId(rootA)).toBe(rootA);
    expect(runtime.subagents.humanFacingSessionId(childA)).toBe(rootA);
    expect(runtime.subagents.humanFacingSessionId(grandA)).toBe(rootA);
    // 树 B 独立。
    expect(runtime.subagents.humanFacingSessionId(rootB)).toBe(rootB);
  });
});

describe("resolvePaintSeatMemberId", () => {
  it("walks anonymous tool child up to identity dispatcher", async () => {
    const { root, runtime } = await runtimeAt();
    const homeDir = path.join(root, "agent-homes", "mem_seed_worker");
    mkdirSync(homeDir, { recursive: true });
    const { workspace } = runtime.workspaces.ensureAgentHome({
      absPath: homeDir,
      memberId: "mem_seed_worker",
      title: "施工员",
    });
    const home = await dispatchFaceMethod(runtime, "session.create", "ph", {
      workspaceId: workspace.workspaceId,
      memberId: "mem_seed_worker",
      agentPreset: "harness",
    });
    if (!home.result.ok) throw new Error("home");
    const homeId = (home.result.value as { sessionId: string }).sessionId;
    const child = await dispatchFaceMethod(runtime, "session.create", "pc", {
      parentSessionId: homeId,
      label: "无名",
    });
    if (!child.result.ok) throw new Error("child");
    const childId = (child.result.value as { sessionId: string }).sessionId;
    expect(sessionSeatMemberId(runtime, childId)).toBeUndefined();
    expect(resolvePaintSeatMemberId(runtime, childId)).toBe("mem_seed_worker");
  });

  it("spawn inherit skips bare project 经理", async () => {
    const { root, runtime } = await runtimeAt();
    const { workspace } = runtime.workspaces.create(path.join(root, "proj"));
    const made = await dispatchFaceMethod(runtime, "session.create", "mgr", {
      workspaceId: workspace.workspaceId,
      agentPreset: "harness",
    });
    if (!made.result.ok) throw new Error("mgr");
    const sid = (made.result.value as { sessionId: string }).sessionId;
    expect(sessionSeatMemberId(runtime, sid)).toBe(MANAGER_MEMBER_ID);
    expect(resolveSpawnInheritMemberId(runtime, sid)).toBeUndefined();
  });

  it("walks UI fork lineage to parent seat", async () => {
    const { root, runtime } = await runtimeAt();
    const homeDir = path.join(root, "agent-homes", "mem_seed_worker");
    mkdirSync(homeDir, { recursive: true });
    const { workspace } = runtime.workspaces.ensureAgentHome({
      absPath: homeDir,
      memberId: "mem_seed_worker",
      title: "施工员",
    });
    const home = await dispatchFaceMethod(runtime, "session.create", "fh", {
      workspaceId: workspace.workspaceId,
      memberId: "mem_seed_worker",
      agentPreset: "harness",
    });
    if (!home.result.ok) throw new Error("home");
    const homeId = (home.result.value as { sessionId: string }).sessionId;
    runtime.store.append(homeId, {
      type: "user/message",
      ts: 1,
      turnId: "t1",
      content: "hi",
    });
    const forked = await dispatchFaceMethod(runtime, "session.fork", "ff", {
      sessionId: homeId,
      beforeSeq: runtime.store.get(homeId).events.length,
      newSessionId: `fork-walk-${Date.now().toString(36)}`,
    });
    if (!forked.result.ok) throw new Error("fork");
    const forkId = (forked.result.value as { sessionId: string }).sessionId;
    runtime.sessionIdentities.forget(forkId);
    expect(resolvePaintSeatMemberId(runtime, forkId)).toBe("mem_seed_worker");
  });
});
