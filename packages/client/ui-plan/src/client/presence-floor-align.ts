/**
 * Pin the composer-floor PresenceBall so every EmotionBall shape rests its
 * visible sole on `[data-composer-card]`'s top border.
 *
 * EmotionBall viewBox is taller than the body (bounce pad above). Body rings
 * also stop short of the viewBox bottom by different amounts (loaf ≈ 22%,
 * blob ≈ 4.5%, drop ≈ 0). A fixed CSS translate cannot cover them.
 *
 * Sole inset uses the resting rings.js table only — never live canvas / SVG
 * paint. Click bounce · spin · gaze lift the bitmap inside the stage; a live
 * alpha/getBBox scan then reports a larger empty band, and floor sync moves
 * the whole dock up so the ball looks 悬空 above the card. OffscreenCanvas
 * transfer already made getImageData unusable; the table is the one resting
 * truth for every path.
 */

/** EmotionBall tall viewBox height (ball.js / canvas-ball.js). */
export const EB_VIEW_H = 344

/** viewBox.y + viewBox.height for `-15 -100 259 344`. */
export const EB_VIEW_BOTTOM = 244

/** Horizontal anchor on the card (0 = left, 1 = right). */
export const FLOOR_X = 0.78

/**
 * Extra drop past the measured sole (px). Ring maxY is the geometric hull;
 * soft fill / AA / kit shadow sit above that — Host eye says +4 still floats,
 * so nudge a little further onto the card top border.
 */
export const FLOOR_DROP_EXTRA_PX = 7

/**
 * Air between the status plaque and the resting crown (px). The pointer
 * hangs ~5px below the body; Host eye wants a little lift past kissing.
 */
export const FLOOR_BUBBLE_CROWN_GAP_PX = 10

/**
 * EmotionBall bounce segments — keep in lockstep with
 * `apps/web/public/presence/emotion-ball/engine.js` `BOUNCE_SEGS`.
 * Floor plaque mirrors this as CSS lift (canvas body.y is not on the DOM).
 */
export const FLOOR_BUBBLE_BOUNCE_SEGS: ReadonlyArray<{ readonly h: number; readonly d: number }> = [
  { h: 58, d: 0.5 },
  { h: 32, d: 0.382 },
  { h: 16, d: 0.27 },
  { h: 7, d: 0.177 },
]

/** Total bounce duration (ms) — sum of {@link FLOOR_BUBBLE_BOUNCE_SEGS}.d. */
export const FLOOR_BUBBLE_BOUNCE_MS = Math.round(
  FLOOR_BUBBLE_BOUNCE_SEGS.reduce((sum, seg) => sum + seg.d, 0) * 1000,
)

/**
 * Empty fraction of the stage below the resting body ring, keyed by
 * `PRESENCE_SHAPES` id. Derived from `apps/web/public/presence/emotion-ball/rings.js`
 * max ring Y vs {@link EB_VIEW_BOTTOM} / {@link EB_VIEW_H}.
 */
export const PRESENCE_SOLE_EMPTY_FRAC: Readonly<Record<string, number>> = {
  loaf: 0.21866,
  pill: 0.21103,
  tri: 0.21103,
  bowtie: 0.16453,
  oval: 0.11138,
  star: 0.10838,
  cloud: 0.08489,
  bean: 0.08481,
  wedge: 0.07404,
  cup: 0.07151,
  'hex-soft': 0.06808,
  arrow: 0.06487,
  'cloud-puff': 0.06487,
  petal: 0.05823,
  flower5: 0.05608,
  cushion: 0.05491,
  cross: 0.05158,
  blob: 0.04523,
  gem: 0.04509,
  crescent: 0.04509,
  squircle: 0.04494,
  hex: 0.04494,
  shield: 0.04494,
  diamond: 0.04494,
  octagon: 0.04494,
  pentagon: 0.04494,
  bolt: 0.04494,
  gear: 0.04494,
  star4: 0.04494,
  star6: 0.04494,
  quatrefoil: 0.04494,
  heart: 0.04006,
  peanut: 0.0383,
  'heart-soft': 0.0383,
  'shield-tall': 0.03165,
  leaf: 0.02501,
  teardrop: 0.02501,
  egg: 0.00508,
  drop: 0,
  capsule: 0,
}

/**
 * Empty fraction of the stage *above* the resting body ring (bounce-pad +
 * per-shape crown). Same rings.js min ring Y vs viewBox top (`-100`) /
 * {@link EB_VIEW_H}. Floor speech bubble must subtract this or it floats far
 * above short bodies (pill / loaf / cup leave ~40% empty at the top).
 */
export const PRESENCE_CROWN_EMPTY_FRAC: Readonly<Record<string, number>> = {
  pill: 0.45679,
  cup: 0.45679,
  heart: 0.42607,
  bowtie: 0.41028,
  loaf: 0.40364,
  oval: 0.35714,
  pentagon: 0.35414,
  cloud: 0.3506,
  wedge: 0.3198,
  bean: 0.31727,
  'hex-soft': 0.31384,
  shield: 0.31063,
  'heart-soft': 0.30404,
  flower5: 0.30184,
  cushion: 0.30066,
  petal: 0.29734,
  cross: 0.29734,
  crescent: 0.29085,
  gem: 0.29084,
  blob: 0.29073,
  squircle: 0.2907,
  star: 0.2907,
  hex: 0.2907,
  tri: 0.2907,
  diamond: 0.2907,
  octagon: 0.2907,
  gear: 0.2907,
  star4: 0.2907,
  star6: 0.2907,
  'cloud-puff': 0.2907,
  quatrefoil: 0.2907,
  peanut: 0.28406,
  bolt: 0.27741,
  'shield-tall': 0.27741,
  leaf: 0.26412,
  arrow: 0.25748,
  egg: 0.25084,
  drop: 0.23091,
  capsule: 0.23091,
  teardrop: 0.15118,
}

/** Default when shape id is unknown — blob resting envelope. */
export const DEFAULT_SOLE_EMPTY_FRAC = PRESENCE_SOLE_EMPTY_FRAC.blob ?? 0.04523

/** Default crown empty — blob resting envelope (bounce pad ≈ 29%). */
export const DEFAULT_CROWN_EMPTY_FRAC = PRESENCE_CROWN_EMPTY_FRAC.blob ?? 0.29073

export function soleEmptyFracForShape(shape: string | null | undefined): number {
  if (shape == null || shape === '') return DEFAULT_SOLE_EMPTY_FRAC
  return PRESENCE_SOLE_EMPTY_FRAC[shape] ?? DEFAULT_SOLE_EMPTY_FRAC
}

export function crownEmptyFracForShape(shape: string | null | undefined): number {
  if (shape == null || shape === '') return DEFAULT_CROWN_EMPTY_FRAC
  return PRESENCE_CROWN_EMPTY_FRAC[shape] ?? DEFAULT_CROWN_EMPTY_FRAC
}

/**
 * CSS length for `--dsh-presence-crown-inset` (percent of stage height).
 * Bubble `bottom` subtracts this so the tip tracks every shape's crown.
 */
export function crownInsetCssForShape(shape: string | null | undefined): string {
  const pct = crownEmptyFracForShape(shape) * 100
  return `${pct.toFixed(3)}%`
}

/**
 * CSS length for `--dsh-presence-sole-inset` (percent of stage height).
 * Header-rail bubble sits *below* the ball — `top` subtracts this so the tip
 * tracks every shape's sole instead of floating under empty viewBox pad.
 */
export function soleInsetCssForShape(shape: string | null | undefined): string {
  const pct = soleEmptyFracForShape(shape) * 100
  return `${pct.toFixed(3)}%`
}

function readPresenceShape(stage: HTMLElement): string | null {
  const host = stage.closest('[data-presence-shape]') ?? stage
  const raw = host.getAttribute('data-presence-shape')
  return raw && raw.length > 0 ? raw : null
}

/**
 * Pixels of empty stage below the resting sole (0 = paint reaches stage bottom).
 * Resting shape table only — see file header (bounce must not re-pin the dock).
 */
export function measurePresenceSoleInset(stage: HTMLElement): number {
  const displayH = stage.getBoundingClientRect().height
  if (!(displayH > 0)) return 0
  return soleEmptyFracForShape(readPresenceShape(stage)) * displayH
}

export type FloorAlignResult = {
  left: number
  top: number
  soleInset: number
}

/**
 * Dock top/left in `anchor` local coords so the ball sole sits on `card`'s
 * top border at `xRatio` of the card width (default {@link FLOOR_X}).
 */
export function computeComposerFloorPlace(
  dock: HTMLElement,
  stage: HTMLElement,
  card: HTMLElement,
  anchor: HTMLElement,
  xRatio: number = FLOOR_X,
): FloorAlignResult {
  const cardRect = card.getBoundingClientRect()
  const anchorRect = anchor.getBoundingClientRect()
  const stageRect = stage.getBoundingClientRect()
  const dockRect = dock.getBoundingClientRect()
  const soleInset = measurePresenceSoleInset(stage)
  const stageH = stageRect.height > 0 ? stageRect.height : dockRect.height
  const dockW = dockRect.width > 0 ? dockRect.width : stageRect.width
  const ratio = Number.isFinite(xRatio)
    ? Math.min(0.92, Math.max(0.08, xRatio))
    : FLOOR_X
  // stage.bottom - soleInset + FLOOR_DROP_EXTRA_PX = card.top
  // → stage.top = card.top - stageH + soleInset + FLOOR_DROP_EXTRA_PX
  const top = cardRect.top - anchorRect.top - stageH + soleInset + FLOOR_DROP_EXTRA_PX
  const left = cardRect.left - anchorRect.left + cardRect.width * ratio - dockW / 2
  return { left, top, soleInset }
}

/** Apply floor placement; clear CSS transform so sole math is not skewed. */
export function applyComposerFloorPlace(
  dock: HTMLElement,
  place: FloorAlignResult,
): void {
  dock.style.left = `${Math.round(place.left)}px`
  dock.style.top = `${Math.round(place.top)}px`
  dock.style.right = 'auto'
  dock.style.bottom = 'auto'
  dock.style.transform = 'none'
  dock.dataset.floorPlaced = ''
  dock.style.setProperty('--dsh-presence-sole-inset', `${place.soleInset.toFixed(1)}px`)
}

export function clearComposerFloorPlace(dock: HTMLElement): void {
  dock.style.left = ''
  dock.style.top = ''
  dock.style.right = ''
  dock.style.bottom = ''
  dock.style.transform = ''
  delete dock.dataset.floorPlaced
  dock.style.removeProperty('--dsh-presence-sole-inset')
  // Pair with clearRailFixedPlace when leaving fixed header / mid-drag place.
  if (dock.dataset.railFixed !== undefined) {
    delete dock.dataset.railFixed
    dock.style.position = ''
  }
}

const CARD_SEL = '[data-composer-card]'
const COMPOSER_SEAT_SEL = '[data-composer-seat]'
const STAGE_SEL = '[data-overview-presence] button'

/** Resolve the input card from a PresenceDock seat node. */
export function resolveComposerCard(from: HTMLElement): HTMLElement | null {
  const composer = from.closest(COMPOSER_SEAT_SEL)
  const scope = composer ?? from.parentElement ?? from
  const card = scope.querySelector(CARD_SEL)
  return card instanceof HTMLElement ? card : null
}

export function queryFloorStage(dock: HTMLElement): HTMLElement | null {
  const hit = dock.querySelector(STAGE_SEL)
  return hit instanceof HTMLElement ? hit : null
}

/**
 * Place `dock` so the stage sole rests on the composer card. Returns false
 * when stage/card are not ready yet (caller should retry).
 */
export function syncComposerFloorPlace(
  dock: HTMLElement,
  anchor: HTMLElement,
  xRatio: number = FLOOR_X,
): boolean {
  const stage = queryFloorStage(dock)
  const card = resolveComposerCard(anchor)
  if (stage === null || card === null) return false
  const stageH = stage.getBoundingClientRect().height
  if (!(stageH > 0)) return false
  applyComposerFloorPlace(
    dock,
    computeComposerFloorPlace(dock, stage, card, anchor, xRatio),
  )
  return true
}
