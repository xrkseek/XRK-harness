/** Registers the conversation components, shared store, and service callbacks. */
import type { Context } from '@xrkseek/cordis'
import { resolveSlotLabel, type BoundActions } from '@xrkseek/client-ui-slots'
import {
  allowNativeWorkspaceOpen,
  createSnapshotStore,
  downloadWorkspaceFile,
  isHumanOwnedUserMessage,
  resolveWorkspacePath,
  type ISessions,
  type SessionId,
} from '@xrkseek/client-runtime/client'
import type { FileAttachmentRef, ImageAttachmentRef } from '@xrkseek/xrk-attachment'
// Type-only: the ctx.settingsScope Context merge. Cross-plugin collaboration
// goes through the service, never a value import (client bundle purity gate).
import type {} from '@xrkseek/client-ui-settings/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@xrkseek/client-locale/client'
// Type-only: pulls ctx.layout — inject waits until ui-layout declares `conversation`.
import type {} from '@xrkseek/client-ui-layout/client'
// Type-only: the ctx.remote Context merge (voice.transcribe rides it).
import type {} from '@xrkseek/xrk-api-remotes/client'
import type { ViewTab } from './contract/views.ts'
import type {
  ApprovalComposerInjected, ApprovalWait, ChatNodeTurnDataInjected, ChatScrollPosition, ChatViewInjected, ComposerBarInjected,
  ComposerChainProps, ConversationInjected, ConversationSessionHeaderInjected, ConversationSessionInjected,
  DraftFileUploads,
} from './contract/slots.ts'
import type { InputNotice } from './input/contract.ts'
import { createChatStore } from './stores.ts'
import { ConversationController, UnsupportedImageMediaTypeError } from './service.ts'
import type { IConversation } from './service.ts'
import { ComposerBlockRegistry } from './input/blocks.ts'
import type { ComposerBlock } from './input/blocks.ts'
import { InputHub } from './input/hub.ts'
import { bindChipLabels } from './input/editor/chip-labels.ts'
import { ComposerSubmissionPolicy } from './input/submission-policy.ts'
import { InputBar } from './skeleton/InputBar.tsx'
import { EnterBehaviorRow } from './settings/EnterBehaviorRow.tsx'
import type { EnterBehaviorRowInjected } from './settings/EnterBehaviorRow.tsx'
import { ToolsExpandRow } from './settings/ToolsExpandRow.tsx'
import type { ToolsExpandRowInjected } from './settings/ToolsExpandRow.tsx'
import { TranscriptViewRow } from './settings/TranscriptViewRow.tsx'
import type { TranscriptViewRowInjected } from './settings/TranscriptViewRow.tsx'
import { ChatView } from './chat/ChatView.tsx'
import { StatsLine } from './chat/StatsLine.tsx'
import {
  beginEditStaging,
  clearEditStaging,
  getEditStaging,
  requestResubmitConfirm,
} from './chat/resubmit-intent.ts'
import {
  confirmAndExecuteResubmit,
  executeResubmitAfterChoice,
  type ResubmitEcho,
} from './chat/resubmit-execute.ts'
import {
  durableAttachmentsIn,
  modelOnlyUserTexts,
  promptPartsFromDurableAttachments,
  userMessageText,
} from './chat/user-message-media.ts'
import { ApprovalPanel } from './skeleton/ApprovalPanel.tsx'
import { todoDockEntry } from './skeleton/TodoPanel.tsx'
import { waitYieldDockEntry } from './skeleton/WaitYieldDock.tsx'
import { modBandDockEntry } from './skeleton/ModBandDock.tsx'
import { queueDockEntry } from './queue/QueueDock.tsx'
import { ConversationRoot } from './skeleton/ConversationRoot.tsx'
import { ConversationSession, ConversationSessionHeader } from './skeleton/ConversationSession.tsx'
import { en, ja, NS, zh, type ConversationKey } from './locales.ts'
import { registerConversationNodes } from './conversation-nodes/register.ts'
import { registerChatNodeRenderers } from './chat/register-node-renderers.ts'
import { routeChatOpenFile } from './open-file-route.ts'
// Side-effect: merge Face `imageLimits` into SessionProjectionMap for InputBar.
import './image-limits-projection.ts'
import './file-limits-projection.ts'
// Side-effect: merge Face `turnOutline` into SessionProjectionMap for ChatView.
import './turn-outline-projection.ts'
import { CONVERSATION_SETTINGS_NAMESPACE, type ConversationSettings } from '../submission-settings.ts'

/**
 * Delete path: confirm immediately, then in-place truncate (no re-prompt).
 */
async function deleteFromSeq(
  sessions: ISessions,
  sessionId: SessionId,
  seq: number,
): Promise<void> {
  clearEditStaging()
  const choice = await requestResubmitConfirm({
    sessionId,
    kind: 'delete',
    seq,
  })
  if (choice === 'cancel') return
  await executeResubmitAfterChoice(sessions, sessionId, { seq, choice })
}

/** Turn-tail regenerate: confirm+truncate+resend from the turn-opening user row. */
async function regenerateFromUserSeq(
  sessions: ISessions,
  sessionId: SessionId,
  seq: number,
  content: readonly unknown[],
  conversation: IConversation | undefined,
): Promise<void> {
  clearEditStaging()
  // Defense in depth: seat / auto-continue openers must never re-admit as 老板.
  const snapshot = sessions.binding(sessionId)?.session?.getSnapshot()
  const target = snapshot === undefined
    ? undefined
    : [...snapshot.chat.nodes.values()].find((n) => n.kind === 'user' && n.data.seq === seq)
  if (target === undefined || !isHumanOwnedUserMessage(target.data.source)) return
  const text = userMessageText(content)
  const media = durableAttachmentsIn(content)
  // Re-attach modelOnly overflow captions so regenerate keeps Host path
  // hints; echo still uses `text` only (reader never sees them).
  const backendTexts = modelOnlyUserTexts(content)
  const parts = [
    ...promptPartsFromDurableAttachments(media),
    ...(text === '' ? [] : [{ type: 'text' as const, text }]),
    ...backendTexts.map((row) => ({ type: 'text' as const, text: row, modelOnly: true as const })),
  ]
  if (parts.length === 0) return
  const session = sessions.binding(sessionId)?.session
  // Prefer blob thumbs for images so regenerate never flashes waiting-line-only.
  // Fall back to file cards only when conversation/session cannot hydrate.
  let echo: ResubmitEcho = {
    text,
    attachments: media.flatMap((part) => (
      part.kind === 'file'
        ? [{ type: 'file' as const, value: part.attachment }]
        : []
    )),
  }
  let onEchoRetire: ((retirement: { readonly reason: 'observed' | 'failed' }) => void) | undefined
  if (conversation !== undefined && session !== undefined && media.length > 0) {
    const built = await conversation.buildResubmitEchoFromDurable(session, text, media)
    echo = built.echo
    onEchoRetire = () => { built.release() }
  }
  await confirmAndExecuteResubmit(sessions, {
    sessionId,
    seq,
    text,
    kind: 'regenerate',
    content: parts,
    echo,
    ...(onEchoRetire === undefined ? {} : { onEchoRetire }),
  })
}

declare module '@xrkseek/client-ui-slots' {
  interface LocaleNamespaceMap {
    /** The conversation skeleton, chat flow, commands, details, and docks copy. */
    conversation: ConversationKey
  }
}

/** Services required by the conversation plugin.
 * `layout` mirrors ui-sidebar: ui-layout provides it in the same effect that
 * declares the `conversation` slot — without it, apply can race and throw
 * "slot conversation is not declared".
 */
export const inject = [
  'slots', 'layout', 'sessions', 'workspaces', 'locale', 'connection', 'remote', 'settingsScope',
  'conversationEvents', 'conversationViews',
]

// Static no-session sources for the composer-bar hooks compartment: module
// constants so the render side's per-source hook cache (observableHook) keeps
// one identity across every no-session render.
const ABSENT_NOTICES = {
  getSnapshot: (): InputNotice | null => null,
  subscribe: () => () => {},
}
/** No session, therefore nothing to block; same one-identity rule as above. */
const ABSENT_BLOCK = {
  getSnapshot: (): ComposerBlock | undefined => undefined,
  subscribe: () => () => {},
}
const EMPTY_LEXICON: ReadonlyMap<'/' | '@', readonly string[]> = new Map()
const ABSENT_LEXICON = {
  getSnapshot: () => EMPTY_LEXICON,
  subscribe: () => () => {},
}
const ABSENT_MENU_LAUNCHER = {
  getSnapshot: (): string | null => null,
  subscribe: () => () => {},
}
const EMPTY_FILE_UPLOADS: DraftFileUploads = {}
const ABSENT_FILE_UPLOADS = {
  getSnapshot: () => EMPTY_FILE_UPLOADS,
  subscribe: () => () => {},
}

const CHAT_NODE_INJECT: ChatNodeTurnDataInjected = {
  hooks: {
    turnData: ({ useSession }, nodeKey) => function useTurnData(key) {
      return useSession((snapshot) => {
        const location = snapshot.chat.nodes.get(nodeKey)?.location
        return location?.kind === 'turn' || location?.kind === 'step'
          ? location.turn.data.get(key)
          : undefined
      })
    },
  },
}

/** Resolve the session-scoped conversation face (scope-addressed send/cancel), failing loud. */
function scopedConversation(sessions: ISessions, id: SessionId): IConversation {
  const scoped = sessions.scope(id)
  if (scoped === undefined) throw new Error(`ui-conversation: session "${id}" resolved no scope`)
  const conversation = scoped.get('conversation')
  if (conversation === undefined) throw new Error('ui-conversation: conversation service unavailable through the session scope')
  return conversation
}

/** Resolve package-internal attachment operations from the public service registration. */
function concreteConversation(ctx: Context): ConversationController {
  const conversation = ctx.get('conversation') as ConversationController | undefined
  if (conversation === undefined) throw new Error('ui-conversation: conversation service unavailable')
  return conversation
}

/** Chain routing: claim the composer while an approval wait is pending (pure — owner props only). */
function selectApproval({ interactions }: ComposerChainProps): ApprovalWait | null {
  return interactions.find((i): i is ApprovalWait => i.kind === 'approval') ?? null
}

/** Mounts the conversation plugin.
 * @param ctx - Client root context.
 */
export function apply(ctx: Context): void {
  const sessions = ctx.sessions
  const workspaces = ctx.workspaces
  const slots = ctx.slots

  registerConversationNodes(ctx)
  registerChatNodeRenderers(ctx)

  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja }), 'ui-conversation: dictionaries')

  // Registration-time text (the view tab label) reads through the bound
  // translate as a thunk, so it follows the active locale without
  // re-registration; components read the standard `t` seat instead.
  const t = ctx.locale.bind(NS)
  // Lexical chip portals sit outside InputBar's translate closure — bind once.
  bindChipLabels(t)

  // Apply-time construction keeps store identity bound to this fiber.
  const chatStore = createChatStore()
  const submissionPolicy = new ComposerSubmissionPolicy(
    ctx.settingsScope.bind<ConversationSettings>({ namespace: CONVERSATION_SETTINGS_NAMESPACE }),
  )

  // Dictation is opt-in and Host-owned (`asr.enabled`, default off), so one
  // switch governs every device pointed at this Host. An absent or unreadable
  // section reads as off: a mic that cannot work yet must not be the control a
  // new composer leads with. The subscription shares the scope's plugin
  // lifetime, so it needs no release hook.
  const asrPreference = ctx.settingsScope.bind<{ enabled?: boolean }>({
    namespace: 'asr',
  })
  const readDictation = (): boolean =>
    asrPreference.getSnapshot().value?.enabled === true
  const dictation = createSnapshotStore(readDictation())
  asrPreference.subscribe(() => {
    const next = readDictation()
    if (dictation.getSnapshot() !== next) dictation.set(next)
  })

  ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item',
    id: 'composer-enter',
    order: 20,
    locale: NS,
    inject: (): EnterBehaviorRowInjected => ({
      hooks: { busyEnter: submissionPolicy.busyEnter },
      setBusyEnter: (behavior) => { submissionPolicy.setBusyEnter(behavior) },
    }),
  }, EnterBehaviorRow))

  ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item',
    id: 'tools-default-expanded',
    order: 21,
    locale: NS,
    inject: (): ToolsExpandRowInjected => ({
      hooks: { toolsDefaultExpanded: submissionPolicy.toolsDefaultExpanded },
      setToolsDefaultExpanded: (expanded) => {
        submissionPolicy.setToolsDefaultExpanded(expanded)
      },
    }),
  }, ToolsExpandRow))

  // Work-details mode: how much of a settled Turn's process run stays visible.
  ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item',
    id: 'transcript-view',
    order: 22,
    locale: NS,
    inject: (): TranscriptViewRowInjected => ({
      hooks: { transcriptView: submissionPolicy.transcriptView },
      setTranscriptView: (mode) => { submissionPolicy.setTranscriptView(mode) },
    }),
  }, TranscriptViewRow))

  // Live tool-row expand preference for ui-tool (ToolCallTree inject).
  ctx.provide('conversationUiPrefs', {
    toolsDefaultExpanded: submissionPolicy.toolsDefaultExpanded,
  })

  // Chat semantic reader positions by session, surviving view switches and
  // width reflow when the tab ring remounts the view. Deliberately not
  // persisted: a fresh page load keeps the open-jump-to-bottom default.
  // Insertion order acts as LRU; cap so long-lived shells cannot grow forever.
  const CHAT_SCROLL_MAX = 48
  const chatScrollPositions = new Map<SessionId, ChatScrollPosition>()
  const rememberChatScroll = (sessionId: SessionId, position: ChatScrollPosition | null): void => {
    if (position === null) {
      chatScrollPositions.delete(sessionId)
      return
    }
    const prev = chatScrollPositions.get(sessionId)
    if (
      prev !== undefined
      && prev.anchorKey === position.anchorKey
      && prev.anchorTop === position.anchorTop
      && prev.scrollTop === position.scrollTop
    ) {
      return
    }
    chatScrollPositions.delete(sessionId)
    chatScrollPositions.set(sessionId, position)
    while (chatScrollPositions.size > CHAT_SCROLL_MAX) {
      const oldest = chatScrollPositions.keys().next().value
      if (oldest === undefined) break
      chatScrollPositions.delete(oldest)
    }
  }

  const viewTabs = (): ViewTab[] => {
    const tabs: ViewTab[] = []
    for (const entry of slots.entries('conversation.view')) {
      /* v8 ignore next -- unreachable: list registration validates id at load. */
      if (entry.options.id === undefined) continue
      tabs.push({ id: entry.options.id, label: resolveSlotLabel(entry.options.label) ?? entry.options.id })
    }
    return tabs
  }
  const views = {
    list: viewTabs,
    subscribe: (fn: () => void) => slots.subscribe('conversation.view', fn),
    version: () => slots.getVersion('conversation.view'),
  }

  // The per-session input machine registry (SessionInputResolver face; published as
  // ctx.conversation.input by the service below sharing this one instance).
  const inputHub = new InputHub(ctx, t)

  // The composer-block registry: a plugin that knows a session cannot send —
  // ui-model-selection, when no adapter serves the session's route — raises a block
  // here, and the bar reads its own session's store. It cannot flow the other
  // way: this package must not import the plugins that would know.
  const composerBlocks = new ComposerBlockRegistry()

  // The input machine feeds every session-scope slot
  // component through the standard provide channel — the 'input' hook plus
  // the two public actions. Materialization is the shell creation trigger
  // (per-session lazy; scope disposer tears down).
  ctx.effect(() => sessions.provide({
    hooks: ['input'],
    props: ['inputActions'],
    resolve: (binding) => {
      const shell = inputHub.shellFor(binding)
      return {
        hooks: { input: shell.state },
        props: { inputActions: shell.actions },
      }
    },
  }), 'ui-conversation: input standard-kit provider')

  // Resident current-session-optional shell. It owns the stable Hero/composer
  // frame while strict session slots fill only their session-bound regions.
  slots.register({
    name: 'conversation',
    locale: NS,
    children: {
      'conversation.session': { kind: 'single', scope: 'session' },
      'conversation.session.header': { kind: 'single', scope: 'session' },
      'conversation.composer': { kind: 'chain', scope: 'session' },
      'conversation.composer.bar': { kind: 'single', scope: 'session-maybe' },
      'conversation.input.overlay': { kind: 'list', scope: 'session' },
      'conversation.input.dock': { kind: 'list', scope: 'session' },
      'conversation.composer.dock': { kind: 'list', scope: 'session' },
      'conversation.input.left': { kind: 'list', scope: 'session' },
      'conversation.input.right': { kind: 'list', scope: 'session' },
      'conversation.hero.brand.mark': { kind: 'single', scope: 'root' },
      'conversation.hero.workspace': { kind: 'single', scope: 'root' },
      'conversation.hero.agentPreset': { kind: 'single', scope: 'root' },
    },
    inject: (sessionId: SessionId | undefined): ConversationInjected => ({
      hooks: { composerBlock: sessionId === undefined ? ABSENT_BLOCK : composerBlocks.storeFor(sessionId) },
      selectWorkspace: async (workspaceId) => {
        const nextId = await workspaces.connectWorkspace(workspaceId)
        if (sessionId !== undefined && nextId !== sessionId) {
          const from = inputHub.shell(sessionId)
          const draft = from.snapshot.draft
          const imageIds = from.snapshot.imageIds
          const next = inputHub.shell(nextId)
          // Always move text; image intake may refuse on the destination —
          // leave images on the prior session rather than stranding the draft.
          if (draft !== '') {
            next.setDraft(draft)
            from.setDraft('')
          }
          if (imageIds.length > 0 && next.addImages(imageIds)) {
            for (const id of imageIds) from.removeImage(id)
          }
        }
        sessions.open(nextId)
      },
    }),
  }, ConversationRoot)

  // The strict session body fills the resident scrollport without owning it;
  // the Hero/composer path therefore stays fixed while the first blank
  // session appears after a Workspace pick.
  slots.register({
    name: 'conversation.session',
    children: {
      'conversation.view': { kind: 'list', scope: 'session' },
    },
    store: chatStore,
    inject: (sessionId: SessionId, _actions: BoundActions<typeof chatStore>): ConversationSessionInjected => {
      const conversation = concreteConversation(ctx)
      return {
        views,
        releaseSessionImages: (id) => { conversation.releaseSessionImages(id) },
        bindDraftMirror: write => inputHub.shell(sessionId).bindMirror((text) => {
          // Mirror the composer draft to the session layer too, so a blank
          // New Session holding an unsent draft stays visible (and clickable)
          // on the sidebar after the user navigates away. The session's
          // onDraftChange flips a list-row bit the Workspace tree reads.
          sessions.binding(sessionId)?.session.setDraft(text)
          write(text)
        }),
      }
    },
  }, ConversationSession)

  // Header chrome sits above the resident scrollport but shares the same
  // per-session chat store (active view) as its body and view entries.
  slots.register({
    name: 'conversation.session.header',
    locale: NS,
    children: {
      'conversation.session.header.lineage': { kind: 'single', scope: 'session' },
      'conversation.session.header.actions': { kind: 'list', scope: 'session' },
      'conversation.session.header.utilities': { kind: 'list', scope: 'session' },
    },
    store: chatStore,
    inject: (): ConversationSessionHeaderInjected => ({
      views,
      open: (id) => { sessions.open(id) },
    }),
  }, ConversationSessionHeader)

  // The default composer body: its own single slot inside the composer
  // chain's fallback. Public machine surface arrives via the
  // provide channel above; the keyboard command face and the stop/retry
  // verbs ride this inject (package-internal — hub and bar are one plugin).
  // Session-maybe: with no current session the machine faces are absent and
  // the hooks compartment binds static empty sources (module constants, so
  // observableHook caching and hook order stay stable across transitions).
  slots.register({
    name: 'conversation.composer.bar',
    locale: NS,
    // Named control seats in the bar's tool row; empty until owning plugins
    // register (model right of send cluster).
    children: {
      'conversation.input.attachments': { kind: 'single', scope: 'session-maybe' },
      'conversation.input.model': { kind: 'single', scope: 'session' },
    },
    inject: (sessionId: SessionId | undefined): ComposerBarInjected => {
      if (sessionId === undefined) {
        return {
          keyboard: undefined,
          addImages: undefined,
          removeImage: undefined,
          draftImages: undefined,
          retryFile: undefined,
          toggleCommandMenu: undefined,
          stop: undefined,
          command: undefined,
          bindCommandComposerFocus: undefined,
          transcribeVoice: undefined,
          probeVoiceAccess: undefined,
          openVoiceSettings: undefined,
          hooks: {
            busyEnter: submissionPolicy.busyEnter,
            notices: ABSENT_NOTICES,
            lexicon: ABSENT_LEXICON,
            dictation,
            menuLauncher: ABSENT_MENU_LAUNCHER,
            fileUploads: ABSENT_FILE_UPLOADS,
          },
        }
      }
      const conversation = concreteConversation(ctx)
      const shell = inputHub.shell(sessionId)
      const inputTriggers = inputHub.inputTriggers(sessionId)
      const commandUi = ctx.get('commandUi') as
        | { bindComposerFocus(id: typeof sessionId, focus: () => void): () => void }
        | undefined
      // The Settings shell owns the Voice card; this seat only points at it.
      const settingsNav = ctx.get('settingsNav') as
        | { openSection(id: string): void }
        | undefined
      return {
        keyboard: shell,
        // Composer dictation rides the Face `voice.transcribe` Remote: the Host
        // alone holds the Provider credential, and the failure text is the
        // Host's own reason (ASR off, backend missing, upstream 4xx).
        // No voice Remote at all (older Host / test double): no button at all —
        // the composer must not offer a microphone it cannot drive.
        transcribeVoice: async (audio: string, mimeType: string) => {
          // Resolved per call, never captured, and never off `ctx`.
          //
          // Reading: `ctx.remote.voice` is inject-checked and throws on a fiber
          // that never declared it; `ctx.get('remote.voice')` asks the
          // container for a service nobody provides (`$bindFace` provides it on
          // a child fiber); `ctx.get('remote').voice` is a traceable proxy that
          // forwards `voice` straight back to `ctx['remote.voice']`, the same
          // throw. The namespace is a plain own property on the gateway
          // instance and that proxy defines no `getOwnPropertyDescriptor` trap,
          // so the descriptor read never reaches `ctx`.
          //
          // Per call: `$bindFace` mounts the namespace after the `remote`
          // service this fiber waited for, so a value read at apply time is
          // undefined on every cold boot and the first press would do nothing.
          // A missing namespace now answers `voice-unavailable`, which the
          // button already turns into the actionable Settings trip.
          const gateway = ctx.get('remote') as object | undefined
          const voice = gateway === undefined
            ? undefined
            : Object.getOwnPropertyDescriptor(gateway, 'voice')?.value as typeof ctx.remote.voice | undefined
          if (voice === undefined) {
            throw Object.assign(
              new Error('this Host exposes no voice interface'),
              { code: 'voice-unavailable' },
            )
          }
          const result = await voice.transcribe({ audio, mimeType })
          if (!result.ok) {
            // Keep the Host's code on the Error: the button separates
            // 「nothing is configured」 (an actionable Settings trip) from
            // 「the backend broke」 (retry in place).
            throw Object.assign(new Error(result.error.message), {
              code: result.error.code,
            })
          }
          return result.value.text
        },
        probeVoiceAccess: async () => {
          const gateway = ctx.get('remote') as object | undefined
          const voice = gateway === undefined
            ? undefined
            : Object.getOwnPropertyDescriptor(gateway, 'voice')?.value as typeof ctx.remote.voice | undefined
          if (voice === undefined) {
            return {
              ready: false,
              code: 'voice-unavailable',
              message: 'this Host exposes no voice interface',
            }
          }
          // Older Hosts only have `transcribe` — do not paint false "needs setup".
          // The first failed take still reports `voice-unavailable` as before.
          if (typeof voice.access !== 'function') {
            return { ready: true, code: null, message: null }
          }
          const result = await voice.access()
          if (!result.ok) {
            return {
              ready: false,
              code: result.error.code,
              message: result.error.message,
            }
          }
          return {
            ready: result.value.ready,
            code: result.value.code,
            message: result.value.message,
          }
        },
        openVoiceSettings: settingsNav === undefined
          ? undefined
          : () => { settingsNav.openSection('plugins', 'asr') },
        bindCommandComposerFocus: commandUi === undefined
          ? undefined
          : (focus) => commandUi.bindComposerFocus(sessionId, focus),
        addImages: (files) => {
          try {
            const images = conversation.createDraftImages(files)
            if (!shell.addImages(images.map(image => image.id))) {
              conversation.releaseDraftImages(images)
            }
            return null
          } catch (error: unknown) {
            if (error instanceof UnsupportedImageMediaTypeError) {
              // Positive copy: the supported list is fixed in imageMediaType,
              // and naming it beats echoing the rejected MIME type back.
              return t('image.unsupportedType')
            }
            return error instanceof Error ? error.message : String(error)
          }
        },
        removeImage: (id) => {
          conversation.releaseDraftImage(id)
          shell.removeImage(id)
        },
        draftImages: ids => conversation.draftImages(ids),
        retryFile: (id) => { conversation.retryFileUpload(id) },
        toggleCommandMenu: inputTriggers === undefined
          ? undefined
          : (selection) => {
            shell.dismissPopup()
            const snapshot = shell.snapshot
            // 「命令」hands a caret-collapsed selection. If the draft already
            // holds a leading `/token`, widen the hit to that token so a later
            // bare-command pick can consume it (caret span start===end is a
            // no-op in consumeToken and left `/status` stuck after run).
            const draft = snapshot.draft
            const slashEnd = draft.startsWith('/')
              ? (() => {
                const ws = draft.search(/\s/)
                return ws === -1 ? draft.length : ws
              })()
              : -1
            const span = slashEnd > 0
              ? { start: 0, end: slashEnd, draftRev: snapshot.draftRev }
              : { ...selection, draftRev: snapshot.draftRev }
            inputTriggers.toggleSource('command', {
              trigger: '/',
              query: slashEnd > 0 ? draft.slice(1, slashEnd) : '',
              quoted: false,
              position: draft.slice(0, span.start).trim() === '' ? 'leading' : 'inline',
              span,
            })
          },
        stop: () => {
          scopedConversation(sessions, sessionId).cancel().catch(() => {
            // Stop failure surfaces via snapshot.promptError; nothing to restore.
          })
        },
        command: async (line) => {
          const session = sessions.binding(sessionId)?.session
          if (session === undefined) return false
          const result = await session.command(line)
          return result.ok && result.value.matched
        },
        hooks: {
          busyEnter: submissionPolicy.busyEnter,
          notices: shell.notices,
          lexicon: shell.lexicon,
          dictation,
          menuLauncher: inputTriggers?.launcher ?? ABSENT_MENU_LAUNCHER,
          fileUploads: conversation.fileUploads,
        },
      }
    },
  }, InputBar)

  // The approval takeover: a selector-routed entry of the chain this package
  // just declared (the ui-user-questions registration pattern; the entry lives here
  // because approval answering is core conversation UX, not an optional tool).
  // Zero business face — data and verbs both ride the matched carrier.
  // priority 1: question takeovers (default 0) win when both kinds are
  // pending — a question is a conversation the model is waiting on, while an
  // approval only blocks one tool call; answering the question first cannot
  // strand the approval (it re-elects the moment the question resolves).
  slots.register({
    name: 'conversation.composer',
    select: selectApproval,
    priority: 1,
    locale: NS,
    inject: (): ApprovalComposerInjected => ({
      resolveReason: (reason) => ctx.locale.resolveText(reason),
    }),
  }, ApprovalPanel)

  // The chat view: first entry of the ring this package just declared.
  // ChatView owns only the stable ordered Node list. Business renderers are
  // independently keyed behind its one Node seat.
  slots.register({
    name: 'conversation.view',
    id: 'chat',
    order: 0,
    label: () => t('view.chat'),
    locale: NS,
    children: {
      'conversation.chat.node': { kind: 'keyed', scope: 'session', inject: CHAT_NODE_INJECT },
      'conversation.message.images': { kind: 'single', scope: 'session' },
      'conversation.message.files': { kind: 'single', scope: 'session' },
      'conversation.attachment.preview': { kind: 'single', scope: 'session' },
    },
    store: chatStore,
    inject: (sessionId: SessionId, actions: BoundActions<typeof chatStore>): ChatViewInjected => {
      const conversation = concreteConversation(ctx)
      const scoped = scopedConversation(sessions, sessionId)
      return {
        // Same live store the Settings switch and ui-tool's ToolCallTree read:
        // the chat view folds a completed Turn's process run only when the
        // reader has NOT asked for every tool row to start open.
        hooks: {
          toolsDefaultExpanded: submissionPolicy.toolsDefaultExpanded,
          transcriptView: submissionPolicy.transcriptView,
        },
        // Demoted Detail column: Status lives in `details` via ui-plan.
        // File open: community `xrkh-better-sidebar` (when present) + OS
        // `workspaces.openPath` — no first-party floating Files panel.
        openDetails: (_target) => {},
        fileMentions: owner => ctx.get('chatFileMentions')?.forClosing(owner),
        openFile: (path) => {
          const cwd = sessions.list.getSnapshot().byId[sessionId]?.cwd
          const resolved = resolveWorkspacePath(cwd, path)
          // Cascade: workbench → OS open on Desktop/LAN → Host download.
          // Phone APK: allowNativeWorkspaceOpen is false → XrkShell share sheet.
          const allowNativeOpen = allowNativeWorkspaceOpen(
            ctx.connection.isLoopback,
            ctx.connection.hostDescription.getSnapshot()?.canOpenPath === true,
          )
          return routeChatOpenFile(
            resolved,
            (p) => workspaces.openPath(p),
            (p) => {
              // type editor → community side workbench (never bottom pane).
              // Path-stable id matches sidebar openFile — bare type id
              // "editor" reactivated the first file tab on every wake.
              const face = ctx.get('betterSidebar') as {
                openTab?(seed: { type: string; path?: string; id?: string }): void
              } | undefined
              if (face?.openTab === undefined) return false
              face.openTab({ type: 'editor', path: p, id: `editor:${p}` })
              return true
            },
            {
              allowNativeOpen,
              downloadFile: (p) => {
                downloadWorkspaceFile(p, {
                  sessionId: String(sessionId),
                  ...(cwd ? { cwd } : {}),
                })
              },
            },
          )
        },
        loadOlder: () => { void scoped.loadOlder() },
        retryOpen: () => { void scoped.open() },
        loadThrough: (seq) => scoped.loadThrough(seq),
        // `peek` lets a remounting tile (collapsed thumb → expanded card) paint
        // the already-loaded bitmap instead of flashing its placeholder.
        loadImage: Object.assign(
          (attachment: ImageAttachmentRef) => conversation.resolveImage(sessionId, attachment),
          { peek: (attachment: ImageAttachmentRef) => conversation.peekImage(sessionId, attachment) },
        ),
        // Same read path, non-image media: a TTS clip or a stored document
        // resolves to an object URL whose blob type is the stored media type.
        loadAttachment: (attachment: FileAttachmentRef) =>
          conversation.resolveAttachment(sessionId, attachment),
        // Unregistered 'trajectory' id is safe: the tab ring falls back to
        // the first view, and the untouched inspect target stays inert.
        inspectCall: (callId) => {
          actions.setInspect({ callId })
          actions.setView('trajectory')
        },
        chatScroll: {
          save: (position) => { rememberChatScroll(sessionId, position) },
          read: () => chatScrollPositions.get(sessionId) ?? null,
        },
        forkAt: (seq) => {
          sessions.fork({ sessionId, atSeq: seq, increaseTitle: true })
            .then((childId) => {
              sessions.open(childId)
              // Opening the child is easy to miss when the title only gains "(1)".
              inputHub.shell(childId).notify('info', t('message.branch.opened'))
            })
            .catch((error: unknown) => {
              sessions.binding(sessionId)?.session?.reportError('fork', {
                code: 'internal',
                message: error instanceof Error ? error.message : String(error),
                details: {},
              })
            })
        },
        restoreAt: (seq) => {
          const session = sessions.binding(sessionId)?.session
          if (session === undefined) {
            // The click must not evaporate: with no live session face the
            // /rollback cannot run, so say so in the shell toast strip.
            inputHub.shell(sessionId).notify('error', t('message.restore.failed'))
            return
          }
          // Files-only rollback is as irreversible as regenerate's "revert files"
          // path — confirm first. One-click + silent no-op was the product bug.
          void (async () => {
            const choice = await requestResubmitConfirm({
              sessionId,
              kind: 'restore',
              seq,
            })
            if (choice === 'cancel') return
            const shell = inputHub.shell(sessionId)
            // The click carries the chat node's Face wire/mux seq; checkpoint
            // `seq` is the durable event count. They match 1:1 until a truncate
            // makes the mux clock jump (FaceSeqClock) — map back to the log.
            const rollbackSeq = session.exclusiveBeforeSeqForWireSeq(seq) + 1
            try {
              const result = await session.command(`/rollback seq:${rollbackSeq}`)
              if (!result.ok) {
                // Same toast channel as success — avoid "失败/rollback" + English Face mashup.
                shell.notify(
                  'error',
                  result.error.message.trim() || t('message.restore.failed'),
                )
                return
              }
              if (!result.value.matched) {
                shell.notify('error', t('message.restore.failed'))
                return
              }
              const outcome = result.value.outcome
              if (outcome?.kind === 'error') {
                // Unknown checkpoint / restore failure — don't claim success.
                const detail = outcome.text?.trim()
                shell.notify(
                  'error',
                  detail
                    ? `${t('message.restore.failed')}：${detail}`
                    : t('message.restore.failed'),
                )
                return
              }
              shell.notify(
                'info',
                outcome?.text?.trim() || t('message.restore.done'),
              )
            } catch (error: unknown) {
              shell.notify(
                'error',
                error instanceof Error && error.message.trim()
                  ? error.message
                  : t('message.restore.failed'),
              )
            }
          })()
        },
        editAt: (seq, content) => {
          // Edit = seed composer (text + media) first; truncate confirm on send.
          const shell = inputHub.shell(sessionId)
          const conversation = ctx.get('conversation') as IConversation | undefined
          // Drop any prior draft media so the rail matches this message.
          if (conversation !== undefined) {
            for (const id of [...shell.snapshot.imageIds]) {
              shell.removeImage(id)
              conversation.releaseDraftImage(id)
            }
          }
          shell.setDraft(userMessageText(content))
          beginEditStaging({ sessionId, seq })
          shell.focus()
          const media = durableAttachmentsIn(content)
          if (media.length === 0 || conversation === undefined) return
          const session = sessions.binding(sessionId)?.session
          if (session === undefined) return
          void conversation.hydrateDraftsFromMessage(session, media).then((ids) => {
            if (getEditStaging()?.sessionId !== sessionId || getEditStaging()?.seq !== seq) {
              for (const id of ids) conversation.releaseDraftImage(id)
              return
            }
            shell.addImages(ids)
          }).catch((error: unknown) => {
            sessions.binding(sessionId)?.session?.reportError('resubmit', {
              code: 'internal',
              message: error instanceof Error ? error.message : String(error),
              details: {},
            })
          })
        },
        regenerateAt: (seq, content) => {
          // Surface unexpected throws in the composer strip — do not swallow.
          // Truncate failures are already reportError'd inside executeResubmit.
          const conversation = ctx.get('conversation') as IConversation | undefined
          void regenerateFromUserSeq(sessions, sessionId, seq, content, conversation).catch((error: unknown) => {
            sessions.binding(sessionId)?.session?.reportError('resubmit', {
              code: 'internal',
              message: error instanceof Error ? error.message : String(error),
              details: {},
            })
          })
        },
        deleteAt: (seq) => {
          void deleteFromSeq(sessions, sessionId, seq).catch((error: unknown) => {
            sessions.binding(sessionId)?.session?.reportError('resubmit', {
              code: 'internal',
              message: error instanceof Error ? error.message : String(error),
              details: {},
            })
          })
        },
        withdrawSteer: (itemId) => {
          void scoped.updateQueue(itemId, { kind: 'remove' }).catch(() => {
            // A failed withdraw used to disappear (bare `.catch(() => undefined)`):
            // the queue row stayed while the click read as done.
            inputHub.shell(sessionId).notify('error', t('message.withdrawSteerFailed'))
          })
        },
      }
    },
  }, ChatView)

  // Session stats dual pills stick with the composer (composer.dock); agent
  // preset mounts after this at order 10 (ui-agent-preset).
  slots.register({ name: 'conversation.composer.dock', id: 'stats', order: 0, locale: NS }, StatsLine)

  // Class-plugin mount (packages/AGENTS.md service form): the service
  // registers itself as `conversation` and lives on its own child fiber.
  // Presentation registrants depend directly on their slot declarations;
  // this service remains only where conversation actions are required.
  ctx.plugin(ConversationController, { input: inputHub, blocks: composerBlocks })

  // Claude Code mods AbovePrompt band (serialized Box/Text/Button tree).
  ctx.plugin(modBandDockEntry)

  // The plan strip rides the input dock above the queue rows (same posture).
  ctx.plugin(todoDockEntry)

  // Soft-detach for wait_agent / peer wait / foreground subagent (job.background posture).
  ctx.plugin(waitYieldDockEntry)

  // The read-only queue dock entry rides the same
  // registration path into the input dock declared above.
  ctx.plugin(queueDockEntry)

  // Right `details` column stays a layout track (default closed). Tool
  // details stay demoted; ui-plan occupies the column with plan / Office
  // preview tabs. File preview stays Host `/sidebar/*`.
}
