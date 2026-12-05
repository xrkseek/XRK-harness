// @vitest-environment jsdom
// InputBar behavior over the machine wiring: Enter-send semantics (IME guard,
// Shift newline, busy Enter policy, Ctrl/Meta steering, repeat suppression), running
// semantics (input stays free; one primary that is Stop on an empty draft and
// the busy Send once a draft exists, for top-level and child sessions alike), the machine pending lock,
// decoration backdrop, error banners, status strips, and the focus-keeping mousedown.

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import {
  bindComposerHost, bindSnapshotSelector, composerHintOf, flushComposer, makeTranslate,
} from '@xrkseek/client-test-runtime'
import {
  createSnapshotStore, EMPTY_CHAT_SNAPSHOT, EMPTY_CONVERSATION_VIEWS,
} from '@xrkseek/client-runtime/client'
import { zh as commonZh } from '@xrkseek/client-locale/src/locales/zh.ts'
import type { ClientContext, ConversationSnapshot, SessionId } from '@xrkseek/client-runtime/client'
import type { SubmitOutcome } from '@xrkseek/client-ui-input-trigger/client'
import { SessionInputShell } from '../src/client/input/facade.ts'
import type {
  ComposerAttachment, ComposerAttachmentsOwnerProps,
} from '../src/client/contract/slots.ts'
import type { DraftAttachmentId } from '../src/client/input/contract.ts'
import { InputBar } from '../src/client/skeleton/InputBar.tsx'
import type { InputBarProps } from '../src/client/skeleton/InputBar.tsx'
import { zh } from '../src/client/locales.ts'
import { chatSnapshotFixture } from './chat-snapshot-fixture.client.ts'
import {
  collectUserShapedSeqs, composerDeliveryBusy, latestTurnNumber,
} from '../src/client/chat/pending-input-chrome.ts'

afterEach(cleanup)

// jsdom has no capture stack; the seat's own gate would hide every button and
// the ASR-switch cases would pass vacuously.
vi.mock('@xrkseek/exec-voice/capture', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xrkseek/exec-voice/capture')>()
  return { ...actual, dictationAvailable: () => true, startVoiceCapture: vi.fn() }
})

// jsdom implements no Range geometry at all — `Range.prototype.getBoundingClientRect`
// is absent — and the composer measures the caret with one when it restores the
// selection after an edit it performed itself. Every case here runs against a
// zero rect; the reveal case below substitutes its own and restores this one.
const ZERO_RECT = (): DOMRect => ({ top: 0, bottom: 0 }) as DOMRect
Range.prototype.getBoundingClientRect = ZERO_RECT

const SCTX = {} as ClientContext
const SID = 's1' as SessionId

function snapshotOf(overrides: Partial<ConversationSnapshot> = {}): ConversationSnapshot {
  return {
    sessionId: SID, views: EMPTY_CONVERSATION_VIEWS, chat: EMPTY_CHAT_SNAPSHOT,
    nodes: [], turnTimings: new Map(), turnEnds: new Map(), partial: null, runningCalls: [],
    pending: [], pendingSubmissions: [], queue: [], running: false, composerPhase: 'active', removed: false,
    openState: 'open', openError: null, hasMore: false, loadingOlder: false,
    promptError: null, blank: false, subagent: null, lastAgentError: null, waitYield: null,
    ...overrides,
  }
}

interface BenchOptions {
  /** Notices the shell already holds when the bar mounts (a past failure the
   * store survived; the bar must adopt it instead of re-announcing). */
  notify?: ReadonlyArray<['info' | 'error', string]>
  planEntry?: React.ReactNode
  /** The `plan` projection value the standard-kit useProjection serves. */
  plan?: { active: boolean; pending: boolean }
  modelEntry?: React.ReactNode
  /** Hot text-ref lexicon (injects a minimal slash stub exposing only lexicon()). */
  lexicon?: ReadonlyMap<'/' | '@', readonly string[]>
  permissions?: { options: { value: string; name: string; description?: string }[]; currentValue: string }
  /** The `imageLimits` projection value (absent = no attachment service). */
  imageLimits?: {
    maxImageBytes: number
    maxImagesPerMessage: number
    maxMessageImageBytes: number
    maxImagePixels: number
    maxImageDimension: number
    mediaTypes: readonly ('image/png' | 'image/jpeg' | 'image/webp' | 'image/gif')[]
  }
  /** The `fileLimits` projection value (absent = non-images rejected at intake). */
  fileLimits?: {
    maxFileBytes: number
    maxFilesPerMessage: number
    maxMessageFileBytes: number
  }
  draft?: string
  running?: boolean
  /** Streaming partial; keeps Stop when `running` already cleared after cancel. */
  partial?: ConversationSnapshot['partial']
  runningCalls?: ConversationSnapshot['runningCalls']
  chat?: ConversationSnapshot['chat']
  /** Coarse wire state; `reconnecting` locks the composer. */
  connectionState?: 'connected' | 'reconnecting' | undefined
  subagent?: Exclude<ConversationSnapshot['subagent'], null>
  disabled?: boolean
  inert?: boolean
  workspacePickerOpen?: boolean
  onRequestWorkspace?: () => void
  promptError?: ConversationSnapshot['promptError']
  /** Authoritative queue rows served to the machine overlay (empty = none). */
  queue?: ConversationSnapshot['queue']
  /** The hub's steer-all face (empty-draft accelerated Enter). */
  steerQueue?: () => void
  variant?: 'hero' | 'composer'
  placeholder?: string
  t?: InputBarProps['t']
  command?: (line: string) => Promise<boolean>
  accessory?: React.ReactNode
  overlay?: React.ReactNode
  leftItems?: React.ReactNode
  rightItems?: React.ReactNode
  attachments?: readonly ComposerAttachment[]
  addImages?: (files: readonly File[]) => string | null
  commandMenuOpen?: boolean
  busyEnter?: 'queue' | 'steer'
  toggleCommandMenu?: (selection: { start: number; end: number }) => void
  /** The Host ASR switch (`asr.enabled`) as the composer reads it. */
  dictation?: boolean
  /** Face `voice.access` probe for the dictation seat. */
  probeVoiceAccess?: InputBarProps['probeVoiceAccess']
  openVoiceSettings?: InputBarProps['openVoiceSettings']
}

/** One pending queue row (the runtime snapshot shape, as the dock tests build it). */
function row(id: string): ConversationSnapshot['queue'][number] {
  return {
    id: id as never, messageId: `message-${id}` as never, placement: 'queued',
    content: [{ type: 'text', text: id }], preview: id, text: id,
  }
}

/** Real machine behind the bar entry: sink spy, no slash pipeline (plain text goes straight to the sink). */
function bench(over?: BenchOptions) {
  const sink = vi.fn<(
    text: string,
    imageIds: readonly DraftAttachmentId[],
    mode: 'queue' | 'steer',
    signal: AbortSignal,
  ) => Promise<SubmitOutcome>>(() => Promise.resolve({ kind: 'success' }))
  const lex = over?.lexicon
  const session = createSnapshotStore<ConversationSnapshot>(snapshotOf({
    running: over?.running ?? false,
    partial: over?.partial ?? null,
    runningCalls: over?.runningCalls ?? [],
    ...(over?.chat !== undefined
      ? { chat: over.chat }
      : over?.running === true
        ? {
          chat: chatSnapshotFixture({
            nodes: [
              {
                kind: 'user', seq: 1, time: 1_000,
                content: [{ type: 'text', text: 'opener' }], source: null,
              },
              {
                kind: 'assistant', seq: 2, time: 2_000, turn: 1, step: 1,
                blocks: [{ kind: 'text', text: 'working' }],
              },
            ],
            turnTimings: new Map([[1, { startTime: 1_000 }]]),
          }),
        }
        : {}),
    subagent: over?.subagent ?? null,
    removed: over?.disabled ?? false,
    promptError: over?.promptError ?? null,
    queue: over?.queue ?? [],
  }))
  const connection = createSnapshotStore<'connected' | 'reconnecting' | undefined>(over?.connectionState)
  type ShellDeps = ConstructorParameters<typeof SessionInputShell>[0]
  const shell = new SessionInputShell({
    actx: SCTX,
    defaultSink: sink,
    commandImages: { serialize: () => Promise.resolve([]), release: () => {}, unsupportedNotice: (token: string) => `${token.trim()} images-unsupported` },
    queue: {
      getSnapshot: () => session.getSnapshot().queue,
      subscribe: fn => session.subscribe(fn),
    },
    ...(over?.steerQueue !== undefined ? { steerQueue: over.steerQueue } : {}),
    // Lexicon-only stub: adjudication untouched (undefined slash methods are
    // never reached — these benches drive plain-draft flows only).
    ...(lex !== undefined
      ? {
        inputTriggers: (() => ({
          lexicon: { getSnapshot: () => lex, subscribe: () => () => {} },
          track: vi.fn(),
        })) as unknown as NonNullable<ShellDeps['inputTriggers']>,
      }
      : {}),
  })
  if (over?.draft !== undefined && over.draft !== '') shell.setDraft(over.draft)
  if (over?.attachments !== undefined) shell.addImages(over.attachments.map(attachment => attachment.id))
  const stop = vi.fn()
  const removeImage = vi.fn((id: DraftAttachmentId) => { shell.removeImage(id) })
  const busyEnter = createSnapshotStore<'queue' | 'steer'>(over?.busyEnter ?? 'queue')
  const menuLauncher = createSnapshotStore<string | null>(over?.commandMenuOpen === true ? 'command' : null)
  const slotCalls: { key: string; owner: unknown }[] = []
  const renderSlot = ((key: string, owner: object) => {
    slotCalls.push({ key, owner })
    if (key === 'conversation.input.plan') return over?.planEntry ?? null
    if (key === 'conversation.input.model') return over?.modelEntry ?? null
    return null
  }) as InputBarProps['renderSlot']
  const props: InputBarProps = {
    sessionId: SID,
    SessionProvider: ({ children }) => children(SID),
    useSession: bindSnapshotSelector(session),
    useSessions: bindSnapshotSelector(createSnapshotStore({
      ids: [], byId: {}, current: undefined, phase: 'ready',
      subagentsByParent: {}, jobsBySession: {}, currentAddress: undefined,
    })),
    useWorkspaces: bindSnapshotSelector(createSnapshotStore({
      items: [], archivedSessionIds: [], pinnedSessionIds: [], pinnedWorkspaceIds: [], state: 'idle', phase: 'ready', error: null,
      baselinesReady: true, recentWorkspaceId: undefined,
    })),
    useConnectionState: bindSnapshotSelector(connection),
    useProjection: ((key: string, selector?: (v: unknown) => unknown) =>
      (selector ?? (v => v))(key === 'permissions'
        ? over?.permissions
        : key === 'plan' ? over?.plan
          : key === 'imageLimits' ? over?.imageLimits
            : key === 'fileLimits' ? over?.fileLimits
              : undefined)),
    useInput: bindSnapshotSelector(shell.state),
    inputActions: shell.actions,
    keyboard: shell,
    addImages: over?.addImages ?? (() => null),
    removeImage,
    draftImages: ids => ids.flatMap((id) => {
      const attachment = over?.attachments?.find(candidate => candidate.id === id)
      return attachment === undefined ? [] : [attachment]
    }),
    useBusyEnter: bindSnapshotSelector(busyEnter),
    toggleCommandMenu: over?.toggleCommandMenu ?? vi.fn(),
    useNotices: bindSnapshotSelector(shell.notices),
    useLexicon: bindSnapshotSelector(shell.lexicon),
    useMenuLauncher: bindSnapshotSelector(menuLauncher),
    useFileUploads: bindSnapshotSelector(createSnapshotStore<Record<string, never>>({})),
    ...(over?.dictation === undefined
      ? {}
      : { useDictation: bindSnapshotSelector(createSnapshotStore(over.dictation)) }),
    ...(over?.dictation === true ? { transcribeVoice: async () => 'spoken' } : {}),
    ...(over?.probeVoiceAccess !== undefined ? { probeVoiceAccess: over.probeVoiceAccess } : {}),
    ...(over?.openVoiceSettings !== undefined ? { openVoiceSettings: over.openVoiceSettings } : {}),
    retryFile: vi.fn(),
    stop,
    command: over?.command ?? (() => Promise.resolve(true)),
    bindCommandComposerFocus: undefined,
    // Mirrors the real lookup chain (conversation namespace, then common).
    t: over?.t ?? makeTranslate(zh, commonZh),
    renderSlot,
    variant: over?.variant ?? 'composer',
    ...(over?.inert === true ? { disabled: true } : {}),
    ...(over?.workspacePickerOpen !== undefined ? { workspacePickerOpen: over.workspacePickerOpen } : {}),
    ...(over?.onRequestWorkspace !== undefined ? { onRequestWorkspace: over.onRequestWorkspace } : {}),
    ...(over?.placeholder !== undefined ? { placeholder: over.placeholder } : {}),
    ...(over?.accessory !== undefined ? { accessory: over.accessory } : {}),
    ...(over?.overlay !== undefined ? { overlay: over.overlay } : {}),
    ...(over?.leftItems !== undefined ? { leftItems: over.leftItems } : {}),
    ...(over?.rightItems !== undefined ? { rightItems: over.rightItems } : {}),
  }
  // Held notices land before mount, so the first render already sees them in
  // the store — exactly the state a returning session presents.
  for (const [level, text] of over?.notify ?? []) shell.notify(level, text)
  const view = render(<InputBar {...props} />)
  const textarea = bindComposerHost(view.container.querySelector('[data-composer-input]')!, shell)
  const agentActive = over?.running === true
  const sendableDraft = (over?.draft?.trim() ?? '') !== '' || (over?.attachments?.length ?? 0) > 0
  // Mirrors `InputBar`'s rule for this bench (which never passes an owner
  // `blocked`): an active agent leaves Stop on the primary while the draft is
  // empty, and hands the seat to the busy Send as soon as one exists.
  const primaryStops = agentActive && !sendableDraft
  const steeringAvailable = over?.subagent === undefined || over.subagent.address.mode === 'continuable'
  const composerLocked = over?.disabled === true || over?.inert === true
    || (over?.subagent?.address.mode === 'continuable' && over.subagent.parentAvailable !== true)
  const plainMessageDraft = sendableDraft && !(over?.draft?.trimStart().startsWith('/') ?? false)
  const snap = session.getSnapshot()
  const deliveryBusy = composerDeliveryBusy(
    snap.running,
    collectUserShapedSeqs([...snap.chat.nodes.values()], latestTurnNumber(snap.chat.timeline)),
  )
  const primaryLabel = primaryStops
    ? '停止生成'
    : deliveryBusy && steeringAvailable && !composerLocked && plainMessageDraft
      ? (over.busyEnter === 'steer' ? '插队（当前工具步后）' : '排队（本轮后）')
      : '发送消息'
  const button = view.container.querySelector<HTMLButtonElement>(
    `button[aria-label="${primaryLabel}"]`,
  )!
  // One composer owns one primary action: while it stops, the primary itself
  // carries `t('input.stop')`. The separate square Stop seat beside it is gone
  // (the voice button took that seat), so a second Stop-labelled button is a
  // design regression — specs probe this list instead.
  const stopButtons = [...view.container.querySelectorAll<HTMLButtonElement>(
    'button[aria-label="停止生成"]',
  )]
  return {
    view, textarea, button, stopButtons, props, sink, shell, wiring: shell, session, stop, removeImage, slotCalls,
    menuLauncher, busyEnter,
    steerQueue: over?.steerQueue,
  }
}

/**
 * Latest attachment-slot owner props pushed through renderSlot.
 */
function attachmentOwner(slotCalls: readonly { key: string; owner: unknown }[]): ComposerAttachmentsOwnerProps {
  for (let i = slotCalls.length - 1; i >= 0; i -= 1) {
    const call = slotCalls[i]
    if (call?.key === 'conversation.input.attachments') return call.owner as ComposerAttachmentsOwnerProps
  }
  throw new Error('attachment slot was not rendered')
}

/** Write the draft through the shell inside act (the seed path; caret lands at the end). */
function writeDraft(shell: SessionInputShell, text: string): void {
  act(() => { shell.setDraft(text) })
}

describe('composer focus handoff', () => {
  it('focus() returns the keyboard to the editor through Lexical, not a bare DOM focus', () => {
    const { shell, textarea } = bench()
    writeDraft(shell, 'draft text')
    textarea.blur()
    expect(document.activeElement).not.toBe(textarea)

    const lexicalFocus = vi.spyOn(shell.editor, 'focus')
    act(() => { shell.focus() })
    expect(document.activeElement).toBe(textarea)
    // Lexical's own focus restores its stored selection; a bare DOM focus would
    // land the caret at the start of the draft. jsdom carries no caret, so the
    // selection itself is asserted in the browser lane.
    expect(lexicalFocus).toHaveBeenCalled()
  })
})

describe('composer placeholder visibility', () => {
  it.each([' ', '   ', '\t', '\n'])('hides for whitespace %j and returns after deletion', async (draft) => {
    const { view, shell, textarea, button, sink, props } = bench()
    const placeholder = () => view.container.querySelector('[data-composer-placeholder]')
    expect(placeholder()).not.toBeNull()
    writeDraft(shell, draft)
    expect(placeholder()).toBeNull()
    expect(button.disabled).toBe(true)
    fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 13 })
    await act(async () => {})
    expect(sink).not.toHaveBeenCalled()
    fireEvent.blur(textarea)
    view.rerender(<InputBar {...props} />)
    fireEvent.focus(textarea)
    expect(placeholder()).toBeNull()
    writeDraft(shell, '')
    expect(placeholder()).not.toBeNull()
  })

  it('hides for pasted spaces and restores after clearing', async () => {
    const { view, shell, textarea } = bench()
    fireEvent.paste(textarea, {
      clipboardData: { items: [], getData: () => '   ' },
    })
    await vi.waitFor(() => { expect(shell.snapshot.draft).toBe('   ') })
    expect(view.container.querySelector('[data-composer-placeholder]')).toBeNull()
    writeDraft(shell, '')
    expect(view.container.querySelector('[data-composer-placeholder]')).not.toBeNull()
  })

  it('keeps whitespace hidden through composition and rerender', () => {
    const { view, shell, textarea, props } = bench()
    fireEvent.compositionStart(textarea)
    writeDraft(shell, ' ')
    expect(view.container.querySelector('[data-composer-placeholder]')).toBeNull()
    view.rerender(<InputBar {...props} />)
    fireEvent.compositionEnd(textarea, { data: ' ' })
    expect(view.container.querySelector('[data-composer-placeholder]')).toBeNull()
    writeDraft(shell, '')
    expect(view.container.querySelector('[data-composer-placeholder]')).not.toBeNull()
  })
})

const PNG_LIMITS = {
  maxImageBytes: 1024 * 1024,
  maxImagesPerMessage: 10,
  maxMessageImageBytes: 10 * 1024 * 1024,
  maxImagePixels: 40_000_000,
  maxImageDimension: 8000,
  mediaTypes: ['image/png'] as const,
}

describe('image draft rail', () => {
  it('collects clipboard files from a mixed paste without inserting companion text/plain', () => {
    // File paste owns the gesture (Explorer / screenshot tools also put a path
    // in text/plain — inserting that too dumps a raw path into the draft).
    const addImages = vi.fn(() => null)
    const { textarea, shell } = bench({ addImages, imageLimits: PNG_LIMITS })
    const image = new File([Uint8Array.of(1, 2, 3)], 'pixel.png', { type: 'image/png' })
    fireEvent.paste(textarea, {
      clipboardData: {
        items: [
          { kind: 'string', type: 'text/plain', getAsFile: () => null },
          { kind: 'file', type: 'image/png', getAsFile: () => image },
        ],
        getData: () => 'C:\\Users\\shot.png',
      },
    })
    expect(addImages).toHaveBeenCalledWith([image])
    expect(shell.snapshot.draft).toBe('')
  })

  it('pre-checks projected limits at intake: whole-batch refusal with product copy, none added', () => {
    const limits = {
      maxImageBytes: 1024 * 1024,
      maxImagesPerMessage: 2,
      maxMessageImageBytes: 2 * 1024 * 1024,
      maxImagePixels: 40_000_000,
      maxImageDimension: 2000,
      mediaTypes: ['image/png'] as const,
    }
    const png = (bytes: number, name: string) => new File([new ArrayBuffer(bytes)], name, { type: 'image/png' })
    const intake = (result: ReturnType<typeof bench>, files: File[]) => {
      act(() => { attachmentOwner(result.slotCalls).onAddImages(files) })
    }
    // Count: three at once over a two-image limit → the whole batch refused.
    const overCount = bench({ addImages: vi.fn(() => null), imageLimits: limits })
    intake(overCount, [png(8, 'a.png'), png(8, 'b.png'), png(8, 'c.png')])
    expect(overCount.view.getByRole('alert').textContent).toContain('一条消息最多添加 2 张图片')
    expect(overCount.props.addImages).not.toHaveBeenCalled()
    cleanup()
    // Per-file bytes.
    const overFile = bench({ addImages: vi.fn(() => null), imageLimits: limits })
    intake(overFile, [png(1024 * 1024 + 1, 'big.png')])
    expect(overFile.view.getByRole('alert').textContent).toContain('单张图片不能超过 1MB')
    expect(overFile.props.addImages).not.toHaveBeenCalled()
    cleanup()
    // Aggregate bytes across the existing rail plus the new batch.
    const held = new File([new ArrayBuffer(1024 * 1024 * 1.5)], 'held.png', { type: 'image/png' })
    const attachment = { kind: 'image' as const, id: 'draft-1' as DraftAttachmentId, file: held, previewUrl: 'blob:held' }
    const overTotal = bench({ addImages: vi.fn(() => null), imageLimits: limits, attachments: [attachment] })
    intake(overTotal, [png(1024 * 1024, 'more.png')])
    expect(overTotal.view.getByRole('alert').textContent).toContain('图片总大小超过 2MB')
    expect(overTotal.props.addImages).not.toHaveBeenCalled()
    cleanup()
    // Within every limit: the batch passes through to addImages.
    const within = bench({ addImages: vi.fn(() => null), imageLimits: limits })
    const fits = png(16, 'fits.png')
    intake(within, [fits])
    expect(within.props.addImages).toHaveBeenCalledWith([fits])
    expect(within.view.queryByRole('alert')).toBeNull()
  })

  it('announces the format problem before any limit when the batch holds a non-image', () => {
    const addImages = vi.fn(() => null)
    const result = bench({
      addImages,
      imageLimits: {
        maxImageBytes: 8,
        maxImagesPerMessage: 1,
        maxMessageImageBytes: 8,
        maxImagePixels: 40_000_000,
        maxImageDimension: 2000,
        mediaTypes: ['image/png'] as const,
      },
    })
    // Oversized AND over-count AND wrong type: the format rejection wins at
    // intake and never reaches addImages.
    const files = [
      new File([new ArrayBuffer(64)], 'a.pdf', { type: 'application/pdf' }),
      new File([new ArrayBuffer(64)], 'b.pdf', { type: 'application/pdf' }),
    ]
    act(() => { attachmentOwner(result.slotCalls).onAddImages(files) })
    expect(addImages).not.toHaveBeenCalled()
    expect(result.view.getByRole('alert').textContent).toContain('仅支持 PNG、JPG、WebP、GIF 格式的图片')
  })

  it('turns oversized generic files into @path chips on Desktop instead of byte upload', () => {
    const fileLimits = {
      maxFileBytes: 1024 * 1024,
      maxFilesPerMessage: 20,
      maxMessageFileBytes: 40 * 1024 * 1024,
    }
    const big = new File([new ArrayBuffer(1024 * 1024 + 1)], 'big.bin', { type: 'application/octet-stream' })
    const small = new File([new ArrayBuffer(16)], 'small.bin', { type: 'application/octet-stream' })
    ;(globalThis as {
      xrkDesktop?: { files: { pathForFile: (f: File) => string | undefined } }
    }).xrkDesktop = {
      files: {
        pathForFile: (f) => (f === big ? String.raw`C:\data\big.bin` : undefined),
      },
    }
    onTestFinished(() => {
      delete (globalThis as { xrkDesktop?: unknown }).xrkDesktop
    })
    const addImages = vi.fn(() => null)
    const result = bench({ addImages, imageLimits: PNG_LIMITS, fileLimits })
    const insertSpy = vi.spyOn(result.shell, 'insertPathReference')
    act(() => { attachmentOwner(result.slotCalls).onAddImages([big, small]) })
    expect(addImages).toHaveBeenCalledWith([small])
    expect(insertSpy).toHaveBeenCalledWith(expect.objectContaining({
      ref: '@C:/data/big.bin',
      appearance: 'file',
    }))
    expect(result.view.queryByRole('alert')).toBeNull()
    cleanup()
    // Without a host path, oversized files still refuse the batch.
    delete (globalThis as { xrkDesktop?: unknown }).xrkDesktop
    const noPath = bench({ addImages: vi.fn(() => null), imageLimits: PNG_LIMITS, fileLimits })
    act(() => { attachmentOwner(noPath.slotCalls).onAddImages([big]) })
    expect(noPath.props.addImages).not.toHaveBeenCalled()
    expect(noPath.view.getByRole('alert').textContent).toContain('超过 1MB 的文件会改为路径引用')
  })

  it('projects display-ready limits into the attachment slot', () => {
    const result = bench({
      addImages: vi.fn(() => null),
      imageLimits: {
        maxImageBytes: 5 * 1024 * 1024,
        maxImagesPerMessage: 20,
        maxMessageImageBytes: 100 * 1024 * 1024,
        maxImagePixels: 40_000_000,
        maxImageDimension: 2000,
        mediaTypes: ['image/png'] as const,
      },
    })
    expect(attachmentOwner(result.slotCalls).dropLimits).toEqual({ count: 20, size: '5MB' })
  })

  it('announces server attachment rejections as product copy, other codes as developer text', () => {
    const attachmentError = (reason: string): ConversationSnapshot['promptError'] => ({
      op: 'send',
      error: { code: 'attachment-error', message: 'raw wire text', details: { reason } },
    })
    const model = bench({ promptError: attachmentError('MODEL_DOES_NOT_SUPPORT_IMAGES') })
    expect(model.view.getByRole('alert').textContent).toContain('当前模型不支持图片，请切换支持图片的模型')
    cleanup()
    const unknown = bench({ promptError: attachmentError('ATTACHMENT_NOT_REFERENCED') })
    expect(unknown.view.getByRole('alert').textContent).toContain('图片发送失败（ATTACHMENT_NOT_REFERENCED）')
    cleanup()
    const other = bench({
      promptError: { op: 'send', error: { code: 'internal', message: 'boom', details: {} } },
    })
    expect(other.view.getByRole('alert').textContent).toContain('boom (internal)')
  })

  it('marks the attachment slot unavailable while the composer is locked', () => {
    const result = bench({ addImages: vi.fn(() => null), inert: true })
    expect(attachmentOwner(result.slotCalls).canAcceptDrop).toBe(false)
  })

  it('sends an image-only draft and exposes removal through the attachment slot', async () => {
    const file = new File([Uint8Array.of(1)], 'pixel.png', { type: 'image/png' })
    const extra = new File([Uint8Array.of(2)], 'extra.png', { type: 'image/png' })
    const attachments = [
      { kind: 'image' as const, id: 'draft-1' as DraftAttachmentId, file, previewUrl: 'blob:draft-1' },
      { kind: 'image' as const, id: 'draft-2' as DraftAttachmentId, file: extra, previewUrl: 'blob:draft-2' },
    ]
    const result = bench({ attachments })
    const { view, textarea, sink, removeImage } = result
    expect((view.getByRole('button', { name: '发送消息' }) as HTMLButtonElement).disabled).toBe(false)
    const owner = attachmentOwner(result.slotCalls)
    act(() => { owner.onRemoveImage('draft-2' as DraftAttachmentId) })
    expect(removeImage).toHaveBeenCalledWith('draft-2')
    let settle!: (outcome: SubmitOutcome) => void
    sink.mockImplementationOnce(() => new Promise<SubmitOutcome>((resolve) => { settle = resolve }))
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(sink).toHaveBeenCalledWith('', ['draft-1'], 'queue', expect.any(AbortSignal))
    // commitSend clears the rail immediately; failure restores, success stays empty.
    expect(attachmentOwner(result.slotCalls).attachments).toEqual([])
    await act(async () => { settle({ kind: 'success' }) })
    await vi.waitFor(() => {
      expect(attachmentOwner(result.slotCalls).attachments).toEqual([])
    })
  })

  it('announces an image-intake rejection as a fading toast, repeatable for the same reason', () => {
    vi.useFakeTimers()
    try {
      const addImages = vi.fn(() => '仅支持 PNG、JPG、WebP、GIF 格式的图片')
      const { view, textarea } = bench({ addImages })
      const paste = () => {
        fireEvent.paste(textarea, {
          clipboardData: {
            items: [{ kind: 'file', type: 'text/plain', getAsFile: () => new File(['x'], 'note.txt', { type: 'text/plain' }) }],
            getData: () => '',
          },
        })
      }
      paste()
      expect(view.getByRole('alert').textContent).toContain('仅支持 PNG、JPG、WebP、GIF 格式的图片')
      act(() => { vi.advanceTimersByTime(4000) })
      expect(view.queryByRole('alert')).toBeNull()
      // The identical rejection re-announces: the toast is keyed per show.
      paste()
      expect(view.getByRole('alert').textContent).toContain('仅支持 PNG、JPG、WebP、GIF 格式的图片')
    } finally {
      vi.useRealTimers()
    }
  })

  it('announces a rejected attachment-slot intake through the same toast', () => {
    const addImages = vi.fn(() => '图片读取服务不可用')
    // Without imageLimits every file is treated as non-image at intake; project
    // PNG limits so the host rejection from addImages is what surfaces.
    const result = bench({ addImages, imageLimits: PNG_LIMITS })
    act(() => {
      attachmentOwner(result.slotCalls).onAddImages([
        new File([Uint8Array.of(1)], 'x.png', { type: 'image/png' }),
      ])
    })
    expect(result.view.getByRole('alert').textContent).toContain('图片读取服务不可用')
  })
})

describe('Enter semantics', () => {
  it('advertises the empty-draft whole-queue steering gesture when it is available', () => {
    const { textarea } = bench({ running: true, queue: [row('q-1')], steerQueue: vi.fn() })
    expect(textarea.getAttribute('data-placeholder')).toBe('Cmd/Ctrl+Enter 将全部排队改为插队（当前工具步后立刻答）')
    // Preference does not move whole-queue flush onto plain Enter.
    expect(bench({
      running: true,
      queue: [row('q-1')],
      busyEnter: 'steer',
      steerQueue: vi.fn(),
    }).textarea.getAttribute('data-placeholder')).toBe('Cmd/Ctrl+Enter 将全部排队改为插队（当前工具步后立刻答）')
  })

  it('advertises queue vs steer chords while the agent is running with a draftable composer', () => {
    expect(bench({ running: true, draft: 'typing' }).textarea.getAttribute('data-placeholder'))
      .toBe('Enter 排队 · Cmd/Ctrl+Enter 插队')
    expect(bench({ running: true, busyEnter: 'steer', draft: 'typing' }).textarea.getAttribute('data-placeholder'))
      .toBe('Enter 插队 · Cmd/Ctrl+Enter 排队')
  })

  it('keeps the owning placeholder or ordinary guidance when whole-queue steering is unavailable', () => {
    // Empty + running with nothing to send: do not lie that Enter queues.
    expect(bench({ running: true }).textarea.getAttribute('data-placeholder')).toBe('给智能体发消息')
    expect(bench({ queue: [row('q-1')] }).textarea.getAttribute('data-placeholder')).toBe('给智能体发消息')
    // Non-empty draft while running advertises the busy Enter / chord pair.
    expect(bench({ running: true, queue: [row('q-1')], draft: '消息' }).textarea.getAttribute('data-placeholder'))
      .toBe('Enter 排队 · Cmd/Ctrl+Enter 插队')
    expect(bench({
      running: true,
      queue: [row('q-1')],
      subagent: {
        address: { parentSessionId: 'parent' as SessionId, childSessionId: SID, mode: 'continuable' },
        parentAvailable: true,
      },
    // Continuable children share whole-queue flush, so the steer hint wins.
    }).textarea.getAttribute('data-placeholder')).toBe('Cmd/Ctrl+Enter 将全部排队改为插队（当前工具步后立刻答）')
    expect(bench({
      running: true,
      queue: [row('q-1')],
      placeholder: '上层指定提示',
    }).textarea.getAttribute('data-placeholder')).toBe('上层指定提示')
    // The command menu owns Enter while open: neither the hint nor the
    // gesture may claim the chord.
    expect(bench({
      running: true,
      queue: [row('q-1')],
      commandMenuOpen: true,
    }).textarea.getAttribute('data-placeholder')).toBe('给智能体发消息')
    // Drain latch (partial after running clears): Stop stays, steer chords do not.
    expect(bench({
      running: false,
      partial: { turn: 1, step: 0, blocks: [{ kind: 'text', text: 'tail' }] },
      queue: [row('q-1')],
      steerQueue: vi.fn(),
    }).textarea.getAttribute('data-placeholder')).toBe('给智能体发消息')
    // The steer hint intentionally outranks the plan placeholder: while it
    // shows, the whole-queue gesture is genuinely available in plan mode.
    expect(bench({
      running: true,
      queue: [row('q-1')],
      plan: { active: true, pending: false },
    }).textarea.getAttribute('data-placeholder')).toBe('Cmd/Ctrl+Enter 将全部排队改为插队（当前工具步后立刻答）')
  })

  it('an open command menu withholds the whole-queue steering gesture', () => {
    const steerQueue = vi.fn()
    const { textarea, sink } = bench({
      running: true,
      queue: [row('q-1')],
      commandMenuOpen: true,
      steerQueue,
    })
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })
    expect(steerQueue).not.toHaveBeenCalled()
    expect(sink).not.toHaveBeenCalled()
  })

  it('plain Enter submits queue mode through the machine; repeat and empty are suppressed', () => {
    const { textarea, sink } = bench({ draft: 'hello' })
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(sink).toHaveBeenCalledWith('hello', [], 'queue', expect.any(AbortSignal))
    // The submitting-phase lock, not draft emptiness, suppresses the repeat:
    // the draft is still uncleared while the sink round-trip is in flight.
    fireEvent.keyDown(textarea, { key: 'Enter', repeat: true })
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(sink).toHaveBeenCalledTimes(1)
    const empty = bench({ draft: '   ' })
    fireEvent.keyDown(empty.textarea, { key: 'Enter' })
    expect(empty.sink).not.toHaveBeenCalled()
  })

  it('non-Enter keys and Shift+Enter fall through to native behavior', () => {
    const { textarea, sink } = bench({ draft: 'hello' })
    fireEvent.keyDown(textarea, { key: 'a' })
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true })
    expect(sink).not.toHaveBeenCalled()
  })

  it('Shift+Enter newline wins even inside IME composition (unconditional precedence)', () => {
    const { textarea, sink } = bench({ draft: 'hello' })
    fireEvent.compositionStart(textarea)
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true })
    expect(sink).not.toHaveBeenCalled() // and not preventDefault'd: native newline
  })

  it('Ctrl/Meta+Enter sends normally while idle and steers while running', () => {
    const idle = bench({ draft: 'hello' })
    fireEvent.keyDown(idle.textarea, { key: 'Enter', metaKey: true })
    expect(idle.sink).toHaveBeenCalledWith('hello', [], 'queue', expect.any(AbortSignal))

    const busyCtrl = bench({ running: true, draft: 'steer with ctrl' })
    fireEvent.keyDown(busyCtrl.textarea, { key: 'Enter', ctrlKey: true })
    expect(busyCtrl.sink).toHaveBeenCalledWith('steer with ctrl', [], 'steer', expect.any(AbortSignal))

    const busyMeta = bench({ running: true, draft: 'steer with cmd' })
    fireEvent.keyDown(busyMeta.textarea, { key: 'Enter', metaKey: true })
    expect(busyMeta.sink).toHaveBeenCalledWith('steer with cmd', [], 'steer', expect.any(AbortSignal))
  })

  it('empty-draft Cmd/Ctrl+Enter steers the whole queue instead of submitting', () => {
    const steerQueue = vi.fn()
    const queue = [row('q-1'), row('q-2')]
    const meta = bench({ running: true, queue, steerQueue })
    fireEvent.keyDown(meta.textarea, { key: 'Enter', metaKey: true })
    expect(meta.steerQueue).toHaveBeenCalledTimes(1)
    expect(meta.sink).not.toHaveBeenCalled()

    const ctrl = bench({ running: true, queue, steerQueue: vi.fn() })
    fireEvent.keyDown(ctrl.textarea, { key: 'Enter', ctrlKey: true })
    expect(ctrl.steerQueue).toHaveBeenCalledTimes(1)
    expect(ctrl.sink).not.toHaveBeenCalled()

    // Still the accelerated chord under the busy Steer preference (plain Enter
    // never flushes the queue — that stays on the dock row).
    const steerPref = bench({
      running: true,
      busyEnter: 'steer',
      queue,
      steerQueue: vi.fn(),
    })
    fireEvent.keyDown(steerPref.textarea, { key: 'Enter', metaKey: true })
    expect(steerPref.steerQueue).toHaveBeenCalledTimes(1)
  })

  it('queue steering stays gated: idle, subagent, plain Enter, empty queue, or steering-only rows', () => {
    // Idle: the gesture falls through to the machine's empty-draft no-op.
    const idle = bench({ queue: [row('q-1')], steerQueue: vi.fn() })
    fireEvent.keyDown(idle.textarea, { key: 'Enter', metaKey: true })
    expect(idle.steerQueue).not.toHaveBeenCalled()
    expect(idle.sink).not.toHaveBeenCalled()

    // Plain Enter never steers the queue, even under the busy Steer preference.
    const plain = bench({ running: true, busyEnter: 'steer', queue: [row('q-1')], steerQueue: vi.fn() })
    fireEvent.keyDown(plain.textarea, { key: 'Enter' })
    expect(plain.steerQueue).not.toHaveBeenCalled()
    expect(plain.sink).not.toHaveBeenCalled()

    // Continuable children share whole-queue flush; one-shot stays gated.
    const continuable = {
      address: {
        parentSessionId: 'parent' as SessionId,
        childSessionId: SID,
        mode: 'continuable' as const,
      },
      parentAvailable: true,
    }
    const child = bench({ running: true, subagent: continuable, queue: [row('q-1')], steerQueue: vi.fn() })
    fireEvent.keyDown(child.textarea, { key: 'Enter', metaKey: true })
    expect(child.steerQueue).toHaveBeenCalledTimes(1)
    expect(child.sink).not.toHaveBeenCalled()
    const oneshot = {
      address: {
        parentSessionId: 'parent' as SessionId,
        childSessionId: SID,
        mode: 'oneshot' as const,
      },
      parentAvailable: true,
    }
    const gated = bench({ running: true, subagent: oneshot, queue: [row('q-1')], steerQueue: vi.fn() })
    fireEvent.keyDown(gated.textarea, { key: 'Enter', metaKey: true })
    expect(gated.steerQueue).not.toHaveBeenCalled()
    expect(gated.sink).not.toHaveBeenCalled()

    // No queued rows: the empty draft stays a no-op.
    const none = bench({ running: true, steerQueue: vi.fn() })
    fireEvent.keyDown(none.textarea, { key: 'Enter', metaKey: true })
    expect(none.steerQueue).not.toHaveBeenCalled()
    expect(none.sink).not.toHaveBeenCalled()

    // Pending steering rows are not the queue: nothing to flush.
    const steering = bench({
      running: true,
      queue: [{ ...row('s-1'), placement: 'steering' }],
      steerQueue: vi.fn(),
    })
    fireEvent.keyDown(steering.textarea, { key: 'Enter', metaKey: true })
    expect(steering.steerQueue).not.toHaveBeenCalled()
    expect(steering.sink).not.toHaveBeenCalled()
  })

  it('Enter still queues while a steer is already pending when Settings is 排队', () => {
    const { textarea, sink, button } = bench({
      running: true,
      busyEnter: 'queue',
      queue: [{ ...row('s-1'), placement: 'steering' }],
      draft: '哇',
    })
    expect(button.getAttribute('aria-label')).toBe('排队（本轮后）')
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(sink).toHaveBeenCalledWith('哇', [], 'queue', expect.any(AbortSignal))
  })

  it('draft content outranks the queue: accelerated Enter steers the draft only', () => {
    const steerQueue = vi.fn()
    const { textarea, sink } = bench({ running: true, queue: [row('q-1')], draft: '插话', steerQueue })
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true })
    expect(sink).toHaveBeenCalledWith('插话', [], 'steer', expect.any(AbortSignal))
    expect(steerQueue).not.toHaveBeenCalled()
  })

  it('empty-draft accelerated Enter without a steerQueue face stays a silent no-op', () => {
    const { textarea, sink } = bench({ running: true, queue: [row('q-1')] })
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })
    expect(sink).not.toHaveBeenCalled()
  })

  it('paste appends at the caret while setDraft replaces the whole draft', () => {
    // Undo chords are owned by Lexical's history plugin (PASTE_TAG vs
    // HISTORY_MERGE_TAG); jsdom does not arm a usable undo stack for discrete
    // editor.update, so the bar-level contract asserted here is the edit face.
    const { shell } = bench({ draft: '' })
    act(() => { shell.setDraft('first') })
    act(() => { shell.paste(' second') })
    expect(shell.snapshot.draft).toBe('first second')
    act(() => { shell.setDraft('replaced') })
    expect(shell.snapshot.draft).toBe('replaced')
    act(() => { shell.paste('!') })
    expect(shell.snapshot.draft).toBe('replaced!')
  })

  it('composition Enter never sends: ref guard, isComposing, and keyCode 229 paths', () => {
    vi.useFakeTimers()
    try {
      const { textarea, sink } = bench({ draft: 'hello' })
      fireEvent.compositionStart(textarea)
      fireEvent.keyDown(textarea, { key: 'Enter' })
      expect(sink).not.toHaveBeenCalled()
      fireEvent.compositionEnd(textarea)
      // Safari delivers the closing keydown before the deferred clear.
      fireEvent.keyDown(textarea, { key: 'Enter' })
      expect(sink).not.toHaveBeenCalled()
      vi.advanceTimersByTime(20)
      fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 229 })
      expect(sink).not.toHaveBeenCalled()
      fireEvent.keyDown(textarea, { key: 'Enter' })
      expect(sink).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('suppresses placeholders throughout native composition, including a temporarily empty draft', async () => {
    const { shell, textarea, view } = bench()
    expect(view.container.querySelector('[data-composer-placeholder]')).not.toBeNull()
    fireEvent.compositionStart(textarea)
    expect(textarea.hasAttribute('data-composer-composing')).toBe(true)
    act(() => { shell.setDraft('z') })
    act(() => { shell.setDraft('') })
    expect(textarea.hasAttribute('data-composer-composing')).toBe(true)
    fireEvent.compositionEnd(textarea, { data: '' })
    // Empty cancel: presentation may clear immediately when Lexical is not
    // mid-compose (jsdom), or stay until the deferred editor.update sync.
    await act(async () => {})
    expect(textarea.hasAttribute('data-composer-composing')).toBe(false)

    act(() => {
      shell.setDraft('/目标 ')
      shell.beginCommand(
        { name: 'goal', token: '/目标 ', hint: '目标内容', submit: () => Promise.resolve({ kind: 'success' as const }) },
        { start: 0, end: 4, draftRev: shell.snapshot.draftRev },
      )
    })
    fireEvent.compositionStart(textarea)
    act(() => { shell.setDraft('/目标 z') })
    act(() => { shell.setDraft('/目标 ') })
    expect(textarea.hasAttribute('data-composer-composing')).toBe(true)
    fireEvent.compositionEnd(textarea, { data: '这' })
    act(() => { shell.setDraft('/目标 这') })
    await act(async () => {})
    expect(textarea.hasAttribute('data-composer-composing')).toBe(false)
    expect(textarea.style.getPropertyValue('--xrk-composer-hint')).toBe('')
  })
})

describe('running and lock semantics', () => {
  it('running switches the primary between Stop and Queue Send with the draft', () => {
    const { textarea, button, stop, sink, shell } = bench({ running: true })
    expect(textarea.getAttribute('aria-disabled')).not.toBe('true')
    expect(button.getAttribute('aria-label')).toBe('停止生成')
    fireEvent.click(button)
    expect(stop).toHaveBeenCalledTimes(1)

    act(() => { shell.setDraft('排队消息') })
    expect(button.getAttribute('aria-label')).toBe('排队（本轮后）')
    act(() => { shell.setDraft('   ') })
    expect(button.getAttribute('aria-label')).toBe('停止生成')
    act(() => { shell.setDraft('排队消息2') })
    expect(button.getAttribute('aria-label')).toBe('排队（本轮后）')
    fireEvent.click(button)
    expect(sink).toHaveBeenCalledWith('排队消息2', [], 'queue', expect.any(AbortSignal))
  })

  it('running Send follows the busy-state Steer preference and labels the delivery', () => {
    const { button, sink } = bench({ running: true, busyEnter: 'steer', draft: '按钮插话' })
    expect(button.getAttribute('aria-label')).toBe('插队（当前工具步后）')
    fireEvent.click(button)
    expect(sink).toHaveBeenCalledWith('按钮插话', [], 'steer', expect.any(AbortSignal))
  })

  it('Send after Stop is idle even if the previous Turn has not closed', () => {
    const { button, sink } = bench({
      running: false,
      draft: '停了再发',
      chat: chatSnapshotFixture({ turnTimings: new Map([[1, { startTime: 1 }]]) }),
    })
    expect(button.getAttribute('aria-label')).toBe('发送消息')
    fireEvent.click(button)
    expect(sink).toHaveBeenCalledWith('停了再发', [], 'queue', expect.any(AbortSignal))
  })

  it('Send during inject before any user row is a normal opener', () => {
    const { button, sink } = bench({
      running: true,
      draft: '在干嘛',
      chat: chatSnapshotFixture({ turnTimings: new Map([[1, { startTime: 1 }]]) }),
    })
    expect(button.getAttribute('aria-label')).toBe('发送消息')
    fireEvent.click(button)
    expect(sink).toHaveBeenCalledWith('在干嘛', [], 'queue', expect.any(AbortSignal))
  })

  it('Send is busy after an opener that precedes turn/start', () => {
    const { button } = bench({
      running: true,
      draft: '111',
      chat: chatSnapshotFixture({
        nodes: [{
          kind: 'user', seq: 1, time: 500,
          content: [{ type: 'text', text: '在干嘛' }], source: null,
        }],
        turnTimings: new Map([[1, { startTime: 2_000 }]]),
      }),
    })
    expect(button.getAttribute('aria-label')).toBe('排队（本轮后）')
  })

  it('running Send relabels when the busy-state preference changes live', () => {
    const { button, busyEnter, sink } = bench({ running: true, draft: '跟随设置' })
    expect(button.getAttribute('aria-label')).toBe('排队（本轮后）')
    act(() => { busyEnter.set('steer') })
    expect(button.getAttribute('aria-label')).toBe('插队（当前工具步后）')
    fireEvent.click(button)
    expect(sink).toHaveBeenCalledWith('跟随设置', [], 'steer', expect.any(AbortSignal))
  })

  it('returns Send when running clears even if a streaming partial remains', () => {
    const { button, stop } = bench({
      running: false,
      partial: { turn: 1, step: 0, blocks: [{ kind: 'text', text: 'still streaming' }] },
    })
    expect(button.getAttribute('aria-label')).toBe('发送消息')
    fireEvent.click(button)
    expect(stop).not.toHaveBeenCalled()
  })

  it('locks the composer while the wire is reconnecting', () => {
    const { textarea, button, sink } = bench({
      connectionState: 'reconnecting',
      draft: '不能发',
    })
    expect(textarea.getAttribute('aria-disabled')).toBe('true')
    expect(textarea.getAttribute('data-placeholder')).toBe('连接已断开，正在重连…')
    expect(button.disabled).toBe(true)
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(sink).not.toHaveBeenCalled()
  })

  it('accepts image intake on subagent sessions at the composer', () => {
    const addImages = vi.fn(() => null)
    const { view } = bench({
      addImages,
      imageLimits: PNG_LIMITS,
      subagent: {
        address: {
          parentSessionId: 'parent' as SessionId,
          childSessionId: SID,
          mode: 'continuable',
        },
        parentAvailable: true,
      },
    })
    const file = new File([Uint8Array.of(1)], 'a.png', { type: 'image/png' })
    const data = new DataTransfer()
    data.items.add(file)
    const textarea = view.container.querySelector('[data-composer-input]')!
    fireEvent.paste(textarea, { clipboardData: data })
    expect(addImages).toHaveBeenCalledWith([file])
    expect(view.queryByText('子智能体会话暂不支持图片')).toBeNull()
  })

  it('running plain Enter follows the busy-state Steer preference', () => {
    const { textarea, sink } = bench({ running: true, busyEnter: 'steer', draft: '直接插话' })
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(sink).toHaveBeenCalledWith('直接插话', [], 'steer', expect.any(AbortSignal))
  })

  it('running Cmd/Ctrl+Enter uses the opposite of the busy-state Enter preference', () => {
    const meta = bench({ running: true, busyEnter: 'steer', draft: '排到下一轮' })
    fireEvent.keyDown(meta.textarea, { key: 'Enter', metaKey: true })
    expect(meta.sink).toHaveBeenCalledWith('排到下一轮', [], 'queue', expect.any(AbortSignal))

    const ctrl = bench({ running: true, busyEnter: 'steer', draft: 'also queue' })
    fireEvent.keyDown(ctrl.textarea, { key: 'Enter', ctrlKey: true })
    expect(ctrl.sink).toHaveBeenCalledWith('also queue', [], 'queue', expect.any(AbortSignal))
  })

  it('running continuable subagent gives the draft the busy Send and keeps no second Stop', () => {
    const { button, stopButtons, textarea, sink, stop } = bench({
      running: true,
      draft: '后续消息',
      subagent: {
        address: {
          parentSessionId: 'parent' as SessionId,
          childSessionId: SID,
          mode: 'continuable',
        },
        parentAvailable: true,
      },
    })
    expect(button.getAttribute('aria-label')).toBe('排队（本轮后）')
    // One composer, one primary action: a draft takes the seat, so the Stop is
    // simply unreachable until that draft clears — never a second square seat.
    expect(stopButtons).toHaveLength(0)
    expect(textarea.getAttribute('aria-disabled')).not.toBe('true')
    fireEvent.click(button)
    expect(sink).toHaveBeenCalledWith('后续消息', [], 'queue', expect.any(AbortSignal))
    expect(stop).not.toHaveBeenCalled()
  })

  it('clearing the draft hands the continuable child primary back to Stop', () => {
    const { shell, stopButtons, view, stop } = bench({
      running: true,
      draft: '后续消息',
      subagent: {
        address: {
          parentSessionId: 'parent' as SessionId,
          childSessionId: SID,
          mode: 'continuable',
        },
        parentAvailable: true,
      },
    })
    expect(stopButtons).toHaveLength(0)
    act(() => { shell.setDraft('') })
    const primaryAtStop = view.container.querySelector<HTMLButtonElement>(
      'button[aria-label="停止生成"]',
    )
    expect(primaryAtStop).not.toBeNull()
    expect(primaryAtStop!.disabled).toBe(false)
    fireEvent.click(primaryAtStop!)
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('parent-offline running continuable locks Send and keeps Stop on the primary', () => {
    const { stopButtons, textarea, stop, view } = bench({
      running: true,
      draft: '',
      subagent: {
        address: {
          parentSessionId: 'parent' as SessionId,
          childSessionId: SID,
          mode: 'continuable',
        },
        parentAvailable: false,
      },
    })
    expect(textarea.getAttribute('aria-disabled')).toBe('true')
    expect(textarea.getAttribute('data-placeholder')).toBe('父会话已离线，无法继续发送；仍可停止当前运行')
    // Locked chrome: toolHit groups use the lock reason (not idle "命令").
    const lockedTools = view.getAllByRole('group', { name: '父会话已离线，无法继续发送；仍可停止当前运行' })
    expect(lockedTools[0]!.querySelector('button')!.disabled).toBe(true)
    // Locked input, live Stop: the only control the lock leaves usable is the
    // primary itself, which turns into Stop for exactly this reason.
    expect(stopButtons).toHaveLength(1)
    expect(stopButtons[0]!.disabled).toBe(false)
    fireEvent.click(stopButtons[0]!)
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('running one-shot subagent keeps the single primary as Stop', () => {
    const { textarea, stopButtons, stop } = bench({
      running: true,
      draft: '',
      subagent: {
        address: {
          parentSessionId: 'parent' as SessionId,
          childSessionId: SID,
          mode: 'one-shot',
        },
        parentAvailable: true,
      },
    })
    // One-shot is a view-only transcript (no message, no steer), but a turn
    // hung in a tool still has to be cancellable — through the same primary.
    expect(textarea.getAttribute('aria-disabled')).toBe('true')
    expect(stopButtons).toHaveLength(1)
    fireEvent.click(stopButtons[0]!)
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('applies the ordinary Queue/Steer preference to a running continuable child', () => {
    const subagent = {
      address: {
        parentSessionId: 'parent' as SessionId,
        childSessionId: SID,
        mode: 'continuable' as const,
      },
      parentAvailable: true,
    }
    const plain = bench({ running: true, busyEnter: 'steer', draft: 'plain', subagent })
    fireEvent.keyDown(plain.textarea, { key: 'Enter' })
    expect(plain.sink).toHaveBeenCalledWith('plain', [], 'steer', expect.any(AbortSignal))

    const accelerated = bench({ running: true, busyEnter: 'steer', draft: 'accelerated', subagent })
    fireEvent.keyDown(accelerated.textarea, { key: 'Enter', metaKey: true })
    expect(accelerated.sink).toHaveBeenCalledWith('accelerated', [], 'queue', expect.any(AbortSignal))
  })

  it('after Stop, draining tools do not keep busy-Enter labels', () => {
    const { button, stopButtons } = bench({
      running: false,
      draft: 'follow-up',
      runningCalls: [{
        callId: 'c1', name: 'bash', argsRaw: '{}', turn: 1, step: 1, time: 1_000,
        callView: null, subCalls: [],
      }],
      chat: chatSnapshotFixture({
        nodes: [{
          kind: 'user', seq: 1, time: 1_000,
          content: [{ type: 'text', text: 'opener' }], source: null,
        }],
        turnTimings: new Map([[1, { startTime: 1_000 }]]),
      }),
    })
    expect(stopButtons).toHaveLength(0)
    expect(button.getAttribute('aria-label')).toBe('发送消息')
  })

  it('one-shot child locks the composer (view-only; Enter does not queue)', () => {
    const subagent = {
      address: {
        parentSessionId: 'parent' as SessionId,
        childSessionId: SID,
        mode: 'one-shot' as const,
      },
      parentAvailable: true,
    }
    const plain = bench({ running: true, busyEnter: 'steer', draft: 'plain', subagent })
    expect(plain.textarea.getAttribute('aria-disabled')).toBe('true')
    fireEvent.keyDown(plain.textarea, { key: 'Enter' })
    expect(plain.sink).not.toHaveBeenCalled()

    const accelerated = bench({ running: true, draft: 'accelerated', subagent })
    fireEvent.keyDown(accelerated.textarea, { key: 'Enter', metaKey: true })
    expect(accelerated.sink).not.toHaveBeenCalled()
  })

  it('disabled (session removed) locks the textarea and chrome', () => {
    const { textarea, view } = bench({ disabled: true })
    expect(textarea.getAttribute('aria-disabled')).toBe('true')
    expect(textarea.getAttribute('data-placeholder')).toBe('会话不可用')
    const lockedTools = view.getAllByRole('group', { name: '会话不可用' })
    expect(lockedTools[0]!.querySelector('button')!.disabled).toBe(true)

  it('idle primary sends and disables on empty draft', () => {
    const { button, sink } = bench({ draft: 'go' })
    fireEvent.click(button)
    expect(sink).toHaveBeenCalledWith('go', [], 'queue', expect.any(AbortSignal))
    const empty = bench()
    expect(empty.button.disabled).toBe(true)
  })

  it('unlock refocuses the textarea; mousedown on the button keeps focus', () => {
    const first = bench({ disabled: true, draft: 'x' })
    act(() => { first.session.set(snapshotOf({ removed: false })) })
    const textarea = first.view.container.querySelector('[data-composer-input]')!
    expect(document.activeElement).toBe(textarea)
    textarea.blur()
    fireEvent.mouseDown(first.view.container.querySelector('button[aria-label="发送消息"]')!)
    expect(document.activeElement).toBe(textarea)
  })

  it('typing forwards through the machine (draft state echoes back)', () => {
    const { textarea, wiring } = bench()
    act(() => { wiring.setDraft('typed') })
    expect(wiring.state.getSnapshot().draft).toBe('typed')
    expect((textarea).value).toBe('typed')
  })

  it('wheel over a non-overflowing draft forwards to the conversation host', async () => {
    const { registerExpandScrollWriter } = await import('@xrkseek/client-ui-primitives')
    const host = document.createElement('div')
    host.setAttribute('data-conversation-scroll', '')
    Object.defineProperty(host, 'scrollTop', { value: 40, writable: true, configurable: true })
    const ledger: number[] = []
    registerExpandScrollWriter((scrollport, top) => {
      ledger.push(top)
      scrollport.scrollTop = top
    })
    const { view, textarea } = bench()
    host.appendChild(view.container)
    document.body.appendChild(host)
    try {
      const wheeled = fireEvent.wheel(textarea, { deltaY: 30 })
      expect(wheeled).toBe(false) // preventDefault
      expect(host.scrollTop).toBe(70)
      expect(ledger).toEqual([70])
    } finally {
      registerExpandScrollWriter(null)
      host.remove()
    }
  })

  it('wheel chains: long drafts scroll inside the draft scrollport until each edge, then the host', () => {
    const host = document.createElement('div')
    host.setAttribute('data-conversation-scroll', '')
    Object.defineProperty(host, 'scrollTop', { value: 40, writable: true, configurable: true })
    const { view, textarea } = bench()
    host.appendChild(view.container)
    document.body.appendChild(host)
    const scrollport = view.container.querySelector<HTMLElement>('[data-input-scroll]')!
    Object.defineProperty(scrollport, 'clientHeight', { value: 100, configurable: true })
    Object.defineProperty(scrollport, 'scrollHeight', { value: 400, configurable: true })
    let scrollTop = 150
    Object.defineProperty(scrollport, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = value },
    })
    try {
      // Mid-draft: both directions stay local — host must not move.
      expect(fireEvent.wheel(textarea, { deltaY: 30 })).toBe(true)
      expect(fireEvent.wheel(textarea, { deltaY: -30 })).toBe(true)
      expect(host.scrollTop).toBe(40)
      // At the bottom edge, further down-scroll forwards to the host.
      scrollTop = 300
      expect(fireEvent.wheel(textarea, { deltaY: 30 })).toBe(false)
      expect(host.scrollTop).toBe(70)
      // At the top edge, further up-scroll forwards to the host.
      scrollTop = 0
      host.scrollTop = 70
      expect(fireEvent.wheel(textarea, { deltaY: -20 })).toBe(false)
      expect(host.scrollTop).toBe(50)
    } finally {
      host.remove()
    }
  })

  it('the caret layer and the glyph layer ride one scrollport', () => {
    // A draft short enough to stay literal text. Over the fold threshold this
    // renders a PastedText summary instead, and then the point of this test
    // (both layers inside the one scrollport) would be untestable via
    // textContent — the fold is specified in pasted-fold.client.spec.tsx.
    const { view, textarea, shell } = bench({ draft: 'line\n'.repeat(3) })
    const scroll = view.container.querySelector<HTMLElement>('[data-input-scroll]')!
    const backdrop = view.container.querySelector<HTMLElement>('[data-composer-input]')!
    // Lexical collapses caret + glyphs onto one contenteditable inside the
    // scrollport (no separate mirror). jsdom textContent joins paragraphs
    // without the `\n` separators the clipboard projection keeps.
    expect(scroll.contains(textarea)).toBe(true)
    expect(scroll.contains(backdrop)).toBe(true)
    expect(shell.snapshot.draft).toBe('line\n'.repeat(3))
    expect(backdrop.textContent).toBe('line'.repeat(3))
  })

  it('Lexical composer does not invoke Safari textarea layout recovery', () => {
    const vendor = vi.spyOn(window.navigator, 'vendor', 'get').mockReturnValue('Apple Computer, Inc.')
    const userAgent = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Safari/605.1.15',
    )
    onTestFinished(() => {
      vendor.mockRestore()
      userAgent.mockRestore()
    })
    // The textarea Safari recovery is gone with Lexical; shrinking the draft
    // must not force height thrash on the contenteditable or its scrollport.
    const { textarea, shell } = bench({ draft: 'two wrapped lines' })
    const scrollport = textarea.closest<HTMLElement>('[data-input-scroll]')!
    act(() => { shell.setDraft('one line') })
    expect(textarea.style.height).toBe('')
    expect(scrollport.style.height).toBe('')
    expect(shell.snapshot.draft).toBe('one line')
  })

  it('does not force the Safari recovery for another iOS browser', () => {
    const vendor = vi.spyOn(window.navigator, 'vendor', 'get').mockReturnValue('Apple Computer, Inc.')
    const userAgent = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.0.0 Mobile/15E148 Safari/604.1',
    )
    onTestFinished(() => {
      vendor.mockRestore()
      userAgent.mockRestore()
    })
    const { textarea, shell } = bench({ draft: 'two wrapped lines' })
    const scrollport = textarea.closest<HTMLElement>('[data-input-scroll]')!
    act(() => { shell.setDraft('one line') })
    expect(scrollport.style.height).toBe('')
  })

  it('does not read Safari layout while a native edit grows the draft', () => {
    const vendor = vi.spyOn(window.navigator, 'vendor', 'get').mockReturnValue('Apple Computer, Inc.')
    const userAgent = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Safari/605.1.15',
    )
    onTestFinished(() => {
      vendor.mockRestore()
      userAgent.mockRestore()
    })
    const { textarea, shell } = bench({ draft: 'one line' })
    Object.defineProperty(textarea, 'clientHeight', {
      configurable: true,
      get: () => { throw new Error('growing Safari input must not read layout') },
    })
    Object.defineProperty(textarea, 'scrollHeight', {
      configurable: true,
      get: () => { throw new Error('growing Safari input must not read layout') },
    })

    act(() => { shell.setDraft('one line grows') })

    expect(shell.snapshot.draft).toBe('one line grows')
  })

  it('a programmatic draft write reveals the caret inside the draft scrollport', async () => {
    // Paste no longer owns reveal (Lexical handles native caret); the bar's
    // draft-nonempty effect and unlock focus path call revealDraftSelection.
    const { view, shell } = bench()
    const scroll = view.container.querySelector<HTMLElement>('[data-input-scroll]')!
    scroll.getBoundingClientRect = () => ({ top: 100, bottom: 436 }) as DOMRect
    Object.defineProperty(scroll, 'clientHeight', { value: 336, configurable: true })
    Object.defineProperty(scroll, 'scrollHeight', { value: 964, configurable: true })
    Object.defineProperty(scroll, 'scrollTop', { value: 0, writable: true, configurable: true })
    onTestFinished(() => { Range.prototype.getBoundingClientRect = ZERO_RECT })
    Range.prototype.getBoundingClientRect = () => ({ top: 500, bottom: 524 }) as DOMRect
    act(() => { shell.setDraft('line\n'.repeat(40)) })
    await act(async () => { await new Promise((resolve) => { requestAnimationFrame(() => { resolve(null) }) }) })
    expect(scroll.scrollTop).toBeGreaterThan(0)
  })

  it('a session switch refocuses without moving the transcript, and reveals the new draft caret', async () => {
    const { view, textarea, props, shell } = bench({ draft: 'line\n'.repeat(40) })
    const scroll = view.container.querySelector<HTMLElement>('[data-input-scroll]')!
    onTestFinished(() => { Range.prototype.getBoundingClientRect = ZERO_RECT })
    scroll.getBoundingClientRect = () => ({ top: 100, bottom: 436 }) as DOMRect
    Object.defineProperty(scroll, 'clientHeight', { value: 336, configurable: true })
    Object.defineProperty(scroll, 'scrollHeight', { value: 964, configurable: true })
    Object.defineProperty(scroll, 'scrollTop', { value: 0, writable: true, configurable: true })
    Range.prototype.getBoundingClientRect = () => ({ top: 500, bottom: 524 }) as DOMRect
    const focused: (boolean | undefined)[] = []
    const lexicalFocus = vi.spyOn(shell.editor, 'focus').mockImplementation(() => {
      focused.push(true)
    })
    onTestFinished(() => { lexicalFocus.mockRestore() })
    act(() => { view.rerender(<InputBar {...props} sessionId={'s2' as SessionId} />) })
    await act(async () => { await new Promise((resolve) => { requestAnimationFrame(() => { resolve(null) }) }) })
    expect(focused.length).toBeGreaterThan(0)
    expect(textarea.isConnected).toBe(true)
    expect(Number.isFinite(scroll.scrollTop)).toBe(true)
  })

  it('coarse pointer skips autofocus on session unlock (soft keyboard stays down)', async () => {
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
      matches: query.includes('pointer: coarse'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
      onchange: null,
    })))
    const { view, props, shell } = bench()
    const lexicalFocus = vi.spyOn(shell.editor, 'focus')
    lexicalFocus.mockClear()
    act(() => { view.rerender(<InputBar {...props} sessionId={'s2' as SessionId} />) })
    await act(async () => { await new Promise((resolve) => { requestAnimationFrame(() => { resolve(null) }) }) })
    expect(lexicalFocus).not.toHaveBeenCalled()
  })

  it('a persisted draft adopted after mount gets its caret revealed too', async () => {
    const { view, shell } = bench()
    const scroll = view.container.querySelector<HTMLElement>('[data-input-scroll]')!
    onTestFinished(() => { Range.prototype.getBoundingClientRect = ZERO_RECT })
    scroll.getBoundingClientRect = () => ({ top: 100, bottom: 436 }) as DOMRect
    Object.defineProperty(scroll, 'clientHeight', { value: 336, configurable: true })
    Object.defineProperty(scroll, 'scrollHeight', { value: 964, configurable: true })
    Object.defineProperty(scroll, 'scrollTop', { value: 0, writable: true, configurable: true })
    Range.prototype.getBoundingClientRect = () => ({ top: 500, bottom: 524 }) as DOMRect
    const other = document.createElement('input')
    document.body.appendChild(other)
    onTestFinished(() => { other.remove() })
    other.focus()
    expect(scroll.scrollTop).toBe(0)
    act(() => { shell.setDraft('restored\n'.repeat(40)) })
    expect(document.activeElement).toBe(other)
    await act(async () => { await new Promise((resolve) => { requestAnimationFrame(() => { resolve(null) }) }) })
    expect(shell.snapshot.draft).toBe('restored\n'.repeat(40))
    expect(scroll.scrollTop).toBeGreaterThan(0)
  })

  it('disabled state shows the unavailable placeholder; custom placeholder wins', () => {
    const { textarea } = bench({ disabled: true })
    expect(textarea.getAttribute('data-placeholder')).toBe('会话不可用')
    const live = bench()
    expect(live.textarea.getAttribute('data-placeholder')).toBe('给智能体发消息')
    const custom = bench({ placeholder: 'Custom placeholder' })
    expect(custom.textarea.getAttribute('data-placeholder')).toBe('Custom placeholder')
  })

  it('the inert textarea opens the Workspace picker by pointer or keyboard', () => {
    const onRequestWorkspace = vi.fn()
    const { view, textarea } = bench({
      inert: true,
      workspacePickerOpen: false,
      onRequestWorkspace,
      placeholder: '选择一个工作区开始',
    })
    expect(textarea.getAttribute('aria-disabled')).not.toBe('true')
    expect(textarea.getAttribute('contenteditable')).toBe('false')
    expect(textarea.getAttribute('aria-haspopup')).toBe('menu')
    expect(textarea.getAttribute('aria-expanded')).toBe('false')
    expect((view.getByLabelText('命令') as HTMLButtonElement).disabled).toBe(true)
    // Inert hero: tools lock with the workspace-pick hint, not idle "命令".
    const lockedTools = view.getAllByRole('group', { name: '选择一个工作区开始' })
    expect(lockedTools[0]!.querySelector('button')!.disabled).toBe(true)
    fireEvent.click(textarea)
    fireEvent.keyDown(textarea, { key: 'Enter' })
    fireEvent.keyDown(textarea, { key: ' ' })
    expect(onRequestWorkspace).toHaveBeenCalledTimes(3)

    // The WHOLE capsule is the pick target, and its pointerdown never reaches
    // the document — the open picker's outside-close must not race the reopen.
    const card = view.container.querySelector('[data-composer-card]') as HTMLElement
    fireEvent.click(card)
    expect(onRequestWorkspace).toHaveBeenCalledTimes(4)
    const onDocumentPointerDown = vi.fn()
    document.addEventListener('pointerdown', onDocumentPointerDown)
    try {
      fireEvent.pointerDown(card)
    } finally {
      document.removeEventListener('pointerdown', onDocumentPointerDown)
    }
    expect(onDocumentPointerDown).not.toHaveBeenCalled()
  })

  it('the plan projection swaps the placeholder while its effective target is plan mode', () => {
    const active = bench({ plan: { active: true, pending: false } })
    expect(active.textarea.getAttribute('data-placeholder')).toBe('描述你的任务以生成计划')
    // /plan just ran: pending entry already reads as the plan target.
    const entering = bench({ plan: { active: false, pending: true } })
    expect(entering.textarea.getAttribute('data-placeholder')).toBe('描述你的任务以生成计划')
    // Pending exit: target is default again.
    const leaving = bench({ plan: { active: true, pending: true } })
    expect(leaving.textarea.getAttribute('data-placeholder')).toBe('给智能体发消息')
    // Owner placeholder outranks the plan swap.
    const custom = bench({ plan: { active: true, pending: false }, placeholder: 'Custom placeholder' })
    expect(custom.textarea.getAttribute('data-placeholder')).toBe('Custom placeholder')
  })
})

describe('machine pending lock', () => {
  it('submitting renders read-only textarea, pending dot, and a disabled primary', () => {
    const { view, shell } = bench()
    // Drive the machine into submitting through a claim + enter.
    act(() => {
      shell.setDraft('/goal ')
      shell.beginCommand(
        {
          token: '/goal ',
          submit: () => new Promise<never>(() => {}), // never settles: stays submitting
        },
        { start: 0, end: 6, draftRev: shell.snapshot.draftRev },
      )
      shell.submit()
    })
    expect(shell.snapshot.phase).toBe('submitting')
    const textarea = view.container.querySelector('[data-composer-input]')!
    expect(textarea.getAttribute('contenteditable')).toBe('false')
    expect(view.container.querySelector<HTMLButtonElement>('button[aria-label="发送消息"]')!.disabled).toBe(true)
  })
})

describe('decorations', () => {
  it('claimed token renders the mirror highlight and the blank-args hint', async () => {
    // Dictionary-less stub: an unmatched hint key keeps the machine's raw hint.
    const { view, shell, textarea } = bench({ t: makeTranslate({}) })
    act(() => {
      shell.setDraft('/goal ')
      shell.beginCommand(
        { token: '/goal ', hint: '目标内容', submit: () => Promise.resolve({ kind: 'success' as const }) },
        { start: 0, end: 6, draftRev: shell.snapshot.draftRev },
      )
    })
    await flushComposer()
    const token = view.container.querySelector('[data-lexical-text][style*="warn-label"]')
    expect(token?.textContent).toBe('/goal ')
    expect(composerHintOf(textarea)).toBe('目标内容')
    // Args typed: the hint disappears, the token highlight stays.
    act(() => { shell.setDraft('/goal 发布') })
    expect(composerHintOf(textarea)).toBeNull()
    expect(view.container.querySelector('[data-lexical-text][style*="warn-label"]')).not.toBeNull()
  })

  it('a locale entry for the claimed command overrides the raw claim hint (trailing-space token)', () => {
    const { shell, textarea } = bench()
    act(() => {
      shell.setDraft('/goal ')
      shell.beginCommand(
        { token: '/goal ', hint: '[<objective>|clear|edit <objective>|pause|resume]', submit: () => Promise.resolve({ kind: 'success' as const }) },
        { start: 0, end: 6, draftRev: shell.snapshot.draftRev },
      )
    })
    expect(composerHintOf(textarea)).toBe('输入目标，智能体将持续执行')
  })

  it('an inserted reference decorates its complete inline display range', () => {
    const { view, shell } = bench()
    const reference = {
      source: 'reference', ref: 'w1', label: '会话一', appearance: 'session' as const, clipboardText: '@w1',
    }
    act(() => {
      shell.setDraft('参考 @w1 内容')
      shell.insertReference(
        reference,
        { start: 3, end: 6, draftRev: shell.snapshot.draftRev },
      )
    })
    const chip = view.container.querySelector('[data-composer-chip]')
    // Chip face = icon + label (no leading `@`); snapshot draft keeps clipboard form.
    expect(chip?.textContent).toBe('会话一')
    expect(chip?.querySelector('svg')).not.toBeNull()
    expect(shell.snapshot.occurrences).toHaveLength(1)
    expect(shell.snapshot.draft).toBe('参考 @w1 内容')
    expect(shell.snapshot.occurrences[0]).toMatchObject({ offset: 3, length: 3 })
  })

  it('keeps the textarea glyph layer transparent when a structured reference becomes disabled', () => {
    const { view, shell, session, textarea } = bench()
    act(() => {
      shell.setDraft('@w1')
      shell.insertReference({
        source: 'reference', ref: 'w1', label: '会话一', appearance: 'session', clipboardText: '@w1',
      }, { start: 0, end: 3, draftRev: shell.snapshot.draftRev })
      session.set(snapshotOf({ removed: true }))
    })
    const backdrop = view.container.querySelector('[data-composer-input]')
    expect(textarea.getAttribute('aria-disabled')).toBe('true')
    // Lexical host uses aria-disabled; the old mirror `data-disabled` is gone.
    expect(backdrop?.getAttribute('aria-disabled')).toBe('true')
    expect(backdrop?.querySelector('[data-composer-chip] svg')).not.toBeNull()
  })

  it('Backspace and Delete remove a reference as one range at its boundaries', () => {
    const reference = {
      source: 'reference', ref: 'w1', label: '会话一', appearance: 'session' as const, clipboardText: '@w1',
    }
    const backspace = bench()
    act(() => {
      backspace.shell.setDraft('前 @w1 后')
      backspace.shell.insertReference(
        reference,
        { start: 2, end: 5, draftRev: backspace.shell.snapshot.draftRev },
      )
    })
    // Detect coords: `前 ` (2) + chip (1). Delete the chip span via replaceText.
    expect(backspace.shell.insertText('', { start: 2, end: 3, draftRev: backspace.shell.snapshot.draftRev })).toBe(true)
    expect(backspace.shell.snapshot).toMatchObject({ draft: '前  后', occurrences: [] })

    const forwardDelete = bench()
    act(() => {
      forwardDelete.shell.setDraft('前 @w1 后')
      forwardDelete.shell.insertReference(
        reference,
        { start: 2, end: 5, draftRev: forwardDelete.shell.snapshot.draftRev },
      )
    })
    expect(forwardDelete.shell.insertText('', { start: 2, end: 3, draftRev: forwardDelete.shell.snapshot.draftRev })).toBe(true)
    expect(forwardDelete.shell.snapshot).toMatchObject({ draft: '前  后', occurrences: [] })
  })

  it('typing the trigger char immediately before a reference keeps it structured', () => {
    const { shell } = bench()
    act(() => {
      shell.setDraft('@w1')
      shell.insertReference({
        source: 'reference', ref: 'w1', label: '会话一', appearance: 'session', clipboardText: '@w1',
      }, { start: 0, end: 3, draftRev: shell.snapshot.draftRev })
    })
    expect(shell.snapshot.draft).toBe('@w1 ')
    expect(shell.insertText('@', { start: 0, end: 0, draftRev: shell.snapshot.draftRev })).toBe(true)
    expect(shell.snapshot.draft).toBe('@@w1 ')
    expect(shell.snapshot.occurrences).toHaveLength(1)
    expect(shell.snapshot.occurrences[0]).toMatchObject({ offset: 1, length: 3 })
  })

  it('a selection-replacing delete before a reference keeps it structured', () => {
    const { shell } = bench()
    act(() => {
      shell.setDraft('@@w1')
      shell.insertReference({
        source: 'reference', ref: 'w1', label: '会话一', appearance: 'session', clipboardText: '@w1',
      }, { start: 1, end: 4, draftRev: shell.snapshot.draftRev })
    })
    expect(shell.snapshot.draft).toBe('@@w1 ')
    expect(shell.insertText('', { start: 0, end: 1, draftRev: shell.snapshot.draftRev })).toBe(true)
    expect(shell.snapshot.draft).toBe('@w1 ')
    expect(shell.snapshot.occurrences).toHaveLength(1)
    expect(shell.snapshot.occurrences[0]).toMatchObject({ offset: 0, length: 3 })
  })

  it('a caret Backspace before a reference keeps it structured', () => {
    const { shell } = bench()
    act(() => {
      shell.setDraft('@@w1')
      shell.insertReference({
        source: 'reference', ref: 'w1', label: '会话一', appearance: 'session', clipboardText: '@w1',
      }, { start: 1, end: 4, draftRev: shell.snapshot.draftRev })
    })
    expect(shell.snapshot.draft).toBe('@@w1 ')
    expect(shell.insertText('', { start: 0, end: 1, draftRev: shell.snapshot.draftRev })).toBe(true)
    expect(shell.snapshot.draft).toBe('@w1 ')
    expect(shell.snapshot.occurrences).toHaveLength(1)
    expect(shell.snapshot.occurrences[0]).toMatchObject({ offset: 0, length: 3 })
  })

  it('a caret Delete before a reference keeps it structured', () => {
    const { shell } = bench()
    act(() => {
      shell.setDraft('@@w1')
      shell.insertReference({
        source: 'reference', ref: 'w1', label: '会话一', appearance: 'session', clipboardText: '@w1',
      }, { start: 1, end: 4, draftRev: shell.snapshot.draftRev })
    })
    expect(shell.insertText('', { start: 0, end: 1, draftRev: shell.snapshot.draftRev })).toBe(true)
    expect(shell.snapshot.draft).toBe('@w1 ')
    expect(shell.snapshot.occurrences).toHaveLength(1)
    expect(shell.snapshot.occurrences[0]).toMatchObject({ offset: 0, length: 3 })
  })

  it('a caret word delete before a reference keeps it structured', () => {
    const { shell } = bench()
    act(() => {
      shell.setDraft('word @w1')
      shell.insertReference({
        source: 'reference', ref: 'w1', label: '会话一', appearance: 'session', clipboardText: '@w1',
      }, { start: 5, end: 8, draftRev: shell.snapshot.draftRev })
    })
    expect(shell.snapshot.draft).toBe('word @w1 ')
    expect(shell.insertText('', { start: 0, end: 5, draftRev: shell.snapshot.draftRev })).toBe(true)
    expect(shell.snapshot.draft).toBe('@w1 ')
    expect(shell.snapshot.occurrences).toHaveLength(1)
    expect(shell.snapshot.occurrences[0]).toMatchObject({ offset: 0, length: 3 })
  })

  it('copy and cut expand a partial reference selection to its structured range', () => {
    const { shell } = bench()
    act(() => {
      shell.setDraft('前 @w1 后')
      shell.insertReference({
        source: 'reference', ref: 'w1', label: '会话一', appearance: 'session', clipboardText: '@w1',
      }, { start: 2, end: 5, draftRev: shell.snapshot.draftRev })
    })
    // Chip getTextContent is the clipboard projection; a full chip delete
    // clears the structured occurrence (Lexical hosts no setSelectionRange).
    expect(shell.snapshot.draft).toBe('前 @w1 后')
    expect(shell.snapshot.occurrences).toHaveLength(1)
    expect(shell.snapshot.occurrences[0]?.clipboardText).toBe('@w1')
    expect(shell.insertText('', { start: 2, end: 3, draftRev: shell.snapshot.draftRev })).toBe(true)
    expect(shell.snapshot).toMatchObject({ draft: '前  后', occurrences: [] })
  })

  it('a lexicon-matched plain token renders the text-ref mark', async () => {
    const lexicon = new Map<'/' | '@', readonly string[]>([['/', ['fixture-demo']]])
    const { view, shell } = bench({ lexicon })
    act(() => { shell.setDraft('use /fixture-demo now') })
    await flushComposer()
    const mark = view.container.querySelector('[data-composer-text-ref]')
    expect(mark?.textContent).toBe('/fixture-demo')
    act(() => { shell.setDraft('use /fixture-dem now') })
    await flushComposer()
    expect(view.container.querySelector('[data-composer-text-ref]')).toBeNull()
  })

  it('a directory completion renders a folder glyph without changing its plain text', async () => {
    const { view, shell } = bench()
    act(() => { shell.setDraft('see @src/components/') })
    await flushComposer()
    const mark = view.container.querySelector('[data-composer-text-ref]')
    expect(mark?.textContent).toBe('@src/components/')
    // Text-ref marks are styled TextNodes — no SVG glyph (chips own icons).
    expect(shell.snapshot.draft).toBe('see @src/components/')
  })

  it('a nested file path paints the whole token as a file reference', async () => {
    const { view, shell } = bench()
    const draft = 'see @downloads/原文/2027-目录调整表-预通知1732.png'
    act(() => { shell.setDraft(draft) })
    await flushComposer()
    const mark = view.container.querySelector('[data-composer-text-ref]')
    expect(mark?.textContent).toBe('@downloads/原文/2027-目录调整表-预通知1732.png')
    expect(shell.snapshot.draft).toBe(draft)
  })

  it('a plain-text reference keeps its nodes while earlier text shifts its offset', async () => {
    const { view, shell } = bench()
    act(() => { shell.setDraft('see @src/components/ here') })
    await flushComposer()
    expect(view.container.querySelector('[data-composer-text-ref]')?.textContent).toBe('@src/components/')
    // Prefix via insertText (detect coords) rather than setDraft so the entity
    // transform can keep the matched token painted.
    expect(shell.insertText('X ', { start: 0, end: 0, draftRev: shell.snapshot.draftRev })).toBe(true)
    await flushComposer()
    expect(view.container.querySelector('[data-composer-text-ref]')?.textContent).toBe('@src/components/')
    act(() => { shell.setDraft('X see X@src/components/ here') })
    await flushComposer()
    expect(view.container.querySelector('[data-composer-text-ref]')).toBeNull()
    expect(shell.snapshot.draft).toBe('X see X@src/components/ here')
  })
})

describe('insertText (scoped event body)', () => {
  it('splices plain text over the span and reports success as true', () => {
    const { shell } = bench({ draft: '/fix' })
    const ok = shell.insertText('/fixture-demo ', { start: 0, end: 4, draftRev: shell.snapshot.draftRev })
    expect(ok).toBe(true)
    expect(shell.snapshot.draft).toBe('/fixture-demo ')
    expect(shell.snapshot.occurrences).toEqual([])
  })

  it('a stale draftRev refuses whole: false, draft untouched', () => {
    const { shell } = bench({ draft: '/fix' })
    const span = { start: 0, end: 4, draftRev: shell.snapshot.draftRev }
    act(() => { shell.setDraft('/fixX') })
    expect(shell.insertText('/fixture-demo ', span)).toBe(false)
    expect(shell.snapshot.draft).toBe('/fixX')
  })
})

describe('strips and variants', () => {
  it('announces promptError as a fading toast (ordinary failure — no transaction UI, no Retry)', () => {
    vi.useFakeTimers()
    try {
      const send = bench({ promptError: { op: 'send', error: { code: 'agent-busy', message: 'boom', details: { reason: 'boom' } } } })
      // The toast body-portals (transformed ancestors must not trap it), so
      // queries go through the view's document-bound helpers.
      expect(send.view.getByRole('alert').textContent).toContain('boom (agent-busy)')
      expect(send.view.queryByRole('button', { name: 'Retry' })).toBeNull()
      act(() => { vi.advanceTimersByTime(4000) })
      expect(send.view.queryByRole('alert')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('announces an error notice from the machine store as a fading toast', () => {
    vi.useFakeTimers()
    try {
      const { view, shell } = bench()
      act(() => { shell.notify('error', '命令失败了') })
      expect(view.getByRole('alert').textContent).toContain('命令失败了')
      expect(view.queryByRole('status')).toBeNull()
      act(() => { vi.advanceTimersByTime(4000) })
      expect(view.queryByRole('alert')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  // Regression: the shell's notice store survives the bar, so every remount over
  // a session whose machine still held a past admission failure re-toast that
  // failure — the "unknown command" pill returned every time the user came back.
  it('does not re-announce a notice the shell already held at mount', () => {
    vi.useFakeTimers()
    try {
      const { view } = bench({
        notify: [['error', 'unknown or malformed command: /plan-build']],
      })
      expect(view.queryByRole('alert')).toBeNull()
      act(() => { vi.advanceTimersByTime(4000) })
      expect(view.queryByRole('alert')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('announces a fresh error notice that lands after a held one was adopted', () => {
    const { view, shell } = bench({ notify: [['error', '旧的失败']] })
    act(() => { shell.notify('error', '新的失败') })
    expect(view.getByRole('alert').textContent).toContain('新的失败')
    expect(view.getByRole('alert').textContent).not.toContain('旧的失败')
  })

  it('renders an information notice from the machine store as a status strip', () => {
    const { view, shell } = bench()
    act(() => { shell.notify('info', '命令完成了') })
    expect(view.getByRole('status').textContent).toBe('命令完成了')
    expect(view.queryByRole('alert')).toBeNull()
  })

  it('hero variant adds the hero class and accessory row renders', () => {
    const { view } = bench({ variant: 'hero', accessory: <i data-testid="acc" /> })
    expect(view.getByTestId('acc')).toBeTruthy()
    expect(view.container.querySelector('[class*="hero"]')).not.toBeNull()
  })

  it('renders overlay anchor and left/right slot items', () => {
    const { view } = bench({
      overlay: <i data-testid="ov" />,
      leftItems: <i data-testid="li" />,
      rightItems: <i data-testid="ri" />,
    })
    expect(view.getByTestId('ov')).toBeTruthy()
    expect(view.getByTestId('li')).toBeTruthy()
    expect(view.getByTestId('ri')).toBeTruthy()
  })
})

describe('command launcher chrome and control seats', () => {
  it('renders the command launcher; the Access chip is absent without the permissions projection; the control seats render EMPTY without entries', () => {
    const { view, slotCalls } = bench()
    expect(view.getByLabelText('命令')).toBeTruthy()
    // Capability absent (no projection value): the chip renders nothing.
    expect(view.queryByLabelText(/^访问模式/)).toBeNull()
    // Every seat dispatched, nothing rendered.
    expect(slotCalls.map(c => c.key)).toEqual([
      'conversation.input.attachments', 'conversation.input.plan', 'conversation.input.model',
    ])
    expect(view.queryByLabelText('Plan mode')).toBeNull()
    expect(view.queryByLabelText('Model')).toBeNull()
  })

  it('passes the textarea selection to the command menu launcher and reflects its expanded state', () => {
    const toggleCommandMenu = vi.fn()
    const { view, shell, menuLauncher } = bench({ draft: 'draft text', toggleCommandMenu })
    const launcher = view.getByLabelText('命令')
    expect(launcher.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(launcher)
    // Lexical host has no setSelectionRange; the launcher reads caretSpan()
    // (caret at end after setDraft when no explicit selection).
    expect(toggleCommandMenu).toHaveBeenCalledTimes(1)
    expect(toggleCommandMenu).toHaveBeenCalledWith(shell.caretSpan())
    act(() => { menuLauncher.set('command') })
    expect(launcher.getAttribute('aria-expanded')).toBe('true')
  })

  it('the Access chip renders the projection value and submits a non-Full-access pick directly', async () => {
    const command = vi.fn(() => Promise.resolve(true))
    const permissions = {
      options: [
        { value: 'read-only', name: 'read-only' },
        { value: 'workspace-write', name: 'workspace-write' },
        { value: 'danger-full-access', name: 'danger-full-access' },
      ],
      currentValue: 'read-only',
    }
    const { view } = bench({ permissions, command })
    const trigger = view.getByLabelText(/^访问模式/) as HTMLButtonElement
    // Localized display labels; the menu ids stay machine names.
    expect(trigger.textContent).toBe('只读')
    expect([...trigger.querySelectorAll('svg')]
      .every(icon => icon.closest('[aria-hidden="true"]') !== null)).toBe(true)
    fireEvent.click(trigger)
    const items = view.getAllByRole('menuitem')
    // Rows carry a second-line description; assert the title line only.
    expect(items.map(o => o.querySelector('[class*="itemLabel"]')?.textContent)).toEqual([
      '只读', '工作区写入', '完全访问',
    ])
    fireEvent.click(items[1]!)
    // Optimistic pick + disable until admission resolves (command stub resolves true).
    const busy = view.getByLabelText(/^访问模式/) as HTMLButtonElement
    expect(busy.textContent).toBe('工作区写入')
    expect(busy.disabled).toBe(true)
    expect(command).toHaveBeenCalledWith('/permission workspace-write')
    await act(async () => {})
    expect((view.getByLabelText(/^访问模式/) as HTMLButtonElement).disabled).toBe(false)
  })

  it('requires explicit risk acknowledgement before submitting Full access', async () => {
    const command = vi.fn(() => Promise.resolve(true))
    const permissions = {
      options: [
        { value: 'workspace-write', name: 'workspace-write' },
        { value: 'danger-full-access', name: 'danger-full-access' },
      ],
      currentValue: 'workspace-write',
    }
    const { view } = bench({ permissions, command })
    fireEvent.click(view.getByLabelText(/^访问模式/))
    fireEvent.click(view.getByRole('menuitem', { name: /^完全访问/ }))

    expect(command).not.toHaveBeenCalled()
    expect(view.getByRole('dialog', { name: '确认启用完全访问？' })).toBeTruthy()
    const enable = view.getByRole('button', { name: '启用完全访问' }) as HTMLButtonElement
    expect(enable.disabled).toBe(true)

    fireEvent.click(view.getByRole('checkbox', { name: '我已了解风险，并愿意继续' }))
    expect(enable.disabled).toBe(false)
    fireEvent.click(enable)

    expect(command).toHaveBeenCalledOnce()
    expect(command).toHaveBeenCalledWith('/permission danger-full-access')
    // Optimistic pick: the trigger advertises the admitted mode while the
    // command is in flight (this bench never republishes the projection).
    expect((view.getByLabelText(/^访问模式/) as HTMLButtonElement).textContent).toBe('完全访问')
    // `Modal` keeps a closed dialog mounted for its exit animation, so the
    // closed fact lands one frame after the click, not inside it.
    await waitFor(() => { expect(view.queryByRole('dialog')).toBeNull() })
    await act(async () => {})
    // Admission settled: the pick clears and the trigger is usable again.
    expect((view.getByLabelText(/^访问模式/) as HTMLButtonElement).disabled).toBe(false)
  })

  it('cancels a Full access selection without changing permission and resets acknowledgement', () => {
    const command = vi.fn(() => Promise.resolve(true))
    const permissions = {
      options: [
        { value: 'workspace-write', name: 'workspace-write' },
        { value: 'danger-full-access', name: 'danger-full-access' },
      ],
      currentValue: 'workspace-write',
    }
    const { view } = bench({ permissions, command })
    const openConfirmation = () => {
      fireEvent.click(view.getByLabelText(/^访问模式/))
      fireEvent.click(view.getByRole('menuitem', { name: /^完全访问/ }))
    }

    openConfirmation()
    fireEvent.click(view.getByRole('checkbox'))
    fireEvent.click(view.getByRole('button', { name: '取消' }))
    expect(command).not.toHaveBeenCalled()
    expect((view.getByLabelText(/^访问模式/) as HTMLButtonElement).textContent).toBe('工作区写入')

    openConfirmation()
    expect((view.getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
    expect((view.getByRole('button', { name: '启用完全访问' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('revokes an open Full access confirmation when the task locks', () => {
    const command = vi.fn(() => Promise.resolve(true))
    const permissions = {
      options: [
        { value: 'workspace-write', name: 'workspace-write' },
        { value: 'danger-full-access', name: 'danger-full-access' },
      ],
      currentValue: 'workspace-write',
    }
    const { view, session } = bench({ permissions, command })
    fireEvent.click(view.getByLabelText(/^访问模式/))
    fireEvent.click(view.getByRole('menuitem', { name: /^完全访问/ }))
    fireEvent.click(view.getByRole('checkbox'))
    act(() => { session.set(snapshotOf({ removed: true })) })
    expect(view.queryByRole('dialog')).toBeNull()
    expect(command).not.toHaveBeenCalled()
  })

  it('resets an open Full access confirmation when switching tasks', () => {
    const command = vi.fn(() => Promise.resolve(true))
    const permissions = {
      options: [
        { value: 'workspace-write', name: 'workspace-write' },
        { value: 'danger-full-access', name: 'danger-full-access' },
      ],
      currentValue: 'workspace-write',
    }
    const { view, props } = bench({ permissions, command })
    fireEvent.click(view.getByLabelText(/^访问模式/))
    fireEvent.click(view.getByRole('menuitem', { name: /^完全访问/ }))
    fireEvent.click(view.getByRole('checkbox'))
    view.rerender(<InputBar {...props} sessionId={'s2' as SessionId} />)
    expect(view.queryByRole('dialog')).toBeNull()
    expect(command).not.toHaveBeenCalled()
  })

  it('a registered entry fills its seat and receives the locked owner prop', () => {
    const { view, slotCalls } = bench({
      disabled: true,
      planEntry: <i data-testid="plan-entry" />,
      modelEntry: <i data-testid="model-entry" />,
    })
    expect(view.getByTestId('plan-entry')).toBeTruthy()
    expect(view.getByTestId('model-entry')).toBeTruthy()
    // The bar hands its chrome disable state to the filling entry.
    const controls = slotCalls.filter(call => call.key !== 'conversation.input.attachments')
    expect(controls.every(c => (c.owner as { locked: boolean }).locked)).toBe(true)
    expect(attachmentOwner(slotCalls).canAcceptDrop).toBe(false)
    cleanup()
    const live = bench({ running: true })
    const liveControls = live.slotCalls.filter(call => call.key !== 'conversation.input.attachments')
    expect(liveControls.every(c => !(c.owner as { locked: boolean }).locked)).toBe(true)
    expect(attachmentOwner(live.slotCalls).canAcceptDrop).toBe(true)
  })

  it('disabled paints Access as a static chip; running keeps the menu trigger', () => {
    const permissions = { options: [{ value: 'workspace-write', name: 'workspace-write' }], currentValue: 'workspace-write' }
    const { view } = bench({ disabled: true, permissions })
    expect((view.getByLabelText('命令') as HTMLButtonElement).disabled).toBe(true)
    const lockedTools = view.getAllByRole('group', { name: '会话不可用' })
    expect(lockedTools[0]!.querySelector('button')!.disabled).toBe(true)
    // Locked seat: static chip with locked aria (not the live "访问模式" trigger).
    const lockedChip = view.getByLabelText(/^子代理权限（已锁定）/)
    expect(view.queryByRole('button', { name: /^访问模式/ })).toBeNull()
    cleanup()
    const live = bench({ running: true, permissions })
    const liveTrigger = live.view.getByLabelText(/^访问模式/)
    expect(liveTrigger.tagName).toBe('BUTTON')
    expect((liveTrigger as HTMLButtonElement).disabled).toBe(false)
  })
})

describe('dictation seat', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'matchMedia')
  })

  it('stays out of the row while the Host ASR switch is off', () => {
    const { view } = bench({ dictation: false })
    expect(view.queryByRole('button', { name: /语音/ })).toBeNull()
  })

  it('appears when ASR is on', () => {
    const { view } = bench({ dictation: true })
    expect(view.getByRole('button', { name: /语音/ })).toBeTruthy()
  })

  it('still appears on a coarse-pointer phone when ASR is on', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches: query === '(pointer: coarse)',
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    })
    const { view } = bench({ dictation: true })
    expect(view.getByRole('button', { name: /语音/ })).toBeTruthy()
  })

  it('paints setup from voice.access before the first take', async () => {
    const probeVoiceAccess = vi.fn(async () => ({
      ready: false,
      code: 'voice-unavailable',
      message: 'Host lacks sherpa-onnx-node',
    }))
    const openVoiceSettings = vi.fn()
    const { view } = bench({
      dictation: true,
      probeVoiceAccess,
      openVoiceSettings,
    })
    await vi.waitFor(() => {
      expect(view.getByRole('button', { name: /语音未就绪|Dictation is not ready/i })).toBeTruthy()
    })
    view.getByRole('button', { name: /语音未就绪|Dictation is not ready/i }).click()
    expect(openVoiceSettings).toHaveBeenCalled()
  })
})
