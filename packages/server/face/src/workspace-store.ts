/**
 * Durable workspace registry under `{harnessHome}/workspaces.json`.
 */
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FaceRuntime } from "./context.js";
import type { FaceWorkspaceRegistry } from "./workspace-registry.js";
import { resolveHarnessHome } from "./settings-document.js";

export interface WorkspacePersistEntry {
  readonly path: string;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly kind?: "project" | "agent-home" | "channel";
  readonly boundMemberId?: string;
}

export interface WorkspacePersistDoc {
  readonly order: readonly string[];
  readonly entries: Readonly<Record<string, WorkspacePersistEntry>>;
  readonly seq: number;
  /** Durable session → workspace binding (survives Host restart). */
  readonly membership?: Readonly<Record<string, string>>;
  /** Sidebar session order per workspace. */
  readonly sessionOrder?: Readonly<Record<string, readonly string[]>>;
  /** Registry-global archive set (hidden from grouping surfaces). */
  readonly archivedSessionIds?: readonly string[];
  /** Registry-global pin order (newest first; mutually exclusive with archive). */
  readonly pinnedSessionIds?: readonly string[];
  /** Registry-global workspace pin order (newest first; leads display order). */
  readonly pinnedWorkspaceIds?: readonly string[];
}

export function workspacesJsonPath(runtime: FaceRuntime): string {
  return path.join(resolveHarnessHome(runtime), "workspaces.json");
}

/**
 * Durable workspaces.json only when Face has an explicit harness home
 * (`productDir`, as Host sets) — never invent writes into ambient `~/.xrk`
 * from Face unit tests that omit isolation.
 */
function durableWorkspaceHome(runtime: FaceRuntime): boolean {
  return Boolean(runtime.productDir?.trim());
}

export function loadWorkspaceDoc(runtime: FaceRuntime): WorkspacePersistDoc | null {
  if (!durableWorkspaceHome(runtime)) return null;
  try {
    const raw = readFileSync(workspacesJsonPath(runtime), "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const doc = parsed as Record<string, unknown>;
    const order = Array.isArray(doc.order)
      ? doc.order.filter((id): id is string => typeof id === "string")
      : [];
    const entriesRaw = doc.entries;
    const entries: Record<string, WorkspacePersistEntry> = {};
    if (entriesRaw && typeof entriesRaw === "object" && !Array.isArray(entriesRaw)) {
      for (const [id, row] of Object.entries(entriesRaw)) {
        if (!row || typeof row !== "object" || Array.isArray(row)) continue;
        const pathVal = String((row as { path?: unknown }).path ?? "").trim();
        if (!pathVal) continue;
        const kindRaw = String((row as { kind?: unknown }).kind ?? "").trim();
        const kind =
          kindRaw === "agent-home"
            ? ("agent-home" as const)
            : kindRaw === "channel" ||
                id === "ws_im" ||
                id === "ws_a2a" ||
                id === "ws_acp" ||
                id === "ws_opencode_compat"
              ? ("channel" as const)
              : ("project" as const);
        const boundMemberId = String(
          (row as { boundMemberId?: unknown }).boundMemberId ?? "",
        ).trim();
        entries[id] = {
          path: pathVal,
          title: String((row as { title?: unknown }).title ?? path.basename(pathVal)),
          createdAt: String((row as { createdAt?: unknown }).createdAt ?? new Date().toISOString()),
          updatedAt: String((row as { updatedAt?: unknown }).updatedAt ?? new Date().toISOString()),
          kind,
          ...(kind === "agent-home" && boundMemberId
            ? { boundMemberId }
            : {}),
        };
      }
    }
    const seq =
      typeof doc.seq === "number" && Number.isFinite(doc.seq)
        ? Math.max(0, Math.floor(doc.seq))
        : 0;
    const membership: Record<string, string> = {};
    if (doc.membership && typeof doc.membership === "object" && !Array.isArray(doc.membership)) {
      for (const [sid, wsId] of Object.entries(doc.membership)) {
        if (typeof wsId === "string" && wsId.trim()) membership[sid] = wsId.trim();
      }
    }
    const sessionOrder: Record<string, string[]> = {};
    if (doc.sessionOrder && typeof doc.sessionOrder === "object" && !Array.isArray(doc.sessionOrder)) {
      for (const [wsId, ids] of Object.entries(doc.sessionOrder)) {
        if (!Array.isArray(ids)) continue;
        sessionOrder[wsId] = ids.filter((id): id is string => typeof id === "string");
      }
    }
    const archivedSessionIds = Array.isArray(doc.archivedSessionIds)
      ? doc.archivedSessionIds.filter((id): id is string => typeof id === "string" && id.length > 0)
      : [];
    const pinnedSessionIds = Array.isArray(doc.pinnedSessionIds)
      ? doc.pinnedSessionIds.filter((id): id is string => typeof id === "string" && id.length > 0)
      : [];
    const pinnedWorkspaceIds = Array.isArray(doc.pinnedWorkspaceIds)
      ? doc.pinnedWorkspaceIds.filter((id): id is string => typeof id === "string" && id.length > 0)
      : [];
    return {
      order,
      entries,
      seq,
      ...(Object.keys(membership).length ? { membership } : {}),
      ...(Object.keys(sessionOrder).length ? { sessionOrder } : {}),
      ...(archivedSessionIds.length ? { archivedSessionIds } : {}),
      ...(pinnedSessionIds.length ? { pinnedSessionIds } : {}),
      ...(pinnedWorkspaceIds.length ? { pinnedWorkspaceIds } : {}),
    };
  } catch {
    return null;
  }
}

const PERSIST_DEBOUNCE_MS = 120;

type PersistTarget = {
  readonly runtime: FaceRuntime;
  readonly registry: FaceWorkspaceRegistry;
};

let persistTimer: ReturnType<typeof setTimeout> | undefined;
let persistTarget: PersistTarget | undefined;
let persistWaiters: Array<{
  resolve: () => void;
  reject: (err: unknown) => void;
}> = [];
let persistChain: Promise<void> = Promise.resolve();

async function writeWorkspaceDocNow(
  runtime: FaceRuntime,
  registry: FaceWorkspaceRegistry,
): Promise<void> {
  if (!durableWorkspaceHome(runtime)) return;
  const file = workspacesJsonPath(runtime);
  try {
    await mkdir(path.dirname(file), { recursive: true });
    const doc = registry.exportState();
    await writeFile(file, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
  } catch (err) {
    // Temp Host homes vanish under vitest teardown while a debounced boot
    // persist may still be armed — fail soft instead of unhandled rejection.
    const code =
      err && typeof err === "object" && "code" in err
        ? String((err as { code?: unknown }).code)
        : "";
    if (code === "ENOENT" || code === "EPERM") return;
    throw err;
  }
}

function armPersistTimer(): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = undefined;
    void flushPersistWorkspaceDoc();
  }, PERSIST_DEBOUNCE_MS);
  persistTimer.unref?.();
}

/**
 * Flush any pending debounced workspaces.json write immediately.
 * Wipe / archive / rename paths await this so durability lands before return.
 */
export async function flushPersistWorkspaceDoc(): Promise<void> {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = undefined;
  }
  const target = persistTarget;
  const waiters = persistWaiters;
  persistTarget = undefined;
  persistWaiters = [];
  if (!target) {
    for (const w of waiters) w.resolve();
    return;
  }
  const run = persistChain.then(() =>
    writeWorkspaceDocNow(target.runtime, target.registry),
  );
  persistChain = run.then(
    () => undefined,
    () => undefined,
  );
  try {
    await run;
    for (const w of waiters) w.resolve();
  } catch (err) {
    for (const w of waiters) w.reject(err);
    throw err;
  }
}

/**
 * Persist workspace registry to disk (debounced). Callers that need the write
 * before returning should `await flushPersistWorkspaceDoc()` afterward, or
 * pass `{ flush: true }`. Hot create paths should fire-and-forget without await.
 */
export async function persistWorkspaceDoc(
  runtime: FaceRuntime,
  registry: FaceWorkspaceRegistry,
  options?: { readonly flush?: boolean },
): Promise<void> {
  if (!durableWorkspaceHome(runtime)) return;
  if (options?.flush) {
    persistTarget = { runtime, registry };
    return flushPersistWorkspaceDoc();
  }
  persistTarget = { runtime, registry };
  const wait = new Promise<void>((resolve, reject) => {
    persistWaiters.push({ resolve, reject });
  });
  armPersistTimer();
  return wait;
}

export function hydrateWorkspaceRegistry(
  runtime: FaceRuntime,
  registry: FaceWorkspaceRegistry,
): void {
  if (!durableWorkspaceHome(runtime)) return;
  const doc = loadWorkspaceDoc(runtime);
  if (doc) registry.importState(doc, runtime.workspaceRoot);
  // Rebuild in-memory sessionCwds from durable membership so list/agent
  // do not fall back to serve workspaceRoot (often the wrong project).
  for (const [sessionId, workspaceId] of registry.listMembership()) {
    const row = registry.get(workspaceId);
    if (row) runtime.sessionCwds.set(sessionId, path.resolve(row.path));
  }
}
