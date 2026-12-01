/**
 * Durable idempotency for subagent / peer-collab handoff steers.
 *
 * Memory sets (`reportedSubagentIdle`, `stopNoticeSent`) die on Host restart.
 * Without a log check, every reopen re-admits the same child/peer notice into
 * the parent (zombie handoffs with growing "last event Xm ago").
 *
 * Rule: skip when the receiver already has a `handoff` from `fromSessionId`
 * and the source session has produced no newer speech/turn activity after
 * that handoff. A later `turn/start` / assistant message / admit opens a
 * fresh stretch that may notify again.
 */

import type { SessionEvent } from "@xrkseek/protocol";

function isHandoffFrom(
  event: SessionEvent,
  fromSessionId: string,
): boolean {
  if (event.type !== "user/message" && event.type !== "prompt/admitted") {
    return false;
  }
  const source = event.source;
  if (source === undefined || source.kind !== "handoff") return false;
  return source.fromSessionId.trim() === fromSessionId;
}

/** Child/peer activity that opens a new idle-notification stretch. */
function isStretchActivity(event: SessionEvent): boolean {
  switch (event.type) {
    case "turn/start":
    case "assistant/message":
    case "assistant/chunk":
    case "prompt/admitted":
    case "prompt/promoted":
    case "user/message":
      return true;
    default:
      return false;
  }
}

/**
 * True when `receiverEvents` already carries a handoff from `fromSessionId`
 * for the current idle stretch of `fromEvents` (no newer stretch activity).
 *
 * Ordering: wall `ts` gates which source events are "at or before" the
 * handoff, then **log index** decides whether anything newer followed — so
 * same-millisecond turn/start after the covered activity still opens a fresh
 * stretch (pure `ts > handoff` would miss it).
 */
export function hasDurableHandoffForCurrentStretch(
  receiverEvents: readonly SessionEvent[],
  fromSessionId: string,
  fromEvents: readonly SessionEvent[],
): boolean {
  const id = fromSessionId.trim();
  if (!id) return false;

  let lastHandoffTs = -1;
  for (const event of receiverEvents) {
    if (!isHandoffFrom(event, id)) continue;
    if (event.ts > lastHandoffTs) lastHandoffTs = event.ts;
  }
  if (lastHandoffTs < 0) return false;

  // Cover every stretch with ts < handoff, plus the first same-ms burst at
  // handoff ts. A later `turn/start` at that same wall clock is a new stretch
  // (log order) — pure `ts > handoff` would miss it.
  let lastCoveredIdx = -1;
  let coveredAtHandoffTs = false;
  let sealed = false;
  for (let i = 0; i < fromEvents.length; i += 1) {
    const event = fromEvents[i]!;
    if (event.ts > lastHandoffTs) continue;
    if (!isStretchActivity(event)) continue;
    if (sealed) continue;
    if (event.ts === lastHandoffTs) {
      if (coveredAtHandoffTs && event.type === "turn/start") {
        sealed = true;
        continue;
      }
      coveredAtHandoffTs = true;
    }
    lastCoveredIdx = i;
  }
  for (let i = lastCoveredIdx + 1; i < fromEvents.length; i += 1) {
    if (isStretchActivity(fromEvents[i]!)) return false;
  }
  return true;
}
