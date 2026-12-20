/**
 * Session object-path allowlist (workspace-write / read-only overreach).
 * Entries are absolute file or directory paths — never tool names.
 */

import path from "node:path";
import {
  readSessionEvents,
  SessionLogOffset,
  type SessionStore,
} from "@xrkseek/core-session";

/**
 * Absolute dedicated path for a grant. Relative inputs still resolve against
 * cwd (session overreach), but drive / FS roots and null bytes never enter
 * the live writable-root union.
 */
function normalizeAllowlistedPath(userPath: string): string | undefined {
  const trimmed = userPath.trim();
  if (trimmed === "" || trimmed.includes("\0")) return undefined;
  let abs: string;
  try {
    abs = path.resolve(trimmed);
  } catch {
    return undefined;
  }
  const parsed = path.parse(abs);
  if (parsed.root === abs || parsed.base === "") return undefined;
  return abs;
}

export class SessionPathAllowlist {
  private readonly permanent = new Map<string, Set<string>>();
  private readonly once = new Map<string, Set<string>>();
  /** Child → parent for inherited allowlist views. */
  private readonly parentOf = new Map<string, string>();
  /** Log length already folded per session (avoids re-scanning on every open). */
  private readonly primedLen = new Map<string, number>();

  /** Link child so {@link list} includes the parent's permanent paths. */
  inherit(childSessionId: string, parentSessionId: string): void {
    if (childSessionId === parentSessionId) return;
    this.parentOf.set(childSessionId, parentSessionId);
  }

  /** Hydrate permanent entries from durable `path/allowlisted` events. */
  hydrate(store: SessionStore, sessionId: string): void {
    if (!store.has(sessionId)) return;
    // Only fold events appended since the last hydrate. `readEvents(from)` is a
    // slice over the resident log, so a second open pays O(new events) instead
    // of another O(log) walk (this runs on every open and every agent bind).
    //
    // The saved offset is a prefix length of the log this view last saw. A log
    // that got shorter behind us (evicted and re-read, archive move, repair
    // rewrite) leaves it past the end: `readEvents(from)` would return nothing
    // and every later `path/allowlisted` would be skipped for the rest of the
    // process, which reads to the user as "path is not allowlisted". Detect
    // that and fold from the top instead — the full-range read reuses the
    // resident array, so the probe costs a comparison, not a copy.
    const primed = this.primedLen.get(sessionId) ?? 0;
    const resident = readSessionEvents(store, sessionId).length;
    const from = primed <= resident ? primed : 0;
    const events = readSessionEvents(store, sessionId, SessionLogOffset(from));
    if (events.length === 0) return;
    this.primedLen.set(sessionId, from + events.length);
    for (const event of events) {
      if (event.type !== "path/allowlisted") continue;
      this.addPermanent(sessionId, event.path, { persist: false });
    }
  }

  addPermanent(
    sessionId: string,
    userPath: string,
    options?: { readonly persist?: boolean; readonly store?: SessionStore },
  ): string {
    const abs = normalizeAllowlistedPath(userPath);
    if (!abs) {
      // Rejected (root / null byte) — do not widen the jail.
      return path.resolve(userPath.trim() || ".");
    }
    let set = this.permanent.get(sessionId);
    if (!set) {
      set = new Set();
      this.permanent.set(sessionId, set);
    }
    const already = set.has(abs);
    set.add(abs);
    if (!already && options?.persist !== false && options?.store) {
      options.store.append(sessionId, {
        type: "path/allowlisted",
        ts: Date.now(),
        path: abs,
      });
    }
    return abs;
  }

  addOnce(sessionId: string, userPath: string): string {
    const abs = normalizeAllowlistedPath(userPath);
    if (!abs) {
      return path.resolve(userPath.trim() || ".");
    }
    let set = this.once.get(sessionId);
    if (!set) {
      set = new Set();
      this.once.set(sessionId, set);
    }
    set.add(abs);
    return abs;
  }

  /** Drop ephemeral once-grants after the tool call that used them. */
  clearOnce(sessionId: string): void {
    this.once.delete(sessionId);
  }

  /**
   * Live roots for fs / bash: parent permanent ∪ own permanent ∪ once.
   */
  list(sessionId: string): readonly string[] {
    const out = new Set<string>();
    const walk = (id: string, depth: number): void => {
      if (depth > 8) return;
      const parent = this.parentOf.get(id);
      if (parent) walk(parent, depth + 1);
      const perm = this.permanent.get(id);
      if (perm) for (const p of perm) out.add(p);
    };
    walk(sessionId, 0);
    const once = this.once.get(sessionId);
    if (once) for (const p of once) out.add(p);
    return [...out];
  }

  count(sessionId: string): number {
    return this.list(sessionId).length;
  }

  forget(sessionId: string): void {
    this.permanent.delete(sessionId);
    this.once.delete(sessionId);
    this.parentOf.delete(sessionId);
    this.primedLen.delete(sessionId);
    for (const [child, parent] of this.parentOf) {
      if (parent === sessionId) this.parentOf.delete(child);
    }
  }
}
