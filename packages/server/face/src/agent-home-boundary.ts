/**
 * Hard lane between project workspaces and 干员 agent-home workspaces.
 * Coding / IM project seats stay isolated from agent-home.
 * Exception: 向阳空间 (`ws_default`) ↔ agent-home may message and discover
 * each other both ways (speech / peer prompt), not other project canvases.
 * 中文。 / English.
 */

import type { FaceRuntime } from "./context.js";
import {
  MANAGER_MEMBER_ID,
  SUNFLOWER_MEMBER_ID,
} from "./agent-roster-store.js";
import {
  isChannelWorkspaceId,
} from "./im-workspace.js";
import { XIANGYANG_WORKSPACE_ID } from "./xiangyang-workspace.js";

/** True when this session sits on the product 向阳空间 canvas. */
export function isXiangyangSession(
  runtime: FaceRuntime,
  sessionId: string,
): boolean {
  const id = sessionId.trim();
  if (!id) return false;
  return runtime.workspaces.workspaceIdOf(id) === XIANGYANG_WORKSPACE_ID;
}

/** Collab / dispatch lane for a session. */
export type SessionCollabLane = "project" | "agent-home";

/** True when the Face workspace row is a 干员 home. */
export function isAgentHomeWorkspace(
  runtime: FaceRuntime,
  workspaceId: string,
): boolean {
  const id = workspaceId.trim();
  if (!id) return false;
  return runtime.workspaces.get(id)?.kind === "agent-home";
}

/**
 * Resolve the collab lane for a session.
 * Identity bind, agent-home workspace row, or delegated ancestry (walk parent)
 * all count as agent-home — children inherit the parent's lane even if identity
 * is only on the parent.
 */
export function sessionCollabLane(
  runtime: FaceRuntime,
  sessionId: string,
): SessionCollabLane {
  const id = sessionId.trim();
  if (!id) return "project";
  const seen = new Set<string>();
  let cur: string | undefined = id;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    if (runtime.sessionIdentities.get(cur)) return "agent-home";
    const ws = runtime.workspaces.workspaceIdOf(cur);
    if (ws && isAgentHomeWorkspace(runtime, ws)) return "agent-home";
    const link = runtime.subagents.getByChild(cur);
    if (link && link.mode !== "fork") {
      cur = link.parentSessionId;
      continue;
    }
    // UI fork of an agent-home / identity seat stays on that lane.
    const fork = runtime.forkLineage.getByChild(cur);
    if (fork) {
      cur = fork.parentSessionId;
      continue;
    }
    break;
  }
  return "project";
}

/** True when the session is on the agent-home collab lane. */
export function isAgentHomeSession(
  runtime: FaceRuntime,
  sessionId: string,
): boolean {
  return sessionCollabLane(runtime, sessionId) === "agent-home";
}

/**
 * Which roster member is wearing this seat — the subject of the `agent`
 * memory zone. One resolver for every caller, because the same 干员 appears in
 * three shapes and must resolve to one identity:
 *
 * - dispatched child → the link's `memberId`
 * - 干员 office (agent-home identity session) → the identity binding
 * - 干员家 membership without identity (cron / blank seats) → home
 *   `boundMemberId` — never the project 经理
 * - project 经理 seat → {@link MANAGER_MEMBER_ID} (the office lead who runs
 *   this workspace; 向日葵 is a different person and never inherits it)
 *
 * Undefined for seats that are nobody in particular (tool children spawned
 * without a member, forks, IM channel seats).
 */
export function sessionSeatMemberId(
  runtime: FaceRuntime,
  sessionId: string,
): string | undefined {
  const link = runtime.subagents.getByChild(sessionId);
  if (link && link.mode !== "fork") {
    const linked = typeof link.memberId === "string" ? link.memberId.trim() : "";
    if (linked) return linked;
  }
  const identity = runtime.sessionIdentities.get(sessionId)?.memberId?.trim();
  if (identity) return identity;
  // Tool children without a member must not inherit anyone's agent zone.
  if (link && link.mode !== "fork") return undefined;
  const workspaceId = runtime.workspaces.workspaceIdOf(sessionId);
  if (!workspaceId) return undefined;
  if (workspaceId === XIANGYANG_WORKSPACE_ID) return SUNFLOWER_MEMBER_ID;
  // Channel sandboxes are field offices, not an office lead / agent zone.
  const rowEarly = runtime.workspaces.get(workspaceId);
  if (isChannelWorkspaceId(workspaceId, rowEarly?.kind)) {
    return undefined;
  }
  // 干员家 (incl. cron / blank seats parked there): memory follows the home's
  // bound member — never the project 经理 id.
  const row = runtime.workspaces.get(workspaceId);
  if (row?.kind === "agent-home") {
    const bound = row.boundMemberId?.trim();
    return bound || undefined;
  }
  // Project top-level seat → office lead (经理).
  return MANAGER_MEMBER_ID;
}

/**
 * Roster member for Overview paint / UI-fork inherit / opener provenance.
 *
 * Unlike {@link sessionSeatMemberId} (memory zones — anonymous tool children
 * stay unbound), this walks:
 * - identity bind
 * - delegated `memberId`
 * - anonymous tool child → dispatcher parent
 * - UI fork lineage → fork parent
 * - agent-home `boundMemberId` / 向日葵 / project 经理
 *
 * Stops inventing a blank seat that Overview then paints as 经理.
 */
export function resolvePaintSeatMemberId(
  runtime: FaceRuntime,
  sessionId: string,
): string | undefined {
  const id = sessionId.trim();
  if (!id) return undefined;
  const seen = new Set<string>();
  let cur: string | undefined = id;
  while (cur && !seen.has(cur)) {
    seen.add(cur);

    const identity = runtime.sessionIdentities.get(cur)?.memberId?.trim();
    if (identity) return identity;

    const link = runtime.subagents.getByChild(cur);
    if (link && link.mode !== "fork") {
      const linked =
        typeof link.memberId === "string" ? link.memberId.trim() : "";
      if (linked) return linked;
      cur = link.parentSessionId;
      continue;
    }

    const fork = runtime.forkLineage.getByChild(cur);
    if (fork) {
      cur = fork.parentSessionId;
      continue;
    }

    const workspaceId = runtime.workspaces.workspaceIdOf(cur);
    if (!workspaceId) return undefined;
    if (workspaceId === XIANGYANG_WORKSPACE_ID) return SUNFLOWER_MEMBER_ID;
    const row = runtime.workspaces.get(workspaceId);
    if (isChannelWorkspaceId(workspaceId, row?.kind)) return undefined;
    if (row?.kind === "agent-home") {
      return row.boundMemberId?.trim() || undefined;
    }
    return MANAGER_MEMBER_ID;
  }
  return undefined;
}

/**
 * Self roster member for tool binding / capability / Status look fingerprint.
 * - Delegated child → link `memberId` only (anonymous stays unset)
 * - Identity bind → that member
 * - Unbound agent-home → `boundMemberId`
 * - UI-fork paint walk of a 干员 on a project canvas → that 干员
 *
 * Bare project 经理 / 向阳 向日葵 return undefined so Host keeps full office
 * `team_*` mint (向日葵 is the office lead, not a listOnly seat).
 */
export function resolveOfficeSelfMemberId(
  runtime: FaceRuntime,
  sessionId: string,
): string | undefined {
  const id = sessionId.trim();
  if (!id) return undefined;
  const link = runtime.subagents.getByChild(id);
  if (link && link.mode !== "fork") {
    const linked =
      typeof link.memberId === "string" ? link.memberId.trim() : "";
    return linked || undefined;
  }
  const identity = runtime.sessionIdentities.get(id)?.memberId?.trim();
  if (identity) return identity;
  const workspaceId = runtime.workspaces.workspaceIdOf(id);
  const row = workspaceId ? runtime.workspaces.get(workspaceId) : undefined;
  if (row?.kind === "agent-home") {
    return row.boundMemberId?.trim() || undefined;
  }
  const paint = resolvePaintSeatMemberId(runtime, id)?.trim();
  if (
    paint
    && paint !== MANAGER_MEMBER_ID
    && paint !== SUNFLOWER_MEMBER_ID
  ) {
    return paint;
  }
  return undefined;
}

/**
 * Member id to copy onto a spawn / team-fork child link.
 * Identity, delegated member, agent-home bound, or walked anonymous ancestry.
 * Never invents bare project {@link MANAGER_MEMBER_ID} for an unlabeled top seat.
 */
export function resolveSpawnInheritMemberId(
  runtime: FaceRuntime,
  sessionId: string,
): string | undefined {
  const id = sessionId.trim();
  if (!id) return undefined;

  const identity = runtime.sessionIdentities.get(id)?.memberId?.trim();
  if (identity) return identity;

  const link = runtime.subagents.getByChild(id);
  if (link && link.mode !== "fork") {
    const linked =
      typeof link.memberId === "string" ? link.memberId.trim() : "";
    if (linked) return linked;
    return (
      resolvePaintSeatMemberId(runtime, link.parentSessionId)?.trim()
      || undefined
    );
  }

  const workspaceId = runtime.workspaces.workspaceIdOf(id);
  if (!workspaceId) return undefined;
  const row = runtime.workspaces.get(workspaceId);
  if (row?.kind === "agent-home") {
    return row.boundMemberId?.trim() || undefined;
  }
  return undefined;
}

/**
 * 向阳 ↔ 干员家 bridge: either side of the pair is on 向阳, the other on
 * agent-home. Other project canvases stay refused.
 */
function isXiangyangAgentHomeBridge(
  runtime: FaceRuntime,
  fromSessionId: string,
  toSessionId: string,
  fromLane: SessionCollabLane,
  toLane: SessionCollabLane,
): boolean {
  if (fromLane === toLane) return false;
  const fromXy = isXiangyangSession(runtime, fromSessionId);
  const toXy = isXiangyangSession(runtime, toSessionId);
  return (
    (fromLane === "agent-home" && toXy)
    || (toLane === "agent-home" && fromXy)
  );
}

/**
 * Refuse cross-lane messaging / dispatch: project ↔ agent-home,
 * except 向阳空间 ↔ agent-home (both directions).
 * Same-lane pairs stay allowed.
 */
export function refuseCrossAgentHomeLane(
  runtime: FaceRuntime,
  fromSessionId: string,
  toSessionId: string,
): string | undefined {
  const fromLane = sessionCollabLane(runtime, fromSessionId);
  const toLane = sessionCollabLane(runtime, toSessionId);
  if (fromLane === toLane) return undefined;
  if (
    isXiangyangAgentHomeBridge(
      runtime,
      fromSessionId,
      toSessionId,
      fromLane,
      toLane,
    )
  ) {
    return undefined;
  }
  return fromLane === "agent-home"
    ? "agent-home cannot message this project seat (only 向阳↔agent-home)"
    : "project seat cannot message agent-home (only 向阳↔agent-home)";
}

/**
 * Refuse listing / targeting a workspace that sits on the other lane from the
 * calling session — except 向阳 ↔ agent-home.
 */
export function refuseCrossAgentHomeWorkspace(
  runtime: FaceRuntime,
  fromSessionId: string,
  targetWorkspaceId: string,
): string | undefined {
  const fromLane = sessionCollabLane(runtime, fromSessionId);
  const targetIsHome = isAgentHomeWorkspace(runtime, targetWorkspaceId);
  const targetLane: SessionCollabLane = targetIsHome ? "agent-home" : "project";
  if (fromLane === targetLane) return undefined;
  const fromXy = isXiangyangSession(runtime, fromSessionId);
  const targetXy = targetWorkspaceId === XIANGYANG_WORKSPACE_ID;
  if ((fromLane === "agent-home" && targetXy) || (fromXy && targetIsHome)) {
    return undefined;
  }
  return fromLane === "agent-home"
    ? "agent-home cannot target this project workspace (only 向阳↔agent-home)"
    : "project seat cannot target agent-home (only 向阳↔agent-home)";
}
