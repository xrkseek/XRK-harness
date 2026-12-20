// @vitest-environment jsdom
/**
 * AppFrame interaction spec under the four-share props form: real layout
 * store instance (createLayoutStore().create() — the test-sanctioned engine
 * path), a recording renderSlot stub, and a render-prop SessionProvider stub
 * (the real one is framework-wired to the renderer host; its own behavior is
 * web-react's spec territory). Drag sequences (pointer capture + rAF flush),
 * concession response to viewport change, and details staying mounted at
 * zero width are the preserved behavior assertions. jsdom has no layout
 * engine, so the frame width comes from a mocked getBoundingClientRect and
 * resizes are driven through the ResizeObserver stub.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { AppFrame } from '@xrkseek/client-ui-layout/src/client/AppFrame.tsx'
import type { AppFrameProps } from '@xrkseek/client-ui-layout/src/client/AppFrame.tsx'
import {
  CENTER_MIN, CHAT_FLOOR, DETAILS_MIN, SIDEBAR_COLLAPSED, SIDEBAR_DEFAULT, SIDEBAR_MIN, PHONE_MAX,
} from '@xrkseek/client-ui-layout/src/client/columns.ts'
import { createLayoutStore } from '@xrkseek/client-ui-layout/src/client/stores.ts'
import { resetDetailsOpenMemoryForTests } from '@xrkseek/client-ui-layout/src/client/details-open-memory.ts'
import {
  applyLayoutInsetsDom,
  clearLayoutInsetsDom,
  LAYOUT_INSET_ATTR,
  LAYOUT_INSET_CSS,
} from '@xrkseek/client-ui-layout/src/client/layout-insets.ts'
import type {
  SessionId, SessionListState, WorkspaceListState,
} from '@xrkseek/client-runtime/client'

// Session selection controls for the SessionProvider and useSessions stubs.
const selectedSession = { current: 's-test' as SessionId | undefined }
const selectedSessionBlank = { current: false }
const baselinesReady = { current: true }
/** Extra parentId / blank bits for hop + memory tests (merged into byId). */
const sessionMeta = {
  current: {} as Record<string, { parentId?: SessionId; blank?: boolean }>,
}

// Render-prop contract stub fed through the standard seat prop (the renderer
// injects the real one in production): session mode runs children(id), empty
// mode runs the empty branch — the frame must work against exactly this
// shape. Typed as the seat's own component type so the branded sessionId
// parameter stays contract-checked.
const SessionProviderStub: AppFrameProps['SessionProvider'] = ({ children, empty }) =>
  selectedSession.current === undefined ? <>{empty?.() ?? null}</> : <>{children(selectedSession.current)}</>


/** Observer stub: captures the callback so tests can fire resizes manually. */
let fireResize: (() => void) | null = null
class ResizeObserverStub {
  #cb: ResizeObserverCallback
  constructor(cb: ResizeObserverCallback) { this.#cb = cb }
  observe(): void { fireResize = () => { this.#cb([], this) } }
  unobserve(): void {}
  disconnect(): void { fireResize = null }
}

let frameWidth = 1920

/** Test-local selector hook over a framework-neutral store instance. */
function hookOf<T>(inst: { subscribe: (fn: () => void) => () => void; getSnapshot: () => T }) {
  return function useSelector<S>(sel: (s: T) => S): S { return sel(useSyncExternalStore(inst.subscribe, inst.getSnapshot)) }
}

function mountFrame() {
  // Update the mobile-web-ui skill note about zoom? optional skip

  window.innerWidth = frameWidth // first-render viewport source before the observer fires
  const instance = createLayoutStore().create()
  const slotCalls: { key: string; props: unknown }[] = []
  const renderSlot = ((key: string, owner: object) => {
    slotCalls.push({ key, props: owner })
    if (key === 'sidebar') return <div data-testid="sidebar-content" />
    if (key === 'conversation') return <div data-testid="center-content" />
    if (key === 'details') return <div data-testid="details-content" />
    if (key === 'conversation.empty') return <div data-testid="empty-content" />
    return <div data-testid="other-content" />
  }) as AppFrameProps['renderSlot']
  const useSessions = ((sel: (s: SessionListState) => unknown) => {
    const current = selectedSession.current
    const byId: SessionListState['byId'] = {}
    for (const [id, meta] of Object.entries(sessionMeta.current)) {
      byId[id as SessionId] = {
        id: id as SessionId,
        displayTitle: id,
        running: false,
        blank: meta.blank ?? false,
        updatedAt: 1,
        ...(meta.parentId !== undefined ? { parentId: meta.parentId } : {}),
      }
    }
    if (current !== undefined && byId[current] === undefined) {
      byId[current] = {
        id: current,
        displayTitle: 'Test',
        running: false,
        blank: selectedSessionBlank.current,
        updatedAt: 1,
      }
    } else if (current !== undefined && byId[current] !== undefined) {
      byId[current] = {
        ...byId[current]!,
        blank: selectedSessionBlank.current || (sessionMeta.current[current]?.blank ?? false),
      }
    }
    const sessionState = {
      ids: Object.keys(byId) as SessionId[],
      byId,
      current,
      phase: 'ready',
      subagentsByParent: {}, runningDirectSubagentCounts: {},
    } as SessionListState
    return sel(sessionState)
  }) as never
  const workspaceState: WorkspaceListState = {
    items: [], archivedSessionIds: [], pinnedSessionIds: [], pinnedWorkspaceIds: [], state: 'idle', phase: 'ready', error: null,
    baselinesReady: baselinesReady.current, recentWorkspaceId: undefined,
  }
  const t = ((key: string) => ({
    'sidebar.open': 'Open sidebar',
    'sidebar.close': 'Close sidebar',
    'sidebar.dialog': 'Sidebar',
    'details.open': 'Status',
    'details.close': 'Close Status',
  }[key] ?? key)) as AppFrameProps['t']
  const openSession = vi.fn()
  const openSubagent = vi.fn()
  const element = () => (
    <AppFrame
      useStore={hookOf(instance)}
      actions={instance.actions}
      renderSlot={renderSlot}
      useSessions={useSessions}
      useWorkspaces={((sel: (s: WorkspaceListState) => unknown) => sel(workspaceState)) as never}
      useConnectionState={((sel: (s: undefined) => unknown) => sel(undefined)) as never}
      SessionProvider={SessionProviderStub}
      t={t}
      publishLayoutInsets={applyLayoutInsetsDom}
      clearLayoutInsets={clearLayoutInsetsDom}
      openSession={openSession}
      openSubagent={openSubagent}
    />
  )
  const utils = render(element())
  const frame = utils.container.firstElementChild as HTMLElement
  return { instance, frame, slotCalls, rerenderFrame: () => { utils.rerender(element()) }, ...utils }
}

function tracks(frame: HTMLElement): number[] {
  const phone = frame.style.gridTemplateColumns.trim()
  if (phone === 'minmax(0, 1fr)') return [0, 0]
  const m = /^(\d+)px minmax\(0, 1fr\) (\d+)px$/.exec(frame.style.gridTemplateColumns)
  if (m === null) throw new Error(`unexpected template: ${frame.style.gridTemplateColumns}`)
  return [Number(m[1]), Number(m[2])]
}

function drag(handle: Element, fromX: number, toX: number): void {
  const down = new PointerEvent('pointerdown', { pointerId: 1, clientX: fromX, bubbles: true })
  const move = new PointerEvent('pointermove', { pointerId: 1, clientX: toX, bubbles: true })
  const up = new PointerEvent('pointerup', { pointerId: 1, clientX: toX, bubbles: true })
  act(() => { handle.dispatchEvent(down) })
  act(() => { handle.dispatchEvent(move); vi.advanceTimersByTime(20) })
  act(() => { handle.dispatchEvent(up) })
}

/** Simulate a real window resize (chrome + frame move together). */
function resizeWindow(width: number): void {
  frameWidth = width
  window.innerWidth = width
  act(() => {
    fireResize?.()
    window.dispatchEvent(new Event('resize'))
    vi.advanceTimersByTime(20)
  })
}

/** Simulate workbench layout-push: frame shrinks, window chrome stays wide. */
function squeezeFrame(width: number): void {
  frameWidth = width
  act(() => {
    fireResize?.()
    vi.advanceTimersByTime(20)
  })
}

beforeEach(() => {
  frameWidth = 1920
  selectedSession.current = 's-test' as SessionId
  selectedSessionBlank.current = false
  baselinesReady.current = true
  sessionMeta.current = {}
  resetDetailsOpenMemoryForTests()
  vi.useFakeTimers()
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => { cb(0) }, 16) as unknown as number)
  vi.stubGlobal('cancelAnimationFrame', (h: number) => { clearTimeout(h) })
  window.innerWidth = frameWidth
  Element.prototype.getBoundingClientRect = function () {
    return { width: frameWidth, height: 1080, top: 0, left: 0, right: frameWidth, bottom: 1080, x: 0, y: 0, toJSON: () => ({}) }
  }
  // jsdom lacks pointer capture: emulate per-element so hasPointerCapture gates pass.
  const captured = new WeakSet<Element>()
  Element.prototype.setPointerCapture = function () { captured.add(this) }
  Element.prototype.releasePointerCapture = function () { captured.delete(this) }
  Element.prototype.hasPointerCapture = function () { return captured.has(this) }
})

afterEach(() => {
  cleanup()
  clearLayoutInsetsDom()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('AppFrame', () => {
  it('renders three tracks from store state', () => {
    const { frame } = mountFrame()
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
  })

  it('inerts the collapsed details subtree so its clipped controls leave the tab order', () => {
    // Closed Overview keeps the subtree mounted at zero width. Mounted means
    // focusable: keyboard users walked into Status/Changes/Session log buttons
    // painted outside the viewport. The collapsed column is `inert`, the same
    // contract the phone drawer uses on the conversation column.
    const { frame, instance, getByTestId, rerenderFrame } = mountFrame()
    const detailsCol = getByTestId('details-content').parentElement as HTMLElement
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
    expect(detailsCol.hasAttribute('inert')).toBe(true)
    expect(frame.hasAttribute('data-details-collapsed')).toBe(true)

    act(() => { instance.actions.openDetails() })
    rerenderFrame()
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 360])
    expect(detailsCol.hasAttribute('inert')).toBe(false)
    expect(frame.hasAttribute('data-details-collapsed')).toBe(false)

    act(() => { instance.actions.closeDetails() })
    rerenderFrame()
    expect(detailsCol.hasAttribute('inert')).toBe(true)
  })

  it('snaps Overview tracks and slides the panel as a transform drawer', () => {
    // Desktop Overview: open snaps + slides in; close snaps (no exit drawer).
    const { frame, instance, rerenderFrame } = mountFrame()
    act(() => { instance.actions.openDetails() })
    rerenderFrame()
    expect(frame.hasAttribute('data-animating')).toBe(true)
    expect(frame.style.getPropertyValue('--xrk-details-anim-width')).toBe('360px')
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 360])

    act(() => { instance.actions.closeDetails() })
    rerenderFrame()
    expect(frame.hasAttribute('data-animating')).toBe(true)
    expect(frame.hasAttribute('data-details-collapsed')).toBe(true)
    // Track snaps closed immediately — no absolute floating exit panel.
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
    expect(frame.style.getPropertyValue('--xrk-details-anim-width')).toBe('360px')
  })

  it('renders the session pair with empty owner shares (sessionId is framework-standard)', () => {
    const { slotCalls, getByTestId } = mountFrame()
    expect(getByTestId('center-content')).toBeTruthy()
    expect(getByTestId('details-content')).toBeTruthy()
    const keys = slotCalls.map(c => c.key)
    expect(keys).toContain('conversation')
    expect(keys).toContain('details')
    expect(keys).not.toContain('conversation.empty')
    expect(slotCalls.find(c => c.key === 'conversation')!.props).toEqual({})
    expect(slotCalls.find(c => c.key === 'details')!.props).toEqual({})
  })

  it('keeps the conversation slot mounted while no session is current', () => {
    // No current session: the session-maybe conversation shell owns the New
    // Session view itself — the center column renders it unconditionally.
    selectedSession.current = undefined
    const { slotCalls, getByTestId } = mountFrame()
    expect(getByTestId('center-content')).toBeTruthy()
    expect(slotCalls.map(c => c.key)).toContain('conversation')
  })

  it('renders both column occupants before baselines settle (no loading gate)', () => {
    // No loading gate: a bare loading status reads worse than the shell's own
    // pending rendering — both occupants mount from first paint.
    baselinesReady.current = false
    const { slotCalls } = mountFrame()
    expect(slotCalls.map(c => c.key)).toContain('conversation')
    expect(slotCalls.map(c => c.key)).toContain('details')
  })

  it('remembers Overview open + width per Session; reload restores both', () => {
    sessionMeta.current = {
      's-test': {},
      's-next': {},
    }
    const { frame, instance, rerenderFrame } = mountFrame()
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])

    act(() => { instance.actions.openDetails() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 360])
    act(() => { instance.actions.setDetails(480) })
    expect(instance.getSnapshot().details).toBe(480)

    // Unrelated Session that never opened Overview → close.
    selectedSession.current = 's-next' as SessionId
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
    expect(instance.getSnapshot().details).toBe(0)

    // Open Overview on the second Session at a different width.
    act(() => { instance.actions.openDetails() })
    act(() => { instance.actions.setDetails(400) })
    expect(instance.getSnapshot().details).toBe(400)

    // Return to the first Session → restore its open bit and its own width.
    selectedSession.current = 's-test' as SessionId
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 480])
    expect(instance.getSnapshot().details).toBe(480)

    // Back to the second Session → 400, not 480.
    selectedSession.current = 's-next' as SessionId
    act(() => { rerenderFrame() })
    expect(instance.getSnapshot().details).toBe(400)
  })

  it('rehydrates Overview open + width from localStorage on first paint', () => {
    localStorage.setItem(
      'xrk.layout.overview.v1',
      JSON.stringify({ 's-test': { open: true, width: 440 } }),
    )
    const { frame, instance } = mountFrame()
    expect(instance.getSnapshot().details).toBe(440)
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 440])
  })

  it('keeps Overview open across parent ↔ child delegation hops', () => {
    sessionMeta.current = {
      's-test': {},
      's-child': { parentId: 's-test' as SessionId },
    }
    const { frame, instance, rerenderFrame } = mountFrame()
    act(() => { instance.actions.openDetails() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 360])

    selectedSession.current = 's-child' as SessionId
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 360])
    expect(instance.getSnapshot().details).toBe(360)

    selectedSession.current = 's-test' as SessionId
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 360])
  })

  it('blank Session collapses the column; returning restores shell open width', () => {
    sessionMeta.current = {
      's-test': {},
      's-next': {},
      's-blank': { blank: true },
    }
    const { frame, instance, rerenderFrame } = mountFrame()
    act(() => { instance.actions.openDetails() })

    selectedSession.current = 's-blank' as SessionId
    selectedSessionBlank.current = true
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
    // Blank zeros the shell preference (detailsLast keeps width) so the first
    // send on a new Session cannot flash-open then memory-close Overview.
    expect(instance.getSnapshot().details).toBe(0)
    expect(instance.getSnapshot().detailsLast).toBe(360)

    selectedSession.current = 's-test' as SessionId
    selectedSessionBlank.current = false
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 360])
  })

  it('keeps details closed when the first Session materializes', () => {
    selectedSession.current = undefined
    const { frame, instance, rerenderFrame } = mountFrame()
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
    expect(instance.getSnapshot().details).toBe(0)

    selectedSession.current = 's-first' as SessionId
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
  })

  it('blank→settled first send does not flash-open Overview', () => {
    sessionMeta.current = {
      's-prev': {},
      's-new': { blank: true },
    }
    const { frame, instance, rerenderFrame } = mountFrame()
    act(() => { instance.actions.openDetails() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 360])

    selectedSession.current = 's-new' as SessionId
    selectedSessionBlank.current = true
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
    expect(instance.getSnapshot().details).toBe(0)

    // First message: same Session id, blank → settled.
    sessionMeta.current = {
      's-prev': {},
      's-new': { blank: false },
    }
    selectedSessionBlank.current = false
    act(() => { rerenderFrame() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
    expect(instance.getSnapshot().details).toBe(0)
  })

  it('sidebar slot receives live concession output as owner props', () => {
    const { slotCalls } = mountFrame()
    expect(slotCalls.find(c => c.key === 'sidebar')!.props).toEqual({ collapsed: false, width: SIDEBAR_DEFAULT })
  })

  it('sidebar drag widens through rAF-batched pointer moves', () => {
    const { frame } = mountFrame()
    const handles = frame.querySelectorAll('[class*="handle"]')
    drag(handles[0]!, SIDEBAR_DEFAULT, 350)
    expect(tracks(frame)[0]).toBe(350)
  })

  it('details drag widens leftward (negative dx grows the panel)', () => {
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.openDetails() })
    const handles = frame.querySelectorAll('[class*="handle"]')
    drag(handles[1]!, 1560, 1500)
    expect(tracks(frame)[1]).toBe(420)
  })

  it('drag base is the rendered (concession-clamped) width, not the preference', () => {
    // Soft floor keeps preferred details (500) while center softens — drag
    // still bases on the painted width, not a hard CENTER_MIN clamp.
    frameWidth = 1250
    const { frame, instance } = mountFrame()
    act(() => {
      instance.actions.openDetails()
      instance.actions.setDetails(500)
    })
    const detailsRendered = 500
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, detailsRendered])
    const handles = frame.querySelectorAll('[class*="handle"]')
    const detailsLeft = 1250 - detailsRendered
    drag(handles[1]!, detailsLeft, detailsLeft + 10) // shrink by 10 from the rendered width
    expect(instance.getSnapshot().details).toBe(detailsRendered - 10)
  })

  it('details column stays mounted at zero width', () => {
    const { frame, getByTestId } = mountFrame()
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
    expect(getByTestId('details-content')).toBeTruthy()
    expect(frame.hasAttribute('data-details-collapsed')).toBe(true)
  })

  it('publishes layout insets CSS contract while the details column is open', () => {
    const { instance } = mountFrame()
    const root = document.documentElement
    expect(root.hasAttribute(LAYOUT_INSET_ATTR.details)).toBe(false)
    expect(root.style.getPropertyValue(LAYOUT_INSET_CSS.details)).toBe('0px')
    act(() => { instance.actions.openDetails() })
    expect(root.hasAttribute(LAYOUT_INSET_ATTR.details)).toBe(true)
    expect(root.style.getPropertyValue(LAYOUT_INSET_CSS.details)).toMatch(/^\d+px$/)
    expect(Number.parseInt(root.style.getPropertyValue(LAYOUT_INSET_CSS.details), 10)).toBeGreaterThan(0)
    act(() => { instance.actions.closeDetails() })
    expect(root.hasAttribute(LAYOUT_INSET_ATTR.details)).toBe(false)
    expect(root.style.getPropertyValue(LAYOUT_INSET_CSS.details)).toBe('0px')
  })

  it('closed sidebar keeps its compact rail with mounted slot content and collapsed owner props', () => {
    const { frame, instance, slotCalls, getByTestId } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)).toEqual([SIDEBAR_COLLAPSED, 0])
    expect(getByTestId('sidebar-content')).toBeTruthy()
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(true)
    const lastSidebarCall = slotCalls.filter(c => c.key === 'sidebar').at(-1)!
    expect(lastSidebarCall.props).toEqual({ collapsed: true, width: SIDEBAR_COLLAPSED })
  })

  it('viewport shrink triggers the concession chain via ResizeObserver', () => {
    const { frame, instance } = mountFrame()
    act(() => {
      instance.actions.openDetails()
      instance.actions.setDetails(500)
    })
    frameWidth = 1250
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    // Soft floor keeps preferred details; center softens (not Overview).
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 500])
    frameWidth = 1920
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 500])
  })

  it('drag handles disappear for collapsed columns', () => {
    const { frame, instance } = mountFrame()
    expect(frame.querySelectorAll('[class*="handle"]')).toHaveLength(1)
    act(() => { instance.actions.openDetails() })
    expect(frame.querySelectorAll('[class*="handle"]')).toHaveLength(2)
    act(() => { instance.actions.closeDetails() })
    expect(frame.querySelectorAll('[class*="handle"]')).toHaveLength(1)
    act(() => { instance.actions.toggleSidebar() })
    expect(frame.querySelectorAll('[class*="handle"]')).toHaveLength(0)
  })
})

describe('AppFrame — narrow-viewport auto-collapse', () => {
  it('mounts collapsed below the breakpoint with no sidebar handle', () => {
    frameWidth = 980
    const { frame, slotCalls } = mountFrame()
    expect(tracks(frame)).toEqual([SIDEBAR_COLLAPSED, 0])
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(true)
    expect(slotCalls.filter(c => c.key === 'sidebar').at(-1)!.props).toEqual({ collapsed: true, width: SIDEBAR_COLLAPSED })
    expect(frame.querySelectorAll('[class*="handle"]')).toHaveLength(0)
  })

  it('narrow toggle re-expands over the squeezed center and back', () => {
    frameWidth = 980
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(false)
    expect(frame.querySelectorAll('[class*="handle"]')).toHaveLength(1)
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)).toEqual([SIDEBAR_COLLAPSED, 0])
  })

  it('a wide-closed preference re-expands at the contract default while narrow', () => {
    frameWidth = 1920
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.toggleSidebar() }) // close while wide: preference 0
    resizeWindow(980)
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
    expect(instance.getSnapshot().sidebar).toBe(0) // preference untouched
  })

  it('shrinking across the breakpoint auto-collapses; re-widening restores the drag width', () => {
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.setSidebar(400) })
    resizeWindow(980)
    expect(tracks(frame)).toEqual([SIDEBAR_COLLAPSED, 0])
    resizeWindow(1920)
    expect(tracks(frame)).toEqual([400, 0])
  })

  it('workbench frame squeeze below PHONE_MAX does not flip phone chrome', () => {
    const { frame } = mountFrame()
    expect(frame.hasAttribute('data-phone')).toBe(false)
    squeezeFrame(PHONE_MAX - 1)
    expect(frame.hasAttribute('data-phone')).toBe(false)
    expect(document.documentElement.hasAttribute('data-xrk-layout-phone')).toBe(false)
    // Center still concedes to the squeezed frame (desktop tracks, not phone full-bleed).
    expect(frame.style.gridTemplateColumns).not.toBe('minmax(0, 1fr)')
    // Closed Overview soft floor still keeps labels at 767 (>= SIDEBAR_DEFAULT+CHAT_FLOOR).
    expect(tracks(frame)[0]).toBe(SIDEBAR_DEFAULT)
    // Below the soft labeled floor the icon rail paints — still not a phone flip.
    squeezeFrame(SIDEBAR_DEFAULT + CHAT_FLOOR - 1)
    expect(frame.hasAttribute('data-phone')).toBe(false)
    expect(tracks(frame)[0]).toBe(SIDEBAR_COLLAPSED)
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(true)
  })

  it('concession-snapped rail paints icon chrome while preference stays open', () => {
    const { frame, instance, slotCalls } = mountFrame()
    act(() => { instance.actions.openDetails() })
    // Below labeled + DETAILS_MIN + CHAT_FLOOR the soft floor yields to the rail.
    squeezeFrame(SIDEBAR_DEFAULT + DETAILS_MIN + CHAT_FLOOR - 1) // 819
    expect(tracks(frame)[0]).toBe(SIDEBAR_COLLAPSED)
    expect(tracks(frame)[1]).toBeGreaterThan(0)
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(true)
    // Preference stays open — slot `collapsed` is the toggle target, not paint.
    expect(slotCalls.filter(c => c.key === 'sidebar').at(-1)!.props).toEqual({
      collapsed: false,
      width: SIDEBAR_COLLAPSED,
    })
    expect(instance.getSnapshot().sidebar).toBe(SIDEBAR_DEFAULT)
    expect(frame.querySelectorAll('[class*="handle"]')).toHaveLength(1) // details only
  })
})

describe('AppFrame — phone drawer chrome', () => {
  it('zeros in-flow tracks and shows the menu while collapsed', () => {
    frameWidth = PHONE_MAX - 1
    const { frame, slotCalls, getByLabelText } = mountFrame()
    expect(frame.hasAttribute('data-phone')).toBe(true)
    expect(frame.style.gridTemplateColumns).toBe('minmax(0, 1fr)')
    expect(tracks(frame)).toEqual([0, 0])
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(true)
    expect(getByLabelText('Open sidebar')).toBeTruthy()
    expect(getByLabelText('Status')).toBeTruthy()
    expect(slotCalls.filter(c => c.key === 'sidebar').at(-1)!.props).toEqual({
      collapsed: false,
      width: SIDEBAR_DEFAULT,
    })
    expect(frame.querySelectorAll('[class*="handle"]')).toHaveLength(0)
  })

  it('entering phone parks an open Overview so chat stays full-bleed; widen restores', () => {
    const { frame, instance, getByLabelText, queryByLabelText } = mountFrame()
    act(() => { instance.actions.openDetails() })
    expect(frame.hasAttribute('data-details-collapsed')).toBe(false)
    resizeWindow(PHONE_MAX - 1)
    expect(frame.hasAttribute('data-phone')).toBe(true)
    expect(frame.hasAttribute('data-details-collapsed')).toBe(true)
    expect(getByLabelText('Open sidebar')).toBeTruthy()
    expect(getByLabelText('Status')).toBeTruthy()
    expect(queryByLabelText('Close sidebar')).toBeNull()
    resizeWindow(1920)
    expect(frame.hasAttribute('data-phone')).toBe(false)
    expect(frame.hasAttribute('data-details-collapsed')).toBe(false)
  })

  it('phone Status chrome opens the details sheet', () => {
    frameWidth = 390
    const { frame, getByLabelText, queryByLabelText } = mountFrame()
    expect(document.documentElement.hasAttribute('data-xrk-layout-status')).toBe(true)
    act(() => { getByLabelText('Status').click() })
    expect(frame.hasAttribute('data-details-collapsed')).toBe(false)
    expect(queryByLabelText('Status')).toBeNull()
    expect(queryByLabelText('Open sidebar')).toBeNull()
  })

  it('hides phone Status chrome on a blank Session', () => {
    frameWidth = 390
    selectedSessionBlank.current = true
    const { queryByLabelText, getByLabelText } = mountFrame()
    expect(queryByLabelText('Status')).toBeNull()
    expect(getByLabelText('Open sidebar')).toBeTruthy()
    expect(document.documentElement.hasAttribute('data-xrk-layout-status')).toBe(false)
  })

  it('toggle opens a drawer over full-bleed center without growing grid tracks', () => {
    frameWidth = 390
    const { frame, instance, queryByLabelText, getByLabelText } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    expect(frame.style.gridTemplateColumns).toBe('minmax(0, 1fr)')
    expect(tracks(frame)).toEqual([0, 0])
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(false)
    expect(queryByLabelText('Open sidebar')).toBeNull()
    expect(getByLabelText('Close sidebar')).toBeTruthy()
    act(() => { getByLabelText('Close sidebar').click() })
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(true)
  })

  it('details open as a sheet without taking a grid track', () => {
    frameWidth = 390
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.openDetails() })
    expect(frame.style.gridTemplateColumns).toBe('minmax(0, 1fr)')
    expect(tracks(frame)).toEqual([0, 0])
    expect(frame.hasAttribute('data-details-collapsed')).toBe(false)
  })

  it('opening details while the drawer is open closes the drawer', () => {
    frameWidth = 390
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(false)
    act(() => { instance.actions.openDetails() })
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(true)
    expect(frame.hasAttribute('data-details-collapsed')).toBe(false)
  })

  it('Escape closes the drawer, then the details sheet', () => {
    frameWidth = 390
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(true)
    act(() => { instance.actions.openDetails() })
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(frame.hasAttribute('data-details-collapsed')).toBe(true)
  })

  it('changing the current session closes an open drawer', () => {
    frameWidth = 390
    const { frame, instance, rerenderFrame } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(false)
    selectedSession.current = 's-other' as SessionId
    act(() => { rerenderFrame() })
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(true)
  })

  it('drag-left on the drawer beyond the threshold closes it', () => {
    frameWidth = 390
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    const drawer = frame.querySelector('[class*="sidebarCol"]') as HTMLElement
    act(() => {
      drawer.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 7, clientX: 200, clientY: 120, button: 0, bubbles: true }))
      drawer.dispatchEvent(new PointerEvent('pointermove', { pointerId: 7, clientX: 120, clientY: 122, bubbles: true }))
      drawer.dispatchEvent(new PointerEvent('pointerup', { pointerId: 7, clientX: 110, clientY: 122, bubbles: true }))
    })
    expect(frame.hasAttribute('data-sidebar-collapsed')).toBe(true)
  })
})

describe('AppFrame — guard branches', () => {
  it('swallows Alt+←/→ even when there is no subagent target to cycle to', () => {
    mountFrame()
    const left = new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, cancelable: true })
    act(() => { window.dispatchEvent(left) })
    expect(left.defaultPrevented).toBe(true)
    const right = new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, cancelable: true })
    act(() => { window.dispatchEvent(right) })
    expect(right.defaultPrevented).toBe(true)
  })

  it('pointer moves without capture are ignored (no width write)', () => {
    const { frame, instance } = mountFrame()
    const handle = frame.querySelectorAll('[class*="handle"]')[0]!
    const before = instance.getSnapshot().sidebar
    // Move + up without a preceding pointerdown: hasPointerCapture is false.
    act(() => {
      handle.dispatchEvent(new PointerEvent('pointermove', { pointerId: 9, clientX: 500, bubbles: true }))
      vi.advanceTimersByTime(20)
      handle.dispatchEvent(new PointerEvent('pointerup', { pointerId: 9, clientX: 500, bubbles: true }))
    })
    expect(instance.getSnapshot().sidebar).toBe(before)
  })

  it('lostpointercapture clears frame data-dragging (capture drop without pointerup)', async () => {
    const { frame } = mountFrame()
    const handle = frame.querySelectorAll('[class*="handle"]')[0]! as HTMLElement
    act(() => {
      handle.dispatchEvent(new PointerEvent('pointerdown', {
        pointerId: 11,
        clientX: SIDEBAR_DEFAULT,
        bubbles: true,
      }))
    })
    expect(frame.hasAttribute('data-dragging')).toBe(true)
    expect(handle.hasAttribute('data-dragging')).toBe(true)
    // Simulate OS dropping capture without a pointerup reaching the handle.
    act(() => {
      handle.dispatchEvent(new PointerEvent('lostpointercapture', {
        pointerId: 11,
        bubbles: true,
      }))
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(frame.hasAttribute('data-dragging')).toBe(false)
    expect(handle.hasAttribute('data-dragging')).toBe(false)
  })

  it('two moves inside one frame coalesce through the pending rAF', () => {
    const { frame, instance } = mountFrame()
    const handle = frame.querySelectorAll('[class*="handle"]')[0]!
    act(() => { handle.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: SIDEBAR_DEFAULT, bubbles: true })) })
    act(() => {
      // Two moves before the frame flushes: the second must ride the pending
      // rAF (frame.current ??= guard), and the flush sees the latest x.
      handle.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 320, bubbles: true }))
      handle.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 340, bubbles: true }))
      vi.advanceTimersByTime(20)
    })
    act(() => { handle.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 340, bubbles: true })) })
    expect(instance.getSnapshot().sidebar).toBe(340)
  })

  it('pointerup with a pending rAF cancels it and commits the final position', () => {
    const { frame, instance } = mountFrame()
    const handle = frame.querySelectorAll('[class*="handle"]')[0]!
    act(() => { handle.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: SIDEBAR_DEFAULT, bubbles: true })) })
    act(() => {
      handle.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 360, bubbles: true }))
      // No timer advance: the rAF is still pending when pointerup arrives.
      handle.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 360, bubbles: true }))
    })
    expect(instance.getSnapshot().sidebar).toBe(360)
  })

  it('zero-width resize reports are ignored (display:none window)', () => {
    const { frame } = mountFrame()
    frameWidth = 0
    act(() => { fireResize?.(); vi.advanceTimersByTime(20) })
    // Track template still reflects the last non-zero viewport.
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 0])
  })
})

describe('AppFrame — unmount with an in-flight resize frame', () => {
  it('cancels the pending rAF on unmount (no post-unmount setState)', () => {
    const { unmount } = mountFrame()
    frameWidth = 800
    act(() => { fireResize?.() }) // rAF scheduled, NOT flushed
    unmount()
    // Flushing after unmount must be a no-op (the frame was cancelled).
    expect(() => { vi.advanceTimersByTime(20) }).not.toThrow()
  })

  it('double resize inside one frame rides the pending rAF (??= guard)', () => {
    const { frame, instance } = mountFrame()
    act(() => {
      instance.actions.openDetails()
      instance.actions.setDetails(500)
    })
    frameWidth = 1250
    act(() => { fireResize?.(); fireResize?.(); vi.advanceTimersByTime(20) })
    expect(tracks(frame)).toEqual([SIDEBAR_DEFAULT, 500])
  })
})
