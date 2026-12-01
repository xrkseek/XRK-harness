/**
 * Per-route (provider + model) concurrent session ceiling.
 * Parent and subagent sessions count equally; routes are independent
 * (provider A / model X ≠ provider B / model X).
 *
 * "Live" means drain-active only. Blank composers and idle history do not
 * hold the slot — otherwise New Session dies once the store has more than
 * `max` past chats (or accumulated empty tabs) on the default free model.
 * Parallel admits still cannot overshoot via `reserveModelSessionSlot`
 * pending credits across `await` gaps.
 *
 * Live occupancy is an in-memory index updated from drain status / route
 * pin / wipe — not a full `store.list()` scan on every create.
 */

import type { FaceRuntime } from "./context.js";
import {
  buildFaceModelCatalog,
  resolveSessionModelSelection,
  type FaceModelSelection,
} from "./model-catalog.js";
import {
  SHALLOW_MAX_CONCURRENT_MODEL_SESSIONS,
  canonicalAgentPresetId,
} from "./presets-catalog.js";

/** Global default when neither model row nor agent-loop override is set. */
export const DEFAULT_MAX_CONCURRENT_MODEL_SESSIONS = 5;

/** In-flight admits that have not yet appeared on `store.list()`. */
const pendingByRoute = new Map<string, number>();

/** sessionId → routeKey while drain-active (and not archived). */
const liveSessionRoute = new Map<string, string>();
/** routeKey → live session count. */
const liveByRoute = new Map<string, number>();

export function routeKey(provider: string, model: string): string {
  return `${provider.trim()}\0${model.trim()}`;
}

function loopDefaultCap(runtime: FaceRuntime): number {
  const loop = runtime.settingsNamespaces.view("agent-loop").value as Record<
    string,
    unknown
  >;
  const raw = loop.maxConcurrentModelSessions;
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 1) {
    return Math.min(64, Math.floor(raw));
  }
  return DEFAULT_MAX_CONCURRENT_MODEL_SESSIONS;
}

/** Catalog row override for one provider/model, else undefined. */
export function catalogModelSessionCap(
  runtime: FaceRuntime,
  provider: string,
  model: string,
): number | undefined {
  const { groups } = buildFaceModelCatalog(runtime);
  const group = groups.find((g) => g.id === provider);
  const row = group?.models.find((m) => m.id === model) as
    | { readonly maxConcurrentSessions?: number }
    | undefined;
  const raw = row?.maxConcurrentSessions;
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 1) {
    return Math.min(64, Math.floor(raw));
  }
  return undefined;
}

/**
 * Effective ceiling for this provider/model route.
 * Optional `agentPreset`: shallow badge hard-caps at
 * {@link SHALLOW_MAX_CONCURRENT_MODEL_SESSIONS} (min with catalog/loop).
 */
export function resolveModelSessionCap(
  runtime: FaceRuntime,
  provider: string,
  model: string,
  agentPreset?: string,
): number {
  const base =
    catalogModelSessionCap(runtime, provider, model) ?? loopDefaultCap(runtime);
  if (
    agentPreset &&
    canonicalAgentPresetId(agentPreset) === "shallow"
  ) {
    return Math.min(base, SHALLOW_MAX_CONCURRENT_MODEL_SESSIONS);
  }
  return base;
}

function incLiveRoute(key: string): void {
  liveByRoute.set(key, (liveByRoute.get(key) ?? 0) + 1);
}

function decLiveRoute(key: string): void {
  const n = liveByRoute.get(key) ?? 0;
  if (n <= 1) liveByRoute.delete(key);
  else liveByRoute.set(key, n - 1);
}

function clearLiveSession(sessionId: string): void {
  const prev = liveSessionRoute.get(sessionId);
  if (prev === undefined) return;
  liveSessionRoute.delete(sessionId);
  decLiveRoute(prev);
}

/**
 * Drain went running / idle — keep the O(1) occupancy index in sync.
 * Call from {@link FaceRuntime.onSessionDrainStatus}.
 */
export function noteModelSessionLive(
  runtime: FaceRuntime,
  sessionId: string,
  running: boolean,
): void {
  const id = sessionId.trim();
  if (!id) return;
  if (!running) {
    clearLiveSession(id);
    return;
  }
  if (!runtime.store.has(id) || runtime.workspaces.isArchived(id)) {
    clearLiveSession(id);
    return;
  }
  const sel = resolveSessionModelSelection(runtime, id);
  const key = routeKey(sel.provider, sel.model);
  if (!key.trim() || key === "\0") {
    clearLiveSession(id);
    return;
  }
  const prev = liveSessionRoute.get(id);
  if (prev === key) return;
  if (prev !== undefined) decLiveRoute(prev);
  liveSessionRoute.set(id, key);
  incLiveRoute(key);
}

/**
 * Session model pin changed while (possibly) live — re-bucket under the new
 * route without waiting for the next drain edge.
 */
export function refreshModelSessionLiveRoute(
  runtime: FaceRuntime,
  sessionId: string,
): void {
  const id = sessionId.trim();
  if (!id) return;
  // Re-bucket when already indexed, or when drain is active but the index
  // was dropped (e.g. race) — do not no-op a live switch onto a new route.
  if (!liveSessionRoute.has(id) && !runtime.drain.isActive(id)) return;
  noteModelSessionLive(runtime, id, true);
}

/** Wipe / invalidate — drop the session from the live index. */
export function forgetModelSessionLive(sessionId: string): void {
  clearLiveSession(sessionId.trim());
}

function pendingOnRoute(provider: string, model: string): number {
  return pendingByRoute.get(routeKey(provider, model)) ?? 0;
}

/** Live sessions whose effective route is this provider/model. */
export function countSessionsUsingModel(
  runtime: FaceRuntime,
  provider: string,
  model: string,
): number {
  const p = provider.trim();
  const m = model.trim();
  if (!p || !m) return 0;
  void runtime; // index is process-local; runtime kept for call-site uniformity
  return liveByRoute.get(routeKey(p, m)) ?? 0;
}

export interface ModelSessionQuota {
  readonly provider: string;
  readonly model: string;
  readonly using: number;
  readonly max: number;
  readonly slotsFree: number;
}

export function resolveModelSessionQuota(
  runtime: FaceRuntime,
  selection: FaceModelSelection,
  agentPreset?: string,
): ModelSessionQuota {
  const provider = selection.provider.trim();
  const model = selection.model.trim();
  const max = resolveModelSessionCap(runtime, provider, model, agentPreset);
  const using =
    countSessionsUsingModel(runtime, provider, model) +
    pendingOnRoute(provider, model);
  return {
    provider,
    model,
    using,
    max,
    slotsFree: Math.max(0, max - using),
  };
}

function occupancy(
  runtime: FaceRuntime,
  provider: string,
  model: string,
  excludeSessionId?: string,
): number {
  const key = routeKey(provider, model);
  let using = liveByRoute.get(key) ?? 0;
  if (excludeSessionId) {
    const held = liveSessionRoute.get(excludeSessionId.trim());
    if (held === key) using = Math.max(0, using - 1);
  }
  return using + pendingOnRoute(provider, model);
}

function capMessage(
  provider: string,
  model: string,
  using: number,
  max: number,
): string {
  return (
    `model session cap: ${provider}/${model} already has ${using}/${max} live sessions ` +
    `(running; default ${DEFAULT_MAX_CONCURRENT_MODEL_SESSIONS}; set maxConcurrentSessions on the model or agent-loop.maxConcurrentModelSessions)`
  );
}

/**
 * Error text when opening one more session on this route would exceed the cap.
 * `excludeSessionId` ignores a session that already holds a slot (reuse / switch).
 */
export function modelSessionCapProblem(
  runtime: FaceRuntime,
  selection: FaceModelSelection,
  options?: {
    readonly excludeSessionId?: string;
    readonly agentPreset?: string;
  },
): string | undefined {
  const provider = selection.provider.trim();
  const model = selection.model.trim();
  if (!provider || !model) return undefined;
  const max = resolveModelSessionCap(
    runtime,
    provider,
    model,
    options?.agentPreset,
  );
  const using = occupancy(runtime, provider, model, options?.excludeSessionId);
  if (using >= max) return capMessage(provider, model, using, max);
  return undefined;
}

export type ModelSessionCapDetails = {
  readonly provider: string;
  readonly model: string;
  readonly using: number;
  readonly max: number;
};

export type ModelSessionSlot =
  | { readonly ok: true; readonly release: () => void }
  | {
      readonly ok: false;
      readonly problem: string;
      readonly details: ModelSessionCapDetails;
    };

/**
 * Atomically check + hold one pending credit for this route until `release`.
 * Call `release` after the session is live (or on any failure before that).
 */
export function reserveModelSessionSlot(
  runtime: FaceRuntime,
  selection: FaceModelSelection,
  options?: {
    readonly excludeSessionId?: string;
    readonly agentPreset?: string;
  },
): ModelSessionSlot {
  const provider = selection.provider.trim();
  const model = selection.model.trim();
  if (!provider || !model) {
    return { ok: true, release: () => undefined };
  }
  const max = resolveModelSessionCap(
    runtime,
    provider,
    model,
    options?.agentPreset,
  );
  const using = occupancy(runtime, provider, model, options?.excludeSessionId);
  if (using >= max) {
    return {
      ok: false,
      problem: capMessage(provider, model, using, max),
      details: { provider, model, using, max },
    };
  }
  const key = routeKey(provider, model);
  pendingByRoute.set(key, (pendingByRoute.get(key) ?? 0) + 1);
  let held = true;
  return {
    ok: true,
    release: () => {
      if (!held) return;
      held = false;
      const n = pendingByRoute.get(key) ?? 0;
      if (n <= 1) pendingByRoute.delete(key);
      else pendingByRoute.set(key, n - 1);
    },
  };
}

/** Test helper — drop in-flight credits and live index between cases. */
export function resetModelSessionCapPendingForTests(): void {
  pendingByRoute.clear();
  liveSessionRoute.clear();
  liveByRoute.clear();
}
