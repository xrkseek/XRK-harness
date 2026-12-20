// ToolRow: the single-line tool summary row (figma component set 122:9479) —
// 16px leading slot (state dot / tool icon, chevron on hover or expanded) + title +
// separator dot + FILL-truncated summary, drawn through the shared
// DisclosureRow chrome with the whole row as the expand toggle (click /
// Enter / Space, icon→chevron hover preview). The collapsed row is always
// one line; every row with body, output, or a card material (terminal, diff,
// read, search, web, image, files) is expandable; the summary stays inline while open.
// Media cards (image gallery / file cards) replace IN/OUT when present.
// Expand state is component-local view state; initial open follows Settings
// `ui-conversation.toolsDefaultExpanded` (ToolDefaultExpandedContext).

import { Fragment, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import clsx from 'clsx'
import { projectTranscriptChrome } from '@xrkseek/client-runtime/client'
import {
  CodeBlock, DiffBlock, DisclosureRow, InspectAction, ReadBlock, SearchBlock, StateDot, TerminalBlock, WebBlock,
} from '@xrkseek/client-ui-primitives'
import type { WebBlockProps } from '@xrkseek/client-ui-primitives'
import type { TranslateNS, PropsRenderSlots } from '@xrkseek/client-ui-slots'
import type { ImageAttachmentRef } from '@xrkseek/xrk-attachment'
import { CHAT_DIFF_MAX_LINES, type DiffCardModel } from '../models/diff-card-model.ts'
import type { FileCardModel } from '../models/file-card-model.ts'
import type { ImageCardModel } from '../models/image-card-model.ts'
import { CHAT_READ_MAX_LINES, type ReadCardModel } from '../models/read-card-model.ts'
import { CHAT_SEARCH_MAX_LINES, type SearchCardModel } from '../models/search-card-model.ts'
import { terminalBlockLabels, type TerminalCardModel } from '../models/terminal-card-model.ts'
import type { ToolFileLink, ToolRowState, ToolRowVariant } from '../models/tool-call-model.ts'
import { useToolExpandState } from '../tool-default-expanded.ts'
import css from './ToolRow.module.css'

/** Voice×Lane for every tool call / result row (call + settled share one stamp). */
const TOOL_TRANSCRIPT_CHROME = projectTranscriptChrome({ surface: 'tool' })

type MediaRenderSlot = PropsRenderSlots<'tool.call.images' | 'tool.call.files'>['renderSlot']

/**
 * Session image loader, structurally the attachment package's `ImageLoader`:
 * owners may expose the settled URL synchronously so a re-mount (collapsed
 * thumb → expanded card, or a re-render) paints instead of flashing.
 */
type ToolImageLoader = ((attachment: ImageAttachmentRef) => Promise<string>) & {
  peek?: (attachment: ImageAttachmentRef) => string | undefined
}

/** Long-edge cap for an expanded Tool image card (lightbox keeps the original). */
const TOOL_IMAGE_MAX_EDGE = 280

/** Stable no-op for force-expanded rows (avoid a fresh closure every paint). */
const NOOP_TOGGLE = (): void => {}

export interface ToolRowProps {
  /** The render site's conversation locale seat (terminal/code body copy). */
  t: TranslateNS<'conversation'>
  variant: ToolRowVariant
  /** Wire tool name for tool-owned styling layered over the generic variant. */
  toolName?: string | undefined
  /** Leading 16px tool icon, shown while collapsed and not running/failed. */
  icon: ReactNode
  title: string
  summary: string
  summarySuffix?: string | null | undefined
  /** Expanded-body input text; null = no input section. */
  body: string | null
  /**
   * Custom expanded body. Use when the row's substance is not one of the
   * built-in block materials (e.g. the TTS playback bar): it replaces the
   * IN/OUT card and card chain, and its presence alone makes the row
   * expandable. The collapsed row stays the usual one-line summary.
   */
  bodyContent?: ReactNode | null | undefined
  /** Flattened result text for the expanded Output section; null/absent = no output section. */
  output?: string | null | undefined
  errorSummary?: string | null | undefined
  terminal?: TerminalCardModel | null | undefined
  diff?: DiffCardModel | null | undefined
  read?: ReadCardModel | null | undefined
  /**
   * Image-card material. Rendered through `tool.call.images` when loadImage is
   * available; otherwise label + meta still show (never fall back to IN/OUT).
   */
  image?: ImageCardModel | null | undefined
  /**
   * File / video card material. Rendered through `tool.call.files` when the
   * slot is filled; otherwise a text list of names under the label.
   */
  files?: FileCardModel | null | undefined
  /** Dispatch image/file galleries through tool-owned slots. */
  renderSlot?: MediaRenderSlot | undefined
  loadImage?: ToolImageLoader | undefined
  search?: SearchCardModel | null | undefined
  web?: WebBlockProps | null | undefined
  state: ToolRowState
  filePath?: string | undefined
  /**
   * Multi-file openable links (present deliverables). When set with
   * `onOpenFile`, each path renders as its own underlined control.
   */
  fileLinks?: readonly ToolFileLink[] | undefined
  onOpenFile?: ((path: string) => void) | undefined
  inspect?: (() => void) | undefined
  /**
   * Keep the row expanded whenever it has body/output/card material.
   * Used by deliverable rows (`present`) that must not hide IN/OUT.
   */
  forceExpanded?: boolean | undefined
}

function leadingFor(state: ToolRowState, icon: ReactNode): ReactNode {
  switch (state) {
    case 'error': return <StateDot state="error" />
    case 'stopped': return <StateDot state="warning" />
    default: return icon
  }
}

function stateStatus(state: ToolRowState, t: TranslateNS<'conversation'>): string | null {
  switch (state) {
    case 'running': return t('row.running')
    case 'error': return t('row.failed')
    case 'stopped': return t('row.stopped')
    default: return null
  }
}

/** Compact collapsed-row thumb for the first durable image (Codex/Cursor peek). */
function CollapsedThumb({
  attachment,
  loadImage,
}: {
  attachment: ImageAttachmentRef
  loadImage: ToolImageLoader
}) {
  const [url, setUrl] = useState<string | null>(() => loadImage.peek?.(attachment) ?? null)
  // loadImage is rebuilt every chat paint; attachment objects are too. Identity
  // for reload is the durable id — otherwise a running thumb flickers
  // placeholder→url on every args/result projection.
  const loadRef = useRef(loadImage)
  const attachmentRef = useRef(attachment)
  useEffect(() => { loadRef.current = loadImage }, [loadImage])
  useEffect(() => { attachmentRef.current = attachment }, [attachment])
  const attachmentId = attachment.attachmentId
  useEffect(() => {
    let alive = true
    void loadRef.current(attachmentRef.current).then(
      (next) => { if (alive) setUrl(next) },
      () => { /* peek is best-effort */ },
    )
    return () => { alive = false }
  }, [attachmentId])
  if (url === null) {
    return <span className={css.thumbPlaceholder} aria-hidden data-tool-thumb="" />
  }
  return (
    <img
      className={css.thumb}
      src={url}
      alt=""
      data-tool-thumb=""
      draggable={false}
    />
  )
}

export function ToolRow({
  t,
  variant,
  toolName,
  icon,
  title,
  summary,
  summarySuffix,
  body,
  bodyContent,
  output,
  errorSummary,
  terminal,
  diff,
  read,
  image,
  files,
  renderSlot,
  loadImage,
  search,
  web,
  state,
  filePath,
  fileLinks,
  onOpenFile,
  inspect,
  forceExpanded = false,
}: ToolRowProps) {
  const [expanded, toggleExpand] = useToolExpandState()
  const terminalBody = terminal ?? null
  const diffBody = diff ?? null
  const readBody = read ?? null
  // Image / file cards own the expanded surface whenever material exists —
  // even without loadImage / renderSlot (show label + meta / name list).
  const imageBody = image ?? null
  const filesBody = files ?? null
  const searchBody = search ?? null
  const webBody = web ?? null
  const customBody = bodyContent ?? null
  const outputText = output ?? null
  const card = terminalBody ?? diffBody ?? readBody ?? imageBody ?? filesBody ?? searchBody ?? webBody
  const expandable = body !== null || customBody !== null || outputText !== null || card !== null
  // Deliverable rows stay open; Settings default / manual toggle still apply
  // to explore tools.
  const open = expandable && (forceExpanded || expanded)
  const status = stateStatus(state, t)
  const failureLine = state === 'error' ? errorSummary ?? null : null
  const summaryText = failureLine ?? summary
  const suffix = failureLine === null ? summarySuffix ?? null : null
  const multiLinks = fileLinks !== undefined && fileLinks.length > 0
    && onOpenFile !== undefined && failureLine === null
  const fileLink = !multiLinks
    && filePath !== undefined && onOpenFile !== undefined && failureLine === null
  // Peek while running too — i2i rows carry reference thumbs before the result lands.
  const thumbAttachment = !open
    && (state === 'ok' || state === 'running')
    && imageBody !== null
    && loadImage !== undefined
    ? imageBody.images[0]?.attachment
    : undefined
  const openFile = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    if (filePath !== undefined) onOpenFile?.(filePath)
  }
  const openLinkedFile = (path: string) => (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    onOpenFile?.(path)
  }
  const fileLinkKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
  }
  const cardBody = variant === 'code' ? null : body
  // forceExpanded present may clear the path summary (paths live in the body)
  // but still needs the showing/shown suffix beside the title.
  const showSummarySlot = multiLinks || summaryText !== ''
    || (forceExpanded && suffix !== null)
  return (
    <div
      className={css.root}
      data-variant={variant}
      data-tool={toolName}
      data-state={state}
      data-voice={TOOL_TRANSCRIPT_CHROME.voice}
      data-lane={TOOL_TRANSCRIPT_CHROME.lane}
      data-force-expanded={forceExpanded || undefined}
    >
      {status !== null && <span className={css.visuallyHidden}>{status}</span>}
      <DisclosureRow
        rowClassName={css.row}
        leadingClassName={css.leading}
        titleClassName={css.title}
        chevronClassName={css.chevron}
        icon={leadingFor(state, icon)}
        title={title}
        open={open}
        expandable={expandable && !forceExpanded}
        expandOnRowClick={!forceExpanded}
        keepContentWhenOpen
        onToggle={forceExpanded ? NOOP_TOGGLE : toggleExpand}
        collapsedContent={(
          (thumbAttachment !== undefined && loadImage !== undefined) || showSummarySlot
        ) ? (
          <>
            {thumbAttachment !== undefined && loadImage !== undefined
              ? <CollapsedThumb attachment={thumbAttachment} loadImage={loadImage} />
              : null}
            {showSummarySlot && (() => {
              const pathSlot = multiLinks ? (
                <span className={css.fileLinks}>
                  {fileLinks!.map((link, i) => (
                    <Fragment key={`${link.path}\0${String(i)}`}>
                      {!forceExpanded && i > 0
                        ? <span className={css.fileLinkSep} aria-hidden>·</span>
                        : null}
                      <button
                        type="button"
                        className={css.fileLinkItem}
                        onClick={openLinkedFile(link.path)}
                        onKeyDown={fileLinkKeyDown}
                      >
                        {link.label}
                      </button>
                    </Fragment>
                  ))}
                </span>
              ) : fileLink ? (
                <button
                  type="button"
                  className={css.fileLink}
                  onClick={openFile}
                  onKeyDown={fileLinkKeyDown}
                >
                  {summaryText}
                </button>
              ) : (
                <span
                  className={clsx(css.summary, failureLine !== null && css.errorSummary)}
                >
                  {summaryText}
                </span>
              )
              // forceExpanded (present): status stays on the title line; paths
              // stack underneath. Collapsed rows keep sep · paths · suffix.
              if (forceExpanded) {
                return (
                  <>
                    {suffix !== null ? <span className={css.summarySuffix}>{suffix}</span> : null}
                    {pathSlot}
                  </>
                )
              }
              return (
                <>
                  <span className={css.sep} aria-hidden />
                  {pathSlot}
                  {suffix !== null ? <span className={css.summarySuffix}>{suffix}</span> : null}
                </>
              )
            })()}
          </>
        ) : false}
      >
        <div className={css.bodyWrap}>
          {customBody !== null
            ? customBody
            : terminalBody !== null
            ? (
              <TerminalBlock
                {...terminalBody.card}
                maxLines={Infinity}
                labels={terminalBlockLabels(t)}
                className={css.terminalBody}
              />
            )
            : diffBody !== null
              ? <DiffBlock {...diffBody.card} maxLines={CHAT_DIFF_MAX_LINES} className={css.diffBody} />
              : readBody !== null
                ? <ReadBlock {...readBody} maxLines={CHAT_READ_MAX_LINES} className={css.readBody} />
                : imageBody !== null
                  ? (
                    <div className={css.imageBody} data-tool-media="image">
                      {imageBody.label !== ''
                        ? <div className={css.imageLabel}>{imageBody.label}</div>
                        : null}
                      {(() => {
                        const results = imageBody.images.filter((entry) => entry.role !== 'reference')
                        const references = imageBody.images.filter((entry) => entry.role === 'reference')
                        const split = results.length > 0 && references.length > 0
                        const renderGallery = (
                          entries: typeof imageBody.images,
                        ) => (renderSlot !== undefined && loadImage !== undefined
                          ? renderSlot('tool.call.images', {
                            images: entries.map((entry) => ({ attachment: entry.attachment })),
                            loadImage,
                            align: 'start',
                            maxEdge: TOOL_IMAGE_MAX_EDGE,
                          })
                          : (
                            <div className={css.mediaFallback} role="status">
                              {entries.map((entry) => entry.attachment.name
                                ?? entry.attachment.attachmentId).join(' · ')}
                            </div>
                          ))
                        if (!split) {
                          return renderGallery(imageBody.images)
                        }
                        return (
                          <>
                            <div className={css.imageSection}>{t('image.result')}</div>
                            {renderGallery(results)}
                            <div className={css.imageSection}>{t('image.reference')}</div>
                            {renderGallery(references)}
                          </>
                        )
                      })()}
                      {imageBody.text !== ''
                        ? <div className={css.imageMeta}>{imageBody.text}</div>
                        : null}
                    </div>
                  )
                  : filesBody !== null
                    ? (
                      <div className={css.imageBody} data-tool-media="file">
                        {filesBody.label !== ''
                          ? <div className={css.imageLabel}>{filesBody.label}</div>
                          : null}
                        {renderSlot !== undefined
                          ? renderSlot('tool.call.files', {
                            files: filesBody.files,
                            align: 'start',
                          })
                          : (
                            <div className={css.mediaFallback} role="status">
                              {filesBody.files.map((entry) => entry.attachment.name).join(' · ')}
                            </div>
                          )}
                        {filesBody.text !== ''
                          ? <div className={css.imageMeta}>{filesBody.text}</div>
                          : null}
                      </div>
                    )
                    : searchBody !== null
                      ? (
                        <>
                          <SearchBlock {...searchBody.card} maxLines={CHAT_SEARCH_MAX_LINES} className={css.searchBody} />
                          {searchBody.recovery !== undefined && (
                            <div className={css.searchRecovery}>{searchBody.recovery}</div>
                          )}
                        </>
                      )
                      : webBody !== null
                        ? <WebBlock {...webBody} className={css.webBody} />
                        : (
                          <>
                            {variant === 'code' && body !== null && (
                              <div className={css.bodyScroll}>
                                <CodeBlock code={body} lang="typescript" copyLabel={t('copy')} copiedLabel={t('copied')} className={css.codeBody} />
                              </div>
                            )}
                            {(cardBody !== null || outputText !== null) && (
                              <div className={css.ioCard}>
                                {cardBody !== null && (
                                  <div className={css.ioSection}>
                                    <span className={css.ioLabel}>IN</span>
                                    <span className={css.ioText} data-selectable-text="">
                                      {cardBody}
                                    </span>
                                  </div>
                                )}
                                {cardBody !== null && outputText !== null && (
                                  <span className={css.ioDivider} aria-hidden />
                                )}
                                {outputText !== null && (
                                  <div className={css.ioSection}>
                                    <span className={css.ioLabel}>OUT</span>
                                    <span
                                      className={css.ioText}
                                      data-selectable-text=""
                                      data-error={state === 'error' || undefined}
                                    >
                                      {outputText}
                                    </span>
                                  </div>
                                )}
                              </div>
                            )}
                          </>
                        )}
          {inspect !== undefined && (
            <InspectAction onClick={inspect} />
          )}
        </div>
      </DisclosureRow>
    </div>
  )
}
