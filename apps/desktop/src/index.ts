/**
 * Public package surface for `@xrkseek/harness-desktop` (no Electron runtime import).
 * Electron process entry is `./main.js` (see package.json `main`).
 */

export {
  claimDesktopSingleInstance,
  type ClaimDesktopSingleInstanceOptions,
  type DesktopSingleInstanceApplication,
} from "./single-instance.js";
export {
  acquireDesktopPackageLock,
  canReclaimDesktopPackageLock,
  isDesktopProcessAlive,
  readDesktopPackageLockOwner,
  writeDesktopPackageLockOwner,
  type DesktopPackageLockHold,
} from "./package-lock.js";
export {
  attachDesktopWindowLifecycle,
  bindDesktopMainWindowClosed,
  DESKTOP_WEB_PREFERENCES,
  DESKTOP_WINDOW_DEFAULTS,
  focusOrRecreatePrimaryWindow,
  showDesktopWindowWhenReady,
  type DesktopLifecycleApplication,
  type DesktopShellWindow,
} from "./window-lifecycle.js";
export {
  DESKTOP_PACKAGE_NAME,
  DESKTOP_PROFILE_NAME,
  DESKTOP_PROTOCOL_SCHEME,
  isDesktopProductReady,
  startDesktopMain,
} from "./desktop-bootstrap.js";
export {
  assertDesktopInstallerNotDefaultEntry,
  DESKTOP_DEFAULT_PRODUCT_ENTRY,
  DESKTOP_PRODUCT_PHASES,
  resolveDesktopProductEntry,
  type DesktopProductEntry,
  type DesktopProductPhase,
} from "./product-entry.js";
export {
  DESKTOP_BUILDER_CONFIG,
  DESKTOP_UPLOAD_CREDENTIAL_ENV_NAMES,
  DESKTOP_WINDOWS_SIGNING_ENV_PREFIX,
  assertDesktopPackageHostCompatible,
  desktopElectronBuilderArguments,
  desktopElectronBuilderEnvironment,
  isDesktopFirstWavePackageTarget,
  listDesktopPackageTargets,
  resolveDesktopPackageTarget,
  withoutDesktopUploadCredentials,
  withoutDesktopWindowsSigningEnvironment,
  type DesktopDeferredPackageTargetName,
  type DesktopPackageTarget,
  type DesktopPackageTargetName,
} from "./package-targets.js";
export {
  DESKTOP_UNSIGNED_ENV,
  DESKTOP_MACOS_SIGNING_ENV,
  DESKTOP_WINDOWS_SIGNING_ENV,
  describeDesktopSigningPlan,
  isDesktopMacOSNotarizationReady,
  isDesktopUnsignedRequested,
  resolveDesktopMacOSSigningEnvironment,
  resolveDesktopWindowsSigningEnvironment,
  type DesktopMacOSSigningEnvironment,
  type DesktopSigningPlan,
  type DesktopSigningPlanMode,
  type DesktopWindowsSigningEnvironment,
} from "./desktop-signing-environment.js";
export {
  assertDesktopPackageSigningFiles,
  desktopPackageEnvironmentPath,
  loadDesktopPackageEnvironment,
  tryLoadDesktopPackageEnvironment,
  type DesktopPackageEnvPlatform,
} from "./desktop-package-environment.js";
export {
  assertDesktopWindowsSigningReady,
  buildDesktopWindowsSigningEnvironment,
  createDesktopWindowsTokenSigner,
  createRedactedWindowsSigningError,
  isDesktopWindowsTokenSigningReady,
  resolveDesktopWindowsCertificateFile,
  resolveDesktopWindowsUpdatePublisher,
  scrubDesktopSigningEnvironment,
  type CreateDesktopWindowsTokenSignerOptions,
  type DesktopWindowsResolvedCertificate,
  type DesktopWindowsSignHook,
} from "./windows-sign.js";
export {
  DESKTOP_AUTO_UPDATE_ENV,
  DESKTOP_UNSIGNED_UPDATE_ENV,
  desktopElectronBuilderPublish,
  desktopPackageCompleteFilename,
  desktopUpdateMetadataFilename,
  isDesktopUnsignedUpdateRequested,
  renderDesktopAppUpdateYml,
  resolveDesktopAutoUpdateChannel,
  assertDesktopUpdateOriginAllowed,
  resolveDesktopAutoUpdateConfig,
  resolveDesktopGithubAutoUpdateConfig,
  resolveDesktopUploadConfig,
  type DesktopAutoUpdateChannel,
  type DesktopAutoUpdateConfig,
  type DesktopAutoUpdateProvider,
  type DesktopUploadConfig,
} from "./desktop-auto-update-environment.js";
export {
  DESKTOP_GITHUB_UPDATE_MIRROR,
  DESKTOP_PUBLIC_UPDATE_MIRRORS,
  DESKTOP_UPDATE_GITHUB_OWNER,
  DESKTOP_UPDATE_GITHUB_REPO,
  DESKTOP_UPDATE_METADATA_CHANNEL,
  DESKTOP_UPDATE_PREFERRED_MIRROR_KEY,
  desktopGithubLatestDownloadBase,
  desktopUpdateFeedStepForMirror,
  orderedDesktopUpdateFeedSteps,
  orderedDesktopUpdateMirrors,
  preferDesktopGithubProxyByTimezone,
  renderDesktopGithubAppUpdateYml,
  rewriteDesktopGithubUrl,
  type DesktopUpdateFeedStep,
  type DesktopUpdateMirror,
  type DesktopUpdateMirrorId,
} from "./desktop-update-mirrors.js";
export {
  readPreferredDesktopUpdateMirror,
  writePreferredDesktopUpdateMirror,
} from "./desktop-electron-updater.js";
export {
  createDesktopUploadPlan,
  parseDesktopUpdateMetadataYaml,
  type DesktopUploadArtifact,
  type DesktopUploadPlan,
  type DesktopUploadPlanOptions,
} from "./desktop-upload-plan.js";
export {
  createDesktopFilesystemUploadTransport,
  uploadDesktopRelease,
  type DesktopUploadPutObject,
  type DesktopUploadTransport,
} from "./desktop-upload-run.js";
export {
  DESKTOP_APP_UPDATE_YML,
  desktopAppUpdateYmlPath,
  isDesktopUpdateFeedEnabled,
  writeDesktopAppUpdateConfig,
} from "./app-update-config.js";
export {
  desktopTargetBuildPaths,
  resolveDesktopAppRoot,
  resolveDesktopBuildTarget,
  resolveDesktopTargetBuildPaths,
  type DesktopTargetBuildPaths,
} from "./build-paths.js";
export {
  DESKTOP_BUNDLED_NODE_VERSION,
  DESKTOP_BUNDLED_PNPM_VERSION,
  desktopNodeArchiveName,
  desktopNodeArchiveStem,
  parseNodeSha256Line,
  prepareDesktopRuntime,
  type DesktopRuntimeVersions,
  type PrepareDesktopRuntimeOptions,
} from "./prepare-runtime.js";
export {
  DESKTOP_CLI_PACKAGE,
  DESKTOP_HOST_PACKAGE,
  DESKTOP_HOST_RUNTIME_FILES,
  DESKTOP_PACKAGES_DIR,
  DESKTOP_PACKAGE_SET_FILE,
  assertDesktopHostPackageFiles,
  desktopCorePackageOverrides,
  desktopCorePackageSpec,
  desktopSha512Integrity,
  parseDesktopCorePackageSet,
  readDesktopCorePackageSet,
  verifyDesktopCorePackageSet,
  type DesktopCorePackageRecord,
  type DesktopCorePackageSet,
} from "./core-package-set.js";
export {
  DESKTOP_SEED_INTEGRITY_FILE,
  buildDesktopSeedIntegrity,
  parseDesktopSeedIntegrity,
  verifyDesktopSeedIntegrity,
  writeDesktopSeedIntegrity,
  type DesktopSeedIntegrity,
  type DesktopSeedIntegrityRecord,
} from "./seed-integrity.js";
export {
  collectDesktopFirstPartyPackageDirs,
  indexDesktopWorkspacePackages,
  packDesktopFirstPartyPackages,
  prepareDesktopPackageSet,
  prepareDesktopSeedPackageArtifacts,
  selectDesktopPackageClosure,
  type PackedDesktopPackage,
  type PrepareDesktopPackageSetOptions,
  type PrepareDesktopSeedPackageArtifactsOptions,
} from "./prepare-package-set.js";
export {
  DESKTOP_BUILD_DIR_NAME,
  resolveDesktopDevelopmentLayout,
  resolveDesktopHarnessHome,
  resolveDesktopHostCompileCacheDir,
  resolveDesktopPaths,
  type DesktopDevelopmentLayout,
  type DesktopPaths,
} from "./paths.js";
export {
  PRODUCT_HOME_PREF_NAME,
  productHomePrefPath,
  readProductHomePref,
  writeProductHomePref,
  type ProductHomePref,
} from "./product-home-pref.js";
export {
  DESKTOP_WEB_ROOT_ENV,
  resolveDesktopBuildResourcesDir,
  resolveDesktopWebRoot,
  resolveDesktopWindowIconPath,
  type ResolveDesktopWebRootOptions,
} from "./web-root.js";
export {
  DesktopProfileTransactionManager,
  defaultDesktopProfileHealthCheck,
  type DesktopPendingProfileTransaction,
  type DesktopProfileActivationStep,
  type DesktopProfileHooks,
} from "./profile-transaction.js";
export {
  DESKTOP_UPDATE_MVP_MODE,
  DESKTOP_UPDATE_PHASE2_DEFERRED,
  DESKTOP_UPDATE_UNIT_PARTS,
  assertDesktopUpdateUnit,
  createDesktopRelease,
  isDesktopUpdatePhase2Deferred,
  parseDesktopRelease,
  resolveDesktopUpdateMvpMode,
  type DesktopRelease,
  type DesktopUpdateMvpMode,
  type DesktopUpdatePhase2Deferred,
  type DesktopUpdateUnitPart,
} from "./release.js";
export {
  DesktopUpdateCoordinator,
  desktopVersionIsNewer,
  type DesktopAppUpdater,
  type DesktopUpdateCoordinatorOptions,
} from "./update-coordinator.js";
export {
  DesktopUpdateSchedule,
  resolveDesktopUpdateScheduleConfig,
  type DesktopUpdateScheduleConfig,
} from "./update-schedule.js";
export {
  configureDesktopElectronUpdater,
  tryCreateDesktopElectronUpdater,
  type DesktopElectronUpdaterOptions,
} from "./desktop-electron-updater.js";
export {
  installDesktopApplicationMenu,
  presentDesktopUpdateCheckDialog,
  waitForDesktopUpdatePrefetch,
  publishDesktopUpdateState,
  runDesktopManualUpdateCheck,
} from "./desktop-update-shell.js";
export {
  DESKTOP_SEED_DEFERRED,
  DESKTOP_SEED_LAYOUT,
  DESKTOP_SEED_STORE_STRATEGY,
  isDesktopOfflineSeedReady,
  isDesktopSeedCapabilityDeferred,
  resolveDesktopInstallMode,
  resolveDesktopSeedResourceRoot,
  resolveDesktopUserPnpmStore,
  type DesktopInstallMode,
} from "./seed-store-strategy.js";
export {
  DESKTOP_DEVELOPMENT_PROJECT_NAME,
  createDesktopDevelopmentProjectMetadata,
  prepareDesktopDevelopmentProject,
  type PrepareDesktopDevelopmentProjectOptions,
} from "./development-project.js";
export {
  DESKTOP_HOST_PROTOCOL_VERSION,
  type DesktopHostCommand,
  type DesktopHostEvent,
} from "./host-protocol.js";
export {
  DESKTOP_HOST_NODE_ENV,
  resolveDesktopHostNodeExecutable,
  resolveDesktopPackagedHostEntry,
} from "./host-node.js";
export {
  resolvePackagedDesktopHostRuntime,
  resolveUnpackagedDesktopHostRuntime,
  type DesktopHostRuntimePaths,
} from "./host-runtime.js";
export {
  appendUtf8StderrTail,
  DesktopHostProcess,
  DESKTOP_HOST_STDERR_TAIL_MAX,
  formatDesktopHostDeathMessage,
  type DesktopHostDeath,
  type DesktopHostProcessOptions,
  type DesktopHostReady,
} from "./host-process.js";
export {
  clearLastHostFailure,
  getDesktopHostPhase,
  getLastHostFailure,
  isDesktopHostFetchReady,
  markDesktopHostFetchReady,
  publishDesktopHostFailed,
  publishDesktopHostPhase,
  resetDesktopHostFetchReady,
  scheduleDesktopHostFetchAttach,
  type DesktopHostBringUpHandle,
  type DesktopHostPhase,
  type DesktopHostReadyBroadcaster,
  type ScheduleDesktopHostFetchAttachOptions,
} from "./desktop-host-attach.js";
export { waitForHostReady, type HostReadyWaitPorts } from "./host-ready-wait.js";
export {
  attachDesktopNavigationGuard,
  desktopAppIndexUrl,
  desktopSplashUrl,
  desktopLoopbackIndexUrl,
  DESKTOP_PROTOCOL_PRIVILEGES,
  handleDesktopProtocolRequest,
  isDesktopHostForwardPath,
  isDesktopLoopbackUrl,
  isDesktopProtocolUrl,
  isDesktopStaticAssetPath,
  resolveDesktopAssetPath,
  serveDesktopStaticAsset,
  type DesktopProtocolHandlerOptions,
} from "./protocol.js";
export {
  injectDesktopBootIntoHtml,
  loadDesktopBootManifest,
  maybeInjectDesktopBootHtml,
  mergeDesktopBootManifests,
  type DesktopWebBootManifest,
  type MaybeInjectDesktopBootHtmlOptions,
} from "./boot-inject.js";
export {
  DESKTOP_SPLASH_BG_DARK,
  DESKTOP_SPLASH_BG_LIGHT,
  desktopSplashBackgroundColor,
  readLocalePreferenceFromHostSettingsJson,
  readLocalePreferenceFromSettingsYaml,
  readThemePreferenceFromHostSettingsJson,
  readThemePreferenceFromSettingsYaml,
  resolveDesktopColorScheme,
  resolveDesktopLocalePreference,
  resolveDesktopShellLocaleTag,
  resolveDesktopThemePreference,
  type DesktopColorScheme,
  type DesktopLocalePreference,
  type DesktopThemePreference,
} from "./boot-appearance.js";
export {
  DESKTOP_BRIDGE_PROTOCOL_VERSION,
  DESKTOP_IPC,
  type DesktopUpdateState,
  type XrkDesktopApi,
  type XrkDesktopWindowApi,
} from "./ipc.js";
export {
  DESKTOP_PLUGIN_INSTALL_BOUNDARY,
  DESKTOP_PLUGIN_INSTALL_OPERATIONS,
  assertDesktopPluginAddSpec,
  assertDesktopPluginMutation,
  assertDesktopPluginPackageName,
  assertDesktopPluginVersion,
  desktopPluginPnpmArgv,
  isDesktopPluginInstallReady,
  type DesktopPluginInstallOperation,
  type DesktopPluginMutation,
  type DesktopPluginRecord,
} from "./plugin-install-surface.js";
export {
  en as desktopMessagesEn,
  zh as desktopMessagesZh,
  formatDesktopMessage,
  resolveDesktopLocale,
  type DesktopLocale,
  type DesktopMessages,
} from "./locale.js";
export { createXrkDesktopBridgeApi, type DesktopBridgeIpc } from "./bridge.js";
export {
  registerDesktopIpcHandlers,
  type DesktopIpcMain,
  type RegisterDesktopIpcOptions,
} from "./desktop-ipc.js";
