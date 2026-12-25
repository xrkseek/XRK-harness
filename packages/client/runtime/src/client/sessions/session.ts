// A Session instance consumes mux while its Client scope is live. Off-stage idle
// scopes are reclaimed by SessionRuntime (DSH retain/release outcome); list rows
// still update from manager-level frames without a resident window.

import type { Context } from '@xrkseek/cordis'
import type { AttachmentIdType, FileAttachmentRef, ImageAttachmentRef } from '@xrkseek/xrk-attachment'
import type { SessionEvent } from '@xrkseek/xrk-session/types'
import type {
  HistoryEntry, IApiClient, MessageId, MuxFrame, PromptContentPart, QueueAction, RpcError,
  RpcId, RpcResponse, RpcResult, SessionId, SubagentAddress, ToolEventView,
} from '@xrkseek/xrk-api-remotes/client'
// Value import from the inline-safe wire layer (not the connection plugin):
// plugin-to-plugin value imports are a bundle purity error.
import { RpcId as brandRpcId, randomUuid, transportError } from '@xrkseek/xrk-host-apiproxy/api'
import type {
  BeginSubmissionInput, PendingSubmissionRetirement, SessionFace, SubmissionHandle,
} from '../contract/session.ts'
import { ConversationNodeAssembler } from './conversation-assembler.ts'
import type { ConversationRuntime } from './conversation-assembler.ts'
import type { ConversationEventInput, ConversationPublication } from '../contract/conversation.ts'
import type {
  ChatSnapshot, ComposerPhase, ConversationSnapshot, OpenState, PendingSubmission,
  PromptError, QueuedMessage, SessionRequestId,
} from './conversation.ts'
import { EMPTY_CHAT_SNAPSHOT } from './conversation.ts'
import type { PendingInteraction } from './pending.ts'
import { PendingWait } from './pending.ts'
import { Notifier } from './notifier.ts'
import type { RemoteResult } from '@xrkseek/xrk-typert-protocol'
import type { SessionRemotes } from './remotes.ts'
import { ProjectionValueStore } from './projection-store.ts'
import type { ProjectionsBaseline } from './projection-store.ts'
import { resolvedClientTimeZone } from '../time-zone.ts'
import { SessionQueueMirror, echoRpcIdsFromUserMessage, preferQueueText } from './queue-mirror.ts'
import { isTokenDelta } from './assistant-timing.ts'
import { exclusiveBeforeSeqForWireSeq as mapExclusiveBeforeSeq } from './exclusive-before-seq.ts'

/**
 * Messages requested per history page (open / loadOlder).
 * Keep equal to Face `DEFAULT_HISTORY_MAX_MESSAGES` in
 * `packages/server/face/src/adapt/history-paginate.ts`.
 */
export const PAGE_MESSAGES = 50

/** Larger page size while jumping the rail through unloaded history. */
export const JUMP_PAGE_MESSAGES = 200

/**
 * After Host drops a previously-listed rpcId, wait this long for durable
 * `user/message` before treating the echo as orphaned (Host restart / missed stamp).
 */
export const HOST_QUEUE_GRACE_MS = 1_500

/** Absolute ceiling for any pending submission echo — last-resort ghost kill. */
export const SUBMISSION_TTL_MS = 30_000

/** Manager-owned observers of a Session object's local state edges. */
export interface SessionOptions {
  /** Catalog-discovered address selecting non-activating subagent transport. */
  address?: SubagentAddress
  /** Whether the exact direct parent Agent was live at the latest catalog read. */
  parentAvailable?: boolean
  /**
   * First ACCEPTED prompt on a blank session (fires at most once, on the
   * prompt RPC's success response): the manager mirrors the blank→false flip
   * into its list row so the session surfaces without waiting for a host
   * frame. Acceptance is the flip point because it proves the user message
   * is in the host log; a rejected first prompt keeps the session blank
   * (hidden, still reusable by connectWorkspace).
   */
  onEngaged?(session: Session): void
  /**
   * Truncate / delete wiped every speech turn: restore Hero blank so the
   * column is not a white void with an active composerPhase. Monotone
   * {@link Session.handleBlank} ignores Host list lag; this is the one
   * local path allowed to flip blank back to true.
   */
  onReblank?(session: Session): void
  /**
   * Local unsent composer draft boundary flip: fires when the draft crosses
   * into or out of emptiness. The manager mirrors it into the list row so a
   * New Session that still holds text stays visible on the sidebar after the
   * user navigates away — the row remains, clickable to return, until the
   * draft is cleared or the session engages.
   */
  onDraftChange?(session: Session): void

  /**
   * Manager-owned projection value store to adopt (frames route through the
   * manager and values outlive instantiation); omitted, the Session owns a
   * private store (bare object-layer construction).
   */
  projections?: ProjectionValueStore
  /** Runtime registries used by this Session-owned Conversation assembler. */
  conversation?: ConversationRuntime
}

/**
 * Owns a session's event window, derived conversation state, and observable
 * snapshot. React bindings remain outside this data layer. Features see only
 * the {@link SessionFace} slice (ISession verbs + the snapshot source); the
 * remaining public members are manager/runtime entry points.
 */
export class Session implements SessionFace {
  // ---- Window and derived state (all private; the snapshot is the only read API) ----
  private events: SessionEvent[] = []
  /** Wire views aligned with `events` by index (envelope-level annotations; undefined = no view).
   *  Kept parallel rather than merged so `events` stays the raw log slice (model-visible ⟺ logged). */
  private views: (ToolEventView | undefined)[] = []
  private baseSeq = 0
  private hasMore = false
  private openState: OpenState = 'cold'
  private openError: RpcError | null = null
  private openPromise: Promise<void> | null = null
  /** Bumped by resync to invalidate an in-flight doOpen: a reconnect must rebuild, never adopt
   *  a pre-disconnect open whose history request is already doomed. Stale doOpen
   *  passes drop all writes once the generation moves on. */
  private openGeneration = 0
  private loadingOlder = false
  /** Lowest seq a mid-flight loadThrough should cover; cleared in the loop finally. */
  private jumpTargetSeq: number | null = null
  /** In-flight loadThrough promise (retargetable while running). */
  private jumpPromise: Promise<void> | null = null
  private pending = new Map<string, PendingInteraction>()
  private pendingRev = 0
  private pendingCache: { rev: number; value: PendingInteraction[] } | null = null
  /** Authoritative stream-only inbox snapshot; pending work never hits history. */
  private readonly queueMirror = new SessionQueueMirror()
  /** Local submission echoes, insertion-ordered (see ConversationSnapshot.pendingSubmissions). */
  private pendingSubmissions: readonly PendingSubmission[] = []
  private readonly submissionSettlements = new Map<SessionRequestId, {
    readonly onRetire?: ((retirement: PendingSubmissionRetirement) => void) | undefined
    retiring: boolean
    /** True while `prompt()` awaits Host admit — orphan cleanup must not retire these. */
    awaitingHost: boolean
    /** True after Host accepted the prompt RPC (queue/durable should follow). */
    accepted: boolean
    /** Wall-clock mint time — global TTL retires echoes Host never stamped. */
    readonly mintedAt: number
  }>()
  /**
   * Outstanding TTL sweep timer. Must not ride {@link Notifier.markFrameDirty}
   * from inside rebuild: that re-dirties the snapshot mid-flush and makes
   * consecutive `getSnapshot()` return new identities → React uSES infinite
   * update depth (Chat abdicate after Send). One timeout per soonest expiry —
   * not per animation frame — so pending settlements cannot spin the clock.
   */
  private submissionTtlTimer: ReturnType<typeof setTimeout> | null = null
  /**
   * RpcIds once observed in a Host `session/queue` snapshot for this mux
   * generation (value = first-seen wall clock). Used to hand off local queued
   * / steering echoes when Host drops the row without retiring them. Cleared
   * on `session/subscribed` so a post-restart baseline can orphan echoes Host
   * will never claim again. Stale entries past {@link HOST_QUEUE_GRACE_MS}
   * no longer block orphan retirement.
   */
  private readonly hostQueuedRpcIds = new Map<string, number>()
  /** Session-owned business Context engine over the contiguous raw window. */
  private readonly conversation: ConversationNodeAssembler
  private running = false
  /**
   * Soft-detach wait dock (`host/session-wait-yield`). Independent of
   * {@link running} so Stop's optimistic `running:false` cannot clear it.
   */
  private waitYieldActive: ConversationSnapshot['waitYield'] = null
  private address: SubagentAddress | undefined
  private parentAvailable = false
  /**
   * Sticky send marker, private input of the composerPhase derivation: set
   * synchronously before prompt()'s first await, never reset — the blank →
   * engaging edge of the phase machine (see ComposerPhase).
   */
  private promptAttempted = false
  /** A first accepted prompt stays in the engaging phase until its turn is observable. */
  private firstPromptPendingTurn = false
  /** Empty-log mirror (see ConversationSnapshot.blank); unknown bare sessions begin conservatively blank. */
  private blankBit = true
  /** Local unsent composer draft (UI-side only; the host log never sees it). */
  private draftText = ''
  private removed = false
  private promptError: PromptError | null = null
  private lastAgentError: string | null = null
  /** Live events buffered during open/resync and stitched by sequence once history lands. */
  private liveBuffer: { event: SessionEvent; view: ToolEventView | undefined }[] = []
  /**
   * Token deltas held until the next stream paint flush so mux storms do not
   * run conversation.append/matchInput on every SSE frame (paint was already
   * coalesced; apply work was not). Structural events drain this first.
   */
  private deferredStreamAppends: { event: SessionEvent; view: ToolEventView | undefined }[] = []
  /**
   * Soft submission notify: rebuild snapshot without conversation.flush so
   * Ctrl+Enter/Enter does not force a deferred Markdown/tool paint on keydown.
   */
  private skipConversationFlush = false
  /** Gap repair in flight; live events detour to the buffer until the tail page lands. */
  private stitching = false
  /** subscribed.lastSeq baseline (gap detection; null when no subscribed frame arrived — degrade to the liveBuffer dedup path). */
  private subscribedLastSeq: number | null = null
  /**
   * After an in-place truncate, drop late mux frames from the cancelled tail
   * (`kept < seq <= rejectLiveThroughSeq`). Face's mux clock stays monotonic,
   * so post-cut admits land above this watermark and are kept.
   */
  private rejectLiveThroughSeq: number | null = null

  /**
   * Per-session projection value store (push model; see the session-projection
   * subsystem page, docs/subsystems/session-projection.md): finished whole
   * values computed on the host, seeded by the tail page's
   * projections block and updated by `session/projection` frames under the
   * one higher-seq-wins rule. Keys are read via `projections.faceOf(key)`
   * (the useProjection resolution face); the conversation snapshot never
   * carries projection values, and no client-side domain folding exists.
   * Manager-owned when constructed through SessionManager (frames route and
   * the store outlives instantiation, the title-snapshot precedent); a bare
   * construction gets a private store.
   */
  readonly projections: ProjectionValueStore

  private snapshotCache: ConversationSnapshot
  private readonly notifier: Notifier
  /**
   * Agent-scoped cordis context, bound once by SessionRuntime when it
   * mints the scope (the client mirror of the host Agent's loopCtx). The
   * Session dispatches its own scoped events through it; undefined means
   * unbound (bare object-layer construction) or already pruned — both skip
   * dispatch-dependent behavior rather than fail.
   */
  private actx: Context | undefined

  /**
   * @param sessionId - Host session identity (client sessions are always Host-born).
   * @param api - shared wire client.
   * @param remote - generated Remote namespaces this session calls.
   * @param options - optional manager-owned state observers.
   */
  constructor(
    readonly sessionId: SessionId,
    private readonly api: IApiClient,
    private readonly remote: SessionRemotes,
    private readonly options: SessionOptions = {},
  ) {
    this.projections = options.projections ?? new ProjectionValueStore()
    this.address = options.address
    this.parentAvailable = options.parentAvailable ?? false
    this.conversation = options.conversation === undefined
      ? new ConversationNodeAssembler(
        { entries: () => [], fallbackEntry: () => undefined },
        { entries: () => [] },
      )
      : new ConversationNodeAssembler(options.conversation.events, options.conversation.views)
    this.notifier = new Notifier(() => {
      // TTL ghost sweep is NOT here — see armSubmissionTtlCheck. Calling it
      // (and markFrameDirty) from rebuild re-dirtied every getSnapshot while a
      // settlement was pending and blanked Chat after Send.
      if (!this.skipConversationFlush) {
        this.drainDeferredStreamAppends()
        this.conversation.flush()
      } else if (this.conversation.needsWindowReplace()) {
        // Soft keydown still materializes an unflushed window replace (open with
        // no subscribers stays lazy until the first snapshot read).
        this.conversation.flush()
      }
      this.skipConversationFlush = false
      this.snapshotCache = this.buildSnapshot()
    })
    this.snapshotCache = this.buildSnapshot()
  }

  /**
   * Bind the Agent-scoped context minted by SessionRuntime (single write;
   * a second bind is a wiring error and throws). Direction stays one-way at
   * this binding boundary: consumers still reach the Session via `sessions.sessionOf`,
   * while the Session holds its own dispatch point (host Agent.loopCtx
   * mirror).
   * @param actx - the agent's scoped context.
   */
  bindScope(actx: Context): void {
    if (this.actx !== undefined) throw new Error(`session ${this.sessionId} already has a bound scope`)
    this.actx = actx
  }

  /** Release the bound scope at prune time (a later rebind accompanies a freshly minted scope). */
  unbindScope(): void {
    this.actx = undefined
  }

  // ---- Operations ----

  /**
   * Register one local submission echo synchronously before prompt serialization.
   * @param input - echo content and optional settlement callback.
   * @returns minted request identity and abandon handle.
   */
  beginSubmission(input: BeginSubmissionInput): SubmissionHandle {
    const requestId = brandRpcId(randomUuid()) as SessionRequestId
    // Steer always docks as steering. Queue placement must paint in ONE
    // place on the first frame:
    // - Host already has a backlog → mirror it as `queued` (otherwise
    //   transcript→dock demotion flashes "sent, then queued").
    // - Local turn is already running with an empty Host mirror → still
    //   start as `queued`. QueueDock paints pre-admit local queued echoes;
    //   starting as `transcript` then demoting on Host admit was the
    //   busy-send flash. (Idle / Host-admits-straight-into-a-new-turn stays
    //   `transcript` so the echo is never parked only in the dock.)
    const placement: PendingSubmission['placement'] = input.mode === 'steer'
      ? 'steering'
      : (this.queueMirror.snapshot().length > 0 || this.running)
        ? 'queued'
        : 'transcript'
    this.pendingSubmissions = [...this.pendingSubmissions, {
      requestId,
      placement,
      ...(placement === 'queued' || placement === 'steering'
        ? { dockAligned: true as const }
        : {}),
      time: Date.now(),
      text: input.text,
      attachments: input.attachments,
    }]
    this.submissionSettlements.set(requestId, {
      onRetire: input.onRetire,
      retiring: false,
      awaitingHost: true,
      accepted: false,
      mintedAt: Date.now(),
    })
    this.promptAttempted = true
    // Soft sync notify: paint the pending echo on this keydown without forcing
    // deferred stream Markdown/tool materialization (that was making Ctrl+Enter
    // wait on the current Think/assistant paint). Re-arm stream paint if dirties
    // or coalesced chunks are still outstanding — and keep skip armed so the
    // caller's immediate getSnapshot/ensureFresh (React uSES) does not hard-flush
    // stream dirties before the re-armed frame runs.
    const rearmStream = this.deferredStreamAppends.length > 0 || this.conversation.needsFlush()
    this.skipConversationFlush = true
    this.notifier.notifyNow()
    if (rearmStream) {
      this.skipConversationFlush = true
      this.notifier.markFrameDirty()
    }
    // Arm TTL outside Notifier rebuild so getSnapshot stays referentially stable.
    this.armSubmissionTtlCheck()
    return { requestId, abandon: () => { this.retireFailedSubmission(requestId) } }
  }

  /**
   * Send (queue/steer passed through 1:1); failures land in the snapshot's promptError.
   * @param content - text plus browser-owned temporary image uploads.
   * @param mode - queue appends after the current turn; steer interrupts it.
   * @param signal - optional caller cancellation for the complete admission round-trip.
   * @param requestId - identity from {@link beginSubmission}; a failed identified prompt retires its echo.
   * @returns the prompt result (also mirrored into promptError on failure).
   */
  async prompt(
    content: PromptContentPart[],
    mode: 'queue' | 'steer',
    signal?: AbortSignal,
    requestId?: SessionRequestId,
  ): Promise<RpcResult<{ accepted: true }>> {
    this.promptError = null
    this.lastAgentError = null
    // Synchronous, before the first await: the blank → engaging edge must be
    // visible on the session area's very first frame when a caller sends
    // ahead of navigation (first-send flow).
    this.promptAttempted = true
    if (this.blankBit) this.firstPromptPendingTurn = true
    this.notifier.markDirty()
    let result: RpcResult<{ accepted: true }>
    try {
      if (signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError')
      if (this.address === undefined) {
        result = (await this.api.sessions.prompt({
          sessionId: this.sessionId,
          mode,
          content,
          clientTimeZone: resolvedClientTimeZone(),
          ...(requestId === undefined ? {} : { requestId }),
        }, signal)).result
      } else if (this.address.mode === 'one-shot') {
        result = {
          ok: false,
          error: {
            code: 'subagent-not-resumable',
            message: 'one-shot subagent conversations are read-only',
            details: { childSessionId: this.address.childSessionId },
          },
        }
      } else {
        // Continuable children accept the same browser prompt wire as a normal
        // session: Face routes `subagent.prompt` content through `sessionPrompt`,
        // which runs durable AttachmentStore admission (text + image/file bytes).
        // The old pre-flight `SUBAGENT_ATTACHMENT_UNSUPPORTED` gate dropped image
        // and file parts and is gone.
        const routed = (await this.api.subagents.prompt({
          ...this.address,
          content,
          delivery: mode,
          clientTimeZone: resolvedClientTimeZone(),
          ...(requestId === undefined ? {} : { requestId }),
        }, signal)).result
        result = routed.ok ? { ok: true, value: { accepted: true } } : routed
      }
    } catch (error) {
      result = transportError(error)
    }
    if (!result.ok) {
      if (requestId !== undefined) this.retireFailedSubmission(requestId)
      this.promptError = { op: 'send', error: result.error }
      this.notifier.markDirty()
      return result
    }
    if (requestId !== undefined) {
      const settlement = this.submissionSettlements.get(requestId)
      if (settlement !== undefined) {
        settlement.awaitingHost = false
        settlement.accepted = true
      }
    }
    // Blank flips on ACCEPTANCE, not attempt: an accepted prompt starts the
    // conversation's first turn on the host (the host criterion — a logged
    // turn/start — is fact, not optimism). Slash `command/run` also engages
    // so Hero can show the durable command card without a prompt. A rejected
    // first prompt must keep the session blank — the client-side blank mirror
    // only ever lowers, so flipping early on a failure would surface the
    // session forever and strip its connectWorkspace reuse eligibility against
    // the host's authority.
    if (this.blankBit) {
      this.engageFromContent()
    }
    // Optimistic running mirrors cancel's optimistic idle so Stop / thinking
    // chrome arm before turn/start (Desktop also gets host/session-status via
    // the `xrk-app://stream` host SSE; optimism still covers the race).
    this.handleRunning(true)
    return result
  }

  /**
   * Resolve one image referenced by this session into browser-consumable bytes.
   * @param attachmentId - opaque id found in the folded session log.
   * @returns the authenticated reference and decoded bytes.
   */
  async readAttachment(
    attachmentId: AttachmentIdType,
  ): Promise<RpcResult<{ attachment: ImageAttachmentRef | FileAttachmentRef; data: Uint8Array }>> {
    try {
      const result = (await this.api.sessions.attachment({
        sessionId: this.sessionId,
        attachmentId,
      })).result
      if (!result.ok) return result
      const binary = atob(result.value.data)
      const data = Uint8Array.from(binary, char => char.charCodeAt(0))
      return { ok: true, value: { attachment: result.value.attachment, data } }
    } catch (error) {
      return transportError(error)
    }
  }

  /** Apply one operation to a still-pending queue occurrence. */
  async updateQueue(itemId: MessageId, action: QueueAction): Promise<RpcResult<{ accepted: true }>> {
    const row = this.queueMirror.snapshot().find(item => item.id === itemId)
    try {
      const result = (await this.api.sessions.updateQueue({
        sessionId: this.sessionId, itemId, action,
      })).result
      // Explicit Host remove: retire the matching local echo now. FIFO claim
      // empties the queue without this path — that handoff promotes to transcript
      // until durable user/message (see handoffDroppedQueueSubmissions).
      if (result.ok && action.kind === 'remove' && row?.rpcId !== undefined) {
        this.retireFailedSubmission(row.rpcId as SessionRequestId)
      }
      // Queue edit lands on Host first; ChatView still prefers the local echo
      // once the row is steered (blob previews + mount stability). Patch the
      // echo + mirror here so 插队中 / dock preview do not paint the pre-edit
      // body while waiting for the next session/queue frame — and so
      // Ctrl+Enter / dock steer cannot race ahead of that frame.
      if (result.ok && action.kind === 'edit') {
        const editedText = textFromQueueEditContent(action.content)
        if (this.queueMirror.applyEdit(itemId, action.content)) {
          this.notifier.markDirty()
        }
        if (row?.rpcId !== undefined) {
          this.patchSubmissionText(row.rpcId as SessionRequestId, editedText)
        }
      }
      return result
    } catch (error) {
      return transportError(error)
    }
  }

  /**
   * Surface a composer-strip failure that came from somewhere other than
   * `prompt` / `cancel` (edit-resubmit truncation, file rollback). Without
   * this the caller could only swallow the error, so a failed cut looked
   * like a successful one.
   * @param op - user-facing copy selector.
   * @param error - RPC failure to display.
   */
  reportError(op: PromptError['op'], error: RpcError): void {
    this.promptError = { op, error }
    this.notifier.markDirty()
  }

  /**
   * Stop the active turn while the Host preserves pending inbox work; failures
   * land in promptError (same error-strip display slot). Continuable children
   * use `subagent.interrupt`. One-shot children keep InputBar Stop for hung
   * tools — Face interrupt is continuable-only, so Stop rides `session.cancel`
   * on the child id (same fallback as Host `interrupt_agent`).
   * @returns the cancel result.
   */
  async cancel(): Promise<RpcResult<{ accepted: true }>> {
    const address = this.address
    // Optimistic idle BEFORE the RPC. Host joins a stuck drain for up to a
    // few seconds after abort, and mux-only carriers never see the early
    // host/session-status publish — waiting here pinned Stop / 「处理中」
    // for the whole join. On failure restore Stop the same way yieldWait
    // restores its dock — otherwise a rejected interrupt left Send lit while
    // the Host turn (and tools) kept running with no Stop face.
    const wasRunning = this.running
    this.handleRunning(false)
    let result: RpcResult<{ accepted: true }>
    try {
      if (address === undefined) {
        result = (await this.api.sessions.cancel({ sessionId: this.sessionId })).result
      } else if (address.mode === 'one-shot') {
        result = (await this.api.sessions.cancel({ sessionId: this.sessionId })).result
      } else {
        result = (await this.api.subagents.interrupt(address)).result
      }
    } catch (error) {
      result = transportError(error)
    }
    if (!result.ok) {
      // Restore only while we still look idle from the optimistic clear — a
      // late host/session-status=false still wins via handleRunning.
      if (!this.running && wasRunning) this.handleRunning(true)
      this.promptError = { op: 'stop', error: result.error }
      this.notifier.markDirty()
    }
    return result
  }

  /** Request cancellation of one session-owned background job. */
  async killJob(jobId: string): Promise<RpcResult<{ outcome: 'requested' | 'already-finished' }>> {
    try {
      return (await this.api.jobs.kill({ sessionId: this.sessionId, jobId: jobId as never })).result
    } catch (error) {
      return transportError(error)
    }
  }

  /** Detach a foreground-yield wait without killing the process. */
  async backgroundJob(jobId: string): Promise<RpcResult<{ accepted: true }>> {
    try {
      return (await this.api.jobs.background({ sessionId: this.sessionId, jobId: jobId as never })).result
    } catch (error) {
      return transportError(error)
    }
  }

  /**
   * Soft-detach wait-class tools without cancelling the turn or children
   * (job.background posture). Opens the path for steer / 插队 after the wait
   * settles.
   */
  async yieldWait(): Promise<RpcResult<{ accepted: true; detached: boolean }>> {
    // Optimistic clear BEFORE the RPC — same posture as cancel's optimistic
    // idle. Host publishes host/session-wait-yield null as soon as the hub
    // yields; waiting for the unary left the dock lit on slow links.
    const previous = this.waitYieldActive
    if (previous !== null) this.handleWaitYield(null)
    let result: RpcResult<{ accepted: true; detached: boolean }>
    try {
      result = (await this.api.sessions.yieldWait({ sessionId: this.sessionId })).result
    } catch (error) {
      result = transportError(error)
    }
    if (!result.ok) {
      // Restore only when Host did not clear — a late null frame still wins
      // via handleWaitYield. Stale previous after a true detach is rare and
      // corrected by the next host/session-wait-yield baseline. Dock UI owns
      // the failure chrome (no promptError strip).
      if (this.waitYieldActive === null && previous !== null) {
        this.handleWaitYield(previous)
      }
    }
    return result
  }

  /**
   * Press a Claude Code mods AbovePrompt band button. Host ignores stale
   * generation/actionId pairs and returns the current snapshot.
   */
  async pressBand(
    generation: number,
    actionId: string,
  ): Promise<RpcResult<{ generation: number; tree: readonly unknown[] | null }>> {
    try {
      return (await this.api.sessions.pressBand({
        sessionId: this.sessionId,
        generation,
        actionId,
      })).result
    } catch (error) {
      return transportError(error)
    }
  }

  /**
   * Rename: contract session.rename 1:1. On success settle the 'title'
   * projection cell from the response's `{title, seq}` under the store's
   * higher-seq-wins rule (the push frame arriving later is a no-op replay),
   * so the list row and any useProjection('title') reader update without
   * waiting for the mux frame.
   * @param title - raw title text (the host normalizes acceptance).
   * @returns the rename result (normalized accepted title + title event seq).
   */
  async rename(title: string): Promise<RpcResult<{ title: string; seq: number }>> {
    try {
      const { result } = await this.api.sessions.rename({ sessionId: this.sessionId, title })
      if (result.ok) this.projections.apply('title', result.value.title, result.value.seq)
      return result
    } catch (error) {
      return transportError(error)
    }
  }

  /**
   * Execute one slash-command line against this session's agent — pure
   * admission semantics (the host executor durably logs the lifecycle;
   * outcomes render as flow nodes, never as a response echo).
   * @param line - the full command line, leading slash included.
   * @returns the admission result, or the error branch on transport failure.
   */
  async command(line: string): Promise<RemoteResult<{
    matched: boolean
    /** Face slash settle when the line matched a command. */
    outcome?: { kind: 'success' | 'error'; text?: string }
  }>> {
    const result = await this.remote.commands.execute(this.sessionId, line)
    if (!result.ok) return result
    if (result.value === undefined) return { ok: true, value: { matched: false } }
    const execution = result.value as {
      result?: { kind?: string; text?: string }
    }
    const kind = execution.result?.kind
    const text = typeof execution.result?.text === 'string' ? execution.result.text : undefined
    return {
      ok: true,
      value: {
        matched: true,
        ...(kind === 'success' || kind === 'error'
          ? {
              outcome: {
                kind,
                ...(text !== undefined && text !== '' ? { text } : {}),
              },
            }
          : {}),
      },
    }
  }

  /** First open: pull the tail page (idempotent — in-flight/already-open returns the existing promise). */
  open(): Promise<void> {
    if (this.openState === 'open') return Promise.resolve()
    if (this.openPromise !== null) return this.openPromise
    const promise = this.doOpen(this.openGeneration).finally(() => {
      // Identity-guarded: a superseded open must not null out the promise resync just started.
      if (this.openPromise === promise) this.openPromise = null
    })
    this.openPromise = promise
    return promise
  }

  /** Page up: pull one earlier page with the window's first seq as beforeSeq and prepend. */
  async loadOlder(): Promise<void> {
    if (this.openState !== 'open' || !this.hasMore || this.loadingOlder) return
    this.loadingOlder = true
    this.notifier.markDirty()
    try {
      await this.prependHistoryPage(PAGE_MESSAGES)
    } catch (error) {
      console.error('[web-runtime] loadOlder failed:', error)
    } finally {
      this.loadingOlder = false
      this.notifier.markDirty()
    }
  }

  /**
   * Jump loader: page backwards until the window covers `seq` (rail unloaded
   * marks). Concurrent calls retarget the lowest requested seq onto the
   * running loop; a plain loadOlder that owns the busy flag makes this a
   * no-op so ChatView can retry after that pull settles.
   */
  loadThrough(seq: number): Promise<void> {
    if (this.openState !== 'open' || !this.hasMore || this.baseSeq <= seq) {
      return Promise.resolve()
    }
    if (this.jumpPromise !== null) {
      this.jumpTargetSeq = Math.min(this.jumpTargetSeq ?? seq, seq)
      return this.jumpPromise
    }
    if (this.loadingOlder) return Promise.resolve()
    this.jumpTargetSeq = seq
    this.loadingOlder = true
    this.notifier.markDirty()
    const generation = this.openGeneration
    this.jumpPromise = (async () => {
      try {
        while (
          this.hasMore
          && this.jumpTargetSeq !== null
          && this.baseSeq > this.jumpTargetSeq
        ) {
          if (generation !== this.openGeneration) return
          const before = this.baseSeq
          await this.prependHistoryPage(JUMP_PAGE_MESSAGES)
          // No-progress guard: an empty or dropped page must end the loop.
          if (this.baseSeq >= before) return
        }
      } catch (error) {
        console.error('[web-runtime] loadThrough failed:', error)
      } finally {
        this.jumpTargetSeq = null
        this.jumpPromise = null
        this.loadingOlder = false
        this.notifier.markDirty()
      }
    })()
    return this.jumpPromise
  }

  /**
   * Pull one earlier history page and prepend it. Caller owns `loadingOlder`.
   * Fail-soft: bad continuity or empty pages update hasMore without throwing.
   */
  private async prependHistoryPage(maxMessages: number): Promise<void> {
    const { result } = await this.history({ beforeSeq: this.baseSeq, maxMessages })
    if (!result.ok) return // keep the window as-is; do not overwrite openError
    const older = result.value.events
    if (older.length === 0) {
      this.hasMore = result.value.hasMore && this.baseSeq > 1
      this.conversation.prepend([], this.hasMore)
      return
    }
    const tail = older[older.length - 1]
    if (tail === undefined || tail.event.seq + 1 !== this.baseSeq) {
      console.error(`[web-runtime] history page discontinuous: tail seq ${tail?.event.seq} vs baseSeq ${this.baseSeq}`)
      this.hasMore = false
      this.conversation.prepend([], false)
      return
    }
    this.events = [...older.map(e => e.event), ...this.events]
    this.views = [...older.map(e => e.view), ...this.views]
    /* v8 ignore next -- the ?? arm needs older[0] undefined, but the empty-page branch above already returned. */
    this.baseSeq = older[0]?.event.seq ?? this.baseSeq
    this.hasMore = result.value.hasMore && this.baseSeq > 1
    this.conversation.prepend(older.map(conversationInput), this.hasMore)
  }

  /** Reconnect rebuild (manager calls this on onConnected for instances that were opened):
   *  reset the window and rerun open; pending waits for the baseline replay. Invalidates any
   *  in-flight open first — its history request rode the dead connection and must not settle
   *  the fresh generation into 'error'. */
  async resync(): Promise<void> {
    // The queue mirror is NOT cleared here: onConnected (which drives resync)
    // races the mux frames — the fresh generation's baseline may have landed
    // already, and the host never resends it. The mirror re-baselines on the
    // session/subscribed frame instead (same stream as the queue snapshot
    // that follows it, so ordering is guaranteed).
    if (this.openState === 'cold') return // never opened: no window to rebuild (doOpen flips to 'loading' synchronously, so cold implies no in-flight open)
    this.openGeneration++
    this.openPromise = null
    this.openState = 'cold'
    this.openError = null
    this.events = []
    this.views = []
    this.baseSeq = 0
    // Superseded, not settled: the baseline replay re-sends still-pending requested frames verbatim
    // (same rpcId), re-minting fresh waits; a stale reference's respond() still reaches the host.
    this.pending.clear()
    this.pendingRev++
    this.subscribedLastSeq = null
    this.rejectLiveThroughSeq = null
    this.liveBuffer = []
    this.deferredStreamAppends = []
    this.notifier.markDirty()
    await this.open()
  }

  /**
   * Face truncate `beforeSeq` is a durable log offset; chat nodes carry mux
   * seq. See {@link mapExclusiveBeforeSeq}.
   */
  exclusiveBeforeSeqForWireSeq(wireSeq: number): number {
    return mapExclusiveBeforeSeq({
      wireSeq,
      eventSeqs: this.events.map((event) => event.seq),
      hasMore: this.hasMore,
      baseSeq: this.baseSeq,
    })
  }

  /**
   * Durable 0-based offset for `this.events[i]` (Face `eventCount` / beforeSeq
   * clock). Mux seq stays monotonic across truncate — never compare mux to
   * `eventCount` for the cut itself.
   */
  private durableIndexAt(i: number): number {
    if (!this.hasMore || this.baseSeq <= 1) return i
    return Math.max(0, (this.baseSeq - 1) + i)
  }

  /**
   * Apply an in-place Host truncate to the local window without flipping
   * `openState` to loading (regenerate / edit-resubmit must not empty-flash).
   *
   * `eventCount` is the durable log length after the cut. Keep a contiguous
   * durable prefix by array / baseSeq offset — not `event.seq <= eventCount`
   * (mux jumps after a prior truncate; that comparison wiped the chat and
   * reblanked the row into a fake 「新会话」). Returns false when the kept
   * prefix is not in the loaded window (caller falls back to {@link resync}).
   */
  applyTruncateCut(eventCount: number): boolean {
    if (this.openState !== 'open') return false
    const kept = Math.max(0, Math.floor(eventCount))
    const firstDurable = this.events.length === 0 ? 0 : this.durableIndexAt(0)
    // Entire loaded window sits after a *non-empty* kept prefix — need a full
    // rebuild to paint history that lives only outside the window. kept=0
    // (delete the opener / wipe the log) is a valid empty prefix: cutting in
    // place must succeed, or late mux frames resurrect the deleted tail.
    const missWindow = kept > 0 && this.events.length > 0 && firstDurable >= kept

    let cutIndex = this.events.length
    if (missWindow) {
      // Nothing in this page is kept — barrier must reject the whole window.
      cutIndex = 0
    } else {
      for (let i = 0; i < this.events.length; i++) {
        if (this.durableIndexAt(i) >= kept) {
          cutIndex = i
          break
        }
      }
    }

    const keptMuxCeiling = cutIndex === 0
      ? 0
      : (this.events[cutIndex - 1]?.seq ?? 0)

    // Arm ghost barrier + clear chrome *before* any early return: resync
    // fallback must not revive cancelled-tail mux / stale queue dock rows.
    this.armPostTruncateIdle(keptMuxCeiling)

    if (missWindow) return false

    if (cutIndex < this.events.length) {
      const keptEvents = this.events.slice(0, cutIndex)
      const keptViews = this.views.slice(0, cutIndex)
      this.events = keptEvents
      this.views = keptViews
      this.baseSeq = keptEvents[0]?.seq ?? 0
      this.conversation.replaceWindow(
        keptEvents.map((event, i) => ({ event, view: keptViews[i] })),
        this.hasMore,
      )
    }
    this.reblankIfTruncateEmptiedChat()
    this.notifier.markDirty()
    return true
  }

  /**
   * After Face truncate: drop cancelled-tail mux, clear Stop/queue/pending
   * chrome, and park the next beginSubmission as transcript.
   *
   * @param keptMuxCeiling - max mux seq among rows that stay (0 when wiped).
   *   Late frames with `seq <= rejectThrough` and above this ceiling are ghosts.
   */
  private armPostTruncateIdle(keptMuxCeiling: number): void {
    let rejectThrough = keptMuxCeiling
    const bumpReject = (seq: number): void => {
      if (seq > rejectThrough) rejectThrough = seq
    }
    const tail = this.windowTailSeq()
    if (tail !== null) bumpReject(tail)
    if (this.subscribedLastSeq !== null) bumpReject(this.subscribedLastSeq)
    for (const item of this.liveBuffer) bumpReject(item.event.seq)
    for (const item of this.deferredStreamAppends) bumpReject(item.event.seq)
    this.rejectLiveThroughSeq = rejectThrough > keptMuxCeiling ? rejectThrough : null

    this.deferredStreamAppends = this.deferredStreamAppends.filter(
      item => item.event.seq <= keptMuxCeiling,
    )
    this.liveBuffer = this.liveBuffer.filter(item => item.event.seq <= keptMuxCeiling)
    if (this.subscribedLastSeq !== null && this.subscribedLastSeq > keptMuxCeiling) {
      this.subscribedLastSeq = keptMuxCeiling
    }

    if (this.running) this.handleRunning(false)
    if (this.queueMirror.reset()) this.notifier.markDirty()
    this.hostQueuedRpcIds.clear()
    if (this.pending.size > 0) {
      this.pending.clear()
      this.pendingRev++
    }
    for (const submission of [...this.pendingSubmissions]) {
      this.retireFailedSubmission(submission.requestId)
    }
  }

  /**
   * Delete-opener / wipe: no speech left in the window → Hero blank again.
   * Setup-only rows (permission / sandbox / orphan-stripped presets) do not
   * count as conversation content.
   */
  private reblankIfTruncateEmptiedChat(): void {
    const hasSpeech = this.events.some(event =>
      event.type === 'turn/start'
      || event.type === 'command/run'
      || event.type === 'user/message',
    )
    if (hasSpeech) return
    if (this.blankBit && !this.promptAttempted && !this.firstPromptPendingTurn) return
    this.blankBit = true
    this.promptAttempted = false
    this.firstPromptPendingTurn = false
    this.options.onReblank?.(this)
  }

  /**
   * Reseal projection rows from a post-truncate Host baseline without
   * replacing the chat window (companion to {@link applyTruncateCut}).
   * Prefer the baseline returned by `session.truncate`; fall back to a
   * one-row history pull only when the Host omitted it.
   */
  async resealProjectionsAfterTruncate(
    baseline?: { asOfSeq: number; values: Record<string, unknown> },
  ): Promise<void> {
    try {
      if (baseline !== undefined) {
        this.projections.reseal(baseline)
        this.notifier.markDirty()
        return
      }
      const { result } = await this.history({ maxMessages: 1 })
      if (!result.ok) return
      if (result.value.projections !== undefined) {
        this.projections.reseal(result.value.projections)
      } else {
        const last = this.windowTailSeq()
        if (last !== null) {
          this.projections.truncate(last)
        } else {
          // Wipe-to-empty: no kept tail and Host omitted the baseline — drop
          // title / turn chrome so DocumentTitle and list rows reblank.
          this.projections.clear()
        }
      }
      this.notifier.markDirty()
    } catch {
      // Best-effort; next open/resync repairs projections.
    }
  }

  // ---- Subscription API (useSyncExternalStore direct wiring) ----

  /**
   * uSES subscription entry.
   * @param listener - change callback.
   * @returns the unsubscribe function.
   */
  subscribe(listener: () => void): () => void {
    return this.notifier.subscribe(listener)
  }

  /**
   * Cached conversation snapshot (rebuilt lazily when dirty with no listeners).
   * @returns the cached reference (stable until the next flush).
   */
  getSnapshot(): ConversationSnapshot {
    this.notifier.ensureFresh()
    return this.snapshotCache
  }

  // ---- Manager-only entry points (@internal; never called by the UI) ----

  /**
   * Mux frame arrival (the dispatch switch).
   * @param rpcId - the frame envelope id (the respond backfill key for requested frames).
   * @param frame - the routed frame.
   */
  handleMuxEnvelope(rpcId: RpcId, frame: MuxFrame): void {
    switch (frame.type) {
      case 'session/event': {
        this.acceptLiveEvent(frame.event, frame.view)
        return
      }
      case 'session/queue': {
        this.queueMirror.replace(frame.items)
        this.observeSubmissionQueue()
        this.handoffDroppedQueueSubmissions()
        this.retireOrphanSubmissions()
        this.notifier.markDirty()
        return
      }
      case 'session/subscribed': {
        this.subscribedLastSeq = frame.lastSeq
        // New mux-generation baseline: the host pushes this session's queue
        // snapshot AFTER the subscribed frame on the same stream, so the
        // stale mirror clears here — race-free against onConnected/resync
        // timing (clearing there could wipe a baseline that already landed).
        // Drop prior-generation Host queue ids so orphan cleanup after the
        // new baseline can retire echoes the restarted Host no longer owns.
        this.hostQueuedRpcIds.clear()
        if (this.queueMirror.reset()) this.notifier.markDirty()
        return
      }
      case 'approval/requested': {
        const { type: _type, sessionId: _sid, ...payload } = frame
        this.mint(new PendingWait('approval', rpcId, this.sessionId, payload, m => this.api.respond(m)))
        this.notifier.markDirty()
        return
      }
      case 'approval/resolved': {
        for (const item of this.pending.values()) {
          if (item.kind === 'approval' && item.payload.approvalId === frame.approvalId) this.settle(item)
        }
        this.notifier.markDirty()
        return
      }
      case 'question/requested': {
        const { type: _type, sessionId: _sid, ...payload } = frame
        this.mint(new PendingWait('question', rpcId, this.sessionId, payload, m => this.api.respond(m)))
        this.notifier.markDirty()
        return
      }
      case 'question/resolved': {
        const item = this.pending.get(`q:${frame.questionRpcId}`)
        if (item !== undefined) this.settle(item)
        this.notifier.markDirty()
        return
      }
      default:
        return // stream/error never reaches Session (Controller converges it); unknown frames ignored (documented default)
    }
  }

  /**
   * Running-bit relay from the host stream (list entry and snapshot stay consistent).
   * @param running - the new running state.
   */
  handleRunning(running: boolean): void {
    // Turn-start conversion: a blank session never runs, so the first
    // running:true proves another side's first message landed.
    if (running && this.blankBit) this.engageFromContent()
    if (running) this.firstPromptPendingTurn = false
    if (this.running === running) return
    this.running = running
    this.notifier.markDirty()
  }

  /**
   * Soft-detach wait dock from `host/session-wait-yield` (independent of running).
   * @param active - live wait meta, or null to hide 「停止等待」.
   */
  handleWaitYield(active: ConversationSnapshot['waitYield']): void {
    const same = this.waitYieldActive === null && active === null
      || (this.waitYieldActive !== null && active !== null
        && this.waitYieldActive.kind === active.kind
        && this.waitYieldActive.label === active.label
        && this.waitYieldActive.count === active.count)
    if (same) return
    this.waitYieldActive = active
    this.notifier.markDirty()
  }

  /**
   * Install or clear the catalog-discovered transport address. A changed
   * address rebuilds an already-open window through its new history route.
   * @param address - direct parent/child address, or undefined for ordinary transport.
   * @param parentAvailable - latest exact-parent availability hint.
   */
  configureSubagent(address: SubagentAddress | undefined, parentAvailable = false): void {
    const same = this.address?.parentSessionId === address?.parentSessionId
      && this.address?.childSessionId === address?.childSessionId
      && this.address?.mode === address?.mode
    this.address = address
    this.parentAvailable = parentAvailable
    if (!same && this.openState !== 'cold') void this.resync()
    else this.notifier.markDirty()
  }

  /**
   * Update only the parent availability hint from a catalog refresh.
   * @param available - whether the exact direct parent is live.
   */
  handleSubagentParentAvailable(available: boolean): void {
    if (this.parentAvailable === available) return
    this.parentAvailable = available
    this.notifier.markDirty()
  }

  /**
   * Blank-bit relay from the authoritative summary source (list baseline and
   * the session-added frame). Monotone: once any signal (local first send,
   * slash command, running flip, an earlier summary) cleared it, a stale true
   * never re-blanks.
   * @param blank - the summary's derived empty-log bit.
   */
  handleBlank(blank: boolean): void {
    if (blank === this.blankBit) return
    // Once content engaged the session, host list lag must not hide it again.
    if (blank && !this.blankBit) return
    if (blank && (this.promptAttempted || this.running)) return
    this.blankBit = blank
    this.notifier.markDirty()
  }

  /**
   * Local composer draft text mirrored from the input shell. Crossing into or
   * out of emptiness notifies the manager so a blank New Session with unsent
   * text stays on the sidebar after navigation away.
   */
  get draft(): string {
    return this.draftText
  }

  /**
   * Mirror the composer draft (see {@link ISession.setDraft}).
   * @param draft - current composer text; empty clears the sidebar bit.
   */
  setDraft(draft: string): void {
    if (draft === this.draftText) return
    const wasEmpty = this.draftText === ''
    const nowEmpty = draft === ''
    this.draftText = draft
    if (wasEmpty !== nowEmpty) this.options.onDraftChange?.(this)
  }

  /**
   * Leave the Hero blank pool after durable content (accepted prompt or
   * slash `command/run`) without waiting for the next list pull.
   */
  private engageFromContent(): void {
    if (!this.blankBit) return
    this.blankBit = false
    this.options.onEngaged?.(this)
    this.notifier.markDirty()
  }

  /** host/session-removed relay: flag the snapshot (instance survives — resident-instance rule). */
  handleRemoved(): void {
    this.removed = true
    this.notifier.markDirty()
  }

  /**
   * host/agent-error relay: the only outlet for live failures with no turn position.
   * @param message - the stringified error.
   */
  handleAgentError(message: string): void {
    this.lastAgentError = message
    this.notifier.markDirty()
  }

  /** Retire unsettled echoes so owners can restore or release browser resources. */
  dispose(): void {
    if (this.submissionTtlTimer !== null) {
      clearTimeout(this.submissionTtlTimer)
      this.submissionTtlTimer = null
    }
    for (const requestId of [...this.submissionSettlements.keys()]) {
      this.retireFailedSubmission(requestId)
    }
  }

  /** Rebuild the current window after a low-frequency Definition or view registration change. */
  rebuildConversationRegistry(): void {
    this.scheduleConversation(this.conversation.rebuildRegistry())
  }

  // ---- Private ----

  /** Requested-frame arrival: the wait enters the pending map under its own key. */
  private mint(wait: PendingInteraction): void {
    this.pending.set(wait.key, wait)
    this.pendingRev++
  }

  /** Authoritative resolved-frame settlement: mark, then drop from the pending map. */
  private settle(wait: PendingInteraction): void {
    wait.markSettled()
    this.pending.delete(wait.key)
    this.pendingRev++
  }

  /** @param generation - openGeneration at launch; every await re-checks it and a stale pass
   *  drops all writes (resync superseded this open — its outcome belongs to a dead connection). */
  private async doOpen(generation: number): Promise<void> {
    this.openState = 'loading'
    this.openError = null
    this.notifier.markDirty()
    try {
      let { result } = await this.history({ maxMessages: PAGE_MESSAGES })
      if (generation !== this.openGeneration) return
      if (!result.ok) {
        this.openState = 'error'
        this.openError = result.error
        return
      }
      this.installWindow(result.value.events, result.value.hasMore, result.value.projections)
      // Gap detection: baseline past the window tail and liveBuffer did not cover it -> pull the tail page once more.
      const tailSeq = this.windowTailSeq()
      if (this.subscribedLastSeq !== null && tailSeq !== null && this.subscribedLastSeq > tailSeq) {
        result = (await this.history({ maxMessages: PAGE_MESSAGES })).result
        if (generation !== this.openGeneration) return
        if (result.ok) this.installWindow(result.value.events, result.value.hasMore, result.value.projections)
      }
      this.openState = 'open'
    } catch (error) {
      if (generation !== this.openGeneration) return
      this.openState = 'error'
      const folded = transportError<never>(error)
      /* v8 ignore next -- the `? null` arm is unreachable: transportError always returns ok:false. */
      this.openError = folded.ok ? null : folded.error
    } finally {
      if (generation === this.openGeneration) this.notifier.markDirty()
    }
  }

  /** Install the history window + stitch the liveBuffer (seq is the sole dedup key).
   *  Stitching MUST NOT route through acceptLiveEvent: openState is still 'loading' here
   *  (doOpen flips it after install), so recursing would push every buffered event straight
   *  back into liveBuffer where nothing ever drains it — a silent drop loop.
   *  A carried projections block seeds the value store (higher seq wins, so a stale
   *  baseline cannot overwrite a newer push frame); the window events themselves are
   *  never folded — the host is the only computation site. */
  private installWindow(entries: HistoryEntry[], hasMore: boolean, projections?: ProjectionsBaseline): void {
    this.events = entries.map(e => e.event)
    this.views = entries.map(e => e.view)
    this.baseSeq = this.events[0]?.seq ?? 0
    this.hasMore = hasMore && this.baseSeq > 1
    // Window replace invalidates any coalesced live tail — stitch via appendLive.
    this.deferredStreamAppends = []
    if (this.events.some(event => event.type === 'turn/start')) this.firstPromptPendingTurn = false
    if (this.blankBit && this.events.some(event =>
      event.type === 'turn/start' || event.type === 'command/run')) {
      this.engageFromContent()
    }
    this.conversation.replaceWindow(entries.map(conversationInput), hasMore)
    if (projections !== undefined) this.projections.seed(projections)
    // History rows skip appendLive — still retire local echoes / Host queue
    // ghosts that match durable stamps (reconnect: durable already in log,
    // echo still pending → twin 「插队中」 until TTL without this sweep).
    for (const event of this.events) {
      if (event.type !== 'user/message') continue
      this.queueMirror.acceptDurable(event)
      this.observeSubmissionEvent(event)
    }
    const buffered = this.liveBuffer
    this.liveBuffer = []
    for (const item of buffered) this.appendLive(item.event, item.view)
    // Truncate → resync fallback: restore Hero when the rebuilt window has no speech.
    if (this.rejectLiveThroughSeq !== null) this.reblankIfTruncateEmptiedChat()
    this.notifier.markDirty()
  }

  /**
   * Apply coalesced token deltas into the conversation assembler (events[] already
   * holds them for seq continuity). Merges same-run deltas into one append so one
   * paint does O(runs) `matchInput` work instead of O(chunks).
   *
   * The whole batch lands in one paint. This used to stop after a 8ms time slice
   * and hand the remainder to the next frame, which is what let the assembler
   * fall permanently behind a fast model: the drain could not outrun the arrival
   * rate, so the transcript kept typing after Host had already settled and every
   * click waited behind the backlog. DSH has no slice; a merged batch of token
   * deltas is one string concat plus one assembler pass, which is cheaper than
   * the scheduling it needed.
   */
  private drainDeferredStreamAppends(): void {
    if (this.deferredStreamAppends.length === 0) return
    const batch = this.deferredStreamAppends
    this.deferredStreamAppends = []
    for (const item of mergeDeferredStreamBatch(batch)) {
      this.queueMirror.acceptDurable(item.event)
      this.conversation.append({ event: item.event, view: item.view })
      this.observeSubmissionEvent(item.event)
    }
  }

  /** Seq-guarded append shared by stitching and the open-state live path. */
  private appendLive(event: SessionEvent, view?: ToolEventView): ConversationPublication {
    const tailSeq = this.windowTailSeq()
    if (tailSeq !== null && event.seq <= tailSeq) return 'none' // replay overlap, drop
    this.events.push(event)
    this.views.push(view)
    if (event.type === 'turn/start') this.firstPromptPendingTurn = false
    if (event.type === 'command/run' || event.type === 'turn/start') this.engageFromContent()
    // Mux-only carriers (Desktop SSE) never see host/session-status; arm/clear
    // running from the durable turn envelope so Stop and queue placement work.
    if (event.type === 'turn/start') this.handleRunning(true)
    if (event.type === 'turn/end') {
      // Keep Stop / waiting chrome armed while Host still has (or we still
      // project) follow-up work — clearing here left a false idle between
      // turn/end and the next turn/start while the inbox drained.
      if (!this.hasFollowUpWork()) this.handleRunning(false)
    }
    const queueChanged = this.queueMirror.acceptDurable(event)
    const publication = this.conversation.append({ event, view })
    // After the feed append: schedule echo retirement one frame later so the
    // durable node is renderable in the same paint the echo leaves.
    this.observeSubmissionEvent(event)
    return queueChanged ? 'immediate' : publication
  }

  /** Land a live session/event (open/repair in flight -> buffer; overlapping seq -> drop;
   *  a seq gap -> buffer + tail-page repull instead of appending a hole (a gap is an
   *  expected reconnect-window artifact, repaired by refetch). The window stays one contiguous
   *  raw range, which lets Conversation Definitions correlate every recorded event between its
   *  ends and lets a compaction checkpoint resolve its cited summary event. */
  private acceptLiveEvent(event: SessionEvent, view?: ToolEventView): void {
    // Truncate barrier: ignore cancelled-tail frames that race past the cut.
    // Face keeps a monotonic mux clock, so the first post-cut admit often
    // jumps above `kept + 1` — that is not a reconnect hole; append it.
    let postTruncateJump = false
    if (this.rejectLiveThroughSeq !== null && event.seq > 0) {
      if (event.seq <= this.rejectLiveThroughSeq) {
        const keptTail = this.windowTailSeq() ?? 0
        if (event.seq > keptTail) return
      } else {
        this.rejectLiveThroughSeq = null
        postTruncateJump = true
      }
    }
    if (this.openState === 'loading' || this.stitching) {
      this.liveBuffer.push({ event, view })
      return
    }
    if (this.openState !== 'open') return // cold/error: no window upkeep (history fully backfills on open)
    const tailSeq = this.windowTailSeq()
    if (tailSeq !== null && event.seq > tailSeq + 1 && !postTruncateJump) {
      this.liveBuffer.push({ event, view })
      void this.repairGap()
      return
    }
    // Coalesce token deltas: keep seq contiguous in events[], defer assembler
    // matchInput until the next stream paint (or the next structural event).
    if (isStreamCoalescableChunk(event)) {
      if (tailSeq !== null && event.seq <= tailSeq) return
      this.events.push(event)
      this.views.push(view)
      this.deferredStreamAppends.push({ event, view })
      this.notifier.markFrameDirty()
      return
    }
    // Structural events must see every prior coalesced chunk before append.
    this.drainDeferredStreamAppends()
    this.scheduleConversation(this.appendLive(event, view))
  }

  /** Route assembler cadence into the Session's existing microtask/RAF notifier. */
  private scheduleConversation(publication: ConversationPublication): void {
    if (publication === 'immediate') this.notifier.markDirty()
    else if (publication === 'animation-frame') this.notifier.markFrameDirty()
  }

  /** Resync-lite: repull the tail page and stitch the liveBuffer through the shared
   *  installWindow path. No openState transition — the UI keeps the current window (no loading
   *  flash); events arriving meanwhile detour to liveBuffer via the stitching flag. */
  private async repairGap(): Promise<void> {
    /* v8 ignore next -- re-entry guard: acceptLiveEvent already detours to liveBuffer while stitching, so no second call reaches here. */
    if (this.stitching) return
    this.stitching = true
    const generation = this.openGeneration
    try {
      const { result } = await this.history({ maxMessages: PAGE_MESSAGES })
      // Failure or superseded by a full resync: drop — the resync path rebuilds and clears the buffer itself.
      if (result.ok && generation === this.openGeneration && this.openState === 'open') {
        this.installWindow(result.value.events, result.value.hasMore, result.value.projections)
      }
    } catch (error) {
      console.error('[web-runtime] gap repair failed:', error)
    } finally {
      this.stitching = false
    }
  }

  private windowTailSeq(): number | null {
    const tail = this.events[this.events.length - 1]
    return tail === undefined ? null : tail.seq
  }

  private buildSnapshot(): ConversationSnapshot {
    if (this.pendingCache === null || this.pendingCache.rev !== this.pendingRev) {
      this.pendingCache = { rev: this.pendingRev, value: [...this.pending.values()] }
    }
    const chat = (this.conversation.snapshot('chat') as ChatSnapshot | undefined) ?? EMPTY_CHAT_SNAPSHOT
    const legacy = chat.legacy
    return {
      sessionId: this.sessionId,
      views: this.conversation,
      chat,
      nodes: legacy.nodes,
      turnTimings: legacy.turnTimings,
      turnEnds: legacy.turnEnds,
      partial: legacy.partial,
      runningCalls: legacy.runningCalls,
      pending: this.pendingCache.value,
      pendingSubmissions: this.pendingSubmissions,
      queue: this.queueMirror.snapshot(),
      running: this.running,
      waitYield: this.waitYieldActive,
      subagent: this.address === undefined
        ? null
        : { address: this.address, parentAvailable: this.parentAvailable },
      composerPhase: derivePhase(
        hasVisibleConversationContent(chat)
          || (!this.blankBit && !this.firstPromptPendingTurn)
          || this.running
          || this.pendingCache.value.length > 0,
        this.promptAttempted,
      ),
      removed: this.removed,
      openState: this.openState,
      openError: this.openError,
      hasMore: this.hasMore,
      loadingOlder: this.loadingOlder,
      promptError: this.promptError,
      blank: this.blankBit,
      lastAgentError: this.lastAgentError,
    }
  }

  /**
   * Client wire `user/message` keeps echo ids under `event.data` (Face stamps
   * `source.rpcId` / `rpcIds`). Never read top-level `event.rpcId` — that shape
   * is the durable Host log, not the mux frame the Session stores.
   */
  private echoRpcIdsFromWireEvent(event: SessionEvent): readonly string[] {
    if (event.type !== 'user/message') return []
    const data = event.data as {
      readonly source?: { readonly kind?: unknown; readonly rpcId?: unknown }
      readonly rpcId?: unknown
      readonly rpcIds?: unknown
    } | undefined
    return echoRpcIdsFromUserMessage({
      source: data?.source,
      rpcId: data?.rpcId,
      rpcIds: data?.rpcIds,
    })
  }

  /** Observe durable acceptance of a local submission echo. */
  private observeSubmissionEvent(event: SessionEvent): void {
    if (this.submissionSettlements.size === 0) return
    if (event.type !== 'user/message') return
    const ids = this.echoRpcIdsFromWireEvent(event)
    if (ids.length === 0) return
    const data = event.data as { readonly content?: unknown } | undefined
    const attachments = attachmentRefsIn(data?.content)
    for (const id of ids) {
      this.scheduleObservedRetirement(id as SessionRequestId, attachments)
    }
  }

  /**
   * Align local echo placement with the Host queue row. Do **not** retire on
   * first admit: retiring there left a hole when `session/subscribed` cleared
   * the mirror before the next baseline (echo gone, dock empty, short
   * follow-ups flash out of the transcript). ChatView / QueueDock hand off by
   * rpcId; durable `user/message` still retires via
   * {@link observeSubmissionEvent}. Host drops hand off via
   * {@link handoffDroppedQueueSubmissions}; explicit remove retires in
   * {@link updateQueue}.
   */
  private observeSubmissionQueue(): void {
    const byRpc = new Map<string, QueuedMessage>()
    const now = Date.now()
    for (const row of this.queueMirror.snapshot()) {
      if (row.rpcId === undefined) continue
      byRpc.set(row.rpcId, row)
      if (!this.hostQueuedRpcIds.has(row.rpcId)) this.hostQueuedRpcIds.set(row.rpcId, now)
    }
    if (this.pendingSubmissions.length === 0 || byRpc.size === 0) return
    let changed = false
    const next = this.pendingSubmissions.map((echo) => {
      const row = byRpc.get(echo.requestId)
      if (row === undefined) return echo
      // Host `context` rows are not a client echo surface — treat as queued.
      const placement: PendingSubmission['placement'] =
        row.placement === 'steering' ? 'steering' : 'queued'
      // Host queue text wins when non-empty (edit rewrite). Empty Host text
      // must not blank a typed echo — image+text steers briefly project that
      // and painted 「插队中」 as image-only.
      const text = preferQueueText(echo.text, row.text)
      if (echo.placement === 'transcript') {
        // Idle first-send / pause follow-ups stay in chat when Host briefly
        // lists them — they never set dockAligned. A docked echo that a false
        // FIFO handoff promoted must restore when Host re-lists the same rpcId.
        if (echo.dockAligned !== true) return echo
        changed = true
        return { ...echo, placement, dockAligned: true as const, text }
      }
      if (echo.placement === placement && echo.dockAligned === true && echo.text === text) {
        return echo
      }
      changed = true
      return { ...echo, placement, dockAligned: true as const, text }
    })
    if (!changed) return
    this.pendingSubmissions = next
  }

  /** Align one local echo's text with a Host-accepted queue edit. */
  private patchSubmissionText(requestId: SessionRequestId, text: string): void {
    let changed = false
    const next = this.pendingSubmissions.map((echo) => {
      if (echo.requestId !== requestId || echo.text === text) return echo
      changed = true
      return { ...echo, text }
    })
    if (!changed) return
    this.pendingSubmissions = next
    this.notifier.markDirty()
  }

  /**
   * When Host drops a previously-seen queued / steering row (FIFO claim or
   * promote into the running step), promote the local echo to `transcript`
   * so ChatView keeps painting until durable `user/message` retires it —
   * and so the「插队中」chrome does not outlive admission. Do **not** retire
   * here: that left a claim→durable hole. Explicit user delete retires via
   * {@link updateQueue}. Pre-admit echoes (never seen on Host this mux
   * generation) are untouched; `session/subscribed` clears
   * {@link hostQueuedRpcIds} so a later empty baseline can orphan them.
   */
  private handoffDroppedQueueSubmissions(): void {
    if (this.pendingSubmissions.length === 0 || this.hostQueuedRpcIds.size === 0) return
    const present = new Set<string>()
    for (const row of this.queueMirror.snapshot()) {
      if (row.rpcId !== undefined) present.add(row.rpcId)
    }
    let changed = false
    const next = this.pendingSubmissions.map((echo) => {
      if (echo.placement !== 'queued' && echo.placement !== 'steering') return echo
      if (!this.hostQueuedRpcIds.has(echo.requestId) || present.has(echo.requestId)) {
        return echo
      }
      changed = true
      // Keep dockAligned so a later Host re-list can restore (false handoff).
      return { ...echo, placement: 'transcript' as const, dockAligned: true as const }
    })
    if (!changed) return
    this.pendingSubmissions = next
  }

  /** Host queue or local steer/queue echoes still pending after a turn. */
  private hasFollowUpWork(): boolean {
    if (this.queueMirror.snapshot().length > 0) return true
    return this.pendingSubmissions.some(echo => (
      echo.placement === 'queued' || echo.placement === 'steering'
    ))
  }

  /**
   * After a Host `session/queue` baseline: drop local echoes that Host will
   * never claim — accepted prompt, not awaiting Host, rpcId absent from the
   * live queue, from this mux-generation `hostQueuedRpcIds` (FIFO claim→
   * transcript handoff still pending durable), and from durable
   * `user/message` stamps. Typical after Host restart while Desktop kept
   * pre-restart echoes.
   */
  private retireOrphanSubmissions(): void {
    if (this.pendingSubmissions.length === 0) return
    const now = Date.now()
    const hostRpcs = new Set<string>()
    for (const row of this.queueMirror.snapshot()) {
      if (row.rpcId !== undefined) hostRpcs.add(row.rpcId)
    }
    const durableRpcs = new Set<string>()
    for (const event of this.events) {
      for (const id of this.echoRpcIdsFromWireEvent(event)) durableRpcs.add(id)
    }
    for (const echo of [...this.pendingSubmissions]) {
      const settlement = this.submissionSettlements.get(echo.requestId)
      if (settlement === undefined || settlement.retiring) continue
      if (settlement.awaitingHost || !settlement.accepted) continue
      if (hostRpcs.has(echo.requestId) || durableRpcs.has(echo.requestId)) continue
      // Still in this mux generation's Host-queue memory within the grace
      // window: FIFO claim handed the echo to transcript; wait for durable
      // `user/message`. Past grace, Host never stamped this echo — retire.
      const queuedAt = this.hostQueuedRpcIds.get(echo.requestId)
      if (queuedAt !== undefined && now - queuedAt < HOST_QUEUE_GRACE_MS) continue
      this.retireFailedSubmission(echo.requestId)
    }
  }

  /**
   * Schedule one out-of-band TTL sweep at the soonest settlement expiry.
   * Safe from beginSubmission / the sweep itself; never from Notifier rebuild.
   */
  private armSubmissionTtlCheck(delayMs?: number): void {
    if (this.submissionSettlements.size === 0) return
    const wait = Math.max(1, delayMs ?? SUBMISSION_TTL_MS)
    if (this.submissionTtlTimer !== null) return
    this.submissionTtlTimer = setTimeout(() => {
      this.submissionTtlTimer = null
      this.expireStaleSubmissions()
    }, wait)
  }

  /**
   * Last-resort TTL: drop accepted echoes that never received a durable stamp
   * (Host restart mid-handoff, coalesced rpcIds, missed rewrite). Runs on a
   * dedicated timeout — not inside snapshot rebuild — so pending settlements
   * cannot destabilize getSnapshot for React uSES.
   */
  private expireStaleSubmissions(): void {
    if (this.submissionSettlements.size === 0) return
    const now = Date.now()
    let soonestRemaining: number | null = null
    for (const [requestId, settlement] of this.submissionSettlements) {
      if (settlement.retiring) continue
      const age = now - settlement.mintedAt
      if (age < SUBMISSION_TTL_MS) {
        const remaining = SUBMISSION_TTL_MS - age
        soonestRemaining = soonestRemaining === null
          ? remaining
          : Math.min(soonestRemaining, remaining)
        continue
      }
      // Still awaiting Host admit — leave it; transport abort paths retire it.
      if (settlement.awaitingHost && !settlement.accepted) continue
      this.retireFailedSubmission(requestId)
    }
    if (soonestRemaining !== null) this.armSubmissionTtlCheck(soonestRemaining)
  }

  /**
   * Latch one observed settlement and remove the echo an animation frame later
   * so the durable node is paint-ready before the echo leaves the snapshot.
   */
  private scheduleObservedRetirement(
    requestId: SessionRequestId,
    attachments: readonly (ImageAttachmentRef | FileAttachmentRef)[],
  ): void {
    const settlement = this.submissionSettlements.get(requestId)
    if (settlement === undefined || settlement.retiring) return
    settlement.retiring = true
    scheduleFrame(() => { this.finishSubmission(requestId, { reason: 'observed', attachments }) })
  }

  /** Remove one unsettled echo immediately (prompt rejection, abort, or disposal). */
  private retireFailedSubmission(requestId: SessionRequestId): void {
    const settlement = this.submissionSettlements.get(requestId)
    if (settlement === undefined || settlement.retiring) return
    settlement.retiring = true
    this.finishSubmission(requestId, { reason: 'failed' })
  }

  /** Single removal point: drop the echo, publish, then notify the owner. */
  private finishSubmission(requestId: SessionRequestId, retirement: PendingSubmissionRetirement): void {
    const settlement = this.submissionSettlements.get(requestId)
    /* v8 ignore next -- retiring latches before every schedule, so one settlement never finishes twice. */
    if (settlement === undefined) return
    this.submissionSettlements.delete(requestId)
    this.hostQueuedRpcIds.delete(requestId)
    this.pendingSubmissions = this.pendingSubmissions.filter(echo => echo.requestId !== requestId)
    this.notifier.markDirty()
    settlement.onRetire?.(retirement)
  }

  /** Select ordinary or addressed history transport from the stored browser fact. */
  private history(payload: { beforeSeq?: number; maxMessages?: number }): Promise<RpcResponse<{
    events: HistoryEntry[]
    hasMore: boolean
    projections?: ProjectionsBaseline
  }>> {
    return this.address === undefined
      ? this.api.sessions.history({ sessionId: this.sessionId, ...payload })
      : this.api.subagents.history({ ...this.address, ...payload })
  }
}

/** Convert one wire history row into the assembler's transport-neutral input. */
function conversationInput(entry: HistoryEntry): ConversationEventInput {
  return { event: entry.event, view: entry.view }
}

/** Any durable Chat Node (including slash-command cards) activates the conversation. */
function hasVisibleConversationContent(chat: ChatSnapshot): boolean {
  return chat.order.length > 0
}

/** Run one callback on the next animation frame, or a macrotask where no frame clock exists. */
function scheduleFrame(fn: () => void): void {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { fn() })
  else setTimeout(fn, 0)
}

/**
 * Live token deltas that Definitions publish at animation-frame cadence.
 * Usage/finish/block-start stay on the immediate append path.
 */
function isStreamCoalescableChunk(event: SessionEvent): boolean {
  return event.type === 'assistant/chunk' && isTokenDelta(event.data.chunk)
}

type DeferredStreamItem = { event: SessionEvent; view: ToolEventView | undefined }

/**
 * Fold consecutive same-run token deltas so one paint does O(runs) matchInput
 * work instead of O(chunks). events[] already retained every seq for the log.
 */
function mergeDeferredStreamBatch(
  batch: readonly DeferredStreamItem[],
): DeferredStreamItem[] {
  if (batch.length <= 1) return [...batch]
  const out: DeferredStreamItem[] = []
  let open: DeferredStreamItem | null = null
  let openKey: string | null = null
  for (const item of batch) {
    const key = streamChunkRunKey(item.event)
    if (key === null || open === null || key !== openKey) {
      if (open !== null) out.push(open)
      open = item
      openKey = key
      continue
    }
    open = { event: mergeStreamChunkEvents(open.event, item.event), view: item.view ?? open.view }
  }
  if (open !== null) out.push(open)
  return out
}

/** Same-run key for text / reasoning / tool-call deltas; null = do not merge. */
function streamChunkRunKey(event: SessionEvent): string | null {
  if (event.type !== 'assistant/chunk') return null
  const { turn, step, chunk } = event.data
  if (chunk.type === 'text-delta') return `text:${turn}:${step}:${chunk.index}`
  if (chunk.type === 'reasoning-delta') return `reasoning:${turn}:${step}:${chunk.index}`
  if (chunk.type === 'tool-call-delta') {
    return `tool:${turn}:${step}:${chunk.index}:${String(chunk.id)}`
  }
  return null
}

/** Merge two same-run deltas; keep the later seq so the assembler window advances. */
function mergeStreamChunkEvents(head: SessionEvent, next: SessionEvent): SessionEvent {
  if (head.type !== 'assistant/chunk' || next.type !== 'assistant/chunk') return next
  const headChunk = head.data.chunk
  const nextChunk = next.data.chunk
  if (headChunk.type === 'text-delta' && nextChunk.type === 'text-delta') {
    return {
      ...next,
      data: {
        ...next.data,
        chunk: { ...nextChunk, text: `${headChunk.text}${nextChunk.text}` },
      },
    }
  }
  if (headChunk.type === 'reasoning-delta' && nextChunk.type === 'reasoning-delta') {
    return {
      ...next,
      data: {
        ...next.data,
        chunk: { ...nextChunk, text: `${headChunk.text}${nextChunk.text}` },
      },
    }
  }
  if (headChunk.type === 'tool-call-delta' && nextChunk.type === 'tool-call-delta') {
    return {
      ...next,
      data: {
        ...next.data,
        chunk: {
          ...nextChunk,
          name: nextChunk.name ?? headChunk.name,
          argumentsDelta: `${headChunk.argumentsDelta}${nextChunk.argumentsDelta}`,
        },
      },
    }
  }
  return next
}

/** Attachment references in one structurally-read content block list, in block order. */
function attachmentRefsIn(content: unknown): readonly (ImageAttachmentRef | FileAttachmentRef)[] {
  if (!Array.isArray(content)) return []
  const refs: Array<ImageAttachmentRef | FileAttachmentRef> = []
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue
    const candidate = block as { readonly type?: unknown; readonly attachment?: unknown }
    if ((candidate.type === 'image' || candidate.type === 'file')
      && typeof candidate.attachment === 'object'
      && candidate.attachment !== null) {
      refs.push(candidate.attachment as ImageAttachmentRef | FileAttachmentRef)
    }
  }
  return refs
}

/** Flatten text blocks from a Host-accepted queue edit payload. */
function textFromQueueEditContent(
  content: Extract<QueueAction, { kind: 'edit' }>['content'],
): string {
  return content
    .filter((block): block is { readonly type: 'text'; readonly text: string } => (
      block.type === 'text' && typeof block.text === 'string'
    ))
    .map(block => block.text)
    .join('')
}

/**
 * The composerPhase judgment — the single site that knows the predicate
 * (consumers switch on the result, never re-derive). A failed first prompt
 * stays engaging until an authoritative accepted-turn, running, or pending
 * signal arrives (retry semantics — see ComposerPhase).
 * @param hasContent - authoritative non-blank activity beyond a pending first
 *   prompt, visible non-command Chat content, a running turn, or a pending interaction.
 * @param promptAttempted - a prompt was initiated on this session object.
 * @returns the derived phase.
 */
function derivePhase(hasContent: boolean, promptAttempted: boolean): ComposerPhase {
  if (hasContent) return 'active'
  return promptAttempted ? 'engaging' : 'blank'
}
