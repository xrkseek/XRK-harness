import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  clampPresenceXRatio,
  DEFAULT_PRESENCE_RAIL_PREFS,
  pickPresenceRail,
  presenceRailHot,
  PRESENCE_RAIL_LEGACY_KEY,
  PRESENCE_RAIL_STORAGE_KEY,
  readPresenceRailPrefs,
  resolvePresenceRail,
  writePresenceRailPrefs,
  xRatioOnRail,
  type PresenceRailGeom,
} from '../src/client/presence-rail.ts'

const geom: PresenceRailGeom = {
  header: {
    lineY: 100,
    left: 0,
    width: 400,
  },
  composer: {
    lineY: 700,
    left: 40,
    width: 320,
  },
}

const composerOnly: PresenceRailGeom = {
  header: null,
  composer: {
    lineY: 700,
    left: 40,
    width: 320,
  },
}

function installMemoryLocalStorage(): void {
  const map = new Map<string, string>()
  const storage = {
    get length() { return map.size },
    clear: () => { map.clear() },
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, String(value)) },
    removeItem: (key: string) => { map.delete(key) },
    key: (index: number) => [...map.keys()][index] ?? null,
  }
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: storage,
  })
}

beforeEach(() => {
  installMemoryLocalStorage()
})

afterEach(() => {
  localStorage.removeItem(PRESENCE_RAIL_STORAGE_KEY)
  localStorage.removeItem(PRESENCE_RAIL_LEGACY_KEY)
})

describe('presence-rail', () => {
  it('picks the nearer seam', () => {
    expect(pickPresenceRail(120, geom)).toBe('header')
    expect(pickPresenceRail(680, geom)).toBe('composer')
    expect(pickPresenceRail(400, geom)).toBe('header')
  })

  it('only lights a rail inside the magnet band', () => {
    expect(presenceRailHot(100, geom)).toBe('header')
    expect(presenceRailHot(150, geom)).toBe('header')
    expect(presenceRailHot(200, geom)).toBeNull()
    expect(presenceRailHot(700, geom)).toBe('composer')
  })

  it('clamps horizontal ratio on each rail', () => {
    expect(clampPresenceXRatio(-1)).toBe(0.08)
    expect(clampPresenceXRatio(2)).toBe(0.92)
    expect(xRatioOnRail(200, 'header', geom)).toBeCloseTo(0.5, 2)
    expect(xRatioOnRail(40 + 320 * 0.78, 'composer', geom)).toBeCloseTo(0.78, 2)
  })

  it('builds composer-only geom when header is hidden (no phantom top rail)', async () => {
    const { measurePresenceRailGeom } = await import('../src/client/presence-rail.ts')
    const card = {
      getBoundingClientRect: () => ({
        top: 700,
        left: 40,
        width: 320,
        height: 80,
        bottom: 780,
        right: 360,
        x: 40,
        y: 700,
        toJSON: () => ({}),
      }),
    } as HTMLElement
    const measured = measurePresenceRailGeom(null, card)
    expect(measured).not.toBeNull()
    expect(measured!.header).toBeNull()
    expect(measured!.composer.lineY).toBe(700)
    expect(measured!.composer.width).toBe(320)
  })

  it('ignores zero-size header chrome (display:none blank hero)', async () => {
    const { measurePresenceRailGeom } = await import('../src/client/presence-rail.ts')
    const card = {
      getBoundingClientRect: () => ({
        top: 700,
        left: 40,
        width: 320,
        height: 80,
        bottom: 780,
        right: 360,
        x: 40,
        y: 700,
        toJSON: () => ({}),
      }),
    } as HTMLElement
    const hiddenHeader = {
      getBoundingClientRect: () => ({
        top: 0,
        left: 0,
        width: 0,
        height: 0,
        bottom: 0,
        right: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    } as HTMLElement
    const measured = measurePresenceRailGeom(hiddenHeader, card)
    expect(measured).not.toBeNull()
    expect(measured!.header).toBeNull()
  })

  it('forces composer when header chrome is absent', () => {
    expect(pickPresenceRail(50, composerOnly)).toBe('composer')
    expect(presenceRailHot(50, composerOnly)).toBeNull()
    expect(presenceRailHot(700, composerOnly)).toBe('composer')
    expect(resolvePresenceRail('header', composerOnly)).toBe('composer')
    expect(resolvePresenceRail('header', geom)).toBe('header')
    expect(xRatioOnRail(200, 'header', composerOnly)).toBeCloseTo(
      xRatioOnRail(200, 'composer', composerOnly),
      5,
    )
  })

  it('stores rail prefs per session and leaves others at default', () => {
    writePresenceRailPrefs('sess-a', { rail: 'header', xRatio: 0.4 })
    expect(readPresenceRailPrefs('sess-a')).toEqual({ rail: 'header', xRatio: 0.4 })
    expect(readPresenceRailPrefs('sess-b')).toEqual(DEFAULT_PRESENCE_RAIL_PREFS)
  })

  it('drops default prefs and clears the legacy global key', () => {
    localStorage.setItem(PRESENCE_RAIL_LEGACY_KEY, JSON.stringify({ rail: 'header', xRatio: 0.2 }))
    writePresenceRailPrefs('sess-a', { rail: 'header', xRatio: 0.55 })
    writePresenceRailPrefs('sess-a', { rail: 'composer', xRatio: DEFAULT_PRESENCE_RAIL_PREFS.xRatio })
    expect(readPresenceRailPrefs('sess-a')).toEqual(DEFAULT_PRESENCE_RAIL_PREFS)
    expect(localStorage.getItem(PRESENCE_RAIL_LEGACY_KEY)).toBeNull()
  })

  it('splits seam guides around the orb bounding box', async () => {
    const { splitGuideAroundOrb } = await import('../src/client/presence-rail.ts')
    const orb = { left: 200, top: 60, right: 280, bottom: 140 }
    const parts = splitGuideAroundOrb(100, 0, 400, orb, 14)
    expect(parts).toHaveLength(2)
    expect(parts[0]).toEqual({ left: 0, width: 186, top: 100 })
    expect(parts[1]).toEqual({ left: 294, width: 106, top: 100 })
    expect(splitGuideAroundOrb(20, 0, 400, orb)).toEqual([
      { left: 0, width: 400, top: 20 },
    ])
  })
})
