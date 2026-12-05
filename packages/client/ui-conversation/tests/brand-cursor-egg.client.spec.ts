import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  armBrandCursorEgg,
  BRAND_CURSOR_EGG_MS,
  clearBrandCursorEgg,
  isBrandCursorEggArmed,
  themeBrandCursorTone,
} from '../src/client/skeleton/brand-cursor-egg.ts'

afterEach(() => {
  clearBrandCursorEgg()
  document.documentElement.style.colorScheme = ''
  vi.useRealTimers()
})

describe('themeBrandCursorTone', () => {
  it('uses dark petals on light UI and light petals on dark UI', () => {
    document.documentElement.style.colorScheme = 'light'
    expect(themeBrandCursorTone()).toBe('dark')
    document.documentElement.style.colorScheme = 'dark'
    expect(themeBrandCursorTone()).toBe('light')
  })
})

describe('armBrandCursorEgg', () => {
  it('injects a global cursor style and clears after 60s', () => {
    vi.useFakeTimers()
    document.documentElement.style.colorScheme = 'dark'
    armBrandCursorEgg()
    expect(isBrandCursorEggArmed()).toBe(true)
    const style = document.querySelector('style[data-xrk-brand-cursor-egg]')
    expect(style?.textContent).toContain('logo-cursor-light.png')
    expect(document.documentElement.dataset.xrkBrandCursor).toBe('light')

    vi.advanceTimersByTime(BRAND_CURSOR_EGG_MS - 1)
    expect(isBrandCursorEggArmed()).toBe(true)
    vi.advanceTimersByTime(1)
    expect(isBrandCursorEggArmed()).toBe(false)
    expect(document.querySelector('style[data-xrk-brand-cursor-egg]')).toBeNull()
  })

  it('resets the countdown on re-arm and flips tone when theme changes', () => {
    vi.useFakeTimers()
    document.documentElement.style.colorScheme = 'dark'
    armBrandCursorEgg()
    vi.advanceTimersByTime(30_000)
    armBrandCursorEgg()
    vi.advanceTimersByTime(30_000)
    expect(isBrandCursorEggArmed()).toBe(true)

    document.documentElement.style.colorScheme = 'light'
    // Re-arm paints from the live color-scheme (theme flip mid-egg).
    armBrandCursorEgg()
    expect(document.documentElement.dataset.xrkBrandCursor).toBe('dark')
    expect(document.querySelector('style[data-xrk-brand-cursor-egg]')?.textContent)
      .toContain('logo-cursor-dark.png')

    vi.advanceTimersByTime(BRAND_CURSOR_EGG_MS)
    expect(isBrandCursorEggArmed()).toBe(false)
  })
})
