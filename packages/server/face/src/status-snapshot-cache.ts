/**
 * Revision-keyed cache for `session.status` / `/status` snapshots.
 *
 * Soft-poll from Overview hits this path every 1–3s. Finished heavy sessions
 * must not re-walk multi‑MB event logs (and every child log) on each tick —
 * only rebuild when the revision fingerprint moves.
 */

import { sessionEventCount } from "@xrkseek/core-session";
import type { FaceRuntime } from "./context.js";
import {
  resolveOfficeSelfMemberId,
  resolvePaintSeatMemberId,
} from "./agent-home-boundary.js";
import { costMeterLedgerRevision } from "./cost-meter-store.js";
import type { SessionStatusSnapshot } from "./session-status.js";
import { readSessionOpener } from "./session-opener.js";

/**
 * Route pin / cached selection fingerprint (rate-limit + `/model` switch busts
 * Status). Memory-only on purpose: this runs on every soft-poll tick (1–3s);
 * calling the full resolver here reads the session log for unpinned sessions
 * and defeats the snapshot cache. A fresh `request/header` already moves the
 * event count in {@link statusSnapshotRevision}.
 */
function selectionFingerprint(runtime: FaceRuntime, sessionId: string): string {
  const sel =
    runtime.sessionModels.get(sessionId) ??
    runtime.sessionRouteFromLog.get(sessionId);
  if (sel === undefined) return "";
  return `${sel.provider}/${sel.model}${sel.reasoningEffort ? `#${sel.reasoningEffort}` : ""}`;
}

type CacheEntry = {
  readonly revision: string;
  readonly snapshot: SessionStatusSnapshot;
};

/** Soft-poll keeps Status hot; bound the process map (LRU by insertion touch). */
const MAX_STATUS_SNAPSHOTS = 64;
const cache = new Map<string, CacheEntry>();

/** Cheap stable digest — never embed raw sticker/channelLead JSON in the fingerprint. */
function payloadDigest(raw: string): string {
  // FNV-1a 32-bit over UTF-16 code units (Node strings). Length catches
  // same-hash collisions across tiny payloads without copying the body.
  let h = 0x811c9dc5;
  for (let i = 0; i < raw.length; i += 1) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${raw.length.toString(36)}:${(h >>> 0).toString(36)}`;
}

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
  const teamFp = [
    team.nodes.length,
    team.nodes.map((n) => n.id).join(","),
    team.edges
      .map((edge) => `${edge.kind}:${edge.from}>${edge.to}:${edge.label ?? ""}`)
      .join(","),
  ].join("|");
  const tasks = runtime.agentTeamTasks
    .list(sessionId)
    .map((t) => `${t.id}:${t.status}:${t.revision}`)
    .join(",");
  // Whole delegated subtree — a grandchild drain must bust the parent's cache.
  // Index walk (not queue.shift) keeps fingerprint O(n) on deep trees.
  let childLive = "";
  const seen = new Set<string>([sessionId]);
  const queue = [sessionId];
  for (let qi = 0; qi < queue.length; qi += 1) {
    const id = queue[qi]!;
    for (const link of runtime.subagents.listDelegated(id)) {
      const child = link.childSessionId;
      if (seen.has(child)) continue;
      seen.add(child);
      queue.push(child);
      // Child events / external runtime busy / link label-mode / route pin all
      // feed Status rows (`outcome`, `activity`, `label`, `model`) but none of
      // them touch the parent log. Fingerprint the whole row, not just drain.
      childLive += [
        child,
        runtime.drain.isActive(child) ? "1" : "0",
        runtime.isTurnUiIdle(child) ? "1" : "0",
        runtime.externalAgents.isBusy(child) ? "1" : "0",
        runtime.externalAgents.kind(child) ?? "",
        runtime.externalAgents.resumeState(child) ?? "",
        String(Number(sessionEventCount(runtime.store, child))),
        link.mode,
        link.label,
        selectionFingerprint(runtime, child),
      ].join(":") + ";";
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
      // eventCount: parentDelivery / parents[].delivery fold from the durable log.
      return [
        id,
        Number(sessionEventCount(runtime.store, id)),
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
  // Include paint-walk seats (cron / UI fork without sessionIdentities).
  const lookMemberId =
    (parentLink && parentLink.mode !== "fork"
      ? (typeof parentLink.memberId === "string"
        ? parentLink.memberId.trim()
        : "")
      : "")
    || resolveOfficeSelfMemberId(runtime, sessionId)
    || resolvePaintSeatMemberId(runtime, sessionId)
    || "";
  const parentLookMemberId =
    parentLink && parentLink.mode !== "fork"
      ? (resolvePaintSeatMemberId(runtime, parentLink.parentSessionId) ?? "")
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
        a.bodyColor ?? "",
        a.eyeColor ?? "",
        typeof a.size === "number" ? String(a.size) : "",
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
  // channelLeads / titleOutsource paint 外包负责人 ball + captions — must hot-switch too.
  const presenceUser = runtime.settingsNamespaces.view("ui-presence")
    .value as Record<string, unknown>;
  const localeUser = runtime.settingsNamespaces.view("locale")
    .value as Record<string, unknown>;
  const localeFp =
    typeof localeUser.preference === "string" ? localeUser.preference : "";
  const bossPresenceFp = [
    typeof presenceUser.moodId === "string" ? presenceUser.moodId : "",
    typeof presenceUser.statusLine === "string" ? presenceUser.statusLine : "",
    typeof presenceUser.moodAt === "number" ? String(presenceUser.moodAt) : "0",
    typeof presenceUser.bossNickname === "string" ? presenceUser.bossNickname : "",
    // Four-tier seat titles — Overview / session.status must hot-switch.
    typeof presenceUser.titleScheme === "string" ? presenceUser.titleScheme : "",
    typeof presenceUser.titleBoss === "string" ? presenceUser.titleBoss : "",
    typeof presenceUser.titleManager === "string" ? presenceUser.titleManager : "",
    typeof presenceUser.titleAgent === "string" ? presenceUser.titleAgent : "",
    typeof presenceUser.titleOutsource === "string" ? presenceUser.titleOutsource : "",
    typeof presenceUser.channelLeads === "string"
      ? payloadDigest(presenceUser.channelLeads)
      : "",
    typeof presenceUser.shape === "string" ? presenceUser.shape : "",
    typeof presenceUser.color === "string" ? presenceUser.color : "",
    typeof presenceUser.bodyColor === "string" ? presenceUser.bodyColor : "",
    typeof presenceUser.eyeColor === "string" ? presenceUser.eyeColor : "",
    typeof presenceUser.size === "number" ? String(presenceUser.size) : "",
    typeof presenceUser.kit === "string" ? presenceUser.kit : "",
    typeof presenceUser.kitHat === "string" ? presenceUser.kitHat : "",
    typeof presenceUser.kitGlasses === "string" ? presenceUser.kitGlasses : "",
    typeof presenceUser.kitHeld === "string" ? presenceUser.kitHeld : "",
    typeof presenceUser.overlayHat === "string" ? presenceUser.overlayHat : "",
    typeof presenceUser.overlayGlasses === "string" ? presenceUser.overlayGlasses : "",
    typeof presenceUser.overlayHeld === "string" ? presenceUser.overlayHeld : "",
    typeof presenceUser.stickers === "string"
      ? payloadDigest(presenceUser.stickers)
      : "",
  ].join(":");
  // Overview 委派方: opener seat + whether the human boss has spoken.
  const openerFp = opener
    ? `${opener.memberId}:${opener.sourceSessionId}`
    : "";
  const humanSpokeFp = runtime.sessionHumanSpoke.has(sessionId) ? "1" : "0";
  // Billing strip on Status — mtime only (ledger mem-cache keeps soft-poll cheap).
  const billingFp = costMeterLedgerRevision();
  // Route pin (`/model` / switch) changes Status model/context/quota rows without
  // touching the log or drain latch — fingerprint the effective selection.
  const modelFp = selectionFingerprint(runtime, sessionId);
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
    localeFp,
    bossPresenceFp,
    openerFp,
    humanSpokeFp,
    modelFp,
    billingFp,
  ].join("|");
}

/** Return a cached snapshot when the revision still matches. */
export function readStatusSnapshotCache(
  sessionId: string,
  revision: string,
): SessionStatusSnapshot | undefined {
  const hit = cache.get(sessionId);
  if (hit === undefined || hit.revision !== revision) return undefined;
  // LRU touch — Map preserves insertion order.
  cache.delete(sessionId);
  cache.set(sessionId, hit);
  return hit.snapshot;
}

/** Store a freshly built snapshot under its revision. */
export function writeStatusSnapshotCache(
  sessionId: string,
  revision: string,
  snapshot: SessionStatusSnapshot,
): void {
  cache.delete(sessionId);
  cache.set(sessionId, { revision, snapshot });
  while (cache.size > MAX_STATUS_SNAPSHOTS) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined || oldest === sessionId) break;
    cache.delete(oldest);
  }
}

/** Drop one session (store eviction / delete). */
export function clearStatusSnapshotCache(sessionId: string): void {
  cache.delete(sessionId);
}

/** Test helper — wipe the process-local map. */
export function resetStatusSnapshotCacheForTests(): void {
  cache.clear();
}
