/**
 * Workspace registry for Face (list/create/rename/archive).
 * Persists to `{harnessHome}/workspaces.json` via workspace-store.
 */

import path from "node:path";
import { isBuiltInChannelId } from "./channel-workspace.js";
import { defaultWorkspaceTitle } from "./workspace-paths.js";
import {
  XIANGYANG_WORKSPACE_ID,
  XIANGYANG_WORKSPACE_TITLE,
} from "./xiangyang-workspace.js";

/**
 * Project trees vs 干员 homes vs outsource sandboxes (channel).
 * Sidebar: project (coding/向阳) · channel (驻外) · agent-home (干员).
 */
export type FaceWorkspaceKind = "project" | "agent-home" | "channel";

export interface FaceWorkspaceView {
  readonly workspaceId: string;
  readonly path: string;
  title: string;
  readonly sessionIds: string[];
  readonly createdAt: string;
  updatedAt: string;
  /** Absent / legacy rows are project. */
  readonly kind: FaceWorkspaceKind;
  /** Set when kind is agent-home — the roster member that owns this cwd. */
  readonly boundMemberId?: string;
}

export class FaceWorkspaceRegistry {
  private readonly root: string;
  private readonly workspaces = new Map<string, Omit<FaceWorkspaceView, "sessionIds">>();
  private readonly order: string[] = [];
  private readonly membership = new Map<string, string>();
  /** workspaceId → session ids in sidebar order. */
  private readonly sessionOrder = new Map<string, string[]>();
  private readonly archived = new Set<string>();
  /** Registry-global session pin order (newest pin first). Mutually exclusive with archive. */
  private pinned: string[] = [];
  /**
   * Registry-global workspace pin order (newest pin first). Pinned workspaces
   * lead `list()` / display order; relative unpinned order stays in `order`.
   */
  private pinnedWorkspaces: string[] = [];
  private seq = 0;

  constructor(root: string) {
    const abs = path.resolve(root);
    this.root = abs;
    const id = XIANGYANG_WORKSPACE_ID;
    const now = new Date().toISOString();
    this.workspaces.set(id, {
      workspaceId: id,
      path: abs,
      title: XIANGYANG_WORKSPACE_TITLE,
      createdAt: now,
      updatedAt: now,
      kind: "project",
    });
    this.order.push(id);
    this.sessionOrder.set(id, []);
  }

  defaultId(): string {
    return XIANGYANG_WORKSPACE_ID;
  }

  /** Live (non-archived) workspace owning this session, if any. */
  workspaceIdOf(sessionId: string): string | undefined {
    return this.membership.get(sessionId);
  }

  get(workspaceId: string): Omit<FaceWorkspaceView, "sessionIds"> | undefined {
    return this.workspaces.get(workspaceId);
  }

  /**
   * Full WorkspaceView including live sessionIds. Host frames must use this
   * (or an attach/rename return) — bare {@link get} / findAgentHomeByMember
   * omit sessionIds and would wipe client membership if published as-is.
   */
  peekView(workspaceId: string): FaceWorkspaceView | undefined {
    return this.view(workspaceId);
  }

  findByPath(absPath: string): Omit<FaceWorkspaceView, "sessionIds"> | undefined {
    const want = path.resolve(absPath);
    for (const row of this.workspaces.values()) {
      if (path.resolve(row.path) === want) return row;
    }
    return undefined;
  }

  attachSession(sessionId: string, workspaceId: string): FaceWorkspaceView | undefined {
    if (!this.workspaces.has(workspaceId)) return undefined;
    const prev = this.membership.get(sessionId);
    if (prev && prev !== workspaceId) {
      this.removeFromOrder(prev, sessionId);
    }
    this.membership.set(sessionId, workspaceId);
    const bucket = this.sessionOrder.get(workspaceId) ?? [];
    if (!bucket.includes(sessionId)) {
      bucket.push(sessionId);
      this.sessionOrder.set(workspaceId, bucket);
    }
    const row = this.workspaces.get(workspaceId)!;
    row.updatedAt = new Date().toISOString();
    return this.view(workspaceId);
  }

  /** Resolve workspaceId or adopt/create by cwd path. */
  resolveAttachTarget(opts: {
    workspaceId?: string;
    cwd?: string;
  }): { workspaceId?: string; cwd: string } | { error: string } {
    if (opts.workspaceId && opts.cwd) {
      return { error: "workspaceId or cwd, not both" };
    }
    if (opts.workspaceId) {
      const row = this.workspaces.get(opts.workspaceId);
      if (!row) return { error: `unknown workspaceId: ${opts.workspaceId}` };
      return { workspaceId: row.workspaceId, cwd: row.path };
    }
    if (opts.cwd) {
      const abs = path.resolve(opts.cwd);
      const existing = this.findByPath(abs);
      if (existing) {
        return { workspaceId: existing.workspaceId, cwd: existing.path };
      }
      const created = this.create(abs);
      return { workspaceId: created.workspace.workspaceId, cwd: created.workspace.path };
    }
    const def = this.workspaces.get(this.defaultId());
    if (def) {
      return { workspaceId: def.workspaceId, cwd: def.path };
    }
    // Default registration was removed — cwd-only attach (session stays Ungrouped).
    return { cwd: this.root };
  }

  /**
   * Mint a user-built channel sandbox (outsource desk). Not an agent-home.
   * Callers should also write a DeployManifest via channel-deploy-store.
   */
  createChannel(opts: {
    readonly absPath: string;
    readonly title: string;
  }): { workspace: FaceWorkspaceView; created: boolean } {
    const abs = path.resolve(opts.absPath);
    const title = opts.title.trim() || defaultWorkspaceTitle(abs);
    const byPath = this.findByPath(abs);
    if (byPath) {
      const row = this.workspaces.get(byPath.workspaceId)!;
      if (row.kind !== "channel") {
        throw new Error(
          `workspace path already belongs to a ${row.kind ?? "project"} workspace: ${byPath.workspaceId}`,
        );
      }
      this.workspaces.set(byPath.workspaceId, {
        ...row,
        title,
        updatedAt: new Date().toISOString(),
      });
      return { workspace: this.view(byPath.workspaceId)!, created: false };
    }
    this.seq += 1;
    const id = `ws_${this.seq}`;
    const now = new Date().toISOString();
    this.workspaces.set(id, {
      workspaceId: id,
      path: abs,
      title,
      createdAt: now,
      updatedAt: now,
      kind: "channel",
    });
    this.order.push(id);
    this.sessionOrder.set(id, []);
    return { workspace: this.view(id)!, created: true };
  }

  create(absPath: string): { workspace: FaceWorkspaceView; created: boolean } {
    const abs = path.resolve(absPath);
    const existing = this.findByPath(abs);
    if (existing) {
      return { workspace: this.view(existing.workspaceId)!, created: false };
    }
    this.seq += 1;
    const id = `ws_${this.seq}`;
    const now = new Date().toISOString();
    this.workspaces.set(id, {
      workspaceId: id,
      path: abs,
      title: defaultWorkspaceTitle(abs),
      createdAt: now,
      updatedAt: now,
      kind: "project",
    });
    this.order.push(id);
    this.sessionOrder.set(id, []);
    return { workspace: this.view(id)!, created: true };
  }

  /**
   * Mint or refresh a 干员 home workspace under a fixed path. Idempotent by
   * `boundMemberId` (one home per member). Does not create project workspaces.
   */
  ensureAgentHome(opts: {
    readonly absPath: string;
    readonly memberId: string;
    readonly title: string;
  }): { workspace: FaceWorkspaceView; created: boolean } {
    const memberId = opts.memberId.trim();
    const abs = path.resolve(opts.absPath);
    const title = opts.title.trim() || memberId;
    if (!memberId) {
      throw new Error("ensureAgentHome requires memberId");
    }
    for (const row of this.workspaces.values()) {
      if (row.kind === "agent-home" && row.boundMemberId === memberId) {
        this.workspaces.set(row.workspaceId, {
          ...row,
          path: abs,
          title,
          updatedAt: new Date().toISOString(),
          kind: "agent-home",
          boundMemberId: memberId,
        });
        return { workspace: this.view(row.workspaceId)!, created: false };
      }
    }
    const byPath = this.findByPath(abs);
    if (byPath) {
      const row = this.workspaces.get(byPath.workspaceId)!;
      this.workspaces.set(byPath.workspaceId, {
        ...row,
        title,
        updatedAt: new Date().toISOString(),
        kind: "agent-home",
        boundMemberId: memberId,
      });
      return { workspace: this.view(byPath.workspaceId)!, created: false };
    }
    this.seq += 1;
    const id = `ws_${this.seq}`;
    const now = new Date().toISOString();
    this.workspaces.set(id, {
      workspaceId: id,
      path: abs,
      title,
      createdAt: now,
      updatedAt: now,
      kind: "agent-home",
      boundMemberId: memberId,
    });
    this.order.push(id);
    this.sessionOrder.set(id, []);
    return { workspace: this.view(id)!, created: true };
  }

  /**
   * Drop agent-home binding for a member. Sessions stay on disk; Face delete
   * archives them so they do not reappear under project 未分组.
   */
  unbindAgentHome(memberId: string): {
    workspaceId?: string;
    movedSessionIds: string[];
  } {
    const id = memberId.trim();
    if (!id) return { movedSessionIds: [] };
    for (const row of [...this.workspaces.values()]) {
      if (row.kind !== "agent-home" || row.boundMemberId !== id) continue;
      const deleted = this.delete(row.workspaceId);
      if (deleted.ok) {
        return {
          workspaceId: row.workspaceId,
          movedSessionIds: deleted.movedSessionIds,
        };
      }
    }
    return { movedSessionIds: [] };
  }

  findAgentHomeByMember(
    memberId: string,
  ): Omit<FaceWorkspaceView, "sessionIds"> | undefined {
    const id = memberId.trim();
    if (!id) return undefined;
    for (const row of this.workspaces.values()) {
      if (row.kind === "agent-home" && row.boundMemberId === id) return row;
    }
    return undefined;
  }

  /**
   * Ensure a fixed-id workspace exists (e.g. `ws_im`). Does not mint `ws_${seq}`.
   * Path/title update when the reserved id already exists.
   */
  ensureReserved(
    workspaceId: string,
    absPath: string,
    title: string,
    options?: { readonly kind?: FaceWorkspaceKind },
  ): { workspace: FaceWorkspaceView; created: boolean } {
    const id = workspaceId.trim();
    const abs = path.resolve(absPath);
    const trimmedTitle = title.trim() || defaultWorkspaceTitle(abs);
    const wantKind = options?.kind;
    const existing = this.workspaces.get(id);
    if (existing) {
      // Migrate legacy ws_im (and other seeds) that were persisted as project.
      const kind =
        wantKind ??
        existing.kind ??
        (id.startsWith("ws_") && id !== XIANGYANG_WORKSPACE_ID
          ? ("channel" as const)
          : ("project" as const));
      this.workspaces.set(id, {
        workspaceId: id,
        path: abs,
        title: trimmedTitle || existing.title,
        createdAt: existing.createdAt,
        updatedAt: new Date().toISOString(),
        kind: kind === "agent-home" ? "agent-home" : kind === "channel" ? "channel" : "project",
        ...(existing.boundMemberId && kind === "agent-home"
          ? { boundMemberId: existing.boundMemberId }
          : {}),
      });
      if (!this.order.includes(id)) this.order.push(id);
      if (!this.sessionOrder.has(id)) this.sessionOrder.set(id, []);
      return { workspace: this.view(id)!, created: false };
    }
    const now = new Date().toISOString();
    const kind = wantKind ?? "project";
    this.workspaces.set(id, {
      workspaceId: id,
      path: abs,
      title: trimmedTitle,
      createdAt: now,
      updatedAt: now,
      kind,
    });
    this.order.push(id);
    this.sessionOrder.set(id, []);
    return { workspace: this.view(id)!, created: true };
  }

  rename(workspaceId: string, title: string): FaceWorkspaceView | undefined {
    if (workspaceId === XIANGYANG_WORKSPACE_ID) return undefined;
    const row = this.workspaces.get(workspaceId);
    if (!row) return undefined;
    const trimmed = title.trim();
    if (!trimmed) return undefined;
    row.title = trimmed;
    row.updatedAt = new Date().toISOString();
    return this.view(workspaceId);
  }

  /**
   * Archive one session into the registry-global set. Membership and sidebar
   * order stay so a later unarchive restores the same workspace slot (dsh
   * parity). Already-archived ids are idempotent. Pin and archive are
   * mutually exclusive — archive drops any pin (DSH parity).
   * Face also offloads the durable log to `sessions-archive.db` (separate
   * from this registry flag).
   */
  archiveSession(sessionId: string): { archivedSessionIds: string[]; pinnedSessionIds: string[] } {
    this.archived.add(sessionId);
    this.pinned = this.pinned.filter((id) => id !== sessionId);
    return { archivedSessionIds: [...this.archived], pinnedSessionIds: [...this.pinned] };
  }

  /**
   * Drop one session from the archive set. Accounting was never cleared on
   * archive, so the session reappears in its recorded workspace order. An id
   * that is not archived resolves without writing.
   */
  unarchiveSession(sessionId: string): string[] {
    this.archived.delete(sessionId);
    return [...this.archived];
  }

  /**
   * Drop one session from archive, pin, membership, and every workspace order
   * bucket. Idempotent for an unknown id. Used by durable `session.delete`.
   * Always scrubs every order bucket — membership can desync from order and
   * leave ghost sidebar slots after a half-finished delete.
   */
  forgetSession(sessionId: string): {
    archivedSessionIds: string[];
    pinnedSessionIds: string[];
  } {
    this.archived.delete(sessionId);
    this.pinned = this.pinned.filter((id) => id !== sessionId);
    const ws = this.membership.get(sessionId);
    if (ws !== undefined) {
      this.membership.delete(sessionId);
      const row = this.workspaces.get(ws);
      if (row) row.updatedAt = new Date().toISOString();
    }
    for (const wsId of [...this.sessionOrder.keys()]) {
      this.removeFromOrder(wsId, sessionId);
    }
    return {
      archivedSessionIds: [...this.archived],
      pinnedSessionIds: [...this.pinned],
    };
  }

  /**
   * Drop archive / membership / order / pin rows whose durable log is gone.
   * Scans order buckets too — ids can linger in `sessionOrder` after membership
   * was cleared (H4 ghost slots).
   * @returns how many session ids were forgotten.
   */
  forgetAbsent(liveIds: ReadonlySet<string>): number {
    const stale = new Set<string>();
    for (const id of this.archived) {
      if (!liveIds.has(id)) stale.add(id);
    }
    for (const id of this.membership.keys()) {
      if (!liveIds.has(id)) stale.add(id);
    }
    for (const ids of this.sessionOrder.values()) {
      for (const id of ids) {
        if (!liveIds.has(id)) stale.add(id);
      }
    }
    for (const id of this.pinned) {
      if (!liveIds.has(id)) stale.add(id);
    }
    for (const id of stale) this.forgetSession(id);
    return stale.size;
  }

  /** Whether one session sits in the registry-global archive set. */
  isArchived(sessionId: string): boolean {
    return this.archived.has(sessionId);
  }

  /**
   * Pin one session after existing pins (append). Keeps earlier pins — e.g.
   * 向阳 — in front instead of leaping the new pin to slot 0. Unarchives
   * first when needed so pin and archive stay exclusive.
   */
  pinSession(sessionId: string): { archivedSessionIds: string[]; pinnedSessionIds: string[] } {
    this.archived.delete(sessionId);
    this.pinned = [...this.pinned.filter((id) => id !== sessionId), sessionId];
    return { archivedSessionIds: [...this.archived], pinnedSessionIds: [...this.pinned] };
  }

  /**
   * Drop one session from the pin order. Unknown ids resolve without writing.
   */
  unpinSession(sessionId: string): string[] {
    this.pinned = this.pinned.filter((id) => id !== sessionId);
    return [...this.pinned];
  }

  /**
   * Remove one workspace registration (including the bootstrap default).
   * Sessions lose membership/order; Face then archives + offloads the returned
   * ids so Settings can permanently delete them.
   */
  delete(workspaceId: string): { ok: true; movedSessionIds: string[] } | { ok: false; reason: string } {
    if (workspaceId === XIANGYANG_WORKSPACE_ID) {
      return { ok: false, reason: `reserved workspace ${XIANGYANG_WORKSPACE_ID} cannot be deleted` };
    }
    if (!this.workspaces.has(workspaceId)) {
      return { ok: false, reason: `unknown workspaceId: ${workspaceId}` };
    }
    const released = new Set<string>(this.sessionOrder.get(workspaceId) ?? []);
    for (const [sid, ws] of this.membership) {
      if (ws === workspaceId) released.add(sid);
    }
    for (const sid of released) {
      this.membership.delete(sid);
      this.removeFromOrder(workspaceId, sid);
    }
    this.workspaces.delete(workspaceId);
    this.sessionOrder.delete(workspaceId);
    this.pinnedWorkspaces = this.pinnedWorkspaces.filter((id) => id !== workspaceId);
    const idx = this.order.indexOf(workspaceId);
    if (idx >= 0) this.order.splice(idx, 1);
    return { ok: true, movedSessionIds: [...released] };
  }

  /**
   * Pin one workspace after existing pins (append). Earlier pins keep their
   * lead slot so a fresh pin cannot bump 向阳 (or any prior pin) off first.
   * Unknown ids leave the set unchanged.
   */
  pinWorkspace(workspaceId: string): string[] | undefined {
    if (!this.workspaces.has(workspaceId)) return undefined;
    this.pinnedWorkspaces = [
      ...this.pinnedWorkspaces.filter((id) => id !== workspaceId),
      workspaceId,
    ];
    return [...this.pinnedWorkspaces];
  }

  /**
   * Drop one workspace from the pin order. Unknown / unpinned ids resolve
   * without writing.
   */
  unpinWorkspace(workspaceId: string): string[] {
    this.pinnedWorkspaces = this.pinnedWorkspaces.filter((id) => id !== workspaceId);
    return [...this.pinnedWorkspaces];
  }

  /** Display order: pinned workspaces (pin order) then the rest of `order`. */
  displayOrder(): string[] {
    const pinned = this.pinnedWorkspaces.filter((id) => this.workspaces.has(id));
    const pinnedSet = new Set(pinned);
    const rest = this.order.filter((id) => this.workspaces.has(id) && !pinnedSet.has(id));
    return [...pinned, ...rest];
  }

  /**
   * Reorder workspaces so `workspaceId` sits immediately before `beforeId`
   * in display order (DOM-insertBefore). Omitted `beforeId` appends.
   * Crossing the pin/unpinned boundary updates the workspace pin set.
   */
  insertBefore(
    workspaceId: string,
    beforeId?: string,
  ): { items: FaceWorkspaceView[]; pinnedWorkspaceIds: string[] } | undefined {
    if (!this.workspaces.has(workspaceId)) return undefined;
    if (beforeId !== undefined) {
      if (!this.workspaces.has(beforeId)) return undefined;
      if (workspaceId === beforeId) {
        return {
          items: this.displayOrder().map((id) => this.view(id)!),
          pinnedWorkspaceIds: [...this.pinnedWorkspaces],
        };
      }
    }

    const prevPinned = this.pinnedWorkspaces.filter((id) => this.workspaces.has(id));
    const wasPinned = prevPinned.includes(workspaceId);
    const display = this.displayOrder().filter((id) => id !== workspaceId);
    const pinBoundary = wasPinned ? prevPinned.length - 1 : prevPinned.length;

    const to =
      beforeId === undefined ? display.length : display.indexOf(beforeId);
    if (beforeId !== undefined && to < 0) {
      display.push(workspaceId);
    } else {
      display.splice(to < 0 ? display.length : to, 0, workspaceId);
    }

    const newIndex = display.indexOf(workspaceId);
    const newPinCount = newIndex <= pinBoundary ? pinBoundary + 1 : pinBoundary;
    this.pinnedWorkspaces = display.slice(0, newPinCount);
    const pinnedSet = new Set(this.pinnedWorkspaces);
    const rest = display.filter((id) => !pinnedSet.has(id));
    // Keep `order` as pinned-then-rest so create/append stays after pins.
    this.order.length = 0;
    this.order.push(...this.pinnedWorkspaces, ...rest);

    return {
      items: display.map((id) => this.view(id)!),
      pinnedWorkspaceIds: [...this.pinnedWorkspaces],
    };
  }

  /**
   * Reorder (and optionally move) a session so it sits before `beforeSessionId`.
   * Both must be live (not archived).
   */
  insertSessionBefore(
    sessionId: string,
    beforeSessionId: string,
  ): FaceWorkspaceView | undefined {
    if (this.archived.has(sessionId) || this.archived.has(beforeSessionId)) {
      return undefined;
    }
    const targetWs = this.membership.get(beforeSessionId);
    if (targetWs === undefined || !this.workspaces.has(targetWs)) return undefined;
    this.attachSession(sessionId, targetWs);
    const bucket = this.sessionOrder.get(targetWs) ?? [];
    const from = bucket.indexOf(sessionId);
    if (from >= 0) bucket.splice(from, 1);
    const to = bucket.indexOf(beforeSessionId);
    if (to < 0) bucket.push(sessionId);
    else bucket.splice(to, 0, sessionId);
    this.sessionOrder.set(targetWs, bucket);
    const row = this.workspaces.get(targetWs)!;
    row.updatedAt = new Date().toISOString();
    return this.view(targetWs);
  }

  list(allSessionIds: readonly string[]): {
    items: FaceWorkspaceView[];
    archivedSessionIds: string[];
    pinnedSessionIds: string[];
    pinnedWorkspaceIds: string[];
  } {
    const byWs = new Map<string, string[]>();
    for (const id of this.order) {
      const ordered = (this.sessionOrder.get(id) ?? []).filter(
        (sid) =>
          allSessionIds.includes(sid) &&
          !this.archived.has(sid) &&
          this.membership.get(sid) === id,
      );
      byWs.set(id, ordered);
    }

    const display = this.displayOrder();
    const items = display.map((id) => this.view(id, byWs.get(id) ?? [])!);
    return {
      items,
      archivedSessionIds: [...this.archived],
      pinnedSessionIds: this.pinned.filter((sid) => allSessionIds.includes(sid) || this.membership.has(sid)),
      pinnedWorkspaceIds: this.pinnedWorkspaces.filter((id) => this.workspaces.has(id)),
    };
  }

  private removeFromOrder(workspaceId: string, sessionId: string): void {
    const bucket = this.sessionOrder.get(workspaceId);
    if (!bucket) return;
    const idx = bucket.indexOf(sessionId);
    if (idx >= 0) bucket.splice(idx, 1);
  }

  private view(
    workspaceId: string,
    sessionIds?: string[],
  ): FaceWorkspaceView | undefined {
    const row = this.workspaces.get(workspaceId);
    if (!row) return undefined;
    const ids =
      sessionIds ??
      (this.sessionOrder.get(workspaceId) ?? []).filter(
        (sid) => !this.archived.has(sid),
      );
    return {
      workspaceId: row.workspaceId,
      path: row.path,
      title: row.title,
      sessionIds: ids,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      kind: row.kind ?? "project",
      ...(row.boundMemberId ? { boundMemberId: row.boundMemberId } : {}),
    };
  }

  exportState(): {
    order: string[];
    entries: Record<
      string,
      {
        path: string;
        title: string;
        createdAt: string;
        updatedAt: string;
        kind?: FaceWorkspaceKind;
        boundMemberId?: string;
      }
    >;
    seq: number;
    membership: Record<string, string>;
    sessionOrder: Record<string, string[]>;
    archivedSessionIds: string[];
    pinnedSessionIds: string[];
    pinnedWorkspaceIds: string[];
  } {
    const entries: Record<
      string,
      {
        path: string;
        title: string;
        createdAt: string;
        updatedAt: string;
        kind?: FaceWorkspaceKind;
        boundMemberId?: string;
      }
    > = {};
    for (const [id, row] of this.workspaces) {
      entries[id] = {
        path: row.path,
        title: row.title,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        kind: row.kind ?? "project",
        ...(row.boundMemberId ? { boundMemberId: row.boundMemberId } : {}),
      };
    }
    const membership: Record<string, string> = {};
    for (const [sid, wsId] of this.membership) {
      membership[sid] = wsId;
    }
    const sessionOrder: Record<string, string[]> = {};
    for (const [wsId, ids] of this.sessionOrder) {
      sessionOrder[wsId] = [...ids];
    }
    return {
      order: [...this.order],
      entries,
      seq: this.seq,
      membership,
      sessionOrder,
      archivedSessionIds: [...this.archived],
      pinnedSessionIds: [...this.pinned],
      pinnedWorkspaceIds: [...this.pinnedWorkspaces],
    };
  }

  /** All live session → workspace bindings. */
  listMembership(): readonly (readonly [string, string])[] {
    return [...this.membership.entries()];
  }

  importState(
    doc: {
      order: readonly string[];
      entries: Readonly<
        Record<
          string,
          {
            path: string;
            title: string;
            createdAt: string;
            updatedAt: string;
            kind?: FaceWorkspaceKind | string;
            boundMemberId?: string;
          }
        >
      >;
      seq: number;
      membership?: Readonly<Record<string, string>>;
      sessionOrder?: Readonly<Record<string, readonly string[]>>;
      archivedSessionIds?: readonly string[];
      pinnedSessionIds?: readonly string[];
      pinnedWorkspaceIds?: readonly string[];
    },
    fallbackRoot: string,
  ): void {
    this.workspaces.clear();
    this.order.length = 0;
    this.sessionOrder.clear();
    this.membership.clear();
    this.archived.clear();
    this.pinned = [];
    this.pinnedWorkspaces = [];
    this.seq = Math.max(0, doc.seq);

    const root = path.resolve(fallbackRoot);
    const defaultId = XIANGYANG_WORKSPACE_ID;
    const now = new Date().toISOString();
    const persistedDefault = doc.entries[defaultId];
    const wantsDefault =
      doc.order.includes(defaultId) ||
      persistedDefault !== undefined ||
      (doc.order.length === 0 && Object.keys(doc.entries).length === 0);
    if (wantsDefault) {
      const row = persistedDefault ?? {
        path: root,
        title: XIANGYANG_WORKSPACE_TITLE,
        createdAt: now,
        updatedAt: now,
      };
      // Product default always shows 向阳空间 (never folder basename / "host").
      this.workspaces.set(defaultId, {
        workspaceId: defaultId,
        path: path.resolve(row.path),
        title: XIANGYANG_WORKSPACE_TITLE,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        kind: "project",
      });
      if (!this.order.includes(defaultId)) this.order.push(defaultId);
      this.sessionOrder.set(defaultId, []);
    }

    const rowKind = (
      raw: { kind?: string; boundMemberId?: string },
      workspaceId?: string,
    ): { kind: FaceWorkspaceKind; boundMemberId?: string } => {
      const rawKind = typeof raw.kind === "string" ? raw.kind.trim() : "";
      let kind: FaceWorkspaceKind =
        rawKind === "agent-home"
          ? "agent-home"
          : rawKind === "channel"
            ? "channel"
            : "project";
      // Legacy built-in channel seeds persisted as project before 0.9.
      if (kind === "project" && workspaceId && isBuiltInChannelId(workspaceId)) {
        kind = "channel";
      }
      const bound =
        kind === "agent-home" && typeof raw.boundMemberId === "string"
          ? raw.boundMemberId.trim()
          : "";
      return {
        kind,
        ...(bound ? { boundMemberId: bound } : {}),
      };
    };

    for (const id of doc.order) {
      if (id === defaultId) continue;
      const row = doc.entries[id];
      if (!row) continue;
      const meta = rowKind(row, id);
      this.workspaces.set(id, {
        workspaceId: id,
        path: path.resolve(row.path),
        title: row.title,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        ...meta,
      });
      if (!this.order.includes(id)) this.order.push(id);
      this.sessionOrder.set(id, []);
    }

    for (const [id, row] of Object.entries(doc.entries)) {
      if (id === defaultId || this.workspaces.has(id)) continue;
      const meta = rowKind(row, id);
      this.workspaces.set(id, {
        workspaceId: id,
        path: path.resolve(row.path),
        title: row.title,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        ...meta,
      });
      if (!this.order.includes(id)) this.order.push(id);
      this.sessionOrder.set(id, []);
    }

    if (doc.sessionOrder) {
      for (const [wsId, ids] of Object.entries(doc.sessionOrder)) {
        if (!this.workspaces.has(wsId)) continue;
        const live = ids.filter((sid) => typeof sid === "string" && sid.length > 0);
        this.sessionOrder.set(wsId, [...live]);
      }
    }
    if (doc.membership) {
      for (const [sid, wsId] of Object.entries(doc.membership)) {
        if (!this.workspaces.has(wsId)) continue;
        this.membership.set(sid, wsId);
        const bucket = this.sessionOrder.get(wsId) ?? [];
        if (!bucket.includes(sid)) {
          bucket.push(sid);
          this.sessionOrder.set(wsId, bucket);
        }
      }
    }
    if (doc.archivedSessionIds) {
      // Match archiveSession(): flag only. Membership + sessionOrder stay so
      // unarchive restores the same workspace slot (dsh parity). Older builds
      // wiped both here → restart + unarchive left hot store ghosts with no
      // membership (sidebar 未分组 / invisible inflate of sessions.db).
      // Pin exclusion is applied when pinnedSessionIds loads (skips archived).
      for (const sid of doc.archivedSessionIds) {
        if (typeof sid !== "string" || sid.length === 0) continue;
        this.archived.add(sid);
      }
    }
    if (doc.pinnedSessionIds) {
      const seen = new Set<string>();
      this.pinned = [];
      for (const sid of doc.pinnedSessionIds) {
        if (typeof sid !== "string" || sid.length === 0) continue;
        if (seen.has(sid) || this.archived.has(sid)) continue;
        seen.add(sid);
        this.pinned.push(sid);
      }
    }
    if (doc.pinnedWorkspaceIds) {
      const seen = new Set<string>();
      this.pinnedWorkspaces = [];
      for (const id of doc.pinnedWorkspaceIds) {
        if (typeof id !== "string" || id.length === 0) continue;
        if (seen.has(id) || !this.workspaces.has(id)) continue;
        seen.add(id);
        this.pinnedWorkspaces.push(id);
      }
    }
  }
}
