/**
 * Revision-keyed cache for `session.status` / `/status` snapshots.
 *
 * Soft-poll from Overview hits this path every 1–3s. Finished heavy sessions
 * must not re-walk multi‑MB event logs (and every child log) on each tick —
 * only rebuild when the revision fingerprint moves.
 */

import { sessionEventCount } from "@xrkseek/core-session";
import type { FaceRuntime } from "./context.js";
import type { SessionStatusSnapshot } from "./session-status.js";
import { readSessionOpener } from "./session-opener.js";

type CacheEntry = {
  readonly revision: string;
  readonly snapshot: SessionStatusSnapshot;
};

const cache = new Map<string, CacheEntry>();

/**
 * Cheap fingerprint of everything Status can change without appending events
 * (drain, jobs, presence, team graph, projection checkpoint, live children).
 */
export function statusSnapshotRevision(
  runtime: FaceRuntime,
  sessionId: string,
): string {
  const eventCount = Number(sessionEventCount(runtime.store, sessionId));
  const latch = runtime.drain.isActive(sessionId) ? "1" : "0";
  const turnIdle = runtime.isTurnUiIdle(sessionId) ? "1" : "0";
  const jobs = (runtime.jobViewsFor(sessionId) ?? [])
    .map((job) => `${job.id}:${job.status}`)
    .join(",");
  const presence = runtime.presence.get(sessionId);
  const wsId = runtime.workspaces.workspaceIdOf(sessionId);
  const bind = wsId
    ? runtime.sessionThreads.bindOf(wsId, sessionId)
    : undefined;
  const tips = presence?.tips ?? bind?.sideline ?? "";
  const emotion = presence?.emotionId ?? bind?.emotionId ?? "";
  const team = runtime.agentTeams.view(sessionId);
  const teamFp = `${team.nodes.length}:${team.edges.length}:${team.nodes
    .map((n) => n.id)
    .join(",")}`;
  const tasks = runtime.agentTeamTasks
    .list(sessionId)
    .map((t) => `${t.id}:${t.status}:${t.revision}`)
    .join(",");
  // Whole delegated subtree — a grandchild drain must bust the parent's cache.
  let childLive = "";
  const seen = new Set<string>([sessionId]);
  const queue = [sessionId];
  while (queue.length > 0) {
    const id = queue.shift()!;
    for (const link of runtime.subagents.listDelegated(id)) {
      const child = link.childSessionId;
      if (seen.has(child)) continue;
      seen.add(child);
      queue.push(child);
      childLive += `${child}:${runtime.drain.isActive(child) ? "1" : "0"};`;
    }
  }
  // 委派方 balls sync from real source sessionIds (subagent parent · opener ·
  // collab peer · ancestor chain). Fingerprint each so presence_set / drain on
  // that individual busts this session's Status cache — no shared hardcoded skin.
  const parentLink = runtime.subagents.getByChild(sessionId);
  const opener = readSessionOpener(runtime, sessionId);
  const sourceIds = new Set<string>();
  let walkId =
    parentLink && parentLink.mode !== "fork"
      ? parentLink.parentSessionId
      : undefined;
  while (walkId) {
    sourceIds.add(walkId);
    const up = runtime.subagents.getByChild(walkId);
    walkId =
      up && up.mode !== "fork" ? up.parentSessionId : undefined;
  }
  const openerSource = opener?.sourceSessionId ?? "";
  if (openerSource) sourceIds.add(openerSource);
  for (const hop of runtime.agentTeams.neighbors(sessionId, "peer")) {
    if (hop.label === "sibling") continue;
    if (!runtime.store.has(hop.id)) continue;
    sourceIds.add(hop.id);
  }
  const homeFp = [...sourceIds]
    .map((id) => {
      const row = runtime.presence.get(id);
      return [
        id,
        runtime.drain.isActive(id) ? "1" : "0",
        runtime.isTurnUiIdle(id) ? "1" : "0",
        row?.emotionId ?? "",
        row?.tips ?? "",
        String(row?.updatedAt ?? 0),
      ].join(":");
    })
    .join(";");
  const badge = runtime.sessionAgentPresets.get(sessionId) ?? "";
  // Live roster looks (Team dress edits must bust Status / Overview cache).
  const lookMemberId =
    (parentLink && parentLink.mode !== "fork" ? parentLink.memberId : undefined)
    ?? runtime.sessionIdentities.get(sessionId)?.memberId
    ?? "";
  const parentLookMemberId =
    parentLink && parentLink.mode !== "fork"
      ? (runtime.subagents.getByChild(parentLink.parentSessionId)?.memberId ?? "")
      : "";
  const rosterLookFp = [lookMemberId, parentLookMemberId]
    .filter(Boolean)
    .map((id) => {
      const home = runtime.agentRoster.findHome(id);
      const member = home
        ? runtime.agentRoster.get(home.rosterWorkspaceId, id)
        : undefined;
      const a = member?.appearance;
      if (!a) return id;
      return [
        id,
        a.shape,
        a.color,
        a.kit ?? "",
        a.kitHat ?? "",
        a.kitGlasses ?? "",
        a.kitHeld ?? "",
        a.overlayHat ?? a.face ?? "",
        a.overlayGlasses ?? "",
        a.overlayHeld ?? "",
      ].join(":");
    })
    .join(";");
  // Shared Boss presence (ui-presence) paints Overview left seat — mood + look.
  // Outfit edits in 干员团队 must bust Status cache the same way Team dress does.
  const presenceUser = runtime.settingsNamespaces.view("ui-presence")
    .value as Record<string, unknown>;
  const bossPresenceFp = [
    typeof presenceUser.moodId === "string" ? presenceUser.moodId : "",
    typeof presenceUser.statusLine === "string" ? presenceUser.statusLine : "",
    typeof presenceUser.moodAt === "number" ? String(presenceUser.moodAt) : "0",
    typeof presenceUser.bossNickname === "string" ? presenceUser.bossNickname : "",
    // Three-tier seat titles — Overview / session.status must hot-switch.
    typeof presenceUser.titleScheme === "string" ? presenceUser.titleScheme : "",
    typeof presenceUser.titleBoss === "string" ? presenceUser.titleBoss : "",
    typeof presenceUser.titleManager === "string" ? presenceUser.titleManager : "",
    typeof presenceUser.titleAgent === "string" ? presenceUser.titleAgent : "",
    typeof presenceUser.shape === "string" ? presenceUser.shape : "",
    typeof presenceUser.color === "string" ? presenceUser.color : "",
    typeof presenceUser.kit === "string" ? presenceUser.kit : "",
    typeof presenceUser.kitHat === "string" ? presenceUser.kitHat : "",
    typeof presenceUser.kitGlasses === "string" ? presenceUser.kitGlasses : "",
    typeof presenceUser.kitHeld === "string" ? presenceUser.kitHeld : "",
    typeof presenceUser.overlayHat === "string" ? presenceUser.overlayHat : "",
    typeof presenceUser.overlayGlasses === "string" ? presenceUser.overlayGlasses : "",
    typeof presenceUser.overlayHeld === "string" ? presenceUser.overlayHeld : "",
    typeof presenceUser.stickers === "string" ? presenceUser.stickers : "",
  ].join(":");
  // Overview 委派方: opener seat + whether the human boss has spoken.
  const openerFp = opener
    ? `${opener.memberId}:${opener.sourceSessionId}`
    : "";
  const humanSpokeFp = runtime.sessionHumanSpoke.has(sessionId) ? "1" : "0";
  // eventCount covers projection cells that fold from the durable log.
  return [
    eventCount,
    latch,
    turnIdle,
    jobs,
    tips,
    emotion,
    teamFp,
    tasks,
    childLive,
    homeFp,
    badge,
    rosterLookFp,
    bossPresenceFp,
    openerFp,
    humanSpokeFp,
  ].join("|");
}

/** Return a cached snapshot when the revision still matches. */
export function readStatusSnapshotCache(
  sessionId: string,
  revision: string,
): SessionStatusSnapshot | undefined {
  const hit = cache.get(sessionId);
  if (hit === undefined || hit.revision !== revision) return undefined;
  return hit.snapshot;
}

/** Store a freshly built snapshot under its revision. */
export function writeStatusSnapshotCache(
  sessionId: string,
  revision: string,
  snapshot: SessionStatusSnapshot,
): void {
  cache.set(sessionId, { revision, snapshot });
}

/** Drop one session (store eviction / delete). */
export function clearStatusSnapshotCache(sessionId: string): void {
  cache.delete(sessionId);
}

/** Test helper — wipe the process-local map. */
export function resetStatusSnapshotCacheForTests(): void {
  cache.clear();
}
