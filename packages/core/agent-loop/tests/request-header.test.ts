import { beforeEach, describe, expect, it } from "vitest";
import { createMemorySessionStore } from "@xrkseek/core-session";
import { foldRequestHeader } from "@xrkseek/core-session";
import type { LlmAdapter } from "@xrkseek/llm";
import { createReplayAdapter } from "@xrkseek/llm-replay";
import { createRoutingLlmAdapter } from "@xrkseek/llm-registry";
import {
  diffToolRegistryNames,
  forgetRequestHeaderCache,
  maybeAppendRequestHeader,
} from "../src/request-header-log.js";
import {
  clearSeriesBaselineAnchors,
  hydrateSeriesBaselineFromLog,
} from "../src/series-baseline.js";

describe("diffToolRegistryNames", () => {
  it("sorts added and removed; ignores schema-only identity", () => {
    expect(
      diffToolRegistryNames(
        [
          { name: "bash", description: "a", parameters: { type: "object" } },
          { name: "read", description: "b", parameters: { type: "object" } },
        ],
        [
          { name: "read", description: "changed", parameters: { type: "object" } },
          { name: "write", description: "c", parameters: { type: "object" } },
        ],
      ),
    ).toEqual({ added: ["write"], removed: ["bash"] });
  });
});

describe("maybeAppendRequestHeader", () => {
  beforeEach(() => {
    forgetRequestHeaderCache();
    clearSeriesBaselineAnchors();
  });

  it("logs request/header when routing LLM route is known", () => {
    const store = createMemorySessionStore();
    const sessionId = store.create().id;
    const llm = createRoutingLlmAdapter({
      id: "route-log",
      getSelection: () => ({ provider: "deepseek", model: "deepseek-v4-flash" }),
      resolveAdapter: () => createReplayAdapter([{ content: "ok" }]),
    });

    maybeAppendRequestHeader({
      store,
      sessionId,
      turnId: "turn_1",
      llm,
      now: () => 1000,
    });

    const header = foldRequestHeader(store.get(sessionId).events);
    expect(header).toEqual({
      config: { provider: "deepseek", model: "deepseek-v4-flash" },
    });

    maybeAppendRequestHeader({
      store,
      sessionId,
      turnId: "turn_1",
      llm,
      now: () => 1001,
    });
    expect(
      store.get(sessionId).events.filter((e) => e.type === "request/header"),
    ).toHaveLength(1);
  });

  it("auto path logs slim system-only rewrite; fold keeps prior tools", () => {
    const store = createMemorySessionStore();
    const sessionId = store.create().id;
    const llm = createRoutingLlmAdapter({
      id: "route-log",
      getSelection: () => ({ provider: "deepseek", model: "deepseek-v4-flash" }),
      resolveAdapter: () => createReplayAdapter([{ content: "ok" }]),
    });
    const tools = [
      {
        name: "bash",
        description: "shell",
        parameters: { type: "object" },
      },
    ];

    maybeAppendRequestHeader({
      store,
      sessionId,
      turnId: "turn_1",
      llm,
      now: () => 1000,
      system: "base system",
      tools,
    });
    maybeAppendRequestHeader({
      store,
      sessionId,
      turnId: "turn_1",
      llm,
      now: () => 1001,
      system: "base system\n+inject noise",
      tools,
    });
    const headers = store
      .get(sessionId)
      .events.filter((e) => e.type === "request/header");
    expect(headers).toHaveLength(2);
    // Slim delta: tokens+hash only — no duplicated standing prompt body.
    expect(headers[1]?.header.system).toBeUndefined();
    expect(typeof headers[1]?.header.systemTokens).toBe("number");
    expect(typeof headers[1]?.header.systemHash).toBe("string");
    // Slim row omits tools[] — must not look like a registry wipe.
    expect(headers[1]?.header.tools).toBeUndefined();
    // Fold keeps the first full system (series baseline) + prior tools.
    expect(foldRequestHeader(store.get(sessionId).events)).toMatchObject({
      system: "base system",
      tools: [
        {
          name: "bash",
          description: "shell",
          parameters: { type: "object" },
        },
      ],
    });
    expect(
      store.get(sessionId).events.filter(
        (e) =>
          e.type === "user/message" &&
          e.source?.kind === "tool-registry",
      ),
    ).toHaveLength(0);

    maybeAppendRequestHeader({
      store,
      sessionId,
      turnId: "turn_1",
      llm,
      now: () => 1002,
      reason: "change",
      system: "after compact",
      tools,
    });
    const afterExplicit = store
      .get(sessionId)
      .events.filter((e) => e.type === "request/header");
    expect(afterExplicit).toHaveLength(3);
    // Explicit reason (compact / overflow) must land the full system body so
    // hydrateSeriesBaselineFromLog can recover the post-compact series head.
    expect(afterExplicit[2]?.header.system).toBe("after compact");
    expect(typeof afterExplicit[2]?.header.systemTokens).toBe("number");
    expect(afterExplicit[2]?.header.systemHash).not.toBe(
      headers[1]?.header.systemHash,
    );

    // Simulate Host restart after a real compaction cut: forced header must
    // carry the full system body so in-history hydrate can recover message-0.
    store.append(sessionId, {
      type: "context/compaction",
      ts: 1003,
      reason: "auto",
      summary: "old",
      recent: "",
    });
    maybeAppendRequestHeader({
      store,
      sessionId,
      turnId: "turn_2",
      llm,
      now: () => 1004,
      reason: "change",
      system: "post-compact head",
      tools,
    });
    const postCut = store
      .get(sessionId)
      .events.filter((e) => e.type === "request/header")
      .at(-1);
    expect(postCut?.header.system).toBe("post-compact head");
    clearSeriesBaselineAnchors();
    const flash = {
      id: "ds",
      systemPromptUpdate: "in-history",
      async chat() {
        return { content: "" };
      },
    } as LlmAdapter;
    expect(
      hydrateSeriesBaselineFromLog(
        sessionId,
        flash,
        store.get(sessionId).events,
      ),
    ).toBe("post-compact head");
  });

  it("emits tool-registry inject on name add/remove; skips schema-only", () => {
    const store = createMemorySessionStore();
    const sessionId = store.create().id;
    const llm = createRoutingLlmAdapter({
      id: "route-log",
      getSelection: () => ({ provider: "deepseek", model: "deepseek-v4-flash" }),
      resolveAdapter: () => createReplayAdapter([{ content: "ok" }]),
    });

    maybeAppendRequestHeader({
      store,
      sessionId,
      turnId: "turn_1",
      llm,
      now: () => 1000,
      tools: [
        {
          name: "bash",
          description: "shell",
          parameters: { type: "object" },
        },
      ],
    });
    maybeAppendRequestHeader({
      store,
      sessionId,
      turnId: "turn_1",
      llm,
      now: () => 1001,
      tools: [
        {
          name: "bash",
          description: "shell v2",
          parameters: { type: "object", properties: { cmd: { type: "string" } } },
        },
      ],
    });
    expect(
      store.get(sessionId).events.filter(
        (e) =>
          e.type === "user/message" &&
          e.source?.kind === "tool-registry",
      ),
    ).toHaveLength(0);

    maybeAppendRequestHeader({
      store,
      sessionId,
      turnId: "turn_1",
      llm,
      now: () => 1002,
      tools: [
        {
          name: "bash",
          description: "shell v2",
          parameters: { type: "object", properties: { cmd: { type: "string" } } },
        },
        {
          name: "read_file",
          description: "read",
          parameters: { type: "object" },
        },
      ],
    });
    const updates = store
      .get(sessionId)
      .events.filter(
        (e) =>
          e.type === "user/message" &&
          e.source?.kind === "tool-registry",
      );
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      source: {
        kind: "tool-registry",
        form: "update",
        added: ["read_file"],
        removed: [],
      },
    });
    expect(String(updates[0]!.content)).toContain("Added: read_file");

    maybeAppendRequestHeader({
      store,
      sessionId,
      turnId: "turn_1",
      llm,
      now: () => 1003,
      tools: [
        {
          name: "read_file",
          description: "read",
          parameters: { type: "object" },
        },
      ],
    });
    const updates2 = store
      .get(sessionId)
      .events.filter(
        (e) =>
          e.type === "user/message" &&
          e.source?.kind === "tool-registry",
      );
    expect(updates2).toHaveLength(2);
    expect(updates2[1]).toMatchObject({
      source: {
        kind: "tool-registry",
        form: "update",
        added: [],
        removed: ["bash"],
      },
    });
  });
});
