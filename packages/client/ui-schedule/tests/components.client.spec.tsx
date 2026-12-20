/**
 * Pure projections + component rendering for the schedule directory tab.
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CronApiClient } from '../src/client/cron-api.ts'
import {
  ScheduleSettingsTab,
  type ScheduleSettingsTabProps,
} from '../src/client/ScheduleSettingsTab.tsx'
import { en, type ScheduleLocaleKey } from '../src/client/locales.ts'
import {
  deliveryLabel,
  formatScheduleAt,
  isOneShotComplete,
  jobDisplayName,
  lastStatusLabel,
  runLabel,
  runStatusLabel,
  scheduleLabel,
} from '../src/client/schedule-view.ts'

afterEach(cleanup)

const t = ((key: ScheduleLocaleKey, params?: Record<string, string | number>): string => {
  const template = en[key]
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? `{${name}}`))
}) as ScheduleSettingsTabProps['t']

const JOB = {
  id: 'job-1',
  name: 'nightly digest',
  enabled: true,
  schedule: { kind: 'cron', expr: '0 3 * * *' },
  run: { kind: 'agent', prompt: 'summarize the day' },
  delivery: { kind: 'none' },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  nextRunAt: '2026-01-02T03:00:00.000Z',
  lastStatus: 'ok',
  lastRunAt: '2026-01-01T03:00:00.000Z',
}

const RUN = {
  id: 'run-1',
  jobId: 'job-1',
  startedAt: '2026-01-01T03:00:00.000Z',
  finishedAt: '2026-01-01T03:00:05.000Z',
  status: 'ok',
  outputChars: 128,
}

function stubApi(partial: Partial<CronApiClient>): CronApiClient {
  return {
    listJobs: vi.fn(async () => ({ jobs: [] })),
    listRuns: vi.fn(async () => ({ job: JOB, runs: [] })),
    pause: vi.fn(async () => ({ ok: true as const, job: JOB })),
    resume: vi.fn(async () => ({ ok: true as const, job: JOB })),
    remove: vi.fn(async () => ({ ok: true as const, id: 'job-1', removed: true })),
    runNow: vi.fn(async () => ({ ok: true as const, job: JOB })),
    ...partial,
  }
}

function props(api: CronApiClient): ScheduleSettingsTabProps {
  return { t, api } as ScheduleSettingsTabProps
}

describe('schedule-view projections', () => {
  it('renders every / at / cron schedules', () => {
    expect(scheduleLabel({ kind: 'every', everySeconds: 300 }, t)).toBe('Every 300s')
    expect(scheduleLabel({ kind: 'at', at: '2026-02-01T00:00:00.000Z' }, t)).toBe(
      `${formatScheduleAt('2026-02-01T00:00:00.000Z')} one-shot`,
    )
    expect(scheduleLabel({ kind: 'cron', expr: '0 3 * * *' }, t)).toBe('cron 0 3 * * *')
  })

  it('marks fired one-shots as complete', () => {
    expect(isOneShotComplete({
      ...JOB,
      schedule: { kind: 'at', at: '2026-02-01T00:00:00.000Z' },
      enabled: false,
      nextRunAt: null,
    })).toBe(true)
    expect(isOneShotComplete(JOB)).toBe(false)
  })

  it('renders agent and script runs', () => {
    expect(runLabel({ kind: 'agent', prompt: 'hi' }, t)).toBe('Agent: hi')
    expect(runLabel({ kind: 'script', command: 'npm test', cwd: '/w' }, t)).toBe('Script: npm test')
  })

  it('clamps long agent prompts in the detail caption', () => {
    const long = 'x'.repeat(200)
    const label = runLabel({ kind: 'agent', prompt: long }, t)
    expect(label.startsWith('Agent: ')).toBe(true)
    expect(label.length).toBeLessThan(long.length)
    expect(label.endsWith('…')).toBe(true)
  })

  it('renders delivery kinds and last-run status', () => {
    expect(deliveryLabel({ kind: 'none' }, t)).toBe('No delivery')
    expect(deliveryLabel({ kind: 'webhook', url: 'https://h' }, t)).toBe('Webhook')
    expect(deliveryLabel({ kind: 'file', path: 'out.jsonl' }, t)).toBe('File')

    expect(lastStatusLabel({ ...JOB, lastStatus: undefined }, t)).toBe('Never run')
    expect(lastStatusLabel({ ...JOB, lastStatus: 'ok' }, t)).toBe('Last run OK')
    expect(lastStatusLabel({ ...JOB, lastStatus: 'error' }, t)).toBe('Last run failed')
    expect(lastStatusLabel({ ...JOB, lastStatus: 'skipped' }, t)).toBe('Last run skipped')
  })

  it('renders run status and falls back to the anonymous name', () => {
    expect(runStatusLabel({ ...RUN, status: 'ok' }, t)).toBe('OK')
    expect(runStatusLabel({ ...RUN, status: 'error' }, t)).toBe('Failed')
    expect(runStatusLabel({ ...RUN, status: 'skipped' }, t)).toBe('Skipped')
    expect(jobDisplayName({ ...JOB, name: undefined }, t)).toBe('(unnamed job)')
  })
})

describe('ScheduleSettingsTab', () => {
  it('shows loading then the task directory', async () => {
    const api = stubApi({
      listJobs: vi.fn(async () => ({ jobs: [JOB] })),
    })
    const view = render(<ScheduleSettingsTab {...props(api)} />)

    expect(screen.getByText(en.loading)).toBeTruthy()
    await waitFor(() => expect(screen.getByText('nightly digest')).toBeTruthy())
    expect(api.listJobs).toHaveBeenCalledOnce()
    expect(view.container.querySelector('[data-job-count]')?.getAttribute('data-job-count')).toBe('1')
  })

  it('session view keeps only agent jobs for that workspace', async () => {
    const mine = {
      ...JOB,
      id: 'job-ws',
      name: 'this workspace',
      run: { kind: 'agent' as const, prompt: 'hi', workspaceId: 'ws_a' },
    }
    const other = {
      ...JOB,
      id: 'job-other',
      name: 'other workspace',
      run: { kind: 'agent' as const, prompt: 'hi', workspaceId: 'ws_b' },
    }
    const script = {
      ...JOB,
      id: 'job-script',
      name: 'script job',
      run: { kind: 'script' as const, command: 'echo hi' },
    }
    const api = stubApi({
      listJobs: vi.fn(async () => ({ jobs: [mine, other, script] })),
    })
    const view = render(
      <ScheduleSettingsTab {...props(api)} filterWorkspaceId="ws_a" />,
    )
    await waitFor(() => expect(screen.getByText('this workspace')).toBeTruthy())
    expect(screen.queryByText('other workspace')).toBeNull()
    expect(screen.queryByText('script job')).toBeNull()
    expect(view.container.querySelector('[data-job-count]')?.getAttribute('data-job-count')).toBe('1')
  })

  it('shows the retry surface on a failed catalog read', async () => {
    const api = stubApi({
      listJobs: vi.fn(async () => { throw new Error('network down') }),
    })
    render(<ScheduleSettingsTab {...props(api)} />)

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    expect(screen.getByText(en.error)).toBeTruthy()
    expect(screen.getByText(en.errorHint)).toBeTruthy()
    expect(screen.getByRole('button', { name: en.retry })).toBeTruthy()
  })

  it('shows the retry surface when the body lacks a jobs array', async () => {
    const api = stubApi({
      listJobs: vi.fn(async () => ({
        ok: true,
        adapter: 'xrk-dsh-compat',
      }) as never),
    })
    render(<ScheduleSettingsTab {...props(api)} />)

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    expect(screen.getByText(en.error)).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('loads run history only when a job is expanded', async () => {
    const api = stubApi({
      listJobs: vi.fn(async () => ({ jobs: [JOB] })),
      listRuns: vi.fn(async () => ({ job: JOB, runs: [{ ...RUN, status: 'error', error: 'boom' }] })),
    })
    const view = render(<ScheduleSettingsTab {...props(api)} />)

    await waitFor(() => expect(screen.getByText('nightly digest')).toBeTruthy())
    expect(api.listRuns).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: /nightly digest/ }))
    await waitFor(() => expect(api.listRuns).toHaveBeenCalledWith('job-1', 50, expect.any(AbortSignal)))
    expect(screen.getByText(en.runsTitle)).toBeTruthy()
    expect(screen.getByText(en.runStatusError)).toBeTruthy()
    expect(screen.getByText('boom')).toBeTruthy()
    expect(view.container.querySelector('[data-status="error"]')).toBeTruthy()
    expect(screen.getByRole('button', { name: en.actionPause })).toBeTruthy()
    expect(screen.getByRole('button', { name: en.actionRun })).toBeTruthy()
    expect(screen.getByRole('button', { name: en.actionRemove })).toBeTruthy()
  })

  it('pauses a job from the expanded actions', async () => {
    const api = stubApi({
      listJobs: vi.fn(async () => ({ jobs: [JOB] })),
      pause: vi.fn(async () => ({ ok: true as const, job: { ...JOB, enabled: false } })),
    })
    render(<ScheduleSettingsTab {...props(api)} />)

    await waitFor(() => expect(screen.getByText('nightly digest')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /nightly digest/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: en.actionPause })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: en.actionPause }))
    await waitFor(() => expect(api.pause).toHaveBeenCalledWith('job-1'))
  })

  it('flips enabled optimistically before pause resolves', async () => {
    let resolvePause: ((value: { ok: true; job: typeof JOB }) => void) | undefined
    const pause = vi.fn(() => new Promise<{ ok: true; job: typeof JOB }>((resolve) => {
      resolvePause = resolve
    }))
    const api = stubApi({
      listJobs: vi.fn(async () => ({ jobs: [JOB] })),
      pause,
    })
    const view = render(<ScheduleSettingsTab {...props(api)} />)

    await waitFor(() => expect(screen.getByText('nightly digest')).toBeTruthy())
    expect(view.container.querySelector('[data-job-id="job-1"]')?.getAttribute('data-enabled')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: /nightly digest/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: en.actionPause })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: en.actionPause }))
    await waitFor(() => {
      expect(view.container.querySelector('[data-job-id="job-1"]')?.getAttribute('data-enabled')).toBe('false')
    })
    expect(pause).toHaveBeenCalledWith('job-1')
    // Run must stay locked while pause is in flight (no race on the same job).
    expect(
      (screen.getByRole('button', { name: en.actionRun }) as HTMLButtonElement).disabled,
    ).toBe(true)
    await act(async () => {
      resolvePause?.({ ok: true, job: { ...JOB, enabled: false } })
    })
    await waitFor(() => expect(screen.getByRole('button', { name: en.actionResume })).toBeTruthy())
  })

  it('keeps run history painted while soft-refreshing after run', async () => {
    let resolveRuns: ((value: { job: typeof JOB; runs: typeof RUN[] }) => void) | undefined
    const listRuns = vi.fn(() => new Promise<{ job: typeof JOB; runs: typeof RUN[] }>((resolve) => {
      resolveRuns = resolve
    }))
    const api = stubApi({
      listJobs: vi.fn(async () => ({ jobs: [JOB] })),
      listRuns,
      runNow: vi.fn(async () => ({ ok: true as const, job: JOB })),
    })
    render(<ScheduleSettingsTab {...props(api)} />)

    await waitFor(() => expect(screen.getByText('nightly digest')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /nightly digest/ }))
    await waitFor(() => expect(listRuns).toHaveBeenCalled())
    await act(async () => {
      resolveRuns?.({ job: JOB, runs: [{ ...RUN }] })
    })
    await waitFor(() => expect(screen.getByText(en.runStatusOk)).toBeTruthy())

    let resolveRuns2: ((value: { job: typeof JOB; runs: typeof RUN[] }) => void) | undefined
    listRuns.mockImplementationOnce(() => new Promise((resolve) => {
      resolveRuns2 = resolve
    }))
    fireEvent.click(screen.getByRole('button', { name: en.actionRun }))
    await waitFor(() => expect(listRuns.mock.calls.length).toBeGreaterThan(1))
    // Soft refresh must not wipe the ledger into「正在读取…」.
    expect(screen.queryByText(en.loading)).toBeNull()
    expect(screen.getByText(en.runStatusOk)).toBeTruthy()
    await act(async () => {
      resolveRuns2?.({ job: JOB, runs: [{ ...RUN }, { ...RUN, id: 'run-2' }] })
    })
  })

  it('deletes through the product modal instead of window.confirm', async () => {
    const confirmSpy = vi.spyOn(globalThis, 'confirm').mockReturnValue(false)
    const api = stubApi({
      listJobs: vi.fn(async () => ({ jobs: [JOB] })),
      remove: vi.fn(async () => ({ ok: true as const, id: 'job-1', removed: true })),
    })
    render(<ScheduleSettingsTab {...props(api)} />)

    await waitFor(() => expect(screen.getByText('nightly digest')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /nightly digest/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: en.actionRemove })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: en.actionRemove }))
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(api.remove).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByText(en.confirmRemoveTitle)).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: en.confirmRemoveCancel }))
    await waitFor(() => expect(screen.queryByText(en.confirmRemoveTitle)).toBeNull())

    fireEvent.click(screen.getByRole('button', { name: en.actionRemove }))
    await waitFor(() => expect(screen.getByText(en.confirmRemoveTitle)).toBeTruthy())
    const deleteButtons = screen.getAllByRole('button', { name: en.actionRemove })
    fireEvent.click(deleteButtons[deleteButtons.length - 1]!)
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith('job-1'))
    confirmSpy.mockRestore()
  })

  it('closes the expanded job when the catalog reloads without it', async () => {
    const listJobs = vi.fn(async () => ({ jobs: [JOB] }))
    const api = stubApi({ listJobs })
    render(<ScheduleSettingsTab {...props(api)} />)

    await waitFor(() => expect(screen.getByText('nightly digest')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /nightly digest/ }))
    await waitFor(() => expect(screen.getByText(en.runsTitle)).toBeTruthy())

    listJobs.mockResolvedValueOnce({ jobs: [] })
    fireEvent.click(screen.getByRole('button', { name: en.refresh }))
    await waitFor(() => expect(screen.queryByText(en.runsTitle)).toBeNull())
  })
})
