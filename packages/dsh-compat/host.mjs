/**
 * User-installable DSH community adapter (`kind: host`).
 * Same install path as first-party recommends (e.g. xrkh-better-sidebar):
 * `xrkh plugin add @xrkseek/dsh-compat` — not shipped by the product core.
 */
import { createDshCompatHostPlugin } from "./dist/index.js";

export function createPlugin() {
  return createDshCompatHostPlugin();
}
