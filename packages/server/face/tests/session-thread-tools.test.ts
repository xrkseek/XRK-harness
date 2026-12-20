import { describe, expect, it } from "vitest";
import { mkdirSync } from "node:fs";
import path from "node:path";
import {
  createMemorySessionStore,
  listPendingAdmits,
  newSession,
  readSessionEvents,
} from "@xrkseek/core-session";
import { createToolRegistry } from "@xrkseek/core-tools";
import { mintAgentHomeForMember } from "../src/agent-home.js";
import { sessionCreate } from "../src/handlers/session.js";
import { bindSessionThreadTools } from "../src/session-thread-tools.js";
import { syncSessionLaneFromTodoArgs } from "../src/todo-lane-tools.js";
import { dispatchFaceMethod } from "../src/dispatch.js";
import type { HostFrame } from "../src/types.js";
import {
  admittingAgentResolve,
  createBareFaceRuntime,
} from "./helpers/bare-runtime.js";

function collectHost(runtime: ReturnType<typeof createBareFaceRuntime>): HostFrame[] {
  const frames: HostFrame[] = [];
  runtime.bus.subscribeHost((_id, frame) => {
    frames.push(frame);
  });
  return frames;
}

function pinTitle(
  runtime: ReturnType<typeof createBareFaceRuntime>,
  sessionId: string,
  title: string,
  brief?: string,
): string {
  syncSessionLaneFromTodoArgs(runtime, sessionId, {
    title,
    ...(brief !== undefined ? { brief } : {}),
  });
  const ws = runtime.workspaces.workspaceIdOf(sessionId)!;
  return runtime.sessionThreads.bindOf(ws, sessionId)!.threadId;
}

describe("thread_* tools", () => {
  it("lists only attached 主线 rows, not unbound parent sessions", async () => {
    const runtime = createBareFaceRuntime();
    newSession(runtime.store);
    newSession(runtime.store);
    const [a, b] = runtime.store.list();
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    runtime.workspaces.attachSession(a!, runtime.workspaces.defaultId());
    runtime.workspaces.attachSession(b!, runtime.workspaces.defaultId());

    const toolsA = createToolRegistry();
    bindSessionThreadTools(toolsA, { runtime, sessionId: a! });
    const toolsB = createToolRegistry();
    bindSessionThreadTools(toolsB, { runtime, sessionId: b! });

    expect(toolsA.get("thread_upsert")).toBeUndefined();
    expect(toolsA.get("thread_switch")).toBeUndefined();

    const empty = await toolsB.get("thread_list")!.execute({});
    expect(empty.isError).toBeFalsy();
    const emptyBody = JSON.parse(String(empty.content)) as {
      threads: unknown[];
      mains?: unknown;
    };
    expect(emptyBody.mains).toBeUndefined();
    expect(emptyBody.threads).toEqual([]);

    const threadId = pinTitle(runtime, a!, "发版手册", "写完 0.5.11 发行说明");
    runtime.sessionThreads.setSideline(
      runtime.workspaces.defaultId(),
      a!,
      "正在改",
    );

    const listed = await toolsB.get("thread_list")!.execute({});
    expect(listed.isError).toBeFalsy();
    const body = JSON.parse(String(listed.content)) as {
      threads: Array<{
        title: string;
        sessions: Array<{ sessionId: string; self: boolean; sideline?: string }>;
      }>;
    };
    expect(body.threads).toHaveLength(1);
    expect(body.threads[0]?.title).toBe("发版手册");
    expect(body.threads[0]?.sessions.map((row) => row.sessionId)).toEqual([a]);
    expect(body.threads[0]?.sessions[0]?.self).toBe(false);
    expect(body.threads[0]?.sessions[0]?.sideline).toBe("正在改");

    const deleted = await toolsA.get("thread_delete")!.execute({ id: threadId });
    expect(deleted.isError).toBeFalsy();
    const after = await toolsB.get("thread_list")!.execute({});
    const afterBody = JSON.parse(String(after.content)) as { threads: unknown[] };
    expect(afterBody.threads).toEqual([]);
  });

  it("session.rename revises the bound 主线; todo title can override later", async () => {
    const runtime = createBareFaceRuntime();
    const host = collectHost(runtime);
    newSession(runtime.store);
    const [sessionId] = runtime.store.list();
    expect(sessionId).toBeDefined();
    runtime.workspaces.attachSession(sessionId!, runtime.workspaces.defaultId());

    const threadId = pinTitle(runtime, sessionId!, "AI 主线名");

    host.length = 0;
    const renamed = await dispatchFaceMethod(runtime, "session.rename", "rn-ml", {
      sessionId,
      title: "用户改的标题",
    });
    expect(renamed.result.ok).toBe(true);
    expect(host.filter((frame) => frame.type === "host/session-thread").at(-1)).toMatchObject({
      sessionId,
      bound: true,
      mainline: "用户改的标题",
      mainlineId: threadId,
    });
    expect(runtime.projections.snapshot(sessionId!).values.title).toBe(
      "用户改的标题",
    );

    host.length = 0;
    syncSessionLaneFromTodoArgs(runtime, sessionId!, { title: "AI 再覆盖" });
    expect(host.filter((frame) => frame.type === "host/session-thread").at(-1)).toMatchObject({
      mainline: "AI 再覆盖",
    });
  });

  it("todo title publish host/session-thread for sidebar rename", async () => {
    const runtime = createBareFaceRuntime();
    const host = collectHost(runtime);
    newSession(runtime.store);
    const [sessionId] = runtime.store.list();
    expect(sessionId).toBeDefined();
    runtime.workspaces.attachSession(sessionId!, runtime.workspaces.defaultId());

    const tools = createToolRegistry();
    bindSessionThreadTools(tools, { runtime, sessionId: sessionId! });

    const threadId = pinTitle(runtime, sessionId!, "被讨厌的 AI 售后部");
    expect(host.filter((frame) => frame.type === "host/session-thread").at(-1)).toMatchObject({
      sessionId,
      bound: true,
      mainline: "被讨厌的 AI 售后部",
      mainlineId: threadId,
    });

    host.length = 0;
    syncSessionLaneFromTodoArgs(runtime, sessionId!, { title: "修好了再讨厌" });
    expect(host.filter((frame) => frame.type === "host/session-thread").at(-1)).toMatchObject({
      sessionId,
      bound: true,
      mainline: "修好了再讨厌",
      mainlineId: threadId,
    });

    host.length = 0;
    const deleted = await tools.get("thread_delete")!.execute({ id: threadId });
    expect(deleted.isError).toBeFalsy();
    expect(host.filter((frame) => frame.type === "host/session-thread").at(-1)).toMatchObject({
      sessionId,
      bound: false,
    });
  });

  it("delivers thread_message as steer without either side on a 主线", async () => {
    const store = createMemorySessionStore();
    const runtime = createBareFaceRuntime({
      store,
      resolveAgent: admittingAgentResolve(store),
    });
    newSession(store);
    newSession(store);
    const [a, b] = store.list();
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    const ws = runtime.workspaces.defaultId();
    runtime.workspaces.attachSession(a!, ws);
    runtime.workspaces.attachSession(b!, ws);

    const toolsA = createToolRegistry();
    bindSessionThreadTools(toolsA, { runtime, sessionId: a! });

    const sent = await toolsA.get("thread_message")!.execute({
      session_id: b,
      message: "hello peer",
      wait: false,
    });
    expect(sent.isError).toBeFalsy();
    expect(String(sent.content)).toContain("steer");
    const pending = listPendingAdmits(readSessionEvents(store, b!), b!);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.delivery).toBe("steer");
    expect(String(pending[0]?.content)).toContain("hello peer");
    expect(String(pending[0]?.content)).toContain("会话协作");
  });

  it("child own-lane: list + delete only; pin via todo title; cannot delete shared parent pin", async () => {
    const store = createMemorySessionStore();
    const runtime = createBareFaceRuntime({ store });
    newSession(store);
    newSession(store);
    const [parent, child] = store.list();
    const ws = runtime.workspaces.defaultId();
    runtime.workspaces.attachSession(parent!, ws);
    runtime.workspaces.attachSession(child!, ws);
    runtime.subagents.attach({
      childSessionId: child!,
      parentSessionId: parent!,
      role: "worker",
      status: "idle",
      startedAt: 0,
      mode: "in-process",
      toolSurface: "minimal",
    } as never);

    const parentThreadId = pinTitle(runtime, parent!, "父主线", "parent mission");
    // Fork inherit: child shares parent pin id.
    runtime.sessionThreads.switchTo(ws, child!, parentThreadId);

    const childTools = createToolRegistry();
    bindSessionThreadTools(childTools, {
      runtime,
      sessionId: child!,
      ownLane: true,
    });
    expect(childTools.get("thread_list")).toBeTruthy();
    expect(childTools.get("thread_delete")).toBeTruthy();
    expect(childTools.get("thread_upsert")).toBeUndefined();
    expect(childTools.get("thread_switch")).toBeUndefined();

    const foreignDelete = await childTools.get("thread_delete")!.execute({
      id: parentThreadId,
    });
    expect(foreignDelete.isError).toBeTruthy();
    expect(String(foreignDelete.content)).toMatch(/still shared/);

    // Child mints own pin via todo title (does not rewrite parent).
    syncSessionLaneFromTodoArgs(runtime, child!, { title: "子主线" });
    const childThreadId = runtime.sessionThreads.bindOf(ws, child!)!.threadId;
    expect(childThreadId).not.toBe(parentThreadId);
    expect(runtime.sessionThreads.get(ws, parentThreadId)?.title).toBe("父主线");

    const deleted = await childTools.get("thread_delete")!.execute({
      id: childThreadId,
    });
    expect(deleted.isError).toBeFalsy();
  });

  it("refuses thread_list across coding project ↔ agent-home", async () => {
    const runtime = createBareFaceRuntime();
    const member = runtime.agentRoster.upsertAtScope(
      runtime.workspaces.defaultId(),
      "global",
      {
        name: "LaneGuard",
        playbook: "Stay on your side.",
        role: "worker",
      },
    );
    expect(member).toBeTruthy();
    const home = await mintAgentHomeForMember(
      runtime,
      member!,
      runtime.workspaces.defaultId(),
    );
    const homeSession = await sessionCreate(runtime, "tl-home", {
      workspaceId: home.workspaceId,
      memberId: member!.id,
    });
    expect(homeSession.ok).toBe(true);
    if (!homeSession.ok) return;
    const homeId = String(
      (homeSession.value as { sessionId?: string }).sessionId ?? "",
    );

    const peerPath = path.join(runtime.productDir!, "coding-lane-peer");
    mkdirSync(peerPath, { recursive: true });
    const project = runtime.workspaces.create(peerPath);
    const projectSession = await sessionCreate(runtime, "tl-proj", {
      workspaceId: project.workspace.workspaceId,
    });
    expect(projectSession.ok).toBe(true);
    if (!projectSession.ok) return;
    const projectId = String(
      (projectSession.value as { sessionId?: string }).sessionId ?? "",
    );

    const projectTools = createToolRegistry();
    bindSessionThreadTools(projectTools, { runtime, sessionId: projectId });
    const listed = await projectTools.get("thread_list")!.execute({
      workspace_id: home.workspaceId,
    });
    expect(listed.isError).toBe(true);
    expect(String(listed.content)).toMatch(/cannot target agent-home/);

    pinTitle(runtime, homeId, "home-only");
    const homeWs = runtime.workspaces.workspaceIdOf(homeId)!;
    expect(
      runtime.sessionThreads.get(
        homeWs,
        runtime.sessionThreads.bindOf(homeWs, homeId)!.threadId,
      )?.title,
    ).toBe("home-only");
    expect(
      runtime.sessionThreads.bindOf(project.workspace.workspaceId, projectId),
    ).toBeUndefined();
  });
});
