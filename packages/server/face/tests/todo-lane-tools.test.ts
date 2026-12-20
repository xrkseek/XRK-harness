import { describe, expect, it } from "vitest";
import { createMemorySessionStore, newSession } from "@xrkseek/core-session";
import { createStdTools, createToolRegistry } from "@xrkseek/core-tools";
import {
  bindTodoLaneTools,
  syncSessionLaneFromTodoArgs,
} from "../src/todo-lane-tools.js";
import { createBareFaceRuntime } from "./helpers/bare-runtime.js";

describe("todo_write lane sync", () => {
  it("multiple in_progress join into multiline 支线", () => {
    const store = createMemorySessionStore();
    const runtime = createBareFaceRuntime({ store });
    newSession(store);
    const [sessionId] = store.list();
    const ws = runtime.workspaces.defaultId();
    runtime.workspaces.attachSession(sessionId!, ws);

    syncSessionLaneFromTodoArgs(runtime, sessionId!, {
      title: "双开",
      todos: [
        { id: "1", content: "步甲", status: "in_progress" },
        { id: "2", content: "步乙", status: "in_progress" },
        { id: "3", content: "步丙", status: "pending" },
      ],
    });
    expect(runtime.sessionThreads.bindOf(ws, sessionId!)?.sideline).toBe(
      "步甲\n步乙",
    );
  });

  it("title pins this session 主线; in_progress becomes 支线", async () => {
    const store = createMemorySessionStore();
    const runtime = createBareFaceRuntime({ store });
    newSession(store);
    const [sessionId] = store.list();
    const ws = runtime.workspaces.defaultId();
    runtime.workspaces.attachSession(sessionId!, ws);

    const tools = createToolRegistry();
    for (const t of createStdTools()) tools.register(t);
    bindTodoLaneTools(tools, { runtime, sessionId: sessionId! });

    const out = await tools.get("todo_write")!.execute({
      title: "发版切片",
      todos: [
        { id: "1", content: "改 wire", status: "in_progress", emotionId: "30" },
        { id: "2", content: "Host 验收", status: "pending" },
      ],
    });
    expect(out.isError).toBeFalsy();

    const bind = runtime.sessionThreads.bindOf(ws, sessionId!);
    expect(bind?.threadId).toBeTruthy();
    expect(runtime.sessionThreads.get(ws, bind!.threadId)?.title).toBe(
      "发版切片",
    );
    expect(bind?.sideline).toBe("改 wire");
    expect(runtime.presence.get(sessionId!)?.emotionId).toBe("30");
  });

  it("revises the same pin when title changes", () => {
    const store = createMemorySessionStore();
    const runtime = createBareFaceRuntime({ store });
    newSession(store);
    const [sessionId] = store.list();
    const ws = runtime.workspaces.defaultId();
    runtime.workspaces.attachSession(sessionId!, ws);

    syncSessionLaneFromTodoArgs(runtime, sessionId!, {
      title: "一",
      todos: [{ id: "1", content: "a", status: "in_progress" }],
    });
    const first = runtime.sessionThreads.bindOf(ws, sessionId!)!.threadId;
    syncSessionLaneFromTodoArgs(runtime, sessionId!, {
      title: "二",
      todos: [{ id: "1", content: "b", status: "in_progress" }],
    });
    const second = runtime.sessionThreads.bindOf(ws, sessionId!)!.threadId;
    expect(second).toBe(first);
    expect(runtime.sessionThreads.get(ws, second)?.title).toBe("二");
    expect(runtime.sessionThreads.bindOf(ws, sessionId!)?.sideline).toBe("b");
  });

  it("does not rewrite a shared parent pin when a child sets title", () => {
    const store = createMemorySessionStore();
    const runtime = createBareFaceRuntime({ store });
    newSession(store);
    newSession(store);
    const [parent, child] = store.list();
    const ws = runtime.workspaces.defaultId();
    runtime.workspaces.attachSession(parent!, ws);
    runtime.workspaces.attachSession(child!, ws);

    syncSessionLaneFromTodoArgs(runtime, parent!, {
      title: "父任务",
      todos: [{ id: "1", content: "父步", status: "in_progress" }],
    });
    const parentThreadId = runtime.sessionThreads.bindOf(ws, parent!)!.threadId;
    // Simulate fork inherit: child shares the parent pin id.
    runtime.sessionThreads.switchTo(ws, child!, parentThreadId);

    syncSessionLaneFromTodoArgs(runtime, child!, {
      title: "子任务",
      todos: [{ id: "1", content: "子步", status: "in_progress" }],
    });
    const childThreadId = runtime.sessionThreads.bindOf(ws, child!)!.threadId;
    expect(childThreadId).not.toBe(parentThreadId);
    expect(runtime.sessionThreads.get(ws, parentThreadId)?.title).toBe("父任务");
    expect(runtime.sessionThreads.get(ws, childThreadId)?.title).toBe("子任务");
  });

  it("todos:[] clears 支线 when wiping the standing plan", () => {
    const store = createMemorySessionStore();
    const runtime = createBareFaceRuntime({ store });
    newSession(store);
    const [sessionId] = store.list();
    const ws = runtime.workspaces.defaultId();
    runtime.workspaces.attachSession(sessionId!, ws);

    syncSessionLaneFromTodoArgs(runtime, sessionId!, {
      title: "清清单",
      todos: [{ id: "1", content: "旧步", status: "in_progress" }],
    });
    expect(runtime.sessionThreads.bindOf(ws, sessionId!)?.sideline).toBe("旧步");

    syncSessionLaneFromTodoArgs(
      runtime,
      sessionId!,
      { todos: [] },
      [{ id: "1", content: "旧步", status: "in_progress" }],
    );
    expect(runtime.sessionThreads.bindOf(ws, sessionId!)?.sideline ?? null).toBeNull();
    expect(runtime.presence.get(sessionId!)).toBeUndefined();
  });
});
