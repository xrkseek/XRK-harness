/** Host `ui-presence` sticker library shared by Agent Team and Settings. */
import { useSyncExternalStore } from 'react'
import type { SettingsScope } from '@xrkseek/client-runtime/client'
import {
  COMPANION_COLORS,
  COMPANION_SHAPES,
  encodeStickers,
  GLASSES_BUILTINS,
  HAT_BUILTINS,
  HELD_BUILTINS,
  parseSlotPick,
  parseStickers,
  PRESENCE_NS,
  PRESENCE_STICKERS_MAX,
  parseOverlayImage,
  resolveStickerOverlay,
  stickerIdFromPick,
  stickerRef,
  type DressingSlot,
  type DressingSticker,
} from './dressing-library.ts'
import {
  DEFAULT_SEAT_TITLE_SCHEME,
  resolveSeatTitles,
  seatTitlesForScheme,
  type SeatTitles,
} from './seat-titles.ts'

type PresenceNs = {
  /** Master switch shared with Plugins → Presence card. */
  readonly enabled?: boolean
  readonly stickers?: string
  /** Boss seat look — edited in 干员团队, not Plugins. */
  readonly shape?: string
  readonly color?: string
  /** Free-form `#rrggbb` body/eye overrides; empty = follow the preset color. */
  readonly bodyColor?: string
  readonly eyeColor?: string
  /** Ball size trim 0.8–1.2 (1 = default). */
  readonly size?: number
  readonly kit?: string
  readonly kitHat?: string
  readonly kitGlasses?: string
  readonly kitHeld?: string
  /** Boss display nick — edited in 干员团队 (not the Overview ball sheet). */
  readonly bossNickname?: string
  /**
   * Per-channel-desk 外包负责人 look + nick (JSON map keyed by workspaceId).
   * Edited in Team roster · channel lane — not company 干员名册.
   */
  readonly channelLeads?: string
  readonly titleScheme?: string
  readonly titleBoss?: string
  readonly titleManager?: string
  readonly titleAgent?: string
  readonly titleOutsource?: string
}

/** Live Boss companion look from Host `ui-presence`. */
export type BossLook = {
  readonly shape: string
  readonly color: string
  /** `#rrggbb` override, or '' to follow `color`'s palette entry. */
  readonly bodyColor: string
  readonly eyeColor: string
  /** Ball trim: 1 = the CSS default, 0.8–1.2 allowed. */
  readonly size: number
  readonly kitHat: string
  readonly kitGlasses: string
  readonly kitHeld: string
}

const BOSS_NICKNAME_MAX = 24
const DEFAULT_BOSS_NICKNAME = ''

const DEFAULT_BOSS_LOOK: BossLook = {
  shape: 'blob',
  color: 'cream',
  bodyColor: '',
  eyeColor: '',
  size: 1,
  kitHat: 'none',
  kitGlasses: 'none',
  kitHeld: 'none',
}

/* Derived from the one library — never hand-copy these lists again. A stale
 * copy silently filters freshly picked ids back to `none`/`cream`. */
const SHAPE_IDS: ReadonlySet<string> = new Set(COMPANION_SHAPES)
const COLOR_IDS: ReadonlySet<string> = new Set(COMPANION_COLORS)
const HAT_IDS: ReadonlySet<string> = new Set(HAT_BUILTINS)
const GLASSES_IDS: ReadonlySet<string> = new Set(GLASSES_BUILTINS)
const HELD_IDS: ReadonlySet<string> = new Set(HELD_BUILTINS)

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

const BALL_SIZE_MIN = 0.8
const BALL_SIZE_MAX = 1.2
const BALL_SIZE_STEP = 0.02

/** 0.8–1.2 trim in 0.02 steps; anything else (or absent) means 1. */
function parseBallSize(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : NaN
  if (!Number.isFinite(n)) return 1
  /* x50 = the 0.02 grid; dividing by the step pins float dust (1.19 -> 1.18). */
  const stepped = Math.round(n * 50) / 50
  if (stepped < BALL_SIZE_MIN || stepped > BALL_SIZE_MAX) return 1
  return Math.round(stepped * 1000) / 1000
}

/** `#rrggbb` or '' — never a whitelist: any hex the OS picker yields is valid. */
function parseHexColor(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const value = raw.trim()
  return HEX_COLOR.test(value) ? value.toLowerCase() : ''
}

function slotOrSticker(raw: unknown, builtins: ReadonlySet<string>): string {
  if (typeof raw !== 'string') return 'none'
  const value = raw.trim()
  if (!value) return 'none'
  if (builtins.has(value)) return value
  if (stickerIdFromPick(value) || value.startsWith('sticker:')) return value
  return 'none'
}

let bossLookCache: BossLook | undefined

function readBossLook(): BossLook {
  if (!host) {
    bossLookCache = undefined
    return DEFAULT_BOSS_LOOK
  }
  const value = host.getSnapshot().value
  const shape = typeof value?.shape === 'string' && SHAPE_IDS.has(value.shape)
    ? value.shape
    : DEFAULT_BOSS_LOOK.shape
  const color = typeof value?.color === 'string' && COLOR_IDS.has(value.color)
    ? value.color
    : DEFAULT_BOSS_LOOK.color
  const bodyColor = parseHexColor(value?.bodyColor)
  const eyeColor = parseHexColor(value?.eyeColor)
  const size = parseBallSize(value?.size)
  const legacy = typeof value?.kit === 'string' ? value.kit : undefined
  // Prefer split slots; fall back to legacy single kit string when slots empty.
  let kitHat = slotOrSticker(value?.kitHat, HAT_IDS)
  let kitGlasses = slotOrSticker(value?.kitGlasses, GLASSES_IDS)
  const kitHeld = slotOrSticker(value?.kitHeld, HELD_IDS)
  if (kitHat === 'none' && kitGlasses === 'none' && legacy) {
    const parts = legacy.split('+').map((p) => p.trim()).filter(Boolean)
    for (const part of parts) {
      if (HAT_IDS.has(part) && kitHat === 'none') kitHat = part
      else if (GLASSES_IDS.has(part) && kitGlasses === 'none') kitGlasses = part
    }
  }
  // useSyncExternalStore requires a stable snapshot reference while data is
  // unchanged — a fresh object every read trips React #185 (max update depth).
  const cached = bossLookCache
  if (
    cached
    && cached.shape === shape
    && cached.color === color
    && cached.bodyColor === bodyColor
    && cached.eyeColor === eyeColor
    && cached.size === size
    && cached.kitHat === kitHat
    && cached.kitGlasses === kitGlasses
    && cached.kitHeld === kitHeld
  ) {
    return cached
  }
  const next: BossLook = { shape, color, bodyColor, eyeColor, size, kitHat, kitGlasses, kitHeld }
  bossLookCache = next
  return next
}

function parseBossNickname(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_BOSS_NICKNAME
  return raw.trim().slice(0, BOSS_NICKNAME_MAX)
}

function readBossNickname(): string {
  if (!host) return DEFAULT_BOSS_NICKNAME
  return parseBossNickname(host.getSnapshot().value?.bossNickname)
}

const EMPTY_STICKERS: readonly DressingSticker[] = []
/** Match ui-plan DEFAULT_PRESENCE_ENABLED when Host has not answered yet. */
const DEFAULT_PRESENCE_MODULE_ON = true
const DEFAULT_SEAT_TITLES: SeatTitles =
  seatTitlesForScheme(DEFAULT_SEAT_TITLE_SCHEME, 'zh')

let host: SettingsScope<PresenceNs> | undefined
let stickersCache: { readonly raw: unknown; readonly rows: readonly DressingSticker[] } | undefined
/** Active UI language for locale-aware seat-title presets (mirrors ui-plan). */
let uiLocale: 'zh' | 'en' | 'ja' = 'zh'
let seatTitlesCache: SeatTitles | undefined

function readStickers(): readonly DressingSticker[] {
  if (!host) {
    stickersCache = undefined
    return EMPTY_STICKERS
  }
  const raw = host.getSnapshot().value?.stickers
  if (stickersCache && Object.is(stickersCache.raw, raw)) return stickersCache.rows
  const parsed = parseStickers(raw)
  const rows = parsed.length === 0 ? EMPTY_STICKERS : parsed
  stickersCache = { raw, rows }
  return rows
}

function readPresenceModuleEnabled(): boolean {
  if (!host) return DEFAULT_PRESENCE_MODULE_ON
  const value = host.getSnapshot().value?.enabled
  return typeof value === 'boolean' ? value : DEFAULT_PRESENCE_MODULE_ON
}

export function bindDressingHost(scope: SettingsScope<PresenceNs>): void {
  host = scope
  stickersCache = undefined
  seatTitlesCache = undefined
  bossLookCache = undefined
  channelLeadMapCache = undefined
  channelLeadEntryCache.clear()
}

/** Keep Agent Team seat labels in sync with the shell UI language. */
export function bindSeatTitleLocale(locale: string): void {
  const next = locale === 'en' || locale === 'ja' ? locale : 'zh'
  if (uiLocale === next) return
  uiLocale = next
  seatTitlesCache = undefined
}

function readSeatTitles(): SeatTitles {
  if (!host) {
    seatTitlesCache = undefined
    return seatTitlesForScheme(DEFAULT_SEAT_TITLE_SCHEME, uiLocale)
  }
  const value = host.getSnapshot().value
  const next = resolveSeatTitles({
    titleScheme: value?.titleScheme,
    titleBoss: value?.titleBoss,
    titleManager: value?.titleManager,
    titleAgent: value?.titleAgent,
    titleOutsource: value?.titleOutsource,
    locale: uiLocale,
  })
  const cached = seatTitlesCache
  if (
    cached
    && cached.boss === next.boss
    && cached.manager === next.manager
    && cached.agent === next.agent
    && cached.outsource === next.outsource
  ) {
    return cached
  }
  seatTitlesCache = next
  return next
}

export function useDressingStickers(): readonly DressingSticker[] {
  return useSyncExternalStore(
    (onStoreChange) => host?.subscribe(onStoreChange) ?? (() => {}),
    readStickers,
    () => EMPTY_STICKERS,
  )
}

/**
 * Whether the presence / emotion-ball module is on.
 * When false, Agent Team roster shows initials instead of CompanionBalls.
 */
export function usePresenceModuleEnabled(): boolean {
  return useSyncExternalStore(
    (onStoreChange) => host?.subscribe(onStoreChange) ?? (() => {}),
    readPresenceModuleEnabled,
    () => DEFAULT_PRESENCE_MODULE_ON,
  )
}

/** Live 上层 / 中层 / 下层 / 外包 titles for catalog labels and hints. */
export function useSeatTitles(): SeatTitles {
  return useSyncExternalStore(
    (onStoreChange) => host?.subscribe(onStoreChange) ?? (() => {}),
    readSeatTitles,
    () => DEFAULT_SEAT_TITLES,
  )
}

export function addDressingSticker(image: string, slot: DressingSlot): string | undefined {
  const parsed = parseOverlayImage(image)
  if (!parsed || !host) return undefined
  const rows = readStickers()
  if (rows.length >= PRESENCE_STICKERS_MAX) return undefined
  const id = `stk_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`
  void host.set('stickers', encodeStickers([...rows, { id, image: parsed, slot }]))
  return id
}

export function removeDressingSticker(id: string): void {
  if (!host) return
  const section = host.getSnapshot().value
  const rows = readStickers().filter((row) => row.id !== id)
  const ref = stickerRef(id)
  const ops: Array<
    | { op: 'set'; path: string[]; value: unknown }
    | { op: 'unset'; path: string[] }
  > = [
    { op: 'set', path: ['stickers'], value: encodeStickers(rows) },
  ]
  if (parseSlotPick(section?.kitHat, []) === ref) {
    ops.push(
      { op: 'set', path: ['kitHat'], value: 'none' },
      { op: 'set', path: ['overlayHat'], value: '' },
      { op: 'set', path: ['face'], value: '' },
    )
  }
  if (parseSlotPick(section?.kitGlasses, []) === ref) {
    ops.push(
      { op: 'set', path: ['kitGlasses'], value: 'none' },
      { op: 'set', path: ['overlayGlasses'], value: '' },
    )
  }
  if (parseSlotPick(section?.kitHeld, []) === ref) {
    ops.push(
      { op: 'set', path: ['kitHeld'], value: 'none' },
      { op: 'set', path: ['overlayHeld'], value: '' },
    )
  }
  void host.patch(ops)
}

/** Subscribe to Boss seat look (shape / color / 装扮 slots). */
export function useBossLook(): BossLook {
  return useSyncExternalStore(
    (onStoreChange) => host?.subscribe(onStoreChange) ?? (() => {}),
    readBossLook,
    () => DEFAULT_BOSS_LOOK,
  )
}

/** Kit pick + mirrored overlay (and legacy `face` for hat) in one patch. */
function setBossKitSlot(
  field: 'kitHat' | 'kitGlasses' | 'kitHeld',
  overlayField: 'overlayHat' | 'overlayGlasses' | 'overlayHeld',
  builtins: ReadonlySet<string>,
  next: string,
): void {
  if (!host) return
  const pick = slotOrSticker(next, builtins)
  const overlay = resolveStickerOverlay(pick, readStickers())
  const ops: Array<{ op: 'set'; path: string[]; value: unknown }> = [
    { op: 'set', path: [field], value: pick },
    { op: 'set', path: [overlayField], value: overlay },
  ]
  if (overlayField === 'overlayHat') {
    ops.push({ op: 'set', path: ['face'], value: overlay })
  }
  void host.patch(ops)
}

/** Persist one Boss look field into Host `ui-presence` (live, no Save). */
export function setBossLookField(
  field: 'shape' | 'color' | 'bodyColor' | 'eyeColor' | 'kitHat' | 'kitGlasses' | 'kitHeld',
  next: string,
): void {
  if (!host) return
  const value = next.trim()
  if (field === 'shape') {
    if (!SHAPE_IDS.has(value)) return
    void host.set('shape', value)
    return
  }
  if (field === 'color') {
    if (!COLOR_IDS.has(value)) return
    void host.set('color', value)
    return
  }
  // Free-form hex (empty = follow preset): no whitelist, only shape validation.
  if (field === 'bodyColor' || field === 'eyeColor') {
    void host.set(field, parseHexColor(value))
    return
  }
  if (field === 'kitHat') {
    setBossKitSlot('kitHat', 'overlayHat', HAT_IDS, value)
    return
  }
  if (field === 'kitGlasses') {
    setBossKitSlot('kitGlasses', 'overlayGlasses', GLASSES_IDS, value)
    return
  }
  setBossKitSlot('kitHeld', 'overlayHeld', HELD_IDS, value)
}

/** Persist the Boss ball size (0.8–1.2). Out-of-range input is ignored. */
export function setBossSize(size: number): void {
  if (!host) return
  const next = parseBallSize(size)
  if (readBossLook().size === next) return
  void host.set('size', next)
}

/** Live Boss nick from Host `ui-presence` (Overview ball caption). */
export function useBossNickname(): string {
  return useSyncExternalStore(
    (onStoreChange) => host?.subscribe(onStoreChange) ?? (() => {}),
    readBossNickname,
    () => DEFAULT_BOSS_NICKNAME,
  )
}

/** Persist Boss nick into Host `ui-presence` (live; edited in 干员团队). */
export function setBossNickname(nickname: string): void {
  if (!host) return
  const next = parseBossNickname(nickname)
  if (readBossNickname() === next) return
  void host.set('bossNickname', next)
}

/** One 外包负责人 seat: nickname + the same look fields as Boss. */
export type ChannelLeadDressing = BossLook & {
  readonly nickname: string
}

const DEFAULT_CHANNEL_LEAD: ChannelLeadDressing = {
  ...DEFAULT_BOSS_LOOK,
  color: 'mint',
  kitHeld: 'spark',
  nickname: '',
}

/**
 * Seed desks get a distinct factory look so the rail is not three cream ghosts.
 * Product outsource ids (`ws_outsource_*`) match CHANNEL_MINT_TEMPLATES looks.
 * Custom / unknown desks fall back to mint + spark.
 * Keep in sync with Face `channel-lead-dressing.defaultChannelLeadDressing`.
 */
function defaultChannelLeadDressing(workspaceId: string): ChannelLeadDressing {
  const id = workspaceId.trim().toLowerCase()
  // Product first-launch desks (exact ids — do not use includes("light")).
  if (id === 'ws_outsource_chat') {
    return {
      ...DEFAULT_CHANNEL_LEAD,
      shape: 'cloud',
      color: 'sky',
      kitHat: 'headphones',
      kitGlasses: 'none',
      kitHeld: 'spark',
    }
  }
  if (id === 'ws_outsource_research') {
    return {
      ...DEFAULT_CHANNEL_LEAD,
      shape: 'gem',
      color: 'lilac',
      kitHat: 'visor',
      kitGlasses: 'none',
      kitHeld: 'pencil',
    }
  }
  if (id === 'ws_outsource_light') {
    return {
      ...DEFAULT_CHANNEL_LEAD,
      shape: 'squircle',
      color: 'mint',
      kitHat: 'cap',
      kitGlasses: 'none',
      kitHeld: 'lamp',
    }
  }
  if (id === 'ws_a2a' || id.includes('a2a')) {
    return {
      ...DEFAULT_CHANNEL_LEAD,
      shape: 'bolt',
      color: 'sky',
      kitHat: 'antenna',
      kitHeld: 'spark',
    }
  }
  if (id === 'ws_acp' || id.includes('acp')) {
    return {
      ...DEFAULT_CHANNEL_LEAD,
      shape: 'gem',
      color: 'lilac',
      kitHat: 'visor',
      kitHeld: 'pencil',
    }
  }
  // Protocol light-tools anchor only — never match ws_outsource_light.
  if (id === 'ws_opencode_compat' || id.includes('opencode')) {
    return {
      ...DEFAULT_CHANNEL_LEAD,
      shape: 'gear',
      color: 'butter',
      kitHat: 'cap',
      kitHeld: 'lamp',
    }
  }
  if (id === 'ws_im' || id.endsWith('_im') || id.includes('im-')) {
    return {
      ...DEFAULT_CHANNEL_LEAD,
      shape: 'cloud-puff',
      color: 'coral',
      kitHat: 'headphones',
      kitHeld: 'brand-wechat',
    }
  }
  return { ...DEFAULT_CHANNEL_LEAD }
}

type ChannelLeadMap = Readonly<Record<string, ChannelLeadDressing>>

let channelLeadMapCache:
  | { readonly raw: unknown; readonly map: ChannelLeadMap }
  | undefined
const channelLeadEntryCache = new Map<string, ChannelLeadDressing>()

function parseChannelLeadEntry(
  raw: unknown,
  fallback: ChannelLeadDressing = DEFAULT_CHANNEL_LEAD,
): ChannelLeadDressing {
  if (!raw || typeof raw !== 'object') return fallback
  const row = raw as Record<string, unknown>
  const shape = typeof row.shape === 'string' && SHAPE_IDS.has(row.shape)
    ? row.shape
    : fallback.shape
  const color = typeof row.color === 'string' && COLOR_IDS.has(row.color)
    ? row.color
    : fallback.color
  return {
    shape,
    color,
    bodyColor: parseHexColor(row.bodyColor),
    eyeColor: parseHexColor(row.eyeColor),
    size: parseBallSize(row.size),
    kitHat: slotOrSticker(row.kitHat, HAT_IDS),
    kitGlasses: slotOrSticker(row.kitGlasses, GLASSES_IDS),
    kitHeld: slotOrSticker(row.kitHeld, HELD_IDS),
    nickname: parseBossNickname(row.nickname),
  }
}

function readChannelLeadMap(): ChannelLeadMap {
  if (!host) {
    channelLeadMapCache = undefined
    return {}
  }
  const raw = host.getSnapshot().value?.channelLeads
  if (channelLeadMapCache && Object.is(channelLeadMapCache.raw, raw)) {
    return channelLeadMapCache.map
  }
  let parsed: unknown = null
  if (typeof raw === 'string' && raw.trim()) {
    try {
      parsed = JSON.parse(raw) as unknown
    } catch {
      parsed = null
    }
  }
  const map: Record<string, ChannelLeadDressing> = {}
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    for (const [id, entry] of Object.entries(parsed as Record<string, unknown>)) {
      const key = id.trim()
      if (!key) continue
      map[key] = parseChannelLeadEntry(entry, defaultChannelLeadDressing(key))
    }
  }
  channelLeadMapCache = { raw, map }
  return map
}

function readChannelLeadDressing(workspaceId: string): ChannelLeadDressing {
  const id = workspaceId.trim()
  if (!id) return DEFAULT_CHANNEL_LEAD
  const entry = readChannelLeadMap()[id] ?? defaultChannelLeadDressing(id)
  const cached = channelLeadEntryCache.get(id)
  if (
    cached
    && cached.nickname === entry.nickname
    && cached.shape === entry.shape
    && cached.color === entry.color
    && cached.bodyColor === entry.bodyColor
    && cached.eyeColor === entry.eyeColor
    && cached.size === entry.size
    && cached.kitHat === entry.kitHat
    && cached.kitGlasses === entry.kitGlasses
    && cached.kitHeld === entry.kitHeld
  ) {
    return cached
  }
  channelLeadEntryCache.set(id, entry)
  return entry
}

function writeChannelLeadMap(next: ChannelLeadMap): void {
  if (!host) return
  channelLeadMapCache = undefined
  channelLeadEntryCache.clear()
  void host.set('channelLeads', JSON.stringify(next))
}

function patchChannelLead(
  workspaceId: string,
  patch: Partial<ChannelLeadDressing>,
): void {
  const id = workspaceId.trim()
  if (!id || !host) return
  const prev = readChannelLeadDressing(id)
  const next: ChannelLeadDressing = { ...prev, ...patch }
  if (
    next.nickname === prev.nickname
    && next.shape === prev.shape
    && next.color === prev.color
    && next.bodyColor === prev.bodyColor
    && next.eyeColor === prev.eyeColor
    && next.size === prev.size
    && next.kitHat === prev.kitHat
    && next.kitGlasses === prev.kitGlasses
    && next.kitHeld === prev.kitHeld
  ) {
    return
  }
  writeChannelLeadMap({ ...readChannelLeadMap(), [id]: next })
}

/** Live 外包负责人 dressing for one channel desk. */
export function useChannelLeadDressing(workspaceId: string): ChannelLeadDressing {
  const id = workspaceId.trim()
  return useSyncExternalStore(
    (onStoreChange) => host?.subscribe(onStoreChange) ?? (() => {}),
    () => readChannelLeadDressing(id),
    () => DEFAULT_CHANNEL_LEAD,
  )
}

/** Persist one 外包负责人 look field (live). */
export function setChannelLeadLookField(
  workspaceId: string,
  field: 'shape' | 'color' | 'bodyColor' | 'eyeColor' | 'kitHat' | 'kitGlasses' | 'kitHeld',
  next: string,
): void {
  const value = next.trim()
  if (field === 'shape') {
    if (!SHAPE_IDS.has(value)) return
    patchChannelLead(workspaceId, { shape: value })
    return
  }
  if (field === 'color') {
    if (!COLOR_IDS.has(value)) return
    patchChannelLead(workspaceId, { color: value })
    return
  }
  if (field === 'bodyColor' || field === 'eyeColor') {
    patchChannelLead(workspaceId, { [field]: parseHexColor(value) })
    return
  }
  if (field === 'kitHat') {
    const pick = slotOrSticker(value, HAT_IDS)
    patchChannelLead(workspaceId, { kitHat: pick })
    return
  }
  if (field === 'kitGlasses') {
    const pick = slotOrSticker(value, GLASSES_IDS)
    patchChannelLead(workspaceId, { kitGlasses: pick })
    return
  }
  patchChannelLead(workspaceId, { kitHeld: slotOrSticker(value, HELD_IDS) })
}

/** Persist 外包负责人 ball size (0.8–1.2). */
export function setChannelLeadSize(workspaceId: string, size: number): void {
  const next = parseBallSize(size)
  if (readChannelLeadDressing(workspaceId).size === next) return
  patchChannelLead(workspaceId, { size: next })
}

/** Persist 外包负责人 nick (live). */
export function setChannelLeadNickname(workspaceId: string, nickname: string): void {
  const next = parseBossNickname(nickname)
  if (readChannelLeadDressing(workspaceId).nickname === next) return
  patchChannelLead(workspaceId, { nickname: next })
}

export {
  BALL_SIZE_MAX,
  BALL_SIZE_MIN,
  BALL_SIZE_STEP,
  BOSS_NICKNAME_MAX,
  PRESENCE_NS,
  stickerIdFromPick,
  stickerRef,
}
