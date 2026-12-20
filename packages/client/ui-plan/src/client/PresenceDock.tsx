/**
 * Compact PresenceBall docked to a chrome seam while Overview is closed:
 * composer card top (default) or conversation header bottom when that chrome
 * is visible. Blank hero has no top bar — single composer rail only. Drag stays
 * free; release snaps onto the nearer real seam. Rail prefs are per-session.
 * Overview open → unmount immediately; remount only after the shell slide settles.
 *
 * Empty hero and chats with history share one seat mount (`input.dock`); the
 * chosen rail only changes placement. Ball-only (no status chip); tap bounces.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@xrkseek/client-ui-slots'
import type {} from '@xrkseek/client-ui-conversation/client'
import { PresenceBall, usePresenceEnabled } from './PresenceBall.tsx'
import { useOverviewOpen } from './overview-open.ts'
import { waitForPresenceShellSettle } from './presence-handoff.ts'
import {
  applyComposerFloorPlace,
  clearComposerFloorPlace,
  computeComposerFloorPlace,
  queryFloorStage,
  resolveComposerCard,
} from './presence-floor-align.ts'
import {
  applyRailFixedPlace,
  applyRailFreeDragPlace,
  clearRailFixedPlace,
  computeRailFixedPlace,
  measurePresenceRailGeom,
  pickPresenceRail,
  presenceRailHot,
  PRESENCE_RAIL_DRAG_THRESHOLD_PX,
  readPresenceRailPrefs,
  resolveConversationHeader,
  resolvePresenceRail,
  splitGuideAroundOrb,
  writePresenceRailPrefs,
  xRatioOnRail,
  type PresenceRailGeom,
  type PresenceRailId,
  type PresenceRailPrefs,
} from './presence-rail.ts'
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
import { hasRunningDirectSubagent } from '@xrkseek/client-runtime/client'
import css from './PresenceDock.module.css'

const NOOP_SUBSCRIBE = (_listener: () => void): (() => void) => () => {}

export { PRESENCE_DOCK_ENTER_MS, PRESENCE_DOCK_EXIT_MS } from './presence-handoff.ts'

/** Injected by ui-plan: session presence cues from the conversation timeline. */
export interface PresenceDockInjected {
  presenceCues: {
    getSnapshot: () => PresenceSessionCues
    subscribe: (listener: () => void) => () => void
  }
}

export type PresenceDockProps =
  PropsRuntime<'conversation.input.dock'>
  & InjectFace<PresenceDockInjected>
  & PropsLocale<'plan'>

/** idle = visible; enter = reserved (unused — remount is instant); gone = unmounted. */
type DockPhase = 'idle' | 'enter' | 'gone'

/**
 * Dual-rail seat: glanceable emotion ball when Status column is closed.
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
  const [railPrefs, setRailPrefs] = useState<PresenceRailPrefs>(() =>
    readPresenceRailPrefs(sessionId),
  )
  const [dragging, setDragging] = useState(false)
  /** Hold true while release snap animates so layout effect does not yank left/top. */
  const [settling, setSettling] = useState(false)
  const [hotRail, setHotRail] = useState<PresenceRailId | null>(null)
  const [dragGeom, setDragGeom] = useState<PresenceRailGeom | null>(null)
  const [dragOrb, setDragOrb] = useState<{
    left: number
    top: number
    right: number
    bottom: number
  } | null>(null)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    lastX: number
    lastY: number
    moved: boolean
    offsetX: number
    offsetY: number
    /** Hit target (orb button). Dock itself is pointer-events:none. */
    captureEl: Element | null
  } | null>(null)
  /** Window gesture binders — dock cannot rely on bubble once the finger leaves the orb. */
  const gestureUnbindRef = useRef<(() => void) | null>(null)
  const settleTimer = useRef<number | undefined>(undefined)
  const suppressClickRef = useRef(false)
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
  const childRunning = useSessions((s) => hasRunningDirectSubagent(s, sessionId))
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

  // Open → gone in layout, before paint. useEffect left one frame of the
  // header-rail ball on screen (owner screenshot flash).
  useLayoutEffect(() => {
    if (!overviewOpen) return
    if (phaseRef.current !== 'gone') setPhase('gone')
  }, [overviewOpen])

  useEffect(() => {
    if (animTimer.current !== undefined) {
      window.clearTimeout(animTimer.current)
      animTimer.current = undefined
    }
    if (overviewOpen) return
    if (phaseRef.current !== 'gone') return
    // Remount only after the grid slide finishes — mid-slide measure pins the
    // header-rail ball into the top-right clip.
    const cancelShell = waitForPresenceShellSettle(() => {
      if (phaseRef.current === 'gone') setPhase('idle')
    })
    return () => {
      cancelShell()
      if (animTimer.current !== undefined) {
        window.clearTimeout(animTimer.current)
        animTimer.current = undefined
      }
      if (settleTimer.current !== undefined) {
        window.clearTimeout(settleTimer.current)
        settleTimer.current = undefined
      }
    }
  }, [overviewOpen])

  const visible = presenceEnabled && phase !== 'gone'
  const floorActive = visible

  // Pin every EmotionBall shape's sole to the chosen chrome seam (composer card
  // top, or header bottom when that chrome is painted). Drag owns placement.
  useLayoutEffect(() => {
    if (!floorActive || phase === 'gone') {
      const dock = dockRef.current
      if (dock !== null) {
        clearComposerFloorPlace(dock)
        clearRailFixedPlace(dock)
      }
      return
    }
    if (dragging || settling) return

    const seat = seatRef.current
    const dock = dockRef.current
    if (seat === null || dock === null) return

    let raf = 0
    let frames = 0
    const settleFrames = 4
    const shellAnimating = (): boolean => {
      const frame = document.querySelector('[data-xrk-frame], [data-dsh-frame]')
      return frame?.hasAttribute('data-animating') === true
    }
    const place = (): void => {
      // Mid-slide centre width is a lie — remeasure shoves header-fixed balls
      // into the top-right clip (owner screenshot). Wait for settle.
      if (shellAnimating()) return
      const stage = queryFloorStage(dock)
      const card = resolveComposerCard(seat)
      if (stage === null || card === null) return
      const stageH = stage.getBoundingClientRect().height
      if (!(stageH > 0)) return

      if (railPrefs.rail === 'header') {
        const geom = measurePresenceRailGeom(
          resolveConversationHeader(seat),
          card,
        )
        // Blank hero / hidden header: demote prefs and sit on the composer card.
        if (geom === null || geom.header === null) {
          const demoted: PresenceRailPrefs = {
            rail: 'composer',
            xRatio: railPrefs.xRatio,
          }
          writePresenceRailPrefs(sessionId, demoted)
          setRailPrefs(demoted)
          clearRailFixedPlace(dock)
          applyComposerFloorPlace(
            dock,
            computeComposerFloorPlace(dock, stage, card, seat, demoted.xRatio),
          )
          return
        }
        clearComposerFloorPlace(dock)
        applyRailFixedPlace(
          dock,
          computeRailFixedPlace(dock, stage, 'header', geom, railPrefs.xRatio),
        )
        return
      }

      clearRailFixedPlace(dock)
      applyComposerFloorPlace(
        dock,
        computeComposerFloorPlace(dock, stage, card, seat, railPrefs.xRatio),
      )
    }
    const bump = (): void => {
      window.cancelAnimationFrame(raf)
      frames = 0
      place()
      if (frames >= settleFrames) return
      const tick = (): void => {
        frames += 1
        place()
        if (frames < settleFrames) raf = window.requestAnimationFrame(tick)
      }
      raf = window.requestAnimationFrame(tick)
    }
    bump()

    const ro = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(bump)
    if (ro !== null) {
      ro.observe(seat)
      const card = resolveComposerCard(seat)
      if (card !== null) ro.observe(card)
      const header = resolveConversationHeader(seat)
      if (header !== null) ro.observe(header)
      const stageHost = dock.querySelector('[data-overview-presence]')
      if (stageHost instanceof HTMLElement) ro.observe(stageHost)
    }

    const mo = typeof MutationObserver === 'undefined'
      ? null
      : new MutationObserver(bump)
    mo?.observe(dock, {
      attributes: true,
      attributeFilter: ['data-presence-shape', 'data-ready'],
      subtree: true,
    })

    window.addEventListener('resize', bump)
    window.visualViewport?.addEventListener('resize', bump)
    window.visualViewport?.addEventListener('scroll', bump)

    return () => {
      window.cancelAnimationFrame(raf)
      ro?.disconnect()
      mo?.disconnect()
      window.removeEventListener('resize', bump)
      window.visualViewport?.removeEventListener('resize', bump)
      window.visualViewport?.removeEventListener('scroll', bump)
      clearComposerFloorPlace(dock)
      clearRailFixedPlace(dock)
    }
  }, [
    floorActive,
    phase,
    sessionId,
    paintedLook?.shape,
    paintedLook?.size,
    railPrefs.rail,
    railPrefs.xRatio,
    dragging,
    settling,
  ])

  // Session switch: adopt remembered Status + this session's rail prefs only.
  useEffect(() => {
    setStatus(readOverviewLoadCache(sessionId)?.status ?? null)
    setStatusTick((n) => n + 1)
    setRailPrefs(readPresenceRailPrefs(sessionId))
    setDragging(false)
    setSettling(false)
    setHotRail(null)
    setDragGeom(null)
    setDragOrb(null)
    gestureUnbindRef.current?.()
    gestureUnbindRef.current = null
    dragRef.current = null
    if (settleTimer.current !== undefined) {
      window.clearTimeout(settleTimer.current)
      settleTimer.current = undefined
    }
  }, [sessionId])

  useEffect(() => () => {
    gestureUnbindRef.current?.()
    gestureUnbindRef.current = null
    dragRef.current = null
  }, [])

  useEffect(() => {
    if (!visible) return
    setStatusTick((n) => n + 1)
  }, [visible, phase, parentRunning, childRunning, jobsBusy, sessionId])

  useEffect(() => {
    if (!visible) return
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

  const measureGeom = (): PresenceRailGeom | null => {
    const seat = seatRef.current
    if (seat === null) return null
    return measurePresenceRailGeom(
      resolveConversationHeader(seat),
      resolveComposerCard(seat),
    )
  }

  const placeDragAt = (clientX: number, clientY: number, geom: PresenceRailGeom): void => {
    const dock = dockRef.current
    const drag = dragRef.current
    if (dock === null || drag === null) return
    const stage = queryFloorStage(dock)
    if (stage === null) return
    // Guides only — ball stays free under the finger until release.
    setHotRail(presenceRailHot(clientY, geom))
    applyRailFreeDragPlace(
      dock,
      stage,
      clientX,
      clientY,
      drag.offsetX,
      drag.offsetY,
    )
    const orbRect = dock.getBoundingClientRect()
    setDragOrb({
      left: orbRect.left,
      top: orbRect.top,
      right: orbRect.right,
      bottom: orbRect.bottom,
    })
  }

  const clearGestureListeners = (): void => {
    gestureUnbindRef.current?.()
    gestureUnbindRef.current = null
  }

  const finishDockDrag = (pointerId: number, clientX: number, clientY: number): void => {
    const drag = dragRef.current
    if (drag === null || drag.pointerId !== pointerId) return
    dragRef.current = null
    clearGestureListeners()
    if (drag.captureEl !== null) {
      try {
        drag.captureEl.releasePointerCapture(pointerId)
      } catch {
        /* already released or never captured */
      }
    }
    if (drag.moved) {
      // Swallow the synthetic click that follows pointerup — but expire so a
      // missing click (capture drop / some WebViews) cannot permanently eat
      // the next real tap (bounce / open).
      suppressClickRef.current = true
      window.setTimeout(() => {
        suppressClickRef.current = false
      }, 0)
      const geom = measureGeom()
      if (geom !== null) {
        const rail = resolvePresenceRail(pickPresenceRail(clientY, geom), geom)
        const next: PresenceRailPrefs = {
          rail,
          xRatio: xRatioOnRail(clientX, rail, geom),
        }
        writePresenceRailPrefs(sessionId, next)
        setRailPrefs(next)
        const dock = dockRef.current
        const stage = dock !== null ? queryFloorStage(dock) : null
        if (dock !== null && stage !== null) {
          const preferReduced = typeof window.matchMedia === 'function'
            && window.matchMedia('(prefers-reduced-motion: reduce)').matches
          setSettling(true)
          if (!preferReduced) {
            dock.style.transition = [
              'left 240ms cubic-bezier(0.22, 1, 0.36, 1)',
              'top 240ms cubic-bezier(0.22, 1, 0.36, 1)',
              'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)',
              'filter 200ms ease',
            ].join(', ')
          }
          applyRailFixedPlace(
            dock,
            computeRailFixedPlace(dock, stage, rail, geom, next.xRatio),
          )
          if (settleTimer.current !== undefined) window.clearTimeout(settleTimer.current)
          settleTimer.current = window.setTimeout(() => {
            settleTimer.current = undefined
            if (dockRef.current === dock) dock.style.transition = ''
            setSettling(false)
          }, preferReduced ? 0 : 260)
        }
      }
    }
    setDragging(false)
    setHotRail(null)
    setDragGeom(null)
    setDragOrb(null)
  }

  const advanceDockDrag = (pointerId: number, clientX: number, clientY: number): void => {
    const drag = dragRef.current
    if (drag === null || drag.pointerId !== pointerId) return
    drag.lastX = clientX
    drag.lastY = clientY
    const dx = clientX - drag.startX
    const dy = clientY - drag.startY
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < PRESENCE_RAIL_DRAG_THRESHOLD_PX) return
      const dock = dockRef.current
      if (dock === null) return
      const rect = dock.getBoundingClientRect()
      drag.moved = true
      drag.offsetX = clientX - rect.left
      drag.offsetY = clientY - rect.top
      dock.style.transition = 'none'
      setDragOrb({
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
      })
      setDragging(true)
    }
    const geom = measureGeom()
    if (geom === null) return
    setDragGeom(geom)
    placeDragAt(clientX, clientY, geom)
  }

  const onDockPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    if (phase === 'gone') return
    if (settleTimer.current !== undefined) {
      window.clearTimeout(settleTimer.current)
      settleTimer.current = undefined
      setSettling(false)
    }
    // Only the orb button is hittable (dock is pointer-events:none). Capture and
    // window listeners must bind to that target — capturing the dock fails, and
    // without a window end-path a lagged ball leaves the finger with no pointerup.
    const captureEl = event.target instanceof Element ? event.target : null
    clearGestureListeners()
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      moved: false,
      offsetX: 0,
      offsetY: 0,
      captureEl,
    }
    if (captureEl !== null) {
      try {
        captureEl.setPointerCapture(event.pointerId)
      } catch {
        /* window listeners below still end the gesture */
      }
    }
    const pointerId = event.pointerId
    const onWinMove = (native: PointerEvent): void => {
      if (native.pointerId !== pointerId) return
      advanceDockDrag(native.pointerId, native.clientX, native.clientY)
    }
    const onWinEnd = (native: PointerEvent): void => {
      if (native.pointerId !== pointerId) return
      finishDockDrag(native.pointerId, native.clientX, native.clientY)
    }
    const onWinBlur = (): void => {
      const drag = dragRef.current
      if (drag === null || drag.pointerId !== pointerId) return
      finishDockDrag(pointerId, drag.lastX, drag.lastY)
    }
    const onLostCapture = (native: PointerEvent): void => {
      if (native.pointerId !== pointerId) return
      const drag = dragRef.current
      if (drag === null) return
      finishDockDrag(pointerId, drag.lastX, drag.lastY)
    }
    window.addEventListener('pointermove', onWinMove)
    window.addEventListener('pointerup', onWinEnd)
    window.addEventListener('pointercancel', onWinEnd)
    window.addEventListener('blur', onWinBlur)
    captureEl?.addEventListener('lostpointercapture', onLostCapture)
    gestureUnbindRef.current = () => {
      window.removeEventListener('pointermove', onWinMove)
      window.removeEventListener('pointerup', onWinEnd)
      window.removeEventListener('pointercancel', onWinEnd)
      window.removeEventListener('blur', onWinBlur)
      captureEl?.removeEventListener('lostpointercapture', onLostCapture)
    }
  }

  const onDockClickCapture = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (!suppressClickRef.current) return
    suppressClickRef.current = false
    event.preventDefault()
    event.stopPropagation()
  }

  if (!presenceEnabled) return null

  // Prefs may still say header after returning to a blank hero — label the
  // seam that is actually available so a11y matches what drag can snap to.
  const activeRail = dragGeom !== null
    ? resolvePresenceRail(railPrefs.rail, dragGeom)
    : railPrefs.rail
  const railLabel = activeRail === 'header'
    ? t('preview.status.presenceRailHeader')
    : t('preview.status.presenceRailComposer')
  const seatLabel = phase === 'gone'
    ? undefined
    : `${t('preview.status.presence')} · ${railLabel}`

  const orbGap = dragOrb ?? { left: 0, top: -9999, right: 0, bottom: -9999 }
  // Only paint seams that exist. Blank hero must not draw a phantom top line.
  const headerGuideParts = dragging && dragGeom !== null && dragGeom.header !== null
    ? splitGuideAroundOrb(
      dragGeom.header.lineY,
      dragGeom.header.left,
      dragGeom.header.width,
      orbGap,
    )
    : []
  const composerGuideParts = dragging && dragGeom !== null
    ? splitGuideAroundOrb(
      dragGeom.composer.lineY,
      dragGeom.composer.left,
      dragGeom.composer.width,
      orbGap,
    )
    : []

  return (
    <div
      ref={seatRef}
      className={css.seat}
      data-presence-dock=""
      data-composer-floor=""
      data-rail={activeRail}
      data-dragging={dragging ? '' : undefined}
      data-pending={!paintedLook ? '' : undefined}
      data-phase={phase === 'idle' ? undefined : phase}
      aria-label={seatLabel}
      aria-hidden={phase === 'gone' || undefined}
    >
      {/* Guides under the orb in the seat context; segments skip the ball box
          so transparent EmotionBall pixels cannot reveal the dashed seam. */}
      {dragging && dragGeom !== null
        ? (
          <div className={css.guides} aria-hidden>
            {headerGuideParts.map((part, index) => (
              <div
                key={`header-${index}`}
                className={css.guideLine}
                data-rail="header"
                data-hot={hotRail === 'header' ? '' : undefined}
                style={{ top: part.top, left: part.left, width: part.width }}
              />
            ))}
            {composerGuideParts.map((part, index) => (
              <div
                key={`composer-${index}`}
                className={css.guideLine}
                data-rail="composer"
                data-hot={hotRail === 'composer' ? '' : undefined}
                style={{ top: part.top, left: part.left, width: part.width }}
              />
            ))}
          </div>
        )
        : null}
      {phase === 'gone'
        ? null
        : (
          <div
            ref={dockRef}
            className={css.dock}
            data-dragging={dragging ? '' : undefined}
            data-rail={activeRail}
            onPointerDown={onDockPointerDown}
            onClickCapture={onDockClickCapture}
          >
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
              bubbleSide={activeRail === 'header' ? 'below' : 'above'}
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
