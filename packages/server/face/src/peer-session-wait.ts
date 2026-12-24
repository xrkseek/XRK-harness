/**
 * Wait for a peer session's next assistant reply after a steer/queue prompt.
 * Shared by thread_message and workspace_session_prompt.
 */

import type { SessionEvent } from "@xrkseek/protocol";
import {
  readSessionEvents,
  sessionHasPendingSteer,
} from "@xrkseek/core-session";
import type { FaceRuntime } from "./context.js";
import {
  describeChildOutcome,
  formatDescribedChildOutcome,
  lastAssistantBodyText,
} from "./adapt/subagent-notice.js";
import { isChildSessionActive } from "./external-agent-runtime.js";
import {
  raceDrainRunSlice,
  waitForSignalOrSlice,
} from "./wait-drain-idle.js";
import {
  mergeWaitSignals,
  shouldSoftYieldWait,
} from "./wait-yield.js";

export const PEER_WAIT_DEFAULT_MS = 10 * 60 * 1000;
export const PEER_WAIT_MIN_MS = 1_000;
const PEER_POLL_MS = 300;

export function clampPeerWaitMs(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.min(
      PEER_WAIT_DEFAULT_MS,
      Math.max(PEER_WAIT_MIN_MS, Math.floor(raw)),
    );
  }
  return PEER_WAIT_DEFAULT_MS;
}

export type PeerWaitResult =
  | { readonly reply: string }
  | { readonly error: string }
  /** Mutual wait:true cycle — caller must downgrade to async and continue. */
  | { readonly mutualWait: true }
  /**
   * Soft-detach (session.yieldWait / steer) — peer keeps running; reply
   * should fall back to async handoff.
   */
  | { readonly yielded: true };

/**
 * Assistant text belonging to the admit we just sent — never the previous
 * turn that settles after `seqAtSend` but before `prompt/promoted`.
 */
export function peerAssistantReplyAfterAdmit(
  events: readonly SessionEvent[],
  seqAtSend: number,
  admitId?: string,
  rpcId?: string,
): string {
  const slice = events.slice(Math.max(0, seqAtSend));
  if (!admitId && !rpcId) return lastAssistantBodyText(slice).trim();

  let floor = -1;
  for (let i = 0; i < slice.length; i += 1) {
    const ev = slice[i]!;
    if (
      admitId &&
      ev.type === "prompt/promoted" &&
      ev.admitId === admitId
    ) {
      floor = i + 1;
      break;
    }
    if (
      rpcId &&
      ev.type === "user/message" &&
      (ev.rpcId === rpcId || ev.rpcIds?.includes(rpcId))
    ) {
      floor = i + 1;
      break;
    }
  }
  // Admit not promoted yet — do not treat earlier/later-turn text as ours.
  if (floor < 0) return "";
  return lastAssistantBodyText(slice.slice(floor)).trim();
}

export async function waitForPeerAssistantReply(
  runtime: FaceRuntime,
  targetId: string,
  seqAtSend: number,
  timeoutMs: number,
  signal?: AbortSignal,
  opts?: {
    /** Return `{ mutualWait: true }` when this becomes true (polled each slice). */
    readonly shouldBreak?: () => boolean;
    /**
     * Session that owns the wait tool (waiter). Attaches to WaitYieldHub so
     * UI 「停止等待」 / steer soft-detach this wait.
     */
    readonly yieldSessionId?: string;
    /** Face admit id from the peer `session.prompt` we are waiting on. */
    readonly admitId?: string;
    /** Echo rpc id stamped on the promoted `user/message`. */
    readonly rpcId?: string;
  },
): Promise<PeerWaitResult> {
  const deadline = Date.now() + timeoutMs;
  const stillRunning = () => isChildSessionActive(runtime, targetId);
  const yieldSessionId = opts?.yieldSessionId?.trim() || "";
  const admitId = opts?.admitId?.trim() || "";
  const rpcId = opts?.rpcId?.trim() || "";
  const attachment = yieldSessionId
    ? runtime.waitYield.attach(yieldSessionId, {
        kind: "peer_wait",
        label: targetId,
      })
    : undefined;
  const pendingSteer = () =>
    Boolean(yieldSessionId && sessionHasPendingSteer(runtime.store, yieldSessionId));
  const readReply = () => {
    const events = readSessionEvents(runtime.store, targetId);
    return {
      events,
      reply: peerAssistantReplyAfterAdmit(
        events,
        seqAtSend,
        admitId || undefined,
        rpcId || undefined,
      ),
    };
  };
  try {
    // Deadline-only loop: idle peers with no reply must fail immediately
    // (the old `stillRunning() ||` kept spinning until PEER_WAIT_DEFAULT_MS).
    while (Date.now() < deadline) {
      if (signal?.aborted) {
        throw new DOMException("aborted", "AbortError");
      }
      if (attachment?.signal.aborted || pendingSteer()) {
        return { yielded: true };
      }
      if (opts?.shouldBreak?.()) return { mutualWait: true };

      const { events, reply } = readReply();
      if (reply) return { reply };

      if (!stillRunning()) {
        const slice = events.slice(Math.max(0, seqAtSend));
        const detail = formatDescribedChildOutcome(describeChildOutcome(slice));
        return {
          error: `${targetId} stopped without an assistant reply (${detail})`,
        };
      }

      const remaining = Math.max(0, deadline - Date.now());
      const merged = mergeWaitSignals(signal, attachment?.signal);
      if (
        runtime.drain.run &&
        !runtime.externalAgents.isAttached(targetId)
      ) {
        try {
          const run = runtime.drain.run.bind(runtime.drain);
          await raceDrainRunSlice({
            run: () => run(targetId),
            sliceMs: Math.min(PEER_POLL_MS * 20, remaining),
            ...(merged ? { signal: merged } : {}),
          });
        } catch (err) {
          if (
            shouldSoftYieldWait({
              yieldSignal: attachment?.signal,
              turnSignal: signal,
              err,
              pendingSteer: pendingSteer(),
            })
          ) {
            return { yielded: true };
          }
          if (err instanceof Error && err.name === "AbortError") throw err;
          /* keep polling */
        }
      } else {
        try {
          await waitForSignalOrSlice({
            sliceMs: Math.min(PEER_POLL_MS, remaining),
            ...(merged ? { signal: merged } : {}),
          });
        } catch (err) {
          if (
            shouldSoftYieldWait({
              yieldSignal: attachment?.signal,
              turnSignal: signal,
              err,
              pendingSteer: pendingSteer(),
            })
          ) {
            return { yielded: true };
          }
          throw err;
        }
      }
    }
    const { events, reply } = readReply();
    if (reply) return { reply };
    // Budget exhausted while the peer is still mid-turn: same posture as UI
    // 「停止等待」— soft-detach so the tool is not isError and the reply can
    // still land as [会话协作] handoff. Quiet / stopped peers stay hard fails.
    if (stillRunning()) {
      return { yielded: true };
    }
    const slice = events.slice(Math.max(0, seqAtSend));
    const detail = formatDescribedChildOutcome(describeChildOutcome(slice));
    return {
      error: `${targetId} stopped without an assistant reply (${detail})`,
    };
  } finally {
    attachment?.dispose();
  }
}
