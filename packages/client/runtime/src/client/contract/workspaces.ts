/**
 * The outward workspaces-service face — what `ctx.workspaces` exposes to
 * feature packages and the renderer host, and therefore exactly what the
 * test runtime's workspaces double must implement. Wire-pump entry points
 * (handleHostEnvelope/handleConnected/refresh/startInitialSelection) stay on
 * the concrete class. Widening this interface is the explicit act of
 * widening what features may do to the workspaces domain.
 */
import type { DirectoryListing, DirectoryPlace, SessionId, WorkspaceId, WorkspaceView } from '@xrkseek/xrk-api-remotes/client'
import type { WorkspaceListState } from '../workspaces/service.ts'
import type { ObservableSnapshot } from './store.ts'

/** The workspaces-service face injected as `ctx.workspaces`. */
export interface IWorkspaces {
  /** The useWorkspaces standard feed (read face — writes stay inside the domain). */
  readonly list: ObservableSnapshot<WorkspaceListState>
  /**
   * Connect a Workspace to its reusable or freshly created blank session.
   * @param workspaceId - target workspace.
   * @returns the connected session id.
   */
  connectWorkspace(workspaceId: WorkspaceId): Promise<SessionId>
  /**
   * The New Session flow: connect the explicit, current-Session, or recent
   * Workspace and open the resulting session; failures surface on the session
   * list state.
   * @param workspaceId - explicit target; omitted inherits the current
   * Session's Workspace before falling back to the recency projection.
   */
  startSession(workspaceId?: WorkspaceId): void
  /**
   * Register an existing path as a Workspace.
   * @param input - the Host create payload.
   * @returns the created or idempotently resolved Workspace.
   */
  create(input: { path: string }): Promise<WorkspaceView>
  /**
   * Mint an outsource sandbox (`kind=channel`).
   * @param input - Host createChannel payload. Omit `path` to mint under
   *   `{XRK_HOME}/channel-sandboxes/` (same shape as 干员 agent-homes).
   * @returns the created or resolved channel Workspace.
   */
  createChannel(input: {
    path?: string
    title?: string
    hang?: 'sunflower' | 'coding' | 'both'
    injectProfile?: 'company' | 'seat' | 'sandbox-thin' | 'sandbox-zero'
    toolSurface?: 'im-channel' | 'a2a-peer' | 'acp-editor' | 'opencode-compat' | 'custom'
    template?: 'chat' | 'research' | 'lightTools' | 'custom'
    bridges?: ReadonlyArray<'im-gateway' | 'a2a' | 'acp' | 'none' | 'custom'>
    members?: ReadonlyArray<string>
    tools?: { mode: 'allow' | 'deny'; names: ReadonlyArray<string> }
    /** Desk-level extra writable dirs (whitelist under workspace-write). */
    extraWritableRoots?: ReadonlyArray<string>
  }): Promise<WorkspaceView>
  /**
   * Revise an outsource desk DeployManifest (title · tools · inject · hang).
   * @param input - workspaceId required; other fields optional patches.
   * @returns the updated Workspace (channel meta refreshed).
   */
  patchChannel(input: {
    workspaceId: WorkspaceId
    title?: string
    hang?: 'sunflower' | 'coding' | 'both'
    injectProfile?: 'company' | 'seat' | 'sandbox-thin' | 'sandbox-zero'
    toolSurface?: 'im-channel' | 'a2a-peer' | 'acp-editor' | 'opencode-compat' | 'custom'
    tools?: { mode: 'allow' | 'deny'; names: ReadonlyArray<string> } | null
    /** Desk-level extra writable dirs; `[]` clears the whitelist. */
    extraWritableRoots?: ReadonlyArray<string>
  }): Promise<WorkspaceView>
  /**
   * Open the Host's native directory picker.
   * @returns the selected path, or null when the user cancelled.
   */
  pickDirectory(): Promise<string | null>
  /**
   * List one directory level through the Host's `browse` capability.
   * @param path - absolute directory to list; absent lists the Host home directory.
   * @param signal - aborts the wire request (and the Host's scan) when the caller supersedes it.
   * @returns the level's listing with breadcrumb ancestry.
   */
  listDirectory(path?: string, signal?: AbortSignal): Promise<DirectoryListing>
  /**
   * Places for the in-app picker (home, profile folders, drive roots).
   */
  listDirectoryPlaces(): Promise<readonly DirectoryPlace[]>
  /**
   * Create one child directory through the Host's `browse` capability.
   * @param path - absolute existing parent directory.
   * @param name - single non-blank path segment.
   * @returns the created directory's absolute path.
   */
  createDirectory(path: string, name: string): Promise<string>
  /**
   * Open a filesystem path with the Host operating system's default application,
   * or reveal it in the desktop file manager when `reveal` is set.
   * @param path - absolute or host-resolvable path.
   * @param options - optional reveal-in-folder gesture.
   */
  openPath(path: string, options?: { readonly reveal?: boolean }): Promise<void>
  /**
   * Rename a Workspace.
   * @param workspaceId - target workspace.
   * @param title - the new display title.
   * @returns the updated Workspace view.
   */
  rename(workspaceId: WorkspaceId, title: string): Promise<WorkspaceView>
  /**
   * Delete a Workspace (its sessions fall back to the unaccounted group).
   * @param workspaceId - target workspace.
   */
  delete(workspaceId: WorkspaceId): Promise<void>
  /**
   * Move a Workspace within the registry display order.
   * @param workspaceId - Workspace to move.
   * @param beforeWorkspaceId - Anchor workspace; omitted appends.
   */
  insertBefore(workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId): Promise<void>
  /**
   * Move an accounted session within/into a Workspace's ordered list.
   * @param workspaceId - target workspace.
   * @param sessionId - accounted session to move.
   * @param beforeSessionId - accounted anchor to insert before; omitted appends.
   * @returns the updated Workspace view.
   */
  insertSessionBefore(workspaceId: WorkspaceId, sessionId: SessionId, beforeSessionId?: SessionId): Promise<WorkspaceView>
  /**
   * Archive a session into the registry-global set (hidden from grouping
   * surfaces; session log and accounting slot remain). Archiving the current
   * session clears the selection into the New Session view state.
   * @param sessionId - session to archive.
   */
  archiveSession(sessionId: SessionId): Promise<void>
  /**
   * Restore a session from the registry-global archive set so it reappears
   * in its recorded workspace accounting slot.
   * @param sessionId - session to unarchive.
   */
  unarchiveSession(sessionId: SessionId): Promise<void>
  /**
   * Pin a session to the front of the registry-global pin order (newest
   * first). Unarchives when needed so pin and archive stay exclusive.
   * @param sessionId - session to pin.
   */
  pinSession(sessionId: SessionId): Promise<void>
  /**
   * Drop a session from the registry-global pin order.
   * @param sessionId - session to unpin.
   */
  unpinSession(sessionId: SessionId): Promise<void>
  /**
   * Pin a workspace to the front of the registry-global workspace pin order
   * (newest first). Pinned workspaces lead the sidebar group list.
   * @param workspaceId - workspace to pin.
   */
  pinWorkspace(workspaceId: WorkspaceId): Promise<void>
  /**
   * Drop a workspace from the registry-global workspace pin order.
   * @param workspaceId - workspace to unpin.
   */
  unpinWorkspace(workspaceId: WorkspaceId): Promise<void>
}
