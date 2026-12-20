/**
 * session.attachment — authorize read of attachment bytes by session event refs.
 */

import type { AttachmentStore } from "@xrkseek/attachment";
import { isAttachmentError } from "@xrkseek/attachment";
import type { MessageContent, SessionEvent } from "@xrkseek/protocol";
import {
  asContentBlocks,
  listFileRefs,
  listImageRefs,
} from "@xrkseek/protocol";

/**
 * `attachmentId=sha256:…` tokens from older text-only tool envelopes.
 *
 * The tail is a "no more hex" assertion rather than `(?:\s|$)`: older logs
 * were flattened with no separator between blocks, so a durable id can run
 * straight into the model-only file handle (`…d989[File '…' was uploaded…`).
 * Requiring whitespace there dropped the id and made the client's authorized
 * read fail even though the bytes were on disk.
 */
const ATTACHMENT_ID_LINE =
  /(?:^|\s)attachmentId=(sha256:[a-f0-9]+)(?![a-f0-9])/gim;

/** Host attachment id spelling (`sha256:…` / `attachment:sha256:…`). */
const ATTACHMENT_ADDRESS =
  /^(?:attachment:)?(sha256:[a-f0-9]+)$/i;

/**
 * Tool-arg keys that name durable attachment ids (image_generate / video_gen /
 * read_image). Only these keys — never a free-form walk of every string in
 * args — so a bash hash dump in an unrelated tool cannot widen the session
 * read allowlist.
 */
const TOOL_ARG_ATTACHMENT_KEYS = [
  "reference_attachment_ids",
  "reference_image_urls",
  "image_url",
  "first_frame",
  "file_path",
] as const;

/** Container media types for durable file rows, keyed by extension. */
const FILE_MEDIA_TYPES: ReadonlyMap<string, string> = new Map([
  ["mp3", "audio/mpeg"],
  ["wav", "audio/wav"],
  ["opus", "audio/opus"],
  ["ogg", "audio/ogg"],
  ["webm", "audio/webm"],
  ["m4a", "audio/mp4"],
  ["aac", "audio/aac"],
  ["flac", "audio/flac"],
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["webp", "image/webp"],
  ["gif", "image/gif"],
  ["pdf", "application/pdf"],
  ["zip", "application/zip"],
  ["json", "application/json"],
  ["md", "text/markdown"],
  ["txt", "text/plain"],
]);

/**
 * Media type for a stored file row.
 *
 * The local store persists file bytes without a media type (`saveFile` only
 * records id/name/bytes), so a read must recover the type from the filename —
 * otherwise the client builds an `application/octet-stream` Blob and an
 * `<audio>` element refuses it even though the MP3 is perfectly good.
 */
function fileMediaType(name: string, stored: string | undefined): string {
  if (stored !== undefined && stored.trim() !== "") return stored;
  const ext = name.includes(".")
    ? name.slice(name.lastIndexOf(".") + 1).toLowerCase()
    : "";
  return FILE_MEDIA_TYPES.get(ext) ?? "application/octet-stream";
}

/**
 * Normalize `sha256:…` / `attachment:sha256:…` to the Host attachment id.
 * HTTPS / data URLs / workspace paths are not attachment addresses.
 */
export function normalizeSessionAttachmentId(
  raw: string,
): string | undefined {
  const match = ATTACHMENT_ADDRESS.exec(raw.trim());
  return match?.[1];
}

function collectIdsFromContent(
  content: MessageContent,
  ids: Set<string>,
): void {
  for (const ref of listImageRefs(content)) {
    ids.add(ref.attachmentId);
  }
  for (const ref of listFileRefs(content)) {
    ids.add(ref.attachmentId);
  }
  const text =
    typeof content === "string"
      ? content
      : asContentBlocks(content)
          .filter((b) => b.type === "text")
          .map((b) => b.text)
          .join("\n");
  for (const match of text.matchAll(ATTACHMENT_ID_LINE)) {
    const id = match[1];
    if (id) ids.add(id);
  }
}

function pushAttachmentId(raw: unknown, ids: Set<string>): void {
  if (typeof raw !== "string") return;
  const id = normalizeSessionAttachmentId(raw);
  if (id !== undefined) ids.add(id);
}

/**
 * Collect attachment ids from tool-call arguments the shell already shows
 * (i2i / i2v references, read_image of a prior attachment).
 *
 * The UI builds reference thumbs from these args; the session.attachment
 * allowlist must recognize the same ids or the thumbs return
 * `attachment-unavailable` even when bytes exist under XRK_HOME.
 */
export function attachmentIdsFromToolArgs(args: unknown): string[] {
  let record: Record<string, unknown>;
  if (typeof args === "string") {
    try {
      const parsed: unknown = JSON.parse(args);
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        return [];
      }
      record = parsed as Record<string, unknown>;
    } catch {
      return [];
    }
  } else if (
    typeof args === "object" &&
    args !== null &&
    !Array.isArray(args)
  ) {
    record = args as Record<string, unknown>;
  } else {
    return [];
  }

  const ids = new Set<string>();
  for (const key of TOOL_ARG_ATTACHMENT_KEYS) {
    const value = record[key];
    if (Array.isArray(value)) {
      for (const item of value) pushAttachmentId(item, ids);
    } else {
      pushAttachmentId(value, ids);
    }
  }
  return [...ids];
}

/**
 * Attachment ids the UI may fetch for this session: user uploads, prompt admits,
 * tool results (image_generate / read_image / MCP screenshots), and tool-call
 * args that name reference / inspect attachment ids.
 */
export function referencedAttachmentIds(
  events: readonly SessionEvent[],
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const ev of events) {
    if (ev.type === "user/message" || ev.type === "prompt/admitted") {
      collectIdsFromContent(ev.content, ids);
    } else if (ev.type === "tool/result") {
      collectIdsFromContent(ev.result.content, ids);
    } else if (ev.type === "tool/call") {
      for (const id of attachmentIdsFromToolArgs(ev.call.arguments)) {
        ids.add(id);
      }
    }
  }
  return ids;
}

export async function readSessionAttachment(input: {
  readonly events: readonly SessionEvent[];
  readonly attachments: AttachmentStore;
  readonly attachmentId: string;
}): Promise<
  | {
      readonly ok: true;
      readonly value: {
        readonly attachment:
          | {
              readonly kind: "image";
              readonly attachmentId: string;
              readonly mediaType: string;
              readonly bytes: number;
              readonly width: number;
              readonly height: number;
              readonly name?: string;
            }
          | {
              readonly kind: "file";
              readonly attachmentId: string;
              readonly name: string;
              readonly bytes: number;
              readonly mediaType?: string;
            };
        readonly data: string;
      };
    }
  | { readonly ok: false; readonly code: string; readonly message: string }
> {
  const id = input.attachmentId.trim();
  if (!id) {
    return {
      ok: false,
      code: "invalid-payload",
      message: "attachmentId required",
    };
  }
  if (!referencedAttachmentIds(input.events).has(id)) {
    return {
      ok: false,
      code: "attachment-unavailable",
      message: "attachment not referenced by this session",
    };
  }
  try {
    try {
      const stored = await input.attachments.readImage(id);
      return {
        ok: true,
        value: {
          attachment: { kind: "image", ...stored.ref },
          data: Buffer.from(stored.data).toString("base64"),
        },
      };
    } catch (imgErr) {
      // "Not an image" has two spellings: a store that only joins image rows
      // answers NOT_FOUND, while the local store finds the bytes and fails
      // decoding with INVALID_IMAGE. Both mean "try the file row" — an audio
      // clip or a zip is expected here, not an error. Anything else (I/O,
      // corruption) still propagates.
      const notAnImage =
        isAttachmentError(imgErr) &&
        (imgErr.code === "NOT_FOUND" || imgErr.code === "INVALID_IMAGE");
      if (!notAnImage) throw imgErr;
    }
    const stored = await input.attachments.readFile(id);
    return {
      ok: true,
      value: {
        attachment: {
          kind: "file",
          ...stored.ref,
          mediaType: fileMediaType(stored.ref.name, stored.ref.mediaType),
        },
        data: Buffer.from(stored.data).toString("base64"),
      },
    };
  } catch (err) {
    if (isAttachmentError(err) && err.code === "NOT_FOUND") {
      return {
        ok: false,
        code: "attachment-unavailable",
        message: "attachment bytes missing",
      };
    }
    throw err;
  }
}
