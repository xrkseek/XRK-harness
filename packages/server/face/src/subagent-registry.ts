import { readFileSync, renameSync } from "node:fs";
import { tryWriteJsonSidecar } from "./json-sidecar.js";
import { isAgentTeamSpawnRole, type AgentTeamSpawnRole } from "./agent-team-roles.js";
import type { MemberInject, MemberToolPolicy } from "./agent-roster-store.js";

export type SubagentMode = "one-shot" | "continuable" | "fork";

/**
 * Child-owned events: everything at or after the fork seed boundary.
 * Readers that surface a child's answer must use this (or an explicit
 * slice) — a seeded child's log *starts with* the parent's transcript, so a
 * naive last-assistant-text scan returns the parent's own last reply.
 */
export function subagentOwnedEvents<T>(
  link: Pick<FaceSubagentLink, "seedEventCount"> | undefined,
  events: readonly T[],
): readonly T[] {
  const cut = link?.seedEventCount;
  if (cut === undefined || cut <= 0) return events;
  return cut >= events.length ? [] : events.slice(cut);
}

export interface FaceSubagentLink {
  readonly parentSessionId: string;
  readonly childSessionId: string;
  readonly mode: SubagentMode;
  readonly label: string;
  /**
   * Durable event-log boundary for seeded (inherit_context) children: the
   * count of events copied from the parent at fork time. Child-owned events
   * start at this index, so answer extraction must slice from here —
   * otherwise the parent's own last assistant text is mistaken for the
   * child's answer. Omitted / 0 = no seed (fresh child).
   */
  readonly seedEventCount?: number;
  /**
   * Spawn role template. Persisted so Host `resolveAgent` can apply the
   * role's deny-only tool projection even after a restart.
   */
  readonly role?: AgentTeamSpawnRole;
  /** 干员 id when this child was dispatched from the roster. */
  readonly memberId?: string;
  /**
   * Outsource desk id when this child wears a channel DeployManifest
   * (cwd stays on the parent workspace — not membership on the desk).
   */
  readonly channelWorkspaceId?: string;
  /** Child inject thickness. Default for 干员 is `minimal`. */
  readonly inject?: MemberInject;
  /** Extra weaken-only tool policy on top of the spawn role. */
  readonly tools?: MemberToolPolicy;
  /** Ball look for this child (not the home Settings presence). */
  readonly appearance?: {
    readonly shape: string;
    readonly color: string;
    readonly bodyColor?: string;
    readonly eyeColor?: string;
    readonly size?: number;
    readonly kit?: string;
    readonly kitHat?: string;
    readonly kitGlasses?: string;
    readonly kitHeld?: string;
    readonly overlayHat?: string;
    readonly overlayGlasses?: string;
    readonly overlayHeld?: string;
  };
}

type PersistShape = {
  readonly links: FaceSubagentLink[];
};

function freezeLink(link: FaceSubagentLink): FaceSubagentLink {
  const appearance =
    link.appearance &&
    typeof link.appearance.shape === "string" &&
    typeof link.appearance.color === "string"
      ? {
          shape: link.appearance.shape,
          color: link.appearance.color,
          ...(typeof link.appearance.bodyColor === "string" && link.appearance.bodyColor
            ? { bodyColor: link.appearance.bodyColor }
            : {}),
          ...(typeof link.appearance.eyeColor === "string" && link.appearance.eyeColor
            ? { eyeColor: link.appearance.eyeColor }
            : {}),
          ...(typeof link.appearance.size === "number"
            ? { size: link.appearance.size }
            : {}),
          ...(typeof link.appearance.kit === "string" && link.appearance.kit
            ? { kit: link.appearance.kit }
            : {}),
          ...(typeof link.appearance.kitHat === "string" && link.appearance.kitHat
            ? { kitHat: link.appearance.kitHat }
            : {}),
          ...(typeof link.appearance.kitGlasses === "string" && link.appearance.kitGlasses
            ? { kitGlasses: link.appearance.kitGlasses }
            : {}),
          ...(typeof link.appearance.kitHeld === "string" && link.appearance.kitHeld
            ? { kitHeld: link.appearance.kitHeld }
            : {}),
          ...(typeof link.appearance.overlayHat === "string" && link.appearance.overlayHat
            ? { overlayHat: link.appearance.overlayHat }
            : {}),
          ...(typeof link.appearance.overlayGlasses === "string" && link.appearance.overlayGlasses
            ? { overlayGlasses: link.appearance.overlayGlasses }
            : {}),
          ...(typeof link.appearance.overlayHeld === "string" && link.appearance.overlayHeld
            ? { overlayHeld: link.appearance.overlayHeld }
            : {}),
        }
      : undefined;
  const tools = link.tools;
  return {
    parentSessionId: link.parentSessionId,
    childSessionId: link.childSessionId,
    mode: link.mode,
    label: link.label,
    ...(isAgentTeamSpawnRole(link.role) ? { role: link.role } : {}),
    ...(typeof link.seedEventCount === "number" &&
    Number.isSafeInteger(link.seedEventCount) &&
    link.seedEventCount > 0
      ? { seedEventCount: link.seedEventCount }
      : {}),
    ...(typeof link.memberId === "string" && link.memberId.trim()
      ? { memberId: link.memberId.trim() }
      : {}),
    ...(typeof link.channelWorkspaceId === "string" &&
    link.channelWorkspaceId.trim()
      ? { channelWorkspaceId: link.channelWorkspaceId.trim() }
      : {}),
    ...(link.inject === "subagent" || link.inject === "minimal"
      ? { inject: link.inject }
      : {}),
    ...(tools && (tools.mode === "allow" || tools.mode === "deny") && tools.names.length > 0
      ? { tools: { mode: tools.mode, names: [...tools.names] } }
      : {}),
    ...(appearance ? { appearance } : {}),
  };
}

/**
 * Parent → direct children. Optional JSON sidecar for JSONL session dir.
 * Does not invent session events.
 */
export class FaceSubagentRegistry {
  private readonly byParent = new Map<string, FaceSubagentLink[]>();
  private readonly byChild = new Map<string, FaceSubagentLink>();
  private readonly persistPath: string | undefined;
  /**
   * True when a persisted sidecar existed but could not be parsed (corrupt /
   * wrong shape). Callers must not treat the empty map as authoritative — the
   * Host keeps the durable team-graph delegations until the registry recovers.
   */
  loadFailed = false;

  constructor(
    persistPath?: string,
    private readonly hooks?: {
      onAttach?: (link: FaceSubagentLink) => void;
      /** Observe-only: child stretch idle / one-shot settle (shell SubagentStop). */
      onStop?: (link: FaceSubagentLink) => void;
    },
  ) {
    this.persistPath = persistPath;
    if (persistPath) this.load();
  }

  getByChild(childSessionId: string): FaceSubagentLink | undefined {
    return this.byChild.get(childSessionId);
  }

  get(
    parentSessionId: string,
    childSessionId: string,
  ): FaceSubagentLink | undefined {
    const link = this.byChild.get(childSessionId);
    if (!link || link.parentSessionId !== parentSessionId) return undefined;
    return link;
  }

  list(parentSessionId: string): readonly FaceSubagentLink[] {
    return this.byParent.get(parentSessionId) ?? [];
  }

  entries(): readonly FaceSubagentLink[] {
    return [...this.byChild.values()];
  }

  /**
   * Session that talks to the human. Walk parent links while the session is a
   * tool-delegated child. Forks stay put. Cycles stop at the start id.
   */
  humanFacingSessionId(sessionId: string): string {
    let id = sessionId;
    const seen = new Set<string>();
    while (!seen.has(id)) {
      seen.add(id);
      const link = this.byChild.get(id);
      if (!link || link.mode === "fork") return id;
      id = link.parentSessionId;
    }
    return sessionId;
  }

  /** Tool-delegated children only (excludes UI/rewind `fork` lineage). */
  listDelegated(parentSessionId: string): readonly FaceSubagentLink[] {
    return this.list(parentSessionId).filter((link) => link.mode !== "fork");
  }

  hasChildren(sessionId: string): boolean {
    return (this.byParent.get(sessionId)?.length ?? 0) > 0;
  }

  hasDelegatedChildren(sessionId: string): boolean {
    return this.listDelegated(sessionId).length > 0;
  }

  attach(link: FaceSubagentLink): FaceSubagentLink {
    const existing = this.byChild.get(link.childSessionId);
    if (existing) {
      if (existing.parentSessionId !== link.parentSessionId) {
        throw new Error(
          `child already attached to ${existing.parentSessionId}`,
        );
      }
      return existing;
    }
    const frozen: FaceSubagentLink = freezeLink(link);
    const bucket = this.byParent.get(link.parentSessionId) ?? [];
    bucket.push(frozen);
    this.byParent.set(link.parentSessionId, bucket);
    this.byChild.set(link.childSessionId, frozen);
    this.save();
    this.hooks?.onAttach?.(frozen);
    return frozen;
  }

  /**
   * Record the fork seed boundary after the child exists. `session.create`
   * attaches before the count is known (a fork child is created by
   * `session.fork`), so this fills the one field `attach` could not.
   */
  setSeedEventCount(
    childSessionId: string,
    seedEventCount: number,
  ): FaceSubagentLink | undefined {
    const link = this.byChild.get(childSessionId);
    if (!link) return undefined;
    if (!Number.isSafeInteger(seedEventCount) || seedEventCount <= 0) return link;
    if (link.seedEventCount === seedEventCount) return link;
    const next: FaceSubagentLink = { ...link, seedEventCount };
    this.replaceLink(next);
    return next;
  }

  /**
   * Wear an outsource desk after fork attach (create path passes
   * channelWorkspaceId on attach; fork does not).
   */
  setChannelWorkspaceId(
    childSessionId: string,
    channelWorkspaceId: string,
  ): FaceSubagentLink | undefined {
    const link = this.byChild.get(childSessionId);
    if (!link || link.mode === "fork") return link;
    const id = channelWorkspaceId.trim();
    if (!id) return link;
    if (link.channelWorkspaceId === id) return link;
    const next: FaceSubagentLink = { ...link, channelWorkspaceId: id };
    this.replaceLink(next);
    return next;
  }

  /**
   * Attach a roster member to a forked subagent child — `session.fork` cannot
   * carry memberId; mirrors {@link setChannelWorkspaceId}.
   */
  setMemberId(
    childSessionId: string,
    memberId: string,
  ): FaceSubagentLink | undefined {
    const link = this.byChild.get(childSessionId);
    if (!link || link.mode === "fork") return link;
    const id = memberId.trim();
    if (!id || link.memberId === id) return link;
    const next: FaceSubagentLink = { ...link, memberId: id };
    this.replaceLink(next);
    return next;
  }

  /**
   * Foreground wait gave up while a one-shot child is still live: promote so
   * a later idle still steers a completion notice (same surface as
   * `run_in_background`). No-op for continuable / fork / missing links.
   */
  promoteToContinuable(
    childSessionId: string,
  ): FaceSubagentLink | undefined {
    const link = this.byChild.get(childSessionId);
    if (!link || link.mode !== "one-shot") return link;
    const next: FaceSubagentLink = { ...link, mode: "continuable" };
    this.replaceLink(next);
    return next;
  }

  private replaceLink(next: FaceSubagentLink): void {
    this.byChild.set(next.childSessionId, next);
    const bucket = this.byParent.get(next.parentSessionId) ?? [];
    const at = bucket.findIndex((l) => l.childSessionId === next.childSessionId);
    if (at >= 0) bucket[at] = next;
    this.byParent.set(next.parentSessionId, bucket);
    this.save();
  }

  /**
   * Drop one link. Returns true when something was removed. Used when a spawn
   * fails after `session.create` (the link is durable but the child is a
   * dead shell), so a failed attempt never leaves an orphan in the catalog.
   */
  detach(childSessionId: string): boolean {
    const link = this.byChild.get(childSessionId);
    if (!link) return false;
    this.byChild.delete(childSessionId);
    const bucket = this.byParent.get(link.parentSessionId);
    if (bucket) {
      const at = bucket.findIndex((l) => l.childSessionId === childSessionId);
      if (at >= 0) bucket.splice(at, 1);
      if (bucket.length === 0) this.byParent.delete(link.parentSessionId);
      else this.byParent.set(link.parentSessionId, bucket);
    }
    this.save();
    return true;
  }

  /** Fire SubagentStop observers (idempotent callers should gate themselves). */
  notifyStop(link: FaceSubagentLink): void {
    this.hooks?.onStop?.(link);
  }

  private load(): void {
    const file = this.persistPath;
    if (!file) return;
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") this.loadFailed = true;
      return;
    }
    try {
      const raw = JSON.parse(text) as PersistShape;
      if (!Array.isArray(raw.links)) {
        throw new Error("subagents sidecar missing links array");
      }
      for (const row of raw.links) {
        if (!row || typeof row !== "object") continue;
        const parentSessionId = String(row.parentSessionId ?? "").trim();
        const childSessionId = String(row.childSessionId ?? "").trim();
        const mode: SubagentMode =
          row.mode === "one-shot"
            ? "one-shot"
            : row.mode === "fork"
              ? "fork"
              : "continuable";
        const label =
          String(row.label ?? "").trim() ||
          (mode === "fork" ? "fork" : "subagent");
        if (!parentSessionId || !childSessionId) continue;
        const seedEventCount =
          typeof row.seedEventCount === "number" &&
          Number.isSafeInteger(row.seedEventCount) &&
          row.seedEventCount > 0
            ? row.seedEventCount
            : undefined;
        const frozen: FaceSubagentLink = freezeLink({
          parentSessionId,
          childSessionId,
          mode,
          label,
          ...(isAgentTeamSpawnRole(row.role) ? { role: row.role } : {}),
          ...(seedEventCount !== undefined ? { seedEventCount } : {}),
          ...(typeof row.memberId === "string" ? { memberId: row.memberId } : {}),
          ...(typeof row.channelWorkspaceId === "string"
            ? { channelWorkspaceId: row.channelWorkspaceId }
            : {}),
          ...(row.inject === "subagent" || row.inject === "minimal"
            ? { inject: row.inject }
            : {}),
          ...(row.tools ? { tools: row.tools } : {}),
          ...(row.appearance ? { appearance: row.appearance } : {}),
        });
        const bucket = this.byParent.get(parentSessionId) ?? [];
        bucket.push(frozen);
        this.byParent.set(parentSessionId, bucket);
        this.byChild.set(childSessionId, frozen);
      }
    } catch (err) {
      this.loadFailed = true;
      console.warn(
        `[face] subagents sidecar unreadable (${err instanceof Error ? err.message : String(err)}); keeping durable team graph: ${file}`,
      );
      try {
        renameSync(file, `${file}.corrupt-${Date.now()}`);
      } catch {
        /* best effort: leave the corrupt file in place */
      }
    }
  }

  private save(): void {
    const file = this.persistPath;
    if (!file) return;
    tryWriteJsonSidecar(file, { links: [...this.byChild.values()] });
  }
}
