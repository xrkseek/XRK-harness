/**
 * Three-column shell frame, registered into the built-in 'root' slot (the web
 * shell renders only 'root'). Owns the grid tracks (sidebar | center |
 * details), the drag handles (pointer capture + rAF throttle), the concession
 * chain (columns.ts), and the child-slot render decisions: the sidebar slot
 * renders HERE with live parameters from the concession solve, and the
 * session-aware occupants render in fixed column positions; strict entries
 * gate themselves on current-session availability while session-maybe
 * entries retain identity. Pure component: everything arrives
 * through the three framework shares — zero cordis or framework imports,
 * zero self-made hooks.
 *
 * Phone chrome (< PHONE_MAX) keys off the window width, not the AppFrame box:
 * a desktop workbench that squeezes `#root` must not flip mobile UI. Phone
 * keeps the same React tree but zeros sidebar/details tracks so the
 * conversation is full-bleed; the sidebar becomes a drawer overlay (always
 * wide) and details a full-screen sheet. Narrow tablet windows
 * (PHONE_MAX..SIDEBAR_AUTO_COLLAPSE) keep the compact rail. Column solve
 * still uses the live frame width so workbench push correctly shrinks center.
 *
 * Overview open + width are per-Session (localStorage); unrelated Sessions
 * do not share a forced-open column or each other's drag width. Parent↔child
 * hops keep the column open.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore } from '@xrkseek/client-ui-slots'
import {
  IconGaugeOutlineRegular,
  ShortcutsPanel,
  isEditableTarget,
  type ShortcutEntry,
} from '@xrkseek/client-ui-primitives'
import {
  computeColumns, latchWidthBreakpoint, phoneDrawerWidth, resolveShellTracks,
  DETAILS_DEFAULT, PHONE_EXPAND, PHONE_MAX, SIDEBAR_AUTO_COLLAPSE, SIDEBAR_AUTO_EXPAND,
  SIDEBAR_COLLAPSED, SIDEBAR_DEFAULT,
} from './columns.ts'
import {
  rememberDetailsOpen,
  selectDetailsOpenMemory,
} from './details-open-memory.ts'
import { LAYOUT_INSET_ATTR, resolveWorkbenchBottomForPublish } from './layout-insets.ts'
import { bindVisualViewportKeyboard } from './visual-viewport-keyboard.ts'
import {
  SHELL_SHORTCUT_DEFS,
  comboFromEvent,
  conflictsFor,
  effectiveCombo,
  formatCombo,
  isCustomized,
  loadShortcutOverrides,
  matchShortcutEvent,
  resetShortcutOverride,
  saveShortcutOverrides,
  setShortcutOverride,
  type ShellShortcutId,
  type ShellShortcutOverrides,
} from './shell-shortcuts.ts'
import {
  nextSubagentCycleTarget,
  type SubagentCycleTarget,
} from './subagent-cycle.ts'
import type { createLayoutStore } from './stores.ts'
import { DesktopChrome, hasDesktopChrome } from './DesktopChrome.tsx'
import {
  applyDesktopChromeDomAliases,
  clearDesktopChromeDomAliases,
  mirrorWorkbenchPushToDshAliases,
} from './dsh-style-aliases.ts'
import css from './AppFrame.module.css'

/** Presence-only HTML `inert` (React 18 warns on boolean `inert={true}`). */
function htmlInert(active: boolean): { inert?: '' } {
  return active ? { inert: '' } : {}
}

/** Injected by ui-layout: publish shell insets for floating workbench plugins. */
export interface AppFrameInjected {
  /** Push solved insets to `ctx.layout.insets` + the CSS contract. */
  publishLayoutInsets(insets: {
    readonly details: number
    readonly detailsOpen: boolean
    readonly sidebar: number
    readonly phone: boolean
    readonly bottom?: number
  }): void
  /** Clear published insets on unmount. */
  clearLayoutInsets(): void
  /** Select a listed / retained session (team-root hops). */
  openSession(id: string): void
  /** Open a healthy catalog child via its parent address. */
  openSubagent(address: {
    readonly parentSessionId: string
    readonly childSessionId: string
    readonly mode: 'one-shot' | 'continuable'
  }): void
}

/** Full composed props: runtime share + child-slot render share + store share + locale. */
export type AppFrameProps =
  & PropsRuntime<'root'>
  & PropsRenderSlots<'sidebar' | 'conversation' | 'details' | 'shell.overlay'>
  & PropsStore<ReturnType<typeof createLayoutStore>>
  & PropsLocale<'layout'>
  & InjectFace<AppFrameInjected>

/** Center column grid item (session-body building block). */
function CenterColumn(props: { children?: ReactNode; inert?: boolean }) {
  return (
    <div
      className={css.centerCol}
      data-pane="conversation"
      // gui-customization / older skins also select data-panel-conversation.
      data-panel-conversation=""
      role="main"
      {...htmlInert(props.inert === true)}
    >
      {props.children}
    </div>
  )
}

/**
 * Details column grid item; width 0 keeps the subtree mounted (never unmount on
 * close). A closed column is visually clipped, but its controls remain in the
 * tab order and hit-testable outside the viewport — a focus trap for keyboard
 * users — so the collapsed subtree is `inert` (same contract the phone drawer
 * uses on the conversation column).
 */
function DetailsColumn(props: {
  children?: ReactNode
  inert?: boolean
  /** Open = not collapsed; dual-stamps DSH right-panel anchors for glass CSS. */
  open?: boolean
}) {
  return (
    <div
      className={css.detailsCol}
      role="complementary"
      // Community wallpaper / glass CSS still targets DSH right-panel anchors.
      data-sidebar-right-panel=""
      data-sidebar-right-open={props.open || undefined}
      data-rightbar-col=""
      {...htmlInert(props.inert === true)}
    >
      {props.children}
    </div>
  )
}

/**
 * One drag handle: pointer capture, rAF-throttled dx reports against the drag-start origin.
 * `side` keys the hover-reveal CSS to the owning column.
 *
 * Must clear `dragging` on lostpointercapture / cancel — gating end only on
 * `hasPointerCapture` left the frame stuck with `data-dragging` (transitions
 * disabled) when the OS dropped capture without a pointerup.
 */
function DragHandle(props: { side: 'sidebar' | 'details'; left: number; onStart: () => void; onDrag: (dx: number) => void; onEnd: () => void }) {
  const [dragging, setDragging] = useState(false)
  const draggingRef = useRef(false)
  const origin = useRef(0)
  const latest = useRef(0)
  const frame = useRef<number | null>(null)
  const callbacks = useRef({ onStart: props.onStart, onDrag: props.onDrag, onEnd: props.onEnd })
  callbacks.current = { onStart: props.onStart, onDrag: props.onDrag, onEnd: props.onEnd }

  const finish = useCallback((commit: boolean): void => {
    if (!draggingRef.current) return
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current)
      frame.current = null
    }
    if (commit) callbacks.current.onDrag(latest.current - origin.current)
    draggingRef.current = false
    setDragging(false)
    callbacks.current.onEnd()
  }, [])

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      /* synthetic / already-released pointers — still track until up/cancel */
    }
    origin.current = e.clientX
    latest.current = e.clientX
    callbacks.current.onStart()
    draggingRef.current = true
    setDragging(true)
  }, [])
  const onPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return
    latest.current = e.clientX
    frame.current ??= requestAnimationFrame(() => {
      frame.current = null
      if (!draggingRef.current) return
      callbacks.current.onDrag(latest.current - origin.current)
    })
  }, [])
  const onPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return
    latest.current = e.clientX
    finish(true)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
  }, [finish])
  // Capture can drop without pointerup (leave the window). Defer so a
  // same-tick pointerup can still commit — jsdom / some browsers fire
  // lostpointercapture before pointerup.
  const onPointerCancel = useCallback((): void => {
    queueMicrotask(() => { finish(false) })
  }, [finish])

  return (
    <div
      className={css.handle}
      style={{ left: props.left }}
      data-side={props.side}
      data-dragging={dragging || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onPointerCancel}
    />
  )
}

/** The three-column frame (see module doc). */
export function AppFrame({
  useStore,
  useSessions,
  actions,
  renderSlot,
  t,
  publishLayoutInsets,
  clearLayoutInsets,
  openSession,
  openSubagent,
}: AppFrameProps) {
  const panels = useStore(s => s)
  const currentSession = useSessions(s => s.current)
  const cycleState = useSessions((s) => ({
    byId: s.byId,
    subagentsByParent: s.subagentsByParent,
    current: s.current,
  }))
  const detailsSession = useSessions((s) => {
    const current = s.current
    return current !== undefined && s.byId[current]?.blank === false ? current : undefined
  })
  const detailsParentId = useSessions((s) => {
    const id = s.current
    if (id === undefined) return undefined
    return s.byId[id]?.parentId
  })
  const frameRef = useRef<HTMLDivElement | null>(null)
  const detailsSessionRef = useRef<string | undefined>(undefined)
  const detailsParentRef = useRef<string | undefined>(undefined)
  /** Last labeled sidebar width — used to freeze content during track easing. */
  const sidebarOpenWidthRef = useRef(SIDEBAR_DEFAULT)
  const panelsDetailsRef = useRef(panels.details)
  panelsDetailsRef.current = panels.details
  /** Live AppFrame box width — may shrink when a workbench pushes `#root`. */
  const [frameWidth, setFrameWidth] = useState(() => window.innerWidth)
  /** Window width for phone / narrow chrome — independent of workbench push. */
  const [chromeWidth, setChromeWidth] = useState(() => window.innerWidth)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [shortcutsFilter, setShortcutsFilter] = useState('')
  const [shortcutOverrides, setShortcutOverrides] = useState<ShellShortcutOverrides>(() => loadShortcutOverrides())
  const [capturingId, setCapturingId] = useState<ShellShortcutId | null>(null)
  const [conflictHint, setConflictHint] = useState<string | null>(null)
  const shortcutOverridesRef = useRef(shortcutOverrides)
  shortcutOverridesRef.current = shortcutOverrides
  const capturingIdRef = useRef(capturingId)
  capturingIdRef.current = capturingId
  const cycleStateRef = useRef(cycleState)
  cycleStateRef.current = cycleState
  const openSessionRef = useRef(openSession)
  openSessionRef.current = openSession
  const openSubagentRef = useRef(openSubagent)
  openSubagentRef.current = openSubagent
  // Details open/closed for toggleDetails dispatch (updated after column solve).
  const detailsCollapsedRef = useRef(true)

  const shortcutEntries = useMemo<readonly ShortcutEntry[]>(() => {
    return SHELL_SHORTCUT_DEFS.map((def) => ({
      id: def.id,
      keys: formatCombo(effectiveCombo(def.id, shortcutOverrides)),
      label: t(def.labelKey),
      category: t(def.categoryKey),
      fixed: def.fixed,
      customized: isCustomized(def.id, shortcutOverrides),
    }))
  }, [shortcutOverrides, t])

  const applyOverrides = useCallback((next: ShellShortcutOverrides) => {
    setShortcutOverrides(next)
    saveShortcutOverrides(next)
  }, [])

  const applyCycleTarget = useCallback((target: SubagentCycleTarget) => {
    if (target.kind === 'session') {
      openSessionRef.current(target.id)
      return
    }
    openSubagentRef.current(target.address)
  }, [])

  /** @returns false when the chord matched but had no sibling target to cycle to. */
  const runShellAction = useCallback((id: ShellShortcutId): boolean => {
    if (id === 'keybinds.openPanel') {
      setShortcutsOpen(true)
      setShortcutsFilter('')
      setCapturingId(null)
      setConflictHint(null)
      return true
    }
    if (id === 'layout.toggleSidebar') {
      actions.toggleSidebar()
      return true
    }
    if (id === 'layout.toggleDetails') {
      // Blank / no Session: Overview is unavailable — do not leave a latent
      // open preference that would flash Status when the Session settles.
      if (detailsSessionRef.current === undefined) return true
      if (detailsCollapsedRef.current) actions.openDetails()
      else actions.closeDetails()
      return true
    }
    if (id === 'layout.prevSubagent' || id === 'layout.nextSubagent') {
      const target = nextSubagentCycleTarget(
        cycleStateRef.current,
        id === 'layout.nextSubagent' ? 1 : -1,
      )
      if (target === undefined) return false
      applyCycleTarget(target)
      return true
    }
    return true
  }, [actions, applyCycleTarget])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const capturing = capturingIdRef.current
      if (capturing !== null) {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          setCapturingId(null)
          setConflictHint(null)
          return
        }
        const combo = comboFromEvent(e)
        if (combo === null) return
        e.preventDefault()
        e.stopPropagation()
        if (combo === 'escape') {
          setCapturingId(null)
          setConflictHint(null)
          return
        }
        const conflicts = conflictsFor(capturing, combo, shortcutOverridesRef.current)
        if (conflicts.length > 0) {
          const other = SHELL_SHORTCUT_DEFS.find((d) => d.id === conflicts[0])
          setConflictHint(t('shortcuts.conflict', {
            name: other !== undefined ? t(other.labelKey) : conflicts[0],
          }))
          return
        }
        applyOverrides(setShortcutOverride(shortcutOverridesRef.current, capturing, combo))
        setCapturingId(null)
        setConflictHint(null)
        return
      }

      const id = matchShortcutEvent(e, shortcutOverridesRef.current)
      if (id === null) return
      // Composer Enter/newline stay with the editor; shell only lists them.
      if (id === 'composer.submit' || id === 'composer.newline') return
      // Text fields keep native gestures (Alt+← word jump, Ctrl+B bold, …).
      // Capture-phase shell shortcuts must not steal those.
      if (isEditableTarget(e.target)) return
      // No subagent siblings: the chord matched but has no target. Still
      // swallow Alt+←/→ so the browser does not run history back/forward on
      // the same keys (editable targets returned above and keep word-jump).
      if (!runShellAction(id)) {
        e.preventDefault()
        return
      }
      e.preventDefault()
    }
    // Capture phase so rebind Escape beats Modal's bubble Escape → close.
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true) }
  }, [applyOverrides, runShellAction, t])

  // Overview open + width: per-Session memory (sidebar `panelOpen` / `setSession`).
  // Survives reload via localStorage; lineage hops keep an open column.
  // Blank / no Session: Overview has nothing to show — close the shell preference
  // (not only the visual track override). Leaving a latent `details > 0` makes the
  // first send (blank → settled) briefly paint the open column, then memory
  // closes it — the "概况收起" flash on new-session first message.
  useLayoutEffect(() => {
    const prevId = detailsSessionRef.current
    const prevParent = detailsParentRef.current
    const nextId = detailsSession
    const openNow = panelsDetailsRef.current > 0
    const widthNow = openNow
      ? panelsDetailsRef.current
      : (panels.detailsLast > 0 ? panels.detailsLast : panelsDetailsRef.current)
    detailsSessionRef.current = nextId
    detailsParentRef.current = detailsParentId
    if (prevId === nextId) return

    if (nextId === undefined) {
      // Entering blank / clearing Session: remember leave, zero preference.
      if (prevId !== undefined) {
        rememberDetailsOpen(
          prevId,
          openNow,
          openNow && widthNow > 0 ? widthNow : undefined,
        )
      }
      if (openNow) {
        actions.restoreDetailsChrome({
          open: false,
          width: widthNow > 0 ? widthNow : (panels.detailsLast > 0 ? panels.detailsLast : DETAILS_DEFAULT),
        })
      }
      return
    }

    const { action, width } = selectDetailsOpenMemory({
      fromId: prevId,
      fromParentId: prevParent,
      toId: nextId,
      toParentId: detailsParentId,
      openNow,
      widthNow,
    })
    if (action === 'open') {
      actions.restoreDetailsChrome({ open: true, width })
    } else if (action === 'close') {
      actions.restoreDetailsChrome({ open: false, width })
    } else if (openNow && panelsDetailsRef.current !== width) {
      // keep-open across hops / restore: still adopt this Session's width.
      actions.restoreDetailsChrome({ open: true, width })
    } else if (!openNow) {
      // keep-closed: refresh detailsLast so the next open uses this Session's size.
      actions.restoreDetailsChrome({ open: false, width })
    }
  }, [actions, detailsParentId, detailsSession, panels.detailsLast])

  // Mirror sidebar `reduce`: write open + width on toggle/drag for the settled Session
  // (skip the hop frame — layout effect already recorded leave / seed).
  const openSyncSessionRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    const id = detailsSession
    if (id === undefined) {
      openSyncSessionRef.current = undefined
      return
    }
    if (openSyncSessionRef.current !== id) {
      openSyncSessionRef.current = id
      return
    }
    if (panels.details > 0) {
      rememberDetailsOpen(id, true, panels.details)
      return
    }
    rememberDetailsOpen(id, false)
  }, [detailsSession, panels.details])

  // Track the frame's own box (may be squeezed by workbench push).
  // Sync on ResizeObserver — never rAF-defer: workbench push must land before
  // paint or the centre paints one full-width frame under a pushed `#root`.
  // Do NOT MutationObserver `documentElement[style]`: every keyboard/workbench
  // CSS var write used to force getBoundingClientRect mid Overview open /
  // Desktop resize (layout thrash). Observe `#root` as a second RO target so
  // push still notifies without a style-mutation storm.
  useLayoutEffect(() => {
    const el = frameRef.current
    /* v8 ignore next -- the ref is always attached by effect time: the frame div renders unconditionally. */
    if (el === null) return
    const sync = (): void => {
      const width = Math.round(el.getBoundingClientRect().width)
      if (width > 0) setFrameWidth((prev) => (prev === width ? prev : width))
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(el)
    const root = document.getElementById('root')
    if (root !== null && root !== el) observer.observe(root)
    return () => {
      observer.disconnect()
    }
  }, [])

  // Window chrome width for phone / narrow — independent of frame squeeze.
  // Coalesce to one commit per frame so continuous Desktop resize does not
  // rebuild columns / Overview / conversation on every WM_SIZE tick.
  useEffect(() => {
    let raf = 0
    let pending = window.innerWidth
    const flush = (): void => {
      raf = 0
      setChromeWidth((prev) => (prev === pending ? prev : pending))
    }
    const onResize = (): void => {
      pending = window.innerWidth
      if (raf !== 0) return
      raf = requestAnimationFrame(flush)
    }
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      if (raf !== 0) cancelAnimationFrame(raf)
    }
  }, [])

  // Narrow / phone chrome use enter+exit hysteresis so resize jitter around
  // the breakpoint cannot clear narrowExpanded (sidebar "opens then snaps shut").
  const [narrow, setNarrowLatched] = useState(() => chromeWidth < SIDEBAR_AUTO_COLLAPSE)
  const [phone, setPhoneLatched] = useState(() => chromeWidth < PHONE_MAX)
  useEffect(() => {
    setNarrowLatched((prev) => latchWidthBreakpoint(prev, chromeWidth, SIDEBAR_AUTO_COLLAPSE, SIDEBAR_AUTO_EXPAND))
    setPhoneLatched((prev) => latchWidthBreakpoint(prev, chromeWidth, PHONE_MAX, PHONE_EXPAND))
  }, [chromeWidth])
  // Narrow windows auto-collapse the sidebar; the store mirror keeps
  // toggleSidebar's semantics right (narrow toggles flip the manual
  // re-expand override, stores.ts). Collapsed is decided here, so the
  // solver stays breakpoint-free: a narrow re-expand passes the preference
  // (or the default when the wide preference is closed) and the center
  // absorbs the squeeze. Phone inherits the same narrow flag / override.
  useEffect(() => { actions.setNarrow(narrow) }, [actions, narrow])
  const sidebarCollapsed = narrow ? !panels.narrowExpanded : panels.sidebar === 0
  const sidebarPreference = sidebarCollapsed
    ? 0
    : panels.sidebar === 0 ? SIDEBAR_DEFAULT : panels.sidebar
  const detailsPreference = detailsSession === undefined ? 0 : panels.details
  const solved = computeColumns(frameWidth, sidebarPreference, detailsPreference)
  // Phone from window latch; columns from frame width — workbench push must
  // not flip mobile chrome. Concession may visually zero Overview (prefs kept).
  const { tracks: cols } = resolveShellTracks(frameWidth, solved, phone)
  const drawerWidth = phoneDrawerWidth(frameWidth)
  // Chrome follows the resolved track: when concession snaps an open preference
  // down to the icon rail, paint rail UI (not truncated labels) until the
  // frame is wide enough for SIDEBAR_MIN again. Preference stays open.
  const sidebarRailChrome = !phone && cols.sidebar <= SIDEBAR_COLLAPSED
  const sidebarChromeCollapsed = phone ? false : (sidebarCollapsed || sidebarRailChrome)
  const detailsCollapsed = phone ? detailsPreference === 0 : cols.details === 0
  detailsCollapsedRef.current = detailsCollapsed
  const colsRef = useRef(solved)
  colsRef.current = solved
  // Open width for the Overview drawer slide-in (close snaps; no exit hold).
  const detailsAnimWidth = cols.details > 0
    ? cols.details
    : (panels.detailsLast > 0 ? panels.detailsLast : DETAILS_DEFAULT)
  if (cols.sidebar > SIDEBAR_COLLAPSED) {
    sidebarOpenWidthRef.current = cols.sidebar
  } else if (panels.sidebar > SIDEBAR_COLLAPSED) {
    sidebarOpenWidthRef.current = panels.sidebar
  }

  // Stamp Status availability for ConversationRoot phone title padding (menu
  // alone vs menu + Status chip). Cleared on blank / no Session.
  useEffect(() => {
    const root = document.documentElement
    if (detailsSession !== undefined) root.setAttribute(LAYOUT_INSET_ATTR.status, '')
    else root.removeAttribute(LAYOUT_INSET_ATTR.status)
    return () => { root.removeAttribute(LAYOUT_INSET_ATTR.status) }
  }, [detailsSession])

  // Soft keyboard: publish --xrk-keyboard-inset so sticky composers / hero
  // dock above overlay keyboards (resizes-content leaves inset ≈ 0).
  useEffect(() => bindVisualViewportKeyboard(), [])

  useEffect(() => () => { clearLayoutInsets() }, [clearLayoutInsets])

  // Single publish path for LayoutInsets (columns + phone sheet open bit +
  // community bottom height). Two effects used to race: column ticks omitted
  // `bottom` while the workbench-height observer rewrote details/sidebar, so
  // phone Overview could briefly lose `detailsOpen` or wipe bottom mid-drag.
  // Unmount-only clear — do not clear on every column tick.
  useEffect(() => {
    const detailsOpen = !detailsCollapsed
    if (phone) {
      // Phone chrome: no desktop bottom/side strip. Zero the compat workbench
      // vars so CSS readers (and the frame margin-right push) cannot keep a
      // stale desktop reservation while `insets.bottom` is forced to 0.
      const root = document.documentElement
      root.style.setProperty('--xrkh-workbench-width', '0px')
      root.style.setProperty('--xrkh-workbench-height', '0px')
      root.removeAttribute('data-xrk-layout-side')
      root.removeAttribute('data-xrk-layout-bottom')
      mirrorWorkbenchPushToDshAliases()
      publishLayoutInsets({
        details: 0,
        detailsOpen,
        sidebar: 0,
        phone: true,
        bottom: 0,
      })
      return
    }
    const root = document.documentElement
    let raf = 0
    const sync = (): void => {
      raf = 0
      // Compat: copy `--xrkh-workbench-*` → `--dsh-sidebar-*` for community CSS.
      mirrorWorkbenchPushToDshAliases()
      // Bottom: CSS present (incl. 0px from reserveBottom) is live truth; CSS
      // absent preserves the last reserveBottom so column ticks cannot wipe a
      // JS-only reservation (third-party contract).
      const resolved = resolveWorkbenchBottomForPublish(
        root.style.getPropertyValue('--xrkh-workbench-height'),
      )
      publishLayoutInsets({
        details: detailsCollapsed ? 0 : colsRef.current.details,
        detailsOpen,
        sidebar: colsRef.current.sidebar,
        phone: false,
        ...('bottom' in resolved ? { bottom: resolved.bottom } : {}),
      })
    }
    const schedule = (): void => {
      if (raf !== 0) return
      raf = requestAnimationFrame(sync)
    }
    sync()
    // Style-attribute thrash (keyboard inset / workbench CSS vars) coalesces
    // to one insets publish per frame — keeps Overview open + Desktop resize
    // off the forced-layout path.
    const observer = new MutationObserver(schedule)
    observer.observe(root, { attributes: true, attributeFilter: ['style'] })
    return () => {
      observer.disconnect()
      if (raf !== 0) cancelAnimationFrame(raf)
    }
  }, [cols.details, cols.sidebar, detailsCollapsed, phone, publishLayoutInsets])

  // Phone: picking a session (or starting a blank) should tuck the drawer away
  // so the conversation is immediately usable — same expectation as native
  // chat shells. Skip the first paint so a restore into an already-open
  // override does not bounce closed. Collapsed is read from a ref so opening
  // the drawer alone does not re-fire this effect.
  const sidebarCollapsedRef = useRef(sidebarCollapsed)
  sidebarCollapsedRef.current = sidebarCollapsed
  const phoneSessionPrimed = useRef(false)
  useEffect(() => {
    if (!phone) { phoneSessionPrimed.current = false; return }
    if (!phoneSessionPrimed.current) { phoneSessionPrimed.current = true; return }
    if (!sidebarCollapsedRef.current) actions.toggleSidebar()
  }, [actions, currentSession, phone])

  // Phone: Overview is a full-frame sheet. Inheriting a desktop-open preference
  // (resize or restore) would cover the conversation and hide phone chrome
  // (menu / Status). Park the open bit on enter; restore on leave so widen
  // brings the column back. Status chrome still opens the sheet while parked.
  const phoneDetailsParked = useRef(false)
  const wasPhoneRef = useRef(false)
  useEffect(() => {
    const entered = phone && !wasPhoneRef.current
    const left = !phone && wasPhoneRef.current
    wasPhoneRef.current = phone
    if (entered) {
      if (!detailsCollapsedRef.current) {
        phoneDetailsParked.current = true
        actions.closeDetails()
      }
      return
    }
    if (left && phoneDetailsParked.current) {
      phoneDetailsParked.current = false
      if (detailsSessionRef.current !== undefined) actions.openDetails()
    }
  }, [actions, phone])

  // Phone: opening the details sheet yields the stack to the sheet — a drawer
  // sitting above it would trap the user with no clear path to the sheet.
  useEffect(() => {
    if (!phone || detailsCollapsed || sidebarCollapsed) return
    actions.toggleSidebar()
  }, [actions, detailsCollapsed, phone, sidebarCollapsed])

  // Escape closes the topmost phone overlay (drawer first, then details).
  useEffect(() => {
    if (!phone) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (!sidebarCollapsed) { actions.toggleSidebar(); return }
      if (!detailsCollapsed) actions.closeDetails()
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [actions, detailsCollapsed, phone, sidebarCollapsed])

  // The drag base is the rendered width captured at drag start (grabbing a
  // concession-clamped panel must not jump back to the stored preference);
  // it stays frozen for the whole gesture so dx deltas do not compound.
  const sidebarBase = useRef(0)
  const detailsBase = useRef(0)
  // Track-level transitions pause for the whole gesture: eased tracks would
  // detach the column edge from the pointer (AppFrame.module.css).
  const [dragging, setDragging] = useState(false)
  // Desktop Overview: open = transform drawer; close = snap. data-animating
  // covers the open slide (+ a short close settle for presence handoff /
  // community skins). Viewport-driven auto-collapse skips the window.
  const [animating, setAnimating] = useState(0)
  const trackToggle = `${sidebarChromeCollapsed}:${detailsCollapsed}`
  const previousToggle = useRef(trackToggle)
  const previousFrameWidth = useRef(frameWidth)
  useLayoutEffect(() => {
    const frameChanged = previousFrameWidth.current !== frameWidth
    previousFrameWidth.current = frameWidth
    if (previousToggle.current === trackToggle) return
    previousToggle.current = trackToggle
    if (frameChanged) return
    setAnimating(token => token + 1)
  }, [trackToggle, frameWidth])
  useEffect(() => {
    if (animating === 0) return
    const frame = frameRef.current
    /* v8 ignore next -- the ref is always attached by effect time. */
    if (frame === null) return
    const settle = () => { setAnimating(0) }
    // Close snaps — no drawer-out keyframes. Clear quickly so the floor ball
    // can remount; open waits for the slide-in animationend.
    if (frame.hasAttribute('data-details-collapsed')) {
      const timer = window.setTimeout(settle, 80)
      return () => { clearTimeout(timer) }
    }
    const onAnimationEnd = (event: AnimationEvent) => {
      if (!(event.target instanceof Element)) return
      if (!event.target.classList.contains(css.detailsCol)) return
      if (!event.animationName.includes('xrk-details-drawer')) return
      settle()
    }
    frame.addEventListener('animationend', onAnimationEnd)
    const timer = window.setTimeout(settle, 600)
    return () => {
      frame.removeEventListener('animationend', onAnimationEnd)
      clearTimeout(timer)
    }
  }, [animating])
  const onDragEnd = useCallback(() => { setDragging(false) }, [])
  const onSidebarStart = useCallback(() => { sidebarBase.current = colsRef.current.sidebar; setDragging(true) }, [])
  const onDetailsStart = useCallback(() => { detailsBase.current = colsRef.current.details; setDragging(true) }, [])
  const onSidebarDrag = useCallback((dx: number) => {
    actions.setSidebar(sidebarBase.current + dx)
  }, [actions])
  const onDetailsDrag = useCallback((dx: number) => {
    actions.setDetails(detailsBase.current - dx)
  }, [actions])

  const drawerOpen = phone && !sidebarCollapsed
  const menuRef = useRef<HTMLButtonElement | null>(null)
  const sidebarColRef = useRef<HTMLDivElement | null>(null)
  const drawerWasOpen = useRef(false)
  const swipeOrigin = useRef<{ x: number; y: number; pointerId: number } | null>(null)
  const swipeTracking = useRef(false)
  const [drawerShift, setDrawerShift] = useState(0)

  // Phone drawer dialog contract: move focus in on open; restore to the
  // floating menu on close when that control is actually painted (drawer and
  // details both closed). Opening details also collapses the drawer — do not
  // park focus on a missing menu button.
  useEffect(() => {
    const wasOpen = drawerWasOpen.current
    drawerWasOpen.current = drawerOpen
    if (!phone) return
    if (!wasOpen && drawerOpen) {
      const id = requestAnimationFrame(() => {
        const root = sidebarColRef.current
        if (root === null) return
        const first = root.querySelector<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        )
        first?.focus()
      })
      return () => { cancelAnimationFrame(id) }
    }
    if (!wasOpen || drawerOpen || !detailsCollapsed) return
    const id = requestAnimationFrame(() => { menuRef.current?.focus() })
    return () => { cancelAnimationFrame(id) }
  }, [detailsCollapsed, drawerOpen, phone])

  // Drop any in-flight swipe offset when the drawer closes by another path
  // (Escape, session pick, details sheet) so the next open starts at rest.
  useEffect(() => {
    if (!drawerOpen) setDrawerShift(0)
  }, [drawerOpen])

  // Phone drawer: horizontal drag-left closes (vertical scroll stays free until
  // the gesture resolves as horizontal). Shift is applied via --phone-drawer-shift.
  const onDrawerPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!drawerOpen || e.button !== 0) return
    swipeOrigin.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId }
    swipeTracking.current = false
  }, [drawerOpen])
  const onDrawerPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const origin = swipeOrigin.current
    if (origin === null || origin.pointerId !== e.pointerId) return
    const dx = e.clientX - origin.x
    const dy = e.clientY - origin.y
    if (!swipeTracking.current) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return
      // Vertical intent → abandon (let the session list scroll).
      if (Math.abs(dy) >= Math.abs(dx) || dx > 0) {
        swipeOrigin.current = null
        return
      }
      swipeTracking.current = true
      e.currentTarget.setPointerCapture(e.pointerId)
    }
    setDrawerShift(Math.min(0, dx))
  }, [])
  const endDrawerSwipe = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const origin = swipeOrigin.current
    if (origin === null || origin.pointerId !== e.pointerId) return
    const tracking = swipeTracking.current
    const shift = tracking ? Math.min(0, e.clientX - origin.x) : 0
    swipeOrigin.current = null
    swipeTracking.current = false
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    setDrawerShift(0)
    if (tracking && shift <= -72) actions.toggleSidebar()
  }, [actions])
  // OS / browser may drop capture without pointerup — clear shift so the
  // drawer does not stay mid-swipe (data-drawer-swiping) forever.
  const onDrawerLostCapture = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const origin = swipeOrigin.current
    if (origin === null || origin.pointerId !== e.pointerId) return
    queueMicrotask(() => {
      const live = swipeOrigin.current
      if (live === null || live.pointerId !== e.pointerId) return
      swipeOrigin.current = null
      swipeTracking.current = false
      setDrawerShift(0)
    })
  }, [])

  const desktopChrome = hasDesktopChrome()
  // Publish chrome height on <html> (XRK + inbound aliases) so floating
  // workbenches and community layout.css align without frame-scoped vars.
  useEffect(() => {
    applyDesktopChromeDomAliases(desktopChrome)
    return () => {
      clearDesktopChromeDomAliases()
    }
  }, [desktopChrome])

  return (
    <div
      ref={frameRef}
      className={css.frame}
      // Canonical frame anchor for first-party workbench CSS. Host also
      // stamps the inbound community alias so third-party layout.css keeps
      // resolving without every plugin dual-writing.
      data-xrk-frame=""
      data-dsh-frame=""
      style={{
        // Phone: one in-flow track only. Absolute sidebar/details leave the
        // grid formatting context; with `0 1fr 0` the lone center item
        // auto-places into the first (0px) track and the conversation
        // collapses to width 0 (device emulation looked empty aside from the menu).
        gridTemplateColumns: phone
          ? 'minmax(0, 1fr)'
          : `${cols.sidebar}px minmax(0, 1fr) ${cols.details}px`,
        ...(phone
          ? {
              ['--phone-drawer-width' as string]: `${drawerWidth}px`,
              ['--phone-drawer-shift' as string]: `${drawerShift}px`,
            }
          : {
              ['--xrk-details-anim-width' as string]: `${detailsAnimWidth}px`,
            }),
      }}
      data-sidebar-collapsed={(phone ? sidebarCollapsed : sidebarChromeCollapsed) || undefined}
      data-details-collapsed={detailsCollapsed || undefined}
      // Inbound community glass may still read this collapse gate.
      data-rightbar-collapsed={detailsCollapsed || undefined}
      data-dragging={dragging || undefined}
      data-animating={animating > 0 || undefined}
      data-phone={phone || undefined}
      data-drawer-swiping={drawerShift !== 0 || undefined}
      data-desktop-chrome={desktopChrome || undefined}
    >
      {desktopChrome ? <DesktopChrome t={t} /> : null}
      <div
        ref={sidebarColRef}
        className={css.sidebarCol}
        style={phone ? { width: drawerWidth } : undefined}
        onPointerDown={phone ? onDrawerPointerDown : undefined}
        onPointerMove={phone ? onDrawerPointerMove : undefined}
        onPointerUp={phone ? endDrawerSwipe : undefined}
        onPointerCancel={phone ? endDrawerSwipe : undefined}
        onLostPointerCapture={phone ? onDrawerLostCapture : undefined}
        {...(drawerOpen
          ? { role: 'dialog' as const, 'aria-modal': true as const, 'aria-label': t('sidebar.dialog') }
          : {})}
      >
        {/* Render-site slot call with live concession output: a closed
            sidebar keeps the mounted slot at the compact-rail width.
            `collapsed` is the *preference* (toggle target); paint follows
            `width` (concession may snap an open preference to the icon rail
            without flipping the preference — so expand must not close it).
            Phone always feeds the wide drawer. */}
        {renderSlot('sidebar', {
          collapsed: phone ? false : sidebarCollapsed,
          width: phone ? drawerWidth : cols.sidebar,
        })}
      </div>
      <>
        {/* Phone drawer: inert the conversation so taps do not leak under the sheet. */}
        <CenterColumn inert={drawerOpen}>{renderSlot('conversation', {})}</CenterColumn>
        <DetailsColumn inert={detailsCollapsed} open={!detailsCollapsed}>
          {renderSlot('details', {})}
        </DetailsColumn>
      </>
      <div className={css.overlayLayer} data-shell-overlay>
        {renderSlot('shell.overlay', {})}
      </div>
      {/* DSH shell.leading seat — maid CSS targets [data-shell-leading] when
          the sidebar is collapsed (traffic-light / chrome clearance). Empty
          until a Host occupant registers; still stamp the anchor. */}
      {!phone && sidebarChromeCollapsed ? (
        <div className={css.leadingSeat} data-shell-leading="" />
      ) : null}
      <ShortcutsPanel
        open={shortcutsOpen}
        onClose={() => {
          setShortcutsOpen(false)
          setCapturingId(null)
          setConflictHint(null)
        }}
        title={t('shortcuts.title')}
        closeLabel={t('shortcuts.close')}
        description={t('shortcuts.description')}
        searchPlaceholder={t('shortcuts.search')}
        emptyLabel={t('shortcuts.empty')}
        entries={shortcutEntries}
        filter={shortcutsFilter}
        onFilterChange={setShortcutsFilter}
        editable
        capturingId={capturingId}
        onStartCapture={(id: string) => {
          setCapturingId(id as ShellShortcutId)
          setConflictHint(null)
        }}
        onCancelCapture={() => {
          setCapturingId(null)
          setConflictHint(null)
        }}
        onReset={(id: string) => {
          applyOverrides(resetShortcutOverride(shortcutOverrides, id as ShellShortcutId))
          setCapturingId(null)
          setConflictHint(null)
        }}
        onResetAll={() => {
          applyOverrides({})
          setCapturingId(null)
          setConflictHint(null)
        }}
        resetLabel={t('shortcuts.reset')}
        resetAllLabel={t('shortcuts.resetAll')}
        pressKeyLabel={t('shortcuts.pressKey')}
        rebindLabel={t('shortcuts.rebind')}
        conflictHint={conflictHint}
      />
      {phone && sidebarCollapsed && detailsCollapsed && (
        <div className={css.phoneChrome}>
          <button
            ref={menuRef}
            type="button"
            className={css.phoneMenu}
            aria-label={t('sidebar.open')}
            onClick={() => { actions.toggleSidebar() }}
          >
            <span className={css.phoneMenuIcon} aria-hidden />
          </button>
          {/* Overview sheet — only this control opens 概况 on phone.
              Presence ball lives on the composer floor (not phone chrome). */}
          {detailsSession !== undefined && (
            <button
              type="button"
              className={css.phoneStatus}
              aria-label={t('details.open')}
              title={t('details.open')}
              onClick={() => { actions.openDetails() }}
            >
              <IconGaugeOutlineRegular size={16} aria-hidden />
            </button>
          )}
        </div>
      )}
      {drawerOpen && (
        <button
          type="button"
          className={css.phoneScrim}
          aria-label={t('sidebar.close')}
          onClick={() => { actions.toggleSidebar() }}
        />
      )}
      {/* The collapsed rail is fixed-width: no resize handle while closed
          or while concession has snapped an open preference to the rail.
          Phone overlays skip drag handles entirely. */}
      {!phone && !sidebarChromeCollapsed && (
        <DragHandle side="sidebar" left={cols.sidebar} onStart={onSidebarStart} onDrag={onSidebarDrag} onEnd={onDragEnd} />
      )}
      {!phone && cols.details > 0 && (
        <DragHandle side="details" left={frameWidth - cols.details} onStart={onDetailsStart} onDrag={onDetailsDrag} onEnd={onDragEnd} />
      )}
    </div>
  )
}
