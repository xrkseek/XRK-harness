import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react'
import { createPortal } from 'react-dom'
import type { JobView } from '@xrkseek/client-runtime/client'
import {
  ANCHORED_MEASURE_STYLE,
  IconChevronDownOutlineRegular,
  useAnchoredPosition,
  useDismissOnOutsidePointer,
} from '@xrkseek/client-ui-primitives'
import type { PropsLocale, PropsRuntime, TranslateNS } from '@xrkseek/client-ui-slots'
import { NS } from './locales.ts'
import type {} from '@xrkseek/client-ui-conversation/client'
import { isLiveJob, orderedJobs } from './job-list-shared.ts'
import { fitJobSheet, JOB_SHEET_GAP_PX } from './job-sheet-fit.ts'
import { JobOutputPanel, JobRows } from './JobRows.tsx'
import { useJobClock } from './use-job-clock.ts'
import css from './JobListAction.module.css'

/** Business actions supplied by the slot registration. */
export interface JobListInjected {
  /** May return a Promise — stop controls await rejection for the failed arm. */
  killJob(jobId: string): void | Promise<void>
  backgroundJob(jobId: string): void | Promise<void>
}

/** Full props for the session-header background-job action. */
export type JobListActionProps =
  PropsRuntime<'conversation.session.header.actions'> & JobListInjected & PropsLocale<typeof NS>

/** Stable empty list so a session with no jobs keeps one array identity. */
const NO_TASKS: readonly JobView[] = []

/** Overview (details) strip reserved on `document.documentElement` by AppFrame. */
function readDetailsInsetPx(): number {
  const raw = getComputedStyle(document.documentElement)
    .getPropertyValue('--xrk-layout-inset-details')
    .trim()
  const n = Number.parseFloat(raw)
  return Number.isFinite(n) ? n : 0
}

function isPhoneLayout(): boolean {
  return document.documentElement.hasAttribute('data-xrk-layout-phone')
}

/** Overview inset only on desktop (phone has no details column). */
function jobListRightInset(): number {
  return isPhoneLayout() ? 0 : readDetailsInsetPx()
}

function jobListMargin(): number {
  return isPhoneLayout() ? 16 : 12
}

const JOB_LIST_GAP = JOB_SHEET_GAP_PX

type JobSheetCssVars = {
  menuMaxHeight: number
  listMaxHeight: number
  terminalHeight: number
}

/**
 * Cap the portaled sheet to the space *below* the trigger and split list /
 * terminal heights so an expanded card never overflows a short phone viewport.
 */
function jobSheetCssVars(trigger: HTMLElement, outputOpen: boolean): JobSheetCssVars {
  const phone = isPhoneLayout()
  const vv = window.visualViewport
  const viewportHeight = vv?.height ?? window.innerHeight
  return fitJobSheet({
    viewportHeight,
    triggerBottom: trigger.getBoundingClientRect().bottom,
    outputOpen,
    phone,
    margin: jobListMargin(),
    gap: JOB_LIST_GAP,
  })
}

/**
 * Session-header chip for **settled** jobs of this session. Live jobs render
 * in the composer `JobInputDock` instead, so an open turn does not grow two
 * ending strips. Hidden when this session has no settled jobs.
 * Expand a row to stream Host `jobs.output` into a TerminalBlock.
 *
 * The open list is portaled to `document.body` (fixed) so the Overview
 * details column cannot paint over it — in-flow absolute menus lose to the
 * later grid sibling even with a high local z-index.
 */
export function JobListAction({ sessionId, useSessions, killJob, backgroundJob, t }: JobListActionProps) {
  const jobs = useSessions(state => state.jobsBySession[sessionId]) ?? NO_TASKS
  const [open, setOpen] = useState(false)
  const [expandedId, setExpandedId] = useState<string | undefined>(undefined)
  const [sheetFit, setSheetFit] = useState<JobSheetCssVars | undefined>(undefined)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const rows = useMemo(() => orderedJobs(jobs), [jobs])
  const settledRows = useMemo(() => rows.filter((job) => !isLiveJob(job)), [rows])
  const now = useJobClock(false)
  const outputOpen = expandedId !== undefined

  // Phone meta row is left-led under the FABs — hang the sheet from the
  // trigger's left edge. Desktop header still trails the chip (`end`).
  const fixedPos = useAnchoredPosition({
    open,
    anchorRef: triggerRef,
    panelRef: menuRef,
    side: 'bottom',
    align: isPhoneLayout() ? 'start' : 'end',
    gap: JOB_LIST_GAP,
    margin: 12,
    fallbackWidth: 420,
    getMargin: jobListMargin,
    getRightInset: jobListRightInset,
  })

  useLayoutEffect(() => {
    if (!open) {
      setSheetFit(undefined)
      return
    }
    const fit = (): void => {
      const trigger = triggerRef.current
      if (trigger === null) return
      setSheetFit(jobSheetCssVars(trigger, outputOpen))
    }
    fit()
    window.addEventListener('resize', fit)
    window.addEventListener('scroll', fit, true)
    const vv = window.visualViewport
    vv?.addEventListener('resize', fit)
    vv?.addEventListener('scroll', fit)
    return () => {
      window.removeEventListener('resize', fit)
      window.removeEventListener('scroll', fit, true)
      vv?.removeEventListener('resize', fit)
      vv?.removeEventListener('scroll', fit)
    }
  }, [open, outputOpen])

  useDismissOnOutsidePointer(rootRef, open, setOpen, menuRef)

  const simJobs = typeof window !== 'undefined'
    && /(?:\?|&)_simJobs=1(?:&|$)/.test(window.location.search)
  const paintRows: readonly JobView[] = settledRows.length > 0
    ? settledRows
    : (simJobs
      ? [
          {
            id: 'sim-job-1' as JobView['id'],
            status: 'completed',
            kind: 'bash',
            label: 'pnpm check',
            startedAt: Date.now() - 45_000,
            finishedAt: Date.now() - 12_000,
            detail: 'exit code: 0',
          },
          {
            id: 'sim-job-2' as JobView['id'],
            status: 'failed',
            kind: 'bash',
            label: 'cargo test',
            startedAt: Date.now() - 90_000,
            finishedAt: Date.now() - 60_000,
            detail: 'exit code: 1',
          },
        ]
      : NO_TASKS)

  useEffect(() => {
    if (paintRows.length === 0 && open) setOpen(false)
  }, [paintRows.length, open])

  useEffect(() => {
    if (expandedId !== undefined && !jobs.some((job) => job.id === expandedId)) {
      setExpandedId(undefined)
    }
  }, [jobs, expandedId])

  // Escape while focus is in the portaled list (outside the trigger root).
  useEffect(() => {
    if (!open) return
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      if (expandedId !== undefined) {
        setExpandedId(undefined)
        return
      }
      setOpen(false)
      triggerRef.current?.focus()
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [open, expandedId])

  // Host UX check: `?_simJobs=1` paints settled chips (see paintRows above).
  if (paintRows.length === 0) return null

  const countKey = paintRows.length === 1 ? 'count.idle.one' : 'count.idle.other'
  const countLabel = t(countKey, { count: paintRows.length })

  const onRootKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Escape' || !open) return
    event.preventDefault()
    if (expandedId !== undefined) {
      setExpandedId(undefined)
      return
    }
    setOpen(false)
    triggerRef.current?.focus()
  }

  const onToggleExpand = (jobId: string): void => {
    setExpandedId((current) => (current === jobId ? undefined : jobId))
  }

  const rowProps = {
    now,
    t: t as TranslateNS<typeof NS>,
    css,
    killJob,
    backgroundJob,
    expandedId,
    onToggleExpand,
  }

  const expandedJob = expandedId === undefined
    ? undefined
    : paintRows.find((job) => job.id === expandedId)

  const menuStyle: CSSProperties = {
    ...(fixedPos ?? ANCHORED_MEASURE_STYLE),
    ...(sheetFit === undefined
      ? {}
      : {
          maxHeight: sheetFit.menuMaxHeight,
          // Live split so fixed CSS pane tokens cannot overflow the JS budget.
          ['--xrk-job-list-max-height' as string]: `${sheetFit.listMaxHeight}px`,
          ['--xrk-job-terminal-height' as string]: sheetFit.terminalHeight > 0
            ? `${sheetFit.terminalHeight}px`
            : undefined,
        }),
  }

  const menu = open
    ? (
      <div
        ref={menuRef}
        className={css.menu}
        style={menuStyle}
        data-job-list-portal=""
        data-output-open={expandedJob !== undefined ? '' : undefined}
      >
        <ul className={css.menuList} aria-label={t('list.aria')}>
          <JobRows
            rows={paintRows}
            {...rowProps}
            embedOutput={false}
          />
        </ul>
        {expandedJob !== undefined
          ? (
            <div className={css.outputSlot}>
              <JobOutputPanel
                job={expandedJob}
                live={false}
                t={rowProps.t}
                css={css}
              />
            </div>
          )
          : null}
      </div>
    )
    : null

  return (
    <div
      ref={rootRef}
      className={css.root}
      data-header-chip="jobs"
      onKeyDown={onRootKeyDown}
    >
      <button
        ref={triggerRef}
        type="button"
        className={css.trigger}
        aria-expanded={open}
        aria-label={countLabel}
        onClick={() => {
          setOpen((current) => !current)
        }}
      >
        <span className={css.count}>
          <span className={css.countFull}>{countLabel}</span>
          <span className={css.countShort} aria-hidden>{paintRows.length}</span>
        </span>
        <IconChevronDownOutlineRegular className={open ? css.triggerOpen : undefined} />
      </button>
      {menu !== null ? createPortal(menu, document.body) : null}
    </div>
  )
}
