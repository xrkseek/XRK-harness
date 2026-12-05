/**
 * Compact PresenceBall on the composer floor (input card top edge, right)
 * while Overview is closed. When Overview opens, exit then unmount so the
 * Overview rail can own the ball — same Face / look cache as 概况.
 *
 * Empty hero and active chats share one seat: always the composer floor
 * (never a title-row / phone-chrome header ball). Wide and narrow are
 * ball-only (no status chip); click bounces.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@xrkseek/client-ui-slots'
import type {} from '@xrkseek/client-ui-conversation/client'
import { PresenceBall, usePresenceEnabled } from './PresenceBall.tsx'
import { useOverviewOpen } from './overview-open.ts'
import {
  PRESENCE_DOCK_ENTER_MS,
  PRESENCE_DOCK_EXIT_MS,
} from './presence-handoff.ts'
import {
  clearComposerFloorPlace,
  syncComposerFloorPlace,
} from './presence-floor-align.ts'
import {
  EMPTY_PRESENCE_SESSION_CUES,
  type PresenceSessionCues,
} from './presence-session-cues.ts'
import { loadSessionStatus, type SessionStatusView } from './preview-load.ts'
import {
  readOverviewLoadCache,
  writeOverviewLoadCache,
} from './overview-load-cache.ts'
import { useCompanionMemberLook } from './use-companion-member-look.ts'
import { resolveCompanionLook } from './presence-look-cache.ts'
import { overviewStatusPollMs } from './overview-status-poll.ts'
import css from './PresenceDock.module.css'

const NOOP_SUBSCRIBE = (_listener: () => void): (() => void) => () => {}

/** @deprecated Composer floor no longer collapses by viewport; kept for tests. */
export const PRESENCE_ICON_ONLY_ENTER = 960
/** @deprecated See {@link PRESENCE_ICON_ONLY_ENTER}. */
export const PRESENCE_ICON_ONLY_EXPAND = 1008
/** @deprecated See {@link PRESENCE_ICON_ONLY_ENTER}. */
export const PRESENCE_HEADER_ICON_ONLY_ENTER = 720
/** @deprecated See {@link PRESENCE_ICON_ONLY_ENTER}. */
export const PRESENCE_HEADER_ICON_ONLY_EXPAND = 780

export { PRESENCE_DOCK_ENTER_MS, PRESENCE_DOCK_EXIT_MS } from './presence-handoff.ts'

/** Injected by ui-plan: session presence cues from the conversation timeline. */
export interface PresenceDockInjected {
  presenceCues: {
    getSnapshot: () => PresenceSessionCues
    subscribe: (listener: () => void) => () => void
  }
  /**
   * @deprecated Header ball no longer opens Overview (bounce only). Kept so
   * older inject faces stay type-compatible.
   */
  openPreview?: () => void
}

export type PresenceDockProps =
  PropsRuntime<'conversation.input.dock'>
  & InjectFace<PresenceDockInjected>
  & PropsLocale<'plan'>

/** idle = visible, no motion; enter/exit = animated; gone = unmounted. */
type DockPhase = 'idle' | 'enter' | 'exit' | 'gone'

/**
 * Composer-floor seat: glanceable emotion ball when Status column is closed.
 * Same mount for empty hero and sessions with history.
 */
export function PresenceDock({
  sessionId,
  presenceCues,
  useSessions,
  t,
}: PresenceDockProps) {
  const presenceEnabled = usePresenceEnabled()
  const overviewOpen = useOverviewOpen()
  const seatRef = useRef<HTMLDivElement | null>(null)
  const dockRef = useRef<HTMLDivElement | null>(null)
  const [phase, setPhase] = useState<DockPhase>(() => (overviewOpen ? 'gone' : 'idle'))
  const phaseRef = useRef(phase)
  phaseRef.current = phase
  const [status, setStatus] = useState<SessionStatusView | null>(() =>
    readOverviewLoadCache(sessionId)?.status ?? null,
  )
  const [statusTick, setStatusTick] = useState(0)
  const animTimer = useRef<number | undefined>(undefined)
  const fleetBusyRef = useRef(false)
  const statusLastLatencyMs = useRef(0)
  const statusLoadInFlight = useRef(false)
  const statusLoadQueued = useRef(false)

  const sideline = useSessions((s) => {
    const line = s.byId[sessionId]?.sideline?.trim()
    return line && line.length > 0 ? line : undefined
  })
  // presence_set publishes 支线 on the session list before the next soft-poll —
  // bump Status so the floor ball emotion flips with the caption, not 5s later.
  useEffect(() => {
    if (!sideline) return
    setStatusTick((n) => n + 1)
  }, [sideline, sessionId])
  const parentRunning = useSessions((s) => s.byId[sessionId]?.running ?? false)
  const childRunning = useSessions((s) => {
    const catalog = s.subagentsByParent[sessionId]
    if (catalog?.entries.some(
      (entry) => entry.kind === 'child' && entry.activity === 'running',
    )) return true
    return Object.values(s.byId).some(
      (row) => row?.origin === 'subagent' && row.parentId === sessionId && row.running,
    )
  })
  const jobsBusy = useSessions((s) => {
    const jobs = s.jobsBySession[sessionId] ?? []
    return jobs.some((job) => job.status === 'running' || job.status === 'stopping')
  })
  const fleetBusy = parentRunning
    || childRunning
    || jobsBusy
    || (status?.delivery.turnActive ?? false)
    || ((status?.delivery.queued ?? 0) > 0)
    || ((status?.delivery.steering ?? 0) > 0)
    || (status?.compaction.phase === 'busy')
    || (status?.subagents.graph.nodes.some((n) => n.activity === 'running') ?? false)
    || (status?.parentDelivery?.turnActive ?? false)
    || ((status?.parentDelivery?.runningSubs ?? 0) > 0)
  fleetBusyRef.current = fleetBusy

  const presenceCue = useSyncExternalStore(
    presenceCues?.subscribe ?? NOOP_SUBSCRIBE,
    () => presenceCues?.getSnapshot() ?? EMPTY_PRESENCE_SESSION_CUES,
    () => EMPTY_PRESENCE_SESSION_CUES,
  )

  const { paintedLook, memberLook } = useCompanionMemberLook(
    sessionId,
    status?.companionBall,
    status?.delegate,
  )

  useEffect(() => {
    if (animTimer.current !== undefined) {
      window.clearTimeout(animTimer.current)
      animTimer.current = undefined
    }
    const current = phaseRef.current
    if (overviewOpen) {
      if (current !== 'gone') {
        setPhase('exit')
        animTimer.current = window.setTimeout(() => {
          animTimer.current = undefined
          setPhase('gone')
        }, PRESENCE_DOCK_EXIT_MS)
      }
    } else if (current === 'gone') {
      setPhase('enter')
      animTimer.current = window.setTimeout(() => {
        animTimer.current = undefined
        setPhase('idle')
      }, PRESENCE_DOCK_ENTER_MS)
    } else if (current === 'exit') {
      setPhase('idle')
    }
    return () => {
      if (animTimer.current !== undefined) {
        window.clearTimeout(animTimer.current)
        animTimer.current = undefined
      }
    }
  }, [overviewOpen])

  const visible = presenceEnabled && phase !== 'gone'
  const floorActive = visible

  // Pin every EmotionBall shape's sole to the input card top edge. Offscreen
  // worker canvases are unreadable — fall back to rings.js empty fractions via
  // data-presence-shape; ResizeObserver covers size / card width changes.
  useLayoutEffect(() => {
    if (!floorActive || phase === 'gone') {
      const dock = dockRef.current
      if (dock !== null) clearComposerFloorPlace(dock)
      return
    }
    const seat = seatRef.current
    const dock = dockRef.current
    if (seat === null || dock === null) return

    let raf = 0
    let frames = 0
    // Shape-table sole is stable; a few frames cover late stage mount only.
    const settleFrames = 4
    const place = (): void => {
      syncComposerFloorPlace(dock, seat)
      if (frames >= settleFrames) return
      frames += 1
      raf = window.requestAnimationFrame(place)
    }
    const bump = (): void => {
      window.cancelAnimationFrame(raf)
      frames = 0
      place()
    }
    place()

    const ro = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(bump)
    if (ro !== null) {
      ro.observe(seat)
      const card = seat.closest('[data-composer-seat]')?.querySelector('[data-composer-card]')
      if (card instanceof HTMLElement) ro.observe(card)
      const stageHost = dock.querySelector('[data-overview-presence]')
      if (stageHost instanceof HTMLElement) ro.observe(stageHost)
    }

    const mo = typeof MutationObserver === 'undefined'
      ? null
      : new MutationObserver(bump)
    // Do not watch `style` — EmotionBall bounce/spin rewrite canvas/SVG style
    // every frame; re-pinning mid-bounce was the 悬空 bug (live sole ≠ rest).
    mo?.observe(dock, {
      attributes: true,
      attributeFilter: ['data-presence-shape', 'data-ready'],
      subtree: true,
    })

    window.addEventListener('resize', bump)

    return () => {
      window.cancelAnimationFrame(raf)
      ro?.disconnect()
      mo?.disconnect()
      window.removeEventListener('resize', bump)
      clearComposerFloorPlace(dock)
    }
  }, [floorActive, phase, sessionId, paintedLook?.shape, paintedLook?.size])

  // Session switch: adopt remembered Status (numbers). Look paints via
  // resolveCompanionLook even when Overview cache was evicted.
  useEffect(() => {
    setStatus(readOverviewLoadCache(sessionId)?.status ?? null)
    setStatusTick((n) => n + 1)
  }, [sessionId])

  useEffect(() => {
    if (!visible || phase === 'exit') return
    setStatusTick((n) => n + 1)
  }, [visible, phase, parentRunning, childRunning, jobsBusy, sessionId])

  useEffect(() => {
    if (!visible || phase === 'exit') return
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
  }, [visible, phase, sessionId])

  useEffect(() => {
    if (!visible) return
    let alive = true
    if (statusLoadInFlight.current) {
      statusLoadQueued.current = true
      return () => { alive = false }
    }
    statusLoadInFlight.current = true
    const started = performance.now()
    const bumpIfQueued = (): void => {
      // Always bump when a later session/visibility change queued a reload —
      // the in-flight effect's `alive` may already be false after session switch.
      if (!statusLoadQueued.current) return
      statusLoadQueued.current = false
      setStatusTick((n) => n + 1)
    }
    const finish = (next: SessionStatusView | null): void => {
      statusLastLatencyMs.current = performance.now() - started
      statusLoadInFlight.current = false
      if (alive && next !== null) {
        // Face briefly omitting companionBall must not drop a remembered look
        // from Overview Status seed (look cache still paints the ball).
        const retained = next.companionBall
          ?? resolveCompanionLook(sessionId, null)
        const painted = retained && !next.companionBall
          ? { ...next, companionBall: retained }
          : next
        setStatus(painted)
        const prior = readOverviewLoadCache(sessionId)
        writeOverviewLoadCache(sessionId, {
          plan: prior?.plan ?? null,
          office: prior?.office ?? null,
          status: painted,
        })
      }
      // null / error: keep prior status + look cache (no PENDING flash).
      bumpIfQueued()
    }
    void loadSessionStatus(sessionId).then(
      (next) => { finish(next) },
      () => {
        statusLastLatencyMs.current = performance.now() - started
        statusLoadInFlight.current = false
        bumpIfQueued()
      },
    )
    return () => { alive = false }
  }, [visible, sessionId, statusTick])

  if (!presenceEnabled) return null

  return (
    <div
      ref={seatRef}
      className={css.seat}
      data-presence-dock=""
      data-composer-floor=""
      data-pending={!paintedLook ? '' : undefined}
      data-phase={phase === 'idle' ? undefined : phase}
      aria-label={phase === 'gone' ? undefined : t('preview.status.presence')}
      aria-hidden={phase === 'exit' || phase === 'gone' || undefined}
    >
      {phase === 'gone'
        ? null
        : (
          <div ref={dockRef} className={css.dock}>
            <PresenceBall
              sessionId={sessionId}
              {...(status?.presence ? { presence: status.presence } : {})}
              memberLook={memberLook}
              turnActive={
                (status?.delivery.turnActive ?? false)
                || parentRunning
                || (status?.subagents.graph.nodes.some(
                  (n) => n.id === sessionId && n.activity === 'running',
                ) ?? false)
              }
              runningJobs={status?.jobs.filter((j) => j.status === 'running').length ?? 0}
              runningSubs={Math.max(
                status?.subagents.live.filter((s) => s.activity === 'running').length ?? 0,
                childRunning ? 1 : 0,
              )}
              fleetHealth={status?.fleet.health ?? 'ok'}
              queued={status?.delivery.queued ?? 0}
              steering={status?.delivery.steering ?? 0}
              compactionBusy={status?.compaction.phase === 'busy'}
              {...(presenceCue.toolError ? { toolError: presenceCue.toolError } : {})}
              activityAt={Math.max(
                presenceCue.activityAt,
                status?.presence?.updatedAt ?? 0,
              )}
              compact
              density="composer"
              {...(sideline ? { captionHint: sideline } : {})}
              t={t as (key: string, params?: Record<string, string>) => string}
              loadingLabel={t('preview.status.presenceLoading')}
              errorLabel={t('preview.status.presenceError')}
              clickHint={t('preview.status.presenceClick')}
            />
          </div>
        )}
    </div>
  )
}
