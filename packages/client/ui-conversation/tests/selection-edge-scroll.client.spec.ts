/**
 * @vitest-environment jsdom
 *
 * Mouse edge-scroll helpers + Flutter-APP dsh-Go edge steps / lock. Browser
 * touch has no product path (native only).
 */
import { describe, expect, it } from 'vitest'
import {
  clearStaleConversationScrollLock,
  clipConversationScrollForSelection,
  conversationEdgePort,
  pointerNearSelection,
  selectionAnchorBounds,
  selectionEdgeBandBounds,
  selectionEdgeScrollDelta,
  selectionEdgeStep,
  selectionNestedScrollTarget,
  selectionOverflowCanScroll,
  touchEdgeBandPx,
  touchEdgeScrollStep,
  unclipConversationScrollForSelection,
} from '../src/client/chat/use-selection-edge-scroll.ts'

describe('conversationEdgePort', () => {
  it('insets the sticky composer so the floor band sits above the input', () => {
    const el = document.createElement('div')
    el.getBoundingClientRect = () => new DOMRect(0, 100, 400, 800)
    el.style.setProperty('--dsh-composer-height', '200px')
    el.style.setProperty('--xrk-keyboard-inset', '0px')
    document.body.append(el)
    expect(conversationEdgePort(el)).toEqual({ top: 100, bottom: 700 })
    el.style.setProperty('--xrk-keyboard-inset', '40px')
    expect(conversationEdgePort(el)).toEqual({ top: 100, bottom: 660 })
    el.remove()
  })

  it('prefers the live composer seat top over the CSS var', () => {
    const el = document.createElement('div')
    el.getBoundingClientRect = () => new DOMRect(0, 100, 400, 800)
    el.style.setProperty('--dsh-composer-height', '50px')
    const seat = document.createElement('div')
    seat.setAttribute('data-composer-seat', '')
    seat.getBoundingClientRect = () => new DOMRect(0, 620, 400, 180)
    el.append(seat)
    document.body.append(el)
    expect(conversationEdgePort(el)).toEqual({ top: 100, bottom: 620 })
    el.remove()
  })
})

describe('touchEdgeBandPx', () => {
  it('matches dsh-Go min(64, height/3)', () => {
    expect(touchEdgeBandPx(600)).toBe(64)
    expect(touchEdgeBandPx(120)).toBe(40)
  })
})

describe('touchEdgeScrollStep', () => {
  const port = { portTop: 100, portBottom: 700 }

  it('is idle mid-port', () => {
    expect(touchEdgeScrollStep({
      ...port,
      pointerY: 400,
      messageBounds: { top: 200, bottom: 500 },
    })).toBe(0)
  })

  it('scrolls up in the top band with dsh-Go step clamp', () => {
    // height 600 → band 64; finger at port top → |over|=64 → clamp 24
    expect(touchEdgeScrollStep({
      ...port,
      pointerY: 100,
      messageBounds: { top: 50, bottom: 800 },
    })).toBe(-24)
  })

  it('stops at the selected bubble edge (not conversation end)', () => {
    // Message already flush with the top — no room to scroll up.
    expect(touchEdgeScrollStep({
      ...port,
      pointerY: 100,
      messageBounds: { top: 100, bottom: 400 },
    })).toBe(0)
  })
})

describe('clipConversationScrollForSelection', () => {
  it('locks overflow-y to hidden (scrollable) and restores a non-auto value', () => {
    const el = document.createElement('div')
    el.style.overflowY = 'scroll'
    document.body.append(el)
    clipConversationScrollForSelection(el)
    expect(el.style.overflowY).toBe('hidden')
    expect(el.getAttribute('data-xrk-select-scroll-clip')).toBe('scroll')
    clipConversationScrollForSelection(el)
    expect(el.getAttribute('data-xrk-select-scroll-clip')).toBe('scroll')
    unclipConversationScrollForSelection(el)
    expect(el.style.overflowY).toBe('scroll')
    expect(el.getAttribute('data-xrk-select-scroll-clip')).toBeNull()
    el.remove()
  })

  it('treats empty / auto restore as clearing the inline overflow', () => {
    const el = document.createElement('div')
    document.body.append(el)
    clipConversationScrollForSelection(el)
    expect(el.style.overflowY).toBe('hidden')
    expect(el.getAttribute('data-xrk-select-scroll-clip')).toBe('auto')
    unclipConversationScrollForSelection(el)
    expect(el.style.overflowY).toBe('')
    el.remove()
  })
})

describe('clearStaleConversationScrollLock', () => {
  it('clears leftover lock attrs from older builds', () => {
    const clip = document.createElement('div')
    clip.style.overflowY = 'hidden'
    clip.setAttribute('data-xrk-select-scroll-clip', 'auto')
    const lock = document.createElement('div')
    lock.style.overflowY = 'hidden'
    lock.setAttribute('data-xrk-select-scroll-lock', 'auto')
    document.body.append(clip, lock)
    clearStaleConversationScrollLock()
    expect(clip.style.overflowY).toBe('')
    expect(clip.getAttribute('data-xrk-select-scroll-clip')).toBeNull()
    expect(lock.style.overflowY).toBe('')
    expect(lock.getAttribute('data-xrk-select-scroll-lock')).toBeNull()
    clip.remove()
    lock.remove()
  })
})

describe('selectionEdgeStep', () => {
  it('is minimal at the inner edge and max at the rim', () => {
    expect(selectionEdgeStep(0, 40, 4, 1)).toBe(1)
    expect(selectionEdgeStep(40, 40, 4, 1)).toBe(4)
    expect(selectionEdgeStep(20, 40, 4, 1)).toBe(1 + 3 * 0.25)
  })

  it('clamps depth outside the band', () => {
    expect(selectionEdgeStep(-8, 40, 4, 1)).toBe(1)
    expect(selectionEdgeStep(80, 40, 4, 1)).toBe(4)
  })
})

describe('selectionEdgeScrollDelta', () => {
  const fine = { portTop: 100, portBottom: 700, coarse: false as const }
  /** Fine top-band depth 20 → step 1 + 3*(0.5²) = 1.75 */
  const topBandLine = { top: 120, bottom: 140 }
  /** Fine bottom-band depth 20 → same magnitude */
  const bottomBandLine = { top: 640, bottom: 680 }

  it('scrolls up only when the pressed line enters the top band', () => {
    expect(selectionEdgeScrollDelta({ ...fine, bounds: topBandLine })).toBe(-1.75)
  })

  it('scrolls down only when the pressed line enters the bottom band', () => {
    expect(selectionEdgeScrollDelta({ ...fine, bounds: bottomBandLine })).toBe(1.75)
  })

  it('stays idle when the pressed line sits in the middle', () => {
    expect(selectionEdgeScrollDelta({
      ...fine,
      bounds: { top: 300, bottom: 340 },
    })).toBe(0)
  })

  it('dragging up suppresses bottom-band scroll (bottom→top extend)', () => {
    expect(selectionEdgeScrollDelta({
      ...fine,
      bounds: bottomBandLine,
      dragDy: -6,
    })).toBe(0)
  })

  it('dragging up still scrolls when the line enters the top band', () => {
    expect(selectionEdgeScrollDelta({
      ...fine,
      bounds: topBandLine,
      dragDy: -6,
    })).toBe(-1.75)
  })

  it('dragging down suppresses top-band scroll', () => {
    expect(selectionEdgeScrollDelta({
      ...fine,
      bounds: topBandLine,
      dragDy: 6,
    })).toBe(0)
  })

  it('finger on the floor scrolls down when the nearest line is still above the port', () => {
    // Finger at the rim (portBottom) → full fine step.
    expect(selectionEdgeScrollDelta({
      ...fine,
      bounds: { top: -4000, bottom: -3980 },
      pointerY: 700,
    })).toBe(4)
  })

  it('finger on the ceiling scrolls up when the nearest line is still below the port', () => {
    expect(selectionEdgeScrollDelta({
      ...fine,
      bounds: { top: 1200, bottom: 1220 },
      pointerY: 100,
    })).toBe(-4)
  })

  it('finger on the floor scrolls down when the nearest line only peeks at the top rim', () => {
    // Half-band depth (680 → depth 20) → 1.75, not a ghost upward yank.
    expect(selectionEdgeScrollDelta({
      ...fine,
      bounds: { top: 110, bottom: 130 },
      pointerY: 680,
    })).toBe(1.75)
  })

  it('dragging up with a floor finger stays idle even when a top peek would scroll up', () => {
    // After finger substitution the floor band is active; dragDy up must not
    // scroll down, and topDepth from the substituted point is ≤ 0.
    expect(selectionEdgeScrollDelta({
      ...fine,
      bounds: { top: 110, bottom: 130 },
      pointerY: 680,
      dragDy: -8,
    })).toBe(0)
  })

  it('mid-port finger + off-port line stays idle (no ghost yank)', () => {
    expect(selectionEdgeScrollDelta({
      ...fine,
      bounds: { top: -4000, bottom: -3980 },
      pointerY: 400,
    })).toBe(0)
  })

  it('coarse media alone still rim-holds at mouse pace (phone UI / DevTools)', () => {
    // Phone chrome reports pointer:coarse; mouse rim-hold uses fine step range.
    // bottomBandLine 680 vs coarse edge 48: 680 − (700 − 48) = 28
    const bottomDepth = 28 / 48
    const expected = 1 + 3 * (bottomDepth ** 2)
    expect(selectionEdgeScrollDelta({
      portTop: 100,
      portBottom: 700,
      coarse: true,
      bounds: bottomBandLine,
      dragDy: 0,
    })).toBeCloseTo(expected)
  })
})

describe('selectionEdgeBandBounds', () => {
  const port = { portTop: 100, portBottom: 700, edge: 40 }

  it('substitutes the finger when the line is entirely off-port', () => {
    expect(selectionEdgeBandBounds({
      ...port,
      bounds: { top: -80, bottom: -40 },
      pointerY: 660,
    })).toEqual({ top: 660, bottom: 660 })
  })

  it('substitutes the finger when a top peek disagrees with a floor finger', () => {
    expect(selectionEdgeBandBounds({
      ...port,
      bounds: { top: 110, bottom: 130 },
      pointerY: 680,
    })).toEqual({ top: 680, bottom: 680 })
  })

  it('keeps the line box when it shares the finger edge band', () => {
    expect(selectionEdgeBandBounds({
      ...port,
      bounds: { top: 640, bottom: 680 },
      pointerY: 660,
    })).toEqual({ top: 640, bottom: 680 })
  })

  it('keeps the line when the finger is mid-port and the line intersects', () => {
    expect(selectionEdgeBandBounds({
      ...port,
      bounds: { top: 300, bottom: 340 },
      pointerY: 400,
    })).toEqual({ top: 300, bottom: 340 })
  })
})

describe('selectionOverflowCanScroll', () => {
  it('reports room in each direction from scrollTop', () => {
    const el = document.createElement('div')
    Object.defineProperty(el, 'scrollHeight', { value: 800 })
    Object.defineProperty(el, 'clientHeight', { value: 200 })
    Object.defineProperty(el, 'scrollTop', { value: 0, writable: true })
    expect(selectionOverflowCanScroll(el, 10)).toBe(true)
    expect(selectionOverflowCanScroll(el, -10)).toBe(false)

    Object.defineProperty(el, 'scrollTop', { value: 600, writable: true })
    expect(selectionOverflowCanScroll(el, 10)).toBe(false)
    expect(selectionOverflowCanScroll(el, -10)).toBe(true)

    expect(selectionOverflowCanScroll(el, 0)).toBe(false)
  })
})

describe('selectionNestedScrollTarget', () => {
  it('prefers a nested overflow that contains the selection under the finger', () => {
    const outer = document.createElement('div')
    const nested = document.createElement('div')
    nested.style.overflowY = 'auto'
    Object.defineProperty(nested, 'scrollHeight', { value: 800 })
    Object.defineProperty(nested, 'clientHeight', { value: 200 })
    nested.getBoundingClientRect = () => new DOMRect(0, 100, 300, 200)
    const prose = document.createElement('p')
    prose.textContent = 'nested payload'
    nested.append(prose)
    outer.append(nested)
    document.body.append(outer)

    const selection = window.getSelection()
    if (selection === null) throw new Error('no Selection')
    const range = document.createRange()
    range.selectNodeContents(prose)
    selection.removeAllRanges()
    selection.addRange(range)

    expect(selectionNestedScrollTarget(outer, selection, { x: 40, y: 150 })).toBe(nested)
    expect(selectionNestedScrollTarget(outer, selection, { x: 40, y: 900 })).toBeNull()
    expect(selectionNestedScrollTarget(outer, selection, null)).toBeNull()

    selection.removeAllRanges()
    outer.remove()
  })
})

describe('pointerNearSelection', () => {
  it('is true on the highlight and false well away from it', () => {
    const host = document.createElement('p')
    host.textContent = 'selected'
    document.body.append(host)
    const selection = window.getSelection()
    if (selection === null) throw new Error('no Selection')
    const range = document.createRange()
    range.selectNodeContents(host)
    selection.removeAllRanges()
    selection.addRange(range)
    range.getClientRects = () =>
      [new DOMRect(40, 200, 120, 24)] as unknown as DOMRectList

    expect(pointerNearSelection(selection, 50, 210)).toBe(true)
    expect(pointerNearSelection(selection, 400, 600)).toBe(false)

    selection.removeAllRanges()
    host.remove()
  })
})

describe('selectionAnchorBounds', () => {
  it('picks the line nearest the pointer instead of the union span', () => {
    const host = document.createElement('p')
    host.textContent = 'one two three'
    document.body.append(host)
    const selection = window.getSelection()
    if (selection === null) throw new Error('no Selection')
    const range = document.createRange()
    range.selectNodeContents(host)
    selection.removeAllRanges()
    selection.addRange(range)
    range.getClientRects = () =>
      [
        new DOMRect(10, 100, 200, 20),
        new DOMRect(10, 400, 200, 20),
        new DOMRect(10, 700, 200, 20),
      ] as unknown as DOMRectList
    range.getBoundingClientRect = () => new DOMRect(10, 100, 200, 620)

    expect(selectionAnchorBounds(selection, { x: 40, y: 705 }))
      .toEqual({ top: 700, bottom: 720 })
    expect(selectionAnchorBounds(selection, { x: 40, y: 105 }))
      .toEqual({ top: 100, bottom: 120 })

    // Backward selection: engine may reverse rect order — union uses min/max.
    range.getClientRects = () =>
      [
        new DOMRect(10, 700, 200, 20),
        new DOMRect(10, 400, 200, 20),
        new DOMRect(10, 100, 200, 20),
      ] as unknown as DOMRectList
    expect(selectionAnchorBounds(selection, null)).toEqual({ top: 100, bottom: 720 })

    selection.removeAllRanges()
    host.remove()
  })
})
