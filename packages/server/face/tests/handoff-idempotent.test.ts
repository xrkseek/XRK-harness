import { describe, expect, it } from "vitest";
import type { SessionEvent } from "@xrkseek/protocol";
import { hasDurableHandoffForCurrentStretch } from "../src/handoff-idempotent.js";

function handoff(
  fromSessionId: string,
  ts: number,
): SessionEvent {
  return {
    type: "user/message",
    ts,
    content: "notice",
    source: {
      kind: "handoff",
      form: "notice",
      via: "subagent",
      fromSessionId,
    },
  };
}

describe("hasDurableHandoffForCurrentStretch", () => {
  it("returns false when the receiver has no handoff from the child", () => {
    const child: SessionEvent[] = [
      { type: "turn/start", ts: 10, turnId: "t1" },
      { type: "turn/end", ts: 20, turnId: "t1", reason: { kind: "completed" } },
    ];
    expect(
      hasDurableHandoffForCurrentStretch([], "child-a", child),
    ).toBe(false);
  });

  it("skips when a handoff already landed and the child is quiet since", () => {
    const child: SessionEvent[] = [
      { type: "turn/start", ts: 10, turnId: "t1" },
      { type: "assistant/message", ts: 15, turnId: "t1", stepId: "s1", content: "a" },
      { type: "turn/end", ts: 20, turnId: "t1", reason: { kind: "completed" } },
    ];
    const parent: SessionEvent[] = [handoff("child-a", 21)];
    expect(
      hasDurableHandoffForCurrentStretch(parent, "child-a", child),
    ).toBe(true);
  });

  it("allows a new notice after the child produces newer activity", () => {
    const child: SessionEvent[] = [
      { type: "turn/start", ts: 10, turnId: "t1" },
      { type: "turn/end", ts: 20, turnId: "t1", reason: { kind: "completed" } },
      { type: "turn/start", ts: 30, turnId: "t2" },
      { type: "assistant/message", ts: 35, turnId: "t2", stepId: "s2", content: "b" },
    ];
    const parent: SessionEvent[] = [handoff("child-a", 21)];
    expect(
      hasDurableHandoffForCurrentStretch(parent, "child-a", child),
    ).toBe(false);
  });

  it("treats any handoff as covering when the child never moved again", () => {
    const child: SessionEvent[] = [
      {
        type: "assistant/message",
        ts: 5,
        turnId: "t",
        stepId: "s",
        content: "x",
      },
    ];
    const parent: SessionEvent[] = [handoff("child-a", 6)];
    expect(
      hasDurableHandoffForCurrentStretch(parent, "child-a", child),
    ).toBe(true);
  });

  it("opens a fresh stretch when same-ms activity follows the covered event", () => {
    // Parent handoff ts equals the last covered activity; a later log-index
    // turn/start with the same wall clock must still re-notify.
    const child: SessionEvent[] = [
      { type: "turn/start", ts: 10, turnId: "t1" },
      {
        type: "assistant/message",
        ts: 20,
        turnId: "t1",
        stepId: "s1",
        content: "done",
      },
      { type: "turn/end", ts: 20, turnId: "t1", reason: { kind: "completed" } },
      { type: "turn/start", ts: 20, turnId: "t2" },
    ];
    const parent: SessionEvent[] = [handoff("child-a", 20)];
    expect(
      hasDurableHandoffForCurrentStretch(parent, "child-a", child),
    ).toBe(false);
  });
});
