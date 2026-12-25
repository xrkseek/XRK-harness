/**
 * Provider-neutral message content blocks (session log + Face wire).
 * Attachment bytes live outside the event log — only refs appear here.
 */

/** Raster formats accepted on the v1 image path. */
export type ImageMediaType =
  | "image/png"
  | "image/jpeg"
  | "image/webp"
  | "image/gif";

/**
 * Durable image metadata. `attachmentId` is opaque storage id
 * (e.g. `sha256:…`) — never a filesystem path or bearer URL.
 */
export interface ImageAttachmentRef {
  readonly attachmentId: string;
  readonly mediaType: ImageMediaType;
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
  readonly name?: string;
  /**
   * Absolute OS path when the client resolved one (Desktop drag/drop).
   * Absent for clipboard paste and browser-only uploads.
   */
  readonly sourcePath?: string;
  /** Orientation-applied dimensions before normalization scaling. */
  readonly originalDimensions?: {
    readonly width: number;
    readonly height: number;
  };
}

export interface TextBlock {
  readonly type: "text";
  readonly text: string;
  /**
   * Addressable handle text the harness injects for the model only (image /
   * file pointers). Stays in the log and reaches every model request through
   * {@link flattenText}; user-facing projections (bubbles, session titles)
   * skip it so the reader never sees an attachment id they cannot use.
   */
  readonly modelOnly?: true;
}

export interface ImageBlock {
  readonly type: "image";
  readonly attachment: ImageAttachmentRef;
  /**
   * Durable omission from subsequent model requests (`image/offload`).
   * Original event content stays unchanged; deriveMessages projects this mark.
   */
  readonly offloaded?: true;
}

/**
 * Durable generic-file metadata. Bytes live in AttachmentStore;
 * `attachmentId` is opaque (e.g. `sha256:…`) — never a filesystem path or URL.
 */
export interface FileAttachmentRef {
  readonly attachmentId: string;
  /** Sanitized display name (leaf only; never a path). */
  readonly name: string;
  readonly bytes: number;
  /** Browser/provider MIME when known; optional. */
  readonly mediaType?: string;
  /**
   * Absolute OS path when the client resolved one (Desktop drag/drop).
   * Absent for clipboard paste and browser-only uploads.
   */
  readonly sourcePath?: string;
}

export interface FileBlock {
  readonly type: "file";
  readonly attachment: FileAttachmentRef;
}

/** Core blocks for user/assistant session content (v1 + generic files). */
export type ContentBlock = TextBlock | ImageBlock | FileBlock;

/**
 * Session `user/message` / `prompt/admitted` content.
 * Legacy events use `string`; new writes prefer `ContentBlock[]`.
 */
export type MessageContent = string | readonly ContentBlock[];

const IMAGE_MEDIA = new Set<string>([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

export function isImageMediaType(value: unknown): value is ImageMediaType {
  return typeof value === "string" && IMAGE_MEDIA.has(value);
}

export function isTextBlock(value: unknown): value is TextBlock {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const o = value as Record<string, unknown>;
  return (
    o.type === "text" &&
    typeof o.text === "string" &&
    (o.modelOnly === undefined || o.modelOnly === true)
  );
}

/** True when a text block is model-facing handle text (never shown to readers). */
export function isModelOnlyText(block: ContentBlock): boolean {
  return block.type === "text" && block.modelOnly === true;
}

/**
 * Reader-facing plain text: same as {@link flattenText} minus `modelOnly`
 * handle text and captions that lost `modelOnly` on older wire. Use for
 * anything a human reads (bubbles, titles, transcripts).
 */
export function readerText(content: MessageContent): string {
  if (typeof content === "string") return content;
  const parts: string[] = [];
  for (const block of content) {
    if (isTextBlock(block) && !isModelOnlyText(block)) {
      // Defense when an older log dropped `modelOnly` on handle captions.
      if (looksLikeAttachmentHandleCaption(block.text)) continue;
      parts.push(block.text);
      continue;
    }
    if (isFileBlock(block)) {
      parts.push(fileHandleText(block.attachment, undefined));
    }
  }
  return parts.join("");
}

export function isImageAttachmentRef(
  value: unknown,
): value is ImageAttachmentRef {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const o = value as Record<string, unknown>;
  return (
    typeof o.attachmentId === "string" &&
    o.attachmentId.length > 0 &&
    isImageMediaType(o.mediaType) &&
    typeof o.bytes === "number" &&
    Number.isFinite(o.bytes) &&
    o.bytes >= 0 &&
    typeof o.width === "number" &&
    Number.isFinite(o.width) &&
    o.width >= 0 &&
    typeof o.height === "number" &&
    Number.isFinite(o.height) &&
    o.height >= 0 &&
    (o.name === undefined || typeof o.name === "string") &&
    (o.sourcePath === undefined ||
      (typeof o.sourcePath === "string" && o.sourcePath.length > 0)) &&
    (o.originalDimensions === undefined ||
      (typeof o.originalDimensions === "object" &&
        o.originalDimensions !== null &&
        typeof (o.originalDimensions as { width?: unknown }).width ===
          "number" &&
        typeof (o.originalDimensions as { height?: unknown }).height ===
          "number"))
  );
}

export function isImageBlock(value: unknown): value is ImageBlock {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const o = value as Record<string, unknown>;
  return (
    o.type === "image" &&
    isImageAttachmentRef(o.attachment) &&
    (o.offloaded === undefined || o.offloaded === true)
  );
}

export function isFileAttachmentRef(
  value: unknown,
): value is FileAttachmentRef {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const o = value as Record<string, unknown>;
  return (
    typeof o.attachmentId === "string" &&
    o.attachmentId.length > 0 &&
    typeof o.name === "string" &&
    o.name.length > 0 &&
    !o.name.includes("/") &&
    !o.name.includes("\\") &&
    typeof o.bytes === "number" &&
    Number.isFinite(o.bytes) &&
    o.bytes >= 0 &&
    (o.mediaType === undefined || typeof o.mediaType === "string") &&
    (o.sourcePath === undefined ||
      (typeof o.sourcePath === "string" && o.sourcePath.length > 0))
  );
}

export function isFileBlock(value: unknown): value is FileBlock {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const o = value as Record<string, unknown>;
  return o.type === "file" && isFileAttachmentRef(o.attachment);
}

export function isContentBlock(value: unknown): value is ContentBlock {
  return isTextBlock(value) || isImageBlock(value) || isFileBlock(value);
}

export function asContentBlocks(content: MessageContent): ContentBlock[] {
  if (typeof content === "string") {
    return content.length > 0 ? [{ type: "text", text: content }] : [];
  }
  return [...content];
}

/**
 * Concatenate text blocks; images contribute nothing (callers must gate vision).
 * File blocks become deterministic handle text (path optional — see {@link fileHandleText}).
 */
export function flattenText(content: MessageContent): string {
  if (typeof content === "string") return content;
  const parts: string[] = [];
  for (const block of content) {
    if (isTextBlock(block)) {
      parts.push(block.text);
      continue;
    }
    if (isFileBlock(block)) {
      parts.push(fileHandleText(block.attachment, undefined));
    }
  }
  return parts.join("");
}

/**
 * Model-only handle block for one uploaded image: numbering, addressable id,
 * pixel size, and the read_image escape hatch.
 *
 * It is a `modelOnly` text block, so `flattenText` keeps it on every model
 * request while user-facing projections skip it.
 * @param imageNo - session-wide image ordinal (1-based).
 * @param ref - durable image metadata.
 * @returns the handle text block.
 */
export function imageHandleBlock(
  imageNo: number,
  ref: ImageAttachmentRef,
): TextBlock {
  const pathNote =
    ref.sourcePath !== undefined && ref.sourcePath.length > 0
      ? `；源路径 ${ref.sourcePath}`
      : "";
  return {
    type: "text",
    modelOnly: true,
    text: `[图${imageNo} ${ref.attachmentId}（${ref.width}×${ref.height} ${ref.mediaType}${pathNote}）。视觉模型直接看块；若未渲染或需细看，用 read_image file_path=attachment:${ref.attachmentId} 读取]`,
  };
}

/**
 * Model-only handle block for one uploaded file (see {@link imageHandleBlock}).
 * @param ref - durable file metadata.
 * @returns the handle text block.
 */
export function fileUploadHandleBlock(ref: FileAttachmentRef): TextBlock {
  const pathNote =
    ref.sourcePath !== undefined && ref.sourcePath.length > 0
      ? `；源路径 ${ref.sourcePath}`
      : "";
  const lower = ref.name.trim().toLowerCase();
  const packHint = lower.endsWith(".zip")
    ? `。若是高级干员包，用 team_import pack=attachment:${ref.attachmentId}（导入后未就绪 → 按 envPrep 准备 → team_ready）`
    : `。需内容时用 read_file path=attachment:${ref.attachmentId} 读取`;
  return {
    type: "text",
    modelOnly: true,
    text: `[文件附件 ${ref.name}（${ref.attachmentId}${pathNote}）${packHint}]`,
  };
}

/**
 * Heuristic for attachment handle captions that lost `modelOnly` on an older
 * wire path or session log. Reader UI must still hide them.
 */
export function looksLikeAttachmentHandleCaption(text: string): boolean {
  const t = text.trim();
  return (
    // Digest may be followed by `；源路径 …` before the closing paren.
    /^\[文件附件 .+（sha256:[a-f0-9]+/u.test(t) ||
    /^\[图\d+\s+sha256:[a-f0-9]+/u.test(t) ||
    /^\[File '.+' \(\d+ bytes, sha256:[a-f0-9]+/u.test(t) ||
    // Text-only LLM wire stubs ({@link textOnlyImageText}) that leaked into
    // durable history before agent-loop stopped rewriting user/message.
    /^\[image omitted because this model accepts text only;/u.test(t) ||
    // Optimistic attach overflow: model-only path caption (reader must hide).
    /^\[溢出附件未直传/u.test(t)
  );
}

function quotedLeaf(name: string): string {
  return `'${name.replaceAll("'", "\\'")}'`;
}

/**
 * Deterministic model-visible handle for one uploaded file (DSH-shaped).
 * When `readonlyPath` is set, instruct the model to use existing file tools.
 */
export function fileHandleText(
  ref: FileAttachmentRef,
  readonlyPath: string | undefined,
): string {
  const digest = String(ref.attachmentId).slice(
    "sha256:".length,
    "sha256:".length + 8,
  );
  const identity = `File ${quotedLeaf(ref.name)} (${ref.bytes} bytes, sha256:${digest})`;
  const source =
    ref.sourcePath !== undefined && ref.sourcePath.length > 0
      ? ` Original drop path ${quotedLeaf(ref.sourcePath)}.`
      : "";
  if (readonlyPath === undefined) {
    return `[${identity} was uploaded.${source} The current execution environment cannot access a readable path. Report that limitation if its contents are needed; do not claim to have read it.]`;
  }
  return `[${identity}:${source} Verbatim read-only copy saved at ${quotedLeaf(readonlyPath)}. Read that path with your file tools (e.g. read_file) when its contents are needed; copy it to a writable location before modifying it.]`;
}

/**
 * Replace every top-level file block with handle text for LLM request assembly.
 * @param content - user/tool message content.
 * @param resolvePath - host/execution path for one ref (undefined → no-path handle).
 */
export function projectFileContentToText(
  content: MessageContent,
  resolvePath: (ref: FileAttachmentRef) => string | undefined,
): MessageContent {
  if (typeof content === "string") return content;
  if (!content.some(isFileBlock)) return content;
  return content.map((block) =>
    isFileBlock(block)
      ? {
          type: "text" as const,
          text: fileHandleText(block.attachment, resolvePath(block.attachment)),
        }
      : block,
  );
}

/**
 * Project durable file history into handle text before model routes.
 * @param messages - assembled chat history.
 * @param resolvePath - resolve one reference's current execution-world read path.
 */
export function projectFilesToText(
  messages: readonly import("./messages.js").ChatMessage[],
  resolvePath: (ref: FileAttachmentRef) => string | undefined,
): readonly import("./messages.js").ChatMessage[] {
  let changed = false;
  const out = messages.map((message) => {
    if (message.role !== "user" && message.role !== "tool") return message;
    const next = projectFileContentToText(message.content, resolvePath);
    if (next === message.content) return message;
    changed = true;
    return { ...message, content: next };
  });
  return changed ? out : messages;
}

/**
 * Stable placeholder when a text-only route cannot accept an image block.
 * History stays append-only; only the wire request is projected.
 */
export function textOnlyImageText(ref: ImageAttachmentRef): string {
  const digest = String(ref.attachmentId).slice(
    "sha256:".length,
    "sha256:".length + 8,
  );
  const name =
    ref.name !== undefined && ref.name.trim().length > 0
      ? ` name=${JSON.stringify(ref.name.trim())}`
      : "";
  return (
    `[image omitted because this model accepts text only; attachment sha256:${digest}${name}; ` +
    `${ref.width}x${ref.height}. Ask the user, switch to a vision model, or use OCR / vision tools; ` +
    `re-inspect with read_image file_path=${ref.attachmentId}]`
  );
}

/**
 * Model-facing handle beside an inlined request image (DSH-shaped).
 * @param ref - durable attachment on the message.
 * @param version - exact pixel size sent on this request (may differ from source).
 */
export function requestImageHandleText(
  ref: ImageAttachmentRef,
  version: { readonly width: number; readonly height: number },
): string {
  const digest = String(ref.attachmentId).slice(
    "sha256:".length,
    "sha256:".length + 8,
  );
  const name =
    ref.name !== undefined && ref.name.trim().length > 0
      ? ` ${quotedLeaf(ref.name)}`
      : "";
  return `Image${name} (sha256:${digest}, ${ref.bytes} bytes); request preview ${version.width}x${version.height}px. It may be resized or re-encoded; source dimensions, format, and byte size may differ.`;
}

/** Replace every retained image occurrence with {@link textOnlyImageText}. */
export function projectImageContentForTextModel(
  content: MessageContent,
): MessageContent {
  if (typeof content === "string") return content;
  if (!content.some((b) => isImageBlock(b))) return content;
  return content.map((block) =>
    isImageBlock(block)
      ? { type: "text" as const, text: textOnlyImageText(block.attachment) }
      : block,
  );
}

/**
 * Project image blocks to text placeholders for an exact text-only model.
 * Covers user and tool-role results without rewriting durable session history.
 */
export function projectImagesForTextModel(
  messages: readonly import("./messages.js").ChatMessage[],
): readonly import("./messages.js").ChatMessage[] {
  let changed = false;
  const out = messages.map((message) => {
    if (message.role !== "user" && message.role !== "tool") return message;
    const next = projectImageContentForTextModel(message.content);
    if (next === message.content) return message;
    changed = true;
    return { ...message, content: next };
  });
  return changed ? out : messages;
}

export function contentHasImage(content: MessageContent): boolean {
  if (typeof content === "string") return false;
  return content.some((block) => isImageBlock(block) && block.offloaded !== true);
}

/** Collect image refs from message content (no nested tool-result yet). */
export function listImageRefs(
  content: MessageContent,
): readonly ImageAttachmentRef[] {
  if (typeof content === "string") return [];
  const out: ImageAttachmentRef[] = [];
  for (const block of content) {
    if (isImageBlock(block)) out.push(block.attachment);
  }
  return out;
}

/** Collect generic-file refs from message content. */
export function listFileRefs(
  content: MessageContent,
): readonly FileAttachmentRef[] {
  if (typeof content === "string") return [];
  const out: FileAttachmentRef[] = [];
  for (const block of content) {
    if (isFileBlock(block)) out.push(block.attachment);
  }
  return out;
}

export function contentHasFile(content: MessageContent): boolean {
  if (typeof content === "string") return false;
  return content.some(isFileBlock);
}

function lastReaderTextIndex(blocks: readonly ContentBlock[]): number | undefined {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i]!;
    if (isTextBlock(block) && !isModelOnlyText(block)) return i;
  }
  return undefined;
}

function firstReaderTextIndex(blocks: readonly ContentBlock[]): number | undefined {
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    if (isTextBlock(block) && !isModelOnlyText(block)) return i;
  }
  return undefined;
}

/**
 * Merge several admits for one steer batch.
 * Strings join with blank lines; block arrays concatenate in order.
 * Mixing string + blocks promotes everything to blocks.
 *
 * Block batches keep the same `\n\n` admit boundary as the string path so two
 * image+text steers do not smash reader prose in {@link flattenText}
 * (`helloworld`) and the shell can still split segments per admit.
 */
export function mergeMessageContents(
  parts: readonly MessageContent[],
): MessageContent {
  if (parts.length === 0) return "";
  if (parts.length === 1) return parts[0]!;
  const anyBlocks = parts.some((p) => typeof p !== "string");
  if (!anyBlocks) {
    return (parts as readonly string[]).join("\n\n");
  }
  const blocks: ContentBlock[] = [];
  for (const part of parts) {
    const chunk: ContentBlock[] =
      typeof part === "string"
        ? part.length > 0
          ? [{ type: "text", text: part }]
          : []
        : [...part];
    if (chunk.length === 0) continue;
    if (blocks.length > 0) {
      const prevIdx = lastReaderTextIndex(blocks);
      const nextIdx = firstReaderTextIndex(chunk);
      if (prevIdx !== undefined && nextIdx !== undefined) {
        const prev = blocks[prevIdx] as TextBlock;
        const next = chunk[nextIdx] as TextBlock;
        // Adjacent reader texts across admits fuse like the string join.
        if (prevIdx === blocks.length - 1 && nextIdx === 0) {
          blocks[prevIdx] = { type: "text", text: `${prev.text}\n\n${next.text}` };
          blocks.push(...chunk.slice(1));
          continue;
        }
        // Media between admits: blank line for the model only — reader UI
        // already separates runs by attachment / text order, so a visible
        // `\n\n` pad on the earlier caption would look like a leaky bubble.
        blocks.push({ type: "text", text: "\n\n", modelOnly: true });
      }
    }
    blocks.push(...chunk);
  }
  return blocks;
}
