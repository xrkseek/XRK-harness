/**
 * Maintainer entry for the DSH community adapter (`kind: host`).
 * Product Hosts do not auto-load this folder — use `plugin add`.
 * Prefer relative import so the graph matches staged path-import.
 */
import { createDshCompatHostPlugin } from "@xrkseek/dsh-compat";

export function createPlugin() {
  return createDshCompatHostPlugin();
}
