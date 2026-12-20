/**
 * Desktop product-home preference — stored **outside** `{XRK_HOME}` so the
 * path can relocate before Host boots (chicken-egg with settings.yaml).
 *
 * Priority for harness home: env `XRK_HOME` (aliases) > this pref > default.
 * Changing the pref requires a full Desktop restart. This module never copies
 * or deletes existing home trees — relocate is pointer-only.
 */

import { existsSync, lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** Pref filename under Electron userData (never under product home). */
export const PRODUCT_HOME_PREF_NAME = "product-home.json" as const;

export interface ProductHomePref {
  /** Absolute path to use as `{XRK_HOME}` when env is unset. */
  readonly path: string;
}

/** Why a candidate product-home path was rejected. */
export type ProductHomePathError =
  | "empty"
  | "relative"
  | "root"
  | "user-data"
  | "not-directory"
  | "too-long"
  | "invalid";

/** Pref file absolute path under Electron userData. */
export function productHomePrefPath(electronUserData: string): string {
  return path.join(path.resolve(electronUserData), PRODUCT_HOME_PREF_NAME);
}

/**
 * Expand a leading `~/` or `~\\` to the OS home. Leaves other paths alone.
 */
export function expandProductHomeInput(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

/**
 * Validate a user-entered product-home path before persisting.
 *
 * Safety: absolute only; reject drive/FS roots; reject nesting under Electron
 * userData (pref chicken-egg); reject existing non-directories. Does **not**
 * create the directory — Host / Desktop mkdir on next boot.
 *
 * @param raw - user draft (may include `~`)
 * @param electronUserData - Electron userData root (pref lives here)
 */
export function validateProductHomePath(
  raw: string,
  electronUserData: string,
): { ok: true; path: string } | { ok: false; error: ProductHomePathError } {
  const expanded = expandProductHomeInput(raw);
  if (expanded === "") return { ok: false, error: "empty" };
  // Null bytes truncate on some Win32 APIs — reject before resolve/persist.
  if (expanded.includes("\0") || raw.includes("\0")) {
    return { ok: false, error: "invalid" };
  }
  if (!path.isAbsolute(expanded)) return { ok: false, error: "relative" };

  let resolved: string;
  try {
    resolved = path.resolve(expanded);
  } catch {
    return { ok: false, error: "invalid" };
  }

  // Windows MAX_PATH soft ceiling; keep pref + nested sessions under control.
  if (resolved.length > 240) return { ok: false, error: "too-long" };

  const parsed = path.parse(resolved);
  // Reject `C:\` / `/` — product home must be a dedicated directory.
  if (parsed.root === resolved || parsed.base === "") {
    return { ok: false, error: "root" };
  }

  const userData = path.resolve(electronUserData);
  const relToUserData = path.relative(userData, resolved);
  if (
    relToUserData === ""
    || (!relToUserData.startsWith("..") && !path.isAbsolute(relToUserData))
  ) {
    // resolved is userData or a child of it — chicken-egg with the pref file.
    return { ok: false, error: "user-data" };
  }

  if (existsSync(resolved)) {
    try {
      const st = lstatSync(resolved);
      if (!st.isDirectory()) return { ok: false, error: "not-directory" };
    } catch {
      return { ok: false, error: "invalid" };
    }
  }

  return { ok: true, path: resolved };
}

/**
 * Read a durable product-home override. Returns undefined when missing /
 * invalid (caller falls through to default resolveXrkHome / dev home).
 */
export function readProductHomePref(
  prefFile: string,
): string | undefined {
  try {
    const raw = readFileSync(prefFile, "utf8");
    const parsed = JSON.parse(raw) as { path?: unknown };
    if (typeof parsed.path !== "string") return undefined;
    const trimmed = parsed.path.trim();
    if (!trimmed || trimmed.includes("\0")) return undefined;
    if (!path.isAbsolute(trimmed)) return undefined;
    const resolved = path.resolve(trimmed);
    const parts = path.parse(resolved);
    // Corrupt pref pointing at a drive root must not become XRK_HOME.
    if (parts.root === resolved || parts.base === "") return undefined;
    return resolved;
  } catch {
    return undefined;
  }
}

/**
 * Write or clear the product-home pref.
 * @param absolutePath - absolute directory already validated, or `null` to clear.
 */
export function writeProductHomePref(
  prefFile: string,
  absolutePath: string | null,
): void {
  const dir = path.dirname(prefFile);
  mkdirSync(dir, { recursive: true });
  if (absolutePath === null || absolutePath.trim() === "") {
    try {
      unlinkSync(prefFile);
    } catch {
      /* missing is fine */
    }
    return;
  }
  const resolved = path.resolve(absolutePath.trim());
  const body: ProductHomePref = { path: resolved };
  writeFileSync(prefFile, `${JSON.stringify(body, null, 2)}\n`, "utf8");
}
