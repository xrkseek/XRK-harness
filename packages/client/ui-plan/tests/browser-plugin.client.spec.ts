/**
 * ui-plan browser half on a real SlotRegistry: Status header / details /
 * presence dock. Product /plan composer chip is retired.
 */
import { Context } from '@xrkseek/cordis'
import { describe, expect, it, vi } from 'vitest'
import { SlotRegistry } from '@xrkseek/client-runtime/client'
import type { SessionId } from '@xrkseek/client-runtime/client'
import { LocaleRuntime } from '@xrkseek/client-locale/client'
import { stubSettingsScope } from '@xrkseek/client-test-runtime'
import { apply, inject } from '../src/client/index.ts'
import { apply as nodeApply } from '../src/index.ts'

const SID = 's-plan' as SessionId

function providePlanServices(ctx: Context, extras?: {
  execute?: ReturnType<typeof vi.fn>
  sessions?: Record<string, unknown>
}): {
  execute: ReturnType<typeof vi.fn>
  layout: { openDetails: ReturnType<typeof vi.fn>; closeDetails: ReturnType<typeof vi.fn> }
  sessions: { binding: ReturnType<typeof vi.fn> }
} {
  const execute = extras?.execute ?? vi.fn((_sessionId: SessionId, _line: string) =>
    Promise.resolve({ ok: true, value: { commandId: 'c1', result: { kind: 'success' as const } } }))
  const commandsRemote = { execute }
  const layout = { openDetails: vi.fn(), closeDetails: vi.fn(), toggleSidebar: vi.fn() }
  const sessions = {
    binding: vi.fn(),
    refreshSubagents: vi.fn(),
    openSubagent: vi.fn(),
    open: vi.fn(),
    list: { getSnapshot: () => ({ byId: {} }) },
    ...extras?.sessions,
  }
  ctx.provide('remote', {
    commands: commandsRemote,
    changes: { fileDiff: vi.fn() },
    canvas: { list: vi.fn(), get: vi.fn() },
  })
  ctx.provide('remote.commands', commandsRemote)
  ctx.provide('remote.changes', { fileDiff: vi.fn() })
  ctx.provide('remote.canvas', { list: vi.fn(), get: vi.fn() })
  ctx.provide('locale', new LocaleRuntime(ctx))
  ctx.provide('layout', layout)
  ctx.provide('connection', { api: { host: { openPath: vi.fn() } } })
  ctx.provide('sessions', sessions)
  ctx.provide('workspaces', { connectWorkspace: vi.fn() })
  ctx.provide('settingsScope', { bind: () => stubSettingsScope().scope } as never)
  return { execute, layout, sessions: sessions as { binding: ReturnType<typeof vi.fn> } }
}

async function bench() {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({
    name: 'root',
    children: {
      'conversation.input.dock': { kind: 'list', scope: 'session' },
      'conversation.session.header.actions': { kind: 'list', scope: 'session' },
      'conversation.session.header.utilities': { kind: 'list', scope: 'session' },
      'details': { kind: 'single', scope: 'session' },
      'settings.general.item': { kind: 'list', scope: 'global' },
    },
  } as never, () => null)
  const wired = providePlanServices(ctx)
  return { ctx, slots, ...wired }
}

describe('ui-plan browser apply', () => {
  it('declares every service it binds', () => {
    expect(inject).toEqual([
      'slots', 'remote', 'remote.commands', 'remote.changes', 'remote.canvas', 'locale', 'layout',
      'connection', 'sessions', 'workspaces', 'settingsScope',
    ])
  })

  it('node-half apply is an intentional no-op', () => {
    expect(() => { nodeApply() }).not.toThrow()
  })

  it('does not register a composer plan chip seat', async () => {
    const b = await bench()
    const fiber = b.ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    expect(b.slots.entries('conversation.input.plan')).toHaveLength(0)
    await fiber.dispose()
  })

  it('Build steers implement anchored to the canvas doc without /plan off', async () => {
    const b = await bench()
    const prompt = vi.fn(() => Promise.resolve({ ok: true, value: { accepted: true } }))
    b.sessions.binding.mockReturnValue({ session: { prompt } })
    const fiber = b.ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    const details = b.slots.entries('details')[0]!
    type DetailsInject = {
      buildFromCanvas: (canvas: {
        id: string
        title: string
        revision: number
      }) => Promise<string | null>
    }
    const face = (details.inject as unknown as (id: SessionId) => DetailsInject)(SID)

    await expect(face.buildFromCanvas({ id: 'roadmap', title: 'Roadmap', revision: 2 })).resolves.toBeNull()
    expect(b.execute).not.toHaveBeenCalled()
    expect(prompt).toHaveBeenCalledWith(
      [{ type: 'text', text: 'Implement from the current canvas: Roadmap (canvas id: roadmap, revision 2)' }],
      'queue',
    )

    await fiber.dispose()
  })

  it('wires overview open/close into the layout details column', async () => {
    const b = await bench()
    const fiber = b.ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    expect(b.slots.entries('details')).toHaveLength(1)
    const header = b.slots.entries('conversation.session.header.actions')
      .find(e => e.options.id === 'preview')
    expect(header).toBeDefined()
    const face = (header!.inject as () => { openPreview: () => void; closePreview: () => void })()
    face.openPreview()
    expect(b.layout.openDetails).toHaveBeenCalledTimes(1)
    face.closePreview()
    expect(b.layout.closeDetails).toHaveBeenCalledTimes(1)
    await fiber.dispose()
  })

  it('registers the presence dock on the composer input.dock floor', async () => {
    const b = await bench()
    const fiber = b.ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    expect(b.slots.entries('conversation.input.dock').some(e => e.options.id === 'presence')).toBe(true)
    await fiber.dispose()
  })
})
