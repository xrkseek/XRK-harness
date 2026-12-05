/**
 * Floor status-plaque lift — mirrors EmotionBall bounce on the DOM.
 *
 * Rage-click hole: cancel+restart from offset 0 never reaches the first peak
 * (~250ms). Re-pulse while climbing seeks to the first peak so every tap pops.
 *
 * First-click / post-hide hole: bounce runs before React mounts the plaque.
 * Pending pulses flush on attach; tear-down mid-lift re-arms briefly (TTL).
 */

import {
  EB_VIEW_H,
  FLOOR_BUBBLE_BOUNCE_MS,
  FLOOR_BUBBLE_BOUNCE_SEGS,
} from './presence-floor-align.ts'

const ENTER_MS = 220

/**
 * How long a bounce-without-plaque stays eligible to lift the next mount.
 * Long enough for React paint; short enough that a later tipful plaque does
 * not inherit a stale click bounce.
 */
export const FLOOR_BUBBLE_PENDING_PULSE_MS = 800

/** First parabola peak time (ms) — engine seg0 mid = d*0.5. */
export const FLOOR_BUBBLE_FIRST_PEAK_MS = Math.round(
  (FLOOR_BUBBLE_BOUNCE_SEGS[0]?.d ?? 0.5) * 0.5 * 1000,
)

export type FloorBubbleLiftHandle = {
  readonly pulse: () => void
  readonly attach: (node: HTMLElement | null) => void
  readonly dispose: () => void
}

/**
 * Keyframes matching engine.js `pose.body.y += -4·h·n(1-n)` per BOUNCE_SEGS.
 * Peak of each parabola is `-h` SVG units → CSS px via stage height / viewBox.
 */
export function buildFloorBubbleLiftKeyframes(stageHeightPx: number): Keyframe[] {
  const h = stageHeightPx > 0 ? stageHeightPx : 72
  const total = FLOOR_BUBBLE_BOUNCE_SEGS.reduce((sum, seg) => sum + seg.d, 0)
  const frames: Keyframe[] = [
    { offset: 0, transform: 'translateX(-50%) translateY(0px)' },
  ]
  let t = 0
  for (const seg of FLOOR_BUBBLE_BOUNCE_SEGS) {
    const peak = t + seg.d * 0.5
    const end = t + seg.d
    const yPx = -((seg.h / EB_VIEW_H) * h)
    frames.push({
      offset: peak / total,
      transform: `translateX(-50%) translateY(${yPx}px)`,
    })
    frames.push({
      offset: end / total,
      transform: 'translateX(-50%) translateY(0px)',
    })
    t = end
  }
  return frames
}

function readStageHeightPx(plaque: HTMLElement): number {
  const root = plaque.closest('[data-overview-presence]')
  const stage = root?.querySelector('button')
  const h = stage?.getBoundingClientRect().height ?? 0
  return h > 0 ? h : 72
}

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

function animTimeMs(anim: Animation): number {
  const t = anim.currentTime
  if (typeof t === 'number' && Number.isFinite(t)) return t
  // CSSNumberish (Chrome)
  if (t && typeof t === 'object' && 'value' in t) {
    const v = (t as { value: number }).value
    return typeof v === 'number' ? v : 0
  }
  return 0
}

/**
 * Imperative controller — WAAPI bounce lift + one-shot CSS enter on attach.
 */
export function createFloorBubbleLiftHandle(
  durationMs: number = FLOOR_BUBBLE_BOUNCE_MS,
  firstPeakMs: number = FLOOR_BUBBLE_FIRST_PEAK_MS,
  pendingMs: number = FLOOR_BUBBLE_PENDING_PULSE_MS,
): FloorBubbleLiftHandle {
  let node: HTMLElement | null = null
  let liftAnim: Animation | undefined
  let enterTimer: ReturnType<typeof setTimeout> | undefined
  /** Date.now() when a bounce wanted a plaque that was not mounted. */
  let pendingPulseAt = 0

  const armPending = (): void => {
    pendingPulseAt = Date.now()
  }

  const takePending = (): boolean => {
    if (pendingPulseAt <= 0) return false
    const age = Date.now() - pendingPulseAt
    pendingPulseAt = 0
    return age <= pendingMs
  }

  const clearEnter = (): void => {
    if (enterTimer !== undefined) {
      clearTimeout(enterTimer)
      enterTimer = undefined
    }
  }

  const stopLift = (): void => {
    if (liftAnim) {
      try {
        liftAnim.cancel()
      } catch {
        /* closed */
      }
      liftAnim = undefined
    }
    if (node) node.removeAttribute('data-lift')
  }

  const startLift = (el: HTMLElement): void => {
    const frames = buildFloorBubbleLiftKeyframes(readStageHeightPx(el))
    el.setAttribute('data-lift', 'bounce')
    if (typeof el.animate !== 'function') {
      const timer = window.setTimeout(() => {
        if (node === el) el.removeAttribute('data-lift')
      }, durationMs)
      liftAnim = {
        cancel() {
          window.clearTimeout(timer)
        },
        currentTime: 0,
        playState: 'running',
      } as Animation
      return
    }
    const anim = el.animate(frames, {
      duration: durationMs,
      easing: 'linear',
      fill: 'none',
    })
    liftAnim = anim
    const finish = (): void => {
      if (liftAnim !== anim) return
      liftAnim = undefined
      el.removeAttribute('data-lift')
    }
    anim.addEventListener('finish', finish)
    anim.addEventListener('cancel', finish)
  }

  const runLift = (el: HTMLElement): void => {
    clearEnter()
    el.removeAttribute('data-enter')
    if (prefersReducedMotion()) return

    if (
      liftAnim
      && liftAnim.playState === 'running'
      && typeof liftAnim.currentTime !== 'undefined'
    ) {
      const t = animTimeMs(liftAnim)
      if (t < firstPeakMs) {
        try {
          liftAnim.currentTime = firstPeakMs
          el.setAttribute('data-lift', 'bounce')
          return
        } catch {
          /* fall through to restart */
        }
      }
    }

    stopLift()
    startLift(el)
  }

  const pulse = (): void => {
    const el = node
    if (!el) {
      armPending()
      return
    }
    pendingPulseAt = 0
    runLift(el)
  }

  return {
    pulse,
    attach(next) {
      if (node === next) return
      const midLift = liftAnim !== undefined && liftAnim.playState === 'running'
      const pending = takePending()
      stopLift()
      clearEnter()
      if (node) node.removeAttribute('data-enter')
      node = next
      if (!next) {
        // React ref teardown mid-bounce — re-arm briefly for remount.
        if (midLift || pending) armPending()
        return
      }
      if (midLift || pending) {
        runLift(next)
        return
      }
      next.setAttribute('data-enter', '')
      void next.offsetWidth
      enterTimer = setTimeout(() => {
        enterTimer = undefined
        next.removeAttribute('data-enter')
      }, ENTER_MS)
    },
    dispose() {
      stopLift()
      clearEnter()
      pendingPulseAt = 0
      if (node) node.removeAttribute('data-enter')
      node = null
    },
  }
}

type Bounceable = {
  bounce?: () => void
}

/** Wrap `bounce` so every main-thread bounce pulses the floor plaque. */
export function bindBounceToFloorBubbleLift<T extends Bounceable>(
  ball: T,
  lift: FloorBubbleLiftHandle,
): T {
  const raw = ball.bounce?.bind(ball)
  if (!raw) return ball
  ball.bounce = () => {
    raw()
    lift.pulse()
  }
  return ball
}
