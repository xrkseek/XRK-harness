/**
 * Underlying primitives for the community Host adapter.
 * Self-contained: extract this folder with zero imports from server-http root.
 */
export {
  dataPath,
  ensureDir,
  readJsonFile,
  writeJsonFile,
} from "./json-store.js";
export {
  createXrkDocStore,
  type XrkDocStore,
} from "./doc-store.js";
export {
  patchPluginSurface,
  pluginSurfaceStore,
  readPluginSurface,
  sanitizePluginSurfaceId,
  type PluginSurfaceBucket,
  type PluginSurfaceDoc,
} from "./plugin-surface-store.js";
export {
  readBody,
  readBodyBuffer,
  rpcErr,
  rpcOk,
  sendJson,
  type Json,
} from "./http-json.js";
export {
  drainMutatingBody,
  httpMethod,
  isMutatingMethod,
  parseJsonBody,
} from "./http-kit.js";
export {
  applyMobileGateDecision,
  classifyRequestHost,
  DESKTOP_SHARE_PROXY_HEADER,
  DESKTOP_SHELL_MARK_HEADER,
  effectiveRequestHost,
  evaluateMobileGate,
  hostOnly,
  isLoopbackPeer,
  isMobileGateExemptPath,
  isTrustedLocalPeer,
  type MobileGateCredentials,
  type MobileGateDecision,
  type MobileGateMode,
  type MobileGateSnapshot,
  type RequestHostClass,
} from "./mobile-gate-kit.js";
export type { PublicRouteHandlerFn } from "./public-handler.js";

/** Module contract for docs (not enforced at runtime). */
export interface DshUnderlyingModule {
  readonly id: string;
  readonly storageParts: readonly (readonly string[])[];
  readonly surfaces: readonly string[];
}
