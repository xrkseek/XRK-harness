/**
 * Context compaction helpers — window swap, never delete the log.
 * LLM call lives in agent-loop (`runCompaction`); this module stays I/O-light.
 * @see docs/session-compaction.md
 */

import type {
  ChatMessage,
  ContextCompactionEvent,
  MessageContent,
  SessionEvent,
} from "@xrkseek/protocol";
import { flattenText } from "@xrkseek/protocol";
import {
  estimateText,
  estimateTextForSoftBudget,
  priceRouteImageTokens,
  type InputModality,
} from "./surface-estimate.js";
import {
  foldImageOffloadMarks,
  messageHasImageBlocks,
  projectOffloadedImages,
} from "./image-offload.js";

/**
 * Default keep/buffer for auto-compact when a caller does not pass explicit
 * tokens. Aligned with the Face product defaults (`settings-schemas.ts`
 * `keepTokens: 24_000`, `bufferTokens: 4_000`) — two independent "default
 * numbers" (8k/2k here vs 24k/4k in Face) silently desync'd runtime behavior
 * from the Settings UI. Keep them in sync whenever the schema default moves.
 */
export const DEFAULT_COMPACTION_KEEP_TOKENS = 24_000;
export const DEFAULT_COMPACTION_BUFFER_TOKENS = 4_000;

/**
 * Cap for the summarizer `head`. `keepTokens` bounds the kept *tail* only;
 * without a head bound the summarizer input grows with the session instead of
 * with the gap since the last swap, which is how one real session reached
 * ~178k tokens of prompt against a 24k keep budget.
 */
export const DEFAULT_COMPACTION_HEAD_TOKENS = 24_000;
/** Soft-budget auto-compact attempts before fail-closed (DSH-style remeasure loop). */
export const DEFAULT_SOFT_BUDGET_COMPACT_ATTEMPTS = 2;
/**
 * Codex `COMPACT_USER_MESSAGE_MAX_TOKENS` — cap for post-compact `recent` when
 * soft-budget auto-compacts (XRK `recent` is fatter than Codex user-only tail).
 */
export const COMPACT_RECENT_MAX_TOKENS = 20_000;
/**
 * Extra peel passes after the standard soft-budget attempts: halve keep each
 * time (Codex strips oldest history until the summarizer fits).
 */
export const DEFAULT_SOFT_BUDGET_PEEL_ATTEMPTS = 3;
/**
 * Codex-style pre-trigger: start auto-compact at this fraction of softMax
 * (before the buffer-adjusted ceiling), so pressure is not already near fail-closed.
 */
export const SOFT_BUDGET_COMPACT_TRIGGER_RATIO = 0.9;

/**
 * Codex `auto_compact_token_limit` when omitted: 90% of the model context window.
 * Soft budget blank → product default still proactive (see
 * {@link derivePlatformSoftBudgetMaxTokens}).
 */
export const AUTO_COMPACT_WINDOW_RATIO = 0.9;

/** Minimum window that can seed a derived soft budget (same floor as catalog soft). */
export const AUTO_COMPACT_MIN_CONTEXT_WINDOW = 8_000;

/**
 * Platform **default fill** ceiling for blank / auto-filled soft budget.
 * Meter window may be 1M; Fetch / blank soft seeds `min(window×90%, 350k)`.
 * Hand-tuned soft may exceed 350k (Codex still clamps to window×90% at runtime).
 */
export const PLATFORM_SOFT_BUDGET_DEFAULT_CAP_TOKENS = 350_000;

/**
 * Codex `auto_compact_token_limit` from window alone: `floor(window × 0.9)`.
 * Used as the runtime earlier-only clamp (`min(userSoft, this)`). No 350k cap.
 */
export function deriveAutoCompactMaxTokens(
  contextWindow: number | undefined,
): number | undefined {
  if (
    typeof contextWindow !== "number" ||
    !Number.isFinite(contextWindow) ||
    contextWindow < AUTO_COMPACT_MIN_CONTEXT_WINDOW
  ) {
    return undefined;
  }
  const n = Math.floor(contextWindow * AUTO_COMPACT_WINDOW_RATIO);
  return n >= 1 ? n : undefined;
}

/**
 * Platform default soft when blank / Fetch / window-follow:
 * `min(floor(window × 0.9), {@link PLATFORM_SOFT_BUDGET_DEFAULT_CAP_TOKENS})`.
 */
export function derivePlatformSoftBudgetMaxTokens(
  contextWindow: number | undefined,
): number | undefined {
  const nineties = deriveAutoCompactMaxTokens(contextWindow);
  if (nineties === undefined) return undefined;
  return Math.min(nineties, PLATFORM_SOFT_BUDGET_DEFAULT_CAP_TOKENS);
}

/**
 * Budget estimator for `selectHeadRecent` / overflow (`chars/4` via {@link estimateText}).
 */
export function estimateTokens(text: string): number {
  return estimateText(text);
}

function messagePlainText(m: ChatMessage): string {
  if (m.role === "tool") return flattenText(m.content);
  if (m.role === "assistant") return flattenText(m.content ?? "");
  return flattenText(m.content);
}

type TextEstimator = (text: string) => number;

/**
 * Blocks that {@link flattenText} skips (images) or under-prices relative to the
 * outbound wire — soft budget must not miss them (漏压).
 * Image blocks use {@link priceRouteImageTokens} (pass `inputModalities` from
 * the adapter; omit → annotated heuristic).
 */
function estimateOpaqueContentBlocks(
  content: MessageContent,
  inputModalities?: readonly InputModality[],
  textEst: TextEstimator = estimateTokens,
): number {
  if (typeof content === "string") return 0;
  let n = 0;
  for (const block of content) {
    if (block.type === "text") continue;
    if (block.type === "image") {
      if (block.offloaded === true) continue;
      const a = block.attachment;
      n += priceRouteImageTokens(
        [
          {
            width: a.width,
            height: a.height,
            attachmentId: a.attachmentId,
            mediaType: a.mediaType,
            bytes: a.bytes,
            ...(a.name !== undefined ? { name: a.name } : {}),
          },
        ],
        {
          ...(inputModalities !== undefined ? { inputModalities } : {}),
          expectedCount: 1,
        },
      ).tokens;
      continue;
    }
    if (block.type === "file") continue;
    n += textEst(JSON.stringify(block));
  }
  return n;
}

export function estimateMessagesTokens(
  messages: readonly ChatMessage[],
  options?: {
    readonly inputModalities?: readonly InputModality[];
    /** Default {@link estimateTokens}; soft-budget uses denser CJK. */
    readonly textEst?: TextEstimator;
  },
): number {
  const textEst = options?.textEst ?? estimateTokens;
  let n = 0;
  for (const m of messages) {
    n += textEst(messagePlainText(m));
    if (m.role === "assistant" && m.reasoning?.trim()) {
      // On the wire as reasoning_content; flattenText never sees it.
      n += textEst(m.reasoning);
    }
    if (m.role === "user" || m.role === "tool") {
      n += estimateOpaqueContentBlocks(
        m.content,
        options?.inputModalities,
        textEst,
      );
    }
    if (m.role === "assistant" && m.toolCalls) {
      for (const c of m.toolCalls) {
        n += textEst(c.name);
        n += textEst(JSON.stringify(c.arguments ?? {}));
      }
    }
  }
  return n;
}

/**
 * Soft-budget / overflow estimator for one outbound LLM request:
 * message surface + standing tool schemas (system is already a message on
 * the assemble path; tools were previously omitted and could bypass soft compact).
 */
export function estimateRequestTokens(input: {
  readonly messages: readonly ChatMessage[];
  readonly tools?: readonly {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  }[];
  readonly system?: string;
  /** Active adapter modalities; text-only routes price images as placeholders. */
  readonly inputModalities?: readonly InputModality[];
  /**
   * `soft-budget`: CJK-dense text (no provider usage sample). Default fixed
   * chars/4 for keep/recent selection and meter-adjacent callers.
   */
  readonly density?: "fixed" | "soft-budget";
}): number {
  const textEst =
    input.density === "soft-budget" ? estimateTextForSoftBudget : estimateTokens;
  let n = estimateMessagesTokens(input.messages, {
    ...(input.inputModalities !== undefined
      ? { inputModalities: input.inputModalities }
      : {}),
    textEst,
  });
  // Non-assemble callers may pass system only on the side; avoid double-count
  // when the same text is already any system message (leading or in-history
  // trailing append).
  if (input.system?.trim()) {
    const alreadyCounted = input.messages.some(
      (m) => m.role === "system" && messagePlainText(m) === input.system,
    );
    if (!alreadyCounted) {
      n += textEst(input.system);
    }
  }
  if (input.tools?.length) {
    n += textEst(JSON.stringify(input.tools));
  }
  return n;
}

/**
 * Inclusive soft-budget allow ceiling: `maxRequestTokens − buffer`.
 * A buffer ≥ max would yield a non-positive ceiling and fail-closed every
 * non-empty turn (误杀) — treat that misconfig as buffer 0.
 */
export function resolveSoftBudgetCeiling(
  maxRequestTokens: number,
  bufferTokens: number,
): number {
  const max = Math.max(0, Math.trunc(maxRequestTokens));
  let buffer = Math.max(0, Math.trunc(bufferTokens));
  if (buffer >= max) buffer = 0;
  return max - buffer;
}

/**
 * Soft-budget pre-trigger tokens (Face `softBudgetTriggerPercent` as a ratio).
 *
 * When the effective soft max already equals Codex `floor(window × 0.9)`
 * (blank soft derived from the window, or ring-forced clamp to that line),
 * do **not** multiply by `triggerRatio` again — that would compact near
 * ~81% of the window while Codex's limit *is* the 90% line.
 */
export function resolveSoftBudgetTriggerTokens(input: {
  readonly maxRequestTokens: number;
  readonly triggerRatio: number;
  readonly windowForceTokens?: number;
}): number {
  const max = Math.max(0, Math.floor(input.maxRequestTokens));
  const atWindowForce =
    input.windowForceTokens !== undefined &&
    max === input.windowForceTokens;
  const ratio = atWindowForce
    ? 1
    : Number.isFinite(input.triggerRatio) &&
        input.triggerRatio > 0 &&
        input.triggerRatio <= 1
      ? input.triggerRatio
      : SOFT_BUDGET_COMPACT_TRIGGER_RATIO;
  return Math.max(1, Math.floor(max * ratio));
}

/** Soft-budget numbers resolved for one outbound step (SDK or model catalog). */
export interface ResolvedSoftBudget {
  readonly maxRequestTokens: number;
  readonly keepTokens: number;
  readonly bufferTokens: number;
}

/**
 * Derive keep/buffer defaults from a soft-budget max (old Face 24k/4k @ 100k).
 * Explicit keep/buffer win when provided and valid.
 *
 * When catalog/SDK soft max is omitted, platform default:
 * {@link derivePlatformSoftBudgetMaxTokens} (`min(window×90%, 350k)`) so blank
 * never means “no proactive compact”. Hand-tuned soft may exceed 350k.
 *
 * Codex `auto_compact_token_limit`: when `contextWindow` is known, always
 * `min(soft, floor(window × 0.9))` — ceiling earlier-only (with or without a
 * usage ring). Entering compact still prefers provider projected pressure
 * when a ring exists (`max(local, projected)` in agent-loop).
 */
export function resolveSoftBudgetTokens(input: {
  readonly softBudgetMaxTokens?: number;
  readonly softBudgetKeepTokens?: number;
  readonly softBudgetBufferTokens?: number;
  /** SDK / test override — wins over catalog soft max when set. */
  readonly maxRequestTokens?: number;
  readonly keepTokens?: number;
  readonly bufferTokens?: number;
  /**
   * Route capacity. Seeds blank soft (platform default) and Codex-clamps the
   * effective soft to window×90%.
   */
  readonly contextWindow?: number;
}): ResolvedSoftBudget | undefined {
  // SDK / tests may pass a small maxRequestTokens; catalog softBudget* stays ≥8k.
  const sdkMax = input.maxRequestTokens;
  const catalogMax = input.softBudgetMaxTokens;
  let maxRaw: number | undefined;
  if (typeof sdkMax === "number" && Number.isFinite(sdkMax) && sdkMax > 0) {
    maxRaw = sdkMax;
  } else if (
    typeof catalogMax === "number" &&
    Number.isFinite(catalogMax) &&
    catalogMax >= 8_000
  ) {
    // Hand-tuned / catalog soft: may exceed 350k; Codex clamp below.
    maxRaw = catalogMax;
  } else {
    // Blank → platform default fill (1M window → 350k, not 900k).
    maxRaw = derivePlatformSoftBudgetMaxTokens(input.contextWindow);
    if (maxRaw === undefined) return undefined;
  }
  // Codex earlier-only: never delay compact past window×90% when window known.
  const windowForce = deriveAutoCompactMaxTokens(input.contextWindow);
  if (windowForce !== undefined && maxRaw > windowForce) {
    maxRaw = windowForce;
  }
  const maxRequestTokens = Math.floor(maxRaw);
  // SDK keep/buffer (CompactionOptions) accept any non-negative; catalog soft*
  // keep stays ≥2k when set; derived keep scales with max (no 2k floor on
  // tiny SDK ceilings used in tests).
  let keepTokens: number;
  if (
    typeof input.keepTokens === "number" &&
    Number.isFinite(input.keepTokens) &&
    input.keepTokens >= 0
  ) {
    keepTokens = Math.floor(input.keepTokens);
  } else if (
    typeof input.softBudgetKeepTokens === "number" &&
    Number.isFinite(input.softBudgetKeepTokens) &&
    input.softBudgetKeepTokens >= 2_000
  ) {
    keepTokens = Math.floor(input.softBudgetKeepTokens);
  } else {
    const scaled = Math.max(1, Math.floor(maxRequestTokens * 0.24));
    keepTokens =
      maxRequestTokens >= 8_000
        ? Math.min(24_000, Math.max(2_000, scaled))
        : Math.min(24_000, scaled);
  }
  let bufferTokens: number;
  if (
    typeof input.bufferTokens === "number" &&
    Number.isFinite(input.bufferTokens) &&
    input.bufferTokens >= 0
  ) {
    bufferTokens = Math.floor(input.bufferTokens);
  } else if (
    typeof input.softBudgetBufferTokens === "number" &&
    Number.isFinite(input.softBudgetBufferTokens) &&
    input.softBudgetBufferTokens >= 0
  ) {
    bufferTokens = Math.floor(input.softBudgetBufferTokens);
  } else {
    bufferTokens = Math.min(4_000, Math.max(0, Math.floor(maxRequestTokens * 0.04)));
  }
  return { maxRequestTokens, keepTokens, bufferTokens };
}

export const COMPACTION_SUMMARY_TEMPLATE = `Output exactly this Markdown structure (keep section order). Do not mention that context was compacted.

## Objective
- [what the user is trying to accomplish, or "(none)"]

## Decisions
- [constraints, choices and why, or "(none)"]

## State
### Done
- [finished work / verified facts, or "(none)"]
### Active
- [current work / partial state, or "(none)"]
### Blocked
- [blockers / unknowns, or "(none)"]

## Next
1. [immediate next action, or "(none)"]

## Files
- [path: why it matters, or "(none)"]`;

/** Text for summarizer input; name image blocks that flattenText would drop. */
function serializeContentWithImageNote(
  content: MessageContent,
  textOverride?: string,
): string {
  const text = textOverride ?? flattenText(content);
  if (typeof content === "string" || !messageHasImageBlocks(content)) {
    return text;
  }
  const n = content.filter((b) => b.type === "image").length;
  const note =
    n === 1 ? "[image attachment]" : `[${n} image attachments]`;
  return text.trim() ? `${text}\n${note}` : note;
}

function serializeUserContent(content: MessageContent): string {
  return serializeContentWithImageNote(content);
}

function serializeMessage(m: ChatMessage): string {
  if (m.role === "user") return `[User]: ${serializeUserContent(m.content)}`;
  if (m.role === "assistant") {
    const parts = [`[Assistant]: ${m.content}`];
    if (m.reasoning?.trim()) {
      parts.push(`[Reasoning]: ${m.reasoning}`);
    }
    if (m.toolCalls?.length) {
      for (const c of m.toolCalls) {
        parts.push(
          `[Tool call]: ${c.name}(${JSON.stringify(c.arguments ?? {})})`,
        );
      }
    }
    return parts.join("\n");
  }
  if (m.role === "tool") {
    const text = flattenText(m.content);
    const body =
      text.length > 2_000 ? `${text.slice(0, 2_000)}\n[truncated]` : text;
    return `[Tool result ${m.name}]: ${serializeContentWithImageNote(
      m.content,
      body,
    )}`;
  }
  if (m.role === "system") return `[System]: ${m.content}`;
  return "";
}

/**
 * Split conversation into summarized head vs kept recent (from the end).
 * Image-bearing user turns keep their text in the tail; `flattenText` drops
 * the pixels, so the window swap names those images by id instead (see
 * {@link describeShadowedImages}). Skipping the turn outright used to be safe
 * only while the whole turn came back as live ContentBlocks — it silently
 * dropped the user's instruction along with the screenshot.
 */
export function selectHeadRecent(
  messages: readonly ChatMessage[],
  keepTokens: number,
):
  | {
      readonly head: string;
      readonly recent: string;
      readonly headMessageCount: number;
    }
  | undefined {
  const lines = messages.map(serializeMessage).filter(Boolean);
  if (lines.length === 0) return undefined;

  let total = 0;
  let split = lines.length;
  for (let i = lines.length - 1; i >= 0; i--) {
    const next = total + estimateTokens(lines[i]!);
    if (next > keepTokens) {
      split = i + 1;
      break;
    }
    total = next;
    split = i;
  }

  const recentLines: string[] = [];
  for (let i = split; i < messages.length; i++) {
    const m = messages[i]!;
    const line = serializeMessage(m);
    if (line) recentLines.push(line);
  }

  return {
    head: lines.slice(0, split).join("\n\n"),
    recent: recentLines.join("\n\n"),
    headMessageCount: split,
  };
}

export function buildCompactionPrompt(input: {
  readonly previousSummary?: string;
  readonly head: string;
}): string {
  const lead = input.previousSummary
    ? `Update the anchored summary below using the conversation history.\nPreserve still-true details, drop stale ones, merge new facts.\n<previous-summary>\n${input.previousSummary}\n</previous-summary>`
    : "Create a new anchored summary from the conversation history.";
  return [lead, COMPACTION_SUMMARY_TEMPLATE, input.head]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Keep the newest `\n\n`-separated blocks of `head` that fit `maxTokens`,
 * oldest dropped. Anchoring to the newest end keeps the summarizer's view of
 * recent work contiguous against the kept tail; whatever is dropped is named
 * so the summary does not read the gap as "nothing happened there".
 */
function boundHead(head: string, maxTokens: number): string {
  if (!head || maxTokens <= 0) return head;
  const blocks = head.split("\n\n");
  const kept: string[] = [];
  let total = 0;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i]!;
    const next = total + estimateTokens(block);
    if (next > maxTokens) break;
    total = next;
    kept.push(block);
  }
  if (kept.length === blocks.length) return head;
  kept.reverse();
  const dropped = blocks.length - kept.length;
  return `[… ${dropped} older message(s) omitted from this summarizer pass; they are still in the session log …]\n\n${kept.join("\n\n")}`;
}

export function formatCompactionForModel(
  event: ContextCompactionEvent,
): string {
  const recent = event.recent.trim()
    ? `\n\n## Recent\n${event.recent}`
    : "";
  return `[context compacted · ${event.reason}]\n## Summary\n${event.summary}${recent}`;
}

export function findLatestCompaction(
  events: readonly SessionEvent[],
): { readonly index: number; readonly event: ContextCompactionEvent } | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === "context/compaction") {
      return { index: i, event: e };
    }
  }
  return undefined;
}

/**
 * Fold full history ignoring compaction windows (for summarizer input).
 * @param options.indexOffset Absolute log index of `events[0]` when folding a
 *   post-compaction slice — `image/offload` targets use durable-log seq.
 * @param options.markSource Full session log for folding offload marks
 *   (defaults to `events`).
 */
export function deriveMessagesUnwindowed(
  events: readonly SessionEvent[],
  options?: {
    readonly indexOffset?: number;
    readonly markSource?: readonly SessionEvent[];
  },
): ChatMessage[] {
  return foldChat(
    events,
    options?.markSource ?? events,
    options?.indexOffset ?? 0,
  );
}

function foldChat(
  events: readonly SessionEvent[],
  markSource: readonly SessionEvent[],
  indexOffset: number,
): ChatMessage[] {
  const offloadMarks = foldImageOffloadMarks(markSource);
  const rows: ChatMessage[] = [];
  for (let i = 0; i < events.length; i++) {
    const ev = events[i]!;
    const absSeq = i + indexOffset;
    switch (ev.type) {
      case "user/message": {
        // Keep every context-fragment row in chronological order. Digest-gated
        // append already skips identical bodies; collapsing same fragmentId to
        // the latest slot (old last-wins) relocated early rows and busted the
        // conversation prefix on every content update. skill-catalog stacks
        // the same way — latest wins by position, left prefix stays stable.
        rows.push({
          role: "user",
          content: projectOffloadedImages(
            ev.content,
            offloadMarks.get(absSeq),
          ),
        });
        break;
      }
      case "safety/notice":
        rows.push({ role: "user", content: ev.content });
        break;
      case "assistant/message": {
        // DSH deriveEventMessage: skip usage-only / content-less assistants
        // (e.g. max-tokens after keep/drop with no text left).
        const hasTools = Boolean(ev.toolCalls?.length);
        const hasReasoning = Boolean(ev.reasoning?.trim());
        const hasText = Boolean(ev.content.trim());
        if (!hasTools && !hasReasoning && !hasText) break;
        rows.push({
          role: "assistant",
          content: ev.content,
          ...(ev.toolCalls ? { toolCalls: ev.toolCalls } : {}),
          // DSH serializeAssistant (dsh-v0.1.0-rc.8): every reasoning-carrying
          // turn keeps CoT for gateway re-encode; omit only when empty.
          ...(ev.reasoning?.trim() ? { reasoning: ev.reasoning } : {}),
        });
        break;
      }
      case "tool/result": {
        const msg = {
          role: "tool" as const,
          content: projectOffloadedImages(
            ev.result.content,
            offloadMarks.get(absSeq),
          ),
          toolCallId: ev.result.toolCallId,
          name: ev.result.name,
          ...(ev.result.isError ? { isError: true as const } : {}),
        };
        // Latest surface wins (prune appends a replacement with the same callId).
        const existing = rows.findIndex(
          (r) =>
            r.role === "tool" && r.toolCallId === ev.result.toolCallId,
        );
        if (existing >= 0) {
          rows[existing] = msg;
        } else {
          rows.push(msg);
        }
        break;
      }
      default:
        break;
    }
  }
  return rows;
}

export interface CompactionOptions {
  /** Soft ceiling for request tokens; proactive compact when exceeded. */
  readonly maxRequestTokens?: number;
  readonly keepTokens?: number;
  readonly bufferTokens?: number;
  /** Default true when options object is provided. */
  readonly auto?: boolean;
  /**
   * Soft-budget + overflow strategy family (DSH prune→summary posture, selectable):
   * - `prune-summary` (default): prune oversized tools, then LLM summary
   * - `prune-only`: model-free prune only; still fail-closed if over budget / overflow
   * - `summary-only`: skip prune pass; LLM summary only
   * - `off`: disable soft-budget auto path only; provider-overflow still recovers
   *   once via prune→summary (manual `/compact` still works)
   */
  readonly strategy?: CompactionStrategy;
  /**
   * Fraction of softMax at which auto-compact starts (Codex ~0.9).
   * Face: `agent-loop.softBudgetTriggerPercent` / 100.
   */
  readonly softBudgetTriggerRatio?: number;
  /**
   * Cap for post-compact `recent` (Codex `COMPACT_USER_MESSAGE_MAX_TOKENS`).
   * Face: `agent-loop.compactRecentMaxTokens`.
   */
  readonly compactRecentMaxTokens?: number;
  /**
   * Extra keep-halving passes after the standard soft-budget attempts.
   * Face: `agent-loop.softBudgetPeelAttempts`.
   */
  readonly softBudgetPeelAttempts?: number;
}

/** Soft-budget compaction strategy ids (Face `agent-loop.compactionStrategy`). */
export type CompactionStrategy =
  | "prune-summary"
  | "prune-only"
  | "summary-only"
  | "off";

export const COMPACTION_STRATEGIES: readonly CompactionStrategy[] = [
  "prune-summary",
  "prune-only",
  "summary-only",
  "off",
] as const;

export function parseCompactionStrategy(
  raw: unknown,
): CompactionStrategy | undefined {
  if (typeof raw !== "string") return undefined;
  const v = raw.trim() as CompactionStrategy;
  return (COMPACTION_STRATEGIES as readonly string[]).includes(v)
    ? v
    : undefined;
}

/** Resolve strategy with default `prune-summary` when auto soft-budget is on. */
export function resolveCompactionStrategy(
  options: CompactionOptions | undefined,
): CompactionStrategy {
  if (!options || options.auto === false) return "off";
  return options.strategy ?? "prune-summary";
}


export function prepareCompactionPayload(
  events: readonly SessionEvent[],
  keepTokens: number,
):
  | {
      readonly prompt: string;
      readonly recent: string;
    }
  | undefined {
  const previous = findLatestCompaction(events);
  // Only what landed since the last window swap is new to the summarizer;
  // everything older is already represented by `previousSummary` + the tail
  // text that gets re-fed below. Folding the whole log here made `head` grow
  // with the session rather than with the gap between compactions (measured:
  // 106k → 714k chars over 13 rounds, ~178k tokens against a 24k keep budget)
  // and it re-injected every retired `[Reasoning]:` line — including the
  // model's own "the user pasted this screenshot N more times" notes, which
  // is how one attachment became a seven-paste accusation.
  const offset = previous ? previous.index + 1 : 0;
  const pending = deriveMessagesUnwindowed(events.slice(offset), {
    indexOffset: offset,
    markSource: events,
  });
  const selected = selectHeadRecent(pending, keepTokens);
  const boundedHead = selected
    ? boundHead(selected.head, DEFAULT_COMPACTION_HEAD_TOKENS)
    : "";
  // The previous tail text was summarized *out of* the payload that produced
  // `summary`, so it still needs one more pass to reach the anchor.
  const head = [previous?.event.recent, boundedHead]
    .filter((part): part is string => Boolean(part?.trim()))
    .join("\n\n");
  if (!head) return undefined;

  const prompt = buildCompactionPrompt({
    ...(previous ? { previousSummary: previous.event.summary } : {}),
    head,
  });

  return { prompt, recent: selected?.recent ?? "" };
}
