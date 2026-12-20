/**
 * Listen-critical Host surface for the CLI cold bundle.
 *
 * Bundled to `dist/serve-runtime.cold.js` so `xrkh web` / phone guest do not
 * walk ~1000 workspace ESM modules before HTTP listen (Desktop already ships
 * `host.cold.js`). Day-to-day code loads this only via `loadServeRuntime`.
 */

export { createHostManager } from "@xrkseek/server-host";
export {
  defaultSessionsDir,
  isHostRuntimePresetId,
  loadHostConfig,
  resolveXrkHome,
} from "@xrkseek/server-config";
export { resolveAgentPresetProfile } from "@xrkseek/server-face";
