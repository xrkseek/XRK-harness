/**
 * Shared timing for the composer-floor PresenceDock ↔ Overview presence-rail handoff.
 * Keep CSS keyframe durations in sync with these constants
 * (`--xrkh-sidebar-motion-duration` / `--ds-transition-duration-slow` ≈ 380ms).
 */

/** Shell / better-sidebar shared expand-collapse duration (ms). */
export const PRESENCE_SHELL_MOTION_MS = 380

/** Composer-floor dock exit (PresenceDock.module.css `presenceDockOut`). */
export const PRESENCE_DOCK_EXIT_MS = PRESENCE_SHELL_MOTION_MS

/** Composer-floor dock enter after Overview closes (PresenceDock.module.css `presenceDockIn`). */
export const PRESENCE_DOCK_ENTER_MS = PRESENCE_SHELL_MOTION_MS

/**
 * Delay before starting the Overview EmotionBall engine after Overview opens,
 * so the composer-floor dock can finish exiting. The reserved rail paints immediately.
 */
export const PRESENCE_RAIL_HANDOFF_MS = PRESENCE_DOCK_EXIT_MS
