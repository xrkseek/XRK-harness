/**
 * Codex-style cold list column: persist list-tier projection checkpoints so
 * `session.list` never folds a cold session log. Wired list keys
 * (`title` · `sessionListMetadata`) stay in {@link FaceListProjectionCache.cachedSnapshot}.
 *
 * History-tier rows (R9) stay **in-memory only** for the process lifetime.
 * Persisting them in this file ballooned day-use homes to tens of MB (parse +
 * stringify on the Host loop); cold `session.history` falls back to a fold.
 *
 * Rows carry a lifecycle identity so a deleted/recreated/truncated session
 * never reuses another life’s title after restart (DSH projection-cache
 * header check). After a list-identity format bump, {@link cachedPredecessorTitle}
 * still serves a zero-I/O title hint from the older row (DSH
 * `cachedPredecessorTitle`); hydration / {@link peekCheckpoint} keep requiring
 * an exact identity match so predecessor folds never seed live cells.
 */
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SessionListHints } from "@xrkseek/core-session";
import type {
  FaceProjectionRegistry,
  ProjectionCheckpoint,
  ProjectionSnapshot,
} from "./registry.js";
import {
  SESSION_HISTORY_CACHE_KEYS,
  SESSION_LIST_PROJECTION_KEYS,
} from "./snapshot-keys.js";

/**
 * Bump when identity fields / semantics change. Distinct from the on-disk
 * cache file `version` (currently 2).
 */
export const LIST_PROJECTION_IDENTITY_VERSION = 1;

/** On-disk / in-memory identity for one cold list row. */
export interface ListProjectionIdentity {
  readonly formatVersion: number;
  readonly eventCount: number;
  readonly lastEventTs: number | null;
}

export interface FaceListProjectionCache {
  /**
   * Capture list-tier (+ optional history-tier) rows from a live registry
   * checkpoint before eviction. History keys are ignored by cold list wire.
   */
  remember(
    sessionId: string,
    checkpoint: ProjectionCheckpoint,
    identity: ListProjectionIdentity,
  ): void;
  /** Wire block for a cold row, or undefined on miss / version / identity mismatch. */
  cachedSnapshot(
    sessionId: string,
    registry: FaceProjectionRegistry,
    expectedIdentity: ListProjectionIdentity,
  ): ProjectionSnapshot | undefined;
  /**
   * Title-only listing hint from a predecessor format generation (same
   * eventCount / lastEventTs, older `formatVersion`). Zero I/O; never seeds a
   * fold. `undefined` when the row is current, newer, unrelated, or title
   * incompatible with the live unit.
   */
  cachedPredecessorTitle(
    sessionId: string,
    registry: FaceProjectionRegistry,
    expectedIdentity: ListProjectionIdentity,
  ): ProjectionSnapshot | undefined;
  /**
   * Raw list-tier checkpoint for seeding live cells on open (identity must match).
   * Does not discard on miss — caller falls back to a full fold.
   */
  peekCheckpoint(
    sessionId: string,
    expectedIdentity: ListProjectionIdentity,
  ): ProjectionCheckpoint | undefined;
  /**
   * Raw history-tier checkpoint (R9). Identity must match; miss → caller folds.
   */
  peekHistoryCheckpoint(
    sessionId: string,
    expectedIdentity: ListProjectionIdentity,
  ): ProjectionCheckpoint | undefined;
  /** Drop one session (optional; eviction keeps the row). */
  forget(sessionId: string): void;
  /** Persist to disk when a path is configured. */
  flush(): void;
  /**
   * Resolves when the on-disk cold column (if any) has been merged into memory.
   * Create never awaits this — Host listen / IPC ready must not wait on a
   * multi‑MB `JSON.parse` of `projection-list-cache.json`.
   */
  whenHydrated(): Promise<void>;
  /** True after hydrate finished (or when no disk path was configured). */
  isHydrated(): boolean;
}

/** Cap on-disk list rows (newest `lastEventTs` wins). Prevents unbounded growth. */
export const LIST_CACHE_MAX_DISK_SESSIONS = 400;

interface CacheFileV2 {
  readonly version: 2;
  readonly sessions: Record<
    string,
    {
      readonly asOfSeq: number;
      readonly identity: ListProjectionIdentity;
      readonly checkpoint: ProjectionCheckpoint;
      /**
       * Legacy on-disk field — read is ignored; new flushes never write it.
       * Kept optional so old fat files still parse.
       */
      readonly historyCheckpoint?: ProjectionCheckpoint;
    }
  >;
}

type CacheRow = {
  asOfSeq: number;
  identity: ListProjectionIdentity;
  checkpoint: ProjectionCheckpoint;
  historyCheckpoint?: ProjectionCheckpoint;
};

function pickListCheckpoint(
  checkpoint: ProjectionCheckpoint,
): ProjectionCheckpoint {
  const out: ProjectionCheckpoint = {};
  for (const key of SESSION_LIST_PROJECTION_KEYS) {
    const row = checkpoint[key];
    if (row !== undefined) out[key] = row;
  }
  return out;
}

function pickHistoryCheckpoint(
  checkpoint: ProjectionCheckpoint,
): ProjectionCheckpoint {
  const out: ProjectionCheckpoint = {};
  for (const key of SESSION_HISTORY_CACHE_KEYS) {
    const row = checkpoint[key];
    if (row !== undefined) out[key] = row;
  }
  return out;
}

function identityEquals(
  a: ListProjectionIdentity,
  b: ListProjectionIdentity,
): boolean {
  return (
    a.formatVersion === b.formatVersion
    && a.eventCount === b.eventCount
    && a.lastEventTs === b.lastEventTs
  );
}

/** Format-independent fields that distinguish one Session lifecycle. */
function lifecycleIdentityMatches(
  stored: ListProjectionIdentity,
  expected: ListProjectionIdentity,
): boolean {
  return (
    stored.eventCount === expected.eventCount
    && stored.lastEventTs === expected.lastEventTs
  );
}

/**
 * Older list-identity format for the same lifecycle — title may still be a
 * genuine (possibly stale) fact; other keys stay rejected.
 */
function predecessorIdentityMatches(
  stored: ListProjectionIdentity,
  expected: ListProjectionIdentity,
): boolean {
  return (
    stored.formatVersion < expected.formatVersion
    && lifecycleIdentityMatches(stored, expected)
  );
}

/** Build identity from store list hints (no hydrate). */
export function listProjectionIdentityFromHints(
  hints: SessionListHints,
): ListProjectionIdentity {
  return {
    formatVersion: LIST_PROJECTION_IDENTITY_VERSION,
    eventCount: hints.eventCount,
    lastEventTs: hints.lastEventTs,
  };
}

function parseCacheFileSessions(
  raw: unknown,
): CacheFileV2["sessions"] | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const file = raw as { version?: number; sessions?: CacheFileV2["sessions"] };
  // v1 rows had no identity — drop them rather than risk a wrong title.
  if (file.version !== 2 || !file.sessions || typeof file.sessions !== "object") {
    return undefined;
  }
  return file.sessions;
}

function rowFromDisk(
  row: CacheFileV2["sessions"][string],
): CacheRow | undefined {
  if (!row?.checkpoint || typeof row.asOfSeq !== "number") return undefined;
  if (!row.identity || typeof row.identity.eventCount !== "number") {
    return undefined;
  }
  // Drop legacy on-disk historyCheckpoint — list file must stay list-tier only.
  return {
    asOfSeq: row.asOfSeq,
    identity: {
      formatVersion: row.identity.formatVersion,
      eventCount: row.identity.eventCount,
      lastEventTs: row.identity.lastEventTs,
    },
    checkpoint: row.checkpoint,
  };
}

function diskRowHadHistory(
  row: CacheFileV2["sessions"][string] | undefined,
): boolean {
  return Boolean(row?.historyCheckpoint && typeof row.historyCheckpoint === "object");
}

/** Drop crashed `projection-list-cache.json.<pid>.tmp` leftovers next to the cache. */
function scrubStaleCacheTemps(filePath: string): void {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  try {
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(`${base}.`) || !name.endsWith(".tmp")) continue;
      try {
        unlinkSync(path.join(dir, name));
      } catch {
        /* locked / already gone */
      }
    }
  } catch {
    /* missing dir */
  }
}

async function scrubStaleCacheTempsAsync(filePath: string): Promise<void> {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  try {
    for (const name of await readdir(dir)) {
      if (!name.startsWith(`${base}.`) || !name.endsWith(".tmp")) continue;
      try {
        await unlink(path.join(dir, name));
      } catch {
        /* locked / already gone */
      }
    }
  } catch {
    /* missing dir */
  }
}

/**
 * @param filePath - optional JSON path (`{sessionsDir}/projection-list-cache.json`).
 *
 * Disk hydrate is **deferred** (setImmediate + async read). A day-use home can
 * hold a multi‑tens‑of‑MB cache; sync `readFileSync`+`JSON.parse` previously
 * blocked Desktop Host IPC `ready` / loopback listen on the critical path.
 */
export function createFaceListProjectionCache(
  filePath?: string,
): FaceListProjectionCache {
  const sessions = new Map<string, CacheRow>();
  let dirty = false;
  let hydrated = filePath === undefined;
  /**
   * Disk gate: a failed parse of an existing multi-MB cache must **not** flush
   * an empty/partial in-memory map back over the file (day-use wipe).
   * - pending: hydrate not finished
   * - absent: no file / empty file → safe to write
   * - loaded: disk rows merged (or intentionally empty after clean miss)
   * - corrupt: existing bytes failed parse → refuse overwrite
   */
  type DiskGate = "pending" | "absent" | "loaded" | "corrupt";
  let diskGate: DiskGate = filePath ? "pending" : "absent";

  /**
   * Merge disk rows; in-memory `remember` during hydrate always wins.
   * @returns true when the on-disk file should be rewritten slim (legacy
   * historyCheckpoint present, or over the disk session cap).
   */
  const mergeDiskSessions = (disk: CacheFileV2["sessions"]): boolean => {
    let needsRewrite = Object.keys(disk).length > LIST_CACHE_MAX_DISK_SESSIONS;
    for (const [id, row] of Object.entries(disk)) {
      if (diskRowHadHistory(row)) needsRewrite = true;
      if (sessions.has(id)) continue;
      const entry = rowFromDisk(row);
      if (entry) sessions.set(id, entry);
    }
    return needsRewrite;
  };

  const applyDiskText = (text: string): DiskGate => {
    const trimmed = text.trim();
    if (trimmed === "") return "absent";
    try {
      const disk = parseCacheFileSessions(JSON.parse(trimmed) as unknown);
      if (disk) {
        const needsRewrite = mergeDiskSessions(disk);
        if (needsRewrite) dirty = true;
      }
      return "loaded";
    } catch {
      return "corrupt";
    }
  };

  /** Sync path for rare flush-before-hydrate (shutdown / tests). */
  const hydrateFromDiskSync = (): void => {
    if (!filePath || hydrated) return;
    scrubStaleCacheTemps(filePath);
    try {
      diskGate = applyDiskText(readFileSync(filePath, "utf8"));
    } catch {
      diskGate = "absent";
    }
    hydrated = true;
  };

  let resolveHydrate!: () => void;
  const hydratePromise: Promise<void> = filePath
    ? new Promise<void>((resolve) => {
        resolveHydrate = resolve;
      })
    : Promise.resolve();

  const buildPayload = (): CacheFileV2 => {
    // Newest activity first; drop oldest beyond the disk cap. History-tier is
    // never written (in-memory only) so day-use files stay tens of KB, not MB.
    const ranked = [...sessions.entries()].sort((a, b) => {
      const ta = a[1].identity.lastEventTs ?? 0;
      const tb = b[1].identity.lastEventTs ?? 0;
      return tb - ta;
    });
    const kept = ranked.slice(0, LIST_CACHE_MAX_DISK_SESSIONS);
    return {
      version: 2,
      sessions: Object.fromEntries(
        kept.map(([id, row]) => [
          id,
          {
            asOfSeq: row.asOfSeq,
            identity: row.identity,
            checkpoint: row.checkpoint,
          },
        ]),
      ),
    };
  };

  const mayFlushToDisk = (): boolean =>
    diskGate === "absent" || diskGate === "loaded";

  /**
   * Persist dirty rows. I/O failures keep the in-memory column + dirty flag
   * so eviction can still serve cold `session.list` in-process and a later
   * flush can retry — never clear live cells without a remember.
   *
   * Debounced path uses async writeFile + rename so a multi-MB cache does not
   * block the event loop; explicit {@link FaceListProjectionCache.flush} stays
   * sync for close / tests that need a deterministic on-disk snapshot.
   *
   * Never flush before hydrate finishes — and never overwrite a corrupt
   * existing file with a sparse in-memory map (day-use wipe class).
   */
  const flushAsync = async (): Promise<void> => {
    if (!filePath || !dirty) return;
    if (!hydrated) await hydratePromise;
    if (!dirty || !mayFlushToDisk()) return;
    const payload = buildPayload();
    try {
      await mkdir(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.${process.pid}.tmp`;
      await writeFile(tmp, `${JSON.stringify(payload)}\n`, "utf8");
      await rename(tmp, filePath);
      dirty = false;
    } catch {
      /* cold column stays in memory until a later successful flush */
    }
  };

  const flushSync = (): void => {
    if (!filePath || !dirty) return;
    if (!hydrated) hydrateFromDiskSync();
    if (!mayFlushToDisk()) return;
    const payload = buildPayload();
    try {
      mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(payload)}\n`, "utf8");
      renameSync(tmp, filePath);
      dirty = false;
    } catch {
      /* cold column stays in memory until a later successful flush */
    }
  };

  if (filePath) {
    // Yield so createFaceRuntime / listen can finish before JSON.parse.
    setImmediate(() => {
      void (async () => {
        try {
          await scrubStaleCacheTempsAsync(filePath);
          const text = await readFile(filePath, "utf8");
          diskGate = applyDiskText(text);
        } catch (err: unknown) {
          // ENOENT → absent (safe first write). Other I/O → refuse overwrite.
          const code =
            err && typeof err === "object" && "code" in err
              ? String((err as { code?: unknown }).code)
              : "";
          diskGate = code === "ENOENT" ? "absent" : "corrupt";
        } finally {
          hydrated = true;
          resolveHydrate();
          // Migrate fat legacy files (historyCheckpoint / over-cap) on first boot.
          if (dirty) void flushAsync();
        }
      })();
    });
  }

  // Cache writes used to run synchronously inside `remember`, i.e. on the open
  // RPC's tail — one full JSON rewrite of every session per open. Debounce 5s;
  // a crash only loses the last few seconds and cold list falls back to
  // `listHints` (never wrong, just slower).
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleFlush = (): void => {
    if (flushTimer !== undefined) return;
    flushTimer = setTimeout(() => {
      flushTimer = undefined;
      void flushAsync();
    }, 5_000);
    (flushTimer as { unref?: () => void }).unref?.();
  };
  const flushNow = (): void => {
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    // Prefer a sync snapshot when callers ask explicitly (shutdown / tests).
    flushSync();
  };

  /** Drop a corrupt/unusable row so cold list falls back to listHints. */
  const discard = (sessionId: string): void => {
    if (!sessions.delete(sessionId)) return;
    dirty = true;
    scheduleFlush();
  };

  return {
    remember(sessionId, checkpoint, identity) {
      const picked = pickListCheckpoint(checkpoint);
      const history = pickHistoryCheckpoint(checkpoint);
      const prev = sessions.get(sessionId);
      const nextList =
        Object.keys(picked).length > 0
          ? structuredClone(picked)
          : prev?.checkpoint;
      if (nextList === undefined || Object.keys(nextList).length === 0) {
        discard(sessionId);
        return;
      }
      // Keep prior history only when identity still matches (same lifecycle).
      const nextHistory =
        Object.keys(history).length > 0
          ? structuredClone(history)
          : prev !== undefined && identityEquals(prev.identity, identity)
            ? prev.historyCheckpoint
            : undefined;
      sessions.set(sessionId, {
        asOfSeq: lowestCheckpointSeq(nextList),
        identity: { ...identity },
        checkpoint: nextList,
        ...(nextHistory !== undefined
          ? { historyCheckpoint: nextHistory }
          : {}),
      });
      dirty = true;
      scheduleFlush();
    },

    cachedSnapshot(sessionId, registry, expectedIdentity) {
      const row = sessions.get(sessionId);
      if (row === undefined) return undefined;
      if (!identityEquals(row.identity, expectedIdentity)) {
        // Keep a usable predecessor row for {@link cachedPredecessorTitle};
        // only drop when the lifecycle clearly diverged (or the cache is ahead).
        if (!predecessorIdentityMatches(row.identity, expectedIdentity)) {
          discard(sessionId);
        }
        return undefined;
      }
      let values: Record<string, unknown>;
      try {
        values = registry.viewCheckpoint(row.checkpoint);
      } catch {
        discard(sessionId);
        return undefined;
      }
      const filtered: Record<string, unknown> = {};
      for (const key of SESSION_LIST_PROJECTION_KEYS) {
        if (key in values) filtered[key] = values[key];
      }
      // viewCheckpoint omits malformed wired rows ("consumer refolds"). Face
      // cold list does not refold — any stored list key that failed parse is a
      // miss (honest listHints), never a silent partial untitled/wrong snap.
      for (const key of SESSION_LIST_PROJECTION_KEYS) {
        if (row.checkpoint[key] !== undefined && !(key in filtered)) {
          discard(sessionId);
          return undefined;
        }
      }
      if (Object.keys(filtered).length === 0) {
        discard(sessionId);
        return undefined;
      }
      return { asOfSeq: row.asOfSeq, values: filtered };
    },

    cachedPredecessorTitle(sessionId, registry, expectedIdentity) {
      const row = sessions.get(sessionId);
      if (row === undefined) return undefined;
      if (!predecessorIdentityMatches(row.identity, expectedIdentity)) {
        return undefined;
      }
      const titleRow = row.checkpoint.title;
      if (titleRow === undefined) return undefined;
      let values: Record<string, unknown>;
      try {
        values = registry.viewCheckpoint({ title: titleRow });
      } catch {
        return undefined;
      }
      if (!("title" in values)) return undefined;
      const title = values.title;
      if (title !== null && typeof title !== "string") return undefined;
      return {
        asOfSeq: titleRow.seq,
        values: { title },
      };
    },

    peekCheckpoint(sessionId, expectedIdentity) {
      const row = sessions.get(sessionId);
      if (row === undefined) return undefined;
      if (!identityEquals(row.identity, expectedIdentity)) return undefined;
      return structuredClone(row.checkpoint);
    },

    peekHistoryCheckpoint(sessionId, expectedIdentity) {
      const row = sessions.get(sessionId);
      if (row === undefined || row.historyCheckpoint === undefined) {
        return undefined;
      }
      if (!identityEquals(row.identity, expectedIdentity)) return undefined;
      return structuredClone(row.historyCheckpoint);
    },

    forget(sessionId) {
      discard(sessionId);
    },

    flush: flushNow,

    whenHydrated() {
      return hydratePromise;
    },

    isHydrated() {
      return hydrated;
    },
  };
}
/**
 * Lowest checkpoint watermark: the seq that **every** cached value is current
 * as of.
 *
 * The client seeds its incremental baseline from this number and drops rows at
 * or below it (`projection-store` skips `row.seq > asOfSeq`). Taking the
 * highest row seq would advertise the freshest key's position for the whole
 * map, so the rows between the true watermark and the claimed one are skipped
 * and the lagging key stays frozen on its cached value.
 * @param checkpoint - stored rows, one per projection key.
 * @returns the lowest row seq, or -1 when the checkpoint is empty.
 */
export function lowestCheckpointSeq(checkpoint: ProjectionCheckpoint): number {
  let min = Number.POSITIVE_INFINITY;
  for (const row of Object.values(checkpoint)) {
    if (row !== undefined && row.seq < min) min = row.seq;
  }
  return min === Number.POSITIVE_INFINITY ? -1 : min;
}
