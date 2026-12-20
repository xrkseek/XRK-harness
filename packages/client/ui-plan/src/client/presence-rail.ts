/**
 * Presence ball docking rails: composer card top edge (default) or conversation
 * header bottom edge when that chrome is visible. Drag is free while moving;
 * release snaps onto the nearer real seam. Blank hero hides the header — only
 * the composer rail exists (no synthetic top line through hero chrome).
 * Prefs are per-session — other sessions keep the default composer seat.
 */

import {
  FLOOR_DROP_EXTRA_PX,
  FLOOR_X,
  measurePresenceSoleInset,
  type FloorAlignResult,
} from './presence-floor-align.ts'

export type PresenceRailId = 'composer' | 'header'

/** Per-session map. Legacy global key {@link PRESENCE_RAIL_LEGACY_KEY} is ignored. */
export const PRESENCE_RAIL_STORAGE_KEY = 'xrk.presence.rail.bySession.v1'

/** Pre-session global key — do not read for placement (leaked across sessions). */
export const PRESENCE_RAIL_LEGACY_KEY = 'xrk.presence.rail.v1'

const MAX_SESSION_PREFS = 48

/** Magnet distance (px) for guide highlight + release snap preference. */
export const PRESENCE_RAIL_SNAP_PX = 56

/** Pointer travel before a press becomes a drag (keeps tap-bounce). */
export const PRESENCE_RAIL_DRAG_THRESHOLD_PX = 12

export type PresenceRailPrefs = {
  readonly rail: PresenceRailId
  /** Horizontal fraction of the rail width (0–1). Default {@link FLOOR_X}. */
  readonly xRatio: number
}

export const DEFAULT_PRESENCE_RAIL_PREFS: PresenceRailPrefs = {
  rail: 'composer',
  xRatio: FLOOR_X,
}

export function clampPresenceXRatio(value: number): number {
  if (!Number.isFinite(value)) return FLOOR_X
  return Math.min(0.92, Math.max(0.08, value))
}

function isDefaultPrefs(prefs: PresenceRailPrefs): boolean {
  return prefs.rail === 'composer'
    && Math.abs(prefs.xRatio - FLOOR_X) < 0.012
}

function normalizePrefs(raw: unknown): PresenceRailPrefs | null {
  if (raw == null || typeof raw !== 'object') return null
  const row = raw as Partial<PresenceRailPrefs>
  const rail = row.rail === 'header' ? 'header' : 'composer'
  return { rail, xRatio: clampPresenceXRatio(Number(row.xRatio)) }
}

type SessionRailStore = Record<string, PresenceRailPrefs>

function readSessionStore(): SessionRailStore {
  try {
    const raw = localStorage.getItem(PRESENCE_RAIL_STORAGE_KEY)
    if (raw == null || raw === '') return {}
    const parsed = JSON.parse(raw) as unknown
    if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: SessionRailStore = {}
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof id !== 'string' || id.length === 0) continue
      const prefs = normalizePrefs(value)
      if (prefs === null || isDefaultPrefs(prefs)) continue
      out[id] = prefs
    }
    return out
  } catch {
    return {}
  }
}

function writeSessionStore(store: SessionRailStore): void {
  try {
    // Drop the old global key so a prior Host session cannot leak into every chat.
    localStorage.removeItem(PRESENCE_RAIL_LEGACY_KEY)
    const keys = Object.keys(store)
    if (keys.length === 0) {
      localStorage.removeItem(PRESENCE_RAIL_STORAGE_KEY)
      return
    }
    let next = store
    if (keys.length > MAX_SESSION_PREFS) {
      const trimmed: SessionRailStore = {}
      for (const id of keys.slice(keys.length - MAX_SESSION_PREFS)) {
        const row = store[id]
        if (row !== undefined) trimmed[id] = row
      }
      next = trimmed
    }
    localStorage.setItem(PRESENCE_RAIL_STORAGE_KEY, JSON.stringify(next))
  } catch {
    /* private mode / quota — keep in-memory only */
  }
}

export function readPresenceRailPrefs(sessionId: string): PresenceRailPrefs {
  if (sessionId.trim() === '') return DEFAULT_PRESENCE_RAIL_PREFS
  const row = readSessionStore()[sessionId]
  return row ?? DEFAULT_PRESENCE_RAIL_PREFS
}

export function writePresenceRailPrefs(
  sessionId: string,
  prefs: PresenceRailPrefs,
): void {
  if (sessionId.trim() === '') return
  const store = readSessionStore()
  const next: PresenceRailPrefs = {
    rail: prefs.rail === 'header' ? 'header' : 'composer',
    xRatio: clampPresenceXRatio(prefs.xRatio),
  }
  if (isDefaultPrefs(next)) {
    delete store[sessionId]
  } else {
    // Re-insert so LRU trim keeps recently written sessions.
    delete store[sessionId]
    store[sessionId] = next
  }
  writeSessionStore(store)
}

/** One chrome seam the ball can dock onto. */
export type PresenceRailSeam = {
  readonly lineY: number
  readonly left: number
  readonly width: number
}

export type PresenceRailGeom = {
  /**
   * Conversation header bottom — only when that chrome is actually painted.
   * Blank hero uses `display:none` on the header; then this is null and drag
   * is single-rail (composer only).
   */
  readonly header: PresenceRailSeam | null
  readonly composer: PresenceRailSeam
}

/**
 * Measure real chrome seams. Hidden header → composer only (no fake top rail).
 */
export function measurePresenceRailGeom(
  header: HTMLElement | null,
  card: HTMLElement | null,
): PresenceRailGeom | null {
  if (card === null) return null
  const c = card.getBoundingClientRect()
  if (!(c.width > 0)) return null

  const composer: PresenceRailSeam = {
    lineY: c.top,
    left: c.left,
    width: c.width,
  }

  const headerRect = header !== null ? header.getBoundingClientRect() : null
  const headerVisible = headerRect !== null
    && headerRect.width > 0
    && headerRect.height > 0

  if (!headerVisible || headerRect === null) {
    return { header: null, composer }
  }

  return {
    header: {
      lineY: headerRect.bottom,
      left: headerRect.left,
      width: headerRect.width,
    },
    composer,
  }
}

/** Prefer composer when prefs remember header but chrome is gone (blank hero). */
export function resolvePresenceRail(
  preferred: PresenceRailId,
  geom: PresenceRailGeom,
): PresenceRailId {
  if (preferred === 'header' && geom.header === null) return 'composer'
  return preferred
}

/**
 * Pick the nearer real rail on release. Never leave the ball mid-air.
 */
export function pickPresenceRail(
  pointerY: number,
  geom: PresenceRailGeom,
): PresenceRailId {
  if (geom.header === null) return 'composer'
  const dHeader = Math.abs(pointerY - geom.header.lineY)
  const dComposer = Math.abs(pointerY - geom.composer.lineY)
  return dHeader <= dComposer ? 'header' : 'composer'
}

/** Guide highlight only — must not move the ball while dragging. */
export function presenceRailHot(
  pointerY: number,
  geom: PresenceRailGeom,
): PresenceRailId | null {
  if (geom.header === null) {
    const dist = Math.abs(pointerY - geom.composer.lineY)
    return dist <= PRESENCE_RAIL_SNAP_PX ? 'composer' : null
  }
  const dHeader = Math.abs(pointerY - geom.header.lineY)
  const dComposer = Math.abs(pointerY - geom.composer.lineY)
  const nearest = dHeader <= dComposer ? 'header' : 'composer'
  const dist = nearest === 'header' ? dHeader : dComposer
  return dist <= PRESENCE_RAIL_SNAP_PX ? nearest : null
}

export function xRatioOnRail(
  pointerX: number,
  rail: PresenceRailId,
  geom: PresenceRailGeom,
): number {
  const seam = rail === 'header' && geom.header !== null
    ? geom.header
    : geom.composer
  if (!(seam.width > 0)) return FLOOR_X
  return clampPresenceXRatio((pointerX - seam.left) / seam.width)
}

/**
 * Fixed viewport place so the stage sole rests on the chosen rail line.
 * Used for header rail and settle-after-drag (composer idle uses seat-local).
 */
export function computeRailFixedPlace(
  dock: HTMLElement,
  stage: HTMLElement,
  rail: PresenceRailId,
  geom: PresenceRailGeom,
  xRatio: number,
): FloorAlignResult {
  const stageRect = stage.getBoundingClientRect()
  const dockRect = dock.getBoundingClientRect()
  const soleInset = measurePresenceSoleInset(stage)
  const stageH = stageRect.height > 0 ? stageRect.height : dockRect.height
  const dockW = dockRect.width > 0 ? dockRect.width : stageRect.width
  const resolved = resolvePresenceRail(rail, geom)
  const seam = resolved === 'header' && geom.header !== null
    ? geom.header
    : geom.composer
  const ratio = clampPresenceXRatio(xRatio)
  // stage.bottom - soleInset + DROP = lineY
  const top = seam.lineY - stageH + soleInset + FLOOR_DROP_EXTRA_PX
  const left = seam.left + seam.width * ratio - dockW / 2
  return { left, top, soleInset }
}

export function applyRailFixedPlace(
  dock: HTMLElement,
  place: FloorAlignResult,
  options?: { readonly lift?: boolean },
): void {
  dock.style.position = 'fixed'
  dock.style.left = `${Math.round(place.left)}px`
  dock.style.top = `${Math.round(place.top)}px`
  dock.style.right = 'auto'
  dock.style.bottom = 'auto'
  dock.style.transform = options?.lift ? 'scale(1.045)' : 'none'
  dock.style.transformOrigin = '50% 70%'
  dock.dataset.floorPlaced = ''
  dock.dataset.railFixed = ''
  dock.style.setProperty('--dsh-presence-sole-inset', `${place.soleInset.toFixed(1)}px`)
}

/** Free-drag place: dock follows the grab point (no mid-drag rail snap). */
export function applyRailFreeDragPlace(
  dock: HTMLElement,
  stage: HTMLElement,
  clientX: number,
  clientY: number,
  offsetX: number,
  offsetY: number,
): void {
  const soleInset = measurePresenceSoleInset(stage)
  applyRailFixedPlace(
    dock,
    {
      left: clientX - offsetX,
      top: clientY - offsetY,
      soleInset,
    },
    { lift: true },
  )
}

export function clearRailFixedPlace(dock: HTMLElement): void {
  delete dock.dataset.railFixed
  dock.style.position = ''
  dock.style.transform = ''
  dock.style.transformOrigin = ''
  dock.style.transition = ''
}

export type PresenceGuideSegment = {
  readonly left: number
  readonly width: number
  readonly top: number
}

/**
 * Split a full-width seam guide around the dragging orb. EmotionBall stages are
 * mostly transparent — a line under the dock still shows through empty pixels,
 * so we leave a gap instead of relying on z-index alone.
 */
export function splitGuideAroundOrb(
  lineY: number,
  lineLeft: number,
  lineWidth: number,
  orb: { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number },
  padPx = 14,
): PresenceGuideSegment[] {
  if (!(lineWidth > 0)) return []
  const lineRight = lineLeft + lineWidth
  const crosses = lineY >= orb.top - 2 && lineY <= orb.bottom + 2
  if (!crosses) {
    return [{ left: lineLeft, width: lineWidth, top: lineY }]
  }
  const gapLeft = orb.left - padPx
  const gapRight = orb.right + padPx
  const parts: PresenceGuideSegment[] = []
  if (gapLeft > lineLeft + 2) {
    parts.push({ left: lineLeft, width: gapLeft - lineLeft, top: lineY })
  }
  if (gapRight < lineRight - 2) {
    parts.push({ left: gapRight, width: lineRight - gapRight, top: lineY })
  }
  return parts
}

export const HEADER_SEL = '[data-conversation-header]'

/** Conversation column / root — scopes header lookup for the PresenceDock seat. */
export function resolveConversationColumn(from: HTMLElement): HTMLElement | null {
  const hit = from.closest(
    '[data-conversation-root], [data-conversation], [data-workbench-main], main',
  )
  return hit instanceof HTMLElement ? hit : null
}

/** Resolve the conversation header from a PresenceDock seat (or document). */
export function resolveConversationHeader(from: HTMLElement): HTMLElement | null {
  const scope = resolveConversationColumn(from)
    ?? from.ownerDocument?.body
    ?? null
  if (scope === null) return null
  const hit = scope.querySelector(HEADER_SEL)
  return hit instanceof HTMLElement ? hit : null
}
