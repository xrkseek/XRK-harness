import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  armBrandCursorEgg,
  bindBrandMarkEgg,
  brandCursorEggSupported,
  BRAND_CURSOR_EGG_MS,
  clearBrandCursorEgg,
  isBrandCursorEggArmed,
  themeBrandCursorTone,
} from '../src/client/skeleton/brand-cursor-egg.ts'

function stubMatchMedia(matches: (query: string) => boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: matches(query),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }))
}

afterEach(() => {
  clearBrandCursorEgg()
  document.documentElement.style.colorScheme = ''
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('themeBrandCursorTone', () => {
  it('uses dark petals on light UI and light petals on dark UI', () => {
    document.documentElement.style.colorScheme = 'light'
    expect(themeBrandCursorTone()).toBe('dark')
    document.documentElement.style.colorScheme = 'dark'
    expect(themeBrandCursorTone()).toBe('light')
  })
})

describe('brandCursorEggSupported', () => {
  it('is false on coarse / no-hover pointers (phone WebView)', () => {
    stubMatchMedia(() => false)
    expect(brandCursorEggSupported()).toBe(false)
  })

  it('is true when hover + fine pointer', () => {
    stubMatchMedia((query) => query === '(hover: hover) and (pointer: fine)')
    expect(brandCursorEggSupported()).toBe(true)
  })
})

describe('armBrandCursorEgg', () => {
  it('no-ops on coarse pointers so phone WebView never injects cursor CSS', () => {
    stubMatchMedia(() => false)
    document.documentElement.style.colorScheme = 'dark'
    armBrandCursorEgg()
    expect(isBrandCursorEggArmed()).toBe(false)
    expect(document.querySelector('style[data-xrk-brand-cursor-egg]')).toBeNull()
  })

  it('injects a global cursor style and clears after 60s', () => {
    stubMatchMedia((query) => query === '(hover: hover) and (pointer: fine)')
    vi.useFakeTimers()
    document.documentElement.style.colorScheme = 'dark'
    armBrandCursorEgg()
    expect(isBrandCursorEggArmed()).toBe(true)
    const style = document.querySelector('style[data-xrk-brand-cursor-egg]')
    expect(style?.textContent).toContain('logo-cursor-light.svg')
    expect(style?.textContent).toContain('logo-cursor-light-2x.png')
    expect(document.documentElement.dataset.xrkBrandCursor).toBe('light')

    vi.advanceTimersByTime(BRAND_CURSOR_EGG_MS - 1)
    expect(isBrandCursorEggArmed()).toBe(true)
    vi.advanceTimersByTime(1)
    expect(isBrandCursorEggArmed()).toBe(false)
    expect(document.querySelector('style[data-xrk-brand-cursor-egg]')).toBeNull()
  })

  it('resets the countdown on re-arm and flips tone when theme changes', () => {
    stubMatchMedia((query) => query === '(hover: hover) and (pointer: fine)')
    vi.useFakeTimers()
    document.documentElement.style.colorScheme = 'dark'
    armBrandCursorEgg()
    vi.advanceTimersByTime(30_000)
    armBrandCursorEgg()
    vi.advanceTimersByTime(30_000)
    expect(isBrandCursorEggArmed()).toBe(true)

    document.documentElement.style.colorScheme = 'light'
    armBrandCursorEgg()
    expect(document.documentElement.dataset.xrkBrandCursor).toBe('dark')
    expect(document.querySelector('style[data-xrk-brand-cursor-egg]')?.textContent)
      .toContain('logo-cursor.svg')

    vi.advanceTimersByTime(BRAND_CURSOR_EGG_MS)
    expect(isBrandCursorEggArmed()).toBe(false)
  })
})

describe('bindBrandMarkEgg', () => {
  it('arms cursor on pointerenter for fine pointers and cleans up', () => {
    stubMatchMedia((query) => query === '(hover: hover) and (pointer: fine)')
    document.documentElement.style.colorScheme = 'dark'
    const el = document.createElement('button')
    document.body.appendChild(el)
    const unbind = bindBrandMarkEgg(el, 'spin-once')
    el.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }))
    expect(isBrandCursorEggArmed()).toBe(true)
    expect(el.classList.contains('spin-once')).toBe(true)
    unbind()
    clearBrandCursorEgg()
    el.remove()
  })

  it('spins on non-mouse pointerup without arming coarse paths', () => {
    stubMatchMedia(() => false)
    const el = document.createElement('button')
    document.body.appendChild(el)
    const unbind = bindBrandMarkEgg(el, 'spin-once')
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }))
    expect(isBrandCursorEggArmed()).toBe(false)
    expect(el.classList.contains('spin-once')).toBe(true)
    unbind()
    el.remove()
  })
})
