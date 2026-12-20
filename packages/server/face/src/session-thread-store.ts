/**
 * Workspace-scoped conversation 主线 catalog. Sessions attach to one thread
 * and keep a short 支线 (current work). Survives session create/delete.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { resolveXrkHome } from "@xrkseek/server-config";
import { tryWriteJsonSidecar } from "./json-sidecar.js";

export const THREAD_TITLE_MAX = 80;
export const THREAD_BRIEF_MAX = 4_000;
export const SIDELINE_MAX = 200;
/**
 * Auto-minted when `presence_set` / sideline needs a bind but no 主线 exists.
 * Not a real chrome title — {@link isPlaceholderThread} keeps it out of
 * `displayTitle` until `todo_write` title / rename writes a real name.
 */
export const PLACEHOLDER_THREAD_TITLE = "会话";

export interface WorkspaceThread {
  readonly id: string;
  readonly title: string;
  readonly brief: string;
  readonly updatedAt: number;
  /**
   * True when minted only to hang sideline/presence (not a user/AI 主线 name).
   * Absent on legacy rows — those still match via {@link isPlaceholderThread}.
   */
  readonly placeholder?: boolean;
}

export interface SessionThreadBind {
  readonly threadId: string;
  readonly sideline?: string;
  /**
   * Last `presence_set` emotion — durable with 支线 so Host restart does not
   * leave a sleeping ball under a live caption.
   */
  readonly emotionId?: string;
  /** Wall clock when {@link emotionId} was last written. */
  readonly presenceAt?: number;
}

interface PersistShape {
  readonly version: 1;
  readonly threads: WorkspaceThread[];
  readonly sessions: Record<string, SessionThreadBind>;
}

const ID_RE = /^th_[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export function threadsRoot(productHome?: string): string {
  return path.join(path.resolve(productHome ?? resolveXrkHome()), "session-threads");
}

/**
 * True when chrome must not use this thread's title as `mainline`.
 * Flag wins; legacy auto-mints (title only, no flag) still match the stub title.
 */
export function isPlaceholderThread(
  thread: Pick<WorkspaceThread, "title" | "placeholder"> | undefined,
): boolean {
  if (!thread) return false;
  if (thread.placeholder === true) return true;
  if (thread.placeholder === false) return false;
  return thread.title.trim() === PLACEHOLDER_THREAD_TITLE;
}

/** @deprecated Prefer {@link isPlaceholderThread} — title-only check is legacy. */
export function isPlaceholderThreadTitle(title: string | undefined): boolean {
  return (title?.trim() ?? "") === PLACEHOLDER_THREAD_TITLE;
}

function sanitizeWorkspaceId(workspaceId: string): string {
  const trimmed = workspaceId.trim();
  if (!trimmed || trimmed.includes("..") || trimmed.includes("/") || trimmed.includes("\\")) {
    throw new Error(`invalid workspaceId: ${workspaceId}`);
  }
  return trimmed;
}

function filePath(workspaceId: string, productHome?: string): string {
  return path.join(threadsRoot(productHome), `${sanitizeWorkspaceId(workspaceId)}.json`);
}

function mintId(): string {
  return `th_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
}

function clip(value: string, max: number): string {
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

/** 支线 may carry multiple in_progress lines (`\\n`); do not flatten them. */
function clipSideline(value: string, max: number): string {
  const lines = value
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return "";
  if (lines.length === 1) return lines[0]!.slice(0, max);
  let out = "";
  for (const line of lines) {
    const next = out ? `${out}\n${line}` : line;
    if (next.length > max) break;
    out = next;
  }
  return out || lines[0]!.slice(0, max);
}

function parseBind(raw: unknown): SessionThreadBind | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  if (typeof o.threadId !== "string" || !ID_RE.test(o.threadId)) return undefined;
  const sideline =
    typeof o.sideline === "string" ? clipSideline(o.sideline, SIDELINE_MAX) : "";
  const emotionId =
    typeof o.emotionId === "string" && o.emotionId.trim()
      ? o.emotionId.trim().slice(0, 16)
      : undefined;
  const presenceAt =
    typeof o.presenceAt === "number" && Number.isFinite(o.presenceAt)
      ? o.presenceAt
      : undefined;
  return {
    threadId: o.threadId,
    ...(sideline ? { sideline } : {}),
    ...(emotionId ? { emotionId } : {}),
    ...(emotionId && presenceAt !== undefined ? { presenceAt } : {}),
  };
}

function parseThread(raw: unknown): WorkspaceThread | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== "string" || !ID_RE.test(o.id)) return undefined;
  if (typeof o.title !== "string") return undefined;
  const title = clip(o.title, THREAD_TITLE_MAX);
  if (!title) return undefined;
  const brief = typeof o.brief === "string" ? clip(o.brief, THREAD_BRIEF_MAX) : "";
  const updatedAt =
    typeof o.updatedAt === "number" && Number.isFinite(o.updatedAt)
      ? o.updatedAt
      : 0;
  const placeholder = o.placeholder === true ? true : o.placeholder === false ? false : undefined;
  return {
    id: o.id,
    title,
    brief,
    updatedAt,
    ...(placeholder !== undefined ? { placeholder } : {}),
  };
}

function emptyDoc(): PersistShape {
  return { version: 1, threads: [], sessions: {} };
}

export class FaceSessionThreadStore {
  private readonly productHome: string | undefined;
  private readonly cache = new Map<string, PersistShape>();

  constructor(productHome?: string) {
    this.productHome = productHome;
  }

  private load(workspaceId: string): PersistShape {
    const cached = this.cache.get(workspaceId);
    if (cached) return cached;
    const file = filePath(workspaceId, this.productHome);
    if (!existsSync(file)) {
      const doc = emptyDoc();
      this.cache.set(workspaceId, doc);
      return doc;
    }
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
      const o = parsed && typeof parsed === "object" ? (parsed as PersistShape) : emptyDoc();
      const threads = Array.isArray(o.threads)
        ? o.threads.flatMap((row) => {
            const thread = parseThread(row);
            return thread ? [thread] : [];
          })
        : [];
      const sessions: Record<string, SessionThreadBind> = {};
      if (o.sessions && typeof o.sessions === "object") {
        for (const [sessionId, bind] of Object.entries(o.sessions)) {
          const next = parseBind(bind);
          if (next) sessions[sessionId] = next;
        }
      }
      const doc: PersistShape = { version: 1, threads, sessions };
      this.cache.set(workspaceId, doc);
      return doc;
    } catch {
      const doc = emptyDoc();
      this.cache.set(workspaceId, doc);
      return doc;
    }
  }

  private save(workspaceId: string, doc: PersistShape): void {
    this.cache.set(workspaceId, doc);
    const dir = threadsRoot(this.productHome);
    mkdirSync(dir, { recursive: true });
    tryWriteJsonSidecar(filePath(workspaceId, this.productHome), doc);
  }

  list(workspaceId: string): readonly WorkspaceThread[] {
    return this.load(workspaceId).threads;
  }

  get(workspaceId: string, threadId: string): WorkspaceThread | undefined {
    return this.load(workspaceId).threads.find((row) => row.id === threadId);
  }

  bindOf(workspaceId: string, sessionId: string): SessionThreadBind | undefined {
    return this.load(workspaceId).sessions[sessionId];
  }

  /** Every session currently attached to a 主线 in this workspace. */
  listBinds(
    workspaceId: string,
  ): ReadonlyArray<{ readonly sessionId: string } & SessionThreadBind> {
    return Object.entries(this.load(workspaceId).sessions).map(([sessionId, bind]) => ({
      sessionId,
      ...bind,
    }));
  }

  upsert(
    workspaceId: string,
    input: { readonly id?: string; readonly title: string; readonly brief?: string },
  ): WorkspaceThread | undefined {
    const title = clip(input.title, THREAD_TITLE_MAX);
    if (!title) return undefined;
    const brief = clip(input.brief ?? "", THREAD_BRIEF_MAX);
    const doc = this.load(workspaceId);
    const id = input.id?.trim();
    const now = Date.now();
    // Explicit write — even title「会话」is a real chrome name after upsert.
    const next: WorkspaceThread = {
      id: id && ID_RE.test(id) ? id : mintId(),
      title,
      brief,
      updatedAt: now,
      placeholder: false,
    };
    if (id) {
      if (!ID_RE.test(id)) return undefined;
      const index = doc.threads.findIndex((row) => row.id === id);
      const threads =
        index === -1
          ? [...doc.threads, next]
          : doc.threads.map((row, i) => (i === index ? next : row));
      this.save(workspaceId, { ...doc, threads });
      return next;
    }
    this.save(workspaceId, { ...doc, threads: [...doc.threads, next] });
    return next;
  }

  switchTo(
    workspaceId: string,
    sessionId: string,
    threadId: string,
  ): SessionThreadBind | undefined {
    const doc = this.load(workspaceId);
    if (!doc.threads.some((row) => row.id === threadId)) return undefined;
    const prev = doc.sessions[sessionId];
    const next: SessionThreadBind = {
      threadId,
      ...(prev?.sideline ? { sideline: prev.sideline } : {}),
    };
    this.save(workspaceId, {
      ...doc,
      sessions: { ...doc.sessions, [sessionId]: next },
    });
    return next;
  }

  /** Child sessions stay off the 主线 catalog. */
  unbind(workspaceId: string, sessionId: string): boolean {
    const doc = this.load(workspaceId);
    if (!(sessionId in doc.sessions)) return false;
    const sessions = { ...doc.sessions };
    delete sessions[sessionId];
    this.save(workspaceId, { ...doc, sessions });
    return true;
  }

  /** Drop a 主线 and every session bind pointing at it. */
  remove(workspaceId: string, threadId: string): boolean {
    const doc = this.load(workspaceId);
    if (!doc.threads.some((row) => row.id === threadId)) return false;
    const threads = doc.threads.filter((row) => row.id !== threadId);
    const sessions: Record<string, SessionThreadBind> = {};
    for (const [sessionId, bind] of Object.entries(doc.sessions)) {
      if (bind.threadId !== threadId) sessions[sessionId] = bind;
    }
    this.save(workspaceId, { ...doc, threads, sessions });
    return true;
  }

  /**
   * Write 支线 and/or durable presence emotion onto the session bind.
   * @param sideline - Caption under the session name (`""` keeps prior; `null` clears).
   * @param presence - `emotionId` sets mood; `null` clears durable mood only.
   */
  setSideline(
    workspaceId: string,
    sessionId: string,
    sideline: string | null,
    presence?: { readonly emotionId?: string | null },
  ): SessionThreadBind | undefined {
    const doc = this.load(workspaceId);
    let prev = doc.sessions[sessionId];
    let threads = doc.threads;
    // presence_set tips are the product 支线. Without a prior thread_* bind the
    // old path no-oped, so chrome fell back to sticky presence.tips and vanished
    // when the Overview TTL expired — floor bubble / sidebar lost the caption.
    if (!prev) {
      const minted: WorkspaceThread = {
        id: mintId(),
        title: PLACEHOLDER_THREAD_TITLE,
        brief: "",
        updatedAt: Date.now(),
        placeholder: true,
      };
      threads = [...threads, minted];
      prev = { threadId: minted.id };
    }
    const nextSideline =
      sideline === null
        ? undefined
        : clipSideline(sideline, SIDELINE_MAX) || prev.sideline;
    let emotionId = prev.emotionId;
    let presenceAt = prev.presenceAt;
    if (presence && "emotionId" in presence) {
      if (presence.emotionId === null || presence.emotionId === "") {
        emotionId = undefined;
        presenceAt = undefined;
      } else if (typeof presence.emotionId === "string") {
        emotionId = presence.emotionId.trim().slice(0, 16);
        presenceAt = Date.now();
      }
    }
    const next: SessionThreadBind = {
      threadId: prev.threadId,
      ...(nextSideline ? { sideline: nextSideline } : {}),
      ...(emotionId ? { emotionId, ...(presenceAt !== undefined ? { presenceAt } : {}) } : {}),
    };
    this.save(workspaceId, {
      ...doc,
      threads,
      sessions: { ...doc.sessions, [sessionId]: next },
    });
    return next;
  }
}
