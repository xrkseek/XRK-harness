/**
 * Map pointer → EmotionBall setGaze normals (−1…1).
 * Reach is viewport-scaled so eyes track across the chat column instead of
 * saturating the moment the cursor leaves the tiny stage rect.
 */

/** Floor of gaze reach (px) — keeps small windows from feeling twitchy. */
export const PRESENCE_GAZE_REACH_MIN_PX = 160

/** Cap so ultrawide desktops do not need a full-screen drag to look sideways. */
export const PRESENCE_GAZE_REACH_MAX_PX = 420

/** Fraction of the shorter viewport edge used as gaze reach. */
export const PRESENCE_GAZE_REACH_VIEW_FRAC = 0.42

export function presenceGazeReachPx(
  viewW: number,
  viewH: number,
): number {
  const short = Math.min(Math.max(0, viewW), Math.max(0, viewH))
  const raw = short * PRESENCE_GAZE_REACH_VIEW_FRAC
  return Math.max(
    PRESENCE_GAZE_REACH_MIN_PX,
    Math.min(PRESENCE_GAZE_REACH_MAX_PX, raw),
  )
}

export function presenceGazeFromPointer(
  clientX: number,
  clientY: number,
  ballCx: number,
  ballCy: number,
  reachPx: number,
): { nx: number; ny: number } {
  const reach = Math.max(1, reachPx)
  const nx = (clientX - ballCx) / reach
  const ny = (clientY - ballCy) / reach
  return {
    nx: Math.max(-1, Math.min(1, nx)),
    ny: Math.max(-1, Math.min(1, ny)),
  }
}
