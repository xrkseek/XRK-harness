import type { ChatMessage, MessageContent } from "@xrkseek/protocol";
import { asContentBlocks } from "@xrkseek/protocol";
import type { ImageAttachmentRef } from "./types.js";

/** Default bound for inlined base64 image payload (DSH rc.8). */
export const DEFAULT_MAX_REQUEST_IMAGE_BYTES = 20 * 1024 * 1024;

/** Soft count cap (DSH pi-ai `DEFAULT_MAX_REQUEST_IMAGES`). */
export const DEFAULT_MAX_REQUEST_IMAGES = 50;

/**
 * Default count low-water after a high-water trip. Must match core-session
 * `IMAGE_OFFLOAD_COUNT_LOW_WATER` (Face `agent-loop.maxRequestImageLowWater`).
 */
export const IMAGE_OFFLOAD_COUNT_LOW_WATER = 15;

/**
 * Drain floors once a high-water trip is active (same closed rule as
 * core-session `resolveImageOffloadDrainFloors`).
 */
export function resolveImageOffloadDrainFloors(input: {
  readonly maxBytes: number;
  readonly maxImages: number;
  readonly overBytes: boolean;
  readonly overCount: boolean;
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
 * Generic fallback when no attachment ref is available (tests / legacy).
 * Prefer {@link requestImageOffloadPlaceholder} so the model can re-read by id.
 */
export const REQUEST_IMAGE_OFFLOAD_PLACEHOLDER =
  "(image omitted to fit request image limits; re-read with read_image if still needed)";

/**
 * Model-visible placeholder for one durable / wire offload (DSH-aligned).
 * Names the attachment so the model can `read_image file_path=<id>` again.
 */
export function requestImageOffloadPlaceholder(
  ref: ImageAttachmentRef,
): string {
  const dims =
    Number.isFinite(ref.width) && Number.isFinite(ref.height)
      ? ` ${ref.width}x${ref.height}`
      : "";
  return (
    `[image omitted to fit request image limits; ${ref.attachmentId}` +
    ` (${ref.mediaType}${dims}).` +
    ` Re-read with read_image file_path=${ref.attachmentId} if still needed.]`
  );
}

function base64PayloadBytes(ref: ImageAttachmentRef): number {
  return Math.ceil((ref.bytes * 4) / 3);
}

function replaceImageBlock(
  content: MessageContent,
  blockIndex: number,
  placeholder: string,
): MessageContent {
  const blocks = [...asContentBlocks(content)];
  blocks[blockIndex] = {
    type: "text",
    text: placeholder,
  };
  return blocks;
}

/**
 * Project durable `offloaded` marks to placeholder text, then replace oldest
 * retained image occurrences until estimated base64 payload fits the bound.
 * Prefer logging `image/offload` via {@link ensureDurableImageOffloads} so
 * restore/fork keep omissions; this remains a wire safety net.
 */
export function offloadRequestImages(
  messages: readonly ChatMessage[],
  maxBytes: number = DEFAULT_MAX_REQUEST_IMAGE_BYTES,
  maxImages: number = DEFAULT_MAX_REQUEST_IMAGES,
  lowWater: number = IMAGE_OFFLOAD_COUNT_LOW_WATER,
): readonly ChatMessage[] {
  if (maxBytes <= 0 && maxImages <= 0) return messages;

  let cloned: ChatMessage[] | undefined;
  const ensure = (): ChatMessage[] => {
    if (!cloned) cloned = messages.map((m) => ({ ...m }));
    return cloned;
  };

  // Durable marks → placeholder text (attachment id stays in the session log).
  for (let msgIndex = 0; msgIndex < messages.length; msgIndex++) {
    const msg = messages[msgIndex]!;
    if (msg.role !== "user" && msg.role !== "tool") continue;
    if (typeof msg.content === "string") continue;
    const blocks = asContentBlocks(msg.content);
    let next: typeof blocks | undefined;
    for (let blockIndex = 0; blockIndex < blocks.length; blockIndex++) {
      const block = blocks[blockIndex]!;
      if (block.type !== "image" || block.offloaded !== true) continue;
      next ??= [...blocks];
      next[blockIndex] = {
        type: "text",
        text: requestImageOffloadPlaceholder(block.attachment),
      };
    }
    if (next) {
      ensure()[msgIndex] = { ...msg, content: next };
    }
  }

  const working = cloned ?? messages;
  const occurrences: {
    msgIndex: number;
    blockIndex: number;
    bytes: number;
    placeholder: string;
  }[] = [];
  for (let msgIndex = 0; msgIndex < working.length; msgIndex++) {
    const msg = working[msgIndex]!;
    if (msg.role !== "user" && msg.role !== "tool") continue;
    if (typeof msg.content === "string") continue;
    const blocks = asContentBlocks(msg.content);
    for (let blockIndex = 0; blockIndex < blocks.length; blockIndex++) {
      const block = blocks[blockIndex]!;
      if (block.type !== "image") continue;
      occurrences.push({
        msgIndex,
        blockIndex,
        bytes: base64PayloadBytes(block.attachment),
        placeholder: requestImageOffloadPlaceholder(block.attachment),
      });
    }
  }

  let total = occurrences.reduce((sum, o) => sum + o.bytes, 0);
  let count = occurrences.length;
  const overBytes = maxBytes > 0 && total > maxBytes;
  const overCount = maxImages > 0 && count > maxImages;
  if (!overBytes && !overCount) return working;

  const { bytesFloor, countFloor } = resolveImageOffloadDrainFloors({
    maxBytes,
    maxImages,
    overBytes,
    overCount,
    lowWater,
  });

  const out = ensure();
  // Oldest-first (same order as durable planImageOffloadTargets / DSH).
  for (const occ of occurrences) {
    if (total <= bytesFloor && count <= countFloor) break;
    const msg = out[occ.msgIndex]!;
    if (
      (msg.role !== "user" && msg.role !== "tool") ||
      typeof msg.content === "string"
    ) {
      continue;
    }
    out[occ.msgIndex] = {
      ...msg,
      content: replaceImageBlock(msg.content, occ.blockIndex, occ.placeholder),
    };
    total -= occ.bytes;
    count -= 1;
  }

  return out;
}
