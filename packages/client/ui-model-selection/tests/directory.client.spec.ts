/**
 * ModelDirectory load/select cadence: soft-refresh must not flash `loading`
 * over a paintable catalog, and select must echo the pending route so the
 * composer seat checkmark moves on the click.
 */
import { describe, expect, it, vi } from 'vitest'
import type { ModelSelection, SessionId, SessionModels } from '@xrkseek/xrk-api-remotes/client'
import {
  MODELS_LOAD_TIMEOUT_MARKER,
  ModelDirectory,
} from '../src/client/directory.ts'

const sid = 's1' as SessionId

const catalog: SessionModels = {
  current: { provider: 'deepseek-official', model: 'deepseek-flash' },
  routable: true,
  groups: [{
    id: 'deepseek-official',
    name: 'DeepSeek',
    models: [
      { id: 'deepseek-flash', name: 'Flash' },
      { id: 'deepseek-v4-pro', name: 'Pro' },
    ],
  }],
  failures: [],
}

function okModels(value: SessionModels = catalog) {
  return Promise.resolve({ result: { ok: true as const, value } })
}

function okSelect(selected: ModelSelection) {
  return Promise.resolve({ result: { ok: true as const, value: { selected } } })
}

describe('ModelDirectory soft-refresh + optimistic select', () => {
  it('keeps status ready while refreshing a paintable catalog', async () => {
    let release!: (value: Awaited<ReturnType<typeof okModels>>) => void
    const sessions = {
      models: () => okModels(),
      selectModel: () => okSelect(catalog.current),
    }
    const directory = new ModelDirectory(sessions, sid, () => true)
    await directory.load()
    expect(directory.store.getSnapshot().status).toBe('ready')

    sessions.models = () => new Promise((resolve) => { release = resolve })
    const pending = directory.load()
    expect(directory.store.getSnapshot()).toMatchObject({
      status: 'ready',
      groups: catalog.groups,
    })
    release(await okModels({
      ...catalog,
      current: { provider: 'deepseek-official', model: 'deepseek-v4-pro' },
    }))
    await pending
    expect(directory.store.getSnapshot()).toMatchObject({
      status: 'ready',
      current: { provider: 'deepseek-official', model: 'deepseek-v4-pro' },
    })
  })

  it('settles to error when session.models throws so the menu is not stuck loading', async () => {
    const directory = new ModelDirectory({
      models: () => Promise.reject(new Error('socket closed')),
      selectModel: () => okSelect(catalog.current),
    }, sid, () => true)
    await expect(directory.load()).rejects.toThrow(/socket closed/)
    expect(directory.store.getSnapshot()).toMatchObject({
      status: 'error',
      error: 'socket closed',
      groups: [],
    })
  })

  it('flips to loading only when nothing is paintable yet', async () => {
    let release!: (value: Awaited<ReturnType<typeof okModels>>) => void
    const sessions = {
      models: () => new Promise((resolve) => { release = resolve }),
      selectModel: () => okSelect(catalog.current),
    }
    const directory = new ModelDirectory(sessions, sid, () => true)
    const pending = directory.load()
    expect(directory.store.getSnapshot().status).toBe('loading')
    release(await okModels())
    await pending
    expect(directory.store.getSnapshot().status).toBe('ready')
  })

  it('abandons a hung inflight load on resetConnected so the next load can settle', async () => {
    let calls = 0
    let releaseSecond!: (value: Awaited<ReturnType<typeof okModels>>) => void
    const sessions = {
      models: () => {
        calls += 1
        if (calls === 1) return new Promise(() => { /* never settles */ })
        return new Promise<Awaited<ReturnType<typeof okModels>>>((resolve) => {
          releaseSecond = resolve
        })
      },
      selectModel: () => okSelect(catalog.current),
    }
    const directory = new ModelDirectory(sessions, sid, () => true, 60_000)
    const hung = directory.load()
    expect(directory.store.getSnapshot().status).toBe('loading')
    directory.resetConnected()
    // Coalesce must not stick on the hung first promise.
    await Promise.resolve()
    expect(calls).toBe(2)
    expect(directory.store.getSnapshot().status).toBe('loading')
    releaseSecond(await okModels())
    await vi.waitFor(() => {
      expect(directory.store.getSnapshot().status).toBe('ready')
    })
    // Hung first load must not flip ready → error when/if it is abandoned.
    await expect(Promise.race([
      hung.then(() => 'settled'),
      new Promise((resolve) => setTimeout(() => resolve('still-hung'), 20)),
    ])).resolves.toBe('still-hung')
    expect(directory.store.getSnapshot().status).toBe('ready')
  })

  it('times out a hung session.models into error so Retry can recover', async () => {
    let calls = 0
    const sessions = {
      models: () => {
        calls += 1
        if (calls === 1) return new Promise(() => { /* hang */ })
        return okModels()
      },
      selectModel: () => okSelect(catalog.current),
    }
    const directory = new ModelDirectory(sessions, sid, () => true, 30)
    await expect(directory.load()).rejects.toThrow(MODELS_LOAD_TIMEOUT_MARKER)
    expect(directory.store.getSnapshot()).toMatchObject({
      status: 'error',
      error: MODELS_LOAD_TIMEOUT_MARKER,
      groups: [],
    })
    await directory.load()
    expect(directory.store.getSnapshot().status).toBe('ready')
    expect(calls).toBe(2)
  })

  it('echoes the pending selection while selectModel is in flight and rolls back on reject', async () => {
    type SelectReply = Awaited<ReturnType<typeof okSelect>> | {
      result: { ok: false; error: { code: string; message: string } }
    }
    let release!: (value: SelectReply) => void
    const sessions = {
      models: () => okModels(),
      selectModel: () => new Promise<SelectReply>((resolve) => { release = resolve }),
    }
    const directory = new ModelDirectory(sessions, sid, () => true)
    await directory.load()

    const next: ModelSelection = { provider: 'deepseek-official', model: 'deepseek-v4-pro' }
    const pending = directory.select(next)
    expect(directory.store.getSnapshot()).toMatchObject({
      status: 'selecting',
      current: next,
    })
    release({
      result: {
        ok: false as const,
        error: { code: 'model-unavailable', message: 'session already contains images' },
      },
    })
    await expect(pending).rejects.toThrow(/model-unavailable/)
    expect(directory.store.getSnapshot()).toMatchObject({
      status: 'error',
      current: catalog.current,
      error: 'model-unavailable: session already contains images',
    })
  })
})
