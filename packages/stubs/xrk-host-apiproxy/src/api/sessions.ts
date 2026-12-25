/**
 * sessions domain contract. Method signatures are the source of truth:
 * unary methods take the RpcRequest<P> narrow form and the impl echoes rpcId; everything
 * else references RequestPayload<'session.*'> / ResponseValue<'session.*'>.
 */

import type { MessageId } from '@xrkseek/xrk-llm/brand'
import type {
  AttachmentIdType, FileAttachmentRef, ImageAttachmentLimits, ImageAttachmentRef, ImageMediaType,
} from '@xrkseek/xrk-attachment'
import type { ContentBlock } from '@xrkseek/xrk-llm/types'
import type { SessionEvent, SessionId } from '@xrkseek/xrk-session/types'
// The pure-type outlet: api/ is browser-importable, and the package root's
// cordis Context merge (via dsh-agent) must not enter client aggregates.
import type { SessionProjectionMap } from '@xrkseek/xrk-session-projection/types'
import type { RpcId, RpcRequest, RpcResponse } from './rpc.ts'
import type { BandSnapshot, ToolEventView } from './events.ts'
import type { WorkspaceId } from './workspace.ts'

declare module '@xrkseek/xrk-session-projection/types' {
  interface SessionProjectionMap {
    /**
     * Session-list hints persisted by the projection cache. `blank: false`
     * is monotonic and may suppress a cold-log probe; `blank: true` is only a
     * checkpoint-prefix fact and must not hide a cold Session without direct
     * verification. `lastPromptAt` is the latest human-authored prompt time.
     */
    sessionListMetadata: SessionListMetadata
    /**
     * The deployment's image-intake limits: the attachments service's config
     * as this proxy enforces it at prompt admission, constant per host boot.
     * Clients pre-check count and bytes at intake and show the limits in
     * upload affordances. Key absence means no attachment service is
     * composed — clients skip the pre-check and let the host answer.
     */
    imageLimits: ImageAttachmentLimits
    /**
     * Whole-log 轮次 ladder for the chat rail: Host turns that already have a
     * human opener, with `turn/start` Face seq (loadThrough target), gapless
     * `round`, and bounded previews. Independent of a client's paged window —
     * unloaded marks jump via loadThrough. Key absence means no outline unit
     * (rail falls back to the loaded window).
     */
    turnOutline: readonly TurnOutlineEntry[]
    /**
     * Per-turn changed-files summaries (Overview `#改动` / deliverables).
     * Each row carries Face `seq` for `changes.fileDiff`. Folded on history
     * tail reopen; same-turn replace last-wins.
     */
    workspaceChanges: readonly WorkspaceChangesProjected[]
  }
}

/** One 轮次 on the wire (Face `turnOutline` view). */
export interface TurnOutlineEntry {
  /** Face wire turn number (order of first-seen turnId; starts at 1). */
  readonly turn: number
  /** Gapless 轮次 among published openers (starts at 1). Not Host `turn`. */
  readonly round: number
  /** Face seq of this turn's `turn/start` (loadThrough target). */
  readonly seq: number
  /** Bounded first-human-prompt preview. */
  readonly prompt: string
  /** Bounded final-response preview; `''` until turn/end commits assistant text. */
  readonly response: string
}

/** One turn's changed-files card on the wire (Face `workspaceChanges` view). */
export interface WorkspaceChangesProjected {
  readonly turnId: string
  readonly cwd: string
  readonly seq: number
  readonly files: readonly {
    readonly path: string
    readonly display: string
    readonly added: number
    readonly deleted: number
    readonly binary?: true
    readonly oversized?: true
  }[]
  readonly total: number
  readonly added: number
  readonly deleted: number
  readonly snapshot?: { readonly before: string; readonly after: string }
}

/** Persisted hints used to summarize a cold Session without reading a large log. */
export interface SessionListMetadata {
  /** Whether the checkpoint prefix contains no turn/start event. */
  blank: boolean
  /** Latest source.kind=user message time in the checkpoint prefix. */
  lastPromptAt: number | null
}

declare module '@xrkseek/xrk-llm' {
  interface MessageSourceMap {
    /**
     * The prompt's rpcId is passed through MessageSource into the `user/message` event
     * (the client uses it to reconcile the optimistically
     * echoed provisional message with the event stream). kind stays `'user'` — the model face
     * carries no transport vocabulary; rpcId and the optional Host-validated browser zone are
     * durable JSON fields passed back to the client with the event.
     */
    'user-rpc': { kind: 'user'; rpcId: RpcId; clientTimeZone?: string }
  }
}

/**
 * One history page entry: the raw event plus the optional host-computed render
 * intent (same semantics as the mux frame's `view` slot — a pagination-time
 * derivation, never persisted).
 */
export interface HistoryEntry {
  event: SessionEvent
  view?: ToolEventView
}

/**
 * The projection baseline riding the history tail page: one synchronous cut
 * over every registered projection unit, read from the registry's watermark
 * cache. `asOfSeq` is the seq of the last committed event every value
 * reflects — the window tail event seq (`-1` for an empty log, mirroring
 * `session/subscribed.lastSeq`), directly comparable with
 * `session/projection` frame seqs under the client's higher-seq-wins rule. A
 * key absent from `values` means the capability is absent (its domain plugin
 * is unmounted).
 */
export interface SessionProjectionsBlock {
  /** Seq of the last event the values reflect; -1 for an empty log. */
  asOfSeq: number
  /** Whole current value per registered projection key. */
  values: Partial<SessionProjectionMap>
}

/** Browser-submitted prompt content; the host promotes image/file bytes to durable references.
 * Text may set `modelOnly: true` so the reader bubble hides model-facing captions
 * (overflow @paths, attachment handles) while the model still sees them.
 */
export type PromptContentPart =
  | { type: 'text'; text: string; modelOnly?: true }
  | { type: 'image'; mediaType: ImageMediaType; data: string; name?: string; sourcePath?: string }
  /**
   * Reuse AttachmentStore bytes by id (edit-resubmit / regenerate after truncate).
   * Optional `name` re-stamps the display leaf — local image objects do not
   * persist filename metadata on read-by-id.
   */
  | { type: 'image'; attachmentId: string; name?: string }
  | { type: 'file'; data: string; name?: string; mediaType?: string; sourcePath?: string }
  | { type: 'file'; attachmentId: string }

/** Complete model selection for one session. */
export interface ModelSelection {
  /** Registered provider route. */
  provider: string
  /** Provider-owned model id. */
  model: string
  /** Adapter-owned reasoning effort; absence preserves adapter/provider default behavior. */
  reasoningEffort?: string
}

/** One adapter-owned reasoning effort displayed for an exact model route. */
export interface ModelReasoningEffort {
  /** Opaque value submitted back to the owning adapter. */
  id: string
  /** Adapter-supplied display name. */
  name: string
  /** Optional adapter-supplied description. */
  description?: string
}

/** Selectable reasoning metadata for one exact model route. */
export interface ModelReasoning {
  /** Efforts in adapter-preferred display order. */
  efforts: ModelReasoningEffort[]
  /** Adapter-configured default; absence preserves the provider default. */
  defaultEffort?: string
}

/** One model displayed inside its provider group. */
export interface ModelCatalogModel {
  /** Provider-owned model id. */
  id: string
  /** Provider-supplied display name. */
  name: string
  /** Optional provider-supplied description. */
  description?: string
  /** Declared intake modalities (e.g. text + image = multimodal). */
  inputModalities?: Array<'text' | 'image'>
  /** Exact-route reasoning metadata when the adapter exposes it. */
  reasoning?: ModelReasoning
}

/** One provider and the models it advertised successfully. */
export interface ModelProviderGroup {
  /** Provider route id used for requests. */
  id: string
  /** Provider display name. */
  name: string
  /** Models in provider-preferred order. */
  models: ModelCatalogModel[]
}

/** A provider whose asynchronous catalog lookup failed. */
export interface ModelCatalogFailure {
  /** Provider route id. */
  id: string
  /** Provider display name. */
  name: string
  /** Lookup failure diagnostic. */
  message: string
}

/** Detached model-directory snapshot for one session. */
export interface SessionModels {
  /**
   * Model selection for the session's next assembled step.
   * `null` when the Host has no routable route yet (no providers / models
   * configured) — the composer shows an empty seat instead of a Zod dump.
   */
  current: ModelSelection | null
  /**
   * Whether an adapter currently serves `current.provider`, and therefore
   * whether this session can start a turn at all. Deliberately NOT derivable
   * from `groups`: catalog membership is advisory, so a route serving a model
   * it stopped advertising is absent from the groups yet perfectly usable,
   * while a route whose adapter is gone can serve nothing. A surface that
   * blocks input must read this rather than the groups.
   * When `current` is null this is false.
   */
  routable: boolean
  /** Successfully loaded provider groups. */
  groups: ModelProviderGroup[]
  /** Provider-local failures; successful groups remain usable. */
  failures: ModelCatalogFailure[]
}

/** A client-requested mutation of one still-pending queue item. */
export type QueueAction =
  | { kind: 'edit'; content: ContentBlock[] }
  | { kind: 'remove' }
  | { kind: 'steer' }

/** One Session list entry. */
export interface SessionSummary {
  sessionId: SessionId
  /**
   * The later of creation and the latest human-authored prompt. Attached
   * Sessions fold their live log; cold Sessions use a projection-cache hint or
   * an exact small-artifact read, falling back to creation time.
   */
  updatedAt: number
  /** Status of the attached agent; always false for cold (unattached) sessions. */
  running: boolean
  /**
   * Derived conversation-not-started bit: true while no turn has run.
   * Standalone plugin events — command lifecycle
   * records, plan/mode, titles, goals — do not open a turn and therefore do
   * not clear it. Clients hide blank Sessions from lists and reuse them for
   * New Session on the same workspace. A cold Session is true only when a
   * small-artifact read verifies that no `turn/start` exists; unavailable
   * or oversized artifacts conservatively report false.
   */
  blank: boolean
  /** fork/spawn lineage (session.header.parentSession passthrough); absent for root sessions. */
  parentSessionId?: SessionId
  /** Coarse durable origin used by navigation surfaces; never proves resumability. */
  origin?: 'subagent' | 'fork'
  /** Session working directory (header.cwd passthrough); absent when unrecorded. */
  cwd?: string
  /**
   * Agent preset this session's agent was composed from (header passthrough);
   * absent when the deployment composes no presets. A surface offering a
   * switch reads this to show what the session actually runs rather than what
   * the deployment currently defaults to.
   */
  agentPreset?: string
  /**
   * Inject profile this session reads its handbook/skills under (header
   * passthrough): company / seat / sandbox-thin / sandbox-zero. The session
   * header labels what the session actually injects rather than what the
   * deployment defaults to.
   */
  injectProfile?: string
  /** Channel desk tool surface id (outsource workspace sessions only). */
  channelSurface?: string
  /** Mint template id when the desk came from a preset ball; absent for hand-minted desks. */
  channelTemplate?: string
  /** Workspace 主线 title this session is attached to; list rows prefer it over `title`. */
  mainline?: string
  /** Workspace 主线 id (`th_*`). */
  mainlineId?: string
  /** Per-session 支线: current work, not a 轮次. */
  sideline?: string
  /**
   * Roster member this session is bound to (agent-home / identity seat).
   * Survives home delete so unbound rows can stay on the Agents 未分组 lane.
   */
  memberId?: string
  /**
   * Client-local: the blank New Session still holds an unsent composer draft.
   * Never produced by Face list; the manager sets it from Session.setDraft so
   * the sidebar can keep the row visible after navigation away.
   */
  hasDraft?: boolean
  /**
   * Projection baseline for this row, with zero log loads: attached sessions
   * read the registry's live watermark cut; cold sessions read the persisted
   * projection cache's stored rows — as stale as that session's last durable
   * checkpoint (`asOfSeq` says exactly how stale), never wrong, and directly
   * seedable into the client's per-session value store under its
   * higher-seq-wins rule (a list baseline can never overwrite a newer push
   * frame). Absent when no value is available (no registry, no cache row for
   * a cold session, or a fail-soft cache read miss); a listing client treats
   * absence as "no title yet", exactly like a blank session.
   */
  projections?: SessionProjectionsBlock
}

/** One session-content search result; display metadata stays owned by `session.list`. */
export interface SessionSearchItem {
  sessionId: SessionId
  /** Plain-text excerpt around the strongest matching visible message. */
  snippet: string
}

/** One raw-log row in a `session.eventWindow` response (Face seq is 1-based). */
export interface SessionEventWindowRow {
  seq: number
  type: string
  ts: number
}

/** Bounded neighborhood around one Face seq. */
export interface SessionEventWindowValue {
  sessionId: SessionId
  seq: number
  startSeq: number
  endSeq: number
  events: SessionEventWindowRow[]
}

/** Session-domain unary methods (the map keys session.* of RpcMethodMap). */
export interface SessionsApi {
  /** Lists persisted sessions (updatedAt descending). v1 returns everything; cursor is a reserved seat, unimplemented. */
  list(request: RpcRequest<{ cursor?: string }>): Promise<RpcResponse<{ items: SessionSummary[] }>>

  /**
   * Searches the current user/assistant/steering message surface across
   * sessions visible to `list`. Results contain at most 20 sessions; when
   * `hasMore` is true, pass response `cursor` back to continue the same query.
   */
  search(
    request: RpcRequest<{ query: string; cursor?: string }>,
    signal: AbortSignal,
  ): Promise<
    RpcResponse<{ items: SessionSearchItem[]; hasMore: boolean; cursor?: string }>
  >

  /**
   * Reads a bounded raw-event neighborhood around one Face seq
   * (`before`/`after` each ≤ 50, default 3). Cold observation; does not pin
   * the session resident LRU.
   */
  eventWindow(
    request: RpcRequest<{
      sessionId: SessionId
      seq: number
      before?: number
      after?: number
    }>,
  ): Promise<RpcResponse<SessionEventWindowValue>>

  /**
   * Creates a real session and its idle agent. At most one of `workspaceId` /
   * `cwd` is accepted; an omitted project uses the Host cwd. A caller may
   * preallocate `sessionId`: retries with the same id and cwd return the same
   * session, while a different cwd fails with `session-conflict`. Workspace
   * creation attaches the session after publication; an attach failure
   * returns `workspace-attach-failed` with the published session id.
   *
   * `agentPreset` names the composition the new session's agent is built
   * from; omitted, the effective default applies — the user's stored choice
   * where one exists, else the deployment's own. The resolved id is stored on
   * the session header, so a later resume rebuilds the same agent. An unknown
   * id fails with `agent-preset-not-found`, and a preset whose composition
   * cannot be mounted fails with `agent-preset-invalid`.
   *
   * `inheritFrom` copies that session's own model selection (provider, model,
   * reasoning effort) into the new one, so a New Session opened from a session
   * the user already configured keeps the composer's pick. It is a convenience
   * copy, not a lineage link: an unknown source, or one that never pinned its
   * own selection, is ignored and the normal default resolution applies.
   */
  create(request: RpcRequest<{
    workspaceId?: WorkspaceId
    cwd?: string
    sessionId?: SessionId
    agentPreset?: string
    inheritFrom?: SessionId
    /** Top-level identity session (agent-home) or subagent spawn member. */
    memberId?: string
  }>):
  Promise<RpcResponse<{ sessionId: SessionId; agentPreset?: string }>>

  /**
   * Reads a window of history events; page boundaries align to append-origin message
   * boundaries: one page = all raw events owned by a whole number of such messages (including
   * their chunk / tool events), never cut mid-message. Model-only replacement copies consume no
   * `maxMessages`, so a compaction's `compaction/summary` record stays on the page of its replacement. The tail
   * page (beforeSeq absent) additionally carries the in-flight
   * partial — chunk events already emitted for the last unfinalized message.
   * Each entry pairs the raw SessionEvent with the host-computed view (tool events whose
   * presenter produced one, evaluated against the registry at pagination time); the client
   * rebuilds the surface from the events with the shared fold.
   * The tail page — and only the tail page — additionally carries `projections`
   * when the deployment mounts the session-projection registry: every moment
   * the client needs a fresh baseline already pulls the tail page, and
   * loadOlder (the only beforeSeq path) is the only path that never needs one.
   * A deployment without the registry serves histories without the block.
   * Reading history uses an attached Session or persistence inspection and
   * never resumes or publishes an Agent.
   */
  history(request: RpcRequest<{ sessionId: SessionId; beforeSeq?: number; maxMessages?: number }>):
  Promise<RpcResponse<{ events: HistoryEntry[]; hasMore: boolean; projections?: SessionProjectionsBlock }>>

  /**
   * Reads a fresh advisory model directory for an ordinary session. Provider
   * lookups run independently; subagents reject with `agent-busy`.
   */
  models(request: RpcRequest<{ sessionId: SessionId }>): Promise<RpcResponse<SessionModels>>

  /**
   * Selects the complete model selection for this session. Exact model metadata
   * validates an optional reasoning effort, while catalog membership remains
   * advisory. Session-backed subagents reject with `agent-busy`.
   */
  selectModel(request: RpcRequest<{
    sessionId: SessionId
    provider: string
    model: string
    reasoningEffort?: string
  }>):
  Promise<RpcResponse<{ selected: ModelSelection }>>

  /**
   * Renames a session: appends a `session/title` event with the `user`
   * source, which pins the title against automatic regeneration. The
   * normalized accepted title and the title event's seq return so the caller
   * can settle its projection cell without waiting for the push frame. A
   * title that normalizes to empty fails with `title-invalid`.
   * Session-backed subagents reject with `agent-busy`.
   */
  rename(request: RpcRequest<{ sessionId: SessionId; title: string }>):
  Promise<RpcResponse<{ title: string; seq: number }>>

  /**
   * Sends a message. content is core's ContentBlock[] verbatim; mode maps 1:1 — queue→send, steer→steer.
   * A prompt whose content is exactly one text block starting with '/' is a slash command: the host
   * executes it through the command registry (mode-agnostic) and it is never sent to the model. A
   * successful command returns ok with the command slot (its success text, when the command produced
   * one — carried for future rendering; the state change is the feedback). A usage/state error is an
   * RPC error with code command-error; an unrecognized name is an RPC error with code unknown-command.
   */
  /**
   * Forks a new session from a completed-turn prefix of the source. `atSeq`
   * anchors the cut: the boundary is the first `turn/end` at or after it
   * (a message's fork button passes the message seq, so the fork includes
   * that whole turn); a boundary past the log end, or an omitted `atSeq`,
   * falls back to the source's last completed turn. An in-log anchor whose
   * turn is still open fails with `fork-unavailable` instead of clipping to
   * an earlier turn. Exclusive `beforeSeq` cuts the durable log before that
   * 1-based Face seq (edit/delete past messages, including open turns).
   * The child inherits the source cwd, latest logged model
   * target and `parentSessionId` lineage; the seed prefix carries the source
   * title. Reading the source uses attached state or persistence inspection
   * without acquiring an Agent. Workspace attachment follows the source
   * directly, or the nearest workspace-owning ancestor when the source is a
   * subagent.
   */
  fork(request: RpcRequest<{ sessionId: SessionId; atSeq?: number; beforeSeq?: number }>):
  Promise<RpcResponse<{ sessionId: SessionId }>>

  /**
   * Truncate this session's durable log in place (Cursor-style edit/delete).
   * Same `sessionId`; exclusive `beforeSeq` or turn-cut `atSeq` (same cut rules
   * as fork). Does not create a child session.
   */
  truncate(request: RpcRequest<{ sessionId: SessionId; atSeq?: number; beforeSeq?: number }>):
  Promise<RpcResponse<{
    sessionId: SessionId
    eventCount: number
    /** Post-cut projection baseline (same shape as history tail); avoids a reseal history pull. */
    projections?: SessionProjectionsBlock
  }>>

  /**
   * Sends text and temporary image bytes to an ordinary session Agent after durable host admission.
   * Browser callers attach their current IANA zone;
   * the Host validates, canonicalizes, and records it on that exact user message. Omission remains
   * valid for non-browser callers. Session-backed subagents reject with `agent-busy` and use
   * `subagent.prompt`.
   */
  prompt(request: RpcRequest<{
    sessionId: SessionId
    mode: 'queue' | 'steer'
    content: PromptContentPart[]
    clientTimeZone?: string
    /**
     * Optional client-minted submission identity. When present, Face stamps it
     * onto the admitted `user/message` source so local submission echoes can
     * retire against the durable occurrence.
     */
    requestId?: RpcId
  }>):
  Promise<RpcResponse<{ accepted: true; command?: { kind: 'success'; text?: string } }>>

  /** Reads one durable image or file after proving that this session's log references its id. */
  attachment(request: RpcRequest<{ sessionId: SessionId; attachmentId: AttachmentIdType }>):
  Promise<RpcResponse<{ attachment: ImageAttachmentRef | FileAttachmentRef; data: string }>>

  /**
   * Edits, removes, or strictly steers one pending queued occurrence on an ordinary session.
   * Session-backed subagents reject with `agent-busy`.
   */
  updateQueue(request: RpcRequest<{ sessionId: SessionId; itemId: MessageId; action: QueueAction }>):
  Promise<RpcResponse<{ accepted: true }>>

  /**
   * Stops an ordinary session's active turn, preserving pending inbox work
   * that resumes in FIFO order after cancellation settles. Session-backed
   * subagents reject with `agent-busy`.
   */
  cancel(request: RpcRequest<{ sessionId: SessionId }>): Promise<RpcResponse<{ accepted: true }>>

  /**
   * Soft-detach wait-class tools (`wait_agent` · peer sync wait · subagent
   * foreground wait) without cancelling the turn or children — same posture
   * as `job.background`. Idempotent when nothing is waiting (`detached: false`).
   */
  yieldWait(request: RpcRequest<{ sessionId: SessionId }>):
  Promise<RpcResponse<{ accepted: true; detached: boolean }>>

  /**
   * Permanently deletes an archived session: drops the durable log, clears
   * workspace archive/membership, and publishes `host/session-removed`.
   * Non-archived ids fail with `session-not-archived`. Unknown ids fail with
   * `session-not-found`.
   */
  delete(request: RpcRequest<{ sessionId: SessionId }>): Promise<RpcResponse<{ deleted: true }>>

  /**
   * Live tool catalog for the session agent after Face bind (preset / MCP groups).
   * Hidden `exposure` rows are omitted. Unknown ids fail with `session-not-found`.
   */
  tools(request: RpcRequest<{ sessionId: SessionId }>): Promise<RpcResponse<SessionToolsValue>>

  /**
   * Press a button on the Claude Code mods AbovePrompt band. Stale
   * generation/actionId pairs are ignored host-side (returns the current
   * snapshot unchanged). Absent band → `band-unavailable`.
   */
  pressBand(
    request: RpcRequest<{
      sessionId: SessionId
      generation: number
      actionId: string
    }>,
  ): Promise<RpcResponse<BandSnapshot>>

}

/** Coarse tool surface for Settings catalog chips. */
export type SessionToolSurface =
  | 'filesystem'
  | 'shell'
  | 'browser'
  | 'web'
  | 'mcp'
  | 'agent'
  | 'media'
  | 'settings'
  | 'ui'
  | 'system'
  | 'workspace'
  | 'other'

/** Manager assignment catalog locale (干员 company vs 外包 general). */
export type SessionToolAssignLocale = 'company' | 'general'

/** One row of `session.tools`. */
export interface SessionToolEntry {
  readonly name: string
  readonly description: string
  readonly group: 'preset' | 'mcp'
  readonly surface: SessionToolSurface
  /** Manager mint/edit catalog split — MCP is always `general`. */
  readonly assignLocale: SessionToolAssignLocale
  readonly mcpServer?: string
  readonly exposure: 'direct' | 'deferred' | 'hidden'
  /** True when currently on the model wire (direct, or deferred after tool_search). */
  readonly onModel: boolean
  /** Approx chars of name + description + parameters JSON on the wire. */
  readonly schemaChars: number
}

/** Progressive-disclosure counts on `session.tools`. */
export interface SessionToolsDisclosure {
  readonly direct: number
  readonly deferred: number
  readonly expanded: number
}

/** Tool-schema context ledger (Runtime only — not Inject prompt text). */
export interface SessionToolsContextCost {
  readonly onModelChars: number
  /** Same estimator as Overview tool-definition bucket. */
  readonly onModelTokens: number
  readonly deferredOffModelChars: number
  /** Parked schemas in token units (not billed until expanded). */
  readonly deferredOffModelTokens: number
  readonly deferredNameIndexChars: number
  readonly listedChars: number
  readonly onModelBySurface: Readonly<Record<string, number>>
}

/** `session.tools` response value. */
export interface SessionToolsValue {
  readonly agentPreset: string
  readonly cwd: string
  readonly workspaceLabel: string
  readonly disclosure: SessionToolsDisclosure
  readonly contextCost: SessionToolsContextCost
  readonly tools: readonly SessionToolEntry[]
}
