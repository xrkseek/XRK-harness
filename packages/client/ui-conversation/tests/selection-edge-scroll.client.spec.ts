/**
 * @vitest-environment jsdom
 *
 * Selection edge-scroll: step curve, direction bias, finger-band substitution,
 * and nested overflow targeting. Idle / opposite-rim peeks must not whip the
 * transcript; exhausted nested boxes must report they cannot absorb a step.
 */
import { describe, expect, it } from 'vitest'
import {
  pointerNearSelection,
  selectionAnchorBounds,
  selectionEdgeBandBounds,
  selectionEdgeScrollDelta,
  selectionEdgeStep,
  selectionNestedScrollTarget,
  selectionOverflowCanScroll,
} from '../src/client/chat/use-selection-edge-scroll.ts'

describe('selectionEdgeStep', () => {
  it('is minimal at the inner edge and max at the rim', () => {
    expect(selectionEdgeStep(0, 40, 10)).toBe(3)
    expect(selectionEdgeStep(40, 40, 10)).toBe(10)
    expect(selectionEdgeStep(20, 40, 10)).toBe(3 + 7 * 0.25)
  })

  it('clamps depth outside the band', () => {
    expect(selectionEdgeStep(-8, 40, 10)).toBe(3)
    expect(selectionEdgeStep(80, 40, 14)).toBe(14)
  })
})

describe('selectionEdgeScrollDelta', () => {
  const fine = { portTop: 100, portBottom: 700, coarse: false as const }
  /** Fine top-band depth 20 → step 3 + 7*(0.5²) = 4.75 */
  const topBandLine = { top: 120, bottom: 140 }
  /** Fine bottom-band depth 20 → same magnitude */
  const bottomBandLine = { top: 640, bottom: 680 }

  it('scrolls up only when the pressed line enters the top band', () => {
    expect(selectionEdgeScrollDelta({ ...fine, bounds: topBandLine })).toBe(-4.75)
  })

  it('scrolls down only when the pressed line enters the bottom band', () => {
    expect(selectionEdgeScrollDelta({ ...fine, bounds: bottomBandLine })).toBe(4.75)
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
    })).toBe(-4.75)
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
    })).toBe(10)
  })

  it('finger on the ceiling scrolls up when the nearest line is still below the port', () => {
    expect(selectionEdgeScrollDelta({
      ...fine,
      bounds: { top: 1200, bottom: 1220 },
      pointerY: 100,
    })).toBe(-10)
  })

  it('finger on the floor scrolls down when the nearest line only peeks at the top rim', () => {
    // Half-band depth (680 → depth 20) → 4.75, not a ghost upward yank.
    expect(selectionEdgeScrollDelta({
      ...fine,
      bounds: { top: 110, bottom: 130 },
      pointerY: 680,
    })).toBe(4.75)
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

  it('coarse without finger motion stays idle even in the edge band', () => {
    // Handle drag parks the selection line in the floor band; no Δy → no scroll.
    expect(selectionEdgeScrollDelta({
      portTop: 100,
      portBottom: 700,
      coarse: true,
      bounds: bottomBandLine,
      dragDy: 0,
    })).toBe(0)
    expect(selectionEdgeScrollDelta({
      portTop: 100,
      portBottom: 700,
      coarse: true,
      bounds: { top: -4000, bottom: -3980 },
      pointerY: 700,
      dragDy: 0,
    })).toBe(0)
  })

  it('coarse scrolls only while the finger moves into that edge', () => {
    const coarse = { portTop: 100, portBottom: 700, coarse: true as const }
    // bottomBandLine depth vs coarse edge 56: 680 − (700 − 56) = 36
    const bottomDepth = 36 / 56
    const topDepth = 36 / 56 // topBandLine 120 → (100+56) − 120 = 36
    const expected = 3 + 11 * (bottomDepth ** 2)
    expect(selectionEdgeScrollDelta({
      ...coarse,
      bounds: bottomBandLine,
      dragDy: 6,
    })).toBeCloseTo(expected)
    expect(selectionEdgeScrollDelta({
      ...coarse,
      bounds: topBandLine,
      dragDy: -6,
    })).toBeCloseTo(-(3 + 11 * (topDepth ** 2)))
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
