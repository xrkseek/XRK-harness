/**
 * Settings standing overlays beyond the fixed product / vendor trees.
 *
 * Each entry is a **relative** folder with the same standing shape as `.xrk`
 * (`AGENTS.md`, `skills/`, …). `scope` picks the base:
 * - `workspace` → `{workspaceRoot}/{path}`
 * - `home` → `{os.homedir()}/{path}` (industry axis; never remapped by XRK_HOME)
 *
 * Home scope also accepts absolute paths **under** the OS home (e.g. a Desktop
 * folder) and rewrites them to the relative form. Outside-home absolutes are
 * rejected — overlays stay portable across machines / XRK_HOME remaps.
 *
 * Legacy Settings `extraWorkspaceRoots: string[]` still resolves as
 * workspace-scoped entries via {@link coalesceExtraStandingRoots}.
 */

import { homedir } from "node:os";
import path from "node:path";
import { HOME_PRODUCT_INSTRUCTION_FINGERPRINT_MARKERS } from "./inject-sources.js";

/** Where an extra standing root is resolved from. Extensible later (e.g. xrk-home). */
export type ExtraStandingRootScope = "home" | "workspace";

/** One user-declared standing overlay. */
export interface ExtraStandingRoot {
  readonly scope: ExtraStandingRootScope;
  /** Relative path under the scope base (posix `/`, no `..`). */
  readonly path: string;
}

/** Options for home-scoped absolute → relative rewrite. */
export interface NormalizeExtraStandingRootOptions {
  /** OS home for absolute-path relativization (tests / Host override). */
  readonly homeDir?: string;
}

/** Reserved — product standing still uses `productDir` / `{XRK_HOME}`. */
const RESERVED = new Set(["", ".", ".xrk"]);

const SCOPES = new Set<ExtraStandingRootScope>(["home", "workspace"]);

function looksAbsolutePath(s: string): boolean {
  return path.isAbsolute(s)
    || path.win32.isAbsolute(s)
    || (s.includes(":") && /^[a-zA-Z]:/.test(s));
}

/**
 * Normalize one relative path segment list (shared by both scopes).
 * Absolute / `~` inputs are rejected here — use {@link relativizeUnderHome}
 * first for home-scoped drafts.
 * @returns trimmed relative path, or `undefined` when rejected.
 */
export function normalizeExtraStandingRelativePath(
  raw: unknown,
): string | undefined {
  if (typeof raw !== "string") return undefined;
  let s = raw.trim().replace(/\\/g, "/");
  while (s.startsWith("./")) s = s.slice(2);
  s = s.replace(/\/+/g, "/").replace(/\/$/, "");
  if (!s || RESERVED.has(s.toLowerCase())) return undefined;
  if (s.startsWith("~")) return undefined;
  if (looksAbsolutePath(s)) return undefined;
  const parts = s.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return undefined;
  return s;
}

/**
 * Turn a home-scoped draft into a relative path under OS home.
 * Accepts `Desktop/foo`, `~/Desktop/foo`, and absolute paths under `homeDir`.
 * @returns relative posix path, or `undefined` when outside home / invalid.
 */
export function relativizeUnderHome(
  raw: unknown,
  homeDir: string = homedir(),
): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  let s = trimmed.replace(/\\/g, "/");
  if (s === "~") return undefined;
  if (s.startsWith("~/")) s = s.slice(2);

  if (looksAbsolutePath(trimmed) || looksAbsolutePath(s)) {
    const abs = path.resolve(trimmed);
    const homeAbs = path.resolve(homeDir);
    const absKey = abs.replace(/\\/g, "/");
    const homeKey = homeAbs.replace(/\\/g, "/");
    if (absKey.toLowerCase() === homeKey.toLowerCase()) return undefined;
    const prefix = homeKey.endsWith("/") ? homeKey : `${homeKey}/`;
    if (!absKey.toLowerCase().startsWith(prefix.toLowerCase())) {
      return undefined;
    }
    s = absKey.slice(prefix.length);
  }

  return normalizeExtraStandingRelativePath(s);
}

/**
 * @deprecated Prefer {@link normalizeExtraStandingRelativePath}. Same rules
 * (workspace-relative only historically).
 */
export function normalizeExtraWorkspaceRoot(
  raw: unknown,
): string | undefined {
  return normalizeExtraStandingRelativePath(raw);
}

/** Stable identity for dedupe / UI keys. */
export function extraStandingRootKey(root: ExtraStandingRoot): string {
  return `${root.scope}:${root.path.toLowerCase()}`;
}

/**
 * Normalize one Settings object `{ scope, path }` (or legacy bare string =
 * workspace). Home scope rewrites absolute-under-home paths to relative.
 */
export function normalizeExtraStandingRoot(
  raw: unknown,
  options?: NormalizeExtraStandingRootOptions,
): ExtraStandingRoot | undefined {
  if (typeof raw === "string") {
    const p = normalizeExtraStandingRelativePath(raw);
    return p === undefined ? undefined : { scope: "workspace", path: p };
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const rec = raw as Record<string, unknown>;
  const scopeRaw = rec.scope;
  if (typeof scopeRaw !== "string" || !SCOPES.has(scopeRaw as ExtraStandingRootScope)) {
    return undefined;
  }
  const scope = scopeRaw as ExtraStandingRootScope;
  const p = scope === "home"
    ? relativizeUnderHome(rec.path, options?.homeDir ?? homedir())
    : normalizeExtraStandingRelativePath(rec.path);
  if (p === undefined) return undefined;
  return { scope, path: p };
}

/**
 * Parse Settings `extraStandingRoots` array: keep valid unique roots in order.
 */
export function resolveExtraStandingRoots(
  raw: unknown,
  options?: NormalizeExtraStandingRootOptions,
): readonly ExtraStandingRoot[] {
  if (!Array.isArray(raw)) return [];
  const out: ExtraStandingRoot[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const n = normalizeExtraStandingRoot(item, options);
    if (n === undefined) continue;
    const key = extraStandingRootKey(n);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(n);
  }
  return out;
}

/**
 * Parse legacy Settings `extraWorkspaceRoots: string[]`.
 */
export function resolveExtraWorkspaceRoots(
  raw: unknown,
): readonly string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const n = normalizeExtraStandingRelativePath(item);
    if (n === undefined) continue;
    const key = n.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(n);
  }
  return out;
}

/**
 * Merge tagged roots with legacy workspace-only strings (legacy after tagged,
 * skipped when the same workspace path already appears).
 */
export function coalesceExtraStandingRoots(options: {
  readonly extraStandingRoots?: unknown;
  readonly extraWorkspaceRoots?: unknown;
  readonly homeDir?: string;
}): readonly ExtraStandingRoot[] {
  const tagged = resolveExtraStandingRoots(options.extraStandingRoots, {
    ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
  });
  const legacy = resolveExtraWorkspaceRoots(options.extraWorkspaceRoots);
  if (legacy.length === 0) return tagged;
  const seen = new Set(tagged.map(extraStandingRootKey));
  const out = [...tagged];
  for (const pathRel of legacy) {
    const next: ExtraStandingRoot = { scope: "workspace", path: pathRel };
    const key = extraStandingRootKey(next);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(next);
  }
  return out;
}

/** Workspace-scoped paths only (legacy call sites / Face convenience). */
export function workspacePathsOf(
  roots: readonly ExtraStandingRoot[],
): readonly string[] {
  return roots.filter((r) => r.scope === "workspace").map((r) => r.path);
}

/** Home-scoped paths only. */
export function homePathsOf(
  roots: readonly ExtraStandingRoot[],
): readonly string[] {
  return roots.filter((r) => r.scope === "home").map((r) => r.path);
}

/** Fingerprint markers under one relative standing root. */
export function fingerprintMarkersForExtraRoot(
  relRoot: string,
): readonly string[] {
  const prefix = relRoot.replace(/\/$/, "");
  return HOME_PRODUCT_INSTRUCTION_FINGERPRINT_MARKERS.map(
    (m) => `${prefix}/${m}`,
  );
}
