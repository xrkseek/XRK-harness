/** Scheduled-task directory tab: cron catalog + per-job actions + run history. */

import { useEffect, useId, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  speechSeatTitlesSnapshot,
  subscribeSpeechSeatTitles,
} from '@xrkseek/client-runtime/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@xrkseek/client-ui-slots'
import { Button, IconChevronDownOutlineRegular, Modal } from '@xrkseek/client-ui-primitives'
import type {
  CronApiClient,
  CronJobMutationResponse,
  CronJobView,
  CronRunRecordView,
} from './cron-api.ts'
import type { ScheduleLocaleKey } from './locales.ts'
import {
  deliveryLabel,
  isOneShotComplete,
  jobDisplayName,
  lastStatusLabel,
  runLabel,
  runStatusLabel,
  scheduleLabel,
  type ScheduleT,
} from './schedule-view.ts'
import css from './ScheduleSettingsTab.module.css'

/** Registration-side data face bound by the tab entry's inject. */
export interface ScheduleSettingsTabInjected {
  /** Browser data client for the Host cron API. */
  api: CronApiClient
  /**
   * When set (session header), keep only agent jobs stamped with this
   * workspace. Script jobs stay on the global ledger and are hidden here.
   */
  filterWorkspaceId?: string
}

/**
 * Props for Plugins tab or conversation.view — locale + inject only.
 * Slot runtime kit is unused by this presentational directory.
 */
export type ScheduleSettingsTabProps =
  PropsLocale<'schedule'>
  & InjectFace<ScheduleSettingsTabInjected>
  // Optional when mounted under either slot (keeps inject typing happy).
  & Partial<PropsRuntime<'settings.plugins.tab'>>

type ViewState =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | { readonly status: 'ready'; readonly jobs: readonly CronJobView[] }

/** Localized timestamp (browser zone, medium locale). */
function formatTimestamp(iso: string): string {
  const parsed = new Date(iso)
  return Number.isNaN(parsed.getTime()) ? iso : parsed.toLocaleString()
}

function modelLabel(job: CronJobView, t: ScheduleT): string {
  if (job.run.kind !== 'agent') return '—'
  if (job.run.provider && job.run.model) {
    return `${job.run.provider} / ${job.run.model}`
  }
  return t('modelUnset')
}

function jobVisibleInWorkspace(
  job: CronJobView,
  filterWorkspaceId: string | undefined,
): boolean {
  if (!filterWorkspaceId) return true
  if (job.run.kind !== 'agent') return false
  const stamped = job.run.workspaceId?.trim()
  // Legacy agent jobs created before workspace stamp: keep them visible in
  // every session Tasks tab so they do not vanish from the product surface.
  if (!stamped) return true
  return stamped === filterWorkspaceId
}

/** Render the scheduled-task directory (jobs + expanded run history). */
export function ScheduleSettingsTab({
  api,
  t,
  filterWorkspaceId,
}: ScheduleSettingsTabProps): ReactNode {
  const runsId = useId()
  const [request, setRequest] = useState(0)
  const [state, setState] = useState<ViewState>({ status: 'loading' })
  const [expandedId, setExpandedId] = useState<string | null>(null)

  useEffect(() => {
    let current = true
    const controller = new AbortController()
    void Promise.resolve().then(() => api.listJobs(controller.signal)).then(
      (response) => {
        if (!current) return
        // Honest dsh-compat catch-all (or a mis-routed stub) returns 200 without
        // `jobs` — treat as error so the tab does not crash on `jobs.length`.
        if (!Array.isArray(response?.jobs)) {
          setState({ status: 'error' })
          return
        }
        setState({ status: 'ready', jobs: response.jobs })
      },
      (error: unknown) => {
        if (current) {
          const cancelled = error instanceof DOMException && error.name === 'AbortError'
          if (!cancelled) setState({ status: 'error' })
        }
      },
    )
    return () => {
      current = false
      controller.abort()
    }
  }, [api, request])

  const jobs = state.status === 'ready'
    ? state.jobs.filter((job) => jobVisibleInWorkspace(job, filterWorkspaceId))
    : []
  useEffect(() => {
    if (expandedId !== null && !jobs.some(job => job.id === expandedId)) {
      setExpandedId(null)
    }
  }, [expandedId, jobs])

  const retry = (): void => {
    setState({ status: 'loading' })
    setRequest(value => value + 1)
  }

  const refreshQuiet = (): void => {
    setRequest(value => value + 1)
  }

  /** Local catalog paint before Host echo (pause / resume / remove). */
  const replaceJob = (next: CronJobView): void => {
    setState((prev) => {
      if (prev.status !== 'ready') return prev
      const index = prev.jobs.findIndex((row) => row.id === next.id)
      if (index < 0) return { status: 'ready', jobs: [...prev.jobs, next] }
      const jobs = prev.jobs.slice()
      jobs[index] = next
      return { status: 'ready', jobs }
    })
  }

  const removeJob = (id: string): void => {
    setState((prev) => {
      if (prev.status !== 'ready') return prev
      return { status: 'ready', jobs: prev.jobs.filter((row) => row.id !== id) }
    })
  }

  return (
    <div className={css.section} aria-busy={state.status === 'loading'}>
      <p className={css.lead}>{t('lead')}</p>
      {state.status === 'loading' ? <p className={css.status}>{t('loading')}</p> : null}
      {state.status === 'error' ? (
        <div className={css.failure}>
          <p role="alert">{t('error')}</p>
          <p className={css.hint} role="note">{t('errorHint')}</p>
          <button type="button" onClick={retry}>{t('retry')}</button>
        </div>
      ) : null}
      {state.status === 'ready' ? (
        <div className={css.catalog}>
          <div className={css.catalogHeading}>
            <h3 data-job-count={jobs.length}>{t('summary', { count: jobs.length })}</h3>
            <button
              className={css.refresh}
              type="button"
              onClick={retry}
            >
              {t('refresh')}
            </button>
          </div>
          {jobs.length === 0 ? (
            <p className={css.status}>
              {filterWorkspaceId ? t('emptyWorkspace') : t('empty')}
            </p>
          ) : null}
          {jobs.length > 0 ? (
            <ul className={css.cards}>
              {jobs.map((job) => {
                const title = jobDisplayName(job, t)
                const open = expandedId === job.id
                const detailId = `${runsId}-details-${encodeURIComponent(job.id)}`
                const oneShotDone = isOneShotComplete(job)
                const ariaBits = [
                  title,
                  job.enabled ? t('enabledTag') : t('disabledTag'),
                  job.schedule.kind === 'at' ? t('oneShotTag') : null,
                  job.run.kind === 'agent' && !job.run.workspaceId?.trim()
                    ? t('workspaceUnstampedTag')
                    : null,
                  oneShotDone ? t('oneShotDone') : null,
                  scheduleLabel(job.schedule, t),
                  lastStatusLabel(job, t),
                ].filter(Boolean).join(', ')
                return (
                  <li
                    className={css.card}
                    key={job.id}
                    data-job-id={job.id}
                    data-enabled={job.enabled ? 'true' : 'false'}
                    data-schedule={job.schedule.kind}
                    data-one-shot-done={oneShotDone ? 'true' : undefined}
                    data-open={open ? 'true' : undefined}
                  >
                    <button
                      className={css.cardContent}
                      type="button"
                      aria-expanded={open}
                      aria-controls={detailId}
                      aria-label={ariaBits}
                      onClick={() => {
                        setExpandedId(current => current === job.id ? null : job.id)
                      }}
                    >
                      <span className={css.cardTitleBlock}>
                        <strong className={css.cardTitle} title={job.id}>{title}</strong>
                        {job.enabled ? (
                          <span className={css.enabledTag}>{t('enabledTag')}</span>
                        ) : (
                          <span className={css.disabledTag}>{t('disabledTag')}</span>
                        )}
                        {job.schedule.kind === 'at' ? (
                          <span className={css.oneShotTag}>{t('oneShotTag')}</span>
                        ) : null}
                        {job.run.kind === 'agent' && !job.run.workspaceId?.trim() ? (
                          <span
                            className={css.unstampedTag}
                            title={t('workspaceUnset')}
                          >
                            {t('workspaceUnstampedTag')}
                          </span>
                        ) : null}
                      </span>
                      <span className={css.cardTrailing}>
                        <span className={css.scheduleTag} title={scheduleLabel(job.schedule, t)}>
                          {oneShotDone ? t('oneShotDone') : scheduleLabel(job.schedule, t)}
                        </span>
                        <span
                          className={css.statusDot}
                          data-status={job.lastStatus ?? 'never'}
                          role="img"
                          aria-label={lastStatusLabel(job, t)}
                          title={lastStatusLabel(job, t)}
                        />
                        {job.nextRunAt !== null && job.enabled ? (
                          <time className={css.nextRun} dateTime={job.nextRunAt}>{formatTimestamp(job.nextRunAt)}</time>
                        ) : null}
                        <IconChevronDownOutlineRegular className={css.chevron} size={12} aria-hidden="true" />
                      </span>
                    </button>
                    {open ? (
                      <JobDetail
                        api={api}
                        job={job}
                        t={t}
                        detailId={detailId}
                        onChanged={refreshQuiet}
                        onReplaceJob={replaceJob}
                        onRemoveJob={removeJob}
                      />
                    ) : null}
                  </li>
                )
              })}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

type JobAction = 'pause' | 'resume' | 'run' | 'remove'

/** One expanded job: actions, run kind, delivery, then the run-history ledger. */
function JobDetail({
  api,
  job,
  t,
  detailId,
  onChanged,
  onReplaceJob,
  onRemoveJob,
}: {
  readonly api: CronApiClient
  readonly job: CronJobView
  readonly t: ScheduleT
  readonly detailId: string
  readonly onChanged: () => void
  readonly onReplaceJob: (job: CronJobView) => void
  readonly onRemoveJob: (id: string) => void
}): ReactNode {
  const seatTitles = useSyncExternalStore(
    subscribeSpeechSeatTitles,
    speechSeatTitlesSnapshot,
    speechSeatTitlesSnapshot,
  )
  const agent = seatTitles?.agent.trim() || '干员'
  const [busy, setBusy] = useState<JobAction | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [runsTick, setRunsTick] = useState(0)
  const [removeOpen, setRemoveOpen] = useState(false)
  const [removeError, setRemoveError] = useState<string | null>(null)

  const act = (action: JobAction): void => {
    if (busy) return
    if (action === 'remove') {
      setRemoveError(null)
      setRemoveOpen(true)
      return
    }
    setActionError(null)
    if (action === 'pause' || action === 'resume') {
      // Optimistic enabled flip — catalog chip must not wait on Host RTT.
      const snapshot = job
      const optimistic: CronJobView = {
        ...job,
        enabled: action === 'resume',
        ...(action === 'pause' ? { nextRunAt: null } : {}),
      }
      onReplaceJob(optimistic)
      setBusy(action)
      const run = action === 'pause' ? api.pause(job.id) : api.resume(job.id)
      void run.then(
        (response: CronJobMutationResponse) => {
          setBusy(null)
          // Pause/resume are HTTP-ok or throw; still refuse a soft ok:false.
          if (response.ok === false) {
            onReplaceJob(snapshot)
            setActionError(t('actionError'))
            return
          }
          if (response.job) onReplaceJob(response.job)
          else onChanged()
        },
        () => {
          setBusy(null)
          onReplaceJob(snapshot)
          setActionError(t('actionError'))
        },
      )
      return
    }
    setBusy(action)
    void api.runNow(job.id).then(
      (response: CronJobMutationResponse) => {
        setBusy(null)
        if (response.ok === false) {
          const message = response.result?.error?.trim() || t('actionError')
          setActionError(t('actionRunFailed', { message }))
        }
        if (response.job) onReplaceJob(response.job)
        setRunsTick(value => value + 1)
        onChanged()
      },
      () => {
        setBusy(null)
        setActionError(t('actionError'))
      },
    )
  }

  const confirmRemove = (): void => {
    if (busy) return
    setBusy('remove')
    setActionError(null)
    setRemoveError(null)
    // Dismiss the confirm chrome immediately; drop the card only after Host OK
    // so a failed delete can reopen the dialog on the same mounted detail.
    setRemoveOpen(false)
    void api.remove(job.id).then(
      () => {
        setBusy(null)
        setRemoveError(null)
        onRemoveJob(job.id)
      },
      () => {
        setBusy(null)
        setRemoveOpen(true)
        setRemoveError(t('actionError'))
      },
    )
  }

  const oneShotDone = isOneShotComplete(job)
  const workspaceId = job.run.kind === 'agent' ? job.run.workspaceId : undefined
  const toggleBusy = busy === 'pause' || busy === 'resume'
  const runBusy = busy === 'run'
  const removeBusy = busy === 'remove'

  return (
    <div className={css.cardDetails} id={detailId}>
      <div className={css.actions} role="group" aria-label={jobDisplayName(job, t)}>
        {job.enabled ? (
          <Button
            variant="outline"
            size="sm"
            disabled={toggleBusy || removeBusy}
            onClick={() => act('pause')}
          >
            {busy === 'pause' ? t('actionBusy') : t('actionPause')}
          </Button>
        ) : (
          <Button
            variant="outline"
            size="sm"
            disabled={toggleBusy || removeBusy || oneShotDone}
            onClick={() => act('resume')}
            title={oneShotDone ? t('oneShotDone') : undefined}
          >
            {busy === 'resume' ? t('actionBusy') : t('actionResume')}
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={runBusy || removeBusy || toggleBusy}
          onClick={() => act('run')}
        >
          {busy === 'run' ? t('actionBusy') : t('actionRun')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          className={css.danger}
          disabled={removeBusy || toggleBusy}
          onClick={() => act('remove')}
        >
          {busy === 'remove' ? t('actionBusy') : t('actionRemove')}
        </Button>
      </div>
      {job.run.kind === 'agent' ? (
        <p className={css.runHint} role="note">
          {t('runNowAgentHint', { agent })}
        </p>
      ) : null}
      {actionError ? <p className={css.actionError} role="alert">{actionError}</p> : null}
      <dl className={css.details}>
        <div>
          <dt>{t('detailSchedule')}</dt>
          <dd>
            {scheduleLabel(job.schedule, t)}
            {oneShotDone ? ` · ${t('oneShotDone')}` : ''}
          </dd>
        </div>
        <div>
          <dt>{t('detailRun')}</dt>
          <dd title={job.run.kind === 'agent' ? job.run.prompt : job.run.command}>
            {runLabel(job.run, t)}
          </dd>
        </div>
        <div>
          <dt>{t('detailModel')}</dt>
          <dd>{modelLabel(job, t)}</dd>
        </div>
        {job.run.kind === 'agent' ? (
          <div>
            <dt>{t('detailWorkspace')}</dt>
            <dd className={workspaceId ? css.mono : undefined}>
              {workspaceId ?? t('workspaceUnset')}
            </dd>
          </div>
        ) : null}
        <div>
          <dt>{t('detailDelivery')}</dt>
          <dd>{deliveryLabel(job.delivery, t)}</dd>
        </div>
        <div>
          <dt>{t('detailLastRun')}</dt>
          <dd>{lastStatusLabel(job, t)}{job.lastRunAt ? ` · ${formatTimestamp(job.lastRunAt)}` : ''}</dd>
        </div>
        {job.lastError ? (
          <div>
            <dt>{t('detailLastError')}</dt>
            <dd className={css.lastError}>{job.lastError}</dd>
          </div>
        ) : null}
      </dl>
      <RunHistory
        api={api}
        job={job}
        t={t}
        refreshKey={`${job.lastRunAt ?? ''}:${job.updatedAt}:${runsTick}`}
      />
      <Modal
        open={removeOpen}
        onClose={() => {
          if (busy === 'remove') return
          setRemoveOpen(false)
          setRemoveError(null)
        }}
        title={t('confirmRemoveTitle')}
        description={t('confirmRemove')}
        closeLabel={t('confirmRemoveClose')}
        layout="inset"
        footer={(
          <>
            <Button
              variant="outline"
              disabled={busy === 'remove'}
              onClick={() => {
                setRemoveOpen(false)
                setRemoveError(null)
              }}
            >
              {t('confirmRemoveCancel')}
            </Button>
            <Button
              variant="outline"
              className={css.deleteAction}
              disabled={busy === 'remove'}
              autoFocus
              onClick={confirmRemove}
            >
              {busy === 'remove' ? t('actionBusy') : t('actionRemove')}
            </Button>
          </>
        )}
      >
        {removeError ? <p className={css.actionError} role="alert">{removeError}</p> : null}
      </Modal>
    </div>
  )
}

type RunsState =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | { readonly status: 'ready'; readonly runs: readonly CronRunRecordView[] }

/** Ledger for one job, fetched on expand and when the job's last-run stamp changes. */
function RunHistory({
  api,
  job,
  t,
  refreshKey,
}: {
  readonly api: CronApiClient
  readonly job: CronJobView
  readonly t: ScheduleT
  readonly refreshKey: string
}): ReactNode {
  const [request, setRequest] = useState(0)
  const [state, setState] = useState<RunsState>({ status: 'loading' })

  useEffect(() => {
    let current = true
    const controller = new AbortController()
    // Keep the last ledger painted while soft-refreshing (run / Host echo);
    // only cold expand and explicit retry flash loading.
    setState((prev) => (prev.status === 'ready' ? prev : { status: 'loading' }))
    void Promise.resolve().then(() => api.listRuns(job.id, 50, controller.signal)).then(
      (response) => {
        if (current) setState({ status: 'ready', runs: response.runs })
      },
      (error: unknown) => {
        if (current) {
          const cancelled = error instanceof DOMException && error.name === 'AbortError'
          if (!cancelled) setState({ status: 'error' })
        }
      },
    )
    return () => {
      current = false
      controller.abort()
    }
  }, [api, job.id, request, refreshKey])

  const retry = (): void => {
    setState({ status: 'loading' })
    setRequest(value => value + 1)
  }

  return (
    <div className={css.runs}>
      <div className={css.runsHeading}>
        <h4>{t('runsTitle')}</h4>
        {state.status === 'ready' ? <span>{t('runsSummary', { count: state.runs.length })}</span> : null}
      </div>
      {state.status === 'loading' ? <p className={css.status}>{t('loading')}</p> : null}
      {state.status === 'error' ? (
        <div className={css.failure}>
          <p role="alert">{t('error')}</p>
          <button type="button" onClick={retry}>{t('retry')}</button>
        </div>
      ) : null}
      {state.status === 'ready' ? (
        state.runs.length === 0 ? (
          <p className={css.status}>{t('runsEmpty')}</p>
        ) : (
          <ol className={css.runsList} reversed>
            {state.runs.map((run) => (
              <li className={css.runRow} key={run.id} data-status={run.status}>
                <span className={css.runDot} data-status={run.status} role="img" aria-label={runStatusLabel(run, t)} title={runStatusLabel(run, t)} />
                <span className={css.runStatus}>{runStatusLabel(run, t)}</span>
                <span className={css.runMeta}>
                  {formatTimestamp(run.finishedAt)}
                  {run.sessionId ? ` · ${t('sessionRef', { id: run.sessionId })}` : null}
                </span>
                <span className={css.runChars}>{t('outputChars', { chars: run.outputChars })}</span>
                {run.error ? <span className={css.runError}>{run.error}</span> : null}
              </li>
            ))}
          </ol>
        )
      ) : null}
    </div>
  )
}
