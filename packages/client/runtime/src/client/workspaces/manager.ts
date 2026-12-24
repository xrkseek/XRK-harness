/** Workspace baseline, incremental-frame, and unary-action owner. */

import type {
  HostFrame, IApiClient, RpcError, RpcRequest, RpcResult, SessionId, WorkspaceId, WorkspaceView,
} from '@xrkseek/xrk-api-remotes/client'
import { transportError } from '@xrkseek/xrk-host-apiproxy/api'
import { Notifier } from '../sessions/notifier.ts'
import { Workspace, type WorkspaceCreateInput } from './workspace.ts'

/** Monotone workspace-list arrival lifecycle. */
export type WorkspaceListPhase = 'pending' | 'ready'

/** Immutable workspace-list snapshot. */
export interface WorkspaceListSnapshot {
  items: readonly WorkspaceView[]
  /**
   * Registry-global archive set in Host order (hidden from grouping
   * surfaces; accounting slots retained). A plain array, not a Set: public
   * snapshot state stays in the store engine's plain-data vocabulary
   * (immer drafts reject Sets without the MapSet plugin); membership
   * lookups build their own transient Set where they need one.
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
}

type WorkspaceDelta =
  | { type: 'upsert'; workspace: WorkspaceView }
  | { type: 'remove'; workspaceId: WorkspaceId }
  | { type: 'order'; workspaceIds: readonly WorkspaceId[] }
  | { type: 'archived'; archivedSessionIds: readonly SessionId[] }
  | { type: 'pinned'; pinnedSessionIds: readonly SessionId[] }
  | { type: 'pinnedWorkspaces'; pinnedWorkspaceIds: readonly WorkspaceId[] }

/**
 * Overlay in-flight optimistic adds/removes onto a Host-authored id list.
 * Removals win over Host membership; adds append when still missing.
 */
function mergeMembershipPending<T extends string>(
  ids: readonly T[],
  add: ReadonlySet<T>,
  remove: ReadonlySet<T>,
): T[] {
  if (add.size === 0 && remove.size === 0) return [...ids]
  const next: T[] = []
  for (const id of ids) {
    if (!remove.has(id)) next.push(id)
  }
  for (const id of add) {
    if (!next.includes(id)) next.push(id)
  }
  return next
}

/** Workspace object cluster driven by one list baseline and changed-frame upserts. */
export class WorkspaceManager {
  private items: Workspace[] = []
  private itemViewsSource: readonly Workspace[] | null = null
  private itemViewsCache: readonly WorkspaceView[] = []
  // Full-snapshot state (list response / unary response / changed frame all
  // carry the complete set), so deltas never merge — installs replace.
  private archivedSessionIds: readonly SessionId[] = []
  private pinnedSessionIds: readonly SessionId[] = []
  private pinnedWorkspaceIds: readonly WorkspaceId[] = []
  private state: WorkspaceListSnapshot['state'] = 'idle'
  private phase: WorkspaceListPhase = 'pending'
  private error: RpcError | null = null
  private inflight: Promise<void> | null = null
  /**
   * Deltas recorded while {@link refresh} is in flight (items + membership).
   * Replayed over the list baseline so a stale list cannot wipe a newer
   * Host frame — same role as item upsert/remove/order, one path.
   */
  private refreshFrames: WorkspaceDelta[] | null = null
  /** Latest local reorder request; only its unary echo may install order. */
  private orderRequestGeneration = 0
  /** Increments on order frames so a later remote commit outranks an older unary echo. */
  private orderFrameGeneration = 0
  /** Latest local archive/unarchive mutation; only its echo may install after optimism. */
  private archiveRequestGeneration = 0
  /** Increments on archived-sessions-changed frames (outranks older unary echoes). */
  private archiveFrameGeneration = 0
  /**
   * In-flight optimistic membership. Every install* (refresh, Host frame,
   * unary echo) re-applies these so a stale baseline / older frame cannot
   * flash the sidebar mid-RPC.
   */
  private readonly pendingArchiveAdds = new Set<SessionId>()
  private readonly pendingArchiveRemoves = new Set<SessionId>()
  private readonly pendingPinAdds = new Set<SessionId>()
  private readonly pendingPinRemoves = new Set<SessionId>()
  private readonly pendingWorkspacePinAdds = new Set<WorkspaceId>()
  private readonly pendingWorkspacePinRemoves = new Set<WorkspaceId>()
  /** Latest local pin/unpin mutation; only its echo may install after optimism. */
  private pinRequestGeneration = 0
  /** Increments on pinned-sessions-changed frames (outranks older unary echoes). */
  private pinFrameGeneration = 0
  /** Latest local workspace pin/unpin; only its echo may install after optimism. */
  private workspacePinRequestGeneration = 0
  /** Increments on pinned-workspaces-changed frames. */
  private workspacePinFrameGeneration = 0
  /**
   * In-flight workspace reorder paint. While set, Host order frames / list
   * baselines must not reshuffle the sidebar (same flash class as archive).
   * {@link committedOrder} stays the pre-mutation rollback baseline.
   */
  private pendingOrder: WorkspaceId[] | null = null
  /** Last complete order accepted from a Host baseline, frame, or current unary echo. */
  private committedOrder: WorkspaceId[] = []
  /**
   * Ids this process has seen removed, kept for the connection's lifetime so
   * a late changed frame or a stale baseline row cannot resurrect a deleted
   * row. Correctness rests on Host ids never being reused (the registry mints
   * a fresh `randomUUID` per record, including when the same directory is
   * registered again) — a path-derived id scheme would turn these entries
   * into permanent blindfolds and must clear them instead.
   */
  private readonly removedIds = new Set<WorkspaceId>()
  private snapshotCache: WorkspaceListSnapshot
  private readonly notifier = new Notifier(() => {
    this.snapshotCache = this.buildSnapshot()
  })

  /** @param api - shared wire client. */
  constructor(private readonly api: IApiClient) {
    this.snapshotCache = this.buildSnapshot()
  }

  /**
   * Refresh from workspace.list. The first successful response establishes
   * Host order; later responses re-establish the durable order so reconnects
   * adopt reorders committed while this client was offline. Frames arriving
   * during the RPC are replayed over its response.
   * @returns the shared in-flight refresh.
   */
  refresh(): Promise<void> {
    if (this.inflight !== null) return this.inflight
    this.state = 'loading'
    this.error = null
    const frames: WorkspaceDelta[] = []
    this.refreshFrames = frames
    this.notifier.markDirty()
    this.inflight = (async () => {
      try {
        const { result } = await this.api.workspace.list({})
        if (result.ok) {
          let items = result.value.items
          items = items.filter(workspace => !this.removedIds.has(workspace.workspaceId))
          let archivedSessionIds = result.value.archivedSessionIds
          let pinnedSessionIds = result.value.pinnedSessionIds
          let pinnedWorkspaceIds = result.value.pinnedWorkspaceIds
          for (const delta of frames) {
            if (delta.type === 'archived') archivedSessionIds = delta.archivedSessionIds
            else if (delta.type === 'pinned') pinnedSessionIds = delta.pinnedSessionIds
            else if (delta.type === 'pinnedWorkspaces') {
              pinnedWorkspaceIds = delta.pinnedWorkspaceIds
            } else {
              items = applyWorkspaceDelta(items, delta)
            }
          }
          // Stop recording before install* so settle does not re-queue itself.
          this.refreshFrames = null
          this.installViews(items)
          // installViews rebuilds item identity; re-apply in-flight drag paint.
          if (this.pendingOrder !== null) this.applyOrderRanks(this.pendingOrder)
          this.installArchived(archivedSessionIds)
          this.installPinned(pinnedSessionIds)
          this.installPinnedWorkspaces(pinnedWorkspaceIds)
          this.state = 'idle'
          this.phase = 'ready'
        } else {
          this.state = 'error'
          this.error = result.error
        }
      } catch (error) {
        this.state = 'error'
        const folded = transportError<never>(error)
        /* v8 ignore next -- transportError always returns the failure branch. */
        this.error = folded.ok ? null : folded.error
      } finally {
        this.refreshFrames = null
        this.inflight = null
        this.notifier.markDirty()
      }
    })()
    return this.inflight
  }

  /**
   * Create or resolve a real Workspace, then publish its returned snapshot
   * without waiting for the changed frame.
   * @param input - the existing absolute path to adopt.
   * @returns the wire result.
   */
  async create(input: WorkspaceCreateInput): Promise<RpcResult<{ workspace: WorkspaceView; created: boolean }>> {
    const workspace = new Workspace(this.api, input)
    const completion = workspace.materialize()
    if (completion === undefined) throw new Error('a local Workspace must be materializable')
    const result = await completion
    if (result.ok) this.upsert(result.value.workspace, workspace)
    return result
  }

  /**
   * Mint a user outsource sandbox (`workspace.createChannel`), then publish.
   * @param input - optional path (omit → Host default under channel-sandboxes).
   * @returns the wire result.
   */
  async createChannel(input: {
    readonly path?: string
    readonly title?: string
    readonly hang?: 'sunflower' | 'coding' | 'both'
    readonly injectProfile?: 'company' | 'seat' | 'sandbox-thin' | 'sandbox-zero'
    readonly toolSurface?: 'im-channel' | 'a2a-peer' | 'acp-editor' | 'opencode-compat' | 'custom'
    readonly template?: 'chat' | 'research' | 'lightTools' | 'custom'
    readonly bridges?: ReadonlyArray<'im-gateway' | 'a2a' | 'acp' | 'none' | 'custom'>
    readonly members?: ReadonlyArray<string>
    readonly tools?: { readonly mode: 'allow' | 'deny'; readonly names: ReadonlyArray<string> }
    readonly extraWritableRoots?: ReadonlyArray<string>
  }): Promise<RpcResult<{ workspace: WorkspaceView; created: boolean }>> {
    const { result } = await this.api.workspace.createChannel({
      ...(input.path !== undefined ? { path: input.path } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.hang !== undefined ? { hang: input.hang } : {}),
      ...(input.injectProfile !== undefined
        ? { injectProfile: input.injectProfile }
        : {}),
      ...(input.toolSurface !== undefined
        ? { toolSurface: input.toolSurface }
        : {}),
      ...(input.template !== undefined ? { template: input.template } : {}),
      ...(input.bridges !== undefined ? { bridges: [...input.bridges] } : {}),
      ...(input.members !== undefined ? { members: [...input.members] } : {}),
      ...(input.tools !== undefined
        ? { tools: { mode: input.tools.mode, names: [...input.tools.names] } }
        : {}),
      ...(input.extraWritableRoots !== undefined
        ? { extraWritableRoots: [...input.extraWritableRoots] }
        : {}),
    })
    if (result.ok) this.upsert(result.value.workspace)
    return result
  }

  /**
   * Patch outsource DeployManifest (`workspace.patchChannel`), then publish.
   * @param input - workspaceId + optional title/tools/inject/hang.
   * @returns the wire result.
   */
  async patchChannel(input: {
    readonly workspaceId: WorkspaceId
    readonly title?: string
    readonly hang?: 'sunflower' | 'coding' | 'both'
    readonly injectProfile?: 'company' | 'seat' | 'sandbox-thin' | 'sandbox-zero'
    readonly toolSurface?: 'im-channel' | 'a2a-peer' | 'acp-editor' | 'opencode-compat' | 'custom'
    readonly tools?: { readonly mode: 'allow' | 'deny'; readonly names: ReadonlyArray<string> } | null
    readonly extraWritableRoots?: ReadonlyArray<string>
  }): Promise<RpcResult<{ workspace: WorkspaceView }>> {
    const { result } = await this.api.workspace.patchChannel({
      workspaceId: input.workspaceId,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.hang !== undefined ? { hang: input.hang } : {}),
      ...(input.injectProfile !== undefined
        ? { injectProfile: input.injectProfile }
        : {}),
      ...(input.toolSurface !== undefined
        ? { toolSurface: input.toolSurface }
        : {}),
      ...(input.tools !== undefined
        ? {
            tools: input.tools === null
              ? null
              : { mode: input.tools.mode, names: [...input.tools.names] },
          }
        : {}),
      ...(input.extraWritableRoots !== undefined
        ? { extraWritableRoots: [...input.extraWritableRoots] }
        : {}),
    })
    if (result.ok) this.upsert(result.value.workspace)
    return result
  }

  /**
   * Rename a Workspace, then publish its returned snapshot without waiting
   * for the changed frame.
   * @param workspaceId - target workspace.
   * @param title - new display title.
   * @returns the wire result.
   */
  async rename(workspaceId: WorkspaceId, title: string): Promise<RpcResult<{ workspace: WorkspaceView }>> {
    const { result } = await this.api.workspace.rename({ workspaceId, title })
    if (result.ok) this.upsert(result.value.workspace)
    return result
  }

  /**
   * Delete a Workspace registration and remove its local projection from the
   * unary response without waiting for the Host frame.
   * @param workspaceId - target workspace.
   * @returns the wire result.
   */
  async delete(workspaceId: WorkspaceId): Promise<RpcResult<{ deleted: true }>> {
    const { result } = await this.api.workspace.delete({ workspaceId })
    if (result.ok) this.remove(workspaceId, true)
    return result
  }

  /**
   * Move a Workspace within the registry display order and install the full
   * returned order without waiting for the Host frame.
   * @param workspaceId - Workspace to move.
   * @param beforeWorkspaceId - Anchor workspace; omitted appends.
   * @returns the wire result.
   */
  async insertBefore(
    workspaceId: WorkspaceId,
    beforeWorkspaceId?: WorkspaceId,
  ): Promise<RpcResult<{ workspaceIds: WorkspaceId[]; pinnedWorkspaceIds: WorkspaceId[] }>> {
    const requestGeneration = ++this.orderRequestGeneration
    const frameGeneration = this.orderFrameGeneration
    const localOrder = this.itemViews().map(workspace => workspace.workspaceId)
    const painted = insertIdBefore(localOrder, workspaceId, beforeWorkspaceId)
    this.pendingOrder = painted
    this.applyOrderRanks(painted)
    let result: RpcResult<{ workspaceIds: WorkspaceId[]; pinnedWorkspaceIds: WorkspaceId[] }>
    try {
      ;({ result } = await this.api.workspace.insertBefore({
        workspaceId,
        ...beforeWorkspaceId === undefined ? {} : { beforeWorkspaceId },
      }))
    } catch (error) {
      if (requestGeneration === this.orderRequestGeneration
        && frameGeneration === this.orderFrameGeneration) {
        this.pendingOrder = null
        this.installOrder(this.committedOrder)
      }
      throw error
    }
    // A newer local insertBefore owns pendingOrder / paint — leave it alone.
    if (requestGeneration !== this.orderRequestGeneration
      || frameGeneration !== this.orderFrameGeneration) {
      return result
    }
    this.pendingOrder = null
    if (result.ok) {
      this.installOrder(result.value.workspaceIds, true)
      this.installPinnedWorkspaces(result.value.pinnedWorkspaceIds)
    } else {
      this.installOrder(this.committedOrder)
    }
    return result
  }

  /**
   * Move a session within its Workspace's manual order, then publish the
   * returned snapshot without waiting for the changed frame.
   * @param workspaceId - owning workspace.
   * @param sessionId - accounted session to move.
   * @param beforeSessionId - accounted anchor to insert before; omitted appends.
   * @returns the wire result.
   */
  async insertSessionBefore(
    workspaceId: WorkspaceId,
    sessionId: SessionId,
    beforeSessionId?: SessionId,
  ): Promise<RpcResult<{ workspace: WorkspaceView }>> {
    const { result } = await this.api.workspace.insertSessionBefore({
      workspaceId, sessionId,
      ...beforeSessionId === undefined ? {} : { beforeSessionId },
    })
    if (result.ok) this.upsert(result.value.workspace)
    return result
  }

  /**
   * Archive one session (sidebar usually moves now), then reconcile from the
   * unary echo / Host frame.
   *
   * Concurrent archive of A then B must not share a whole-set rollback: a
   * failed B used to restore `prev=[A]` and leave a ghost when A never
   * committed, and a stale A failure left B's optimism stranded. Failures
   * drop **only** this id; successes install the Host set when this request
   * still owns the fence, otherwise union this id so a peer's paint is not
   * erased.
   *
   * Pass `optimistic: false` when a non-force archive is likely to hit
   * `session-active` (local running) — otherwise the row flashes into the
   * archive set, rolls back, then the force modal opens.
   * @param sessionId - session to archive.
   * @returns the wire result.
   */
  async archiveSession(
    sessionId: SessionId,
    options?: { force?: boolean; optimistic?: boolean },
  ): Promise<RpcResult<{
    archivedSessionIds: SessionId[]
    pinnedSessionIds: SessionId[]
    stoppedActivity?: readonly { kind: string; id: string; title: string }[]
  }>> {
    const requestGeneration = ++this.archiveRequestGeneration
    const frameGeneration = this.archiveFrameGeneration
    const wasPinned = this.pinnedSessionIds.includes(sessionId)
    const paintEarly = options?.optimistic !== false
    if (paintEarly) {
      this.pendingArchiveRemoves.delete(sessionId)
      this.pendingArchiveAdds.add(sessionId)
      if (!this.archivedSessionIds.includes(sessionId)) {
        this.installArchived([...this.archivedSessionIds, sessionId])
      }
      if (wasPinned) {
        // Archive drops pin — shield pin frames that still list this id.
        this.pendingPinAdds.delete(sessionId)
        this.pendingPinRemoves.add(sessionId)
        this.installPinned(this.pinnedSessionIds.filter((id) => id !== sessionId))
      }
    }
    let result: RpcResult<{
      archivedSessionIds: SessionId[]
      pinnedSessionIds: SessionId[]
      stoppedActivity?: readonly { kind: string; id: string; title: string }[]
    }>
    try {
      ;({ result } = await this.api.workspace.archiveSession({
        sessionId,
        ...(options?.force === true ? { force: true } : {}),
      }))
    } catch (error) {
      this.clearArchiveOptimism(sessionId, wasPinned)
      this.rollbackArchiveId(sessionId, wasPinned)
      throw error
    }
    if (result.ok) {
      this.clearArchiveOptimism(sessionId, wasPinned)
      if (requestGeneration === this.archiveRequestGeneration
        && frameGeneration === this.archiveFrameGeneration) {
        this.installArchived(result.value.archivedSessionIds)
        this.installPinned(result.value.pinnedSessionIds)
      } else if (!this.archivedSessionIds.includes(sessionId)) {
        // Newer peer mutation owns the fence — keep Host-accepted id visible.
        this.installArchived([...this.archivedSessionIds, sessionId])
      }
    } else {
      this.clearArchiveOptimism(sessionId, wasPinned)
      this.rollbackArchiveId(sessionId, wasPinned)
    }
    return result
  }

  /**
   * Restore one session from archive (optimistic), then reconcile from Host.
   * Concurrent unarchive rolls back **only** this id on failure.
   * @param sessionId - session to unarchive.
   */
  async unarchiveSession(sessionId: SessionId): Promise<RpcResult<{ archivedSessionIds: SessionId[] }>> {
    const requestGeneration = ++this.archiveRequestGeneration
    const frameGeneration = this.archiveFrameGeneration
    const wasArchived = this.archivedSessionIds.includes(sessionId)
    this.pendingArchiveAdds.delete(sessionId)
    this.pendingArchiveRemoves.add(sessionId)
    if (wasArchived) {
      this.installArchived(this.archivedSessionIds.filter((id) => id !== sessionId))
    }
    const restoreOptimism = (): void => {
      this.pendingArchiveRemoves.delete(sessionId)
      if (wasArchived && !this.archivedSessionIds.includes(sessionId)) {
        this.installArchived([...this.archivedSessionIds, sessionId])
      }
    }
    let result: RpcResult<{ archivedSessionIds: SessionId[] }>
    try {
      ;({ result } = await this.api.workspace.unarchiveSession({ sessionId }))
    } catch (error) {
      restoreOptimism()
      throw error
    }
    if (result.ok) {
      this.pendingArchiveRemoves.delete(sessionId)
      if (requestGeneration === this.archiveRequestGeneration
        && frameGeneration === this.archiveFrameGeneration) {
        this.installArchived(result.value.archivedSessionIds)
      } else if (this.archivedSessionIds.includes(sessionId)) {
        this.installArchived(this.archivedSessionIds.filter((id) => id !== sessionId))
      }
    } else {
      restoreOptimism()
    }
    return result
  }

  /**
   * Pin one session optimistically (append after existing pins; clears archive
   * membership), then reconcile from the unary echo / Host frame.
   * @param sessionId - session to pin.
   */
  async pinSession(sessionId: SessionId): Promise<RpcResult<{
    archivedSessionIds: SessionId[]
    pinnedSessionIds: SessionId[]
  }>> {
    const requestGeneration = ++this.pinRequestGeneration
    const frameGeneration = this.pinFrameGeneration
    const archiveRequestGeneration = this.archiveRequestGeneration
    const archiveFrameGeneration = this.archiveFrameGeneration
    const prevPinned = this.pinnedSessionIds
    const prevArchived = this.archivedSessionIds
    const clearedArchive = prevArchived.includes(sessionId)
    this.pendingPinRemoves.delete(sessionId)
    this.pendingPinAdds.add(sessionId)
    this.installPinned([...prevPinned.filter((id) => id !== sessionId), sessionId])
    if (clearedArchive) {
      this.pendingArchiveAdds.delete(sessionId)
      this.pendingArchiveRemoves.add(sessionId)
      this.installArchived(prevArchived.filter((id) => id !== sessionId))
    }
    const dropPinOptimism = (): void => {
      this.pendingPinAdds.delete(sessionId)
      if (clearedArchive) this.pendingArchiveRemoves.delete(sessionId)
    }
    const rollbackPin = (): void => {
      if (requestGeneration === this.pinRequestGeneration
        && frameGeneration === this.pinFrameGeneration) {
        this.installPinned(prevPinned)
      }
      if (archiveRequestGeneration === this.archiveRequestGeneration
        && archiveFrameGeneration === this.archiveFrameGeneration) {
        this.installArchived(prevArchived)
      }
    }
    let result: RpcResult<{
      archivedSessionIds: SessionId[]
      pinnedSessionIds: SessionId[]
    }>
    try {
      ;({ result } = await this.api.workspace.pinSession({ sessionId }))
    } catch (error) {
      dropPinOptimism()
      rollbackPin()
      throw error
    }
    dropPinOptimism()
    if (result.ok) {
      if (requestGeneration === this.pinRequestGeneration
        && frameGeneration === this.pinFrameGeneration) {
        this.installPinned(result.value.pinnedSessionIds)
      }
      if (archiveRequestGeneration === this.archiveRequestGeneration
        && archiveFrameGeneration === this.archiveFrameGeneration) {
        this.installArchived(result.value.archivedSessionIds)
      }
    } else {
      rollbackPin()
    }
    return result
  }

  /**
   * Unpin one session optimistically, then reconcile from Host.
   * @param sessionId - session to unpin.
   */
  async unpinSession(sessionId: SessionId): Promise<RpcResult<{ pinnedSessionIds: SessionId[] }>> {
    const requestGeneration = ++this.pinRequestGeneration
    const frameGeneration = this.pinFrameGeneration
    const prevPinned = this.pinnedSessionIds
    this.pendingPinAdds.delete(sessionId)
    this.pendingPinRemoves.add(sessionId)
    if (prevPinned.includes(sessionId)) {
      this.installPinned(prevPinned.filter((id) => id !== sessionId))
    }
    let result: RpcResult<{ pinnedSessionIds: SessionId[] }>
    try {
      ;({ result } = await this.api.workspace.unpinSession({ sessionId }))
    } catch (error) {
      this.pendingPinRemoves.delete(sessionId)
      if (requestGeneration === this.pinRequestGeneration
        && frameGeneration === this.pinFrameGeneration) {
        this.installPinned(prevPinned)
      }
      throw error
    }
    this.pendingPinRemoves.delete(sessionId)
    if (result.ok) {
      if (requestGeneration === this.pinRequestGeneration
        && frameGeneration === this.pinFrameGeneration) {
        this.installPinned(result.value.pinnedSessionIds)
      }
    } else if (requestGeneration === this.pinRequestGeneration
      && frameGeneration === this.pinFrameGeneration) {
      this.installPinned(prevPinned)
    }
    return result
  }

  /**
   * Pin one workspace optimistically (append after existing pins); order
   * settles from the unary / host frames so we do not invent displayOrder
   * client-side.
   * @param workspaceId - workspace to pin.
   */
  async pinWorkspace(workspaceId: WorkspaceId): Promise<RpcResult<{
    pinnedWorkspaceIds: WorkspaceId[]
    workspaceIds: WorkspaceId[]
  }>> {
    const requestGeneration = ++this.workspacePinRequestGeneration
    const frameGeneration = this.workspacePinFrameGeneration
    const orderRequestGeneration = this.orderRequestGeneration
    const orderFrameGeneration = this.orderFrameGeneration
    const prevPinned = this.pinnedWorkspaceIds
    const prevOrder = this.committedOrder
    this.pendingWorkspacePinRemoves.delete(workspaceId)
    this.pendingWorkspacePinAdds.add(workspaceId)
    this.installPinnedWorkspaces([
      ...prevPinned.filter((id) => id !== workspaceId),
      workspaceId,
    ])
    let result: RpcResult<{
      pinnedWorkspaceIds: WorkspaceId[]
      workspaceIds: WorkspaceId[]
    }>
    try {
      ;({ result } = await this.api.workspace.pinWorkspace({ workspaceId }))
    } catch (error) {
      this.pendingWorkspacePinAdds.delete(workspaceId)
      if (requestGeneration === this.workspacePinRequestGeneration
        && frameGeneration === this.workspacePinFrameGeneration) {
        this.installPinnedWorkspaces(prevPinned)
      }
      throw error
    }
    this.pendingWorkspacePinAdds.delete(workspaceId)
    if (result.ok) {
      if (requestGeneration === this.workspacePinRequestGeneration
        && frameGeneration === this.workspacePinFrameGeneration) {
        this.installPinnedWorkspaces(result.value.pinnedWorkspaceIds)
      }
      if (orderRequestGeneration === this.orderRequestGeneration
        && orderFrameGeneration === this.orderFrameGeneration) {
        this.applyHostOrderDuringPendingOrCommit(result.value.workspaceIds)
      }
    } else if (requestGeneration === this.workspacePinRequestGeneration
      && frameGeneration === this.workspacePinFrameGeneration) {
      this.installPinnedWorkspaces(prevPinned)
      if (orderRequestGeneration === this.orderRequestGeneration
        && orderFrameGeneration === this.orderFrameGeneration
        && prevOrder.length > 0) {
        this.applyHostOrderDuringPendingOrCommit(prevOrder)
      }
    }
    return result
  }

  /**
   * Unpin one workspace optimistically; order settles from Host echo.
   * @param workspaceId - workspace to unpin.
   */
  async unpinWorkspace(workspaceId: WorkspaceId): Promise<RpcResult<{
    pinnedWorkspaceIds: WorkspaceId[]
    workspaceIds: WorkspaceId[]
  }>> {
    const requestGeneration = ++this.workspacePinRequestGeneration
    const frameGeneration = this.workspacePinFrameGeneration
    const orderRequestGeneration = this.orderRequestGeneration
    const orderFrameGeneration = this.orderFrameGeneration
    const prevPinned = this.pinnedWorkspaceIds
    this.pendingWorkspacePinAdds.delete(workspaceId)
    this.pendingWorkspacePinRemoves.add(workspaceId)
    if (prevPinned.includes(workspaceId)) {
      this.installPinnedWorkspaces(prevPinned.filter((id) => id !== workspaceId))
    }
    let result: RpcResult<{
      pinnedWorkspaceIds: WorkspaceId[]
      workspaceIds: WorkspaceId[]
    }>
    try {
      ;({ result } = await this.api.workspace.unpinWorkspace({ workspaceId }))
    } catch (error) {
      this.pendingWorkspacePinRemoves.delete(workspaceId)
      if (requestGeneration === this.workspacePinRequestGeneration
        && frameGeneration === this.workspacePinFrameGeneration) {
        this.installPinnedWorkspaces(prevPinned)
      }
      throw error
    }
    this.pendingWorkspacePinRemoves.delete(workspaceId)
    if (result.ok) {
      if (requestGeneration === this.workspacePinRequestGeneration
        && frameGeneration === this.workspacePinFrameGeneration) {
        this.installPinnedWorkspaces(result.value.pinnedWorkspaceIds)
      }
      if (orderRequestGeneration === this.orderRequestGeneration
        && orderFrameGeneration === this.orderFrameGeneration) {
        this.applyHostOrderDuringPendingOrCommit(result.value.workspaceIds)
      }
    } else if (requestGeneration === this.workspacePinRequestGeneration
      && frameGeneration === this.workspacePinFrameGeneration) {
      this.installPinnedWorkspaces(prevPinned)
    }
    return result
  }

  /**
   * Host-frame entry. Non-workspace frames are ignored so the runtime can
   * fan one host stream out to both object managers.
   * @param envelope - host stream envelope.
   */
  handleHostEnvelope(envelope: RpcRequest<HostFrame>): void {
    if (envelope.payload.type === 'host/workspace-changed') this.upsert(envelope.payload.workspace)
    else if (envelope.payload.type === 'host/workspace-removed') this.remove(envelope.payload.workspaceId)
    else if (envelope.payload.type === 'host/workspace-order-changed') {
      if (this.pendingOrder !== null) {
        // Local drag owns the paint. Ignoring the frame (and its generation
        // bump) avoids a stale order flash and keeps the unary fence honest;
        // a frame after settle still applies normally.
        return
      }
      this.orderFrameGeneration++
      this.installOrder(envelope.payload.workspaceIds, true)
    }
    else if (envelope.payload.type === 'host/archived-sessions-changed') {
      this.archiveFrameGeneration++
      this.installArchived(envelope.payload.archivedSessionIds)
    }
    else if (envelope.payload.type === 'host/pinned-sessions-changed') {
      this.pinFrameGeneration++
      this.installPinned(envelope.payload.pinnedSessionIds)
    }
    else if (envelope.payload.type === 'host/pinned-workspaces-changed') {
      this.workspacePinFrameGeneration++
      this.installPinnedWorkspaces(envelope.payload.pinnedWorkspaceIds)
    }
  }

  /**
   * Optimistically account a freshly created session under its Workspace so
   * the sidebar does not flash the Ungrouped bucket while the matching
   * `host/workspace-changed` frame is still in flight (create response and
   * that frame travel on separate carriers with no ordering).
   * @param workspaceId - Workspace that just minted the session.
   * @param sessionId - Session id returned by `session.create`.
   */
  noteSessionAttached(workspaceId: WorkspaceId, sessionId: SessionId): void {
    const index = this.items.findIndex(item => item.getSnapshot().view?.workspaceId === workspaceId)
    const view = index === -1 ? undefined : this.items[index]?.getSnapshot().view
    if (view === undefined || view.sessionIds.includes(sessionId)) return
    this.upsert({
      ...view,
      sessionIds: [sessionId, ...view.sessionIds],
      updatedAt: new Date().toISOString(),
    })
  }

  /**
   * Undo {@link noteSessionAttached} when optimistic create fails before Host
   * membership lands — otherwise the sidebar keeps a ghost id under the
   * workspace until the next full refresh.
   */
  noteSessionDetached(workspaceId: WorkspaceId, sessionId: SessionId): void {
    const index = this.items.findIndex(item => item.getSnapshot().view?.workspaceId === workspaceId)
    const view = index === -1 ? undefined : this.items[index]?.getSnapshot().view
    if (view === undefined || !view.sessionIds.includes(sessionId)) return
    this.upsert({
      ...view,
      sessionIds: view.sessionIds.filter((id) => id !== sessionId),
      updatedAt: new Date().toISOString(),
    })
  }

  /** Re-pull the baseline after each connection generation. */
  handleConnected(): void {
    void this.refresh()
  }

  /**
   * Subscribe to workspace snapshot invalidation.
   * @param listener - snapshot invalidation callback.
   * @returns unsubscribe function.
   */
  subscribe(listener: () => void): () => void {
    return this.notifier.subscribe(listener)
  }

  /**
   * Read the cached workspace snapshot after flushing pending notifications.
   * @returns the cached workspace snapshot.
   */
  getSnapshot(): WorkspaceListSnapshot {
    this.notifier.ensureFresh()
    return this.snapshotCache
  }

  private buildSnapshot(): WorkspaceListSnapshot {
    return {
      items: this.itemViews(),
      archivedSessionIds: this.archivedSessionIds,
      pinnedSessionIds: this.pinnedSessionIds,
      pinnedWorkspaceIds: this.pinnedWorkspaceIds,
      state: this.state,
      phase: this.phase,
      error: this.error,
    }
  }

  /** Drop in-flight archive (+ pin-drop) markers after the RPC settles. */
  private clearArchiveOptimism(sessionId: SessionId, wasPinned: boolean): void {
    this.pendingArchiveAdds.delete(sessionId)
    if (wasPinned) this.pendingPinRemoves.delete(sessionId)
  }

  /**
   * Drop one optimistic archive id (and restore its pin) without wiping peers
   * that painted while this RPC was in flight.
   */
  private rollbackArchiveId(sessionId: SessionId, wasPinned: boolean): void {
    if (this.archivedSessionIds.includes(sessionId)) {
      this.installArchived(this.archivedSessionIds.filter((id) => id !== sessionId))
    }
    if (wasPinned && !this.pinnedSessionIds.includes(sessionId)) {
      this.installPinned([...this.pinnedSessionIds, sessionId])
    }
  }

  /**
   * Replace the archive set when membership actually changed (array identity
   * backs Object.is short-circuits). Host snapshots are append-ordered, so
   * positional comparison is exact, not merely heuristic.
   *
   * Pending local optimism is merged in — a refresh or Host frame that still
   * omits an in-flight archive (or still lists an in-flight unarchive) must
   * not flash the sidebar.
   */
  private installArchived(archivedSessionIds: readonly SessionId[]): void {
    this.refreshFrames?.push({ type: 'archived', archivedSessionIds })
    const next = mergeMembershipPending(
      archivedSessionIds,
      this.pendingArchiveAdds,
      this.pendingArchiveRemoves,
    )
    if (next.length === this.archivedSessionIds.length
      && next.every((id, index) => id === this.archivedSessionIds[index])) return
    this.archivedSessionIds = next
    this.notifier.markDirty()
  }

  /** Replace the session pin order when membership actually changed. */
  private installPinned(pinnedSessionIds: readonly SessionId[]): void {
    this.refreshFrames?.push({ type: 'pinned', pinnedSessionIds })
    const next = mergeMembershipPending(
      pinnedSessionIds,
      this.pendingPinAdds,
      this.pendingPinRemoves,
    )
    if (next.length === this.pinnedSessionIds.length
      && next.every((id, index) => id === this.pinnedSessionIds[index])) return
    this.pinnedSessionIds = next
    this.notifier.markDirty()
  }

  /** Replace the workspace pin order when membership actually changed. */
  private installPinnedWorkspaces(pinnedWorkspaceIds: readonly WorkspaceId[] | undefined): void {
    const raw = pinnedWorkspaceIds ?? []
    this.refreshFrames?.push({ type: 'pinnedWorkspaces', pinnedWorkspaceIds: raw })
    const next = mergeMembershipPending(
      raw,
      this.pendingWorkspacePinAdds,
      this.pendingWorkspacePinRemoves,
    )
    if (next.length === this.pinnedWorkspaceIds.length
      && next.every((id, index) => id === this.pinnedWorkspaceIds[index])) return
    this.pinnedWorkspaceIds = next
    this.notifier.markDirty()
  }

  /**
   * Pin/unpin unary may return a reordered id list. While a local drag owns
   * paint, fold Host order into {@link pendingOrder} instead of committing
   * (avoids a dead installOrder no-op that drops pin-to-top).
   */
  private applyHostOrderDuringPendingOrCommit(workspaceIds: readonly WorkspaceId[]): void {
    if (this.pendingOrder !== null) {
      this.pendingOrder = [...workspaceIds]
      this.applyOrderRanks(workspaceIds)
      return
    }
    this.installOrder(workspaceIds, true)
  }

  /** Reorder known Workspace objects, optionally recording a Host-committed sequence. */
  private installOrder(workspaceIds: readonly WorkspaceId[], committed = false): void {
    if (committed) {
      if (this.pendingOrder !== null) {
        // Local drag owns the paint — keep committedOrder as the rollback
        // baseline; do not adopt Host order mid-RPC (sidebar flash).
        return
      }
      this.refreshFrames?.push({ type: 'order', workspaceIds })
      this.committedOrder = [...workspaceIds]
    }
    this.applyOrderRanks(workspaceIds)
  }

  /** Sort {@link items} by the given id sequence without touching committedOrder. */
  private applyOrderRanks(workspaceIds: readonly WorkspaceId[]): void {
    const rank = new Map(workspaceIds.map((id, index) => [id, index]))
    const items = [...this.items].sort((left, right) => {
      const leftId = left.getSnapshot().view?.workspaceId
      const rightId = right.getSnapshot().view?.workspaceId
      return (leftId === undefined ? Number.MAX_SAFE_INTEGER : rank.get(leftId) ?? Number.MAX_SAFE_INTEGER)
        - (rightId === undefined ? Number.MAX_SAFE_INTEGER : rank.get(rightId) ?? Number.MAX_SAFE_INTEGER)
    })
    if (items.every((item, index) => item === this.items[index])) return
    this.items = items
    this.notifier.markDirty()
  }

  /** Upsert one Host view, optionally retaining the local object that materialized it. */
  private upsert(view: WorkspaceView, identity?: Workspace): void {
    if (this.removedIds.has(view.workspaceId)) return
    this.refreshFrames?.push({ type: 'upsert', workspace: view })
    const index = this.items.findIndex(item => item.getSnapshot().view?.workspaceId === view.workspaceId)
    // Mutation responses and changed frames race (two carriers, no ordering):
    // reject a snapshot strictly older than the installed projection so a
    // late unary response cannot roll back a newer frame.
    const installed = index === -1 ? undefined : this.items[index]?.getSnapshot().view
    if (installed !== undefined && Date.parse(view.updatedAt) < Date.parse(installed.updatedAt)) return
    // Append unknown ids: Face create pushes to the end of registry order
    // (display = pins then rest). Prepending would leapfrog pinned workspaces.
    if (!this.committedOrder.includes(view.workspaceId)) {
      this.committedOrder = [...this.committedOrder, view.workspaceId]
    }
    if (identity !== undefined) {
      this.items = index === -1
        ? [...this.items, identity]
        : this.items.map((item, position) => position === index ? identity : item)
    } else if (index === -1) {
      this.items = [...this.items, new Workspace(this.api, view)]
    } else {
      this.items[index]?.adopt(view)
      this.items = [...this.items]
    }
    this.notifier.markDirty()
  }

  /** Remove one id idempotently and retain a tombstone against late echoes. */
  private remove(workspaceId: WorkspaceId, direct = false): void {
    this.refreshFrames?.push({ type: 'remove', workspaceId })
    this.removedIds.add(workspaceId)
    this.committedOrder = this.committedOrder.filter(id => id !== workspaceId)
    if (this.pendingOrder !== null) {
      this.pendingOrder = this.pendingOrder.filter(id => id !== workspaceId)
    }
    this.pendingWorkspacePinAdds.delete(workspaceId)
    this.pendingWorkspacePinRemoves.delete(workspaceId)
    if (this.pinnedWorkspaceIds.includes(workspaceId)) {
      // Go through installPinnedWorkspaces so pending merge stays coherent.
      this.installPinnedWorkspaces(
        this.pinnedWorkspaceIds.filter(id => id !== workspaceId),
      )
    }
    const items = this.items.filter(item =>
      item.getSnapshot().view?.workspaceId !== workspaceId)
    if (items.length === this.items.length) {
      // The Host frame may have removed the row first but left its batched
      // notification pending. A successful unary echo still flushes that
      // committed state before the user action resolves.
      if (direct) this.notifier.notifyNow()
      return
    }
    this.items = items
    if (direct) this.notifier.notifyNow()
    else this.notifier.markDirty()
  }

  private installViews(views: readonly WorkspaceView[]): void {
    const existing = new Map(
      this.items.flatMap((workspace) => {
        const view = workspace.getSnapshot().view
        return view === undefined ? [] : [[view.workspaceId, workspace] as const]
      }),
    )
    const installed = new Map<WorkspaceView['workspaceId'], Workspace>()
    for (const view of views) {
      const duplicate = installed.get(view.workspaceId)
      if (duplicate !== undefined) {
        duplicate.adopt(view)
        continue
      }
      const workspace = existing.get(view.workspaceId) ?? new Workspace(this.api, view)
      workspace.adopt(view)
      installed.set(view.workspaceId, workspace)
    }
    this.items = [...installed.values()]
    if (this.pendingOrder === null) {
      this.committedOrder = views.map(view => view.workspaceId)
    }
    // else: keep pre-mutation committedOrder for insertBefore rollback; caller
    // re-applies pendingOrder ranks after installViews.
  }

  private itemViews(): readonly WorkspaceView[] {
    if (this.itemViewsSource === this.items) return this.itemViewsCache
    this.itemViewsSource = this.items
    this.itemViewsCache = this.items.flatMap((workspace) => {
      const view = workspace.getSnapshot().view
      return view === undefined ? [] : [view]
    })
    return this.itemViewsCache
  }
}

/** Known ids retain their position; a newly created Workspace appends (Face create order). */
function upsertWorkspace(items: readonly WorkspaceView[], workspace: WorkspaceView): WorkspaceView[] {
  const index = items.findIndex(item => item.workspaceId === workspace.workspaceId)
  return index === -1
    ? [...items, workspace]
    : items.map((item, position) => position === index ? workspace : item)
}

/** Replay one ordered delta over a baseline: upsert in place, or drop the removed id. */
function applyWorkspaceDelta(items: readonly WorkspaceView[], delta: WorkspaceDelta): WorkspaceView[] {
  if (delta.type === 'upsert') return upsertWorkspace(items, delta.workspace)
  if (delta.type === 'remove') {
    return items.filter(workspace => workspace.workspaceId !== delta.workspaceId)
  }
  const rank = new Map(delta.workspaceIds.map((id, index) => [id, index]))
  return [...items].sort((left, right) =>
    (rank.get(left.workspaceId) ?? Number.MAX_SAFE_INTEGER)
    - (rank.get(right.workspaceId) ?? Number.MAX_SAFE_INTEGER))
}

/** Move one known id before an optional anchor; unknown ids leave the order unchanged. */
function insertIdBefore(
  ids: readonly WorkspaceId[],
  id: WorkspaceId,
  beforeId?: WorkspaceId,
): WorkspaceId[] {
  if (!ids.includes(id) || (beforeId !== undefined && !ids.includes(beforeId)) || beforeId === id) {
    return [...ids]
  }
  const without = ids.filter(candidate => candidate !== id)
  const at = beforeId === undefined ? without.length : without.indexOf(beforeId)
  return [...without.slice(0, at), id, ...without.slice(at)]
}
