// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useEffect, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { SettingsRootComponentProps } from '../src/client/shell-contract.ts'
import { SettingsRoot } from '../src/client/SettingsRoot.tsx'
import { en, type SettingsKey } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  delete (globalThis as { xrkDesktop?: unknown }).xrkDesktop
  window.location.hash = ''
  const appRoot = document.getElementById('root')
  if (appRoot !== null) appRoot.inert = false
})

type Row = { id: string; order: number; label: string }
type Step = { id: string; order: number }

/** Slot-content stand-ins: the shell renders whatever the seats contribute. */
const SEAT_CONTENT: Record<string, string> = {
  'settings.trigger': 'Settings',
  'settings.header': 'Settings Title',
  'settings.action': 'Open configuration file',
  'settings.close': 'Close',
}

type ConnectionSnapshot = Parameters<Parameters<SettingsRootComponentProps['useConnectionState']>[0]>[0]
type ConnectionPhaseSnapshot = Parameters<Parameters<SettingsRootComponentProps['useConnectionPhase']>[0]>[0]

const t: SettingsRootComponentProps['t'] = (key, params) => {
  let text: string = en[key as SettingsKey]
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.replaceAll(`{${name}}`, String(value))
    }
  }
  return text
}

function mount(options: {
  wide?: boolean
  connectionState?: ConnectionSnapshot
  connectionPhase?: ConnectionPhaseSnapshot
  sessionsPhase?: 'pending' | 'ready'
  onboardingActive?: boolean
  rows?: Row[]
  steps?: Step[]
} = {}) {
  const {
    wide = true,
    onboardingActive = true,
    sessionsPhase = 'ready',
    rows = [
      { id: 'general', order: 0, label: 'General' },
      { id: 'models', order: 10, label: 'Models' },
      { id: 'agent-presets', order: 20, label: 'Agent presets' },
    ],
    steps = [
      { id: 'welcome', order: -100 },
      { id: 'credential', order: 0 },
    ],
  } = options
  // Mutable row source standing in for the bound useSections hook; bump()
  // plays a ledger change through the same observable contract.
  let current = rows
  // Default connected unless the caller explicitly passes connectionState
  // (including `undefined` for first-boot chrome).
  let currentConnectionState: ConnectionSnapshot =
    'connectionState' in options ? options.connectionState : 'connected'
  let currentConnectionPhase: ConnectionPhaseSnapshot =
    'connectionPhase' in options ? options.connectionPhase : undefined
  const listeners = new Set<() => void>()
  const connectionListeners = new Set<() => void>()
  const phaseListeners = new Set<() => void>()
  const reconnect = vi.fn()
  let openSection: ((id: string) => void) | undefined
  const renderSlot = vi.fn(
    ((key: string, _owner: unknown, opts?: { only?: string }) => {
      if (key === 'settings.section') return <div data-testid={`section-${opts?.only ?? 'all'}`} />
      return SEAT_CONTENT[key]
    }) as SettingsRootComponentProps['renderSlot'],
  )
  const useSessions = ((select: (state: unknown) => unknown) => select(onboardingActive
    ? { phase: sessionsPhase, current: undefined, byId: {} }
    : {
      phase: sessionsPhase,
      current: 'active-session',
      byId: { 'active-session': { blank: false } },
    })) as never
  const unusedHook = (() => { throw new Error('unused by SettingsRoot') }) as never
  const props: SettingsRootComponentProps = {
    useSessions,
    useWorkspaces: unusedHook,
    wide,
    reconnect,
    bindOpenSection: (next) => {
      openSection = next
      return () => {
        if (openSection === next) openSection = undefined
      }
    },
    t,
    useConnectionState: (select) => {
      const [, force] = useState(0)
      useEffect(() => {
        const listener = () => { force(n => n + 1) }
        connectionListeners.add(listener)
        return () => { connectionListeners.delete(listener) }
      }, [])
      return select(currentConnectionState)
    },
    useConnectionPhase: (select) => {
      const [, force] = useState(0)
      useEffect(() => {
        const listener = () => { force(n => n + 1) }
        phaseListeners.add(listener)
        return () => { phaseListeners.delete(listener) }
      }, [])
      return select(currentConnectionPhase)
    },
    useOnboardingSteps: select => select(steps),
    useHostVersion: select => select('0.7.0-test'),
    useSections: (select) => {
      const [, force] = useState(0)
      useEffect(() => {
        const listener = () => { force(n => n + 1) }
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      }, [])
      return select(current)
    },
    renderSlot,
  }
  const view = render(<SettingsRoot {...props} />)
  const bump = (next: Row[]) => {
    act(() => {
      current = next
      for (const fn of [...listeners]) fn()
    })
  }
  const setConnectionState = (next: typeof currentConnectionState) => {
    act(() => {
      currentConnectionState = next
      for (const fn of [...connectionListeners]) fn()
    })
  }
  const setConnectionPhase = (next: typeof currentConnectionPhase) => {
    act(() => {
      currentConnectionPhase = next
      for (const fn of [...phaseListeners]) fn()
    })
  }
  return {
    view,
    renderSlot,
    bump,
    listeners,
    reconnect,
    setConnectionState,
    setConnectionPhase,
    openSection: (id: string) => {
      if (openSection === undefined) throw new Error('openSection unbound')
      act(() => { openSection!(id) })
    },
  }
}

function openPanel() {
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
}

describe('SettingsRoot trigger', () => {
  it('names the Settings trigger (aria-label) even when the seat paints visible text', () => {
    const { renderSlot } = mount()
    const trigger = screen.getByRole('button', { name: 'Settings' })
    // Always label: English collapse / icon-only seats must stay named.
    expect(trigger.getAttribute('aria-label')).toBe('Settings')
    expect(renderSlot).toHaveBeenCalledWith('settings.trigger', { wide: true })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(trigger)
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Settings', expanded: true })).toBeTruthy()
  })

  it('hands the rail state to the trigger seat', () => {
    const { renderSlot } = mount({ wide: false })
    expect(renderSlot).toHaveBeenCalledWith('settings.trigger', { wide: false })
  })

  it('names the rail trigger Settings when the seat paints only an icon', () => {
    mount({ wide: false })
    const trigger = screen.getByRole('button', { name: 'Settings' })
    expect(trigger.getAttribute('aria-label')).toBe('Settings')
  })

  it('stamps the rail class on the trigger (keeps max-width from crushing the 36px box)', () => {
    mount({ wide: false })
    const trigger = screen.getByRole('button', { name: 'Settings' })
    // Wide foot uses max-width: calc(100% - 4.5rem); without .rail that clamps
    // to 0 in the 36px column and left-aligns the overflowing gear.
    expect(trigger.className.split(/\s+/).some((c) => /rail/i.test(c))).toBe(true)
  })

  it('inerts #root while the settings dialog is open', async () => {
    let appRoot = document.getElementById('root')
    if (appRoot === null) {
      appRoot = document.createElement('div')
      appRoot.id = 'root'
      document.body.appendChild(appRoot)
    }
    appRoot.inert = false
    mount()
    openPanel()
    expect(appRoot.inert).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    // Inert clears only after the exit latch unmounts the panel.
    await waitFor(() => { expect(appRoot.inert).toBe(false) })
  })

  it('opens Models from a #/models deep link', () => {
    window.location.hash = '#/models'
    mount()
    const dialog = screen.getByRole('dialog')
    expect(dialog).toBeTruthy()
    // DSH / deep-whale skins gate Settings chrome on this attr.
    expect(dialog.getAttribute('data-shortcut-modal')).toBe('settings')
    expect(screen.getByRole('button', { name: 'Models', current: true })).toBeTruthy()
    window.location.hash = ''
  })

  it('clears a settings deep-link hash when the panel closes', async () => {
    window.location.hash = '#/models'
    mount()
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(window.location.hash).toBe('')
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  })

  it('shows retry progress and a two-second recovery confirmation', () => {
    vi.useFakeTimers()
    const mounted = mount()
    expect(screen.queryByRole('button', { name: 'Connecting, restart now' })).toBeNull()

    mounted.setConnectionState('reconnecting')
    mounted.setConnectionPhase('retry:backoff')
    const indicator = screen.getByRole('button', { name: 'Connecting, restart now' })
    expect(indicator.textContent).toContain('Waiting to retry')
    expect(indicator.className).toContain('progress')
    expect(indicator.hasAttribute('title')).toBe(false)
    expect(indicator.querySelector('svg')).toBeTruthy()
    fireEvent.click(indicator)
    expect(mounted.reconnect).toHaveBeenCalledOnce()

    mounted.setConnectionState('connected')
    mounted.setConnectionPhase(undefined)
    expect(screen.getByRole('status', { name: 'Connected' })).toBeTruthy()
    act(() => { vi.advanceTimersByTime(1_999) })
    expect(screen.getByRole('status', { name: 'Connected' })).toBeTruthy()
    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('shows a disconnected chip on retry:halted (not a spinner) and reconnects once', () => {
    // Desktop sticky Host fail: Face parks on retry:halted. Settings must show
    // outage chrome (warning / reconnect), not the forever "Starting host" spinner.
    const mounted = mount({
      connectionState: 'reconnecting',
      connectionPhase: 'retry:halted',
    })
    expect(screen.queryByRole('button', { name: 'Connecting, restart now' })).toBeNull()
    const indicator = screen.getByRole('button', { name: 'Disconnected, reconnect now' })
    expect(indicator.getAttribute('data-phase')).toBe('disconnected')
    expect(indicator.className).toContain('warning')
    expect(indicator.className).not.toContain('progress')
    expect(indicator.textContent).toContain('Disconnected')
    expect(indicator.textContent).not.toContain('Starting host')
    expect(indicator.textContent).not.toContain('Waiting to retry')
    fireEvent.click(indicator)
    expect(mounted.reconnect).toHaveBeenCalledOnce()
  })

  it('shows first-boot connecting chrome with handshake phase labels', () => {
    const mounted = mount({
      connectionState: undefined,
      connectionPhase: 'handshake:describe',
    })
    const indicator = screen.getByRole('button', { name: 'Connecting, restart now' })
    expect(indicator.textContent).toContain('Contacting host')
    expect(indicator.className).toContain('progress')
    mounted.setConnectionPhase('handshake:streams')
    expect(screen.getByRole('button', { name: 'Connecting, restart now' }).textContent)
      .toContain('Opening event streams')
  })

  it('keeps the spinner while the session list is still pending after wire connect', () => {
    mount({
      connectionState: 'connected',
      sessionsPhase: 'pending',
    })
    const indicator = screen.getByRole('button', { name: 'Connecting, restart now' })
    expect(indicator.textContent).toContain('Loading sessions')
    expect(indicator.className).toContain('progress')
  })

  it('keeps the reconnect indicator out of the collapsed rail', () => {
    mount({ wide: false, connectionState: 'reconnecting' })
    expect(screen.queryByRole('button', { name: 'Connecting, restart now' })).toBeNull()
  })

  it('shows the Desktop update chip in the Host reconnect slot, then yields to reconnect chrome', async () => {
    ;(globalThis as { xrkDesktop?: unknown }).xrkDesktop = {
      version: async () => '0.5.13',
      updates: {
        check: vi.fn(),
        snapshot: async () => ({ phase: 'available' as const, version: '0.5.14' }),
        install: vi.fn(),
        subscribe: () => () => undefined,
      },
    }
    const mounted = mount()
    expect(await screen.findByRole('button', { name: 'Update 0.5.14' })).toBeTruthy()
    mounted.setConnectionState('reconnecting')
    expect(screen.queryByRole('button', { name: 'Update 0.5.14' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Connecting, restart now' })).toBeTruthy()
  })
})

describe('SettingsPanel chrome seats', () => {
  it('names the dialog via aria-labelledby pointing at the header seat node', () => {
    mount()
    openPanel()
    const dialog = screen.getByRole('dialog')
    const titleId = dialog.getAttribute('aria-labelledby')!
    expect(titleId).toBeTruthy()
    const title = document.getElementById(titleId)!
    expect(title.textContent).toBe('Settings Title')
    expect(screen.getByRole('dialog', { name: 'Settings Title' })).toBeTruthy()
  })

  it('names the close button through the visually-hidden close seat text', () => {
    mount()
    openPanel()
    const close = screen.getByRole('button', { name: 'Close' })
    expect(close.hasAttribute('aria-label')).toBe(false)
    expect(close.textContent).toContain('Close')
  })

  it('renders header actions before the shell-owned close control', () => {
    const { renderSlot } = mount()
    openPanel()
    expect(screen.getByText('Open configuration file')).toBeTruthy()
    expect(renderSlot).toHaveBeenCalledWith('settings.action', {})
  })
})

describe('SettingsPanel close paths', () => {
  it('closes via the header button', async () => {
    mount()
    openPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(document.querySelector('[data-state="closing"]')).not.toBeNull()
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  })

  it('closes via a mask click', async () => {
    mount()
    openPanel()
    const dialog = screen.getByRole('dialog')
    fireEvent.click(dialog.parentElement!.firstElementChild!)
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  })

  it('closes via document-level Escape and unhooks the listener with the panel', async () => {
    mount()
    openPanel()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    // Ignored while closed (listener removed with the panel) and non-Escape
    // keys are ignored while open.
    fireEvent.keyDown(document, { key: 'Escape' })
    openPanel()
    fireEvent.keyDown(document, { key: 'Enter' })
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('Escape still closes when a non-modal role=dialog popover is also mounted', async () => {
    // Phone Face keeps StatsLine / ContextMeter / BossStatusSheet as
    // role=dialog without aria-modal. The old guard counted every dialog and
    // swallowed Escape — Android back then needed a second press to dismiss.
    const popover = document.createElement('div')
    popover.setAttribute('role', 'dialog')
    popover.setAttribute('aria-modal', 'false')
    popover.setAttribute('aria-label', 'stats')
    document.body.append(popover)
    try {
      mount()
      openPanel()
      expect(document.querySelectorAll('[role="dialog"]').length).toBeGreaterThan(1)
      fireEvent.keyDown(document, { key: 'Escape' })
      await waitFor(() => {
        expect(document.querySelector('[data-shortcut-modal="settings"]')).toBeNull()
      })
      expect(popover.isConnected).toBe(true)
    } finally {
      popover.remove()
    }
  })

  it('Escape defers while another aria-modal dialog is open', () => {
    mount()
    openPanel()
    const nested = document.createElement('div')
    nested.setAttribute('role', 'dialog')
    nested.setAttribute('aria-modal', 'true')
    nested.setAttribute('aria-label', 'Confirm delete')
    document.body.append(nested)
    try {
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(document.querySelector('[data-shortcut-modal="settings"]')).not.toBeNull()
    } finally {
      nested.remove()
    }
  })

  it('lands focus on the close button when the dialog opens', () => {
    mount()
    openPanel()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }))
  })

  it('scrolls a focused control inside .options into view (B-10 / H4)', () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    mount()
    openPanel()
    const options = screen.getByRole('dialog').querySelector('[class*="options"]')
    expect(options).not.toBeNull()
    const probe = document.createElement('button')
    probe.type = 'button'
    probe.textContent = 'probe'
    options!.append(probe)
    scrollIntoView.mockClear()
    probe.focus()
    expect(document.activeElement).toBe(probe)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
  })

  it('returns focus to the Settings trigger when the dialog closes', async () => {
    mount()
    const trigger = screen.getByRole('button', { name: 'Settings' })
    openPanel()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(document.activeElement).toBe(trigger)
  })
})

describe('SettingsPanel navigation', () => {
  it('projects rows, marks the first active, and renders only that section', () => {
    mount()
    openPanel()
    expect(screen.getByRole('button', { name: 'General' }).getAttribute('aria-current')).toBe('true')
    expect(screen.getByRole('button', { name: 'Models' }).getAttribute('aria-current')).toBeNull()
    expect(screen.getByTestId('section-general')).toBeTruthy()
    expect(screen.queryByTestId('section-models')).toBeNull()
  })

  it('picks a distinct glyph per known section id and falls back to the gear', () => {
    mount({
      rows: [
        { id: 'general', order: 0, label: 'General' },
        { id: 'models', order: 10, label: 'Models' },
        { id: 'agent-presets', order: 20, label: 'Agent presets' },
        { id: 'contributed', order: 40, label: 'Contributed' },
      ],
    })
    openPanel()
    // Glyphs carry no id of their own, so the drawn paths are what tells them apart.
    const glyphs = ['General', 'Models', 'Agent presets', 'Contributed']
      .map(name => screen.getByRole('button', { name }).querySelector('svg')?.innerHTML)

    expect(glyphs.every(glyph => glyph !== undefined && glyph !== '')).toBe(true)
    // Known ids get their own glyph; an unknown section shares the gear with General.
    expect(new Set(glyphs.slice(0, 3)).size).toBe(3)
    expect(glyphs[3]).toBe(glyphs[0])
  })

  it('keeps Plugins off the gear nav and opens it as a home panel via openSection', () => {
    const { openSection } = mount({
      onboardingActive: false,
      rows: [
        { id: 'general', order: 0, label: 'General' },
        { id: 'plugins', order: 15, label: 'Plugins' },
        { id: 'models', order: 20, label: 'Models' },
      ],
    })
    openPanel()
    expect(screen.queryByRole('button', { name: 'Plugins' })).toBeNull()
    expect(screen.getByRole('button', { name: 'General' })).toBeTruthy()
    openSection('plugins')
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'General' })).toBeNull()
    expect(screen.getByTestId('section-plugins')).toBeTruthy()
    expect(screen.getByText('Plugins')).toBeTruthy()
  })

  it('keeps the Plugins home close control tappable under a narrow phone viewport', async () => {
    const { openSection } = mount({
      onboardingActive: false,
      rows: [
        { id: 'general', order: 0, label: 'General' },
        { id: 'plugins', order: 15, label: 'Plugins' },
      ],
    })
    // jsdom has no real layout engine; stamp the phone media query + safe-area
    // tokens the thin shell injects so the homeMode header CSS path is active.
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: (query: string) => ({
        matches: query.includes('max-width: 767px'),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    })
    // Same path as Settings .nav: rely on --ds-safe-top (Flutter), not a 48px floor.
    document.documentElement.style.setProperty('--ds-safe-top', '24px')
    openSection('plugins')
    const dialog = screen.getByRole('dialog')
    expect(dialog.className).toMatch(/homePanel/)
    const close = screen.getByRole('button', { name: 'Close' })
    expect(close).toBeTruthy()
    fireEvent.click(close)
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  })

  it('switches the rendered section on nav click', () => {
    mount()
    openPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Models' }))
    expect(screen.getByRole('button', { name: 'Models' }).getAttribute('aria-current')).toBe('true')
    expect(screen.getByTestId('section-models')).toBeTruthy()
    expect(screen.queryByTestId('section-general')).toBeNull()
  })

  it('mounts onboarding steps in order and transfers ownership only on completion', () => {
    const { renderSlot } = mount()
    const first = renderSlot.mock.calls.find(call => call[0] === 'settings.onboarding')
    expect(first?.[1]).toMatchObject({ stepId: 'welcome' })
    expect(first?.[2]).toEqual({ only: 'welcome' })
    act(() => {
      (first?.[1] as { complete: () => void }).complete()
      ;(first?.[1] as { complete: () => void }).complete()
    })
    const onboardingCalls = renderSlot.mock.calls.filter(call => call[0] === 'settings.onboarding')
    const second = onboardingCalls.at(-1)
    expect(second?.[1]).toMatchObject({ stepId: 'credential' })
    expect(second?.[2]).toEqual({ only: 'credential' })

    act(() => {
      (second?.[1] as { openSection: (id: string) => void }).openSection('models')
    })
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByTestId('section-models')).toBeTruthy()

    cleanup()
    const inactive = mount({ onboardingActive: false }).renderSlot.mock.calls
      .filter(call => call[0] === 'settings.onboarding')
    expect(inactive).toHaveLength(0)
  })

  it('paints no takeover chrome of its own around the mounted step', () => {
    // The chrome (mask, opaque stage, #root inert) belongs to the step via
    // the step-owned dialog surface — a mounted-but-deciding step that
    // renders null must show and block nothing (the reload white-flash fix;
    // onboarding-surface.spec.tsx pins the primitive's half).
    const appRoot = document.createElement('div')
    appRoot.id = 'root'
    document.body.append(appRoot)
    const { view } = mount()
    expect(view.container.querySelector('[class*="onboarding"]')).toBeNull()
    expect(document.body.querySelector('[class*="onboarding"]')).toBeNull()
    expect(appRoot.inert).not.toBe(true)
    view.unmount()
    appRoot.remove()
  })

  it('falls back to the first row when the active entry unregisters', () => {
    const { bump } = mount()
    openPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Models' }))
    bump([{ id: 'general', order: 0, label: 'General' }])
    expect(screen.queryByRole('button', { name: 'Models' })).toBeNull()
    expect(screen.getByTestId('section-general')).toBeTruthy()
  })

  it('renders an empty content column when the ledger is empty', () => {
    const { renderSlot } = mount({ rows: [] })
    openPanel()
    expect(screen.getByRole('dialog')).toBeTruthy()
    const sectionCalls = renderSlot.mock.calls.filter(c => c[0] === 'settings.section')
    expect(sectionCalls).toHaveLength(0)
  })

  it('drops the ledger subscription on unmount', () => {
    const { view, listeners } = mount()
    expect(listeners.size).toBe(1)
    view.unmount()
    expect(listeners.size).toBe(0)
  })
})
