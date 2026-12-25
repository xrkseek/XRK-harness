/**
 * Request-scoped attachment exposure (loopback / lan / wan).
 * Set by Face HTTP unary from the TCP peer + effective Host; default wan.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { RequestHostClass } from "@xrkseek/server-http";

const storage = new AsyncLocalStorage<RequestHostClass>();

/** Run Face work under one exposure class (preserves across awaits). */
export function runWithAttachmentExposure<T>(
  exposure: RequestHostClass,
  fn: () => T,
): T {
  return storage.run(exposure, fn);
}

/**
 * Current Face unary exposure. Missing store → **wan** (secure default for
 * tests / IM / internal callers without an HTTP peer).
 */
export function currentAttachmentExposure(): RequestHostClass {
  return storage.getStore() ?? "wan";
}
