/**
 * Native Host sidebar HTTP surface (`/sidebar/*`).
 * Product client: `xrkh-better-sidebar` (kind: client). Not a dsh-compat path.
 */
import { createReadStream, existsSync, statSync } from "node:fs";
import { mkdir, opendir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readBody, sendJson } from "../http-json.js";
import {
  gitBranches,
  gitCherryPick,
  gitCheckout,
  gitCommit,
  gitCommitDiff,
  gitDiff,
  gitDiscard,
  gitLog,
  gitRevert,
  gitStage,
  gitStatus,
  gitUnstage,
  gitWorktrees,
  resolveGitWorktree,
} from "./sidebar-git.js";
import {
  loadSidebarPrefs,
  saveSidebarPrefs,
} from "./sidebar-prefs-store.js";
import { probeBrowserUrl } from "./sidebar-browser.js";
import { handleSidebarHtml } from "./sidebar-html.js";
import { mediaTypeForPath } from "./sidebar-media-type.js";
import {
  OfficeToPdfError,
  createSofficeOfficeToPdfProvider,
  officePreviewExtension,
  type OfficeToPdfProvider,
} from "./office-to-pdf.js";
import { attachmentContentDisposition } from "../content-disposition.js";

import { isDirectLoopbackRemote } from "@xrkseek/im-gateway-contract";
import type { SidebarFaceBridge } from "./sidebar-face-bridge.js";
import type {
  PolicyEngine,
  PolicyWireError,
  PolicyWireDetails,
} from "@xrkseek/policy";
import {
  enforceSidebarPolicy,
  type SidebarPolicyAskResolver,
} from "./sidebar-policy.js";

/** Optional Host registries for agent-opens / agent-terminals (Host inject). */
export interface SidebarAgentRegistries {
  readonly closeAgentPty?: (uuid: string) => boolean;
}

export interface SidebarHostOptions {
  /** Resolve session workspace cwd (Face). */
  readonly resolveSessionCwd?: (sessionId: string) => string | undefined;
  /** Fallback when session unknown. */
  readonly defaultCwd?: string;
  readonly xrkHome?: string;
  /** Face inject: open.external · jobs · subagents.live · rewind. */
  readonly sidebarFace?: SidebarFaceBridge;
  /** Installed client plugins dir (chunk staging for `/sidebar/bundle`). */
  readonly pluginsDir?: string;
  /**
   * Host policy engine (`host.open` · `sidebar.embed` · `sidebar.fs`
   * · `office.connect`).
   * When omitted, the product default engine applies (`createDefaultPolicyEngine`
   * — e.g. `office.connect` deny); cwd sandbox remains the hard fence.
   */
  readonly policy?: PolicyEngine;
  /**
   * Approval seam for policy `ask` (Face broker / Host UI).
   * Absent → `ask` returns `policy-ask` (not hard-mapped to deny).
   */
  readonly resolvePolicyAsk?: SidebarPolicyAskResolver;
  /** Agent PTY close for `POST /sidebar/api/agent-pty.close`. */
  readonly agentRegistries?: SidebarAgentRegistries;
  /**
   * Fired after a successful `settings.update` that mutates the prefs doc.
   * Host uses this to rebuild agents when agent-open / agent-terminal gates flip.
   */
  readonly onPrefsChanged?: (
    value: Record<string, unknown>,
    patch: Record<string, unknown>,
  ) => void;
  /**
   * Office→PDF for sidebar preview (`/sidebar/file?preview=pdf`).
   * Omitted → `soffice` when installed; never used by `read_file`.
   */
  readonly officeToPdf?: OfficeToPdfProvider;
}

/** NUL / high ratio of non-text bytes → treat as binary for editor routing. */
function looksBinary(buf: Buffer): boolean {
  const n = Math.min(buf.byteLength, 8000);
  if (n === 0) return false;
  let weird = 0;
  for (let i = 0; i < n; i += 1) {
    const b = buf[i]!;
    if (b === 0) return true;
    if (b < 7 || (b > 13 && b < 32)) weird += 1;
  }
  return weird / n > 0.3;
}

function ok(value: unknown): unknown {
  return { ok: true, value };
}

function fail(
  code: string,
  message: string,
  details?: PolicyWireDetails | Record<string, unknown>,
): unknown {
  return {
    ok: false,
    error: {
      code,
      message,
      ...(details ? { details } : {}),
    },
  };
}

function policyFail(denied: PolicyWireError): unknown {
  return fail(denied.code, denied.message, denied.details);
}

/** True when `target` is `root` or a path under it (after resolve). */
function isPathInside(root: string, target: string): boolean {
  const r = path.resolve(root);
  const t = path.resolve(target);
  // Windows drives / tools often disagree on casing (`C:\` vs `c:\`); a
  // case-sensitive prefix check then marks in-workspace files as missing.
  if (process.platform === "win32") {
    const rl = r.toLowerCase();
    const tl = t.toLowerCase();
    return tl === rl || tl.startsWith(`${rl}\\`);
  }
  return t === r || t.startsWith(r + path.sep);
}

/** Drive root / filesystem root (`C:\`, `/`) — never accept as cwd override. */
function isFsRoot(p: string): boolean {
  const r = path.resolve(p);
  return path.dirname(r) === r;
}

/**
 * Session workspace root (Face map or Host default). Client `cwd` overrides
 * must stay related to this fence — a bare `path.resolve(override)` would
 * let `fs.write` / `fs.delete` retarget any directory on the machine.
 */
function resolveSessionBaseCwd(
  options: SidebarHostOptions,
  sessionId: string | undefined,
): string {
  if (sessionId && options.resolveSessionCwd) {
    const mapped = options.resolveSessionCwd(sessionId);
    if (mapped) return path.resolve(mapped);
  }
  return path.resolve(options.defaultCwd ?? process.cwd());
}

/**
 * Resolve the effective workspace root for one sidebar RPC.
 * Override rules (local Host, same trust as the agent, still fenced):
 * - under the session cwd (subdir browse) → accept
 * - ancestor of the session cwd that is not a filesystem root (repo root
 *   from a nested worktree) → accept
 * - otherwise → ignore override and keep the session base
 */
function resolveCwd(
  options: SidebarHostOptions,
  sessionId: string | undefined,
  override?: string,
): string {
  const base = resolveSessionBaseCwd(options, sessionId);
  if (typeof override !== "string" || !override.trim()) return base;
  const next = path.resolve(override.trim());
  if (isPathInside(base, next)) return next;
  if (!isFsRoot(next) && isPathInside(next, base)) return next;
  return base;
}

function safeJoin(root: string, rel: string): string | undefined {
  const target = path.resolve(root, rel);
  if (!isPathInside(root, target)) return undefined;
  return target;
}

/**
 * Resolve a caller path inside the session workspace (mutations / explorer).
 * Absolute paths still must stay under `cwd` — a bare `path.resolve` would
 * otherwise let `fs.write` / `fs.mkdir` / `fs.delete` escape the fence.
 */
function resolveWorkspacePath(
  cwd: string,
  raw: string,
): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const abs = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(cwd, trimmed);
  if (!isPathInside(cwd, abs)) return undefined;
  return abs;
}

/**
 * Writable path for `fs.write`: relative paths use the effective explorer
 * `cwd`; absolute editor tabs (chat wake) fence against the **session** root
 * so a nested explorer override cannot block Ctrl+S / checkmark save.
 */
function resolveWritablePath(
  sessionBase: string,
  cwd: string,
  raw: string,
): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (path.isAbsolute(trimmed)) {
    const abs = path.resolve(trimmed);
    return isPathInside(sessionBase, abs) ? abs : undefined;
  }
  return resolveWorkspacePath(cwd, trimmed);
}

/** Typed outcome for read-only path resolution (preview / editor). */
type ReadablePathResult =
  | { readonly ok: true; readonly abs: string }
  | {
      readonly ok: false;
      readonly code: "empty" | "outside-fence" | "not-found";
      readonly message: string;
    };

/**
 * Resolve a path for read-only preview (`fs.read` / `fs.stat` / editor stats).
 *
 * Absolute paths outside the session cwd are allowed only for **direct**
 * loopback peers (local desktop — not Desktop share / tunnel hops that dial
 * Host on 127). Host public chain runs the PIN gate before `/sidebar/*`.
 * Relative paths always stay under the session cwd fence.
 */
function resolveReadablePath(
  cwd: string,
  raw: string,
  allowAbsoluteOutside: boolean,
): ReadablePathResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, code: "empty", message: "path required" };
  }
  if (path.isAbsolute(trimmed)) {
    const abs = path.resolve(trimmed);
    if (isPathInside(cwd, abs) || allowAbsoluteOutside) {
      return { ok: true, abs };
    }
    return {
      ok: false,
      code: "outside-fence",
      message: "path escapes workspace",
    };
  }
  const inside = resolveWorkspacePath(cwd, trimmed);
  if (!inside) {
    return {
      ok: false,
      code: "outside-fence",
      message: "path escapes workspace",
    };
  }
  return { ok: true, abs: inside };
}

/** http(s) only for `open.external` URL action — blocks file:/custom schemes. */
function isSafeExternalOpenUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Prefer `worktree` / `repoRoot` from better-sidebar git payloads.
 * `repoRoot` must stay under (or be an ancestor of) the session cwd fence —
 * same rule as {@link resolveCwd} — so git RPCs cannot retarget arbitrary paths.
 */
function resolveSidebarGitCwd(
  sessionCwd: string,
  payload: Record<string, unknown>,
): string {
  let repoRoot = sessionCwd;
  if (typeof payload.repoRoot === "string" && payload.repoRoot.trim()) {
    const next = path.resolve(payload.repoRoot.trim());
    if (isPathInside(sessionCwd, next) || (!isFsRoot(next) && isPathInside(next, sessionCwd))) {
      repoRoot = next;
    }
  }
  const worktree =
    typeof payload.worktree === "string" ? payload.worktree.trim() : "";
  if (!worktree) return repoRoot;
  return resolveGitWorktree(repoRoot, worktree);
}

async function listTree(
  absDir: string,
): Promise<{ entries: Array<Record<string, unknown>> }> {
  const entries: Array<Record<string, unknown>> = [];
  if (!existsSync(absDir)) return { entries };
  const dir = await opendir(absDir);
  for await (const dent of dir) {
    const full = path.join(absDir, dent.name);
    let isDir = dent.isDirectory();
    let isSymlink = dent.isSymbolicLink();
    let broken = false;
    // Size / mtime ride the same statSync the sort already needs — the first-party
    // workbench shows them, and extra fields stay backward compatible for DSH clients.
    let size: number | undefined;
    let mtimeMs: number | undefined;
    try {
      const st = statSync(full);
      isDir = st.isDirectory();
      isSymlink = st.isSymbolicLink();
      if (st.isFile()) {
        size = st.size;
        mtimeMs = st.mtimeMs;
      }
    } catch {
      broken = true;
    }
    entries.push({
      name: dent.name,
      path: full,
      isDir,
      ...(isSymlink ? { isSymlink: true } : {}),
      ...(dent.name.startsWith(".") ? { hidden: true } : {}),
      ...(broken ? { broken: true } : {}),
      ...(size !== undefined ? { size } : {}),
      ...(mtimeMs !== undefined ? { mtimeMs } : {}),
    });
  }
  entries.sort((a, b) => {
    if (Boolean(a.isDir) !== Boolean(b.isDir)) return a.isDir ? -1 : 1;
    return String(a.name).localeCompare(String(b.name));
  });
  return { entries };
}

async function searchFiles(
  root: string,
  query: string,
  limit = 200,
): Promise<{ matches: string[]; truncated: boolean }> {
  const needle = query.trim().toLowerCase();
  if (!needle || !existsSync(root)) {
    return { matches: [], truncated: false };
  }
  const rootResolved = path.resolve(root);
  const matches: string[] = [];
  const queue = [rootResolved];
  let truncated = false;
  while (queue.length > 0 && matches.length < limit) {
    const dir = queue.shift()!;
    let handle;
    try {
      handle = await opendir(dir);
    } catch {
      continue;
    }
    for await (const dent of handle) {
      if (matches.length >= limit) {
        truncated = true;
        break;
      }
      const full = path.join(dir, dent.name);
      if (dent.name.toLowerCase().includes(needle)) {
        const rel = path.relative(rootResolved, full).replace(/\\/g, "/");
        matches.push(rel.startsWith("/") ? rel.slice(1) : rel);
      }
      if (dent.isDirectory()) queue.push(full);
    }
  }
  if (queue.length > 0) truncated = true;
  return { matches, truncated };
}

async function dispatchMethod(
  method: string,
  payload: Record<string, unknown>,
  options: SidebarHostOptions,
  allowAbsoluteOutsideRead: boolean,
): Promise<unknown> {
  const sessionId =
    typeof payload.sessionId === "string" ? payload.sessionId : undefined;
  const cwdOverride =
    typeof payload.cwd === "string" ? payload.cwd : undefined;
  const cwd = resolveCwd(options, sessionId, cwdOverride);

  switch (method) {
    case "session.cwd":
      return ok({ cwd });
    case "fs.tree": {
      const rel =
        typeof payload.path === "string" && payload.path.trim()
          ? payload.path.trim()
          : cwd;
      const abs = resolveWorkspacePath(cwd, rel) ?? (rel === cwd ? path.resolve(cwd) : undefined);
      if (!abs) return fail("path", "path escapes workspace");
      return ok(await listTree(abs));
    }
    case "fs.search": {
      const query = typeof payload.query === "string" ? payload.query : "";
      const rel =
        typeof payload.path === "string" && payload.path.trim()
          ? payload.path.trim()
          : cwd;
      const abs = resolveWorkspacePath(cwd, rel) ?? (rel === cwd ? path.resolve(cwd) : undefined);
      if (!abs) return fail("path", "path escapes workspace");
      const limit =
        typeof payload.limit === "number" && payload.limit > 0
          ? Math.min(payload.limit, 500)
          : 200;
      return ok(await searchFiles(abs, query, limit));
    }
    case "fs.read": {
      const rel = typeof payload.path === "string" ? payload.path : "";
      const resolved = resolveReadablePath(cwd, rel, allowAbsoluteOutsideRead);
      if (!resolved.ok) {
        return fail(
          resolved.code === "outside-fence" ? "path" : resolved.code,
          resolved.message,
        );
      }
      if (!existsSync(resolved.abs)) {
        return fail("not-found", "file missing");
      }
      // better-sidebar TextEditor expects `{ kind: "text"|"binary", content?, head?, truncated }`.
      // Returning only `{ content }` leaves `kind !== "text"` → empty editor pane.
      const buf = await readFile(resolved.abs);
      const truncated = buf.byteLength > 2_000_000;
      const slice = truncated ? buf.subarray(0, 2_000_000) : buf;
      if (looksBinary(slice)) {
        return ok({
          kind: "binary",
          truncated,
          head: slice.subarray(0, Math.min(512, slice.byteLength)).toString("base64"),
        });
      }
      return ok({
        kind: "text",
        content: slice.toString("utf8"),
        truncated,
      });
    }
    case "fs.write": {
      const rel = typeof payload.path === "string" ? payload.path : "";
      const abs = resolveWritablePath(
        resolveSessionBaseCwd(options, sessionId),
        cwd,
        rel,
      );
      if (!abs) return fail("path", "path escapes workspace");
      const content =
        typeof payload.content === "string" ? payload.content : "";
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, content, "utf8");
      return ok({ written: true });
    }
    case "fs.mkdir": {
      const rel = typeof payload.path === "string" ? payload.path : "";
      const abs = resolveWorkspacePath(cwd, rel);
      if (!abs) return fail("path", "path escapes workspace");
      await mkdir(abs, { recursive: payload.recursive !== false });
      return ok({ created: true, path: abs });
    }
    case "fs.delete": {
      const rel = typeof payload.path === "string" ? payload.path : "";
      const abs = resolveWorkspacePath(cwd, rel);
      if (!abs || !existsSync(abs)) return fail("not-found", "path missing");
      // Never delete the workspace root itself (explorer "delete" on cwd).
      if (path.resolve(abs) === path.resolve(cwd)) {
        return fail("bad-request", "refusing to delete workspace root");
      }
      // Files and directories: explorers expect recursive folder delete after
      // the client confirm dialog. `unlink` alone throws EISDIR on folders.
      await rm(abs, { recursive: true, force: true });
      return ok({ deleted: true });
    }
    case "fs.stat": {
      const rel = typeof payload.path === "string" ? payload.path : "";
      const resolved = resolveReadablePath(cwd, rel, allowAbsoluteOutsideRead);
      if (!resolved.ok) {
        return fail(
          resolved.code === "outside-fence" ? "path" : resolved.code,
          resolved.message,
        );
      }
      if (!existsSync(resolved.abs)) {
        return fail("not-found", "path missing");
      }
      const st = statSync(resolved.abs);
      return ok({
        path: resolved.abs,
        isDir: st.isDirectory(),
        isFile: st.isFile(),
        size: st.size,
        mtimeMs: st.mtimeMs,
      });
    }
    case "fs.watch.sync": {
      // Mobile / proot often cannot hold native directory watchers. Report
      // every requested level as `unwatched` so the client stays on its
      // degraded listing cadence (and still refreshes after mkdir/delete).
      const dirsRaw = payload.dirs;
      const dirs = Array.isArray(dirsRaw)
        ? dirsRaw
            .filter((row): row is string => typeof row === "string" && row.trim() !== "")
            .slice(0, 64)
        : [];
      const since =
        typeof payload.since === "number" && Number.isFinite(payload.since)
          ? Math.max(0, Math.floor(payload.since))
          : 0;
      const unwatched: string[] = [];
      for (const dir of dirs) {
        const abs = resolveWorkspacePath(cwd, dir);
        if (!abs) continue;
        unwatched.push(dir);
      }
      return ok({
        changed: [],
        seq: since + 1,
        missed: false,
        unwatched,
      });
    }
    case "fs.tree.batch": {
      const pathsRaw = payload.paths;
      const paths = Array.isArray(pathsRaw)
        ? pathsRaw
            .filter((row): row is string => typeof row === "string" && row.trim() !== "")
            .slice(0, 64)
        : [];
      const statPathsRaw = payload.statPaths;
      const statPaths = Array.isArray(statPathsRaw)
        ? statPathsRaw
            .filter((row): row is string => typeof row === "string" && row.trim() !== "")
            .slice(0, 32)
        : [];
      const listings = await Promise.all(
        paths.map(async (raw) => {
          const abs = resolveWorkspacePath(cwd, raw);
          if (!abs) {
            return { path: raw, error: "path escapes workspace" };
          }
          try {
            const listing = await listTree(abs);
            return {
              path: raw,
              entries: listing.entries,
              truncated: false,
            };
          } catch (err) {
            return {
              path: raw,
              error: err instanceof Error ? err.message : String(err),
            };
          }
        }),
      );
      const stats: Array<{ path: string; mtimeMs: number; size: number }> = [];
      for (const raw of statPaths) {
        // Open editor tabs may point outside the session cwd (chat wake).
        const resolved = resolveReadablePath(
          cwd,
          raw,
          allowAbsoluteOutsideRead,
        );
        if (!resolved.ok || !existsSync(resolved.abs)) continue;
        try {
          const info = await stat(resolved.abs);
          stats.push({ path: raw, mtimeMs: info.mtimeMs, size: info.size });
        } catch {
          /* skip vanished paths */
        }
      }
      return ok({ listings, stats });
    }
    case "ping":
      return ok({ pong: true, adapter: "xrk-dsh-compat" });
    case "settings.get": {
      const row = loadSidebarPrefs(options.xrkHome);
      return ok({
        value: row.value,
        revision: row.revision,
        externalDisable: false,
      });
    }
    case "settings.update": {
      const row = loadSidebarPrefs(options.xrkHome);
      const patch =
        payload.patch && typeof payload.patch === "object"
          ? (payload.patch as Record<string, unknown>)
          : {};
      const value = { ...row.value, ...patch };
      const revision = row.revision + 1;
      saveSidebarPrefs(options.xrkHome, value, revision);
      options.onPrefsChanged?.(value, patch);
      return ok({ value, revision });
    }
    case "shell.get":
      return ok({
        shell: process.env.ComSpec || process.env.SHELL || "cmd.exe",
        displayName: "system",
      });
    case "git.worktrees": {
      // Same fence as resolveSidebarGitCwd — do not accept arbitrary repoRoot.
      const repoRoot = resolveSidebarGitCwd(cwd, payload);
      // Client expects a bare GitWorktree[].
      return ok(gitWorktrees(repoRoot));
    }
    case "git.status":
      return ok(gitStatus(resolveSidebarGitCwd(cwd, payload)));
    case "git.branch":
      return ok(gitBranches(resolveSidebarGitCwd(cwd, payload)));
    case "git.log": {
      const gitCwd = resolveSidebarGitCwd(cwd, payload);
      const limit =
        typeof payload.limit === "number" && payload.limit > 0
          ? payload.limit
          : typeof payload.count === "number" && payload.count > 0
            ? payload.count
            : 20;
      const skip =
        typeof payload.skip === "number" && payload.skip > 0
          ? payload.skip
          : 0;
      // Client expects a bare array.
      return ok(gitLog(gitCwd, limit, skip));
    }
    case "git.diff": {
      const filePath =
        typeof payload.path === "string" ? payload.path : undefined;
      return ok(
        gitDiff(
          resolveSidebarGitCwd(cwd, payload),
          filePath,
          payload.staged === true,
        ),
      );
    }
    case "git.commit-diff": {
      const hash = typeof payload.hash === "string" ? payload.hash : "";
      return ok(gitCommitDiff(resolveSidebarGitCwd(cwd, payload), hash));
    }
    case "git.stage": {
      const filePath =
        typeof payload.path === "string" ? payload.path : undefined;
      return ok(gitStage(resolveSidebarGitCwd(cwd, payload), filePath));
    }
    case "git.unstage": {
      const filePath =
        typeof payload.path === "string" ? payload.path : undefined;
      return ok(gitUnstage(resolveSidebarGitCwd(cwd, payload), filePath));
    }
    case "git.commit": {
      const message =
        typeof payload.message === "string" ? payload.message : "";
      return ok(gitCommit(resolveSidebarGitCwd(cwd, payload), message));
    }
    case "git.checkout": {
      const branch = typeof payload.branch === "string" ? payload.branch : "";
      return ok(gitCheckout(resolveSidebarGitCwd(cwd, payload), branch));
    }
    case "git.discard": {
      const filePath = typeof payload.path === "string" ? payload.path : "";
      return ok(gitDiscard(resolveSidebarGitCwd(cwd, payload), filePath));
    }
    case "git.revert": {
      const hash = typeof payload.hash === "string" ? payload.hash : "";
      return ok(gitRevert(resolveSidebarGitCwd(cwd, payload), hash));
    }
    case "git.cherry-pick": {
      const hash = typeof payload.hash === "string" ? payload.hash : "";
      return ok(gitCherryPick(resolveSidebarGitCwd(cwd, payload), hash));
    }
    case "terminal.deps":
      // Repair panel reads command/profile/note when WS closes with pty-deps-missing.
      return ok({
        ready: true,
        ok: true,
        adapter: "xrk-host-pty",
        platform: process.platform,
        profile: null,
        command: "pnpm add -D node-pty@1.2.0-beta.15",
        note: "XRK Host serves /sidebar/ws/terminal via node-pty when the package is installable.",
      });
    case "jobs.output": {
      const bridge = options.sidebarFace;
      const jobId =
        typeof payload.jobId === "string"
          ? payload.jobId
          : typeof payload.id === "string"
            ? payload.id
            : "";
      if (!bridge?.readJobOutput || !jobId) {
        return ok({ text: "", truncated: false });
      }
      return ok(bridge.readJobOutput(jobId));
    }
    case "jobs.kill": {
      const bridge = options.sidebarFace;
      const jobId =
        typeof payload.jobId === "string"
          ? payload.jobId
          : typeof payload.id === "string"
            ? payload.id
            : "";
      const reason =
        typeof payload.reason === "string" ? payload.reason : undefined;
      if (!bridge?.killJob || !jobId) {
        return ok({ ok: false, killed: false, reason: "no-background-job-host" });
      }
      return ok(await bridge.killJob(jobId, reason));
    }
    case "subagents.live": {
      const bridge = options.sidebarFace;
      const rootSessionId =
        typeof payload.rootSessionId === "string"
          ? payload.rootSessionId.trim()
          : "";
      if (!bridge?.listSubagentsLive || !rootSessionId) {
        return ok({ live: {} });
      }
      return ok(await bridge.listSubagentsLive(rootSessionId));
    }
    case "subagents.preview": {
      const bridge = options.sidebarFace;
      const rootSessionId =
        typeof payload.rootSessionId === "string"
          ? payload.rootSessionId.trim()
          : typeof payload.sessionId === "string"
            ? payload.sessionId.trim()
            : "";
      if (!bridge?.listSubagentPreviews || !rootSessionId) {
        return ok({ previews: [] });
      }
      return ok(await bridge.listSubagentPreviews(rootSessionId));
    }
    case "subagents.graph": {
      const bridge = options.sidebarFace;
      const rootSessionId =
        typeof payload.rootSessionId === "string"
          ? payload.rootSessionId.trim()
          : typeof payload.sessionId === "string"
            ? payload.sessionId.trim()
            : "";
      if (!bridge?.agentTeamGraph || !rootSessionId) {
        return ok({ nodes: [], edges: [] });
      }
      if (payload.op === "link") {
        const from = typeof payload.from === "string" ? payload.from : "";
        const to = typeof payload.to === "string" ? payload.to : "";
        const label = typeof payload.label === "string" ? payload.label : undefined;
        return ok(
          await bridge.agentTeamGraph(rootSessionId, {
            op: "link",
            from,
            to,
            ...(label !== undefined ? { label } : {}),
          }),
        );
      }
      if (payload.op === "unlink") {
        const from = typeof payload.from === "string" ? payload.from : "";
        const to = typeof payload.to === "string" ? payload.to : "";
        return ok(
          await bridge.agentTeamGraph(rootSessionId, {
            op: "unlink",
            from,
            to,
          }),
        );
      }
      if (payload.op === "role") {
        const nodeId =
          typeof payload.nodeId === "string"
            ? payload.nodeId
            : typeof payload.sessionId === "string"
              ? payload.sessionId
              : "";
        const role = typeof payload.role === "string" ? payload.role : undefined;
        return ok(
          await bridge.agentTeamGraph(rootSessionId, {
            op: "role",
            nodeId,
            ...(role !== undefined ? { role } : {}),
          }),
        );
      }
      if (payload.op === "remove") {
        const nodeId =
          typeof payload.nodeId === "string"
            ? payload.nodeId
            : typeof payload.sessionId === "string"
              ? payload.sessionId
              : "";
        return ok(
          await bridge.agentTeamGraph(rootSessionId, {
            op: "remove",
            nodeId,
          }),
        );
      }
      return ok(await bridge.agentTeamGraph(rootSessionId));
    }
    case "plan.preview": {
      const bridge = options.sidebarFace;
      const sid =
        typeof payload.sessionId === "string" ? payload.sessionId.trim() : "";
      if (!sid) {
        return fail("bad-request", "sessionId required");
      }
      if (!bridge?.getPlanPreview) {
        return ok({ active: false, pending: false });
      }
      return ok(await bridge.getPlanPreview(sid));
    }
    case "changes.ops": {
      const bridge = options.sidebarFace;
      const sid =
        typeof payload.sessionId === "string" ? payload.sessionId.trim() : "";
      if (!sid) {
        return fail("bad-request", "sessionId required");
      }
      const rawAfter = payload.afterSeq;
      if (
        rawAfter !== undefined &&
        (typeof rawAfter !== "number" ||
          !Number.isSafeInteger(rawAfter) ||
          rawAfter < 0)
      ) {
        return fail("bad-request", "afterSeq must be a non-negative integer");
      }
      // Absent cursor = whole window (floor -1 so seq 0 is not dropped).
      const afterSeq =
        typeof rawAfter === "number" ? rawAfter : -1;
      if (!bridge?.listChangesOps) {
        return ok({ events: [], lastSeq: Math.max(afterSeq, 0) });
      }
      return ok(bridge.listChangesOps(sid, afterSeq));
    }
    case "browser.probe": {
      const rawUrl =
        typeof payload.url === "string"
          ? payload.url
          : typeof payload.href === "string"
            ? payload.href
            : "";
      let scheme: string | undefined;
      try {
        if (rawUrl.trim()) scheme = new URL(rawUrl.trim()).protocol.replace(/:$/, "");
      } catch {
        scheme = undefined;
      }
      const denied = await enforceSidebarPolicy(
        options.policy,
        {
          kind: "sidebar.embed",
          url: rawUrl.trim() || rawUrl,
          ...(scheme ? { scheme } : {}),
        },
        {
          ...(options.resolvePolicyAsk
            ? { resolveAsk: options.resolvePolicyAsk }
            : {}),
          ...(sessionId ? { sessionId } : {}),
        },
      );
      if (denied) return policyFail(denied);
      return ok(await probeBrowserUrl(rawUrl));
    }
    case "pty.close":
    case "agent-pty.close": {
      const uuid =
        typeof payload.uuid === "string" ? payload.uuid.trim() : "";
      if (method === "agent-pty.close" && uuid) {
        const closed = options.agentRegistries?.closeAgentPty?.(uuid) ?? false;
        return ok({ closed });
      }
      // PTY lifecycle is WS-driven; explicit close is best-effort ack.
      return ok({ closed: true });
    }
    case "open.external": {
      const rawAction = payload.action;
      const action =
        rawAction === "url"
          ? "url"
          : rawAction === "open"
            ? "open"
            : "reveal";
      const pathValue =
        typeof payload.path === "string" ? payload.path : undefined;
      const urlValue = typeof payload.url === "string" ? payload.url : undefined;
      if (action === "url") {
        if (!urlValue?.trim() || !isSafeExternalOpenUrl(urlValue)) {
          return fail(
            "bad-url",
            "open.external url action requires an http(s) URL",
          );
        }
      }
      const bridge = options.sidebarFace;
      if (!bridge) {
        return fail("unavailable", "open.external requires XRK Host Face bridge");
      }
      const openAction = action === "url" ? "url" : "path";
      const denied = await enforceSidebarPolicy(
        options.policy,
        {
          kind: "host.open",
          action: openAction,
          ...(openAction === "url" && urlValue
            ? { target: urlValue }
            : pathValue
              ? { target: pathValue }
              : {}),
        },
        {
          ...(options.resolvePolicyAsk
            ? { resolveAsk: options.resolvePolicyAsk }
            : {}),
          ...(sessionId ? { sessionId } : {}),
        },
      );
      if (denied) return policyFail(denied);
      try {
        await bridge.openExternal({
          action,
          ...(pathValue !== undefined ? { path: pathValue } : {}),
          ...(urlValue !== undefined ? { url: urlValue } : {}),
        });
        return ok({ opened: true });
      } catch (err) {
        return fail(
          "open-failed",
          err instanceof Error ? err.message : String(err),
        );
      }
    }
    default:
      return fail(
        "unsupported",
        `sidebar method "${method}" is not implemented on XRK`,
      );
  }
}

export async function handleSidebarHost(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  options: SidebarHostOptions,
): Promise<boolean> {
  if (
    await handleSidebarHtml(req, res, pathname, {
      ...(options.resolveSessionCwd
        ? { resolveSessionCwd: options.resolveSessionCwd }
        : {}),
      ...(options.defaultCwd ? { defaultCwd: options.defaultCwd } : {}),
      ...(options.policy ? { policy: options.policy } : {}),
      ...(options.resolvePolicyAsk
        ? { resolvePolicyAsk: options.resolvePolicyAsk }
        : {}),
    })
  ) {
    return true;
  }

  if (pathname.startsWith("/sidebar/api/")) {
    if ((req.method ?? "GET").toUpperCase() !== "POST") {
      sendJson(res, 405, fail("method", "POST required"));
      return true;
    }
    const method = decodeURIComponent(pathname.slice("/sidebar/api/".length));
    const raw = await readBody(req);
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(raw || "{}") as Record<string, unknown>;
    } catch {
      sendJson(res, 400, fail("bad-request", "invalid JSON"));
      return true;
    }
    try {
      const allowOutside = isDirectLoopbackRemote({
        remoteAddress: req.socket.remoteAddress,
        shareProxyHeader: req.headers["x-xrk-desktop-share"],
        forwardedFor: req.headers["x-forwarded-for"],
      });
      const result = await dispatchMethod(
        method,
        payload,
        options,
        allowOutside,
      );
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(
        res,
        200,
        fail("http", err instanceof Error ? err.message : String(err)),
      );
    }
    return true;
  }

  if (pathname === "/sidebar/file") {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const sessionId = url.searchParams.get("sessionId") ?? undefined;
    const filePath = url.searchParams.get("path") ?? "";
    const cwdOverride = url.searchParams.get("cwd") ?? undefined;
    const cwd = resolveCwd(options, sessionId, cwdOverride ?? undefined);
    const allowOutside = isDirectLoopbackRemote({
      remoteAddress: req.socket.remoteAddress,
      shareProxyHeader: req.headers["x-xrk-desktop-share"],
      forwardedFor: req.headers["x-forwarded-for"],
    });
    const resolved = resolveReadablePath(cwd, filePath, allowOutside);
    if (!resolved.ok) {
      sendJson(
        res,
        resolved.code === "outside-fence" ? 403 : 404,
        fail(
          resolved.code === "outside-fence" ? "path" : resolved.code,
          resolved.message,
        ),
      );
      return true;
    }
    const abs = resolved.abs;
    if (!existsSync(abs)) {
      sendJson(res, 404, fail("not-found", "file missing"));
      return true;
    }
    const download = url.searchParams.get("download") === "1";
    const st = statSync(abs);
    if (!st.isFile()) {
      sendJson(res, 400, fail("not-file", "not a file"));
      return true;
    }
    if (
      url.searchParams.get("preview") === "pdf" &&
      officePreviewExtension(abs)
    ) {
      const provider = options.officeToPdf ?? createSofficeOfficeToPdfProvider();
      try {
        const converted = await provider.convert({ path: abs });
        const body = Buffer.from(converted.pdf);
        res.writeHead(200, {
          "content-type": "application/pdf",
          "content-length": body.byteLength,
          "cache-control": "no-cache",
          "x-content-type-options": "nosniff",
        });
        res.end(body);
      } catch (err) {
        const code = err instanceof OfficeToPdfError ? err.code : "failed";
        const message = err instanceof Error ? err.message : String(err);
        sendJson(res, code === "unavailable" ? 501 : 400, fail(code, message));
      }
      return true;
    }
    res.writeHead(200, {
      "content-type": mediaTypeForPath(abs),
      "content-length": st.size,
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
      ...(download
        ? {
            "content-disposition": attachmentContentDisposition(path.basename(abs)),
          }
        : {}),
    });
    createReadStream(abs).pipe(res);
    return true;
  }

  if (pathname === "/sidebar/upload") {
    if ((req.method ?? "GET").toUpperCase() !== "POST") {
      sendJson(res, 405, fail("method", "POST required"));
      return true;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const contentType = (req.headers["content-type"] ?? "").split(";")[0]?.trim();
    if (contentType === "application/octet-stream") {
      const sessionId = url.searchParams.get("sessionId") ?? undefined;
      const cwdOverride = url.searchParams.get("cwd") ?? undefined;
      const dir = url.searchParams.get("dir") ?? "";
      const relativePath = url.searchParams.get("relativePath") ?? "";
      const cwd = resolveCwd(options, sessionId, cwdOverride ?? undefined);
      const sessionBase = resolveSessionBaseCwd(options, sessionId);
      // Absolute dir must still sit under the session workspace fence.
      const baseDir = dir.trim()
        ? resolveWorkspacePath(cwd, dir) ??
          (path.isAbsolute(dir) && isPathInside(sessionBase, path.resolve(dir))
            ? path.resolve(dir)
            : undefined)
        : cwd;
      if (!baseDir || !isPathInside(sessionBase, baseDir)) {
        sendJson(res, 200, fail("path", "dir escapes workspace"));
        return true;
      }
      const rel = relativePath.replace(/^[/\\]+/, "");
      const abs = safeJoin(baseDir, rel);
      if (!abs || !isPathInside(sessionBase, abs)) {
        sendJson(res, 200, fail("path", "relativePath escapes workspace"));
        return true;
      }
      await mkdir(path.dirname(abs), { recursive: true });
      const chunks: Buffer[] = [];
      await new Promise<void>((resolve, reject) => {
        req.on("data", (c) => chunks.push(Buffer.from(c)));
        req.on("end", () => resolve());
        req.on("error", reject);
      });
      await writeFile(abs, Buffer.concat(chunks));
      sendJson(res, 200, ok({ uploaded: true, path: abs }));
      return true;
    }
    const raw = await readBody(req);
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(raw || "{}") as Record<string, unknown>;
    } catch {
      sendJson(res, 400, fail("bad-request", "invalid JSON"));
      return true;
    }
    const sessionId =
      typeof payload.sessionId === "string" ? payload.sessionId : undefined;
    const cwdOverride =
      typeof payload.cwd === "string" ? payload.cwd : undefined;
    const cwd = resolveCwd(options, sessionId, cwdOverride);
    const rel = typeof payload.path === "string" ? payload.path : "";
    const abs = resolveWritablePath(
      resolveSessionBaseCwd(options, sessionId),
      cwd,
      rel,
    );
    if (!abs) {
      sendJson(res, 200, fail("path", "path escapes workspace"));
      return true;
    }
    const content =
      typeof payload.content === "string"
        ? payload.content
        : typeof payload.data === "string"
          ? Buffer.from(payload.data, "base64").toString("utf8")
          : "";
    await writeFile(abs, content, "utf8");
    sendJson(res, 200, ok({ uploaded: true, path: abs }));
    return true;
  }

  return false;
}
