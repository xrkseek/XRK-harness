/**
 * Hero BrandMark easter egg: hover arms a **global** petal cursor for 60s.
 * Re-hover resets the timer. Tone follows the active theme (light UI → dark
 * petals, dark UI → light petals) so a theme flip mid-egg stays visible.
 * Cursor assets are transparent petals only — no plate / background.
 *
 * Phone / coarse-pointer: never arm. Custom `cursor: url(...)` on `html *`
 * forces a full-tree style recalc in Android WebView and flashes a blue
 * tap-highlight / blank frame — the cursor is invisible on touch anyway.
 */

export type BrandCursorTone = 'light' | 'dark'

/** How long the global petal cursor stays armed after the latest trigger. */
export const BRAND_CURSOR_EGG_MS = 60_000

/**
 * Hotspot center in CSS px. Same Plan A geometry + CSS size as hero BrandMark
 * (`size={26}`). Prefer SVG (vector, like the title) so HiDPI does not mush
 * a tiny PNG; PNG image-set is fallback only. Cache-bust old raster-first.
 */
const CURSOR_PX = 26
const CURSOR_HOTSPOT = Math.floor(CURSOR_PX / 2)
const CURSOR_REV = 'plana5'

let eggTimer: number | undefined
let eggStyle: HTMLStyleElement | undefined
let themeObserver: MutationObserver | undefined
let schemeMedia: MediaQueryList | undefined

/**
 * True only when a real hover cursor exists (desktop / trackpad).
 * Touch / stylus-primary phones must not inject global cursor CSS.
 */
export function brandCursorEggSupported(): boolean {
  if (typeof window.matchMedia !== 'function') return true
  return window.matchMedia('(hover: hover) and (pointer: fine)').matches
}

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
  const v = CURSOR_REV
  // SVG first (= BrandMark vector). PNG image-set keeps HiDPI fallback sharp.
  const urls = tone === 'light'
    ? `url('/logo-cursor-light.svg?v=${v}') ${hot} ${hot}, -webkit-image-set(url('/logo-cursor-light.png?v=${v}') 1x, url('/logo-cursor-light-2x.png?v=${v}') 2x) ${hot} ${hot}, image-set(url('/logo-cursor-light.png?v=${v}') 1x, url('/logo-cursor-light-2x.png?v=${v}') 2x) ${hot} ${hot}, pointer`
    : `url('/logo-cursor.svg?v=${v}') ${hot} ${hot}, -webkit-image-set(url('/logo-cursor-dark.png?v=${v}') 1x, url('/logo-cursor-dark-2x.png?v=${v}') 2x) ${hot} ${hot}, image-set(url('/logo-cursor-dark.png?v=${v}') 1x, url('/logo-cursor-dark-2x.png?v=${v}') 2x) ${hot} ${hot}, pointer`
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
 * No-op on coarse / no-hover pointers (phone WebView).
 */
export function armBrandCursorEgg(): void {
  if (!brandCursorEggSupported()) return
  applyEggCursor()
  watchThemeWhileArmed()
  if (eggTimer !== undefined) window.clearTimeout(eggTimer)
  eggTimer = window.setTimeout(() => { clearBrandCursorEgg() }, BRAND_CURSOR_EGG_MS)
}

/** Test/debug: whether the egg style tag is currently injected. */
export function isBrandCursorEggArmed(): boolean {
  return eggStyle !== undefined && eggStyle.isConnected
}

/**
 * Bind brand hitbox: hover/tap spins once; fine pointers also arm the petal cursor.
 * Pass the CSS-module spin class from the hero shell (keeps this module CSS-free).
 */
export function bindBrandMarkEgg(
  el: HTMLElement,
  spinClassName: string,
): () => void {
  const spin = (): void => {
    el.classList.remove(spinClassName)
    void el.offsetWidth
    el.classList.add(spinClassName)
  }
  const onEnter = (): void => {
    armBrandCursorEgg()
    spin()
  }
  const onPointerUp = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse') return
    spin()
  }
  const onAnimEnd = (): void => {
    el.classList.remove(spinClassName)
  }
  el.addEventListener('pointerenter', onEnter)
  el.addEventListener('pointerup', onPointerUp)
  el.addEventListener('animationend', onAnimEnd)
  return () => {
    el.removeEventListener('pointerenter', onEnter)
    el.removeEventListener('pointerup', onPointerUp)
    el.removeEventListener('animationend', onAnimEnd)
  }
}
