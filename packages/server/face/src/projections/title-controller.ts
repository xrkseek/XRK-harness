import type { SessionEvent, UserMessageSource } from "@xrkseek/protocol";
import {
  isHumanUserMessageSource,
  looksLikeAttachmentHandleCaption,
} from "@xrkseek/protocol";
import type { FaceProjectionRegistry } from "./registry.js";
import {
  DEFAULT_FALLBACK_MAX_WORDS,
  DEFAULT_TITLE_MAX_BYTES,
  fallbackSessionTitle,
  humanTitleSourceText,
  looksLikePathTitle,
  normalizeSessionTitle,
  softAttachmentTitleSource,
} from "./title-normalize.js";

/** Human opener, or seat speech that can seed a readable sidebar title. */
function isTitleCandidateSource(
  source: UserMessageSource | undefined,
): boolean {
  if (isHumanUserMessageSource(source)) return true;
  return source?.kind === "seat" && source.form === "speech";
}

export class SessionTitleInvalidError extends Error {
  override readonly name = "SessionTitleInvalidError";
}

export interface TitleControllerOptions {
  readonly maxTitleBytes?: number;
  readonly fallbackMaxWords?: number;
  readonly fallbackMaxBytes?: number;
  append(sessionId: string, event: SessionEvent): SessionEvent;
  getEvents(sessionId: string): readonly SessionEvent[];
  readonly projections: FaceProjectionRegistry;
  /**
   * Soft title writes (fallback / leaked repair) no-op when false.
   * Explicit rename still appends — callers restore offload first.
   * Typical: `!store.isOffloaded(id)`.
   */
  readonly canSoftMutate?: (sessionId: string) => boolean;
}

/**
 * Appends log-only `session/title` events (rename + first-prompt fallback).
 * Projection units fold those events; this controller never mutates projection cells directly.
 */
export class FaceTitleController {
  private readonly maxTitleBytes: number;
  private readonly fallbackMaxWords: number;
  private readonly fallbackMaxBytes: number;
  private readonly append: TitleControllerOptions["append"];
  private readonly getEvents: TitleControllerOptions["getEvents"];
  private readonly projections: FaceProjectionRegistry;
  private readonly canSoftMutate: (sessionId: string) => boolean;

  constructor(options: TitleControllerOptions) {
    this.maxTitleBytes = options.maxTitleBytes ?? DEFAULT_TITLE_MAX_BYTES;
    this.fallbackMaxWords =
      options.fallbackMaxWords ?? DEFAULT_FALLBACK_MAX_WORDS;
    this.fallbackMaxBytes = options.fallbackMaxBytes ?? DEFAULT_TITLE_MAX_BYTES;
    this.append = (sessionId, event) => options.append(sessionId, event);
    this.getEvents = (sessionId) => options.getEvents(sessionId);
    this.projections = options.projections;
    this.canSoftMutate = options.canSoftMutate ?? (() => true);
  }

  /** Explicit user rename — pins title; returns accepted title + Face seq. */
  rename(sessionId: string, raw: string): { title: string; seq: number } {
    const title = normalizeSessionTitle(raw, this.maxTitleBytes);
    if (!title) {
      throw new SessionTitleInvalidError("title normalizes to empty");
    }
    this.append(sessionId, {
      type: "session/title",
      ts: Date.now(),
      title,
      source: { kind: "user" },
      messageSeqs: [],
    });
    // Face seq = 1-based index in full log (same clock as session.history).
    return { title, seq: this.getEvents(sessionId).length };
  }

  /**
   * After a committed `user/message` at `messageSeq`, append fallback title
   * iff the session still has no title event and projection title is null.
   */
  maybeFallbackFromUserMessage(
    sessionId: string,
    messageSeq: number,
    content: string,
  ): void {
    if (!this.canSoftMutate(sessionId)) return;
    const events = this.getEvents(sessionId);
    if (events.some((e) => e.type === "session/title")) return;
    const snap = this.projections.snapshot(sessionId);
    if (snap.values.title) return;
    const title = this.deriveFallbackTitle(content);
    if (!title) return;
    this.append(sessionId, {
      type: "session/title",
      ts: Date.now(),
      title,
      source: { kind: "fallback" },
      messageSeqs: [messageSeq],
    });
  }

  /**
   * Repair / hydrate titles from the durable log:
   * - no title yet → first human / seat-speech prose, else soft attachment name
   * - leaked handle-caption or absolute-path fallback → rewrite from prose / name
   * Compaction can leave the opener off-transcript while the log still holds it.
   */
  ensureFallbackFromLog(sessionId: string): void {
    if (!this.canSoftMutate(sessionId)) return;
    const events = this.getEvents(sessionId);
    let lastTitle: Extract<SessionEvent, { type: "session/title" }> | undefined;
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i]!;
      if (event.type === "session/title") {
        lastTitle = event;
        break;
      }
    }
    if (lastTitle !== undefined) {
      if (
        lastTitle.source.kind === "fallback"
        && this.isLeakedFallbackTitle(lastTitle.title)
      ) {
        this.repairLeakedCaptionTitle(sessionId, events);
      }
      return;
    }
    const snap = this.projections.snapshot(sessionId);
    const projected =
      typeof snap.values.title === "string" ? snap.values.title : "";
    if (projected) {
      if (this.isLeakedFallbackTitle(projected)) {
        this.repairLeakedCaptionTitle(sessionId, events);
      }
      return;
    }
    for (let i = 0; i < events.length; i++) {
      const event = events[i]!;
      if (event.type !== "user/message") continue;
      if (!isTitleCandidateSource(event.source)) continue;
      const prose = humanTitleSourceText(event.content);
      if (prose.trim() !== "") {
        this.maybeFallbackFromUserMessage(sessionId, i + 1, prose);
        return;
      }
      const soft = softAttachmentTitleSource(event.content);
      if (soft.trim() !== "") {
        this.maybeFallbackFromUserMessage(sessionId, i + 1, soft);
        return;
      }
    }
  }

  private isLeakedFallbackTitle(title: string): boolean {
    return looksLikeAttachmentHandleCaption(title) || looksLikePathTitle(title);
  }

  /** Normalize + reject handle-caption leftovers after word/byte caps. */
  private deriveFallbackTitle(content: string): string {
    if (looksLikeAttachmentHandleCaption(content)) return "";
    if (looksLikePathTitle(content)) return "";
    const title = fallbackSessionTitle(
      content,
      this.fallbackMaxWords,
      this.fallbackMaxBytes,
    );
    if (!title || looksLikeAttachmentHandleCaption(title) || looksLikePathTitle(title)) {
      return "";
    }
    return title;
  }

  /**
   * Replace a fallback title that is still a handle caption when reader prose
   * or a filename is available (older logs / lost `modelOnly`).
   */
  private repairLeakedCaptionTitle(
    sessionId: string,
    events: readonly SessionEvent[],
  ): void {
    for (let i = 0; i < events.length; i++) {
      const event = events[i]!;
      if (event.type !== "user/message") continue;
      if (!isTitleCandidateSource(event.source)) continue;
      const prose = humanTitleSourceText(event.content);
      const soft =
        prose.trim() !== "" ? prose : softAttachmentTitleSource(event.content);
      const title = this.deriveFallbackTitle(soft);
      if (!title) continue;
      this.append(sessionId, {
        type: "session/title",
        ts: Date.now(),
        title,
        source: { kind: "fallback" },
        messageSeqs: [i + 1],
      });
      return;
    }
  }
}
