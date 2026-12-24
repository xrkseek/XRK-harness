/**
 * Legacy: pre-0.9.0 squad boards taught `mint own 主线 (thread_upsert)`.
 * Current Face emits `todo_write title`, but deriveMessages keeps every
 * context-fragment row for prefix-cache stability — so idle children still
 * carry the deleted tool name until a new digest lands.
 *
 * Append a corrective update (current formatCollabBoard) for hot residents
 * whose latest collab_board still mentions thread_upsert. No-op when the
 * board is already current or the session has no board.
 */

import { createHash } from "node:crypto";
import { readSessionEvents } from "@xrkseek/core-session";
import { newUserMessageId, type SessionEvent } from "@xrkseek/protocol";
import { formatCollabBoard } from "../collab-board.js";
import type { FaceRuntime } from "../context.js";

const COLLAB_FRAGMENT_ID = "additional_context.collab_board";
const STALE_MARK = "thread_upsert";

function textOf(ev: Extract<SessionEvent, { type: "user/message" }>): string {
  const c = ev.content;
  if (typeof c === "string") return c;
  return c
    .filter((b): b is { type: "text"; text: string } => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

function latestCollabBoardText(
  events: readonly SessionEvent[],
): string | undefined {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i]!;
    if (ev.type !== "user/message") continue;
    const src = ev.source;
    if (
      src?.kind === "context-fragment" &&
      src.form === "fragment" &&
      src.fragmentId === COLLAB_FRAGMENT_ID
    ) {
      return textOf(ev);
    }
  }
  return undefined;
}

/** Append corrected collab_board fragments for hot sessions still teaching thread_upsert. */
export function patchStaleCollabBoardThreadUpsert(runtime: FaceRuntime): number {
  let fixed = 0;
  for (const sessionId of runtime.store.list()) {
    if (runtime.store.isOffloaded?.(sessionId) === true) continue;
    if (runtime.store.isLoaded?.(sessionId) === false) continue;
    try {
      const events = readSessionEvents(runtime.store, sessionId);
      const latest = latestCollabBoardText(events);
      if (!latest || !latest.includes(STALE_MARK)) continue;
      const board = formatCollabBoard(runtime, sessionId);
      if (!board || board.includes(STALE_MARK)) continue;
      const content = `<external_collab_board>${board}</external_collab_board>`;
      const digest = createHash("sha256")
        .update(content, "utf8")
        .digest("hex")
        .slice(0, 16);
      runtime.store.append(sessionId, {
        type: "user/message",
        ts: Date.now(),
        turnId: `legacy-collab-${digest}`,
        messageId: newUserMessageId(),
        content,
        source: {
          kind: "context-fragment",
          form: "fragment",
          fragmentId: COLLAB_FRAGMENT_ID,
          fragmentKind: "additional_context",
          digest,
          update: true,
        },
      });
      fixed += 1;
    } catch {
      /* per-id: never abort boot for one bad log */
    }
  }
  return fixed;
}
