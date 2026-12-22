import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'

/** Stable no-op subscribe for optional faces — never allocate `() => {}` per render. */
const NOOP_SUBSCRIBE = (_onStoreChange: () => void): (() => void) => () => {}
import type { KeyboardEvent, ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime, TranslateNS } from '@xrkseek/client-ui-slots'
import type { PlanKey } from './locales.ts'
import {
  IconBrowseOutlineRegular,
  IconChecklistOutlineRegular,
  IconChevronDownOutlineRegular,
  IconCloseFillRegular,
  IconCodeOutlineRegular,
  IconDataOutlineRegular,
  IconGaugeOutlineRegular,
  IconStopFillRegular,
  IconThinkOutlineRegular,
  StateDot,
  TerminalBlock,
  EMPTY_WORKSPACE_CHANGES_TURNS,
  abbreviateHomePath,
  stableWorkspaceChangesTurns,
  subagentActivityDot,
} from '@xrkseek/client-ui-primitives'
import { OverviewChangesPanel, type OverviewChangesTurn } from './OverviewChangesPanel.tsx'
import { OverviewCanvasPanel, type CanvasBuildTarget } from './OverviewCanvasPanel.tsx'
import { SubagentGraphBoard } from './SubagentGraphBoard.tsx'
import { BossStatusSheet } from './BossStatusSheet.tsx'
import { PresenceBall, useBossMood, usePresenceEnabled, useSeatTitles } from './PresenceBall.tsx'
import { PENDING_MEMBER_LOOK } from './pending-member-look.ts'
import {
  delegateParentDepthFromLead,
  resolveDelegateParentLook,
} from './delegate-parent-look.ts'
import { useDelegateStackFlip } from './use-delegate-stack-flip.ts'
import {
  companionChildMemberId,
  mergeTeamRosterLiveLook,
} from './team-live-look.ts'
import {
  hasRunningDirectSubagent,
  readTeamRosterLive,
  runningDirectSubagentCount,
  subscribeTeamRosterLive,
  teamRosterLiveRevision,
} from '@xrkseek/client-runtime/client'
import {
  childDelegateSeatCaption,
  memberDisplayLabel,
  parentDelegateSeatCaption,
} from './seat-caption.ts'
import { useOverviewOpen } from './overview-open.ts'
import { waitForPresenceShellSettle } from './presence-handoff.ts'
import {
  getCanvasFocusSnapshot,
  subscribeCanvasFocus,
} from './canvas-focus.ts'
import type { StateDotState } from '@xrkseek/client-ui-primitives'
import {
  loadPreviewTabs,
  loadSessionStatus,
  type PreviewTabLoad,
  type SessionStatusView,
} from './preview-load.ts'
import { peekJobOutput as defaultPeekJobOutput } from './job-output-peek.ts'
import {
  OVERVIEW_PAINT_TABS,
  readOverviewScroll,
  takeOverviewMountPaint,
  writeOverviewSessionUi,
  type OverviewPaintTab,
} from './overview-paint.ts'
import {
  readOverviewLoadCache,
  readOverviewTodosCache,
  writeOverviewLoadCache,
  writeOverviewTodosCache,
} from './overview-load-cache.ts'
import {
  resolveCompanionLook,
  resolveCompanionLookWithLive,
  warmCompanionLookFromPaint,
} from './presence-look-cache.ts'
import { overviewStatusPollMs } from './overview-status-poll.ts'
import { EMPTY_PRESENCE_SESSION_CUES } from './presence-session-cues.ts'
import { resolveDelegatePairGeometry } from './delegate-pair-geometry.ts'
import css from './PreviewTabs.module.css'

export { overviewStatusPollMs } from './overview-status-poll.ts'

/** Persist Overview presence rail collapsed chrome across reloads. */
const PRESENCE_COLLAPSED_KEY = 'xrk.overview.presenceCollapsed'

/** Matches AppFrame `PHONE_MAX` (768 exclusive) — glanceable ball needs room. */
const PHONE_VIEWPORT_MQ = '(max-width: 767px)'

function readPresenceCollapsed(): boolean {
  try {
    return globalThis.localStorage?.getItem(PRESENCE_COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

function writePresenceCollapsed(collapsed: boolean): void {
  try {
    globalThis.localStorage?.setItem(PRESENCE_COLLAPSED_KEY, collapsed ? '1' : '0')
  } catch {
    /* private mode / quota — chrome preference is best-effort */
  }
}

function subscribePhoneViewport(onStoreChange: () => void): () => void {
  const mq = window.matchMedia(PHONE_VIEWPORT_MQ)
  mq.addEventListener('change', onStoreChange)
  return () => { mq.removeEventListener('change', onStoreChange) }
}

function readPhoneViewport(): boolean {
  return window.matchMedia(PHONE_VIEWPORT_MQ).matches
}

/** Phone Overview always shows the real ball (collapsed chip reads as "no ball"). */
function usePhoneViewport(): boolean {
  return useSyncExternalStore(subscribePhoneViewport, readPhoneViewport, () => false)
}

/**
 * Status cwd: prefer `~` abbreviation (POSIX home), else last two segments.
 * Full path stays in the title attribute.
 */
function shortCwdDisplay(cwd: string, home?: string): string {
  const abbreviated = abbreviateHomePath(cwd, home)
  if (abbreviated !== cwd) return abbreviated
  const trimmed = cwd.replace(/[/\\]+$/, '')
  const parts = trimmed.split(/[/\\]/).filter(Boolean)
  if (parts.length <= 2) return cwd
  const sep = cwd.includes('\\') && !cwd.includes('/') ? '\\' : '/'
  return `…${sep}${parts.slice(-2).join(sep)}`
}

export type PreviewTabId = 'status' | 'context' | 'todos' | 'changes' | 'canvas'

/** Injected by ui-plan: close the layout details column; open spill paths; Teams actions. */
export interface PreviewTabsInjected {
  closeDetails: () => void
  /**
   * Open a spill locator (absolute path under `{XRK_HOME}/spill`) via Host
   * `host.openPath`. Optional in tests that only assert Status copy.
   */
  openSpillPath?: (path: string) => void | Promise<void>
  /** Open a Teams child session via catalog address (Status task board). */
  openTeamChild?: (input: {
    readonly parentSessionId: string
    readonly childSessionId: string
    readonly mode?: 'continuable' | 'one-shot'
  }) => void | Promise<void>
  /** Interrupt + takeover (pause for human) on a continuable Teams child. */
  pauseTeamChild?: (input: {
    readonly parentSessionId: string
    readonly childSessionId: string
  }) => void | Promise<void>
  /** Resume after takeover via subagent.prompt (clears humanOwned). */
  resumeTeamChild?: (input: {
    readonly parentSessionId: string
    readonly childSessionId: string
  }) => void | Promise<void>
  /**
   * Fold a managed worktree lease into the parent checkout (Face
   * `worktree.merge`, ff-only). Shown on Status task rows with a lease.
   */
  mergeTeamWorktree?: (input: {
    readonly leaseId: string
    readonly pruneAfter?: boolean
    readonly strategy?: 'ff-only' | 'rebase-ff'
  }) => void | Promise<void>
  /**
   * Peek Host `jobs.output` for a Status job row (same bridge as header Jobs).
   * Optional in tests that only assert labels.
   */
  peekJobOutput?: (jobId: string) => Promise<{ readonly text: string; readonly truncated: boolean }>
  /** Interrupt a running background job (two-press confirm in the Status list). */
  killJob?: (jobId: string) => void
  /** Face `changes.fileDiff` for the Status Changes tab. */
  loadFileDiff?: (
    seq: number,
    index: number,
    signal: AbortSignal,
  ) => Promise<import('@xrkseek/xrk-api-remotes/client').WorkspaceFileDiff | null>
  /** Open a changed file path (community better-sidebar + workspaces.openPath). */
  openChangedFile?: (path: string) => void | Promise<void>
  /**
   * Optional `ctx.changesReview` face — turn-tail cards open this tab via
   * soft get (no hard dependency on ui-deliverables).
   */
  changesReview?: {
    getSnapshot: () => {
      readonly sessionId: string
      readonly seq: number
      readonly index: number
      readonly revision: number
    } | null
    subscribe: (listener: () => void) => () => void
  }
  /**
   * Conversation-timeline harvest of embedded `workspace/changes` cards.
   * Used when Face `workspaceChanges` is empty (reconnect truncate / seed lag).
   */
  changeTurnsFallback?: {
    getSnapshot: () => readonly OverviewChangesTurn[]
    subscribe: (listener: () => void) => () => void
  }
  /**
   * Transcript cues for Overview presence (tool errors · last activity).
   * Soft face — Overview still works when the session binding is absent.
   */
  presenceCues?: {
    getSnapshot: () => {
      readonly toolError?: { readonly name?: string }
      readonly activityAt: number
    }
    subscribe: (listener: () => void) => () => void
  }
  /** Face `canvas.list` for the Overview Canvas tab. */
  listCanvases?: (signal: AbortSignal) => Promise<{
    readonly workspaceId: string
    readonly generation: number
    readonly items: readonly {
      readonly id: string
      readonly title: string
      readonly revision: number
      readonly updatedAt: string
    }[]
  }>
  /** Face `canvas.get` for the Overview Canvas player. */
  getCanvas?: (
    id: string,
    signal: AbortSignal,
  ) => Promise<{
    readonly id: string
    readonly title: string
    readonly revision: number
    readonly createdAt: string
    readonly updatedAt: string
    readonly sections: readonly unknown[]
  } | null>
  /**
   * Canvas Build: queue an implement steer anchored to the canvas doc.
   * Null = ok; string = English error (not localized).
   */
  buildFromCanvas?: (canvas: CanvasBuildTarget) => Promise<string | null>
}

export type PreviewTabsProps =
  PropsRuntime<'details'>
  & PropsRenderSlots<'details.status.utilities'>
  & InjectFace<PreviewTabsInjected>
  & PropsLocale<'plan'>

/** Map a fleet health string onto the StateDot state set. */
function healthDotState(health: string): StateDotState {
  if (health === 'ok') return 'done'
  if (health === 'warn') return 'warning'
  return 'error'
}

/** Status column order for the Teams task board (open work first). */
function teamTaskStatusRank(status: string): number {
  switch (status) {
    case 'in_progress': return 0
    case 'paused': return 1
    case 'pending': return 2
    case 'completed': return 3
    case 'failed': return 4
    default: return 5
  }
}

type PlanTranslate = TranslateNS<'plan'>

/**
 * Localized subagent terminal verdict — never dump raw enums into zh UI.
 *
 * `code` (provider error code) rides along when known: "出错 · 额度用尽" beats a
 * bare "出错", which reads the same for a quota wall and a crash.
 */
function subagentOutcomeLabel(
  t: PlanTranslate,
  kind: string | undefined,
  code?: string,
): string | undefined {
  if (!kind || kind === 'completed' || kind === 'none') return undefined
  const key = `preview.status.subagentOutcome.${kind}` as PlanKey
  const base = t(key) === key ? kind : t(key)
  const trimmed = code?.trim()
  if (!trimmed) return base
  const codeKey = `preview.status.subagentCode.${trimmed}` as PlanKey
  const localized = t(codeKey)
  return `${base} · ${localized === codeKey ? trimmed : localized}`
}

function subagentModeLabel(t: PlanTranslate, mode: string): string {
  const key = `preview.status.subagentMode.${mode}` as PlanKey
  const label = t(key)
  return label === key ? mode : label
}

function subagentRoleLabel(t: PlanTranslate, role: string): string {
  const key = `preview.status.subagentRole.${role}` as PlanKey
  const label = t(key)
  return label === key ? role : label
}

/**
 * Collapsible card used for every Status / Context / Rollout section.
 * The body stays mounted (CSS-hidden when closed) so live projections and
 * spill links keep their text reachable; the header button owns expand state.
 */
function SectionCard({
  label,
  title,
  meta,
  children,
  defaultOpen = true,
  signal,
  t,
}: {
  label: string
  title: string
  meta?: ReactNode
  children: ReactNode
  defaultOpen?: boolean
  /** When this number flips, force the section open/closed (expand-all toggle). */
  signal?: { open: boolean; version: number } | undefined
  t: PreviewTabsProps['t']
}) {
  const [open, setOpen] = useState(defaultOpen)
  const lastSignalVersion = useRef<number | null>(null)
  // Depend on primitives — StatusPanel rebuilds `{ open, version }` each paint;
  // object identity would re-enter the effect every time (React #185 risk).
  const signalOpen = signal?.open
  const signalVersion = signal?.version
  useEffect(() => {
    if (signalVersion === undefined || signalOpen === undefined) return
    // Skip the mount-time signal so per-card defaultOpen wins; only
    // expand/collapse-all (version bumps) override local state.
    if (lastSignalVersion.current === null) {
      lastSignalVersion.current = signalVersion
      return
    }
    if (signalVersion === lastSignalVersion.current) return
    lastSignalVersion.current = signalVersion
    setOpen(signalOpen)
  }, [signalOpen, signalVersion])
  const bodyId = `preview-section-${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`
  return (
    <section className={css.section} aria-label={label}>
      <button
        type="button"
        className={css.sectionHeader}
        aria-expanded={open}
        aria-controls={bodyId}
        title={open ? t('preview.collapse') : t('preview.expand')}
        onClick={() => { setOpen((prev) => !prev) }}
      >
        <IconChevronDownOutlineRegular size={14} className={css.sectionChevron} />
        <span className={css.sectionTitle}>{title}</span>
        {meta ? <span className={css.sectionMeta}>{meta}</span> : null}
      </button>
      <div id={bodyId} className={css.sectionBody} hidden={!open}>
        {children}
      </div>
    </section>
  )
}

function Flag({ on, yes, no }: { on: boolean; yes: string; no: string }) {
  return (
    <span className={css.flag} data-on={on ? 'true' : 'false'}>
      {on ? yes : no}
    </span>
  )
}

type TodoRow = { content: string; status: string }

/** Live Face `contextTimeline` wire (subset Status needs for event rows). */
type LiveTimelineEvent =
  | {
    readonly kind: 'inject'
    readonly seq: number
    readonly form?: string
    readonly source?: string
    readonly name?: string
    readonly sub?: string
  }
  | {
    readonly kind: 'compaction'
    readonly seq: number
    readonly count: number
    readonly reason: 'auto' | 'overflow' | 'manual'
    readonly shadowedTokenCount?: number
  }
  | {
    readonly kind: 'prune'
    readonly seq: number
    readonly tool?: string
    readonly prevTokens?: number
    readonly spill?: boolean
    readonly spillPath?: string
  }
  | {
    readonly kind: 'model' | 'mode'
    readonly seq: number
  }

type LiveContextTimeline = {
  readonly current?: {
    readonly system: number
    readonly tools: number
    readonly user: number
    readonly inject: number
    readonly assistant: number
    readonly tool: number
    readonly total: number
  }
  readonly events?: readonly LiveTimelineEvent[]
  readonly requests?: readonly unknown[]
}

const CONTEXT_BROWSER_LIMIT = 48

type SpillEntry = NonNullable<SessionStatusView['compaction']['spillPaths']>[number]

/** Localize common spill tool wire names shown in Overview peek rows. */
function previewSpillToolLabel(
  tool: string,
  t: PreviewTabsProps['t'],
): string {
  switch (tool) {
    case 'job_output':
      return t('preview.status.spillTool.job_output')
    case 'job_kill':
      return t('preview.status.spillTool.job_kill')
    case 'job_list':
      return t('preview.status.spillTool.job_list')
    case 'bash':
      return t('preview.status.spillTool.bash')
    case 'pwsh':
      return t('preview.status.spillTool.pwsh')
    default:
      return tool
  }
}

/** Shared spill peek rows for Compaction (Status) and Context browser. */
function SpillEntries({
  entries,
  t,
  openSpillPath,
}: {
  entries: readonly SpillEntry[]
  t: PreviewTabsProps['t']
  openSpillPath?: PreviewTabsInjected['openSpillPath']
}) {
  return (
    <ul className={css.itemList} aria-label={t('preview.status.spillList')}>
      {entries.map((entry) => (
        <li key={entry.path} className={css.itemRow}>
          <div className={css.teamTaskBody}>
            <span className={css.itemTitle} title={entry.path}>{entry.name}</span>
            <span className={css.itemMeta}>
              {entry.tool ? `${previewSpillToolLabel(entry.tool, t)} · ` : ''}
              {entry.bytes !== undefined
                ? t('preview.status.spillBytes', { bytes: entry.bytes })
                : t('preview.status.spillMissing')}
            </span>
            {entry.preview
              ? <pre className={css.spillPreview}>{entry.preview}</pre>
              : null}
          </div>
          {openSpillPath
            ? (
              <button
                type="button"
                className={css.spillOpen}
                onClick={() => { void openSpillPath(entry.path) }}
                title={entry.path}
              >
                {t('preview.status.spillOpen')}
              </button>
            )
            : null}
        </li>
      ))}
    </ul>
  )
}

function todoStatusLabel(
  status: string,
  t: PreviewTabsProps['t'],
): string {
  if (status === 'pending') return t('preview.todos.status.pending')
  if (status === 'in_progress') return t('preview.todos.status.in_progress')
  if (status === 'completed') return t('preview.todos.status.completed')
  return status
}

/** Localize wire job.status — never dump English enums into the Overview list. */
function previewJobStatusLabel(
  status: string,
  t: PreviewTabsProps['t'],
): string {
  switch (status) {
    case 'running':
      return t('preview.status.job.running')
    case 'stopping':
      return t('preview.status.job.stopping')
    case 'completed':
      return t('preview.status.job.completed')
    case 'killed':
      return t('preview.status.job.killed')
    case 'failed':
      return t('preview.status.job.failed')
    default:
      return status
  }
}

/** Localize curated-memory Phase2 wire status for Overview. */
function previewCuratedMemoryPhase2Label(
  phase2: string,
  t: PreviewTabsProps['t'],
): string {
  switch (phase2) {
    case 'written':
      return t('preview.status.curatedMemoryPhase2.written')
    case 'skipped':
      return t('preview.status.curatedMemoryPhase2.skipped')
    case 'failed':
      return t('preview.status.curatedMemoryPhase2.failed')
    case 'no-llm':
      return t('preview.status.curatedMemoryPhase2.no-llm')
    default:
      return phase2
  }
}

function previewCuratedMemoryPhase2Tone(
  phase2: string,
): 'ok' | 'warn' | 'danger' | undefined {
  if (phase2 === 'written') return 'ok'
  if (phase2 === 'failed') return 'danger'
  if (phase2 === 'no-llm' || phase2 === 'skipped') return 'warn'
  return undefined
}

/** Localize compaction phase for Overview meta / detail rows. */
function previewCompactionPhaseLabel(
  phase: string,
  t: PreviewTabsProps['t'],
): string {
  if (phase === 'idle') return t('preview.status.compactionPhase.idle')
  if (phase === 'busy') return t('preview.status.compactionPhase.busy')
  return phase
}

/** Localize compaction strategy wire ids. */
function previewCompactionStrategyLabel(
  strategy: string,
  t: PreviewTabsProps['t'],
): string {
  switch (strategy) {
    case 'prune-summary':
      return t('preview.status.compactionStrategy.pruneSummary')
    case 'prune-only':
      return t('preview.status.compactionStrategy.pruneOnly')
    case 'summary-only':
      return t('preview.status.compactionStrategy.summaryOnly')
    case 'off':
      return t('preview.status.compactionStrategy.off')
    default:
      return strategy
  }
}

/** Localize one compaction pipeline stage token (`prune` / `summary` / …). */
function previewCompactionStageLabel(
  stage: string,
  t: PreviewTabsProps['t'],
): string {
  switch (stage) {
    case 'prune':
      return t('preview.status.compactionStage.prune')
    case 'summary':
      return t('preview.status.compactionStage.summary')
    case 'none':
      return t('preview.status.compactionStage.none')
    case 'prune→summary':
      return t('preview.status.compactionStrategy.pruneSummary')
    default:
      return stage
  }
}

/** Localize compaction lastReason wire ids. */
function previewCompactionReasonLabel(
  reason: string,
  t: PreviewTabsProps['t'],
): string {
  switch (reason) {
    case 'auto':
      return t('preview.status.compactionReason.auto')
    case 'overflow':
      return t('preview.status.compactionReason.overflow')
    case 'manual':
      return t('preview.status.compactionReason.manual')
    default:
      return reason
  }
}

/** Human label for Status/Context inject rows (form · source · skill name). */
function injectEventDisplay(
  ev: Extract<LiveTimelineEvent, { kind: 'inject' }>,
  t: PreviewTabsProps['t'],
): { title: string; meta: string } {
  const form = ev.form?.trim()
  const source = ev.source?.trim()
  const name = ev.name?.trim()
  const bits = [
    form && form !== 'inject' ? form : null,
    source && source !== form ? source : null,
    name ?? null,
  ].filter(Boolean) as string[]
  const title = bits.length > 0
    ? `${t('preview.status.timelineLegend.inject')} · ${bits.join(' · ')}`
    : t('preview.status.timelineLegend.inject')
  const metaBits = [
    ev.sub === 'skill' ? t('preview.status.timelineInjectSkill') : null,
    `#${ev.seq}`,
  ].filter(Boolean)
  return { title, meta: metaBits.join(' · ') }
}

type TimelineRow = {
  title: string
  meta: string
  spillPath?: string
}

function timelineEventMeta(
  ev: LiveTimelineEvent,
  t: PreviewTabsProps['t'],
): TimelineRow | null {
  if (ev.kind === 'inject') {
    return injectEventDisplay(ev, t)
  }
  if (ev.kind === 'compaction') {
    const shadowed = typeof ev.shadowedTokenCount === 'number'
      ? ` · shadowed ${ev.shadowedTokenCount}`
      : ''
    return {
      title: `compact · ${ev.reason}`,
      meta: `${ev.count} nodes${shadowed} · #${ev.seq}`,
    }
  }
  if (ev.kind === 'prune') {
    const bits = [
      ev.tool ? `tool:${ev.tool}` : null,
      typeof ev.prevTokens === 'number' ? `prev ${ev.prevTokens}` : null,
      ev.spill ? 'spill' : null,
    ].filter(Boolean)
    const spillPath = typeof ev.spillPath === 'string' && ev.spillPath.trim()
      ? ev.spillPath.trim()
      : undefined
    return {
      title: ev.spill ? 'prune · spill' : 'prune',
      meta: `${bits.length > 0 ? `${bits.join(' · ')} · ` : ''}#${ev.seq}`,
      ...(spillPath ? { spillPath } : {}),
    }
  }
  return null
}

type StatusJob = SessionStatusView['jobs'][number]

const KILL_ARM_MS = 3_000
const OUTPUT_POLL_MS = 400

/** Expandable Status job row: peeks Host output + optional two-press kill. */
function StatusJobsList({
  jobs,
  t,
  peekJobOutput,
  killJob,
}: {
  jobs: readonly StatusJob[]
  t: PreviewTabsProps['t']
  peekJobOutput?: PreviewTabsInjected['peekJobOutput']
  killJob?: PreviewTabsInjected['killJob']
}) {
  const [expandedId, setExpandedId] = useState<string | undefined>(undefined)
  const peek = peekJobOutput ?? defaultPeekJobOutput

  useEffect(() => {
    if (expandedId !== undefined && !jobs.some((job) => job.id === expandedId)) {
      setExpandedId(undefined)
    }
  }, [jobs, expandedId])

  if (jobs.length === 0) {
    return <div className={css.empty}>{t('preview.status.jobsEmpty')}</div>
  }

  return (
    <ul className={css.itemList}>
      {jobs.map((job) => {
        const live = job.status === 'running' || job.status === 'stopping'
        const expanded = expandedId === job.id
        const label = job.label ?? job.id
        return (
          <li key={job.id} className={css.jobItem} data-live={live || undefined}>
            <div className={css.jobLine}>
              <button
                type="button"
                className={css.jobTrigger}
                aria-expanded={expanded}
                aria-label={t(
                  expanded ? 'preview.status.jobsCollapseAria' : 'preview.status.jobsExpandAria',
                  { label },
                )}
                onClick={() => {
                  setExpandedId((current) => (current === job.id ? undefined : job.id))
                }}
              >
                <StateDot state={live ? 'ongoing' : 'done'} size={8} />
                <IconChevronDownOutlineRegular
                  size={10}
                  className={expanded ? css.jobChevronOpen : css.jobChevron}
                />
                <span className={css.itemTitle}>{label}</span>
                <span className={css.itemMeta}>{previewJobStatusLabel(job.status, t)}</span>
              </button>
              {live && killJob !== undefined
                ? (
                  <StatusKillButton
                    jobId={job.id}
                    label={label}
                    status={job.status}
                    killJob={killJob}
                    t={t}
                  />
                )
                : null}
            </div>
            {expanded
              ? (
                <StatusJobOutput
                  jobId={job.id}
                  label={label}
                  live={live}
                  peek={peek}
                  t={t}
                />
              )
              : null}
          </li>
        )
      })}
    </ul>
  )
}

function StatusKillButton({
  jobId,
  label,
  status,
  killJob,
  t,
}: {
  jobId: string
  label: string
  status: string
  killJob: (id: string) => void
  t: PreviewTabsProps['t']
}) {
  const [armed, setArmed] = useState(false)
  const armTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => () => {
    if (armTimer.current !== undefined) clearTimeout(armTimer.current)
  }, [])

  useEffect(() => {
    if (status === 'running' || status === 'stopping') return
    setArmed(false)
  }, [status])

  const title = armed
    ? t('preview.status.jobsKillConfirm')
    : t('preview.status.jobsKillAria', { label })

  return (
    <button
      type="button"
      className={armed ? `${css.jobKill} ${css.jobKillArmed}` : css.jobKill}
      data-kill-state={armed ? 'armed' : 'idle'}
      aria-label={title}
      title={title}
      onClick={(event) => {
        event.stopPropagation()
        if (!armed) {
          setArmed(true)
          if (armTimer.current !== undefined) clearTimeout(armTimer.current)
          armTimer.current = setTimeout(() => { setArmed(false) }, KILL_ARM_MS)
          return
        }
        if (armTimer.current !== undefined) clearTimeout(armTimer.current)
        setArmed(false)
        killJob(jobId)
      }}
    >
      <IconStopFillRegular size={10} />
      {armed ? <span className={css.jobKillLabel}>{t('preview.status.jobsKillConfirm')}</span> : null}
    </button>
  )
}

function StatusJobOutput({
  jobId,
  label,
  live,
  peek,
  t,
}: {
  jobId: string
  label: string
  live: boolean
  peek: NonNullable<PreviewTabsInjected['peekJobOutput']>
  t: PreviewTabsProps['t']
}) {
  const [text, setText] = useState('')
  const [truncated, setTruncated] = useState(false)
  const [error, setError] = useState<string | undefined>()

  useEffect(() => {
    let alive = true
    // Coalesce overlapping Face peeks when Host is slower than OUTPUT_POLL_MS.
    // A mid-flight interval tick must re-run once — dropping it left live
    // Status output a full poll behind after every slow peek.
    let inFlight = false
    let queued = false
    const load = async (): Promise<void> => {
      if (inFlight) {
        queued = true
        return
      }
      inFlight = true
      try {
        const next = await peek(jobId)
        if (!alive) return
        setText(next.text)
        setTruncated(next.truncated)
        setError(undefined)
      } catch (err) {
        if (!alive) return
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        inFlight = false
        if (queued && alive) {
          queued = false
          void load()
        }
      }
    }
    void load()
    if (!live) return () => { alive = false }
    const timer = setInterval(() => { void load() }, OUTPUT_POLL_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [jobId, live, peek])

  return (
    <div className={css.jobPanel}>
      {truncated ? <div className={css.jobNotice}>{t('preview.status.jobsTruncated')}</div> : null}
      {error !== undefined
        ? <div className={`${css.jobNotice} ${css.jobNoticeError}`}>{t('preview.status.jobsOutputError', { error })}</div>
        : null}
      {/* Same fill contract as header menu / input dock: fixed command + result
          scrollports, no「展开其余 N 行命令」chrome. */}
      <TerminalBlock
        command={label}
        output={text}
        running={live}
        maxLines={Number.POSITIVE_INFINITY}
        fill
      />
    </div>
  )
}

function StatusPanel({
  status,
  t,
  plan,
  office,
  openSpillPath,
  openTeamChild,
  pauseTeamChild,
  resumeTeamChild,
  mergeTeamWorktree,
  peekJobOutput,
  killJob,
  onTeamActionDone,
}: {
  status: SessionStatusView
  t: PreviewTabsProps['t']
  plan: PreviewTabLoad['plan']
  office: PreviewTabLoad['office']
  openSpillPath?: PreviewTabsInjected['openSpillPath']
  openTeamChild?: PreviewTabsInjected['openTeamChild']
  pauseTeamChild?: PreviewTabsInjected['pauseTeamChild']
  resumeTeamChild?: PreviewTabsInjected['resumeTeamChild']
  mergeTeamWorktree?: PreviewTabsInjected['mergeTeamWorktree']
  peekJobOutput?: PreviewTabsInjected['peekJobOutput']
  killJob?: PreviewTabsInjected['killJob']
  onTeamActionDone?: () => void
}) {
  const runningJobs = status.jobs.filter((j) => j.status === 'running')
  const liveSubs = status.subagents.live.filter((s) => s.activity === 'running')
  // 子代理卡片与图同口径：`live` 只列本会话 own descendants，board 打开在
  // 子代理 / peer 节点时 live 为空、但图里仍有 running 节点（旧「0/0 运行中」
  // 与图自相矛盾）。计数统一按 graph 节点（排除本会话自身）来。
  const graphSubs = status.subagents.graph.nodes.filter(
    (node) => node.id !== status.sessionId,
  )
  const graphLiveSubs = graphSubs.filter((node) => node.activity === 'running')
  // Face inventory always lists IM discover stubs (bridge/stub/discover).
  // Overview only surfaces connectors that are actually wired.
  const wiredIm = status.channels.im.filter((c) => (
    c.wired !== 'bridge'
    && c.wired !== 'stub'
    && c.wired !== 'discover'
  ))
  // Status summary reads Face `session.status.timeline` only. Live
  // `contextTimeline` projection stays on the Context tab — merging it here
  // re-entered React #185 when the projection face churned under Status.
  const current = status.timeline
  const requestCount = status.timeline.requestCount
  const eventCount = status.timeline.eventCount
  const injectSources = status.timeline.injectSources
  const lastCompactReason = status.timeline.lastCompactReason
  const lastShadowedTokens = status.timeline.lastShadowedTokens
  const spillCount = status.timeline.spillCount
  const pruneCount = status.timeline.pruneCount
  // Mixed defaults: most cards start collapsed — toggle shows Expand all first.
  const [allOpen, setAllOpen] = useState(false)
  const [collapseVersion, setCollapseVersion] = useState(0)
  const collapseSignal = useMemo(
    () => ({ open: allOpen, version: collapseVersion }),
    [allOpen, collapseVersion],
  )
  const [teamActionError, setTeamActionError] = useState<Record<string, string>>({})
  const runTeamAction = async (taskId: string, action: () => void | Promise<void>): Promise<void> => {
    setTeamActionError((prev) => {
      if (!(taskId in prev)) return prev
      const next = { ...prev }
      delete next[taskId]
      return next
    })
    try {
      await action()
      onTeamActionDone?.()
    } catch (err) {
      const message = err instanceof Error && err.message.trim()
        ? err.message.trim()
        : t('preview.status.teamTasksActionFailed')
      setTeamActionError((prev) => ({ ...prev, [taskId]: message }))
    }
  }
  const badge = status.badge.trim().toLowerCase()
  // Session tool-surface badges (docs/profiles.md): only shallow/harness expose
  // nested agents. Still show the surface when live children or a team graph
  // already exist — otherwise a Frugal/default badge after a desynced spawn
  // (or a missed pin) hid the Overview graph while tools had already run.
  const showSubagentSurface =
    badge === 'harness'
    || badge === 'shallow'
    || badge === 'server'
    || status.subagents.live.length > 0
    || status.subagents.graph.edges.length > 0
    || status.subagents.graph.nodes.some((n) => n.id !== status.sessionId)
  const turnActive = status.delivery.turnActive
  const queued = status.delivery.queued
  const steering = status.delivery.steering
  const summaryBusy =
    turnActive
    || runningJobs.length > 0
    || graphLiveSubs.length > 0
    || queued > 0
    || steering > 0
    || status.compaction.phase === 'busy'
  // Live children beat the home turn latch: a parked parent waiting on
  // xrkh发版员 must read as「子代理活跃」, not「回合中」.
  const summaryBeat = summaryBusy
    ? (graphLiveSubs.length > 0
      ? t('preview.summary.beat.subs')
      : turnActive
        ? t('preview.summary.beat.turn')
        : runningJobs.length > 0
          ? t('preview.summary.beat.jobs')
          : t('preview.summary.beat.busy'))
    : t('preview.summary.beat.idle')

  // Hide empty / duplicate Status cards — the hero already carries health +
  // zero counts; only surface sections that have something to inspect.
  // Lone root / observer nodes with no edges or live children are not a graph.
  const hasSubagentGraph =
    status.subagents.live.length > 0
    || status.subagents.graph.edges.length > 0
    || status.subagents.graph.nodes.some((n) => n.id !== status.sessionId)
  const hasTeamTasks = status.teamTasks.length > 0
  const hasJobs = status.jobs.length > 0
  const hasDeliveryActivity =
    turnActive || queued > 0 || steering > 0 || status.delivery.compactBlockedByTurn
  const hasCompactionSignal =
    status.compaction.phase === 'busy'
    || status.compaction.pipeline !== 'none'
    || status.compaction.stages.length > 0
    || status.compaction.pruneCount > 0
    || status.compaction.summaryCount > 0
    || status.compaction.spillCount > 0
    || (status.compaction.spillPaths?.length ?? 0) > 0
  const curatedMemory = status.curatedMemory
  const hasCuratedMemory = curatedMemory !== undefined
  const curatedMemoryPhase2Tone = curatedMemory
    ? previewCuratedMemoryPhase2Tone(curatedMemory.phase2)
    : undefined
  const curatedMemoryPhase2Label = curatedMemory
    ? previewCuratedMemoryPhase2Label(curatedMemory.phase2, t)
    : ''
  // Discover-stub IM / note alerts are Face inventory facts — keep them off
  // Overview chrome; Settings → channels owns that detail.
  const channelActionAlerts = status.channels.alerts.filter((a) => (
    a.severity !== 'info'
    && a.id !== 'im:discover-stubs'
    && a.id !== 'channels:empty'
    && a.id !== 'channels:note'
  ))
  const fleetHeroAlerts = status.fleet.alerts.filter((a) => (
    a.severity !== 'info'
    && a.id !== 'im:discover-stubs'
    && a.id !== 'channels:empty'
    && a.id !== 'channels:note'
  ))
  const hasChannels =
    status.channels.process.length > 0
    || wiredIm.length > 0
    || channelActionAlerts.length > 0
  // Hero strip: at most three cells so a wrapped last row stays centered.
  // Prefer live activity (≤2), then always keep context total.
  type SummaryStat = { key: string; hot?: true; value: string; label: string }
  const summaryActivity: SummaryStat[] = []
  if (runningJobs.length > 0) {
    summaryActivity.push({
      key: 'jobs',
      hot: true,
      value: String(runningJobs.length),
      label: t('preview.summary.jobs'),
    })
  }
  if (showSubagentSurface && graphLiveSubs.length > 0) {
    summaryActivity.push({
      key: 'subs',
      hot: true,
      value: String(graphLiveSubs.length),
      label: t('preview.summary.subs'),
    })
  }
  // Skip the「回合进行中」cell while live children already explain the busy
  // state (same parked-parent / wait_agent case as summaryBeat).
  if (graphLiveSubs.length === 0 && (turnActive || queued > 0 || steering > 0)) {
    summaryActivity.push({
      key: 'queue',
      hot: true,
      value: turnActive ? '1' : String(queued + steering),
      label: turnActive ? t('preview.summary.turn') : t('preview.summary.queue'),
    })
  }
  // Stable keys so value updates do not remount <b> (looked like a jump from 0).
  const summaryStats: SummaryStat[] = [
    ...summaryActivity.slice(0, 2),
    {
      key: 'tok',
      value: current.total.toLocaleString(),
      label: t('preview.summary.tokens'),
    },
  ]

  return (
    <div className={css.statusRoot} data-status-badge={status.badge || undefined}>
      <div
        className={css.summary}
        data-health={status.fleet.health}
        data-busy={summaryBusy || undefined}
        aria-label={t('preview.summary')}
      >
        <div className={css.summaryBody}>
          <div className={css.summaryTop}>
            <div className={css.summaryMain}>
              <StateDot
                state={healthDotState(status.fleet.health)}
                size={8}
              />
              <div className={css.summaryTitles}>
                <span className={css.summaryHealth}>
                  {t(`preview.status.fleetHealth.${status.fleet.health}`)}
                </span>
                {fleetHeroAlerts.length > 0
                  ? (
                    <span
                      className={css.summaryAlert}
                      data-severity={fleetHeroAlerts[0]?.severity ?? undefined}
                      title={fleetHeroAlerts[0]?.message ?? undefined}
                    >
                      {fleetHeroAlerts[0]?.message}
                    </span>
                  )
                  : null}
                <span className={css.summaryBeat} data-live={summaryBusy || undefined}>
                  {summaryBeat}
                </span>
                <div className={css.summaryMeta}>
                  {status.badge
                    ? <span className={css.summaryChip}>{status.badge}</span>
                    : null}
                  {status.model.model
                    ? (
                      <span
                        className={css.summaryChip}
                        title={`${status.model.provider}/${status.model.model}`}
                      >
                        {status.model.model}
                      </span>
                    )
                    : null}
                </div>
              </div>
            </div>
            <button
              type="button"
              className={css.summaryToggle}
              onClick={() => {
                setAllOpen((prev) => {
                  const next = !prev
                  setCollapseVersion((n) => n + 1)
                  return next
                })
              }}
            >
              {allOpen ? t('preview.collapseAll') : t('preview.expandAll')}
            </button>
          </div>
          <div className={css.summaryStats} data-count={summaryStats.length}>
            {summaryStats.map((stat) => (
              <span
                key={stat.key}
                className={css.summaryStat}
                {...(stat.hot ? { 'data-hot': '' } : {})}
              >
                <b>{stat.value}</b>
                <span className={css.summaryStatLabel}>{stat.label}</span>
              </span>
            ))}
          </div>
        </div>
      </div>

      {showSubagentSurface
        ? (
          <>
      {hasSubagentGraph
        ? (
      <SectionCard
        t={t}
        label={t('preview.status.subagents')}
        title={t('preview.status.subagents')}
        signal={collapseSignal}
        defaultOpen={graphLiveSubs.length > 0}
        meta={(
          <>
            {t('preview.status.subagentLiveMeta', {
              live: graphLiveSubs.length,
              total: graphSubs.length,
            })}
            {' · '}
            <span title={t('preview.status.subagentQuotaHint')}>
              {status.subagents.quota.maxActive > 0
                ? t('preview.status.subagentQuotaMeta', {
                  active: status.subagents.quota.active,
                  max: status.subagents.quota.maxActive,
                })
                : t('preview.status.subagentQuotaOff')}
            </span>
          </>
        )}
      >
        <>
              <h4 className={css.subsectionLabel}>{t('preview.status.subagentGraph')}</h4>
              <SubagentGraphBoard
                sessionId={status.sessionId}
                rootLabel={t('preview.status.session')}
                nodes={status.subagents.graph.nodes}
                edges={status.subagents.graph.edges}
                live={status.subagents.live}
                emptyLabel={t('preview.status.subagentsEmpty')}
                runningLabel={t('preview.status.subagentRunning')}
                idleLabel={t('preview.status.subagentIdle')}
                outcomeLabel={(kind, code) => {
                  if (kind === 'completed') return t('preview.status.subagentIdle')
                  if (kind === 'none') return t('preview.status.subagentOutcome.none')
                  return subagentOutcomeLabel(t, kind, code) ?? kind
                }}
                roleLabel={(role) => subagentRoleLabel(t, role)}
                {...(openTeamChild
                  ? {
                    onOpenNode: (nodeId: string) => {
                      if (nodeId === status.sessionId) return
                      const edge = status.subagents.graph.edges.find(
                        (item) => item.kind === 'delegates' && item.to === nodeId,
                      )
                      void runTeamAction(nodeId, () => openTeamChild({
                        parentSessionId: edge?.from
                          ?? status.delegate?.parentSessionId
                          ?? status.sessionId,
                        childSessionId: nodeId,
                        mode: 'continuable',
                      }))
                    },
                  }
                  : {})}
              />
              {status.subagents.live.length > 0
                ? (
                  <>
                    <h4 className={css.subsectionLabel}>{t('preview.status.subagentLive')}</h4>
                    <ul className={css.itemList}>
                      {status.subagents.live.map((s) => {
                        const outcomeText = subagentOutcomeLabel(t, s.outcome?.kind, s.outcome?.code)
                        const activityText = s.activity === 'running'
                          ? t('preview.status.subagentRunning')
                          : (outcomeText ?? t('preview.status.subagentIdle'))
                        const detail = s.liveTool
                          ?? s.liveText
                          ?? subagentModeLabel(t, s.mode)
                        const queueText = (s.queued ?? 0) > 0 || (s.steering ?? 0) > 0
                          ? t('preview.status.subagentQueueMeta', {
                            queued: s.queued ?? 0,
                            steering: s.steering ?? 0,
                          })
                          : ''
                        const externalText = s.externalKind
                          ? [
                            t('preview.status.subagentExternal'),
                            s.externalKind,
                            s.externalResume === 'cold'
                              ? t('preview.status.subagentExternalCold')
                              : s.externalResume
                                ? t('preview.status.subagentExternalLive')
                                : '',
                          ].filter(Boolean).join(' · ')
                          : ''
                        return (
                        <li key={s.id} className={css.itemRow} data-live={s.activity === 'running' || undefined}>
                          <StateDot
                            state={subagentActivityDot(s.activity, s.outcome?.kind)}
                            size={8}
                          />
                          <span className={css.itemTitle}>{s.label ?? s.id}</span>
                          <span className={css.itemMeta}>
                            {[activityText, detail, queueText, externalText]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </li>
                        )
                      })}
                    </ul>
                  </>
                )
                : null}
            </>
      </SectionCard>
        )
        : null}

      {hasTeamTasks
        ? (
      <SectionCard
        t={t}
        label={t('preview.status.teamTasks')}
        title={t('preview.status.teamTasks')}
        signal={collapseSignal}
        defaultOpen
        meta={t('preview.status.teamTasksOpenMeta', {
          open: status.teamTasks.filter((row) => row.status === 'in_progress' || row.status === 'paused').length,
          total: status.teamTasks.length,
        })}
      >
            <ul className={css.teamTaskList}>
              {[...status.teamTasks]
                .sort((a, b) => teamTaskStatusRank(a.status) - teamTaskStatusRank(b.status))
                .map((task) => {
                  const canOpen = Boolean(openTeamChild && task.childSessionId)
                  const openChild = () => {
                    if (!openTeamChild || !task.childSessionId) return
                    void runTeamAction(task.id, () => openTeamChild({
                      parentSessionId: status.sessionId,
                      childSessionId: task.childSessionId!,
                      mode: 'continuable',
                    }))
                  }
                  return (
                <li
                  key={task.id}
                  className={css.teamTaskCard}
                  data-live={task.status === 'in_progress' || task.status === 'paused' || undefined}
                  data-status={task.status}
                >
                  <div
                    className={canOpen ? css.teamTaskMain : css.teamTaskBody}
                    {...(canOpen
                      ? {
                        role: 'button' as const,
                        tabIndex: 0,
                        onClick: openChild,
                        onKeyDown: (event: KeyboardEvent) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            openChild()
                          }
                        },
                      }
                      : {})}
                  >
                    <div className={css.teamTaskHead}>
                      <span className={css.itemTitle}>{task.title}</span>
                      <span className={css.teamTaskBadge} data-status={task.status}>
                        {task.status}
                      </span>
                    </div>
                    <span className={css.itemMeta}>
                      {[
                        subagentRoleLabel(t, task.role || 'worker'),
                        task.humanOwned ? t('preview.status.teamTasksHuman') : '',
                        task.externalResume === 'cold'
                          ? `${t('preview.status.subagentExternal')} · ${t('preview.status.subagentExternalCold')}`
                          : task.externalResume
                            ? `${t('preview.status.subagentExternal')} · ${t('preview.status.subagentExternalLive')}`
                            : '',
                        task.schemaValid === false
                          ? t('preview.status.teamTasksSchemaBad')
                          : task.schemaValid === true
                            ? t('preview.status.teamTasksSchemaOk')
                            : '',
                      ].filter(Boolean).join(' · ')}
                    </span>
                    {task.childSessionId
                      ? (
                        <span className={css.itemMeta} title={task.childSessionId}>
                          {task.childSessionId.length > 24
                            ? `${task.childSessionId.slice(0, 12)}…${task.childSessionId.slice(-8)}`
                            : task.childSessionId}
                        </span>
                      )
                      : null}
                    {task.worktreeBranch || task.worktreePath
                      ? (
                        <span
                          className={css.itemMeta}
                          title={[
                            task.worktreeBranch,
                            task.worktreePath,
                            task.worktreeLeaseStatus,
                          ].filter(Boolean).join(' · ')}
                        >
                          {t('preview.status.teamTasksWorktree')}
                          {': '}
                          {task.worktreeBranch ?? ''}
                          {task.worktreeLeaseStatus === 'retained'
                            ? ` · ${t('preview.status.teamTasksWorktreeRetained')}`
                            : task.worktreeLeaseStatus === 'lost'
                              ? ` · ${t('preview.status.teamTasksWorktreeLost')}`
                              : task.worktreeLeaseStatus
                                ? ` · ${task.worktreeLeaseStatus}`
                                : ''}
                        </span>
                      )
                      : null}
                    {task.resultPreview
                      ? (
                        <span className={css.teamTaskPreview}>
                          {task.resultPreview}
                        </span>
                      )
                      : null}
                    {teamActionError[task.id]
                      ? (
                        <span className={css.teamActionError} role="alert">
                          {teamActionError[task.id]}
                        </span>
                      )
                      : null}
                  </div>
                  {task.childSessionId || task.worktreeId
                    ? (
                      <div className={css.teamTaskActions}>
                        {pauseTeamChild
                          && task.childSessionId
                          && (task.status === 'in_progress' || task.status === 'pending')
                          ? (
                            <button
                              type="button"
                              className={css.teamAction}
                              onClick={() => {
                                void runTeamAction(task.id, () => pauseTeamChild({
                                  parentSessionId: status.sessionId,
                                  childSessionId: task.childSessionId!,
                                }))
                              }}
                            >
                              {t('preview.status.teamTasksPause')}
                            </button>
                          )
                          : null}
                        {resumeTeamChild
                          && task.childSessionId
                          && (
                            task.status === 'paused'
                            || task.humanOwned
                            || task.externalResume === 'cold'
                          )
                          ? (
                            <button
                              type="button"
                              className={css.teamAction}
                              onClick={() => {
                                void runTeamAction(task.id, () => resumeTeamChild({
                                  parentSessionId: status.sessionId,
                                  childSessionId: task.childSessionId!,
                                }))
                              }}
                            >
                              {task.externalResume === 'cold'
                                ? t('preview.status.teamTasksColdResume')
                                : t('preview.status.teamTasksResume')}
                            </button>
                          )
                          : null}
                        {mergeTeamWorktree
                          && task.worktreeId
                          && task.worktreeLeaseStatus !== 'reclaimed'
                          && task.worktreeLeaseStatus !== 'lost'
                          ? (
                            <button
                              type="button"
                              className={css.teamAction}
                              onClick={() => {
                                void runTeamAction(task.id, () => mergeTeamWorktree({
                                  leaseId: task.worktreeId!,
                                  pruneAfter: true,
                                }))
                              }}
                            >
                              {t('preview.status.teamTasksMerge')}
                            </button>
                          )
                          : null}
                        {mergeTeamWorktree
                          && task.worktreeId
                          && task.worktreeLeaseStatus === 'retained'
                          ? (
                            <button
                              type="button"
                              className={css.teamAction}
                              title={t('preview.status.teamTasksRebaseMergeHint')}
                              onClick={() => {
                                void runTeamAction(task.id, () => mergeTeamWorktree({
                                  leaseId: task.worktreeId!,
                                  pruneAfter: true,
                                  strategy: 'rebase-ff',
                                }))
                              }}
                            >
                              {t('preview.status.teamTasksRebaseMerge')}
                            </button>
                          )
                          : null}
                      </div>
                    )
                    : null}
                </li>
                  )
                })}
            </ul>
      </SectionCard>
        )
        : null}
          </>
        )
        : null}

      {hasJobs
        ? (
      <SectionCard
        t={t}
        label={t('preview.status.jobs')}
        title={t('preview.status.jobs')}
        signal={collapseSignal}
        defaultOpen={false}
        meta={t('preview.status.jobsRunningMeta', {
          running: runningJobs.length,
          total: status.jobs.length,
        })}
      >
        <StatusJobsList
          jobs={status.jobs}
          t={t}
          {...(peekJobOutput ? { peekJobOutput } : {})}
          {...(killJob ? { killJob } : {})}
        />
      </SectionCard>
        )
        : null}

      {hasCuratedMemory && curatedMemory
        ? (
      <SectionCard
        t={t}
        label={t('preview.status.curatedMemory')}
        title={t('preview.status.curatedMemory')}
        signal={collapseSignal}
        defaultOpen={false}
        meta={t('preview.status.curatedMemoryMeta', {
          phase1: String(curatedMemory.phase1Written),
          phase2: curatedMemoryPhase2Label,
        })}
      >
        <div className={css.row}>
          <span className={css.label}>{t('preview.status.curatedMemoryAt')}</span>
          <span className={css.valueStrong} title={new Date(curatedMemory.at).toISOString()}>
            {new Date(curatedMemory.at).toLocaleString()}
          </span>
        </div>
        <div className={css.row}>
          <span className={css.label}>{t('preview.status.curatedMemoryPhase1')}</span>
          <span className={css.valueStrong}>+{curatedMemory.phase1Written}</span>
        </div>
        <div className={css.row}>
          <span className={css.label}>{t('preview.status.curatedMemoryPhase2')}</span>
          <span className={css.curatedMemoryPhase2}>
            <span
              className={css.valueChip}
              {...(curatedMemoryPhase2Tone
                ? { 'data-tone': curatedMemoryPhase2Tone }
                : {})}
            >
              {curatedMemoryPhase2Label}
            </span>
            {curatedMemory.phase2Written > 0
              ? <span className={css.valueStrong}>+{curatedMemory.phase2Written}</span>
              : null}
          </span>
        </div>
        {curatedMemory.providerKind
          ? (
            <div className={css.row}>
              <span className={css.label}>{t('preview.status.curatedMemoryProvider')}</span>
              <span className={css.valueChip}>{curatedMemory.providerKind}</span>
            </div>
          )
          : null}
        {curatedMemory.skipped
          ? (
            <div className={css.row}>
              <span className={css.label}>{t('preview.status.curatedMemorySkipped')}</span>
              <span className={css.valueChip} data-tone="warn">{curatedMemory.skipped}</span>
            </div>
          )
          : null}
        <p className={css.note} role="note">{t('preview.status.curatedMemoryHint')}</p>
      </SectionCard>
        )
        : null}

      {hasCompactionSignal
        ? (
      <SectionCard
        t={t}
        label={t('preview.status.compaction')}
        title={t('preview.status.compaction')}
        signal={collapseSignal}
        defaultOpen={false}
        meta={(
          <>
            {previewCompactionPhaseLabel(status.compaction.phase, t)}
            {status.compaction.strategy
              ? ` · ${previewCompactionStrategyLabel(status.compaction.strategy, t)}`
              : ''}
          </>
        )}
      >
        <div className={css.row}>
          <span className={css.label}>{t('preview.status.compactionPipeline')}</span>
          <span>
            {status.compaction.stages.length > 0
              ? status.compaction.stages.map((stage) => previewCompactionStageLabel(stage, t)).join(' → ')
              : previewCompactionStageLabel(status.compaction.pipeline, t)}
            {status.compaction.lastReason
              ? ` · ${previewCompactionReasonLabel(status.compaction.lastReason, t)}`
              : ''}
            {status.compaction.lastShadowedTokens !== undefined
              ? ` · ${t('preview.status.timelineShadowed')} ${status.compaction.lastShadowedTokens}`
              : ''}
          </span>
        </div>
        {status.compaction.strategy
          ? (
            <div className={css.row}>
              <span className={css.label}>{t('preview.status.compactionStrategy')}</span>
              <span>{previewCompactionStrategyLabel(status.compaction.strategy, t)}</span>
            </div>
          )
          : null}
        <div className={css.row}>
          <span className={css.label}>{t('preview.status.compactionPhase')}</span>
          <span data-live={status.compaction.phase === 'busy' || undefined}>
            {previewCompactionPhaseLabel(status.compaction.phase, t)}
          </span>
        </div>
        <div className={css.row}>
          <span className={css.label}>{t('preview.status.compactionCounts')}</span>
          <span>
            {t('preview.status.countPrune')} {status.compaction.pruneCount}
            {' · '}
            {t('preview.status.countSummary')} {status.compaction.summaryCount}
            {status.compaction.spillCount > 0
              ? ` · ${t('preview.status.countSpill')} ${status.compaction.spillCount}`
              : ''}
          </span>
        </div>
        {(status.compaction.spillPaths?.length ?? 0) > 0
          ? (
            <SpillEntries
              entries={status.compaction.spillPaths!}
              t={t}
              openSpillPath={openSpillPath}
            />
          )
          : null}
      </SectionCard>
        )
        : null}

      {hasDeliveryActivity
        ? (
      <SectionCard
        t={t}
        label={t('preview.status.delivery')}
        title={t('preview.status.delivery')}
        signal={collapseSignal}
        defaultOpen
        meta={(
          <>
            {status.delivery.turnActive
              ? t('preview.status.metaTurn')
              : t('preview.status.metaIdle')}
            {' · '}
            q{status.delivery.queued}/s{status.delivery.steering}
          </>
        )}
      >
        <div className={css.row}>
          <span className={css.label}>{t('preview.status.deliveryTurn')}</span>
          <span data-live={status.delivery.turnActive || undefined}>
            {status.delivery.turnActive
              ? t('preview.status.metaActive')
              : t('preview.status.metaIdle')}
          </span>
        </div>
        <div className={css.row}>
          <span className={css.label}>{t('preview.status.deliveryQueue')}</span>
          <span>
            {t('preview.status.metaQueued')} {status.delivery.queued}
            {' · '}
            {t('preview.status.metaSteering')} {status.delivery.steering}
          </span>
        </div>
        <div className={css.row}>
          <span className={css.label}>{t('preview.status.deliveryMutex')}</span>
          <span>
            {status.delivery.compactBlockedByTurn
              ? t('preview.status.deliveryMutexBusy')
              : t('preview.status.deliveryMutexIdle')}
          </span>
        </div>
        {status.delivery.note
          ? <p className={css.note} role="note">{status.delivery.note}</p>
          : null}
      </SectionCard>
        )
        : null}

      <SectionCard
        t={t}
        label={t('preview.status.timeline')}
        title={t('preview.status.timeline')}
        signal={collapseSignal}
        defaultOpen
      >
        <div className={css.row}>
          <span className={css.label}>{t('preview.status.timelineTotal')}</span>
          <span>{current.total.toLocaleString()}</span>
        </div>
        {(() => {
          const window = status.timeline.contextWindow
          if (window === undefined || window <= 0) return null
          const pct = Math.min(100, Math.round((current.total / window) * 1000) / 10)
          return (
            <>
              <div className={css.row}>
                <span className={css.label}>{t('preview.status.timelineWindow')}</span>
                <span>
                  {current.total.toLocaleString()} / {window.toLocaleString()}
                  {' · '}
                  {pct}%
                </span>
              </div>
              <div className={css.windowTrack} aria-hidden>
                <div className={css.windowFill} style={{ width: `${Math.max(2, pct)}%` }} />
              </div>
            </>
          )
        })()}
        <div className={css.barTrack} aria-hidden>
          {([
            ['system', current.system],
            ['tools', current.tools],
            ['user', current.user],
            ['inject', current.inject],
            ['assistant', current.assistant],
            ['tool', current.tool],
          ] as const).map(([key, value]) => {
            const pct = current.total > 0
              ? Math.max(0, (value / current.total) * 100)
              : 0
            if (pct <= 0) return null
            return (
              <span
                key={key}
                className={css.barSeg}
                data-cat={key}
                style={{ width: `${pct}%` }}
                title={`${key}: ${value}`}
              />
            )
          })}
        </div>
        <div className={css.barLegend} aria-hidden>
          {([
            'system',
            'tools',
            'user',
            'inject',
            'assistant',
            'tool',
          ] as const).map((key) => {
            const value = current[key]
            if (value <= 0) return null
            return (
              <span key={key} className={css.barLegendItem}>
                <span className={css.barLegendSwatch} data-cat={key} />
                {t(`preview.status.timelineLegend.${key}`)} {value.toLocaleString()}
              </span>
            )
          })}
        </div>
        <p className={css.note} role="note">{t('preview.status.timelineWindowHint')}</p>
        <div className={css.row}>
          <span className={css.label}>{t('preview.status.timelineRequests')}</span>
          <span>
            {requestCount} · {eventCount} {t('preview.status.timelineEvents')}
          </span>
        </div>
        <div className={css.row}>
          <span className={css.label}>{t('preview.status.timelineInject')}</span>
          {injectSources.length === 0
            ? <span>{t('preview.status.timelineInjectEmpty')}</span>
            : (
              <ul className={css.injectSourceList} aria-label={t('preview.status.timelineInject')}>
                {injectSources.map((source) => (
                  <li key={source} className={css.injectSourceChip} title={source}>{source}</li>
                ))}
              </ul>
            )}
        </div>
        {lastCompactReason
          ? (
            <>
              <div className={css.row}>
                <span className={css.label}>{t('preview.status.timelineCompact')}</span>
                <span>
                  {lastCompactReason}
                  {lastShadowedTokens !== undefined
                    ? ` · ${t('preview.status.timelineShadowed')} ${lastShadowedTokens.toLocaleString()}`
                    : ''}
                </span>
              </div>
              <p className={css.note} role="note">{t('preview.status.timelineCompactHint')}</p>
            </>
          )
          : null}
        {(pruneCount > 0 || spillCount > 0)
          ? (
            <div className={css.row}>
              <span className={css.label}>{t('preview.status.timelineSpill')}</span>
              <span>{t('preview.status.countPrune')} {pruneCount} · {t('preview.status.countSpill')} {spillCount}</span>
            </div>
          )
          : null}
        <p className={css.note} role="note">{t('preview.status.timelineBrowseHint')}</p>
      </SectionCard>

      {hasChannels
        ? (
      <SectionCard
        t={t}
        label={t('preview.status.channels')}
        title={t('preview.status.channels')}
        signal={collapseSignal}
        defaultOpen={false}
        meta={t('preview.status.channelsMeta', {
          process: status.channels.process.length,
          im: wiredIm.length,
          gateway: wiredIm.length > 0
            ? t('preview.status.channelsMetaGateway', { count: wiredIm.length })
            : '',
        })}
      >
            <ul className={css.itemList}>
              {status.channels.process.map((p) => (
                <li key={`${p.pluginId}:${p.channelId}`} className={css.itemRow}>
                  <span className={css.itemTitle}>{p.displayName ?? p.channelId}</span>
                  <span className={css.itemMeta}>{p.pluginId}</span>
                </li>
              ))}
              {wiredIm.map((c) => (
                <li key={c.channelId} className={css.itemRow} data-live="">
                  <span className={css.itemTitle}>{c.displayName}</span>
                  <span className={css.itemMeta}>{c.wired}</span>
                </li>
              ))}
            </ul>
        {channelActionAlerts.length > 0
          ? (
            <ul className={css.itemList}>
              {channelActionAlerts.slice(0, 6).map((alert) => (
                <li key={alert.id} className={css.itemRow}>
                  <span className={css.itemTitle}>[{alert.severity}]</span>
                  <span className={css.itemMeta}>{alert.message}</span>
                </li>
              ))}
            </ul>
          )
          : null}
      </SectionCard>
        )
        : null}

      <SectionCard
        t={t}
        label={t('preview.status.session')}
        title={t('preview.status.session')}
        signal={collapseSignal}
        defaultOpen={false}
      >
        <div className={css.row}>
          <span className={css.label}>{t('preview.status.badge')}</span>
          <span className={css.valueChip}>{status.badge}</span>
        </div>
        <div className={css.row}>
          <span className={css.label}>{t('preview.status.permission')}</span>
          <span
            className={css.valueChip}
            data-tone={
              status.permission === 'auto' || /danger|full-access/i.test(status.permission)
                ? 'warn'
                : undefined
            }
          >
            {status.permission === 'auto'
              ? t('preview.status.permission.auto')
              : status.permission}
          </span>
        </div>
        {plan !== null
          ? (
            <>
              <div className={css.row}>
                <span className={css.label}>{t('preview.plan.active')}</span>
                <Flag on={plan.active} yes={t('preview.yes')} no={t('preview.no')} />
              </div>
              <div className={css.row}>
                <span className={css.label}>{t('preview.plan.pending')}</span>
                <Flag on={plan.pending} yes={t('preview.yes')} no={t('preview.no')} />
              </div>
            </>
          )
          : (
            <div className={css.row}>
              <span className={css.label}>{t('preview.status.plan')}</span>
              <span>{status.plan}</span>
            </div>
          )}
        {office !== null
          ? (
            <>
              <div className={css.row}>
                <span className={css.label}>{t('preview.office.configured')}</span>
                <Flag on={office.configured} yes={t('preview.yes')} no={t('preview.no')} />
              </div>
              <div className={css.row}>
                <span className={css.label}>{t('preview.office.connected')}</span>
                <Flag on={office.connected} yes={t('preview.yes')} no={t('preview.no')} />
              </div>
            </>
          )
          : null}
        <div className={css.row}>
          <span className={css.label}>{t('preview.status.theme')}</span>
          <span>{status.theme}</span>
        </div>
        <div className={css.row}>
          <span className={css.label}>{t('preview.status.model')}</span>
          <span className={css.valueChip} title={`${status.model.provider}/${status.model.model}`}>
            {status.model.provider}/{status.model.model}
          </span>
        </div>
        <div className={css.row}>
          <span className={css.label}>{t('preview.status.cwd')}</span>
          <span className={css.mono} title={status.cwd}>
            {shortCwdDisplay(status.cwd)}
          </span>
        </div>
        <div className={css.row}>
          <span className={css.label}>{t('preview.status.events')}</span>
          <span className={css.valueStrong}>{status.events}</span>
        </div>
      </SectionCard>

      <p className={css.note} role="note">{t('preview.status.sameAsSlash')}</p>
    </div>
  )
}

function ContextBrowserPanel({
  status,
  t,
  useProjection,
  openSpillPath,
}: {
  status: SessionStatusView
  t: PreviewTabsProps['t']
  useProjection: PreviewTabsProps['useProjection']
  openSpillPath?: PreviewTabsInjected['openSpillPath']
}) {
  const liveTimeline = (useProjection as (key: string) => unknown)(
    'contextTimeline',
  ) as LiveContextTimeline | null | undefined
  const current = liveTimeline?.current ?? status.timeline
  const liveEvents = Array.isArray(liveTimeline?.events) ? liveTimeline.events : []
  const interesting = liveEvents
    .map((ev) => timelineEventMeta(ev, t))
    .filter((row): row is TimelineRow => row !== null)
  const recent = interesting.slice(-CONTEXT_BROWSER_LIMIT).reverse()
  const folded = Math.max(0, interesting.length - recent.length)
  return (
    <div className={css.statusRoot}>
      <SectionCard
        t={t}
        label={t('preview.context')}
        title={t('preview.context')}
        meta={t('preview.contextHint')}
      >
        <div className={css.row}>
          <span className={css.label}>{t('preview.status.timelineTotal')}</span>
          <span>{current.total.toLocaleString()}</span>
        </div>
        <div className={css.row}>
          <span className={css.label}>{t('preview.status.timelineRequests')}</span>
          <span>
            {Array.isArray(liveTimeline?.requests)
              ? liveTimeline.requests.length
              : status.timeline.requestCount}
            {' / '}
            {liveTimeline?.events
              ? liveTimeline.events.length
              : status.timeline.eventCount}
            {' '}
            {t('preview.status.timelineEvents')}
          </span>
        </div>
        <div className={css.row}>
          <span className={css.label}>{t('preview.status.timelineBreakdown')}</span>
          <span>
            {t('preview.status.timelineLegend.system')} {current.system.toLocaleString()}
            {' · '}
            {t('preview.status.timelineLegend.tools')} {current.tools.toLocaleString()}
            {' · '}
            {t('preview.status.timelineLegend.user')} {current.user.toLocaleString()}
            {' · '}
            {t('preview.status.timelineLegend.inject')} {current.inject.toLocaleString()}
          </span>
        </div>
        {recent.length === 0
          ? <div className={css.empty}>{t('preview.status.timelineLiveEmpty')}</div>
          : (
            <ul className={css.itemList} aria-label={t('preview.status.timelineLive')}>
              {recent.map((row, i) => (
                <li key={`${row.title}-${row.meta}-${i}`} className={css.itemRow} data-live>
                  <span className={css.itemTitle}>{row.title}</span>
                  <span className={css.itemMeta}>{row.meta}</span>
                  {row.spillPath && openSpillPath
                    ? (
                      <button
                        type="button"
                        className={css.spillOpen}
                        onClick={() => { void openSpillPath(row.spillPath!) }}
                        title={row.spillPath}
                      >
                        {t('preview.status.spillOpen')}
                      </button>
                    )
                    : null}
                </li>
              ))}
            </ul>
          )}
        {folded > 0
          ? <p className={css.note}>{t('preview.status.timelineLiveMore')} ({folded})</p>
          : null}
      </SectionCard>

      {(status.compaction.spillPaths?.length ?? 0) > 0
        ? (
          <SectionCard
            t={t}
            label={t('preview.status.spillList')}
            title={t('preview.status.spillList')}
            meta={`${status.compaction.spillPaths!.length} · ${t('preview.status.countSpill')} ${status.compaction.spillCount}`}
          >
            <SpillEntries
              entries={status.compaction.spillPaths!}
              t={t}
              openSpillPath={openSpillPath}
            />
          </SectionCard>
        )
        : null}
    </div>
  )
}

/**
 * Session Status / overview for the layout details column.
 * Default tab is Status (fleet · session · jobs · live contextTimeline ·
 * channels), fed by Face `session.status` — the same snapshot as slash
 * `/status`. Plan / Office flags fold into the session card; Context /
 * Changes / todos remain secondary tabs. Trajectory lives on the chat
 * column, not here. Host-wide billing and session cost cards stay out of
 * this column (doctor / export cost.json). Subagent / Teams sections appear
 * only for harness / shallow / server badges.
 */
export function PreviewTabs({
  sessionId,
  closeDetails,
  openSpillPath,
  openTeamChild,
  pauseTeamChild,
  resumeTeamChild,
  mergeTeamWorktree,
  peekJobOutput,
  killJob,
  loadFileDiff,
  openChangedFile,
  changesReview,
  changeTurnsFallback,
  presenceCues,
  listCanvases,
  getCanvas,
  buildFromCanvas,
  t,
  useProjection,
  useSessions,
  renderSlot = (() => null) as PreviewTabsProps['renderSlot'],
}: PreviewTabsProps) {
  const panelId = useId()
  const parentId = useSessions((s) => s.byId[sessionId]?.parentId)
  const sessionOrigin = useSessions((s) => s.byId[sessionId]?.origin)
  const sideline = useSessions((s) => {
    const line = s.byId[sessionId]?.sideline?.trim()
    return line && line.length > 0 ? line : undefined
  })
  const mountPaint = takeOverviewMountPaint(sessionId, parentId)
  const [tab, setTab] = useState<PreviewTabId>(() => mountPaint?.tab ?? 'status')
  // Stale-while-revalidate: paint last Face load for this Session immediately;
  // always re-fetch. Do not put Face reads inside soft-face getSnapshot (#185).
  const [loaded, setLoaded] = useState<PreviewTabLoad>(() => (
    readOverviewLoadCache(sessionId) ?? { plan: null, office: null, status: null }
  ))
  const [ready, setReady] = useState(() => readOverviewLoadCache(sessionId)?.status != null)
  const [statusTick, setStatusTick] = useState(0)
  // Same as PresenceDock: presence_set updates the list 支线 before soft-poll.
  useEffect(() => {
    if (!sideline) return
    setStatusTick((n) => n + 1)
  }, [sideline, sessionId])
  const [refreshing, setRefreshing] = useState(false)
  const [boundSessionId, setBoundSessionId] = useState(sessionId)
  const [presenceCollapsed, setPresenceCollapsed] = useState(readPresenceCollapsed)
  const [bossEditorOpen, setBossEditorOpen] = useState(false)
  // Details column stays mounted at width 0. Keep the presence rail in layout
  // so expand does not insert a tall ball and shove Status. Engine waits for
  // the composer-floor PresenceDock to exit (one EmotionBall at a time).
  const presenceEnabled = usePresenceEnabled()
  const bossMood = useBossMood()
  const seatTitles = useSeatTitles()
  const overviewOpen = useOverviewOpen()
  const phoneViewport = usePhoneViewport()
  // Phone sheet: never use the flat Sleeping/Asleep chip — always the stage ball.
  const presenceRailCompact = presenceCollapsed && !phoneViewport
  const [presenceEngineReady, setPresenceEngineReady] = useState(() => overviewOpen)
  const overviewWasOpen = useRef(overviewOpen)
  useEffect(() => {
    if (presenceRailCompact || !overviewOpen) setBossEditorOpen(false)
  }, [presenceRailCompact, overviewOpen])
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const tabsRef = useRef<HTMLDivElement | null>(null)
  const scrollRestored = useRef(false)
  const tabRef = useRef(tab)
  tabRef.current = tab
  /** Coalesce soft-poll / catalog bumps onto one in-flight Face load. */
  const statusLoadInFlight = useRef(false)
  const statusLoadQueued = useRef(false)
  const statusLastLatencyMs = useRef(0)
  const fleetBusyRef = useRef(false)

  // Same instance, new Session (details slot may keep the tree): adopt remembered chrome.
  if (boundSessionId !== sessionId) {
    setBoundSessionId(sessionId)
    setTab(mountPaint?.tab ?? 'status')
    const cached = readOverviewLoadCache(sessionId)
    setLoaded(cached ?? { plan: null, office: null, status: null })
    setReady(cached?.status != null)
    setRefreshing(false)
    setStatusTick(0)
    statusLoadInFlight.current = false
    statusLoadQueued.current = false
    statusLastLatencyMs.current = 0
    scrollRestored.current = false
  }

  const selectTab = (next: PreviewTabId): void => {
    if (next === tabRef.current) return
    const el = bodyRef.current
    if (el !== null && scrollRestored.current) {
      writeOverviewSessionUi(sessionId, {
        tab: tabRef.current as OverviewPaintTab,
        scrollTop: el.scrollTop,
        parentId,
      })
    }
    setTab(next)
    writeOverviewSessionUi(sessionId, { tab: next as OverviewPaintTab, parentId })
  }

  const plan = useProjection('plan') ?? loaded.plan
  // Face `todos` standing plan — keyed through host projections; cast keeps
  // this package free of a hard dependency on the todo stub types package.
  // Null means the projection has not landed yet: paint last-good for this
  // Session so opening 任务 does not flash the empty copy.
  const liveTodos = (useProjection as (key: string) => unknown)('todos') as TodoRow[] | null
  const todos = (Array.isArray(liveTodos)
    ? liveTodos
    : readOverviewTodosCache(sessionId) ?? null) as TodoRow[] | null
  const workspaceChanges = (useProjection as (key: string) => unknown)(
    'workspaceChanges',
  ) as OverviewChangesTurn[] | null | undefined
  const office = loaded.office
  const status = loaded.status
  // Only real tool-delegated children show the 委派方 / 被委派方 pair.
  // UI forks use home presence (origin fork / no companionBall).
  const delegatedOverview =
    sessionOrigin === 'subagent' ||
    (Boolean(status?.companionBall) && Boolean(status?.delegate))
  /** Workspace office pair: left seat is the human operator, not a parent AI. */
  const officeBossSeat = Boolean(
    status?.delegate?.parentSessionId === sessionId && status?.parentCompanionBall,
  )
  // Office home → live Settings boss look; tool child → Face parentCompanionBall.
  const leftSeatLiveBossLook = officeBossSeat
  // Team roster nick/look patches — wake Overview before Face status poll.
  const rosterLiveRev = useSyncExternalStore(
    subscribeTeamRosterLive,
    teamRosterLiveRevision,
    () => 0,
  )
  // Member ids come from Face relationships only — never invent seed ids.
  // Same id resolution as PresenceDock — manager seat falls back to seed id.
  const childMemberId = companionChildMemberId(status?.delegate)
  const parentMemberId = status?.delegate?.parentMemberId
  const liveChild = childMemberId ? readTeamRosterLive(childMemberId) : undefined
  const liveParent = parentMemberId ? readTeamRosterLive(parentMemberId) : undefined
  // Office: Settings boss title + nick. Opener / tool child: Face parentLabel
  // as-is (never retitle 向日葵 →「干员 · 向日葵」).
  const bossSeatLabel = officeBossSeat
    ? parentDelegateSeatCaption(seatTitles.boss, {
        officeBossSeat: true,
        bossNickname: bossMood.bossNickname || undefined,
        managerTitle: seatTitles.manager,
      })
    : (() => {
      const face = status?.delegate?.parentLabel?.trim()
      if (liveParent?.nickname !== undefined) {
        const faceFormal = face
          ?.replace(/[（(][^）)]*[）)]\s*$/u, '')
          .trim()
        const composed = memberDisplayLabel(
          liveParent.name?.trim() || faceFormal,
          liveParent.nickname,
        )
        if (composed) return composed
      }
      return parentDelegateSeatCaption(seatTitles.boss, {
        officeBossSeat: false,
        parentLabel: face,
        managerTitle: seatTitles.manager,
      })
    })()
  // Identity agent-home / tool children → 干员; project home → 经理; 向阳 → name.
  const childSeat = status?.delegate?.childSeat
  // Live nick overlay → Face childLabel (Host formal（nick）). Name-only live
  // patches must not clear a Face nick (look edits used to push nickname:null).
  const childLabelLive = (() => {
    if (liveChild?.nickname !== undefined) {
      const faceFormal = status?.delegate?.childLabel
        ?.replace(/[（(][^）)]*[）)]\s*$/u, '')
        .trim()
      const composed = memberDisplayLabel(
        liveChild.name?.trim() || faceFormal,
        liveChild.nickname,
      )
      if (composed) return composed
    }
    return status?.delegate?.childLabel
  })()
  const childSeatLabel = childDelegateSeatCaption(
    seatTitles,
    childSeat,
    childLabelLive,
    t('preview.status.channelLead', { outsource: seatTitles.outsource }),
  )
  const faceOrCachedChild = resolveCompanionLook(sessionId, status?.companionBall)
  const liveChildLook = liveChild?.appearance
  const liveParentLook = liveParent?.appearance
  const snapshotChildLook = resolveCompanionLookWithLive(
    sessionId,
    status?.companionBall,
    liveChildLook,
  )
  const snapshotParentLook = status?.parentCompanionBall
  const childMemberLook = useMemo(
    () => mergeTeamRosterLiveLook(snapshotChildLook ?? PENDING_MEMBER_LOOK, liveChildLook),
    [snapshotChildLook, liveChildLook],
  )
  // Team hot-edit → look cache, so header / re-enter keep the new costume
  // before Face poll (same stack as PresenceDock).
  useEffect(() => {
    warmCompanionLookFromPaint(sessionId, faceOrCachedChild ?? snapshotChildLook, liveChildLook)
  }, [sessionId, faceOrCachedChild, snapshotChildLook, liveChildLook])
  const parentMemberLook = useMemo(
    () => (snapshotParentLook && !leftSeatLiveBossLook
      ? mergeTeamRosterLiveLook(snapshotParentLook, liveParentLook)
      : snapshotParentLook),
    [snapshotParentLook, liveParentLook, leftSeatLiveBossLook],
  )
  // Settings boss mood for stacked `:boss` layers. Never stamp `Date.now()`
  // here: moodAt defaults to 0 until the operator sets a mood, and a fresh
  // clock each Overview paint made PresenceBall believe activity advanced on
  // every parent re-render (idleMs thrash / emotion churn).
  const settingsBossPresence = useMemo(() => ({
    emotionId: bossMood.moodId,
    source: 'tool' as const,
    pinned: true as const,
    updatedAt: bossMood.moodAt,
    ...(bossMood.statusLine ? { tips: bossMood.statusLine } : {}),
  }), [bossMood.moodId, bossMood.moodAt, bossMood.statusLine])
  // Cold empty only — keep prior Status on screen while soft-refreshing.
  const paintPending = !ready && status === null
  // Live catalog / jobs / running bits — re-pull Face session.status so Overview
  // state machines (fleet · graph · live · jobs · delivery · teams · compaction)
  // stay in lockstep with Host frames. Fingerprint activity and job status, not
  // just membership — otherwise a child/job finishing never bumps the tick.
  const catalogRev = useSessions((s) => {
    const catalog = s.subagentsByParent[sessionId]
    if (catalog === undefined) return ''
    const rows = catalog.entries
      .filter((entry): entry is Extract<typeof entry, { kind: 'child' }> => entry.kind === 'child')
      .map((entry) => `${entry.id}:${entry.activity ?? ''}`)
    return `${catalog.state}:${catalog.entries.length}:${rows.join(',')}`
  })
  const jobsRev = useSessions((s) => {
    const jobs = s.jobsBySession[sessionId] ?? []
    return jobs.map((job) => `${job.id}:${job.status}`).join(',')
  })
  // Badge pin must re-pull session.status — otherwise Overview keeps frugal after
  // the seat/chip already switched the session to harness.
  const agentPresetRev = useSessions((s) => s.byId[sessionId]?.agentPreset ?? '')
  const parentRunning = useSessions((s) => s.byId[sessionId]?.running ?? false)
  const childRunning = useSessions((s) => hasRunningDirectSubagent(s, sessionId))
  // 委派方 stack: mux every real parent sessionId (lead + ancestors + peers).
  // Face `delegate.parentSessionId` fills in before list rows carry `parentId`.
  // Synthetic `:boss` is Settings mood — not a live session mux key.
  const homeMuxId = (() => {
    const lead = parentId || status?.delegate?.parentSessionId
    if (!lead || lead.endsWith(':boss')) return undefined
    return lead
  })()
  const parentMuxIds = (() => {
    const ids: string[] = []
    const seen = new Set<string>()
    const push = (id: string | undefined): void => {
      const next = id?.trim() || ''
      if (!next || next.endsWith(':boss') || seen.has(next)) return
      seen.add(next)
      ids.push(next)
    }
    push(homeMuxId)
    for (const row of status?.delegate?.parents ?? []) {
      if (row.kind === 'boss') continue
      push(row.sessionId)
    }
    return ids
  })()
  // Parallel Overviews: each left-stack ball follows that session's 支线 live
  // (captionHint), not only the focused child session.
  const parentSidelineFingerprint = useSessions((s) => (
    parentMuxIds
      .map((id) => `${id}\0${s.byId[id]?.sideline?.trim() ?? ''}`)
      .join('\n')
  ))
  const sidelineByParentId = useMemo(() => {
    const map = new Map<string, string>()
    if (!parentSidelineFingerprint) return map
    for (const row of parentSidelineFingerprint.split('\n')) {
      const split = row.indexOf('\0')
      if (split <= 0) continue
      const id = row.slice(0, split)
      const line = row.slice(split + 1).trim()
      if (line) map.set(id, line)
    }
    return map
  }, [parentSidelineFingerprint])
  // Left-stack paint rows: Face parents[] or a single real parent session.
  // Collapsed rail mounts lead only — never N engines then CSS-hide.
  const delegateParentFullChain = status?.delegate?.parents?.length
    ? status.delegate.parents
    : [{
        sessionId: status?.delegate?.parentSessionId
          ?? homeMuxId
          ?? sessionId,
        label: bossSeatLabel,
        ...(parentMemberId ? { memberId: parentMemberId } : {}),
      }]
  const delegateParentPaintChain = presenceRailCompact
    ? delegateParentFullChain.slice(-1)
    : delegateParentFullChain
  // Recent-bubble reorder key — FLIP when Face pins a new lead 委派方.
  const delegateFlipKey = delegateParentPaintChain
    .map((p) => p.sessionId)
    .join('>')
  const delegateStackFlipRef = useDelegateStackFlip(
    delegateFlipKey,
    Boolean(delegatedOverview && !presenceRailCompact && delegateParentPaintChain.length > 1),
  )
  // Shared --xrk-delegate-stage from equal-track fit so L/R shrink together when
  // Overview narrows (never leave a fixed stage left ball while the right dies).
  const delegatePairRef = useRef<HTMLDivElement>(null)
  const [delegateStagePx, setDelegateStagePx] = useState<number | undefined>()
  useLayoutEffect(() => {
    if (!delegatedOverview) {
      setDelegateStagePx(undefined)
      return
    }
    const el = delegatePairRef.current
    if (!el) return
    const stackCount = Math.max(1, delegateParentPaintChain.length)
    const measure = () => {
      const phone = typeof document !== 'undefined' && (
        document.documentElement.hasAttribute('data-xrk-layout-phone')
        || window.matchMedia('(max-width: 767px)').matches
      )
      const next = resolveDelegatePairGeometry({
        containerWidth: el.getBoundingClientRect().width,
        stackCount,
        phone,
      }).stagePx
      setDelegateStagePx((prev) => (prev === next ? prev : next))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => { ro.disconnect() }
  }, [delegatedOverview, delegateParentPaintChain.length, presenceRailCompact])
  // Fingerprint the whole stack so ancestor/peer drain wakes soft-poll.
  const homeCatalogRev = useSessions((s) => {
    if (parentMuxIds.length === 0) return ''
    return parentMuxIds.map((id) => {
      const run = s.byId[id]?.running ? '1' : '0'
      const catalog = s.subagentsByParent[id]
      if (catalog === undefined) return `${id}:${run}`
      const rows = catalog.entries
        .filter((entry): entry is Extract<typeof entry, { kind: 'child' }> => entry.kind === 'child')
        .map((entry) => `${entry.id}:${entry.activity ?? ''}`)
      return `${id}:${run}:${catalog.state}:${catalog.entries.length}:${rows.join(',')}`
    }).join('|')
  })
  // Lead-ball turn/subs: only the immediate 委派方. Stack layers paint from
  // Face `parents[].delivery` — do not OR ancestor/peer into the lead seat.
  const homeTurnActive = useSessions((s) => (
    homeMuxId !== undefined ? (s.byId[homeMuxId]?.running ?? false) : false
  ))
  const homeSubsRunning = useSessions((s) => (
    homeMuxId === undefined ? 0 : runningDirectSubagentCount(s, homeMuxId)
  ))
  const stackParentsBusy = useSessions((s) => (
    parentMuxIds.some((id) => (
      (s.byId[id]?.running ?? false) || hasRunningDirectSubagent(s, id)
    ))
  ))
  const jobsBusy = useSessions((s) => {
    const jobs = s.jobsBySession[sessionId] ?? []
    return jobs.some((job) => job.status === 'running' || job.status === 'stopping')
  })
  const fleetBusy = parentRunning
    || childRunning
    || homeTurnActive
    || homeSubsRunning > 0
    || stackParentsBusy
    || jobsBusy
    || (status?.subagents.graph.nodes.some((node) => node.activity === 'running') ?? false)
    || (status?.jobs.some((job) => (
      job.status === 'running'
      || job.status === 'stopping'
      || job.status === 'active'
    )) ?? false)
    || (status?.delivery.turnActive ?? false)
    || ((status?.delivery.queued ?? 0) > 0)
    || ((status?.delivery.steering ?? 0) > 0)
    || (status?.compaction.phase === 'busy')
    || (status?.parentDelivery?.turnActive ?? false)
    || ((status?.parentDelivery?.runningSubs ?? 0) > 0)
    || (status?.teamTasks.some((task) => (
      task.status === 'in_progress' || task.status === 'paused' || task.status === 'pending'
    )) ?? false)
  fleetBusyRef.current = fleetBusy

  const homeId = status?.delegate?.parentSessionId ?? parentId
  // Graph nodes stay `running` while any descendant drains (Face contract).
  // That must NOT inflate the Overview turn latch — otherwise a parked home
  // seat shows「回合进行中 / 思考中」for the child's work.
  const fromTurnActive = Boolean(
    (status?.parentDelivery?.turnActive ?? false)
    || homeTurnActive,
  )
  const fromQueued = status?.parentDelivery?.queued ?? 0
  const fromSteering = status?.parentDelivery?.steering ?? 0
  const fromSubs = Math.max(
    status?.parentDelivery?.runningSubs ?? 0,
    homeSubsRunning,
    status?.subagents.graph.nodes.filter((n) => (
      n.id !== homeId && n.activity === 'running'
    )).length ?? 0,
  )
  const ownTurnActive = Boolean(
    (status?.delivery.turnActive ?? false)
    || parentRunning,
  )
  const ownSubs = Math.max(
    status?.subagents.live.filter((s) => s.activity === 'running').length ?? 0,
    childRunning ? 1 : 0,
  )

  const reviewFocus = useSyncExternalStore(
    changesReview?.subscribe ?? NOOP_SUBSCRIBE,
    () => {
      const next = changesReview?.getSnapshot() ?? null
      return next !== null && next.sessionId === sessionId ? next : null
    },
    () => null,
  )

  const presenceCue = useSyncExternalStore(
    presenceCues?.subscribe ?? NOOP_SUBSCRIBE,
    () => presenceCues?.getSnapshot() ?? EMPTY_PRESENCE_SESSION_CUES,
    () => EMPTY_PRESENCE_SESSION_CUES,
  )

  // Slot is already in layout; wait for AppFrame slide settle before revealing
  // the rail / starting the engine (same gate as floor dock exit).
  useEffect(() => {
    const wasOpen = overviewWasOpen.current
    overviewWasOpen.current = overviewOpen
    if (!overviewOpen) {
      setPresenceEngineReady(false)
      return
    }
    if (wasOpen) {
      setPresenceEngineReady(true)
      return
    }
    return waitForPresenceShellSettle(() => {
      setPresenceEngineReady(true)
    })
  }, [overviewOpen])

  const canvasFocus = useSyncExternalStore(
    subscribeCanvasFocus,
    () => {
      const next = getCanvasFocusSnapshot()
      return next !== null && next.sessionId === sessionId ? next : null
    },
    () => null,
  )

  useEffect(() => {
    if (Array.isArray(liveTodos)) writeOverviewTodosCache(sessionId, liveTodos)
  }, [sessionId, liveTodos])

  useEffect(() => {
    if (reviewFocus !== null) selectTab('changes')
  }, [reviewFocus?.revision])

  useEffect(() => {
    if (canvasFocus !== null) selectTab('canvas')
  }, [canvasFocus?.revision])

  useEffect(() => {
    setStatusTick((n) => n + 1)
  }, [catalogRev, jobsRev, agentPresetRev, parentRunning, childRunning, jobsBusy, homeCatalogRev, stackParentsBusy, rosterLiveRev])

  // Soft-poll only while Overview is open. Floor PresenceDock owns
  // session.status when the rail is collapsed — avoid double Face traffic.
  useEffect(() => {
    if (!overviewOpen) return
    let cancelled = false
    let timer: number | undefined
    const schedule = (): void => {
      const delay = overviewStatusPollMs(fleetBusyRef.current, statusLastLatencyMs.current)
      timer = window.setTimeout(() => {
        if (cancelled) return
        setStatusTick((n) => n + 1)
        schedule()
      }, delay)
    }
    schedule()
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [sessionId, overviewOpen])

  // Cold mount / session switch: plan · office · status.
  // Soft ticks (already painted): status only — plan/office rarely move.
  // Coalesce like PresenceDock: cleanup only marks stale — do NOT clear the
  // in-flight latch (that stacked concurrent Face hydrates on every soft-poll).
  useEffect(() => {
    let alive = true
    const cached = readOverviewLoadCache(sessionId)
    const hadStatus = cached?.status != null
    // Collapsed Overview keeps a warm cache; PresenceDock owns live status.
    if (!overviewOpen && hadStatus) {
      return () => { alive = false }
    }
    const bumpIfQueued = (): void => {
      if (!statusLoadQueued.current) return
      statusLoadQueued.current = false
      setStatusTick((n) => n + 1)
    }
    if (statusLoadInFlight.current) {
      statusLoadQueued.current = true
      return () => { alive = false }
    }
    statusLoadInFlight.current = true
    // Soft ticks: status only. Cold mount / empty cache: plan · office · status.
    const softOnly = hadStatus
    if (hadStatus) setRefreshing(true)
    const started = performance.now()
    const finishOk = (next: PreviewTabLoad): void => {
      statusLastLatencyMs.current = performance.now() - started
      statusLoadInFlight.current = false
      if (alive) {
        setLoaded((prev) => {
          const merged: PreviewTabLoad = {
            plan: next.plan ?? prev.plan,
            office: next.office ?? prev.office,
            status: next.status ?? prev.status,
          }
          writeOverviewLoadCache(sessionId, merged)
          return merged
        })
        if (next.status != null || hadStatus) setReady(true)
        setRefreshing(false)
        writeOverviewSessionUi(sessionId, { parentId })
      }
      bumpIfQueued()
    }
    const finishErr = (): void => {
      statusLastLatencyMs.current = performance.now() - started
      statusLoadInFlight.current = false
      if (alive) setRefreshing(false)
      bumpIfQueued()
    }
    if (softOnly) {
      void loadSessionStatus(sessionId, globalThis.fetch, 'preview-status-soft')
        .then((status) => finishOk({ plan: null, office: null, status }), finishErr)
    } else {
      void loadPreviewTabs(sessionId).then(finishOk, finishErr)
    }
    return () => { alive = false }
  }, [sessionId, statusTick, parentId, overviewOpen])

  // Persist scroll for the active tab before the next Session/tab restores.
  useLayoutEffect(() => {
    const el = bodyRef.current
    if (el === null) return
    return () => {
      writeOverviewSessionUi(sessionId, {
        tab: tabRef.current as OverviewPaintTab,
        scrollTop: el.scrollTop,
        parentId,
      })
    }
  }, [sessionId, parentId, tab])

  // Restore after Session/tab bind, and again once content is ready (height exists).
  useLayoutEffect(() => {
    const el = bodyRef.current
    if (el === null) return
    scrollRestored.current = false
    const y = readOverviewScroll(sessionId, tab as OverviewPaintTab)
    el.scrollTop = y
    // Content may grow after paint — re-apply once the browser lays out.
    let raf2 = 0
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        if (bodyRef.current !== null) bodyRef.current.scrollTop = y
        scrollRestored.current = true
      })
    })
    return () => {
      window.cancelAnimationFrame(raf1)
      window.cancelAnimationFrame(raf2)
    }
  }, [sessionId, tab, ready])

  // Keep the selected tab chip in view when the rail is horizontally clipped.
  useLayoutEffect(() => {
    const rail = tabsRef.current
    if (rail === null) return
    const selected = rail.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
    selected?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [tab])

  useEffect(() => {
    const el = bodyRef.current
    if (el === null) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const onScroll = (): void => {
      if (!scrollRestored.current) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        writeOverviewSessionUi(sessionId, {
          tab: tabRef.current as OverviewPaintTab,
          scrollTop: el.scrollTop,
          parentId,
        })
      }, 80)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.clearTimeout(timer)
      el.removeEventListener('scroll', onScroll)
    }
  }, [sessionId, parentId])

  const onTabListKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') {
      return
    }
    event.preventDefault()
    const order = OVERVIEW_PAINT_TABS
    const index = order.indexOf(tab as OverviewPaintTab)
    const at = index < 0 ? 0 : index
    let next = at
    if (event.key === 'ArrowRight') next = (at + 1) % order.length
    else if (event.key === 'ArrowLeft') next = (at - 1 + order.length) % order.length
    else if (event.key === 'Home') next = 0
    else next = order.length - 1
    selectTab(order[next]!)
    const rail = tabsRef.current
    const buttons = rail?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    buttons?.[next]?.focus()
  }

  const refreshStatus = () => { setStatusTick((n) => n + 1) }

  const emptyCopy = ready ? t('preview.unavailable') : t('preview.loading')
  const projectedTurns = Array.isArray(workspaceChanges)
    ? workspaceChanges
    : EMPTY_WORKSPACE_CHANGES_TURNS
  const fallbackTurns = useSyncExternalStore(
    changeTurnsFallback?.subscribe ?? NOOP_SUBSCRIBE,
    () => changeTurnsFallback?.getSnapshot() ?? EMPTY_WORKSPACE_CHANGES_TURNS,
    () => EMPTY_WORKSPACE_CHANGES_TURNS,
  )
  // Face projection and timeline harvest both pass through one fingerprint cache
  // so Overview Changes never sees a fresh array for unchanged content.
  const changeTurns = stableWorkspaceChangesTurns(
    sessionId,
    projectedTurns.length > 0 ? projectedTurns : fallbackTurns,
  )

  return (
    <aside
      className={css.root}
      aria-label={t('preview.tabs')}
      data-xrk-overview=""
      data-xrk-status=""
      data-pending={paintPending || undefined}
      data-refreshing={(!paintPending && refreshing) || undefined}
    >
      <div className={css.header} data-overview-header="">
        <div
          ref={tabsRef}
          className={css.tabs}
          role="tablist"
          aria-label={t('preview.tabs')}
          onKeyDown={onTabListKeyDown}
        >
            <button
              type="button"
              role="tab"
              className={css.tab}
              aria-selected={tab === 'status'}
              aria-controls={panelId}
              aria-label={t('preview.status')}
              title={t('preview.status')}
              tabIndex={tab === 'status' ? 0 : -1}
              onClick={() => { selectTab('status') }}
            >
              <IconGaugeOutlineRegular size={12} className={css.tabIcon} />
              {t('preview.status')}
            </button>
            <button
              type="button"
              role="tab"
              className={css.tab}
              aria-selected={tab === 'changes'}
              aria-controls={panelId}
              aria-label={t('preview.changes')}
              title={t('preview.changes')}
              tabIndex={tab === 'changes' ? 0 : -1}
              onClick={() => { selectTab('changes') }}
            >
              <IconCodeOutlineRegular size={12} className={css.tabIcon} />
              {t('preview.changes')}
            </button>
            <button
              type="button"
              role="tab"
              className={css.tab}
              aria-selected={tab === 'context'}
              aria-controls={panelId}
              aria-label={t('preview.context')}
              title={t('preview.context')}
              tabIndex={tab === 'context' ? 0 : -1}
              onClick={() => { selectTab('context') }}
            >
              <IconDataOutlineRegular size={12} className={css.tabIcon} />
              {t('preview.context')}
            </button>
            <button
              type="button"
              role="tab"
              className={css.tab}
              aria-selected={tab === 'todos'}
              aria-controls={panelId}
              aria-label={t('preview.todos')}
              title={t('preview.todos')}
              tabIndex={tab === 'todos' ? 0 : -1}
              onClick={() => { selectTab('todos') }}
            >
              <IconChecklistOutlineRegular size={12} className={css.tabIcon} />
              {t('preview.todos')}
            </button>
            <button
              type="button"
              role="tab"
              className={css.tab}
              aria-selected={tab === 'canvas'}
              aria-controls={panelId}
              aria-label={t('preview.canvas')}
              title={t('preview.canvas')}
              tabIndex={tab === 'canvas' ? 0 : -1}
              onClick={() => { selectTab('canvas') }}
            >
              <IconBrowseOutlineRegular size={12} className={css.tabIcon} />
              {t('preview.canvas')}
            </button>
        </div>
        <button
          type="button"
          className={css.close}
          aria-label={t('preview.close')}
          onClick={() => { closeDetails() }}
        >
          <IconCloseFillRegular size={14} />
        </button>
      </div>
      <div className={css.tools} aria-label={t('preview.status.tools')}>
        {renderSlot('details.status.utilities', {})}
      </div>
      {/* Ambient / delegate emotion balls follow ui-presence master switch.
          Agent Team roster (ui-workspace) becomes a dense color-chip list when off. */}
      {presenceEnabled ? (
      <div
        className={css.presenceRail}
        data-overview-presence-rail=""
        data-collapsed={presenceRailCompact ? '' : undefined}
        data-delegate={delegatedOverview ? '' : undefined}
        aria-label={t('preview.status.presence')}
        /* Hide until shell slide finishes — otherwise the rail paints as a
           clipped strip inside the animating details column while the floor
           ball has already gone (handoff flash). */
        aria-hidden={!overviewOpen || !presenceEngineReady || undefined}
        {...(!overviewOpen || !presenceEngineReady ? { inert: '' } : {})}
      >
        <div className={css.presenceRailHead}>
          <span className={css.presenceRailTitle}>{t('preview.status.presence')}</span>
          {!presenceRailCompact
            ? (
              <span className={css.presenceRailHint}>
                {officeBossSeat
                  ? t('preview.status.bossEditHint', { boss: bossSeatLabel })
                  : delegateParentPaintChain.length > 1
                    ? t('preview.status.presenceStackHint')
                    : t('preview.status.presenceClick')}
              </span>
            )
            : null}
          {/* Phone always keeps the stage ball — hide the collapse control. */}
          {phoneViewport
            ? null
            : (
              <button
                type="button"
                className={css.presenceCollapse}
                aria-expanded={!presenceCollapsed}
                aria-label={t(presenceCollapsed
                  ? 'preview.status.presenceExpand'
                  : 'preview.status.presenceCollapse')}
                onClick={() => {
                  setPresenceCollapsed((prev) => {
                    const next = !prev
                    writePresenceCollapsed(next)
                    return next
                  })
                }}
              >
                <IconChevronDownOutlineRegular size={14} className={css.presenceCollapseIcon} />
              </button>
            )}
        </div>
        {delegatedOverview
          ? (
            <div
              ref={delegatePairRef}
              className={css.delegatePair}
              data-collapsed={presenceRailCompact ? '' : undefined}
              data-pending={!snapshotChildLook ? '' : undefined}
              data-stack-count={String(delegateParentPaintChain.length)}
              style={delegateStagePx != null
                ? { ['--xrk-delegate-stage' as string]: `${delegateStagePx}px` }
                : undefined}
              role="group"
              aria-label={`${
                (status?.delegate?.parents?.length
                  ? status.delegate.parents.map((p) => (
                    p.label?.trim()
                    || (p.kind === 'boss' || p.sessionId.endsWith(':boss')
                      ? bossSeatLabel
                      : t('preview.status.subagentRole.delegator'))
                  )).join(' → ')
                  : bossSeatLabel)
              } ${t('preview.status.presenceDelegate')} ${childSeatLabel}`}
            >
              <div
                ref={delegateStackFlipRef}
                className={css.delegateFromStack}
                data-count={String(delegateParentPaintChain.length)}
              >
                {delegateParentPaintChain.map((parent, index, chain) => {
                  const isLead = index === chain.length - 1
                  const depthFromLead = delegateParentDepthFromLead(index, chain.length)
                  // Boss layer: Face kind/`:boss`, Settings boss title, or
                  // office home lead with no roster member. Do not treat a bare
                  // tool-parent row (no memberId yet) as 老板.
                  const isBossLayer = parent.kind === 'boss'
                    || parent.sessionId.endsWith(':boss')
                    || parent.label?.trim() === seatTitles.boss
                    || (isLead && leftSeatLiveBossLook && !parent.memberId)
                  const label = parent.label?.trim()
                    || (isBossLayer ? seatTitles.boss : undefined)
                    || (isLead ? bossSeatLabel : undefined)
                    || t('preview.status.subagentRole.delegator')
                  // Only the synthetic / office 老板 seat may use Settings mood.
                  // Peeks that omit memberLook fall through to ui-presence and
                  // paint as extra 老板 faces — never widen useBossLook past isBossLayer.
                  const useBossLook = isBossLayer
                  const layerLook = resolveDelegateParentLook({
                    parent,
                    isLead,
                    isBossLayer: useBossLook,
                    leadSnapshot: parentMemberLook,
                  })
                  // Each ball is that source session — sync its own presence/delivery.
                  const layerPresence = useBossLook
                    ? settingsBossPresence
                    : (parent.presence
                      ?? (isLead ? status?.parentPresence : undefined))
                  const layerDelivery = parent.delivery
                  const layerTurn = useBossLook
                    ? false
                    : Boolean(
                      layerDelivery?.turnActive
                      ?? (isLead ? fromTurnActive : false),
                    )
                  const layerQueued = useBossLook
                    ? 0
                    : (layerDelivery?.queued ?? (isLead ? fromQueued : 0))
                  const layerSteering = useBossLook
                    ? 0
                    : (layerDelivery?.steering ?? (isLead ? fromSteering : 0))
                  const layerSubs = useBossLook
                    ? 0
                    : (layerDelivery?.runningSubs ?? (isLead ? fromSubs : 0))
                  return (
                    <div
                      key={parent.sessionId}
                      className={css.delegateFromLayer}
                      data-delegate-flip-id={parent.sessionId}
                      data-depth={String(depthFromLead)}
                      data-lead={isLead ? '' : undefined}
                      data-boss={useBossLook ? '' : undefined}
                      style={{ zIndex: index + 1 }}
                      {...(!isLead && !useBossLook ? { 'aria-hidden': true } : {})}
                    >
                      <PresenceBall
                        sessionId={parent.sessionId}
                        hostPresence={useBossLook}
                        {...(!useBossLook && layerLook ? { memberLook: layerLook } : {})}
                        {...(layerPresence ? { presence: layerPresence } : {})}
                        pairSeat
                        seat="from"
                        roleLabel={label}
                        turnActive={layerTurn}
                        runningJobs={0}
                        runningSubs={layerSubs}
                        fleetHealth="ok"
                        queued={layerQueued}
                        steering={layerSteering}
                        activityAt={layerPresence?.updatedAt ?? 0}
                        // Stack depth uses CSS scale — never force compact chips on ancestors.
                        compact={presenceRailCompact}
                        engineActive={Boolean(
                          overviewOpen && presenceEngineReady && status,
                        )}
                        {...(!useBossLook && sidelineByParentId.get(parent.sessionId)
                          ? { captionHint: sidelineByParentId.get(parent.sessionId) }
                          : {})}
                        t={t as (key: string, params?: Record<string, string>) => string}
                        loadingLabel={t('preview.status.presenceLoading')}
                        errorLabel={t('preview.status.presenceError')}
                        clickHint={useBossLook
                          ? t('preview.status.bossEditHint', { boss: seatTitles.boss })
                          : t('preview.status.presenceClick')}
                        {...(useBossLook
                          ? {
                              onStageClick: () => {
                                setBossEditorOpen((prev) => !prev)
                              },
                            }
                          : {})}
                      />
                    </div>
                  )
                })}
              </div>
              <div className={css.delegateArrow} aria-hidden>
                <svg viewBox="0 0 48 28">
                  <path d="M2 16C12 16 16 6 24 6s12 10 22 10" />
                  <polygon points="40,11 47,16 40,21" />
                </svg>
                {!presenceRailCompact
                  ? (
                    <span
                      className={css.delegateCaption}
                      data-live={stackParentsBusy || undefined}
                    >
                      {t(stackParentsBusy
                        ? 'preview.status.presenceDelegateLive'
                        : 'preview.status.presenceDelegate')}
                    </span>
                  )
                  : null}
              </div>
              <div className={css.delegateToSeat}>
                <PresenceBall
                  sessionId={sessionId}
                  {...(status?.presence ? { presence: status.presence } : {})}
                  memberLook={childMemberLook}
                  pairSeat
                  seat="to"
                  roleLabel={childSeatLabel}
                  turnActive={ownTurnActive}
                  runningJobs={status?.jobs.filter((j) => j.status === 'running').length ?? 0}
                  runningSubs={ownSubs}
                  fleetHealth={status?.fleet.health ?? 'ok'}
                  queued={status?.delivery.queued ?? 0}
                  steering={status?.delivery.steering ?? 0}
                  compactionBusy={status?.compaction.phase === 'busy'}
                  {...(presenceCue.toolError ? { toolError: presenceCue.toolError } : {})}
                  activityAt={Math.max(
                    presenceCue.activityAt,
                    status?.presence?.updatedAt ?? 0,
                  )}
                  compact={presenceRailCompact}
                  engineActive={Boolean(overviewOpen && presenceEngineReady && status)}
                  {...(sideline ? { captionHint: sideline } : {})}
                  t={t as (key: string, params?: Record<string, string>) => string}
                  loadingLabel={t('preview.status.presenceLoading')}
                  errorLabel={t('preview.status.presenceError')}
                  clickHint={t('preview.status.presenceClick')}
                />
              </div>
              {!presenceRailCompact && officeBossSeat
                ? (
                  <button
                    type="button"
                    className={css.bossSharedChip}
                    onClick={() => { setBossEditorOpen((prev) => !prev) }}
                  >
                    <span className={css.bossSharedLabel}>{t('preview.status.bossShared', { boss: bossSeatLabel })}</span>
                    <span className={css.bossSharedText}>
                      {bossMood.statusLine
                        || t(`preview.status.emotion.${bossMood.moodId}` as PlanKey)
                        || t('preview.status.bossSharedEmpty')}
                    </span>
                  </button>
                )
                : null}
              {/* Sheet mounts for office chip and for stacked `:boss` stage clicks. */}
              <BossStatusSheet
                open={bossEditorOpen}
                onClose={() => { setBossEditorOpen(false) }}
                t={t}
              />
            </div>
          )
          : presenceEnabled
            ? (
              <PresenceBall
                sessionId={sessionId}
                {...(status?.presence ? { presence: status.presence } : {})}
                memberLook={childMemberLook}
                turnActive={ownTurnActive}
                runningJobs={status?.jobs.filter((j) => j.status === 'running').length ?? 0}
                runningSubs={ownSubs}
                fleetHealth={status?.fleet.health ?? 'ok'}
                queued={status?.delivery.queued ?? 0}
                steering={status?.delivery.steering ?? 0}
                compactionBusy={status?.compaction.phase === 'busy'}
                {...(presenceCue.toolError ? { toolError: presenceCue.toolError } : {})}
                activityAt={Math.max(
                  presenceCue.activityAt,
                  status?.presence?.updatedAt ?? 0,
                )}
                compact={presenceRailCompact}
                engineActive={overviewOpen && presenceEngineReady}
                {...(sideline ? { captionHint: sideline } : {})}
                t={t as (key: string, params?: Record<string, string>) => string}
                loadingLabel={t('preview.status.presenceLoading')}
                errorLabel={t('preview.status.presenceError')}
                clickHint={t('preview.status.presenceClick')}
              />
            )
            : null}
      </div>
      ) : (
        <p
          className={css.presenceOffNote}
          role="status"
          aria-hidden={!overviewOpen || undefined}
          {...(!overviewOpen ? { inert: '' } : {})}
        >
          {t('preview.status.presenceOff')}
        </p>
      )}
      <div
        id={panelId}
        ref={bodyRef}
        className={css.body}
        role="tabpanel"
        data-pending={paintPending || undefined}
      >
        <div key={`${sessionId}:${tab}`} className={css.pane}>
        {tab === 'status'
          ? status === null
            ? <div className={css.empty}>{emptyCopy}</div>
            : (
              <StatusPanel
                status={status}
                t={t}
                plan={plan}
                office={office}
                {...(openSpillPath ? { openSpillPath } : {})}
                {...(openTeamChild ? { openTeamChild } : {})}
                {...(pauseTeamChild ? { pauseTeamChild } : {})}
                {...(resumeTeamChild ? { resumeTeamChild } : {})}
                {...(mergeTeamWorktree ? { mergeTeamWorktree } : {})}
                {...(peekJobOutput ? { peekJobOutput } : {})}
                {...(killJob ? { killJob } : {})}
                onTeamActionDone={refreshStatus}
              />
            )
          : tab === 'changes'
            ? loadFileDiff === undefined || openChangedFile === undefined
              ? <div className={css.empty}>{t('preview.changes.capability')}</div>
              : (
                <OverviewChangesPanel
                  sessionId={sessionId}
                  turns={changeTurns}
                  {...(changesReview ? { focusFace: changesReview } : {})}
                  loadFileDiff={loadFileDiff}
                  openFile={openChangedFile}
                  t={t}
                />
              )
          : tab === 'context'
            ? status === null
              ? <div className={css.empty}>{emptyCopy}</div>
              : (
                <ContextBrowserPanel
                  status={status}
                  t={t}
                  useProjection={useProjection}
                  {...(openSpillPath ? { openSpillPath } : {})}
                />
              )
            : tab === 'canvas'
              ? listCanvases === undefined || getCanvas === undefined
                ? <div className={css.empty}>{t('preview.canvas.unavailable')}</div>
                : (
                  <OverviewCanvasPanel
                    sessionId={sessionId}
                    listCanvases={listCanvases}
                    getCanvas={getCanvas}
                    focusFace={{
                      getSnapshot: getCanvasFocusSnapshot,
                      subscribe: subscribeCanvasFocus,
                    }}
                    {...(buildFromCanvas ? { onBuild: buildFromCanvas } : {})}
                    t={t}
                  />
                )
            : todos === null || todos.length === 0
                ? <div className={css.empty}>{t('preview.todos.empty')}</div>
                : (
                  <ul className={css.todoList}>
                    {todos.map((item, index) => (
                      <li key={`${index}:${item.content}`} className={css.todoItem} data-status={item.status}>
                        <span className={css.todoStatus}>{todoStatusLabel(item.status, t)}</span>
                        <span className={css.todoContent}>{item.content}</span>
                      </li>
                    ))}
                  </ul>
                )}
        </div>
      </div>
    </aside>
  )
}

/** Injected by ui-plan: open / close the layout details column. */
export interface PreviewOpenInjected {
  openPreview: () => void
  closePreview: () => void
}

export type PreviewOpenProps =
  PropsRuntime<'conversation.session.header.utilities'>
  & InjectFace<PreviewOpenInjected>
  & PropsLocale<'plan'>

/**
 * Session-header trailing toggle for the Status (details) column.
 * Lives on `header.utilities` with workbench expand controls — not under the
 * composer, and not mixed into Jobs/preset meta chips. Reads the layout
 * insets stamp (`data-xrk-layout-details`) so a second click closes.
 * Hidden on blank Sessions (Overview has nothing to show — same rule as the
 * phone floating Status chip).
 */
export function PreviewOpenButton({
  openPreview,
  closePreview,
  t,
  sessionId,
  useSessions,
}: PreviewOpenProps) {
  const canOpen = useSessions((s) => {
    const row = s.byId[sessionId]
    return row !== undefined && row.blank === false
  })
  // Frame `data-details-collapsed` (desktop column + phone sheet). Do not use
  // layout insets — phone sheets publish details=0 and never stamp the attr.
  const open = useOverviewOpen()
  if (!canOpen) return null
  return (
    <button
      type="button"
      className={css.trigger}
      onClick={() => { if (open) closePreview(); else openPreview() }}
      title={t('preview.openHint')}
      aria-label={open ? t('preview.close') : t('preview.open')}
      aria-pressed={open}
      data-xrk-status-toggle=""
    >
      <IconGaugeOutlineRegular size={16} />
      <span className={css.triggerLabel}>{t('preview.open')}</span>
    </button>
  )
}
