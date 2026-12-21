// @vitest-environment jsdom
// ChatView behavior: flow derivation, streaming isolation (Profiler counts),
// Tool seat ownership and selection handoff — driven through a scripted
// ObservableSnapshot fake, no wire or Tool presentation plugin.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useEffect } from 'react'
import type {
  AssistantMessageNode, CommandNode, CompactionSummaryNode, ConversationNode, ConversationSnapshot,
  ModelRetryNode, RunningToolCall, SessionId, SessionListState, SteeringMessageNode, ToolCallBlock, ToolResultNode, TurnErrorNode,
  TurnMaxTokensNode, UserMessageNode, WorkspaceListState,
} from '@xrkseek/client-runtime/client'
import { bindSnapshotSelector } from '@xrkseek/client-test-runtime'
import {
  createSnapshotStore, EMPTY_CONVERSATION_VIEWS, PendingWait,
} from '@xrkseek/client-runtime/client'
import { RpcId } from '@xrkseek/xrk-host-apiproxy/api'
import type {
  ChatNode, ChatNodeOwnerProps, ChatNodeViewProps, ChatViewSlotProps, SelectionTarget, UseChatNodeTurnData,
} from '@xrkseek/client-ui-conversation/client'
import { makeTranslate } from '@xrkseek/client-test-runtime'
import { zh as commonZh } from '@xrkseek/client-locale/src/locales/zh.ts'
import { createChatStore } from '../src/client/stores.ts'
import { ChatView, resetWaitingEpisodeClocksForTests } from '../src/client/chat/ChatView.tsx'
import { zh } from '../src/client/locales.ts'
import { AssistantNodeView } from '../src/client/chat/AssistantNodeView.tsx'
import { CommandNodeView, ManualCompactionNodeView } from '../src/client/chat/CommandNodeView.tsx'
import {
  CompactionNodeView, ContextMessageNodeView, RetryNodeView, TurnErrorNodeView,
  TurnMaxTokensNodeView, UnknownNodeView, UserMessageNodeView,
} from '../src/client/chat/MessageItem.tsx'
import { TurnTailNodeView } from '../src/client/chat/TurnTailNodeView.tsx'
import { formatRunDuration } from '../src/client/chat/message-chrome.ts'
import { chatSnapshotFixture } from './chat-snapshot-fixture.client.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  resetWaitingEpisodeClocksForTests()
})
// Keyless create() persists under the bare declared key; clear between cases
// so one harness's selection cannot rehydrate into the next.
beforeEach(() => {
  globalThis.localStorage?.clear?.()
  resetWaitingEpisodeClocksForTests()
})

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const SID = 's1' as SessionId
type RoutedChatNodeOwner = ChatNodeOwnerProps & { readonly node: ChatNode }

function snapshotBase(): ConversationSnapshot {
  return {
    sessionId: SID, views: EMPTY_CONVERSATION_VIEWS, chat: chatSnapshotFixture(), nodes: [],
    turnTimings: new Map(), turnEnds: new Map(), partial: null, runningCalls: [],
    pending: [], pendingSubmissions: [], queue: [], running: false, composerPhase: 'active', removed: false, openState: 'open', openError: null,
    hasMore: false, loadingOlder: false, promptError: null, blank: false, subagent: null, lastAgentError: null, waitYield: null,
  }
}

/** Scripted snapshot source: set() swaps the top-level object like the real Session. */
function makeSource(init?: Partial<ConversationSnapshot>) {
  const initial = { ...snapshotBase(), ...init }
  let snap: ConversationSnapshot = {
    ...initial,
    chat: init?.chat ?? chatSnapshotFixture(initial),
  }
  const subs = new Set<() => void>()
  return {
    set: (next: Partial<ConversationSnapshot>) => {
      const merged = { ...snap, ...next }
      snap = {
        ...merged,
        chat: Object.hasOwn(next, 'chat') && next.chat !== undefined
          ? next.chat
          : chatSnapshotFixture(merged, snap.chat),
      }
      for (const fn of [...subs]) fn()
    },
    source: {
      getSnapshot: () => snap,
      subscribe: (fn: () => void) => {
        subs.add(fn)
        return () => subs.delete(fn)
      },
    },
  }
}

const user = (seq: number, text: string): UserMessageNode => ({
  kind: 'user',
  seq,
  time: seq * 1000,
  content: [{ type: 'text', text }] as never,
  source: null,
})
/**
 * Fixture-only opener: production UserMessageNode has no `turn`, but the
 * snapshot fixture places a row on a Turn when `'turn' in node`. Rail
 * `navigation.items()` only lists Turns that own a visible user opener.
 */
const userOnTurn = (seq: number, text: string, turn: number): UserMessageNode => ({
  ...user(seq, text),
  turn,
} as UserMessageNode & { turn: number })
const steering = (seq: number, text: string): SteeringMessageNode => ({
  kind: 'steering',
  messageId: `steer-${seq}` as SteeringMessageNode['messageId'],
  seq,
  time: seq * 1000,
  content: [{ type: 'text', text }] as never,
  source: null,
})
const assistant = (seq: number, text: string, turn = 1): AssistantMessageNode => ({
  kind: 'assistant', seq, time: seq * 1_000, turn, step: 1, blocks: [{ kind: 'text', text }],
})
const retry = (seq: number): ModelRetryNode => ({
  kind: 'model-retry', retryId: 'chat-view-retry' as ModelRetryNode['retryId'],
  seq, time: seq * 1_000, turn: 1, step: 0,
  retryState: 'scheduled',
  provider: 'mock', mode: 'normal', policyKey: 'mock-normal',
  retry: 1, maxRetries: 2, delayMs: 450,
  failure: { code: 'TRANSPORT', message: '连接被重置' },
})
const turnError = (seq: number, code?: string): TurnErrorNode => ({
  kind: 'turn-error', seq, time: seq * 1_000, turn: 1, step: 0,
  message: seq === 2 ? 'API key is invalid' : 'plugin exploded',
  ...(code === undefined ? {} : { code }),
})
const turnMaxTokens = (seq: number): TurnMaxTokensNode => ({
  kind: 'turn-max-tokens', seq, time: seq * 1_000, turn: 1, step: 0,
})
const toolResult = (seq: number, callId: string, name = 'bash'): ToolResultNode => ({
  kind: 'tool-result', seq, time: seq * 1_000, callId,
  call: { name, argsRaw: `{"command":"cmd-${callId}","description":"run ${callId}"}` },
  callTime: seq * 1_000 - 500,
  content: [], isError: false, callView: null, resultView: null, subCalls: [],
})
const runningCall = (callId: string, name = 'bash'): RunningToolCall => ({
  callId, name, argsRaw: `{"command":"cmd-${callId}"}`, turn: 2, step: 1, time: 1_000, callView: null, subCalls: [],
})
const command = (over: Partial<CommandNode> = {}): CommandNode => ({
  kind: 'command', seq: 5, time: 5_000, commandId: 'cmd-1' as CommandNode['commandId'],
  name: 'plan', args: '', outcome: { kind: 'success', text: '已进入 plan mode' },
  ...over,
})
const compaction = (over: Partial<CompactionSummaryNode> = {}): CompactionSummaryNode => ({
  kind: 'compaction', seq: 8, time: 8_000,
  summary: '## 压缩摘要\n\n保留的事实。',
  summaryEventSeq: 7,
  shadowedItemCount: 16,
  shadowedTokenCount: 11_309,
  ...over,
})

/** Empty sessions-list hook for the global standard-kit seat. */
function emptySessions() {
  const store = createSnapshotStore<SessionListState>(
    { ids: [], byId: {}, current: undefined, phase: 'ready', subagentsByParent: {}, jobsBySession: {}, runningDirectSubagentCounts: {}, currentAddress: undefined })
  return bindSnapshotSelector(store)
}

function emptyWorkspaces() {
  const store = createSnapshotStore<WorkspaceListState>({
    items: [], archivedSessionIds: [], pinnedSessionIds: [], pinnedWorkspaceIds: [], state: 'idle', phase: 'ready', error: null,
    baselinesReady: true, recentWorkspaceId: undefined,
  })
  return bindSnapshotSelector(store)
}

function makeHarness(init?: Partial<ConversationSnapshot>) {
  const { set, source } = makeSource(init)
  // Projection values ride outside the snapshot; the rail's host outline is
  // injected here so a jump can target a Turn the loaded window never held.
  let turnOutline: unknown
  const openDetails = vi.fn<(t: SelectionTarget) => void>()
  const openFile = vi.fn<(path: string) => Promise<void>>().mockResolvedValue(undefined)
  const loadOlder = vi.fn()
  const retryOpen = vi.fn()
  const loadThrough = vi.fn(() => Promise.resolve())
  const inspectCall = vi.fn<(callId: string) => void>()
  // In-memory scroll memory matching the apply.ts per-session map contract.
  let savedScroll: ReturnType<ChatViewSlotProps['chatScroll']['read']> = null
  const chatScroll: ChatViewSlotProps['chatScroll'] = {
    save: (position) => { savedScroll = position },
    read: () => savedScroll,
  }
  const forkAt = vi.fn()
  const restoreAt = vi.fn()
  // Selection rides the REAL chat store (same construction path as
  // production; the view reads it through the PropsStore useStore share).
  const chat = createChatStore().create()
  const t = makeTranslate(zh, commonZh)
  const toolOwners: Array<{
    callId: string
    toolName: string
    block: ToolCallBlock
    selectedCallId: string | undefined
    openFile: ChatNodeOwnerProps['openFile']
    inspectCall: ChatNodeOwnerProps['inspectCall']
  }> = []
  const renderCommandSlot = ((_key: string, _owner: object, opts?: { fallback?: React.ReactNode }) =>
    opts?.fallback ?? null) as unknown as React.ComponentProps<typeof CommandNodeView>['renderSlot']
  const renderTurnTail = ((_key: string, _owner: object) => null) as unknown as
    React.ComponentProps<typeof TurnTailNodeView>['renderSlotChain']
  const renderTurnTailSlot = (() => null) as unknown as
    React.ComponentProps<typeof TurnTailNodeView>['renderSlot']
  const renderSlot = ((key: string, owner: object, opts?: {
    fallback?: React.ReactNode
    hookContext?: unknown
  }) => {
    if (key !== 'conversation.chat.node') return opts?.fallback ?? null
    const nodeOwner = owner as RoutedChatNodeOwner
    const nodeKey = opts?.hookContext as string | undefined
    const useTurnData: UseChatNodeTurnData = dataKey => props.useSession((snapshot) => {
      const location = nodeKey === undefined ? undefined : snapshot.chat.nodes.get(nodeKey)?.location
      return location?.kind === 'turn' || location?.kind === 'step'
        ? location.turn.data.get(dataKey)
        : undefined
    })
    const nodeProps = <Kind extends ChatNode['kind']>(): ChatNodeViewProps<Kind> => (
      { ...props, ...nodeOwner, useTurnData } as unknown as ChatNodeViewProps<Kind>
    )
    switch (nodeOwner.node.kind) {
      case 'user':
      case 'steering':
        return <UserMessageNodeView {...nodeProps<'user' | 'steering'>()} />
      case 'context':
        return <ContextMessageNodeView {...nodeProps<'context'>()} />
      case 'assistant-step':
        return <AssistantNodeView {...nodeProps<'assistant-step'>()} />
      case 'command':
        return (
          <CommandNodeView
            {...nodeProps<'command'>()}
            renderSlot={renderCommandSlot}
            SessionProvider={props.SessionProvider}
          />
        )
      case 'manual-compaction':
        return <ManualCompactionNodeView {...nodeProps<'manual-compaction'>()} />
      case 'compaction':
        return <CompactionNodeView {...nodeProps<'compaction'>()} />
      case 'model-retry':
        return <RetryNodeView {...nodeProps<'model-retry'>()} />
      case 'turn-error':
        return <TurnErrorNodeView {...nodeProps<'turn-error'>()} />
      case 'turn-max-tokens':
        return <TurnMaxTokensNodeView {...nodeProps<'turn-max-tokens'>()} />
      case 'turn-tail':
        return (
          <TurnTailNodeView
            {...nodeProps<'turn-tail'>()}
            renderSlot={renderTurnTailSlot}
            renderSlotChain={renderTurnTail}
            SessionProvider={props.SessionProvider}
          />
        )
      case 'unknown':
        return <UnknownNodeView {...nodeProps<'unknown'>()} />
      case 'tool-call': {
        const block = nodeOwner.node.data.root
        const toolName = 'kind' in block ? block.call?.name ?? '' : block.name
        const tool = {
          callId: block.callId,
          toolName,
          block,
          selectedCallId: nodeOwner.selectedCallId,
          openFile: nodeOwner.openFile,
          inspectCall: nodeOwner.inspectCall,
        }
        toolOwners.push(tool)
        return (
          <div
            data-testid={`tool-seat-${tool.callId}`}
            data-chat-anchor-key={`call:${tool.callId}`}
            data-chat-call-id={tool.callId}
          >
            {tool.toolName || '(unnamed)'}:{tool.callId}
          </div>
        )
      }
      default:
        return opts?.fallback ?? null
    }
  }) as unknown as ChatViewSlotProps['renderSlot']
  // SessionProvider seat arrives with the session-scope child declaration;
  // ChatView never invokes it (render-prop pass-through stub).
  const SessionProviderStub: ChatViewSlotProps['SessionProvider'] = ({ children }) => <>{children(SID)}</>
  const props: ChatViewSlotProps = {
    sessionId: SID,
    useSession: bindSnapshotSelector(source),
    useSessions: emptySessions(),
    useWorkspaces: emptyWorkspaces(),
    useConnectionState: bindSnapshotSelector(createSnapshotStore(undefined)),
    useProjection: (() => turnOutline),
    useInput: (() => { throw new Error('unused') }),
    inputActions: {
      setDraft: () => {},
      addImages: () => true,
      removeImage: () => {},
      pruneImages: () => {},
      submit: () => {},
    },
    useStore: bindSnapshotSelector(chat),
    actions: chat.actions,
    renderSlot,
    SessionProvider: SessionProviderStub,
    openDetails,
    openFile,
    loadOlder,
    retryOpen,
    loadThrough,
    loadImage: vi.fn(() => Promise.reject(new Error('not used'))),
    inspectCall,
    chatScroll,
    forkAt,
    restoreAt,
    editAt: vi.fn(),
    regenerateAt: vi.fn(),
    deleteAt: vi.fn(),
    withdrawSteer: vi.fn(),
    // Absent-service default; mention tests override with a real resolver.
    fileMentions: () => undefined,
    // Settings → General: process runs follow the work-details mode; the
    // standard mode is the shipped default. Tools-default-expanded is orthogonal.
    useToolsDefaultExpanded: ((selector: (value: boolean) => unknown) => selector(false)) as never,
    useTranscriptView: ((selector: (value: 'standard') => unknown) => selector('standard')) as never,
    // Mirrors the real lookup chain (conversation namespace, then common).
    t,
  }
  const setSelection = (next: SelectionTarget | null): void => { chat.actions.select(next) }
  return {
    set, ChatView, props, openDetails, openFile, loadOlder, inspectCall,
    chatScroll, forkAt, restoreAt, setSelection, toolOwners,
    /** Set before render: the projection has no store to subscribe to. */
    setTurnOutline: (value: unknown) => { turnOutline = value },
  }
}

/** Simulate reader input (any device): a delivered position that deviates
 * from the observed-top ledger of programmatic writes. */
function readerScroll(element: HTMLElement, top: number): void {
  element.scrollTop = top
  fireEvent.scroll(element)
}

function installScrollMetrics(element: HTMLElement, initialHeight: number, clientHeight: number) {
  let scrollHeight = initialHeight
  let scrollTop = 0
  Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => scrollHeight })
  Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => clientHeight })
  Object.defineProperty(element, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => { scrollTop = Math.max(0, Math.min(value, scrollHeight - clientHeight)) },
  })
  return {
    setHeight: (value: number) => { scrollHeight = value },
    setLayout: (height: number, top: number) => {
      scrollHeight = height
      scrollTop = Math.max(0, Math.min(top, scrollHeight - clientHeight))
    },
  }
}

describe('Chat node rendering', () => {

  it('threads the injected file-mention vocabulary into the closing prose only', () => {
    const wrote = (seq: number, callId: string, path: string): ToolResultNode => ({
      ...toolResult(seq, callId, 'write'),
      callView: {
        card: 'diff', title: 'Write', diffs: [{ path, oldText: null, newText: 'x' }], locations: [{ path }],
      },
    })
    const h = makeHarness({
      nodes: [
        user(1, 'build it'),
        assistant(2, 'writing `report.html` now', 1),
        wrote(3, 'w', 'site/report.html'),
        assistant(4, 'Wrote `report.html`; `notes.md` untouched.', 1),
      ],
      turnEnds: new Map([[1, 4]]),
    })
    // Stub provider mirroring the real service: only produced files resolve.
    h.props.fileMentions = owner => ({
      resolve: (value) => {
        if (value !== 'report.html') return undefined
        return {
          open: () => { void h.openFile(`for-seq-${String(owner.seq)}/site/report.html`) },
          label: '打开 site/report.html',
          title: 'site/report.html',
        }
      },
    })
    const view = render(<h.ChatView {...h.props} />)
    // Exactly one live mention: the closing message links, the mid-turn
    // narration stays inert code, and the unknown file resolves to nothing.
    const mentions = view.container.querySelectorAll('code button')
    expect(mentions).toHaveLength(1)
    const mention = view.getByRole('button', { name: '打开 site/report.html' })
    expect(mention.getAttribute('title')).toBe('site/report.html')
    fireEvent.click(mention)
    // The vocabulary was built from the closing message's own owner currency.
    expect(h.openFile).toHaveBeenCalledWith('for-seq-4/site/report.html')
  })

  it('formatRunDuration localizes units and floors partial seconds', () => {
    const t = makeTranslate(zh, commonZh)
    expect(formatRunDuration(0, t)).toBe('0秒')
    expect(formatRunDuration(-500, t)).toBe('0秒')
    expect(formatRunDuration(400, t)).toBe('<1秒')
    expect(formatRunDuration(15_999, t)).toBe('15秒')
    expect(formatRunDuration(125_000, t)).toBe('2分05秒')
  })

})

describe('ChatView', () => {
  it('hands a windowless tool result to the Tool seat with an empty tool name', () => {
    const h = makeHarness({
      nodes: [{ ...toolResult(3, 'w1'), call: null }],
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByTestId('tool-seat-w1')).toBeTruthy()
    expect(h.toolOwners[0]).toMatchObject({ callId: 'w1', toolName: '' })
  })

  it('prepend keeps the reader\'s latest pending-request scroll position anchored', () => {
    const h = makeHarness({ nodes: [user(9, 'first visible'), user(10, 'next visible')], hasMore: true })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    const first = view.container.querySelector('[data-chat-flow-key="fixture:user:9"]') as HTMLDivElement
    const next = view.container.querySelector('[data-chat-flow-key="fixture:user:10"]') as HTMLDivElement
    let firstTop = 100
    let nextTop = 300
    vi.spyOn(scroller, 'getBoundingClientRect').mockImplementation(
      () => ({ top: 0, bottom: 200 } as DOMRect),
    )
    vi.spyOn(first, 'getBoundingClientRect').mockImplementation(
      () => ({ top: firstTop, bottom: firstTop + 40 } as DOMRect),
    )
    vi.spyOn(next, 'getBoundingClientRect').mockImplementation(
      () => ({ top: nextTop, bottom: nextTop + 40 } as DOMRect),
    )
    Object.defineProperty(scroller, 'scrollHeight', { value: 800, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 200, writable: true })
    readerScroll(scroller, 50)
    fireEvent.click(view.getByText('加载更早'))
    // The reader moves after the request starts; this, not the click-time
    // row, is the intent the arriving page must preserve.
    firstTop = -200
    nextTop = 60
    readerScroll(scroller, 90)
    Object.defineProperty(scroller, 'scrollHeight', { value: 1300, writable: true })
    nextTop = 560
    act(() => { h.set({ nodes: [assistant(2, 'older'), user(9, 'first visible'), user(10, 'next visible')] }) })
    expect(scroller.scrollTop).toBe(590) // latest 90 + the anchored row's 500px prepend shift
  })

  it('renders the fixture main line as independently keyed business nodes', () => {
    const h = makeHarness({
      nodes: [user(1, 'do the thing'), assistant(2, 'running tools'), toolResult(3, 'a'), toolResult(4, 'b')],
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('do the thing')).toBeTruthy()
    expect(view.getByText('running tools')).toBeTruthy()
    expect(view.getByTestId('tool-seat-a').textContent).toBe('bash:a')
    expect(view.getByTestId('tool-seat-b').textContent).toBe('bash:b')
    expect([...view.container.querySelectorAll('[data-chat-flow-key]')].map(row => ({
      key: row.getAttribute('data-chat-flow-key'),
      kind: row.getAttribute('data-chat-flow-kind'),
    }))).toEqual([
      { key: 'fixture:user:1', kind: 'user' },
      { key: 'fixture:assistant:2', kind: 'assistant-step' },
      { key: 'fixture:tool:a', kind: 'tool-call' },
      { key: 'fixture:tool:b', kind: 'tool-call' },
    ])
    expect([...view.container.querySelectorAll('[data-chat-call-id]')].map(row => row.getAttribute('data-chat-call-id')))
      .toEqual(['a', 'b'])
    expect([...view.container.querySelectorAll('[data-chat-anchor-key]')].map(row => row.getAttribute('data-chat-anchor-key')))
      .toEqual([
        'fixture:user:1', 'fixture:assistant:2',
        'fixture:tool:a', 'call:a', 'fixture:tool:b', 'call:b',
      ])
  })

  it('renders Host-pending steering at the flow tail and hands off to the durable node', () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const pending = {
      id: 'steer-occurrence' as never,
      messageId: 'steer-message' as never,
      placement: 'steering' as const,
      content: [{ type: 'text' as const, text: 'interrupt now' }],
      preview: 'interrupt now',
      text: 'interrupt now',
    }
    const queued = {
      id: 'queued-occurrence' as never,
      messageId: 'queued-message' as never,
      placement: 'queued' as const,
      content: [{ type: 'text' as const, text: 'later' }],
      preview: 'later',
      text: 'later',
    }
    const h = makeHarness({ nodes: [assistant(1, 'working')], queue: [queued, pending], running: true })
    const view = render(<h.ChatView {...h.props} />)

    expect(view.getByText('interrupt now').closest('[data-pending-steering]')).not.toBeNull()
    expect(view.queryByText('later')).toBeNull()
    const pendingBubble = view.getByText('interrupt now').closest('[data-pending-steering]')
    expect(pendingBubble).not.toBeNull()
    expect(within(pendingBubble as HTMLElement).getByRole('status').textContent).toBe('插队中')
    fireEvent.click(within(pendingBubble as HTMLElement).getByRole('button', { name: '复制' }))
    expect(writeText).toHaveBeenCalledWith('interrupt now')
    expect(within(pendingBubble as HTMLElement).queryByRole('button', { name: '在新对话中分支' })).toBeNull()
    fireEvent.click(within(pendingBubble as HTMLElement).getByRole('button', { name: '撤回插队' }))
    expect(h.props.withdrawSteer).toHaveBeenCalledWith('steer-occurrence')
    // The previous turn's waiting line sits above the pending steer bubble.
    const waiting = view.getAllByRole('status').find(el => !pendingBubble!.contains(el))
    expect(waiting).toBeDefined()
    expect(waiting!.compareDocumentPosition(view.getByText('interrupt now'))
      & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)

    act(() => {
      h.set({
        queue: [queued],
        nodes: [
          assistant(1, 'working'),
          {
            kind: 'steering', messageId: pending.messageId,
            seq: 2, time: 2_000,
            content: [{ type: 'text', text: 'interrupt now' }], source: null,
          },
        ],
      })
    })
    expect(view.getAllByText('interrupt now')).toHaveLength(1)
    // Session-located durable steer still waits (no turn coordinate); the
    // step-boundary promote that opened the next model request is a user send.
    const durableWhileRunning = view.getByText('interrupt now').closest('[data-pending-steering]')
    expect(durableWhileRunning).not.toBeNull()
    expect(within(durableWhileRunning as HTMLElement).getByRole('status').textContent).toBe('插队中')
    // Only the durable steering bubble: the turn is still running, so its
    // assistant narration owns no footer yet, and a steering bubble never
    // carries a branch action.
    expect(view.getAllByRole('button', { name: '复制' })).toHaveLength(1)
    const durableBubble = view.getByText('interrupt now').closest('[class*="userRow"]') as HTMLElement
    expect(within(durableBubble).queryByRole('button', { name: '在新对话中分支' })).toBeNull()

    act(() => {
      h.set({ running: false, turnEnds: new Map([[1, 3]]) })
    })
    expect(view.container.querySelector('[data-pending-steering]')).toBeNull()
    // The Turn Tail belongs to the closed Turn, independently of a later
    // steering bubble's placement in the Chat list.
    const branchButtons = view.getAllByRole('button', { name: '在新对话中分支' })
    expect(branchButtons).toHaveLength(1)
    expect(branchButtons[0]!.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(branchButtons[0]!)
    expect(h.forkAt).toHaveBeenCalledWith(1)
  })

  it('optimistically drops a Host 插队 twin once an unstamped durable owns the same text', () => {
    // Normal send can land durable without a client rpc stamp while Host still
    // mirrors the admit — paint one bubble, not durable + dashed 「插话」.
    const pending = {
      id: 'steer-occurrence-later' as never,
      messageId: 'shared-steer-message' as never,
      placement: 'steering' as const,
      content: [{ type: 'text' as const, text: 'same steering' }],
      preview: 'same steering',
      text: 'same steering',
    }
    const h = makeHarness({
      queue: [pending],
      nodes: [{
        kind: 'user', seq: 2, time: 2_000,
        content: pending.content, source: null,
      }],
      running: true,
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)

    expect(view.getAllByText('same steering')).toHaveLength(1)
    // Host twin gone — only the durable user bubble remains.
    expect(view.container.querySelectorAll('[data-pending-steering]')).toHaveLength(0)
  })

  it('optimistically drops a local echo twin once durable paints the same text', () => {
    const h = makeHarness({
      nodes: [{
        kind: 'user', seq: 2, time: 2_000,
        content: [{ type: 'text', text: '三科都有几道题' }],
        source: null,
      }],
      pendingSubmissions: [{
        requestId: 'rpc-orphan-echo' as RpcId,
        placement: 'steering',
        time: 1_900,
        text: '三科都有几道题',
        attachments: [],
      }],
      running: true,
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getAllByText('三科都有几道题')).toHaveLength(1)
    expect(view.queryByRole('status', { name: '插队中' })).toBeNull()
  })

  it('drops an rpcId-less Host 插队 ghost once a stamped durable owns the same text', () => {
    const pending = {
      id: 'admit-ghost' as never,
      messageId: 'admit-ghost' as never,
      placement: 'steering' as const,
      content: [{ type: 'text' as const, text: '9974我还没更新' }],
      preview: '9974我还没更新',
      text: '9974我还没更新',
      // No rpcId — promote reminted umsg_* so id-match cannot retire this row.
    }
    const h = makeHarness({
      nodes: [
        assistant(1, 'working'),
        {
          kind: 'steering',
          messageId: 'umsg_fresh' as never,
          seq: 2, time: 2_000,
          content: [{ type: 'text', text: '9974我还没更新' }],
          source: { kind: 'user', rpcId: 'rpc-real' as RpcId },
        },
      ],
      queue: [pending],
      running: true,
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getAllByText('9974我还没更新')).toHaveLength(1)
    // Durable mid-turn steer still shows 插队中; the Host ghost must not.
    expect(view.container.querySelectorAll('[data-pending-steering]')).toHaveLength(1)
  })

  it('drops an rpcId-less image-only Host ghost once stamped durable owns the attachment', () => {
    const attachment = {
      attachmentId: 'sha256:ghostimg',
      mediaType: 'image/png' as const,
      bytes: 12,
      width: 8,
      height: 8,
      name: 'ghost.png',
    }
    const pending = {
      id: 'admit-img-ghost' as never,
      messageId: 'admit-img-ghost' as never,
      placement: 'steering' as const,
      content: [{ type: 'image' as const, attachment }],
      preview: '[image]',
      text: '',
    }
    const h = makeHarness({
      nodes: [
        assistant(1, 'working'),
        {
          kind: 'steering',
          messageId: 'umsg_img' as never,
          seq: 2, time: 2_000,
          content: [
            { type: 'image', attachment },
            { type: 'text', text: '看图' },
          ],
          source: { kind: 'user', rpcId: 'rpc-sibling' as RpcId },
        },
      ],
      queue: [pending],
      running: true,
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('看图')).toBeTruthy()
    // Durable owns the attachment; the empty-text Host ghost must not linger.
    expect(view.container.querySelectorAll('[data-pending-steering]')).toHaveLength(1)
  })

  it('keeps a handoff Host 插队 when a stamped boss durable only substring-covers it', () => {
    const handoffSource = {
      kind: 'handoff' as const,
      form: 'notice' as const,
      via: 'subagent' as const,
      fromSessionId: 'sess_child',
      label: '发版员',
    }
    const pending = {
      id: 'admit-handoff' as never,
      messageId: 'admit-handoff' as never,
      placement: 'steering' as const,
      content: [{ type: 'text' as const, text: 'done' }],
      preview: 'done',
      text: 'done',
      source: handoffSource,
    }
    const h = makeHarness({
      nodes: [
        assistant(1, 'working'),
        {
          kind: 'steering',
          messageId: 'umsg_boss' as never,
          seq: 2, time: 2_000,
          content: [{ type: 'text', text: 'please confirm when done' }],
          source: { kind: 'user', rpcId: 'rpc-boss' as RpcId },
        },
      ],
      queue: [pending],
      running: true,
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    // Boss durable must not swallow the rpcId-less handoff pending row.
    expect(view.getByText('done')).toBeTruthy()
    expect(view.container.querySelectorAll('[data-pending-steering]')).toHaveLength(2)
  })

  it('keeps image+text steer prose when Host queue text is briefly empty', () => {
    const h = makeHarness({
      nodes: [assistant(1, 'working')],
      pendingSubmissions: [{
        requestId: 'rpc-img-steer' as RpcId,
        placement: 'steering',
        time: 1_500,
        text: '看这张图',
        attachments: [{
          type: 'image',
          value: {
            previewUrl: 'blob:img-steer',
            name: 'shot.png',
            mediaType: 'image/png',
            width: 8,
            height: 8,
          },
        }],
      }],
      queue: [{
        id: 'steer-img' as never,
        messageId: 'steer-img-msg' as never,
        placement: 'steering' as const,
        rpcId: 'rpc-img-steer' as RpcId,
        // Host briefly projects empty text while content is image-only —
        // overwrite used to paint 「插队中」 image-only until promote.
        content: [{
          type: 'image' as const,
          attachment: {
            attachmentId: 'sha256:img',
            mediaType: 'image/png',
            bytes: 12,
            width: 8,
            height: 8,
          },
        }],
        preview: '[image]',
        text: '',
      }],
      running: true,
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const bubble = view.getByText('看这张图').closest('[data-pending-steering]')
    expect(bubble).not.toBeNull()
    expect(within(bubble as HTMLElement).getByRole('status').textContent).toBe('插队中')
    // Host empty text used to blank the echo; prose must stay on the bubble.
    expect(view.queryByText('看这张图')).toBeTruthy()
  })

  it('labels mid-turn human rows as 插话 and keeps the opener as 第 N 轮', () => {
    const h = makeHarness({
      nodes: [
        userOnTurn(1, '开场', 1),
        assistant(2, 'working', 1),
        // Claim lost → kind stayed `user`, but it is not the rail opener.
        userOnTurn(4, '改方向', 1),
        {
          kind: 'steering',
          messageId: 'steer-ok' as never,
          seq: 5, time: 5_000, turn: 1,
          content: [{ type: 'text' as const, text: '再补一句' }],
          source: { kind: 'user', rpcId: 'req-steer-ok' as RpcId },
        },
        // Auto-continue must not spam another 「第 1 轮」.
        {
          ...userOnTurn(6, '继续', 1),
          source: { kind: 'auto-continue', round: 1 },
        },
      ],
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const flowOf = (text: string) => view.getByText(text).closest('[data-chat-flow-kind]')
    // Scope to the flow row — the turn rail also paints 「第 1 轮」.
    expect(flowOf('开场')?.textContent).toMatch(/第 1 轮(?! 插话)/)
    expect(flowOf('改方向')?.textContent).toContain('第 1 轮 插话')
    expect(flowOf('再补一句')?.textContent).toContain('第 1 轮 插话')
    // 「继续」 keeps the bubble but adds no round mark of its own.
    expect(flowOf('继续')?.textContent ?? '').not.toMatch(/第 \d+ 轮/)
  })

  it('renders a transcript submission echo and hands off by rpcId in the same render', () => {
    const requestId = 'req-local-transcript' as RpcId
    const pending = {
      requestId,
      placement: 'transcript' as const,
      time: 1,
      text: '本地回显',
      attachments: [] as const,
    }
    const h = makeHarness({ pendingSubmissions: [pending], running: true })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('本地回显').closest('[data-submission-echo]')).not.toBeNull()
    // Same flow row from echo through durable: round / inject / edit-delete stay put.
    expect(view.getByText('第 1 轮')).toBeTruthy()
    // No placeholder inject row: the Host's pre-message context write grows the
    // real row from zero height instead of painting a phantom header first.
    expect(view.container.querySelector('[data-pending-inject]')).toBeNull()
    expect(view.getByRole('button', { name: '编辑并重新发送' }).getAttribute('aria-disabled')).toBe('true')
    expect(view.getByRole('button', { name: '删除此消息及之后' }).getAttribute('aria-disabled')).toBe('true')
    const echoRow = view.container.querySelector('[data-send-flow="rpc:req-local-transcript"]')
    expect(echoRow).not.toBeNull()

    act(() => {
      h.set({
        pendingSubmissions: [pending],
        nodes: [{
          kind: 'user', seq: 1, time: 1_000,
          content: [{ type: 'text', text: '本地回显' }] as never,
          source: { kind: 'user', rpcId: requestId },
        }],
      })
    })
    expect(view.getAllByText('本地回显')).toHaveLength(1)
    expect(view.container.querySelector('[data-submission-echo]')).toBeNull()
    expect(view.container.querySelector('[data-pending-inject]')).toBeNull()
    // Stable rpc React key — same flow item across echo → durable handoff.
    expect(view.container.querySelector('[data-send-flow="rpc:req-local-transcript"]')).toBe(echoRow)
  })

  it('never paints a placeholder inject row while a send is in flight', () => {
    const pending = {
      requestId: 'req-later-round' as RpcId,
      placement: 'transcript' as const,
      time: 2,
      text: '续聊',
      attachments: [] as const,
    }
    const h = makeHarness({
      pendingSubmissions: [pending],
      running: true,
      nodes: [{
        kind: 'context', seq: 1, time: 500,
        content: [], source: null,
        provenance: { role: 'inject', label: 'skill-catalog' },
        form: null,
      } as const satisfies ConversationNode],
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('续聊').closest('[data-submission-echo]')).not.toBeNull()
    expect(view.container.querySelector('[data-pending-inject]')).toBeNull()
  })

  it('leaves queued submission echoes to QueueDock', () => {
    const h = makeHarness({
      pendingSubmissions: [{
        requestId: 'req-queued-only' as RpcId,
        placement: 'queued',
        time: 1,
        text: '短跟进',
        attachments: [],
      }],
      running: true,
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.queryByText('短跟进')).toBeNull()
    expect(view.container.querySelector('[data-submission-echo]')).toBeNull()
  })

  it('hides a steering copy of the session opener and does not badge it', () => {
    const h = makeHarness({
      nodes: [
        {
          kind: 'steering',
          messageId: 'steer-opener-dup' as never,
          seq: 2, time: 2_500, turn: 1,
          content: [{ type: 'text' as const, text: '在干嘛' }],
          source: { kind: 'user', rpcId: 'req-dup' as RpcId },
        },
        user(3, '在干嘛'),
        assistant(4, 'thinking', 1),
      ],
      running: true,
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getAllByText('在干嘛')).toHaveLength(1)
    expect(view.getByText('在干嘛').closest('[data-pending-steering]')).toBeNull()
  })

  it('does not badge the session opener after Think has started', () => {
    const h = makeHarness({
      nodes: [
        user(2, '在干嘛'),
        assistant(3, 'thinking', 1),
      ],
      running: true,
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('在干嘛').closest('[data-pending-steering]')).toBeNull()
    expect(view.queryByRole('status', { name: '插队中' })).toBeNull()
  })

  it('does not badge the first user of a new session while inject is waiting', () => {
    const h = makeHarness({
      nodes: [user(2, '在干嘛')],
      running: true,
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('在干嘛').closest('[data-pending-steering]')).toBeNull()
    expect(view.queryByRole('status', { name: '插队中' })).toBeNull()
  })

  it('does not flash 插队中 on a new-round send over a settled previous turn', () => {
    const previousUser = { ...user(1, '上一轮'), turn: 1 }
    const h = makeHarness({
      nodes: [previousUser, assistant(2, '答完了', 1), user(5, '下一轮')],
      running: true,
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 4_000 }]]),
      turnEnds: new Map([[1, 4]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('上一轮').closest('[data-pending-steering]')).toBeNull()
    expect(view.getByText('下一轮').closest('[data-pending-steering]')).toBeNull()
    expect(view.queryByRole('status', { name: '插队中' })).toBeNull()
  })

  it('does not badge a new-round local echo over settled history', () => {
    const previousUser = { ...user(1, '上一轮'), turn: 1 }
    const h = makeHarness({
      nodes: [previousUser, assistant(2, '答完了', 1)],
      pendingSubmissions: [{
        requestId: 'req-next-round' as RpcId,
        placement: 'transcript',
        time: 5_000,
        text: '下一轮',
        attachments: [],
      }],
      running: true,
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 4_000 }]]),
      turnEnds: new Map([[1, 4]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const echo = view.getByText('下一轮').closest('[data-submission-echo]') as HTMLElement | null
    expect(echo).not.toBeNull()
    expect(echo!.getAttribute('data-pending-steering')).toBeNull()
    expect(view.queryByRole('status', { name: '插队中' })).toBeNull()
  })

  it('peels a same-clock Ctrl+Enter follow-up below waiting', () => {
    const h = makeHarness({
      nodes: [
        { kind: 'user', seq: 1, time: 1_000, content: [{ type: 'text', text: '在干嘛' }] as never, source: null },
        { kind: 'user', seq: 2, time: 1_000, content: [{ type: 'text', text: '喵喵' }] as never, source: null },
      ],
      running: true,
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('在干嘛').closest('[data-pending-steering]')).toBeNull()
    const bubble = view.getByText('喵喵').closest('[data-pending-steering]')
    expect(bubble).not.toBeNull()
    expect(within(bubble as HTMLElement).getByRole('status').textContent).toBe('插队中')
    const waiting = view.getAllByRole('status').find(el => !bubble!.contains(el))
    expect(waiting).toBeDefined()
    expect(waiting!.compareDocumentPosition(view.getByText('在干嘛'))
      & Node.DOCUMENT_POSITION_PRECEDING).not.toBe(0)
    expect(waiting!.compareDocumentPosition(view.getByText('喵喵'))
      & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
  })

  it('peels 你好 below waiting when both users land before turn/start', () => {
    const h = makeHarness({
      nodes: [
        user(1, '在干嘛'),
        user(2, '你好'),
      ],
      running: true,
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('在干嘛').closest('[data-pending-steering]')).toBeNull()
    const bubble = view.getByText('你好').closest('[data-pending-steering]')
    expect(bubble).not.toBeNull()
    expect(within(bubble as HTMLElement).getByRole('status').textContent).toBe('插队中')
    const waiting = view.getAllByRole('status').find(el => !bubble!.contains(el))
    expect(waiting).toBeDefined()
    expect(waiting!.compareDocumentPosition(view.getByText('在干嘛'))
      & Node.DOCUMENT_POSITION_PRECEDING).not.toBe(0)
    expect(waiting!.compareDocumentPosition(view.getByText('你好'))
      & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
  })

  it('peels 111 below waiting when 在干嘛 precedes turn/start', () => {
    const h = makeHarness({
      nodes: [
        {
          kind: 'user',
          seq: 1,
          time: 500,
          content: [{ type: 'text', text: '在干嘛' }] as never,
          source: null,
        },
        {
          kind: 'user',
          seq: 3,
          time: 3_000,
          content: [{ type: 'text', text: '111' }] as never,
          source: null,
        },
      ],
      running: true,
      turnTimings: new Map([[1, { startTime: 2_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('在干嘛').closest('[data-pending-steering]')).toBeNull()
    const bubble = view.getByText('111').closest('[data-pending-steering]')
    expect(bubble).not.toBeNull()
    expect(within(bubble as HTMLElement).getByRole('status').textContent).toBe('插队中')
    const waiting = view.getAllByRole('status').find(el => !bubble!.contains(el))
    expect(waiting).toBeDefined()
    expect(waiting!.compareDocumentPosition(view.getByText('在干嘛'))
      & Node.DOCUMENT_POSITION_PRECEDING).not.toBe(0)
    expect(waiting!.compareDocumentPosition(view.getByText('111'))
      & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
  })

  it('badges a mid-turn user row as 插队中 when inbox classification missed', () => {
    const h = makeHarness({
      nodes: [
        user(1, 'opener'),
        assistant(2, 'working', 1),
        user(4, '马上就好...'),
      ],
      running: true,
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const bubble = view.getByText('马上就好...').closest('[data-pending-steering]')
    expect(bubble).not.toBeNull()
    expect(within(bubble as HTMLElement).getByRole('status').textContent).toBe('插队中')
    const waiting = view.getAllByRole('status').find(el => !bubble!.contains(el))
    expect(waiting).toBeDefined()
    expect(waiting!.compareDocumentPosition(view.getByText('马上就好...'))
      & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
  })

  it('badges a durable steering row as 插队中 after Host has dropped the queue', () => {
    const h = makeHarness({
      nodes: [
        user(1, 'opener'),
        assistant(2, 'working', 1),
        {
          kind: 'steering',
          messageId: 'steer-admitted' as never,
          seq: 4, time: 4_000, turn: 1,
          content: [{ type: 'text' as const, text: '检查底层谬误，删去冗余嵌套无意义代码' }],
          source: { kind: 'user', rpcId: 'req-admitted-steer' as RpcId },
        },
      ],
      running: true,
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const bubble = view.getByText('检查底层谬误，删去冗余嵌套无意义代码').closest('[data-pending-steering]')
    expect(bubble).not.toBeNull()
    expect(within(bubble as HTMLElement).getByRole('status').textContent).toBe('插队中')
    const waiting = view.getAllByRole('status').find(el => !bubble!.contains(el))
    expect(waiting).toBeDefined()
    expect(waiting!.compareDocumentPosition(view.getByText('检查底层谬误，删去冗余嵌套无意义代码'))
      & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
  })

  it('clears 插队中 once a later step has started under the durable steer', () => {
    const h = makeHarness({
      nodes: [
        userOnTurn(1, 'opener', 1),
        assistant(2, 'working', 1),
        {
          kind: 'steering',
          messageId: 'steer-promoted' as never,
          seq: 4, time: 4_000, turn: 1,
          content: [{ type: 'text' as const, text: '插入后该收场' }],
          source: { kind: 'user', rpcId: 'req-promoted-steer' as RpcId },
        },
        // New Host step after admit — production opens step/start past the steer seq.
        { ...assistant(6, 'after insert', 1), step: 2 },
      ],
      running: true,
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const row = view.getByText('插入后该收场').closest('[class*="userRow"]') as HTMLElement
    expect(row).not.toBeNull()
    expect(row.getAttribute('data-pending-steering')).toBeNull()
    expect(within(row).queryByRole('status', { name: '插队中' })).toBeNull()
    // Still labeled as mid-turn 插话; only the pending badge retires.
    expect(view.getByText('插入后该收场').closest('[data-chat-flow-key]')?.textContent)
      .toMatch(/插话/)
  })

  it('does not badge a follow-up as 插队中 after Stop while the Turn is still open', () => {
    const h = makeHarness({
      nodes: [
        assistant(1, 'cut short', 1),
        {
          kind: 'steering',
          messageId: 'after-stop' as never,
          seq: 4, time: 4_000,
          content: [{ type: 'text', text: '????????????' }],
          source: null,
        },
      ],
      running: false,
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('????????????').closest('[data-pending-steering]')).toBeNull()
  })

  it('parks a FIFO-claimed queue-flush transcript 哈哈 below waiting with 插队中', () => {
    const h = makeHarness({
      nodes: [user(1, '在干嘛')],
      pendingSubmissions: [{
        requestId: 'req-ha' as RpcId,
        placement: 'transcript',
        time: 2_000,
        text: '哈哈',
        attachments: [],
      }],
      running: true,
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('在干嘛').closest('[data-pending-steering]')).toBeNull()
    const bubble = view.getByText('哈哈').closest('[data-pending-steering]')
    expect(bubble).not.toBeNull()
    expect(within(bubble as HTMLElement).getByRole('status').textContent).toBe('插队中')
    const waiting = view.getAllByRole('status').find(el => !bubble!.contains(el))
    expect(waiting).toBeDefined()
    expect(waiting!.compareDocumentPosition(view.getByText('在干嘛'))
      & Node.DOCUMENT_POSITION_PRECEDING).not.toBe(0)
    expect(waiting!.compareDocumentPosition(view.getByText('哈哈'))
      & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
  })

  it('parks Ctrl+Enter queue-flush 哈哈 below waiting with 插队中', () => {
    const h = makeHarness({
      nodes: [user(1, '在干嘛')],
      queue: [{
        id: 'steer-ha' as never,
        messageId: 'steer-ha-msg' as never,
        placement: 'steering' as const,
        content: [{ type: 'text' as const, text: '哈哈' }],
        preview: '哈哈',
        text: '哈哈',
      }],
      running: true,
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('在干嘛').closest('[data-pending-steering]')).toBeNull()
    const bubble = view.getByText('哈哈').closest('[data-pending-steering]')
    expect(bubble).not.toBeNull()
    expect(within(bubble as HTMLElement).getByRole('status').textContent).toBe('插队中')
    expect(within(bubble as HTMLElement).getByRole('button', { name: '撤回插队' })).toBeTruthy()
    const waiting = view.getAllByRole('status').find(el => !bubble!.contains(el))
    expect(waiting).toBeDefined()
    expect(waiting!.compareDocumentPosition(view.getByText('在干嘛'))
      & Node.DOCUMENT_POSITION_PRECEDING).not.toBe(0)
    expect(waiting!.compareDocumentPosition(view.getByText('哈哈'))
      & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
  })

  it('peels a durable queue-flushed user below waiting with 插队中', () => {
    const h = makeHarness({
      nodes: [user(1, '在干嘛'), user(2, '哈哈')],
      running: true,
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('在干嘛').closest('[data-pending-steering]')).toBeNull()
    const bubble = view.getByText('哈哈').closest('[data-pending-steering]')
    expect(bubble).not.toBeNull()
    expect(within(bubble as HTMLElement).getByRole('status').textContent).toBe('插队中')
    const waiting = view.getAllByRole('status').find(el => !bubble!.contains(el))
    expect(waiting).toBeDefined()
    expect(waiting!.compareDocumentPosition(view.getByText('在干嘛'))
      & Node.DOCUMENT_POSITION_PRECEDING).not.toBe(0)
    expect(waiting!.compareDocumentPosition(view.getByText('哈哈'))
      & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
  })

  it('parks Host-pending 五五 below waiting with 插队中 while 在干嘛 stays idle', () => {
    const h = makeHarness({
      nodes: [user(1, '在干嘛')],
      queue: [{
        id: 'steer-wu' as never,
        messageId: 'steer-wu-msg' as never,
        placement: 'steering' as const,
        content: [{ type: 'text' as const, text: '五五' }],
        preview: '五五',
        text: '五五',
      }],
      running: true,
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('在干嘛').closest('[data-pending-steering]')).toBeNull()
    const bubble = view.getByText('五五').closest('[data-pending-steering]')
    expect(bubble).not.toBeNull()
    expect(within(bubble as HTMLElement).getByRole('status').textContent).toBe('插队中')
    expect(within(bubble as HTMLElement).getByRole('button', { name: '撤回插队' })).toBeTruthy()
    const waiting = view.getAllByRole('status').find(el => !bubble!.contains(el))
    expect(waiting).toBeDefined()
    expect(waiting!.compareDocumentPosition(view.getByText('在干嘛'))
      & Node.DOCUMENT_POSITION_PRECEDING).not.toBe(0)
    expect(waiting!.compareDocumentPosition(view.getByText('五五'))
      & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
  })

  it('badges a local steer submission echo as 插队中', () => {
    const h = makeHarness({
      nodes: [user(1, 'opener')],
      pendingSubmissions: [{
        requestId: 'req-local-steer' as RpcId,
        placement: 'steering',
        time: 1_500,
        text: '打断一下',
        attachments: [],
      }],
      running: true,
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const echo = view.getByText('打断一下').closest('[data-submission-echo]')
    expect(echo).not.toBeNull()
    expect(within(echo as HTMLElement).getByRole('status').textContent).toBe('插队中')
  })

  it('badges Host-pending 你好 as 插队中 even when the opener clock is before turn/start', () => {
    const h = makeHarness({
      nodes: [user(1, '在干嘛')],
      queue: [{
        id: 'steer-nihao' as never,
        messageId: 'steer-nihao-msg' as never,
        placement: 'steering',
        content: [{ type: 'text' as const, text: '你好' }],
        preview: '你好',
        text: '你好',
      }],
      running: true,
      turnTimings: new Map([[1, { startTime: 2_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('在干嘛').closest('[data-pending-steering]')).toBeNull()
    const bubble = view.getByText('你好').closest('[data-pending-steering]')
    expect(bubble).not.toBeNull()
    expect(within(bubble as HTMLElement).getByRole('status').textContent).toBe('插队中')
    expect(within(bubble as HTMLElement).getByRole('button', { name: '撤回插队' })).toBeTruthy()
    const waiting = view.getAllByRole('status').find(el => !bubble!.contains(el))
    expect(waiting).toBeDefined()
    expect(waiting!.compareDocumentPosition(view.getByText('在干嘛'))
      & Node.DOCUMENT_POSITION_PRECEDING).not.toBe(0)
    expect(waiting!.compareDocumentPosition(view.getByText('你好'))
      & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
  })

  it('clears 插队中 after Stop even while tools are still draining', () => {
    const h = makeHarness({
      nodes: [user(1, 'opener'), steering(2, '工具还在跑')],
      running: false,
      runningCalls: [runningCall('c1')],
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('工具还在跑').closest('[data-pending-steering]')).toBeNull()
    expect(view.queryByRole('status', { name: '插队中' })).toBeNull()
  })

  it('keeps 插队中 on a local steer while Host is running and tools are live', () => {
    const h = makeHarness({
      nodes: [user(1, 'opener')],
      pendingSubmissions: [{
        requestId: 'req-local-steer-tools' as RpcId,
        placement: 'steering',
        time: 1_500,
        text: '工具还在跑',
        attachments: [],
      }],
      running: true,
      runningCalls: [runningCall('c1')],
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const echo = view.getByText('工具还在跑').closest('[data-submission-echo]')
    expect(echo).not.toBeNull()
    expect(within(echo as HTMLElement).getByRole('status').textContent).toBe('插队中')
  })

  it('paints yielded steers as idle user bubbles and stacks consecutive sends', () => {
    const h = makeHarness({
      pendingSubmissions: [
        {
          requestId: 'req-send-a' as RpcId,
          placement: 'steering',
          time: 1,
          text: '第一句',
          attachments: [],
        },
        {
          requestId: 'req-send-b' as RpcId,
          placement: 'steering',
          time: 2,
          text: '第二句',
          attachments: [],
        },
      ],
      running: false,
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.container.querySelector('[data-pending-steering]')).toBeNull()
    expect(view.queryByRole('status', { name: '插队中' })).toBeNull()
    const row = view.getByText('第一句').closest('[class*="userRow"]') as HTMLElement
    expect(within(row).getByText('第二句')).toBeTruthy()
  })

  it('does not keep 插队中 on a prior steer after a later turn is running', () => {
    const h = makeHarness({
      nodes: [
        {
          kind: 'steering',
          messageId: 'old-steer' as never,
          seq: 2,
          time: 2_000,
          content: [{ type: 'text', text: 'old insert' }],
          source: null,
        },
        assistant(3, 'next turn', 2),
      ],
      running: true,
      turnTimings: new Map([[2, { startTime: 3_000 }]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('old insert').closest('[data-pending-steering]')).toBeNull()
  })

  it('does not keep subagent notices 插队中 after the parent turn has closed', () => {
    const notice = {
      kind: 'steering' as const,
      messageId: 'child-done' as never,
      seq: 8,
      time: 8_000,
      content: [{ type: 'text', text: 'background subagent finished' }],
      source: null,
    }
    const h = makeHarness({
      nodes: [notice],
      queue: [{
        id: 'steer-late' as never,
        messageId: 'steer-late-msg' as never,
        placement: 'steering',
        content: [{ type: 'text', text: 'another child finished' }],
        preview: 'another child finished',
        text: 'another child finished',
      }],
      running: true,
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 7_000 }]]),
      turnEnds: new Map([[1, 7]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('background subagent finished').closest('[data-pending-steering]')).toBeNull()
    expect(view.getByText('another child finished').closest('[data-pending-steering]')).toBeNull()
  })

  it('animates only the latest unresolved model retry', () => {
    const retryNode = retry(2)
    const nextRetry = { ...retry(3), turn: 2, retry: 2 }
    const context = {
      kind: 'context', seq: 4, time: 4_000, content: [], source: null,
      provenance: { role: 'inject', label: null },
      form: null,
    } as const satisfies ConversationNode
    const h = makeHarness({ nodes: [user(1, 'try'), retryNode], running: true })
    const view = render(<h.ChatView {...h.props} />)
    const disclosure = view.container.querySelector('details') as HTMLDetailsElement
    expect(disclosure.dataset.active).toBe('true')
    expect(within(disclosure).getByRole('status').textContent).toBe('正在重试模型请求（1/2） · 1s')

    act(() => {
      h.set({ nodes: [user(1, 'try'), nextRetry] })
    })
    expect(within(disclosure).getAllByRole('status')).toHaveLength(1)
    expect(view.container.querySelector('details')).toBe(disclosure)
    expect(within(disclosure).getByRole('status').textContent).toBe('正在重试模型请求（2/2） · 1s')

    act(() => {
      h.set({
        nodes: [
          user(1, 'try'),
          { ...nextRetry, retryState: 'started' },
          context,
          assistant(5, 'done'),
        ],
        running: false,
      })
    })
    expect(disclosure.dataset.active).toBeUndefined()
    expect(within(disclosure).getByRole('status').textContent).toBe('已重试模型请求（2/2） · 1s')

    act(() => {
      h.set({ nodes: [user(1, 'try'), { ...retry(6), retryState: 'cancelled' }], running: true })
    })
    // User Stop during backoff: cancelled never-started rows render nothing.
    expect(view.container.querySelector('details')).toBeNull()
  })

  it('renders terminal turn failures inline with their durable message and optional code', () => {
    const h = makeHarness({ nodes: [user(1, 'try'), turnError(2, 'AUTH'), turnError(3)] })
    const view = render(<h.ChatView {...h.props} />)
    const statuses = view.getAllByRole('status')
    expect(statuses.map(status => status.textContent)).toEqual([
      '本轮运行失败API key is invalidAUTH',
      '本轮运行失败plugin exploded',
    ])
  })

  it('renders the max-tokens notice without asking the user to type 继续', () => {
    const h = makeHarness({ nodes: [user(1, 'try'), assistant(2, 'truncated'), turnMaxTokens(3)] })
    const view = render(<h.ChatView {...h.props} />)
    const statuses = view.getAllByRole('status')
    expect(statuses.map(status => status.textContent)).toEqual([
      '已达到输出 token 上限已有输出保留在对话中。本轮没有自动发出「继续」（自动续写关闭，或这次截断没有进入续写）。',
    ])
    expect(view.queryByRole('button', { name: '继续' })).toBeNull()
    expect(view.queryByText('本轮运行失败')).toBeNull()
  })

  it('shows a mid-turn cap cue above an auto-continue 继续 bubble', () => {
    const continued: UserMessageNode = {
      ...user(2, '继续'),
      source: { kind: 'auto-continue', round: 1 },
    }
    const h = makeHarness({ nodes: [user(1, '写长文'), continued] })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByRole('status').textContent).toBe('已达到输出 token 上限，正在自动继续…')
    expect(view.getByText('继续')).toBeTruthy()
  })

  it('hands the trajectory callback to the Tool seat', () => {
    const h = makeHarness({
      nodes: [toolResult(3, 'a')],
    })
    render(<h.ChatView {...h.props} />)
    expect(h.toolOwners[0]?.inspectCall).toBe(h.inspectCall)
  })

  it('shows assistant IconActions only on the last content message of each turn', () => {
    const h = makeHarness({
      nodes: [
        user(1, 'hi'),
        assistant(2, 'mid-turn text'),
        toolResult(3, 'a'),
        assistant(4, 'final answer'),
        user(5, 'next'),
        assistant(6, 'second turn', 2),
      ],
      turnEnds: new Map([[1, 4], [2, 6]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    // Branch renders only under assistant answers; user bubbles keep copy alone.
    expect(view.getAllByRole('button', { name: '复制' })).toHaveLength(4)
    const branchButtons = view.getAllByRole('button', { name: '在新对话中分支' })
    expect(branchButtons).toHaveLength(2)
    expect(branchButtons.map(button => button.getAttribute('aria-disabled'))).toEqual([null, null])
  })

  it('keeps completed-turn IconActions while a later turn is still running', () => {
    const h = makeHarness({
      running: true,
      runningCalls: [runningCall('a')],
      nodes: [
        user(1, 'first'),
        assistant(2, 'previous answer', 1),
        user(4, 'second'),
        assistant(5, 'mid-turn text', 2),
      ],
      // Boundary seqs follow the log: a turn/end is strictly after its own nodes.
      turnEnds: new Map([[1, 3]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    // Turn 1 already ended — its copy / feedback / usage bar stays. Turn 2 has
    // no turn/end yet, so only the two user bubbles plus turn-1's assistant
    // footer expose copy. Hiding every footer while `running` was the bug that
    // wiped prior turns as soon as the next round started.
    expect(view.getAllByRole('button', { name: '复制' })).toHaveLength(3)
    expect(view.getByText('mid-turn text')).toBeTruthy()
    expect(view.getByText('previous answer')).toBeTruthy()
    // Session idle: turn 2 settles and gains its own action seat.
    act(() => { h.set({ running: false, runningCalls: [], turnEnds: new Map([[1, 3], [2, 6]]) }) })
    expect(view.getAllByRole('button', { name: '复制' })).toHaveLength(4)
  })

  it('the actions-owning assistant footer shows the turn run time', () => {
    const h = makeHarness({
      nodes: [
        user(1, 'hi'), // time 1_000
        assistant(2, 'mid-turn text'),
        assistant(16, 'final answer'),
        toolResult(18, 'trailing'),
      ],
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 20_000 }]]),
      turnEnds: new Map([[1, 20]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    // The exact turn/end includes trailing tool activity after the final text.
    expect(view.getByRole('button', { name: /用时 19秒/ })).toBeTruthy()
  })

  it('history-settled turns keep a single turn-tail action bar (no duplicate 用时)', () => {
    // Refresh / history reload used to show two identical copy/赞/用时 rows under
    // the last tool — Chromium content-visibility ghosts on .flowItem, not two
    // assembler nodes. Pin one [data-turn-tail] and one duration pill.
    const h = makeHarness({
      nodes: [
        user(1, 'hi'),
        assistant(2, 'final answer'),
        toolResult(3, 'ok'),
      ],
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 520_000 }]]),
      turnEnds: new Map([[1, 4]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.container.querySelectorAll('[data-turn-tail]')).toHaveLength(1)
    expect(view.getAllByRole('button', { name: /用时/ })).toHaveLength(1)
    expect(view.getAllByRole('button', { name: '在新对话中分支' })).toHaveLength(1)
  })

  it('Stop after Think+tool-only still shows 已停止 and a turn-tail duration', () => {
    const thinkAndTool: AssistantMessageNode = {
      kind: 'assistant',
      seq: 2,
      time: 2_000,
      turn: 1,
      step: 1,
      blocks: [
        { kind: 'reasoning', text: '用户只发了一个测试' },
        { kind: 'tool-call', callId: 'call-stop', name: 'presence_set', argsRaw: '{}' },
      ],
    }
    const h = makeHarness({
      chat: chatSnapshotFixture({
        // Opener must sit on the turn so regenerateSource sees human speech.
        nodes: [userOnTurn(1, '111', 1), thinkAndTool, toolResult(3, 'call-stop', 'presence_set')],
        turnTimings: new Map([[1, { startTime: 1_000, endTime: 8_000 }]]),
        turnEnds: new Map([[1, 4]]),
        turnEndReasons: new Map([[1, { kind: 'aborted' }]]),
      }),
    })
    const view = render(<h.ChatView {...h.props} />)
    // Think+tool-only has no assistant prose → noReply copy (not bare 「已停止」).
    expect(view.getAllByText('已停止 · 未生成回复')).toHaveLength(1)
    expect(view.container.querySelectorAll('[data-turn-tail]')).toHaveLength(1)
    expect(view.getByRole('button', { name: /用时 7秒/ })).toBeTruthy()
  })

  it('Stop after assistant text plus tools still shows 已停止 on the turn-tail', () => {
    const h = makeHarness({
      chat: chatSnapshotFixture({
        nodes: [
          user(1, 'hi'),
          assistant(2, 'looking at git'),
          toolResult(3, 'bash-1', 'bash'),
        ],
        turnTimings: new Map([[1, { startTime: 1_000, endTime: 8_000 }]]),
        turnEnds: new Map([[1, 4]]),
        turnEndReasons: new Map([[1, { kind: 'aborted' }]]),
      }),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getAllByText('已停止').length).toBeGreaterThan(0)
    expect(view.container.querySelectorAll('[data-turn-tail]')).toHaveLength(1)
  })

  it('turn/end interrupted matches Stop chrome on a child session', () => {
    const thinkOnly: AssistantMessageNode = {
      kind: 'assistant',
      seq: 2,
      time: 2_000,
      turn: 1,
      step: 1,
      blocks: [{ kind: 'reasoning', text: 'child think' }],
      interrupted: true,
    }
    const h = makeHarness({
      chat: chatSnapshotFixture({
        nodes: [user(1, 'fix'), thinkOnly],
        turnTimings: new Map([[1, { startTime: 1_000, endTime: 8_000 }]]),
        turnEnds: new Map([[1, 4]]),
        turnEndReasons: new Map([[1, { kind: 'interrupted' }]]),
      }),
      subagent: {
        address: {
          parentSessionId: 'parent' as SessionId,
          childSessionId: SID,
          mode: 'continuable',
        },
        parentAvailable: true,
      },
    })
    const view = render(<h.ChatView {...h.props} />)
    // Crash-orphan `interrupted` uses dedicated copy (not user Stop 「已停止」).
    expect(view.getAllByText('会话中断后恢复')).toHaveLength(1)
    expect(view.container.querySelectorAll('[data-turn-tail]')).toHaveLength(1)
    expect(view.getByRole('button', { name: /用时 7秒/ })).toBeTruthy()
  })

  it('empty-closing abort with a human opener paints 已停止 · 未生成回复', () => {
    const h = makeHarness({
      chat: chatSnapshotFixture({
        nodes: [userOnTurn(1, '111', 1)],
        turnTimings: new Map([[1, { startTime: 1_000, endTime: 8_000 }]]),
        turnEnds: new Map([[1, 4]]),
        turnEndReasons: new Map([[1, { kind: 'aborted' }]]),
      }),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getAllByText('已停止 · 未生成回复')).toHaveLength(1)
    expect(view.queryByText('已停止', { exact: true })).toBeNull()
    expect(view.container.querySelectorAll('[data-turn-tail]')).toHaveLength(1)
    expect(view.getByRole('button', { name: /用时 7秒/ })).toBeTruthy()
  })

  it('inject-only abort suppresses the lonely 已停止 turn-tail', () => {
    // Overview seed / catalog inject with no human speech — bare Stop chrome
    // reads as a broken empty session. Context chip stays; stop chrome goes.
    const h = makeHarness({
      chat: chatSnapshotFixture({
        nodes: [{
          kind: 'context',
          seq: 1,
          time: 500,
          content: [{ type: 'text', text: '技能目录' }],
          source: null,
          provenance: { role: 'inject', label: 'skill-catalog' },
          form: null,
        } as const satisfies ConversationNode],
        turnTimings: new Map([[1, { startTime: 500, endTime: 900 }]]),
        turnEnds: new Map([[1, 2]]),
        turnEndReasons: new Map([[1, { kind: 'aborted' }]]),
      }),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.queryByText('已停止')).toBeNull()
    expect(view.queryByText('已停止 · 未生成回复')).toBeNull()
    expect(view.container.querySelectorAll('[data-turn-tail]')).toHaveLength(0)
  })

  it('hides tip-turn ending chrome while session.running (false 已停止)', () => {
    // wait_agent / subagent drain can leave tip turn closed+aborted while
    // Overview still shows 回合进行中 — refresh clears; suppress until idle.
    const chat = chatSnapshotFixture({
      nodes: [user(1, 'hi'), assistant(2, 'partial')],
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 8_000 }]]),
      turnEnds: new Map([[1, 3]]),
      turnEndReasons: new Map([[1, { kind: 'aborted' }]]),
    })
    const h = makeHarness({ running: true, chat })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.queryByText('已停止')).toBeNull()
    expect(view.container.querySelectorAll('[data-turn-tail]')).toHaveLength(0)
    expect(view.queryByRole('button', { name: '在新对话中分支' })).toBeNull()
    // Re-pass chat: set() rebuilds from top-level nodes (empty here) otherwise.
    act(() => { h.set({ running: false, chat }) })
    expect(view.getAllByText('已停止').length).toBeGreaterThan(0)
    expect(view.container.querySelectorAll('[data-turn-tail]')).toHaveLength(1)
  })

  it('keeps a settled tip footer when running flips before the next turn/start', () => {
    // Next send sets running=true before Host emits turn/start; latestTurn is
    // still the closed tip. Without an idle latch that race hid 文件变动 /
    // 赞 / 复制 for one frame. wait_agent (never painted idle) still suppresses.
    const chat = chatSnapshotFixture({
      nodes: [user(1, 'hi'), assistant(2, 'done')],
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 8_000 }]]),
      turnEnds: new Map([[1, 3]]),
    })
    const h = makeHarness({ running: false, chat })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.container.querySelectorAll('[data-turn-tail]')).toHaveLength(1)
    const copiesIdle = view.getAllByRole('button', { name: '复制' }).length
    act(() => { h.set({ running: true, chat }) })
    expect(view.container.querySelectorAll('[data-turn-tail]')).toHaveLength(1)
    expect(view.getAllByRole('button', { name: '复制' })).toHaveLength(copiesIdle)
  })

  it('keeps turn-1 copy/regenerate footer after the next turn opens', () => {
    // Product report: first reply OK; sending the next message replaced the
    // settled footer with 「Slot conversation.chat.node failed to render」
    // until refresh. Prior turn must keep 复制 / 重新生成 across turn/start.
    const turn1 = chatSnapshotFixture({
      nodes: [user(1, '111'), assistant(2, '收到')],
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 8_000 }]]),
      turnEnds: new Map([[1, 3]]),
    })
    const h = makeHarness({ running: false, chat: turn1 })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.container.querySelectorAll('[data-turn-tail]')).toHaveLength(1)
    const copiesIdle = view.getAllByRole('button', { name: '复制' }).length
    expect(copiesIdle).toBeGreaterThan(0)
    const turn2 = chatSnapshotFixture({
      nodes: [
        user(1, '111'),
        assistant(2, '收到'),
        user(4, '123'),
      ],
      turnTimings: new Map([
        [1, { startTime: 1_000, endTime: 8_000 }],
        [2, { startTime: 9_000 }],
      ]),
      turnEnds: new Map([[1, 3]]),
    })
    act(() => { h.set({ running: true, chat: turn2 }) })
    expect(view.container.querySelector('[data-slot-error]')).toBeNull()
    expect(view.container.querySelectorAll('[data-turn-tail]')).toHaveLength(1)
    expect(view.getAllByRole('button', { name: '复制' }).length).toBeGreaterThanOrEqual(copiesIdle)
  })

  it('turn/end error shows turn-error chrome without 已停止', () => {
    const h = makeHarness({
      chat: chatSnapshotFixture({
        nodes: [user(1, '111'), assistant(2, 'partial'), turnError(3, 'TRANSPORT')],
        turnTimings: new Map([[1, { startTime: 1_000, endTime: 8_000 }]]),
        turnEnds: new Map([[1, 4]]),
        turnEndReasons: new Map([[1, { kind: 'error' }]]),
      }),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.queryByText('已停止')).toBeNull()
    expect(view.container.querySelectorAll('[data-turn-tail]')).toHaveLength(1)
    expect(view.getByText('plugin exploded')).toBeTruthy()
  })

  it('the settled footer appends first-step ttft and turn decode throughput', () => {
    const first: AssistantMessageNode = {
      kind: 'assistant', seq: 2, time: 2_000, turn: 1, step: 1, blocks: [{ kind: 'text', text: 'mid' }],
      timing: { stepStartTime: 1_000, firstTokenTime: 2_200, completedTime: 5_200 },
      usage: { outputTokens: 40 },
    }
    const second: AssistantMessageNode = {
      kind: 'assistant', seq: 16, time: 16_000, turn: 1, step: 2, blocks: [{ kind: 'text', text: 'final' }],
      timing: { stepStartTime: 10_000, firstTokenTime: 10_200, completedTime: 12_200 },
      usage: { outputTokens: 60 },
    }
    const h = makeHarness({
      nodes: [user(1, 'hi'), first, second],
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 20_000 }]]),
      turnEnds: new Map([[1, 20]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    // Pill label keeps wall time; TTFT / throughput open in the turn-time dialog.
    const timePill = view.getByRole('button', { name: /用时 19秒/ })
    expect(timePill).toBeTruthy()
    fireEvent.click(timePill)
    const dialog = view.getByRole('dialog', { name: '本轮耗时' })
    expect(dialog.textContent).toMatch(/首 token/)
    expect(dialog.textContent).toMatch(/1\.2/)
    expect(dialog.textContent).toMatch(/20 tok\/s/)
  })

  it('withholds ttft and throughput while the turn is still running', () => {
    const settled: AssistantMessageNode = {
      kind: 'assistant', seq: 2, time: 2_000, turn: 1, step: 1, blocks: [{ kind: 'text', text: 'answer' }],
      timing: { stepStartTime: 1_000, firstTokenTime: 1_500, completedTime: 2_000 },
      usage: { outputTokens: 10 },
    }
    const h = makeHarness({
      nodes: [user(1, 'hi'), settled],
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
      turnEnds: new Map(),
      running: true,
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.queryByText(/首 token|tok\/s/)).toBeNull()
  })

  it('settled turn-tail actions stay always-visible (no hover gate)', () => {
    const h = makeHarness({
      nodes: [user(1, 'hi'), assistant(2, 'answer')],
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 2_000 }]]),
      turnEnds: new Map([[1, 2]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const tails = view.container.querySelectorAll('[data-turn-tail]')
    expect(tails).toHaveLength(1)
    expect(tails[0]?.getAttribute('data-actions-reveal')).toBe('always')
  })

  it('the run-time label is withheld when the turn start is outside the window', () => {
    const h = makeHarness({
      nodes: [assistant(16, 'tail without trigger')],
      turnEnds: new Map([[1, 16]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.queryByText(/用时/)).toBeNull()
  })

  it('enables fork only on the finalized assistant at the completed transcript tail', () => {
    const h = makeHarness({
      nodes: [user(1, 'question'), assistant(2, 'answer')],
      turnEnds: new Map([[1, 3]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    // The user bubble offers no branch; the settled answer's is live.
    const buttons = view.getAllByRole('button', { name: '在新对话中分支' })
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(buttons[0]!)
    expect(h.forkAt.mock.calls).toEqual([[2]])
  })

  it('keeps fork enabled when the indexed Turn has a later steering Node', () => {
    const base = chatSnapshotFixture({
      nodes: [user(1, 'question'), assistant(2, 'answer')],
      turnEnds: new Map([[1, 4]]),
    })
    const chat = {
      ...base,
      locations: {
        getTurn: (turn: number) => turn === 1
          ? [...base.locations.getTurn(turn), 'fixture:steering:later']
          : base.locations.getTurn(turn),
        getStep: (turn: number, step: number) => base.locations.getStep(turn, step),
      },
    }
    const h = makeHarness({ chat })
    const view = render(<h.ChatView {...h.props} />)
    // Turn-cut fork: later same-turn nodes do not gate branch (only restore/regenerate).
    const branch = view.getByRole('button', { name: '在新对话中分支' })
    expect(branch.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(branch)
    expect(h.forkAt.mock.calls).toEqual([[2]])
  })

  it('keeps final content actions and fork when Tool and interrupted Think follow it', () => {
    const interruptedThink: AssistantMessageNode = {
      kind: 'assistant', seq: 4.1, time: 4_100, turn: 1, step: 2,
      blocks: [{ kind: 'reasoning', text: 'bad path' }], interrupted: true,
    }
    const h = makeHarness({
      nodes: [user(1, 'question'), assistant(2, 'answer'), toolResult(3, 'a'), interruptedThink],
      turnEnds: new Map([[1, 5]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getAllByRole('button', { name: '复制' })).toHaveLength(2)
    const buttons = view.getAllByRole('button', { name: '在新对话中分支' })
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(buttons[0]!)
    expect(h.forkAt.mock.calls).toEqual([[2]])
  })

  it('renders assistant Markdown across history, streaming, final, and interrupted states while user text stays literal', () => {
    const markdown = '# Rendered\n\n- **one**\n- `two`'
    const h = makeHarness({ nodes: [user(1, markdown), assistant(2, markdown)] })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.container.querySelectorAll('h1')).toHaveLength(1)
    const literal = view.getByText((_content, element) => (
      element?.tagName === 'DIV' && element.childElementCount === 0 && element.textContent === markdown
    ))
    expect(literal.querySelector('h1')).toBeNull()

    act(() => {
      h.set({ partial: { turn: 2, step: 1, blocks: [{ kind: 'text', text: markdown }] } })
    })
    expect(view.container.querySelectorAll('h1')).toHaveLength(2)
    expect(view.container.querySelector('[data-streaming="true"] h1')?.textContent).toBe('Rendered')

    act(() => {
      h.set({
        nodes: [user(1, markdown), assistant(2, markdown), assistant(3, markdown)],
        partial: null,
      })
    })
    expect(view.container.querySelectorAll('h1')).toHaveLength(2)
    expect(view.container.querySelector('[data-streaming="true"]')).toBeNull()

    act(() => {
      h.set({
        nodes: [
          user(1, markdown),
          assistant(2, markdown),
          { ...assistant(3, markdown), interrupted: true },
        ],
      })
    })
    expect(view.getByText('已停止')).toBeTruthy()
    expect(view.container.querySelectorAll('h1')).toHaveLength(2)
  })

  it('streaming partial frames update the tail without replacing a sibling Tool row', () => {
    const h = makeHarness({
      nodes: [user(1, 'q'), assistant(2, 'old answer'), toolResult(3, 'a')],
    })
    const view = render(<h.ChatView {...h.props} />)
    const tool = view.getByTestId('tool-seat-a')
    const beforeHtml = tool.innerHTML
    act(() => {
      h.set({ partial: { turn: 2, step: 1, blocks: [{ kind: 'text', text: 'streaming…' }] } })
    })
    act(() => {
      h.set({ partial: { turn: 2, step: 1, blocks: [{ kind: 'text', text: 'streaming… more' }] } })
    })
    expect(view.getByText('streaming… more')).toBeTruthy()
    expect(view.getByTestId('tool-seat-a')).toBe(tool)
    expect(tool.innerHTML).toBe(beforeHtml)
  })

  it('streaming leaves neighbor tool rows and history items at zero re-renders', () => {
    const h = makeHarness({
      nodes: [user(1, 'q'), assistant(2, 'old'), toolResult(3, 'a')],
    })
    // Count renderSlot invocations: the memo boundary holds when CallRow does
    // not re-render, so the row's renderSlot call count freezes during chunks.
    let rowRenders = 0
    h.props.renderSlot = ((key: string, owner: object) => {
      if (key !== 'conversation.chat.node'
        || (owner as RoutedChatNodeOwner).node.kind !== 'tool-call') return null
      rowRenders += 1
      return <div data-testid="counting-row" />
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByTestId('counting-row')).toBeTruthy()
    const afterMount = rowRenders
    act(() => {
      h.set({ partial: { turn: 2, step: 1, blocks: [{ kind: 'text', text: 'chunk1' }] } })
    })
    act(() => {
      h.set({ partial: { turn: 2, step: 1, blocks: [{ kind: 'text', text: 'chunk1 chunk2' }] } })
    })
    expect(rowRenders).toBe(afterMount)
  })

  it('updates the selected call id handed to the Tool seat', () => {
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    render(<h.ChatView {...h.props} />)
    expect(h.toolOwners.at(-1)?.selectedCallId).toBeUndefined()
    act(() => { h.setSelection({ turnSeq: 3, callId: 'a', toolName: 'bash' }) })
    expect(h.toolOwners.at(-1)?.selectedCallId).toBe('a')
  })

  it('hands running calls to a live Tool group and drops the idle waiting label', () => {
    const h = makeHarness({ runningCalls: [runningCall('r1')], running: true })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByTestId('tool-seat-r1')).toBeTruthy()
    expect(h.toolOwners[0]?.block).toMatchObject({ callId: 'r1', argsRaw: '{"command":"cmd-r1"}' })
    // Tools are the live surface — idle TurnStatus must not mask them.
    expect(view.queryByRole('status')).toBeNull()
  })

  it('keeps the Tool renderer mounted when a running call settles into log order', () => {
    const mounted = vi.fn()
    const unmounted = vi.fn()
    function StatefulToolNode({ node }: { readonly node: ChatNode<'tool-call'> }) {
      useEffect(() => {
        mounted()
        return () => { unmounted() }
      }, [])
      const root = node.data.root
      return (
        <div data-testid="stateful-tool" data-state={'kind' in root ? 'settled' : 'running'}>
          {root.callId}
        </div>
      )
    }

    const h = makeHarness({
      nodes: [user(1, 'q'), assistant(4, 'later')],
      runningCalls: [runningCall('r1')],
      running: true,
    })
    h.props.renderSlot = ((key: string, owner: object, opts?: { fallback?: React.ReactNode }) => {
      const routed = owner as RoutedChatNodeOwner
      return key === 'conversation.chat.node' && routed.node.kind === 'tool-call'
        ? <StatefulToolNode node={routed.node} />
        : opts?.fallback ?? null
    }) as ChatViewSlotProps['renderSlot']
    const view = render(<h.ChatView {...h.props} />)
    const tool = view.getByTestId('stateful-tool')
    const row = view.container.querySelector('[data-chat-flow-key="fixture:tool:r1"]')
    expect(tool.dataset.state).toBe('running')
    expect(mounted).toHaveBeenCalledTimes(1)

    act(() => {
      h.set({
        nodes: [user(1, 'q'), toolResult(3, 'r1'), assistant(4, 'later')],
        runningCalls: [],
        running: false,
      })
    })

    expect(view.getByTestId('stateful-tool')).toBe(tool)
    expect(view.container.querySelector('[data-chat-flow-key="fixture:tool:r1"]')).toBe(row)
    expect(tool.dataset.state).toBe('settled')
    expect(mounted).toHaveBeenCalledTimes(1)
    expect(unmounted).not.toHaveBeenCalled()
  })

  it('keeps the flow waiting line visible while steering is pending', () => {
    vi.useFakeTimers()
    try {
      const startTime = Date.now() - 125_000
      const phrase = zh[`turnStatus.${((startTime % 16) + 16) % 16}` as keyof typeof zh]
      const trigger: UserMessageNode = { ...user(1, 'go'), time: startTime + 1 }
      const h = makeHarness({
        nodes: [trigger], turnTimings: new Map([[1, { startTime }]]), running: true,
      })
      const view = render(<h.ChatView {...h.props} />)
      // Phrase stays turn-stable; the clock measures this appearance from
      // first show (not wall time since turn/start — 125s into the turn still
      // starts under 15s). Hiding the line (tools / unmount) starts a new
      // count the next time it appears.
      const flowStatus = () => view.queryAllByRole('status').find(el => el.textContent?.startsWith(phrase))
      const status = flowStatus()
      expect(status).toBeDefined()
      expect(status!.textContent).toBe(phrase)
      expect(status!.querySelector('[aria-hidden="true"]')).toBeNull()
      act(() => {
        h.set({ queue: [{
          id: 'steering-occurrence' as never,
          messageId: 'steering-message' as never,
          placement: 'steering',
          content: [{ type: 'text', text: 'also' }],
          preview: 'also',
          text: 'also',
        }] })
      })
      // Pending steer adds its own status badge; the turn phrase stays distinct.
      expect(flowStatus()?.textContent).toBe(phrase)
      act(() => { vi.advanceTimersByTime(15_000) })
      expect(flowStatus()?.textContent).toMatch(new RegExp(`^${escapeRegExp(phrase)}15秒$`))
    } finally {
      vi.useRealTimers()
    }
  })

  it('restarts the waiting clock each time the line appears', () => {
    vi.useFakeTimers()
    try {
      const startTime = Date.now()
      const phrase = zh[`turnStatus.${((startTime % 16) + 16) % 16}` as keyof typeof zh]
      const trigger: UserMessageNode = { ...user(1, 'go'), time: startTime + 1 }
      const h = makeHarness({
        nodes: [trigger], turnTimings: new Map([[1, { startTime }]]), running: true,
      })
      const view = render(<h.ChatView {...h.props} />)
      const flowStatus = () => view.queryAllByRole('status').find(el => el.textContent?.startsWith(phrase))
      act(() => { vi.advanceTimersByTime(20_000) })
      expect(flowStatus()?.textContent).toMatch(new RegExp(`^${escapeRegExp(phrase)}20秒$`))
      act(() => {
        h.set({ runningCalls: [runningCall('gap')] })
      })
      expect(flowStatus()).toBeUndefined()
      act(() => { vi.advanceTimersByTime(60_000) })
      act(() => {
        h.set({ runningCalls: [] })
      })
      expect(flowStatus()?.textContent).toBe(phrase)
      act(() => { vi.advanceTimersByTime(15_000) })
      expect(flowStatus()?.textContent).toMatch(new RegExp(`^${escapeRegExp(phrase)}15秒$`))
    } finally {
      vi.useRealTimers()
    }
  })

  it('restarts the waiting clock after unmount', () => {
    vi.useFakeTimers()
    try {
      const startTime = Date.now()
      const phrase = zh[`turnStatus.${((startTime % 16) + 16) % 16}` as keyof typeof zh]
      const trigger: UserMessageNode = { ...user(1, 'go'), time: startTime + 1 }
      const init = {
        nodes: [trigger], turnTimings: new Map([[1, { startTime }]]), running: true,
      }
      const first = makeHarness(init)
      const view = render(<first.ChatView {...first.props} />)
      const flowStatus = () => view.queryAllByRole('status').find(el => el.textContent?.startsWith(phrase))
      act(() => { vi.advanceTimersByTime(20_000) })
      expect(flowStatus()?.textContent).toMatch(new RegExp(`^${escapeRegExp(phrase)}20秒$`))
      view.unmount()
      act(() => { vi.advanceTimersByTime(10_000) })
      const second = makeHarness(init)
      const again = render(<second.ChatView {...second.props} />)
      const resumed = again.getAllByRole('status').find(el => el.textContent?.startsWith(phrase))
      expect(resumed?.textContent).toBe(phrase)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not stack the flow waiting line on live tools while a steer is pending', () => {
    const pending = {
      id: 'steer-occurrence' as never,
      messageId: 'steer-message' as never,
      placement: 'steering' as const,
      content: [{ type: 'text' as const, text: 'interrupt now' }],
      preview: 'interrupt now',
      text: 'interrupt now',
    }
    const h = makeHarness({
      runningCalls: [runningCall('r1')],
      queue: [pending],
      running: true,
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByTestId('tool-seat-r1')).toBeTruthy()
    const waiting = view.getAllByRole('status').find(el => !el.closest('[data-pending-steering]'))
    expect(waiting).toBeUndefined()
  })

  it('shows the flow waiting line after send before the first Think token', () => {
    const h = makeHarness({
      nodes: [user(1, 'hello')],
      running: true,
      partial: { turn: 1, step: 0, blocks: [{ kind: 'reasoning', text: '' }] },
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByRole('status').textContent).toBe(zh['turnStatus.0'])
  })

  it('shows the waiting line from a transcript echo while the previous turn is still closed', () => {
    const h = makeHarness({
      nodes: [user(1, 'hello'), assistant(2, 'done')],
      running: true,
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 2_000 }]]),
      turnEnds: new Map([[1, 3]]),
      pendingSubmissions: [{
        requestId: 'req-next-turn' as RpcId,
        placement: 'transcript',
        time: 4_000,
        text: '再重新打包',
        attachments: [],
      }],
    })
    const view = render(<h.ChatView {...h.props} />)
    const waiting = view.getAllByRole('status').find(el => (
      !el.closest('[data-submission-echo]') && !el.closest('[data-pending-steering]')
    ))
    expect(waiting?.textContent).toBe(zh['turnStatus.0'])
    expect(waiting!.compareDocumentPosition(view.getByText('再重新打包'))
      & Node.DOCUMENT_POSITION_PRECEDING).not.toBe(0)
  })

  it('hides the waiting line when Think is already streaming after a steer', () => {
    const h = makeHarness({
      nodes: [assistant(2, 'earlier answer'), steering(3, 'redirect')],
      running: true,
      partial: { turn: 1, step: 2, blocks: [{ kind: 'reasoning', text: 'next layer' }] },
    })
    const view = render(<h.ChatView {...h.props} />)
    const waiting = view.queryAllByRole('status').find(el => !el.closest('[data-pending-steering]'))
    expect(waiting).toBeUndefined()
  })

  it('shows the waiting line after a steer when nothing new is on screen', () => {
    const h = makeHarness({
      nodes: [assistant(2, 'earlier answer'), steering(3, 'redirect')],
      running: true,
    })
    const view = render(<h.ChatView {...h.props} />)
    const waiting = view.getAllByRole('status').find(el => !el.closest('[data-pending-steering]'))
    expect(waiting?.textContent).toBe(zh['turnStatus.0'])
    expect(waiting!.compareDocumentPosition(view.getByText('redirect'))
      & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
  })

  it('hides the idle waiting label once streaming Think content is live', () => {
    const h = makeHarness({
      running: true,
      partial: { turn: 1, step: 0, blocks: [{ kind: 'reasoning', text: 'plan step one' }] },
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.queryByRole('status')).toBeNull()
  })

  it('does not force the waiting label from a transcript echo while Think is live', () => {
    const h = makeHarness({
      running: true,
      pendingSubmissions: [{
        requestId: 'req-transcript-echo' as RpcId,
        placement: 'transcript',
        time: 1,
        text: '刚发出',
        attachments: [],
      }],
      partial: { turn: 1, step: 0, blocks: [{ kind: 'reasoning', text: 'plan step one' }] },
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('刚发出').closest('[data-submission-echo]')).not.toBeNull()
    const waiting = view.queryAllByRole('status').find(el => (
      !el.closest('[data-submission-echo]') && !el.closest('[data-pending-steering]')
    ))
    expect(waiting).toBeUndefined()
  })

  it('keeps an idle waiting phrase while the turn runs with no live surface yet', () => {
    const h = makeHarness({ running: true })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByRole('status').textContent).toBe(zh['turnStatus.0'])
  })

  it('hands each ordered root call to the keyed business-node slot', () => {
    const block = toolResult(3, 'a')
    const h = makeHarness({ nodes: [block] })
    const calls: { key: string; owner: object; entryKey?: string }[] = []
    h.props.renderSlot = ((key: string, owner: object, opts?: { entryKey?: string; fallback?: React.ReactNode }) => {
      calls.push({ key, owner, ...(opts?.entryKey !== undefined ? { entryKey: opts.entryKey } : {}) })
      return opts?.fallback ?? null
    })
    render(<h.ChatView {...h.props} />)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      key: 'conversation.chat.node',
      owner: { node: { kind: 'tool-call' }, selectedCallId: undefined },
      entryKey: 'tool-call',
    })
    const owner = calls[0]?.owner as RoutedChatNodeOwner
    expect((owner.node.data as { readonly root: ToolCallBlock }).root).toBe(block)
    expect(owner.openFile).not.toBe(h.openFile)
    owner.openFile('src/a.ts')
    expect(h.openFile).toHaveBeenCalledWith('src/a.ts')
    expect(owner.inspectCall).toBe(h.inspectCall)
  })

  it('shows a Host open refusal with the reason and retries the same path', async () => {
    const openFile = vi.fn<(path: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('xdg-open is not available'))
      .mockResolvedValueOnce(undefined)
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    h.props.openFile = openFile
    render(<h.ChatView {...h.props} />)
    await act(async () => { h.toolOwners[0]!.openFile('src/a.ts') })
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '无法打开文件' })).toBeTruthy()
    })
    expect(screen.getByRole('dialog', { name: '无法打开文件' }).textContent).toContain('xdg-open is not available')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重试' })) })
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(openFile).toHaveBeenCalledTimes(2)
    expect(openFile).toHaveBeenNthCalledWith(1, 'src/a.ts')
    expect(openFile).toHaveBeenNthCalledWith(2, 'src/a.ts')
  })

  it('keeps a non-Error Host refusal visible and dismisses it on cancel', async () => {
    const openFile = vi.fn<(path: string) => Promise<void>>()
      .mockRejectedValueOnce('permission denied')
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    h.props.openFile = openFile
    render(<h.ChatView {...h.props} />)
    await act(async () => { h.toolOwners[0]!.openFile('notes.md') })
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '无法打开文件' }).textContent).toContain('permission denied')
    })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(openFile).toHaveBeenCalledTimes(1)
  })

  it('substitutes the unknown-open copy when the Host refusal has no text', async () => {
    const openFile = vi.fn<(path: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error(''))
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    h.props.openFile = openFile
    render(<h.ChatView {...h.props} />)
    await act(async () => { h.toolOwners[0]!.openFile('empty.ts') })
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '无法打开文件' }).textContent).toContain('无法打开此文件')
    })
  })

  it('names a workspace-folder Host refusal as a folder', async () => {
    const openFile = vi.fn<(path: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error(''))
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    h.props.openFile = openFile
    render(<h.ChatView {...h.props} />)
    await act(async () => { h.toolOwners[0]!.openFile('.') })
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '无法打开文件夹' }).textContent).toContain('无法打开此文件夹')
    })
  })

  it('ignores a Host refusal that settles after the dialog is dismissed', async () => {
    let rejectRetry!: (error: unknown) => void
    const openFile = vi.fn<(path: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('first refusal'))
      .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => {
        rejectRetry = reject
      }))
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    h.props.openFile = openFile
    render(<h.ChatView {...h.props} />)
    await act(async () => { h.toolOwners[0]!.openFile('src/a.ts') })
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '无法打开文件' }).textContent).toContain('first refusal')
    })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重试' })) })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await act(async () => { rejectRetry(new Error('late refusal')) })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('ignores a Host open that succeeds after the dialog is dismissed', async () => {
    let resolveRetry!: () => void
    const openFile = vi.fn<(path: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('first refusal'))
      .mockImplementationOnce(() => new Promise<void>((resolve) => {
        resolveRetry = () => { resolve() }
      }))
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    h.props.openFile = openFile
    render(<h.ChatView {...h.props} />)
    await act(async () => { h.toolOwners[0]!.openFile('src/a.ts') })
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '无法打开文件' }).textContent).toContain('first refusal')
    })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重试' })) })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await act(async () => { resolveRetry() })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('prepend preserves a semantic row; a trailing user node force-scrolls', () => {
    const h = makeHarness({ nodes: [user(5, 'later'), assistant(6, 'a')], hasMore: true })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    // jsdom has no layout: fake the metrics the anchor math reads.
    Object.defineProperty(scroller, 'scrollHeight', { value: 1000, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 400, writable: true })
    const anchored = view.container.querySelector('[data-chat-flow-key="fixture:user:5"]') as HTMLDivElement
    let anchoredTop = 100
    vi.spyOn(anchored, 'getBoundingClientRect').mockImplementation(
      () => ({ top: anchoredTop, bottom: anchoredTop + 40 } as DOMRect),
    )
    readerScroll(scroller, 80)
    // Arm the paging anchor, then deliver an older page (head seq decreases).
    fireEvent.click(view.getByText('加载更早'))
    Object.defineProperty(scroller, 'scrollHeight', { value: 1600, writable: true })
    anchoredTop = 700
    act(() => { h.set({ nodes: [user(1, 'old'), assistant(2, 'b'), user(5, 'later'), assistant(6, 'a')] }) })
    expect(scroller.scrollTop).toBe(680) // reader offset 80 + the anchored row's 600px shift
    // A new trailing user bubble (own words) force-scrolls to the bottom.
    act(() => { h.set({ nodes: [user(1, 'old'), assistant(2, 'b'), user(5, 'later'), assistant(6, 'a'), user(9, 'mine')] }) })
    expect(scroller.scrollTop).toBe(1600)
  })

  it('back-to-bottom cancels an in-flight paging anchor', () => {
    const h = makeHarness({ nodes: [user(9, 'late')], hasMore: true })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    Object.defineProperty(scroller, 'scrollHeight', { value: 800, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 200, writable: true })
    readerScroll(scroller, 50)
    fireEvent.click(view.getByText('加载更早'))
    fireEvent.click(view.getByLabelText('回到底部'))
    Object.defineProperty(scroller, 'scrollHeight', { value: 1_300, writable: true })
    act(() => { h.set({ nodes: [assistant(2, 'older'), user(9, 'late')] }) })
    expect(scroller.scrollTop).toBe(1_300)
    expect(h.chatScroll.read()).toBeNull()
  })

  it('scrolling away disables follow and shows the back-to-bottom button; clicking returns', () => {
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    Object.defineProperty(scroller, 'scrollHeight', { value: 1000, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 300, writable: true })
    readerScroll(scroller, 100) // far from bottom
    const backButton = view.getByLabelText('回到底部')
    expect(backButton).toBeTruthy()
    // Streaming growth must NOT drag a scrolled-away reader down.
    act(() => { h.set({ partial: { turn: 1, step: 1, blocks: [{ kind: 'text', text: 'grow' }] } }) })
    expect(scroller.scrollTop).toBe(100)
    fireEvent.click(backButton)
    expect(scroller.scrollTop).toBe(1000)
    // At the bottom again: follow re-arms and the button unmounts.
    expect(view.queryByLabelText('回到底部')).toBeNull()
  })

  it('a small upward reader scroll unpins at once and the next growth does not yank it back', () => {
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    const metrics = installScrollMetrics(scroller, 1_000, 300)
    scroller.scrollTop = 700
    fireEvent.scroll(scroller)
    // 20px up sat inside the old 24px leave band, so the next growth pulled
    // the reader back to the floor despite the deliberate scroll.
    readerScroll(scroller, 680)
    expect(view.getByLabelText('回到底部')).toBeTruthy()
    metrics.setHeight(1_100)
    act(() => { h.set({ partial: { turn: 1, step: 1, blocks: [{ kind: 'text', text: 'grow' }] } }) })
    expect(scroller.scrollTop).toBe(680)
  })

  it('keeps following when a stream-finalization shrink clamp delivers its scroll', () => {
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    const metrics = installScrollMetrics(scroller, 1_000, 300)
    scroller.scrollTop = 700
    fireEvent.scroll(scroller)

    // Stream finalization shrinks the column: the browser clamps the pinned
    // position onto the new floor and delivers a scroll event. The clamp
    // lands exactly on the ledger's floor min, so it is not reader input.
    metrics.setLayout(800, 700)
    fireEvent.scroll(scroller)
    expect(scroller.scrollTop).toBe(500)
    expect(view.queryByLabelText('回到底部')).toBeNull()
    expect(h.chatScroll.read()).toBeNull()

    metrics.setHeight(1_200)
    act(() => { h.set({ running: true }) })
    expect(scroller.scrollTop).toBe(900)
  })

  it('enough space after shrink clears a stale back-to-bottom control', () => {
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    const metrics = installScrollMetrics(scroller, 1_000, 300)
    readerScroll(scroller, 100)
    expect(view.getByLabelText('回到底部')).toBeTruthy()

    // Fold collapse / content fits again: floor drops to 0. Geometry must
    // clear !atBottom — the sticky control must not keep riding the column.
    metrics.setLayout(300, 100)
    fireEvent.scroll(scroller)
    expect(scroller.scrollTop).toBe(0)
    expect(view.queryByLabelText('回到底部')).toBeNull()
  })

  it('ResizeObserver shrink with enough space clears back-to-bottom without a scroll event', () => {
    let notify: (() => void) | undefined
    class ResizeObserverStub {
      constructor(callback: ResizeObserverCallback) {
        notify = () => { callback([], this as unknown as ResizeObserver) }
      }

      observe = vi.fn()
      disconnect = vi.fn()
    }
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    const metrics = installScrollMetrics(scroller, 1_000, 300)
    readerScroll(scroller, 100)
    expect(view.getByLabelText('回到底部')).toBeTruthy()

    // In-view fold collapse often shrinks height without a scroll delivery.
    metrics.setLayout(300, 0)
    act(() => { notify?.() })
    expect(view.queryByLabelText('回到底部')).toBeNull()
  })

  it('uses the last delivered top when compositor scrolling precedes scroll delivery', () => {
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    installScrollMetrics(scroller, 1_000, 300)
    scroller.scrollTop = 700
    fireEvent.scroll(scroller)

    // Chromium advances compositor geometry before delivering the event:
    // attribution must compare against the observed-top ledger, never a
    // baseline sampled from already-moved raw geometry.
    scroller.scrollTop = 500
    fireEvent.scroll(scroller)
    expect(view.getByLabelText('回到底部')).toBeTruthy()
  })

  it('one ResizeObserver owns pinned dynamic-height follow and ignores growth while away', () => {
    let notify: (() => void) | undefined
    const observe = vi.fn()
    class ResizeObserverStub {
      constructor(callback: ResizeObserverCallback) {
        notify = () => { callback([], this as unknown as ResizeObserver) }
      }

      observe = observe
      disconnect = vi.fn()
    }
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    Object.defineProperty(scroller, 'scrollHeight', { value: 1_000, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 300, writable: true })
    scroller.scrollTop = 700
    fireEvent.scroll(scroller)
    Object.defineProperty(scroller, 'scrollHeight', { value: 1_200, writable: true })
    act(() => { notify?.() })
    expect(scroller.scrollTop).toBe(1_200)
    readerScroll(scroller, 200)
    Object.defineProperty(scroller, 'scrollHeight', { value: 1_400, writable: true })
    act(() => { notify?.() })
    expect(scroller.scrollTop).toBe(200)
    expect(observe).toHaveBeenCalled()
  })

  it('re-pins when sticky-dock growth leaves only the new height as the bottom gap', () => {
    let notify: (() => void) | undefined
    class ResizeObserverStub {
      constructor(callback: ResizeObserverCallback) {
        notify = () => { callback([], this as unknown as ResizeObserver) }
      }

      observe = vi.fn()
      disconnect = vi.fn()
    }
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    Object.defineProperty(scroller, 'scrollHeight', { value: 1_000, writable: true, configurable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 300, writable: true, configurable: true })
    scroller.scrollTop = 700
    fireEvent.scroll(scroller)
    // Unpin, then land near the old floor without a scroll event (sticky dock
    // growth race): the gap equals the upcoming growth.
    readerScroll(scroller, 200)
    scroller.scrollTop = 700
    Object.defineProperty(scroller, 'scrollHeight', { value: 1_200, writable: true, configurable: true })
    act(() => { notify?.() })
    expect(scroller.scrollTop).toBe(1_200)
    expect(view.queryByLabelText('回到底部')).toBeNull()
  })

  it('entering the at-bottom threshold does not snap the remaining scroll distance', () => {
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    Object.defineProperty(scroller, 'scrollHeight', { value: 1000, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 300, writable: true })
    // Inside FOLLOW_ENTER (8) but not flush — chrome re-render from setAtBottom
    // must not force scrollTop to scrollHeight.
    readerScroll(scroller, 695) // distance-to-bottom = 5
    expect(view.queryByLabelText('回到底部')).toBeNull()
    expect(scroller.scrollTop).toBe(695)
  })

  it('under data-conversation-scroll, bottom-follow targets the host scrollport', () => {
    const host = document.createElement('div')
    host.setAttribute('data-conversation-scroll', '')
    Object.defineProperty(host, 'scrollHeight', { value: 2000, writable: true, configurable: true })
    Object.defineProperty(host, 'clientHeight', { value: 500, writable: true, configurable: true })
    Object.defineProperty(host, 'scrollTop', { value: 0, writable: true, configurable: true })
    document.body.appendChild(host)
    try {
      const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
      const view = render(<h.ChatView {...h.props} />, { container: host })
      // Open jump uses the host, not the local .scroll node.
      expect(host.scrollTop).toBe(2000)
      readerScroll(host, 100)
      expect(view.getByLabelText('回到底部')).toBeTruthy()
      fireEvent.click(view.getByLabelText('回到底部'))
      expect(host.scrollTop).toBe(2000)
    } finally {
      host.remove()
    }
  })

  it('a remount restores the saved semantic row after width reflow', () => {
    const host = document.createElement('div')
    host.setAttribute('data-conversation-scroll', '')
    Object.defineProperty(host, 'scrollHeight', { value: 2000, writable: true, configurable: true })
    Object.defineProperty(host, 'clientHeight', { value: 500, writable: true, configurable: true })
    Object.defineProperty(host, 'scrollTop', { value: 0, writable: true, configurable: true })
    document.body.appendChild(host)
    let anchorTop = 80
    vi.spyOn(host, 'getBoundingClientRect').mockImplementation(
      () => ({ top: 0, bottom: 500 } as DOMRect),
    )
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.chatAnchorKey === 'fixture:user:1') {
        return { top: anchorTop, bottom: anchorTop + 40 } as DOMRect
      }
      return { top: 0, bottom: 40 } as DOMRect
    })
    try {
      const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
      // Fresh open (nothing saved): the bottom jump stands.
      const view = render(<h.ChatView {...h.props} />, { container: host })
      expect(host.scrollTop).toBe(2000)
      // Reader scrolls up; the position is recorded continuously.
      readerScroll(host, 100)
      // View-tab switch away and back: the view unmounts, then remounts.
      view.rerender(<div />)
      anchorTop = 560
      host.scrollTop = 0
      view.rerender(<h.ChatView {...h.props} />)
      expect(host.scrollTop).toBe(580) // approximate 100 + the row's 480px reflow shift
      // The restored position is above the floor: follow stays disarmed.
      expect(view.getByLabelText('回到底部')).toBeTruthy()
    } finally {
      rect.mockRestore()
      host.remove()
    }
  })

  it('normalizes a semantic restore clamped to the bottom before an immediate remount', () => {
    const host = document.createElement('div')
    host.setAttribute('data-conversation-scroll', '')
    Object.defineProperty(host, 'scrollHeight', { value: 2_000, writable: true, configurable: true })
    Object.defineProperty(host, 'clientHeight', { value: 500, writable: true, configurable: true })
    let scrollTop = 0
    Object.defineProperty(host, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = Math.min(value, 1_500) },
    })
    document.body.appendChild(host)
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.chatAnchorKey === 'fixture:user:1') return { top: 300, bottom: 340 } as DOMRect
      return { top: 0, bottom: 500 } as DOMRect
    })
    try {
      const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
      h.chatScroll.save({ anchorKey: 'fixture:user:1', anchorTop: 80, scrollTop: 1_400 })
      const view = render(<h.ChatView {...h.props} />, { container: host })
      expect(host.scrollTop).toBe(1_500)
      expect(h.chatScroll.read()).toBeNull()
      view.rerender(<div />)
      host.scrollTop = 0
      view.rerender(<h.ChatView {...h.props} />)
      expect(host.scrollTop).toBe(1_500)
    } finally {
      rect.mockRestore()
      host.remove()
    }
  })

  it('a remount while pinned to the bottom keeps the bottom jump', () => {
    const host = document.createElement('div')
    host.setAttribute('data-conversation-scroll', '')
    Object.defineProperty(host, 'scrollHeight', { value: 2000, writable: true, configurable: true })
    Object.defineProperty(host, 'clientHeight', { value: 500, writable: true, configurable: true })
    Object.defineProperty(host, 'scrollTop', { value: 0, writable: true, configurable: true })
    document.body.appendChild(host)
    try {
      const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
      const view = render(<h.ChatView {...h.props} />, { container: host })
      // At the bottom: the scroll event records the pinned state (null).
      fireEvent.scroll(host)
      expect(h.chatScroll.read()).toBeNull()
      view.rerender(<div />)
      host.scrollTop = 0
      view.rerender(<h.ChatView {...h.props} />)
      expect(host.scrollTop).toBe(2000)
    } finally {
      host.remove()
    }
  })

  it('paging button loads older and shows its busy label', () => {
    const h = makeHarness({ nodes: [user(5, 'later')], hasMore: true })
    const view = render(<h.ChatView {...h.props} />)
    fireEvent.click(view.getByText('加载更早'))
    expect(h.loadOlder).toHaveBeenCalledTimes(1)
    act(() => { h.set({ loadingOlder: true }) })
    expect(view.getByText('加载中…')).toBeTruthy()
  })

  it('hides load earlier when the outlined first round is already on screen', () => {
    const h = makeHarness({
      nodes: [{ ...user(2, '开场'), turn: 1 } as never, assistant(3, '答', 1)],
      hasMore: true,
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
    })
    h.setTurnOutline([{ turn: 1, seq: 1, round: 1, prompt: '开场', response: '答' }])
    const view = render(<h.ChatView {...h.props} />)
    expect(view.queryByText('加载更早')).toBeNull()
    expect(view.getByText('开场')).toBeTruthy()
  })

  it('keeps an unloaded jump armed when the repage returns the same window head', async () => {
    // Opener user rows (with turn) make 5/6/7 loaded rail marks; outline round
    // keeps aria-labels as 第 N 轮 (missing round falls back to prompted index).
    const h = makeHarness({
      nodes: [
        userOnTurn(49, 'q5', 5), assistant(50, 'a5', 5),
        userOnTurn(59, 'q6', 6), assistant(60, 'a6', 6),
        userOnTurn(69, 'q7', 7), assistant(70, 'a7', 7),
      ],
      hasMore: true,
    })
    h.setTurnOutline([
      { turn: 2, seq: 20, round: 2, prompt: '早先的提问', response: '早先的回答' },
      { turn: 5, seq: 49, round: 5, prompt: 'q5', response: 'a5' },
      { turn: 6, seq: 59, round: 6, prompt: 'q6', response: 'a6' },
      { turn: 7, seq: 69, round: 7, prompt: 'q7', response: 'a7' },
    ])
    const view = render(<h.ChatView {...h.props} />)
    const mark = (turn: number): HTMLElement => view.getByRole('button', {
      name: turn < 5 ? `加载并跳转到第 ${turn} 轮` : `跳转到第 ${turn} 轮`,
    })

    fireEvent.click(mark(2))
    expect(h.props.loadThrough).toHaveBeenCalledTimes(1)
    expect(h.props.loadThrough).toHaveBeenCalledWith(20)
    expect(mark(2).getAttribute('aria-busy')).toBe('true')

    // The page settles without moving the window head, so the Turn still has
    // no anchor row. Landing anyway would park the reader on the oldest loaded
    // row — under the paging button — and retire the jump as if it worked.
    await act(async () => { await Promise.resolve() })
    expect(h.props.loadThrough).toHaveBeenCalledTimes(2)
    expect(mark(2).getAttribute('aria-busy')).toBeNull()
    expect(mark(5).getAttribute('aria-current')).toBeNull()
  })

  it('lands a still-armed unloaded jump once a later page finally covers the Turn', async () => {
    const window1 = [
      userOnTurn(49, 'q5', 5), assistant(50, 'a5', 5),
      userOnTurn(59, 'q6', 6), assistant(60, 'a6', 6),
    ]
    const h = makeHarness({ nodes: window1, hasMore: true })
    h.setTurnOutline([
      { turn: 2, seq: 20, round: 2, prompt: '早先的提问', response: '早先的回答' },
      { turn: 5, seq: 49, round: 5, prompt: 'q5', response: 'a5' },
      { turn: 6, seq: 59, round: 6, prompt: 'q6', response: 'a6' },
    ])
    const view = render(<h.ChatView {...h.props} />)

    fireEvent.click(view.getByRole('button', { name: '加载并跳转到第 2 轮' }))
    await act(async () => { await Promise.resolve() })
    // Still waiting: the Turn owns no anchor row, and the jump must not be
    // retired — a retired jump can never land again.
    expect(view.getByRole('button', { name: '跳转到第 5 轮' }).getAttribute('aria-current')).toBeNull()

    // A later page prepends the Turn. The next settle — the plain pull's
    // loadingOlder flip re-tick — has to carry the jump the rest of the way.
    // Fresh timing/turn-end maps are what the fixture reads as a new page.
    act(() => {
      h.set({
        nodes: [userOnTurn(19, 'q2', 2), assistant(20, 'a2', 2), ...window1],
        turnTimings: new Map(),
        turnEnds: new Map(),
      })
    })
    act(() => { h.set({ loadingOlder: true }) })
    act(() => { h.set({ loadingOlder: false }) })
    expect(view.getByRole('button', { name: '跳转到第 2 轮' }).getAttribute('aria-current')).toBe('true')
  })

  it('keeps an uncovered Turn armed when the window already spans its seq', async () => {
    const window1 = [
      userOnTurn(49, 'q5', 5), assistant(50, 'a5', 5),
      userOnTurn(59, 'q6', 6), assistant(60, 'a6', 6),
    ]
    // The outline's seq sits inside the loaded window while its Turn is not
    // there: nothing to page, and the row the Turn needs does not exist yet.
    const h = makeHarness({ nodes: window1, hasMore: true })
    h.setTurnOutline([
      { turn: 5, seq: 49, round: 5, prompt: 'q5', response: 'a5' },
      { turn: 6, seq: 59, round: 6, prompt: 'q6', response: 'a6' },
      { turn: 8, seq: 60, round: 8, prompt: '缺口里的提问', response: '缺口里的回答' },
    ])
    const view = render(<h.ChatView {...h.props} />)

    fireEvent.click(view.getByRole('button', { name: '加载并跳转到第 8 轮' }))
    expect(h.props.loadThrough).toHaveBeenCalledTimes(1)
    await act(async () => { await Promise.resolve() })
    // Paging cannot help here, so the scan finds no newer row to land on. The
    // jump stays armed; retiring it would report success without a landing.
    expect(view.getByRole('button', { name: '加载并跳转到第 8 轮' }).getAttribute('aria-busy')).toBeNull()
    expect(h.props.loadThrough).toHaveBeenCalledTimes(1)

    act(() => {
      h.set({
        nodes: [userOnTurn(79, 'q8', 8), assistant(80, 'a8', 8), ...window1],
        turnTimings: new Map(),
        turnEnds: new Map(),
      })
    })
    act(() => { h.set({ loadingOlder: true }) })
    act(() => { h.set({ loadingOlder: false }) })
    expect(view.getByRole('button', { name: '跳转到第 8 轮' }).getAttribute('aria-current')).toBe('true')
  })

  it('shows open error and loading states', () => {
    const h = makeHarness({
      openState: 'error',
      openError: { code: 'internal', message: 'boom' } as never,
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText(/历史加载失败：boom/)).toBeTruthy()
    const loading = makeHarness({ openState: 'loading' })
    const lv = render(<loading.ChatView {...loading.props} />)
    expect(lv.getByText('载入历史…')).toBeTruthy()
  })

  it('pending waits leave the flow entirely — questions and approvals both take over the composer', () => {
    const h = makeHarness({
      pending: [
        new PendingWait('approval', RpcId('r1'), SID,
          { approvalId: 'ap1', toolName: 'bash' } as PendingWait<'approval'>['payload'], vi.fn()),
        new PendingWait('question', RpcId('r2'), SID,
          { questions: [{ id: 'q1', question: '选择' }] }, vi.fn()),
      ],
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.queryByText(/等待回答/)).toBeNull()
    expect(view.queryByText(/等待审批/)).toBeNull()
  })

  it('renders command nodes as durable rows: settled text, error state, executing spinner, run-less soft-fall', () => {
    // Settled success: the bare command name is the title, the outcome text
    // the summary — neither the dispatched `/` nor its arguments reach the row
    // (the settlement text already says what the command did).
    const settled = makeHarness({ nodes: [user(1, 'hi'), command({ args: ' now' })] })
    const view = render(<settled.ChatView {...settled.props} />)
    expect(view.getByText('/plan')).toBeTruthy()
    expect(view.queryByText('/plan now')).toBeNull()
    expect(view.getByText('已进入 plan mode')).toBeTruthy()

    // Error outcome flips the row state; a text-less error gets the default copy.
    const failed = makeHarness({
      nodes: [command({ seq: 6, commandId: 'cmd-2' as CommandNode['commandId'], outcome: { kind: 'error' } })],
    })
    const fv = render(<failed.ChatView {...failed.props} />)
    expect(fv.container.querySelector('[data-state="error"]')).not.toBeNull()
    expect(fv.getByText('命令失败')).toBeTruthy()
    expect(fv.getByText('失败')).toBeTruthy()

    // Still executing: running state with the executing copy.
    const executing = makeHarness({
      nodes: [command({ seq: 7, commandId: 'cmd-3' as CommandNode['commandId'], outcome: null })],
    })
    const xv = render(<executing.ChatView {...executing.props} />)
    expect(xv.container.querySelector('[data-state="running"]')).not.toBeNull()
    expect(xv.getByText('执行中…')).toBeTruthy()
    expect(xv.getByText('运行中')).toBeTruthy()

    // Cross-window soft-fall (run page truncated): generic title, outcome preserved.
    const orphan = makeHarness({
      nodes: [command({ seq: 8, commandId: 'cmd-4' as CommandNode['commandId'], name: null, args: null, outcome: { kind: 'success' } })],
    })
    const ov = render(<orphan.ChatView {...orphan.props} />)
    expect(ov.getByText('命令')).toBeTruthy()
    expect(ov.getByText('已完成')).toBeTruthy()
  })

  it('renders /compact as one stateful disclosure from running through completion', () => {
    const running = command({
      commandId: 'cmd-compact' as CommandNode['commandId'],
      name: 'compact',
      outcome: null,
    })
    const h = makeHarness({ nodes: [running] })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('正在压缩…')).toBeTruthy()
    expect(view.container.querySelector('[data-state="running"]')).not.toBeNull()

    act(() => {
      h.set({
        nodes: [{
          ...running,
          outcome: {
            kind: 'success',
            text: 'Compacted 16 history items (~11309 tokens).',
            sourceEventSeq: 7,
          },
        }, compaction()],
      })
    })

    expect(view.queryByText('正在压缩…')).toBeNull()
    expect(view.queryByText('上下文已压缩')).toBeNull()
    expect(view.getByText('已压缩 16 条历史记录（约 11309 tokens）')).toBeTruthy()
    const row = view.getByRole('button', { name: /compact/ })
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(row.querySelector('[data-compaction-icon="context"]')).not.toBeNull()
    expect(row.querySelector('[data-compaction-disclosure="collapsed"]')).not.toBeNull()
    expect(view.queryByText('保留的事实。')).toBeNull()
    fireEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(row.querySelector('[data-compaction-disclosure="expanded"]')).not.toBeNull()
    expect(view.getByRole('heading', { name: '压缩摘要' })).toBeTruthy()
  })

  it('keeps /compact no-history and error settlements on the generic command row', () => {
    const noHistory = makeHarness({
      nodes: [command({
        name: 'compact',
        outcome: { kind: 'success', text: 'No compactable history yet.' },
      })],
    })
    const noHistoryView = render(<noHistory.ChatView {...noHistory.props} />)
    expect(noHistoryView.getByText('No compactable history yet.')).toBeTruthy()
    expect(noHistoryView.queryByRole('button')).toBeNull()

    const failed = makeHarness({
      nodes: [command({
        commandId: 'cmd-compact-failed' as CommandNode['commandId'],
        name: 'compact',
        outcome: { kind: 'error', text: 'Compaction cancelled.' },
      })],
    })
    const failedView = render(<failed.ChatView {...failed.props} />)
    expect(failedView.getByText('Compaction cancelled.')).toBeTruthy()
    expect(failedView.container.querySelector('[data-state="error"]')).not.toBeNull()
  })
})
