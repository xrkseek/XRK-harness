/** @vitest-environment jsdom */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CROWN_EMPTY_FRAC,
  DEFAULT_SOLE_EMPTY_FRAC,
  EB_VIEW_H,
  FLOOR_BUBBLE_BOUNCE_MS,
  FLOOR_BUBBLE_BOUNCE_SEGS,
  FLOOR_DROP_EXTRA_PX,
  FLOOR_X,
  PRESENCE_CROWN_EMPTY_FRAC,
  PRESENCE_SOLE_EMPTY_FRAC,
  computeComposerFloorPlace,
  crownEmptyFracForShape,
  crownInsetCssForShape,
  soleEmptyFracForShape,
  soleInsetCssForShape,
} from '../src/client/presence-floor-align.ts'

describe('soleEmptyFracForShape', () => {
  it('uses blob as the unknown / empty default', () => {
    expect(soleEmptyFracForShape(undefined)).toBe(DEFAULT_SOLE_EMPTY_FRAC)
    expect(soleEmptyFracForShape('')).toBe(DEFAULT_SOLE_EMPTY_FRAC)
    expect(soleEmptyFracForShape('not-a-shape')).toBe(DEFAULT_SOLE_EMPTY_FRAC)
    expect(soleEmptyFracForShape('blob')).toBe(PRESENCE_SOLE_EMPTY_FRAC.blob)
  })

  it('keeps loaf / drop at opposite ends of the empty range', () => {
    expect(soleEmptyFracForShape('loaf')).toBeGreaterThan(0.2)
    expect(soleEmptyFracForShape('drop')).toBe(0)
    expect(soleEmptyFracForShape('capsule')).toBe(0)
  })

  it('covers every rings.js body id with a finite fraction', () => {
    for (const [id, frac] of Object.entries(PRESENCE_SOLE_EMPTY_FRAC)) {
      expect(frac, id).toBeGreaterThanOrEqual(0)
      expect(frac, id).toBeLessThan(0.5)
      expect(soleEmptyFracForShape(id)).toBe(frac)
    }
  })
})

describe('crownEmptyFracForShape', () => {
  it('uses blob as the unknown / empty default', () => {
    expect(crownEmptyFracForShape(undefined)).toBe(DEFAULT_CROWN_EMPTY_FRAC)
    expect(crownEmptyFracForShape('')).toBe(DEFAULT_CROWN_EMPTY_FRAC)
    expect(crownEmptyFracForShape('not-a-shape')).toBe(DEFAULT_CROWN_EMPTY_FRAC)
    expect(crownEmptyFracForShape('blob')).toBe(PRESENCE_CROWN_EMPTY_FRAC.blob)
  })

  it('keeps short bodies (pill) above tall ones (teardrop)', () => {
    expect(crownEmptyFracForShape('pill')).toBeGreaterThan(0.4)
    expect(crownEmptyFracForShape('teardrop')).toBeLessThan(0.2)
    expect(crownEmptyFracForShape('pill')).toBeGreaterThan(
      crownEmptyFracForShape('blob'),
    )
  })

  it('covers every rings.js body id and matches sole key set', () => {
    const soleKeys = Object.keys(PRESENCE_SOLE_EMPTY_FRAC).sort()
    const crownKeys = Object.keys(PRESENCE_CROWN_EMPTY_FRAC).sort()
    expect(crownKeys).toEqual(soleKeys)
    for (const [id, frac] of Object.entries(PRESENCE_CROWN_EMPTY_FRAC)) {
      expect(frac, id).toBeGreaterThan(0)
      expect(frac, id).toBeLessThan(0.5)
      expect(crownEmptyFracForShape(id)).toBe(frac)
    }
  })

  it('emits a percent CSS inset for bubble bottom math', () => {
    expect(crownInsetCssForShape('blob')).toBe('29.073%')
    expect(crownInsetCssForShape('pill')).toBe('45.679%')
  })

  it('soleInsetCssForShape mirrors sole empty % for header-rail below plaque', () => {
    expect(soleInsetCssForShape('blob')).toBe('4.523%')
    expect(soleInsetCssForShape('loaf')).toBe('21.866%')
    expect(soleInsetCssForShape('drop')).toBe('0.000%')
  })
})

describe('floor bubble bounce mirror', () => {
  it('locks to EmotionBall engine.js BOUNCE_SEGS total', () => {
    expect(FLOOR_BUBBLE_BOUNCE_SEGS.map((s) => s.h)).toEqual([58, 32, 16, 7])
    expect(FLOOR_BUBBLE_BOUNCE_MS).toBe(1329)
  })
})

describe('computeComposerFloorPlace', () => {
  function stubRect(
    el: HTMLElement,
    rect: { left: number; top: number; width: number; height: number },
  ): void {
    el.getBoundingClientRect = () => ({
      x: rect.left,
      y: rect.top,
      left: rect.left,
      top: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      width: rect.width,
      height: rect.height,
      toJSON: () => ({}),
    })
  }

  it('puts loaf soles on the card with a larger inset than blob', () => {
    const anchor = document.createElement('div')
    const dock = document.createElement('div')
    const stage = document.createElement('button')
    const card = document.createElement('div')
    stage.setAttribute('data-presence-shape', 'loaf')
    // Stage is the measure root; shape attr lives on host — set on stage too.
    stubRect(anchor, { left: 100, top: 400, width: 400, height: 0 })
    stubRect(card, { left: 120, top: 460, width: 360, height: 80 })
    stubRect(stage, { left: 0, top: 0, width: 72, height: 72 })
    stubRect(dock, { left: 0, top: 0, width: 72, height: 72 })

    const loaf = computeComposerFloorPlace(dock, stage, card, anchor)
    expect(loaf.soleInset).toBeCloseTo(0.21866 * 72, 2)
    // stage.top = card.top - stageH + soleInset (in viewport)
    // dock.top local = that - anchor.top
    expect(loaf.top).toBeCloseTo(460 - 400 - 72 + loaf.soleInset + FLOOR_DROP_EXTRA_PX, 2)
    expect(loaf.left).toBeCloseTo(120 - 100 + 360 * FLOOR_X - 72 / 2, 2)

    stage.setAttribute('data-presence-shape', 'blob')
    const blob = computeComposerFloorPlace(dock, stage, card, anchor)
    expect(blob.soleInset).toBeCloseTo(PRESENCE_SOLE_EMPTY_FRAC.blob! * 72, 2)
    expect(blob.soleInset).toBeLessThan(loaf.soleInset)
    // Smaller inset → dock sits lower (closer to burying into the card).
    expect(blob.top).toBeLessThan(loaf.top)
  })

  it('keeps viewBox constants aligned with EmotionBall', () => {
    expect(EB_VIEW_H).toBe(344)
  })
})
