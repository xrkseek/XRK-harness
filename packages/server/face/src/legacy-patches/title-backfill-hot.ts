/**
 * Legacy: older installs relied on session.list mutating the log to plant
 * fallback titles. List is read-only now — repair only hot (writable) residents
 * once at boot so sidebars still get prose titles without touching archive rows.
 *
 * Skip sessions bound to a *real* 主线 (display title is the pin). Placeholder
 * auto-mints from presence/sideline still need the first-message fallback.
 */

import type { FaceRuntime } from "../context.js";
import { canvasWorkspaceIdForSession } from "../canvas-tools.js";
import { isPlaceholderThread } from "../session-thread-store.js";

/** Append missing / leaked fallback titles for loaded hot sessions only. */
export function patchTitleBackfillHot(runtime: FaceRuntime): number {
  let fixed = 0;
  for (const sessionId of runtime.store.list()) {
    if (runtime.store.isOffloaded?.(sessionId) === true) continue;
    if (runtime.store.isLoaded?.(sessionId) === false) continue;
    const workspaceId = canvasWorkspaceIdForSession(runtime, sessionId);
    const bind = runtime.sessionThreads.bindOf(workspaceId, sessionId);
    const thread = bind
      ? runtime.sessionThreads.get(workspaceId, bind.threadId)
      : undefined;
    if (thread && !isPlaceholderThread(thread)) continue;
    try {
      runtime.titles.ensureFallbackFromLog(sessionId);
      // Team / subagent labels often outlive a missing session/title — seed
      // after log repair so Overview and the sidebar share one readable name.
      const link = runtime.subagents.getByChild(sessionId);
      const label =
        (typeof link?.label === "string" && link.label.trim()
          ? link.label.trim()
          : undefined) ?? runtime.agentTeams.labelOf(sessionId);
      if (label) runtime.titles.seedFallbackTitle(sessionId, label);
      fixed += 1;
    } catch {
      /* per-id: never abort boot for one bad log */
    }
  }
  return fixed;
}
