import { describe, expect, it } from "vitest";
import {
  foldRequestHeader,
  requestHeaderEquals,
  requestHeaderRouteEquals,
} from "../src/request-header.js";
import type { SessionEvent } from "@xrkseek/protocol";

describe("foldRequestHeader", () => {
  it("returns latest request/header snapshot", () => {
    const events: SessionEvent[] = [
      {
        type: "request/header",
        ts: 1,
        turnId: "t1",
        reason: "initial",
        header: {
          config: { provider: "deepseek", model: "deepseek-v4-flash" },
        },
      },
      {
        type: "request/header",
        ts: 2,
        turnId: "t2",
        reason: "change",
        header: {
          config: {
            provider: "deepseek",
            model: "deepseek-v4-pro",
            reasoningEffort: "high",
          },
        },
      },
    ];
    expect(foldRequestHeader(events)).toEqual({
      config: {
        provider: "deepseek",
        model: "deepseek-v4-pro",
        reasoningEffort: "high",
      },
    });
  });

  it("keeps prior system when latest tools header is hash-only", () => {
    const events: SessionEvent[] = [
      {
        type: "request/header",
        ts: 1,
        turnId: "t1",
        reason: "initial",
        header: {
          config: { provider: "opencode-go", model: "beam-free" },
          system: "persona v1",
          tools: [
            {
              name: "bash",
              description: "shell",
              parameters: { type: "object" },
            },
          ],
        },
      },
      {
        type: "request/header",
        ts: 2,
        turnId: "t1",
        reason: "change",
        header: {
          config: { provider: "opencode-go", model: "beam-free" },
          systemHash: "abc",
          systemTokens: 12,
          tools: [
            {
              name: "bash",
              description: "shell",
              parameters: { type: "object" },
            },
            {
              name: "skill",
              description: "load",
              parameters: { type: "object" },
            },
          ],
        },
      },
    ];
    expect(foldRequestHeader(events)).toEqual({
      config: { provider: "opencode-go", model: "beam-free" },
      system: "persona v1",
      tools: [
        {
          name: "bash",
          description: "shell",
          parameters: { type: "object" },
        },
        {
          name: "skill",
          description: "load",
          parameters: { type: "object" },
        },
      ],
    });
  });

  it("merges slim system-only header with prior tools", () => {
    const events: SessionEvent[] = [
      {
        type: "request/header",
        ts: 1,
        turnId: "t1",
        reason: "initial",
        header: {
          config: { provider: "opencode-go", model: "beam-free" },
          system: "persona v1",
          tools: [
            {
              name: "bash",
              description: "shell",
              parameters: { type: "object" },
            },
          ],
        },
      },
      {
        type: "request/header",
        ts: 2,
        turnId: "t1",
        reason: "change",
        header: {
          config: { provider: "opencode-go", model: "beam-free" },
          system: "persona v1\n\ntime: later",
        },
      },
    ];
    expect(foldRequestHeader(events)).toEqual({
      config: { provider: "opencode-go", model: "beam-free" },
      system: "persona v1\n\ntime: later",
      tools: [
        {
          name: "bash",
          description: "shell",
          parameters: { type: "object" },
        },
      ],
    });
  });

  it("finds the latest header without walking trailing non-header noise from the front", () => {
    const events: SessionEvent[] = [
      {
        type: "request/header",
        ts: 1,
        turnId: "t1",
        reason: "initial",
        header: {
          config: { provider: "deepseek", model: "deepseek-v4-flash" },
        },
      },
      ...Array.from({ length: 200 }, (_, i) => ({
        type: "assistant/chunk" as const,
        ts: 2 + i,
        turnId: "t1",
        content: `chunk-${i}`,
      })),
    ];
    expect(foldRequestHeader(events)).toEqual({
      config: { provider: "deepseek", model: "deepseek-v4-flash" },
    });
  });

  it("compares configs for dedupe", () => {
    expect(
      requestHeaderEquals(
        { config: { provider: "a", model: "m" } },
        { config: { provider: "a", model: "m" } },
      ),
    ).toBe(true);
    expect(
      requestHeaderEquals(
        { config: { provider: "a", model: "m" } },
        { config: { provider: "a", model: "m2" } },
      ),
    ).toBe(false);
  });

  it("route equals ignores system text", () => {
    expect(
      requestHeaderRouteEquals(
        { config: { provider: "a", model: "m" }, system: "one" },
        { config: { provider: "a", model: "m" }, system: "two" },
      ),
    ).toBe(true);
    expect(
      requestHeaderEquals(
        { config: { provider: "a", model: "m" }, system: "one" },
        { config: { provider: "a", model: "m" }, system: "two" },
      ),
    ).toBe(false);
  });
});
