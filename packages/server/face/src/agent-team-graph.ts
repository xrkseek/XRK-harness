/**
 * Multi-agent team graph beside the parent→child subagent registry.
 * Delegation edges are copied from attach; peer edges are teammate links
 * (auto-meshed among same-parent siblings, plus explicit `team_graph link`).
 */
import { readFileSync } from "node:fs";
import { tryWriteJsonSidecar } from "./json-sidecar.js";
import type { FaceSubagentLink } from "./subagent-registry.js";

export type AgentTeamEdgeKind = "delegates" | "peer";

/**
 * Team role for one node.
 * - `delegator` — hands work to a child (outgoing `delegates` edge).
 * - `worker` — the child that received the delegation.
 * - `observer` — linked by `peer` only; reads/coordinates, owns no delegation.
 * Derived from edges unless an explicit override is set.
 */
export type AgentTeamRole = "delegator" | "worker" | "observer";

export const AGENT_TEAM_ROLES: readonly AgentTeamRole[] = [
  "delegator",
  "worker",
  "observer",
];

export function isAgentTeamRole(value: unknown): value is AgentTeamRole {
  return value === "delegator" || value === "worker" || value === "observer";
}

export interface AgentTeamNode {
  readonly id: string;
  readonly label: string;
  /** Effective role: explicit override when set, else derived from edges. */
  readonly role?: AgentTeamRole;
  /**
   * Delegation depth from the `view`/`depthFrom` root along `delegates` edges
   * (root = 0). Omitted when the node is only peer-linked to the component.
   */
  readonly depth?: number;
}

export interface AgentTeamEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: AgentTeamEdgeKind;
  readonly label?: string;
}

/** One adjacency hop from `neighbors()`. */
export interface AgentTeamNeighbor {
  readonly id: string;
  readonly kind: AgentTeamEdgeKind;
  /** `out` = this node is edge.from; `in` = this node is edge.to (peer always sorted). */
  readonly direction: "in" | "out";
  readonly label?: string;
}

interface PersistShape {
  readonly nodes: AgentTeamNode[];
  readonly edges: AgentTeamEdge[];
  /** Explicit role overrides by node id (derived roles are not stored). */
  readonly roles?: Record<string, string>;
}

function edgeKey(edge: Pick<AgentTeamEdge, "from" | "to" | "kind">): string {
  if (edge.kind === "peer") {
    const [a, b] = [edge.from, edge.to].sort();
    return `peer:${a}:${b}`;
  }
  return `delegates:${edge.from}:${edge.to}`;
}

export class AgentTeamGraph {
  private readonly nodes = new Map<string, AgentTeamNode>();
  private readonly edges = new Map<string, AgentTeamEdge>();
  private readonly roles = new Map<string, AgentTeamRole>();
  private readonly persistPath: string | undefined;

  constructor(persistPath?: string) {
    this.persistPath = persistPath;
    if (persistPath) this.load();
  }

  recordDelegation(link: FaceSubagentLink): void {
    if (link.mode === "fork") return;
    this.upsertNode(link.parentSessionId, link.parentSessionId);
    this.upsertNode(link.childSessionId, link.label || link.childSessionId);
    this.upsertEdge({
      from: link.parentSessionId,
      to: link.childSessionId,
      kind: "delegates",
      ...(link.label ? { label: link.label } : {}),
    });
    // Same-parent siblings get a peer edge so announce / peer-path
    // thread_message work without an explicit team_graph link.
    this.meshSiblingPeers(link.parentSessionId, link.childSessionId);
    this.save();
  }

  /**
   * Replace delegation edges from the live registry; peer links among still-
   * live endpoints stay (custom labels kept). Former delegated children that
   * left the registry are pruned (peer edges + node) so the Overview board
   * cannot keep a ghost "observer" wearing the old role label. Explicit
   * peer-only watchers (never a delegates target) are left alone.
   */
  rebuildDelegations(links: readonly FaceSubagentLink[]): void {
    const formerChildren = new Set<string>();
    for (const edge of this.edges.values()) {
      if (edge.kind === "delegates") formerChildren.add(edge.to);
    }
    for (const [key, edge] of this.edges) {
      if (edge.kind === "delegates") this.edges.delete(key);
    }
    const parents = new Set<string>();
    const liveChildIds = new Set<string>();
    for (const link of links) {
      if (link.mode === "fork") continue;
      this.upsertNode(link.parentSessionId, link.parentSessionId);
      this.upsertNode(link.childSessionId, link.label || link.childSessionId);
      this.upsertEdge({
        from: link.parentSessionId,
        to: link.childSessionId,
        kind: "delegates",
        ...(link.label ? { label: link.label } : {}),
      });
      parents.add(link.parentSessionId);
      liveChildIds.add(link.childSessionId);
    }
    // Closed children: strip every edge and the node (role override too).
    for (const id of formerChildren) {
      if (liveChildIds.has(id)) continue;
      this.forgetNodeLocal(id);
    }
    for (const parentId of parents) this.meshSiblingPeers(parentId);
    this.dropDegreeZeroNodes();
    this.save();
  }

  /**
   * Drop edges/nodes that reference sessions no longer in the store.
   * Peer-only watchers that are still alive stay; deleted-session ghosts and
   * zero-edge islands left by older Hosts are removed. Returns how many nodes
   * were removed (for boot / doctor telemetry).
   */
  pruneMissingSessions(aliveIds: ReadonlySet<string>): number {
    let changed = false;
    let removed = 0;
    for (const [key, edge] of this.edges) {
      if (aliveIds.has(edge.from) && aliveIds.has(edge.to)) continue;
      this.edges.delete(key);
      changed = true;
    }
    for (const id of [...this.nodes.keys()]) {
      if (aliveIds.has(id)) continue;
      if (this.forgetNodeLocal(id)) {
        removed += 1;
        changed = true;
      }
    }
    const islands = this.dropDegreeZeroNodes();
    removed += islands;
    if (islands > 0) changed = true;
    if (changed) this.save();
    return removed;
  }

  linkPeers(from: string, to: string, label?: string): AgentTeamEdge | undefined {
    const a = from.trim();
    const b = to.trim();
    if (!a || !b || a === b) return undefined;
    this.upsertNode(a, a);
    this.upsertNode(b, b);
    const edge: AgentTeamEdge = {
      from: a < b ? a : b,
      to: a < b ? b : a,
      kind: "peer",
      ...(label?.trim() ? { label: label.trim() } : {}),
    };
    this.upsertEdge(edge);
    this.save();
    return edge;
  }

  /**
   * Ensure every pair of direct children under `parentId` has a peer edge.
   * Does not overwrite an existing peer edge (keeps custom labels).
   * With `onlyChildId` only the pairs involving that child are considered —
   * a new child arrival is O(k) instead of re-scanning every pair.
   */
  private meshSiblingPeers(parentId: string, onlyChildId?: string): void {
    const children: string[] = [];
    for (const edge of this.edges.values()) {
      if (edge.kind !== "delegates" || edge.from !== parentId) continue;
      children.push(edge.to);
    }
    const mine = onlyChildId === undefined ? children : [onlyChildId];
    for (const from of mine) {
      for (const to of children) {
        if (from === to) continue;
        const key = edgeKey({
          from: from < to ? from : to,
          to: from < to ? to : from,
          kind: "peer",
        });
        if (this.edges.has(key)) continue;
        this.upsertEdge({
          from: from < to ? from : to,
          to: from < to ? to : from,
          kind: "peer",
          label: "sibling",
        });
      }
    }
  }

  /** Drop a peer edge (no-op when missing). Returns whether an edge was removed. */
  unlinkPeers(from: string, to: string): boolean {
    const a = from.trim();
    const b = to.trim();
    if (!a || !b || a === b) return false;
    const key = edgeKey({
      from: a < b ? a : b,
      to: a < b ? b : a,
      kind: "peer",
    });
    if (!this.edges.has(key)) return false;
    this.edges.delete(key);
    this.save();
    return true;
  }

  /**
   * Forget a session on the team graph: strip every edge (delegates + peer),
   * clear its role override, drop the node, then sweep degree-zero islands.
   * Session wipe / orphan repair call this; `rebuildDelegations` still owns
   * re-materializing live registry links.
   */
  removeNode(nodeId: string): boolean {
    const id = nodeId.trim();
    if (!id) return false;
    let changed = this.forgetNodeLocal(id);
    if (this.dropDegreeZeroNodes() > 0) changed = true;
    if (changed) this.save();
    return changed;
  }

  /** Label for a stored node, if any (boot title seed from team graph). */
  labelOf(nodeId: string): string | undefined {
    const id = nodeId.trim();
    if (!id) return undefined;
    const label = this.nodes.get(id)?.label?.trim();
    if (!label || label === id) return undefined;
    return label;
  }

  /** Drop edges + role + node for one id without saving. */
  private forgetNodeLocal(id: string): boolean {
    let changed = false;
    for (const [key, edge] of this.edges) {
      if (edge.from !== id && edge.to !== id) continue;
      this.edges.delete(key);
      changed = true;
    }
    if (this.roles.delete(id)) changed = true;
    if (this.nodes.delete(id)) changed = true;
    return changed;
  }

  /** Remove nodes that no longer touch any edge. Returns count removed. */
  private dropDegreeZeroNodes(): number {
    const touched = new Set<string>();
    for (const edge of this.edges.values()) {
      touched.add(edge.from);
      touched.add(edge.to);
    }
    let removed = 0;
    for (const id of [...this.nodes.keys()]) {
      if (touched.has(id)) continue;
      this.nodes.delete(id);
      this.roles.delete(id);
      removed += 1;
    }
    return removed;
  }

  /**
   * Adjacent nodes. `kind` defaults to any; peer hops are undirected
   * (`direction` still reports sorted from→to orientation).
   */
  neighbors(
    nodeId: string,
    kind?: AgentTeamEdgeKind,
  ): readonly AgentTeamNeighbor[] {
    const id = nodeId.trim();
    if (!id) return [];
    const out: AgentTeamNeighbor[] = [];
    for (const edge of this.edges.values()) {
      if (kind && edge.kind !== kind) continue;
      if (edge.from === id) {
        out.push({
          id: edge.to,
          kind: edge.kind,
          direction: "out",
          ...(edge.label ? { label: edge.label } : {}),
        });
      } else if (edge.to === id) {
        out.push({
          id: edge.from,
          kind: edge.kind,
          direction: "in",
          ...(edge.label ? { label: edge.label } : {}),
        });
      }
    }
    out.sort((a, b) => a.id.localeCompare(b.id) || a.kind.localeCompare(b.kind));
    return out;
  }

  /**
   * BFS depth along `delegates` from `rootId` (root = 0). Undefined when the
   * target is unreachable via delegation (peer-only nodes).
   */
  depthFrom(rootId: string, nodeId: string): number | undefined {
    const root = rootId.trim();
    const target = nodeId.trim();
    if (!root || !target) return undefined;
    if (root === target) return 0;
    const children = new Map<string, string[]>();
    for (const edge of this.edges.values()) {
      if (edge.kind !== "delegates") continue;
      const bucket = children.get(edge.from) ?? [];
      bucket.push(edge.to);
      children.set(edge.from, bucket);
    }
    const seen = new Set<string>([root]);
    const queue: { id: string; depth: number }[] = [{ id: root, depth: 0 }];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const child of children.get(cur.id) ?? []) {
        if (seen.has(child)) continue;
        const depth = cur.depth + 1;
        if (child === target) return depth;
        seen.add(child);
        queue.push({ id: child, depth });
      }
    }
    return undefined;
  }

  /** Effective role for one node (explicit override, else derived from edges). */
  roleOf(nodeId: string): AgentTeamRole {
    const id = nodeId.trim();
    const explicit = this.roles.get(id);
    if (explicit) return explicit;
    return this.deriveRole(id);
  }

  /**
   * Override a node's role. Pass `undefined` to clear the override and fall
   * back to the derived role. Returns the effective role afterwards.
   */
  setRole(nodeId: string, role?: AgentTeamRole): AgentTeamRole | undefined {
    const id = nodeId.trim();
    if (!id) return undefined;
    this.upsertNode(id, id);
    if (role === undefined) this.roles.delete(id);
    else this.roles.set(id, role);
    this.save();
    return this.roleOf(id);
  }

  /** Explicit overrides only (derived roles are recomputed on read). */
  roleOverrides(): Readonly<Record<string, AgentTeamRole>> {
    return Object.fromEntries(this.roles);
  }

  private deriveRole(id: string): AgentTeamRole {
    let incoming = false;
    for (const edge of this.edges.values()) {
      if (edge.kind !== "delegates") continue;
      if (edge.from === id) return "delegator";
      if (edge.to === id) incoming = true;
    }
    return incoming ? "worker" : "observer";
  }

  /** Connected component around `rootId` (delegation + peer). */
  view(rootId: string): {
    readonly nodes: readonly AgentTeamNode[];
    readonly edges: readonly AgentTeamEdge[];
  } {
    const root = rootId.trim();
    if (!root) return { nodes: [], edges: [] };
    const adj = new Map<string, AgentTeamEdge[]>();
    const touch = (id: string, edge: AgentTeamEdge) => {
      const bucket = adj.get(id) ?? [];
      bucket.push(edge);
      adj.set(id, bucket);
    };
    for (const edge of this.edges.values()) {
      touch(edge.from, edge);
      touch(edge.to, edge);
    }
    const seen = new Set<string>([root]);
    const queue = [root];
    const kept = new Map<string, AgentTeamEdge>();
    while (queue.length > 0) {
      const id = queue.shift()!;
      for (const edge of adj.get(id) ?? []) {
        kept.set(edgeKey(edge), edge);
        const next = edge.from === id ? edge.to : edge.from;
        if (seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    }
    if (!this.nodes.has(root)) this.upsertNode(root, root);
    const nodes = [...seen].map((id) => {
      const node = this.nodes.get(id) ?? { id, label: id };
      const depth = this.depthFrom(root, id);
      return {
        ...node,
        role: this.roleOf(id),
        ...(depth !== undefined ? { depth } : {}),
      };
    });
    return { nodes, edges: [...kept.values()] };
  }

  private upsertNode(id: string, label: string): void {
    const prev = this.nodes.get(id);
    if (prev && prev.label !== id && label === id) return;
    this.nodes.set(id, { id, label: label || id });
  }

  private upsertEdge(edge: AgentTeamEdge): void {
    this.edges.set(edgeKey(edge), edge);
  }

  private load(): void {
    const file = this.persistPath;
    if (!file) return;
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as PersistShape;
      if (Array.isArray(raw.nodes)) {
        for (const node of raw.nodes) {
          if (!node || typeof node.id !== "string" || !node.id.trim()) continue;
          this.nodes.set(node.id, {
            id: node.id,
            label:
              typeof node.label === "string" && node.label.trim()
                ? node.label
                : node.id,
          });
        }
      }
      if (Array.isArray(raw.edges)) {
        for (const edge of raw.edges) {
          if (!edge || (edge.kind !== "delegates" && edge.kind !== "peer")) continue;
          const from = String(edge.from ?? "").trim();
          const to = String(edge.to ?? "").trim();
          if (!from || !to || from === to) continue;
          this.upsertEdge({
            from: edge.kind === "peer" && to < from ? to : from,
            to: edge.kind === "peer" && to < from ? from : to,
            kind: edge.kind,
            ...(typeof edge.label === "string" && edge.label.trim()
              ? { label: edge.label.trim() }
              : {}),
          });
        }
      }
      if (raw.roles && typeof raw.roles === "object") {
        for (const [id, role] of Object.entries(raw.roles)) {
          const key = id.trim();
          if (!key || !isAgentTeamRole(role)) continue;
          this.roles.set(key, role);
        }
      }
    } catch {
      /* missing / corrupt sidecar → empty graph */
    }
  }

  private save(): void {
    const file = this.persistPath;
    if (!file) return;
    tryWriteJsonSidecar(file, {
      nodes: [...this.nodes.values()],
      edges: [...this.edges.values()],
      ...(this.roles.size > 0 ? { roles: Object.fromEntries(this.roles) } : {}),
    });
  }
}

export function agentTeamGraphPath(subagentPersistPath?: string): string | undefined {
  if (!subagentPersistPath?.trim()) return undefined;
  return subagentPersistPath.replace(/[^/\\]+$/, "agent-team-graph.json");
}
