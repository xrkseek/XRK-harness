/**
 * Platform mobile-access plane — PIN, pairing, Desktop temporary share.
 * Product Host mounts this always; dsh-compat pocket may bridge Cordis RPC here.
 */
export {
  applyMobileGateDecision,
  classifyRequestHost,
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
} from "./gate-kit.js";
export {
  ATTACHMENT_EXPOSURE_LIMITS,
  attachmentLimitsForExposure,
  classifyAttachmentExposure,
  maxFaceUnaryBodyBytes,
  type AttachmentExposureLimits,
} from "./attachment-exposure.js";
export {
  createMobileAccessGateChecker,
  createMobileAccessGateHandler,
  createOperatorPinFetchElevator,
  credentialsFromRequest,
  evaluateMobileAccessGate,
  requestHasOperatorPin,
  tryHandleMobileAccessGate,
} from "./mobile-access-gate.js";
export {
  armAccessGateForListen,
  buildMobileLanUrl,
  disposeDesktopLanShare,
  ensureMobileAccessRunning,
  handleMobileAccessHttp,
  injectMobileAccessShellIntoHtml,
  isMobileAccessPath,
  listLanIPv4Candidates,
  mint8DigitPin,
  patchMobileAccessState,
  readGateThemePreferenceFromSettingsYaml,
  readMobileAccessSnapshot,
  readMobileAccessState,
  requestLanOrigin,
  resetDesktopLanShareOnBoot,
  resolveGateThemePreference,
  XRK_MOBILE_SHELL_CSS,
  type MobileAccessOptions,
} from "./mobile-access.js";
export {
  listLanIPv4Addresses,
  pickPreferredLanIPv4,
  startLanShareGateway,
  stopLanShareGateway,
} from "./mobile-access-lan-share.js";
export {
  getMobileRemoteRuntime,
  resetMobileRemoteRuntime,
  type RemoteProviderId,
} from "./mobile-access-remote-runtime.js";
export { qrDataUrlForText, qrSvgForText } from "./qr.js";
export { ensureFunnelSidecar } from "./mobile-access-funnel-sidecar.js";
export {
  createMobileAccessPublicHandler,
  type CreateMobileAccessPublicHandlerOptions,
} from "./public-handler.js";
