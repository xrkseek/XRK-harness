/**
 * Legacy: older installs relied on session.list mutating the log to plant
 * fallback titles. List is read-only now — repair only hot (writable) residents
 * once at boot so sidebars still get prose titles without touching archive rows.
 *
 * Skip sessions already bound to a 主线: display title is the pin, not the
 * first-message fallback.
 */

import type { FaceRuntime } from "../context.js";
import { canvasWorkspaceIdForSession } from "../canvas-tools.js";

/** Append missing / leaked fallback titles for loaded hot sessions only. */
export function patchTitleBackfillHot(runtime: FaceRuntime): number {
  let fixed = 0;
  for (const sessionId of runtime.store.list()) {
    if (runtime.store.isOffloaded?.(sessionId) === true) continue;
    if (runtime.store.isLoaded?.(sessionId) === false) continue;
    const workspaceId = canvasWorkspaceIdForSession(runtime, sessionId);
    if (runtime.sessionThreads.bindOf(workspaceId, sessionId)) continue;
    try {
      runtime.titles.ensureFallbackFromLog(sessionId);
      fixed += 1;
    } catch {
      /* per-id: never abort boot for one bad log */
    }
  }
  return fixed;
}
