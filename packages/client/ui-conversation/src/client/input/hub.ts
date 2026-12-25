/**
 * InputHub: the SessionInputResolver implementation (`ctx.conversation.input`) — one
 * SessionInputShell per session, created inside the sessions provide
 * materialization (the 'input' standard-kit entry IS the
 * creation trigger) and torn down by the scope disposer (instance-and-scope
 * share one lifecycle). The hub registers the three scoped input-mutation
 * listeners on each session's actx (the sole consumer side of the ui-input-trigger
 * bail events) and owns the default-sink choreography: every session is a
 * real host entity, so the sink is one unconditional prompt path.
 */
import type {
  ClientContext, ISessions, PendingSubmissionAttachment, SessionBinding, SessionFace, SessionId,
} from '@xrkseek/client-runtime/client'
import type { InputTriggerController, SubmitImageAttachment, SubmitOutcome } from '@xrkseek/client-ui-input-trigger/client'
import type { TranslateNS } from '@xrkseek/client-locale/client'
import { queueReadFaceOf } from '../queue/store.ts'
import type { ComposerKeyboard, DraftAttachmentId, SessionInputResolver, SessionInput } from './contract.ts'
import type { InputSubmitMode } from '../contract/composer-submission.ts'
import type { PopupDismissFace } from './facade.ts'
import { SessionInputShell } from './facade.ts'
import {
  beginEditStaging,
  clearEditStaging,
  getEditStaging,
  peekEditStagingFor,
  takeEditStagingFor,
} from '../chat/resubmit-intent.ts'
import { confirmAndExecuteResubmit } from '../chat/resubmit-execute.ts'
import { flushQueueDockEdit } from '../queue/dock-edit-flush.ts'
import { AttachmentOverflowStrandedError } from '../attachment-wire-pack.ts'

/** Structural command face for per-session popup resolution. */
interface CommandFace {
  popupFor(actx: ClientContext): PopupDismissFace
}

/** Attachment-send face resolved lazily to keep hub/service construction acyclic. */
interface ConversationAttachmentFace {
  sendSession(
    session: SessionFace,
    text: string,
    imageIds: readonly DraftAttachmentId[],
    mode: InputSubmitMode,
    signal?: AbortSignal,
  ): Promise<SubmitOutcome>
  serializeDraftImages(imageIds: readonly DraftAttachmentId[]): Promise<readonly SubmitImageAttachment[]>
  releaseDraftImage(id: DraftAttachmentId): void
  buildPromptParts(
    text: string,
    imageIds: readonly DraftAttachmentId[],
  ): Promise<Parameters<SessionFace['prompt']>[0]>
  buildResubmitEcho(
    text: string,
    imageIds: readonly DraftAttachmentId[],
  ): {
    readonly echo: {
      readonly text: string
      readonly attachments: readonly PendingSubmissionAttachment[]
    }
    readonly release: () => void
  }
}

/** Session-addressed input facade registry (SessionInputResolver face + composer-layer extras). */
export class InputHub implements SessionInputResolver {
  private readonly shells = new Map<SessionId, SessionInputShell>()

  /**
   * @param ctx - client root context (services resolved lazily per call — boot order stays free).
   * @param t - conversation-namespace translate thunk (reads the active locale at call time).
   */
  constructor(
    private readonly rootCtx: ClientContext,
    private readonly t: TranslateNS<'conversation'>,
  ) {}

  /**
   * Resolve the facade for one session-scope ctx (SessionInputResolver face).
   * @param actx - session-scope context.
   * @returns the resident per-session facade.
   */
  for(actx: ClientContext): SessionInput {
    const sessions = this.sessions()
    const id = sessions.scopeOf(actx)
    if (id === undefined) throw new Error('conversation.input.for requires a session scope')
    return this.shell(id)
  }

  /**
   * Resident shell for one session binding — the provide-channel entry
   * (called during scope materialization, BEFORE the scope record is
   * queryable, hence binding-fed and hence the thunked slash/popup deps).
   * Wires the scoped event listeners + teardown into the session scope.
   * @param binding - session assembly handle.
   * @returns the shell.
   */
  shellFor(binding: SessionBinding): SessionInputShell {
    const existing = this.shells.get(binding.sessionId)
    if (existing !== undefined) return existing
    const { sessionId: id, session, ctx: actx } = binding
    const shell: SessionInputShell = new SessionInputShell({
      actx,
      inputTriggers: () => this.controller(actx),
      popup: () => this.popup(actx),
      queue: queueReadFaceOf(session),
      defaultSink: (text, imageIds, mode, signal) => this.sink(session, text, imageIds, mode, signal),
      tryStagedEditSubmit: (): Promise<boolean> => this.tryStagedEditSubmit(id, shell),
      hasStagedEdit: () => peekEditStagingFor(id) !== null,
      steerQueue: () => { void this.steerQueue(session, shell) },
      commandImages: {
        serialize: ids => this.conversation().serializeDraftImages(ids),
        // Asymmetric with serialize on purpose: release settles AFTER the
        // submit RPC, where session teardown may already have unloaded the
        // conversation service (the same tolerance as the scope disposer
        // above); leaked preview URLs then die with the document.
        release: (ids) => {
          const conversation = this.rootCtx.get('conversation') as ConversationAttachmentFace | undefined
          for (const imageId of ids) conversation?.releaseDraftImage(imageId)
        },
        unsupportedNotice: token => this.t('command.imagesUnsupported', {
          command: token.trim().replace(/^\//u, ''),
        }),
      },
    })
    this.shells.set(id, shell)
    // The one teardown axis: listeners, shell, and map entries all ride the
    // scope fiber (nothing here outlives the scope).
    actx.effect(() => {
      const offs = [
        actx.on('slash/input-begin-command', req =>
          shell.beginCommand(req.claim, req.span) ? true : undefined),
        actx.on('slash/input-insert-reference', req =>
          shell.insertReference(req.reference, req.span) ? true : undefined),
        actx.on('slash/input-consume-token', req =>
          shell.consumeToken(req.guard) ? true : undefined),
        actx.on('slash/input-insert-text', req =>
          shell.insertText(req.text, req.span, req.continue === true) ? true : undefined),
      ]
      return () => {
        for (const off of offs) off()
        const drafts = shell.dispose()
        this.shells.delete(id)
        const conversation = this.rootCtx.get('conversation') as ConversationAttachmentFace | undefined
        for (const imageId of drafts) conversation?.releaseDraftImage(imageId)
        if (getEditStaging()?.sessionId === id) clearEditStaging()
      }
    }, 'conversation.input: session shell')
    return shell
  }

  /**
   * Resident shell by session id (service-face path; the provide channel has
   * normally created it already — this covers direct id-addressed access).
   * @param id - session id.
   * @returns the shell.
   */
  shell(id: SessionId): SessionInputShell {
    const existing = this.shells.get(id)
    if (existing !== undefined) return existing
    const binding = this.sessions().binding(id)
    if (binding === undefined) throw new Error(`conversation.input: session "${id}" resolved no binding`)
    return this.shellFor(binding)
  }

  /**
   * The InputBar-exclusive keyboard command face: the shell
   * satisfies it structurally; package-internal — handed through the
   * composer-bar entry's inject, never across a plugin boundary.
   * @param id - session id.
   * @returns the shell as the keyboard face.
   */
  keyboard(id: SessionId): ComposerKeyboard {
    return this.shell(id)
  }

  /**
   * Resolve the optional slash controller for composer chrome that launches
   * the shared candidate menu without typing a trigger.
   * @param id - session id.
   * @returns the resident controller, or undefined when ui-input-trigger is absent.
   */
  inputTriggers(id: SessionId): InputTriggerController | undefined {
    const actx = this.sessions().scope(id)
    return actx === undefined ? undefined : this.controller(actx)
  }

  /**
   * Confirm-before-send for a composer-staged past-message edit.
   * Skips the truncate modal only when idle and the loaded window has nothing
   * after that seq (a live turn still asks — inject / pre-token has no nodes yet).
   * @returns true when this gesture was consumed (including cancel).
   */
  private async tryStagedEditSubmit(
    sessionId: SessionId,
    shell: SessionInputShell,
  ): Promise<boolean> {
    const staged = peekEditStagingFor(sessionId)
    if (staged === null) return false
    const text = shell.snapshot.draft.trim()
    const imageIds = [...shell.snapshot.imageIds]
    if (text === '' && imageIds.length === 0) return false
    // Slash lines leave edit staging and use the ordinary command path.
    if (text.startsWith('/')) {
      clearEditStaging()
      return false
    }
    const conversation = this.rootCtx.get('conversation') as ConversationAttachmentFace | undefined
    if (conversation === undefined) {
      shell.notify('error', 'conversation service unavailable')
      return true
    }
    let releaseEcho: (() => void) | undefined
    try {
      // Build parts + echo before truncate so hydrated drafts stay usable and
      // the bubble paints before Host running (no waiting-line-only flash).
      const content = await conversation.buildPromptParts(text, imageIds)
      const built = conversation.buildResubmitEcho(text, imageIds)
      releaseEcho = built.release
      clearEditStaging()
      const outcome = await confirmAndExecuteResubmit(this.sessions(), {
        sessionId,
        seq: staged.seq,
        text,
        kind: 'edit',
        content,
        echo: built.echo,
        onEchoRetire: () => { built.release() },
      })
      if (outcome === 'cancel') {
        beginEditStaging({ sessionId, seq: staged.seq })
        return true
      }
      shell.setDraft('')
      this.releaseDraftImages(shell, imageIds)
      return true
    } catch (error) {
      releaseEcho?.()
      beginEditStaging({ sessionId, seq: staged.seq })
      const message = error instanceof Error ? error.message : String(error)
      shell.notify('error', message)
      return true
    }
  }

  /**
   * Default sink: ordinary prompt. Staged edits are handled by
   * {@link tryStagedEditSubmit} before enter; residual staging is a safety net.
   */
  private async sink(
    session: SessionFace,
    text: string,
    imageIds: readonly DraftAttachmentId[],
    mode: InputSubmitMode,
    signal: AbortSignal,
  ): Promise<SubmitOutcome> {
    if (text === '' && imageIds.length === 0) return Promise.resolve({ kind: 'success' })
    const staged = takeEditStagingFor(session.sessionId)
    try {
      if (staged === null) {
        return await this.conversation().sendSession(session, text, imageIds, mode, signal)
      }
      return await this.finishEditResubmit(session.sessionId, staged.seq, text, imageIds)
    } catch (error) {
      if (error instanceof AttachmentOverflowStrandedError) {
        return {
          kind: 'error',
          text: this.t('attachment.overflowNeedsPath', { count: error.count }),
        }
      }
      throw error
    }
  }

  /**
   * Safety-net sink path when staging survived into defaultSink (e.g. image-only).
   * Shares confirm + execute with {@link tryStagedEditSubmit}.
   */
  private async finishEditResubmit(
    sessionId: SessionId,
    seq: number,
    text: string,
    imageIds: readonly DraftAttachmentId[],
  ): Promise<SubmitOutcome> {
    const conversation = this.rootCtx.get('conversation') as ConversationAttachmentFace | undefined
    if (conversation === undefined) {
      beginEditStaging({ sessionId, seq })
      return { kind: 'error', text: 'conversation service unavailable' }
    }
    let releaseEcho: (() => void) | undefined
    try {
      const content = await conversation.buildPromptParts(text, imageIds)
      const built = conversation.buildResubmitEcho(text, imageIds)
      releaseEcho = built.release
      const outcome = await confirmAndExecuteResubmit(this.sessions(), {
        sessionId,
        seq,
        text,
        kind: 'edit',
        content,
        echo: built.echo,
        onEchoRetire: () => { built.release() },
      })
      if (outcome === 'cancel') {
        beginEditStaging({ sessionId, seq })
        return { kind: 'error' }
      }
      this.releaseDraftImages(undefined, imageIds)
      return { kind: 'success' }
    } catch (error) {
      releaseEcho?.()
      beginEditStaging({ sessionId, seq })
      const message = error instanceof Error ? error.message : String(error)
      return { kind: 'error', text: message }
    }
  }

  /** Drop draft image previews after a successful edit-resubmit. */
  private releaseDraftImages(
    shell: SessionInputShell | undefined,
    imageIds: readonly DraftAttachmentId[],
  ): void {
    if (imageIds.length === 0) return
    const conversation = this.rootCtx.get('conversation') as ConversationAttachmentFace | undefined
    for (const imageId of imageIds) {
      shell?.removeImage(imageId)
      conversation?.releaseDraftImage(imageId)
    }
  }

  /**
   * Steer every still-pending queued message into the running turn, in FIFO
   * order — the same strict-steer operation as the queue dock's per-row
   * button. A turn closing mid-way (`steer-unavailable`) stops the flush and
   * tells the user the remainder stays queued. A row the host already claimed
   * (`queue-item-not-found`) is skipped so later rows still flush (rapid
   * duplicate chords leave a stale snapshot of the first row). Genuine
   * failures surface as one composer notice and abort the rest.
   * @param session - the addressed host session.
   * @param shell - the resident shell (notice outlet).
   */
  private async steerQueue(session: SessionFace, shell: SessionInputShell): Promise<void> {
    // Open QueueDock inline edits must land before steer — otherwise Ctrl+Enter
    // ships the pre-edit admit while the dock draft is discarded with the row.
    const flush = await flushQueueDockEdit(session.sessionId)
    if (flush === 'failed') {
      shell.notify('error', this.t('queue.editFailed'))
      return
    }
    const queued = session.getSnapshot().queue.filter(item => item.placement === 'queued')
    if (queued.length === 0) return
    for (const item of queued) {
      const result = await session.updateQueue(item.id, { kind: 'steer' })
      if (result.ok) continue
      if (result.error.code === 'steer-unavailable') {
        shell.notify('info', this.t('queue.steer.queued'))
        return
      }
      if (result.error.code === 'queue-item-not-found') continue
      shell.notify('error', this.t('queue.steerFailed'))
      return
    }
  }

  private controller(actx: ClientContext): InputTriggerController | undefined {
    const inputTriggers = this.rootCtx.get('inputTriggers')
    return inputTriggers?.sessionOf(actx)
  }

  private popup(actx: ClientContext): PopupDismissFace | undefined {
    const command = this.rootCtx.get('commandUi') as CommandFace | undefined
    return command?.popupFor(actx)
  }

  private sessions(): ISessions {
    const sessions = this.rootCtx.get('sessions')
    if (sessions === undefined) throw new Error('conversation.input: sessions service unavailable')
    return sessions
  }

  private conversation(): ConversationAttachmentFace {
    const conversation = this.rootCtx.get('conversation') as ConversationAttachmentFace | undefined
    if (conversation === undefined) throw new Error('conversation.input: conversation service unavailable')
    return conversation
  }
}
