/**
 * Overview presence ball — EmotionBall under Status utilities (all tabs).
 * Lifecycle is client-owned (ambient + activity rotation); AI `presence_set`
 * is a timed accent, not permanent control. Click pulses a short local mood.
 * Session delivery / fleet edges drive bounce · spin · burst so the ball
 * reacts like a companion, not a static LED.
 */
import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react'
import {
  bindSeatChannelBossLabel,
  bindSpeechSeatTitles,
  notifySpeechSeatTitlesChanged,
} from '@xrkseek/client-runtime/client'
import {
  DEFAULT_PRESENCE_COLOR,
  DEFAULT_PRESENCE_ENABLED,
  DEFAULT_PRESENCE_MOOD_AT,
  DEFAULT_PRESENCE_MOOD_ID,
  DEFAULT_PRESENCE_SHAPE,
  DEFAULT_PRESENCE_SIZE,
  DEFAULT_PRESENCE_STATUS_LINE,
  DEFAULT_PRESENCE_TITLE_SCHEME,
  DEFAULT_STATUS_PRESETS,
  isPresenceColor,
  isPresenceShape,
  PRESENCE_GLASSES_KITS,
  PRESENCE_HAT_KITS,
  PRESENCE_HELD_KITS,
  resolveEnginePick,
  resolvePresencePaint,
  resolveSlotOverlayImage,
  resolveStatusPresetsForLocale,
  seatTitlesForScheme,
  splitLegacyKit,
  type PresenceColor,
  type PresencePaint,
  type PresenceSeatTitles,
  type PresenceShape,
  type PresenceSticker,
  type PresenceTitleSchemeId,
} from '../presence-settings.ts'
import { loadEmotionBallSdk } from '@xrkseek/client-ui-primitives'
import {
  PRESENCE_FLOOR_BUBBLE_MS,
  PRESENCE_FLOOR_BUBBLE_STICKY_MS,
  PRESENCE_TOOL_TTL_MS,
  composerFloorBubbleFingerprint,
  composerFloorBubbleText,
  composerFloorBubbleTone,
  composerFloorBubbleVisible,
  derivePresenceEmotion,
  playPresenceAccent,
  presenceDisplay,
  reconcileFloorBubbleArm,
  resolvePresenceTipLine,
  sessionBallPersona,
  type FloorBubbleArmState,
  type PresenceAutoTip,
  type PresenceEmotion,
  type SessionBallPersona,
} from './presence-emotion.ts'
import {
  presenceGazeFromPointer,
  presenceGazeReachPx,
} from './presence-gaze.ts'
import type { PresenceLookSnapshot } from './presence-look.ts'
import type { PresenceSettingsRuntime } from './presence-settings-runtime.ts'
import {
  FLOOR_BUBBLE_CROWN_GAP_PX,
  crownInsetCssForShape,
  soleInsetCssForShape,
} from './presence-floor-align.ts'
import {
  bindBounceToFloorBubbleLift,
  createFloorBubbleLiftHandle,
} from './presence-floor-bubble-lift.ts'
import { resolvePresenceStageSize } from './presence-stage-size.ts'
import css from './PresenceBall.module.css'

export {
  PRESENCE_FLOOR_BUBBLE_MS,
  PRESENCE_FLOOR_BUBBLE_STICKY_MS,
  PRESENCE_TOOL_TTL_MS,
  composerFloorBubbleFingerprint,
  composerFloorBubbleText,
  composerFloorBubbleTone,
  composerFloorBubbleVisible,
  derivePresenceEmotion,
  playPresenceAccent,
  presenceDisplay,
  reconcileFloorBubbleArm,
  resolvePresenceTipLine,
  sessionBallPersona,
}
export type { FloorBubbleArmState, PresenceAutoTip, PresenceEmotion, SessionBallPersona }

/** Set by ui-plan apply when Host settingsScope is available. */
let presenceSettingsRuntime: PresenceSettingsRuntime | undefined
/** Active product UI locale — kept in sync from ui-plan apply. */
let presenceUiLocale: 'zh' | 'en' | 'ja' = 'zh'
let seatTitlesCache: SeatTitlesSnapshot | undefined

/** Drop presence look caches and wake speech-chip subscribers. */
function invalidatePresenceCaches(): void {
  presenceLookCache = undefined
  bossMoodCache = undefined
  seatTitlesCache = undefined
  notifySpeechSeatTitlesChanged()
}

/** One subscribe per bound runtime — avoid stacking listeners on re-bind. */
let presenceTitlesUnsub: (() => void) | undefined

/** Wire the Host-backed presence prefs into PresenceBall. */
export function bindPresenceSettingsRuntime(runtime: PresenceSettingsRuntime): void {
  presenceSettingsRuntime = runtime
  // A new runtime owns its own state — drop the merged snapshot so the next
  // read re-seeds from it instead of serving the previous runtime's look.
  presenceTitlesUnsub?.()
  invalidatePresenceCaches()
  // Subagent send echoes stitch `[老板（nick）]` before Host admit returns.
  bindSeatChannelBossLabel(() => {
    const titles = runtime.getSeatTitles(presenceUiLocale)
    const nick = runtime.getBossNickname().trim()
    return nick ? `${titles.boss}（${nick}）` : titles.boss
  })
  // Speech-bubble identity chips follow the same customizable seat titles.
  bindSpeechSeatTitles(() => runtime.getSeatTitles(presenceUiLocale))
  // Title scheme / custom words / mood — wake MessageItem chips without remount.
  presenceTitlesUnsub = runtime.subscribe(() => {
    invalidatePresenceCaches()
  })
}

/** Live write face for Overview Boss status sheet (same Host scope as Settings). */
export function getPresenceSettingsRuntime(): PresenceSettingsRuntime | undefined {
  return presenceSettingsRuntime
}

/** Keep Boss tip chips aligned with the active product UI language. */
export function bindPresenceUiLocale(locale: string): void {
  const next = locale === 'en' || locale === 'ja' ? locale : 'zh'
  if (presenceUiLocale === next) return
  presenceUiLocale = next
  invalidatePresenceCaches()
}

/** Active UI language for locale-aware seat-title presets. */
export function getPresenceUiLocale(): 'zh' | 'en' | 'ja' {
  return presenceUiLocale
}

function noop(): void {}

/**
 * The whole Settings presence surface in one snapshot. The ball used to run
 * nine separate `useSyncExternalStore` reads over the same runtime; each one
 * carried an inline `subscribe` (new identity per render), so React tore down
 * and re-added every subscription on every paint.
 */
interface PresenceLook {
  readonly enabled: boolean
  readonly shape: PresenceShape
  readonly color: PresenceColor
  readonly bodyColor: string
  readonly eyeColor: string
  readonly size: number
  readonly engineHat: string
  readonly engineGlasses: string
  readonly engineHeld: string
  readonly overlayHat: string
  readonly overlayGlasses: string
  readonly overlayHeld: string
}

const DEFAULT_PRESENCE_LOOK: PresenceLook = {
  enabled: DEFAULT_PRESENCE_ENABLED,
  shape: DEFAULT_PRESENCE_SHAPE,
  color: DEFAULT_PRESENCE_COLOR,
  bodyColor: '',
  eyeColor: '',
  size: DEFAULT_PRESENCE_SIZE,
  engineHat: 'none',
  engineGlasses: 'none',
  engineHeld: 'none',
  overlayHat: '',
  overlayGlasses: '',
  overlayHeld: '',
}

function readPresenceLook(): PresenceLook {
  const runtime = presenceSettingsRuntime
  if (runtime === undefined) return DEFAULT_PRESENCE_LOOK
  return {
    enabled: runtime.getEnabled(),
    shape: runtime.getShape(),
    color: runtime.getColor(),
    bodyColor: runtime.getBodyColor(),
    eyeColor: runtime.getEyeColor(),
    size: runtime.getSize(),
    engineHat: runtime.getEngineHat(),
    engineGlasses: runtime.getEngineGlasses(),
    engineHeld: runtime.getEngineHeld(),
    overlayHat: runtime.getOverlayHat(),
    overlayGlasses: runtime.getOverlayGlasses(),
    overlayHeld: runtime.getOverlayHeld(),
  }
}

function samePresenceLook(a: PresenceLook, b: PresenceLook): boolean {
  return a.enabled === b.enabled
    && a.shape === b.shape
    && a.color === b.color
    && a.bodyColor === b.bodyColor
    && a.eyeColor === b.eyeColor
    && a.size === b.size
    && a.engineHat === b.engineHat
    && a.engineGlasses === b.engineGlasses
    && a.engineHeld === b.engineHeld
    && a.overlayHat === b.overlayHat
    && a.overlayGlasses === b.overlayGlasses
    && a.overlayHeld === b.overlayHeld
}

/** Fingerprint hold — `useSyncExternalStore` requires a reference-stable snapshot. */
let presenceLookCache: PresenceLook | undefined

function presenceLookSnapshot(): PresenceLook {
  const next = readPresenceLook()
  const cached = presenceLookCache
  if (cached !== undefined && samePresenceLook(cached, next)) return cached
  presenceLookCache = next
  return next
}

function presenceLookServerSnapshot(): PresenceLook {
  return DEFAULT_PRESENCE_LOOK
}

function presenceEnabledSnapshot(): boolean {
  return presenceLookSnapshot().enabled
}

function presenceEnabledServerSnapshot(): boolean {
  return DEFAULT_PRESENCE_ENABLED
}

/**
 * Module-level subscribe: stable identity across renders (React only keeps the
 * subscription alive when this does not change), while still reading the live
 * runtime — `bindPresenceSettingsRuntime` may land after first paint.
 */
function subscribePresenceSettings(onStoreChange: () => void): () => void {
  const runtime = presenceSettingsRuntime
  if (runtime === undefined) return noop
  return runtime.subscribe(onStoreChange)
}

const DARK_ATTRIBUTE = 'data-ds-dark-theme'
const darkListeners = new Set<() => void>()
let darkObserver: MutationObserver | undefined

/**
 * One shared `body[data-ds-dark-theme]` observer for every ball on the page.
 * The old inline subscribe built a fresh MutationObserver per render and
 * re-`observe()`d document.body each time.
 */
function subscribeChromeDark(onStoreChange: () => void): () => void {
  if (typeof document === 'undefined') return noop
  darkListeners.add(onStoreChange)
  if (darkObserver === undefined) {
    darkObserver = new MutationObserver(() => {
      for (const listener of darkListeners) listener()
    })
    darkObserver.observe(document.body, { attributes: true, attributeFilter: [DARK_ATTRIBUTE] })
  }
  return () => {
    darkListeners.delete(onStoreChange)
    if (darkListeners.size === 0) {
      darkObserver?.disconnect()
      darkObserver = undefined
    }
  }
}

function chromeDarkSnapshot(): boolean {
  return typeof document !== 'undefined' && document.body.hasAttribute(DARK_ATTRIBUTE)
}

function chromeDarkServerSnapshot(): boolean {
  return false
}

/** One Settings subscription for the whole look. */
function usePresenceLook(): PresenceLook {
  return useSyncExternalStore(subscribePresenceSettings, presenceLookSnapshot, presenceLookServerSnapshot)
}

/** Master switch (Plugins → Presence); false hides composer-floor dock + Overview rail. */
export function usePresenceEnabled(): boolean {
  return useSyncExternalStore(subscribePresenceSettings, presenceEnabledSnapshot, presenceEnabledServerSnapshot)
}

const EMPTY_STICKERS: readonly PresenceSticker[] = []

function presenceStickerSnapshot(): readonly PresenceSticker[] {
  return presenceSettingsRuntime?.getStickers() ?? EMPTY_STICKERS
}

function presenceStickerServerSnapshot(): readonly PresenceSticker[] {
  return EMPTY_STICKERS
}

/**
 * Sticker library shared with Settings `ui-presence`.
 *
 * A 干员 look stores the raw `sticker:<id>` pick; the Host resolves it to an
 * image URL before serving the snapshot. The live (hot-update) path only carries
 * the raw pick, so without this table a freshly picked custom glasses sticker
 * stayed invisible until a full page reload — the ball simply had no image.
 */
function usePresenceStickers(): readonly PresenceSticker[] {
  return useSyncExternalStore(
    subscribePresenceSettings,
    presenceStickerSnapshot,
    presenceStickerServerSnapshot,
  )
}

export interface BossMoodSnapshot {
  readonly moodId: string
  readonly statusLine: string
  readonly bossNickname: string
  readonly moodAt: number
  readonly statusPresets: readonly string[]
}

const DEFAULT_BOSS_MOOD: BossMoodSnapshot = {
  moodId: DEFAULT_PRESENCE_MOOD_ID,
  statusLine: DEFAULT_PRESENCE_STATUS_LINE,
  bossNickname: '',
  moodAt: DEFAULT_PRESENCE_MOOD_AT,
  statusPresets: DEFAULT_STATUS_PRESETS,
}

let bossMoodCache: BossMoodSnapshot | undefined

function readBossMood(): BossMoodSnapshot {
  const runtime = presenceSettingsRuntime
  if (runtime === undefined) return DEFAULT_BOSS_MOOD
  return {
    moodId: runtime.getMoodId(),
    statusLine: runtime.getStatusLine(),
    bossNickname: runtime.getBossNickname(),
    moodAt: runtime.getMoodAt(),
    statusPresets: resolveStatusPresetsForLocale(
      runtime.getStatusPresets(),
      presenceUiLocale,
    ),
  }
}

function sameBossMood(a: BossMoodSnapshot, b: BossMoodSnapshot): boolean {
  return a.moodId === b.moodId
    && a.statusLine === b.statusLine
    && a.bossNickname === b.bossNickname
    && a.moodAt === b.moodAt
    && a.statusPresets.length === b.statusPresets.length
    && a.statusPresets.every((tip, i) => tip === b.statusPresets[i])
}

function bossMoodSnapshot(): BossMoodSnapshot {
  const next = readBossMood()
  const cached = bossMoodCache
  if (cached !== undefined && sameBossMood(cached, next)) return cached
  bossMoodCache = next
  return next
}

function bossMoodServerSnapshot(): BossMoodSnapshot {
  return DEFAULT_BOSS_MOOD
}

/** Operator work mood for the Overview Boss seat (live Settings `ui-presence`). */
export function useBossMood(): BossMoodSnapshot {
  return useSyncExternalStore(subscribePresenceSettings, bossMoodSnapshot, bossMoodServerSnapshot)
}

export type SeatTitlesSnapshot = PresenceSeatTitles & {
  readonly scheme: PresenceTitleSchemeId
}

const DEFAULT_SEAT_TITLES: SeatTitlesSnapshot = {
  scheme: DEFAULT_PRESENCE_TITLE_SCHEME,
  ...seatTitlesForScheme(DEFAULT_PRESENCE_TITLE_SCHEME, 'zh'),
}

function readSeatTitlesSnapshot(): SeatTitlesSnapshot {
  const runtime = presenceSettingsRuntime
  if (runtime === undefined) {
    return {
      scheme: DEFAULT_PRESENCE_TITLE_SCHEME,
      ...seatTitlesForScheme(DEFAULT_PRESENCE_TITLE_SCHEME, presenceUiLocale),
    }
  }
  const scheme = runtime.getTitleScheme()
  const titles = runtime.getSeatTitles(presenceUiLocale)
  return { scheme, ...titles }
}

function sameSeatTitles(a: SeatTitlesSnapshot, b: SeatTitlesSnapshot): boolean {
  return a.scheme === b.scheme
    && a.boss === b.boss
    && a.manager === b.manager
    && a.agent === b.agent
    && a.outsource === b.outsource
}

function seatTitlesSnapshot(): SeatTitlesSnapshot {
  const next = readSeatTitlesSnapshot()
  const cached = seatTitlesCache
  if (cached !== undefined && sameSeatTitles(cached, next)) return cached
  seatTitlesCache = next
  return next
}

/** Classic 老板 / 经理 / 干员 / 外包 titles from Settings `ui-presence.titleScheme`. */
export function useSeatTitles(): SeatTitlesSnapshot {
  return useSyncExternalStore(
    subscribePresenceSettings,
    seatTitlesSnapshot,
    () => DEFAULT_SEAT_TITLES,
  )
}

/** Follow `body[data-ds-dark-theme]` so light/dark palette paints stay in sync. */
function useChromeDark(): boolean {
  return useSyncExternalStore(subscribeChromeDark, chromeDarkSnapshot, chromeDarkServerSnapshot)
}

/** User click pulse — playful set, then hand back to auto. */
const CLICK_IDS = ['10', '13', '03', '33', '14', '11', '19', '07'] as const

const PHASE_MS = 8_000
const LOCAL_PULSE_MS = 4_500

/** 三槽贴图（data URL）。空串 = 该槽无贴图。 */
type DressingImages = {
  readonly hat?: string
  readonly glasses?: string
  readonly held?: string
}

type EmotionBallHandle = {
  setEmotion: (id: string, opts?: { auto?: boolean }) => void
  setGaze: (nx: number, ny: number) => void
  handleAIMessage: (msg: string | { emotionId: string; tips?: string }) => void
  setActive: (on: boolean) => void
  setLite?: (on: boolean) => void
  spin?: (n?: number) => void
  burst?: (n?: number) => void
  bounce?: () => void
  resetIdle?: () => void
  setKit?: (kit: string) => void
  setDressing?: (hat: string, glasses: string, held?: string, images?: string | DressingImages) => void
  destroy: () => void
  /**
   * Worker bridge: `ready` = first paint posted; `fatal` = render thread died.
   * SVG/legacy create never emits `ready` (paints synchronously).
   */
  on?: (evt: string, cb: (payload?: { message?: string }) => void) => void
}

type EmotionBallNs = {
  create: (
    el: HTMLElement,
    opts?: {
      emotion?: string
      idle?: boolean | {
        standbyAfter?: number
        sleepAfter?: number
        standbyId?: string
        sleepId?: string
      }
      lite?: boolean
      eyeScale?: number
      shape?: string
      color?: string
      eyeColor?: string
      seed?: number
      kit?: string
      kitHat?: string
      kitGlasses?: string
      kitHeld?: string
      /** 三槽贴图：进引擎层，跟随呼吸/转头/形变。已弃用的 DOM 覆盖层请勿再用。 */
      hatImage?: string
      glassesImage?: string
      heldImage?: string
    },
  ) => EmotionBallHandle
  /** True when OffscreenCanvas + Worker path is available. */
  canOffscreen?: () => boolean
  /** Load SVG rings/emotions/ball/engine when Worker path is unavailable. */
  loadLegacySvg?: () => Promise<void>
}

declare global {
  interface Window {
    EmotionBall?: EmotionBallNs
  }
}

const EMPTY_FLOOR_BUBBLE_ARM: FloorBubbleArmState = { fp: '', at: 0 }

function pickRotated(ids: readonly string[], phase: number): string {
  const len = ids.length
  if (len === 0) return '02'
  const i = ((phase % len) + len) % len
  return ids[i]!
}

/** Composer floor: ball-size + shape crown/sole insets for status-plaque pin. */
function composerFloorRootStyle(
  stageSize: number,
  shape: string,
  composerFloor: boolean,
): CSSProperties | undefined {
  if (!composerFloor && stageSize === 1) return undefined
  const style: CSSProperties & Record<string, string> = {}
  if (stageSize !== 1) style['--ball-size'] = String(stageSize)
  if (composerFloor) {
    style['--dsh-presence-crown-inset'] = crownInsetCssForShape(shape)
    style['--dsh-presence-sole-inset'] = soleInsetCssForShape(shape)
    style['--dsh-presence-bubble-gap'] = `${FLOOR_BUBBLE_CROWN_GAP_PX}px`
  }
  return style
}

export const PresenceBall = memo(function PresenceBall({
  sessionId,
  presence,
  turnActive,
  runningJobs,
  runningSubs,
  fleetHealth,
  queued = 0,
  steering = 0,
  compactionBusy = false,
  toolError,
  activityAt = 0,
  compact = false,
  density = 'rail',
  bubbleSide = 'above',
  engineActive = true,
  memberLook,
  pairSeat = false,
  seat,
  roleLabel,
  captionHint,
  onStageClick,
  /** Overview 老板 seat only — Settings `ui-presence`. Peeks must pass memberLook. */
  hostPresence = true,
  t,
  loadingLabel,
  errorLabel,
  clickHint,
}: {
  /** Stable session key — picks a distinct ball shape / color / motion seed. */
  readonly sessionId?: string
  readonly presence?: {
    readonly emotionId: string
    readonly tips?: string
    readonly source: 'tool'
    readonly updatedAt?: number
    /** See {@link derivePresenceEmotion} — Boss mood never auto-overwrites. */
    readonly pinned?: boolean
  }
  readonly turnActive: boolean
  readonly runningJobs: number
  readonly runningSubs: number
  readonly fleetHealth: 'ok' | 'warn' | 'critical'
  readonly queued?: number
  readonly steering?: number
  readonly compactionBusy?: boolean
  /** Recent tool-result failure from the conversation timeline. */
  readonly toolError?: boolean | { readonly name?: string }
  /**
   * Wall clock of last transcript / sticky beat (seeds idle when Overview
   * opens on an already-quiet session).
   */
  readonly activityAt?: number
  /**
   * Compact chip: small stage + one-line label (Overview presence collapsed).
   */
  readonly compact?: boolean
  /**
   * Compact density: `rail` (Overview Status) ·
   * `composer` (borderless ball+status on the input-card top edge).
   */
  readonly density?: 'rail' | 'composer'
  /**
   * Status plaque side relative to the ball. Composer floor = above (default);
   * header rail = below so the tip stays in the conversation chrome.
   */
  readonly bubbleSide?: 'above' | 'below'
  /**
   * When false, keep the reserved stage (spinner) but do not load / create
   * EmotionBall. Overview uses this so expand can paint the slot first, then
   * start the engine after the composer-floor dock exits.
   */
  readonly engineActive?: boolean
  /** Child 干员 look — overrides Settings presence so the home ball stays unique. */
  readonly memberLook?: PresenceLookSnapshot
  /** Smaller seat inside the Overview dual-ball pair. */
  readonly pairSeat?: boolean
  /** Dual-ball: 委派方 (`from`) vs 被委派方 (`to`). */
  readonly seat?: 'from' | 'to'
  /** Caption under the ball (委派方 / 被委派方 · name). */
  readonly roleLabel?: string
  /**
   * Session 支线 caption. While idle, shown most of the time and yields to the
   * ambient status tip every fourth phase; busy tips still win.
   */
  readonly captionHint?: string
  /**
   * Override click-to-play. Boss Overview uses this to open the status sheet
   * instead of cycling random emotions.
   */
  readonly onStageClick?: () => void
  /**
   * When true (default) and `memberLook` is omitted, paint Settings presence
   * (老板). Overview peeks pass false so a missing Face look cannot become
   * another 老板 face.
   */
  readonly hostPresence?: boolean
  readonly t: (key: string, params?: Record<string, string>) => string
  readonly loadingLabel: string
  readonly errorLabel: string
  /** Accessible hint for click-to-play. */
  readonly clickHint?: string
}) {
  const persona = sessionBallPersona(sessionId ?? 'default')
  const look = usePresenceLook()
  /* Ball trim lives on the stage as a CSS var: the box stays put, only the
   * engine mount scales. See resolvePresenceStageSize (member ≠ boss size). */
  const stageSize = resolvePresenceStageSize({
    compact: Boolean(compact),
    // Composer floor: 干员团队 size slider must still scale the home ball.
    honorSize: density === 'composer',
    memberLook,
    bossSize: look.size,
    pairSeat,
  })
  const dark = useChromeDark()
  // memberLook wins. Else Settings only when hostPresence (老板 seat).
  // Pair peeks without Face look → product defaults, never ui-presence 老板.
  const useHostPresence = !memberLook && hostPresence
  const shape: PresenceShape = memberLook
    ? (isPresenceShape(memberLook.shape) ? memberLook.shape : DEFAULT_PRESENCE_SHAPE)
    : useHostPresence
      ? look.shape
      : DEFAULT_PRESENCE_SHAPE
  const paint: PresencePaint = memberLook
    ? resolvePresencePaint(
      isPresenceColor(memberLook.color) ? memberLook.color : DEFAULT_PRESENCE_COLOR,
      dark,
      memberLook.bodyColor ?? '',
      memberLook.eyeColor ?? '',
    )
    : useHostPresence
      ? resolvePresencePaint(look.color, dark, look.bodyColor, look.eyeColor)
      : resolvePresencePaint(DEFAULT_PRESENCE_COLOR, dark, '', '')
  const split = splitLegacyKit(memberLook?.kit)
  const memberStickers = usePresenceStickers()
  const hatPick = memberLook?.kitHat ?? split.hat ?? 'none'
  const glassesPick = memberLook?.kitGlasses ?? split.glasses ?? 'none'
  const heldPick = memberLook?.kitHeld ?? 'none'
  const engineHat = memberLook || !useHostPresence
    ? resolveEnginePick(hatPick, PRESENCE_HAT_KITS)
    : look.engineHat
  const engineGlasses = memberLook || !useHostPresence
    ? resolveEnginePick(glassesPick, PRESENCE_GLASSES_KITS)
    : look.engineGlasses
  const engineHeld = memberLook || !useHostPresence
    ? resolveEnginePick(heldPick, PRESENCE_HELD_KITS)
    : look.engineHeld
  const overlayHat = memberLook || !useHostPresence
    ? resolveSlotOverlayImage(
      hatPick,
      memberStickers,
      PRESENCE_HAT_KITS,
      memberLook?.overlayHat || '',
    )
    : look.overlayHat
  const overlayGlasses = memberLook || !useHostPresence
    ? resolveSlotOverlayImage(
      glassesPick,
      memberStickers,
      PRESENCE_GLASSES_KITS,
      memberLook?.overlayGlasses || '',
    )
    : look.overlayGlasses
  const overlayHeld = memberLook || !useHostPresence
    ? resolveSlotOverlayImage(
      heldPick,
      memberStickers,
      PRESENCE_HELD_KITS,
      memberLook?.overlayHeld || '',
    )
    : look.overlayHeld
  const mountRef = useRef<HTMLDivElement | null>(null)
  const ballRef = useRef<EmotionBallHandle | null>(null)
  const lastAccentRef = useRef<string>('')
  const lastEmotionKeyRef = useRef<string>('')
  const prevEmotionRef = useRef<PresenceEmotion | null>(null)
  const perfLiteRef = useRef(false)
  const accentLiteTimerRef = useRef<number | undefined>(undefined)
  const floorBubbleLiftRef = useRef(createFloorBubbleLiftHandle())
  const clickIndexRef = useRef(0)
  const [renderGen, setRenderGen] = useState(0)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [phase, setPhase] = useState(0)
  const [local, setLocal] = useState<{ emotionId: string; tips?: string } | undefined>(undefined)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [lastActivityAt, setLastActivityAt] = useState(() => Math.max(Date.now(), activityAt))
  /** Composer-floor plaque: armed when tip fingerprint changes; hides after {@link PRESENCE_FLOOR_BUBBLE_MS}. */
  const [floorBubbleArm, setFloorBubbleArm] = useState<FloorBubbleArmState>(EMPTY_FLOOR_BUBBLE_ARM)
  const composerFloor = density === 'composer' && compact

  /*
   * Stable callback ref — a fresh function each render makes React call
   * attach(null) → attach(node) on every setLocal, wiping data-lift mid-bounce.
   */
  const floorBubbleNodeRef = useCallback((node: HTMLParagraphElement | null) => {
    floorBubbleLiftRef.current.attach(composerFloor ? node : null)
  }, [composerFloor])

  useEffect(() => () => {
    floorBubbleLiftRef.current.dispose()
  }, [])

  // Host/fleet work — drives FX budget. Click pulse is NOT work: it must keep
  // full ribbons for spin, while still zeroing idleMs via sessionBusy below.
  const workBusy =
    turnActive
    || runningJobs > 0
    || runningSubs > 0
    || compactionBusy
    || queued > 0
    || steering > 0
    || toolError === true
    || (typeof toolError === 'object' && toolError !== null)
  const sessionBusy = workBusy || Boolean(local)

  // Track transcript / presence beats only — never stamp Date.now() while busy
  // (that forced a setState on every cue notify and amplified Overview thrash).
  useEffect(() => {
    const stamp = Math.max(activityAt, presence?.updatedAt ?? 0)
    if (stamp <= 0) return
    setLastActivityAt((prev) => (stamp > prev ? stamp : prev))
  }, [activityAt, presence?.updatedAt])

  // Busy means "not idle" without mutating the clock.
  const idleMs = sessionBusy ? 0 : Math.max(0, nowMs - lastActivityAt)

  const emotion = derivePresenceEmotion({
    ...(presence ? { presence } : {}),
    turnActive,
    runningJobs,
    runningSubs,
    fleetHealth,
    queued,
    steering,
    compactionBusy,
    ...(toolError !== undefined ? { toolError } : {}),
    idleMs,
    nowMs,
    phase,
    ...(local ? { local } : {}),
  })
  const display = presenceDisplay(emotion, t)
  const tipLine = resolvePresenceTipLine({
    ...(display.tip !== undefined ? { tip: display.tip } : {}),
    ...(emotion.tipKey !== undefined ? { tipKey: emotion.tipKey } : {}),
    ...(captionHint !== undefined ? { captionHint } : {}),
    phase,
  })
  const floorBubbleFp = composerFloor
    ? composerFloorBubbleFingerprint(
      emotion.source,
      emotion.emotionId,
      emotion.tipKey,
      tipLine,
    )
    : ''
  // Adjust state during render when the tip fingerprint changes (React pattern).
  // Use the reconciled arm for *this* paint so the first frame after a click
  // does not flash "hidden" before the state commit lands.
  let floorBubbleArmNow = floorBubbleArm
  if (!composerFloor && floorBubbleArm.fp !== '') {
    setFloorBubbleArm(EMPTY_FLOOR_BUBBLE_ARM)
    floorBubbleArmNow = EMPTY_FLOOR_BUBBLE_ARM
  } else if (composerFloor) {
    const nextArm = reconcileFloorBubbleArm(
      floorBubbleArm,
      floorBubbleFp,
      emotion.tipKey,
      tipLine,
      captionHint,
      Date.now(),
    )
    if (nextArm) {
      setFloorBubbleArm(nextArm)
      if (nextArm.at > 0) setNowMs(nextArm.at)
      floorBubbleArmNow = nextArm
    }
  }
  const floorBubbleAgeMs = floorBubbleArmNow.at > 0
    ? Math.max(0, nowMs - floorBubbleArmNow.at)
    : PRESENCE_FLOOR_BUBBLE_MS + 1
  const floorBubble = composerFloor
    && composerFloorBubbleVisible(emotion.tipKey, tipLine, captionHint, floorBubbleAgeMs)
  const floorBubbleTone = floorBubble
    ? composerFloorBubbleTone(emotion.tipKey, tipLine, captionHint)
    : undefined
  const floorBubbleLine = floorBubble && tipLine
    ? composerFloorBubbleText(display.name, tipLine)
    : undefined
  const floorBubbleRows = floorBubbleLine
    ? floorBubbleLine.split('\n').map((row) => row.trim()).filter(Boolean).slice(0, 2)
    : undefined
  const resting = emotion.tipKey === 'sleep' || emotion.tipKey === 'standby'
  // Stream isolation budget: lite only for real work. Idle ambient / sleep keep full FX.
  const perfLite = workBusy
  perfLiteRef.current = perfLite

  // Ambient / work rotation — client lifecycle independent of AI sticky.
  useEffect(() => {
    if (!engineActive) return
    const id = window.setInterval(() => {
      setPhase((n) => n + 1)
      setNowMs(Date.now())
    }, PHASE_MS)
    return () => { window.clearInterval(id) }
  }, [engineActive])

  // Expire local pulse.
  useEffect(() => {
    if (!local) return
    const id = window.setTimeout(() => { setLocal(undefined) }, LOCAL_PULSE_MS)
    return () => { window.clearTimeout(id) }
  }, [local])

  // Tipsless tool mood still expires on {@link PRESENCE_TOOL_TTL_MS}.
  useEffect(() => {
    if (density !== 'composer' || !compact) return
    if (emotion.source !== 'tool' || emotion.tipKey !== undefined) return
    if (emotion.tips?.trim()) return
    if (typeof presence?.updatedAt !== 'number') return
    const left = presence.updatedAt + PRESENCE_TOOL_TTL_MS - Date.now()
    if (left <= 0) return
    const id = window.setTimeout(() => { setNowMs(Date.now()) }, left + 16)
    return () => { window.clearTimeout(id) }
  }, [compact, density, emotion.source, emotion.tipKey, emotion.tips, presence?.updatedAt])

  // Floor plaque hide timer — tick nowMs once past PRESENCE_FLOOR_BUBBLE_MS.
  useEffect(() => {
    if (!composerFloor || floorBubbleArm.at <= 0) return
    if (!composerFloorBubbleVisible(emotion.tipKey, tipLine, captionHint, 0)) return
    const left = floorBubbleArm.at + PRESENCE_FLOOR_BUBBLE_MS - Date.now()
    if (left <= 0) {
      setNowMs(Date.now())
      return
    }
    const id = window.setTimeout(() => { setNowMs(Date.now()) }, left + 16)
    return () => { window.clearTimeout(id) }
  }, [composerFloor, floorBubbleArm.at, emotion.tipKey, tipLine, captionHint])

  useEffect(() => {
    const el = mountRef.current
    if (!el || !engineActive) return
    let cancelled = false
    let stuckTimer = 0
    const clearMount = (): void => {
      mountRef.current?.replaceChildren()
    }
    void loadEmotionBallSdk()
      .then(async () => {
        if (cancelled || !mountRef.current || !window.EmotionBall?.create) return
        const opts = {
          emotion: emotion.emotionId,
          idle: false as const,
          lite: workBusy,
          eyeScale: 1.2,
          shape,
          color: paint.body,
          eyeColor: paint.eyes,
          seed: persona.seed,
          kitHat: engineHat,
          kitGlasses: engineGlasses,
          kitHeld: engineHeld,
          hatImage: overlayHat,
          glassesImage: overlayGlasses,
          heldImage: overlayHeld,
        }
        const open = async (): Promise<EmotionBallHandle> => {
          const node = mountRef.current
          if (!node || !window.EmotionBall?.create) {
            throw new Error('EmotionBall mount missing')
          }
          node.replaceChildren()
          try {
            return window.EmotionBall.create(node, opts)
          } catch (err) {
            await window.EmotionBall.loadLegacySvg?.()
            const retry = mountRef.current
            if (!retry || !window.EmotionBall.create) throw err
            retry.replaceChildren()
            return window.EmotionBall.create(retry, opts)
          }
        }
        const ball = await open()
        // Settings look hydrate remounts Overview 老板 mid-flight: a stale
        // open() must not setReady on a destroyed Offscreen canvas (empty seat).
        if (cancelled) {
          try { ball.destroy() } catch { /* ignore */ }
          clearMount()
          return
        }
        // Every main-thread bounce() lifts the floor plaque (imperative, not React state).
        if (density === 'composer' && compact) {
          bindBounceToFloorBubbleLift(ball, floorBubbleLiftRef.current)
        }
        ballRef.current = ball
        let promoted = false
        const promote = (): void => {
          if (cancelled || promoted) return
          promoted = true
          if (stuckTimer !== 0) {
            window.clearTimeout(stuckTimer)
            stuckTimer = 0
          }
          setReady(true)
          setError(undefined)
        }
        ball.on?.('fatal', () => {
          if (cancelled) return
          const remount = (): void => {
            if (!cancelled) setRenderGen((n) => n + 1)
          }
          const load = window.EmotionBall?.loadLegacySvg
          if (load) void load().then(remount, remount)
          else remount()
        })
        // Worker: first paint emits `ready` after sticker decode — keep the
        // spinner until then (otherwise Overview shows an empty bordered stage).
        // SVG/legacy never emits `ready` and paints synchronously.
        ball.on?.('ready', promote)
        const workerPaint = window.EmotionBall?.canOffscreen?.() === true
          && window.EmotionBall?.renderBackend !== 'svg'
        if (!workerPaint) {
          promote()
        } else {
          // If ready is lost (or SVG slipped through canOffscreen), never leave
          // the seat on a permanent spinner — match worker ready-timeout budget.
          stuckTimer = window.setTimeout(promote, 2600)
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : String(err))
        setReady(false)
      })
    return () => {
      cancelled = true
      if (stuckTimer !== 0) {
        window.clearTimeout(stuckTimer)
        stuckTimer = 0
      }
      if (accentLiteTimerRef.current !== undefined) {
        window.clearTimeout(accentLiteTimerRef.current)
        accentLiteTimerRef.current = undefined
      }
      ballRef.current?.destroy()
      ballRef.current = null
      clearMount()
      setReady(false)
    }
    // Remount only when body geometry changes (shape / paint / seed / engine
    // gate). Kit + overlay dressing hot-update via setDressing — remounting the
    // whole EmotionBall on every 装扮 click was the main latency users felt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineActive, shape, paint.body, paint.eyes, persona.seed, renderGen])

  // Dressing hot path — swap hat / glasses / held without tearing down the ball.
  useEffect(() => {
    const ball = ballRef.current
    if (!ball || !ready) return
    ball.setDressing?.(engineHat, engineGlasses, engineHeld, {
      hat: overlayHat,
      glasses: overlayGlasses,
      held: overlayHeld,
    })
  }, [ready, engineHat, engineGlasses, engineHeld, overlayHat, overlayGlasses, overlayHeld])

  // Runtime FX budget — never remount for lite toggles. While a heavy accent
  // holds full FX, skip; the timer restores from perfLiteRef when it ends.
  useEffect(() => {
    const ball = ballRef.current
    if (!ball || !ready || accentLiteTimerRef.current !== undefined) return
    ball.setLite?.(perfLite)
  }, [ready, perfLite])

  useEffect(() => {
    const ball = ballRef.current
    if (!ball || !ready) return
    // Only push into the engine when the *content* of the emotion changes.
    // Fresh `emotion` objects every React render must not restart transitions.
    const tip = display.tip
    const emotionKey = `${emotion.source}:${emotion.emotionId}:${emotion.tipKey ?? ''}`
    const accentKey = `${emotionKey}:${tip ?? ''}`
    if (accentKey === lastAccentRef.current) return
    const emotionChanged = emotionKey !== lastEmotionKeyRef.current
    if (emotionChanged) {
      if (tip && emotion.source === 'tool') {
        ball.handleAIMessage({ emotionId: emotion.emotionId, tips: tip })
      } else {
        // auto:true — work/ambient rotation must not poke the engine's activity clock
        ball.setEmotion(emotion.emotionId, { auto: true })
      }
      // Sleep / standby own the quiet clock — do not poke the engine awake.
      if (!resting) ball.resetIdle?.()
      const prev = prevEmotionRef.current
      // Drop lite only when work budget is on, so spin/burst ribbons can paint.
      const wasLite = perfLiteRef.current
      if (wasLite) ball.setLite?.(false)
      // bounce() is wrapped → plaque lift. Floor taps already bounced in
      // onStageActivate — skip a second bounce for local (spin still runs).
      const accent = playPresenceAccent(ball, emotion, prev, {
        skipBounce: composerFloor && emotion.source === 'local',
      })
      if (accentLiteTimerRef.current !== undefined) {
        window.clearTimeout(accentLiteTimerRef.current)
        accentLiteTimerRef.current = undefined
      }
      if (accent.heavy && wasLite) {
        accentLiteTimerRef.current = window.setTimeout(() => {
          accentLiteTimerRef.current = undefined
          ballRef.current?.setLite?.(perfLiteRef.current)
        }, 900)
      } else if (wasLite) {
        ball.setLite?.(true)
      }
      prevEmotionRef.current = emotion
      lastEmotionKeyRef.current = emotionKey
    }
    lastAccentRef.current = accentKey
  }, [
    emotion.emotionId,
    emotion.source,
    emotion.tipKey,
    emotion.tips,
    display.tip,
    ready,
    resting,
  ])

  // Gaze: RAF-coalesced pointer → viewport-reach normals. Keep tracking during
  // a turn — parking gaze at origin froze the face while the model worked.
  useEffect(() => {
    if (!ready) return
    let raf = 0
    let pendingX = 0
    let pendingY = 0
    const flushGaze = (): void => {
      raf = 0
      const ball = ballRef.current
      const mount = mountRef.current
      if (!ball || !mount) return
      const rect = mount.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const cx = rect.left + rect.width / 2
      const cy = rect.top + rect.height / 2
      const reach = presenceGazeReachPx(window.innerWidth, window.innerHeight)
      const { nx, ny } = presenceGazeFromPointer(pendingX, pendingY, cx, cy, reach)
      ball.setGaze(nx, ny)
    }
    const onPointerMove = (event: PointerEvent): void => {
      pendingX = event.clientX
      pendingY = event.clientY
      if (raf !== 0) return
      raf = window.requestAnimationFrame(flushGaze)
    }
    const onBlur = (): void => {
      ballRef.current?.setGaze(0, 0)
    }
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('blur', onBlur)
      if (raf !== 0) window.cancelAnimationFrame(raf)
    }
  }, [ready])

  const onStageActivate = (): void => {
    ballRef.current?.resetIdle?.()
    /*
     * One bounce path only (wrap → plaque pulse). A second pulse() here used to
     * cancel the just-started WAAPI before paint under rapid taps.
     */
    if (composerFloor) ballRef.current?.bounce?.()
    if (onStageClick) {
      onStageClick()
      return
    }
    const id = pickRotated(CLICK_IDS, clickIndexRef.current)
    clickIndexRef.current += 1
    const stamp = Date.now()
    setLocal({ emotionId: id })
    setNowMs(stamp)
    setLastActivityAt(stamp)
  }

  return (
    <div
      className={css.root}
      data-overview-presence=""
      data-presence-shape={shape}
      data-presence-host={useHostPresence ? '' : undefined}
      {...(memberLook?.color
        ? { 'data-presence-color': memberLook.color }
        : !useHostPresence
          ? { 'data-presence-color': DEFAULT_PRESENCE_COLOR }
          : {})}
      data-source={emotion.source}
      data-compact={compact ? '' : undefined}
      data-density={compact ? density : undefined}
      data-bubble-side={composerFloor ? bubbleSide : undefined}
      data-pair={pairSeat ? '' : undefined}
      data-seat={seat}
      style={composerFloorRootStyle(stageSize, shape, density === 'composer' && compact)}
    >
      <button
        type="button"
        className={css.stage}
        data-source={emotion.source}
        aria-label={clickHint ?? display.name}
        aria-busy={!ready && !error ? true : undefined}
        title={!ready && !error ? loadingLabel : undefined}
        onClick={onStageActivate}
      >
        <div ref={mountRef} className={css.mount} data-ready={ready ? '' : undefined} aria-hidden />
        {/* 装扮贴图不再走 DOM 绝对定位层：三槽贴图都进引擎（hatG/specsG/heldG），
            按轮廓与眼球锚点逐帧布局，才跟得上呼吸/转头/情绪形变。 */}
        {/* Spinner stays mounted and fades out under the ball. Do not fade the
            SVG host with CSS opacity — Android WebView drops url(#gradient)
            body fills while kit images still show. */}
        <div
          className={css.loading}
          data-hidden={ready || error ? '' : undefined}
          role="status"
          aria-label={loadingLabel}
          aria-hidden={ready || error ? true : undefined}
        >
          <span className={css.spinner} aria-hidden />
        </div>
        {error ? <div className={css.error}>{errorLabel}: {error}</div> : null}
      </button>
      {floorBubble && floorBubbleLine && floorBubbleRows
        ? (
          <p
            ref={floorBubbleNodeRef}
            className={css.floorBubble}
            data-tone={floorBubbleTone}
            data-presence-floor-bubble=""
            data-bubble-side={bubbleSide}
            data-rows={floorBubbleRows.length > 1 ? '2' : '1'}
            role="status"
            title={floorBubbleLine.replace(/\n/g, ' · ')}
          >
            <span className={css.floorBubbleText}>
              {floorBubbleRows.map((row, index) => (
                <span key={`${index}:${row}`} className={css.floorBubbleRow}>{row}</span>
              ))}
            </span>
          </p>
        )
        : null}
      <div className={css.meta} data-presence-meta="">
        {roleLabel
          ? <span className={css.role} data-presence-role="">{roleLabel}</span>
          : null}
        <div className={css.row} data-presence-emotion-row="">
          <span className={css.emotion}>{display.name}</span>
          {!compact && !pairSeat ? <span className={css.id}>{emotion.emotionId}</span> : null}
        </div>
        {tipLine
          ? (
            <p
              className={css.tips}
              data-presence-tips=""
              title={compact ? tipLine : undefined}
            >
              {tipLine}
            </p>
          )
          : null}
      </div>
    </div>
  )
})
