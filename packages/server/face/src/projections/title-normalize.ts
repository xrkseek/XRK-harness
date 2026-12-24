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
 * Subagent spawn preamble must never become a sidebar title — it is Host
 * chrome (`[subagent spawn] · mode · …`), not the task. Prefer the `Task:`
 * body when present; otherwise leave empty so a later label / human ask wins.
 *
 * Real child prompts nest a role reminder under `Task:` (`ROLE: worker…`) and
 * often a second `TASK:` for the ask (week audit sess_mxu4veir). Taking the
 * raw `Task:` head made sidebar titles `ROLE: worker. Precise edits…`.
 */
export function spawnPreambleTitleSource(content: string): string | null {
  const raw = content.trim();
  if (!/^\[subagent spawn\]/i.test(raw)) return null;
  const afterOuter =
    raw.match(/(?:^|\n)Task:\s*\n([\s\S]+)$/i)?.[1]?.trim() ?? "";
  if (!afterOuter) return "";
  // Prefer an inner TASK: body (user ask) over ROLE / playbook chrome.
  const inner =
    afterOuter.match(/(?:^|\n)TASK:\s*\n([\s\S]+)$/m)?.[1]?.trim() ?? "";
  if (inner) return inner;
  return stripSpawnRoleChrome(afterOuter);
}

/** Drop leading `ROLE: …` reminder lines (and blank lines after them). */
export function stripSpawnRoleChrome(taskBody: string): string {
  let body = taskBody.trim();
  // One or more ROLE reminder paragraphs at the head.
  body = body.replace(/^(?:ROLE:\s*[^\n]*(?:\n|$))+/i, "").trim();
  return body;
}

/** Fallback titles that are spawn chrome, not reader prose. */
export function looksLikeSpawnPreambleTitle(text: string): boolean {
  const t = text.trim();
  if (/^\[subagent spawn\]/i.test(t)) return true;
  // Collapsed first-line chrome after whitespace normalize, or ROLE reminder.
  if (/^ROLE:\s*(worker|researcher|reviewer|lead)\b/i.test(t)) return true;
  return false;
}

/**
 * Absolute paths (and WeChat/file dumps) must not become sidebar titles —
 * they look like crashed ids and leak machine layout. Match anywhere in the
 * string so quoted paths with a Chinese suffix still count.
 */
export function looksLikePathTitle(text: string): boolean {
  const raw = text.trim();
  if (!raw) return false;
  // Strip wrapping quotes — `"C:\…\file.zip"这是` used to bypass ^-anchored checks.
  const t = raw.replace(/^["'`「]+/, "").replace(/["'`」]+$/u, "").trim() || raw;
  if (/[A-Za-z]:[\\/]/.test(raw) || /[A-Za-z]:[\\/]/.test(t)) return true;
  if (t.startsWith("\\\\") || raw.includes("\\\\")) return true;
  if (
    t.startsWith("/Users/") ||
    t.startsWith("/home/") ||
    t.startsWith("/var/") ||
    raw.startsWith("/Users/") ||
    raw.startsWith("/home/")
  ) {
    return true;
  }
  if (/\\Users\\|\/Users\//i.test(raw) && /[\\/]/.test(raw)) return true;
  return false;
}

/** One-token greetings / confirmations that collide across many sessions. */
const WEAK_TITLE_EXACT = new Set([
  "1",
  "2",
  "3",
  "ok",
  "hi",
  "hello",
  "hey",
  "yes",
  "no",
  "好",
  "嗯",
  "哦",
  "啊",
  "哈",
  "你好",
  "您好",
  "接着",
  "继续",
  "在吗",
  "谢谢",
  "测试",
  "test",
]);

/**
 * Too-thin opener text — must not pin the sidebar (users open many "你好" chats).
 */
export function looksLikeWeakTitle(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if ([...t].length <= 1) return true;
  if (WEAK_TITLE_EXACT.has(t.toLowerCase()) || WEAK_TITLE_EXACT.has(t)) return true;
  return false;
}

/**
 * ASR / spoken dumps pasted as the first message — long filler that is not a
 * task name. Heuristic only; short spoken tasks still pass.
 */
export function looksLikeSpeechDumpTitle(text: string): boolean {
  const t = text.trim();
  if (t.length < 36) return false;
  if (/^hello\s*[,，]/i.test(t)) return true;
  const fillers = (t.match(/就是/g) ?? []).length;
  if (fillers >= 2 && t.length >= 40) return true;
  const pauses = (t.match(/[,，、]/g) ?? []).length;
  if (pauses >= 4 && t.length >= 48) return true;
  return false;
}

/** Any soft-title that should be repaired or refused as a sidebar label. */
export function looksLikeLeakedSoftTitle(text: string): boolean {
  return (
    looksLikeSpawnPreambleTitle(text) ||
    looksLikePathTitle(text) ||
    looksLikeWeakTitle(text) ||
    looksLikeSpeechDumpTitle(text)
  );
}
