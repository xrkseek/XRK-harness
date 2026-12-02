/**
 * Live apply path for a short assistant one-liner must not throw (refresh =
 * replaceWindow works; sticky Slot conversation.view failure = apply/flush throw).
 */
import { describe, expect, it } from 'vitest'
import type {
  ChatSnapshot, ConversationEventInput, ConversationNodeDefinition,
  ConversationViewDefinition,
} from '@xrkseek/client-runtime/client'
import { ConversationNodeAssembler } from '@xrkseek/client-runtime/client'
import { deriveTurnTokenUsage } from '@xrkseek/xrk-token-meter/client'
import { assistantDefinition } from '../src/client/conversation-nodes/assistant.ts'
import { chatViewDefinition } from '../src/client/conversation-nodes/chat-snapshot-builder.ts'
import { commandDefinition } from '../src/client/conversation-nodes/command.ts'
import { compactionDefinition } from '../src/client/conversation-nodes/compaction.ts'
import { unknownFallbackDefinition } from '../src/client/conversation-nodes/fallback.ts'
import { nextStepInboxDefinition, nextTurnInboxDefinition } from '../src/client/conversation-nodes/inbox.ts'
import { messageDefinition } from '../src/client/conversation-nodes/message.ts'
import { retryDefinition } from '../src/client/conversation-nodes/retry.ts'
import { toolDefinition } from '../src/client/conversation-nodes/tool.ts'
import { turnErrorDefinition } from '../src/client/conversation-nodes/turn-error.ts'
import { turnMaxTokensDefinition } from '../src/client/conversation-nodes/turn-max-tokens.ts'
import { turnTailDefinition } from '../src/client/conversation-nodes/turn-tail.ts'
import { presentationPolicyFor } from '../src/client/conversation-nodes/presentation-policy.ts'
import { flowEntries } from '../src/client/conversation-nodes/process-groups.ts'
import {
  durableSteerPending, hasLiveAgentWork, isHistoricClosedTurn, latestTurnNumber,
} from '../src/client/chat/pending-input-chrome.ts'
import { hasActiveTurnSurface } from '../src/client/chat/flow-waiting.ts'

const DEFINITIONS: readonly ConversationNodeDefinition[] = [
  nextTurnInboxDefinition,
  nextStepInboxDefinition,
  messageDefinition,
  assistantDefinition,
  toolDefinition,
  commandDefinition,
  compactionDefinition,
  retryDefinition,
  turnErrorDefinition,
  turnMaxTokensDefinition,
  turnTailDefinition,
]

class TestEventDefinitions {
  entries(): readonly ConversationNodeDefinition[] { return DEFINITIONS }
  fallbackEntry(): ConversationNodeDefinition { return unknownFallbackDefinition }
}

class TestViewDefinitions {
  entries(): readonly ConversationViewDefinition[] { return [chatViewDefinition] }
}

function at(
  seq: number,
  type: string,
  data: unknown,
  extra: Record<string, unknown> = {},
): ConversationEventInput {
  return {
    event: {
      seq,
      time: 1_700_000_000_000 + seq,
      type,
      data,
      ...extra,
    } as unknown as ConversationEventInput['event'],
    view: undefined,
  }
}

function liveAssembler(): ConversationNodeAssembler {
  return new ConversationNodeAssembler(new TestEventDefinitions(), new TestViewDefinitions())
}

function snapshot(value: ConversationNodeAssembler): ChatSnapshot {
  const current = value.snapshot('chat') as ChatSnapshot | undefined
  if (current === undefined) throw new Error('chat view was not registered')
  return current
}

function flushEach(value: ConversationNodeAssembler, entries: readonly ConversationEventInput[]): void {
  for (const entry of entries) {
    value.append(entry)
    value.flush()
  }
}

function shortTurn(opts: {
  readonly assistantSource?: unknown
  readonly withChunk?: boolean
}): ConversationEventInput[] {
  const source = opts.assistantSource === undefined
    ? { kind: 'model', provider: 'fake', model: 'fake' }
    : opts.assistantSource
  const rows: ConversationEventInput[] = [
    at(1, 'user/message', {
      id: 'umsg_1',
      role: 'user',
      content: [{ type: 'text', text: '你好' }],
      source: { kind: 'user' },
    }, { surfaceOp: 'append' }),
    at(2, 'turn/start', { turn: 1 }),
    at(3, 'step/start', { turn: 1, step: 1 }),
  ]
  if (opts.withChunk !== false) {
    rows.push(at(4, 'assistant/chunk', {
      turn: 1,
      step: 1,
      chunk: { type: 'text-delta', index: 0, text: '好的' },
    }))
  }
  rows.push(
    at(5, 'assistant/message', {
      turn: 1,
      step: 1,
      message: {
        id: 'amsg_1',
        role: 'assistant',
        content: [{ type: 'text', text: '好的' }],
        source,
      },
    }, { surfaceOp: 'append' }),
    at(6, 'step/end', { turn: 1, step: 1 }),
    at(7, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
  )
  return rows
}

describe('short one-liner live flush (subagent-shaped)', () => {
  it('incremental append+flush does not throw and keeps chat readable', () => {
    const value = liveAssembler()
    expect(() => flushEach(value, shortTurn({}))).not.toThrow()
    const snap = snapshot(value)
    const kinds = [...snap.nodes.values()].map(node => node.kind)
    expect(kinds).toContain('user')
    expect(kinds).toContain('assistant-step')
    expect(kinds).toContain('turn-tail')
    // ChatView pre-seat scans must survive the settled tip.
    const rows = [...snap.nodes.values()]
    const latest = latestTurnNumber(snap.timeline)
    expect(() => {
      void hasLiveAgentWork(rows, latest)
      for (const node of rows) {
        void isHistoricClosedTurn(node.location, latest)
        void durableSteerPending(node.kind, node.location, 1, false)
      }
      const policy = presentationPolicyFor('standard')
      void flowEntries(snap.order, key => snap.nodes.get(key), {
        grouping: policy.stepGrouping,
        latestTurn: latest,
        turnClosed: turn => snap.timeline.turns.get(turn)?.status === 'closed',
      })
      void hasActiveTurnSurface(snap.legacy.partial, snap.legacy.runningCalls.length, snap.timeline)
    }).not.toThrow()
  })

  it('replaceWindow of the same short turn also stays green', () => {
    const value = liveAssembler()
    const entries = shortTurn({})
    expect(() => {
      value.replaceWindow(entries, false)
      value.flush()
    }).not.toThrow()
    expect([...snapshot(value).nodes.values()].some(n => n.kind === 'turn-tail')).toBe(true)
  })

  it('deriveTurnTokenUsage must not throw when assistant source is incomplete', () => {
    // Live Face can stamp partial provenance; refresh history is usually complete.
    // A throw here aborts assembler flush → sticky conversation.view until remount.
    const events = shortTurn({
      assistantSource: { kind: 'model' },
      withChunk: false,
    }).map(entry => entry.event)
    expect(() => deriveTurnTokenUsage(events as never)).not.toThrow()
  })

  it('deriveTurnTokenUsage must not throw when provider/model are empty strings', () => {
    const events = shortTurn({
      assistantSource: { kind: 'model', provider: '', model: '' },
      withChunk: false,
    }).map(entry => entry.event)
    expect(() => deriveTurnTokenUsage(events as never)).not.toThrow()
  })

  it('live flush with incomplete assistant source must not freeze chat', () => {
    const value = liveAssembler()
    expect(() => flushEach(value, shortTurn({
      assistantSource: { kind: 'model' },
      withChunk: true,
    }))).not.toThrow()
    expect([...snapshot(value).nodes.values()].some(n => n.kind === 'turn-tail')).toBe(true)
  })

  it('live flush with missing user message.source must not abort matchInput', () => {
    const value = liveAssembler()
    const rows = shortTurn({})
    rows[0] = at(1, 'user/message', {
      id: 'umsg_1',
      role: 'user',
      content: [{ type: 'text', text: '你好' }],
      // source omitted — history / fixture / opaque wire
    }, { surfaceOp: 'append' })
    expect(() => flushEach(value, rows)).not.toThrow()
    expect([...snapshot(value).nodes.values()].some(n => n.kind === 'turn-tail')).toBe(true)
  })
})
