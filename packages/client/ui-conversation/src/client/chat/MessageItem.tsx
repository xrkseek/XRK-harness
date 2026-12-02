// MessageItem: simple chat nodes — user and consumed-steering bubbles
// (right-aligned, with clock + copy IconActions; branch lives only under
// assistant answers), pending steering (copy only), context injection,
// compaction marker, retry disclosure, and unknown-surface JSON rows.

import { Fragment, memo, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type {
  ModelRetryNode, PendingSubmission, PendingSubmissionAttachment, TurnErrorNode, UserMessageNode,
} from '@xrkseek/client-runtime/client'
import {
  isHumanOwnedUserMessage,
  projectTranscriptChrome,
  speechSeatTitlesSnapshot,
  subscribeSpeechSeatTitles,
  type SpeechSeatTitles,
} from '@xrkseek/client-runtime/client'
import type { FileAttachmentRef } from '@xrkseek/xrk-attachment'
import {
  fileExtension, FileTypeIcon, fileSizeText, JsonBlock, MessageText, StateDot,
} from '@xrkseek/client-ui-primitives'
import type { ChatNodeOwnerProps, ChatNodeViewProps, ChatViewSlotProps, MessageImageOwner } from '../contract/slots.ts'
import { ReferenceIcon, type ReferenceIconKind } from '../reference/ReferenceIcon.tsx'
import { scanTextRefs } from '../input/decorations.ts'
import { CompactionItem } from './CompactionItem.tsx'
import { ContextInjectionRow } from './ContextInjectionRow.tsx'
import { MessageIconActions } from './MessageIconActions.tsx'
import { getEditStaging, subscribeEditStaging } from './resubmit-intent.ts'
import {
  clipboardTextForUserMessage,
  userMessageHasMedia,
} from './user-message-media.ts'
import css from './MessageItem.module.css'

type UserImage = Extract<UserMessageNode['content'][number], { type: 'image' }>
export type PresentedAttachment =
  | { readonly type: 'image'; readonly image: MessageImageOwner }
  | { readonly type: 'file'; readonly file: FileAttachmentRef }

/**
 * Project one local submission echo's attachments into the bubble's rendered
 * sequence: images become blob previews, files keep their durable card.
 *
 * Shared so a Host steering row that has already outlived its echo can still
 * paint the previews instead of falling back to authorized durable reads.
 * @param attachments - the echo's attachments, in prompt order.
 * @returns the presented attachment sequence for {@link UserStyleBubble}.
 */
export function previewAttachmentsOf(
  attachments: readonly PendingSubmissionAttachment[],
): readonly PresentedAttachment[] {
  return attachments.map(attachment => attachment.type === 'image'
    ? {
      type: 'image',
      image: {
        preview: {
          url: attachment.value.previewUrl,
          ...(attachment.value.name === undefined ? {} : { name: attachment.value.name }),
          ...(attachment.value.width === undefined ? {} : { width: attachment.value.width }),
          ...(attachment.value.height === undefined ? {} : { height: attachment.value.height }),
        },
      },
    }
    : { type: 'file', file: attachment.value })
}

function isFileAttachment(value: unknown): value is FileAttachmentRef {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const o = value as Record<string, unknown>
  return typeof o.attachmentId === 'string'
    && o.attachmentId.length > 0
    && typeof o.name === 'string'
    && o.name.length > 0
    && typeof o.bytes === 'number'
    && Number.isFinite(o.bytes)
    && o.bytes >= 0
    && (o.mediaType === undefined || typeof o.mediaType === 'string')
}

/**
 * Hide attachment handle captions even when an older wire dropped `modelOnly`.
 * Digest may be followed by `；源路径 …` before the closing paren — match the
 * protocol heuristic, not a tight `digest）` shape that leaks path captions.
 */
function looksLikeAttachmentHandleCaption(text: string): boolean {
  const t = text.trim()
  return (
    /^\[文件附件 .+（sha256:[a-f0-9]+/u.test(t)
    || /^\[图\d+\s+sha256:[a-f0-9]+/u.test(t)
    || /^\[File '.+' \(\d+ bytes, sha256:[a-f0-9]+/u.test(t)
    || /^\[image omitted because this model accepts text only;/u.test(t)
  )
}

/** Model-only / handle captions — not reader-typed prose. */
function isHiddenUserText(block: { readonly type?: string; readonly text?: string; readonly modelOnly?: boolean }): boolean {
  return block.type === 'text'
    && typeof block.text === 'string'
    && (block.modelOnly === true || looksLikeAttachmentHandleCaption(block.text))
}

/** Reader-visible text blocks in prompt order (bubble uses `\n\n`, edit uses concat). */
function visibleUserTexts(content: readonly unknown[]): string[] {
  const texts: string[] = []
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue
    const b = block as { type?: string; text?: string; modelOnly?: boolean }
    if (b.type !== 'text' || typeof b.text !== 'string') continue
    if (isHiddenUserText(b)) continue
    texts.push(b.text)
  }
  return texts
}

/** Reader-visible user payload. Model-only attachment captions do not count. */
export function userMessageHasReaderSurface(content: readonly unknown[]): boolean {
  const parts = contentParts(content)
  return parts.text !== '' || parts.attachments.length > 0 || parts.rest.length > 0
}

function contentParts(content: readonly unknown[]): {
  text: string
  segments: readonly string[]
  attachments: PresentedAttachment[]
  rest: unknown[]
} {
  const texts = visibleUserTexts(content)
  const attachments: PresentedAttachment[] = []
  const rest: unknown[] = []
  for (const block of content) {
    const b = block as { type?: string; text?: string; modelOnly?: boolean; attachment?: unknown }
    if (b.type === 'text' && typeof b.text === 'string') continue
    if (b.type === 'image' && b.attachment !== undefined) {
      attachments.push({ type: 'image', image: { attachment: (b as UserImage).attachment } })
    }
    else if (b.type === 'file' && isFileAttachment(b.attachment)) {
      attachments.push({ type: 'file', file: b.attachment })
    }
    else rest.push(block)
  }
  const segments = texts.filter(part => part.length > 0)
  return { text: texts.join('\n\n'), segments, attachments, rest }
}

/**
 * One visual run inside a user / steering bubble. Document order matters:
 * coalesced image+text steers must keep each image beside its prose — hoisting
 * every attachment above every text smashed mixed-media batches into
 * 「all images, then all captions」.
 */
type SurfaceRun =
  | { readonly kind: 'attachments'; readonly attachments: readonly PresentedAttachment[] }
  | { readonly kind: 'text'; readonly text: string }

function attachmentFromBlock(block: unknown): PresentedAttachment | undefined {
  if (block === null || typeof block !== 'object') return undefined
  const b = block as { type?: string; attachment?: unknown }
  if (b.type === 'image' && b.attachment !== undefined) {
    return { type: 'image', image: { attachment: (b as UserImage).attachment } }
  }
  if (b.type === 'file' && isFileAttachment(b.attachment)) {
    return { type: 'file', file: b.attachment }
  }
  return undefined
}

/** Walk content in prompt order into attachment / text runs. */
function surfaceRunsFromContent(content: readonly unknown[]): {
  readonly runs: readonly SurfaceRun[]
  readonly text: string
  readonly rest: unknown[]
} {
  const runs: SurfaceRun[] = []
  const rest: unknown[] = []
  const texts: string[] = []
  let batch: PresentedAttachment[] = []
  const flushBatch = (): void => {
    if (batch.length === 0) return
    runs.push({ kind: 'attachments', attachments: batch })
    batch = []
  }
  for (const block of content) {
    if (typeof block === 'object' && block !== null) {
      const row = block as { type?: string; text?: string; modelOnly?: boolean }
      if (row.type === 'text' && typeof row.text === 'string') {
        if (isHiddenUserText(row)) continue
        flushBatch()
        if (row.text.length > 0) {
          texts.push(row.text)
          runs.push({ kind: 'text', text: row.text })
        }
        continue
      }
      const attachment = attachmentFromBlock(block)
      if (attachment !== undefined) {
        batch.push(attachment)
        continue
      }
    }
    flushBatch()
    rest.push(block)
  }
  flushBatch()
  return { runs, text: texts.join('\n\n'), rest }
}

/**
 * Echo path: local blob previews then reader text. Durable / Host content uses
 * document order so mixed-media coalesce keeps image↔text pairing.
 */
function surfaceRunsForBubble(
  content: readonly unknown[],
  previewAttachments: readonly PresentedAttachment[] | undefined,
): {
  readonly runs: readonly SurfaceRun[]
  readonly text: string
  readonly rest: unknown[]
} {
  // Empty preview list must not force the echo path — that dropped Host
  // image/file blocks when a submission existed without attachments.
  if (previewAttachments !== undefined && previewAttachments.length > 0) {
    const parts = contentParts(content)
    const runs: SurfaceRun[] = []
    runs.push({ kind: 'attachments', attachments: previewAttachments })
    for (const segment of parts.segments) {
      runs.push({ kind: 'text', text: segment })
    }
    return { runs, text: parts.text, rest: parts.rest }
  }
  return surfaceRunsFromContent(content)
}

function retrySeconds(milliseconds: number): number {
  return Math.max(1, Math.ceil(milliseconds / 1_000))
}

interface RetryCountdown {
  deadline: number
  seconds: number
}

function ModelRetryItem({ node, active, t }: {
  node: ModelRetryNode
  active: boolean
  t: ChatViewSlotProps['t']
}) {
  // Anchor the host-scheduled delay to this browser's first render of the
  // retry node. Host event time and Date.now() may belong to different clocks.
  const deadline = useMemo(() => Date.now() + node.delayMs, [node.delayMs, node.seq])
  const scheduledSeconds = retrySeconds(node.delayMs)
  const maximum = node.mode === 'normal' ? node.maxRetries : '∞'
  const [countdown, setCountdown] = useState<RetryCountdown>(() => ({
    deadline,
    seconds: retrySeconds(deadline - Date.now()),
  }))
  const remainingSeconds = countdown.deadline === deadline
    ? countdown.seconds
    : retrySeconds(deadline - Date.now())

  useEffect(() => {
    if (!active) return
    const updateCountdown = (): number => {
      const next = retrySeconds(deadline - Date.now())
      setCountdown(current => (
        current.deadline === deadline && current.seconds === next
          ? current
          : { deadline, seconds: next }
      ))
      return next
    }
    if (updateCountdown() === 1) return
    const timer = window.setInterval(() => {
      if (updateCountdown() === 1) window.clearInterval(timer)
    }, 250)
    return () => { window.clearInterval(timer) }
  }, [active, deadline])

  const label = active
    ? t('message.retry.active')
    : node.retryState === 'started'
      ? t('message.retry.started')
      : t('message.retry.scheduled')
  const seconds = active ? remainingSeconds : scheduledSeconds

  const chrome = projectTranscriptChrome({ surface: 'retry' })
  return (
    <details
      className={css.retryRow}
      data-active={active || undefined}
      data-voice={chrome.voice}
      data-lane={chrome.lane}
    >
      <summary className={css.retrySummary}>
        <span className={css.retryText} role="status">
          {t('message.retry.status', { label, retry: node.retry, maximum, seconds })}
        </span>
      </summary>
      <div className={css.retryDetails}>
        <div>
          <span className={css.retryDetailLabel}>{t('message.retry.delay')}</span>
          {Math.round(node.delayMs)}ms
        </div>
        <div>
          <span className={css.retryDetailLabel}>{t('message.retry.failure')}</span>
          {node.failure.message}
        </div>
        {node.failure.code !== undefined && node.failure.code !== '' && (
          <div>
            <span className={css.retryDetailLabel}>{t('message.retry.code')}</span>
            <code>{node.failure.code}</code>
          </div>
        )}
      </div>
    </details>
  )
}

/** Persistent, turn-positioned feedback for a terminal failure. */
function TurnErrorItem({ node, t }: {
  node: TurnErrorNode
  t: ChatViewSlotProps['t']
}) {
  const chrome = projectTranscriptChrome({ surface: 'turn-error' })
  return (
    <div
      className={css.turnErrorRow}
      role="status"
      data-voice={chrome.voice}
      data-lane={chrome.lane}
    >
      <StateDot state="error" className={css.turnErrorDot} />
      <div className={css.turnErrorCopy}>
        <span className={css.turnErrorTitle}>{t('message.turnError')}</span>
        <span className={css.turnErrorMessage}>{node.message}</span>
      </div>
      {node.code !== undefined && <code className={css.turnErrorCode}>{node.code}</code>}
    </div>
  )
}

/** Persistent, turn-positioned notice for a turn ended at the output-token cap. */
function TurnMaxTokensItem({ t, turn, useSession }: {
  t: ChatViewSlotProps['t']
  turn: number
  useSession: ChatViewSlotProps['useSession']
}) {
  const autoContinues = useSession((snapshot) => {
    let count = 0
    for (const key of snapshot.chat.locations.getTurn(turn)) {
      const row = snapshot.chat.nodes.get(key)
      if (row?.kind !== 'user' && row?.kind !== 'steering') continue
      const source = row.data.source
      if (source !== null && typeof source === 'object' && 'kind' in source && source.kind === 'auto-continue') {
        count += 1
      }
    }
    return count
  })
  return (
    <div className={css.turnErrorRow} role="status">
      <StateDot state="warning" className={css.turnErrorDot} />
      <div className={css.turnErrorCopy}>
        <span className={css.maxTokensTitle}>{t('message.maxTokens')}</span>
        <span className={css.turnErrorMessage}>
          {autoContinues > 0
            ? t('message.maxTokens.hintContinued', { count: autoContinues })
            : t('message.maxTokens.hintNone')}
        </span>
      </div>
    </div>
  )
}

/**
 * Display projection of reference forms in a user bubble (free geometry — no
 * textarea alignment constraint here); everything else stays plain text. The
 * logged model text remains the single truth; this is presentation only.
 *
 * The chip grammar is the composer's own, so a bubble never paints a
 * reference the composer would not: an `@` token must carry path shape
 * (quoted path, nested path, or a leaf with an extension) — a bare `@word`
 * stays prose, which is what keeps `@someone` and `@anthropic` out. Slash
 * tokens reuse the composer trigger shape with the lexicon dropped (a sent
 * log has none), and the trailing boundary is what keeps prose paths out:
 * `/command args` paints, `/api/dashboard`, `/plan.md`, and `// note` do not.
 */

const SLASH_CHIP_RE = /(^|\s)(\/[\w-]+)(?=\s|$)/gu

/** Sentence punctuation a shape match may have swallowed (`@README.md,`). */
const TRAILING_PUNCT_RE = /[.,;:!?，。；：！？]+$/u

function projectUserText(text: string, sessionLabels: readonly string[]): ReactNode {
  const ranges: { start: number; end: number; label: string; appearance?: ReferenceIconKind }[] = []
  for (const rawLabel of [...new Set(sessionLabels)].sort((a, b) => b.length - a.length)) {
    const label = `@${rawLabel}`
    let start = text.indexOf(label)
    while (start >= 0) {
      ranges.push({ start, end: start + label.length, label, appearance: 'session' })
      start = text.indexOf(label, start + label.length)
    }
  }
  for (const range of scanTextRefs(text)) {
    const label = text.slice(range.start, range.end).replace(TRAILING_PUNCT_RE, '')
    if (label.length <= 1) continue
    ranges.push({ start: range.start, end: range.start + label.length, label, appearance: range.appearance })
  }
  SLASH_CHIP_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = SLASH_CHIP_RE.exec(text)) !== null) {
    const label = m[2] ?? ''
    ranges.push({ start: m.index + (m[1]?.length ?? 0), end: m.index + m[0].length, label })
  }
  ranges.sort((a, b) => a.start - b.start
    || (a.appearance === b.appearance ? b.end - a.end : a.appearance === 'session' ? -1 : 1))
  const parts: ReactNode[] = []
  let cursor = 0
  for (const range of ranges) {
    if (range.start < cursor) continue
    const { start: tokenStart, end, label, appearance } = range
    if (tokenStart > cursor) parts.push(<MessageText key={cursor} text={text.slice(cursor, tokenStart)} />)
    const displayLabel = appearance === undefined
      ? label
      : appearance === 'session'
        ? label.slice(1)
        : label.slice(1).replace(/^"|"$/gu, '').split(/[\\/]/u).filter(Boolean).at(-1) ?? label.slice(1)
    parts.push(
      <span
        key={tokenStart}
        className={css.refChip}
        data-ref-chip={appearance ?? 'skill'}
        title={label}
      >
        {appearance !== undefined && (
          <ReferenceIcon kind={appearance} size={16} className={css.refIcon} />
        )}
        <span className={css.refLabel}>{displayLabel}</span>
      </span>,
    )
    cursor = end
  }
  if (parts.length === 0) return <MessageText text={text} />
  if (cursor < text.length) parts.push(<MessageText key={cursor} text={text.slice(cursor)} />)
  return <>{parts}</>
}

/**
 * Bubble identity chip — Settings `ui-presence` titles (customizable), never
 * hardcode seat names. Same-session speech:
 * - composer / steer (`user` / omit) → boss
 * - seat admit → stamped seat or mid-tier / peer title
 * - handoff (subagent / peer / job) → stamped label or agent / locale
 */
function speechIdentityLabel(
  source: unknown,
  t: ChatViewSlotProps['t'],
  titles: SpeechSeatTitles | null,
): string | null {
  if (source === null || typeof source !== 'object') {
    return titles?.boss || null
  }
  const record = source as Record<string, unknown>
  const kind = typeof record.kind === 'string' ? record.kind : null
  if (kind === 'auto-continue') return null
  const stamped = typeof record.label === 'string' && record.label.trim() !== ''
    ? record.label.trim()
    : null
  if (kind === 'seat') {
    if (stamped !== null) return stamped
    return record.channel === 'peer'
      ? t('message.speech.peer')
      : (titles?.manager || t('message.speech.delegator'))
  }
  if (kind === 'handoff') {
    const via = typeof record.via === 'string' ? record.via : null
    // Boss → child forward onto parent: chip is 「转发」, optionally with child label.
    if (via === 'parent-inbox') {
      if (stamped !== null) return t('message.context.handoff.parentInbox.to', { name: stamped })
      return t('message.context.handoff.parentInbox')
    }
    if (stamped !== null) return stamped
    if (via === 'subagent') return titles?.agent || t('message.contextHandoff')
    if (via === 'peer-collab') return t('message.context.handoff.peerCollab')
    if (via === 'thread-stop') return t('message.context.handoff.threadStop')
    return t('message.contextHandoff')
  }
  if (kind === null || kind === 'user') return titles?.boss || null
  return null
}

/**
 * Prefer the child's answer in the bubble; keep Face's English status block as
 * optional detail so the group-chat surface does not read like a log dump.
 */
function handoffSpeechParts(text: string): { primary: string; detail: string | null } {
  const marker = /Partial \/ last answer:\s*/i
  const match = marker.exec(text)
  if (match === null || match.index === undefined) {
    return { primary: text, detail: null }
  }
  const head = text.slice(0, match.index).trim()
  let rest = text.slice(match.index + match[0].length).trim()
  const cut = rest.search(
    /\n\n(?=Follow up with|Child session|Do not send|Inspect with|Task is paused|Rate limited|Incomplete tool)/i,
  )
  const answer = (cut >= 0 ? rest.slice(0, cut) : rest).trim()
  if (answer === '') return { primary: text, detail: null }
  const tail = (cut >= 0 ? rest.slice(cut) : '').trim()
  const detail = [head, tail].filter(part => part !== '').join('\n\n') || null
  return { primary: answer, detail }
}

/** Join text segments before handoff split so multi-block notices still peel. */
function handoffBodiesFromSegments(
  segments: readonly string[],
): { bodies: readonly string[]; detail: string | null } {
  if (segments.length === 0) return { bodies: [], detail: null }
  if (segments.length === 1) {
    const parts = handoffSpeechParts(segments[0]!)
    return { bodies: [parts.primary], detail: parts.detail }
  }
  const joined = segments.join('\n\n')
  const parts = handoffSpeechParts(joined)
  if (parts.detail === null && parts.primary === joined) {
    return { bodies: segments, detail: null }
  }
  return { bodies: [parts.primary], detail: parts.detail }
}

/** Right-aligned bubble shared by user and steering rows. */
function UserStyleBubble({
  content, renderMessageImages, renderMessageFiles, actions, steer = false, echo = false,
  referenceLabels = [], previewAttachments, editing = false, source, t,
}: {
  content: readonly unknown[]
  renderMessageImages: ChatNodeOwnerProps['renderMessageImages']
  /** Slot-backed file cards; falls back to an inline twin when the slot is empty. */
  renderMessageFiles?: ChatNodeOwnerProps['renderMessageFiles']
  /** Optional IconActions (or similar) below the bubble; receives the joined text. */
  actions?: (text: string) => ReactNode
  /** Mid-turn steer only. The next-turn send is ordinary idle chrome. */
  steer?: boolean
  /** Whether this is a local submission echo (invisible marker; paints like its durable replacement). */
  echo?: boolean
  /** Exact session mention labels associated by the adjacent recall node. */
  referenceLabels?: readonly string[]
  /** Local submission-echo attachments replacing the content-derived attachment sequence. */
  previewAttachments?: readonly PresentedAttachment[]
  /** Composer is staging an edit of this message. */
  editing?: boolean
  /** Durable admit source (courier notice / peer relay / auto-continue). */
  source?: unknown
  t: ChatViewSlotProps['t']
}): ReactNode {
  // Subscribe so Settings titleScheme / custom titles repaint past turns live.
  const titles = useSyncExternalStore(
    subscribeSpeechSeatTitles,
    speechSeatTitlesSnapshot,
    speechSeatTitlesSnapshot,
  )
  const { runs: baseRuns, text, rest } = surfaceRunsForBubble(content, previewAttachments)
  const truncated = (total: number): string => t('json.truncated', { total })
  const rawBodies = baseRuns.flatMap((run) => run.kind === 'text' ? [run.text] : [])
  const isHandoff = source !== null
    && typeof source === 'object'
    && 'kind' in source
    && (source as { kind?: unknown }).kind === 'handoff'
  const handoffSplit = isHandoff ? handoffBodiesFromSegments(rawBodies) : null
  const handoffDetail = handoffSplit?.detail ?? null
  // Handoff may rewrite text bodies; rebuild runs so attachment order stays put.
  const runs: readonly SurfaceRun[] = handoffSplit === null
    ? baseRuns
    : (() => {
      const next: SurfaceRun[] = []
      let bodyAt = 0
      for (const run of baseRuns) {
        if (run.kind !== 'text') {
          next.push(run)
          continue
        }
        const body = handoffSplit.bodies[bodyAt]
        bodyAt += 1
        if (body !== undefined && body.length > 0) next.push({ kind: 'text', text: body })
      }
      return next
    })()
  const showSurface = runs.length > 0 || rest.length > 0
  const totalImages = runs.reduce(
    (n, run) => n + (run.kind === 'attachments'
      ? run.attachments.filter((item) => item.type === 'image').length
      : 0),
    0,
  )
  const compactImages = totalImages > 1
  // Source overrides surface defaults (subagent notice → courier×handoff).
  // Voice×Lane stamps only — DressingAvatarSvg mounts later; no bubble dialect.
  const chrome = projectTranscriptChrome({
    surface: steer ? 'steering' : 'user',
    source,
  })
  const identity = speechIdentityLabel(source, t, titles)
  let textRunIndex = 0
  const textRunCount = runs.reduce((n, run) => n + (run.kind === 'text' ? 1 : 0), 0)
  return (
    <div
      className={css.userRow}
      data-voice={chrome.voice}
      data-lane={chrome.lane}
      data-pending-steering={steer || undefined}
      data-pending-send={!steer && echo ? true : undefined}
      data-submission-echo={echo || undefined}
      data-editing={editing || undefined}
      aria-current={editing ? 'true' : undefined}
      aria-describedby={editing ? 'xrk-edit-staging-hint' : undefined}
    >
      <div className={css.userStack}>
        {identity !== null ? (
          <span className={css.speechIdentity} data-speech-identity>
            {identity}
          </span>
        ) : null}
        {steer ? (
          <span className={css.pendingSteerBadge} role="status">
            {/* Human cut-in → 「插队中」; handoff / seat / plugin → 「回传中」.
                Session evidence: mid-turn subagent steer painted boss 插队
                while source.kind was already handoff. */}
            {isHumanOwnedUserMessage(source)
              ? t('message.pendingSteer')
              : t('message.pendingHandoff')}
          </span>
        ) : echo ? (
          // Claim→durable transcript echoes (and any mute reserveActions
          // send) must still say 「发送中」— gray edit/delete alone looked
          // like a finished bubble until the user refreshed.
          <span className={css.pendingSteerBadge} role="status">
            {t('message.pendingSend')}
          </span>
        ) : null}
        {showSurface && runs.map((run, index) => {
          if (run.kind === 'attachments') {
            return (
              <div key={`att:${index}`} className={css.attachmentRow} data-message-attachments>
                {run.attachments.map((attachment, attachmentIndex) => attachment.type === 'image'
                  ? (
                    <Fragment key={`image:${attachmentIndex}`}>
                      {renderMessageImages({
                        images: [attachment.image],
                        align: 'end',
                        compact: compactImages,
                      })}
                    </Fragment>
                  )
                  : (
                    <Fragment key={`file:${attachmentIndex}`}>
                      {renderMessageFiles?.({
                        files: [{ attachment: attachment.file }],
                        align: 'end',
                      }) ?? (
                        <span className={css.fileCard} title={attachment.file.name}>
                          <FileTypeIcon path={attachment.file.name} className={css.fileIcon} />
                          <span className={css.fileContent}>
                            <span className={css.fileName}>{attachment.file.name}</span>
                            <span className={css.fileMeta}>
                              {[fileExtension(attachment.file.name).toUpperCase().slice(0, 8), fileSizeText(attachment.file.bytes)]
                                .filter(Boolean).join(' ')}
                            </span>
                          </span>
                        </span>
                      )}
                    </Fragment>
                  ))}
              </div>
            )
          }
          const bodyIndex = textRunIndex
          textRunIndex += 1
          const isLastText = bodyIndex === textRunCount - 1
          return (
            <div key={`text:${index}`} className={css.bubble} data-message-bubble="">
              {projectUserText(run.text, bodyIndex === 0 ? referenceLabels : [])}
              {isLastText
                ? rest.map((block, i) => (
                  <JsonBlock key={i} label={t('message.extraBlock')} payload={block} truncatedLabel={truncated} />
                ))
                : null}
            </div>
          )
        })}
        {showSurface && runs.length === 0 && rest.length > 0 ? (
          <div className={css.bubble} data-message-bubble="">
            {rest.map((block, i) => (
              <JsonBlock key={i} label={t('message.extraBlock')} payload={block} truncatedLabel={truncated} />
            ))}
          </div>
        ) : null}
        {handoffDetail !== null ? (
          <details className={css.speechDetail}>
            <summary>{t('message.speech.detail')}</summary>
            <pre data-speech-detail>{handoffDetail}</pre>
          </details>
        ) : null}
        {referenceLabels.length > 0 && (
          <div className={css.referenceSummary}>
            {t('message.referenceSummary', { labels: referenceLabels.join(t('message.referenceSeparator')) })}
          </div>
        )}
      </div>
      {actions?.(text)}
    </div>
  )
}

/**
 * Render one Host-authoritative pending steering item with the same visual
 * language as its eventual durable transcript node.
 *
 * `previewAttachments` carries the local echo's blob previews when that echo is
 * still alive: a Host row only starts painting after its echo retired or never
 * had one, and durable refs are unauthorized reads until the message is logged.
 * @param props - Pending message content and conversation translator.
 * @returns the pending steering bubble.
 */
export function PendingSteeringBubble({ content, previewAttachments, renderMessageImages, renderMessageFiles, steer = false, source, onWithdraw, t }: {
  content: readonly unknown[]
  /** Local echo previews replacing the content-derived attachment sequence. */
  previewAttachments?: readonly PresentedAttachment[]
  renderMessageImages: ChatNodeOwnerProps['renderMessageImages']
  renderMessageFiles?: ChatNodeOwnerProps['renderMessageFiles']
  steer?: boolean
  /** Face admit source — required for handoff peel / courier chrome / 回传中. */
  source?: unknown
  onWithdraw?: (() => void) | undefined
  t: ChatViewSlotProps['t']
}): ReactNode {
  // Courier / seat steers are not human 插队 — hide withdraw (boss chrome).
  const humanOwned = isHumanOwnedUserMessage(source)
  return (
    <UserStyleBubble
      content={content}
      {...(previewAttachments === undefined ? {} : { previewAttachments })}
      renderMessageImages={renderMessageImages}
      {...(renderMessageFiles === undefined ? {} : { renderMessageFiles })}
      steer={steer}
      source={source}
      t={t}
      actions={text => (
        <MessageIconActions
          text={text}
          clock="start"
          className={css.actions}
          t={t}
          {...(humanOwned && onWithdraw !== undefined ? { onWithdraw } : {})}
        />
      )}
    />
  )
}

/**
 * Render one local transcript or steering submission echo with the same
 * visual language as the Host occurrence that replaces it: draft text plus
 * object-URL previews, visible from the submit click until the durable
 * `user/message` or steering occurrence renders.
 * @param props - the session snapshot's pending submission and render seats.
 * @returns the echoed user bubble.
 */
export function PendingSubmissionBubble({ submission, renderMessageImages, renderMessageFiles, steer = false, onWithdraw, reserveActions = false, t }: {
  submission: PendingSubmission
  renderMessageImages: ChatNodeOwnerProps['renderMessageImages']
  renderMessageFiles?: ChatNodeOwnerProps['renderMessageFiles']
  steer?: boolean
  onWithdraw?: (() => void) | undefined
  /** Hold edit/delete slots until the durable user row replaces this echo. */
  reserveActions?: boolean
  t: ChatViewSlotProps['t']
}): ReactNode {
  const content = useMemo(
    () => (submission.text === '' ? [] : [{ type: 'text', text: submission.text }]),
    [submission.text],
  )
  const previewAttachments = useMemo<readonly PresentedAttachment[]>(
    () => submission.attachments.length === 0
      ? []
      : previewAttachmentsOf(submission.attachments),
    [submission.attachments],
  )
  return (
    <UserStyleBubble
      content={content}
      {...(previewAttachments.length === 0 ? {} : { previewAttachments })}
      renderMessageImages={renderMessageImages}
      {...(renderMessageFiles === undefined ? {} : { renderMessageFiles })}
      steer={steer}
      echo
      t={t}
      actions={text => (
        <MessageIconActions
          text={text}
          time={submission.time}
          clock="start"
          className={css.actions}
          t={t}
          onWithdraw={onWithdraw}
          reserveEditDelete={reserveActions}
        />
      )}
    />
  )
}

/**
 * User and admitted-steering keyed Chat renderer.
 * Edit/delete apply to both the turn opener (`user`) and mid-turn 插话
 * (`steering`); regenerate lives on the turn-tail and never targets steering.
 */
export const UserMessageNodeView = memo(function UserMessageNodeView({
  node, steer = false, editAt, deleteAt, withdrawSteer, renderMessageImages, renderMessageFiles, useSession, t,
}: ChatNodeViewProps<'user' | 'steering'>) {
  const data = node.data
  // Host may still list this rpc after the durable user/message lands (pause /
  // refresh before FIFO claim finishes). Match any placement so the bubble
  // keeps 「插队中」/「发送中」 instead of a copy-only finished look.
  const hostQueueRow = useSession((s) => {
    const rpcId = data.source !== null && typeof data.source === 'object' && 'rpcId' in data.source
      ? data.source.rpcId
      : undefined
    const messageId = 'messageId' in data ? data.messageId : undefined
    return s.queue.find(row => (
      (typeof rpcId === 'string' && row.rpcId === rpcId)
      || (typeof messageId === 'string' && (row.messageId === messageId || row.id === messageId))
    ))
  })
  const pendingAdmitId = hostQueueRow?.placement === 'steering' ? hostQueueRow.id : undefined
  const pendingSend = hostQueueRow !== undefined && hostQueueRow.placement !== 'steering'
  const liveSteer = steer || pendingAdmitId !== undefined
  const text = useMemo(() => visibleUserTexts(data.content).join(''), [data.content])
  const copyPayload = useMemo(() => clipboardTextForUserMessage(data.content), [data.content])
  const canEdit = text.trim() !== '' || userMessageHasMedia(data.content)
  const editStaging = useSyncExternalStore(subscribeEditStaging, getEditStaging, getEditStaging)
  const editing = editStaging !== null && editStaging.seq === data.seq
  const autoContinue = data.source !== null
    && typeof data.source === 'object'
    && 'kind' in data.source
    && data.source.kind === 'auto-continue'
  // Ownership is protocol (human omit/`kind:user`), not Voice×Lane chrome.
  const humanOwned = isHumanOwnedUserMessage(data.source)
  const bubble = (
    <UserStyleBubble
      content={data.content}
      renderMessageImages={renderMessageImages}
      renderMessageFiles={renderMessageFiles}
      {...data.referenceLabels === undefined ? {} : { referenceLabels: data.referenceLabels }}
      steer={liveSteer}
      echo={pendingSend}
      editing={editing}
      source={data.source}
      t={t}
      actions={() => (
        <MessageIconActions
          text={copyPayload}
          time={data.time}
          clock="start"
          className={css.actions}
          t={t}
          // Two different questions, deliberately kept apart: `steer` /
          // `liveSteer` is ChatView's flow-tail verdict (still mid-turn → no
          // edit/delete), `pendingAdmitId` is whether a withdrawable steering
          // row still exists. Host may also keep a queued row after pause —
          // `pendingSend` gates actions the same way without offering withdraw.
          onEdit={
            !humanOwned || liveSteer || pendingSend || !canEdit || editing
              ? undefined
              : () => { editAt(data.seq, data.content) }
          }
          onDelete={
            !humanOwned || liveSteer || pendingSend || editing
              ? undefined
              : () => { deleteAt(data.seq) }
          }
          onWithdraw={pendingAdmitId === undefined ? undefined : () => { withdrawSteer(pendingAdmitId) }}
          reserveEditDelete={pendingSend}
        />
      )}
    />
  )
  if (!autoContinue) return bubble
  // Mid-turn cue: terminal turn/end max-tokens notice only lands when auto-
  // continue is exhausted; without this strip users only see flashing tools.
  return (
    <>
      <div className={css.autoContinueCap} role="status">
        <StateDot state="warning" />
        <span>{t('message.maxTokens.autoContinue')}</span>
      </div>
      {bubble}
    </>
  )
})

/** Injected-context keyed Chat renderer. */
export const ContextMessageNodeView = memo(function ContextMessageNodeView({ node, t }: ChatNodeViewProps<'context'>) {
  const data = node.data
  return (
    <ContextInjectionRow
      content={data.content}
      source={data.source}
      provenance={data.provenance}
      form={data.form}
      t={t}
    />
  )
})

/** Automatic compaction keyed Chat renderer. */
export const CompactionNodeView = memo(function CompactionNodeView({ node, t }: ChatNodeViewProps<'compaction'>) {
  return <CompactionItem node={node.data} t={t} />
})

/** Correlated retry-chain keyed Chat renderer. */
export const RetryNodeView = memo(function RetryNodeView({ node, t }: ChatNodeViewProps<'model-retry'>) {
  const data = node.data
  // Match buildViewNode: cancelled attempts are omitted or order-hidden; never
  // paint a "retry cancelled" tombstone next to turn-end abort chrome.
  if (data.current.retryState === 'cancelled') return null
  return <ModelRetryItem node={data.current} active={data.current.retryState === 'scheduled'} t={t} />
})

/** Terminal turn-error keyed Chat renderer. */
export const TurnErrorNodeView = memo(function TurnErrorNodeView({ node, t }: ChatNodeViewProps<'turn-error'>) {
  return <TurnErrorItem node={node.data} t={t} />
})

/** Max-tokens turn-end notice keyed Chat renderer. */
export const TurnMaxTokensNodeView = memo(function TurnMaxTokensNodeView({
  node, t, useSession,
}: ChatNodeViewProps<'turn-max-tokens'>) {
  return (
    <TurnMaxTokensItem
      t={t}
      turn={node.data.turn}
      useSession={useSession}
    />
  )
})

/** Explicit unknown-surface keyed Chat renderer. */
export const UnknownNodeView = memo(function UnknownNodeView({ node, t }: ChatNodeViewProps<'unknown'>) {
  const data = node.data
  return (
    <div className={css.contextRow}>
      <JsonBlock
        label={t('message.unknownSurface', { type: data.type })}
        payload={data.data}
        truncatedLabel={total => t('json.truncated', { total })}
      />
    </div>
  )
})
