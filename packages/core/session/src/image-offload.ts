/**
 * Durable image offload: log `image/offload`, project marks in deriveMessages.
 * Selections survive resume and fork with the seeded prefix.
 * Shadowed (pre-compaction) images are described by id, never re-sent.
 */

import {
  asContentBlocks,
  type ChatMessage,
  type ContentBlock,
  type ImageOffloadTarget,
  type MessageContent,
  type SessionEvent,
} from "@xrkseek/protocol";
import { readSessionEvents } from "./seq.js";
import type { SessionStore } from "./store.js";

/** Latest compaction index — local copy to avoid compaction ↔ offload cycles. */
function latestCompactionIndex(
  events: readonly SessionEvent[],
): number | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i]!.type === "context/compaction") return i;
  }
  return undefined;
}

/** Match `@xrkseek/attachment` request bound (DSH rc.8). */
export const DEFAULT_MAX_REQUEST_IMAGE_BYTES = 20 * 1024 * 1024;

/**
 * Soft count cap for retained (non-offloaded) images on the current surface
 * (DSH pi-ai `DEFAULT_MAX_REQUEST_IMAGES=50`). Many small images can still
 * blow vision tokens under the byte bound alone.
 */
export const DEFAULT_MAX_REQUEST_IMAGES = 50;

/**
 * Default count low-water after a high-water trip (product: 50→15).
 * Face `agent-loop.maxRequestImageLowWater` overrides at runtime.
 *
 * Closed rule:
 * - Under `maxImages` / `maxBytes` → no-op (runtime unchanged).
 * - Count trip → drain to `min(lowWater, maxImages)` so small custom caps
 *   still stop at the high-water (same as pre-hysteresis).
 * - Byte trip only → stop at `maxBytes` (newest large shot stays visible).
 * Wire twin in `@xrkseek/attachment`.
 */
export const IMAGE_OFFLOAD_COUNT_LOW_WATER = 15;

/**
 * Drain floors once a high-water trip is active.
 * - Bytes → stop at high-water (keep newest pixels).
 * - Count → stop at `lowWater` (clamped to the live cap); byte-only trips
 *   must not over-strip by count.
 */
export function resolveImageOffloadDrainFloors(input: {
  readonly maxBytes: number;
  readonly maxImages: number;
  readonly overBytes: boolean;
  readonly overCount: boolean;
  /** Count drain floor; default {@link IMAGE_OFFLOAD_COUNT_LOW_WATER}. */
  readonly lowWater?: number;
}): { readonly bytesFloor: number; readonly countFloor: number } {
  const bytesFloor =
    input.maxBytes > 0 ? input.maxBytes : Number.POSITIVE_INFINITY;
  const lowWater =
    typeof input.lowWater === "number" &&
    Number.isFinite(input.lowWater) &&
    input.lowWater >= 1
      ? Math.floor(input.lowWater)
      : IMAGE_OFFLOAD_COUNT_LOW_WATER;
  if (input.overCount && input.maxImages > 0) {
    return {
      bytesFloor,
      countFloor: Math.max(1, Math.min(lowWater, input.maxImages)),
    };
  }
  return {
    bytesFloor,
    countFloor:
      input.maxImages > 0 ? input.maxImages : Number.POSITIVE_INFINITY,
  };
}

/**
 * Max unique shadowed attachment ids named after a compaction window swap.
 * Ids are text — the bound keeps the pointer message short (no pixels).
 */
export const MAX_DESCRIBED_SHADOWED_IMAGES = 8;

/** True when content still carries image blocks (incl. durable offloaded marks). */
export function messageHasImageBlocks(content: MessageContent): boolean {
  if (typeof content === "string") return false;
  return content.some((b) => b.type === "image");
}

function base64PayloadBytes(bytes: number): number {
  return Math.ceil((bytes * 4) / 3);
}

function imageContentFromEvent(
  ev: SessionEvent,
): MessageContent | undefined {
  if (ev.type === "user/message") return ev.content;
  if (ev.type === "tool/result") return ev.result.content;
  return undefined;
}

/** Fold all `image/offload` marks: log index → selected image indexes. */
export function foldImageOffloadMarks(
  events: readonly SessionEvent[],
): ReadonlyMap<number, ReadonlySet<number>> {
  const out = new Map<number, Set<number>>();
  for (const ev of events) {
    if (ev.type !== "image/offload") continue;
    for (const target of ev.targets) {
      let set = out.get(target.seq);
      if (!set) {
        set = new Set();
        out.set(target.seq, set);
      }
      for (const index of target.imageIndexes) set.add(index);
    }
  }
  return out;
}

/**
 * Project selected image occurrences to `offloaded: true` (immutable content).
 * Indexes count every image in depth-first order, including already marked ones.
 */
export function projectOffloadedImages(
  content: MessageContent,
  indexes: ReadonlySet<number> | readonly number[] | undefined,
): MessageContent {
  if (!indexes) return content;
  const count = "size" in indexes ? indexes.size : indexes.length;
  if (count === 0) return content;
  const want = indexes instanceof Set ? indexes : new Set(indexes);
  let imageIndex = 0;
  let changed = false;
  const visit = (blocks: readonly ContentBlock[]): ContentBlock[] => {
    let next: ContentBlock[] | undefined;
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i]!;
      let projected = block;
      if (block.type === "image") {
        if (want.has(imageIndex) && block.offloaded !== true) {
          projected = { ...block, offloaded: true };
          changed = true;
        }
        imageIndex += 1;
      }
      if (projected !== block) {
        next ??= blocks.slice(0, i);
        next.push(projected);
      } else if (next) {
        next.push(block);
      }
    }
    return next ?? (blocks as ContentBlock[]);
  };
  if (typeof content === "string") return content;
  const projected = visit(asContentBlocks(content));
  return changed ? projected : content;
}

function contentImageBytes(content: MessageContent): readonly number[] {
  if (typeof content === "string") return [];
  const bytes: number[] = [];
  for (const block of asContentBlocks(content)) {
    if (block.type !== "image") continue;
    bytes.push(
      block.offloaded === true ? 0 : base64PayloadBytes(block.attachment.bytes),
    );
  }
  return bytes;
}

/**
 * Plan additional offload targets so retained (non-offloaded) image payload
 * fits `maxBytes`. Skips assistant nodes.
 *
 * Scope = **current model surface only** (events after the latest
 * `context/compaction`), matching DSH `offloadOldestImages(session,
 * session.surface.nodes, …)`. Shadowed pre-compaction images are already
 * text pointers via {@link describeShadowedImages}; counting their bytes
 * would inflate the budget and force offloads of live window images that
 * still fit on the wire.
 *
 * Prefer **oldest** retained occurrences first (DSH `offloadOldestImages`).
 * Keeping the newest images on the wire matters for model UX: a fresh
 * `read_image` / user paste must still be visible after the budget trip.
 *
 * Cost (DSH-documented, intentional): rewriting an early image ends provider
 * conversation-prefix reuse at that message. Callers must not pile on
 * series/tools baseline breaks for this — that would be an extra cache cliff.
 * Count trips drain to `lowWater` (default
 * {@link IMAGE_OFFLOAD_COUNT_LOW_WATER}) so the next screenshots do not each
 * repeat that cliff. Face: `agent-loop.maxRequestImageLowWater`.
 */
export function planImageOffloadTargets(
  events: readonly SessionEvent[],
  maxBytes: number = DEFAULT_MAX_REQUEST_IMAGE_BYTES,
  maxImages: number = DEFAULT_MAX_REQUEST_IMAGES,
  lowWater: number = IMAGE_OFFLOAD_COUNT_LOW_WATER,
): ImageOffloadTarget[] {
  if (maxBytes <= 0 && maxImages <= 0) return [];
  const marks = foldImageOffloadMarks(events);
  type Occ = { seq: number; imageIndex: number; bytes: number };
  const occurrences: Occ[] = [];
  let total = 0;
  const compactIndex = latestCompactionIndex(events);
  const startSeq = compactIndex === undefined ? 0 : compactIndex + 1;

  for (let seq = startSeq; seq < events.length; seq++) {
    const content = imageContentFromEvent(events[seq]!);
    if (content === undefined) continue;
    const projected = projectOffloadedImages(content, marks.get(seq));
    const bytes = contentImageBytes(projected);
    for (let imageIndex = 0; imageIndex < bytes.length; imageIndex++) {
      const b = bytes[imageIndex]!;
      if (b <= 0) continue;
      occurrences.push({ seq, imageIndex, bytes: b });
      total += b;
    }
  }

  let count = occurrences.length;
  const overBytes = maxBytes > 0 && total > maxBytes;
  const overCount = maxImages > 0 && count > maxImages;
  if (!overBytes && !overCount) return [];

  const { bytesFloor, countFloor } = resolveImageOffloadDrainFloors({
    maxBytes,
    maxImages,
    overBytes,
    overCount,
    lowWater,
  });

  const bySeq = new Map<number, number[]>();
  // Oldest-first: chronological occurrence order (stable within a seq).
  for (const occ of occurrences) {
    if (total <= bytesFloor && count <= countFloor) break;
    const list = bySeq.get(occ.seq) ?? [];
    list.push(occ.imageIndex);
    bySeq.set(occ.seq, list);
    total -= occ.bytes;
    count -= 1;
  }

  const targets: ImageOffloadTarget[] = [];
  for (const [seq, imageIndexes] of bySeq) {
    imageIndexes.sort((a, b) => a - b);
    targets.push({ seq, imageIndexes });
  }
  targets.sort((a, b) => a.seq - b.seq);
  return targets;
}

/**
 * Shadowed pre-compaction images, described by id instead of re-attached.
 *
 * Re-projecting pixels charged vision tokens every turn and read as a fresh
 * paste after repeated compactions. Name unique ids from user **and**
 * tool/result (most screenshots arrive via `read_image`) so the model can
 * pull one back. Newest shadowed first; duplicate attachmentIds collapse.
 */
export function describeShadowedImages(
  events: readonly SessionEvent[],
  compactIndex: number,
  maxIds: number = MAX_DESCRIBED_SHADOWED_IMAGES,
): ChatMessage[] {
  if (maxIds <= 0 || compactIndex <= 0) return [];
  const marks = foldImageOffloadMarks(events);
  const seen = new Set<string>();
  const lines: string[] = [];
  for (let seq = compactIndex - 1; seq >= 0 && lines.length < maxIds; seq--) {
    const content = imageContentFromEvent(events[seq]!);
    if (content === undefined) continue;
    const projected = projectOffloadedImages(content, marks.get(seq));
    if (!messageHasImageBlocks(projected)) continue;
    for (const block of asContentBlocks(projected)) {
      if (block.type !== "image") continue;
      const a = block.attachment;
      if (seen.has(a.attachmentId)) continue;
      seen.add(a.attachmentId);
      lines.push(`- ${a.attachmentId} (${a.mediaType} ${a.width}x${a.height})`);
      if (lines.length >= maxIds) break;
    }
  }
  if (lines.length === 0) return [];
  lines.reverse();
  return [
    {
      role: "user",
      content:
        "Prior images (not re-attached; `read_image file_path=<id>`):\n" +
        lines.join("\n"),
    },
  ];
}

/**
 * Append one `image/offload` when the current log would exceed the request
 * image budget. Returns whether an event was written (caller should re-read).
 */
export function ensureDurableImageOffloads(
  store: SessionStore,
  sessionId: string,
  maxBytes: number = DEFAULT_MAX_REQUEST_IMAGE_BYTES,
  now: () => number = () => Date.now(),
  maxImages: number = DEFAULT_MAX_REQUEST_IMAGES,
  lowWater: number = IMAGE_OFFLOAD_COUNT_LOW_WATER,
): boolean {
  const events = readSessionEvents(store, sessionId);
  const targets = planImageOffloadTargets(
    events,
    maxBytes,
    maxImages,
    lowWater,
  );
  if (targets.length === 0) return false;
  store.append(sessionId, {
    type: "image/offload",
    ts: now(),
    targets,
  });
  return true;
}
