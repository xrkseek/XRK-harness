/** What the browser half registers, and that it all leaves with the fiber. */

import { Context } from '@xrkseek/cordis'
import { describe, expect, it, vi } from 'vitest'
import { resolveSlotLabel } from '@xrkseek/client-ui-slots'
import { SlotRegistry } from '@xrkseek/client-runtime/client'
import { LocaleRuntime } from '@xrkseek/client-locale/client'
import { SettingsNavBinder, SettingsScopeBinder } from '@xrkseek/client-ui-settings/client'
import { apply, inject } from '@xrkseek/client-ui-settings-plugins/client'
import type {
  ConfigurablePluginsTabFace, PluginsSettingsSectionInjected,
} from '@xrkseek/client-ui-settings-plugins/client'

/**
 * The `remote` seat this plugin injects, reduced to the one call the plugin
 * makes on it. The stub test-runtime package in this repository ships no
 * remote double, so the spec states only what it needs.
 * @param ctx - context to provide the service on.
 */
function stubRemote(ctx: Context): void {
  const handlers = new Map<string, Set<(...args: unknown[]) => void>>()
  const pluginInventory = {
    list: async () => ({
      ok: true as const,
      value: {
        entries: [{ entryId: 'git-worktrees', enabled: false }],
      },
    }),
    setEnabled: async () => ({ ok: true as const }),
  }
  const remote = {
    $on: (key: string, handler: (...args: unknown[]) => void) => {
      const set = handlers.get(key) ?? new Set<(...args: unknown[]) => void>()
      set.add(handler)
      handlers.set(key, set)
      return () => { set.delete(handler) }
    },
    // Same shape the connection sink forwards with: a key and its argument list.
    $dispatch: (key: string, args: unknown[]) => {
      for (const handler of [...(handlers.get(key) ?? [])]) handler(...args)
    },
  }
  // Own property so apply's descriptor read finds pluginInventory (voice pattern).
  Object.defineProperty(remote, 'pluginInventory', {
    value: pluginInventory,
    writable: true,
    configurable: true,
    enumerable: true,
  })
  ctx.provide('remote', remote as never)
  ctx.provide('remote.pluginInventory', pluginInventory as never)
}

/**
 * @param served - namespaces the Host describes; omitted answers a failed read,
 * which is what most of these specs want (no card has anything to render).
 */
async function bench(served?: string[]) {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  // These specs assert the shipped Chinese copy, so they pin the locale rather
  // than the browser jsdom reports (the stub test-runtime package does not ship
  // the browser-language helper this file used to call).
  locale.setLocale('zh')
  const describeCredentials = vi.fn(() => Promise.resolve({ rpcId: 'c', result: { ok: false, error: {} } }))
  const describeSettings = vi.fn(() => Promise.resolve(served === undefined
    ? { rpcId: 's', result: { ok: false, error: {} } }
    : {
      rpcId: 's',
      result: {
        ok: true,
        value: {
          writable: true,
          hasDocument: true,
          namespaces: served.map(ns => ({
            ns, schema: {}, value: {}, applies: 'live', secrets: [], revision: 0,
          })),
        },
      },
    }))
  // The section binds its scopes through the Settings surface's service, and
  // forwarded Host events reach it through the same `$dispatch` handoff the
  // connection sink makes.
  stubRemote(ctx)
  ctx.provide('connection', {
    isLoopback: true,
    api: {
      settings: { describe: describeSettings },
      credentials: { describe: describeCredentials },
      sessions: {
        tools: () => Promise.resolve({
          rpcId: 'st',
          result: {
            ok: true,
            value: {
              agentPreset: 'default',
              cwd: '/tmp',
              workspaceLabel: 'tmp',
              tools: [],
            },
          },
        }),
      },
      skills: {
        list: () => Promise.resolve({
          rpcId: 'sk',
          result: {
            ok: true,
            value: {
              skills: [],
              workspace: { cwd: '/tmp', label: 'tmp' },
              documents: [],
            },
          },
        }),
        read: () => Promise.resolve({
          rpcId: 'skr',
          result: { ok: true, value: { kind: 'document', path: 'AGENTS.md', content: '' } },
        }),
      },
    },
  } as never)
  ctx.provide('sessions', {
    list: {
      getSnapshot: () => ({ current: undefined, byId: {}, order: [] }),
      subscribe: () => () => {},
    },
  } as never)
  await ctx.plugin(SettingsScopeBinder).await()
  new SettingsNavBinder(ctx)
  return { ctx, slots: ctx.get('slots') as SlotRegistry, describeCredentials, describeSettings }
}

function declareRoot(slots: SlotRegistry): () => void {
  const offRoot = slots.register({
    name: 'root',
    children: {
      'settings.section': { kind: 'list', scope: 'root' },
      'conversation.view': { kind: 'list', scope: 'session' },
      sidebar: { kind: 'single', scope: 'root' },
    },
  } as never, () => null)
  // Declared so Plugins home can inject into the DSH-style utility seat.
  const offSidebar = slots.register({
    name: 'sidebar',
    children: {
      'sidebar.utility.compact': { kind: 'list', scope: 'root' },
      'sidebar.utility': { kind: 'list', scope: 'root' },
    },
  } as never, () => null)
  return () => {
    offSidebar()
    offRoot()
  }
}

describe('ui-settings-plugins apply', () => {
  it('declares the services it uses', () => {
    expect(inject).toEqual([
      'slots', 'locale', 'connection', 'remote', 'remote.pluginInventory',
      'settingsScope', 'settingsNav',
    ])
  })

  it('registers one Plugins section and declares the tab and card slots', async () => {
    const { ctx, slots } = await bench()
    declareRoot(slots)

    await ctx.plugin({ inject: [...inject], apply }).await()

    const section = slots.entries('settings.section')[0]!
    expect(section.options).toMatchObject({ id: 'plugins', order: 15 })
    // The nav label is a locale-following thunk; owners resolve it at read time.
    expect(resolveSlotLabel(section.options.label)).toBe('插件')
    expect(slots.spec('settings.plugins.tab')).toMatchObject({ kind: 'list', scope: 'root' })
    const tabIds = slots.entries('settings.plugins.tab').map(e => e.options.id)
    expect(tabIds).toEqual(['configurable'])
    const tab = slots.entries('settings.plugins.tab')[0]!
    expect(tab.options).toMatchObject({ id: 'configurable', order: 0 })
    expect(resolveSlotLabel(tab.options.label)).toBe('插件配置')
    expect(slots.spec('settings.plugin.item')).toMatchObject({ kind: 'keyed', scope: 'root' })
    expect(slots.spec('plugins.bundle.config')).toMatchObject({ kind: 'keyed', scope: 'root' })
  })


  it('injects a live tab projection, the card directory, and one business face per card', async () => {
    const { ctx, slots } = await bench()
    declareRoot(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()

    const section = slots.entries('settings.section')[0]!
    const sectionFace = (section.inject as unknown as () => PluginsSettingsSectionInjected)()
    const initialTabs = sectionFace.hooks.tabs.getSnapshot()
    expect(initialTabs).toEqual([
      { id: 'configurable', order: 0, label: '插件配置' },
    ])
    expect(sectionFace.hooks.tabs.getSnapshot()).toBe(initialTabs)

    const listener = vi.fn()
    const unsubscribe = sectionFace.hooks.tabs.subscribe(listener)
    slots.register({ name: 'settings.plugins.tab', id: 'plain' } as never, () => null)
    expect(sectionFace.hooks.tabs.getSnapshot()).toEqual([
      { id: 'configurable', order: 0, label: '插件配置' },
      { id: 'plain', order: 0, label: '' },
    ])
    unsubscribe()

    const tab = slots.entries('settings.plugins.tab')[0]!
    const tabFace = (tab.inject as unknown as () => ConfigurablePluginsTabFace)()
    expect(Object.keys(tabFace.hooks)).toEqual(['configurablePlugins'])
    for (const entry of slots.entries('settings.plugin.item')) {
      const face = (entry as { inject?: () => unknown }).inject?.() as { hooks: Record<string, unknown> }
      // Each card injects exactly one snapshot store plus its own actions.
      expect(Object.keys(face.hooks)).toHaveLength(1)
    }
  })

  it('registers git attribution + product home + desktop power on General (no SSH card)', async () => {
    const { ctx, slots } = await bench()
    declareRoot(slots)
    slots.register({
      name: 'settings.section',
      id: 'general',
      order: 0,
      children: { 'settings.general.item': { kind: 'list', scope: 'root' } },
    } as never, () => null)

    await ctx.plugin({ inject: [...inject], apply }).await()

    await vi.waitFor(() => {
      const ids = slots.entries('settings.general.item').map(e => e.options.id)
      expect(ids).toEqual([
        'git-attribution',
        'desktop-product-home',
        'desktop-power',
      ])
      expect(ids).not.toContain('ssh-remote')
    })
  })

  it('ships former Advanced cards on the configuration list (no Advanced tab)', async () => {
    const { ctx, slots } = await bench(['auto-review'])
    declareRoot(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()

    const tabIds = slots.entries('settings.plugins.tab').map(e => e.options.id)
    expect(tabIds).not.toContain('advanced')
    expect(tabIds).toEqual(['configurable'])
    expect(slots.entries('conversation.view').map(e => e.options.id)).toEqual(['tools', 'skills'])
    const keys = slots.entries('settings.plugin.item').map(e => e.options.key)
    expect(keys).toEqual(expect.arrayContaining([
      'auto-review', 'memory-embed', 'host', 'process-channels',
    ]))
  })

  it('keys each card it ships on the settings namespace that card edits', async () => {
    const { ctx, slots } = await bench()
    declareRoot(slots)

    await ctx.plugin({ inject: [...inject], apply }).await()

    expect(slots.entries('settings.plugin.item').map(entry => entry.options.key))
      .toEqual([
        'mcp', 'git-worktrees', 'web-search', 'browser', 'computer-use', 'bash',
        'sandbox', 'agent-loop', 'workspace-inject', 'workspace-discovery',
        'asr', 'tts', 'image-gen', 'video-gen', 'video-analyze', 'curated-memory',
        'session-telemetry', 'a2a-inbound', 'external-agent', 'cron',
        'auto-review', 'memory-embed', 'process-channels', 'host',
      ])
  })

  it('dispatches every registered card after the Host answers once', async () => {
    // Face may serve only a subset (and namespaces other surfaces own, like
    // ui-theme). Community / first-party cards still list once registered —
    // filtering to Face alone hid self-hosted keys such as `modlens`.
    const { ctx, slots } = await bench(['agent-loop', 'ui-theme', 'mcp'])
    declareRoot(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()

    const tab = slots.entries('settings.plugins.tab')[0]!
    const face = (tab.inject as unknown as () => ConfigurablePluginsTabFace)()
    await vi.waitFor(() => {
      expect(face.hooks.configurablePlugins.getSnapshot().namespaces)
        .toEqual([
          'mcp', 'git-worktrees', 'web-search', 'browser', 'computer-use', 'bash',
          'sandbox', 'agent-loop', 'workspace-inject', 'workspace-discovery',
          'asr', 'tts', 'image-gen', 'video-gen', 'video-analyze', 'curated-memory',
          'session-telemetry', 'a2a-inbound', 'external-agent', 'cron',
          'auto-review', 'memory-embed', 'process-channels', 'host',
        ])
    })
  })

  it('re-reads the served namespaces when the Host commits a settings document', async () => {
    // Which namespaces the Host serves is a registration fact the wire never
    // announces on its own, so the tab rides the invalidation that can
    // accompany a changed composition.
    const { ctx, slots, describeSettings } = await bench(['bash'])
    declareRoot(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()
    await vi.waitFor(() => { expect(describeSettings).toHaveBeenCalled() })
    describeSettings.mockClear()

    ctx.remote.$dispatch('settings/document-updated', ['bash', 1])

    await vi.waitFor(() => { expect(describeSettings).toHaveBeenCalled() })
  })

  it('re-reads the served namespaces after a reconnect', async () => {
    const { ctx, slots, describeSettings } = await bench(['bash'])
    declareRoot(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()
    await vi.waitFor(() => { expect(describeSettings).toHaveBeenCalled() })
    describeSettings.mockClear()

    ctx.emit('connection/reset')

    await vi.waitFor(() => { expect(describeSettings).toHaveBeenCalled() })
  })

  it('re-reads the credential when the Host reports the watched reference changed', async () => {
    const { ctx, slots, describeCredentials } = await bench()
    declareRoot(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()
    await vi.waitFor(() => { expect(describeCredentials).toHaveBeenCalled() })
    describeCredentials.mockClear()

    // A key written on another surface changes no settings section, so this
    // event is the only thing that reaches the card.
    ctx.remote.$dispatch('credentials/updated', ['XRK_TAVILY_API_KEY'])

    await vi.waitFor(() => { expect(describeCredentials).toHaveBeenCalledTimes(1) })
  })

  it('ignores a credential change for a reference no card watches', async () => {
    const { ctx, slots, describeCredentials } = await bench()
    declareRoot(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()
    await vi.waitFor(() => { expect(describeCredentials).toHaveBeenCalled() })
    describeCredentials.mockClear()

    ctx.remote.$dispatch('credentials/updated', ['SOME_OTHER_KEY'])
    await Promise.resolve()

    expect(describeCredentials).not.toHaveBeenCalled()
  })

  it('registers into a declaration that arrives after apply', async () => {
    const { ctx, slots } = await bench()
    await ctx.plugin({ inject: [...inject], apply }).await()

    declareRoot(slots)

    await vi.waitFor(() => { expect(slots.entries('settings.section')).toHaveLength(1) })
  })

  it('collapses every contribution on teardown', async () => {
    const { ctx, slots } = await bench()
    declareRoot(slots)
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    expect(slots.entries('settings.plugin.item')).toHaveLength(24)

    await fiber.dispose()

    expect(slots.entries('settings.section')).toHaveLength(0)
    expect(slots.spec('settings.plugins.tab')).toBeUndefined()
    expect(slots.spec('settings.plugin.item')).toBeUndefined()
    expect(slots.spec('plugins.bundle.config')).toBeUndefined()
  })
})
