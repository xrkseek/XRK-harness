/**
 * Selection scroll for the conversation port.
 *
 * **Mouse / pen** — proximity edge-scroll while dragging into the top/bottom
 * band (nested overflow first, then the transcript).
 *
 * **Browser touch** — no product path. Native selection scroll only.
 *
 * **Phone APP** (`html[data-xrk-app-layout]`, Flutter WebView only) — mirror
 * dsh-Go `_MessageEdgeSelection`: lock the transcript with `overflow-y: hidden`
 * (not `clip` — clip drops the scroll container and blocks our `scrollTop`
 * steps → 不动) so Chromium cannot whip, then step while the finger moves a
 * selection in the edge band (`band = min(64, h/3)`, step `clamp(4, 24)`,
 * stop at the message bubble). Long-press without motion does not arm steps.
 * Narrow browser chrome stamps `data-xrk-layout-phone` too — do **not** use
 * that as the gate (browser stays native).
 */
import { useEffect } from 'react'
import {
  isCoarsePointer,
  setSelectionScrollGestureActive,
  writeConversationScroll,
} from '@xrkseek/client-ui-primitives'

/**
 * Flutter APK WebView only (`data-xrk-app-layout` from mobile shell).
 * Not `data-xrk-layout-phone` — that also covers narrow browser tabs.
 */
export function isPhoneAppSurface(): boolean {
  return typeof document !== 'undefined'
    && document.documentElement.hasAttribute('data-xrk-app-layout')
}

const EDGE_FINE_PX = 40
const EDGE_COARSE_PX = 48
const STEP_MIN_FINE_PX = 1
const STEP_MAX_FINE_PX = 4
const MOUSE_RAF_EVERY = 2
const ARM_SLOP_PX = 10
const HIT_PAD_PX = 28
const DRAG_BIAS_PX = 2

/** dsh-Go `_MessageEdgeSelection`: band + step clamp. */
const TOUCH_BAND_CAP_PX = 64
const TOUCH_STEP_MIN_PX = 4
const TOUCH_STEP_MAX_PX = 24

const CLIP_ATTR = 'data-xrk-select-scroll-clip'
const STALE_LOCK_ATTR = 'data-xrk-select-scroll-lock'

export function conversationEdgePort(scroller: HTMLElement): {
  readonly top: number
  readonly bottom: number
} {
  const rect = scroller.getBoundingClientRect()
  const seat = scroller.querySelector<HTMLElement>('[data-composer-seat]')
  const seatTop = seat?.getBoundingClientRect().top
  if (seatTop !== undefined && Number.isFinite(seatTop) && seatTop > rect.top) {
    return {
      top: rect.top,
      bottom: Math.max(rect.top + 1, seatTop),
    }
  }
  const style = getComputedStyle(scroller)
  const composer = Number.parseFloat(style.getPropertyValue('--dsh-composer-height')) || 0
  const keyboard = Number.parseFloat(style.getPropertyValue('--xrk-keyboard-inset')) || 0
  const inset = Math.max(0, composer) + Math.max(0, keyboard)
  return {
    top: rect.top,
    bottom: Math.max(rect.top + 1, rect.bottom - inset),
  }
}

/** Clear leftover clip / lock attrs from older builds. */
export function clearStaleConversationScrollLock(root: ParentNode = document): void {
  for (const attr of [CLIP_ATTR, STALE_LOCK_ATTR]) {
    for (const el of root.querySelectorAll<HTMLElement>(`[${attr}]`)) {
      const prev = el.getAttribute(attr)
      el.style.overflowY = prev === 'auto' ? '' : (prev ?? '')
      el.removeAttribute(attr)
    }
  }
}

export function clipConversationScrollForSelection(el: HTMLElement): void {
  if (el.hasAttribute(CLIP_ATTR)) return
  const prev = el.style.overflowY
  el.setAttribute(CLIP_ATTR, prev === '' ? 'auto' : prev)
  // `hidden` (not `clip`): still a scrollport we can step; Chromium selection
  // autoscroll only targets overflow:auto|scroll.
  el.style.overflowY = 'hidden'
}

export function unclipConversationScrollForSelection(el: HTMLElement): void {
  if (!el.hasAttribute(CLIP_ATTR)) return
  const prev = el.getAttribute(CLIP_ATTR)
  el.style.overflowY = prev === 'auto' ? '' : (prev ?? '')
  el.removeAttribute(CLIP_ATTR)
}

function setGestureActive(next: boolean): void {
  setSelectionScrollGestureActive(next)
}

function selectionHostElement(selection: Selection): Element | null {
  if (selection.rangeCount === 0) return null
  const node = selection.getRangeAt(0).commonAncestorContainer
  return node.nodeType === Node.ELEMENT_NODE
    ? (node as Element)
    : node.parentElement
}

function selectionInside(scroller: HTMLElement, selection: Selection): boolean {
  const el = selectionHostElement(selection)
  return el !== null && scroller.contains(el)
}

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

export function selectionAnchorBounds(
  selection: Selection,
  pointer: { readonly x: number; readonly y: number } | null,
): { top: number; bottom: number } | null {
  const lines = selectionLineRects(selection)
  if (lines.length > 0) {
    if (pointer === null) {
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

/**
 * Bubble that owns the selection — dsh-Go stops edge-scroll at this rect,
 * not at the conversation end.
 */
export function selectionMessageBounds(
  selection: Selection,
): { top: number; bottom: number } | null {
  let el: Element | null = selectionHostElement(selection)
  while (el !== null) {
    if (el instanceof HTMLElement && el.hasAttribute('data-message-bubble')) {
      const box = el.getBoundingClientRect()
      return { top: box.top, bottom: box.bottom }
    }
    el = el.parentElement
  }
  return selectionAnchorBounds(selection, null)
}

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

export function selectionEdgeStep(
  depth: number,
  edge: number,
  maxStep: number,
  minStep = STEP_MIN_FINE_PX,
): number {
  const t = Math.min(1, Math.max(0, depth / edge))
  return minStep + (maxStep - minStep) * (t * t)
}

export function selectionEdgeBandBounds(options: {
  readonly portTop: number
  readonly portBottom: number
  readonly bounds: { readonly top: number; readonly bottom: number }
  readonly pointerY?: number | null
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

export function selectionOverflowCanScroll(el: HTMLElement, delta: number): boolean {
  if (delta > 0) return el.scrollTop + el.clientHeight < el.scrollHeight - 0.5
  if (delta < 0) return el.scrollTop > 0.5
  return false
}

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

/** Mouse / pen signed step. */
export function selectionEdgeScrollDelta(options: {
  readonly portTop: number
  readonly portBottom: number
  readonly bounds: { readonly top: number; readonly bottom: number }
  readonly coarse: boolean
  readonly dragDy?: number
  readonly pointerY?: number | null
}): number {
  const edge = options.coarse ? EDGE_COARSE_PX : EDGE_FINE_PX
  const dragDy = options.dragDy ?? 0

  const bounds = selectionEdgeBandBounds({
    portTop: options.portTop,
    portBottom: options.portBottom,
    bounds: options.bounds,
    pointerY: options.pointerY,
    edge,
  })
  const topDepth = options.portTop + edge - bounds.top
  const bottomDepth = bounds.bottom - (options.portBottom - edge)
  const step = (depth: number): number =>
    selectionEdgeStep(depth, edge, STEP_MAX_FINE_PX, STEP_MIN_FINE_PX)

  if (dragDy < -DRAG_BIAS_PX) {
    if (topDepth > 0) return -step(topDepth)
    return 0
  }
  if (dragDy > DRAG_BIAS_PX) {
    if (bottomDepth > 0) return step(bottomDepth)
    return 0
  }
  if (topDepth > 0 && bottomDepth > 0) {
    return topDepth >= bottomDepth ? -step(topDepth) : step(bottomDepth)
  }
  if (topDepth > 0) return -step(topDepth)
  if (bottomDepth > 0) return step(bottomDepth)
  return 0
}

/** dsh-Go `band = min(64, height / 3)`. */
export function touchEdgeBandPx(portHeight: number): number {
  return Math.min(TOUCH_BAND_CAP_PX, Math.max(1, portHeight / 3))
}

/**
 * dsh-Go `_MessageEdgeSelection` signed step for phone APP.
 * Finger Y in the edge band → step toward that rim, clamped to the bubble.
 */
export function touchEdgeScrollStep(options: {
  readonly portTop: number
  readonly portBottom: number
  readonly pointerY: number | null
  readonly messageBounds: { readonly top: number; readonly bottom: number }
}): number {
  const y = options.pointerY
  if (y === null || !Number.isFinite(y)) return 0
  const height = options.portBottom - options.portTop
  if (height <= 1) return 0
  const band = touchEdgeBandPx(height)
  const localY = y - options.portTop
  const over = localY < band
    ? localY - band
    : Math.max(0, localY - (height - band))
  if (over === 0) return 0

  // Viewport-local bubble: stop at message edge, not conversation end.
  const msgTop = options.messageBounds.top - options.portTop
  const msgBottom = options.messageBounds.bottom - options.portTop
  const room = over < 0 ? -msgTop : msgBottom - height
  if (room < 1) return 0
  const magnitude = Math.min(room, Math.min(TOUCH_STEP_MAX_PX, Math.max(TOUCH_STEP_MIN_PX, Math.abs(over))))
  return over < 0 ? -magnitude : magnitude
}

export function useSelectionEdgeScroll(getScroller: () => HTMLElement | null): void {
  useEffect(() => {
    let raf = 0
    let step = 0
    let mouseRafTick = 0
    let primaryPointerId = -1
    let phoneAppTouch = false
    let pointer: { x: number; y: number } | null = null
    let downX = 0
    let downY = 0
    let lastY = 0
    let startedOnSelection = false
    let selectionMutated = false
    let armed = false
    let selectionAtDown = ''
    let scrollTarget: HTMLElement | null = null
    let clippedScroller: HTMLElement | null = null

    const pauseScroll = (): void => {
      step = 0
      mouseRafTick = 0
      if (raf !== 0) {
        cancelAnimationFrame(raf)
        raf = 0
      }
    }

    const releaseClip = (): void => {
      if (clippedScroller !== null) {
        unclipConversationScrollForSelection(clippedScroller)
        clippedScroller = null
      }
      clearStaleConversationScrollLock()
    }

    /** Phone APP only: clip while finger holds a live selection. */
    const syncPhoneClip = (): void => {
      if (!phoneAppTouch || primaryPointerId < 0) {
        releaseClip()
        return
      }
      const scroller = getScroller()
      if (scroller === null) {
        releaseClip()
        return
      }
      const selection = window.getSelection()
      const live = selection !== null
        && !selection.isCollapsed
        && selectionInside(scroller, selection)
      const selecting = live && (startedOnSelection || selectionMutated)
      if (!selecting) {
        releaseClip()
        return
      }
      if (clippedScroller !== null && clippedScroller !== scroller) {
        unclipConversationScrollForSelection(clippedScroller)
        clippedScroller = null
      }
      clipConversationScrollForSelection(scroller)
      clippedScroller = scroller
    }

    const disarmScroll = (): void => {
      pauseScroll()
      armed = false
      setGestureActive(false)
    }

    const clearGesture = (): void => {
      primaryPointerId = -1
      phoneAppTouch = false
      startedOnSelection = false
      selectionMutated = false
      selectionAtDown = ''
      pointer = null
      scrollTarget = null
      pauseScroll()
      armed = false
      setGestureActive(false)
      releaseClip()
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
      // Mouse keeps a slower cadence; phone APP steps every frame like dsh-Go's
      // 32ms animateTo retry loop under a moving handle.
      if (!phoneAppTouch) {
        mouseRafTick += 1
        if (mouseRafTick % MOUSE_RAF_EVERY !== 0) {
          holdLatch()
          raf = requestAnimationFrame(frame)
          return
        }
      }
      if (!writeStep(target, step)) {
        pauseScroll()
        holdLatch()
        return
      }
      holdLatch()
      raf = requestAnimationFrame(frame)
    }

    const portFor = (target: HTMLElement, conversation: HTMLElement): {
      top: number
      bottom: number
    } => {
      if (target === conversation) return conversationEdgePort(conversation)
      const rect = target.getBoundingClientRect()
      return { top: rect.top, bottom: rect.bottom }
    }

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

      const nested = selectionNestedScrollTarget(scroller, selection, pointer)
      let target: HTMLElement = nested ?? scroller
      let next = 0

      if (phoneAppTouch) {
        const messageBounds = selectionMessageBounds(selection)
        if (messageBounds === null) {
          disarmScroll()
          return
        }
        const delta = (port: { top: number; bottom: number }): number =>
          touchEdgeScrollStep({
            portTop: port.top,
            portBottom: port.bottom,
            pointerY: pointer?.y ?? null,
            messageBounds,
          })
        next = delta(portFor(target, scroller))
        if (next !== 0 && nested !== null && !selectionOverflowCanScroll(nested, next)) {
          target = scroller
          next = delta(conversationEdgePort(scroller))
        }
      } else {
        const bounds = selectionAnchorBounds(selection, pointer)
        if (bounds === null) {
          disarmScroll()
          return
        }
        const delta = (port: { top: number; bottom: number }): number =>
          selectionEdgeScrollDelta({
            portTop: port.top,
            portBottom: port.bottom,
            bounds,
            coarse: isCoarsePointer(),
            dragDy: recentDy,
            pointerY: pointer?.y ?? null,
          })
        next = delta(portFor(target, scroller))
        if (next !== 0 && nested !== null && !selectionOverflowCanScroll(nested, next)) {
          target = scroller
          next = delta(conversationEdgePort(scroller))
        }
      }

      scrollTarget = target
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
      // Phone APP: same slop as mouse — long-press creates the range under the
      // finger without arming edge steps (dsh-Go skips scroll while finalized).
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
      // Browser touch: leave native selection scroll alone — do not claim.
      if (event.pointerType === 'touch' && !isPhoneAppSurface()) return
      if (primaryPointerId >= 0) return
      primaryPointerId = event.pointerId
      phoneAppTouch = event.pointerType === 'touch'
      downX = event.clientX
      downY = event.clientY
      lastY = event.clientY
      pointer = { x: event.clientX, y: event.clientY }
      armed = false
      selectionMutated = false
      scrollTarget = null
      setGestureActive(false)
      const selection = window.getSelection()
      selectionAtDown = selection?.toString() ?? ''
      startedOnSelection = selection !== null
        && !selection.isCollapsed
        && pointerNearSelection(selection, event.clientX, event.clientY)
      if (phoneAppTouch) syncPhoneClip()
      else releaseClip()
    }

    const onPointerMove = (event: PointerEvent): void => {
      if (event.pointerId !== primaryPointerId) return
      const recentDy = event.clientY - lastY
      lastY = event.clientY
      pointer = { x: event.clientX, y: event.clientY }
      if (phoneAppTouch) {
        syncPhoneClip()
        tryArm(recentDy)
        if (armed) evaluate(recentDy)
        return
      }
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
      if (phoneAppTouch) {
        syncPhoneClip()
        tryArm()
        if (armed) evaluate()
        return
      }
      tryArm()
      if (armed) evaluate()
    }

    const onLostPointer = (): void => {
      clearGesture()
    }
    const onVisibility = (): void => {
      if (document.hidden) onLostPointer()
    }

    clearStaleConversationScrollLock()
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
