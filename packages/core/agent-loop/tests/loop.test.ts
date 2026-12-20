import { describe, expect, it } from "vitest";
import {
  createMemorySessionStore,
  deriveMessages,
  admitPrompt,
  listPendingAdmits,
  sessionHasOpenTurn,
} from "@xrkseek/core-session";
import { createStdTools, createToolRegistry } from "@xrkseek/core-tools";
import { createReplayAdapter } from "@xrkseek/llm-replay";
import { AUTO_CONTINUE_ON_MAX_TOKENS_TEXT } from "../src/auto-continue.js";
import { runTurn } from "../src/index.js";

describe("runTurn", () => {
  it("completes a text-only turn with reconstructible history", async () => {
    const store = createMemorySessionStore();
    const session = store.create();
    const tools = createToolRegistry();
    const llm = createReplayAdapter([{ content: "pong" }]);

    const result = await runTurn({
      sessionId: session.id,
      userText: "ping",
      store,
      llm,
      tools,
      now: (() => {
        let t = 0;
        return () => {
          t += 1;
          return t;
        };
      })(),
    });

    expect(result.assistantText).toBe("pong");
    expect(result.steps).toBe(1);
    const msgs = deriveMessages(store.get(session.id).events);
    expect(msgs).toEqual([
      { role: "user", content: "ping" },
      { role: "assistant", content: "pong" },
    ]);
  });

  it("ends turn error on EMPTY_RESPONSE", async () => {
    const store = createMemorySessionStore();
    const session = store.create();
    const tools = createToolRegistry();
    const llm = createReplayAdapter([{ content: "" }]);

    await expect(
      runTurn({
        sessionId: session.id,
        userText: "hi",
        store,
        llm,
        tools,
        llmRetry: false,
      }),
    ).rejects.toMatchObject({ name: "EmptyResponseError" });

    const end = store.get(session.id).events.find((e) => e.type === "turn/end");
    expect(end).toMatchObject({
      type: "turn/end",
      reason: {
        kind: "error",
        error: { code: "EMPTY_RESPONSE" },
      },
    });
  });

  it("ends turn max-tokens and drops truncated tool calls", async () => {
    const store = createMemorySessionStore();
    const session = store.create();
    const tools = createToolRegistry();
    let executed = 0;
    tools.register({
      name: "echo",
      description: "e",
      parameters: { type: "object" },
      async execute() {
        executed += 1;
        return { content: "should-not-run" };
      },
    });
    const llm = createReplayAdapter([
      {
        content: "partial",
        finishReason: "max-tokens",
        toolCalls: [{ id: "c1", name: "echo", arguments: {} }],
      },
    ]);

    const result = await runTurn({
      sessionId: session.id,
      userText: "hi",
      store,
      llm,
      tools,
    });

    expect(result.assistantText).toBe("partial");
    expect(executed).toBe(0);
    const events = store.get(session.id).events;
    expect(events.some((e) => e.type === "tool/call")).toBe(false);
    const end = events.find((e) => e.type === "turn/end");
    expect(end).toMatchObject({ type: "turn/end", reason: { kind: "max-tokens" } });
    expect(deriveMessages(events)).toEqual([
      { role: "user", content: "hi" },
      { role: "assistant", content: "partial" },
    ]);
  });

  it("auto-continues on max-tokens when enabled and finishes completed", async () => {
    const store = createMemorySessionStore();
    const session = store.create();
    const tools = createToolRegistry();
    const llm = createReplayAdapter([
      { content: "first-half", finishReason: "max-tokens" },
      { content: "second-half" },
    ]);

    const result = await runTurn({
      sessionId: session.id,
      userText: "hi",
      store,
      llm,
      tools,
      autoContinueOnMaxTokens: true,
    });

    expect(result.assistantText).toBe("second-half");
    const events = store.get(session.id).events;
    const end = events.find((e) => e.type === "turn/end");
    expect(end).toMatchObject({ type: "turn/end", reason: { kind: "completed" } });
    const auto = events.filter(
      (e) =>
        e.type === "user/message" &&
        (e as { source?: { kind?: string } }).source?.kind === "auto-continue",
    );
    expect(auto).toHaveLength(1);
    expect(auto[0]).toMatchObject({
      content: AUTO_CONTINUE_ON_MAX_TOKENS_TEXT,
      source: { kind: "auto-continue", round: 1 },
    });
    expect(deriveMessages(events)).toEqual([
      { role: "user", content: "hi" },
      { role: "assistant", content: "first-half" },
      { role: "user", content: AUTO_CONTINUE_ON_MAX_TOKENS_TEXT },
      { role: "assistant", content: "second-half" },
    ]);
  });

  it("auto-continue names tools dropped by max-tokens keep/drop", async () => {
    const store = createMemorySessionStore();
    const session = store.create();
    const tools = createToolRegistry();
    tools.register({
      name: "write_file",
      description: "w",
      parameters: { type: "object" },
      async execute() {
        return { content: "should-not-run" };
      },
    });
    const llm = createReplayAdapter([
      {
        content: "writing…",
        finishReason: "max-tokens",
        toolCalls: [
          {
            id: "c1",
            name: "write_file",
            arguments: { path: "big.json", content: "{…}" },
          },
        ],
      },
      { content: "done in smaller chunks" },
    ]);

    await runTurn({
      sessionId: session.id,
      userText: "hi",
      store,
      llm,
      tools,
      autoContinueOnMaxTokens: true,
    });

    const auto = store
      .get(session.id)
      .events.find(
        (e) =>
          e.type === "user/message" &&
          (e as { source?: { kind?: string } }).source?.kind === "auto-continue",
      ) as { content: string } | undefined;
    expect(auto?.content).toContain("write_file");
    expect(auto?.content).toContain("被丢弃的工具调用");
  });

  it("respects autoContinueMaxRounds and ends max-tokens at the cap", async () => {
    const store = createMemorySessionStore();
    const session = store.create();
    const tools = createToolRegistry();
    const llm = createReplayAdapter([
      { content: "a", finishReason: "max-tokens" },
      { content: "b", finishReason: "max-tokens" },
      { content: "c", finishReason: "max-tokens" },
    ]);

    const result = await runTurn({
      sessionId: session.id,
      userText: "hi",
      store,
      llm,
      tools,
      autoContinueOnMaxTokens: true,
      autoContinueMaxRounds: 2,
    });

    expect(result.assistantText).toBe("c");
    const events = store.get(session.id).events;
    const end = events.find((e) => e.type === "turn/end");
    expect(end).toMatchObject({ type: "turn/end", reason: { kind: "max-tokens" } });
    const auto = events.filter(
      (e) =>
        e.type === "user/message" &&
        (e as { source?: { kind?: string } }).source?.kind === "auto-continue",
    );
    expect(auto).toHaveLength(2);
    expect(auto.map((e) => (e as { source: { round: number } }).source.round)).toEqual([1, 2]);
  });

  it("forwards assemble.toolOrder onto the LLM tools list", async () => {
    const store = createMemorySessionStore();
    const session = store.create();
    const tools = createToolRegistry();
    tools.register({
      name: "zeta",
      description: "z",
      parameters: { type: "object" },
      async execute() {
        return { content: "z" };
      },
    });
    tools.register({
      name: "alpha",
      description: "a",
      parameters: { type: "object" },
      async execute() {
        return { content: "a" };
      },
    });
    const llm = createReplayAdapter([{ content: "ok" }]);
    const seen: string[][] = [];
    const orig = llm.chat.bind(llm);
    llm.chat = async (req) => {
      seen.push((req.tools ?? []).map((t) => t.name));
      return orig(req);
    };

    await runTurn({
      sessionId: session.id,
      userText: "hi",
      store,
      llm,
      tools,
      assemble: {
        persona: "P",
        toolOrder: ["zeta", " "],
      },
    });

    expect(seen[0]).toEqual(["zeta", "alpha"]);
  });

  it("runs one tool then final answer", async () => {
    const store = createMemorySessionStore();
    const session = store.create();
    const tools = createToolRegistry();
    tools.register({
      name: "echo",
      description: "echo",
      parameters: { type: "object" },
      async execute(args) {
        return { content: String((args as { text?: string }).text ?? "") };
      },
    });
    const llm = createReplayAdapter([
      {
        content: "",
        toolCalls: [{ id: "c1", name: "echo", arguments: { text: "hi" } }],
      },
      { content: "done" },
    ]);

    const result = await runTurn({
      sessionId: session.id,
      userText: "go",
      store,
      llm,
      tools,
    });

    expect(result.assistantText).toBe("done");
    expect(result.steps).toBe(2);
    const roles = deriveMessages(store.get(session.id).events).map((m) => m.role);
    expect(roles).toEqual(["user", "assistant", "tool", "assistant"]);
  });

  it("promotes mid-turn steers before the next LLM step; leaves queues", async () => {
    const store = createMemorySessionStore();
    const session = store.create();
    const tools = createToolRegistry();
    tools.register({
      name: "mark",
      description: "mark",
      parameters: { type: "object" },
      async execute() {
        admitPrompt(store, session.id, "redirect after tools", {
          delivery: "steer",
        });
        admitPrompt(store, session.id, "queued-later");
        return { content: "marked" };
      },
    });
    const llm = createReplayAdapter([
      {
        content: "",
        toolCalls: [{ id: "c1", name: "mark", arguments: {} }],
      },
      { content: "same-turn close" },
    ]);

    const result = await runTurn({
      sessionId: session.id,
      userText: "start",
      store,
      llm,
      tools,
    });

    expect(result.assistantText).toBe("same-turn close");
    const msgs = deriveMessages(store.get(session.id).events);
    expect(msgs.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "user",
      "assistant",
    ]);
    expect(
      msgs.filter((m) => m.role === "user").map((m) => m.content),
    ).toEqual(["start", "redirect after tools"]);
    expect(
      listPendingAdmits(store.get(session.id).events).map((p) => ({
        content: p.content,
        delivery: p.delivery,
      })),
    ).toEqual([
      { content: "queued-later", delivery: "queue" },
    ]);
  });

  it("passbacks reasoning on every reasoned assistant when calling LLM again (rc.8)", async () => {
    const store = createMemorySessionStore();
    const session = store.create();
    const tools = createToolRegistry();
    tools.register({
      name: "echo",
      description: "echo",
      parameters: { type: "object" },
      async execute(args) {
        return { content: String((args as { text?: string }).text ?? "") };
      },
    });
    const llm = createReplayAdapter([
      {
        content: "",
        reasoning: "need echo",
        toolCalls: [{ id: "c1", name: "echo", arguments: { text: "hi" } }],
      },
      { content: "done", reasoning: "plain CoT" },
      { content: "follow" },
    ]);
    const seen: unknown[] = [];
    const orig = llm.chat.bind(llm);
    llm.chat = async (req) => {
      seen.push(req.messages);
      return orig(req);
    };

    await runTurn({
      sessionId: session.id,
      userText: "go",
      store,
      llm,
      tools,
    });
    // Second turn to force another LLM call that replays the plain CoT turn.
    await runTurn({
      sessionId: session.id,
      userText: "again",
      store,
      llm,
      tools,
    });

    expect(seen.length).toBeGreaterThanOrEqual(3);
    const second = seen[1] as Array<{
      role: string;
      reasoning?: string;
      toolCalls?: unknown;
    }>;
    const assistantWithTools = second.find(
      (m) => m.role === "assistant" && m.toolCalls,
    );
    expect(assistantWithTools?.reasoning).toBe("need echo");
    const third = seen[2] as Array<{ role: string; reasoning?: string }>;
    const plain = third.find(
      (m) => m.role === "assistant" && m.reasoning === "plain CoT",
    );
    expect(plain?.reasoning).toBe("plain CoT");
  });

  it("appends todo/write before tool/result; deriveMessages projects it as the standing plan", async () => {
    const store = createMemorySessionStore();
    const session = store.create();
    const tools = createToolRegistry();
    for (const t of createStdTools()) tools.register(t);
    const llm = createReplayAdapter([
      {
        content: "",
        toolCalls: [
          {
            id: "c1",
            name: "todo_write",
            arguments: {
              todos: [{ id: "1", content: "ship", status: "in_progress" }],
            },
          },
        ],
      },
      { content: "ok" },
    ]);

    await runTurn({
      sessionId: session.id,
      userText: "plan",
      store,
      llm,
      tools,
    });

    const types = store.get(session.id).events.map((e) => e.type);
    const writeAt = types.lastIndexOf("todo/write");
    const resultAt = types.lastIndexOf("tool/result");
    expect(writeAt).toBeGreaterThan(-1);
    expect(resultAt).toBeGreaterThan(writeAt);
    const write = store.get(session.id).events[writeAt];
    expect(write).toMatchObject({
      type: "todo/write",
      todos: [{ content: "ship", status: "in_progress" }],
    });
    const msgs = deriveMessages(store.get(session.id).events);
    // A `todo/write` becomes no chat turn of its own, but its snapshot must
    // stay model-visible as a **trailing** standing-plan message (never
    // prepended — mutating plan must not bust DeepSeek-style prefix cache).
    // Before this, the plan survived only as the tool-result summary of the
    // round that wrote it, and vanished outright once a compaction moved the
    // event outside the window — while the client panel kept showing it (it
    // back-scans the whole log). Same state, two projections, one of them
    // lying.
    expect(msgs.map((m) => m.role)).toEqual([
      "user", // "plan"
      "assistant",
      "tool",
      "assistant",
      "user", // standing plan (trailing)
    ]);
    expect(msgs.at(-1)!.content).toContain("[in_progress] ship");
    expect(msgs.at(-1)!.content).toContain(
      "Standing plan (re-projected while open items remain",
    );
  });


  it("stands the plan down once every item is settled", () => {
    const only = (status: string) =>
      deriveMessages([
        {
          type: "todo/write",
          ts: 1,
          todos: [{ content: "ship", status }],
        },
      ] as unknown as Parameters<typeof deriveMessages>[0]);
    expect(only("in_progress")).toHaveLength(1);
    expect(only("pending")).toHaveLength(1);
    expect(only("completed")).toHaveLength(0);
    expect(only("cancelled")).toHaveLength(0);
  });

  it("commits queued /plan at the next step and injects plan policy", async () => {
    const store = createMemorySessionStore();
    const session = store.create();
    store.append(session.id, {
      type: "turn/start",
      ts: 1,
      turnId: "open",
    });
    store.append(session.id, {
      type: "command/run",
      ts: 2,
      commandId: "cmd_plan",
      name: "plan",
      args: "",
      source: { kind: "user" },
    });
    store.append(session.id, {
      type: "turn/end",
      ts: 3,
      turnId: "open",
      reason: { kind: "completed" },
    });

    const captured: string[] = [];
    const llm = createReplayAdapter([{ content: "ok" }]);
    const orig = llm.chat.bind(llm);
    llm.chat = async (req) => {
      const sys = req.messages.find((m) => m.role === "system");
      captured.push(typeof sys?.content === "string" ? sys.content : "");
      return orig(req);
    };

    await runTurn({
      sessionId: session.id,
      userText: "go",
      store,
      llm,
      tools: createToolRegistry(),
    });

    const types = store.get(session.id).events.map((e) => e.type);
    const modeAt = types.lastIndexOf("plan/mode");
    const stepAt = types.lastIndexOf("step/start");
    expect(modeAt).toBeGreaterThan(-1);
    expect(stepAt).toBeGreaterThan(modeAt);
    expect(captured.some((s) => s.includes("<plan_turn>"))).toBe(true);
  });

  it("respects abort signal", async () => {
    const store = createMemorySessionStore();
    const session = store.create();
    const ac = new AbortController();
    ac.abort();
    await expect(
      runTurn({
        sessionId: session.id,
        userText: "x",
        store,
        llm: createReplayAdapter([{ content: "no" }]),
        tools: createToolRegistry(),
        signal: ac.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("streams reasoning-delta chunks before assistant/message", async () => {
    const store = createMemorySessionStore();
    const session = store.create();
    const llm = createReplayAdapter([{ content: "pong", reasoning: "think hard" }], {
      enableStream: true,
    });

    await runTurn({
      sessionId: session.id,
      userText: "ping",
      store,
      llm,
      tools: createToolRegistry(),
    });

    const events = store.get(session.id).events;
    const chunks = events.filter((e) => e.type === "assistant/chunk");
    const message = events.find((e) => e.type === "assistant/message");
    const reasoningChunks = chunks.filter(
      (e) => e.type === "assistant/chunk" && e.kind === "reasoning",
    );
    expect(reasoningChunks.length).toBeGreaterThanOrEqual(2);
    expect(message?.type).toBe("assistant/message");
    if (message?.type === "assistant/message") {
      expect(message.reasoning).toBe("think hard");
      expect(message.content).toBe("pong");
    }
    const firstReasoning = events.findIndex(
      (e) => e.type === "assistant/chunk" && e.kind === "reasoning",
    );
    const messageIdx = events.findIndex((e) => e.type === "assistant/message");
    expect(firstReasoning).toBeGreaterThan(-1);
    expect(firstReasoning).toBeLessThan(messageIdx);
  });

  it("persists assistant/message.usage from replay stream", async () => {
    const store = createMemorySessionStore();
    const session = store.create();
    const llm = createReplayAdapter(
      [
        {
          content: "pong",
          usage: { inputTokens: 9, outputTokens: 2 },
        },
      ],
      { enableStream: true },
    );

    await runTurn({
      sessionId: session.id,
      userText: "ping",
      store,
      llm,
      tools: createToolRegistry(),
    });

    const message = store
      .get(session.id)
      .events.find((e) => e.type === "assistant/message");
    expect(message).toMatchObject({
      type: "assistant/message",
      usage: { inputTokens: 9, outputTokens: 2 },
    });
    const usageChunk = store
      .get(session.id)
      .events.find((e) => e.type === "assistant/chunk" && e.kind === "usage");
    expect(usageChunk).toMatchObject({
      type: "assistant/chunk",
      kind: "usage",
      usage: { inputTokens: 9, outputTokens: 2 },
    });
  });

  it("passes image blocks when adapter declares image modality", async () => {
    const store = createMemorySessionStore();
    const session = store.create();
    const png = new Uint8Array([1, 2, 3]);
    let sawImage = false;
    const llm = {
      id: "vision",
      inputModalities: ["text", "image"] as const,
      async chat(req: {
        messages: readonly { role: string; content: unknown }[];
        resolveImage?: (id: string) => Promise<{ mediaType: string; data: Uint8Array }>;
      }) {
        const user = req.messages.find((m) => m.role === "user");
        expect(Array.isArray(user?.content)).toBe(true);
        const bytes = await req.resolveImage?.("sha256:ab");
        expect(bytes?.data).toEqual(png);
        sawImage = true;
        return { content: "saw" };
      },
    };

    const result = await runTurn({
      sessionId: session.id,
      userText: "see",
      userContent: [
        { type: "text", text: "see" },
        {
          type: "image",
          attachment: {
            attachmentId: "sha256:ab",
            mediaType: "image/png",
            bytes: 3,
            width: 1,
            height: 1,
          },
        },
      ],
      store,
      llm,
      tools: createToolRegistry(),
      resolveImage: async () => ({ mediaType: "image/png", data: png }),
    });
    expect(result.assistantText).toBe("saw");
    expect(sawImage).toBe(true);
  });

  it("ends the turn when a tool returns concludesTurn (DSH)", async () => {
    const store = createMemorySessionStore();
    const session = store.create();
    const tools = createToolRegistry();
    tools.register({
      name: "finish",
      description: "finish",
      parameters: { type: "object" },
      async execute() {
        return { content: "done", concludesTurn: true };
      },
    });
    const llm = createReplayAdapter([
      {
        content: "",
        toolCalls: [{ id: "c1", name: "finish", arguments: {} }],
      },
      { content: "should-not-run" },
    ]);
    const result = await runTurn({
      sessionId: session.id,
      userText: "go",
      store,
      llm,
      tools,
    });
    expect(result.assistantText).toBe("");
    expect(result.steps).toBe(1);
    expect(result.toolOk).toBe(1);
    const end = store.get(session.id).events.find((e) => e.type === "turn/end");
    expect(end).toMatchObject({
      type: "turn/end",
      reason: { kind: "completed" },
    });
    const msgs = deriveMessages(store.get(session.id).events);
    expect(
      msgs.some((m) => m.role === "assistant" && m.content === "should-not-run"),
    ).toBe(false);
    expect(msgs.some((m) => m.role === "tool" && m.content === "done")).toBe(true);
  });

  it("ends the turn when extras.concludeTurn is called (DSH)", async () => {
    const store = createMemorySessionStore();
    const session = store.create();
    const tools = createToolRegistry();
    tools.register({
      name: "finish",
      description: "finish",
      parameters: { type: "object" },
      async execute(_args, _signal, extras) {
        extras?.concludeTurn();
        return { content: "done-via-extras" };
      },
    });
    const llm = createReplayAdapter([
      {
        content: "",
        toolCalls: [{ id: "c1", name: "finish", arguments: {} }],
      },
      { content: "should-not-run" },
    ]);
    const result = await runTurn({
      sessionId: session.id,
      userText: "go",
      store,
      llm,
      tools,
    });
    expect(result.steps).toBe(1);
    expect(result.toolOk).toBe(1);
    const msgs = deriveMessages(store.get(session.id).events);
    expect(msgs.some((m) => m.role === "tool" && m.content === "done-via-extras")).toBe(
      true,
    );
    expect(
      msgs.some((m) => m.role === "assistant" && m.content === "should-not-run"),
    ).toBe(false);
  });

  it("closes the turn on unknown mid-turn errors (false-idle guard)", async () => {
    const store = createMemorySessionStore();
    const session = store.create();
    const tools = createToolRegistry();
    const llm = {
      id: "boom",
      async chat() {
        throw new TypeError("provider socket melted");
      },
    };
    await expect(
      runTurn({
        sessionId: session.id,
        userText: "go",
        store,
        llm,
        tools,
        // A bare socket death is retryable by default (the retry policy is a
        // blacklist), so the default budget would sleep through ~31s of real
        // backoff. This test is about the turn closing, not about retrying.
        llmRetry: { maxRetries: 0 },
      }),
    ).rejects.toThrow(/provider socket melted/);
    const events = store.get(session.id).events;
    expect(events.some((e) => e.type === "turn/start")).toBe(true);
    const end = events.find((e) => e.type === "turn/end");
    // Unclassified throws close as turn/end error. aborted/legacy painted
    // 「已停止」 and hid the failure.
    expect(end?.type === "turn/end" && end.reason.kind).toBe("error");
    expect(sessionHasOpenTurn(events)).toBe(false);
  });

  it("repairs orphan open turns before starting a new turn", async () => {
    const store = createMemorySessionStore();
    const session = store.create();
    store.append(session.id, {
      type: "turn/start",
      ts: 1,
      turnId: "orphan-a",
    });
    store.append(session.id, {
      type: "turn/start",
      ts: 2,
      turnId: "orphan-b",
    });
    expect(sessionHasOpenTurn(store.get(session.id).events)).toBe(true);

    const tools = createToolRegistry();
    const llm = createReplayAdapter([{ content: "ok" }]);
    await runTurn({
      sessionId: session.id,
      userText: "continue",
      store,
      llm,
      tools,
    });

    const events = store.get(session.id).events;
    expect(sessionHasOpenTurn(events)).toBe(false);
    const interrupted = events.filter(
      (e) => e.type === "turn/end" && e.reason.kind === "interrupted",
    );
    expect(interrupted.map((e) => (e.type === "turn/end" ? e.turnId : ""))).toEqual(
      expect.arrayContaining(["orphan-a", "orphan-b"]),
    );
  });
});
