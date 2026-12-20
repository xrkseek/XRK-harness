/**
 * Sanitize Settings `permission.extraWritableRoots` before the fs / shell jail
 * (and Face mutate) consume them. Malformed entries must widen nothing.
 */

import path from "node:path";
import { expandHomePath } from "./home.js";

/**
 * Normalize one allowlist entry to an absolute dedicated directory, or
 * `undefined` when it must be dropped.
 *
 * Accepts `~/…` (expanded). Rejects empty, null bytes, relative paths, and
 * filesystem / drive roots (`/`, `C:\`).
 */
export function sanitizeExtraWritableRoot(
  entry: string,
  expandHome: (raw: string) => string = expandHomePath,
): string | undefined {
  const trimmed = entry.trim();
  if (trimmed === "" || trimmed.includes("\0")) return undefined;

  let expanded: string;
  try {
    expanded = expandHome(trimmed);
  } catch {
    return undefined;
  }
  if (!path.isAbsolute(expanded)) return undefined;

  let resolved: string;
  try {
    resolved = path.resolve(expanded);
  } catch {
    return undefined;
  }

  const parsed = path.parse(resolved);
  // Reject `/` / `C:\` — a root would unlock the whole volume under workspace-write.
  if (parsed.root === resolved || parsed.base === "") return undefined;

  return resolved;
}

/**
 * Clean a settings list into absolute dedicated roots (deduped, order kept).
 */
export function sanitizeExtraWritableRoots(
  roots: readonly unknown[],
  expandHome: (raw: string) => string = expandHomePath,
): readonly string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of roots) {
    if (typeof entry !== "string") continue;
    const cleaned = sanitizeExtraWritableRoot(entry, expandHome);
    if (cleaned === undefined || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}
