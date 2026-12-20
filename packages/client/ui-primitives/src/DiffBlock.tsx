// DiffBlock: the inline-diff surface for a file mutation (write/edit) — a copy
// control over one or more per-file hunks. Both layouts align the old/new
// sides line-by-line (LCS), so unchanged lines stay context rows instead of
// being painted as whole-file removals + additions; unified stacks each
// change block's removals above its additions, and split mode (DSH ReviewTab /
// Codex side-by-side subset) pairs deletions with additions in two columns
// with synchronized scroll. Syntax highlighting reuses CodeBlock/ReadBlock
// shiki (`highlightLines`) per side, keyed off the hunk path's file extension.

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import clsx from 'clsx'
import { fileExtension } from './FileTypeIcon.tsx'
import { useCopyFeedback } from './use-copy-feedback.ts'
import {
  grammarLoadCount,
  highlightLines,
  subscribeGrammarLoaded,
  type HighlightSpan,
} from './markdown/highlight.ts'
import css from './DiffBlock.module.css'

/**
 * Output lines shown before the height cap collapses the middle. Matches
 * {@link DEFAULT_TERMINAL_MAX_LINES} so a diff card and a terminal card cut a
 * long body at the same place.
 */
export const DEFAULT_DIFF_MAX_LINES = 16

/**
 * One file's change, in the shape {@link DiffBlock} draws. Structurally the
 * render-intent contract's `FileDiff`, redeclared here so this primitive stays
 * free of the tool contract (the terminal card's decoupling, applied to diffs).
 */
export interface DiffHunk {
  /** The changed file's path, drawn verbatim as the hunk's header (the tool's model-facing path). */
  path: string
  /** Prior content, or `null` for a new file / an overwrite (nothing on the removed side). */
  oldText: string | null
  /** Content after the change (the added side). */
  newText: string
}

/** Unified (stacked) vs side-by-side columns. */
export type DiffLayout = 'unified' | 'split'

/**
 * Display copy for the diff toolbar. Owners pass localized labels (this
 * package is cordis-free); omitted fields keep the built-in Chinese defaults.
 */
export interface DiffBlockLabels {
  /** Switch to unified layout (aria + button when currently split). */
  toUnifiedAria: string
  toUnified: string
  toUnifiedTitle: string
  /** Switch to split layout (aria + button when currently unified). */
  toSplitAria: string
  toSplit: string
  toSplitTitle: string
  wrapOnAria: string
  wrapOn: string
  wrapOnTitle: string
  wrapOffAria: string
  wrapOff: string
  wrapOffTitle: string
  copy: string
  copied: string
  collapseAria: string
  collapse: string
  expandAria: (hidden: number) => string
  expand: (hidden: number) => string
  /** Footer summary: `└ +{added} -{removed} · {files} file(s)`. */
  footer: (added: number, removed: number, files: number) => string
}

const DEFAULT_DIFF_LABELS: DiffBlockLabels = {
  toUnifiedAria: '切换为统一视图',
  toUnified: '统一',
  toUnifiedTitle: '统一视图',
  toSplitAria: '切换为分栏视图',
  toSplit: '分栏',
  toSplitTitle: '分栏视图',
  wrapOnAria: '开启自动换行',
  wrapOn: '换行',
  wrapOnTitle: '换行',
  wrapOffAria: '关闭自动换行',
  wrapOff: '不换行',
  wrapOffTitle: '不换行',
  copy: '复制',
  copied: '复制成功',
  collapseAria: '收起差异',
  collapse: '收起',
  expandAria: hidden => `展开其余 ${hidden} 行差异`,
  expand: hidden => `… 其余 ${hidden} 行`,
  footer: (added, removed, files) =>
    `└ +${added} -${removed} · ${files} file${files === 1 ? '' : 's'}`,
}

export interface DiffBlockProps {
  /** One entry per applied hunk, in file order; empty renders nothing. */
  diffs: DiffHunk[]
  /** Height cap in body lines before the middle collapses (default {@link DEFAULT_DIFF_MAX_LINES}). */
  maxLines?: number | undefined
  /** Extra class merged onto the wrapper (callers position; this component draws). */
  className?: string | undefined
  /**
   * Initial layout. User can toggle; omit for unified (back-compat).
   * Split pairs old/new columns with synced vertical scroll.
   */
  layout?: DiffLayout | undefined
  /**
   * Soft-wrap long lines (DSH ReviewTab wrap). Default false keeps `white-space: pre`
   * so indentation stays readable; the toolbar can toggle at runtime.
   */
  wrap?: boolean | undefined
  /**
   * When the surrounding chrome already names the file (Overview / turn-tail
   * review picker), hide the in-diff path header so the basename is not drawn
   * twice — especially loud for newly created single-file reviews.
   */
  hidePath?: boolean | undefined
  /** Localized display copy; omitted fields keep the built-in defaults. */
  labels?: Partial<DiffBlockLabels> | undefined
}

/** A single rendered body line and its role, so the height cap slices a flat list. */
interface DiffRow {
  kind: 'path' | 'del' | 'add' | 'ctx' | 'gap'
  text: string
  /** 1-based old-side line number (del rows). */
  oldNo?: number
  /** 1-based new-side line number (add rows). */
  newNo?: number
  /** Optional shiki runs for the line body (absent = plain monospace). */
  spans?: readonly HighlightSpan[]
}

/** One cell of a side-by-side row: a changed line or a shared context line. */
interface SplitSide {
  text: string
  kind: 'del' | 'add' | 'ctx'
  oldNo?: number
  newNo?: number
  spans?: readonly HighlightSpan[]
}

/** One paired side-by-side row (DSH ReviewTab `splitRows` subset). */
interface SplitPair {
  left?: SplitSide
  right?: SplitSide
}

/** One aligned line of a hunk's LCS walk; indices are 1-based within the hunk. */
type AlignedLine =
  | { kind: 'ctx'; text: string; oldIndex: number; newIndex: number }
  | { kind: 'del'; text: string; oldIndex: number }
  | { kind: 'add'; text: string; newIndex: number }

/** Above this many DP cells the middle falls back to all-removed + all-added. */
const ALIGN_MAX_CELLS = 1_000_000

/**
 * Align old/new content lines with a longest-common-subsequence walk so
 * unchanged lines are emitted as context and only real edits carry `-`/`+`.
 * Common head/tail runs are trimmed first (cheap, and the common case for an
 * edit). Inside each change block removals precede additions so unified rows
 * still read as removed-block-above-added-block. When the remaining middle is
 * too large for the DP table (`ALIGN_MAX_CELLS`) it degrades to the previous
 * whole-middle removed + added pair instead of stalling the render.
 * @param oldLines - the hunk's prior content lines.
 * @param newLines - the hunk's new content lines.
 * @returns the aligned lines in display order.
 */
function alignLines(oldLines: readonly string[], newLines: readonly string[]): AlignedLine[] {
  let head = 0
  const minLen = Math.min(oldLines.length, newLines.length)
  while (head < minLen && oldLines[head] === newLines[head]) head++
  let oldTail = oldLines.length
  let newTail = newLines.length
  while (
    oldTail > head &&
    newTail > head &&
    oldLines[oldTail - 1] === newLines[newTail - 1]
  ) {
    oldTail--
    newTail--
  }
  const ops: AlignedLine[] = []
  for (let i = 0; i < head; i++) {
    ops.push({ kind: 'ctx', text: oldLines[i]!, oldIndex: i + 1, newIndex: i + 1 })
  }
  const oldMid = oldLines.slice(head, oldTail)
  const newMid = newLines.slice(head, newTail)
  const n = oldMid.length
  const m = newMid.length
  if (n === 0 || m === 0 || n * m > ALIGN_MAX_CELLS) {
    for (let i = 0; i < n; i++) {
      ops.push({ kind: 'del', text: oldMid[i]!, oldIndex: head + i + 1 })
    }
    for (let j = 0; j < m; j++) {
      ops.push({ kind: 'add', text: newMid[j]!, newIndex: head + j + 1 })
    }
  } else {
    const width = m + 1
    const dp = new Uint32Array((n + 1) * width)
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * width + j] = oldMid[i] === newMid[j]
          ? dp[(i + 1) * width + j + 1]! + 1
          : Math.max(dp[(i + 1) * width + j]!, dp[i * width + j + 1]!)
      }
    }
    let dels: AlignedLine[] = []
    let adds: AlignedLine[] = []
    const flush = (): void => {
      for (const op of dels) ops.push(op)
      for (const op of adds) ops.push(op)
      dels = []
      adds = []
    }
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (oldMid[i] === newMid[j]) {
        flush()
        ops.push({ kind: 'ctx', text: oldMid[i]!, oldIndex: head + i + 1, newIndex: head + j + 1 })
        i++
        j++
      } else if (dp[(i + 1) * width + j]! >= dp[i * width + j + 1]!) {
        dels.push({ kind: 'del', text: oldMid[i]!, oldIndex: head + i + 1 })
        i++
      } else {
        adds.push({ kind: 'add', text: newMid[j]!, newIndex: head + j + 1 })
        j++
      }
    }
    while (i < n) {
      dels.push({ kind: 'del', text: oldMid[i]!, oldIndex: head + i + 1 })
      i++
    }
    while (j < m) {
      adds.push({ kind: 'add', text: newMid[j]!, newIndex: head + j + 1 })
      j++
    }
    flush()
  }
  for (let k = 0; k < oldLines.length - oldTail; k++) {
    ops.push({
      kind: 'ctx',
      text: oldLines[oldTail + k]!,
      oldIndex: oldTail + k + 1,
      newIndex: newTail + k + 1,
    })
  }
  return ops
}

/** The aligned lines plus each side's shiki runs and line counts for one hunk. */
function layoutHunk(diff: DiffHunk): {
  lines: AlignedLine[]
  oldHl: (readonly HighlightSpan[])[] | undefined
  newHl: (readonly HighlightSpan[])[]
  oldCount: number
  newCount: number
} {
  const lang = langFromDiffPath(diff.path)
  const oldLines = diff.oldText !== null ? contentLines(diff.oldText) : []
  const newLines = contentLines(diff.newText)
  return {
    lines: alignLines(oldLines, newLines),
    oldHl: diff.oldText !== null ? highlightLines(diff.oldText, lang) : undefined,
    newHl: highlightLines(diff.newText, lang),
    oldCount: oldLines.length,
    newCount: newLines.length,
  }
}

/** Map a hunk path to a highlighter language id (file extension). */
function langFromDiffPath(path: string): string | undefined {
  const ext = fileExtension(path).toLowerCase()
  return ext.length > 0 ? ext : undefined
}

function renderSpans(spans: readonly HighlightSpan[]): ReactNode {
  return spans.map((span, index) => (
    <span key={index} style={span.style as CSSProperties}>{span.text}</span>
  ))
}

function renderLineBody(text: string, spans: readonly HighlightSpan[] | undefined): ReactNode {
  if (spans === undefined || spans.length === 0) return text
  return renderSpans(spans)
}

/** Local exhaustiveness helper — this package does not depend on `dsh-llm`. */
/* v8 ignore next 3 -- closed-union backstop; only reached if a row kind is forged */
function assertNever(value: never): never {
  throw new Error(`unreachable diff row kind: ${String(value)}`)
}

/** The dim class per row kind (path/gap chrome vs the diff's own +/- colors). */
const ROW_CLASS: Record<DiffRow['kind'], string | undefined> = {
  path: css.path,
  del: css.del,
  add: css.add,
  ctx: undefined,
  gap: css.gap,
}

/**
 * Flatten the hunks into the body's rows plus the footer counts. A path header
 * opens each new file; a same-file second hunk (a scattered edit) opens with a
 * `⋯` gap instead of repeating the path. Old/new content is line-aligned
 * ({@link alignLines}) so unchanged lines are neutral `ctx` rows and only real
 * removals/additions count toward `removed`/`added`. Line numbers run on
 * across same-file hunks. The file count is of DISTINCT paths, matching the TUI
 * diff card's footer, so two hunks in one file read as `1 file` on both front
 * ends.
 * @param diffs - the hunks to render.
 * @returns the body rows, the +/- totals, and the distinct-file count.
 */
function buildRows(
  diffs: DiffHunk[],
  hidePath = false,
): { rows: DiffRow[]; added: number; removed: number; files: number } {
  const rows: DiffRow[] = []
  const paths = new Set<string>()
  let added = 0
  let removed = 0
  let prevPath: string | undefined
  let oldBase = 0
  let newBase = 0
  for (const diff of diffs) {
    paths.add(diff.path)
    if (diff.path !== prevPath) {
      if (!hidePath) rows.push({ kind: 'path', text: diff.path })
      oldBase = 0
      newBase = 0
    } else {
      rows.push({ kind: 'gap', text: '⋯' })
    }
    prevPath = diff.path
    const { lines, oldHl, newHl, oldCount, newCount } = layoutHunk(diff)
    for (const line of lines) {
      if (line.kind === 'ctx') {
        const spans = oldHl?.[line.oldIndex - 1]
        rows.push({
          kind: 'ctx',
          text: line.text,
          oldNo: oldBase + line.oldIndex,
          newNo: newBase + line.newIndex,
          ...(spans !== undefined ? { spans } : {}),
        })
      } else if (line.kind === 'del') {
        const spans = oldHl?.[line.oldIndex - 1]
        rows.push({
          kind: 'del',
          text: line.text,
          oldNo: oldBase + line.oldIndex,
          ...(spans !== undefined ? { spans } : {}),
        })
        removed++
      } else {
        const spans = newHl?.[line.newIndex - 1]
        rows.push({
          kind: 'add',
          text: line.text,
          newNo: newBase + line.newIndex,
          ...(spans !== undefined ? { spans } : {}),
        })
        added++
      }
    }
    oldBase += oldCount
    newBase += newCount
  }
  return { rows, added, removed, files: paths.size }
}

/**
 * Pair old/new lines for side-by-side from the same LCS alignment: context
 * lines fill both columns, and each change block's deletions align with its
 * additions row-by-row (DSH ReviewTab `splitRows` flush semantics).
 */
function buildSplit(diffs: DiffHunk[]): {
  sections: { path: string; pairs: SplitPair[] }[]
  added: number
  removed: number
  files: number
} {
  const sections: { path: string; pairs: SplitPair[] }[] = []
  const paths = new Set<string>()
  let added = 0
  let removed = 0
  let prevPath: string | undefined
  let oldBase = 0
  let newBase = 0
  for (const diff of diffs) {
    paths.add(diff.path)
    if (diff.path !== prevPath) {
      oldBase = 0
      newBase = 0
    }
    prevPath = diff.path
    const { lines, oldHl, newHl, oldCount, newCount } = layoutHunk(diff)
    const pairs: SplitPair[] = []
    let i = 0
    while (i < lines.length) {
      const line = lines[i]!
      if (line.kind === 'ctx') {
        const leftSpans = oldHl?.[line.oldIndex - 1]
        const rightSpans = newHl?.[line.newIndex - 1]
        pairs.push({
          left: {
            text: line.text,
            kind: 'ctx',
            oldNo: oldBase + line.oldIndex,
            ...(leftSpans !== undefined ? { spans: leftSpans } : {}),
          },
          right: {
            text: line.text,
            kind: 'ctx',
            newNo: newBase + line.newIndex,
            ...(rightSpans !== undefined ? { spans: rightSpans } : {}),
          },
        })
        i++
        continue
      }
      // One change block between context runs: pair removals with additions.
      const dels: Extract<AlignedLine, { kind: 'del' }>[] = []
      const adds: Extract<AlignedLine, { kind: 'add' }>[] = []
      while (i < lines.length && lines[i]!.kind !== 'ctx') {
        const op = lines[i]!
        if (op.kind === 'del') {
          dels.push(op)
          removed++
        } else if (op.kind === 'add') {
          adds.push(op)
          added++
        }
        i++
      }
      const n = Math.max(dels.length, adds.length)
      for (let k = 0; k < n; k++) {
        const left = dels[k]
        const right = adds[k]
        const leftSpans = left !== undefined ? oldHl?.[left.oldIndex - 1] : undefined
        const rightSpans = right !== undefined ? newHl?.[right.newIndex - 1] : undefined
        pairs.push({
          ...(left !== undefined
            ? {
              left: {
                text: left.text,
                kind: 'del' as const,
                oldNo: oldBase + left.oldIndex,
                ...(leftSpans !== undefined ? { spans: leftSpans } : {}),
              },
            }
            : {}),
          ...(right !== undefined
            ? {
              right: {
                text: right.text,
                kind: 'add' as const,
                newNo: newBase + right.newIndex,
                ...(rightSpans !== undefined ? { spans: rightSpans } : {}),
              },
            }
            : {}),
        })
      }
    }
    oldBase += oldCount
    newBase += newCount
    sections.push({ path: diff.path, pairs })
  }
  return { sections, added, removed, files: paths.size }
}

/**
 * Split a side's text into its content lines. Empty text is zero lines (a full
 * deletion's `newText` or a create's absent `oldText` side draws nothing), and a
 * single trailing newline is a line terminator rather than an extra empty line —
 * the same terminator rule TerminalBlock applies to command output. An interior
 * blank line (a genuine `\n\n`) survives.
 * @param text - the removed or added side's text.
 * @returns the content lines, without the terminating newline.
 */
function contentLines(text: string): string[] {
  if (text === '') return []
  const endsWithNewline = text.endsWith('\n')
  const body = endsWithNewline ? text.slice(0, -1) : text
  return body.length === 0 ? [''] : body.split('\n')
}

function renderUnifiedLine(row: DiffRow): ReactNode {
  if (row.kind !== 'del' && row.kind !== 'add' && row.kind !== 'ctx') return row.text
  const sign = row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' '
  const lineNo = row.kind === 'add' ? (row.newNo ?? '') : (row.oldNo ?? '')
  return (
    <>
      <span className={css.gutter} aria-hidden="true" data-diff-gutter="" data-sides="one">
        <span className={css.gutterNo}>{lineNo}</span>
        <span className={css.sign}>{sign}</span>
      </span>
      <span className={css.lineText} data-diff-highlight={row.spans !== undefined ? 'true' : undefined}>
        {renderLineBody(row.text, row.spans)}
      </span>
    </>
  )
}

function renderSplitSide(
  side: SplitSide | undefined,
  emptyClass: string,
): ReactNode {
  if (side === undefined) {
    return <div className={clsx(css.line, emptyClass)}>{'\u00a0'}</div>
  }
  const lineNo = side.oldNo ?? side.newNo ?? ''
  const sign = side.kind === 'add' ? '+' : side.kind === 'del' ? '-' : ' '
  const tone = side.kind === 'del' ? css.del : side.kind === 'add' ? css.add : undefined
  return (
    <div className={clsx(css.line, tone)}>
      <span className={css.gutter} aria-hidden="true" data-diff-gutter="" data-sides="one">
        <span className={css.gutterNo}>{lineNo}</span>
        <span className={css.sign}>{sign}</span>
      </span>
      <span className={css.lineText} data-diff-highlight={side.spans !== undefined ? 'true' : undefined}>
        {renderLineBody(side.text, side.spans)}
      </span>
    </div>
  )
}

/**
 * The diff text a reader copies: each row's `-`/`+`/context prefix and its
 * content, exactly what the card shows (context rows keep the standard two-
 * space unified-diff indent). The removed and added blocks are the change; the
 * path headers keep a multi-file copy attributable.
 * @param rows - the flattened body rows.
 * @returns the diff as plain text.
 */
function copyText(rows: DiffRow[]): string {
  return rows.map((row) => {
    switch (row.kind) {
      case 'del': return `- ${row.text}`
      case 'add': return `+ ${row.text}`
      case 'ctx': return `  ${row.text}`
      case 'path': return row.text
      case 'gap': return row.text
      /* v8 ignore next -- closed-union backstop; only reached if a row kind is forged */
      default: return assertNever(row.kind)
    }
  }).join('\n')
}

/**
 * Render a file mutation as an inline diff surface.
 * @param props - see {@link DiffBlockProps}.
 * @returns the diff block element.
 */
export function DiffBlock({
  diffs,
  maxLines = DEFAULT_DIFF_MAX_LINES,
  className,
  layout: layoutProp = 'unified',
  wrap: wrapProp = false,
  hidePath = false,
  labels,
}: DiffBlockProps) {
  // Re-build when a lazy grammar finishes loading (same seat as ReadBlock).
  const loaded = useSyncExternalStore(subscribeGrammarLoaded, grammarLoadCount, grammarLoadCount)
  const { rows, added, removed, files } = useMemo(
    () => buildRows(diffs, hidePath),
    [diffs, loaded, hidePath],
  )
  const split = useMemo(() => buildSplit(diffs), [diffs, loaded])
  const [layout, setLayout] = useState<DiffLayout>(layoutProp)
  const [wrap, setWrap] = useState(wrapProp)
  const [expanded, setExpanded] = useState(false)
  const clipboardText = useMemo(() => copyText(rows), [rows])
  const { copied, onCopy } = useCopyFeedback(clipboardText)
  const L = useMemo(
    () => (labels === undefined ? DEFAULT_DIFF_LABELS : { ...DEFAULT_DIFF_LABELS, ...labels }),
    [labels],
  )
  const leftRef = useRef<HTMLDivElement | null>(null)
  const rightRef = useRef<HTMLDivElement | null>(null)
  const syncing = useRef(false)

  useEffect(() => { setWrap(wrapProp) }, [wrapProp])

  const onToggle = useCallback(() => { setExpanded(value => !value) }, [])
  const onToggleLayout = useCallback(() => {
    setLayout(value => (value === 'unified' ? 'split' : 'unified'))
  }, [])
  const onToggleWrap = useCallback(() => {
    setWrap((value) => !value)
  }, [])

  const syncScroll = useCallback((source: 'left' | 'right') => {
    if (syncing.current) return
    const from = source === 'left' ? leftRef.current : rightRef.current
    const to = source === 'left' ? rightRef.current : leftRef.current
    if (!from || !to) return
    syncing.current = true
    to.scrollTop = from.scrollTop
    to.scrollLeft = from.scrollLeft
    requestAnimationFrame(() => { syncing.current = false })
  }, [])

  if (rows.length === 0) return null

  const hidden = rows.length - maxLines
  const capped = hidden > 0 && !expanded
  // Same split arithmetic as TerminalBlock and the TUI transcript's collapsed
  // card, so a body's head and tail slices agree across the front ends.
  const headLines = Math.ceil(maxLines / 2)
  const tailLines = maxLines - headLines
  const head = capped ? rows.slice(0, headLines) : rows
  const tail = capped ? rows.slice(rows.length - tailLines) : []

  return (
    <div
      className={clsx(css.block, className)}
      data-diff=""
      data-diff-layout={layout}
      data-diff-wrap={wrap ? 'true' : undefined}
    >
      <div className={css.toolbar}>
        <button
          type="button"
          className={css.layoutButton}
          aria-pressed={layout === 'split'}
          aria-label={layout === 'split' ? L.toUnifiedAria : L.toSplitAria}
          title={layout === 'split' ? L.toUnifiedTitle : L.toSplitTitle}
          onClick={onToggleLayout}
        >
          {layout === 'split' ? L.toUnified : L.toSplit}
        </button>
        <button
          type="button"
          className={css.layoutButton}
          aria-pressed={wrap}
          aria-label={wrap ? L.wrapOffAria : L.wrapOnAria}
          title={wrap ? L.wrapOffTitle : L.wrapOnTitle}
          data-diff-tool="wrap"
          onClick={onToggleWrap}
        >
          {wrap ? L.wrapOff : L.wrapOn}
        </button>
        <button type="button" className={css.copyButton} onClick={onCopy}>
          {copied ? L.copied : L.copy}
        </button>
      </div>
      {layout === 'split' ? (
        <div className={css.splitBody}>
          {split.sections.map((section, sIndex) => (
            <div key={sIndex} className={css.splitSection}>
              {!hidePath && <div className={clsx(css.line, css.path)}>{section.path}</div>}
              <div className={css.splitColumns}>
                <div
                  ref={sIndex === 0 ? leftRef : undefined}
                  className={css.splitPane}
                  data-side="old"
                  onScroll={sIndex === 0 ? () => { syncScroll('left') } : undefined}
                >
                  {section.pairs.map((pair, i) => (
                    <Fragment key={i}>
                      {renderSplitSide(pair.left, css.splitEmpty ?? '')}
                    </Fragment>
                  ))}
                </div>
                <div
                  ref={sIndex === 0 ? rightRef : undefined}
                  className={css.splitPane}
                  data-side="new"
                  onScroll={sIndex === 0 ? () => { syncScroll('right') } : undefined}
                >
                  {section.pairs.map((pair, i) => (
                    <Fragment key={i}>
                      {renderSplitSide(pair.right, css.splitEmpty ?? '')}
                    </Fragment>
                  ))}
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className={css.body}>
          {head.map((row, index) => (
            <div key={index} className={clsx(css.line, ROW_CLASS[row.kind])}>
              {renderUnifiedLine(row)}
            </div>
          ))}
          {hidden > 0 && (
            <button
              type="button"
              className={css.expand}
              aria-expanded={expanded}
              aria-label={expanded ? L.collapseAria : L.expandAria(hidden)}
              onClick={onToggle}
            >
              {expanded ? L.collapse : L.expand(hidden)}
            </button>
          )}
          {tail.map((row, index) => (
            <div key={index} className={clsx(css.line, ROW_CLASS[row.kind])}>
              {renderUnifiedLine(row)}
            </div>
          ))}
        </div>
      )}
      <div className={css.footer}>{L.footer(added, removed, files)}</div>
    </div>
  )
}
