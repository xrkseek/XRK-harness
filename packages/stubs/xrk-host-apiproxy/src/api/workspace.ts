/**
 * workspace domain contract. Wire projection of the host-side workspace
 * entity (@xrkseek/xrk-workspace): a stable id over a directory path,
 * a display title, and the ordered session account. Method signatures are the
 * source of truth, same as the sessions domain.
 */

import type { SessionId } from '@xrkseek/xrk-session/types'
import type { Branded } from '@xrkseek/xrk-brand'
import type { RpcRequest, RpcResponse } from './rpc.ts'

/**
 * Wire-side workspace id brand. Deliberately re-declared here rather than
 * imported from dsh-workspace: api/ must stay browser-importable with zero
 * host-package dependencies, and the brand string matches, so both sides
 * agree structurally.
 */
export type WorkspaceId = Branded<'WorkspaceId'>

/** Project trees vs 干员 homes vs outsource sandboxes (sidebar panes). */
export type WorkspaceKind = 'project' | 'agent-home' | 'channel'

/** One workspace row: the record projection every workspace.* value carries. */
export interface WorkspaceView {
  workspaceId: WorkspaceId
  /** Canonical directory path (host-side realpath canon). */
  path: string
  /** Display title (defaults to the path basename at create). */
  title: string
  /**
   * Sessions accounted under this workspace, in manually owned order
   * (attach prepends, insertSessionBefore reorders; activity never does).
   */
  sessionIds: SessionId[]
  /** ISO-8601 creation instant. */
  createdAt: string
  /** ISO-8601 last-mutation instant. */
  updatedAt: string
  /**
   * `project` — coding / 向阳; `channel` — outsource sandbox (驻外);
   * `agent-home` — 干员 home in the lower pane.
   */
  kind?: WorkspaceKind
  /** Roster member id when kind is agent-home. */
  boundMemberId?: string
  /**
   * Live Team look for agent-home rows (sidebar CompanionBall). Absent for
   * project workspaces or when the roster member was removed.
   */
  boundMemberAppearance?: {
    shape: string
    color: string
    /** Ball size trim (0.8–1.2); absent = 1. */
    size?: number
    kit?: string
    kitHat?: string
    kitGlasses?: string
    kitHeld?: string
    overlayHat?: string
    overlayGlasses?: string
    overlayHeld?: string
  }
  /**
   * Outsource sandbox DeployManifest + honest bridge state (kind=channel).
   * Absent on project / agent-home rows.
   */
  channel?: {
    toolSurface: string
    bridges: ReadonlyArray<string>
    bridgeState: 'wired' | 'disconnected' | 'error' | 'unknown'
    seed?: boolean
    /** Client locale stem: a2a | acp | lightTools | im | custom. */
    hintKey: 'a2a' | 'acp' | 'lightTools' | 'im' | 'custom'
    hang: 'sunflower' | 'coding' | 'both'
    injectProfile: string
    tools?: { mode: 'allow' | 'deny'; names: ReadonlyArray<string> }
    /** Desk-level extra writable dirs (whitelist under workspace-write). */
    extraWritableRoots?: ReadonlyArray<string>
  }
}

/** Workspace-domain unary methods (the map keys workspace.* of RpcMethodMap). */
export interface WorkspaceApi {
  /**
   * Lists all workspaces in the registry's durable display order, plus the
   * registry-global archive set (the reconnect baseline of
   * `host/archived-sessions-changed`). Archived sessions stay in their
   * workspace's `sessionIds` account; grouping surfaces hide them.
   */
  list(request: RpcRequest<{}>): Promise<RpcResponse<{
    items: WorkspaceView[]
    archivedSessionIds: SessionId[]
    pinnedSessionIds: SessionId[]
    pinnedWorkspaceIds: WorkspaceId[]
  }>>

  /**
   * Creates (or idempotently resolves) a workspace over an EXISTING directory
   * (no mkdir — a missing or non-directory path fails with
   * `workspace-invalid-path`). A path resolving to a directory already owned
   * by a workspace returns that workspace (`created: false`). Adoption allows
   * distinct canonical paths whose basenames produce the same display title;
   * the registry's basename title default names the new workspace.
   */
  create(request: RpcRequest<{ path: string }>):
  Promise<RpcResponse<{ workspace: WorkspaceView; created: boolean }>>

  /**
   * Mint a user outsource sandbox (`kind=channel`) with DeployManifest.
   * Not an agent-home. Built-in seed ids cannot be overwritten.
   */
  createChannel(request: RpcRequest<{
    /** Omit to mint under `{XRK_HOME}/channel-sandboxes/<slug>/`. */
    path?: string
    title?: string
    hang?: 'sunflower' | 'coding' | 'both'
    injectProfile?: 'company' | 'seat' | 'sandbox-thin' | 'sandbox-zero'
    toolSurface?: 'im-channel' | 'a2a-peer' | 'acp-editor' | 'opencode-compat' | 'custom'
    bridges?: ReadonlyArray<'im-gateway' | 'a2a' | 'acp' | 'none' | 'custom'>
    members?: ReadonlyArray<string>
    /** Optional allow|deny tool names persisted on DeployManifest. */
    tools?: { mode: 'allow' | 'deny'; names: ReadonlyArray<string> }
    /** Desk-level extra writable dirs (absolute dedicated paths). */
    extraWritableRoots?: ReadonlyArray<string>
  }>): Promise<RpcResponse<{
    workspace: WorkspaceView
    created: boolean
    deploy?: {
      version: 1
      workspaceId: string
      title: string
      members: ReadonlyArray<string>
      toolSurface: string
      injectProfile: string
      bridges: ReadonlyArray<string>
      hang: 'sunflower' | 'coding' | 'both'
      seed?: boolean
      tools?: { mode: 'allow' | 'deny'; names: ReadonlyArray<string> }
      extraWritableRoots?: ReadonlyArray<string>
    }
  }>>

  /**
   * Revise an outsource desk DeployManifest (title · tools · inject · hang).
   * IM seed may rename only — tools/inject/hang stay locked.
   */
  patchChannel(request: RpcRequest<{
    workspaceId: WorkspaceId
    title?: string
    hang?: 'sunflower' | 'coding' | 'both'
    injectProfile?: 'company' | 'seat' | 'sandbox-thin' | 'sandbox-zero'
    toolSurface?: 'im-channel' | 'a2a-peer' | 'acp-editor' | 'opencode-compat' | 'custom'
    tools?: { mode: 'allow' | 'deny'; names: ReadonlyArray<string> } | null
    extraWritableRoots?: ReadonlyArray<string>
  }>): Promise<RpcResponse<{
    workspace: WorkspaceView
    deploy?: {
      version: 1
      workspaceId: string
      title: string
      members: ReadonlyArray<string>
      toolSurface: string
      injectProfile: string
      bridges: ReadonlyArray<string>
      hang: 'sunflower' | 'coding' | 'both'
      seed?: boolean
      tools?: { mode: 'allow' | 'deny'; names: ReadonlyArray<string> }
      extraWritableRoots?: ReadonlyArray<string>
    }
  }>>

  /**
   * Renames a workspace. `title` is trimmed and must be non-empty
   * (schema-enforced). An unknown id fails with `workspace-not-found`; a
   * title equal to another workspace's fails with `workspace-name-conflict`.
   * Renaming to the current title is a no-op success (no durable write).
   */
  rename(request: RpcRequest<{ workspaceId: WorkspaceId; title: string }>):
  Promise<RpcResponse<{ workspace: WorkspaceView }>>

  /**
   * Removes one Workspace registration. The directory, every user file, and
   * every session log remain untouched; those Sessions consequently become
   * ungrouped. An unknown id fails with `workspace-not-found`.
   */
  delete(request: RpcRequest<{ workspaceId: WorkspaceId }>):
  Promise<RpcResponse<{ deleted: true }>>

  /**
   * Moves one Workspace within the registry display order,
   * DOM-insertBefore-like. An omitted anchor appends to the end.
   */
  insertBefore(request: RpcRequest<{
    workspaceId: WorkspaceId
    beforeWorkspaceId?: WorkspaceId
  }>): Promise<RpcResponse<{
    workspaceIds: WorkspaceId[]
    pinnedWorkspaceIds: WorkspaceId[]
  }>>

  /**
   * Moves an accounted session within its workspace's manual order,
   * DOM-insertBefore-like: with `beforeSessionId` the session is inserted
   * before that anchor; omitted appends to the end. An unknown workspace
   * fails with `workspace-not-found`; a session or anchor not accounted by
   * the workspace fails with `workspace-move-invalid`. A move to the current
   * position is a no-op success.
   */
  insertSessionBefore(request: RpcRequest<{
    workspaceId: WorkspaceId
    sessionId: SessionId
    beforeSessionId?: SessionId
  }>): Promise<RpcResponse<{ workspace: WorkspaceView }>>

  /**
   * Adds one session to the registry-global archive set: the session
   * disappears from every grouping surface but keeps its session log and its
   * workspace accounting slot (a future unarchive restores its position).
   * Idempotent for an already archived id. Pin and archive are mutually
   * exclusive — archive drops any pin. Returns both full updated sets.
   */
  archiveSession(request: RpcRequest<{
    sessionId: SessionId
    /** Stop running turn/jobs/subagents and archive anyway (after UI confirm). */
    force?: boolean
  }>): Promise<RpcResponse<{
    archivedSessionIds: SessionId[]
    pinnedSessionIds: SessionId[]
    /** Present when force stopped live work. */
    stoppedActivity?: readonly { kind: string; id: string; title: string }[]
  }>>

  /**
   * Removes one session from the registry-global archive set so it reappears
   * in its recorded workspace accounting slot. Idempotent for an id that is
   * not archived. Returns the full updated set.
   */
  unarchiveSession(request: RpcRequest<{ sessionId: SessionId }>):
  Promise<RpcResponse<{ archivedSessionIds: SessionId[] }>>

  /**
   * Pins one session to the front of the registry-global pin order (newest
   * first). Unarchives when needed so pin and archive stay exclusive.
   * Returns both full updated sets.
   */
  pinSession(request: RpcRequest<{ sessionId: SessionId }>):
  Promise<RpcResponse<{ archivedSessionIds: SessionId[]; pinnedSessionIds: SessionId[] }>>

  /**
   * Drops one session from the pin order. Idempotent for an id that is not
   * pinned. Returns the full updated pin set.
   */
  unpinSession(request: RpcRequest<{ sessionId: SessionId }>):
  Promise<RpcResponse<{ pinnedSessionIds: SessionId[] }>>

  /**
   * Pins one workspace to the front of the registry-global workspace pin
   * order (newest first). Pinned workspaces lead display order.
   */
  pinWorkspace(request: RpcRequest<{ workspaceId: WorkspaceId }>):
  Promise<RpcResponse<{ pinnedWorkspaceIds: WorkspaceId[]; workspaceIds: WorkspaceId[] }>>

  /**
   * Drops one workspace from the pin order. Idempotent for an id that is not
   * pinned. Returns the full updated pin set and display order.
   */
  unpinWorkspace(request: RpcRequest<{ workspaceId: WorkspaceId }>):
  Promise<RpcResponse<{ pinnedWorkspaceIds: WorkspaceId[]; workspaceIds: WorkspaceId[] }>>
}
