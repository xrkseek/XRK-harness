/**
 * Coalesce rapid `assistant/chunk` mux frames per session so multi-session
 * streams do not serialize hundreds of WS frames per second on the Host.
 * Client already merges consecutive deltas; this cuts the cross-process fanout.
 */

import type { FaceWireSessionEvent } from "./adapt/wire-event.js";
import type { MuxFrame } from "./types.js";

const DEFAULT_BATCH_MS = 12;

type SessionEventFrame = Extract<MuxFrame, { type: "session/event" }> & {
  readonly event: FaceWireSessionEvent;
};

type TextishChunk = {
  readonly type: "text-delta" | "reasoning-delta";
  readonly index: number;
  readonly text: string;
};

type ChunkData = {
  readonly turn: number;
  readonly step: number;
  readonly chunk: TextishChunk;
};

export type ChunkMuxBatcher = {
  /** Publish or hold a session/event frame; non-chunk frames flush first. */
  publish(frame: SessionEventFrame, publishNow: (frame: MuxFrame) => void): void;
  /** Force-publish any held frames for one session (or all). */
  flush(
    publishNow: (frame: MuxFrame) => void,
    sessionId?: string,
  ): void;
  /** Drop held frames without publishing (wiped session). */
  drop(sessionId: string): void;
};

function readChunkData(event: FaceWireSessionEvent): ChunkData | undefined {
  if (event.type !== "assistant/chunk") return undefined;
  if (!event.data || typeof event.data !== "object") return undefined;
  const data = event.data as {
    turn?: unknown;
    step?: unknown;
    chunk?: { type?: unknown; index?: unknown; text?: unknown };
  };
  const chunk = data.chunk;
  if (
    typeof data.turn !== "number" ||
    typeof data.step !== "number" ||
    !chunk ||
    typeof chunk !== "object" ||
    (chunk.type !== "text-delta" && chunk.type !== "reasoning-delta") ||
    typeof chunk.index !== "number" ||
    typeof chunk.text !== "string"
  ) {
    return undefined;
  }
  return {
    turn: data.turn,
    step: data.step,
    chunk: {
      type: chunk.type,
      index: chunk.index,
      text: chunk.text,
    },
  };
}

function deltaKey(data: ChunkData): string {
  return `${data.turn}\0${data.step}\0${data.chunk.type}\0${data.chunk.index}`;
}

function mergeTextDeltas(
  head: SessionEventFrame,
  next: SessionEventFrame,
): SessionEventFrame | undefined {
  const headData = readChunkData(head.event);
  const nextData = readChunkData(next.event);
  if (!headData || !nextData) return undefined;
  if (deltaKey(headData) !== deltaKey(nextData)) return undefined;
  return {
    ...next,
    event: {
      ...next.event,
      data: {
        turn: nextData.turn,
        step: nextData.step,
        chunk: {
          type: nextData.chunk.type,
          index: nextData.chunk.index,
          text: `${headData.chunk.text}${nextData.chunk.text}`,
        },
      },
    },
  };
}

export function createChunkMuxBatcher(
  options?: { readonly batchMs?: number },
): ChunkMuxBatcher {
  const batchMs = options?.batchMs ?? DEFAULT_BATCH_MS;
  const pending = new Map<
    string,
    {
      frames: SessionEventFrame[];
      timer: ReturnType<typeof setTimeout> | undefined;
    }
  >();

  const flushSession = (
    sessionId: string,
    publishNow: (frame: MuxFrame) => void,
  ): void => {
    const row = pending.get(sessionId);
    if (!row) return;
    pending.delete(sessionId);
    if (row.timer) clearTimeout(row.timer);
    for (const frame of row.frames) publishNow(frame);
  };

  return {
    publish(frame, publishNow) {
      const sessionId = frame.sessionId;
      if (!readChunkData(frame.event)) {
        flushSession(sessionId, publishNow);
        publishNow(frame);
        return;
      }
      let row = pending.get(sessionId);
      if (!row) {
        row = { frames: [], timer: undefined };
        pending.set(sessionId, row);
        row.timer = setTimeout(() => {
          flushSession(sessionId, publishNow);
        }, batchMs);
        row.timer.unref?.();
      }
      const last = row.frames[row.frames.length - 1];
      if (last) {
        const merged = mergeTextDeltas(last, frame);
        if (merged) {
          row.frames[row.frames.length - 1] = merged;
          return;
        }
      }
      row.frames.push(frame);
    },
    flush(publishNow, sessionId) {
      if (sessionId !== undefined) {
        flushSession(sessionId, publishNow);
        return;
      }
      for (const id of [...pending.keys()]) {
        flushSession(id, publishNow);
      }
    },
    drop(sessionId) {
      const row = pending.get(sessionId);
      if (!row) return;
      pending.delete(sessionId);
      if (row.timer) clearTimeout(row.timer);
    },
  };
}
