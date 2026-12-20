/**
 * Settle `plan/mode` for session projection (old logs may still fold).
 * Product has no plan-mode collaboration surface — slash `/plan` only calls
 * {@link commitPlanMode} inactive so pending state does not stick.
 */

import type { SessionStore } from "@xrkseek/core-session";

export function commitPlanMode(
  store: SessionStore,
  sessionId: string,
  active: boolean,
): void {
  store.append(sessionId, {
    type: "plan/mode",
    ts: Date.now(),
    active,
  });
}
