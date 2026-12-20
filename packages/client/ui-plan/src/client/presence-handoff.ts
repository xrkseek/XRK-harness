/**
 * Shared timing for the composer-floor PresenceDock ↔ Overview presence-rail handoff.
 *
 * Open: floor unmounts in `useLayoutEffect` (before paint); Overview rail stays
 * `aria-hidden` until AppFrame `data-animating` clears.
 * Close: floor remounts only after the same settle (mid-slide measure is wrong).
 */

/** Shell / better-sidebar shared expand-collapse duration (ms) — docs only. */
export const PRESENCE_SHELL_MOTION_MS = 380

/**
 * AppFrame `data-animating` fallback (see AppFrame.tsx settle timeout).
 * Floor hold + rail reveal wait for the attribute to clear, capped here.
 */
export const PRESENCE_SHELL_SETTLE_MS = 650

/**
 * @deprecated Kept for re-exports / tests that assert hold duration.
 * Open path now waits for shell settle; value matches the settle cap.
 */
export const PRESENCE_DOCK_EXIT_MS = PRESENCE_SHELL_SETTLE_MS

/**
 * Floor remount after Overview closes. Instant (no enter fade): opacity /
 * translate enter fought sole-align `transform: none` and flashed the ball
 * off the composer seam before placement settled.
 */
export const PRESENCE_DOCK_ENTER_MS = 0

/**
 * @deprecated Open path waits for shell settle via `waitForPresenceShellSettle`.
 * Value matches the settle cap for any remaining fixed-timer callers.
 */
export const PRESENCE_RAIL_HANDOFF_MS = PRESENCE_SHELL_SETTLE_MS

const FRAME_SELECTOR = '[data-xrk-frame], [data-dsh-frame]'

/**
 * Resolve when the AppFrame track toggle is done painting (no `data-animating`),
 * or after {@link PRESENCE_SHELL_SETTLE_MS}. Double-rAF before watching so
 * AppFrame’s layout effect has stamped `data-animating` (a sync peek often
 * finishes too early and races the slide).
 */
export function waitForPresenceShellSettle(
  onSettled: () => void,
): () => void {
  if (typeof document === 'undefined') {
    onSettled()
    return () => {}
  }

  let cancelled = false
  let timer: number | undefined
  let raf1 = 0
  let raf2 = 0
  let obs: MutationObserver | undefined

  const finish = (): void => {
    if (cancelled) return
    cancelled = true
    if (timer !== undefined) window.clearTimeout(timer)
    if (raf1 !== 0) cancelAnimationFrame(raf1)
    if (raf2 !== 0) cancelAnimationFrame(raf2)
    obs?.disconnect()
    onSettled()
  }

  // Always arm the cap — AppFrame’s own fallback is 600ms.
  timer = window.setTimeout(finish, PRESENCE_SHELL_SETTLE_MS)

  const watch = (frame: Element): void => {
    if (!frame.hasAttribute('data-animating')) {
      finish()
      return
    }
    obs = new MutationObserver(() => {
      if (!frame.hasAttribute('data-animating')) finish()
    })
    obs.observe(frame, {
      attributes: true,
      attributeFilter: ['data-animating'],
    })
  }

  raf1 = requestAnimationFrame(() => {
    raf1 = 0
    raf2 = requestAnimationFrame(() => {
      raf2 = 0
      if (cancelled) return
      const frame = document.querySelector(FRAME_SELECTOR)
      if (frame === null) {
        finish()
        return
      }
      watch(frame)
    })
  })

  return () => {
    cancelled = true
    if (timer !== undefined) window.clearTimeout(timer)
    if (raf1 !== 0) cancelAnimationFrame(raf1)
    if (raf2 !== 0) cancelAnimationFrame(raf2)
    obs?.disconnect()
  }
}
