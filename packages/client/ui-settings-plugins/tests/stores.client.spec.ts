/**
 * The staged card form: what a draft shows before it is written, which wire
 * call a save reaches, and what happens to drafts the Host did not accept.
 */

import { describe, expect, it, vi } from 'vitest'
import { stubSettingsScope, type StubSettingsScope } from '@xrkseek/client-test-runtime'
import { CardForm, numberField, textField } from '../src/client/card-form.ts'
import { AgentLoopCardController, type AgentLoopSettings } from '../src/client/agent-loop-card-controller.ts'
import { BashCardController, type BashSettings } from '../src/client/bash-card-controller.ts'
import { McpCardController, type McpSettings } from '../src/client/mcp-card-controller.ts'
import { ConfigurablePluginsTabController } from '../src/client/tab-store.ts'
import {
  WorkspaceInjectCardController,
  type WorkspaceInjectSettings,
} from '../src/client/workspace-inject-card-controller.ts'

/** Make the stub behave like a Host that accepts every write. */
function acceptWrites<T>(host: StubSettingsScope<T>): void {
  const section = (): Record<string, unknown> => ({ ...host.scope.getSnapshot().value as object })
  const layer = (): Record<string, unknown> => ({ ...host.scope.getSnapshot().user as object })
  host.set.mockImplementation((field: string, value: unknown) => {
    host.publish({ value: { ...section(), [field]: value } as T, user: { ...layer(), [field]: value } })
  })
  host.unset.mockImplementation((field: string) => {
    const user = Object.fromEntries(Object.entries(layer()).filter(([key]) => key !== field))
    const base = host.scope.getSnapshot().base as Record<string, unknown> | undefined
    host.publish({ value: { ...section(), [field]: base?.[field] } as T, user })
  })
}

describe('CardForm', () => {
  function form() {
    const host = stubSettingsScope<Record<string, unknown>>()
    const subject = new CardForm(host.scope, [numberField('timeoutMs'), textField('baseURL')])
    host.publish({
      status: 'ready',
      writable: true,
      value: { timeoutMs: 60_000, baseURL: 'https://search.test/v1' },
      base: { timeoutMs: 60_000, baseURL: 'https://search.test/v1' },
      user: {},
    })
    return { host, subject }
  }

  it('shows the effective value and stays clean until something is staged', () => {
    const { subject } = form()

    expect(subject.field('timeoutMs')).toEqual({ text: '60000', overridden: false, invalid: false })
    expect(subject.shell()).toMatchObject({ available: true, writable: true, dirty: false, invalid: false })
  })

  it('marks a field the user layer carries as overridden', () => {
    const { host, subject } = form()

    host.publish({ value: { timeoutMs: 60_000 }, user: { timeoutMs: 60_000 } })

    // An override equal to the composition default is still an override.
    expect(subject.field('timeoutMs').overridden).toBe(true)
  })

  it('writes nothing until the form is saved', async () => {
    const { host, subject } = form()
    acceptWrites(host)

    subject.actions().edit('timeoutMs', '9000')

    expect(subject.field('timeoutMs')).toEqual({ text: '9000', overridden: true, invalid: false })
    expect(subject.shell().dirty).toBe(true)
    expect(host.set).not.toHaveBeenCalled()

    await subject.save()

    expect(host.set.mock.calls).toEqual([['timeoutMs', 9_000]])
    expect(subject.shell()).toMatchObject({ dirty: false, failed: false, saving: false })
  })

  it('drops a draft that settles back on the value already shown', async () => {
    const { host, subject } = form()

    subject.actions().edit('timeoutMs', '9000')
    subject.actions().edit('timeoutMs', '60000')

    expect(subject.shell().dirty).toBe(false)
    await subject.save()

    expect(host.set).not.toHaveBeenCalled()
  })

  it('refuses to save while a draft is not a value the field accepts', async () => {
    const { host, subject } = form()

    subject.actions().edit('timeoutMs', 'soon')

    expect(subject.field('timeoutMs')).toEqual({ text: 'soon', overridden: false, invalid: true })
    expect(subject.shell()).toMatchObject({ dirty: true, invalid: true })

    await subject.save()

    expect(host.set).not.toHaveBeenCalled()
    expect(subject.field('timeoutMs').text).toBe('soon')
  })

  it('stages a reset that clears the field only once saved', async () => {
    const { host, subject } = form()
    acceptWrites(host)
    host.publish({ value: { timeoutMs: 9_000 }, user: { timeoutMs: 9_000 } })

    subject.actions().resetField('timeoutMs')

    // The badge previews the save: the field will no longer be overridden.
    expect(subject.field('timeoutMs')).toEqual({ text: '60000', overridden: false, invalid: false })
    expect(host.unset).not.toHaveBeenCalled()

    await subject.save()

    expect(host.unset.mock.calls).toEqual([['timeoutMs']])
    expect(subject.shell()).toMatchObject({ dirty: false, failed: false })
  })

  it('treats resetting an inherited field as no change at all', async () => {
    const { host, subject } = form()

    subject.actions().resetField('timeoutMs')

    expect(subject.shell().dirty).toBe(false)
    await subject.save()

    expect(host.unset).not.toHaveBeenCalled()
  })

  it('clears a number field by emptying it', async () => {
    const { host, subject } = form()
    acceptWrites(host)
    host.publish({ user: { timeoutMs: 9_000 } })

    subject.actions().edit('timeoutMs', '')

    expect(subject.field('timeoutMs')).toEqual({ text: '', overridden: false, invalid: false })
    await subject.save()

    expect(host.unset.mock.calls).toEqual([['timeoutMs']])
  })

  it('clears a text field by emptying it', async () => {
    const { host, subject } = form()
    acceptWrites(host)
    host.publish({ user: { baseURL: 'https://search.test/v1' } })

    subject.actions().edit('baseURL', '   ')
    await subject.save()

    expect(host.unset.mock.calls).toEqual([['baseURL']])
  })

  it('writes the trimmed text of a text field', async () => {
    const { host, subject } = form()
    acceptWrites(host)

    subject.actions().edit('baseURL', '  https://other.test  ')
    await subject.save()

    expect(host.set.mock.calls).toEqual([['baseURL', 'https://other.test']])
  })

  it('keeps the drafts a save did not land, and reports the failure', async () => {
    const { host, subject } = form()

    subject.actions().edit('timeoutMs', '9000')
    await subject.save()

    // The stub Host accepted the call without storing it, exactly as a
    // validator that refuses the value does.
    expect(host.set).toHaveBeenCalledWith('timeoutMs', 9_000)
    expect(subject.shell()).toMatchObject({ dirty: true, failed: true, saving: false })
    expect(subject.field('timeoutMs').text).toBe('9000')
  })

  it('reports a reset the Host did not apply as a failure', async () => {
    const { host, subject } = form()
    host.publish({ user: { timeoutMs: 9_000 } })

    subject.actions().resetField('timeoutMs')
    await subject.save()

    expect(host.unset).toHaveBeenCalledWith('timeoutMs')
    expect(subject.shell().failed).toBe(true)
  })

  it('clears the failure as soon as the user edits again', async () => {
    const { subject } = form()

    subject.actions().edit('timeoutMs', '9000')
    await subject.save()
    expect(subject.shell().failed).toBe(true)

    subject.actions().edit('timeoutMs', '9001')

    expect(subject.shell().failed).toBe(false)
  })

  it('discards every staged edit', async () => {
    const { host, subject } = form()

    subject.actions().edit('timeoutMs', '9000')
    subject.actions().discard()

    expect(subject.field('timeoutMs').text).toBe('60000')
    expect(subject.shell()).toMatchObject({ dirty: false, failed: false })

    // A discard with nothing staged publishes nothing.
    const before = subject.shell()
    subject.actions().discard()
    expect(subject.shell()).toEqual(before)

    await subject.save()
    expect(host.set).not.toHaveBeenCalled()
  })

  it('refuses a second save while one is in flight', async () => {
    const { host, subject } = form()
    acceptWrites(host)

    subject.actions().edit('timeoutMs', '9000')
    const first = subject.save()
    expect(subject.shell().saving).toBe(true)
    const second = subject.save()
    await Promise.all([first, second])

    expect(host.set).toHaveBeenCalledTimes(1)
  })

  it('publishes a projection whenever the scope or a draft changes', () => {
    const { host, subject } = form()
    const store = subject.bind(() => subject.field('timeoutMs').text)
    expect(store.getSnapshot()).toBe('60000')

    host.publish({ value: { timeoutMs: 1_000 } })
    expect(store.getSnapshot()).toBe('1000')

    subject.actions().edit('timeoutMs', '2000')
    expect(store.getSnapshot()).toBe('2000')
  })

  it('refuses to address a field the card never declared', () => {
    const { subject } = form()

    expect(() => subject.field('nope')).toThrow('plugin card has no field nope')
  })

  it('renders an absent section value as an empty draft', () => {
    const host = stubSettingsScope<Record<string, unknown>>()
    const subject = new CardForm(host.scope, [numberField('timeoutMs'), textField('baseURL')])

    host.publish({ status: 'ready', writable: true, value: {}, base: {}, user: undefined })

    expect(subject.field('timeoutMs').text).toBe('')
    expect(subject.field('baseURL').text).toBe('')
    expect(subject.shell().available).toBe(true)
  })

  it('stays unavailable while the namespace is not served', () => {
    const host = stubSettingsScope<Record<string, unknown>>()
    const subject = new CardForm(host.scope, [numberField('timeoutMs')])

    host.publish({ status: 'unavailable' })

    expect(subject.shell()).toMatchObject({ available: false, writable: false })
  })
})

describe('WorkspaceInjectCardController', () => {
  it('projects Host homeVendors from the scope snapshot (not a missing scope.value)', () => {
    const host = stubSettingsScope<WorkspaceInjectSettings>()
    const controller = new WorkspaceInjectCardController(host.scope)
    host.publish({
      status: 'ready',
      writable: true,
      value: {
        injectMaxChars: 32_000,
        homeVendors: ['agents', 'codex'],
        workspaceVendors: ['agents', 'cursor'],
      },
      base: {
        injectMaxChars: 32_000,
        homeVendors: ['agents', 'claude', 'codex'],
        workspaceVendors: ['agents', 'claude', 'codex', 'cursor', 'github'],
      },
      user: {
        homeVendors: ['agents', 'codex'],
        workspaceVendors: ['agents', 'cursor'],
      },
    })
    const face = controller.inject()
    expect(face.hooks.workspaceInjectCard.getSnapshot()).toMatchObject({
      available: true,
      dirty: false,
      homeVendors: ['agents', 'codex'],
      workspaceVendors: ['agents', 'cursor'],
      homeVendorsOverridden: true,
      workspaceVendorsOverridden: true,
      vendorsDirty: false,
    })
  })

  it('stages a home vendor toggle and saves homeVendors via patch', async () => {
    const host = stubSettingsScope<WorkspaceInjectSettings>()
    acceptWrites(host)
    host.patch.mockImplementation(async (ops) => {
      for (const op of ops) {
        if (op.op === 'set') await host.set(op.path[0]!, op.value)
        else await host.unset(op.path[0]!)
      }
    })
    const controller = new WorkspaceInjectCardController(host.scope)
    host.publish({
      status: 'ready',
      writable: true,
      value: {
        injectMaxChars: 32_000,
        homeVendors: ['agents', 'claude', 'codex'],
      },
      base: {
        injectMaxChars: 32_000,
        homeVendors: ['agents', 'claude', 'codex'],
      },
      user: {},
    })
    const face = controller.inject()

    face.toggleHomeVendor('claude')
    expect(face.hooks.workspaceInjectCard.getSnapshot()).toMatchObject({
      dirty: true,
      vendorsDirty: true,
      homeVendors: ['agents', 'codex'],
      homeVendorsOverridden: true,
    })

    face.save()
    await vi.waitFor(() => {
      expect(host.patch).toHaveBeenCalledWith([
        { op: 'set', path: ['homeVendors'], value: ['agents', 'codex'] },
      ])
    })
    expect(face.hooks.workspaceInjectCard.getSnapshot()).toMatchObject({
      dirty: false,
      vendorsDirty: false,
      homeVendors: ['agents', 'codex'],
    })
  })

  it('resets homeVendors to Face base via unset', async () => {
    const host = stubSettingsScope<WorkspaceInjectSettings>()
    acceptWrites(host)
    host.patch.mockImplementation(async (ops) => {
      for (const op of ops) {
        if (op.op === 'set') await host.set(op.path[0]!, op.value)
        else await host.unset(op.path[0]!)
      }
    })
    const controller = new WorkspaceInjectCardController(host.scope)
    host.publish({
      status: 'ready',
      writable: true,
      value: {
        injectMaxChars: 32_000,
        homeVendors: ['agents', 'codex'],
      },
      base: {
        injectMaxChars: 32_000,
        homeVendors: ['agents', 'claude', 'codex'],
      },
      user: { homeVendors: ['agents', 'codex'] },
    })
    const face = controller.inject()
    face.resetHomeVendors()
    expect(face.hooks.workspaceInjectCard.getSnapshot()).toMatchObject({
      dirty: true,
      homeVendors: ['agents', 'claude', 'codex'],
      homeVendorsOverridden: false,
    })
    face.save()
    await vi.waitFor(() => {
      expect(host.patch).toHaveBeenCalledWith([
        { op: 'unset', path: ['homeVendors'] },
      ])
    })
  })

  it('stages add/remove of extraStandingRoots and saves via patch', async () => {
    const host = stubSettingsScope<WorkspaceInjectSettings>()
    acceptWrites(host)
    host.patch.mockImplementation(async (ops) => {
      for (const op of ops) {
        if (op.op === 'set') await host.set(op.path[0]!, op.value)
        else await host.unset(op.path[0]!)
      }
    })
    const controller = new WorkspaceInjectCardController(host.scope)
    host.publish({
      status: 'ready',
      writable: true,
      value: { injectMaxChars: 32_000, extraStandingRoots: [] },
      base: { injectMaxChars: 32_000, extraStandingRoots: [] },
      user: {},
    })
    const face = controller.inject()
    expect(face.addExtraRoot('C:\\abs')).toBe('absolute')
    expect(face.addExtraRoot('.xrk')).toBe('reserved')
    expect(face.addExtraRoot('../nope')).toBe('parent')
    expect(face.addExtraRoot('.xrkk')).toBe('ok')
    expect(face.addExtraRoot('.xrkk')).toBe('duplicate')
    expect(face.addExtraRoot('Documents/team', 'home')).toBe('ok')
    expect(face.addExtraRoot('~/Documents/team', 'home')).toBe('duplicate')
    expect(face.hooks.workspaceInjectCard.getSnapshot()).toMatchObject({
      dirty: true,
      extraStandingRoots: [
        { scope: 'workspace', path: '.xrkk' },
        { scope: 'home', path: 'Documents/team' },
      ],
      extraWorkspaceRoots: ['.xrkk'],
      extraRootsOverridden: true,
    })
    face.save()
    await vi.waitFor(() => {
      expect(host.patch).toHaveBeenCalledWith([
        {
          op: 'set',
          path: ['extraStandingRoots'],
          value: [
            { scope: 'workspace', path: '.xrkk' },
            { scope: 'home', path: 'Documents/team' },
          ],
        },
      ])
    })
  })

  it('migrates legacy extraWorkspaceRoots strings into tagged roots on paint', () => {
    const host = stubSettingsScope<WorkspaceInjectSettings>()
    const controller = new WorkspaceInjectCardController(host.scope)
    host.publish({
      status: 'ready',
      writable: true,
      value: { extraWorkspaceRoots: ['.xrkk'] },
      base: { extraWorkspaceRoots: [] },
      user: { extraWorkspaceRoots: ['.xrkk'] },
    })
    expect(controller.inject().hooks.workspaceInjectCard.getSnapshot()).toMatchObject({
      extraStandingRoots: [{ scope: 'workspace', path: '.xrkk' }],
      extraWorkspaceRoots: ['.xrkk'],
      extraRootsOverridden: true,
    })
  })
})

describe('BashCardController', () => {
  it('projects both fields and saves them in one write pass', async () => {
    const host = stubSettingsScope<BashSettings>()
    acceptWrites(host)
    const controller = new BashCardController(host.scope)
    host.publish({
      status: 'ready',
      writable: true,
      value: { timeoutMs: 5_000, maxOutputBytes: 64_000 },
      base: { timeoutMs: 60_000, maxOutputBytes: 64_000 },
      user: { timeoutMs: 5_000 },
    })
    const face = controller.inject()

    expect(face.hooks.bashCard.getSnapshot()).toMatchObject({
      available: true,
      writable: true,
      dirty: false,
      timeoutMs: { text: '5000', overridden: true },
      maxOutputBytes: { text: '64000', overridden: false },
    })

    face.edit('timeoutMs', '9000')
    face.edit('maxOutputBytes', '1024')
    expect(face.hooks.bashCard.getSnapshot().dirty).toBe(true)

    face.save()
    await vi.waitFor(() => { expect(host.set).toHaveBeenCalledTimes(2) })

    expect(host.set.mock.calls).toEqual([['timeoutMs', 9_000], ['maxOutputBytes', 1_024]])
    expect(face.hooks.bashCard.getSnapshot().dirty).toBe(false)
  })

  it('stages a reset and applies it on save', async () => {
    const host = stubSettingsScope<BashSettings>()
    acceptWrites(host)
    const controller = new BashCardController(host.scope)
    host.publish({
      status: 'ready',
      writable: true,
      value: { timeoutMs: 5_000 },
      base: { timeoutMs: 60_000 },
      user: { timeoutMs: 5_000 },
    })
    const face = controller.inject()

    face.resetField('timeoutMs')
    expect(face.hooks.bashCard.getSnapshot().timeoutMs.text).toBe('60000')

    face.save()
    await vi.waitFor(() => { expect(host.unset).toHaveBeenCalledWith('timeoutMs') })

    expect(face.hooks.bashCard.getSnapshot()).toMatchObject({
      dirty: false,
      timeoutMs: { text: '60000', overridden: false },
    })
  })

  it('discards staged edits without writing', () => {
    const host = stubSettingsScope<BashSettings>()
    const controller = new BashCardController(host.scope)
    host.publish({ status: 'ready', writable: true, value: { timeoutMs: 5_000 }, user: {} })
    const face = controller.inject()

    face.edit('timeoutMs', '9000')
    face.discard()

    expect(face.hooks.bashCard.getSnapshot().timeoutMs.text).toBe('5000')
    expect(host.set).not.toHaveBeenCalled()
  })
})

describe('AgentLoopCardController', () => {
  it('saves the only field it owns', async () => {
    const host = stubSettingsScope<AgentLoopSettings>()
    acceptWrites(host)
    const controller = new AgentLoopCardController(host.scope)
    host.publish({
      status: 'ready',
      writable: true,
      value: { maxParallelToolCalls: 10, maxSteps: 32 },
      base: { maxParallelToolCalls: 10, maxSteps: 32 },
      user: {},
    })
    const face = controller.inject()

    face.edit('maxParallelToolCalls', '4')
    face.save()
    await vi.waitFor(() => { expect(host.set).toHaveBeenCalledWith('maxParallelToolCalls', 4) })

    expect(face.hooks.agentLoopCard.getSnapshot()).toMatchObject({
      dirty: false,
      maxParallelToolCalls: { text: '4', overridden: true },
    })
  })

  it('saves maxSteps when edited', async () => {
    const host = stubSettingsScope<AgentLoopSettings>()
    acceptWrites(host)
    const controller = new AgentLoopCardController(host.scope)
    host.publish({
      status: 'ready',
      writable: true,
      value: { maxSteps: 32 },
      base: { maxSteps: 32 },
      user: {},
    })
    const face = controller.inject()

    face.edit('maxSteps', '48')
    face.save()
    await vi.waitFor(() => { expect(host.set).toHaveBeenCalledWith('maxSteps', 48) })

    expect(face.hooks.agentLoopCard.getSnapshot()).toMatchObject({
      dirty: false,
      maxSteps: { text: '48', overridden: true },
    })
  })

  it('renders autoContinueOnMaxTokens as On when the section omits it', () => {
    const host = stubSettingsScope<AgentLoopSettings>()
    const controller = new AgentLoopCardController(host.scope)
    host.publish({
      status: 'ready',
      writable: true,
      value: {},
      base: {},
      user: {},
    })
    expect(controller.inject().hooks.agentLoopCard.getSnapshot()).toMatchObject({
      autoContinueOnMaxTokens: { text: 'true', overridden: false, invalid: false },
    })
  })

  it('saves toolSettle when edited', async () => {
    const host = stubSettingsScope<AgentLoopSettings>()
    acceptWrites(host)
    const controller = new AgentLoopCardController(host.scope)
    host.publish({
      status: 'ready',
      writable: true,
      value: { toolSettle: 'parallel' },
      base: { toolSettle: 'parallel' },
      user: {},
    })
    const face = controller.inject()

    face.edit('toolSettle', 'serial')
    face.save()
    await vi.waitFor(() => {
      expect(host.set).toHaveBeenCalledWith('toolSettle', 'serial')
    })

    expect(face.hooks.agentLoopCard.getSnapshot()).toMatchObject({
      dirty: false,
      toolSettle: { text: 'serial', overridden: true, invalid: false },
    })
  })

  it('saves toolOrder when edited', async () => {
    const host = stubSettingsScope<AgentLoopSettings>()
    acceptWrites(host)
    const controller = new AgentLoopCardController(host.scope)
    host.publish({
      status: 'ready',
      writable: true,
      value: {},
      base: {},
      user: {},
    })
    const face = controller.inject()

    face.edit('toolOrder', 'bash, , read_file')
    face.save()
    await vi.waitFor(() => {
      expect(host.set).toHaveBeenCalledWith('toolOrder', ['bash', ' ', 'read_file'])
    })

    expect(face.hooks.agentLoopCard.getSnapshot()).toMatchObject({
      dirty: false,
      toolOrder: { text: 'bash, , read_file', overridden: true, invalid: false },
    })
  })

  it('marks toolOrder invalid without a rest slot', () => {
    const host = stubSettingsScope<AgentLoopSettings>()
    const controller = new AgentLoopCardController(host.scope)
    host.publish({
      status: 'ready',
      writable: true,
      value: {},
      base: {},
      user: {},
    })
    const face = controller.inject()

    face.edit('toolOrder', 'bash, read_file')
    expect(face.hooks.agentLoopCard.getSnapshot()).toMatchObject({
      dirty: true,
      invalid: true,
      toolOrder: { invalid: true },
    })
  })

  it('marks toolSettle invalid for unknown values', () => {
    const host = stubSettingsScope<AgentLoopSettings>()
    const controller = new AgentLoopCardController(host.scope)
    host.publish({
      status: 'ready',
      writable: true,
      value: {},
      base: {},
      user: {},
    })
    const face = controller.inject()

    face.edit('toolSettle', 'maybe')
    expect(face.hooks.agentLoopCard.getSnapshot()).toMatchObject({
      dirty: true,
      invalid: true,
      toolSettle: { invalid: true },
    })
  })

  it('saves maxConcurrentModelSessions when edited', async () => {
    const host = stubSettingsScope<AgentLoopSettings>()
    acceptWrites(host)
    const controller = new AgentLoopCardController(host.scope)
    host.publish({
      status: 'ready',
      writable: true,
      value: { maxConcurrentModelSessions: 5 },
      base: { maxConcurrentModelSessions: 5 },
      user: {},
    })
    const face = controller.inject()

    face.edit('maxConcurrentModelSessions', '8')
    face.save()
    await vi.waitFor(() => {
      expect(host.set).toHaveBeenCalledWith('maxConcurrentModelSessions', 8)
    })

    expect(face.hooks.agentLoopCard.getSnapshot()).toMatchObject({
      dirty: false,
      maxConcurrentModelSessions: { text: '8', overridden: true },
    })
  })

  it('reports a read-only document so the card can disable its controls', () => {
    const host = stubSettingsScope<AgentLoopSettings>()
    const controller = new AgentLoopCardController(host.scope)

    host.publish({ status: 'ready', writable: false, value: { maxParallelToolCalls: 10, maxSteps: 32 } })

    expect(controller.inject().hooks.agentLoopCard.getSnapshot().writable).toBe(false)
  })
})

describe('ConfigurablePluginsTabController', () => {
  function settingsApi(namespaces: string[]) {
    const describe = vi.fn(() => Promise.resolve({
      rpcId: 's-1' as never,
      result: {
        ok: true as const,
        value: {
          writable: true,
          hasDocument: true,
          namespaces: namespaces.map(ns => ({
            ns, schema: {}, value: {}, applies: 'live' as const, secrets: [], revision: 0,
          })),
        },
      },
    }))
    return { api: { settings: { describe } } as never, describe }
  }

  /** Slot ledger stand-in: one stored entry per registered card key. */
  function ledger(...keys: string[]) {
    return keys.map(key => ({ component: null, options: { key } }))
  }

  it('dispatches the served namespaces a card claims, in card registration order', async () => {
    const settings = settingsApi(['bash', 'ui-theme', 'agent-loop'])
    const controller = new ConfigurablePluginsTabController(settings.api, () => ledger('agent-loop', 'bash'))

    await controller.load()

    // ui-theme is served but claimed by no card here — another surface owns
    // it. The order is the cards', not the Host's: plugin activation can
    // reorder the description between boots.
    expect(controller.inject().hooks.configurablePlugins.getSnapshot().namespaces)
      .toEqual(['agent-loop', 'bash'])
  })

  it('still dispatches a community card whose key Face never serves', async () => {
    // @liustack/modlens registers key `modlens` without a Face settings ns —
    // filtering to Face alone left the card mounted but never rendered.
    const settings = settingsApi(['bash'])
    const controller = new ConfigurablePluginsTabController(
      settings.api,
      () => ledger('bash', 'modlens'),
    )

    await controller.load()

    expect(controller.inject().hooks.configurablePlugins.getSnapshot().namespaces)
      .toEqual(['bash', 'modlens'])
  })

  it('takes a card registered after the read without asking the Host again', async () => {
    const settings = settingsApi(['bash'])
    let entries = ledger()
    const controller = new ConfigurablePluginsTabController(settings.api, () => entries)
    await controller.load()
    expect(controller.inject().hooks.configurablePlugins.getSnapshot().namespaces).toEqual([])

    entries = ledger('bash')
    controller.refresh()

    expect(controller.inject().hooks.configurablePlugins.getSnapshot().namespaces).toEqual(['bash'])
    expect(settings.describe).toHaveBeenCalledOnce()
  })

  it('keeps the namespaces it knew when a read fails', async () => {
    const settings = settingsApi(['bash'])
    const controller = new ConfigurablePluginsTabController(settings.api, () => ledger('bash'))
    await controller.load()
    settings.describe.mockRejectedValueOnce(new Error('offline'))

    await controller.load()

    expect(controller.inject().hooks.configurablePlugins.getSnapshot().namespaces).toEqual(['bash'])
  })

  it('publishes nothing once disposed, and never claims it was answered', async () => {
    const settings = settingsApi(['bash'])
    const controller = new ConfigurablePluginsTabController(settings.api, () => ledger('bash'))

    controller.dispose()
    await controller.load()

    expect(controller.inject().hooks.configurablePlugins.getSnapshot())
      .toEqual({ loaded: false, namespaces: [] })
    expect(settings.describe).not.toHaveBeenCalled()
  })

  it('ignores a slot-ledger change that arrives after disposal', async () => {
    const settings = settingsApi(['bash'])
    let entries = ledger()
    const controller = new ConfigurablePluginsTabController(settings.api, () => entries)
    await controller.load()

    controller.dispose()
    entries = ledger('bash')
    controller.refresh()

    expect(controller.inject().hooks.configurablePlugins.getSnapshot().namespaces).toEqual([])
  })

  it('drops a read a newer one superseded', async () => {
    // The section re-reads on every settings-document invalidation, so a slow
    // first answer must not overwrite the newer one that already landed.
    const settings = settingsApi(['bash'])
    const controller = new ConfigurablePluginsTabController(settings.api, () => ledger('bash', 'agent-loop'))
    const slow = Promise.withResolvers<unknown>()
    settings.describe.mockReturnValueOnce(slow.promise as never)
    const stale = controller.load()

    await controller.load()
    expect(controller.inject().hooks.configurablePlugins.getSnapshot().namespaces)
      .toEqual(['bash', 'agent-loop'])
    slow.resolve({
      rpcId: 's-0',
      result: { ok: true, value: { writable: true, hasDocument: true, namespaces: [
        { ns: 'agent-loop', schema: {}, value: {}, applies: 'live', secrets: [], revision: 0 },
      ] } },
    })
    await stale

    expect(controller.inject().hooks.configurablePlugins.getSnapshot().namespaces)
      .toEqual(['bash', 'agent-loop'])
  })

  it('reports the Host answered and still lists registered cards Face did not serve', async () => {
    const settings = settingsApi(['ui-theme'])
    const controller = new ConfigurablePluginsTabController(settings.api, () => ledger('bash'))

    await controller.load()

    expect(controller.inject().hooks.configurablePlugins.getSnapshot())
      .toEqual({ loaded: true, namespaces: ['bash'] })
  })
})

describe('McpCardController', () => {
  it('projects connected overlay read-only and saves servers in one mutate', async () => {
    const host = stubSettingsScope<McpSettings>()
    acceptWrites(host)
    const controller = new McpCardController(host.scope)
    host.publish({
      status: 'ready',
      writable: true,
      value: { servers: [], connected: [], note: 'restart note' },
      base: { servers: [] },
      user: {},
    })
    const face = controller.inject()

    expect(face.addRow()).toBe('empty')
    expect(face.addRow('{ bad')).toBe('invalid')
    expect(face.addRow(JSON.stringify({
      mcpServers: {
        fs: { command: 'npx', args: ['-y', 'mcp-server'] },
      },
    }))).toBe('ok')
    expect(face.hooks.mcpCard.getSnapshot()).toMatchObject({
      dirty: true,
      rowInvalid: false,
      rows: [{ serverName: 'fs', status: 'idle' }],
    })

    face.save()
    // Save writes Allow first (default on for a non-empty list), then servers.
    await vi.waitFor(() => {
      expect(host.set).toHaveBeenCalledWith('allowConnect', true)
      expect(host.set).toHaveBeenCalledWith('servers', [{
        serverName: 'fs',
        command: 'npx',
        args: ['-y', 'mcp-server'],
      }])
    })
    expect(face.hooks.mcpCard.getSnapshot().dirty).toBe(false)
  })

  it('blocks save while a row is incomplete', async () => {
    const host = stubSettingsScope<McpSettings>()
    const controller = new McpCardController(host.scope)
    host.publish({ status: 'ready', writable: true, value: { servers: [] }, base: {}, user: {} })
    const face = controller.inject()
    // Force an incomplete row via legacy edit after paste of a valid name-only edge is skipped;
    // seed one incomplete draft through save path is not possible — inject via second paste then edit.
    face.addRow(JSON.stringify({
      mcpServers: { only: { command: 'npx' } },
    }))
    face.editRow(0, { command: '' })
    expect(face.hooks.mcpCard.getSnapshot().rowInvalid).toBe(true)
    face.save()
    expect(host.set).not.toHaveBeenCalled()
    expect(face.hooks.mcpCard.getSnapshot().showErrors).toBe(true)
  })

  it('expands a Cursor mcpServers object on add', () => {
    const host = stubSettingsScope<McpSettings>()
    const controller = new McpCardController(host.scope)
    host.publish({ status: 'ready', writable: true, value: { servers: [] }, base: {}, user: {} })
    const face = controller.inject()
    face.addRow(JSON.stringify({
      mcpServers: {
        demo: { command: 'npx', args: ['-y', 'demo-mcp'] },
      },
    }))
    face.addRow(JSON.stringify({
      mcpServers: {
        other: { command: 'npx', args: ['other-mcp'] },
      },
    }))
    expect(face.hooks.mcpCard.getSnapshot().rows).toEqual([
      {
        serverName: 'demo',
        transport: 'stdio',
        command: 'npx',
        url: '',
        args: '-y, demo-mcp',
        cwd: '',
        cwdAllowWorkspace: false,
        enabled: true,
        status: 'idle',
        toolCount: 0,
        oauth: undefined,
      },
      {
        serverName: 'other',
        transport: 'stdio',
        command: 'npx',
        url: '',
        args: 'other-mcp',
        cwd: '',
        cwdAllowWorkspace: false,
        enabled: true,
        status: 'idle',
        toolCount: 0,
        oauth: undefined,
      },
    ])
  })

  it('requires workspace-cwd ack before save when cwd is set', async () => {
    const host = stubSettingsScope<McpSettings>()
    const controller = new McpCardController(host.scope)
    host.publish({ status: 'ready', writable: true, value: { servers: [] }, base: {}, user: {} })
    const face = controller.inject()
    face.addRow(JSON.stringify({
      mcpServers: {
        pw: { command: 'npx', args: ['-y', '@playwright/mcp'], cwd: '.' },
      },
    }))
    expect(face.hooks.mcpCard.getSnapshot()).toMatchObject({
      cwdNeedsAck: true,
      dirty: true,
    })
    face.save()
    expect(host.set).not.toHaveBeenCalled()
    expect(face.hooks.mcpCard.getSnapshot().showErrors).toBe(true)

    face.setAllowWorkspaceCwd(true)
    expect(face.hooks.mcpCard.getSnapshot().cwdNeedsAck).toBe(false)
    face.save()
    await vi.waitFor(() => { expect(host.set).toHaveBeenCalled() })
    expect(host.set).toHaveBeenCalledWith('servers', [{
      serverName: 'pw',
      command: 'npx',
      args: ['-y', '@playwright/mcp'],
      cwd: '.',
      cwdAllowWorkspace: true,
    }])
  })

  it('reseeds from an external mutate instead of freezing an empty unsaved draft', () => {
    const host = stubSettingsScope<McpSettings>()
    const controller = new McpCardController(host.scope)
    host.publish({
      status: 'ready',
      writable: true,
      value: { servers: [], allowConnect: false, connected: [] },
      base: { servers: [], allowConnect: false },
      user: {},
    })
    const face = controller.inject()
    expect(face.hooks.mcpCard.getSnapshot()).toMatchObject({
      dirty: false,
      allowConnect: false,
      rows: [],
    })

    // Agent / Face settings.mutate landed servers while the card still showed empty.
    host.publish({
      status: 'ready',
      writable: true,
      value: {
        servers: [{ serverName: 'context7', command: 'npx', args: ['-y', '@upstash/context7-mcp'] }],
        allowConnect: true,
        connected: [{ id: 'mcp:context7', serverName: 'context7', kind: 'tools', toolCount: 2, status: 'connected' }],
      },
      user: {
        servers: [{ serverName: 'context7', command: 'npx', args: ['-y', '@upstash/context7-mcp'] }],
        allowConnect: true,
      },
    })

    const snap = face.hooks.mcpCard.getSnapshot()
    expect(snap.dirty).toBe(false)
    expect(snap.allowConnect).toBe(true)
    expect(snap.rows).toMatchObject([
      { serverName: 'context7', status: 'connected', toolCount: 2 },
    ])
  })

  it('keeps local paste edits when the scope updates underneath', () => {
    const host = stubSettingsScope<McpSettings>()
    const controller = new McpCardController(host.scope)
    host.publish({
      status: 'ready',
      writable: true,
      value: { servers: [], allowConnect: false },
      base: {},
      user: {},
    })
    const face = controller.inject()
    face.addRow(JSON.stringify({
      mcpServers: { local: { command: 'npx', args: ['local-mcp'] } },
    }))
    expect(face.hooks.mcpCard.getSnapshot().dirty).toBe(true)

    host.publish({
      value: {
        servers: [{ serverName: 'remote', command: 'npx' }],
        allowConnect: true,
        connected: [{ id: 'mcp:remote', serverName: 'remote', kind: 'tools', toolCount: 1 }],
      },
      user: { servers: [{ serverName: 'remote', command: 'npx' }], allowConnect: true },
    })

    const snap = face.hooks.mcpCard.getSnapshot()
    expect(snap.dirty).toBe(true)
    expect(snap.rows.map(r => r.serverName)).toEqual(['local'])
  })

  it('preserves per-server enabled:false across card Save', async () => {
    const host = stubSettingsScope<McpSettings>()
    const controller = new McpCardController(host.scope)
    host.publish({
      status: 'ready',
      writable: true,
      value: {
        servers: [{
          serverName: 'parked-one',
          command: 'npx',
          enabled: false,
        }],
        allowConnect: true,
        connected: [],
      },
      base: {},
      user: {
        servers: [{
          serverName: 'parked-one',
          command: 'npx',
          enabled: false,
        }],
        allowConnect: true,
      },
    })
    const face = controller.inject()
    expect(face.hooks.mcpCard.getSnapshot().rows).toMatchObject([
      { serverName: 'parked-one', enabled: false, status: 'idle' },
    ])
    face.editRow(0, { args: '-y, keep-enabled' })
    face.save()
    await vi.waitFor(() => { expect(host.set).toHaveBeenCalled() })
    expect(host.set).toHaveBeenCalledWith('servers', [{
      serverName: 'parked-one',
      command: 'npx',
      args: ['-y', 'keep-enabled'],
      enabled: false,
    }])
  })

  it('shows connecting overlay on rows while Host reconcile runs', () => {
    const host = stubSettingsScope<McpSettings>()
    const controller = new McpCardController(host.scope)
    host.publish({
      status: 'ready',
      writable: true,
      value: {
        servers: [{ serverName: 'context7', command: 'npx' }],
        allowConnect: true,
        connected: [],
        parked: [],
        connecting: ['context7'],
      },
      base: {},
      user: { servers: [{ serverName: 'context7', command: 'npx' }], allowConnect: true },
    })
    const face = controller.inject()
    expect(face.hooks.mcpCard.getSnapshot().rows).toMatchObject([
      { serverName: 'context7', status: 'connecting', toolCount: 0 },
    ])

    // Allow on + empty overlay → idle (deferred boot), not fake parked.
    host.publish({
      status: 'ready',
      writable: true,
      value: {
        servers: [{ serverName: 'context7', command: 'npx' }],
        allowConnect: true,
        connected: [],
        parked: [],
        connecting: [],
      },
      user: { servers: [{ serverName: 'context7', command: 'npx' }], allowConnect: true },
    })
    expect(face.hooks.mcpCard.getSnapshot().rows).toMatchObject([
      { serverName: 'context7', status: 'idle', toolCount: 0 },
    ])
  })
})
