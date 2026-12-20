import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createPersistentSessionStore,
  forkSession,
  SESSION_ARCHIVE_DB_FILENAME,
  SESSION_DB_FILENAME,
  SESSION_SCHEMA_VERSION,
  SessionsDirInUseError,
  SESSIONS_WRITE_LOCK_FILENAME,
  admitPrompt,
  listPendingAdmits,
  listSessionsWithPendingAdmits,
  promoteNextAdmit,
  toJSONL,
} from "../src/index.js";

const dirs: string[] = [];
const openStores: Array<{ close(): void }> = [];

afterEach(() => {
  while (openStores.length > 0) {
    openStores.pop()!.close();
  }
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "xrk-sqlite-"));
  dirs.push(dir);
  return dir;
}

function track<T extends { close(): void }>(store: T): T {
  openStores.push(store);
  return store;
}

describe("createPersistentSessionStore", () => {
  it("persists events and reloads from sessions.db", () => {
    const dir = tempDir();
    const a = track(createPersistentSessionStore(dir));
    const s = a.create("sess-a");
    a.append(s.id, {
      type: "user/message",
      ts: 1,
      turnId: "t1",
      content: "hi",
    });
    expect(existsSync(path.join(dir, SESSION_DB_FILENAME))).toBe(true);
    a.close();

    const b = track(createPersistentSessionStore(dir));
    expect(b.list()).toEqual(["sess-a"]);
    expect(b.get("sess-a").events).toHaveLength(1);
  });

  it("refuses a second exclusive writer while the first is open", () => {
    const dir = tempDir();
    const a = track(createPersistentSessionStore(dir));
    expect(() => createPersistentSessionStore(dir)).toThrow(
      SessionsDirInUseError,
    );
    const shared = track(createPersistentSessionStore(dir, { shared: true }));
    expect(shared.list()).toEqual([]);
    expect(() => shared.create("nope")).toThrow(/read-only/);
  });

  it("shared inspector is read-only and does not persist open-turn repair", () => {
    const dir = tempDir();
    const a = createPersistentSessionStore(dir);
    const s = a.create("crash-shared").id;
    a.append(s, { type: "turn/start", ts: 1, turnId: "t1" });
    a.close();

    const shared = track(createPersistentSessionStore(dir, { shared: true }));
    const events = shared.get(s).events;
    expect(events.some((e) => e.type === "turn/end")).toBe(true);
    expect(() =>
      shared.append(s, {
        type: "user/message",
        ts: 9,
        turnId: "t9",
        content: "x",
      }),
    ).toThrow(/read-only/);
    shared.close();

    // Exclusive reopen still sees unrepaired durable log, then repairs once.
    const b = track(createPersistentSessionStore(dir));
    const durable = b.get(s).events;
    expect(durable.some((e) => e.type === "turn/end")).toBe(true);
  });

  it("restores pending and releases lock when flush fails", () => {
    const dir = tempDir();
    const store = createPersistentSessionStore(dir);
    const s = store.create("flush-fail").id;
    store.append(s, {
      type: "assistant/chunk",
      ts: 1,
      turnId: "t",
      stepId: "s",
      text: "x",
      kind: "text",
      index: 0,
    });

    const { DatabaseSync } = process.getBuiltinModule(
      "node:sqlite",
    ) as typeof import("node:sqlite");
    const evil = new DatabaseSync(path.join(dir, SESSION_DB_FILENAME));
    evil.exec("DROP TABLE events");
    evil.close();

    // Durability flush is a microtask so append can return before sqlite COMMIT.
    // The failed COMMIT surfaces on the explicit close() drain.
    store.append(s, {
      type: "turn/end",
      ts: 2,
      turnId: "t",
      reason: { kind: "completed" },
    });
    expect(store.get(s).events).toHaveLength(2);

    expect(() => store.close()).toThrow();
    // Lock released despite flush failure — exclusive reopen works.
    expect(existsSync(path.join(dir, SESSIONS_WRITE_LOCK_FILENAME))).toBe(false);
    const b = track(createPersistentSessionStore(dir));
    expect(b.list()).toContain("flush-fail");
  });

  it("survives unrelated files in the sessions directory", () => {
    const dir = tempDir();
    const store = track(createPersistentSessionStore(dir));
    const s = store.create();
    store.append(s.id, {
      type: "turn/start",
      ts: 1,
      turnId: "t",
    });
    store.append(s.id, {
      type: "turn/end",
      ts: 2,
      turnId: "t",
      reason: { kind: "completed" },
    });
    writeFileSync(path.join(dir, "noop.txt"), "");
    store.close();
    const reloaded = track(createPersistentSessionStore(dir));
    expect(reloaded.get(s.id).events).toHaveLength(2);
  });

  it("export jsonl remains possible via toJSONL", () => {
    const dir = tempDir();
    const store = track(createPersistentSessionStore(dir));
    const s = store.create("export-me");
    store.append(s.id, {
      type: "user/message",
      ts: 3,
      turnId: "t",
      content: "zip",
    });
    const jsonl = toJSONL(store.get(s.id).events);
    expect(jsonl).toContain("zip");
    expect(readFileSync(path.join(dir, SESSION_DB_FILENAME)).byteLength).toBeGreaterThan(0);
  });

  it("indexes searchable text with FTS5 trigram", () => {
    const dir = tempDir();
    const store = track(createPersistentSessionStore(dir));
    const hit = store.create("hit");
    const miss = store.create("miss");
    store.append(hit.id, {
      type: "user/message",
      ts: 1,
      turnId: "t1",
      content: "find me unique-fts-token please",
    });
    store.append(miss.id, {
      type: "user/message",
      ts: 2,
      turnId: "t2",
      content: "nothing here",
    });
    expect(store.searchSessionIds("unique-fts-token")).toEqual(["hit"]);
    expect(store.searchSessionIds("no-such-token")).toEqual([]);
    store.append(miss.id, {
      type: "assistant/chunk",
      ts: 3,
      turnId: "t2",
      stepId: "s2",
      text: "pending-only-token",
      kind: "text",
      index: 0,
    });
    expect(store.searchSessionIds("pending-only-token")).toEqual(["miss"]);
    store.close();

    const reloaded = track(createPersistentSessionStore(dir));
    expect(reloaded.searchSessionIds("fts-token")).toEqual(["hit"]);
  });

  it("repairs open turn on lazy reload after crash", () => {
    const dir = tempDir();
    const a = createPersistentSessionStore(dir);
    const s = a.create("crash");
    a.append(s.id, { type: "turn/start", ts: 1, turnId: "t1" });
    a.append(s.id, { type: "step/start", ts: 2, turnId: "t1", stepId: "s1" });
    a.append(s.id, {
      type: "assistant/chunk",
      ts: 3,
      turnId: "t1",
      stepId: "s1",
      text: "prefix",
      kind: "text",
      index: 0,
    });
    a.close();

    const b = track(createPersistentSessionStore(dir));
    const events = b.get("crash").events;
    expect(events.some((e) => e.type === "turn/end")).toBe(true);
    expect(events.some((e) => e.type === "assistant/message")).toBe(true);
  });

  it("lazy-loads session ids without loading all events on open", () => {
    const dir = tempDir();
    const a = createPersistentSessionStore(dir);
    const s1 = a.create("one");
    const s2 = a.create("two");
    a.append(s1.id, {
      type: "user/message",
      ts: 1,
      turnId: "t1",
      content: "only-one",
    });
    a.append(s2.id, {
      type: "user/message",
      ts: 2,
      turnId: "t2",
      content: "only-two",
    });
    a.close();

    const b = track(createPersistentSessionStore(dir));
    expect(b.list().sort()).toEqual(["one", "two"]);
    expect(b.get("one").events).toHaveLength(1);
    expect(b.get("two").events).toHaveLength(1);
  });

  it("packs ≥3 assistant/chunk into physical text-chunks on flush", () => {
    const dir = tempDir();
    const a = createPersistentSessionStore(dir);
    const s = a.create("pack");
    for (const [ts, text] of [
      [1, "aa"],
      [2, "bb"],
      [3, "cc"],
    ] as const) {
      a.append(s.id, {
        type: "assistant/chunk",
        ts,
        turnId: "t1",
        stepId: "s1",
        text,
        kind: "text",
        index: 0,
      });
    }
    a.append(s.id, {
      type: "assistant/message",
      ts: 4,
      turnId: "t1",
      stepId: "s1",
      content: "aabbcc",
    });
    expect(
      a.get(s.id).events.filter((e) => e.type === "assistant/chunk"),
    ).toHaveLength(3);
    a.close();

    const { DatabaseSync } = process.getBuiltinModule(
      "node:sqlite",
    ) as typeof import("node:sqlite");
    const db = new DatabaseSync(path.join(dir, SESSION_DB_FILENAME));
    try {
      const rows = db
        .prepare("SELECT payload FROM events WHERE session_id = ? ORDER BY seq")
        .all("pack") as { payload: string }[];
      expect(rows).toHaveLength(2);
      expect(JSON.parse(rows[0]!.payload)).toMatchObject({
        type: "text-chunks",
        texts: ["aa", "bb", "cc"],
      });
      const meta = db
        .prepare("SELECT value FROM meta WHERE key = 'schema_version'")
        .get() as { value: string };
      expect(Number(meta.value)).toBe(SESSION_SCHEMA_VERSION);
    } finally {
      db.close();
    }

    const b = track(createPersistentSessionStore(dir));
    expect(
      b.get("pack").events.filter((e) => e.type === "assistant/chunk"),
    ).toHaveLength(3);
  });

  it("flush() persists pending chunks without a trailing non-chunk", () => {
    const dir = tempDir();
    const a = createPersistentSessionStore(dir);
    const s = a.create("flush-me");
    a.append(s.id, {
      type: "assistant/chunk",
      ts: 1,
      turnId: "t",
      stepId: "s",
      text: "x",
      kind: "text",
      index: 0,
    });
    a.flush();
    a.close();

    const b = track(createPersistentSessionStore(dir));
    expect(b.get("flush-me").events).toHaveLength(1);
  });

  it("A durability boundary does not persist B interior events", async () => {
    const dir = tempDir();
    const store = track(createPersistentSessionStore(dir));
    const a = store.create("sess-a").id;
    const b = store.create("sess-b").id;

    store.append(b, {
      type: "assistant/chunk",
      ts: 1,
      turnId: "tb",
      stepId: "sb",
      text: "only-b",
      kind: "text",
      index: 0,
    });
    store.append(a, {
      type: "user/message",
      ts: 2,
      turnId: "ta",
      content: "hi-a",
    });

    // Durability flush is a microtask scoped to the session that hit the boundary.
    await Promise.resolve();

    expect(store.get(b).events).toHaveLength(1);

    const { DatabaseSync } = process.getBuiltinModule(
      "node:sqlite",
    ) as typeof import("node:sqlite");
    const db = new DatabaseSync(path.join(dir, SESSION_DB_FILENAME));
    try {
      const aRows = db
        .prepare("SELECT payload FROM events WHERE session_id = ? ORDER BY seq")
        .all(a) as { payload: string }[];
      const bRows = db
        .prepare("SELECT payload FROM events WHERE session_id = ? ORDER BY seq")
        .all(b) as { payload: string }[];
      expect(aRows).toHaveLength(1);
      expect(JSON.parse(aRows[0]!.payload)).toMatchObject({
        type: "user/message",
        content: "hi-a",
      });
      expect(bRows).toHaveLength(0);
    } finally {
      db.close();
    }

    store.flush(a);
    const dbIdle = new DatabaseSync(path.join(dir, SESSION_DB_FILENAME));
    try {
      const bRows = dbIdle
        .prepare("SELECT COUNT(*) AS n FROM events WHERE session_id = ?")
        .get(b) as { n: number };
      expect(bRows.n).toBe(0);
    } finally {
      dbIdle.close();
    }

    store.flush(b);
    const db2 = new DatabaseSync(path.join(dir, SESSION_DB_FILENAME));
    try {
      const bRows = db2
        .prepare("SELECT payload FROM events WHERE session_id = ? ORDER BY seq")
        .all(b) as { payload: string }[];
      expect(bRows).toHaveLength(1);
      expect(JSON.parse(bRows[0]!.payload)).toMatchObject({
        type: "assistant/chunk",
        text: "only-b",
      });
    } finally {
      db2.close();
    }
  });

  it("reloads pending queue and steer admits after Host-style reopen", () => {
    const dir = tempDir();
    const a = track(createPersistentSessionStore(dir));
    const s = a.create("inbox-recover").id;
    admitPrompt(a, s, "queued-first");
    admitPrompt(a, s, "steer-me", { delivery: "steer" });
    admitPrompt(a, s, "queued-second");
    a.close();

    const b = track(createPersistentSessionStore(dir));
    expect(listSessionsWithPendingAdmits(b)).toEqual(["inbox-recover"]);
    const pending = listPendingAdmits(b.get(s).events, s);
    expect(pending.map((row) => ({ content: row.content, delivery: row.delivery }))).toEqual([
      { content: "queued-first", delivery: "queue" },
      { content: "steer-me", delivery: "steer" },
      { content: "queued-second", delivery: "queue" },
    ]);
    const first = promoteNextAdmit(b, s);
    expect(first.content).toBe("steer-me");
    expect(first.delivery).toBe("steer");
  });

  it("evicts oldest resident sessions when maxResidentSessions is exceeded", () => {
    const dir = tempDir();
    const evicted: string[] = [];
    const store = track(
      createPersistentSessionStore(dir, { maxResidentSessions: 2 }),
    );
    store.bindSessionEviction((id) => evicted.push(id));
    const s1 = store.create("s1").id;
    const s2 = store.create("s2").id;
    // Closed turns are eligible for eviction (open turns are pinned).
    store.append(s1, { type: "turn/start", ts: 1, turnId: "t1" });
    store.append(s1, {
      type: "turn/end",
      ts: 2,
      turnId: "t1",
      reason: { kind: "completed" },
    });
    store.append(s2, { type: "turn/start", ts: 3, turnId: "t2" });
    store.append(s2, {
      type: "turn/end",
      ts: 4,
      turnId: "t2",
      reason: { kind: "completed" },
    });
    expect(store.isLoaded?.(s1)).toBe(true);
    expect(store.isLoaded?.(s2)).toBe(true);

    const s3 = store.create("s3").id;
    store.append(s3, { type: "turn/start", ts: 5, turnId: "t3" });
    expect(store.isLoaded?.(s3)).toBe(true);
    expect(store.isLoaded?.(s1)).toBe(false);
    expect(store.isLoaded?.(s2)).toBe(true);
    expect(evicted).toContain("s1");
  });

  it("does not evict a session that still has an open turn", () => {
    const dir = tempDir();
    const evicted: string[] = [];
    const store = track(
      createPersistentSessionStore(dir, { maxResidentSessions: 2 }),
    );
    store.bindSessionEviction((id) => evicted.push(id));
    const open = store.create("open").id;
    const closed = store.create("closed").id;
    store.append(open, { type: "turn/start", ts: 1, turnId: "live" });
    store.append(closed, { type: "turn/start", ts: 2, turnId: "done" });
    store.append(closed, {
      type: "turn/end",
      ts: 3,
      turnId: "done",
      reason: { kind: "completed" },
    });

    const third = store.create("third").id;
    store.append(third, { type: "turn/start", ts: 4, turnId: "t3" });
    expect(store.isLoaded?.(open)).toBe(true);
    expect(store.isLoaded?.(closed)).toBe(false);
    expect(store.isLoaded?.(third)).toBe(true);
    expect(evicted).toEqual(["closed"]);
  });

  it("allows temporary over-capacity when every resident turn is open", () => {
    const dir = tempDir();
    const evicted: string[] = [];
    const store = track(
      createPersistentSessionStore(dir, { maxResidentSessions: 2 }),
    );
    store.bindSessionEviction((id) => evicted.push(id));
    const a = store.create("a").id;
    const b = store.create("b").id;
    store.append(a, { type: "turn/start", ts: 1, turnId: "ta" });
    store.append(b, { type: "turn/start", ts: 2, turnId: "tb" });
    const c = store.create("c").id;
    store.append(c, { type: "turn/start", ts: 3, turnId: "tc" });
    expect(store.isLoaded?.(a)).toBe(true);
    expect(store.isLoaded?.(b)).toBe(true);
    expect(store.isLoaded?.(c)).toBe(true);
    expect(evicted).toEqual([]);
  });

  it("onEvict may re-touch the victim without leaving a stale LRU entry", () => {
    const dir = tempDir();
    const store = track(
      createPersistentSessionStore(dir, { maxResidentSessions: 1 }),
    );
    store.bindSessionEviction((id) => {
      // Mimic Face checkpoint rebuild that reads the log during eviction.
      store.get(id);
    });
    const closed = store.create("closed").id;
    store.append(closed, { type: "turn/start", ts: 1, turnId: "t1" });
    store.append(closed, {
      type: "turn/end",
      ts: 2,
      turnId: "t1",
      reason: { kind: "completed" },
    });
    const next = store.create("next").id;
    expect(store.isLoaded?.(closed)).toBe(false);
    expect(store.isLoaded?.(next)).toBe(true);
    // Closed session must stay cold after a further create (no sticky LRU ghost).
    store.append(next, { type: "turn/start", ts: 3, turnId: "tn" });
    store.append(next, {
      type: "turn/end",
      ts: 4,
      turnId: "tn",
      reason: { kind: "completed" },
    });
    const third = store.create("third").id;
    expect(store.isLoaded?.(closed)).toBe(false);
    expect(store.isLoaded?.(next)).toBe(false);
    expect(store.isLoaded?.(third)).toBe(true);
  });

  it("readEvents reuses resident identity and slices ranges after cold hydrate", () => {
    const dir = tempDir();
    const a = track(createPersistentSessionStore(dir));
    const id = a.create("range").id;
    a.append(id, {
      type: "user/message",
      ts: 1,
      turnId: "t",
      content: "a",
    });
    a.append(id, {
      type: "user/message",
      ts: 2,
      turnId: "t",
      content: "b",
    });
    a.append(id, {
      type: "user/message",
      ts: 3,
      turnId: "t",
      content: "c",
    });
    a.flush();
    a.close();

    const b = track(
      createPersistentSessionStore(dir, { maxResidentSessions: 1 }),
    );
    expect(b.isLoaded?.(id)).toBe(false);
    const page = b.readEvents(id, 1, 3);
    expect(page.map((e) => ("content" in e ? e.content : undefined))).toEqual([
      "b",
      "c",
    ]);
    expect(b.isLoaded?.(id)).toBe(true);
    expect(b.readEvents(id)).toBe(b.eventsRef(id));
    expect(() => b.readEvents(id, -1)).toThrow(TypeError);
  });

  it("seed commits the fork prefix in one transaction and reloads", () => {
    const dir = tempDir();
    const a = track(createPersistentSessionStore(dir));
    const src = a.create("src").id;
    for (let i = 0; i < 20; i++) {
      a.append(src, {
        type: "user/message",
        ts: i + 1,
        turnId: "t",
        content: `m${i}`,
      });
    }
    a.flush();
    const child = forkSession(a, src, 12, "forked");
    // Prefix (12) + session/end-seed.
    expect(child.events).toHaveLength(13);
    expect(child.events.at(-1)?.type).toBe("session/end-seed");
    expect(a.readEvents(child.id)).toHaveLength(13);
    a.close();

    const b = track(createPersistentSessionStore(dir));
    expect(b.readEvents("forked")).toHaveLength(13);
    expect(
      b
        .readEvents("forked")
        .slice(0, 12)
        .map((e) => ("content" in e ? e.content : undefined)),
    ).toEqual(Array.from({ length: 12 }, (_, i) => `m${i}`));
  });

  it("offloads archived logs to sessions-archive.db and restores on demand", () => {
    const dir = tempDir();
    const store = track(createPersistentSessionStore(dir));
    const id = store.create("arch-me").id;
    store.append(id, {
      type: "user/message",
      ts: 1,
      turnId: "t1",
      content: "keep me cold",
    });
    store.flush();
    expect(store.isOffloaded(id)).toBe(false);

    store.offloadToArchive(id);
    expect(store.isOffloaded(id)).toBe(true);
    expect(store.has(id)).toBe(true);
    expect(store.list()).toContain(id);
    expect(store.readEvents(id)).toHaveLength(1);
    expect(() =>
      store.append(id, {
        type: "user/message",
        ts: 2,
        turnId: "t2",
        content: "nope",
      }),
    ).toThrow(/archived offload/);
    expect(existsSync(path.join(dir, SESSION_ARCHIVE_DB_FILENAME))).toBe(true);

    store.close();
    const reloaded = track(createPersistentSessionStore(dir));
    expect(reloaded.isOffloaded(id)).toBe(true);
    expect(reloaded.readEvents(id)[0]).toMatchObject({ content: "keep me cold" });

    reloaded.restoreFromArchive(id);
    expect(reloaded.isOffloaded(id)).toBe(false);
    reloaded.append(id, {
      type: "user/message",
      ts: 3,
      turnId: "t3",
      content: "hot again",
    });
    expect(reloaded.readEvents(id)).toHaveLength(2);

    reloaded.offloadToArchive(id);
    reloaded.delete(id);
    expect(reloaded.has(id)).toBe(false);
    reloaded.close();
    const afterDelete = track(createPersistentSessionStore(dir));
    expect(afterDelete.has(id)).toBe(false);
  });

  it("keeps a token searchable across a flush boundary and after archive restore", () => {
    const dir = tempDir();
    const store = track(createPersistentSessionStore(dir));
    const id = store.create("span-flush").id;
    const span = "crossflushtoken";
    store.append(id, {
      type: "assistant/chunk",
      ts: 1,
      turnId: "t",
      stepId: "s",
      text: span.slice(0, 7),
      kind: "text",
      index: 0,
    });
    store.flush(id);
    expect(store.searchSessionIds(span)).toEqual([]);

    store.append(id, {
      type: "assistant/chunk",
      ts: 2,
      turnId: "t",
      stepId: "s",
      text: span.slice(7),
      kind: "text",
      index: 1,
    });
    expect(store.searchSessionIds(span)).toEqual([id]);

    store.flush(id);
    expect(store.searchSessionIds(span)).toEqual([id]);

    store.offloadToArchive(id);
    expect(store.searchSessionIds(span)).toEqual([id]);

    store.close();
    const reloaded = track(createPersistentSessionStore(dir));
    expect(reloaded.isOffloaded(id)).toBe(true);
    expect(reloaded.searchSessionIds(span)).toEqual([id]);
    reloaded.restoreFromArchive(id);
    expect(reloaded.searchSessionIds(span)).toEqual([id]);
  });

  it("keeps a split token searchable when a non-text event sits on the flush boundary", () => {
    const dir = tempDir();
    const store = track(createPersistentSessionStore(dir));
    const id = store.create("span-gap").id;
    const span = "gapflushtoken";
    store.append(id, {
      type: "assistant/chunk",
      ts: 1,
      turnId: "t",
      stepId: "s",
      text: span.slice(0, 8),
      kind: "text",
      index: 0,
    });
    store.flush(id);
    store.append(id, {
      type: "user/message",
      ts: 2,
      turnId: "t2",
      content: "between",
    });
    store.append(id, {
      type: "assistant/chunk",
      ts: 3,
      turnId: "t",
      stepId: "s",
      text: span.slice(8),
      kind: "text",
      index: 1,
    });
    expect(store.searchSessionIds(span)).toEqual([id]);
    store.flush(id);
    expect(store.searchSessionIds(span)).toEqual([id]);
  });

  it("stress: 24 sessions isolate flushes and keep split chunk text searchable", async () => {
    const dir = tempDir();
    const store = track(createPersistentSessionStore(dir, { maxResidentSessions: 32 }));
    const sessionCount = 24;
    const ids = Array.from({ length: sessionCount }, (_, i) => store.create(`stress-${i}`).id);
    const span = "spanboundarytoken";
    const left = span.slice(0, 8);
    const right = span.slice(8);

    for (const id of ids) {
      for (let i = 0; i < 63; i++) {
        const text = i === 10 ? left : i === 11 ? right : `pad-${id}-${i}-zzzz`;
        store.append(id, {
          type: "assistant/chunk",
          ts: i + 1,
          turnId: "t",
          stepId: "s",
          text,
          kind: "text",
          index: i,
        });
      }
    }

    const found = store.searchSessionIds(span);
    expect([...found].sort()).toEqual([...ids].sort());
    expect(store.searchSessionIds("no-such-span-xyz")).toEqual([]);

    const { DatabaseSync } = process.getBuiltinModule(
      "node:sqlite",
    ) as typeof import("node:sqlite");
    const eventCount = (db: import("node:sqlite").DatabaseSync, id: string): number =>
      (db.prepare("SELECT COUNT(*) AS n FROM events WHERE session_id = ?").get(id) as { n: number }).n;

    const before = new DatabaseSync(path.join(dir, SESSION_DB_FILENAME));
    try {
      for (const id of ids) expect(eventCount(before, id)).toBe(0);
    } finally {
      before.close();
    }

    store.append(ids[0]!, {
      type: "user/message",
      ts: 100,
      turnId: "t",
      content: "boundary-only-a",
    });
    await Promise.resolve();

    const afterBoundary = new DatabaseSync(path.join(dir, SESSION_DB_FILENAME));
    try {
      expect(eventCount(afterBoundary, ids[0]!)).toBeGreaterThan(0);
      for (let i = 1; i < sessionCount; i++) {
        expect(eventCount(afterBoundary, ids[i]!)).toBe(0);
      }
    } finally {
      afterBoundary.close();
    }

    store.append(ids[1]!, {
      type: "assistant/chunk",
      ts: 64,
      turnId: "t",
      stepId: "s",
      text: "ceiling-flush",
      kind: "text",
      index: 63,
    });

    const afterCeiling = new DatabaseSync(path.join(dir, SESSION_DB_FILENAME));
    try {
      expect(eventCount(afterCeiling, ids[1]!)).toBeGreaterThan(0);
      for (let i = 2; i < sessionCount; i++) {
        expect(eventCount(afterCeiling, ids[i]!)).toBe(0);
      }
    } finally {
      afterCeiling.close();
    }

    expect(store.get(ids[0]!).events).toHaveLength(64);
    expect(store.get(ids[1]!).events).toHaveLength(64);
    expect(store.get(ids[2]!).events).toHaveLength(63);

    store.flush();
    store.close();
    const reloaded = track(createPersistentSessionStore(dir));
    expect(reloaded.get(ids[2]!).events).toHaveLength(63);
    expect(reloaded.get(ids[1]!).events).toHaveLength(64);
    expect([...reloaded.searchSessionIds(span)].sort()).toEqual([...ids].sort());
  });

  it("replacePrefix tail-deletes when the kept prefix is unchanged", () => {
    const dir = tempDir();
    const store = track(createPersistentSessionStore(dir));
    const s = store.create("cut").id;
    for (let i = 0; i < 6; i++) {
      store.append(s, {
        type: "turn/start",
        ts: i * 2 + 1,
        turnId: `t${i}`,
      });
      store.append(s, {
        type: "turn/end",
        ts: i * 2 + 2,
        turnId: `t${i}`,
        reason: { kind: "completed" },
      });
    }
    store.flush();
    expect(store.get(s).events).toHaveLength(12);

    const kept = store.get(s).events.slice(0, 4);
    store.replacePrefix!(s, kept);
    expect(store.get(s).events).toHaveLength(4);
    expect(store.get(s).events.map((e) => e.type)).toEqual([
      "turn/start",
      "turn/end",
      "turn/start",
      "turn/end",
    ]);

    store.close();
    const reloaded = track(createPersistentSessionStore(dir));
    expect(reloaded.get(s).events).toHaveLength(4);
    // Append after a tail-cut must continue seq without clobbering the prefix.
    reloaded.append(s, {
      type: "turn/start",
      ts: 100,
      turnId: "t-new",
    });
    expect(reloaded.get(s).events).toHaveLength(5);
  });

  it("rejects writes after close with a clear error (no SQLITE_MISUSE)", () => {
    const dir = tempDir();
    const store = track(createPersistentSessionStore(dir));
    const id = store.create("post-close").id;
    const coldId = store.create("post-close-cold").id;
    store.append(id, {
      type: "user/message",
      ts: 1,
      turnId: "t1",
      content: "before",
    });
    store.append(coldId, {
      type: "user/message",
      ts: 1,
      turnId: "t1",
      content: "cold-before",
    });
    store.flush();
    store.close();
    expect(() =>
      store.append(id, {
        type: "user/message",
        ts: 2,
        turnId: "t2",
        content: "after",
      }),
    ).toThrow(/session store is closed/);
    // Soft readers: resident cache may still serve; never `database is not open`.
    expect(() => store.readEvents(id)).not.toThrow();
    expect(store.readEvents(id)).toHaveLength(1);
    expect(() => store.listHints(coldId)).not.toThrow();
    expect(() => store.readEventsTail(coldId, 8)).not.toThrow();
    expect(() => store.searchSessionIds("cold-before")).not.toThrow();
    expect(() =>
      store.scanDurableSingles(coldId, () => undefined),
    ).not.toThrow();
  });

  it("soft-returns empty for non-resident reads after close", () => {
    const dir = tempDir();
    const writer = track(
      createPersistentSessionStore(dir, { maxResidentSessions: 1 }),
    );
    const keep = writer.create("keep-hot").id;
    const cold = writer.create("go-cold").id;
    writer.append(keep, {
      type: "user/message",
      ts: 1,
      turnId: "t1",
      content: "hot",
    });
    writer.append(cold, {
      type: "user/message",
      ts: 1,
      turnId: "t1",
      content: "parked",
    });
    writer.flush();
    // Touch keep so cold drops out of the single-slot resident cache.
    expect(writer.readEvents(keep)).toHaveLength(1);
    expect(writer.isLoaded(cold)).toBe(false);
    writer.close();
    expect(writer.readEvents(cold)).toEqual([]);
    expect(writer.listHints(cold)).toMatchObject({ eventCount: 0 });
    expect(writer.readEventsTail(cold, 4)).toBeUndefined();
    // flush after close is a no-op (close already drained pending).
    expect(() => writer.flush()).not.toThrow();
  });
});
