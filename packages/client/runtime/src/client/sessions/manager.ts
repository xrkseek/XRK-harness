// SessionManager: the instance cluster Map<SessionId, Session> (lazy-built, resident) + the frame
// dispatch entry + list state, constructed and held by SessionRuntime (one per client runtime).
// List data never enters zustand; React connects via subscribe/getListSnapshot.

import type {
  BandSnapshot, IApiClient, HostFrame, MuxFrame, RpcError, RpcRequest, RpcResult, SessionId,
  SessionSummary, SubagentAddress, SubagentCatalog, JobView, WorkspaceId,
} from '@xrkseek/xrk-api-remotes/client'
// Value import from the inline-safe wire layer (not the connection plugin):
// plugin-to-plugin value imports are a bundle purity error.
import { transportError } from '@xrkseek/xrk-host-apiproxy/api'
import { mergeOrderedBaseline } from '../ordered-baseline.ts'
import type { ConversationRuntime } from './conversation-assembler.ts'
import type { SessionListEntry, TitledSessionSummary } from './lineage.ts'
import { flattenLineage } from './lineage.ts'
import type { PendingInteractionStatus } from './pending.ts'
// Type-only merge edge: the title domain's client-namespace outlet declares
// the 'title' projection key this manager projects into list rows (and any
// useProjection('title') consumer reads). Zero value imports by construction.
import type {} from '@xrkseek/xrk-session-title/client'
import { Notifier } from './notifier.ts'
import { notifySessionCompleted } from './os-notify.ts'
import { ProjectionValueStore } from './projection-store.ts'
import { Session } from './session.ts'
import type { SessionRemotes } from './remotes.ts'

/**
 * List arrival lifecycle, orthogonal to the pull-activity `state` axis:
 * `pending` (no successful pull yet — an empty items array means "nothing
 * arrived", not "nothing exists") → `ready` (at least one pull landed).
 * Monotone: `ready` never steps back — later pull failures and reconnect
 * re-pulls ride the `state`/`error` axis, which is where failure is modeled
 * (no `error` phase here; that would duplicate `state`).
 */
export type SessionListPhase = 'pending' | 'ready'

/** Request-local content hit returned to sidebar search consumers. */
export interface SessionSearchResultItem {
  sessionId: SessionId
  snippet: string
}

/** Immutable session-list snapshot for useSessionList. */
export interface SessionListSnapshot {
  items: readonly SessionListEntry[]
  /** Selected Session id (validated against items; masked to undefined while its session is off the list). */
  current: SessionId | undefined
  state: 'idle' | 'loading' | 'error'
  /** Arrival lifecycle (see {@link SessionListPhase}); `state` stays the pull-activity axis. */
  phase: SessionListPhase
  error: RpcError | null
  subagentsByParent: Readonly<Record<SessionId, SubagentCatalogSnapshot>>
  /** Background jobs per session; an absent key is an empty set. */
  jobsBySession: Readonly<Record<SessionId, readonly JobView[]>>
  /**
   * Claude Code mods AbovePrompt band per session, last-wins from
   * `session/band`. Absent key = no band (or cleared).
   */
  bandBySession: Readonly<Record<SessionId, BandSnapshot>>
  currentAddress: SubagentAddress | undefined
}

/** One parent-addressed durable catalog projected through the sessions snapshot. */
export interface SubagentCatalogSnapshot extends SubagentCatalog {
  state: 'loading' | 'ready' | 'error'
  error: RpcError | null
}

interface CatalogInflight {
  readonly promise: Promise<void>
  readonly expandableRows: Set<SessionId>
  readonly activityRows: Map<SessionId, 'running' | 'inactive'>
  /** Removal-time invalidation replayed over the response this request predates. */
  parentAvailableOverride: false | undefined
}

type SessionListMutation =
  | { kind: 'upsert'; summary: SessionSummary }
  | { kind: 'remove'; sessionId: SessionId }
  | { kind: 'status'; sessionId: SessionId; running: boolean }
  | { kind: 'activity'; sessionId: SessionId; updatedAt: number }
  /** Local first-send flip: the sender clears blank without waiting for a host frame. */
  | { kind: 'engaged'; sessionId: SessionId }
  /** Truncate wiped speech: restore list blank so Hero / New Session chrome returns. */
  | { kind: 'reblank'; sessionId: SessionId }
  /** Local composer draft bit: blank New Session rows with unsent text stay visible. */
  | { kind: 'draft'; sessionId: SessionId; hasDraft: boolean }
  /** Live 主线 / 支线 chrome from host/session-thread. */
  | {
    kind: 'thread'
    sessionId: SessionId
    bound: boolean
    mainline?: string
    mainlineId?: string
    sideline?: string
  }


/** Stable identity of a frame retained until an uninstantiated Session can consume it. */
function bufferedRequestKey(envelope: RpcRequest<MuxFrame>): string | undefined {
  const frame = envelope.payload
  switch (frame.type) {
    case 'approval/requested': return `a:${frame.approvalId}`
    case 'question/requested': return `q:${envelope.rpcId}`
    case 'session/queue': return 'queue'
    /* v8 ignore next -- pendingBuffers contains only the three frame types above. */
    default: return undefined
  }
}

/** Match ui-user-questions's binary plan-review routing at the wire boundary. */
function questionInteractionStatus(
  questions: Extract<MuxFrame, { type: 'question/requested' }>['questions'],
): PendingInteractionStatus {
  if (questions.length !== 1) return 'question'
  const question = questions[0] as typeof questions[number]
  const intent = question.intent
  if (intent?.kind !== 'plan-review' || question.detail === undefined) return 'question'
  if (question.multiSelect === true) return 'question'
  const options = question.options ?? []
  if (options.length > 2) return 'question'
  return options.some(option => option.label === intent.approve) ? 'plan-review' : 'question'
}

/** Instance cluster + frame entry + the session list. */
export class SessionManager {
  private readonly sessions = new Map<SessionId, Session>()
  /** Pre-instantiation buffer for answerable requests and the queued-turn snapshot, which history
   *  cannot reconstruct on open. Live requests remain until resolution; queue and replay duplicates
   *  compact by identity. Instantiation replays and clears it, while removal drops it. */
  private readonly pendingBuffers = new Map<SessionId, RpcRequest<MuxFrame>[]>()
  /** Outstanding answerable interactions per session, keyed by their stable request identity.
   *  Manager-owned rather than read off Session instances because the sidebar must light up for
   *  sessions never instantiated. Cleared per connection generation — the reopen replay re-adds
   *  still-pending requests — and on session-removed. */
  private readonly pendingInteractions = new Map<SessionId, Map<string, PendingInteractionStatus>>()
  /**
   * Sessions that finished running while not selected — the sidebar's green
   * "done" reminder (manager-owned, survives connection generations; cleared
   * on select and session-removed, re-armed by the next completion).
   */
  private readonly completedNotifications = new Set<SessionId>()
  /** Last-observed running bits per session; the true→false edge here arms {@link completedNotifications}. */
  private readonly prevRunning = new Map<SessionId, boolean>()
  /** Per-session projection value stores, retained independently of instance arrival (the
   *  title-snapshot precedent, generalized): push frames land here whether or not the Session
   *  is instantiated (list rows read the 'title' key), and an instantiated Session adopts the
   *  same store so history-baseline seeding and frames converge on one row set. */
  private readonly projectionStores = new Map<SessionId, ProjectionValueStore>()
  private summaries: SessionSummary[] = []
  private listState: 'idle' | 'loading' | 'error' = 'idle'
  /**
   * Arrival phase; the pending → ready edge fires on the first completed pull
   * (ok or error). Boot splash waits on `ready` — a hard list failure must not
   * leave the shell stuck on sessions-pending forever.
   */
  private listPhase: SessionListPhase = 'pending'
  private listError: RpcError | null = null
  private listInflight: Promise<void> | null = null
  /** Mutations arriving after a list request starts are replayed over its response. */
  private listMutations: SessionListMutation[] | null = null
  private readonly addresses = new Map<SessionId, SubagentAddress>()
  private readonly catalogs = new Map<SessionId, SubagentCatalogSnapshot>()
  private readonly catalogInflight = new Map<SessionId, CatalogInflight>()
  /** Catalog owners whose membership changed while a pull was in flight: one trailing refresh after it settles. */
  private readonly catalogStale = new Set<SessionId>()
  private readonly openCatalogs = new Set<SessionId>()
  private readonly catalogDebounce = new Map<SessionId, ReturnType<typeof setTimeout>>()
  /**
   * Background jobs per session, last-wins from `session/jobs`. An empty set
   * is stored as an absent key, so absence and `[]` are one representation.
   */
  private readonly jobsBySession = new Map<SessionId, readonly JobView[]>()
  /** Mods AbovePrompt band per session, last-wins from `session/band`. */
  private readonly bandBySession = new Map<SessionId, BandSnapshot>()

  private selected: SessionId | undefined

  private listSnapshotCache: SessionListSnapshot
  /** Entry-identity cache (reference stability): list rebuilds reuse the previous entry
   *  object when every field matches — wire refreshes mint all-new summary objects, so identity
   *  must be recovered by value or every SessionListItem memo misses on every refresh. */
  private entryCache = new Map<SessionId, SessionListEntry>()
  private itemsCache: readonly SessionListEntry[] = []
  private readonly notifier = new Notifier(() => {
    this.listSnapshotCache = this.buildListSnapshot()
  })

  /**
   * @param api - shared wire client.
   * @param restoredSelection - persisted real-Session selection candidate.
   */
  constructor(
    private readonly api: IApiClient,
    private readonly remote: SessionRemotes,
    restoredSelection?: SessionId,
    restoredAddress?: SubagentAddress,
    private readonly conversation?: ConversationRuntime,
  ) {
    this.selected = restoredSelection
    if (restoredAddress !== undefined) this.addresses.set(restoredAddress.childSessionId, restoredAddress)
    this.listSnapshotCache = this.buildListSnapshot()
  }

  // ---- Selection ----

  /**
   * Select a listed Session or a retained catalog-addressed child.
   * @param sessionId - listed or catalog-addressed Session id.
   */
  select(sessionId: SessionId): void {
    const address = this.navigationAddress(sessionId)
    if (!this.summaries.some(summary => summary.sessionId === sessionId) && address === undefined) {
      throw new Error(`sessions.select: unknown session ${sessionId}`)
    }
    if (address !== undefined) this.addresses.set(sessionId, address)
    this.sessions.get(sessionId)?.configureSubagent(
      address,
      address === undefined ? false : this.parentAvailableHint(address.parentSessionId),
    )
    this.selected = sessionId
    // Looking at the session consumes its completion reminder (dot clears).
    this.completedNotifications.delete(sessionId)
    // Continuable Send locks on parentAvailable — that bit lives on the *parent*
    // catalog. Refreshing only the child left "父会话已离线" stuck after a
    // sidebar open that never pulled the parent list.
    if (address !== undefined) void this.refreshSubagents(address.parentSessionId)
    void this.refreshSubagents(sessionId)
    this.notifier.notifyNow()
  }

  /**
   * Select a healthy child through its durable direct-parent address.
   * @param address - catalog-derived parent and child ids.
   */
  selectSubagent(address: SubagentAddress): void {
    const catalog = this.catalogs.get(address.parentSessionId)
    const entry = (catalog?.entries ?? []).find(candidate => candidate.id === address.childSessionId)
    if (entry === undefined || entry.kind !== 'child' || entry.mode !== address.mode) {
      throw new Error(`sessions.selectSubagent: ${address.childSessionId} is not a healthy catalog child`)
    }
    this.addresses.set(address.childSessionId, address)
    // Catalog row is required above — use its bit directly. parentAvailableHint
    // is for select() when the parent catalog is still missing / mid-flight.
    this.sessions.get(address.childSessionId)?.configureSubagent(address, catalog.parentAvailable)
    this.selected = address.childSessionId
    this.completedNotifications.delete(address.childSessionId)
    void this.refreshSubagents(address.childSessionId)
    this.notifier.notifyNow()
  }

  /** Clear the selection (the layout falls to the no-session view state). */
  clearSelection(): void {
    this.selected = undefined
    this.notifier.notifyNow()
  }

  /**
   * Return the durable catalog address retained for one child.
   * @param sessionId - possible addressed child id.
   * @returns The direct-parent address, when navigation discovered one.
   */
  subagentAddress(sessionId: SessionId): SubagentAddress | undefined {
    return this.addresses.get(sessionId)
  }

  /**
   * Resolve an address for breadcrumb navigation and sidebar open transport.
   * List summaries carry `origin`/`parentSessionId` before any catalog RPC —
   * without that fallback, cold `sessions.open(child)` cleared address and
   * routed Send/Stop through `session.prompt` / `session.cancel`.
   * @param sessionId - possible child id in a retained address, loaded catalog,
   *   or list summary with subagent lineage.
   * @returns A retained, catalog-derived, or list-derived direct-parent address.
   */
  navigationAddress(sessionId: SessionId): SubagentAddress | undefined {
    const retained = this.addresses.get(sessionId)
    if (retained !== undefined) return retained
    for (const [parentSessionId, catalog] of this.catalogs) {
      const child = (catalog.entries ?? []).find(entry => entry.kind === 'child' && entry.id === sessionId)
      if (child?.kind === 'child') {
        return { parentSessionId, childSessionId: sessionId, mode: child.mode }
      }
    }
    const summary = this.summaries.find(row => row.sessionId === sessionId)
    if (summary?.origin === 'subagent' && summary.parentSessionId !== undefined) {
      // Same default as {@link noteCatalogChild}: list wire has no mode bit;
      // catalog refresh corrects one-shot rows when the parent list returns.
      return {
        parentSessionId: summary.parentSessionId,
        childSessionId: sessionId,
        mode: 'continuable',
      }
    }
    return undefined
  }

  /**
   * Whether a continuable child's parent is live enough to accept human input.
   * Ready/error catalogs are authoritative. Absent or still-loading catalogs
   * (first paint defaults `parentAvailable: false`) stay optimistic when the
   * parent is still on the session list — otherwise sidebar open locked Send
   * as 「父会话已离线」 until some other path finished the parent list RPC.
   */
  private parentAvailableHint(parentSessionId: SessionId): boolean {
    const catalog = this.catalogs.get(parentSessionId)
    if (catalog !== undefined && (catalog.state === 'ready' || catalog.state === 'error')) {
      return catalog.parentAvailable
    }
    return this.summaries.some(summary => summary.sessionId === parentSessionId)
  }

  // ---- Instance management ----

  /**
   * Drop a session instance (scope-prune companion: instance
   * and scope share one lifecycle). The host session log is the durable
   * truth — a later get() lazily rebuilds and open() backfills history.
   * @param sessionId - the session to drop.
   */
  drop(sessionId: SessionId): void {
    this.sessions.delete(sessionId)
  }

  /**
   * Lazy build: return the existing instance or construct one (no auto-open —
   * open is triggered by the container's select callback).
   * @param sessionId - the session to get.
   * @returns the resident instance.
   */
  get(sessionId: SessionId): Session {
    let session = this.sessions.get(sessionId)
    if (session === undefined) {
      session = this.createSession(sessionId)
      this.sessions.set(sessionId, session)
      // Replay approval/question/queued frames buffered before instantiation (rpcId
      // verbatim, same semantics as the subscribed baseline replay). Replay happens
      // BEFORE the running-bit sync: a not-running summary must sweep replayed queue
      // rows the same way a live status flip would (their retirement events dropped
      // while the session was uninstantiated).
      const buffered = this.pendingBuffers.get(sessionId)
      if (buffered !== undefined) {
        this.pendingBuffers.delete(sessionId)
        for (const envelope of buffered) session.handleMuxEnvelope(envelope.rpcId, envelope.payload)
      }
      // Sync the running and blank bits from the list snapshot into the new
      // instance (consistency when the list precedes open).
      const summary = this.summaries.find(s => s.sessionId === sessionId)
      if (summary !== undefined) {
        session.handleBlank(summary.blank)
        session.handleRunning(summary.running)
      } else {
        const address = this.addresses.get(sessionId)
        const child = address === undefined ? undefined : this.catalogs.get(address.parentSessionId)?.entries
          .find(entry => entry.kind === 'child' && entry.id === sessionId)
        if (child?.kind === 'child') {
          // A catalogued child exists only after its delegated session has
          // durable history, even though child rows do not carry `blank`.
          session.handleBlank(false)
          session.handleRunning(child.activity === 'running')
        }
      }
    }
    return session
  }

  private createSession(sessionId: SessionId): Session {
    const address = this.addresses.get(sessionId)
    // Keep create-path parentAvailable aligned with select() — missing catalog
    // used to default false and lock the continuable composer on first paint.
    return new Session(sessionId, this.api, this.remote, {
      ...(address === undefined ? {} : {
        address,
        parentAvailable: this.parentAvailableHint(address.parentSessionId),
      }),
      // The sender's local first-send flip mirrors into the list row so the
      // session surfaces (lists filter on blank) before any host frame lands.
      onEngaged: (engaged) => {
        this.recordMutation({ kind: 'engaged', sessionId: engaged.sessionId })
      },
      onReblank: (session) => {
        this.recordMutation({ kind: 'reblank', sessionId: session.sessionId })
      },
      // A New Session that still holds an unsent draft stays on the sidebar
      // after the user navigates away (the row returns until cleared).
      onDraftChange: (session) => {
        this.recordMutation({ kind: 'draft', sessionId: session.sessionId, hasDraft: session.draft !== '' })
      },
      projections: this.projectionStore(sessionId),
      ...this.conversation === undefined ? {} : { conversation: this.conversation },
    })
  }

  /** Rebuild every resident Session after one coalesced registry transaction. */
  rebuildConversationRegistry(): void {
    for (const session of this.sessions.values()) session.rebuildConversationRegistry()
  }

  /** Resident per-session projection store (create-on-demand; outlives instantiation). */
  private projectionStore(sessionId: SessionId): ProjectionValueStore {
    let store = this.projectionStores.get(sessionId)
    if (store === undefined) {
      store = new ProjectionValueStore()
      // List rows read `title` only. Other keys (context pressure, timeline)
      // must not rebuild the sidebar on every streaming frame.
      store.faceOf('title').subscribe(() => { this.notifier.markDirty() })
      this.projectionStores.set(sessionId, store)
    }
    return store
  }

  /**
   * Refresh one direct-child catalog, reusing its in-flight request.
   * @param parentSessionId - catalog owner.
   */
  refreshSubagents(parentSessionId: SessionId): Promise<void> {
    const existing = this.catalogInflight.get(parentSessionId)
    if (existing !== undefined) return existing.promise
    const previous = this.catalogs.get(parentSessionId)
    const expandableRows = new Set<SessionId>()
    const activityRows = new Map<SessionId, 'running' | 'inactive'>()
    this.catalogs.set(parentSessionId, {
      entries: previous?.entries ?? [],
      // Keep a known bit; first load with a still-listed parent stays optimistic
      // so select→refresh does not flash 「父会话已离线」 mid-flight.
      parentAvailable: previous?.parentAvailable
        ?? this.summaries.some(summary => summary.sessionId === parentSessionId),
      state: 'loading',
      error: null,
    })
    this.notifier.markDirty()
    const operation = (async () => {
      try {
        const { result } = await this.api.subagents.list({ parentSessionId })
        if (result.ok) {
          const parentAvailable = this.catalogInflight.get(parentSessionId)?.parentAvailableOverride
            ?? result.value.parentAvailable
          this.catalogs.set(parentSessionId, {
            ...result.value,
            entries: this.withCatalogMutations(result.value.entries, expandableRows, activityRows),
            parentAvailable,
            state: 'ready',
            error: null,
          })
          for (const [childId, address] of this.addresses) {
            if (address.parentSessionId !== parentSessionId) continue
            const listed = (result.value.entries ?? []).find(
              entry => entry.kind === 'child' && entry.id === childId,
            )
            // List-summary open defaults mode to continuable; once the parent
            // catalog lands, pin the authoritative mode onto the retained address
            // so one-shot Stop/Send gates match Face.
            if (listed?.kind === 'child' && listed.mode !== address.mode) {
              const next = {
                parentSessionId,
                childSessionId: childId,
                mode: listed.mode,
              } as const
              this.addresses.set(childId, next)
              this.sessions.get(childId)?.configureSubagent(next, parentAvailable)
              continue
            }
            this.sessions.get(childId)?.handleSubagentParentAvailable(parentAvailable)
          }
        } else {
          this.catalogs.set(parentSessionId, {
            entries: this.withCatalogMutations(
              previous?.entries ?? [], expandableRows, activityRows,
            ),
            parentAvailable: this.catalogInflight.get(parentSessionId)?.parentAvailableOverride
              ?? previous?.parentAvailable ?? false,
            state: 'error',
            error: result.error,
          })
        }
      } catch (error: unknown) {
        const folded = transportError<never>(error)
        this.catalogs.set(parentSessionId, {
          entries: this.withCatalogMutations(
            previous?.entries ?? [], expandableRows, activityRows,
          ),
          parentAvailable: this.catalogInflight.get(parentSessionId)?.parentAvailableOverride
            ?? previous?.parentAvailable ?? false,
          state: 'error',
          error: folded.ok ? null : folded.error,
        })
      } finally {
        this.catalogInflight.delete(parentSessionId)
        // Re-arm the trailing pull before the dirty notify: the response the
        // caller observed predates the stale-marking change, so the follow-up
        // refresh is the only carrier of that change.
        if (this.catalogStale.delete(parentSessionId)) void this.refreshSubagents(parentSessionId)
        this.notifier.markDirty()
      }
    })()
    this.catalogInflight.set(parentSessionId, {
      promise: operation,
      expandableRows,
      activityRows,
      parentAvailableOverride: undefined,
    })
    return operation
  }

  /**
   * Mark whether a catalog menu is consuming live membership updates.
   * @param parentSessionId - catalog owner.
   * @param open - current menu state.
   */
  setSubagentCatalogOpen(parentSessionId: SessionId, open: boolean): void {
    if (open) {
      this.openCatalogs.add(parentSessionId)
      void this.refreshSubagents(parentSessionId)
    } else {
      this.openCatalogs.delete(parentSessionId)
      const timer = this.catalogDebounce.get(parentSessionId)
      if (timer !== undefined) {
        clearTimeout(timer)
        this.catalogDebounce.delete(parentSessionId)
      }
    }
  }

  // ---- List API ----

  /** Full refresh via session.list (single-flight: an in-flight call is reused). */
  refreshList(): Promise<void> {
    if (this.listInflight !== null) return this.listInflight
    this.listState = 'loading'
    this.listError = null
    const established = this.summaries
    const mutations: SessionListMutation[] = []
    this.listMutations = mutations
    this.notifier.markDirty()
    this.listInflight = (async () => {
      try {
        const { result } = await this.api.sessions.list({})
        if (result.ok) {
          const pulled = this.listPhase === 'pending'
            ? result.value.items
            : mergeOrderedBaseline(established, result.value.items, summary => summary.sessionId)
          // Blank only lowers across list pulls (G25): a local engage /
          // running edge must survive host list lag that still reports blank.
          const baseline = reconcileTitleSticky(
            established,
            reconcileBlankMonotonic(established, pulled),
          )
          // Seed first observations from the pull-time baseline BEFORE replaying
          // in-flight mutations, then reconcile the reminders after EVERY
          // replayed mutation: an edge that happens entirely between mutations
          // (baseline idle → running → idle) must still arm, which a single
          // sync on the folded result would collapse away.
          for (const s of baseline) {
            if (!this.prevRunning.has(s.sessionId)) this.prevRunning.set(s.sessionId, s.running)
          }
          let summaries = baseline
          for (const mutation of mutations) {
            summaries = applyMutation(summaries, mutation)
            this.summaries = summaries
            this.syncCompletedNotifications()
          }
          this.summaries = summaries
          this.listState = 'idle'
          this.listPhase = 'ready'
          // Covers the empty-mutations pull (a plain baseline carries no edge).
          this.syncCompletedNotifications()
          // Push running/blank bits down to instantiated Sessions (the list is the authoritative summary source).
          for (const s of this.summaries) {
            const session = this.sessions.get(s.sessionId)
            if (session === undefined) continue
            session.handleBlank(s.blank)
            session.handleRunning(s.running)
          }
          // Seed each row's projection baseline into the per-session value
          // store (cold titles surface without opening the session). Per-key
          // apply, not seed(): the list block is a partial baseline — the
          // cold cache serves only version-matching keys — so an absent key
          // must not clear; higher-seq-wins still keeps a stale list block
          // from overwriting a newer push frame or tail baseline.
          // Explicit title:null from a cold-miss list must not wipe a known
          // good string (same sticky class as ProjectionValueStore.seed).
          for (const s of result.value.items) {
            const block = s.projections
            if (block === undefined) continue
            const store = this.projectionStore(s.sessionId)
            const values = block.values as Record<string, unknown>
            for (const key of Object.keys(values)) {
              if (key === 'title') {
                const next = values[key]
                if (next === null || next === undefined) {
                  const prev = store.get('title')
                  if (typeof prev === 'string' && prev.trim() !== '') continue
                }
              }
              store.apply(key, values[key], block.asOfSeq)
            }
          }
        } else {
          this.listState = 'error'
          this.listError = result.error
          this.listPhase = 'ready'
        }
      } catch (error) {
        this.listState = 'error'
        const folded = transportError<never>(error)
        /* v8 ignore next -- the `? null` arm is unreachable: transportError always returns ok:false. */
        this.listError = folded.ok ? null : folded.error
        this.listPhase = 'ready'
      } finally {
        this.listMutations = null
        this.listInflight = null
        this.notifier.markDirty()
      }
    })()
    return this.listInflight
  }

  /**
   * Search visible session message content without adding transient query
   * state to the list snapshot.
   * @param query - non-blank literal phrase.
   * @param signal - cancellation for superseded UI queries.
   * @returns the Host result or a folded transport error.
   */
  async search(
    query: string,
    signal: AbortSignal,
    opts?: { cursor?: string },
  ): Promise<
    RpcResult<{ items: SessionSearchResultItem[]; hasMore: boolean; cursor?: string }>
  > {
    try {
      return (
        await this.api.sessions.search(
          {
            query,
            ...(opts?.cursor !== undefined ? { cursor: opts.cursor } : {}),
          },
          signal,
        )
      ).result
    } catch (error: unknown) {
      return transportError(error)
    }
  }

  /**
   * Paint a blank list row before `session.create` returns so New Session is
   * visible while the Host round-trip runs. Caller must pass the same id into
   * {@link create}; failure paths call {@link dropOptimisticCreate}.
   */
  noteOptimisticCreate(summary: {
    sessionId: SessionId
    cwd?: string
    agentPreset?: string
  }): void {
    this.recordMutation({
      kind: 'upsert',
      summary: {
        sessionId: summary.sessionId,
        updatedAt: Date.now(),
        running: false,
        blank: true,
        ...(summary.cwd !== undefined ? { cwd: summary.cwd } : {}),
        ...(summary.agentPreset !== undefined ? { agentPreset: summary.agentPreset } : {}),
      },
    })
  }

  /** Drop a provisional create row when Host rejected or transport failed. */
  dropOptimisticCreate(sessionId: SessionId): void {
    this.recordMutation({ kind: 'remove', sessionId })
  }

  /**
   * Contract session.create; on success merge into summaries immediately (no
   * wait for the next refresh). A created session is blank by definition
   * (entity birth precedes the first message). Prefer
   * {@link noteOptimisticCreate} with a preallocated id so the sidebar paints
   * before this await returns.
   * @param opts - target workspace or working directory, plus an optional caller-owned id.
   * @returns the create result.
   */
  async create(
    opts: {
      workspaceId?: WorkspaceId
      cwd?: string
      sessionId?: SessionId
      localCwd?: string
      /** Catalog badge to pin at birth (seat staged pick). */
      agentPreset?: string
      /** Session whose pinned model selection is copied onto the new one. */
      inheritFrom?: SessionId
      /** Top-level identity session (agent-home) or subagent spawn member. */
      memberId?: string
    } = {},
  ): Promise<RpcResult<{ sessionId: SessionId; agentPreset?: string }>> {
    try {
      const shared = {
        ...(opts.sessionId === undefined ? {} : { sessionId: opts.sessionId }),
        ...(opts.agentPreset === undefined ? {} : { agentPreset: opts.agentPreset }),
        ...(opts.inheritFrom === undefined ? {} : { inheritFrom: opts.inheritFrom }),
        ...(opts.memberId === undefined ? {} : { memberId: opts.memberId }),
      }
      const payload = opts.workspaceId !== undefined
        ? { workspaceId: opts.workspaceId, ...shared }
        : { ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }), ...shared }
      const { result } = await this.api.sessions.create(payload)
      if (result.ok) {
        const cwd = opts.cwd ?? opts.localCwd
        this.recordMutation({ kind: 'upsert', summary: {
          sessionId: result.value.sessionId, updatedAt: Date.now(), running: false, blank: true,
          ...(cwd !== undefined ? { cwd } : {}),
          ...(result.value.agentPreset !== undefined ? { agentPreset: result.value.agentPreset } : {}),
        } })
      } else {
        const publishedSessionId = workspaceAttachSessionId(result.error)
        // Publication precedes attachment. The error's id is a real Session,
        // so expose it immediately as Ungrouped while the caller keeps the
        // prompt buffer and decides whether to retry attachment.
        if (publishedSessionId !== undefined) {
          this.recordMutation({ kind: 'upsert', summary: {
            sessionId: publishedSessionId,
            updatedAt: Date.now(),
            running: false,
            blank: true,
          } })
        } else if (opts.sessionId !== undefined) {
          this.dropOptimisticCreate(opts.sessionId)
        }
      }
      return result
    } catch (error) {
      if (opts.sessionId !== undefined) this.dropOptimisticCreate(opts.sessionId)
      return transportError(error)
    }
  }

  /**
   * Contract session.fork; on success merge the child into summaries
   * immediately (same synchronous-addressability guarantee as create). The
   * child carries the source's history, so it is never blank; lineage rides
   * parentSessionId so the list nests it under its source. A child published
   * before Workspace attachment fails is also reconciled into the list.
   * @param opts - source session and the optional seq anchoring the cut.
   * @returns the fork result (the child session id).
   */
  async fork(
    opts: { sessionId: SessionId; atSeq?: number; beforeSeq?: number },
  ): Promise<RpcResult<{ sessionId: SessionId }>> {
    try {
      const source = this.summaries.find(s => s.sessionId === opts.sessionId)
      const { result } = await this.api.sessions.fork({
        sessionId: opts.sessionId,
        ...opts.atSeq === undefined ? {} : { atSeq: opts.atSeq },
        ...opts.beforeSeq === undefined ? {} : { beforeSeq: opts.beforeSeq },
      })
      const childId = result.ok
        ? result.value.sessionId
        : workspaceAttachSessionId(result.error)
      if (childId !== undefined) {
        this.recordMutation({ kind: 'upsert', summary: {
          sessionId: childId, updatedAt: Date.now(), running: false, blank: false,
          parentSessionId: opts.sessionId,
          ...(source?.cwd !== undefined ? { cwd: source.cwd } : {}),
        } })
      }
      return result
    } catch (error) {
      return transportError(error)
    }
  }

  /**
   * Contract session.truncate — in-place log cut; same session id.
   */
  async truncate(
    opts: { sessionId: SessionId; atSeq?: number; beforeSeq?: number },
  ): Promise<RpcResult<{
    sessionId: SessionId
    eventCount: number
    projections?: { asOfSeq: number; values: Record<string, unknown> }
  }>> {
    try {
      const { result } = await this.api.sessions.truncate({
        sessionId: opts.sessionId,
        ...opts.atSeq === undefined ? {} : { atSeq: opts.atSeq },
        ...opts.beforeSeq === undefined ? {} : { beforeSeq: opts.beforeSeq },
      })
      return result
    } catch (error) {
      return transportError(error)
    }
  }

  /**
   * Contract session.delete for an archived session. On success, drop the
   * local list row immediately (host/session-removed will echo the same).
   * @param sessionId - archived session to permanently delete.
   */
  async delete(sessionId: SessionId): Promise<RpcResult<{ deleted: true }>> {
    try {
      const { result } = await this.api.sessions.delete({ sessionId })
      if (result.ok) {
        this.recordMutation({ kind: 'remove', sessionId })
        this.sessions.get(sessionId)?.handleRemoved()
        this.pendingBuffers.delete(sessionId)
        this.pendingInteractions.delete(sessionId)
        this.jobsBySession.delete(sessionId)
        this.bandBySession.delete(sessionId)
        this.projectionStores.delete(sessionId)
        this.drop(sessionId)
      }
      return result
    } catch (error) {
      return transportError(error)
    }
  }

  /**
   * Insert-or-enrich a locally synthesized summary: a new id prepends; an
   * existing entry only gains fields it lacks (the session-added frame and the
   * create() echo race — whichever lands second must fill the placeholder's
   * missing cwd/parentSessionId, never overwrite list-refresh data).
   */
  private mergeSummary(summary: SessionSummary): void {
    this.recordMutation({ kind: 'upsert', summary })
  }

  /**
   * Record a host-confirmed composition switch (see ISessions.noteAgentPreset).
   * @param sessionId - the switched session.
   * @param agentPreset - the preset id the host confirmed.
   */
  noteAgentPreset(sessionId: SessionId, agentPreset: string): void {
    this.recordMutation({ kind: 'upsert', summary: {
      sessionId, updatedAt: Date.now(), running: false, blank: true, agentPreset,
    } })
  }

  /** Apply immediately and retain for replay when a list response is in flight. */
  private recordMutation(mutation: SessionListMutation): void {
    this.listMutations?.push(mutation)
    this.summaries = applyMutation(this.summaries, mutation)
    // Eager edge reconciliation — a snapshot-build-time pass would miss consecutive status frames.
    this.syncCompletedNotifications()
    this.notifier.markDirty()
  }

  // ---- Subscription API (for useSessionList) ----

  /**
   * uSES subscription entry for useSessionList.
   * @param listener - change callback.
   * @returns the unsubscribe function.
   */
  subscribe(listener: () => void): () => void {
    return this.notifier.subscribe(listener)
  }

  /**
   * Cached list snapshot (rebuilt lazily when dirty with no listeners).
   * @returns the cached reference (stable until the next flush).
   */
  getListSnapshot(): SessionListSnapshot {
    this.notifier.ensureFresh()
    return this.listSnapshotCache
  }

  /** Add or refresh one stable pending-interaction identity. */
  private trackPending(sessionId: SessionId, key: string, status: PendingInteractionStatus): void {
    let interactions = this.pendingInteractions.get(sessionId)
    if (interactions === undefined) {
      interactions = new Map()
      this.pendingInteractions.set(sessionId, interactions)
    }
    if (interactions.get(key) === status) return
    interactions.set(key, status)
    this.notifier.markDirty()
  }

  /** Settle one pending-interaction identity without disturbing sibling waits. */
  private resolvePending(sessionId: SessionId, key: string): void {
    const interactions = this.pendingInteractions.get(sessionId)
    if (interactions === undefined || !interactions.delete(key)) return
    if (interactions.size === 0) this.pendingInteractions.delete(sessionId)
    this.notifier.markDirty()
  }

  // ---- ConnectionController sinks (wired by boot) ----

  /**
   * Mux frame entry: sessionId-bearing frames go only to instantiated sessions
   * (no lazy build; non-pending frames for uninstantiated sessions drop —
   * history backfills them on open).
   * @param envelope - the frame with its wire rpcId.
   */
  handleMuxEnvelope(envelope: RpcRequest<MuxFrame>): void {
    const frame = envelope.payload
    if (frame.type === 'stream/error') return // Controller already treats this as stream failure
    if (
      frame.type === 'session/event'
      && frame.event.type === 'user/message'
    ) {
      // Speech that opens / advances a turn: human, seat (委派方), handoff
      // courier, auto-continue. Durable injects (skill-catalog / …) skip.
      const kind = frame.event.data.source?.kind
      const speech =
        kind === undefined
        || kind === 'user'
        || kind === 'seat'
        || kind === 'handoff'
        || kind === 'auto-continue'
        || kind === 'plugin'
      if (speech) {
        // session.list supplies the cold baseline, while a direct prompt or an
        // admitted steer advances it between pulls. Max keeps replayed or
        // repaired older user messages from moving the row backwards.
        this.recordMutation({ kind: 'activity', sessionId: frame.sessionId, updatedAt: frame.event.time })
      }
    }
    if (frame.type === 'session/projection') {
      // Finished host-computed value: land it in the resident store whether or
      // not the Session is instantiated. Only `title` is on the list row, so
      // only that key rebuilds the snapshot in this turn.
      this.projectionStore(frame.sessionId).apply(frame.key, frame.value, frame.seq)
      if (frame.key === 'title') this.notifier.markDirty()
      return
    }
    if (frame.type === 'session/jobs') {
      // Whole-set snapshot, so last-wins with no reconciliation. The Host omits
      // the baseline for an empty set, which is the same fact an emptying change
      // reports as `[]` — both land as an absent key.
      if (frame.jobs.length === 0) this.jobsBySession.delete(frame.sessionId)
      else this.jobsBySession.set(frame.sessionId, frame.jobs)
      this.notifier.markDirty()
      return
    }
    if (frame.type === 'session/band') {
      // Last-wins drawing. `tree: null` still keeps the key so the dock can
      // clear; only a subscribe re-baseline drops the mirror entirely.
      this.bandBySession.set(frame.sessionId, {
        generation: frame.generation,
        tree: frame.tree,
      })
      this.notifier.markDirty()
      return
    }
    if (frame.type === 'session/subscribed') {
      // Rows past the host's durable baseline rode state a restart lost; drop
      // them so last-wins cannot pin a phantom value over recomputed truth.
      this.projectionStores.get(frame.sessionId)?.truncate(frame.lastSeq)
      // Same re-baseline reasoning as the queue below: this generation sends a
      // task baseline only when the set is non-empty, so a mirror kept from the
      // previous generation would survive as a phantom list.
      this.jobsBySession.delete(frame.sessionId)
      this.bandBySession.delete(frame.sessionId)
      this.notifier.markDirty()
      // New mux-generation baseline: discard the previous queue snapshot.
      // The host omits session/queue when the live queue is empty, so retaining
      // it could replay stale work when the Session is instantiated later.
      // This is the same re-baseline signal Session uses for its own mirror.
      const buffered = this.pendingBuffers.get(frame.sessionId)
      if (buffered !== undefined) {
        const kept = buffered.filter(item => item.payload.type !== 'session/queue')
        if (kept.length !== buffered.length) {
          if (kept.length === 0) this.pendingBuffers.delete(frame.sessionId)
          else this.pendingBuffers.set(frame.sessionId, kept)
        }
      }
    }
    // List-level pending-interaction status (the sidebar amber dot): tracked
    // for every session, instantiated or not; stable keys make replays idempotent.
    if (frame.type === 'approval/requested') {
      this.trackPending(frame.sessionId, `a:${frame.approvalId}`, 'approval')
    } else if (frame.type === 'approval/resolved') {
      this.resolvePending(frame.sessionId, `a:${frame.approvalId}`)
    } else if (frame.type === 'question/requested') {
      this.trackPending(
        frame.sessionId,
        `q:${envelope.rpcId}`,
        questionInteractionStatus(frame.questions),
      )
    } else if (frame.type === 'question/resolved') {
      this.resolvePending(frame.sessionId, `q:${frame.questionRpcId}`)
    }
    const session = this.sessions.get(frame.sessionId)
    if (session === undefined) {
      // Answerable requests never hit history: retain each live identity until
      // instantiation, compacting replay duplicates and resolutions so list
      // status cannot outlive the PendingWait the user would need to answer.
      // Queue is a latest-value snapshot; everything else drops because open
      // backfills it from history.
      switch (frame.type) {
        case 'approval/requested':
        case 'question/requested':
        case 'session/queue': {
          const buffer = this.pendingBuffers.get(frame.sessionId) ?? []
          const key = frame.type === 'approval/requested'
            ? `a:${frame.approvalId}`
            : frame.type === 'question/requested' ? `q:${envelope.rpcId}` : 'queue'
          const prior = buffer.findIndex(item => bufferedRequestKey(item) === key)
          if (prior === -1) buffer.push(envelope)
          else buffer[prior] = envelope
          this.pendingBuffers.set(frame.sessionId, buffer)
          return
        }
        case 'approval/resolved':
        case 'question/resolved': {
          const buffer = this.pendingBuffers.get(frame.sessionId)
          if (buffer === undefined) return
          const key = frame.type === 'approval/resolved'
            ? `a:${frame.approvalId}`
            : `q:${frame.questionRpcId}`
          const prior = buffer.findIndex(item => bufferedRequestKey(item) === key)
          if (prior !== -1) buffer.splice(prior, 1)
          if (buffer.length === 0) this.pendingBuffers.delete(frame.sessionId)
          return
        }
        default:
          return
      }
    }
    session.handleMuxEnvelope(envelope.rpcId, frame)
  }

  /**
   * Host frame entry: list upkeep + per-instance running/removed/agent-error relay.
   * @param envelope - the frame with its wire rpcId.
   */
  handleHostEnvelope(envelope: RpcRequest<HostFrame>): void {
    const frame = envelope.payload
    switch (frame.type) {
      case 'host/session-added': {
        this.mergeSummary({
          sessionId: frame.sessionId, updatedAt: Date.now(), running: false, blank: frame.blank,
          ...(frame.parentSessionId !== undefined ? { parentSessionId: frame.parentSessionId } : {}),
          ...(frame.origin !== undefined ? { origin: frame.origin } : {}),
          ...(frame.cwd !== undefined ? { cwd: frame.cwd } : {}),
          ...(frame.agentPreset !== undefined ? { agentPreset: frame.agentPreset } : {}),
        })
        this.sessions.get(frame.sessionId)?.handleBlank(frame.blank)
        if (frame.origin === 'subagent' && frame.parentSessionId !== undefined) {
          this.markCatalogParentExpandable(frame.parentSessionId)
          // Seed the parent's catalog so the header chip / openChild work before
          // list RPC returns (and when a delayed refresh would otherwise leave
          // the surface empty until the user re-selects the parent).
          this.noteCatalogChild(frame.parentSessionId, frame.sessionId)
          // Heal transport when the child is already selected without an
          // address (spawn landed while the row was open from a plain list
          // click before origin/parent bits arrived).
          if (this.selected === frame.sessionId && !this.addresses.has(frame.sessionId)) {
            const healed = this.navigationAddress(frame.sessionId)
            if (healed !== undefined) {
              this.addresses.set(frame.sessionId, healed)
              this.sessions.get(frame.sessionId)?.configureSubagent(
                healed,
                this.parentAvailableHint(healed.parentSessionId),
              )
            }
          }
        }
        if (frame.parentSessionId !== undefined
          && (this.selected === frame.parentSessionId || this.openCatalogs.has(frame.parentSessionId))) {
          this.scheduleCatalogRefresh(frame.parentSessionId)
        }
        return
      }
      case 'host/session-removed': {
        const summary = this.summaries.find(candidate => candidate.sessionId === frame.sessionId)
        // Half-made spawn discard publishes purged:true — drop lineage/catalog
        // ghosts. Soft Activation detach keeps durable subagent rows.
        const purged = frame.purged === true
        const durableSubagent = !purged
          && (summary?.origin === 'subagent' || this.addresses.has(frame.sessionId))
        const parentForPurge = purged
          ? (summary?.parentSessionId
            ?? this.addresses.get(frame.sessionId)?.parentSessionId)
          : undefined
        this.recordMutation(durableSubagent
          ? { kind: 'status', sessionId: frame.sessionId, running: false }
          : { kind: 'remove', sessionId: frame.sessionId })
        this.updateCatalogActivity(frame.sessionId, false)
        if (purged) {
          this.dropCatalogChild(frame.sessionId)
          this.addresses.delete(frame.sessionId)
          this.sessions.get(frame.sessionId)?.handleRemoved()
          if (parentForPurge !== undefined) {
            this.scheduleCatalogRefresh(parentForPurge)
          }
        } else if (durableSubagent) {
          // An Activation detaching is not durable child deletion:
          // keep its lineage and conversation while returning it to idle.
          this.sessions.get(frame.sessionId)?.handleRunning(false)
          // Activity flip alone cannot invent the terminal verdict the header
          // paints as 「已停止」/「已完成」— rematch the parent catalog.
          this.scheduleParentCatalogRematch(frame.sessionId, 'outcome')
        } else {
          this.sessions.get(frame.sessionId)?.handleRemoved()
        }
        this.pendingBuffers.delete(frame.sessionId) // a removed session's buffered frames must not replay on a future instantiation
        this.pendingInteractions.delete(frame.sessionId) // a removed session cannot wait on anyone
        // Owner disposal already dropped these registry-side, but that lands on
        // the mux stream while this frame rides the host stream, so the two have
        // no relative order. Clearing here makes a detached Activation's rows
        // disappear whichever arrives first.
        this.jobsBySession.delete(frame.sessionId)
        this.bandBySession.delete(frame.sessionId)
        if (!durableSubagent) this.projectionStores.delete(frame.sessionId)
        // A pull already in flight was requested before this removal and can
        // carry the pre-removal parentAvailable:true, which would resurrect
        // the writable editor this invalidation just closed. Replay false over
        // that response and queue one trailing refresh so the post-removal
        // host truth converges.
        const inflightCatalog = this.catalogInflight.get(frame.sessionId)
        if (inflightCatalog !== undefined) {
          inflightCatalog.parentAvailableOverride = false
          this.catalogStale.add(frame.sessionId)
        }
        // The removed session can no longer be the delivery owner of its
        // catalog: invalidate availability immediately. Removal schedules no
        // catalog refresh, and without this an addressed child keeps a
        // writable editor against a dead continuation owner until an
        // unrelated refresh (or forever, for a closed menu).
        const ownedCatalog = this.catalogs.get(frame.sessionId)
        if (ownedCatalog !== undefined && ownedCatalog.parentAvailable) {
          this.catalogs.set(frame.sessionId, { ...ownedCatalog, parentAvailable: false })
        }
        for (const [childId, address] of this.addresses) {
          if (address.parentSessionId !== frame.sessionId) continue
          this.sessions.get(childId)?.handleSubagentParentAvailable(false)
        }
        return
      }
      case 'host/session-thread': {
        this.recordMutation({
          kind: 'thread',
          sessionId: frame.sessionId,
          bound: frame.bound,
          ...(frame.mainline !== undefined ? { mainline: frame.mainline } : {}),
          ...(frame.mainlineId !== undefined ? { mainlineId: frame.mainlineId } : {}),
          ...(frame.sideline !== undefined ? { sideline: frame.sideline } : {}),
        })
        return
      }
      case 'host/session-wait-yield': {
        const active = frame.active === null
          ? null
          : {
              kind: frame.active.kind,
              count: frame.active.count ?? 1,
              ...(frame.active.label !== undefined ? { label: frame.active.label } : {}),
            }
        this.sessions.get(frame.sessionId)?.handleWaitYield(active)
        return
      }
      case 'host/session-status': {
        this.recordMutation({ kind: 'status', sessionId: frame.sessionId, running: frame.running })
        this.sessions.get(frame.sessionId)?.handleRunning(frame.running)
        this.updateCatalogActivity(frame.sessionId, frame.running)
        // Own nested catalog: rematch when this session settles (missed
        // session-added on Desktop / host-stream races).
        if (!frame.running && this.selected === frame.sessionId) {
          this.scheduleCatalogRefresh(frame.sessionId)
        }
        // Parent catalog: idle → outcome verdict; running → membership only.
        this.scheduleParentCatalogRematch(
          frame.sessionId,
          frame.running ? 'membership' : 'outcome',
        )
        // Missed host/session-added: a foreign id starts running while we are
        // looking at a session that is not its known parent — still probe the
        // selected catalog (Desktop host-stream race before origin bits land).
        if (
          frame.running
          && this.selected !== undefined
          && frame.sessionId !== this.selected
          && !this.catalogListsChild(this.selected, frame.sessionId)
        ) {
          const knownParent = this.subagentParentId(frame.sessionId)
          if (knownParent !== this.selected) {
            this.scheduleCatalogRefresh(this.selected)
          }
        }
        return
      }
      case 'host/agent-error': {
        this.sessions.get(frame.sessionId)?.handleAgentError(frame.message)
        return // not reflected in the list
      }
      default:
        return // stream/error ignored; unknown frames ignored (documented default)
    }
  }

  /**
   * The moment a connection generation dies (before any next-generation frame
   * can arrive — onConnected waits for the readiness handshake while replayed
   * frames flow from stream open, so clearing there would race the replay):
   * drop generation-scoped live state. Interactions resolved while disconnected
   * send no frame, so stale statuses and buffered answerable frames must not
   * survive into the next generation — mux-open replay re-adds every still-pending
   * request with its live rpcId.
  */
  handleDisconnected(): void {
    if (this.pendingInteractions.size > 0) {
      this.pendingInteractions.clear()
      this.notifier.markDirty()
    }
    for (const [sessionId, buffer] of [...this.pendingBuffers]) {
      const kept = buffer.filter(item =>
        item.payload.type !== 'approval/requested' && item.payload.type !== 'question/requested')
      if (kept.length === buffer.length) continue
      if (kept.length === 0) this.pendingBuffers.delete(sessionId)
      else this.pendingBuffers.set(sessionId, kept)
    }
    // Drop optimistic running bits until the next list/resync baseline arrives.
    // Host crash or stream loss can omit running:false; stale true traps Stop.
    // Wait-yield dock re-arms from host baseline on the next host stream open.
    for (const session of this.sessions.values()) {
      session.handleRunning(false)
      session.handleWaitYield(null)
    }
    for (const summary of this.summaries) {
      if (summary.running) {
        this.recordMutation({ kind: 'status', sessionId: summary.sessionId, running: false })
      }
    }
  }

  /** After each connection generation: refresh the session baseline and rebuild opened windows. */
  handleConnected(): void {
    void this.refreshList()
    const selectedAddress = this.selected === undefined ? undefined : this.addresses.get(this.selected)
    if (selectedAddress !== undefined) void this.refreshSubagents(selectedAddress.parentSessionId)
    if (this.selected !== undefined) void this.refreshSubagents(this.selected)
    for (const parentSessionId of this.openCatalogs) void this.refreshSubagents(parentSessionId)
    for (const session of this.sessions.values()) void session.resync()
  }

  /** Parent id for a subagent child — list lineage first, then retained address. */
  private subagentParentId(childSessionId: SessionId): SessionId | undefined {
    const summary = this.summaries.find((row) => row.sessionId === childSessionId)
    if (summary?.origin === 'subagent') return summary.parentSessionId
    return this.addresses.get(childSessionId)?.parentSessionId
  }

  /** Whether a loaded catalog already lists `childSessionId` as a healthy child. */
  private catalogListsChild(parentSessionId: SessionId, childSessionId: SessionId): boolean {
    const rows = this.catalogs.get(parentSessionId)?.entries
    if (rows === undefined) return false
    for (const entry of rows) {
      if (entry.kind === 'child' && entry.id === childSessionId) return true
    }
    return false
  }

  /**
   * Rematch a child's parent catalog when the surface is watching that parent
   * (selected, open menu, or the child itself — breadcrumb switcher).
   * `membership` only pulls when the child row is still missing; `outcome`
   * always pulls so idle activity is not stuck without 「已停止」/「已完成」.
   */
  private scheduleParentCatalogRematch(
    childSessionId: SessionId,
    mode: 'membership' | 'outcome',
  ): void {
    const parentId = this.subagentParentId(childSessionId)
    if (parentId === undefined) return
    const watching = this.selected === parentId
      || this.openCatalogs.has(parentId)
      || this.selected === childSessionId
    if (!watching) return
    if (mode === 'membership' && this.catalogListsChild(parentId, childSessionId)) return
    this.scheduleCatalogRefresh(parentId)
  }

  /** Debounce membership refetches while one parent catalog is selected or open. */
  private scheduleCatalogRefresh(parentSessionId: SessionId): void {
    // Trailing edge: keep resetting so a burst of session-added frames still
    // lands one pull after the last membership change (not only the first).
    const prior = this.catalogDebounce.get(parentSessionId)
    if (prior !== undefined) clearTimeout(prior)
    const timer = setTimeout(() => {
      this.catalogDebounce.delete(parentSessionId)
      // The in-flight response predates the membership frame that scheduled
      // this callback. Queue one post-settlement pull instead of treating an
      // ordinary overlapping read as evidence that catalog membership changed.
      if (this.catalogInflight.has(parentSessionId)) {
        this.catalogStale.add(parentSessionId)
        return
      }
      void this.refreshSubagents(parentSessionId)
    }, 50)
    this.catalogDebounce.set(parentSessionId, timer)
  }

  /**
   * Seed one direct child into the parent's catalog so the header chip and
   * openChild work before list RPC returns (and without waiting for re-select).
   */
  private noteCatalogChild(parentSessionId: SessionId, childSessionId: SessionId): void {
    const previous = this.catalogs.get(parentSessionId)
    const entries = previous?.entries ?? []
    if (this.catalogListsChild(parentSessionId, childSessionId)) return
    // Optimistic running: session-added merges wire running:false before the
    // driver starts, and updateCatalogActivity / list RPC settle the bit.
    // Mode stays continuable until list corrects one-shot (wire has no mode).
    const nextEntry = {
      kind: 'child' as const,
      id: childSessionId,
      mode: 'continuable' as const,
      label: 'subagent',
      activity: 'running' as const,
      hasChildren: false,
    }
    this.catalogs.set(parentSessionId, {
      entries: [nextEntry, ...entries],
      parentAvailable: previous?.parentAvailable ?? true,
      state: previous?.state === 'error' ? 'ready' : (previous?.state ?? 'ready'),
      error: null,
    })
    this.notifier.markDirty()
  }

  /**
   * Drop a purged child from every loaded parent catalog (and its own nested
   * catalog key). Complements {@link noteCatalogChild} for half-made spawn
   * discard so the header chip does not keep ghosts until the next refresh.
   */
  private dropCatalogChild(childSessionId: SessionId): void {
    let changed = false
    for (const [parentSessionId, catalog] of this.catalogs) {
      if (parentSessionId === childSessionId) {
        this.catalogs.delete(childSessionId)
        changed = true
        continue
      }
      const rows = catalog.entries ?? []
      if (!rows.some(entry => entry.kind === 'child' && entry.id === childSessionId)) continue
      this.catalogs.set(parentSessionId, {
        ...catalog,
        entries: rows.filter(entry => !(entry.kind === 'child' && entry.id === childSessionId)),
      })
      changed = true
    }
    if (changed) this.notifier.markDirty()
  }

  /** Apply one Agent-driver transition to loaded and in-flight catalogs. */
  private updateCatalogActivity(childSessionId: SessionId, running: boolean): void {
    const activity = running ? 'running' as const : 'inactive' as const
    for (const inflight of this.catalogInflight.values()) {
      inflight.activityRows.set(childSessionId, activity)
    }
    let changed = false
    for (const [parentSessionId, catalog] of this.catalogs) {
      const rows = catalog.entries ?? []
      if (!rows.some(entry =>
        entry.kind === 'child' && entry.id === childSessionId && entry.activity !== activity)) continue
      const entries = rows.map((entry) => {
        if (entry.kind !== 'child' || entry.id !== childSessionId) return entry
        return { ...entry, activity }
      })
      changed = true
      this.catalogs.set(parentSessionId, { ...catalog, entries })
    }
    if (changed) this.notifier.markDirty()
  }

  /** Preserve and project a positive expandability hint after one direct subagent publishes. */
  private markCatalogParentExpandable(parentSessionId: SessionId): void {
    this.applyCatalogParentExpandable(parentSessionId)
    for (const inflight of this.catalogInflight.values()) inflight.expandableRows.add(parentSessionId)
  }

  /** Apply one positive expandability hint to every loaded catalog containing that unique row id. */
  private applyCatalogParentExpandable(parentSessionId: SessionId): void {
    let changed = false
    for (const [catalogParentId, catalog] of this.catalogs) {
      const rows = catalog.entries ?? []
      if (!rows.some(entry =>
        entry.kind === 'child' && entry.id === parentSessionId && !entry.hasChildren)) continue
      const entries = rows.map((entry) => {
        if (entry.kind !== 'child' || entry.id !== parentSessionId || entry.hasChildren) return entry
        return { ...entry, hasChildren: true }
      })
      changed = true
      this.catalogs.set(catalogParentId, { ...catalog, entries })
    }
    if (changed) this.notifier.markDirty()
  }

  /** Fold request-local row mutations into one catalog result before publication. */
  private withCatalogMutations(
    entries: SubagentCatalog['entries'] | undefined | null,
    expandableRows: ReadonlySet<SessionId>,
    activityRows: ReadonlyMap<SessionId, 'running' | 'inactive'>,
  ): SubagentCatalog['entries'] {
    // Wire / incomplete payloads must never publish `entries: undefined` —
    // consumers read `.length` on catalog entries unconditionally.
    const rows = entries ?? []
    return rows.map((entry) => {
      if (entry.kind !== 'child') return entry
      const activity = activityRows.get(entry.id)
      if (!expandableRows.has(entry.id) && activity === undefined) return entry
      return {
        ...entry,
        ...expandableRows.has(entry.id) ? { hasChildren: true } : {},
        ...activity === undefined ? {} : { activity },
      }
    })
  }

  /**
   * Reconcile completion reminders against the latest summaries, eagerly after
   * every mutation and pull (a snapshot-build-time pass would collapse
   * consecutive status frames into one observation). A running→idle edge of a
   * non-selected session arms its reminder; running disarms it; removal drops
   * it. First observation only records the running bit — sessions already
   * idle at load get no reminder.
   */
  private syncCompletedNotifications(): void {
    const seen = new Set<SessionId>()
    for (const s of this.summaries) {
      seen.add(s.sessionId)
      const prev = this.prevRunning.get(s.sessionId)
      if (prev === undefined) {
        this.prevRunning.set(s.sessionId, s.running)
        continue
      }
      if (prev && !s.running) {
        if (s.sessionId !== this.selected) {
          const first = !this.completedNotifications.has(s.sessionId)
          this.completedNotifications.add(s.sessionId)
          // OS exit for the reminder set — only on the true→false edge arm.
          if (first) {
            const projected = this.projectionStores.get(s.sessionId)?.get('title')
            const title = typeof projected === 'string' && projected.trim() !== ''
              ? projected.trim()
              : (s.mainline?.trim() || 'Session finished')
            notifySessionCompleted({
              title,
              body: 'A background session finished.',
            })
          }
        }
      } else if (s.running) {
        this.completedNotifications.delete(s.sessionId)
      }
      this.prevRunning.set(s.sessionId, s.running)
    }
    for (const id of this.prevRunning.keys()) {
      if (!seen.has(id)) this.prevRunning.delete(id)
    }
    for (const id of this.completedNotifications) {
      if (!seen.has(id)) this.completedNotifications.delete(id)
    }
  }

  private buildListSnapshot(): SessionListSnapshot {
    const merged: TitledSessionSummary[] = this.summaries.map((summary) => {
      // List rows read the generic 'title' projection key (host-computed unit
      // value; there is no dedicated title frame). Prefer a non-empty projection
      // or summary string — never let a cold-miss `title: null` from the wire
      // erase a sticky last-good into「会话 · tail」.
      const projectionStore = this.projectionStores.get(summary.sessionId)
      const projected = projectionStore?.get('title')
      const fromProjection = typeof projected === 'string' && projected.trim() !== ''
        ? projected
        : undefined
      const fromSummary = typeof summary.title === 'string' && summary.title.trim() !== ''
        ? summary.title
        : undefined
      const title = fromProjection ?? fromSummary
      const projectionValues = projectionStore?.values()
      return {
        ...summary,
        ...(title !== undefined ? { title } : { title: undefined }),
        ...(projectionValues === undefined ? {} : { projectionValues }),
      }
    })
    const pendingInteractions = new Map<SessionId, PendingInteractionStatus>()
    for (const [sessionId, interactions] of this.pendingInteractions) {
      const statuses = [...interactions.values()]
      // The composer selects the first question ahead of approval. Mirror that
      // answer order so the sidebar names the interaction the user can act on.
      const status = statuses.find(candidate => candidate !== 'approval') ?? statuses[0]
      if (status !== undefined) pendingInteractions.set(sessionId, status)
    }
    const fresh = flattenLineage(merged, pendingInteractions, this.completedNotifications)
    const items = fresh.map((entry) => {
      const prev = this.entryCache.get(entry.sessionId)
      if (
        prev !== undefined && prev.updatedAt === entry.updatedAt && prev.running === entry.running
        && prev.blank === entry.blank && prev.agentPreset === entry.agentPreset
        && prev.injectProfile === entry.injectProfile
        && prev.channelSurface === entry.channelSurface
        && prev.channelTemplate === entry.channelTemplate
        && prev.parentSessionId === entry.parentSessionId && prev.cwd === entry.cwd
        && prev.origin === entry.origin && prev.title === entry.title && prev.depth === entry.depth
        && prev.mainline === entry.mainline && prev.mainlineId === entry.mainlineId
        && prev.sideline === entry.sideline && prev.memberId === entry.memberId
        && prev.pendingInteraction === entry.pendingInteraction
        && prev.projectionValues === entry.projectionValues
        && prev.completed === entry.completed && prev.hasDraft === entry.hasDraft
      ) return prev
      this.entryCache.set(entry.sessionId, entry)
      return entry
    })
    for (const id of this.entryCache.keys()) {
      if (!items.some(e => e.sessionId === id)) this.entryCache.delete(id)
    }
    const sameOrder = items.length === this.itemsCache.length && items.every((e, i) => e === this.itemsCache[i])
    if (!sameOrder) this.itemsCache = items
    const selected = this.selected
    const current = selected !== undefined
      && (items.some(item => item.sessionId === selected) || this.addresses.has(selected))
      ? selected
      : undefined
    return {
      items: this.itemsCache,
      current,
      state: this.listState,
      phase: this.listPhase,
      error: this.listError,
      subagentsByParent: Object.fromEntries(this.catalogs),
      jobsBySession: Object.fromEntries(this.jobsBySession),
      bandBySession: Object.fromEntries(this.bandBySession),
      currentAddress: current === undefined ? undefined : this.addresses.get(current),
    }
  }
}

/**
 * Keep client-side blank→false across a full list replace.
 * Upsert mutations already AND blanks; pull baselines must too.
 */
function reconcileBlankMonotonic(
  previous: readonly SessionSummary[],
  next: readonly SessionSummary[],
): SessionSummary[] {
  if (previous.length === 0) return [...next]
  const prevBlank = new Map(previous.map((s) => [s.sessionId, s.blank]))
  return next.map((s) => {
    if (!s.blank) return s
    if (prevBlank.get(s.sessionId) === false) return { ...s, blank: false }
    return s
  })
}

/**
 * Keep a known-good list title across a cold-miss pull (`title` omitted/null).
 * A non-empty wire title always wins (rename / Host recompute).
 */
function reconcileTitleSticky(
  previous: readonly SessionSummary[],
  next: readonly SessionSummary[],
): SessionSummary[] {
  if (previous.length === 0) return [...next]
  const prevTitle = new Map(
    previous.flatMap((s) => {
      const t = s.title?.trim()
      return t ? [[s.sessionId, s.title!] as const] : []
    }),
  )
  return next.map((s) => {
    const incoming = s.title?.trim()
    if (incoming) return s
    const kept = prevTitle.get(s.sessionId)
    if (kept === undefined) return s
    return { ...s, title: kept }
  })
}

/** Apply one list mutation without deriving display order. */
function applyMutation(summaries: readonly SessionSummary[], mutation: SessionListMutation): SessionSummary[] {
  switch (mutation.kind) {
    case 'upsert': {
      const existing = summaries.find(summary => summary.sessionId === mutation.summary.sessionId)
      if (existing === undefined) return [mutation.summary, ...summaries]
      const filled: SessionSummary = {
        ...existing,
        // Blank only lowers: a stale true (session-added racing the local
        // first send) never re-hides an already-surfaced session.
        blank: existing.blank && mutation.summary.blank,
        ...(existing.cwd === undefined && mutation.summary.cwd !== undefined ? { cwd: mutation.summary.cwd } : {}),
        ...(existing.parentSessionId === undefined && mutation.summary.parentSessionId !== undefined
          ? { parentSessionId: mutation.summary.parentSessionId } : {}),
        ...(existing.origin === undefined && mutation.summary.origin !== undefined
          ? { origin: mutation.summary.origin } : {}),
        // Newest wins, not fill-only: a blank-session preset switch replaces
        // the creation-time value, and every producer of this field (the
        // create echo, the select echo, a list row) reports the CURRENT one.
        ...(mutation.summary.agentPreset !== undefined
          ? { agentPreset: mutation.summary.agentPreset } : {}),
      }
      if (filled.cwd === existing.cwd && filled.parentSessionId === existing.parentSessionId
        && filled.origin === existing.origin && filled.blank === existing.blank
        && filled.agentPreset === existing.agentPreset) return [...summaries]
      return summaries.map(summary => summary.sessionId === mutation.summary.sessionId ? filled : summary)
    }
    case 'remove':
      return summaries.filter(summary => summary.sessionId !== mutation.sessionId)
    case 'status':
      // running:true doubles as the cross-client blank flip (a blank session
      // never runs, so the first running frame proves a message landed).
      return summaries.map(summary => summary.sessionId === mutation.sessionId
        && (summary.running !== mutation.running || (mutation.running && summary.blank))
        ? { ...summary, running: mutation.running, blank: summary.blank && !mutation.running }
        : summary)
    case 'activity':
      return summaries.map(summary => summary.sessionId === mutation.sessionId
        && mutation.updatedAt > summary.updatedAt
        ? { ...summary, updatedAt: mutation.updatedAt }
        : summary)
    case 'engaged':
      return summaries.map(summary => summary.sessionId === mutation.sessionId && summary.blank
        ? { ...summary, blank: false }
        : summary)
    case 'reblank':
      return summaries.map(summary => summary.sessionId === mutation.sessionId && !summary.blank
        ? { ...summary, blank: true }
        : summary)
    case 'draft':
      return summaries.map(summary => summary.sessionId === mutation.sessionId
        && summary.hasDraft !== mutation.hasDraft
        ? { ...summary, hasDraft: mutation.hasDraft }
        : summary)
    case 'thread': {
      return summaries.map((summary) => {
        if (summary.sessionId !== mutation.sessionId) return summary
        if (!mutation.bound) {
          const next: SessionSummary = { ...summary }
          delete next.mainline
          delete next.mainlineId
          if (mutation.sideline !== undefined) next.sideline = mutation.sideline
          else delete next.sideline
          return next
        }
        // Omitted mainline clears sticky chrome (Host dropped a placeholder
        // auto-mint). Omitted sideline keeps the prior caption — frames only
        // include sideline when one is present, and empty tips must not wipe it.
        const next: SessionSummary = { ...summary }
        if (mutation.mainline !== undefined) next.mainline = mutation.mainline
        else delete next.mainline
        if (mutation.mainlineId !== undefined) next.mainlineId = mutation.mainlineId
        else delete next.mainlineId
        if (mutation.sideline !== undefined) next.sideline = mutation.sideline
        return next
      })
    }
  }
}

/** Temporary source-plane bridge while the Host contract and client project build independently. */
function workspaceAttachSessionId(error: RpcError): SessionId | undefined {
  const candidate = error as unknown as { code: string; details: { sessionId?: SessionId } }
  return candidate.code === 'workspace-attach-failed' ? candidate.details.sessionId : undefined
}
