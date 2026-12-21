/**
 * Queue snapshot semantics: authoritative replacement after every host-side
 * change, reconnect re-baselining, pre-instantiation buffering, editable-text
 * projection, and snapshot reference stability.
 */
import { describe, expect, it } from 'vitest'
import { createUserMessage } from '@xrkseek/xrk-llm'
import type { ContentBlock, UserMessage } from '@xrkseek/xrk-llm/types'
import type { SessionEvent } from '@xrkseek/xrk-session/types'
import type { MessageId, MuxFrame, RpcId, SessionId } from '@xrkseek/xrk-api-remotes/client'
import { Session } from '../src/client/sessions/session.ts'
import { SessionManager } from '../src/client/sessions/manager.ts'
import { FakeApiClient, fakeRemote } from './fake-api.client.ts'

const SID = 'fk-q1' as SessionId
const text = (value: string): ContentBlock[] => [{ type: 'text', text: value }]
const rid = (id: string): RpcId => id as RpcId
const iid = (id: string): MessageId => id as MessageId

interface QueueFixture {
  id: string
  body: string
  content?: ContentBlock[]
  placement?: 'queued' | 'steering'
  message?: UserMessage
}

/** Build one authoritative queue snapshot. */
function queueFrame(items: QueueFixture[]): MuxFrame {
  return {
    type: 'session/queue',
    sessionId: SID,
    items: items.map(item => ({
      id: iid(item.id),
      placement: item.placement ?? 'queued',
      message: item.message ?? createUserMessage({
        content: item.content ?? text(item.body),
        source: { kind: 'user', rpcId: rid(`rpc-${item.id}`) } as never,
      }),
    })),
  }
}

function makeSession(): Session {
  return new Session(SID, new FakeApiClient(), fakeRemote())
}

describe('queue snapshot intake', () => {
  it('projects stable ids, flat previews, and complete text', () => {
    const session = makeSession()
    session.handleMuxEnvelope(rid('env-1'), queueFrame([
      { id: 'q-1', body: '第一条  排队\n消息' },
    ]))
    const queue = session.getSnapshot().queue
    expect(typeof queue[0]?.messageId).toBe('string')
    expect(queue).toMatchObject([
      {
        id: 'q-1', placement: 'queued',
        content: [{ type: 'text', text: '第一条  排队\n消息' }],
        preview: '第一条 排队 消息', text: '第一条  排队\n消息',
      },
    ])
  })

  it('keeps handoff admit source on pending steers (not boss 插队 chrome)', () => {
    const session = makeSession()
    const handoffSource = {
      kind: 'handoff',
      form: 'notice',
      via: 'subagent',
      fromSessionId: 'sess_child',
      label: '打招呼子代理',
      rpcId: rid('rpc-handoff-1'),
    }
    session.handleMuxEnvelope(rid('env-handoff'), {
      type: 'session/queue',
      sessionId: SID,
      items: [{
        id: iid('admit-handoff'),
        placement: 'steering',
        message: createUserMessage({
          content: text('Partial / last answer:\n你好老板'),
          source: handoffSource as never,
        }),
      }],
    })
    const row = session.getSnapshot().queue[0]
    expect(row?.placement).toBe('steering')
    expect(row?.source).toMatchObject({
      kind: 'handoff',
      via: 'subagent',
      fromSessionId: 'sess_child',
      label: '打招呼子代理',
    })
    expect(row?.rpcId).toBe('rpc-handoff-1')
  })

  it('marks mixed-content messages non-editable while retaining their preview', () => {
    const session = makeSession()
    session.handleMuxEnvelope(rid('env-2'), queueFrame([{
      id: 'q-image',
      body: '',
      content: [{ type: 'text', text: 'hi' }, { type: 'image', data: 'x' } as never],
    }]))
    const queue = session.getSnapshot().queue
    expect(typeof queue[0]?.messageId).toBe('string')
    expect(queue).toMatchObject([
      {
        id: 'q-image', placement: 'queued',
        content: [{ type: 'text', text: 'hi' }, { type: 'image', data: 'x' }],
        preview: 'hi [image]', text: 'hi',
      },
    ])
  })

  it('caps previews at 200 code points and preserves the full editable text', () => {
    const session = makeSession()
    const body = '长'.repeat(201)
    session.handleMuxEnvelope(rid('env-3'), queueFrame([{ id: 'q-cap', body }]))
    const row = session.getSnapshot().queue[0]
    expect(Array.from(row?.preview ?? '')).toHaveLength(201)
    expect(row?.preview.endsWith('…')).toBe(true)
    expect(row?.text).toBe(body)
  })

  it('replaces content, order, and membership from each authoritative frame', () => {
    const session = makeSession()
    session.handleMuxEnvelope(rid('env-4'), queueFrame([
      { id: 'q-1', body: 'one' },
      { id: 'q-2', body: 'two' },
    ]))
    session.handleMuxEnvelope(rid('env-5'), queueFrame([
      { id: 'q-2', body: 'two edited' },
    ]))
    const queue = session.getSnapshot().queue
    expect(typeof queue[0]?.messageId).toBe('string')
    expect(queue).toMatchObject([
      {
        id: 'q-2', placement: 'queued',
        content: [{ type: 'text', text: 'two edited' }],
        preview: 'two edited', text: 'two edited',
      },
    ])
    session.handleMuxEnvelope(rid('env-6'), queueFrame([]))
    expect(session.getSnapshot().queue).toEqual([])
  })

  it('keeps the queue array reference stable across unrelated snapshot swaps', () => {
    const session = makeSession()
    session.handleMuxEnvelope(rid('env-7'), queueFrame([{ id: 'q-stable', body: '稳定' }]))
    const before = session.getSnapshot().queue
    session.handleAgentError('unrelated')
    expect(session.getSnapshot().queue).toBe(before)
  })

  it('retains steering placement and complete content in the same authoritative snapshot', () => {
    const session = makeSession()
    session.handleMuxEnvelope(rid('env-steering'), queueFrame([
      { id: 'q-next', body: 'later' },
      { id: 's-now', body: 'interrupt now', placement: 'steering' },
    ]))

    expect(session.getSnapshot().queue.map(item => ({
      id: item.id, placement: item.placement, content: item.content,
    }))).toEqual([
      { id: 'q-next', placement: 'queued', content: text('later') },
      { id: 's-now', placement: 'steering', content: text('interrupt now') },
    ])
  })

  it('hands off exactly one current occurrence when live steering becomes durable', async () => {
    const session = makeSession()
    await session.open()
    const message = createUserMessage({
      content: text('same message'),
      source: { kind: 'user' },
    })
    session.handleMuxEnvelope(rid('env-same-id'), queueFrame([
      { id: 's-first', body: '', placement: 'steering', message },
      { id: 's-second', body: '', placement: 'steering', message },
    ]))
    const durable = {
      seq: 0,
      time: 1_700_000_000_000,
      type: 'user/message',
      surfaceOp: 'append',
      data: message,
    } as SessionEvent

    session.handleMuxEnvelope(rid('env-durable'), {
      type: 'session/event', sessionId: SID, event: durable,
    })
    expect(session.getSnapshot().queue.map(item => item.id)).toEqual(['s-second'])

    session.handleMuxEnvelope(rid('env-reused-id'), queueFrame([
      { id: 's-later', body: '', placement: 'steering', message },
    ]))
    session.handleMuxEnvelope(rid('env-replayed-durable'), {
      type: 'session/event', sessionId: SID, event: durable,
    })
    expect(session.getSnapshot().queue.map(item => item.id)).toEqual(['s-later'])
  })

  it('hands off live steering when the agent claims it as a user message', async () => {
    const session = makeSession()
    await session.open()
    const message = createUserMessage({
      content: text('claimed steering'),
      source: { kind: 'user' },
    })
    session.handleMuxEnvelope(rid('env-claimed'), queueFrame([
      { id: 's-claimed', body: '', placement: 'steering', message },
    ]))

    session.handleMuxEnvelope(rid('env-user-message'), {
      type: 'session/event',
      sessionId: SID,
      event: {
        seq: 0,
        time: 1_700_000_000_000,
        type: 'user/message',
        surfaceOp: 'append',
        data: message,
      },
    })

    expect(session.getSnapshot().queue).toEqual([])
  })

  it('retires a steering row by prompt rpcId when the durable message gets a fresh id', async () => {
    const session = makeSession()
    await session.open()
    // The Host re-mints the message id on promotion, so the admit id and the
    // durable id never match: only the prompt rpcId ties the row to its event.
    session.handleMuxEnvelope(rid('env-promote'), queueFrame([
      { id: 'admit-77', body: '插队带图', placement: 'steering' },
    ]))
    expect(session.getSnapshot().queue.map(row => row.id)).toEqual(['admit-77'])

    session.handleMuxEnvelope(rid('env-promoted'), {
      type: 'session/event',
      sessionId: SID,
      event: {
        seq: 0,
        time: 1_700_000_000_000,
        type: 'user/message',
        surfaceOp: 'append',
        data: {
          id: 'msg-minted',
          role: 'user',
          content: text('插队带图'),
          source: { kind: 'user', rpcId: 'rpc-admit-77' },
        },
      },
    })

    expect(session.getSnapshot().queue).toEqual([])
  })

  it('retires an rpcId-less steering row when an unstamped durable exact-covers it', async () => {
    const session = makeSession()
    await session.open()
    session.handleMuxEnvelope(rid('env-unstamped-ghost'), {
      type: 'session/queue',
      sessionId: SID,
      items: [{
        id: iid('admit-unstamped'),
        placement: 'steering',
        message: createUserMessage({
          content: text('三科都有几道题'),
          source: { kind: 'user' },
        }),
      }],
    })
    expect(session.getSnapshot().queue.map(row => row.id)).toEqual(['admit-unstamped'])

    session.handleMuxEnvelope(rid('env-unstamped-durable'), {
      type: 'session/event',
      sessionId: SID,
      event: {
        seq: 0,
        time: 1_700_000_000_000,
        type: 'user/message',
        surfaceOp: 'append',
        data: {
          id: 'umsg_plain',
          role: 'user',
          content: text('三科都有几道题'),
          source: { kind: 'user' },
        },
      },
    })

    expect(session.getSnapshot().queue).toEqual([])
  })

  it('retires an rpcId-less steering row when stamped durable text covers it', async () => {
    const session = makeSession()
    await session.open()
    // Admit listed without source.rpcId (queue race) while a sibling steer
    // already stamped the durable row — messageId cannot match umsg_*.
    session.handleMuxEnvelope(rid('env-ghost'), {
      type: 'session/queue',
      sessionId: SID,
      items: [{
        id: iid('admit-ghost'),
        placement: 'steering',
        message: createUserMessage({
          content: text('9974我还没更新'),
          source: { kind: 'user' },
        }),
      }],
    })
    expect(session.getSnapshot().queue.map(row => row.id)).toEqual(['admit-ghost'])
    expect(session.getSnapshot().queue[0]?.rpcId).toBeUndefined()

    session.handleMuxEnvelope(rid('env-stamped'), {
      type: 'session/event',
      sessionId: SID,
      event: {
        seq: 0,
        time: 1_700_000_000_000,
        type: 'user/message',
        surfaceOp: 'append',
        data: {
          id: 'umsg_fresh',
          role: 'user',
          content: text('9974我还没更新'),
          source: { kind: 'user', rpcId: 'rpc-other-steer' },
        },
      },
    })

    expect(session.getSnapshot().queue).toEqual([])
  })

  it('retires an rpcId-less image-only steering row when durable media covers it', async () => {
    const session = makeSession()
    await session.open()
    const attachment = {
      attachmentId: 'sha256:ghostimg',
      mediaType: 'image/png' as const,
      bytes: 12,
      width: 8,
      height: 8,
    }
    session.handleMuxEnvelope(rid('env-img-ghost'), {
      type: 'session/queue',
      sessionId: SID,
      items: [{
        id: iid('admit-img-ghost'),
        placement: 'steering',
        message: createUserMessage({
          content: [{ type: 'image', attachment } as never],
          source: { kind: 'user' },
        }),
      }],
    })
    expect(session.getSnapshot().queue[0]?.text).toBe('')
    expect(session.getSnapshot().queue[0]?.rpcId).toBeUndefined()

    session.handleMuxEnvelope(rid('env-img-stamped'), {
      type: 'session/event',
      sessionId: SID,
      event: {
        seq: 0,
        time: 1_700_000_000_000,
        type: 'user/message',
        surfaceOp: 'append',
        data: {
          id: 'umsg_img',
          role: 'user',
          content: [
            { type: 'image', attachment },
            { type: 'text', text: '看图' },
          ],
          source: { kind: 'user', rpcId: 'rpc-sibling' },
        },
      },
    })

    expect(session.getSnapshot().queue).toEqual([])
  })

  it('does not retire a handoff steer when a boss durable only substring-covers it', async () => {
    const session = makeSession()
    await session.open()
    const handoffSource = {
      kind: 'handoff' as const,
      form: 'notice' as const,
      via: 'subagent' as const,
      fromSessionId: 'sess_child',
      label: '发版员',
    }
    session.handleMuxEnvelope(rid('env-handoff-pending'), {
      type: 'session/queue',
      sessionId: SID,
      items: [{
        id: iid('admit-handoff'),
        placement: 'steering',
        message: createUserMessage({
          content: text('done'),
          source: handoffSource,
        }),
      }],
    })
    expect(session.getSnapshot().queue.map(row => row.id)).toEqual(['admit-handoff'])

    // Boss durable stamped with rpc; body happens to contain handoff prose.
    session.handleMuxEnvelope(rid('env-boss-stamped'), {
      type: 'session/event',
      sessionId: SID,
      event: {
        seq: 0,
        time: 1_700_000_000_000,
        type: 'user/message',
        surfaceOp: 'append',
        data: {
          id: 'umsg_boss',
          role: 'user',
          content: text('please confirm when done'),
          source: { kind: 'user', rpcId: 'rpc-boss' },
        },
      },
    })

    expect(session.getSnapshot().queue.map(row => row.id)).toEqual(['admit-handoff'])
  })

  it('retires every coalesced steer row from rpcId plus rpcIds', async () => {
    const session = makeSession()
    await session.open()
    session.handleMuxEnvelope(rid('env-batch'), queueFrame([
      { id: 'admit-a', body: 'A', placement: 'steering' },
      { id: 'admit-b', body: 'B', placement: 'steering' },
    ]))
    expect(session.getSnapshot().queue.map(row => row.id)).toEqual(['admit-a', 'admit-b'])

    session.handleMuxEnvelope(rid('env-merged'), {
      type: 'session/event',
      sessionId: SID,
      event: {
        seq: 0,
        time: 1_700_000_000_000,
        type: 'user/message',
        surfaceOp: 'append',
        data: {
          id: 'msg-merged',
          role: 'user',
          content: text('A\n\nB'),
          source: { kind: 'user', rpcId: 'rpc-admit-a' },
          rpcIds: ['rpc-admit-b'],
        },
      },
    })

    expect(session.getSnapshot().queue).toEqual([])
  })

  it('keeps attachment block identity across queue publishes', () => {
    const session = makeSession()
    const attachment = {
      attachmentId: 'sha256:aaa',
      mediaType: 'image/png',
      bytes: 128,
      width: 8,
      height: 9,
    }
    const withImage: ContentBlock[] = [{ type: 'image', attachment } as never]
    session.handleMuxEnvelope(rid('env-img-1'), queueFrame([
      { id: 's-img', body: '', content: withImage, placement: 'steering' },
    ]))
    const first = session.getSnapshot().queue[0]?.content[0]

    // Every queue publish re-spreads the Host block. A fresh object identity
    // re-arms MessageImage's load effect, dropping the thumbnail back to its
    // loading state mid-flight.
    session.handleMuxEnvelope(rid('env-img-2'), queueFrame([
      { id: 's-img', body: '', content: withImage, placement: 'steering' },
    ]))
    expect(session.getSnapshot().queue[0]?.content[0]).toBe(first)

    // A different attachment must not inherit the carried-over block.
    session.handleMuxEnvelope(rid('env-img-3'), queueFrame([
      {
        id: 's-img',
        body: '',
        content: [{ type: 'image', attachment: { ...attachment, attachmentId: 'sha256:bbb' } } as never],
        placement: 'steering',
      },
    ]))
    const swapped = session.getSnapshot().queue[0]?.content[0] as { attachment?: { attachmentId?: string } }
    expect(swapped.attachment?.attachmentId).toBe('sha256:bbb')
  })
})

describe('queue operation transport', () => {
  it('addresses the session.updateQueue RPC and patches mirror text on accepted edit', async () => {
    const api = new FakeApiClient()
    const session = new Session(SID, api, fakeRemote())
    session.handleMuxEnvelope(rid('env-op'), queueFrame([{ id: 'q-op', body: 'pending' }]))

    await expect(session.updateQueue(iid('q-op'), { kind: 'edit', content: text('next') }))
      .resolves.toEqual({ ok: true, value: { accepted: true } })
    await expect(session.updateQueue(iid('q-op'), { kind: 'steer' }))
      .resolves.toEqual({ ok: true, value: { accepted: true } })
    expect(api.callsOf('session.updateQueue')).toEqual([
      {
        sessionId: SID,
        itemId: 'q-op',
        action: { kind: 'edit', content: text('next') },
      },
      {
        sessionId: SID,
        itemId: 'q-op',
        action: { kind: 'steer' },
      },
    ])
    // Accepted edit patches the local mirror immediately so QueueDock does not
    // flash the pre-edit body while waiting for the next session/queue frame.
    // Steer still waits for Host publish for placement.
    expect(session.getSnapshot().queue.map(row => ({ id: row.id, text: row.text }))).toEqual([
      { id: 'q-op', text: 'next' },
    ])
  })
})

describe('queue reconnect semantics', () => {
  it('session/subscribed clears stale state before the fresh snapshot lands', () => {
    const session = makeSession()
    session.handleMuxEnvelope(rid('e1'), queueFrame([{ id: 'q-old', body: '旧连接' }]))
    session.handleMuxEnvelope(rid('e2'), { type: 'session/subscribed', sessionId: SID, lastSeq: 10 })
    expect(session.getSnapshot().queue).toEqual([])
    session.handleMuxEnvelope(rid('e3'), queueFrame([{ id: 'q-new', body: '新基线' }]))
    expect(session.getSnapshot().queue.map(row => row.id)).toEqual(['q-new'])
  })

  it('resync does not clear a baseline that raced ahead of the host connection signal', async () => {
    const session = makeSession()
    session.handleMuxEnvelope(rid('e1'), { type: 'session/subscribed', sessionId: SID, lastSeq: 5 })
    session.handleMuxEnvelope(rid('e2'), queueFrame([{ id: 'q-fresh', body: '新基线' }]))
    await session.resync()
    expect(session.getSnapshot().queue.map(row => row.id)).toEqual(['q-fresh'])
  })

  it('running-status changes never guess at queue retirement', () => {
    const session = makeSession()
    session.handleMuxEnvelope(rid('e1'), queueFrame([{ id: 'q-live', body: '保留' }]))
    session.handleRunning(true)
    session.handleRunning(false)
    expect(session.getSnapshot().queue.map(row => row.id)).toEqual(['q-live'])
  })
})

describe('manager buffering of queue snapshots', () => {
  it('replays only the latest snapshot for an uninstantiated session', () => {
    const manager = new SessionManager(new FakeApiClient(), fakeRemote())
    manager.handleMuxEnvelope({ rpcId: rid('b1'), payload: queueFrame([{ id: 'q-old', body: '旧' }]) })
    manager.handleMuxEnvelope({ rpcId: rid('b2'), payload: queueFrame([{ id: 'q-new', body: '新' }]) })
    expect(manager.get(SID).getSnapshot().queue.map(row => row.id)).toEqual(['q-new'])
  })

  it('subscribed drops the prior-generation snapshot while preserving answerable frames', () => {
    const manager = new SessionManager(new FakeApiClient(), fakeRemote())
    manager.handleMuxEnvelope({ rpcId: rid('g1a'), payload: queueFrame([{ id: 'q-g1', body: '第一代' }]) })
    manager.handleMuxEnvelope({
      rpcId: rid('g1b'),
      payload: { type: 'approval/requested', sessionId: SID, approvalId: 'ap-1' as never, toolName: 'bash' },
    })
    manager.handleMuxEnvelope({
      rpcId: rid('g2a'),
      payload: { type: 'session/subscribed', sessionId: SID, lastSeq: 3 },
    })
    manager.handleMuxEnvelope({ rpcId: rid('g2b'), payload: queueFrame([{ id: 'q-g2', body: '第二代' }]) })
    const snapshot = manager.get(SID).getSnapshot()
    expect(snapshot.queue.map(row => row.id)).toEqual(['q-g2'])
    expect(snapshot.pending.map(pending => pending.kind)).toEqual(['approval'])
  })
})
