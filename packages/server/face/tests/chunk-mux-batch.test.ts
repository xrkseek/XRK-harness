import { afterEach, describe, expect, it, vi } from "vitest";
import { createChunkMuxBatcher } from "../src/chunk-mux-batch.js";
import type { MuxFrame } from "../src/types.js";

function textDelta(
  sessionId: string,
  seq: number,
  text: string,
): Extract<MuxFrame, { type: "session/event" }> {
  return {
    type: "session/event",
    sessionId,
    seq,
    event: {
      type: "assistant/chunk",
      seq,
      time: seq,
      data: {
        turn: 1,
        step: 1,
        chunk: { type: "text-delta", index: 0, text },
      },
    },
  };
}

function turnEnd(
  sessionId: string,
  seq: number,
): Extract<MuxFrame, { type: "session/event" }> {
  return {
    type: "session/event",
    sessionId,
    seq,
    event: {
      type: "turn/end",
      seq,
      time: seq,
      data: { turn: 1 },
    },
  };
}

describe("createChunkMuxBatcher", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("merges consecutive text-deltas in the batch window", () => {
    vi.useFakeTimers();
    const batcher = createChunkMuxBatcher({ batchMs: 12 });
    const published: MuxFrame[] = [];
    const publishNow = (frame: MuxFrame) => {
      published.push(frame);
    };

    batcher.publish(textDelta("s1", 1, "hel"), publishNow);
    batcher.publish(textDelta("s1", 2, "lo"), publishNow);
    expect(published).toHaveLength(0);

    vi.advanceTimersByTime(12);
    expect(published).toHaveLength(1);
    const ev = published[0] as Extract<MuxFrame, { type: "session/event" }>;
    expect(ev.event).toMatchObject({
      type: "assistant/chunk",
      data: { chunk: { type: "text-delta", text: "hello" } },
    });
    expect(ev.seq).toBe(2);
  });

  it("flushes held deltas before a non-chunk event", () => {
    const batcher = createChunkMuxBatcher({ batchMs: 50 });
    const published: MuxFrame[] = [];
    const publishNow = (frame: MuxFrame) => {
      published.push(frame);
    };

    batcher.publish(textDelta("s1", 1, "a"), publishNow);
    batcher.publish(turnEnd("s1", 2), publishNow);
    expect(published).toHaveLength(2);
    expect(
      (published[0] as Extract<MuxFrame, { type: "session/event" }>).event,
    ).toMatchObject({
      type: "assistant/chunk",
      data: { chunk: { text: "a" } },
    });
    expect(
      (published[1] as Extract<MuxFrame, { type: "session/event" }>).event,
    ).toMatchObject({ type: "turn/end" });
  });

  it("drop discards without publishing", () => {
    vi.useFakeTimers();
    const batcher = createChunkMuxBatcher({ batchMs: 12 });
    const published: MuxFrame[] = [];
    batcher.publish(textDelta("s1", 1, "x"), (frame) => published.push(frame));
    batcher.drop("s1");
    vi.advanceTimersByTime(20);
    expect(published).toHaveLength(0);
  });
});
