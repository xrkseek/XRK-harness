/**
 * Projection value store (push model; session-projection subsystem page:
 * docs/subsystems/session-projection.md): the single
 * higher-seq-wins rule on both paths (a stale baseline cannot overwrite a
 * newer push frame; a replayed frame cannot regress), capability absence as
 * undefined, generation truncation, and the Session/manager wiring (tail-page
 * seeding, session/projection frame routing pre- and post-instantiation, the
 * list rows' title projection).
 */
import { describe, expect, it } from 'vitest'
import type { SessionId } from '@xrkseek/xrk-api-remotes/client'
import { ProjectionValueStore } from '../src/client/sessions/projection-store.ts'
import { Session } from '../src/client/sessions/session.ts'
import { SessionManager } from '../src/client/sessions/manager.ts'
import { FakeApiClient, fakeRemote, ok } from './fake-api.client.ts'
import { entries, plainTurn } from './event-script.client.ts'

// Test-domain keys merged into the projection map (the Service Definition package's
// pure-type outlet), the same way domain host plugins merge theirs.
declare module '@xrkseek/xrk-session-projection/types' {
  interface SessionProjectionMap {
    'test/marks': { marks: string[] }
  }
}

const SID = 'fk-s1' as SessionId

describe('ProjectionValueStore semantics', () => {
  it('reads undefined until a value lands (capability absence)', () => {
    const store = new ProjectionValueStore()
    expect(store.get('test/marks')).toBeUndefined()
    expect(store.faceOf('test/marks').getSnapshot()).toBeUndefined()
  })

  it('applies frames last-wins by seq: replayed and stale frames drop', () => {
    const store = new ProjectionValueStore()
    store.apply('test/marks', { marks: ['a'] }, 5)
    store.apply('test/marks', { marks: ['a', 'b'] }, 9)
    expect(store.get('test/marks')).toEqual({ marks: ['a', 'b'] })
    store.apply('test/marks', { marks: ['stale'] }, 5)
    store.apply('test/marks', { marks: ['equal'] }, 9)
    expect(store.get('test/marks')).toEqual({ marks: ['a', 'b'] })
  })

  it('does not pin wire null as a high-seq tombstone over a later string seed', () => {
    const store = new ProjectionValueStore()
    // List/subscribe often stamps every key with min(unit) asOfSeq; a null
    // title at that cut used to block history's string at the same-or-lower cut.
    store.apply('title', null, 45)
    expect(store.get('title')).toBeUndefined()
    store.seed({ asOfSeq: 26, values: { title: '只回一个字：好' } })
    expect(store.get('title')).toBe('只回一个字：好')
    // A later null clears (capability absent) without leaving a pin that
    // outranks a subsequent equal-cut string seed.
    store.apply('title', null, 50)
    expect(store.get('title')).toBeUndefined()
    store.seed({ asOfSeq: 50, values: { title: '只回一个字：好' } })
    expect(store.get('title')).toBe('只回一个字：好')
  })

  it('keeps a known title when a later open baseline omits the key', () => {
    const store = new ProjectionValueStore()
    store.apply('title', '侧栏好标题', 10)
    // Open/history cut often omits title while other units are present —
    // sticky last-good prevents sess_* flicker until an explicit null/clear.
    store.seed({ asOfSeq: 20, values: { 'test/marks': { marks: ['x'] } } })
    expect(store.get('title')).toBe('侧栏好标题')
    expect(store.get('test/marks')).toEqual({ marks: ['x'] })
    store.apply('title', null, 21)
    expect(store.get('title')).toBeUndefined()
  })

  it('a stale baseline can neither overwrite nor clear a newer frame; a fresh one reseeds and clears', () => {
    const store = new ProjectionValueStore()
    store.apply('test/marks', { marks: ['frame-20'] }, 20)
    // Stale cut: carried key loses to the newer frame; omitted key survives.
    store.seed({ asOfSeq: 10, values: { 'test/marks': { marks: ['baseline-10'] } } })
    expect(store.get('test/marks')).toEqual({ marks: ['frame-20'] })
    store.seed({ asOfSeq: 15, values: {} })
    expect(store.get('test/marks')).toEqual({ marks: ['frame-20'] })
    // Fresh cut: carried key reseeds…
    store.seed({ asOfSeq: 30, values: { 'test/marks': { marks: ['baseline-30'] } } })
    expect(store.get('test/marks')).toEqual({ marks: ['baseline-30'] })
    // …and an omitting fresh cut clears (capability absent as of the cut).
    store.seed({ asOfSeq: 40, values: {} })
    expect(store.get('test/marks')).toBeUndefined()
  })

  it('truncate drops rows past the durable baseline and keeps the rest', () => {
    const store = new ProjectionValueStore()
    store.apply('test/marks', { marks: ['durable'] }, 5)
    store.apply('other', 'phantom', 50)
    store.truncate(10)
    expect(store.get('test/marks')).toEqual({ marks: ['durable'] })
    expect(store.get('other')).toBeUndefined()
  })

  it('clear lets a shorter post-truncate baseline reseed', () => {
    const store = new ProjectionValueStore()
    store.seed({
      asOfSeq: 50,
      values: { 'test/marks': { marks: ['pre-cut-3-rounds'] } },
    })
    // Without clear, asOfSeq 10 loses to 50 — the delete→next-轮次 bug.
    store.seed({
      asOfSeq: 10,
      values: { 'test/marks': { marks: ['stale-lost'] } },
    })
    expect(store.get('test/marks')).toEqual({ marks: ['pre-cut-3-rounds'] })
    store.clear()
    store.seed({
      asOfSeq: 10,
      values: { 'test/marks': { marks: ['post-cut-1-round'] } },
    })
    expect(store.get('test/marks')).toEqual({ marks: ['post-cut-1-round'] })
  })

  it('reseal force-replaces at a shorter asOfSeq without a clear gap', () => {
    const store = new ProjectionValueStore()
    store.seed({
      asOfSeq: 50,
      values: {
        'test/marks': { marks: ['pre-cut-3-rounds'] },
        'test/extra': { marks: ['drop-me'] },
      },
    })
    store.reseal({
      asOfSeq: 10,
      values: { 'test/marks': { marks: ['post-cut-1-round'] } },
    })
    expect(store.get('test/marks')).toEqual({ marks: ['post-cut-1-round'] })
    expect(store.get('test/extra')).toBeUndefined()
  })

  it('notifies the key face on change (batched) and not on dropped applications', async () => {
    const store = new ProjectionValueStore()
    let keyTicks = 0
    let anyTicks = 0
    store.faceOf('test/marks').subscribe(() => { keyTicks += 1 })
    store.subscribeAny(() => { anyTicks += 1 })
    store.apply('test/marks', { marks: ['a'] }, 5)
    await Promise.resolve()
    expect(keyTicks).toBe(1)
    expect(anyTicks).toBe(1)
    store.apply('test/marks', { marks: ['replay'] }, 3)
    await Promise.resolve()
    expect(keyTicks).toBe(1)
    expect(anyTicks).toBe(1)
  })

  it('faces are identity-stable per key (the React binding cache premise)', () => {
    const store = new ProjectionValueStore()
    expect(store.faceOf('test/marks')).toBe(store.faceOf('test/marks'))
  })

  it('publishes one reference-stable whole-value snapshot until a row changes', () => {
    const store = new ProjectionValueStore()
    const empty = store.values()
    expect(store.values()).toBe(empty)
    store.apply('test/marks', { marks: ['a'] }, 1)
    const populated = store.values()
    expect(populated).toEqual({ 'test/marks': { marks: ['a'] } })
    expect(populated).not.toBe(empty)
    expect(store.values()).toBe(populated)
  })
})

describe('Session tail-page seeding', () => {
  it('seeds the store from a history response carrying a projections block', async () => {
    const api = new FakeApiClient()
    const session = new Session(SID, api, fakeRemote())
    api.onHistory = () => Promise.resolve(ok({
      events: entries(plainTurn(0, 0, '问', '答')) as never[], hasMore: false,
      projections: { asOfSeq: 5, values: { 'test/marks': { marks: ['from-baseline'] } } },
    } as never))
    await session.open()
    expect(session.projections.get('test/marks')).toEqual({ marks: ['from-baseline'] })
  })

  it('a resync serving a stale block keeps the newer pushed value (seq rule end to end)', async () => {
    const api = new FakeApiClient()
    const session = new Session(SID, api, fakeRemote())
    api.onHistory = () => Promise.resolve(ok({
      events: entries(plainTurn(0, 0, 'a', 'b')) as never[], hasMore: false,
      projections: { asOfSeq: 5, values: { 'test/marks': { marks: ['baseline'] } } },
    } as never))
    await session.open()
    session.projections.apply('test/marks', { marks: ['pushed-9'] }, 9)
    await session.resync()
    expect(session.projections.get('test/marks')).toEqual({ marks: ['pushed-9'] })
  })

  it('treats a blockless response as no reset: pushed values survive', async () => {
    const api = new FakeApiClient()
    const session = new Session(SID, api, fakeRemote())
    api.onHistory = () => Promise.resolve(ok({ events: entries(plainTurn(0, 0, 'a', 'b')) as never[], hasMore: false }))
    await session.open()
    session.projections.apply('test/marks', { marks: ['pushed'] }, 9)
    await session.resync()
    expect(session.projections.get('test/marks')).toEqual({ marks: ['pushed'] })
  })
})

describe('manager frame routing', () => {
  const sid = (s: string): SessionId => s as SessionId

  it('lands session/projection frames before instantiation and the Session adopts the same store', async () => {
    const api = new FakeApiClient()
    const manager = new SessionManager(api, fakeRemote())
    manager.handleMuxEnvelope({
      rpcId: 'p1' as never,
      payload: { type: 'session/projection', sessionId: sid('s1'), key: 'test/marks', value: { marks: ['early'] }, seq: 7 } as never,
    })
    const session = manager.get(sid('s1'))
    expect(session.projections.get('test/marks')).toEqual({ marks: ['early'] })
    // Frames after instantiation land in the same store.
    manager.handleMuxEnvelope({
      rpcId: 'p2' as never,
      payload: { type: 'session/projection', sessionId: sid('s1'), key: 'test/marks', value: { marks: ['later'] }, seq: 9 } as never,
    })
    expect(session.projections.get('test/marks')).toEqual({ marks: ['later'] })
  })

  it('projects the title key into list rows and truncates phantom rows on the subscribed baseline', async () => {
    const api = new FakeApiClient()
    const manager = new SessionManager(api, fakeRemote())
    api.onList = () => Promise.resolve(ok({
      items: [{ sessionId: sid('s1'), updatedAt: 1, running: false, blank: false }],
    }) as never)
    await manager.refreshList()
    manager.handleMuxEnvelope({
      rpcId: 't1' as never,
      payload: { type: 'session/projection', sessionId: sid('s1'), key: 'title', value: 'Projected title', seq: 4 } as never,
    })
    await Promise.resolve()
    expect(manager.getListSnapshot().items[0]?.title).toBe('Projected title')
    // The durable baseline says the host only knows up to seq 2: the row rode
    // lost state and must drop (the un-flushed title precedent).
    manager.handleMuxEnvelope({
      rpcId: 'sub' as never,
      payload: { type: 'session/subscribed', sessionId: sid('s1'), lastSeq: 2 } as never,
    })
    await Promise.resolve()
    expect(manager.getListSnapshot().items[0]?.title).toBeUndefined()
  })

  it('keeps a known list title across a cold-miss pull (null / omitted)', async () => {
    const api = new FakeApiClient()
    const manager = new SessionManager(api, fakeRemote())
    api.onList = () => Promise.resolve(ok({
      items: [{
        sessionId: sid('s1'), updatedAt: 1, running: false, blank: false,
        title: '侧栏好标题',
        projections: {
          asOfSeq: 2,
          values: { title: '侧栏好标题' },
        },
      }],
    }) as never)
    await manager.refreshList()
    expect(manager.getListSnapshot().items[0]?.title).toBe('侧栏好标题')

    // Cache race / hydrate miss: Host returns null title + explicit null in
    // the projections block — must not flash「会话 ·」/ wipe sticky.
    api.onList = () => Promise.resolve(ok({
      items: [{
        sessionId: sid('s1'), updatedAt: 2, running: false, blank: false,
        title: null,
        projections: {
          asOfSeq: 3,
          values: { title: null },
        },
      }],
    }) as never)
    await manager.refreshList()
    expect(manager.getListSnapshot().items[0]?.title).toBe('侧栏好标题')

    // A real non-empty title from Host still wins.
    api.onList = () => Promise.resolve(ok({
      items: [{
        sessionId: sid('s1'), updatedAt: 3, running: false, blank: false,
        title: '改名后',
        projections: {
          asOfSeq: 4,
          values: { title: '改名后' },
        },
      }],
    }) as never)
    await manager.refreshList()
    expect(manager.getListSnapshot().items[0]?.title).toBe('改名后')
  })

  it('projects every retained value into list rows with stable snapshot identity', async () => {
    const api = new FakeApiClient()
    const manager = new SessionManager(api, fakeRemote())
    api.onList = () => Promise.resolve(ok({
      items: [{
        sessionId: sid('s1'), updatedAt: 1, running: false, blank: false,
        projections: {
          asOfSeq: 2,
          values: { 'test/marks': { marks: ['baseline'] } },
        },
      }],
    }) as never)
    await manager.refreshList()
    const baseline = manager.getListSnapshot().items[0]?.projectionValues
    expect(baseline).toEqual({ 'test/marks': { marks: ['baseline'] } })
    expect(manager.getListSnapshot().items[0]?.projectionValues).toBe(baseline)

    // Non-title keys land in the store without rebuilding the sidebar (streaming
    // pressure/timeline must not dirty the list). Title push rebuilds the row.
    manager.handleMuxEnvelope({
      rpcId: 'p2' as never,
      payload: {
        type: 'session/projection', sessionId: sid('s1'), key: 'test/marks',
        value: { marks: ['live'] }, seq: 3,
      } as never,
    })
    await Promise.resolve()
    expect(manager.getListSnapshot().items[0]?.projectionValues).toBe(baseline)
    manager.handleMuxEnvelope({
      rpcId: 'p3' as never,
      payload: {
        type: 'session/projection', sessionId: sid('s1'), key: 'title',
        value: 'Named', seq: 4,
      } as never,
    })
    await Promise.resolve()
    const next = manager.getListSnapshot().items[0]?.projectionValues
    expect(next).toEqual({
      'test/marks': { marks: ['live'] },
      title: 'Named',
    })
    expect(next).not.toBe(baseline)
  })

  it('drops the projection store with the removed session', async () => {
    const api = new FakeApiClient()
    const manager = new SessionManager(api, fakeRemote())
    api.onList = () => Promise.resolve(ok({
      items: [{ sessionId: sid('s1'), updatedAt: 1, running: false, blank: false }],
    }) as never)
    await manager.refreshList()
    manager.handleMuxEnvelope({
      rpcId: 't1' as never,
      payload: { type: 'session/projection', sessionId: sid('s1'), key: 'title', value: 'Doomed', seq: 4 } as never,
    })
    manager.handleHostEnvelope({
      rpcId: 'rm' as never,
      payload: { type: 'host/session-removed', sessionId: sid('s1') } as never,
    })
    expect(manager.get(sid('s1')).projections.get('title')).toBeUndefined()
  })
})
