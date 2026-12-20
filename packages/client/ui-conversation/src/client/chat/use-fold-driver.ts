/**
 * Fold orchestration for one process run.
 *
 * DSH keeps this apart from the group chrome (`InputFoldDriver` owns measure →
 * compensate → settle; the seat only renders). XRK needs the same split for the
 * same reason: the fold has to measure the run *before* the DOM changes, then
 * give the lost height back to `scrollTop` *after* the commit when the run
 * sits above the reader.
 *
 * Collapse uses `hidden="until-found"` on the body (DSH searchable-hidden) so
 * height drops in one layout — never grid-template-rows mid-heights that lift
 * the sticky composer. Floor fill is ConversationRoot's viewArea min-height.
 * In-view floor folds apply with no turn-spacer; only above-reader folds
 * compensate scrollTop.
 *
 * Manual unfold scroll preserve lives on the ProcessGroupSeat root (not
 * DisclosureRow alone — height grows on the sibling body). Doubling begin/settle
 * with the header path stole the token and left a stale settle no-op.
 *
 * Auto-fold policy: once the seat reports settled, the run latches closed.
 * A later tool burst clears that latch. Mount already-settled starts folded
 * so the first paint never flashes open height.
 */

import { useCallback, useLayoutEffect, useRef, useState } from 'react'

/** Scrollport owning an element; the same attribute ChatView's scroll code reads. */
export function scrollerOf(from: HTMLElement): HTMLElement | null {
  return from.closest<HTMLElement>('[data-conversation-scroll]')
}

/** The reading position to restore once a fold above the reader has landed. */
interface PendingCopy {
  /** The run's lower edge: a fold only ever lifts that edge. */
  readonly bottom: number
  readonly scrollport: HTMLElement
}

export interface FoldDriverOptions {
  /** Whether the owning Turn / process burst has settled; before that the run stays flat. */
  readonly closed: boolean
  /**
   * Whether a settled run may fold at all.
   *
   * The work-details mode decides (`verbose` never folds).
   */
  readonly foldAllowed: boolean
  /**
   * Whether a new tool burst keeps the settled fold instead of re-opening the
   * whole run.
   *
   * `foldWhen: 'process'` folds each burst as it settles. Without this option
   * the next burst clears the latch and the run re-expands, so a single Turn
   * with several bursts flashes folded → open → folded every time. With it the
   * run stays folded and the header names the tool in flight (the seat already
   * renders that) — new work joins the fold, it does not rip it open.
   */
  readonly keepFoldedOnBurst?: boolean
  /** Writes `scrollTop` through the owner of the observed-top ledger. */
  readonly writeScroll?: ((scrollport: HTMLElement, top: number) => void) | undefined
  /** Called after a fold or unfold has landed in the DOM. */
  readonly onSettled?: (() => void) | undefined
}

export interface FoldDriver {
  /** Bind to the run's root element. */
  readonly rootRef: React.RefObject<HTMLDivElement>
  /** Whether the run is currently collapsed. */
  readonly folded: boolean
  /** Flip the run, honouring the compensation path. */
  readonly toggle: () => void
}

/**
 * Own one run's fold state, its latch, and above-reader scroll compensation.
 *
 * The latch is taken once when the run settles: policy-allowed runs fold.
 * A later scroll never re-decides. The reader's pin (manual toggle) overrides
 * the latch for the life of the seat.
 * @param options - settle state, policy, and the owner's ledger hooks.
 * @returns the ref to bind, the current fold state, and the toggle.
 */
export function useFoldDriver({
  closed,
  foldAllowed,
  keepFoldedOnBurst = false,
  writeScroll,
  onSettled,
}: FoldDriverOptions): FoldDriver {
  // Mount already settled → first paint is folded (no open-height flash).
  const [latched, setLatched] = useState<'open' | 'closed' | null>(
    () => (closed && foldAllowed ? 'closed' : null),
  )
  const [pinned, setPinned] = useState<boolean | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const pendingCopyRef = useRef<PendingCopy | null>(null)
  const previousFoldedRef = useRef<boolean | null>(null)
  // A mode change must win over an earlier latch: when `foldAllowed` turns
  // false the run opens without waiting for the next Turn.
  const folded = pinned ?? (latched === 'closed' && foldAllowed)

  /**
   * Apply a fold: above-reader → scroll compensation; in-view → plain apply
   * (floor fill is viewArea min-height, not a turn spacer).
   */
  const foldAbove = useCallback((apply: () => void): void => {
    const root = rootRef.current
    const scrollport = root === null ? null : scrollerOf(root)
    if (root === null || scrollport === null) {
      apply()
      return
    }
    const rect = root.getBoundingClientRect()
    const portTop = scrollport.getBoundingClientRect().top
    // Any run whose top edge is above the reading top edge is "above the
    // reader" — including a run straddling the edge. Folding a straddling run
    // lifts its lower edge inside the viewport, so rows below would jump
    // unless the lost height is given back to scrollTop. A run starting inside
    // the viewport is an in-view fold: no compensation (the reader asked for
    // it and the content below should come up).
    if (rect.top < portTop) {
      pendingCopyRef.current = { bottom: rect.bottom, scrollport }
    }
    apply()
  }, [])

  // Runs after the folded DOM is committed, so the measured shift is the one
  // the reader would have seen.
  useLayoutEffect(() => {
    const root = rootRef.current
    // Mount is not a fold: sampling then would overwrite the position a remount
    // just restored.
    const changed = previousFoldedRef.current !== null && previousFoldedRef.current !== folded
    previousFoldedRef.current = folded
    const pending = pendingCopyRef.current
    if (pending !== null) {
      pendingCopyRef.current = null
      if (root !== null) {
        const after = root.getBoundingClientRect()
        // The run's lower edge moves up by exactly the height it gave back.
        // Base is the CURRENT offset so stacked folds in one Turn compound.
        const floorMax = Math.max(0, pending.scrollport.scrollHeight - pending.scrollport.clientHeight)
        const top = Math.min(
          Math.max(0, pending.scrollport.scrollTop + (after.bottom - pending.bottom)),
          floorMax,
        )
        if (writeScroll === undefined) pending.scrollport.scrollTop = top
        else writeScroll(pending.scrollport, top)
      }
    }
    if (changed) onSettled?.()
  }, [folded, writeScroll, onSettled])

  // Latch before paint. A post-paint effect would flash the open height first.
  //
  // Do not latch `'open'` when folding is disallowed: that permanently blocks
  // a later mode flip (verbose → standard) from ever folding a settled run.
  //
  // When `closed` flips back to false (a new tool burst), the default is to
  // drop the auto-latch so the reader sees the fresh rows. `keepFoldedOnBurst`
  // keeps it: a settled run that already folded has nothing to gain from
  // re-expanding, and the header already reports the tool in flight.
  // Always go through foldAbove: it no-ops compensation when the run is in
  // view, and avoids a second getBoundingClientRect before the measure.
  useLayoutEffect(() => {
    if (!closed) {
      if (latched === 'closed' && !keepFoldedOnBurst) setLatched(null)
      return
    }
    if (!foldAllowed || latched === 'closed') return
    foldAbove(() => setLatched('closed'))
  }, [closed, foldAllowed, keepFoldedOnBurst, latched, foldAbove])

  const toggle = useCallback((): void => {
    if (folded) setPinned(false)
    else foldAbove(() => setPinned(true))
  }, [folded, foldAbove])

  return { rootRef, folded, toggle }
}
