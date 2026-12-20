/**
 * Resolve Hermes-style `image_url` / `reference_image_urls` / attachment ids
 * into decoded {@link ImageGenSourceImage} rows for Provider edit calls.
 *
 * Local workspace paths are Hermes-mainline (same as `image_url` on Hermes):
 * Host wires {@link ResolveImageGenReferencesOptions.readLocalImage}; when an
 * AttachmentStore is present, paths are admitted via `importImageFile` so the
 * durable id matches what `read_image` / chat galleries already use — no need
 * to bash-copy into `{XRK_HOME}/attachments/v1/objects`.
 */

import type { AttachmentStore } from "@xrkseek/attachment";
import { ImageGenError, type ImageGenSourceImage } from "./types.js";

const ATTACHMENT_PREFIX = "attachment:";
const SHA256_ID = /^sha256:[a-f0-9]+$/i;
const IMAGE_PATH_EXT = /\.(png|jpe?g|webp|gif|svg)$/i;

function sniffMime(
  bytes: Uint8Array,
  hint?: string,
): ImageGenSourceImage["mimeType"] {
  if (hint === "image/jpeg" || hint === "image/png" || hint === "image/webp") {
    return hint;
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  ) {
    return "image/webp";
  }
  return "image/png";
}

/** Bytes + hints from a Host FS read (path allowlist already applied). */
export interface ImageGenLocalImage {
  readonly bytes: Uint8Array;
  readonly mimeType?: ImageGenSourceImage["mimeType"];
  readonly fileName?: string;
  readonly sourcePath?: string;
}

/**
 * True when the string is a workspace / OS path (or `file:`) rather than an
 * http(s) / data / attachment address. Relative paths need an image extension
 * so bare words are not treated as files.
 */
export function isLocalImageRef(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("data:")) return false;
  if (lower.startsWith(ATTACHMENT_PREFIX)) return false;
  if (lower.startsWith("http://") || lower.startsWith("https://")) return false;
  if (SHA256_ID.test(trimmed)) return false;
  if (lower.startsWith("file:")) return true;
  if (/^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith("\\\\")) return true;
  if (trimmed.startsWith("/") || trimmed.startsWith("./") || trimmed.startsWith(".\\")) {
    return true;
  }
  return IMAGE_PATH_EXT.test(trimmed);
}

function fileUrlToPath(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "file:") return url;
    // Node-compatible: file:///C:/x → C:\x on win; file:///tmp/x → /tmp/x
    let pathname = decodeURIComponent(parsed.pathname);
    if (/^\/[a-zA-Z]:\//.test(pathname)) pathname = pathname.slice(1);
    return pathname.replace(/\//g, process.platform === "win32" ? "\\" : "/");
  } catch {
    return url;
  }
}

/** Inline data URLs larger than this truncate model tool JSON (INCOMPLETE_TOOL_CALL). */
const MAX_DATA_URL_CHARS = 8_192;

function parseDataUrl(url: string): ImageGenSourceImage {
  const trimmed = url.trim();
  if (trimmed.length > MAX_DATA_URL_CHARS) {
    throw new ImageGenError(
      "data:image base64 in tool args is too large and truncates the call. " +
        "Use reference_attachment_ids (or image_url=attachment:<id>) for chat attachments / prior image_generate results.",
      "IMAGE_GEN_BAD_ARGS",
    );
  }
  const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,(.+)$/iu.exec(
    trimmed,
  );
  if (!match) {
    throw new ImageGenError(
      "data: image_url must be image/png|jpeg|webp base64",
      "IMAGE_GEN_BAD_ARGS",
    );
  }
  const mimeHint = match[1]!.toLowerCase().replace("image/jpg", "image/jpeg");
  const bytes = Uint8Array.from(Buffer.from(match[2]!, "base64"));
  if (bytes.byteLength === 0) {
    throw new ImageGenError("empty data: image", "IMAGE_GEN_BAD_ARGS");
  }
  return {
    bytes,
    mimeType: sniffMime(bytes, mimeHint),
    label: "data-url",
  };
}

async function fetchHttpImage(
  url: string,
  fetchImpl: typeof fetch,
): Promise<ImageGenSourceImage> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ImageGenError(
      `invalid image_url: ${url.slice(0, 80)}`,
      "IMAGE_GEN_BAD_ARGS",
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ImageGenError(
      "image_url must be http(s), data:, or attachment:<id>",
      "IMAGE_GEN_BAD_ARGS",
    );
  }
  // Block obvious loopback / link-local SSRF (Hermes-style safety floor).
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host.endsWith(".local") ||
    host.startsWith("169.254.") ||
    host.startsWith("10.") ||
    /^192\.168\./u.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./u.test(host)
  ) {
    throw new ImageGenError(
      `image_url host blocked for SSRF safety: ${host}`,
      "IMAGE_GEN_BAD_ARGS",
    );
  }
  const res = await fetchImpl(url);
  if (!res.ok) {
    throw new ImageGenError(
      `image_url fetch HTTP ${res.status}`,
      "IMAGE_GEN_BACKEND",
    );
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength === 0) {
    throw new ImageGenError("image_url returned empty body", "IMAGE_GEN_BAD_ARGS");
  }
  const ct = res.headers.get("content-type")?.split(";")[0]?.trim();
  return {
    bytes: buf,
    mimeType: sniffMime(buf, ct),
    label: parsed.pathname.split("/").pop() || "http-image",
  };
}

async function loadAttachment(
  id: string,
  attachments: AttachmentStore,
): Promise<ImageGenSourceImage> {
  const stored = await attachments.readImage(id);
  return {
    bytes: stored.data,
    mimeType: sniffMime(stored.data, stored.ref.mediaType),
    label: id,
  };
}

export interface ResolveImageGenReferencesOptions {
  readonly imageUrl?: string;
  readonly referenceImageUrls?: readonly string[];
  readonly referenceAttachmentIds?: readonly string[];
  readonly attachments?: AttachmentStore;
  readonly maxReferenceImages: number;
  readonly fetchImpl?: typeof fetch;
  /**
   * Host FS read for workspace / OS paths (allowlisted). When omitted, local
   * paths fail closed with a clear error (use attachment ids or enable Host FS).
   */
  readonly readLocalImage?: (path: string) => Promise<ImageGenLocalImage>;
}

async function loadLocalPath(
  rawPath: string,
  options: ResolveImageGenReferencesOptions,
): Promise<ImageGenSourceImage> {
  if (!options.readLocalImage) {
    throw new ImageGenError(
      "Local image paths require Host FS wiring. Prefer reference_attachment_ids " +
        "(from read_image / chat attachments / prior image_generate), or pass https / attachment:<id>.",
      "IMAGE_GEN_BAD_ARGS",
    );
  }
  const path =
    rawPath.toLowerCase().startsWith("file:") ? fileUrlToPath(rawPath) : rawPath.trim();
  const local = await options.readLocalImage(path);
  if (local.bytes.byteLength === 0) {
    throw new ImageGenError(`local image is empty: ${path}`, "IMAGE_GEN_BAD_ARGS");
  }
  const leaf = path.replace(/^.*[/\\]/, "");
  const fileName = local.fileName ?? (leaf || "reference.png");
  const attachments = options.attachments;
  if (attachments?.importImageFile) {
    const ref = await attachments.importImageFile({
      data: local.bytes,
      fileName,
      ...(local.sourcePath !== undefined
        ? { sourcePath: local.sourcePath }
        : { sourcePath: path }),
    });
    return loadAttachment(ref.attachmentId, attachments);
  }
  if (attachments) {
    const ref = await attachments.saveImage({
      data: local.bytes,
      mediaType: sniffMime(local.bytes, local.mimeType),
      name: fileName,
      ...(local.sourcePath !== undefined
        ? { sourcePath: local.sourcePath }
        : { sourcePath: path }),
    });
    return loadAttachment(ref.attachmentId, attachments);
  }
  return {
    bytes: local.bytes,
    mimeType: sniffMime(local.bytes, local.mimeType),
    label: fileName,
  };
}

/**
 * Collect primary `image_url` + `reference_image_urls` + attachment ids
 * (Hermes `collect_source_images` order). Throws when edit is requested but
 * `maxReferenceImages === 0`.
 */
export async function resolveImageGenReferenceImages(
  options: ResolveImageGenReferencesOptions,
): Promise<readonly ImageGenSourceImage[]> {
  const urls: string[] = [];
  const primary = options.imageUrl?.trim();
  if (primary) urls.push(primary);
  for (const raw of options.referenceImageUrls ?? []) {
    const u = String(raw ?? "").trim();
    if (u) urls.push(u);
  }
  const attachmentIds = (options.referenceAttachmentIds ?? [])
    .map((id) => String(id ?? "").trim())
    .filter((id) => id.length > 0);

  if (urls.length === 0 && attachmentIds.length === 0) {
    return [];
  }
  if (options.maxReferenceImages <= 0) {
    throw new ImageGenError(
      "This image Provider does not support reference images / edit. Omit image_url and reference_* args, or switch Provider.",
      "IMAGE_GEN_BAD_ARGS",
    );
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const out: ImageGenSourceImage[] = [];

  for (const url of urls) {
    if (out.length >= options.maxReferenceImages) break;
    if (url.startsWith("data:")) {
      out.push(parseDataUrl(url));
      continue;
    }
    if (url.startsWith(ATTACHMENT_PREFIX)) {
      const id = url.slice(ATTACHMENT_PREFIX.length).trim();
      if (!id) {
        throw new ImageGenError(
          "attachment: image_url missing id",
          "IMAGE_GEN_BAD_ARGS",
        );
      }
      if (isLocalImageRef(id)) {
        out.push(await loadLocalPath(id, options));
        continue;
      }
      if (!options.attachments) {
        throw new ImageGenError(
          "attachment: references require Host AttachmentStore",
          "IMAGE_GEN_BAD_ARGS",
        );
      }
      out.push(await loadAttachment(id, options.attachments));
      continue;
    }
    if (isLocalImageRef(url)) {
      out.push(await loadLocalPath(url, options));
      continue;
    }
    out.push(await fetchHttpImage(url, fetchImpl));
  }

  for (const id of attachmentIds) {
    if (out.length >= options.maxReferenceImages) break;
    const bare = id.toLowerCase().startsWith(ATTACHMENT_PREFIX)
      ? id.slice(ATTACHMENT_PREFIX.length).trim()
      : id;
    if (isLocalImageRef(bare) || isLocalImageRef(id)) {
      out.push(await loadLocalPath(isLocalImageRef(id) ? id : bare, options));
      continue;
    }
    if (!options.attachments) {
      throw new ImageGenError(
        "reference_attachment_ids require Host AttachmentStore",
        "IMAGE_GEN_BAD_ARGS",
      );
    }
    out.push(await loadAttachment(bare || id, options.attachments));
  }

  if (out.length > options.maxReferenceImages) {
    throw new ImageGenError(
      `at most ${options.maxReferenceImages} reference image(s) allowed`,
      "IMAGE_GEN_BAD_ARGS",
    );
  }
  return out;
}
