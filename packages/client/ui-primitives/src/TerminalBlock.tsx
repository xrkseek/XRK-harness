// TerminalBlock: the terminal surface for a shell command and its output —
// prompt line (run-state dot + shortened cwd + command), ANSI-colored output,
// settled exit status, and a copy control for the raw output. Output never soft-wraps:
// column-aligned output (ls, tables, box drawing) keeps its alignment and
// scrolls horizontally instead of folding. Colors resolve through --dsw-*
// tokens; ANSI parsing lives in ansi.ts.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import { parseAnsiLines, type AnsiLine } from './ansi.ts'
import { headTailCap } from './head-tail-cap.ts'
import { useCopyFeedback } from './use-copy-feedback.ts'
import { Pill } from './Pill.tsx'
import { StateDot, type StateDotState } from './StateDot.tsx'
import css from './TerminalBlock.module.css'

/** Distance-to-floor (px) that still counts as "following" live output. */
const OUTPUT_FOLLOW_LEAVE_PX = 24

/**
 * Output lines shown before the height cap collapses the middle. Matches the
 * TUI transcript's default tool-output budget so both front ends cut a long
 * command's output at the same place.
 */
export const DEFAULT_TERMINAL_MAX_LINES = 16

/**
 * Prompt rows shown before a multi-line command banner collapses the rest.
 * Background-job labels and heredoc bash scripts routinely span dozens of
 * lines; without a cap the banner alone can fill the conversation viewport
 * (output max-height never touches `.header`).
 */
export const DEFAULT_TERMINAL_COMMAND_MAX_LINES = 4

/**
 * Display copy for the terminal surface; the owner passes localized labels
 * (this package is cordis-free, so copy arrives via props). Every field
 * defaults to the current built-in value, so existing consumers render
 * unchanged.
 */
export interface TerminalBlockLabels {
  /** Status pill text for a signal-terminated command. */
  signal: (signal: string) => string
  /** Status pill text for a non-zero exit code. */
  exitCode: (exitCode: number) => string
  /** Run-state text while the command is still running. */
  running: string
  /** Run-state text for a signal or non-zero-exit settle. */
  failed: string
  /** Run-state text for a clean settle. */
  done: string
  /** Copy-button idle label. */
  copy: string
  /** Copy-button label during the post-copy confirmation window. */
  copied: string
  /** Placeholder when a settled command produced no visible output. */
  noOutput: string
  /** Collapse-toggle aria label while expanded. */
  collapseAria: string
  /** Collapse-toggle text while expanded. */
  collapse: string
  /** Expand-toggle aria label while capped, given the hidden line count. */
  expandAria: (hidden: number) => string
  /** Expand-toggle text while capped, given the hidden line count. */
  expand: (hidden: number) => string
  /** Collapse-toggle aria label while the command banner is fully open. */
  commandCollapseAria: string
  /** Collapse-toggle text while the command banner is fully open. */
  commandCollapse: string
  /** Expand-toggle aria label while the command banner is capped. */
  commandExpandAria: (hidden: number) => string
  /** Expand-toggle text while the command banner is capped. */
  commandExpand: (hidden: number) => string
}

const DEFAULT_LABELS: TerminalBlockLabels = {
  signal: signal => `信号 ${signal}`,
  exitCode: exitCode => `退出码 ${exitCode}`,
  running: '运行中',
  failed: '失败',
  done: '已完成',
  copy: '复制',
  copied: '复制成功',
  noOutput: '无输出',
  collapseAria: '收起输出',
  collapse: '收起',
  expandAria: hidden => `展开其余 ${hidden} 行输出`,
  expand: hidden => `… 其余 ${hidden} 行`,
  commandCollapseAria: '收起命令',
  commandCollapse: '收起命令',
  commandExpandAria: hidden => `展开其余 ${hidden} 行命令`,
  commandExpand: hidden => `… 其余 ${hidden} 行命令`,
}

export interface TerminalBlockProps {
  /** The command line, rendered verbatim after the prompt label. */
  command: string
  /** Working directory for the prompt label; absent renders a plain `$`. */
  cwd?: string | undefined
  /** Absolute home directory, so a cwd equal to it collapses to `~`; absent disables that collapse. */
  home?: string | undefined
  /** The command's output text; may contain ANSI escape sequences. */
  output?: string | undefined
  /** Settled exit code; a non-zero value renders the status pill. */
  exitCode?: number | undefined
  /** Settled terminating signal name; any value renders the status pill, taking precedence over the exit code. */
  signal?: string | undefined
  /** The command is still running: the block shows the prompt line alone. */
  running?: boolean | undefined
  /** Height cap in output lines before the middle collapses (default {@link DEFAULT_TERMINAL_MAX_LINES}); Infinity disables the cap. */
  maxLines?: number | undefined
  /**
   * Prompt-row cap for multi-line commands (default
   * {@link DEFAULT_TERMINAL_COMMAND_MAX_LINES}); Infinity shows every line.
   */
  maxCommandLines?: number | undefined
  /** Extra class merged onto the wrapper (callers position; this component draws). */
  className?: string | undefined
  /**
   * Height-bounded hosts (jobs dock / header menu): command + output are
   * fixed scrollports (CSS `--dsl-terminal-*-max-height`); every command line
   * lives in `.commandScroll` with **no** expand/collapse chrome.
   */
  fill?: boolean | undefined
  /** Localized display copy; omitted fields keep the built-in defaults. */
  labels?: Partial<TerminalBlockLabels> | undefined
}

/**
 * Prompt label for a working directory: `~` for the home directory itself,
 * otherwise the path's last segment (both separators accepted, trailing
 * separators ignored), falling back to the path itself when it has no
 * segment.
 * @param cwd - the working directory path.
 * @param home - absolute home directory, when the caller knows it.
 * @returns the prompt label.
 */
function promptLabel(cwd: string, home: string | undefined): string {
  const trimmed = cwd.replace(/[/\\]+$/, '')
  if (home !== undefined && trimmed === home.replace(/[/\\]+$/, '')) return '~'
  const segment = trimmed.split(/[/\\]/).pop()
  return segment === undefined || segment === '' ? cwd : segment
}

/**
 * Status pill text for a settled command, or undefined when the command
 * settled cleanly (exit 0, no signal) and needs no pill — the same
 * distinction the bash tool's own exit-status markers draw.
 * @param exitCode - settled exit code, when known.
 * @param signal - settled terminating signal name, when known.
 * @param labels - display copy for the pill text.
 * @returns the pill text, or undefined for a clean exit.
 */
function statusText(
  exitCode: number | undefined,
  signal: string | undefined,
  labels: TerminalBlockLabels,
): string | undefined {
  if (signal !== undefined) return labels.signal(signal)
  if (exitCode !== undefined && exitCode !== 0) return labels.exitCode(exitCode)
  return undefined
}

/**
 * Run-state indicator for the command, shown at the head of the prompt line so
 * the card states whether the command is still running without the reader
 * having to infer it from the presence of output. Three of {@link StateDotState}'s
 * four states are reachable: the running chase (the same
 * indicator a running tool row's leading icon uses, so the row and its card
 * never disagree), green for a clean settle, red for a signal or a non-zero
 * exit — the same status distinction {@link statusText} draws for the pill. A
 * settled command whose exit status never reached the view counts as a clean
 * settle: the view says it finished and says nothing went wrong.
 * @param running - the command has not settled.
 * @param exitCode - settled exit code, when known.
 * @param signal - settled terminating signal name, when known.
 * @param labels - display copy for the text label.
 * @returns the dot's state and its text label, since the dot is aria-hidden.
 */
function runState(
  running: boolean,
  exitCode: number | undefined,
  signal: string | undefined,
  labels: TerminalBlockLabels,
): { state: StateDotState; label: string } {
  if (running) return { state: 'ongoing', label: labels.running }
  if (statusText(exitCode, signal, labels) !== undefined) return { state: 'error', label: labels.failed }
  return { state: 'done', label: labels.done }
}

/**
 * Render one parsed output line. Runs without SGR state render as bare text,
 * so uncolored output carries no span wrappers.
 * @param line - the line's styled runs.
 * @returns the line's children.
 */
function renderLine(line: AnsiLine) {
  return line.map((span, index) => span.style === undefined
    ? span.text
    : <span key={index} style={span.style}>{span.text}</span>)
}

/**
 * Render a shell command as a terminal surface.
 * @param props - see {@link TerminalBlockProps}.
 * @returns the terminal block element.
 */
export function TerminalBlock({
  command,
  cwd,
  home,
  output,
  exitCode,
  signal,
  running = false,
  maxLines = DEFAULT_TERMINAL_MAX_LINES,
  maxCommandLines = DEFAULT_TERMINAL_COMMAND_MAX_LINES,
  className,
  fill = false,
  labels,
}: TerminalBlockProps) {
  const copy = useMemo<TerminalBlockLabels>(
    () => (labels === undefined ? DEFAULT_LABELS : { ...DEFAULT_LABELS, ...labels }),
    [labels],
  )
  const text = output ?? ''
  // A command's output ends with a newline; that terminator is not an extra
  // blank line to draw or to count against the height cap. The check runs on the
  // PARSED lines rather than on the raw text, because a reset after the final
  // newline (`line\n\x1b[0m`) leaves the string not ending in one while still
  // producing a last line with nothing visible in it. A genuinely blank final
  // line — the double newline — survives, since it has a real empty line before
  // the terminator. The copy control still copies `text` untouched.
  const lines = useMemo(() => {
    const parsed = parseAnsiLines(text)
    const last = parsed[parsed.length - 1]
    const terminated = parsed.length > 1 && last !== undefined
      && last.every(span => span.text === '')
    return terminated ? parsed.slice(0, -1) : parsed
  }, [text])
  const [expanded, setExpanded] = useState(false)
  const [commandExpanded, setCommandExpanded] = useState(false)
  const outputRef = useRef<HTMLDivElement>(null)
  // Live output sticks to the floor until the reader scrolls away (chat stick
  // posture). Settled cards do not re-pin.
  const followOutputRef = useRef(true)
  // The raw output, never the rendered tree: the prompt line and the status pill
  // are chrome the user did not run.
  const { copied, onCopy } = useCopyFeedback(text)

  const onToggle = useCallback(() => { setExpanded(value => !value) }, [])
  const onToggleCommand = useCallback(() => { setCommandExpanded(value => !value) }, [])

  useEffect(() => {
    if (running) followOutputRef.current = true
  }, [running])

  const onOutputScroll = useCallback(() => {
    const el = outputRef.current
    if (el === null) return
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    followOutputRef.current = distance <= OUTPUT_FOLLOW_LEAVE_PX
  }, [])

  const status = statusText(exitCode, signal, copy)
  const state = runState(running, exitCode, signal, copy)
  // A multi-line command gets one prompt row per line, so a two-command shell
  // snippet reads as the two commands it is instead of collapsing into one
  // ellipsized row. A trailing newline is a terminator, not an empty command.
  const commandLines = useMemo(() => {
    const body = command.endsWith('\n') ? command.slice(0, -1) : command
    return body.split('\n')
  }, [command])
  const commandHidden = !fill && Number.isFinite(maxCommandLines) && commandLines.length > maxCommandLines
    ? commandLines.length - maxCommandLines
    : 0
  // Transcript: collapsed head +「展开」; expanded = one scrollport with
  //「收起」below. Fill hosts: every line in `.commandScroll`, no toggle.
  const commandHead = commandHidden > 0 && !commandExpanded
    ? commandLines.slice(0, maxCommandLines)
    : commandLines
  const commandScrollOpen = fill || (commandHidden > 0 && commandExpanded)
  // Read from the parsed lines the card actually renders, not from the raw text:
  // output that is only escapes or control bytes (a lone reset, an OSC title, an
  // erase) survives `text.trim()` yet parses to nothing visible. Judging it on
  // the raw text would draw an output box of blank rows plus a copy control
  // for invisible bytes, and hide the placeholder that belongs there.
  const empty = lines.every(line => line.every(span => span.text.trim() === ''))
  const { hidden, capped, headLines, tailLines } = headTailCap(lines.length, maxLines, expanded)
  const outputOverCap = hidden > 0
  const outputHead = outputOverCap ? lines.slice(0, headLines) : lines
  const outputRest = outputOverCap && expanded ? lines.slice(headLines) : []
  const outputTail = capped ? lines.slice(lines.length - tailLines) : []

  // Live streaming: keep the latest line in view unless the reader scrolled up
  // (same stick/release posture as the conversation transcript).
  useEffect(() => {
    if (!running || empty) return
    const el = outputRef.current
    if (el === null || !followOutputRef.current) return
    el.scrollTop = el.scrollHeight
  }, [running, empty, text, expanded, lines.length])

  const renderPromptLine = (line: string, index: number) => {
    // Only the first prompt row carries `$` / cwd. Repeating `$` on every
    // line turns a PowerShell script (`$x = 1`) into `$$x = 1`. The bare `$`
    // glyph is also skipped when that lead line already starts with `$`
    // (same PowerShell shape on row 1).
    const lead = index === 0
    let cwdText = '\u00A0'
    if (lead) {
      if (cwd !== undefined) {
        cwdText = promptLabel(cwd, home)
      } else if (!line.startsWith('$')) {
        cwdText = '$'
      }
    }
    return (
      <div key={`cmd-${index}`} className={css.promptLine}>
        {/* One dot for the card, on the first row: the exit status the
            view carries is the whole call's, and bash reports no
            per-command status, so a dot per row would assert a
            per-line outcome nothing here knows. */}
        {lead && (
          <StateDot state={state.state} className={css.runState} />
        )}
        {/* The cwd labels the CALL. Continuation rows keep a same-width
            gutter so wrapped scripts stay column-aligned without another `$`. */}
        <span className={css.cwd} aria-hidden={lead ? undefined : true}>
          {cwdText}
        </span>
        <span className={css.command} data-selectable-text="">{line}</span>
      </div>
    )
  }

  const commandToggle = commandHidden > 0
    ? (
        <button
          type="button"
          className={css.commandExpand}
          aria-expanded={commandExpanded}
          aria-label={commandExpanded ? copy.commandCollapseAria : copy.commandExpandAria(commandHidden)}
          onClick={onToggleCommand}
        >
          {commandExpanded ? copy.commandCollapse : copy.commandExpand(commandHidden)}
        </button>
      )
    : null

  return (
    <div
      className={clsx(css.block, fill && css.fill, className)}
      data-terminal=""
      data-terminal-fill={fill ? '' : undefined}
      data-running={running ? '' : undefined}
    >
      <div className={css.header} data-terminal-header="">
        <div className={css.prompt}>
          <span className={css.runStateLabel}>{state.label}</span>
          {commandScrollOpen
            ? (
              <div className={css.commandScroll} data-terminal-command-scroll="">
                {commandHead.map((line, index) => renderPromptLine(line, index))}
              </div>
            )
            : (
              <div className={css.commandPlain} data-terminal-command-plain="">
                {commandHead.map((line, index) => renderPromptLine(line, index))}
              </div>
            )}
          {commandToggle}
        </div>
        {/* Absolute sticker cluster — never a flex sibling that steals width
            from `.commandScroll`. CSS insets past `--dsh-scrollbar-width` so
            the plate does not cover the right scrollbar rail. */}
        {(status !== undefined || (!running && !empty)) && (
          <div className={css.chrome} data-terminal-chrome="">
            {status !== undefined ? <Pill className={css.status}>{status}</Pill> : null}
            {!running && !empty
              ? (
                <button type="button" className={css.copyButton} onClick={onCopy}>
                  {copied ? copy.copied : copy.copy}
                </button>
              )
              : null}
          </div>
        )}
      </div>
      {/* Live jobs stream mid-run chunks into `output`; show them while running.
          An empty running card still keeps only the prompt (no "no output" placeholder). */}
      {running && empty
        ? null
        : (empty
          ? <div className={css.empty}>{copy.noOutput}</div>
          : (
            <div
              ref={outputRef}
              className={css.output}
              data-terminal-output=""
              data-selectable-text=""
              onScroll={onOutputScroll}
            >
              {outputHead.map((line, index) => (
                <div key={`h-${index}`} className={css.line}>{renderLine(line)}</div>
              ))}
              {outputOverCap && (
                <button
                  type="button"
                  className={css.expand}
                  aria-expanded={expanded}
                  aria-label={expanded ? copy.collapseAria : copy.expandAria(hidden)}
                  onClick={onToggle}
                >
                  {expanded ? copy.collapse : copy.expand(hidden)}
                </button>
              )}
              {outputTail.map((line, index) => (
                <div key={`t-${index}`} className={css.line}>{renderLine(line)}</div>
              ))}
              {outputRest.map((line, index) => (
                <div key={`r-${index}`} className={css.line}>{renderLine(line)}</div>
              ))}
            </div>
          ))}
    </div>
  )
}
