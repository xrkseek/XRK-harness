// ChatView: the default conversation view — one stable keyed parent list over
// final business Nodes, plus paging, pending steering and bottom-follow.
// Each row dispatches through 'conversation.chat.node'; ui-tool owns the
// tool-call renderer and its recursive root/subcall composition. A Host
// open-path refusal from the injected opener is an in-page dialog here.
//
// Scroll: when nested under `[data-conversation-scroll]` (active conversation
// column), that host is the scrollport and this view is flow content; when
// mounted alone (unit tests), `.scroll` owns overflow. Bottom-follow and
// prepend anchoring always target the resolved scrollport.
//
// Render economics: order changes only when rows enter, leave or move. Each
// ChatNodeSeat subscribes to one Node key, so Assistant deltas and Tool
// lifecycle updates replace only their own row without remounting it.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type {
  ChatSnapshot,
  PendingSubmission,
  QueuedMessage,
} from '@xrkseek/client-runtime/client'
import {
  formatAttachmentSummary,
  isNativeOpenUnavailableError,
  normalizeAttachmentId,
  speechFamilyKey,
  triggerBrowserOrShellDownload,
} from '@xrkseek/client-runtime/client'
import type { FileAttachmentRef, ImageAttachmentRef, ImageMediaType } from '@xrkseek/xrk-attachment'
import {
  Button,
  IconChevronDownOutlineRegular,
  isExpandFollowSuppressed,
  isSelectionScrollGestureActive,
  Modal,
  registerExpandScrollWriter,
  SHELL_KEYBOARD_ATTR,
} from '@xrkseek/client-ui-primitives'
import type { ChatViewSlotProps, RenderMessageFiles, RenderMessageImages } from '../contract/slots.ts'
import { PendingSteeringBubble, previewAttachmentsOf } from './MessageItem.tsx'
import {
  collectUserShapedSeqs, durableSteerPending, groupPendingByChrome,
  earliestAgentWorkId, hasLiveAgentWork, hasOpenTurn, isHistoricClosedTurn,
  latestTurnNumber, rowSteerIdentity, runningTurnStartTime,
  turnsAreSettled,
} from './pending-input-chrome.ts'
import { isAtFlowFloor, readingLineY, resolveActiveTurn } from './active-turn.ts'
import { shouldShowFlowWaiting, hasActiveTurnSurface } from './flow-waiting.ts'
import { shouldFollowContentGrowth } from './follow-growth.ts'
import { ChatNodeSeat, UserSendFlow } from './ChatNodeSeat.tsx'
import { ProcessGroupSeat } from './ProcessGroupSeat.tsx'
import { flowEntries } from '../conversation-nodes/process-groups.ts'
import {
  presentationPolicyFor,
  processGroupDeferred,
} from '../conversation-nodes/presentation-policy.ts'
import { ResubmitConfirm } from './ResubmitConfirm.tsx'
import {
  completeResubmitConfirm,
  getResubmitIntent,
  subscribeResubmitIntent,
} from './resubmit-intent.ts'
import { TurnNavigator } from './TurnNavigator.tsx'
import { mergeTurnRailItems, slideTurnRailWindow, type TurnRailItem } from './turn-rail-items.ts'
import { formatRunDuration } from './message-chrome.ts'
import { openerKeysFromRail, userRoundLabelKind } from './round-label.ts'
import { useSelectionEdgeScroll } from './use-selection-edge-scroll.ts'
import css from './ChatView.module.css'

/**
 * Stick-to-bottom hysteresis (asymmetric on purpose):
 * - ENTER: reclaim follow only when this close to the floor (harder to latch).
 * - LEAVE: drop follow once past this (easier to unpin than a single band).
 * A light flick that left the reader ~20px off the floor used to stay latched
 * at 24/24 and yank on the next stream/dock growth.
 */
const FOLLOW_ENTER_PX = 8
const FOLLOW_LEAVE_PX = 24
/** Chrome / active-turn "near floor" probes use the leave band. */
const FOLLOW_THRESHOLD = FOLLOW_LEAVE_PX

/** Next atBottom latch from distance-to-floor (viewport px). */
function followAtBottom(wasAtBottom: boolean, distance: number): boolean {
  if (wasAtBottom) return distance <= FOLLOW_LEAVE_PX + 1
  return distance <= FOLLOW_ENTER_PX + 1
}
/** Idle waiting copy pool (`turnStatus.0` …); one pick stays for the whole turn. */
const TURN_STATUS_PHRASES = [
  'turnStatus.0', 'turnStatus.1', 'turnStatus.2', 'turnStatus.3',
  'turnStatus.4', 'turnStatus.5', 'turnStatus.6', 'turnStatus.7',
  'turnStatus.8', 'turnStatus.9', 'turnStatus.10', 'turnStatus.11',
  'turnStatus.12', 'turnStatus.13', 'turnStatus.14', 'turnStatus.15',
] as const

/** Active column host when present; otherwise the view-local scroller. */
function scrollerOf(from: HTMLElement): HTMLElement {
  return (from.closest('[data-conversation-scroll]')) ?? from
}

/**
 * Overlay soft-keyboard band (mirrors ui-layout visual-viewport-keyboard;
 * value import across plugins is forbidden — keep the pure math local).
 */
function keyboardInsetPx(
  innerHeight: number,
  visualHeight: number,
  visualOffsetTop: number,
): number {
  const covered = innerHeight - visualHeight - visualOffsetTop
  if (!Number.isFinite(covered) || covered <= 0) return 0
  return Math.round(covered)
}

/** Smallest host turn cited by the turn-outline projection, if it is an array. */
function outlineEarliestTurn(outline: unknown): number | null {
  if (!Array.isArray(outline)) return null
  let earliest: number | null = null
  for (const raw of outline) {
    if (typeof raw !== 'object' || raw === null) continue
    const turn = (raw as { readonly turn?: unknown }).turn
    if (typeof turn !== 'number' || !Number.isSafeInteger(turn)) continue
    if (earliest === null || turn < earliest) earliest = turn
  }
  return earliest
}

interface PagingAnchor {
  /** Stable node/call identity, independent of boundary-spanning group keys. */
  key: string
  /** Row top relative to the scrollport after the latest user scroll. */
  top: number
}

/** Find an already-rendered settled row by its anchor identity.
 *
 * The attribute selector resolves in native code, matching how the e2e suite
 * locates the same rows. The old loop built a `NodeList` over every rendered
 * row and compared in JS, and `realizePendingJump` runs this from a layout
 * effect on every frame while a jump is armed — on a long transcript that was
 * an O(rows) JS scan per frame. `key` is always a `node:`/`call:` identity, so
 * quoting the value only needs `\` and `"`. */
function anchorElement(list: HTMLElement, key: string): HTMLElement | null {
  const quoted = key.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
  return list.querySelector<HTMLElement>(`[data-chat-anchor-key="${quoted}"]`)
}

/**
 * Turn owning the row at a scrollport line. Scroll frames are hot, so this
 * hit-tests the line first and falls back to one row scan when layout cannot
 * answer (jsdom, pre-paint); neither path queries per navigation item.
 * @param list - the ChatView list element.
 * @param line - viewport y of the reading line.
 * @returns the Turn number, or null when no loaded row covers the line.
 */
function turnAtLine(list: HTMLElement, line: number): number | null {
  const content = list.getBoundingClientRect()
  if (typeof document.elementsFromPoint === 'function' && content.width > 0) {
    for (const element of document.elementsFromPoint(content.left + content.width / 2, line)) {
      const row = element instanceof HTMLElement ? element.closest<HTMLElement>('[data-chat-turn]') : null
      const turn = Number(row?.dataset.chatTurn)
      if (row !== null && list.contains(row) && Number.isSafeInteger(turn)) return turn
    }
  }
  let found: number | null = null
  for (const row of list.querySelectorAll<HTMLElement>('[data-chat-turn]')) {
    if (row.getBoundingClientRect().top > line) break
    const turn = Number(row.dataset.chatTurn)
    if (Number.isSafeInteger(turn)) found = turn
  }
  return found
}

/** Row position in scrollport coordinates (viewport-independent). */
function flowTop(row: HTMLElement, scrollport: HTMLElement): number {
  return row.getBoundingClientRect().top - scrollport.getBoundingClientRect().top
}

/** Select a visible stable node/call identity, falling back only when layout
 * has not exposed a visible box yet. `viewport` lets the caller reuse the one
 * scrollport rect it already had to read instead of forcing a second layout. */
function pagingAnchor(
  list: HTMLElement,
  scrollport: HTMLElement,
  viewport: DOMRect = scrollport.getBoundingClientRect(),
): HTMLElement | null {
  const composer = scrollport.querySelector<HTMLElement>('[data-composer-seat]')
  const visibleBottom = composer?.getBoundingClientRect().top ?? viewport.bottom
  // One probe on the reading line (viewport.top + 1), where the reader's eye
  // enters the flow — the same single point DSH uses. Four points (top/third/
  // half/bottom) were tried to tolerate gaps between rows, but every probe is
  // a hit test that forces layout, and a miss still fell through to the sweep
  // below, so on a long transcript the scroll handler paid 4 hit tests plus a
  // full row scan per frame.
  if (typeof document.elementsFromPoint === 'function' && visibleBottom > viewport.top) {
    const content = list.getBoundingClientRect()
    const left = Math.max(viewport.left, content.left)
    const right = Math.min(viewport.right, content.right)
    const x = left + Math.max(0, right - left) / 2
    for (const element of document.elementsFromPoint(x, viewport.top + 1)) {
      const row = element instanceof HTMLElement
        ? element.closest<HTMLElement>('[data-chat-anchor-key]')
        : null
      if (row !== null && list.contains(row)) return row
    }
  }
  // Rows are laid out in document order, so their tops increase monotonically:
  // binary-search the first row whose bottom clears the reading line instead of
  // measuring every row. jsdom reports a zero rect for everything, which walks
  // to the end and returns `rows[0]` — exactly what the old full sweep returned.
  // `:not(:empty)` matches DSH's capturePosition sweep and this view's own
  // `.flowItem:empty { display: none }` rule: an empty keyed row still sits in
  // the DOM with a zero rect, and naming it as the anchor would restore the
  // reader to a row nothing paints.
  // Skip folded process bodies (`hidden="until-found"`) like DSH's probe.
  const rows = list.querySelectorAll<HTMLElement>(
    '[data-chat-anchor-key]:not(:empty):not([hidden]):not([hidden] *)',
  )
  let low = 0
  let high = rows.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (rows.item(middle).getBoundingClientRect().bottom > viewport.top) high = middle
    else low = middle + 1
  }
  const candidate = rows[low]
  if (candidate !== undefined && candidate.getBoundingClientRect().top < visibleBottom) {
    return candidate
  }
  return rows[0] ?? null
}

type ChatScrollPosition = NonNullable<ReturnType<ChatViewSlotProps['chatScroll']['read']>>

/** The row the last probe resolved under the reading edge. */
interface AnchorProbe {
  row: HTMLElement | null
}

/** Capture a reflow-resistant reader position from the current rendered window.
 *
 * A scroll tick usually stays inside the row that already straddles the
 * reading line, so the probe is remembered and reused: re-running the hit test
 * plus the monotonic row scan resolved the same element, and on a long
 * transcript that was a hit test, a `querySelector`, and four forced layout
 * reads per frame. Only a tick that crosses a row boundary re-probes. */
function scrollPosition(
  list: HTMLElement,
  scrollport: HTMLElement,
  probe?: AnchorProbe,
): ChatScrollPosition | null {
  const viewport = scrollport.getBoundingClientRect()
  const held = probe?.row ?? null
  if (held !== null && held.isConnected && list.contains(held)) {
    const heldKey = held.dataset.chatAnchorKey
    const rect = held.getBoundingClientRect()
    if (heldKey !== undefined && rect.bottom > viewport.top + 1 && rect.top <= viewport.top + 1) {
      return { anchorKey: heldKey, anchorTop: rect.top - viewport.top, scrollTop: scrollport.scrollTop }
    }
  }
  const row = pagingAnchor(list, scrollport, viewport)
  const anchorKey = row?.dataset.chatAnchorKey
  if (row === null || anchorKey === undefined) {
    if (probe !== undefined) probe.row = null
    return null
  }
  if (probe !== undefined) probe.row = row
  return {
    anchorKey,
    anchorTop: row.getBoundingClientRect().top - viewport.top,
    scrollTop: scrollport.scrollTop,
  }
}

/** First anchorable row in document order — the paging anchor.
 *
 * A prepend shifts every row by the same delta, so holding the first row still
 * keeps the reader's place with one selector and one rect, no hit test and no
 * row scan. `scrollPosition` keeps the viewport probe because a saved reading
 * position has to name the row the reader sees, not the top of the loaded
 * window; the two used to share one probe, which made paging pay for the
 * viewport semantics it never needed. */
function documentOrderAnchor(list: HTMLElement, scrollport: HTMLElement): PagingAnchor | null {
  const row = list.querySelector<HTMLElement>(
    '[data-chat-anchor-key]:not(:empty):not([hidden]):not([hidden] *)',
  )
  const key = row?.dataset.chatAnchorKey
  if (row === null || key === undefined) return null
  return { key, top: flowTop(row, scrollport) }
}

/** Host/OS refusal text for the file-open dialog; empty throws keep a locale fallback. */
function openFailureMessage(
  error: unknown,
  path: string,
  t: ChatViewSlotProps['t'],
): string {
  if (isNativeOpenUnavailableError(error)) {
    return t(isFolderOpenPath(path) ? 'fileOpen.remoteFolderUnavailable' : 'fileOpen.remoteUnavailable')
  }
  const message = error instanceof Error ? error.message : String(error)
  return message === ''
    ? t(isFolderOpenPath(path) ? 'fileOpen.folderUnknown' : 'fileOpen.unknown')
    : message
}

const IMAGE_MEDIA_TYPES = new Set<string>([
  'image/png', 'image/jpeg', 'image/webp', 'image/gif',
])

function isImageMediaType(value: string): value is ImageMediaType {
  return IMAGE_MEDIA_TYPES.has(value)
}

/** Read MIME from a blob:/data: object URL produced by resolveAttachment. */
async function probeObjectUrlMediaType(url: string): Promise<string> {
  if (url.startsWith('data:')) {
    const semi = url.indexOf(';')
    const comma = url.indexOf(',')
    const end = semi > 5 ? semi : (comma > 5 ? comma : -1)
    if (end > 5) return url.slice(5, end).trim().toLowerCase() || 'application/octet-stream'
    return 'application/octet-stream'
  }
  try {
    const res = await fetch(url)
    const type = (res.headers.get('content-type') ?? (await res.blob()).type).split(';')[0]?.trim().toLowerCase()
    return type && type.length > 0 ? type : 'application/octet-stream'
  } catch {
    return 'application/octet-stream'
  }
}

function filenameForAttachment(label: string, mediaType: string): string {
  const leaf = label.replace(/[\\/:*?"<>|]+/g, '_').trim()
  if (leaf.includes('.') && !leaf.startsWith('sha256:')) return leaf
  const ext = mediaType === 'text/markdown' || mediaType === 'text/x-markdown' ? 'md'
    : mediaType === 'application/pdf' ? 'pdf'
      : mediaType === 'text/plain' ? 'txt'
        : mediaType.startsWith('image/') ? (mediaType.split('/')[1] ?? 'bin')
          : 'bin'
  const base = leaf.startsWith('sha256:') ? leaf.slice(0, 20).replace(/[^\w.-]+/g, '_') : (leaf || 'attachment')
  return `${base}.${ext}`
}

/**
 * Prompt-RPC identities already rendered by durable user/steering nodes.
 * Host queue rows are not observed here: queued echoes live in QueueDock, and
 * steering echoes merge with the Host next-step row until the durable node lands
 * (DSH pendingInputs handoff).
 */
function messageEchoIds(data: {
  readonly source?: { readonly kind?: unknown; readonly rpcId?: unknown } | null
  readonly rpcId?: unknown
  readonly rpcIds?: unknown
  readonly messageId?: unknown
}): readonly string[] {
  const ids: string[] = []
  // Any speech source may carry the client echo id (Face stamps it on source).
  const source = data.source
  if (typeof source?.rpcId === 'string' && source.rpcId.length > 0) {
    ids.push(source.rpcId)
  } else if (typeof data.rpcId === 'string' && data.rpcId.length > 0) {
    ids.push(data.rpcId)
  }
  if (Array.isArray(data.rpcIds)) {
    for (const id of data.rpcIds) {
      if (typeof id === 'string' && id.length > 0 && !ids.includes(id)) ids.push(id)
    }
  }
  if (typeof data.messageId === 'string' && data.messageId.length > 0) ids.push(data.messageId)
  return ids
}

function observedRpcIds(
  order: readonly string[],
  nodes: ChatSnapshot['nodes'],
): ReadonlySet<string> {
  const observed = new Set<string>()
  for (const key of order) {
    const node = nodes.get(key)
    if (node === undefined || (node.kind !== 'user' && node.kind !== 'steering')) continue
    for (const id of messageEchoIds(node.data as Parameters<typeof messageEchoIds>[0])) {
      observed.add(id)
    }
  }
  return observed
}

/** Durable cover keyed by speech family (boss ≠ handoff). */
type StampedDurableCover = {
  readonly family: string
  readonly text: string
  readonly media: ReadonlySet<string>
  /** True when the durable carries a client echo rpcId (substring cover OK). */
  readonly stamped: boolean
}

/**
 * Reader text + media on durable user / 插话 rows.
 * Used to drop rpcId-less Host 「插队中」 ghosts after promote (admitId ≠ umsg)
 * and to optimistically hide a local echo twin once the durable bubble is
 * already painted — even when Face omitted the client echo stamp.
 * Cover is family-scoped so a boss durable cannot hide a pending handoff.
 * `stamped` marks rows that carry a client rpcId (substring cover allowed);
 * unstamped rows only exact-match so older same-body history does not wipe a
 * later legitimate pending.
 */
function durableBubbleCovers(
  order: readonly string[],
  nodes: ChatSnapshot['nodes'],
): readonly StampedDurableCover[] {
  const covers: StampedDurableCover[] = []
  for (const key of order) {
    const node = nodes.get(key)
    if (node === undefined || (node.kind !== 'user' && node.kind !== 'steering')) continue
    const data = node.data as Parameters<typeof messageEchoIds>[0] & {
      readonly content?: readonly unknown[]
      readonly source?: unknown
    }
    covers.push({
      family: speechFamilyKey(data.source),
      text: humanBubbleText(data),
      media: new Set(attachmentIdsOfContent(data.content ?? [])),
      stamped: messageEchoIds(data).length > 0,
    })
  }
  return covers
}

/** Host / echo pending covered by a durable bubble already in the window. */
function pendingCoveredByDurable(
  family: string,
  text: string,
  mediaIds: readonly string[],
  covers: readonly StampedDurableCover[],
): boolean {
  return covers.some((cover) => {
    if (cover.family !== family) return false
    const textHit = text !== ''
      && cover.text !== ''
      && (cover.text === text || (cover.stamped && cover.text.includes(text)))
    const mediaHit = mediaIds.length > 0
      && mediaIds.every((id) => cover.media.has(id))
    return textHit || mediaHit
  })
}

/** Skip model-only handles / captions — same reader rule as MessageItem. */
function isHiddenBubbleText(block: {
  readonly type?: string
  readonly text?: string
  readonly modelOnly?: boolean
}): boolean {
  if (block.type !== 'text' || typeof block.text !== 'string') return true
  if (block.modelOnly === true) return true
  const t = block.text.trim()
  return (
    /^\[文件附件 .+（sha256:[a-f0-9]+/u.test(t)
    || /^\[图\d+\s+sha256:[a-f0-9]+/u.test(t)
    || /^\[File '.+' \(\d+ bytes, sha256:[a-f0-9]+/u.test(t)
    || /^\[image omitted because this model accepts text only;/u.test(t)
  )
}

function humanBubbleText(data: { readonly content?: readonly unknown[] }): string {
  const parts: string[] = []
  for (const block of data.content ?? []) {
    if (block === null || typeof block !== 'object') continue
    const row = block as { type?: string; text?: string; modelOnly?: boolean }
    if (isHiddenBubbleText(row) || typeof row.text !== 'string') continue
    parts.push(row.text)
  }
  return parts.join('')
}

function attachmentIdsOfContent(content: readonly unknown[]): readonly string[] {
  const ids: string[] = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    const row = block as { type?: unknown; attachment?: { attachmentId?: unknown } }
    if (row.type !== 'image' && row.type !== 'file') continue
    const id = row.attachment?.attachmentId
    if (typeof id === 'string' && id.length > 0) ids.push(id)
  }
  return ids
}

/** Inbox can stamp the opener as `steering` when inject already started a step. */
/** Text of the earliest user opener in the window.
 *
 * Lifted out of `isOpenerDuplicateSteer`: that predicate used to rescan every
 * row on every call, and four `filter`/`some` passes over the transcript called
 * it once per row — O(n²) on every render, including every keystroke in the
 * composer. The opener is now found once per render and compared in O(1). */
function earliestOpenerText(
  rows: readonly { readonly kind: string; readonly data?: { readonly seq?: number; readonly time?: number; readonly content?: readonly unknown[] } }[],
): string {
  let earliestId = Number.POSITIVE_INFINITY
  let openerText = ''
  for (const row of rows) {
    if (row.kind !== 'user') continue
    const id = rowSteerIdentity(row.data)
    if (id === undefined) continue
    if (id < earliestId) {
      earliestId = id
      openerText = humanBubbleText(row.data ?? {})
    }
  }
  return openerText
}

function isOpenerDuplicateSteer(
  node: ReturnType<ChatSnapshot['nodes']['get']>,
  openerText: string,
): boolean {
  if (node === undefined || node.kind !== 'steering') return false
  const text = humanBubbleText(node.data as { readonly content?: readonly unknown[] })
  return text !== '' && openerText !== '' && openerText === text
}

function promptRpcId(node: ReturnType<ChatSnapshot['nodes']['get']>): string | undefined {
  // Mid-turn 插话 paints as `steering` — still carry the prompt echo id so
  // UserSendFlow / seenSendRpc can retire the local 「发送中」 twin.
  if (node === undefined || (node.kind !== 'user' && node.kind !== 'steering')) {
    return undefined
  }
  const ids = messageEchoIds(node.data as Parameters<typeof messageEchoIds>[0])
  return ids[0]
}

function hostTurnOf(node: NonNullable<ReturnType<ChatSnapshot['nodes']['get']>>): number | undefined {
  const location = node.location
  return location.kind === 'turn' || location.kind === 'step' ? location.turn.turn : undefined
}

function isLiveSteerRow(
  node: ReturnType<ChatSnapshot['nodes']['get']>,
  live: boolean,
  userSeqs: readonly number[],
  /**
   * `earliestAgentWorkId` for the window, not the rows: this predicate runs
   * once per row in the flow-tail scan, and re-deriving "did work land before
   * me" from the rows each time is what made that scan quadratic.
   */
  earliestAgentWork: number,
  latestTurn: number | null,
): boolean {
  if (node === undefined || (node.kind !== 'user' && node.kind !== 'steering')) return false
  const id = rowSteerIdentity(node.data as { readonly seq?: number; readonly time?: number })
  if (id === undefined) return false
  return durableSteerPending(
    node.kind, node.location, id, live, userSeqs,
    earliestAgentWork < id, latestTurn,
  )
}

/** One flow-tail pending input: local echo or Host-authoritative steering row. */
type PendingChatInput =
  | { readonly kind: 'echo'; readonly submission: PendingSubmission; readonly itemId?: QueuedMessage['id'] }
  | { readonly kind: 'steer'; readonly item: QueuedMessage; readonly submission?: PendingSubmission }

function pendingWithdrawId(input: PendingChatInput): QueuedMessage['id'] | undefined {
  return input.kind === 'steer' ? input.item.id : input.itemId
}

/**
 * Align local echo prose with Host queue text without blanking a typed body.
 * Same rule as runtime `preferQueueText` — image+text steers must keep prose
 * while Host `text` is briefly empty.
 */
function preferPendingText(local: string, host: string): string {
  if (host === local) return local
  if (host.trim() === '') return local
  if (local.trim() === '') return host
  return host
}

function hostContentHasMedia(content: readonly unknown[]): boolean {
  for (const block of content) {
    if (block === null || typeof block !== 'object' || !('type' in block)) continue
    const type = (block as { type?: unknown }).type
    if (type === 'image' || type === 'file') return true
  }
  return false
}

/** Append reader prose when Host blocks are media-only but the echo kept text. */
function withPendingReaderText(
  content: readonly unknown[],
  text: string,
): readonly unknown[] {
  if (text.trim() === '') return content
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    const row = block as { type?: unknown; text?: unknown; modelOnly?: unknown }
    if (row.type === 'text' && typeof row.text === 'string' && row.modelOnly !== true && row.text.trim() !== '') {
      return content
    }
  }
  return [...content, { type: 'text', text }]
}

function pendingInputContent(input: PendingChatInput): readonly unknown[] {
  // Host steer rows are authoritative for body text. Echo-only rows (pre-admit
  // / FIFO transcript) still paint from the local submission — Session patches
  // that text on accepted queue edit so it cannot lag the rewrite.
  if (input.kind === 'steer') return input.item.content
  return input.submission.text === '' ? [] : [{ type: 'text', text: input.submission.text }]
}

/** Face admit source from a Host queue row (handoff / seat / user). */
function pendingInputSource(input: PendingChatInput): unknown {
  return input.kind === 'steer' ? input.item.source : undefined
}

/** Shared empty tail so an idle flow keeps one stable `pendingInputs` identity. */
const NO_PENDING_INPUTS: readonly PendingChatInput[] = []

/** ProducedFiles opens the session workspace as `.`. */
function isFolderOpenPath(path: string): boolean {
  return path === '.'
}

function turnStatusPhrase(
  startTime: number | null,
  t: ChatViewSlotProps['t'],
): string {
  const seed = startTime ?? 0
  const index = ((seed % TURN_STATUS_PHRASES.length) + TURN_STATUS_PHRASES.length) % TURN_STATUS_PHRASES.length
  return t(TURN_STATUS_PHRASES[index]!)
}

/** Waiting episodes shorter than this stay label-only (no clock). */
const TURN_STATUS_CLOCK_AFTER_MS = 15_000

/**
 * Wall-clock start of the *current* waiting-line appearance, keyed by
 * sessionId. Lives outside React so a locale-seat change does not reset
 * the digits. Cleared when the line hides (tools / Think / settled) or
 * the view unmounts — the next appearance starts at 0, it does not keep
 * adding through a 10-minute tool loop.
 */
const waitingEpisodeStartedAt = new Map<string, number>()

/** Test seam: wipe every parked waiting-episode clock. */
export function resetWaitingEpisodeClocksForTests(): void {
  waitingEpisodeStartedAt.clear()
}

/**
 * Flow-tail waiting label (`turnStatus.*`). Yields once tools or a streaming
 * partial are the active surface; step gaps and steer waits keep it visible.
 * The phrase stays stable for the open turn; the clock measures this
 * waiting-line appearance from when it became visible (not wall time since
 * `turn/start`, and not the sum of earlier vacuums in the same turn).
 * Whole-turn duration belongs on the settled Ran-for footer.
 *
 * Permanently mounted: every token / step boundary flips `visible`. A
 * non-waiting episode parks the node with `hidden` (no layout slot), and the
 * per-second clock text is written straight into the DOM instead of
 * re-rendering the view. Locale seat changes reformat the digits already on
 * screen without restarting the episode.
 */
function TurnStatus({ visible, startTime, sessionId, t }: {
  /** Whether the flow tail is currently in a waiting vacuum. */
  visible: boolean
  /** Open turn's `turn/start` time — seeds the waiting phrase. */
  startTime: number | null
  /** Session that owns this flow — scopes the parked episode clock. */
  sessionId: string
  /** The owning view's locale seat. */
  t: ChatViewSlotProps['t']
}) {
  const phrase = useMemo(() => turnStatusPhrase(startTime, t), [startTime, t])
  const clockRef = useRef<HTMLSpanElement | null>(null)
  const clockShownRef = useRef(false)
  const elapsedRef = useRef(0)
  const [clockVisible, setClockVisible] = useState(false)
  // The clock only exists once this episode is long, so a label-only wait reads
  // as the bare phrase (its `textContent` feeds copy, tests and the `aria-live`
  // announcement). Once it is up, the per-second digits go straight to the node
  // instead of re-rendering this subtree each second.
  const hideClock = (): void => {
    if (!clockShownRef.current) return
    clockShownRef.current = false
    setClockVisible(false)
  }
  useEffect(() => {
    if (!visible) {
      waitingEpisodeStartedAt.delete(sessionId)
      hideClock()
      return
    }
    let startedAt = waitingEpisodeStartedAt.get(sessionId)
    if (startedAt === undefined) {
      startedAt = Date.now()
      waitingEpisodeStartedAt.set(sessionId, startedAt)
    }
    const tick = (): void => {
      const elapsed = Math.max(0, Date.now() - startedAt)
      elapsedRef.current = elapsed
      if (elapsed < TURN_STATUS_CLOCK_AFTER_MS) {
        hideClock()
        return
      }
      if (!clockShownRef.current) {
        clockShownRef.current = true
        setClockVisible(true)
        return
      }
      const node = clockRef.current
      if (node !== null) node.textContent = formatRunDuration(elapsed, t)
    }
    tick()
    const id = setInterval(tick, 1000)
    return () => { clearInterval(id) }
  }, [visible, sessionId, t])
  useEffect(() => () => {
    waitingEpisodeStartedAt.delete(sessionId)
  }, [sessionId])
  // Fill the node in the same frame it mounts, otherwise the first second shows
  // an empty clock.
  useLayoutEffect(() => {
    const node = clockRef.current
    if (clockVisible && node !== null) node.textContent = formatRunDuration(elapsedRef.current, t)
  }, [clockVisible, t])
  return (
    <div className={css.turnStatus} role="status" aria-live="polite" hidden={!visible}>
      {phrase}
      {clockVisible && <span ref={clockRef} className={css.turnStatusClock} aria-hidden />}
    </div>
  )
}

/**
 * The chat view slot entry: pure component over the composed props; each
 * ordered business Node crosses the keyed renderer seat.
 */
export function ChatView({
  useSession, useSessions, useStore, useProjection, renderSlot, sessionId, openFile, loadOlder, retryOpen, loadThrough, loadImage, inspectCall, chatScroll, forkAt, restoreAt, editAt, regenerateAt, deleteAt, withdrawSteer,
  fileMentions, loadAttachment, useToolsDefaultExpanded: _toolsDefaultExpanded, useTranscriptView, t,
}: ChatViewSlotProps) {
  // Work-details mode resolves to capability flags; renderers read the flags,
  // never the mode name (same shape DSH uses, one table row per mode).
  // `toolsDefaultExpanded` opens ToolRow details inside a run only — it must
  // not veto Standard/Compact auto-fold (that switch never promised that).
  const policy = presentationPolicyFor(useTranscriptView(value => value))
  const order = useSession(s => s.chat.order)
  const nodeStore = useSession(s => s.chat.nodes)
  const sessionRunning = useSession(s => s.running)
  const turnNavigationItems = useSession(s => s.chat.navigation.items())
  const turnOutline = useProjection('turnOutline')
  const timeline = useSession(s => s.chat.timeline)
  const railItems = useMemo(() => {
    const windowTurnStarts = timeline.turnOrder.filter(
      turn => timeline.turns.get(turn)?.start !== undefined,
    )
    return mergeTurnRailItems(turnNavigationItems, turnOutline, windowTurnStarts)
  }, [turnNavigationItems, turnOutline, timeline])
  const roundByTurn = useMemo(() => {
    const map = new Map<number, number>()
    for (const item of railItems) map.set(item.turn, item.round)
    return map
  }, [railItems])
  const openerKeyByTurn = useMemo(() => openerKeysFromRail(railItems), [railItems])
  const inbox = useSession(s => s.queue)
  // Stable during token deltas — seats observe node content themselves.
  const runningCallCount = useSession(s => s.runningCalls.length)
  const turnSurfaceActive = useSession(s =>
    hasActiveTurnSurface(s.partial, s.runningCalls.length, s.chat.timeline))
  const runningTurnStart = useSession(s => runningTurnStartTime(s.chat.timeline))
  const turnOpen = useSession(s => hasOpenTurn(s.chat.timeline))
  const turnsSettled = useSession(s => turnsAreSettled(s.chat.timeline))
  const latestTurn = useSession(s => latestTurnNumber(s.chat.timeline))
  // Workspace root off the session list row: path summaries display relative to it.
  const cwd = useSessions(s => s.byId[sessionId]?.cwd)
  const running = useSession(s => s.running)
  const openState = useSession(s => s.openState)
  const openError = useSession(s => s.openError)
  const hasMore = useSession(s => s.hasMore)
  const loadingOlder = useSession(s => s.loadingOlder)
  // The outline's first round is already on screen (its turn/start is in the
  // window). hasMore can still be set for preamble events the chat never
  // paints — don't offer 「加载更早」 there.
  const historyHead = railItems[0]
  const historyAtHead = historyHead?.anchor.kind === 'loaded'
    && timeline.turns.get(historyHead.turn)?.start !== undefined
    && outlineEarliestTurn(turnOutline) === historyHead.turn
  const selectedCallId = useStore(s => s.selection?.callId)
  const [fileOpenError, setFileOpenError] = useState<{
    path: string
    message: string
    retryable: boolean
  } | null>(null)
  const [fileOpenBusy, setFileOpenBusy] = useState(false)
  /** Host attachment id open → lightbox (not better-sidebar). */
  const [attachmentPreview, setAttachmentPreview] = useState<ImageAttachmentRef | null>(null)
  const resubmitIntent = useSyncExternalStore(subscribeResubmitIntent, getResubmitIntent, getResubmitIntent)
  const resubmitOpen = resubmitIntent !== null && resubmitIntent.sessionId === sessionId
  // Modal keeps mounting through its exit animation after intent clears. Freeze
  // the copy while open so Cancel on delete/regenerate never flashes the
  // edit-resubmit wording (undefined kind used to fall through there).
  const resubmitCopyRef = useRef<{
    title: string
    description: string
    mode: 'three-way' | 'confirm'
    primaryLabel: string
  } | null>(null)
  if (resubmitOpen && resubmitIntent !== null) {
    const kind = resubmitIntent.kind
    const restore = kind === 'restore'
    resubmitCopyRef.current = {
      title: t(
        kind === 'delete'
          ? 'message.delete.title'
          : kind === 'regenerate'
            ? 'message.regenerate.title'
            : restore
              ? 'message.restore.title'
              : 'message.resubmit.title',
      ),
      description: t(
        kind === 'delete'
          ? 'message.delete.description'
          : kind === 'regenerate'
            ? 'message.regenerate.description'
            : restore
              ? 'message.restore.description'
              : 'message.resubmit.description',
      ),
      mode: restore ? 'confirm' : 'three-way',
      primaryLabel: restore ? t('message.restore.confirm') : t('message.resubmit.keepFiles'),
    }
  }
  const resubmitCopy = resubmitCopyRef.current
  // Close/retry must ignore a settlement that started before the latest
  // gesture; otherwise a cancelled in-flight refusal reopens the dialog.
  const fileOpenRequest = useRef(0)

  const requestOpenFile = useCallback((path: string) => {
    const attachmentId = normalizeAttachmentId(path)
    if (attachmentId !== undefined) {
      // Host attachments share one store: resolveImage === resolveAttachment.
      // Always probing as image/png opened MD/docs in a broken lightbox.
      const id = ++fileOpenRequest.current
      setFileOpenError(null)
      setFileOpenBusy(true)
      const label = formatAttachmentSummary(attachmentId)
      const fileRef = {
        attachmentId: attachmentId as FileAttachmentRef['attachmentId'],
        name: label,
        bytes: 1,
      } satisfies FileAttachmentRef
      const load = loadAttachment ?? ((attachment: FileAttachmentRef) => loadImage({
        attachmentId: attachment.attachmentId as ImageAttachmentRef['attachmentId'],
        mediaType: 'image/png',
        bytes: 1,
        width: 1,
        height: 1,
        name: attachment.name,
      }))
      void load(fileRef).then(
        async (url) => {
          if (id !== fileOpenRequest.current) return
          const mediaType = await probeObjectUrlMediaType(url)
          if (isImageMediaType(mediaType)) {
            setAttachmentPreview({
              attachmentId: attachmentId as ImageAttachmentRef['attachmentId'],
              mediaType,
              bytes: 1,
              width: 1,
              height: 1,
              name: label,
            })
            setFileOpenBusy(false)
            return
          }
          triggerBrowserOrShellDownload(url, filenameForAttachment(label, mediaType))
          setFileOpenBusy(false)
        },
        (error: unknown) => {
          if (id !== fileOpenRequest.current) return
          setFileOpenError({
            path,
            message: openFailureMessage(error, path, t),
            retryable: true,
          })
          setFileOpenBusy(false)
        },
      )
      return
    }
    const id = ++fileOpenRequest.current
    setFileOpenBusy(true)
    void openFile(path).then(
      () => {
        if (id !== fileOpenRequest.current) return
        setFileOpenError(null)
        setFileOpenBusy(false)
      },
      (error: unknown) => {
        if (id !== fileOpenRequest.current) return
        setFileOpenError({
          path,
          message: openFailureMessage(error, path, t),
          retryable: !isNativeOpenUnavailableError(error),
        })
        setFileOpenBusy(false)
      },
    )
  }, [loadAttachment, loadImage, openFile, t])

  const closeAttachmentPreview = useCallback(() => {
    setAttachmentPreview(null)
  }, [])

  const closeFileOpenError = useCallback(() => {
    fileOpenRequest.current += 1
    setFileOpenError(null)
    setFileOpenBusy(false)
  }, [])

  const pendingSteering = useMemo(
    () => inbox.filter(item => item.placement === 'steering'),
    [inbox],
  )
  const pendingSubmissions = useSession(s => s.pendingSubmissions)
  // One pass over the local echoes: `observed` is the durable user/steering
  // rpcIds already painted by their own row, `local` is the transcript-paintable
  // set (queued follow-ups paint in QueueDock), `localIds` keeps every
  // non-queued address, and `previews` keeps every live echo addressable so a
  // Host steering row can borrow its blob previews after its echo retired.
  //
  // Do **not** memoize on `order` / `nodeStore`: the store identity never
  // changes and order arrays are reused across content-only upserts, so a memo
  // keyed on them kept a stale `observed` set — durable already painted while
  // the echo / Host row still showed 「插队中」(假插队 until refresh).
  const observedDurable = observedRpcIds(order, nodeStore)
  const bubbleCovers = durableBubbleCovers(order, nodeStore)
  const echoBook = (() => {
    const local = new Map<string, PendingSubmission>()
    const localIds = new Set<string>()
    const previews = new Map<string, PendingSubmission>()
    if (pendingSubmissions.length === 0) return { local, localIds, previews }
    for (const submission of pendingSubmissions) {
      if (submission.placement === 'queued') continue
      localIds.add(submission.requestId)
      previews.set(submission.requestId, submission)
      if (observedDurable.has(submission.requestId)) continue
      // Optimistic: durable bubble already paints the same body → hide the
      // echo twin even when rpcId stamp lagged (假插话 dashed 「插队中」).
      if (submission.text !== '' && pendingCoveredByDurable(
        speechFamilyKey(undefined),
        submission.text,
        [],
        bubbleCovers,
      )) {
        continue
      }
      local.set(submission.requestId, submission)
    }
    return { local, localIds, previews }
  })()
  // A Host steering row outlives its echo: the durable node lands, the echo
  // retires a frame later, and the row is still mirrored meanwhile. Pending
  // bubbles must never resolve a durable ref there — before `user/message`
  // reaches the log that read is unauthorized, and one refusal is pinned as a
  // failed thumbnail until the row leaves. So hold the echo's blob previews for
  // exactly the rows the Host is mirroring; they are dropped with the row.
  const previewMemory = useRef(new Map<string, PendingSubmission>())
  const steeringPreviews = (() => {
    const memory = previewMemory.current
    const live = new Set<string>()
    for (const item of pendingSteering) {
      const rpcId = item.rpcId
      if (rpcId === undefined) continue
      live.add(rpcId)
      const echo = echoBook.previews.get(rpcId)
      if (echo !== undefined) memory.set(rpcId, echo)
    }
    for (const key of [...memory.keys()]) if (!live.has(key)) memory.delete(key)
    return memory
  })()
  // Merge Host next-step with local echoes by rpcId so one bubble stays mounted
  // through admit→claim→durable (prefer echo; steer echoes keep 「插队中」).
  const pendingInputs = ((): readonly PendingChatInput[] => {
    const { local, localIds } = echoBook
    if (local.size === 0 && localIds.size === 0 && pendingSteering.length === 0) {
      return NO_PENDING_INPUTS
    }
    const consumed = new Set<string>()
    const pending: PendingChatInput[] = []
    for (const item of pendingSteering) {
      const rpcId = item.rpcId
      if (rpcId !== undefined && observedDurable.has(rpcId)) continue
      if (rpcId === undefined) {
        // Durable already owns this body; rpcId-less Host row is a ghost
        // 「插队中」 (promote remints messageId so acceptDurable id-match
        // misses). Optimistic: unstamped durables exact-cover too — a normal
        // send must not leave a dashed 「插话」 twin beside the real bubble.
        // Coalesced stamped steers may substring-cover each admit body.
        // Image-only admits have empty `text` — cover by attachment id.
        const family = speechFamilyKey(item.source)
        const mediaIds = attachmentIdsOfContent(item.content)
        if (pendingCoveredByDurable(family, item.text, mediaIds, bubbleCovers)) continue
        pending.push({ kind: 'steer', item })
        continue
      }
      const submission = local.get(rpcId)
      if (submission !== undefined) {
        consumed.add(rpcId)
        // Prefer Host text when non-empty (edit rewrite). Never blank a typed
        // echo — that painted image+text 「插队中」 as image-only.
        const text = preferPendingText(submission.text, item.text)
        const aligned = text === submission.text ? submission : { ...submission, text }
        // Multimedia Host rows keep block identity (image/file + handle). Paint
        // them as steer with echo blob previews so coalesce groups flatMap full
        // content instead of text-only echoes.
        if (hostContentHasMedia(item.content)) {
          pending.push({
            kind: 'steer',
            item: {
              ...item,
              text,
              content: withPendingReaderText(item.content, text) as QueuedMessage['content'],
            },
            submission: aligned,
          })
          continue
        }
        pending.push({ kind: 'echo', submission: aligned, itemId: item.id })
        continue
      }
      if (localIds.has(rpcId)) continue
      // Host listed a rpcId that never matched the durable stamp — still drop
      // when the durable bubble already shows the same body (optimistic).
      if (pendingCoveredByDurable(
        speechFamilyKey(item.source),
        item.text,
        attachmentIdsOfContent(item.content),
        bubbleCovers,
      )) {
        continue
      }
      const preview = steeringPreviews.get(rpcId)
      pending.push({
        kind: 'steer',
        item,
        ...(preview === undefined ? {} : { submission: preview }),
      })
    }
    for (const [rpcId, submission] of local) {
      if (consumed.has(rpcId)) continue
      // Prefer rpcId handoff; text cover already filtered `echoBook.local`.
      if (observedDurable.has(rpcId)) continue
      pending.push({ kind: 'echo', submission })
    }
    return pending
  })()
  // 插队中 follows Host `running` (same latch as Stop). Draining tools after
  // cancel must not keep follow-ups painted as 插队.
  const agentLive = running
  // NOTE: none of this may be memoised on `nodeStore`/`order`. The node store
  // is a mutable class instance whose identity never changes, and the builder
  // deliberately reuses `order` arrays when their contents match, so both are
  // stable across content updates — a memo keyed on them would keep rendering
  // the first transcript it ever saw. The work below is cheap now that each
  // pass is O(n) instead of O(n²); correctness beats a cache that cannot see
  // the update.
  const chatRows = [...nodeStore.values()]
  // The earliest opener is found once; `isOpenerDuplicateSteer` used to rescan
  // every row for it on every call, which is what made these passes quadratic.
  const openerText = earliestOpenerText(chatRows)
  const userSeqs = collectUserShapedSeqs(
    chatRows.filter(node => !isOpenerDuplicateSteer(node, openerText)),
    latestTurn,
  )
  const hasUserOpener = chatRows.some(node =>
    node.kind === 'user'
    && !isOpenerDuplicateSteer(node, openerText)
    && !isHistoricClosedTurn(node.location, latestTurn))
  // Ctrl+Enter flush of 排队 is 插队 once a real user opener exists and the
  // agent is live. Steering-only leftovers (closed-parent subagent notices)
  // must not latch the pending chrome. Prior 轮次 assistant/tool rows are
  // not this flight — otherwise a new send flashes 「发送中」.
  const hasAgentWork = hasLiveAgentWork(chatRows, latestTurn)
  const steerPendingChrome = agentLive && (hasUserOpener || hasAgentWork)
  // Every `isLiveSteerRow` below asks whether agent work landed before its row.
  // One pass answers all of them: the predicate compares against this id
  // instead of rescanning the window per row.
  const earliestAgentWork = earliestAgentWorkId(chatRows, latestTurn)
  // Turn body (opener + assistant so far) → waiting → 插队 cluster.
  let trailingSteerAt = order.length
  for (let i = order.length - 1; i >= 0; i--) {
    const node = nodeStore.get(order[i]!)
    // `steerPendingChrome`, not raw `running`: after every turn has closed the
    // Host may still report running while tools drain, and a late steer (or a
    // subagent notice past the last turn end) must not keep the trailing
    // cluster alive. Same latch the pending-input chrome below already uses.
    if (isLiveSteerRow(node, steerPendingChrome, userSeqs, earliestAgentWork, latestTurn)) {
      trailingSteerAt = i
      continue
    }
    break
  }
  const bodyOrder = order.slice(0, trailingSteerAt).filter(key => (
    !isOpenerDuplicateSteer(nodeStore.get(key), openerText)
  ))
  const trailingSteerOrder = order.slice(trailingSteerAt).filter(key => (
    !isOpenerDuplicateSteer(nodeStore.get(key), openerText)
  ))
  let skippedTrailingRunningStep = false
  let lastDurableKey: string | null = null
  for (let i = order.length - 1; i >= 0; i--) {
    const key = order[i]!
    const node = nodeStore.get(key)
    if (node === undefined) continue
    if (isLiveSteerRow(node, steerPendingChrome, userSeqs, earliestAgentWork, latestTurn)) continue
    if (node.kind === 'assistant-step' && (node.data as { status?: string }).status === 'running') {
      skippedTrailingRunningStep = true
      continue
    }
    lastDurableKey = key
    break
  }
  const lastDurable = lastDurableKey === null ? undefined : nodeStore.get(lastDurableKey)
  const nextSendRound = railItems.length === 0
    ? 1
    : (railItems[railItems.length - 1]?.round ?? railItems.length) + 1
  // Live-turn latch without Host `running`: pause clears running but the
  // opener/agent work is still this flight — keep real steers as 「插队中」.
  // Yielded / closed turns have neither opener nor agent work → idle send.
  const liveTurnChrome = hasUserOpener || hasAgentWork
  const pendingGroups = useMemo(
    () => groupPendingByChrome(pendingInputs, (input) => {
      if (input.kind === 'steer' || input.submission.placement === 'steering') {
        return liveTurnChrome ? 'steer' : 'send'
      }
      // Live-turn transcript follow-ups (FIFO claim, or pause with running
      // cleared) park BELOW waiting so a later send does not flip them from
      // the send column into the steer cluster (vanish → waiting-only flash).
      // Idle first-send has no live turn → stays send above waiting.
      if (liveTurnChrome && input.submission.placement === 'transcript') {
        return 'steer'
      }
      return 'send'
    }),
    [pendingInputs, liveTurnChrome],
  )
  // First-turn injects land before the human user/message. When the window
  // still has no context rows, keep a same-height header under the echo so
  // the bubble does not drop when the log write lands. Later turns often
  // skip inject — do not paint a phantom row there.
  const renderMessageImages = useCallback<RenderMessageImages>(
    owner => renderSlot('conversation.message.images', { ...owner, loadImage }),
    [loadImage, renderSlot],
  )
  const renderMessageFiles = useCallback<RenderMessageFiles>(
    owner => renderSlot('conversation.message.files', owner),
    [renderSlot],
  )

  const listRef = useRef<HTMLDivElement | null>(null)
  const columnRef = useRef<HTMLDivElement | null>(null)
  const conversationScroller = useCallback((): HTMLElement | null => {
    const local = listRef.current
    return local === null ? null : scrollerOf(local)
  }, [])
  useSelectionEdgeScroll(conversationScroller)
  const atBottomRef = useRef(true)
  const [atBottom, setAtBottom] = useState(true)
  const [activeTurn, setActiveTurn] = useState<number | null>(
    () => turnNavigationItems.at(-1)?.turn ?? null,
  )
  const railWindow = useMemo(
    () => slideTurnRailWindow(railItems, activeTurn),
    [railItems, activeTurn],
  )
  /** Last position delivered or written on the main thread. */
  const observedTopRef = useRef(0)
  /** Paging anchor: semantic row/position at click, updated by reader scrolls
   * while the request is pending and restored after the prepend lands. */
  const anchorRef = useRef<PagingAnchor | null>(null)
  /** Last row resolved under the reading edge; reused while it still straddles it. */
  const anchorProbeRef = useRef<AnchorProbe>({ row: null })
  /** Unloaded-rail jump waiting for its turn/start seq to enter the window. */
  const pendingJumpRef = useRef<{ turn: number; seq: number } | null>(null)
  const jumpRepageHeadRef = useRef<number | null>(null)
  const jumpLandedRef = useRef(false)
  const [busyJumpTurn, setBusyJumpTurn] = useState<number | null>(null)
  /** Bumped when a loadThrough completion settles, after its last page's commit. */
  const [jumpSettleTick, setJumpSettleTick] = useState(0)
  const firstSeqRef = useRef<number | null>(null)
  const openedRef = useRef(false)
  const lastKeyRef = useRef<string | null>(null)
  const lastSteeringIdRef = useRef<string | null>(null)
  /** Flow tip signature — follow-scroll only when this moves, never on a
   *  scroll-driven at-bottom chrome re-render (which would snap inertial
   *  scrolls the rest of the way to the floor). */
  const followSigRef = useRef<string | null>(null)

  const firstKey = order[0]
  const firstSeq = firstKey === undefined ? null : nodeStore.get(firstKey)?.anchorSeq ?? null
  const lastKey = order.at(-1) ?? null
  const lastNode = lastKey === null ? undefined : nodeStore.get(lastKey)
  const pendingSendCount = pendingGroups.reduce(
    (n, group) => n + (group.chrome === 'send' ? group.items.length : 0),
    0,
  )
  const showFlowWaiting = shouldShowFlowWaiting({
    running,
    pendingSendCount,
    tailKind: lastDurable?.kind,
    turnSurfaceActive,
    runningCallCount,
    skippedTrailingRunningStep,
    turnsSettled,
  })
  const lastPending = pendingInputs[pendingInputs.length - 1]
  const lastSteeringId = lastPending === undefined
    ? null
    : lastPending.kind === 'steer'
      ? (lastPending.item.rpcId ?? lastPending.item.id)
      : lastPending.submission.requestId
  const lastSubmissionId = lastPending?.kind === 'echo' ? lastPending.submission.requestId : null
  const followSig = `${openState}:${firstSeq}:${lastKey}:${order.length}:${running ? 1 : 0}:${lastSteeringId ?? ''}:${lastSubmissionId ?? ''}`

  const syncActiveTurn = useCallback((): void => {
    const local = listRef.current
    if (local === null || railItems.length === 0) {
      setActiveTurn(null)
      return
    }
    const el = scrollerOf(local)
    const next = resolveActiveTurn({
      readingTurn: turnAtLine(local, readingLineY(el)),
      offeredTurns: railItems.map(item => item.turn),
      loadedTurns: railItems.flatMap(item => (
        item.anchor.kind === 'loaded' ? [item.turn] : []
      )),
      atFlowFloor: isAtFlowFloor(local, el, FOLLOW_THRESHOLD),
    })
    setActiveTurn(current => current === next ? current : next)
  }, [railItems])

  const activeTurnRef = useRef<(() => void) | null>(null)
  const activeFrameRef = useRef<number | null>(null)
  const scheduleActiveTurn = useCallback((): void => {
    if (activeFrameRef.current !== null) return
    if (typeof requestAnimationFrame === 'undefined') {
      syncActiveTurn()
      return
    }
    activeFrameRef.current = requestAnimationFrame(() => {
      activeFrameRef.current = null
      syncActiveTurn()
    })
  }, [syncActiveTurn])

  useEffect(() => () => {
    if (activeFrameRef.current !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(activeFrameRef.current)
    }
  }, [])

  activeTurnRef.current = scheduleActiveTurn

  useLayoutEffect(() => {
    scheduleActiveTurn()
  }, [scheduleActiveTurn])

  const lastScrollHeightRef = useRef(0)

  const toBottom = (el: HTMLElement): void => {
    anchorRef.current = null
    el.scrollTop = el.scrollHeight
    observedTopRef.current = el.scrollTop
    lastScrollHeightRef.current = el.scrollHeight
    atBottomRef.current = true
    setAtBottom(true)
    chatScroll.save(null)
    setActiveTurn(railItems.at(-1)?.turn ?? null)
  }

  const landOnRowRef = useRef<(local: HTMLElement, el: HTMLElement, row: HTMLElement, turn: number) => void>(
    () => {},
  )
  landOnRowRef.current = (local, el, row, turn) => {
    el.scrollTop += flowTop(row, el) - 24
    observedTopRef.current = el.scrollTop
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    const isAtBottom = followAtBottom(false, distance)
    atBottomRef.current = isAtBottom
    setAtBottom(isAtBottom)
    setActiveTurn(turn)
    const position = isAtBottom ? null : scrollPosition(local, el, anchorProbeRef.current)
    if (isAtBottom) chatScroll.save(null)
    else if (position !== null) chatScroll.save(position)
  }

  /**
   * Land the pending jump once its Turn has a rendered anchor row; false
   * while it must keep waiting. Mid-jump landings (`settle` false) keep the
   * jump armed; the settling call clears it.
   */
  const realizePendingJump = (local: HTMLElement, el: HTMLElement, settle: boolean): boolean => {
    const pending = pendingJumpRef.current
    if (pending === null) return true
    const item = railItems.find(candidate => candidate.turn === pending.turn)
    if (item === undefined || item.anchor.kind !== 'loaded') return false
    const row = anchorElement(local, item.anchor.key)
    if (row === null) return false
    if (settle) {
      pendingJumpRef.current = null
      setBusyJumpTurn(null)
      const held = anchorRef.current
      const landedEarlier = jumpLandedRef.current
      jumpLandedRef.current = false
      anchorRef.current = null
      // Re-land unless a mid-land already parked on a *different* row (reader
      // moved the paging anchor). held=null after a busy-flip must still land:
      // that clear is not a reader move.
      if (!landedEarlier || held === null || held.key === item.anchor.key) {
        landOnRowRef.current(local, el, row, pending.turn)
      }
      return true
    }
    landOnRowRef.current(local, el, row, pending.turn)
    jumpLandedRef.current = true
    anchorRef.current = { key: item.anchor.key, top: flowTop(row, el) }
    return true
  }

  useLayoutEffect(() => {
    const local = listRef.current
    /* v8 ignore next -- ref-null guard: React attaches the ref before layout effects run. */
    if (local === null) return
    const el = scrollerOf(local)
    // Open completed: jump to the bottom once — unless a scroll position
    // survives from a previous mount (view-tab switch away and back), which
    // is restored instead of snapping the reader back to the floor.
    if (openState === 'open' && !openedRef.current) {
      openedRef.current = true
      const saved = chatScroll.read()
      if (saved === null) {
        toBottom(el)
      } else {
        el.scrollTop = saved.scrollTop
        const row = anchorElement(local, saved.anchorKey)
        if (row !== null) el.scrollTop += flowTop(row, el) - saved.anchorTop
        observedTopRef.current = el.scrollTop
        const distance = el.scrollHeight - el.scrollTop - el.clientHeight
        const isAtBottom = followAtBottom(false, distance)
        atBottomRef.current = isAtBottom
        setAtBottom(isAtBottom)
        const normalized = isAtBottom ? null : scrollPosition(local, el, anchorProbeRef.current)
        if (isAtBottom) chatScroll.save(null)
        else if (normalized !== null) chatScroll.save(normalized)
      }
      firstSeqRef.current = firstSeq
      lastKeyRef.current = lastKey
      lastSteeringIdRef.current = lastSteeringId
      followSigRef.current = followSig
      return
    }
    // Prepend (head seq decreased): preserve the same settled row at the
    // position established by the reader's latest scroll. This excludes
    // unrelated tail/composer growth while the request was in flight.
    if (anchorRef.current !== null && firstSeq !== null && firstSeqRef.current !== null && firstSeq < firstSeqRef.current) {
      const anchor = anchorRef.current
      anchorRef.current = null
      const row = anchorElement(local, anchor.key)
      if (row !== null) el.scrollTop += flowTop(row, el) - anchor.top
      observedTopRef.current = el.scrollTop
      // A jump chunk lands here: scroll to the target once its rows exist;
      // until then keep holding the reader's row for the next chunk.
      if (!realizePendingJump(local, el, false) && row !== null) {
        anchorRef.current = { key: anchor.key, top: flowTop(row, el) }
      }
      firstSeqRef.current = firstSeq
      /* v8 ignore next -- ?? arm: a prepend adds nodes, so the flow list here is never empty. */
      lastKeyRef.current = lastKey
      lastSteeringIdRef.current = lastSteeringId
      followSigRef.current = followSig
      return
    }
    firstSeqRef.current = firstSeq
    // Own words must be visible: a new trailing user node force-scrolls
    // (send lives in the composer, so arrival is detected here, not armed there).
    const appendedUser = lastKey !== lastKeyRef.current && lastNode?.kind === 'user'
    const appendedSteering = lastSteeringId !== null && lastSteeringId !== lastSteeringIdRef.current
    const tipMoved = followSigRef.current !== followSig
    lastKeyRef.current = lastKey
    lastSteeringIdRef.current = lastSteeringId
    followSigRef.current = followSig
    // Follow new flow content while pinned; do NOT re-pin on every render
    // merely because atBottomRef is true (scroll threshold → setState → snap).
    // Selection drag owns the port — never yank the highlight under the finger.
    if (
      !isSelectionScrollGestureActive()
      && (appendedUser || appendedSteering || (tipMoved && atBottomRef.current))
    ) {
      toBottom(el)
      return
    }
    // A jump whose target committed outside the anchored-prepend path lands here.
    if (pendingJumpRef.current !== null) realizePendingJump(local, el, false)
  })

  const onScrollRef = useRef(() => {})
  onScrollRef.current = () => {
    const local = listRef.current
    /* v8 ignore next -- ref-null guard: the handler only fires while mounted. */
    if (local === null) return
    const el = scrollerOf(local)
    // Reader input = delivered top that diverges from the observed-top ledger
    // (every programmatic write records itself there). Wheel / touch /
    // scrollbar / keyboard all share that test — no per-device listeners.
    const floor = Math.max(0, el.scrollHeight - el.clientHeight)
    const distance = floor - el.scrollTop
    const movedByReader = Math.abs(el.scrollTop - Math.min(observedTopRef.current, floor)) > 0.5
    const selecting = isSelectionScrollGestureActive()
    // A deliberate upward scroll past the enter band unpins at once: the leave
    // band only absorbs non-reader deliveries (shrink clamps, programmatic
    // writes). A ~20px flick used to stay latched under FOLLOW_LEAVE_PX and
    // the next stream/dock growth yanked the reader back to the floor.
    const leftByReader = movedByReader && distance > FOLLOW_ENTER_PX + 1
    const nextBottom = !leftByReader && followAtBottom(atBottomRef.current, distance)
    // Selection edge-scroll owns the port: never reclaim / snap follow under
    // the finger (ledger writes still update observedTop via writeFoldScroll).
    if (selecting) {
      observedTopRef.current = el.scrollTop
      lastScrollHeightRef.current = el.scrollHeight
      if (atBottomRef.current !== nextBottom) {
        atBottomRef.current = nextBottom
        setAtBottom(nextBottom)
        if (nextBottom) {
          anchorRef.current = null
          chatScroll.save(null)
        }
      }
      scheduleActiveTurn()
      return
    }
    // Floor geometry with hysteresis. Enough space (floor≈0) and shrink-clamps
    // that land on the floor still clear a stale !atBottom so the sticky
    // back-to-bottom control does not ride the collapsing column upward.
    if (nextBottom) {
      const wasAway = !atBottomRef.current
      observedTopRef.current = el.scrollTop
      lastScrollHeightRef.current = el.scrollHeight
      if (wasAway) {
        atBottomRef.current = true
        setAtBottom(true)
        anchorRef.current = null
      }
      // Reader edged into the enter band: refresh chrome without snapping the
      // remaining distance (see "entering the at-bottom threshold" test).
      if (wasAway || movedByReader) {
        chatScroll.save(null)
        scheduleActiveTurn()
      }
      return
    }
    if (!movedByReader && atBottomRef.current) {
      toBottom(el)
      return
    }
    atBottomRef.current = false
    // Avoid re-rendering ChatView on every wheel tick while the follow chrome
    // state is unchanged (Vercel rerender-use-ref-transient-values).
    setAtBottom(current => (current === false ? current : false))
    const position = scrollPosition(local, el, anchorProbeRef.current)
    if (anchorRef.current !== null && position !== null) {
      anchorRef.current = { key: position.anchorKey, top: position.anchorTop }
    }
    // Continuous save (unmount happens after ref detach, so saving there is
    // too late); pinned-to-bottom clears so a remount keeps following.
    // NOTE: this stays synchronous. Deferring it to rAF was tried and breaks
    // the anchored-prepend / remount restore semantics the tests lock down
    // (jsdom has no elementsFromPoint, so the fallback sweep IS the path there).
    if (position !== null) chatScroll.save(position)
    observedTopRef.current = el.scrollTop
    scheduleActiveTurn()
  }

  // Bind the scroll listener on the resolved scrollport once per mount;
  // reader-input attribution rides the observed-top ledger, not per-device
  // input listeners.
  useEffect(() => {
    const local = listRef.current
    /* v8 ignore next -- ref-null guard: effect runs after the list node commits. */
    if (local === null) return
    const el = scrollerOf(local)
    const onScroll = (): void => { onScrollRef.current() }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
    }
  }, [])

  // The ref starts null and is assigned every render, so the placeholder
  // initializer a function initial value would need never exists.
  const followRef = useRef<(() => void) | null>(null)
  followRef.current = () => {
    const local = listRef.current
    if (local === null) return
    const el = scrollerOf(local)
    const prevHeight = lastScrollHeightRef.current
    const nextHeight = el.scrollHeight
    const growth = nextHeight - prevHeight
    lastScrollHeightRef.current = nextHeight
    // Mid-column disclosure expands suppress the floor pin so the header the
    // reader just opened stays on screen (mobile short viewports).
    if (isExpandFollowSuppressed()) return
    // Selection edge-scroll / handle drag: growth must not steal the port.
    if (isSelectionScrollGestureActive()) return
    const floor = Math.max(0, el.scrollHeight - el.clientHeight)
    const distance = floor - el.scrollTop
    // Shrink with no scroll event (in-view fold collapse) must still clear a
    // stale !atBottom when enough space returns — same hysteresis as onScroll.
    if (followAtBottom(atBottomRef.current, distance) && !atBottomRef.current) {
      observedTopRef.current = el.scrollTop
      atBottomRef.current = true
      setAtBottom(true)
      chatScroll.save(null)
    }
    if (!shouldFollowContentGrowth({
      atBottom: atBottomRef.current,
      distanceFromBottom: distance,
      growth,
      threshold: FOLLOW_ENTER_PX,
    })) return
    el.scrollTop = el.scrollHeight
    observedTopRef.current = el.scrollTop
    if (!atBottomRef.current) {
      atBottomRef.current = true
      setAtBottom(true)
    }
    chatScroll.save(null)
  }
  // Streaming, tool disclosures, and other flow changes resize the column;
  // sticky composer docks (jobs/todo/queue/better-sidebar) resize the seat.
  // Growth near the floor re-pins via shouldFollowContentGrowth. Process-group
  // collapse is CSS-instant and does not animate mid-heights that lift the
  // seat — this observer still re-pins on dock growth.
  // Also watch the scrollport box: phone `resizes-content` keyboards shrink
  // clientHeight without scrollHeight growth (follow-growth growth=0 path),
  // and some WebViews skip a useful visualViewport inset delta.
  useEffect(() => {
    const column = columnRef.current
    const local = listRef.current
    if (column === null || local === null || typeof ResizeObserver === 'undefined') return
    const scrollport = scrollerOf(local)
    lastScrollHeightRef.current = scrollport.scrollHeight
    let prevClientHeight = scrollport.clientHeight
    const composer = scrollport.querySelector<HTMLElement>('[data-composer-seat]')
    const observer = new ResizeObserver(() => {
      const nextClient = scrollport.clientHeight
      const shrunk = nextClient < prevClientHeight - 0.5
      prevClientHeight = nextClient
      if (isSelectionScrollGestureActive()) {
        activeTurnRef.current?.()
        return
      }
      if (shrunk && atBottomRef.current) {
        scrollport.scrollTop = scrollport.scrollHeight
        observedTopRef.current = scrollport.scrollTop
        lastScrollHeightRef.current = scrollport.scrollHeight
        chatScroll.save(null)
      }
      followRef.current?.()
      activeTurnRef.current?.()
    })
    observer.observe(column)
    observer.observe(scrollport)
    if (composer !== null) observer.observe(composer)
    return () => { observer.disconnect() }
  }, [chatScroll])

  // Browser overlay keyboard: pin floor when VV inset grows and we were at
  // bottom. Flutter shell owns layout via `#root` bottom + ResizeObserver
  // above — do not also chase CSS inset / MutationObserver (jank + double lift).
  useEffect(() => {
    const root = document.documentElement
    // APP: Flutter owns `#root` pin — don't chase visualViewport (double lift).
    if (root.hasAttribute(SHELL_KEYBOARD_ATTR)) return
    const readInset = (): number => {
      const vv = window.visualViewport
      return vv ? keyboardInsetPx(window.innerHeight, vv.height, vv.offsetTop) : 0
    }
    let prevInset = readInset()
    let raf = 0
    const sync = (): void => {
      raf = 0
      if (root.hasAttribute(SHELL_KEYBOARD_ATTR)) return
      const inset = readInset()
      const delta = inset - prevInset
      prevInset = inset
      if (delta === 0) return
      if (isSelectionScrollGestureActive()) return
      const local = listRef.current
      if (local === null) return
      const el = scrollerOf(local)
      const floor = Math.max(0, el.scrollHeight - el.clientHeight)
      // Keyboard-inset growth only keeps a reader who was near the ENTER band:
      // using the leave band here yanked a small voluntary scroll back into
      // follow when the soft keyboard opened.
      const nearFloor = floor - el.scrollTop <= FOLLOW_ENTER_PX + Math.max(0, delta) + 1
      if (!atBottomRef.current && !nearFloor) return
      el.scrollTop = el.scrollHeight
      observedTopRef.current = el.scrollTop
      lastScrollHeightRef.current = el.scrollHeight
      if (!atBottomRef.current) {
        atBottomRef.current = true
        setAtBottom(true)
      }
      chatScroll.save(null)
    }
    const schedule = (): void => {
      if (raf !== 0) return
      raf = window.requestAnimationFrame(sync)
    }
    const vv = window.visualViewport
    vv?.addEventListener('resize', schedule)
    vv?.addEventListener('scroll', schedule)
    window.addEventListener('resize', schedule)
    window.addEventListener('xrk-keyboard-inset', schedule)
    return () => {
      if (raf !== 0) window.cancelAnimationFrame(raf)
      vv?.removeEventListener('resize', schedule)
      vv?.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      window.removeEventListener('xrk-keyboard-inset', schedule)
    }
  }, [chatScroll])

  // A failed/empty page leaves the head unchanged. Once the request leaves
  // its busy state there is no future prepend for the saved anchor to own.
  // Keep the anchor while a turn-jump is armed: clearing it here made settle
  // see landedEarlier + held=null and skip the final landOnRow.
  useEffect(() => {
    if (!loadingOlder && pendingJumpRef.current === null) anchorRef.current = null
  }, [loadingOlder])

  // Jump settlement: every loadThrough completion bumps the tick after its
  // last page's commit, and a plain pull's loadingOlder flip re-settles a
  // jump it made wait.
  useEffect(() => {
    const pending = pendingJumpRef.current
    const local = listRef.current
    if (pending === null || local === null) return
    const el = scrollerOf(local)
    if (realizePendingJump(local, el, true)) return
    const uncovered = firstSeq === null || firstSeq > pending.seq
    if (uncovered && hasMore) {
      if (loadingOlder) return
      if (jumpRepageHeadRef.current !== firstSeq) {
        jumpRepageHeadRef.current = firstSeq
        const held = pagingAnchor(local, el)
        if (held !== null && held.dataset.chatAnchorKey !== undefined) {
          anchorRef.current = { key: held.dataset.chatAnchorKey, top: flowTop(held, el) }
        }
        void loadThrough(pending.seq).finally(() => { setJumpSettleTick(tick => tick + 1) })
        return
      }
      // Repaged at this head and the window still stops short of the Turn, so
      // the scan below can only match a newer row — landing on the oldest
      // loaded one parks the reader under the paging button and reports
      // success. Drop the spinner but keep the jump armed: a page that moves
      // the head re-enters here and lands for real.
      setBusyJumpTurn(current => (current === null ? current : null))
      return
    }
    let landed = false
    for (const row of local.querySelectorAll<HTMLElement>('[data-chat-turn]')) {
      const turn = Number(row.dataset.chatTurn)
      if (!Number.isSafeInteger(turn) || turn < pending.turn) continue
      landOnRowRef.current(local, el, row, turn)
      landed = true
      break
    }
    // Same for a covered window with no row at or after the Turn: clearing here
    // would retire the jump without ever moving the reader.
    if (!landed) {
      setBusyJumpTurn(current => (current === null ? current : null))
      return
    }
    pendingJumpRef.current = null
    setBusyJumpTurn(null)
  }, [jumpSettleTick])

  // A jump held while a plain pull owned the pager waits in the effect
  // above; the pull's completion is its retry signal.
  useEffect(() => {
    if (!loadingOlder && pendingJumpRef.current !== null) setJumpSettleTick(tick => tick + 1)
  }, [loadingOlder])

  const loadOlderAnchored = (): void => {
    const local = listRef.current
    /* v8 ignore next -- ref-null guard: the paging button renders inside the list tree. */
    if (local !== null) {
      const anchor = documentOrderAnchor(local, scrollerOf(local))
      if (anchor !== null) anchorRef.current = anchor
    }
    loadOlder()
  }

  // Identity feeds the memoized rail; a fresh closure per render would defeat it.
  const navigateToTurn = useCallback((item: TurnRailItem): void => {
    const local = listRef.current
    if (local === null) return
    const el = scrollerOf(local)
    if (item.anchor.kind === 'unloaded') {
      // Jumping into history leaves the live tail: release bottom ownership
      // on the click itself, or a pinned-scroll snap would cancel the jump.
      atBottomRef.current = false
      setAtBottom(false)
      const held = pagingAnchor(local, el)
      if (held !== null && held.dataset.chatAnchorKey !== undefined) {
        anchorRef.current = { key: held.dataset.chatAnchorKey, top: flowTop(held, el) }
      }
      pendingJumpRef.current = { turn: item.turn, seq: item.anchor.seq }
      jumpRepageHeadRef.current = null
      jumpLandedRef.current = false
      setBusyJumpTurn(item.turn)
      void loadThrough(item.anchor.seq).finally(() => { setJumpSettleTick(tick => tick + 1) })
      return
    }
    const row = anchorElement(local, item.anchor.key)
    if (row === null) return
    // A loaded-mark click supersedes any jump still landing.
    pendingJumpRef.current = null
    setBusyJumpTurn(current => (current === null ? current : null))
    landOnRowRef.current(local, el, row, item.turn)
    // A pending older page still has to compensate the prepended height, so
    // navigation moves that anchor to the new position instead of dropping it.
    const landed = loadingOlder ? pagingAnchor(local, el) : null
    anchorRef.current = landed === null || landed.dataset.chatAnchorKey === undefined
      ? null
      : { key: landed.dataset.chatAnchorKey, top: flowTop(landed, el) }
  }, [loadingOlder, loadThrough])

  // Stable identity so a group seat's memo comparison can pass: the seat holds
  // this object as one prop, and a fresh literal per render would re-render
  // every member row of every settled group on unrelated state changes.
  const nodeSeat = useMemo(() => ({
    useSession,
    selectedCallId,
    cwd,
    roundByTurn,
    openerKeyByTurn,
    openFile: requestOpenFile,
    inspectCall,
    forkAt,
    restoreAt,
    editAt,
    regenerateAt,
    deleteAt,
    withdrawSteer,
    loadImage,
    loadAttachment,
    renderMessageImages,
    renderMessageFiles,
    fileMentions,
    renderSlot,
    t,
  }), [
    useSession, selectedCallId, cwd, roundByTurn, openerKeyByTurn, requestOpenFile, inspectCall,
    forkAt, restoreAt, editAt, regenerateAt, deleteAt, withdrawSteer, loadImage, loadAttachment,
    renderMessageImages, renderMessageFiles, fileMentions, renderSlot, t,
  ])

  // One list so a send keeps `rpc:<id>` from the echo through the durable
  // user node. A second list would unmount the row when the log write lands.
  // Folds that land above the reader restore the offset themselves. Route the
  // write through here so the observed-top ledger records it; otherwise the
  // scroll handler reads the restored offset as reader input and drops follow.
  // The same writer serves mid-column disclosure expands (expand-scroll-preserve).
  // Ledger write for fold compensation + expand-scroll-preserve. Expand settle
  // lands here without a later onScroll (fold onSettled can run first), so
  // nearFloor / away chrome must update from geometry in this write.
  const writeFoldScroll = useCallback((scrollport: HTMLElement, top: number): void => {
    scrollport.scrollTop = top
    observedTopRef.current = scrollport.scrollTop
    lastScrollHeightRef.current = scrollport.scrollHeight
    const floor = Math.max(0, scrollport.scrollHeight - scrollport.clientHeight)
    const isAtBottom = followAtBottom(
      atBottomRef.current,
      floor - scrollport.scrollTop,
    )
    if (atBottomRef.current === isAtBottom) return
    atBottomRef.current = isAtBottom
    setAtBottom(isAtBottom)
    if (isAtBottom) {
      anchorRef.current = null
      chatScroll.save(null)
    }
  }, [chatScroll])
  useEffect(() => {
    registerExpandScrollWriter(writeFoldScroll)
    return () => { registerExpandScrollWriter(null) }
  }, [writeFoldScroll])
  // A fold moves every row below it, compensated or not, so the persisted
  // reading anchor has to be re-sampled even when `scrollTop` itself stayed
  // put. onScroll also clears nearFloor chrome after in-view collapses that
  // never call writeFoldScroll.
  const handleFoldSettled = useCallback((): void => { onScrollRef.current() }, [])
  const columnRows: ReactNode[] = []
  const seenSendRpc = new Set<string>()
  /**
   * Durable user / 插话 with a send rpcId → stable `rpc:` UserSendFlow (echo
   * twin retires without remount). Pending badge = `durableSteerPending` only
   * — never `kind === 'steering'` (0.9.1 stamped that and left 「插队中」 after
   * step/start). Round label 「插话」 stays independent of the badge.
   */
  const durableRpcFlow = (
    nodeKey: string,
    pendingSteer: boolean,
  ): ReactNode | null => {
    const node = nodeStore.get(nodeKey)
    const rpc = promptRpcId(node)
    if (rpc === undefined || node === undefined) return null
    if (node.kind !== 'user' && node.kind !== 'steering') return null
    seenSendRpc.add(rpc)
    const hostTurn = hostTurnOf(node)
    const round = hostTurn === undefined
      ? nextSendRound
      : (roundByTurn.get(hostTurn) ?? nextSendRound)
    const source = node.data.source
    const sourceKind = source !== null && typeof source === 'object' && 'kind' in source
      ? String((source as { kind: unknown }).kind)
      : undefined
    const roundLabel = node.kind === 'steering'
      ? 'steer'
      : (userRoundLabelKind(nodeKey, hostTurn, openerKeyByTurn, sourceKind) ?? 'turn')
    return (
      <UserSendFlow
        key={`rpc:${rpc}`}
        flowKey={`rpc:${rpc}`}
        nodeKey={nodeKey}
        round={round}
        roundLabel={roundLabel}
        steer={pendingSteer}
        {...nodeSeat}
      />
    )
  }
  // DSH `collapseTiming: 'next-input'` reads the next send off the pending
  // tail: a `transcript` echo is the reader's new Turn starting, while a
  // `steering` echo joins the Turn that is already running. Only the former
  // releases a deferred fold (same split DSH makes on `placement`).
  const nextSendPending = pendingInputs.some(
    input => input.kind === 'echo' && input.submission.placement === 'transcript',
  )
  // Process runs fold here rather than in the projection: the committed row
  // order already is the projection's output, so grouping is a pure read, and
  // fold state lives in the seat instead of the snapshot.
  for (const entry of flowEntries(bodyOrder, key => nodeStore.get(key), {
    grouping: policy.stepGrouping,
    latestTurn,
    turnClosed: turn => timeline.turns.get(turn)?.status === 'closed',
  })) {
    if (entry.kind === 'group') {
      columnRows.push(
        <ProcessGroupSeat
          key={entry.key}
          entry={entry}
          nodeSeat={nodeSeat}
          t={t}
          foldWhen={policy.foldWhen}
          // A run from the newest Turn keeps its rows until the reader sends;
          // every older Turn is free to fold on completion as before.
          deferCollapse={processGroupDeferred(policy.collapseTiming, {
            newestTurn: entry.turn === latestTurn,
            nextInputPending: nextSendPending,
          })}
          idleSettled={!sessionRunning && !entry.summary.running}
          detailTitles={policy.detailTitles}
          liveProcessDetail={policy.liveProcessDetail}
          writeScroll={writeFoldScroll}
          onFoldSettled={handleFoldSettled}
        />,
      )
      continue
    }
    const nodeKey = entry.key
    // Body can still hold a live follow-up when a later non-steer row (e.g.
    // running assistant-step) broke the trailing peel — badge from the same
    // predicate as the peel, not from kind / not a hard false.
    const flow = durableRpcFlow(
      nodeKey,
      isLiveSteerRow(
        nodeStore.get(nodeKey),
        steerPendingChrome,
        userSeqs,
        earliestAgentWork,
        latestTurn,
      ),
    )
    if (flow !== null) {
      columnRows.push(flow)
      continue
    }
    columnRows.push(<ChatNodeSeat key={nodeKey} nodeKey={nodeKey} {...nodeSeat} />)
  }
  for (const group of pendingGroups) {
    if (group.chrome !== 'send') continue
    // A downgraded steer must still paint. It reaches this branch when the turn
    // it was queued against has closed (or Host already admitted it and the
    // chrome latch dropped): the row is no longer 插队, but it is still a
    // pending send the reader typed — dropping it here is what made a queued
    // message vanish from the transcript between two renders.
    const live = group.items.filter((input) => (
      input.kind === 'steer' || !seenSendRpc.has(input.submission.requestId)
    ))
    if (live.length === 0) continue
    // One echo → stable `rpc:` seat through durable handoff. Several idle
    // echoes still stack in one bubble (queue-before-turn), like before.
    const first = live[0]!
    if (live.length === 1 && first.kind === 'echo') {
      const rpc = first.submission.requestId
      columnRows.push(
        <UserSendFlow
          key={`rpc:${rpc}`}
          flowKey={`rpc:${rpc}`}
          submission={first.submission}
          round={nextSendRound}
          {...nodeSeat}
        />,
      )
      continue
    }
    const key = live.map((input) => (
      input.kind === 'echo' ? input.submission.requestId : String(input.item.id)
    )).join('+')
    const content = live.flatMap(pendingInputContent)
    const previewSubmission = live
      .map((input) => input.submission)
      .find((submission) => submission !== undefined && submission.attachments.length > 0)
    const previewAttachments = previewSubmission === undefined
      ? undefined
      : previewAttachmentsOf(previewSubmission.attachments)
    const pendingSource = live.map(pendingInputSource).find((s) => s !== undefined)
    columnRows.push(
      <div key={key} className={css.flowItem} data-chat-round={nextSendRound}>
        <div className={css.roundLabel}>{t('chat.turnNavigation.turn', { turn: nextSendRound })}</div>
        <PendingSteeringBubble
          content={content}
          {...(previewAttachments === undefined ? {} : { previewAttachments })}
          {...(pendingSource === undefined ? {} : { source: pendingSource })}
          renderMessageImages={renderMessageImages}
          renderMessageFiles={renderMessageFiles}
          t={t}
        />
      </div>,
    )
  }

  /** Mid-turn park (below waiting). Echoes keep `rpc:` seats so chrome / badge
   * flips do not remount the bubble into a waiting-only hole. */
  const renderSteerGroup = (group: (typeof pendingGroups)[number]) => {
    if (group.items.length === 1) {
      return group.items.map((input) => {
        const itemId = pendingWithdrawId(input)
        const onWithdraw = itemId === undefined ? undefined : () => { withdrawSteer(itemId) }
        if (input.kind === 'echo') {
          const rpc = input.submission.requestId
          // Real steers + live FIFO claim → 「插队中」; pause-parked transcript
          // follow-ups stay 「发送中」 without jumping columns on the next send.
          const steerBadge = input.submission.placement === 'steering'
            || (input.submission.placement === 'transcript' && steerPendingChrome)
          return (
            <UserSendFlow
              key={`rpc:${rpc}`}
              flowKey={`rpc:${rpc}`}
              submission={input.submission}
              round={nextSendRound}
              roundLabel={steerBadge || liveTurnChrome ? 'steer' : 'turn'}
              steer={steerBadge}
              {...(onWithdraw === undefined ? {} : { onWithdraw })}
              {...nodeSeat}
            />
          )
        }
        return (
          <PendingSteeringBubble
            key={input.item.id}
            content={input.item.content}
            steer
            {...(input.item.source === undefined ? {} : { source: input.item.source })}
            onWithdraw={onWithdraw}
            {...(input.submission === undefined || input.submission.attachments.length === 0
              ? {}
              : { previewAttachments: previewAttachmentsOf(input.submission.attachments) })}
            renderMessageImages={renderMessageImages}
            renderMessageFiles={renderMessageFiles}
            t={t}
          />
        )
      })
    }
    // Text-only send batches flatMap into one bubble. If any row carries media,
    // paint separately — a single previewAttachments hoist would put every
    // image above every caption (same bug durable coalesce used to hit).
    if (group.items.some((input) => (
      hostContentHasMedia(pendingInputContent(input))
      || (input.submission?.attachments.length ?? 0) > 0
    ))) {
      return group.items.flatMap((input) => renderSteerGroup({ chrome: group.chrome, items: [input] }))
    }
    const content = group.items.flatMap(pendingInputContent)
    const groupSource = group.items.map(pendingInputSource).find((s) => s !== undefined)
    const key = group.items.map((input) => (
      input.kind === 'echo' ? input.submission.requestId : input.item.id
    )).join('+')
    return [
      <PendingSteeringBubble
        key={key}
        content={content}
        steer
        {...(groupSource === undefined ? {} : { source: groupSource })}
        renderMessageImages={renderMessageImages}
        renderMessageFiles={renderMessageFiles}
        t={t}
      />,
    ]
  }

  return (
    <div className={css.root}>
      <div ref={listRef} className={css.scroll}>
        <TurnNavigator
          items={railWindow}
          activeTurn={activeTurn}
          busyTurn={busyJumpTurn}
          onNavigate={navigateToTurn}
          t={t}
        />
        <div ref={columnRef} className={css.column} data-chat-flow="">
          {openState === 'loading' && <div className={css.hint}>{t('chat.loadingHistory')}</div>}
          {openState === 'error' && openError !== null && (
            <div className={css.openError} role="alert">
              <div>{t('chat.loadError', { message: openError.message, code: openError.code })}</div>
              <button type="button" className={css.retryOpen} onClick={retryOpen}>
                {t('retry')}
              </button>
            </div>
          )}
          {hasMore && !historyAtHead && (
            <div className={css.older}>
              <button type="button" disabled={loadingOlder} onClick={loadOlderAnchored}>
                {loadingOlder ? t('loading') : t('chat.loadOlder')}
              </button>
            </div>
          )}
          {columnRows}
          <TurnStatus visible={showFlowWaiting} startTime={runningTurnStart} sessionId={sessionId} t={t} />
          {trailingSteerOrder.map((nodeKey) => {
            // Peel membership ⇒ isLiveSteerRow already true.
            const flow = durableRpcFlow(nodeKey, true)
            if (flow !== null) return flow
            return (
              <ChatNodeSeat key={nodeKey} nodeKey={nodeKey} {...nodeSeat} steer />
            )
          })}
          {pendingGroups.filter(group => group.chrome === 'steer').flatMap((group) => {
            // Drop echoes already seated by a durable `rpc:` UserSendFlow above.
            const live = {
              chrome: group.chrome,
              items: group.items.filter((input) => (
                input.kind === 'steer' || !seenSendRpc.has(input.submission.requestId)
              )),
            }
            if (live.items.length === 0) return []
            return renderSteerGroup(live)
          })}
        </div>
        {!atBottom && (
          <div className={css.toBottomSlot}>
            <button
              type="button"
              className={css.toBottom}
              aria-label={t('chat.toBottom')}
              onClick={() => {
                const local = listRef.current
                /* v8 ignore next -- ref-null guard: the button only renders alongside the mounted list. */
                if (local !== null) toBottom(scrollerOf(local))
              }}
            >
              <IconChevronDownOutlineRegular />
            </button>
          </div>
        )}
      </div>
      {attachmentPreview !== null && renderSlot('conversation.attachment.preview', {
        attachment: attachmentPreview,
        loadImage,
        onClose: closeAttachmentPreview,
      })}
      {fileOpenError !== null && (
        <FileOpenErrorDialog
          path={fileOpenError.path}
          message={fileOpenError.message}
          busy={fileOpenBusy}
          retryable={fileOpenError.retryable}
          onClose={closeFileOpenError}
          onRetry={() => { requestOpenFile(fileOpenError.path) }}
          t={t}
        />
      )}
      <ResubmitConfirm
        open={resubmitOpen}
        title={resubmitCopy?.title ?? ''}
        description={resubmitCopy?.description ?? ''}
        cancelLabel={t('message.resubmit.cancel')}
        keepFilesLabel={resubmitCopy?.primaryLabel ?? t('message.resubmit.keepFiles')}
        revertFilesLabel={t('message.resubmit.revertFiles')}
        closeLabel={t('close')}
        mode={resubmitCopy?.mode ?? 'three-way'}
        onChoice={completeResubmitConfirm}
      />
    </div>
  )
}

/** In-page Host open-path refusal: wire reason; retry only when OS open may work. */
function FileOpenErrorDialog({
  path, message, busy, retryable, onClose, onRetry, t,
}: {
  path: string
  message: string
  busy: boolean
  retryable: boolean
  onClose: () => void
  onRetry: () => void
  t: ChatViewSlotProps['t']
}) {
  return (
    <Modal
      open
      onClose={onClose}
      closeLabel={t('close')}
      title={t(isFolderOpenPath(path) ? 'fileOpen.folderTitle' : 'fileOpen.title')}
      description={`${message}\n\n${path}`}
      layout="inset"
      footer={(
        <>
          <Button variant="outline" className={css.modalAction} onClick={onClose}>
            {retryable ? t('cancel') : t('close')}
          </Button>
          {retryable
            ? <Button variant="primary" className={css.modalAction} disabled={busy} onClick={onRetry}>{t('retry')}</Button>
            : null}
        </>
      )}
    />
  )
}
