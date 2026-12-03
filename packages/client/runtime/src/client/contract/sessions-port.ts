/**
 * Cross-domain sessions face: the contract surface sibling domains (today:
 * workspaces) consume instead of the sessions implementation. The sessions
 * domain satisfies it structurally — SessionRuntime is assignable, checked
 * wherever the assembly layer or a test injects the real service — so
 * widening this face is the explicit act of widening the inter-domain
 * dependency.
 */

import type { SessionId, WorkspaceId } from '@xrkseek/xrk-api-remotes/client'
import type { ObservableSnapshot } from './store.ts'

/** Session-list row facts sibling domains read: recency, blank-reuse eligibility, and its cwd canon. */
export interface SessionsPortSummary {
  id: SessionId
  /** Empty-log bit (blank sessions are reused by New Session instead of minting another). */
  blank: boolean
  /**
   * Local turn-running mirror (list / host status / optimistic Stop·Send).
   * Workspace archive uses this to skip optimistic sidebar paint when a
   * non-force archive would almost certainly return `session-active`.
   */
  running: boolean
  cwd?: string
  updatedAt: number
  /** Catalog children are never New Session reuse targets. */
  origin?: 'subagent' | 'fork'
  /** Walk to the parent workspace when New Session starts from a child. */
  parentId?: SessionId
}

/** Session-list facts sibling domains read: readiness, selection, and the row map. */
export interface SessionsPortList {
  ids: SessionId[]
  byId: Record<SessionId, SessionsPortSummary>
  current: SessionId | undefined
  phase: 'pending' | 'ready'
}

/** The sessions-service face injected into sibling domains. */
export interface SessionsPort {
  /** Observable list snapshot (read face only; writes stay inside the sessions domain). */
  readonly list: ObservableSnapshot<SessionsPortList>
  /**
   * Create a session on the host.
   * @param opts - target workspace; `localCwd` seeds the optimistic list
   *   summary (never sent on the wire — Host rejects workspaceId+cwd);
   *   `inheritFrom` makes the Host copy that session's effective model
   *   selection onto the new session.
   * @returns the new session id.
   */
  create(opts: {
    workspaceId: WorkspaceId
    localCwd?: string
    inheritFrom?: SessionId
  }): Promise<SessionId>
  /**
   * Select a session as current.
   * @param id - session id (must exist in the list store).
   */
  open(id: SessionId): void
  /** Clear the current selection into the no-session view state. */
  clear(): void
}
