// @vitest-environment jsdom
/**
 * What the section and its cards show: the empty line when no plugin
 * contributed one, a card that renders nothing while its namespace is
 * unavailable, and the save footer that decides when staged edits are written.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@xrkseek/client-web-react'
import { createSnapshotStore } from '@xrkseek/client-runtime/client'
import { AgentLoopCard } from '../src/client/AgentLoopCard.tsx'
import type { AgentLoopCardProps } from '../src/client/AgentLoopCard.tsx'
import { BashCard } from '../src/client/BashCard.tsx'
import type { BashCardProps } from '../src/client/BashCard.tsx'
import { ConfigurablePluginsTab } from '../src/client/ConfigurablePluginsTab.tsx'
import type { ConfigurablePluginsTabProps } from '../src/client/ConfigurablePluginsTab.tsx'
import { PluginsSettingsSection } from '../src/client/PluginsSettingsSection.tsx'
import type { PluginsSettingsSectionProps, PluginsSettingsTabEntry } from '../src/client/PluginsSettingsSection.tsx'
import { McpCard } from '../src/client/McpCard.tsx'
import type { McpCardProps } from '../src/client/McpCard.tsx'
import { WorkspaceInjectCard } from '../src/client/WorkspaceInjectCard.tsx'
import type { WorkspaceInjectCardProps } from '../src/client/WorkspaceInjectCard.tsx'
import type { AgentLoopCardState } from '../src/client/agent-loop-card-controller.ts'
import type { BashCardState } from '../src/client/bash-card-controller.ts'
import type { CardFieldState, CardShell } from '../src/client/card-form.ts'
import type { ConfigurablePluginsTabState } from '../src/client/tab-store.ts'
import type { McpCardState } from '../src/client/mcp-card-controller.ts'
import type { WorkspaceInjectCardState } from '../src/client/workspace-inject-card-controller.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const t = (key: keyof typeof en) => en[key]

/** A settled form: nothing staged, everything served. */
const settled: CardShell = {
  available: true,
  writable: true,
  dirty: false,
  invalid: false,
  saving: false,
  failed: false,
}

/** One control's state, defaulting to an inherited value. */
function field(text: string, rest: Partial<CardFieldState> = {}): CardFieldState {
  return { text, overridden: false, invalid: false, ...rest }
}

function cardActions() {
  return { edit: vi.fn(), resetField: vi.fn(), save: vi.fn(), discard: vi.fn() }
}

function renderSection(rows: readonly PluginsSettingsTabEntry[]) {
  const props = {
    t,
    useTabs: (selector: (value: readonly PluginsSettingsTabEntry[]) => unknown) => selector(rows),
    renderSlot: (_name: string, _owner: unknown, options: { only?: string }) => (
      <span>{options.only}</span>
    ),
  } as unknown as PluginsSettingsSectionProps
  render(<PluginsSettingsSection {...props} />)
}

/**
 * Render the tab over the namespaces it was told to dispatch, with `cards`
 * standing in for the slot ledger: a key it names renders that text, and one
 * it does not renders nothing, exactly as an unclaimed key does.
 */
function renderConfigurable(namespaces: string[], cards: Record<string, string> = {}, loaded = true) {
  const store = createSnapshotStore<ConfigurablePluginsTabState>({ loaded, namespaces })
  const props = {
    t,
    useConfigurablePlugins: bindSnapshotSelector(store),
    renderSlot: (_name: string, _owner: object, opts?: { entryKey?: string }) => {
      const card = opts?.entryKey === undefined ? undefined : cards[opts.entryKey]
      return card === undefined ? null : <li>{card}</li>
    },
  } as unknown as ConfigurablePluginsTabProps
  render(<ConfigurablePluginsTab {...props} />)
}

function renderBash(state: Partial<BashCardState> = {}) {
  const store = createSnapshotStore<BashCardState>({
    ...settled,
    backend: field('auto'),
    timeoutMs: field('60000'),
    maxOutputBytes: field('64000'),
    foregroundYieldMs: field('30000'),
    ...state,
  })
  const actions = cardActions()
  const props = { ...actions, t, useBashCard: bindSnapshotSelector(store) } as unknown as BashCardProps
  render(<BashCard {...props} />)
  return actions
}

describe('PluginsSettingsSection', () => {
  it('says so when no plugin contributed a tab', () => {
    renderSection([])

    expect(screen.getByText(en.empty)).toBeTruthy()
    expect(screen.queryByRole('tab')).toBeNull()
  })

  it('defaults to the first ordered tab and mounts another only after selection', () => {
    renderSection([
      { id: 'configurable', order: 0, label: en.configurableTab },
      { id: 'all', order: 10, label: 'Plugin list' },
    ])

    const configurable = screen.getByRole('tab', { name: en.configurableTab })
    const all = screen.getByRole('tab', { name: 'Plugin list' })
    expect(configurable.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('configurable')).toBeTruthy()
    expect(screen.queryByText('all')).toBeNull()

    fireEvent.click(all)
    expect(all.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('all')).toBeTruthy()
    expect(screen.getByText('configurable').closest('[role="tabpanel"]')).toHaveProperty('hidden', true)

    fireEvent.click(configurable)
    expect(configurable.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('all').closest('[role="tabpanel"]')).toHaveProperty('hidden', true)
  })

  it('leads with its intro (dialog already titles the page)', () => {
    renderSection([{ id: 'configurable', order: 0, label: en.configurableTab }])

    expect(screen.queryByRole('heading', { name: en.title })).toBeNull()
    expect(screen.getByText(en.intro)).toBeTruthy()
  })

  it('moves focus and selection with standard horizontal tab keys', () => {
    renderSection([
      { id: 'configurable', order: 0, label: en.configurableTab },
      { id: 'all', order: 10, label: 'Plugin list' },
      { id: 'diagnostics', order: 20, label: 'Diagnostics' },
    ])

    const configurable = screen.getByRole('tab', { name: en.configurableTab })
    const all = screen.getByRole('tab', { name: 'Plugin list' })
    const diagnostics = screen.getByRole('tab', { name: 'Diagnostics' })
    expect(configurable.getAttribute('tabindex')).toBe('0')
    expect(all.getAttribute('tabindex')).toBe('-1')

    configurable.focus()
    fireEvent.keyDown(configurable, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(all)
    expect(all.getAttribute('aria-selected')).toBe('true')

    fireEvent.keyDown(all, { key: 'End' })
    expect(document.activeElement).toBe(diagnostics)
    fireEvent.keyDown(diagnostics, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(configurable)
    fireEvent.keyDown(configurable, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(diagnostics)
    fireEvent.keyDown(diagnostics, { key: 'Home' })
    expect(document.activeElement).toBe(configurable)

    fireEvent.keyDown(configurable, { key: 'Escape' })
    expect(document.activeElement).toBe(configurable)
    expect(configurable.getAttribute('aria-selected')).toBe('true')
  })
})

describe('ConfigurablePluginsTab', () => {
  it('says so when no plugin contributed a card', () => {
    renderConfigurable([], { bash: 'bash' })

    expect(screen.getByText(en.empty)).toBeTruthy()
    expect(screen.queryByText('bash')).toBeNull()
  })

  it('withholds the empty line until the Host has answered once', () => {
    // An unanswered read is not the statement that this deployment configures
    // no plugin; saying it anyway would flash a wrong answer on every open.
    renderConfigurable([], { bash: 'bash' }, false)

    expect(screen.queryByText(en.empty)).toBeNull()
  })

  it('dispatches one card per namespace, keyed by it', () => {
    renderConfigurable(['bash', 'agent-loop'], { bash: 'bash', 'agent-loop': 'loop' })

    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['bash', 'loop'])
    expect(screen.queryByText(en.empty)).toBeNull()
  })
})

describe('BashCard', () => {
  it('renders nothing while its namespace is unavailable', () => {
    const { container } = render(<div />)
    renderBash({ available: false })

    expect(container.textContent).toBe('')
    expect(screen.queryByText(en.bashTitle)).toBeNull()
  })

  it('shows the plugin and reveals its fields only once expanded', () => {
    renderBash()
    expect(screen.getByText(en.bashTitle)).toBeTruthy()
    expect(screen.queryByLabelText(en.bashTimeoutMs)).toBeNull()

    fireEvent.click(screen.getByText(en.bashTitle))

    expect(screen.getByLabelText(en.bashTimeoutMs)).toBeTruthy()
    expect(screen.getByLabelText(en.bashMaxOutputBytes)).toBeTruthy()
  })

  it('stages an edit instead of writing it', () => {
    const actions = renderBash()
    fireEvent.click(screen.getByText(en.bashTitle))

    fireEvent.change(screen.getByLabelText(en.bashTimeoutMs), { target: { value: '9000' } })

    expect(actions.edit).toHaveBeenCalledWith('timeoutMs', '9000')
    expect(actions.save).not.toHaveBeenCalled()
  })

  it('offers the reset for an overridden field only', () => {
    const actions = renderBash({ timeoutMs: field('9000', { overridden: true }) })
    fireEvent.click(screen.getByText(en.bashTitle))

    // One badge and one reset: the output cap is still inherited.
    expect(screen.getAllByText(en.overridden)).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: en.reset }))

    expect(actions.resetField).toHaveBeenCalledWith('timeoutMs')
  })

  it('addresses each of its two fields separately', () => {
    const actions = renderBash({ maxOutputBytes: field('64000', { overridden: true }) })
    fireEvent.click(screen.getByText(en.bashTitle))

    fireEvent.change(screen.getByLabelText(en.bashMaxOutputBytes), { target: { value: '1024' } })
    fireEvent.click(screen.getByRole('button', { name: en.reset }))

    expect(actions.edit).toHaveBeenCalledWith('maxOutputBytes', '1024')
    expect(actions.resetField).toHaveBeenCalledWith('maxOutputBytes')
  })

  it('hides save and discard until something is staged', () => {
    renderBash()
    fireEvent.click(screen.getByText(en.bashTitle))

    expect(screen.queryByRole('button', { name: en.save })).toBeNull()
    expect(screen.queryByRole('button', { name: en.discard })).toBeNull()
    expect(screen.queryByText(en.unsaved)).toBeNull()
  })

  it('writes the staged edits when saved, and drops them when discarded', () => {
    const actions = renderBash({ dirty: true, timeoutMs: field('9000', { overridden: true }) })
    fireEvent.click(screen.getByText(en.bashTitle))

    fireEvent.click(screen.getByRole('button', { name: en.save }))
    fireEvent.click(screen.getByRole('button', { name: en.discard }))

    expect(actions.save).toHaveBeenCalledOnce()
    expect(actions.discard).toHaveBeenCalledOnce()
  })

  it('marks a card holding unsaved edits, collapsed or not', () => {
    renderBash({ dirty: true })

    expect(screen.getByText(en.unsaved)).toBeTruthy()
  })

  it('blocks the save while a draft is invalid, and says why', () => {
    renderBash({ dirty: true, invalid: true, timeoutMs: field('soon', { invalid: true }) })
    fireEvent.click(screen.getByText(en.bashTitle))

    expect(screen.getByRole('button', { name: en.save })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: en.discard })).toHaveProperty('disabled', false)
    expect(screen.getByText(en.invalidNumber)).toBeTruthy()
  })

  it('reports a save in flight and refuses another', () => {
    renderBash({ dirty: true, saving: true })
    fireEvent.click(screen.getByText(en.bashTitle))

    expect(screen.getByRole('button', { name: en.saving })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: en.discard })).toHaveProperty('disabled', true)
  })

  it('reports a save the deployment did not accept', () => {
    renderBash({ dirty: true, failed: true })
    fireEvent.click(screen.getByText(en.bashTitle))

    expect(screen.getByText(en.saveFailed)).toBeTruthy()
  })

  it('says the document is read-only and disables its controls', () => {
    renderBash({ writable: false })
    fireEvent.click(screen.getByText(en.bashTitle))

    expect(screen.getByRole('status')).toHaveProperty('textContent', en.readOnly)
    expect(screen.getByLabelText(en.bashTimeoutMs)).toHaveProperty('disabled', true)
  })

  it('collapses again on a second click', () => {
    renderBash()
    fireEvent.click(screen.getByText(en.bashTitle))
    expect(screen.getByLabelText(en.bashTimeoutMs)).toBeTruthy()

    fireEvent.click(screen.getByText(en.bashTitle))

    expect(screen.queryByLabelText(en.bashTimeoutMs)).toBeNull()
  })
})

describe('AgentLoopCard', () => {
  it('stages and saves the only field it owns', () => {
    const store = createSnapshotStore<AgentLoopCardState>({
      ...settled,
      dirty: true,
      maxParallelToolCalls: field('10'),
      maxSteps: field('32'),
      autoContinueOnMaxTokens: field('false'),
      autoContinueMaxRounds: field('10'),
      toolOrder: field(''),
      toolSettle: field('parallel'),
      llmRetryMaxRetries: field('5'),
      compactionStrategy: field('prune-summary'),
      softBudgetTriggerPercent: field('90'),
      compactRecentMaxTokens: field('20000'),
      softBudgetPeelAttempts: field('3'),
      toolResultMaxInlineBytes: field('64000'),
      maxRequestImages: field('50'),
      maxRequestImageLowWater: field('15'),
      maxConcurrentModelSessions: field('5'),
    })
    const actions = cardActions()
    const props = {
      ...actions,
      t,
      useAgentLoopCard: bindSnapshotSelector(store),
    } as unknown as AgentLoopCardProps
    render(<AgentLoopCard {...props} />)

    fireEvent.click(screen.getByText(en.agentLoopTitle))
    fireEvent.change(screen.getByLabelText(en.agentLoopMaxParallel), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: en.save }))

    expect(actions.edit).toHaveBeenCalledWith('maxParallelToolCalls', '2')
    expect(actions.save).toHaveBeenCalledOnce()
  })

  it('stages a reset for the field it owns', () => {
    const store = createSnapshotStore<AgentLoopCardState>({
      ...settled,
      maxParallelToolCalls: field('2', { overridden: true }),
      maxSteps: field('32'),
      autoContinueOnMaxTokens: field('false'),
      autoContinueMaxRounds: field('10'),
      toolOrder: field(''),
      toolSettle: field('parallel'),
      llmRetryMaxRetries: field('5'),
      compactionStrategy: field('prune-summary'),
      softBudgetTriggerPercent: field('90'),
      compactRecentMaxTokens: field('20000'),
      softBudgetPeelAttempts: field('3'),
      toolResultMaxInlineBytes: field('64000'),
      maxRequestImages: field('50'),
      maxRequestImageLowWater: field('15'),
      maxConcurrentModelSessions: field('5'),
    })
    const actions = cardActions()
    const props = {
      ...actions,
      t,
      useAgentLoopCard: bindSnapshotSelector(store),
    } as unknown as AgentLoopCardProps
    render(<AgentLoopCard {...props} />)

    fireEvent.click(screen.getByText(en.agentLoopTitle))
    fireEvent.click(screen.getByRole('button', { name: en.reset }))

    expect(actions.resetField).toHaveBeenCalledWith('maxParallelToolCalls')
  })
})

describe('WorkspaceInjectCard', () => {
  function injectActions() {
    return {
      ...cardActions(),
      toggleHomeVendor: vi.fn(),
      toggleWorkspaceVendor: vi.fn(),
      resetHomeVendors: vi.fn(),
      resetWorkspaceVendors: vi.fn(),
      addExtraRoot: vi.fn(() => 'ok' as const),
      removeExtraRoot: vi.fn(),
      resetExtraRoots: vi.fn(),
    }
  }

  function injectState(
    patch: Partial<WorkspaceInjectCardState> = {},
  ): WorkspaceInjectCardState {
    return {
      ...settled,
      dirty: false,
      injectMaxChars: field('32000'),
      homeVendors: ['agents', 'claude', 'codex'],
      workspaceVendors: ['agents', 'claude', 'codex', 'cursor', 'github'],
      extraStandingRoots: [],
      extraWorkspaceRoots: [],
      homeVendorsOverridden: false,
      workspaceVendorsOverridden: false,
      extraRootsOverridden: false,
      vendorsDirty: false,
      ...patch,
    }
  }

  it('stages and saves the inject budget field', () => {
    const store = createSnapshotStore(injectState({ dirty: true }))
    const actions = injectActions()
    const props = {
      ...actions,
      t,
      useWorkspaceInjectCard: bindSnapshotSelector(store),
    } as unknown as WorkspaceInjectCardProps
    render(<WorkspaceInjectCard {...props} />)

    fireEvent.click(screen.getByText(en.workspaceInjectTitle))
    fireEvent.change(screen.getByLabelText(en.workspaceInjectMaxChars), { target: { value: '48000' } })
    fireEvent.click(screen.getByRole('button', { name: en.save }))

    expect(actions.edit).toHaveBeenCalledWith('injectMaxChars', '48000')
    expect(actions.save).toHaveBeenCalledOnce()
  })

  it('toggles a home vendor checkbox', () => {
    const store = createSnapshotStore(injectState())
    const actions = injectActions()
    const props = {
      ...actions,
      t,
      useWorkspaceInjectCard: bindSnapshotSelector(store),
    } as unknown as WorkspaceInjectCardProps
    render(<WorkspaceInjectCard {...props} />)

    fireEvent.click(screen.getByText(en.workspaceInjectTitle))
    fireEvent.click(screen.getByRole('checkbox', { name: '~/.claude' }))
    expect(actions.toggleHomeVendor).toHaveBeenCalledWith('claude')
  })

  it('adds and removes an extra standing root', () => {
    const store = createSnapshotStore(injectState({
      dirty: true,
      extraStandingRoots: [{ scope: 'workspace', path: '.xrkk' }],
      extraWorkspaceRoots: ['.xrkk'],
      extraRootsOverridden: true,
      vendorsDirty: true,
    }))
    const actions = injectActions()
    const props = {
      ...actions,
      t,
      useWorkspaceInjectCard: bindSnapshotSelector(store),
    } as unknown as WorkspaceInjectCardProps
    render(<WorkspaceInjectCard {...props} />)

    fireEvent.click(screen.getByText(en.workspaceInjectTitle))
    expect(screen.getByText('.xrkk')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', {
      name: `${en.workspaceInjectExtraRootsRemove} .xrkk`,
    }))
    expect(actions.removeExtraRoot).toHaveBeenCalledWith({
      scope: 'workspace',
      path: '.xrkk',
    })

    fireEvent.change(
      screen.getByPlaceholderText(en.workspaceInjectExtraRootsPlaceholder),
      { target: { value: '.team' } },
    )
    fireEvent.click(screen.getByRole('button', { name: en.workspaceInjectExtraRootsAdd }))
    expect(actions.addExtraRoot).toHaveBeenCalledWith('.team', 'workspace')
  })

  it('adds a home-scoped extra standing root', () => {
    const store = createSnapshotStore(injectState())
    const actions = injectActions()
    const props = {
      ...actions,
      t,
      useWorkspaceInjectCard: bindSnapshotSelector(store),
    } as unknown as WorkspaceInjectCardProps
    render(<WorkspaceInjectCard {...props} />)

    fireEvent.click(screen.getByText(en.workspaceInjectTitle))
    fireEvent.click(screen.getByRole('button', { name: en.workspaceInjectExtraRootsScopeHome }))
    fireEvent.change(
      screen.getByPlaceholderText(en.workspaceInjectExtraRootsPlaceholderHome),
      { target: { value: 'Desktop/team' } },
    )
    fireEvent.click(screen.getByRole('button', { name: en.workspaceInjectExtraRootsAdd }))
    expect(actions.addExtraRoot).toHaveBeenCalledWith('Desktop/team', 'home')
  })

  it('shows validation copy when addExtraRoot rejects', () => {
    const store = createSnapshotStore(injectState())
    const actions = {
      ...injectActions(),
      addExtraRoot: vi.fn(() => 'reserved' as const),
    }
    const props = {
      ...actions,
      t,
      useWorkspaceInjectCard: bindSnapshotSelector(store),
    } as unknown as WorkspaceInjectCardProps
    render(<WorkspaceInjectCard {...props} />)

    fireEvent.click(screen.getByText(en.workspaceInjectTitle))
    fireEvent.change(
      screen.getByPlaceholderText(en.workspaceInjectExtraRootsPlaceholder),
      { target: { value: '.xrk' } },
    )
    fireEvent.click(screen.getByRole('button', { name: en.workspaceInjectExtraRootsAdd }))
    expect(screen.getByRole('status').textContent).toBe(en.workspaceInjectExtraRootsReserved)
  })
})

describe('McpCard', () => {
  function mcpActions() {
    return {
      ...cardActions(),
      editRow: vi.fn(),
      addRow: vi.fn(() => 'empty' as const),
      removeRow: vi.fn(),
    }
  }

  function renderMcp(state: Partial<McpCardState> = {}) {
    const store = createSnapshotStore<McpCardState>({
      ...settled,
      rows: [],
      connected: [],
      note: '',
      rowInvalid: false,
      showErrors: false,
      allowConnect: false,
      cwdNeedsAck: false,
      workspaceOptions: [],
      selectedWorkspaceId: '',
      workspaceRows: [],
      denyGlobal: [],
      workspaceDirty: false,
      workspaceSaving: false,
      workspaceFailed: false,
      workspaceNote: '',
      ...state,
    })
    const actions = mcpActions()
    const props = {
      ...actions,
      t,
      useMcpCard: bindSnapshotSelector(store),
      setAllowConnect: vi.fn(),
      setAllowWorkspaceCwd: vi.fn(),
      selectWorkspace: vi.fn(),
      toggleDenyGlobal: vi.fn(),
      addWorkspaceRow: vi.fn(() => 'empty' as const),
      removeWorkspaceRow: vi.fn(),
      saveWorkspace: vi.fn(),
      discardWorkspace: vi.fn(),
      loginOauth: vi.fn(),
      logoutOauth: vi.fn(),
      cancelOauth: vi.fn(),
    } as unknown as McpCardProps
    render(<McpCard {...props} />)
    return actions
  }

  it('renders nothing while its namespace is unavailable', () => {
    const { container } = render(<div />)
    renderMcp({ available: false })

    expect(container.textContent).toBe('')
    expect(screen.queryByText(en.mcpTitle)).toBeNull()
  })

  it('keeps the body folded until expanded, then shows the note and the rows', () => {
    renderMcp({
      rows: [{
        serverName: 'demo',
        transport: 'stdio',
        command: 'npx',
        url: '',
        args: '-y, demo',
        cwd: '',
        // The controller folds the Host's live overlay into the row it renders;
        // the card reads `rows[].status`, never a separate connected list.
        status: 'reconnecting',
        toolCount: 3,
      }],
      note: 'restart note',
    })
    expect(screen.getByText(en.mcpTitle)).toBeTruthy()
    // Folded: PluginCard renders no body at all, so neither the note nor a row.
    expect(screen.queryByText('restart note')).toBeNull()
    expect(screen.queryByText('demo')).toBeNull()

    fireEvent.click(screen.getByText(en.mcpTitle))

    expect(screen.getByText('restart note')).toBeTruthy()
    expect(screen.getByText('demo')).toBeTruthy()
    expect(screen.getByText(en.mcpStatusReconnecting)).toBeTruthy()
    expect(screen.getByRole('button', { name: en.mcpAddServer })).toBeTruthy()
  })

  it('lists servers and merges JSON paste via Add', () => {
    const actions = renderMcp({ dirty: false, rowInvalid: false, showErrors: false, rows: [{
      serverName: 'fs',
      transport: 'stdio',
      command: 'npx',
      url: '',
      args: '-y, demo',
      cwd: '',
    }] })
    fireEvent.click(screen.getByText(en.mcpTitle))

    expect(screen.getByText('fs')).toBeTruthy()
    expect(screen.getByRole('button', { name: en.mcpAddServer })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: en.mcpAddServer }))
    expect(actions.addRow).toHaveBeenCalledOnce()
  })
})
