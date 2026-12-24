/**
 * Edge-scroll the conversation scrollport while the user is *dragging* a
 * text selection into its top/bottom band. Nested overflow (terminal output,
 * tall code) is preferred when the finger sits inside it; the transcript is
 * the fallback once that box is exhausted.
 *
 * Idle selections must not drive the port — a multi-line highlight whose
 * union box crosses both edges used to whip the transcript on a light flick.
 *
 * Direction: recent finger Δy wins (bottom→top must not scroll down), then
 * the line nearest the pointer, with finger-Y substituted when that line
 * cannot speak for the finger's edge band. Conversation writes go through
 * ChatView's observed-top ledger so stick-to-bottom does not snap the floor.
 */
import { useEffect } from 'react'
import {
  isCoarsePointer,
  setSelectionScrollGestureActive,
  writeConversationScroll,
} from '@xrkseek/client-ui-primitives'

/** Band inside the port that arms scroll (fine / coarse). */
const EDGE_FINE_PX = 40
const EDGE_COARSE_PX = 56
/** Per-frame step range (px). Caps ≈ 600–840 px/s at 60fps — readable, not a whip. */
const STEP_MIN_PX = 3
const STEP_MAX_FINE_PX = 10
const STEP_MAX_COARSE_PX = 14
/** Ignore tiny moves so a pan past an idle highlight does not arm edge-scroll. */
const ARM_SLOP_PX = 10
/** Hit padding around the selection for "started on the highlight". */
const HIT_PAD_PX = 28
/** |dragDy| above this biases edge-scroll to that direction (px since last sample). */
const DRAG_BIAS_PX = 2

function setGestureActive(next: boolean): void {
  setSelectionScrollGestureActive(next)
}

/** Element that hosts the live selection range (or null). */
function selectionHostElement(selection: Selection): Element | null {
  if (selection.rangeCount === 0) return null
  const node = selection.getRangeAt(0).commonAncestorContainer
  return node.nodeType === Node.ELEMENT_NODE
    ? (node as Element)
    : node.parentElement
}

/** Selection's common ancestor is under the conversation scrollport. */
function selectionInside(scroller: HTMLElement, selection: Selection): boolean {
  const el = selectionHostElement(selection)
  return el !== null && scroller.contains(el)
}

/** Non-empty per-line boxes for the live selection. */
function selectionLineRects(selection: Selection): DOMRect[] {
  if (selection.rangeCount === 0) return []
  try {
    return Array.from(selection.getRangeAt(0).getClientRects()).filter(
      (box) => box.width > 0 || box.height > 0,
    )
  } catch {
    return []
  }
}

/**
 * Line box nearest the pointer (or the only line). Falls back to the union
 * when the engine exposes no client rects.
 */
export function selectionAnchorBounds(
  selection: Selection,
  pointer: { readonly x: number; readonly y: number } | null,
): { top: number; bottom: number } | null {
  const lines = selectionLineRects(selection)
  if (lines.length > 0) {
    if (pointer === null) {
      // WebKit can reverse getClientRects() for backward (bottom→top)
      // selections — never trust array order for visual top/bottom.
      let top = lines[0]!.top
      let bottom = lines[0]!.bottom
      for (const box of lines) {
        if (box.top < top) top = box.top
        if (box.bottom > bottom) bottom = box.bottom
      }
      return { top, bottom }
    }
    let best = lines[0]!
    let bestDist = Number.POSITIVE_INFINITY
    for (const box of lines) {
      const cx = Math.min(Math.max(pointer.x, box.left), box.right)
      const cy = Math.min(Math.max(pointer.y, box.top), box.bottom)
      const dx = cx - pointer.x
      const dy = cy - pointer.y
      const dist = dx * dx + dy * dy
      if (dist < bestDist) {
        bestDist = dist
        best = box
      }
    }
    return { top: best.top, bottom: best.bottom }
  }
  try {
    const rect = selection.getRangeAt(0).getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) return null
    return { top: rect.top, bottom: rect.bottom }
  } catch {
    return null
  }
}

/** Whether `(x,y)` sits on/near any live selection line (handle / highlight). */
export function pointerNearSelection(
  selection: Selection,
  x: number,
  y: number,
  pad = HIT_PAD_PX,
): boolean {
  const lines = selectionLineRects(selection)
  if (lines.length > 0) {
    return lines.some(
      (box) =>
        x >= box.left - pad
        && x <= box.right + pad
        && y >= box.top - pad
        && y <= box.bottom + pad,
    )
  }
  try {
    const box = selection.getRangeAt(0).getBoundingClientRect()
    if (box.width === 0 && box.height === 0) return false
    return (
      x >= box.left - pad
      && x <= box.right + pad
      && y >= box.top - pad
      && y <= box.bottom + pad
    )
  } catch {
    return false
  }
}

/**
 * Ease-in step from band depth: 0 at the inner edge, max at the rim.
 * @param depth - how far past the inner edge (0…edge).
 * @param edge - band thickness.
 * @param maxStep - platform max px/frame.
 */
export function selectionEdgeStep(depth: number, edge: number, maxStep: number): number {
  const t = Math.min(1, Math.max(0, depth / edge))
  return STEP_MIN_PX + (maxStep - STEP_MIN_PX) * (t * t)
}

/**
 * When the nearest selection line cannot represent the finger's edge band,
 * band-test the finger instead.
 *
 * Long top→bottom selects leave early lines far above (or barely peeking into)
 * the port; using those boxes while the handle sits on the floor edge-scrolls
 * *up*. Off-port lines with a mid-port finger also substitute so ghost boxes
 * cannot yank the transcript.
 */
export function selectionEdgeBandBounds(options: {
  readonly portTop: number
  readonly portBottom: number
  readonly bounds: { readonly top: number; readonly bottom: number }
  readonly pointerY?: number | null
  /** Port edge-band thickness; defaults to coarse so callers may omit. */
  readonly edge?: number
}): { top: number; bottom: number } {
  const y = options.pointerY
  if (y === null || y === undefined || !Number.isFinite(y)) return options.bounds
  const { portTop, portBottom, bounds } = options
  const edge = options.edge ?? EDGE_COARSE_PX
  const fingerInBottom = y >= portBottom - edge
  const fingerInTop = y <= portTop + edge
  if (fingerInBottom && bounds.bottom < portBottom - edge) {
    return { top: y, bottom: y }
  }
  if (fingerInTop && bounds.top > portTop + edge) {
    return { top: y, bottom: y }
  }
  if (bounds.bottom < portTop || bounds.top > portBottom) {
    return { top: y, bottom: y }
  }
  return bounds
}

/** True when `el` can absorb a signed scroll step. */
export function selectionOverflowCanScroll(el: HTMLElement, delta: number): boolean {
  if (delta > 0) return el.scrollTop + el.clientHeight < el.scrollHeight - 0.5
  if (delta < 0) return el.scrollTop > 0.5
  return false
}

/**
 * Nested overflow (terminal output, tall code) that contains the selection
 * under the finger — scroll that box first, not the transcript.
 */
export function selectionNestedScrollTarget(
  conversationScroller: HTMLElement,
  selection: Selection,
  pointer: { readonly x: number; readonly y: number } | null,
): HTMLElement | null {
  if (pointer === null) return null
  let el: Element | null = selectionHostElement(selection)
  while (el !== null && el !== conversationScroller) {
    if (el instanceof HTMLElement) {
      const oy = window.getComputedStyle(el).overflowY
      if (
        (oy === 'auto' || oy === 'scroll' || oy === 'overlay')
        && el.scrollHeight > el.clientHeight + 1
      ) {
        const box = el.getBoundingClientRect()
        if (
          pointer.x >= box.left
          && pointer.x <= box.right
          && pointer.y >= box.top
          && pointer.y <= box.bottom
        ) {
          return el
        }
      }
    }
    el = el.parentElement
  }
  return null
}

/**
 * Signed scroll step for one evaluate pass, or 0 when idle / out of band.
 * Exported for unit tests (direction + idle gating without RAF).
 *
 * `dragDy` (negative = finger moved up) suppresses the opposite band so a
 * bottom→top extend near the floor cannot edge-scroll *down* and fight the
 * gesture (empty / wrong Copy payload).
 *
 * Coarse (phone): require a live finger Δy. Selection handles sit on the
 * selection edge — extending near the viewport floor parks that line inside
 * the edge band continuously. Mouse may hold still at the rim to keep
 * scrolling; touch must not, or we free-run under a parked handle and stack
 * on the engine's own selection auto-scroll → runaway speed.
 */
export function selectionEdgeScrollDelta(options: {
  readonly portTop: number
  readonly portBottom: number
  readonly bounds: { readonly top: number; readonly bottom: number }
  readonly coarse: boolean
  /** Recent finger Δy; negative = moving up. */
  readonly dragDy?: number
  /** Finger Y — used when the nearest line cannot speak for the finger band. */
  readonly pointerY?: number | null
}): number {
  const edge = options.coarse ? EDGE_COARSE_PX : EDGE_FINE_PX
  const maxStep = options.coarse ? STEP_MAX_COARSE_PX : STEP_MAX_FINE_PX
  const dragDy = options.dragDy ?? 0
  // Touch: no motion → idle. Nested overflow still uses custom steps while the
  // finger moves; the transcript scroller is skipped in the hook (native owns it).
  if (options.coarse && dragDy === 0) return 0

  const bounds = selectionEdgeBandBounds({
    portTop: options.portTop,
    portBottom: options.portBottom,
    bounds: options.bounds,
    pointerY: options.pointerY,
    edge,
  })
  const topDepth = options.portTop + edge - bounds.top
  const bottomDepth = bounds.bottom - (options.portBottom - edge)

  if (dragDy < -DRAG_BIAS_PX) {
    if (topDepth > 0) return -selectionEdgeStep(topDepth, edge, maxStep)
    return 0
  }
  if (dragDy > DRAG_BIAS_PX) {
    if (bottomDepth > 0) return selectionEdgeStep(bottomDepth, edge, maxStep)
    return 0
  }

  // Fine pointer only reaches here (coarse already returned on dragDy === 0).
  // Tiny fine motion (|dragDy| ≤ bias) still uses depth bands like a rim hold.
  if (topDepth > 0 && bottomDepth > 0) {
    return topDepth >= bottomDepth
      ? -selectionEdgeStep(topDepth, edge, maxStep)
      : selectionEdgeStep(bottomDepth, edge, maxStep)
  }
  if (topDepth > 0) return -selectionEdgeStep(topDepth, edge, maxStep)
  if (bottomDepth > 0) return selectionEdgeStep(bottomDepth, edge, maxStep)
  return 0
}

/**
 * Drive proximity edge-scroll on `getScroller` only while a pointer is dragging
 * a selection (not while panning past an idle leftover highlight).
 */
export function useSelectionEdgeScroll(getScroller: () => HTMLElement | null): void {
  useEffect(() => {
    let raf = 0
    let step = 0
    /** First finger of the gesture — extras are ignored (no Set bookkeeping). */
    let primaryPointerId = -1
    let pointer: { x: number; y: number } | null = null
    let downX = 0
    let downY = 0
    let lastY = 0
    let startedOnSelection = false
    let selectionMutated = false
    let armed = false
    let selectionAtDown = ''
    /** Conversation scroller or nested overflow for the active step loop. */
    let scrollTarget: HTMLElement | null = null

    const pauseScroll = (): void => {
      step = 0
      if (raf !== 0) {
        cancelAnimationFrame(raf)
        raf = 0
      }
    }

    /** Drop the step loop + floor-follow latch; keep the finger state. */
    const disarmScroll = (): void => {
      pauseScroll()
      armed = false
      setGestureActive(false)
    }

    const clearGesture = (): void => {
      primaryPointerId = -1
      startedOnSelection = false
      selectionMutated = false
      selectionAtDown = ''
      pointer = null
      scrollTarget = null
      disarmScroll()
    }

    const holdLatch = (): void => {
      setGestureActive(true)
    }

    const writeStep = (target: HTMLElement, delta: number): boolean => {
      const before = target.scrollTop
      const conversation = getScroller()
      if (conversation !== null && target === conversation) {
        writeConversationScroll(target, before + delta)
      } else {
        target.scrollTop = before + delta
      }
      return target.scrollTop !== before
    }

    const frame = (): void => {
      raf = 0
      if (primaryPointerId < 0 || !armed || step === 0) {
        if (primaryPointerId < 0 || !armed) disarmScroll()
        else {
          pauseScroll()
          holdLatch()
        }
        return
      }
      const target = scrollTarget
      if (target === null || !target.isConnected) {
        disarmScroll()
        return
      }
      if (!writeStep(target, step)) {
        // Limit hit — keep latch until pointerup so stick-to-bottom cannot yank.
        pauseScroll()
        holdLatch()
        return
      }
      holdLatch()
      // Phone: one pointermove → one step. Chaining RAF free-runs under a
      // parked handle (line stays in the edge band) and stacks on native
      // selection auto-scroll → the transcript races while the finger barely moves.
      if (isCoarsePointer()) {
        pauseScroll()
        return
      }
      raf = requestAnimationFrame(frame)
    }

    const deltaForPort = (
      port: DOMRect,
      bounds: { top: number; bottom: number },
      recentDy: number,
    ): number => selectionEdgeScrollDelta({
      portTop: port.top,
      portBottom: port.bottom,
      bounds,
      coarse: isCoarsePointer(),
      dragDy: recentDy,
      pointerY: pointer?.y ?? null,
    })

    // `recentDy` is the current pointermove's direction only. It must not
    // survive into selectionchange re-evaluations: a stale up-drag suppressed
    // the bottom band (returned 0) even after the finger stopped on the floor.
    const evaluate = (recentDy = 0): void => {
      if (primaryPointerId < 0 || !armed) {
        if (primaryPointerId < 0) disarmScroll()
        return
      }
      const selection = window.getSelection()
      if (selection === null || selection.isCollapsed) {
        disarmScroll()
        return
      }
      const scroller = getScroller()
      if (scroller === null || !selectionInside(scroller, selection)) {
        disarmScroll()
        return
      }
      const bounds = selectionAnchorBounds(selection, pointer)
      if (bounds === null) {
        disarmScroll()
        return
      }

      const nested = selectionNestedScrollTarget(scroller, selection, pointer)
      // Phone + transcript: native selection auto-scroll already moves the
      // port. Custom steps stack on top → runaway speed. Keep the latch so
      // stick-to-bottom cannot yank mid-handle-drag; only nesteds get steps.
      if (isCoarsePointer() && nested === null) {
        scrollTarget = null
        holdLatch()
        pauseScroll()
        return
      }
      let target: HTMLElement = nested ?? scroller
      let next = deltaForPort(target.getBoundingClientRect(), bounds, recentDy)
      // Nested exhausted in this direction → transcript bands (fine only;
      // coarse never falls through — native owns the conversation port).
      if (next !== 0 && nested !== null && !selectionOverflowCanScroll(nested, next)) {
        if (isCoarsePointer()) {
          scrollTarget = null
          holdLatch()
          pauseScroll()
          return
        }
        target = scroller
        next = deltaForPort(scroller.getBoundingClientRect(), bounds, recentDy)
      }

      scrollTarget = target
      // Latch while armed+held — pause alone must not drop it (growth yank).
      holdLatch()
      if (next === 0) {
        pauseScroll()
        return
      }
      step = next
      if (raf === 0) raf = requestAnimationFrame(frame)
    }

    const tryArm = (recentDy = 0): void => {
      if (armed || pointer === null) return
      const dx = pointer.x - downX
      const dy = pointer.y - downY
      if (dx * dx + dy * dy < ARM_SLOP_PX * ARM_SLOP_PX) return
      if (!startedOnSelection && !selectionMutated) return
      armed = true
      holdLatch()
      evaluate(recentDy)
    }

    const onPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0 && event.pointerType !== 'touch') return
      // Extra fingers must not reset an in-flight handle drag.
      if (primaryPointerId >= 0) return
      primaryPointerId = event.pointerId
      downX = event.clientX
      downY = event.clientY
      lastY = event.clientY
      pointer = { x: event.clientX, y: event.clientY }
      armed = false
      selectionMutated = false
      scrollTarget = null
      const selection = window.getSelection()
      selectionAtDown = selection?.toString() ?? ''
      startedOnSelection = selection !== null
        && !selection.isCollapsed
        && pointerNearSelection(selection, event.clientX, event.clientY)
    }

    const onPointerMove = (event: PointerEvent): void => {
      if (event.pointerId !== primaryPointerId) return
      const recentDy = event.clientY - lastY
      lastY = event.clientY
      pointer = { x: event.clientX, y: event.clientY }
      tryArm(recentDy)
      if (armed) evaluate(recentDy)
    }

    const onPointerUp = (event: PointerEvent): void => {
      if (event.pointerId !== primaryPointerId) return
      clearGesture()
    }

    const onSelectionChange = (): void => {
      if (primaryPointerId < 0) return
      const live = window.getSelection()?.toString() ?? ''
      if (live !== selectionAtDown) selectionMutated = true
      tryArm()
      // Coarse: selectionchange fires as the handle extends with recentDy=0.
      // Driving scroll from that path parks continuous edge-scroll under the
      // handle. Motion (`pointermove`) owns phone edge-scroll; fine still
      // re-evaluates so rim-hold keeps pace as the selection grows.
      if (armed && !isCoarsePointer()) evaluate()
    }

    // Tab blur / backgrounding can drop the up without pointercancel; a stuck
    // latch would suppress ChatView floor-follow for the rest of the session.
    const onLostPointer = (): void => {
      if (primaryPointerId < 0) return
      clearGesture()
    }
    const onVisibility = (): void => {
      if (document.hidden) onLostPointer()
    }

    document.addEventListener('pointerdown', onPointerDown, { passive: true })
    document.addEventListener('pointermove', onPointerMove, { passive: true })
    document.addEventListener('pointerup', onPointerUp, { passive: true })
    document.addEventListener('pointercancel', onPointerUp, { passive: true })
    document.addEventListener('selectionchange', onSelectionChange)
    window.addEventListener('blur', onLostPointer)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('pointerup', onPointerUp)
      document.removeEventListener('pointercancel', onPointerUp)
      document.removeEventListener('selectionchange', onSelectionChange)
      window.removeEventListener('blur', onLostPointer)
      document.removeEventListener('visibilitychange', onVisibility)
      clearGesture()
    }
  }, [getScroller])
}
