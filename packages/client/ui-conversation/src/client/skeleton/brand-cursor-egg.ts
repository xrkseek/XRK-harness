/**
 * Hero BrandMark easter egg: hover arms a **global** petal cursor for 60s.
 * Re-hover resets the timer. Tone follows the active theme (light UI → dark
 * petals, dark UI → light petals) so a theme flip mid-egg stays visible.
 * Cursor assets are transparent petals only — no plate / background.
 */

export type BrandCursorTone = 'light' | 'dark'

/** How long the global petal cursor stays armed after the latest trigger. */
export const BRAND_CURSOR_EGG_MS = 60_000

/** Hotspot for the 32×32 cursor PNGs (center). */
const CURSOR_HOTSPOT = 16

let eggTimer: number | undefined
let eggStyle: HTMLStyleElement | undefined
let themeObserver: MutationObserver | undefined
let schemeMedia: MediaQueryList | undefined

/**
 * Resolve petal tone from the Host theme paint (`color-scheme`) so light mode
 * never keeps a light cursor (white petals on white chrome).
 */
export function themeBrandCursorTone(): BrandCursorTone {
  const scheme = document.documentElement.style.colorScheme
  if (scheme === 'dark') return 'light'
  if (scheme === 'light') return 'dark'
  if (typeof window.matchMedia !== 'function') return 'dark'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'light' : 'dark'
}

function cursorCssFor(tone: BrandCursorTone): string {
  const hot = CURSOR_HOTSPOT
  const urls = tone === 'light'
    ? `url('/logo-cursor-light.png') ${hot} ${hot}, url('/logo-cursor-light.svg') ${hot} ${hot}, pointer`
    : `url('/logo-cursor-dark.png') ${hot} ${hot}, url('/logo-cursor.svg') ${hot} ${hot}, pointer`
  // Global replace while armed — egg is decorative and time-boxed.
  return `html, html * { cursor: ${urls} !important; }`
}

function ensureEggStyle(): HTMLStyleElement {
  if (eggStyle !== undefined && eggStyle.isConnected) return eggStyle
  const style = document.createElement('style')
  style.setAttribute('data-xrk-brand-cursor-egg', '')
  document.head.appendChild(style)
  eggStyle = style
  return style
}

function applyEggCursor(): void {
  const tone = themeBrandCursorTone()
  ensureEggStyle().textContent = cursorCssFor(tone)
  document.documentElement.dataset.xrkBrandCursor = tone
}

function onThemeMaybeChanged(): void {
  if (eggTimer === undefined) return
  applyEggCursor()
}

function watchThemeWhileArmed(): void {
  if (themeObserver === undefined) {
    themeObserver = new MutationObserver(onThemeMaybeChanged)
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style', 'class'],
    })
  }
  if (schemeMedia === undefined && typeof window.matchMedia === 'function') {
    schemeMedia = window.matchMedia('(prefers-color-scheme: dark)')
    schemeMedia.addEventListener('change', onThemeMaybeChanged)
  }
}

/**
 * Drop the global petal cursor and theme watchers (timer fired or explicit clear).
 */
export function clearBrandCursorEgg(): void {
  if (eggTimer !== undefined) {
    window.clearTimeout(eggTimer)
    eggTimer = undefined
  }
  eggStyle?.remove()
  eggStyle = undefined
  delete document.documentElement.dataset.xrkBrandCursor
  themeObserver?.disconnect()
  themeObserver = undefined
  if (schemeMedia !== undefined) {
    schemeMedia.removeEventListener('change', onThemeMaybeChanged)
    schemeMedia = undefined
  }
}

/**
 * Arm (or re-arm) the global petal cursor for {@link BRAND_CURSOR_EGG_MS}.
 * Safe to call on every brand hover — each call resets the countdown.
 */
export function armBrandCursorEgg(): void {
  applyEggCursor()
  watchThemeWhileArmed()
  if (eggTimer !== undefined) window.clearTimeout(eggTimer)
  eggTimer = window.setTimeout(() => { clearBrandCursorEgg() }, BRAND_CURSOR_EGG_MS)
}

/** Test/debug: whether the egg style tag is currently injected. */
export function isBrandCursorEggArmed(): boolean {
  return eggStyle !== undefined && eggStyle.isConnected
}
