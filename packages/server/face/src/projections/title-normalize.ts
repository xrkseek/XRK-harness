/** Title text normalization and UTF-8-safe truncation (XRK port of DSH session-title). */

import {
  isTextBlock,
  looksLikeAttachmentHandleCaption,
  type MessageContent,
} from "@xrkseek/protocol";

/* eslint-disable no-control-regex -- intentional strip of terminal / C0-C1 controls */
const OSC_SEQUENCE =
  /(?:\u001B\]|\u009D)(?:(?!\u0007|\u001B\\)[\s\S])*(?:\u0007|\u001B\\|$)/gu;
const CSI_SEQUENCE = /(?:\u001B\[|\u009B)[0-?]*[ -/]*[@-~]/gu;
const ESC_SEQUENCE = /\u001B[@-_]/gu;
const CONTROL_CHARACTER = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu;
/* eslint-enable no-control-regex */
const DIRECTIONAL_CONTROL =
  /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/gu;

const utf8 = new TextEncoder();

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
}

function utf8ByteLength(input: string): number {
  return utf8.encode(input).length;
}

function cleanTitleText(input: string): string {
  return input
    .replace(OSC_SEQUENCE, "")
    .replace(CSI_SEQUENCE, "")
    .replace(ESC_SEQUENCE, "")
    .replace(CONTROL_CHARACTER, "")
    .replace(DIRECTIONAL_CONTROL, "")
    .replace(/\s+/gu, " ")
    .trim();
}

export function truncateTitleUtf8(input: string, maxBytes: number): string {
  assertPositiveInteger("maxBytes", maxBytes);
  if (utf8ByteLength(input) <= maxBytes) return input;
  let used = 0;
  let output = "";
  for (const character of input) {
    const bytes = utf8ByteLength(character);
    if (used + bytes > maxBytes) break;
    output += character;
    used += bytes;
  }
  return output;
}

export function normalizeSessionTitle(input: string, maxBytes: number): string {
  return truncateTitleUtf8(cleanTitleText(input), maxBytes).trimEnd();
}

export function fallbackSessionTitle(
  input: string,
  maxWords: number,
  maxBytes: number,
): string {
  assertPositiveInteger("maxWords", maxWords);
  const words = cleanTitleText(input).split(" ").filter(Boolean).slice(0, maxWords);
  return truncateTitleUtf8(words.join(" "), maxBytes).trimEnd();
}

/**
 * Reader-authored prose for session title fallback.
 * Skips `modelOnly` handle captions and file/image blocks — `flattenText`
 * keeps those for the model and must not become DocumentTitle / sidebar labels.
 */
export function humanTitleSourceText(content: MessageContent): string {
  if (typeof content === "string") {
    return looksLikeAttachmentHandleCaption(content) ? "" : content;
  }
  const parts: string[] = [];
  for (const block of content) {
    if (!isTextBlock(block)) continue;
    if (block.modelOnly === true) continue;
    if (looksLikeAttachmentHandleCaption(block.text)) continue;
    parts.push(block.text);
  }
  return parts.join("\n");
}

/**
 * Soft title from the first named image/file attachment when the opener has
 * no reader prose (pure media send). Prefer a human filename over a sha256
 * handle caption in the sidebar.
 */
export function softAttachmentTitleSource(content: MessageContent): string {
  if (typeof content === "string") return "";
  for (const block of content) {
    if (block.type === "image") {
      const name = block.attachment.name?.trim();
      if (name) return name;
      continue;
    }
    if (block.type === "file") {
      const name = block.attachment.name?.trim();
      if (name) return name;
    }
  }
  return "";
}

export const DEFAULT_TITLE_MAX_BYTES = 120;
export const DEFAULT_FALLBACK_MAX_WORDS = 8;

/**
 * Absolute paths (and WeChat/file dumps) must not become sidebar titles —
 * they look like crashed ids and leak machine layout.
 */
export function looksLikePathTitle(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (/^[A-Za-z]:[\\/]/.test(t)) return true;
  if (t.startsWith("\\\\")) return true;
  if (t.startsWith("/Users/") || t.startsWith("/home/") || t.startsWith("/var/")) {
    return true;
  }
  if (/\\Users\\|\/Users\//i.test(t) && /[\\/]/.test(t)) return true;
  return false;
}
