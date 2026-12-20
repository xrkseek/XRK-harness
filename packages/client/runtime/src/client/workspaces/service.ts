/** WorkspaceRuntime projects the Workspace object manager for UI consumers. */

import type { Context } from '@xrkseek/cordis'
import type {
  DirectoryListing, DirectoryPlace, IApiClient, RpcError,
  SessionId, WorkspaceId, WorkspaceView,
} from '@xrkseek/xrk-api-remotes/client'
import type { SnapshotStore } from '../contract/store.ts'
import { createSnapshotStore } from '../contract/store.ts'
import type { SessionsPort, SessionsPortList } from '../contract/sessions-port.ts'
import type { IWorkspaces } from '../contract/workspaces.ts'
import { mintClientSessionId } from '../sessions/service.ts'
import { WorkspaceManager, type WorkspaceListPhase } from './manager.ts'

/** Workspace list plus the two-baseline readiness and default-target projection. */
export interface WorkspaceListState {
  items: readonly WorkspaceView[]
  /**
   * Registry-global archive set in Host order: grouping surfaces hide these
   * sessions everywhere (workspace groups and the ungrouped bucket) while
   * their session logs and workspace accounting slots remain. A plain array
   * (store-engine vocabulary; immer drafts reject Sets) — membership lookups
   * build their own transient Set.
   */
  archivedSessionIds: readonly SessionId[]
  /**
   * Registry-global pin order (newest first). Mutually exclusive with
   * archive; pinned rows lead their section in the sidebar.
   */
  pinnedSessionIds: readonly SessionId[]
  /**
   * Registry-global workspace pin order (newest first). Pinned workspaces
   * lead the sidebar group list.
   */
  pinnedWorkspaceIds: readonly WorkspaceId[]
  state: 'idle' | 'loading' | 'error'
  phase: WorkspaceListPhase
  error: RpcError | null
  /** True only after both workspace.list and session.list have succeeded. */
  baselinesReady: boolean
  /** Most recently active Workspace, derived without changing `items` order. */
  recentWorkspaceId: WorkspaceId | undefined
}

/** Structured create failure for UI flows that distinguish Host business errors. */
export class WorkspaceCreateError extends Error {
  constructor(readonly rpcError: RpcError) {
    super(`workspace create failed: ${rpcError.code}: ${rpcError.message}`)
    this.name = 'WorkspaceCreateError'
  }
}

/**
 * Archive refused while turn / jobs / subagents still run (`session-active`).
 * UI should confirm, then retry with `force: true`.
 */
export class WorkspaceArchiveActiveError extends Error {
  constructor(readonly rpcError: Extract<RpcError, { code: 'session-active' }>) {
    super(`session archive refused: ${rpcError.code}: ${rpcError.message}`)
    this.name = 'WorkspaceArchiveActiveError'
  }
}

/** Structured browse failure so the directory browser can branch on Host business codes. */
export class DirectoryBrowseError extends Error {
  constructor(readonly rpcError: RpcError) {
    super(`directory browse failed: ${rpcError.code}: ${rpcError.message}`)
    this.name = 'DirectoryBrowseError'
  }
}

/** Real Workspace object layer and Host actions. */
export class WorkspaceRuntime implements IWorkspaces {
  /** UI-facing immutable projection; the manager remains wire truth. */
  readonly list: SnapshotStore<WorkspaceListState>
  /** Workspace baseline and frame owner. */
  private readonly manager: WorkspaceManager
  /** In-flight blank-session creates keyed by workspace (connectWorkspace coalescing). */
  private readonly connecting = new Map<WorkspaceId, Promise<SessionId>>()
  /** Guards the runtime-owned one-shot initial-selection subscription. */
  private initialSelectionStarted = false

  /**
   * @param ctx - client root context.
   * @param api - shared wire client.
   * @param sessions - cross-domain sessions face used for recency and blank-session reuse.
   */
  constructor(ctx: Context, private readonly api: IApiClient, private readonly sessions: SessionsPort) {
    this.manager = new WorkspaceManager(api)
    this.list = createSnapshotStore<WorkspaceListState>({
      items: [], archivedSessionIds: [], pinnedSessionIds: [], pinnedWorkspaceIds: [],
      state: 'idle', phase: 'pending', error: null,
      baselinesReady: false, recentWorkspaceId: undefined,
    })
    this.manager.subscribe(() => { this.project() })
    this.sessions.list.subscribe(() => { this.project() })
    ctx.reflect.provide('workspaces', this, undefined)
  }

  /**
   * Resolve the session a New Session flow lands in once this Workspace is
   * chosen: reuse the workspace's existing blank session when one is in the
   * list mirror, else create a fresh one on the host (`session.create` births
   * the full Session+Agent — the client holds no intermediate state). The
   * caller owns navigation: take the returned id to `sessions.open`.
   * Resolution guarantee (both arms): the returned id is already in the list
   * store and `sessions.binding(id)` resolves synchronously — draft hand-off
   * may write the new scope's machine before opening.
   * @param workspaceId - chosen Workspace (must be in the workspace list).
   * @returns the reused or newly created session id.
   */
  async connectWorkspace(workspaceId: WorkspaceId): Promise<SessionId> {
    const workspace = this.list.getSnapshot().items.find(item => item.workspaceId === workspaceId)
    if (workspace === undefined) throw new Error(`workspaces.connectWorkspace: unknown workspace ${workspaceId}`)
    // Coalesce concurrent connects: a create's summary lands without cwd
    // until the host frame arrives, so a second call inside that window
    // would miss the reuse scan and mint another hidden blank session.
    const inflight = this.connecting.get(workspaceId)
    if (inflight !== undefined) return inflight
    // Reuse requires workspace membership (id in sessionIds AND same
    // canonical cwd — the host's own membership rule), never cwd alone:
    // a cwd match can belong to no account (sessions the CLI/TUI birthed at
    // the host cwd, or a deleted/recreated registration) and reusing it
    // would open a session no grouping surface shows under this workspace.
    // An archived blank is never reused either: reuse would open a session
    // no grouping surface can show, so New Session mints a fresh one instead.
    const archived = this.list.getSnapshot().archivedSessionIds
    const sessions = this.sessions.list.getSnapshot()
    const currentId = sessions.current
    const currentRow = currentId === undefined ? undefined : sessions.byId[currentId]
    for (const id of sessions.ids) {
      const summary = sessions.byId[id]
      if (summary === undefined || !summary.blank) continue
      // Subagent children are catalog-addressed, not New Session blanks —
      // reusing one keeps the one-shot read-only composer after 「新会话」.
      if (summary.origin === 'subagent') continue
      if (summary.cwd === workspace.path
        && workspace.sessionIds.includes(summary.id)
        && !archived.includes(summary.id)) {
        // A leftover empty composer must not swallow New Session from a live
        // chat: that blank never received inheritFrom, so the trigger stays
        // 「选择模型」 while Status on the source still shows the route.
        // Face `session.create` + boot `pruneExcessBlankSessions` then wipe
        // the abandoned blanks so they do not pile up in sessions.db.
        if (
          currentId !== undefined
          && currentId !== summary.id
          && currentRow !== undefined
          && !currentRow.blank
        ) {
          continue
        }
        return summary.id
      }
    }
    const identityMemberId =
      workspace.kind === 'agent-home' && typeof workspace.boundMemberId === 'string'
        ? workspace.boundMemberId.trim()
        : ''
    // Preallocate paints the blank row before Host returns; await create so
    // callers (startSession / initial selection) never open a ghost id, and
    // create failures reject this promise instead of becoming unhandled.
    const sessionId = mintClientSessionId()
    this.manager.noteSessionAttached(workspaceId, sessionId)
    const attempt = this.sessions.create({
      workspaceId,
      localCwd: workspace.path,
      sessionId,
      // A New Session opens from wherever the user was: carry that session's
      // effective model route over instead of making them pick again. Read
      // from the pre-create snapshot, so the new session cannot be its own source.
      ...(sessions.current === undefined ? {} : { inheritFrom: sessions.current }),
      ...(identityMemberId ? { memberId: identityMemberId } : {}),
    })
      .then((id) => {
        // Face usually echoes the preallocated id; if Host minted another,
        // swap optimistic membership so the sidebar never keeps a ghost.
        if (id !== sessionId) {
          this.manager.noteSessionDetached(workspaceId, sessionId)
          this.manager.noteSessionAttached(workspaceId, id)
        }
        return id
      })
      .catch((err) => {
        // Create painted membership before Host ack; roll it back with the row.
        this.manager.noteSessionDetached(workspaceId, sessionId)
        throw err
      })
      .finally(() => { this.connecting.delete(workspaceId) })
    this.connecting.set(workspaceId, attempt)
    return attempt
  }

  /**
   * Follow the first complete Workspace/Session baseline and select a default
   * session exactly once. A restored current session wins; otherwise the most
   * recent Workspace is connected (reusing or creating its blank session).
   * Later explicit clears stay cleared instead of retriggering this startup
   * policy. A failed connect may retry on the next baseline projection.
   * @returns disposer for the baseline subscription; late work cannot navigate after disposal.
   */
  startInitialSelection(): () => void {
    if (this.initialSelectionStarted) {
      throw new Error('workspaces.startInitialSelection: already started')
    }
    this.initialSelectionStarted = true
    let state: 'waiting' | 'connecting' | 'done' = 'waiting'
    let disposed = false
    const reconcile = (): void => {
      if (disposed || state !== 'waiting') return
      const workspace = this.list.getSnapshot()
      if (!workspace.baselinesReady) return
      const current = this.sessions.list.getSnapshot().current
      const target = workspace.recentWorkspaceId
      if (current !== undefined || target === undefined) {
        state = 'done'
        return
      }
      state = 'connecting'
      void this.connectWorkspace(target).then(
        (sessionId) => {
          if (disposed) return
          if (this.sessions.list.getSnapshot().current === undefined) {
            this.sessions.open(sessionId)
          }
          state = 'done'
        },
        (reason: unknown) => {
          if (disposed) return
          state = 'waiting'
          console.warn('initial workspace selection failed:', reason)
        },
      )
    }
    const unsubscribe = this.list.subscribe(reconcile)
    reconcile()
    return () => {
      disposed = true
      unsubscribe()
    }
  }

  /**
   * The shared New Session action behind the shell entry points (sidebar
   * button, workspace browser): resolve the target Workspace — explicit wins,
   * then the current Session's Workspace, then the recent-Workspace
   * projection — connect its blank session and navigate there; with no
   * Workspace at all, clear the selection into the New Session view state.
   * Connect failures are non-fatal (console diagnostics; the current view
   * stays usable).
   * @param workspaceId - explicit target Workspace for scoped actions.
   */
  startSession(workspaceId?: WorkspaceId): void {
    const workspace = this.list.getSnapshot()
    const sessions = this.sessions.list.getSnapshot()
    const current = sessions.current
    const target = workspaceId
      ?? workspaceIdForNewSession(workspace.items, sessions, current)
      ?? workspace.recentWorkspaceId
    if (target === undefined) {
      this.sessions.clear()
      return
    }
    void this.connectWorkspace(target).then(
      (sessionId) => { this.sessions.open(sessionId) },
      (reason: unknown) => { console.warn('new session failed:', reason) },
    )
  }

  /**
   * Register an existing path as a Workspace.
   * @param input - the Host create payload.
   * @returns the created or idempotently resolved Workspace.
   */
  async create(input: { path: string }): Promise<WorkspaceView> {
    const result = await this.manager.create(input)
    if (!result.ok) throw new WorkspaceCreateError(result.error)
    return result.value.workspace
  }

  /**
   * Mint an outsource sandbox. Omit path → Host default under channel-sandboxes.
   * @param input - Host createChannel payload.
   * @returns the created or resolved channel Workspace.
   */
  async createChannel(input: {
    path?: string
    title?: string
    hang?: 'sunflower' | 'coding' | 'both'
    injectProfile?: 'company' | 'seat' | 'sandbox-thin' | 'sandbox-zero'
    toolSurface?: 'im-channel' | 'a2a-peer' | 'acp-editor' | 'opencode-compat' | 'custom'
    template?: 'chat' | 'research' | 'lightTools' | 'custom'
    bridges?: ReadonlyArray<'im-gateway' | 'a2a' | 'acp' | 'none' | 'custom'>
    members?: ReadonlyArray<string>
    tools?: { mode: 'allow' | 'deny'; names: ReadonlyArray<string> }
    extraWritableRoots?: ReadonlyArray<string>
  }): Promise<WorkspaceView> {
    const result = await this.manager.createChannel(input)
    if (!result.ok) throw new WorkspaceCreateError(result.error)
    return result.value.workspace
  }

  /**
   * Revise an outsource desk DeployManifest.
   * @param input - workspaceId + optional patches.
   * @returns the updated Workspace view.
   */
  async patchChannel(input: {
    workspaceId: WorkspaceId
    title?: string
    hang?: 'sunflower' | 'coding' | 'both'
    injectProfile?: 'company' | 'seat' | 'sandbox-thin' | 'sandbox-zero'
    toolSurface?: 'im-channel' | 'a2a-peer' | 'acp-editor' | 'opencode-compat' | 'custom'
    tools?: { mode: 'allow' | 'deny'; names: ReadonlyArray<string> } | null
    extraWritableRoots?: ReadonlyArray<string>
  }): Promise<WorkspaceView> {
    const result = await this.manager.patchChannel(input)
    if (!result.ok) throw new WorkspaceCreateError(result.error)
    return result.value.workspace
  }

  /**
   * Open the Host's native directory picker (the `native` capability).
   * @returns the selected path, or null when the user cancelled.
   */
  async pickDirectory(): Promise<string | null> {
    const response = await this.api.host.pickDirectory({})
    if (!response.result.ok) {
      throw new Error(`directory picker failed: ${response.result.error.message}`)
    }
    return response.result.value.path
  }

  /**
   * List one directory level through the Host's `browse` capability.
   * @param path - absolute directory to list; absent lists the Host home directory.
   * @param signal - aborts the wire request (and the Host's scan) when the caller supersedes it.
   * @returns the level's listing with breadcrumb ancestry.
   */
  async listDirectory(path?: string, signal?: AbortSignal): Promise<DirectoryListing> {
    const response = await this.api.host.listDirectory(path === undefined ? {} : { path }, signal)
    if (!response.result.ok) throw new DirectoryBrowseError(response.result.error)
    return response.result.value
  }

  /**
   * Places for the in-app picker (home, profile folders that exist, drives).
   */
  async listDirectoryPlaces(): Promise<readonly DirectoryPlace[]> {
    const response = await this.api.host.listDirectoryPlaces({})
    if (!response.result.ok) throw new DirectoryBrowseError(response.result.error)
    return response.result.value.places
  }

  /**
   * Create one child directory through the Host's `browse` capability.
   * @param path - absolute existing parent directory.
   * @param name - single non-blank path segment.
   * @returns the created directory's absolute path.
   */
  async createDirectory(path: string, name: string): Promise<string> {
    const response = await this.api.host.createDirectory({ path, name })
    if (!response.result.ok) throw new DirectoryBrowseError(response.result.error)
    return response.result.value.path
  }

  /**
   * Open a filesystem path with the Host operating system's default application,
   * or reveal it in the desktop file manager when `options.reveal` is set.
   * @param path - absolute or host-resolvable path.
   * @param options - optional reveal-in-folder gesture.
   */
  async openPath(path: string, options?: { readonly reveal?: boolean }): Promise<void> {
    const response = await this.api.host.openPath({
      path,
      ...(options?.reveal === true ? { reveal: true } : {}),
    })
    if (!response.result.ok) {
      throw new Error(`path open failed: ${response.result.error.message}`)
    }
  }

  /**
   * Rename a Workspace.
   * @param workspaceId - target workspace.
   * @param title - new display title (trimmed non-empty by the Host).
   * @returns the renamed Workspace view.
   */
  async rename(workspaceId: WorkspaceId, title: string): Promise<WorkspaceView> {
    const result = await this.manager.rename(workspaceId, title)
    if (!result.ok) throw new Error(`workspace rename failed: ${result.error.code}: ${result.error.message}`)
    return result.value.workspace
  }

  /**
   * Delete one Workspace registration. Sessions, session logs, and the
   * directory remain Host-owned outside this operation.
   * @param workspaceId - target workspace.
   */
  async delete(workspaceId: WorkspaceId): Promise<void> {
    const result = await this.manager.delete(workspaceId)
    if (!result.ok) throw new Error(`workspace delete failed: ${result.error.code}: ${result.error.message}`)
  }

  /**
   * Move a Workspace within the durable registry display order.
   * @param workspaceId - Workspace to move.
   * @param beforeWorkspaceId - Anchor workspace; omitted appends.
   */
  async insertBefore(workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId): Promise<void> {
    const result = await this.manager.insertBefore(workspaceId, beforeWorkspaceId)
    if (!result.ok) throw new Error(`workspace reorder failed: ${result.error.code}: ${result.error.message}`)
  }

  /**
   * Archive a session into the registry-global set. Clearing an archived
   * current selection is the projection sweep's job (one rule for the local
   * echo and a remote tab's frame alike).
   * @param sessionId - session to archive.
   */
  async archiveSession(sessionId: SessionId, options?: { force?: boolean }): Promise<void> {
    // Non-force + local running → Host will refuse with session-active. Skip
    // optimistic paint so the sidebar does not flash into archive then roll
    // back before the force modal. Force (user already confirmed) and idle
    // stay optimistic so empty archives still feel instant.
    const force = options?.force === true
    const locallyRunning = this.sessions.list.getSnapshot().byId[sessionId]?.running === true
    const result = await this.manager.archiveSession(sessionId, {
      ...(force ? { force: true } : {}),
      ...(force || !locallyRunning ? {} : { optimistic: false }),
    })
    if (!result.ok) {
      if (result.error.code === 'session-active') {
        throw new WorkspaceArchiveActiveError(result.error)
      }
      throw new Error(`session archive failed: ${result.error.code}: ${result.error.message}`)
    }
  }

  /**
   * Restore a session from the registry-global archive set. Accounting was
   * kept on archive, so the session reappears in its recorded workspace order.
   * @param sessionId - session to unarchive.
   */
  async unarchiveSession(sessionId: SessionId): Promise<void> {
    const result = await this.manager.unarchiveSession(sessionId)
    if (!result.ok) throw new Error(`session unarchive failed: ${result.error.code}: ${result.error.message}`)
  }

  /**
   * Pin a session (newest-first). May clear archive membership.
   * @param sessionId - session to pin.
   */
  async pinSession(sessionId: SessionId): Promise<void> {
    const result = await this.manager.pinSession(sessionId)
    if (!result.ok) throw new Error(`session pin failed: ${result.error.code}: ${result.error.message}`)
  }

  /**
   * Unpin a session.
   * @param sessionId - session to unpin.
   */
  async unpinSession(sessionId: SessionId): Promise<void> {
    const result = await this.manager.unpinSession(sessionId)
    if (!result.ok) throw new Error(`session unpin failed: ${result.error.code}: ${result.error.message}`)
  }

  /**
   * Pin a workspace (newest-first). Leads the sidebar group list.
   * @param workspaceId - workspace to pin.
   */
  async pinWorkspace(workspaceId: WorkspaceId): Promise<void> {
    const result = await this.manager.pinWorkspace(workspaceId)
    if (!result.ok) throw new Error(`workspace pin failed: ${result.error.code}: ${result.error.message}`)
  }

  /**
   * Unpin a workspace.
   * @param workspaceId - workspace to unpin.
   */
  async unpinWorkspace(workspaceId: WorkspaceId): Promise<void> {
    const result = await this.manager.unpinWorkspace(workspaceId)
    if (!result.ok) throw new Error(`workspace unpin failed: ${result.error.code}: ${result.error.message}`)
  }

  /**
   * Move a session within its Workspace's manual order (DOM-insertBefore-like).
   * @param workspaceId - owning workspace.
   * @param sessionId - accounted session to move.
   * @param beforeSessionId - accounted anchor to insert before; omitted appends.
   * @returns the updated Workspace view.
   */
  async insertSessionBefore(
    workspaceId: WorkspaceId,
    sessionId: SessionId,
    beforeSessionId?: SessionId,
  ): Promise<WorkspaceView> {
    const result = await this.manager.insertSessionBefore(workspaceId, sessionId, beforeSessionId)
    if (!result.ok) throw new Error(`workspace move failed: ${result.error.code}: ${result.error.message}`)
    return result.value.workspace
  }

  /**
   * Refresh the workspace baseline, reusing an in-flight pull.
   * @returns completion of the current or newly started workspace baseline pull.
   */
  refresh(): Promise<void> {
    return this.manager.refresh()
  }

  /**
   * Route a Host stream envelope into the Workspace object layer.
   * @param envelope - validated Host stream envelope.
   */
  handleHostEnvelope(envelope: Parameters<WorkspaceManager['handleHostEnvelope']>[0]): void {
    this.manager.handleHostEnvelope(envelope)
  }

  /** Rebuild the Workspace baseline after connection. */
  handleConnected(): void {
    this.manager.handleConnected()
  }

  private project(): void {
    const workspace = this.manager.getSnapshot()
    const sessions = this.sessions.list.getSnapshot()
    const baselinesReady = workspace.phase === 'ready' && sessions.phase === 'ready'
    // An archived current selection clears into the New Session view state —
    // a hidden row must not stay open behind the list. Sweeping here covers
    // every install path with one rule: the local unary echo, another tab's
    // changed frame, and a reconnect baseline restoring a persisted
    // selection that was archived while this client was away.
    if (sessions.current !== undefined && workspace.archivedSessionIds.includes(sessions.current)) {
      this.sessions.clear()
    }
    this.list.set({
      items: workspace.items,
      archivedSessionIds: workspace.archivedSessionIds,
      pinnedSessionIds: workspace.pinnedSessionIds,
      pinnedWorkspaceIds: workspace.pinnedWorkspaceIds,
      state: workspace.state,
      phase: workspace.phase,
      error: workspace.error,
      baselinesReady,
      recentWorkspaceId: baselinesReady ? recentWorkspace(workspace.items, sessions.byId) : undefined,
    })
  }
}

/**
 * New Session from a subagent child belongs on the parent's workspace, not
 * whatever catalog membership the child picked up (including a mistaken Host
 * default root).
 */
function workspaceIdForNewSession(
  workspaces: readonly WorkspaceView[],
  sessions: SessionsPortList,
  current: SessionId | undefined,
): WorkspaceId | undefined {
  if (current === undefined) return undefined
  let id: SessionId | undefined = current
  const seen = new Set<SessionId>()
  while (id !== undefined && !seen.has(id)) {
    seen.add(id)
    const summary = sessions.byId[id]
    if (summary?.origin === 'subagent' && summary.parentId !== undefined) {
      id = summary.parentId
      continue
    }
    break
  }
  const anchor = id ?? current
  // Membership of the current child must not win: Host often lists the
  // default workspace first, and the child may sit there by mistake.
  return workspaces.find(item => item.sessionIds.includes(anchor))?.workspaceId
}

/** Stable tie-breaking follows Host Workspace order. */
function recentWorkspace(
  workspaces: readonly WorkspaceView[],
  sessions: SessionsPortList['byId'],
): WorkspaceId | undefined {
  let selected: WorkspaceId | undefined
  let selectedTime = Number.NEGATIVE_INFINITY
  for (const workspace of workspaces) {
    let latest = Number.NEGATIVE_INFINITY
    for (const sessionId of workspace.sessionIds) {
      const session = sessions[sessionId]
      if (session !== undefined) latest = Math.max(latest, session.updatedAt)
    }
    if (latest === Number.NEGATIVE_INFINITY) latest = Date.parse(workspace.createdAt)
    if (selected === undefined || latest > selectedTime) {
      selected = workspace.workspaceId
      selectedTime = latest
    }
  }
  return selected
}
