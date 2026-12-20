import type { AgentHandle, AgentRunResult } from "@xrkseek/core-agent";
import {
  applyMinimalStandingDeferredExposure,
  applyStandingDeferredExposure,
} from "@xrkseek/core-tools";
import type { LlmAdapter } from "@xrkseek/llm";
import {
  createLocalAttachmentStore,
  resolveLocalAttachmentCacheRoot,
  resolveLocalAttachmentsRoot,
} from "@xrkseek/attachment-local";
import {
  createMemorySessionStore,
  createPersistentSessionStore,
  createSessionDrainHub,
  newSession,
  readSessionEvents,
  SessionsDirInUseError,
  type SessionDrainHub,
  type SessionStore,
} from "@xrkseek/core-session";
import { createProviderRegistry } from "@xrkseek/llm-registry";
import { loadPolicyRulesetFile } from "@xrkseek/policy";
import { flattenText, isHumanUserMessageSource } from "@xrkseek/protocol";
import {
  effectiveApprovalPolicy,
  effectiveSandboxMode,
  pathAccessModeFromSandbox,
  shouldConfineSandbox,
  type PathAccessMode,
} from "@xrkseek/protocol";
import {
  runCuratedMemoryConsolidate,
  createLayeredCuratedMemoryStore,
  type MemoryProvider,
} from "@xrkseek/exec-memory";
import {
  createSpeakTool,
  createVoiceAccess,
} from "@xrkseek/exec-voice";
import {
  isDesktopShellSurface,
  isFastQuitSurface,
  isListenFirstSurface,
  resolveRuntimeSurface,
  runSkillCurator,
} from "@xrkseek/workspace";
import { resolveSecretStore } from "@xrkseek/secrets";
import {
  assertSecureHostBind,
  hostSettingsPath,
  defaultSpillDir,
  resolveXrkHome,
  type HostConfig,
} from "@xrkseek/server-config";
import { installOutboundHttpProxy } from "./http-proxy.js";
import { mountInvariantsFailFast } from "./invariants-fail-fast.js";
import { sanitizeExtraWritableRoots } from "./permission-extra-roots.js";
import { watchPolicyFile } from "./policy-file-watch.js";
import { createCronApiHandler } from "./cron-http.js";
import { tryMountHostIsolatingWorkflowEngine } from "./workflow-engine-mount.js";
import {
  applyXrkProductBootPolicy,
  chainPublicHandlers,
  ensureSunflowerFreePlugin,
  remountSunflowerFreePlugin,
  applySunflowerFreeEgressSettings,
  SUNFLOWER_FREE_PLUGIN_ID,
  SUNFLOWER_FREE_BRAND_ID,
  createLiveHostPluginsPublicHandler,
  createHttpServer,
  createImBridgePublicHandler,
  createXrkPluginPublicHandler,
  createSidebarPublicHandler,
  setImFaceAdmitHook,
  runPluginMutate,
  type HarnessHttpServer,
  type PluginMutateResult,
  ensureXrkPlatformClientBootEntries,
  injectBootIntoHtml,
  injectBootThemeIntoHtml,
  injectCommunityIndexGlobalsIntoHtml,
  loadBootManifestFromWebDist,
  mergeWebBootManifests,
  resolveWebBootManifest,
  loadSidebarPrefs,
} from "@xrkseek/server-http";
import {
  DSH_COMPAT_HOST_PLUGIN_ID,
  getDshCompat,
  resetDshCompatCache,
  tryLoadDshCompat,
  type DshCompatApi,
  type DshCompatOptions,
} from "./dsh-compat-optional.js";
import {
  createDesktopFailClosedGateChecker,
  createDesktopFailClosedGateHandler,
} from "./desktop-access-fallback.js";
import {
  attachFaceUpgrades,
  bindSubagentTools,
  bindSessionQueryTools,
  createFaceRuntime,
  IM_AGENT_PRESET_ID,
  IM_WORKSPACE_ID,
  QICHUANG_AGENT_PRESET_ID,
  XIANGYANG_WORKSPACE_ID,
  isChannelWorkspaceId,
  isOutsourceToolLocale,
  resolveInheritedWornChannelId,
  toolSurfaceProfile,
  readChannelDeploy,
  resolveSessionInjectProfile,
  isLockedFullAccessWorkspaceId,
  effectiveHostApiKey,
  ensureMcpLiveIfIdle,
  timingSafeStringEqual,
  listCredentialSlots,
  publishRemoteEvent,
  createSessionRoutingLlm,
  liveRouteAllowsImageInput,
  resolveSessionCwd,
  ensureSessionWorkingDirectory,
  setSessionWorkingDirectory,
  createSessionWorktree,
  resolveLinkedWorktreeGitCommonDir,
  canonicalAgentPresetId,
  resolveAgentPresetProfile,
  effectiveSessionAgentPreset,
  tryHandleFaceHttp,
  isPluginSoftDisabledAt,
  readDisabledPluginIdsAt,
  readManagedPackageIndexAt,
  reconcileManagedProcessPlugins,
  snapshotSessionWorkspace,
  SNAPSHOT_DRAIN_BUDGET_MS,
  applyRosterToolPolicy,
  migrateAutoSessionsToFullAccess,
  approvePendingAutoReview,
  createBossStatusFragmentProvider,
  createCollabBoardFragmentProvider,
  createSeatIdentityFragmentProvider,
  createSessionCapabilityFragmentProvider,
  createSessionPostureFragmentProvider,
  createSessionLanesFragmentProvider,
  createInstructionAuthorityFragmentProvider,
  canvasWorkspaceIdForSession,
  memberPackSkillsDir,
  sessionSeatMemberId,
  resolveSessionModelSelection,
  readSeatTitles,
  readUiLocalePreference,
  credentialsSet,
  settingsMutateFace,
  persistSettingsDocument,
  communityLoopbackBaseUrlCollision,
  existingPiAiProvider,
  mergeCommunityProviderModels,
  schedulePluginUpdateProbeWarm,
  sessionCreatedByBoss,
  dispatchFaceMethod,
  persistWorkspaceDoc,
  publishWorkspaceChanged,
  publishSessionAdded,
  readWorkspaceInjectConvention,
  type FaceApprovalBroker,
  type FaceQuestionBroker,
  type FaceRuntime,
} from "@xrkseek/server-face";
import {
  createPluginLoader,
  composeHostPolicyEngine,
  wireCompositionChannels,
  wireCompositionLlm,
  collectChannelPluginRegistrations,
  isOptionalBundleEnabledAt,
  type PluginLoader,
  type RegisteredPlugin,
} from "@xrkseek/server-loader";
import { existsSync } from "node:fs";
import { access } from "node:fs/promises";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import path from "node:path";
import { createHostAgentCache, deferBusyAgentInvalidate } from "./agent-cache.js";
import { createHostCron, type CronScheduler } from "@xrkseek/server-cron";
import { AsyncLocalStorage } from "node:async_hooks";
import { wireDrainStatus, publishDrainIdle, type SessionDrainControl } from "./drain-status.js";
import { attachSidebarPtyUpgrades } from "./sidebar-pty.js";
import { AgentOpenRegistry } from "./sidebar-agent-opens.js";
import { AgentPtyRegistry } from "./sidebar-agent-pty.js";
import { createSshDirectoryBackend } from "./ssh-directory-backend.js";
import { bindSidebarAgentTools } from "./sidebar-agent-tools.js";
import { createUsageStatsBridgeFromFace } from "./usage-stats-bridge.js";
import { createCostMeterUsageBridge } from "./cost-meter-bridge.js";
import { createHarnessConnectorBridgeFromFace } from "./harness-connector-bridge.js";
import { createAutoReviewBridgeFromHost } from "./auto-review-bridge.js";
import { createWalletFaceBridgeFromFace } from "./wallet-bridge.js";
import { createCommunityLiveMeterFromFace } from "./community-live-bridge.js";
import { createSidebarFaceBridgeFromFace } from "./sidebar-face-bridge.js";
import {
  createWorkspaceMcpPool,
  emptyWorkspaceMcpOverlay,
  filterPluginsForWorkspaceMcp,
  mcpDraftsToSpecs,
  mergeWorkspaceMcpOverlays,
  parseMcpServersEnv,
  pluginsWithoutMcpTools,
  readMcpAllowFromHostSettings,
  readMcpServersFromHostSettings,
  readWorkspaceMcpJson,
  reconcileMcpToolPlugins,
  type McpServerDraft,
  type McpServerSpec,
} from "./mcp-wire.js";
import { createMcpDeferredDispose } from "./mcp-deferred-dispose.js";
import { createStandingToolRegistry } from "./standing-tools.js";
import { createDefaultPtyAccess } from "@xrkseek/exec-pty";
import { createLocalShell } from "@xrkseek/exec-shell";
import {
  createSandboxStack,
  parseSandboxProduct,
  type SandboxService,
} from "@xrkseek/exec-sandbox";
import {
  createBrowserRuntimeRegistry,
  pinAgentBrowserEnv,
  resolveAgentBrowserExecutable,
  setOutboundAllowlistAuditObserver,
} from "@xrkseek/exec-web";
import { pinAgentDesktopEnv } from "@xrkseek/exec-computer-use";
import { createLocalSubprocess } from "@xrkseek/exec-subprocess";
import {
  resolveExecEnvironment,
  type ExecWorld,
} from "@xrkseek/exec-environment";
import {
  createSshExecutionWorldReady,
  resolveSshConfig,
  type SshExecutionWorld,
} from "@xrkseek/exec-ssh";
import type { HostLogger, HostSpawnOptions } from "./log.js";

/** True while an unattended cron agent turn is running — skip cron tools to avoid recursion. */
const cronAgentDepth = new AsyncLocalStorage<boolean>();

export {
  createHostAgentCache,
  deferBusyAgentInvalidate,
  HOST_PLUGINS_KEY,
  type AgentInvalidateOutcome,
} from "./agent-cache.js";
export type { InvalidateAllOpts } from "./agent-cache.js";
export {
  sanitizeExtraWritableRoot,
  sanitizeExtraWritableRoots,
} from "./permission-extra-roots.js";
export { createStandingToolRegistry } from "./standing-tools.js";
export type { AgentResolveOpts, HostAgentCache } from "./agent-cache.js";
export type { HostLogger, HostSpawnOptions } from "./log.js";
import {
  createA2aInboundPublicHandler,
  resolveA2aInboundEnabled,
  syncA2aBridgeHonesty,
} from "./a2a-inbound-public.js";
export {
  a2aInboundSessionId,
  a2aInboundSlug,
  createA2aInboundPublicHandler,
  resolveA2aInboundEnabled,
  syncA2aBridgeHonesty,
  type A2aInboundProductSettings,
} from "./a2a-inbound-public.js";
import { createImFaceAdmitHook, syncImBridgeHonesty } from "./im-face-admit.js";
import {
  bindImTools,
  setImToolPorts,
} from "./im-reply-tool.js";
export {
  admitImInboundToFace,
  createImFaceAdmitHook,
  imInboundContentBlocks,
  syncImBridgeHonesty,
} from "./im-face-admit.js";
export {
  filterImInboundText,
  wrapImInboundText,
} from "./im-inbound-frame.js";
export {
  bindImTools,
  bindImReplyTool,
  createImToolDefinitions,
  setImToolPorts,
  resolveImToolPorts,
  type ImToolPorts,
  type ImSendRequest,
  type ImSendResult,
  type CreateImToolDefinitionsOptions,
} from "./im-reply-tool.js";
export {
  createWorkspaceMcpPool,
  emptyWorkspaceMcpOverlay,
  filterPluginsForWorkspaceMcp,
  loadMcpToolPlugins,
  mcpDraftsToSpecs,
  mcpFingerprint,
  mergeMcpSpecsForWorkspace,
  mergeWorkspaceMcpOverlays,
  parseMcpServersEnv,
  pluginsWithoutMcpTools,
  readMcpAllowFromHostSettings,
  readMcpServersFromHostSettings,
  readWorkspaceMcpJson,
  reconcileMcpToolPlugins,
  resetLastGoodHostMcpWireCaches,
  writeWorkspaceMcpJson,
  type McpRegisteredPlugin,
  type McpServerDraft,
  type McpServerSpec,
  type ReconcileMcpResult,
  type WorkspaceMcpOverlay,
  type WorkspaceMcpServerDraft,
} from "./mcp-wire.js";

/**
 * AbortError with a readable reason. Used by the session drain snapshot race
 * so a cancellation that interrupts a stuck git/fs call surfaces as a normal
 * AbortError instead of a bare string or DOMException mismatch.
 *
 * Must not use `String(reason)` — user stop stores `{ kind: "user" }` on
 * `signal.reason`, and String(that) is the useless `[object Object]`.
 */
function hostAbortError(reason?: unknown): Error {
  const err = new Error(formatHostAbortReason(reason));
  err.name = "AbortError";
  return err;
}

function formatHostAbortReason(reason: unknown): string {
  if (reason === undefined || reason === null) return "aborted";
  if (reason instanceof Error) {
    const message = reason.message.trim();
    return message.length > 0 ? message : reason.name || "aborted";
  }
  if (reason !== null && typeof reason === "object" && "kind" in reason) {
    const kind = (reason as { kind?: unknown }).kind;
    if (kind === "user") return "aborted by user";
    if (kind === "parent") return "aborted by parent";
    if (kind === "disposed") return "aborted: session disposed";
    if (kind === "legacy") return "aborted";
    if (kind === "hook") {
      const hookReason = (reason as { reason?: unknown }).reason;
      if (typeof hookReason === "string") {
        return `aborted by hook: ${hookReason}`;
      }
    }
  }
  if (typeof reason === "string") {
    const trimmed = reason.trim();
    return trimmed.length > 0 ? trimmed : "aborted";
  }
  try {
    const json = JSON.stringify(reason);
    if (typeof json === "string" && json.length > 0 && json !== "{}") {
      return json;
    }
  } catch {
    /* ignore */
  }
  return "aborted";
}

function logMcpReconcile(
  log: HostLogger | undefined,
  label: string,
  result: {
    readonly added: readonly string[];
    readonly removed: readonly string[];
    readonly kept: readonly string[];
    readonly parked: readonly string[];
    readonly failures: readonly { serverName: string; message: string }[];
  },
): void {
  if (!log) return;
  const parkBit =
    result.parked.length > 0 ? ` park=${result.parked.length}` : "";
  log.info(
    `mcp ${label}: +${result.added.length} -${result.removed.length} keep=${result.kept.length}${parkBit}`,
  );
  for (const id of result.added) log.info(`mcp connected ${id}`);
  for (const id of result.removed) log.info(`mcp removed ${id}`);
  if (result.parked.length > 0) {
    log.info(
      `mcp parked ${result.parked.join(", ")} (enable Allow connect in Settings > Plugins > MCP)`,
    );
  }
  for (const f of result.failures) {
    log.warn(`mcp connect failed ${f.serverName}: ${f.message}`);
  }
}

async function resolveWebPluginOverlay(
  pluginsDir: string | undefined,
): Promise<string | undefined> {
  if (!pluginsDir) return undefined;
  const overlay = path.resolve(pluginsDir, "web");
  try {
    await access(overlay);
    return overlay;
  } catch {
    return undefined;
  }
}

/** Env/config MCP list (empty → Face host-settings.json is the source). */
function configuredMcpSpecs(config: HostConfig): readonly McpServerSpec[] {
  const fromConfig = config.runtime.mcpServers;
  if (fromConfig && fromConfig.length > 0) {
    return mcpDraftsToSpecs(fromConfig);
  }
  return parseMcpServersEnv(process.env.XRK_MCP_SERVERS);
}

/** Env/config win; empty → Face dump `~/.xrk/host-settings.json`. */
function resolveMcpSpecs(config: HostConfig) {
  const configured = configuredMcpSpecs(config);
  if (configured.length > 0) return configured;
  return readMcpServersFromHostSettings(hostSettingsPath());
}

/**
 * Connect allow: env `XRK_MCP_ALLOW` (CI/headless) wins, else Face
 * `mcp.allowConnect` in host-settings.json (Web Settings).
 */
function resolveMcpAllowConnect(
  config: HostConfig,
  faceAllow?: boolean,
): boolean {
  if (config.runtime.mcpAllowConnect) return true;
  if (faceAllow === true) return true;
  if (faceAllow === false) return false;
  return readMcpAllowFromHostSettings(hostSettingsPath());
}

/**
 * `prepareArgv` for the Host-wide shared shell. Resolves the sandbox stack
 * lazily at spawn time so Face settings (arriving after shell creation) and
 * per-session `sandboxMode` are honored — `danger-full-access` unlocks, every
 * other mode confines. This is the production confine path: the harness
 * preset's own `sharedShell ?? createLocalShell(prepareArgv)` branch would
 * otherwise run bash completely unsandboxed.
 */
export function createHostShellPrepareArgv(options: {
  /**
   * Fallback jail root when {@link readWorkspaceRoot} is omitted or returns
   * nothing (Host process root / single-workspace).
   */
  readonly workspaceRoot: string;
  /**
   * Per-session workspace root (coding project / worktree). Multi-workspace
   * Hosts must supply this — otherwise bash cwd under session A fails
   * `cwd escapes` against Host root B.
   */
  readonly readWorkspaceRoot?: (
    sessionId: string | undefined,
  ) => string | undefined;
  readonly readSandboxSettings: () => Record<string, unknown> | undefined;
  readonly readSandboxMode: (sessionId: string | undefined) => import("@xrkseek/protocol").SandboxMode;
  /**
   * Live extra writable roots (`permission.extraWritableRoots` ∪ session
   * object-path allowlist) — the same allowlist the fs tools use, so `bash` /
   * `terminal_send` may cd into a whitelisted out-of-workspace project instead
   * of failing `cwd escapes`.
   */
  readonly readExtraWritableRoots?: (
    sessionId: string | undefined,
  ) => readonly string[];
  readonly remoteExecution: boolean;
  readonly env: NodeJS.ProcessEnv;
}): NonNullable<
  Parameters<typeof createLocalShell>[0]["prepareArgv"]
> {
  let cachedStack: SandboxService | undefined;
  let cachedStackKey = "";
  return async (argv, cwd, signal, ctx) => {
    const sessionRoot =
      options.readWorkspaceRoot?.(ctx?.ownerSessionId)?.trim() ||
      options.workspaceRoot;
    const settings = options.readSandboxSettings();
    const product = parseSandboxProduct(settings);
    const extraRoots =
      options.readExtraWritableRoots?.(ctx?.ownerSessionId) ?? [];
    const stackKey = `${path.resolve(sessionRoot)}|${JSON.stringify(product ?? null)}|${JSON.stringify(extraRoots)}`;
    if (!cachedStack || cachedStackKey !== stackKey) {
      cachedStack = createSandboxStack({
        workspaceRoot: sessionRoot,
        ...(extraRoots.length ? { extraWritableRoots: extraRoots } : {}),
        ...(product ? { product } : {}),
        env: options.env,
        ...(options.remoteExecution ? { remoteExecution: true } : {}),
      });
      cachedStackKey = stackKey;
    }
    // Per-session unlock: `danger-full-access` runs bash untouched.
    const mode = options.readSandboxMode(ctx?.ownerSessionId);
    if (!shouldConfineSandbox(mode)) return argv;
    const confined = await cachedStack.confine(argv, cwd, signal);
    return confined;
  };
}

export type AgentImageResolver = (
  attachmentId: string,
) => Promise<{
  readonly mediaType: string;
  readonly data: Uint8Array;
  readonly ref?: import("@xrkseek/protocol").ImageAttachmentRef;
}>;

export type AgentFactory = (input: {
  sessionId: string;
  store: SessionStore;
  workspaceRoot: string;
  /** Sidebar workspace title for durable inject anchor (display-only). */
  workspaceDisplayTitle?: string;
  /**
   * Session Face `agentPreset` (header badge). Host factory must honor this for
   * tool composition — it is not cosmetic. Falls back to Host `--preset`.
   */
  agentPreset?: string;
  /** Plugins loaded by host (`XRK_PLUGINS_DIR` / register). Wire via `wireCompositionTools`. */
  plugins: readonly RegisteredPlugin[];
  /** Attachment bytes for vision user content (Host local store). */
  resolveImage?: AgentImageResolver;
  /**
   * Resolve uploaded file attachment refs to host paths for model `read_file`
   * (AttachmentStore.fileHostPath).
   */
  resolveFilePath?: (
    ref: import("@xrkseek/protocol").FileAttachmentRef,
  ) => string | undefined;
  /** Shared attachment store for tools + vision. */
  attachments?: import("@xrkseek/attachment").AttachmentStore;
  /**
   * Extra absolute roots the model may `read_file` / `stat`.
   * Host default: product home (`{XRK_HOME}` — covers attachments, spill,
   * memories). Symlink escape out of a listed root is denied.
   */
  hostReadableRoots?: readonly string[];
  /**
   * Extra absolute roots the file tools may WRITE by absolute path, in
   * addition to the workspace root. Host fills this from Settings
   * `permission.extraWritableRoots` (default includes `{XRK_HOME}`).
   * Symlink escape out of a listed root is denied; relative paths always
   * resolve under the workspace root. Prefer a live getter for Settings
   * hot switch without agent rebuild.
   */
  extraWritableRoots?:
    | readonly string[]
    | (() => readonly string[]);
  /**
   * Path gate from session sandbox. `open` when danger-full-access / Auto so
   * file tools match shell (no workspace jail). Live getter preferred.
   */
  pathAccessMode?: PathAccessMode | (() => PathAccessMode);
  /** Live session object-path allowlist (path-overreach Once / Whitelist). */
  readSessionPathAllowlist?: () => readonly string[];
  /** Clear ephemeral Once grants after each tool settle. */
  clearSessionPathOnce?: () => void;
  /** Progressive disclosure — Face toolDisclosure for this session. */
  toolSearchState?: import("@xrkseek/core-tools").ToolSearchState;
  /** Live route image gate for `read_image`. */
  routeAllowsImage?: () => boolean;
  /**
   * Face question broker for Claude Code mods `$.ui.ask` (structural; no Cordis).
   * Host fills from `FaceQuestionBroker` once Face runtime exists.
   */
  userQuestions?: {
    ask(input: {
      readonly questions: readonly {
        readonly id: string;
        readonly question: string;
        readonly header?: string;
        readonly detail?: string;
        readonly options?: readonly {
          readonly label: string;
          readonly description?: string;
        }[];
        readonly multiSelect?: boolean;
      }[];
      readonly agent: { readonly session: { readonly id: string } };
      readonly signal?: AbortSignal;
    }): Promise<{
      readonly answers: readonly {
        readonly id: string;
        readonly selected: readonly string[];
        readonly custom?: string;
      }[];
    }>;
  };
  /**
   * Host-shared PTY registry (harness/server). Survives agent invalidate so
   * sandbox-mode fence and open sessions stay composition-true.
   */
  ptyService?: import("@xrkseek/exec-pty").TerminalSessionService;
  /**
   * Host-shared jobs registry (harness/server). Composition scopes by sessionId;
   * Host stop disposes. Survives agent invalidate like PTY.
   */
  shellJobs?: import("@xrkseek/exec-shell").ShellService;
  /**
   * Host-shared browser runtime registry. Survives agent invalidate so open
   * pages / CDP callers stay across Settings rebuilds; Host stop or session
   * finalize drops them.
   */
  browserRuntime?: import("@xrkseek/exec-web").BrowserRuntimeRegistry;
  /**
   * Host cron scheduler — registers `cronjob` tool for unattended turns / scripts.
   * Omitted inside nested cron agent runs to prevent recursive scheduling.
   */
  cronScheduler?: import("@xrkseek/server-cron").CronScheduler;
  /**
   * Live resolver for the creating session's LLM route — stamped onto new
   * agent cron jobs when tool args omit provider/model.
   */
  cronAgentRoute?: () =>
    | {
        readonly provider?: string;
        readonly model?: string;
        readonly workspaceId?: string;
      }
    | undefined;
  /**
   * Optional FsService override (SSH remote workspace). When set with
   * `remoteExecution`, tools use remote path coordinates.
   */
  fs?: import("@xrkseek/exec-fs").FsService;
  /** Pair with `fs` for SSH — skip local path.resolve sandbox. */
  remoteExecution?: boolean;
  /** Optional `run_code` backend (SSH Node when remote). */
  codeRuntime?: import("@xrkseek/code-runtime").CodeRuntime;
  /**
   * Face-backed LLM when settings + credentials are configured.
   * Host wires this after Face runtime starts; falls back to env/replay in presets.
   */
  resolveLlm?: (sessionId: string) => LlmAdapter | undefined;
  /** Face Plugins → agent-loop / bash / web-search (Host reads live Face namespaces). */
  maxParallelToolCalls?: number;
  /** Face `agent-loop.maxSteps` — LLM steps per user turn. */
  maxSteps?: number;
  /** Face `agent-loop.autoContinueOnMaxTokens` — resume after output cap. */
  autoContinueOnMaxTokens?: boolean;
  /** Face `agent-loop.autoContinueMaxRounds` — max auto resumes per turn. */
  autoContinueMaxRounds?: number;
  /** Face `agent-loop.toolOrder` — DSH-style tool wire order. */
  toolOrder?: readonly string[];
  /** Face `agent-loop.toolSettle`. */
  toolSettle?: "serial" | "parallel";
  /** Face `agent-loop.llmRetryMaxRetries` (`0` disables). */
  llmRetryMaxRetries?: number;
  bashLimits?: {
    timeoutMs?: number;
    maxOutputBytes?: number;
    foregroundYieldMs?: number;
  };
  /** Face `agent-loop` compaction strategy (soft ceiling is per-model catalog). */
  compaction?: {
    strategy?:
      | "prune-summary"
      | "prune-only"
      | "summary-only"
      | "off";
  };
  /** Face `agent-loop.toolResultMaxInlineBytes` — spill ceiling (`0` disables). */
  toolResultMaxInlineBytes?: number;
  /** Merged Face web-search + vault keys for `createDefaultWebAccess({ search })`. */
  webSearch?: import("@xrkseek/exec-web").SearchAccessConfig;
  /** Face `workspace-inject` — rules/skills inject budget + vendor allowlists. */
  workspaceInject?: {
    readonly maxChars?: number;
    /** Settings `homeVendors` (empty = none). */
    readonly homeVendors?: readonly ("agents" | "claude" | "codex")[];
    /** Settings `workspaceVendors` (empty = none). */
    readonly workspaceVendors?: readonly (
      | "agents"
      | "claude"
      | "codex"
      | "cursor"
      | "github"
    )[];
    /** Settings `extraStandingRoots` (home + workspace overlays). */
    readonly extraStandingRoots?: readonly {
      readonly scope: "home" | "workspace";
      readonly path: string;
    }[];
    /**
     * @deprecated Prefer {@link extraStandingRoots} with `scope: 'workspace'`.
     */
    readonly extraWorkspaceRoots?: readonly string[];
    /** @deprecated Prefer {@link homeVendors}. */
    readonly includeUserHomeSkills?: boolean;
    /** @deprecated Prefer {@link workspaceVendors}. */
    readonly includeWorkspaceConvention?: boolean;
    /**
     * Legacy audience (maps to InjectProfile seat when subagent/minimal).
     * Prefer {@link injectProfile} (0.9 寸土寸金).
     */
    readonly audience?: "user" | "subagent" | "minimal";
    /** 0.9 — company | seat | sandbox-thin | sandbox-zero. */
    readonly injectProfile?:
      | "company"
      | "seat"
      | "sandbox-thin"
      | "sandbox-zero";
  };
  /**
   * Face `session-telemetry` product (Settings SoT).
   * `XRK_TELEMETRY` env still bypasses for CI.
   */
  sessionTelemetry?: import("@xrkseek/session-telemetry").SessionTelemetryProductConfig;
  /**
   * Face `sandbox` product (Settings SoT).
   * `XRK_SANDBOX_BACKEND` env still bypasses for CI.
   */
  sandbox?: import("@xrkseek/exec-sandbox").SandboxProductConfig;
  /**
   * Face `computer-use` product (Settings SoT).
   * `XRK_COMPUTER_USE` env still bypasses for CI.
   */
  computerUseProduct?: import("@xrkseek/exec-computer-use").ComputerUseProductConfig;
  /**
   * Env overlay for computer-use (Credentials `XRK_COMPUTER_USE_BACKGROUND`).
   */
  computerUseEnv?: NodeJS.ProcessEnv;
  /**
   * Face `browser` product (Settings SoT).
   * `XRK_BROWSER_CDP_URL` / `BROWSER_CDP_URL` env still bypasses for CI.
   */
  browserProduct?: import("@xrkseek/exec-web").BrowserProductConfig;
  /**
   * Opaque browser vault (Hermes browser_vault_*). Host wires Face credentials;
   * secrets never appear in tool results. Always registered when set.
   */
  browserVault?: import("@xrkseek/exec-web").BrowserVaultAccess;
  /**
   * Face `asr` product (Settings SoT).
   * `XRK_VOICE` env still bypasses for CI.
   */
  voiceProduct?: import("@xrkseek/exec-voice").VoiceProductConfig;
  /** Env overlay for voice (Credentials `XRK_VOICE_OPENAI_KEY`). */
  voiceEnv?: NodeJS.ProcessEnv;
  /**
   * Face `image-gen` product (Settings SoT).
   * `XRK_IMAGE_GEN` env still bypasses for CI.
   */
  imageGenProduct?: import("@xrkseek/exec-image-gen").ImageGenProductConfig;
  /** Env overlay for image-gen (Credentials `XRK_IMAGE_GEN_OPENAI_KEY`). */
  imageGenEnv?: NodeJS.ProcessEnv;
  /**
   * Face `video-gen` product (Settings SoT).
   * `XRK_VIDEO_GEN` env still bypasses for CI.
   */
  videoGenProduct?: import("@xrkseek/exec-video-gen").VideoGenProductConfig;
  /** Env overlay for video-gen (Credentials `XRK_VIDEO_GEN_OPENAI_KEY`). */
  videoGenEnv?: NodeJS.ProcessEnv;
  /**
   * Face `video-analyze` product (Settings SoT).
   * `XRK_VIDEO_ANALYZE` env still bypasses for CI.
   */
  videoAnalyzeProduct?: import("@xrkseek/exec-video-analyze").VideoAnalyzeProductConfig;
  /** Env overlay for video-analyze (Credentials `XRK_VIDEO_ANALYZE_OPENAI_KEY`). */
  videoAnalyzeEnv?: NodeJS.ProcessEnv;
  /**
   * Face `curated-memory` product: pass `false` to skip MEMORY.md / USER.md;
   * pass a provider to share Host Phase1 consolidation store with Agent tools.
   * `XRK_CURATED_MEMORY=0` env still force-disables for CI.
   */
  curatedMemory?: false | MemoryProvider;
  /**
   * Word for the agent memory zone in prompt headers (Settings seat titles).
   * Omitted → the memory package's neutral "member".
   */
  curatedMemoryAgentLabel?: string;
  /**
   * Face `locale` product (Settings SoT) — drives the harness `language` prompt
   * section so reasoning follows the UI language.
   */
  locale?: "zh" | "en" | "ja";
  /**
   * Auto-review tool pre (Host wires classifier tiers + enable gate).
   * Session Auto = no sandbox + per-call review — not a context-fragment.
   * Ask → Face approval via `setApprovalHandler`.
   */
  autoReviewPre?: import("@xrkseek/core-tools").PreHandler;
  /**
   * Turn-start fragments (Agent Team catalog + last-day 主线).
   * Seed AGENTS.md / skills stay on workspace inject.
   */
  contextFragmentProviders?: Array<
    | ReturnType<typeof createInstructionAuthorityFragmentProvider>
    | ReturnType<typeof createBossStatusFragmentProvider>
    | ReturnType<typeof createCollabBoardFragmentProvider>
    | ReturnType<typeof createSeatIdentityFragmentProvider>
    | ReturnType<typeof createSessionCapabilityFragmentProvider>
    | ReturnType<typeof createSessionPostureFragmentProvider>
    | ReturnType<typeof createSessionLanesFragmentProvider>
    | ReturnType<DshCompatApi["createCommunityPromptFragmentProvider"]>
  >;
  /** Face-backed working_directory tool (Host wires per session). */
  workingDirectoryTools?: import("@xrkseek/core-tools").WorkingDirectoryToolsOptions;
  /**
   * Face-backed create_worktree when the `git-worktrees` process plugin is loaded.
   */
  createWorktreeTools?: import("@xrkseek/core-tools").CreateWorktreeToolsOptions;
}) => Promise<AgentHandle>;

export type { SessionDrainControl } from "./drain-status.js";

export interface HostInstance {
  readonly id: string;
  readonly config: HostConfig;
  readonly store: SessionStore;
  readonly loader: PluginLoader;
  /** Plugin ids loaded via `runtime.pluginsDir` on spawn (may be empty). */
  readonly loadedPluginIds: readonly string[];
  readonly http: HarnessHttpServer;
  readonly drain: SessionDrainControl;
  readonly status: "starting" | "running" | "stopped";
  health(): {
    ok: boolean;
    status: string;
    port?: number;
    plugins?: readonly string[];
    /**
     * Listen-first surfaces: process plugins still loading after HTTP ready.
     * Tip lines should not read `process=0` as “none installed”.
     */
    pluginsDeferred?: boolean;
    /** Resolved MCP connect allow (Face Settings and/or env override). */
    mcpAllowConnect?: boolean;
  };
  stop(): Promise<void>;
}

export interface HostManager {
  spawn(
    config: HostConfig,
    factory: AgentFactory,
    options?: HostSpawnOptions,
  ): Promise<HostInstance>;
  get(id: string): HostInstance | undefined;
  list(): readonly HostInstance[];
  stop(id: string): Promise<void>;
  stopAll(): Promise<void>;
}

/** Face `removeUserPlugin` / `updateUserPlugin` — prefer composed mutate error over bare stderr. */
function facePluginMutateResult(result: PluginMutateResult): {
  readonly ok: boolean;
  readonly error?: string;
  readonly stdout: string;
  readonly stderr: string;
} {
  return {
    ok: result.ok,
    ...(result.error
      ? { error: result.error }
      : !result.ok && result.stderr
        ? { error: result.stderr }
        : {}),
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

export function createHostManager(): HostManager {
  const instances = new Map<string, HostInstance>();
  let seq = 0;

  return {
    async spawn(config, factory, options) {
      const log = options?.logger;
      const loadDshCompat = (
        opts: {
          searchDirs?: readonly string[];
          monorepoFallback?: boolean;
          cwd?: string;
        } = {},
      ) =>
        tryLoadDshCompat({
          ...opts,
          onWarn: (message) => log?.warn(message),
        });
      // Non-loopback bind: require API key + explicit CORS (see security-checklist).
      assertSecureHostBind({ config });
      if (installOutboundHttpProxy()) {
        log?.info("outbound HTTP proxy installed (HTTP(S)_PROXY / ALL_PROXY / NO_PROXY)");
      }
      const id = `host_${++seq}`;
      const sessionsDir = config.runtime.sessionsDir?.trim();
      let store: SessionStore;
      try {
        store = sessionsDir
          ? createPersistentSessionStore(sessionsDir)
          : createMemorySessionStore();
      } catch (err) {
        if (err instanceof SessionsDirInUseError) {
          log?.error(err.message);
          throw err;
        }
        throw err;
      }
      let invariantsRegistry: ReturnType<typeof mountInvariantsFailFast>["registry"] | undefined;
      if (config.runtime.invariantsFailFast) {
        const mounted = mountInvariantsFailFast(store);
        store = mounted.store;
        invariantsRegistry = mounted.registry;
        log?.info(
          "runtime invariants fail-fast enabled (XRK_INVARIANTS_FAIL_FAST)",
        );
      }
      const loader = createPluginLoader();
      const registry = createProviderRegistry();
      // Face / mutate / soft-disable always share this absolute path. Config may
      // omit pluginsDir until ~/.xrk/plugins exists; still reconcile when the
      // directory is present so Settings install/disable works in-process.
      const configuredPluginsDir = config.runtime.pluginsDir?.trim();
      const resolvedPluginsDir = configuredPluginsDir
        ? path.resolve(configuredPluginsDir)
        : path.join(resolveXrkHome(), "plugins");
      const managedPluginsRootReady = () => existsSync(resolvedPluginsDir);
      // Optional community adapter — resolve before Face so bridges can wire.
      // Bare import (node_modules) · staged `{pluginsDir}/@xrkseek/dsh-compat`.
      // Monorepo checkout only with XRK_DSH_COMPAT_MONOREPO=1. Missing = skip.
      // Register immediately so reconcile's disk `host.mjs` is skipped (same
      // module instance as tryLoad — no second ESM graph).
      {
        const dshBoot = await loadDshCompat({
          searchDirs: [resolvedPluginsDir],
        });
        if (dshBoot) {
          await dshBoot.ensureDshCompatHostPlugin(loader);
        }
      }

      // Product shells (Desktop · `xrkh web` · phone guest): listen / Fetch
      // ready first; process plugins catch up in background so cold start is
      // not pinned on every extension ESM graph (Cursor-like first paint).
      // Predicates live in `@xrkseek/workspace` — do not re-fork string compares
      // per call site (that is how `mobile` was left as fake `web`).
      const hostSurface = resolveRuntimeSurface();
      const deferManagedPlugins = isListenFirstSurface(hostSurface);
      const desktopShell = isDesktopShellSurface(hostSurface);
      // Built-ins loaded outside pluginsDir (dsh-compat Host fiber + sunflower
      // free LLM). Without preserveIds, Desktop's deferred reconcile unregisters
      // them → dispose clears XRK_SUNFLOWER_SIDECAR_KEY while the brand stays.
      const builtInPreserveIds = [
        DSH_COMPAT_HOST_PLUGIN_ID,
        SUNFLOWER_FREE_PLUGIN_ID,
      ] as const;
      let loadedPluginIds: string[] = [];
      // Listen-first: health.pluginsDeferred until the first reconcile settles
      // (including empty inventory / failed reconcile — not “forever zero”).
      let managedPluginsSettled = !deferManagedPlugins;
      const loadManagedPlugins = async (): Promise<void> => {
        try {
          if (!managedPluginsRootReady()) return;
          const bootPlugins = await reconcileManagedProcessPlugins(
            loader,
            resolvedPluginsDir,
            { preserveIds: [...builtInPreserveIds] },
          );
          loadedPluginIds = [...bootPlugins.ids];
          for (const failure of bootPlugins.failures) {
            log?.warn(
              `plugin load failed (${failure.id}): ${failure.message}`,
            );
          }
        } finally {
          managedPluginsSettled = true;
        }
      };
      if (!deferManagedPlugins) {
        await loadManagedPlugins();
      } else if (managedPluginsRootReady()) {
        log?.info(
          "deferring process-plugin reconcile until after HTTP listen",
        );
      }

      // File rules first, then kind:policy plugins. Delegate so a later
      // plugin refresh / policy-file watch rebuilds without swapping captures.
      let filePolicy = config.runtime.policyFile
        ? await loadPolicyRulesetFile(config.runtime.policyFile)
        : undefined;
      let policyEngine = composeHostPolicyEngine({
        ...(filePolicy !== undefined ? { file: filePolicy } : {}),
        plugins: loader.list(),
      });
      const policy = {
        evaluate: (subject: Parameters<typeof policyEngine.evaluate>[0]) =>
          policyEngine.evaluate(subject),
      };
      const rebuildPolicyEngine = (): void => {
        policyEngine = composeHostPolicyEngine({
          ...(filePolicy !== undefined ? { file: filePolicy } : {}),
          plugins: loader.list(),
        });
      };
      const policyFileWatch = config.runtime.policyFile
        ? watchPolicyFile({
            filePath: config.runtime.policyFile,
            onReload: (next) => {
              filePolicy = next;
              rebuildPolicyEngine();
              log?.info(`policy reloaded (${config.runtime.policyFile})`);
            },
            onError: (err) => {
              const msg = err instanceof Error ? err.message : String(err);
              log?.warn(`policy reload skipped: ${msg}`);
            },
          })
        : undefined;

      const hostPublic = {
        host: config.runtime.host,
        port: config.runtime.port,
        workspaceRoot: config.runtime.workspaceRoot,
        preset: config.runtime.preset,
        corsOrigin: String(config.runtime.corsOrigin),
        rateLimitPerMinute: config.runtime.rateLimitPerMinute,
        // Always absolute so Face inventory / soft-disable match mutate + overlay.
        pluginsDir: resolvedPluginsDir,
        /** Active product home (`XRK_HOME`) — read-only; Desktop relocates via pref + restart. */
        xrkHome: resolveXrkHome(),
        webDistConfigured: Boolean(config.runtime.webDist),
        cordisHostApplied: [] as string[],
        cordisHostPackages: [] as Array<{
          packageName: string;
          rpcChannels: string[];
        }>,
        processChannels: [] as Array<{
          pluginId: string;
          channelId: string;
          displayName?: string;
        }>,
      };

      const mcpSpecs = resolveMcpSpecs(config);
      const mcpFileSourced = configuredMcpSpecs(config).length === 0;
      let mcpAllowConnect = resolveMcpAllowConnect(config);
      if (mcpSpecs.length > 0) {
        log?.info(
          `mcp desired ${mcpSpecs.length} (source=${mcpFileSourced ? "host-settings" : "env/config"}; allow=${mcpAllowConnect ? "on" : "off"}; connect after HTTP ready)`,
        );
      }
      let invalidateAgents: () => Promise<void> = async () => {};
      /** Sessions skipped mid-turn; invalidate once drain goes idle. */
      const pendingAgentInvalidate = new Set<string>();
      const drainActiveBox: {
        isActive: (sessionId: string) => boolean;
        activeIds: () => readonly string[];
      } = {
        isActive: () => false,
        activeIds: () => [],
      };
      /** Soft-detach MCP while drains hold mid-turn tool handles. */
      const mcpDeferred = createMcpDeferredDispose({
        detach: (id) => loader.detach(id),
        unregister: (id) => loader.unregister(id),
        isBusy: () =>
          drainActiveBox.activeIds().length > 0 ||
          pendingAgentInvalidate.size > 0,
      });
      const mcpUnregister = async (pluginId: string) => {
        await mcpDeferred.remove(pluginId);
        loadedPluginIds = loadedPluginIds.filter((x) => x !== pluginId);
      };
      /** Mutable Face inventory — Host splices after MCP reconcile / health. */
      const facePlugins: RegisteredPlugin[] = [];
      const refreshFacePlugins = () => {
        facePlugins.splice(0, facePlugins.length, ...loader.list());
        wireCompositionLlm(registry, { plugins: loader.list() });
        wireCompositionChannels({ plugins: loader.list() });
        rebuildPolicyEngine();
        hostPublic.processChannels = collectChannelPluginRegistrations(
          loader.list(),
        ).map((row) => ({
          pluginId: row.pluginId,
          channelId: row.channelId,
          ...(row.displayName !== undefined
            ? { displayName: row.displayName }
            : {}),
        }));
      };
      let notifyMcpOverlay: () => void = () => {
        refreshFacePlugins();
      };
      const attachments = createLocalAttachmentStore({
        xrkHome: resolveXrkHome(),
      });
      /** Filled after Face boot — MCP image gate reads live Registry modalities. */
      const faceForModality: { current?: FaceRuntime } = {};
      const mcpImageAdmission = {
        attachments,
        allowsImageInput: () =>
          faceForModality.current
            ? liveRouteAllowsImageInput(faceForModality.current)
            : false,
      };
      const mcpHooks = {
        onToolsChanged: () => invalidateAgents(),
        onHealthChanged: () => {
          notifyMcpOverlay();
        },
      };
      const registerMcpPlugin = (plugin: RegisteredPlugin) => {
        loader.register(plugin);
        if (!loadedPluginIds.includes(plugin.id)) {
          loadedPluginIds = [...loadedPluginIds, plugin.id];
        }
      };
      const mcpReconcileOptions = (
        desired: readonly McpServerSpec[],
        allowConnect: boolean,
      ) => ({
        desired,
        list: () => loader.list(),
        register: registerMcpPlugin,
        unregister: mcpUnregister,
        retained: () => mcpDeferred.retained(),
        policy,
        allowConnect,
        workspaceRoot: config.runtime.workspaceRoot,
        imageAdmission: mcpImageAdmission,
        ...mcpHooks,
      });
      let mcpClosed = false;
      let mcpSyncTail: Promise<unknown> = Promise.resolve();
      /** Last reconcile overlay — applied when `notifyMcpOverlay` is wired to Face. */
      let lastMcpReconcileOverlay:
        | {
            readonly connectFailures: readonly {
              readonly serverName: string;
              readonly message: string;
            }[];
            readonly parked: readonly string[];
            readonly connecting: readonly string[];
          }
        | undefined;
      const enqueueMcpReconcile = (
        label: string,
        desired: readonly McpServerSpec[],
        allowConnect: boolean,
      ) => {
        const run = mcpSyncTail.then(async () => {
          if (mcpClosed) {
            return { failures: [], parked: [], added: [], removed: [], kept: [] };
          }
          const result = await reconcileMcpToolPlugins({
            ...mcpReconcileOptions(desired, allowConnect),
            onConnectProgress: async ({ phase, serverName }) => {
              if (mcpClosed) return;
              const prev = lastMcpReconcileOverlay;
              const connecting = new Set(prev?.connecting ?? []);
              if (phase === "connecting") connecting.add(serverName);
              else connecting.delete(serverName);
              lastMcpReconcileOverlay = {
                connectFailures: prev?.connectFailures ?? [],
                parked: prev?.parked ?? [],
                connecting: [...connecting],
              };
              // Live row badges: refresh connected plugins + push overlay mid-serial.
              notifyMcpOverlay();
              if (phase === "connecting") {
                log?.info(`mcp ${label}: connecting ${serverName}`);
              }
            },
          });
          if (mcpClosed) return result;
          logMcpReconcile(log, label, result);
          lastMcpReconcileOverlay = {
            connectFailures: result.failures,
            parked: result.parked,
            connecting: [],
          };
          // Boot/reconcile used to refresh plugins only — Settings MCP card kept
          // stale `parked` until a manual save. Push the same overlay event as
          // health changes so connected/parked badges update live.
          notifyMcpOverlay();
          await invalidateAgents();
          return result;
        });
        mcpSyncTail = run.then(
          () => undefined,
          () => undefined,
        );
        return run;
      };
      // Face/HTTP first (Codex-style): MCP stdio/HTTP handshake must not block spawn.
      refreshFacePlugins();

      const agentCache = createHostAgentCache(loader.list(), { hostId: id });
      /** Per-session workspace MCP overlay fingerprint (invalidate on change). */
      const workspaceMcpFpBySession = new Map<string, string>();
      /** Community Cordis tools we registered onto each session agent (for drop/replace). */
      const communityToolsTrackedBySession = new Map<string, Set<string>>();
      const communityToolsFpBySession = new Map<string, string>();
      const workspaceMcpPool = createWorkspaceMcpPool({
        allowConnect: () => mcpAllowConnect,
        onToolsChanged: () => {
          void invalidateAgents();
        },
        onHealthChanged: () => {
          notifyMcpOverlay();
        },
      });
      // MCP remount / settings_mutate runs inside an active drain. Aborting that
      // agent mid-tool yields "Error: tool call aborted". Skip active sessions
      // and invalidate them after the turn settles. Soft-detach (not dispose)
      // MCP clients until those drains go idle — see mcpDeferred.
      invalidateAgents = async () => {
        await agentCache.invalidateAll({
          skip: (sessionId) => {
            // Drain-active: mid-turn on the Hub bookkeeping path.
            // isBusy: subagent / edge cases where latch is live but drain
            // was not marked — disposing those was painting disposed 「已停止」.
            // isMaterializing: has a scope but no handle yet (agent still being
            // built). Disposing it aborts that build with "agent scope disposed
            // during materialize", which a fresh spawn hits immediately.
            if (
              !drainActiveBox.isActive(sessionId) &&
              !agentCache.isBusy(sessionId) &&
              !agentCache.isMaterializing(sessionId)
            ) {
              return false;
            }
            pendingAgentInvalidate.add(sessionId);
            return true;
          },
          // Idle parent of a busy nested worker: hold until the child drains,
          // else parent.dispose cascades and paints the worker 「已停止」.
          onHold: (sessionId) => {
            pendingAgentInvalidate.add(sessionId);
          },
        });
        await mcpDeferred.flush();
      };
      const lastDrainResult = new Map<string, AgentRunResult>();

      // Remote cwd: env `XRK_SSH_HOST` only (CI / headless). Product Settings
      // no longer peeks `ssh-remote` — remote workspaces go through MCP.
      // Optional pluggable ExecEnvironment (HTTP sidecar · memory CI world) when SSH is off.
      let sshWorld: SshExecutionWorld | undefined;
      let envWorld: ExecWorld | undefined;
      /** Local Host cwd before SSH workspace swap (browse/settings anchor). */
      let localHostRoot: string | undefined;
      let execWorldKind: "ssh" | "http" | "memory" | undefined;
      try {
        const sshConfig = resolveSshConfig(process.env);
        if (sshConfig) {
          execWorldKind = "ssh";
          localHostRoot = config.runtime.workspaceRoot;
          sshWorld = await createSshExecutionWorldReady({ config: sshConfig });
          // Tool coordinates are the remote workspace; Face session cwd follows.
          (config.runtime as { workspaceRoot: string }).workspaceRoot =
            sshWorld.workspaceRoot;
        } else {
          const envKind = String(process.env.XRK_EXEC_ENVIRONMENT ?? "")
            .trim()
            .toLowerCase();
          if (envKind === "http" || envKind === "memory") {
            execWorldKind = envKind;
            const provider = resolveExecEnvironment({ env: process.env });
            envWorld = await provider.createWorld({
              workspaceRoot: config.runtime.workspaceRoot,
            });
          }
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(
          execWorldKind === "http"
            ? `HTTP exec environment: ${message}`
            : execWorldKind === "memory"
              ? `Memory exec environment: ${message}`
              : `SSH remote workspace: ${message}`,
          { cause: err },
        );
      }

      // Codex-shaped outbound allowlist audit → Host logger (not MITM).
      setOutboundAllowlistAuditObserver((ev) => {
        log?.debug(
          `web-fetch-allowlist ${ev.decision} ${ev.host} (${ev.source}: ${ev.reason})`,
        );
      });

      /**
       * Read the explicit extra file-write roots carried by the `permission`
       * settings namespace. Live (re-read per agent resolve and per shell
       * spawn), tolerant of a missing runtime / namespace / field, and
       * sanitized to absolute paths: a malformed setting must widen nothing,
       * never crash agent spawn. Shared by the fs tools AND the shared shell
       * sandbox so both honor one allowlist.
       */
      const readPermissionExtraWritableRoots = (): readonly string[] => {
        const rt = faceBox.runtime;
        if (!rt) return [];
        let view: { value?: unknown } | undefined;
        try {
          view = rt.settingsNamespaces.view("permission");
        } catch {
          return []; // namespace not registered in this composition
        }
        const value = view?.value;
        if (!value || typeof value !== "object") return [];
        const roots = (value as { extraWritableRoots?: unknown }).extraWritableRoots;
        if (!Array.isArray(roots)) return [];
        // Absolute dedicated dirs only — relative / drive-root must widen nothing.
        return sanitizeExtraWritableRoots(roots);
      };

      /**
       * Channel desk backing this session — its own channel workspace, or a
       * desk worn by an ancestor via `subagent(channel_id=…)`. Company /
       * 向阳 / agent-home seats → undefined. Protocol desks (IM included)
       * return their own id; callers decide whether to clamp.
       */
      const channelDeskIdForSession = (
        sessionId: string | undefined,
      ): string | undefined => {
        if (!sessionId) return undefined;
        const rt = faceBox.runtime;
        if (!rt) return undefined;
        const wsId = rt.workspaces.workspaceIdOf(sessionId);
        const wsKind = wsId ? rt.workspaces.get(wsId)?.kind : undefined;
        if (wsId && isChannelWorkspaceId(wsId, wsKind)) return wsId;
        return resolveInheritedWornChannelId(rt, sessionId);
      };

      /** Desk-level writable whitelist (DeployManifest `extraWritableRoots`). */
      const channelDeskWritableRoots = (deskId: string): readonly string[] => {
        const deploy = readChannelDeploy(resolveXrkHome(), deskId);
        return sanitizeExtraWritableRoots(deploy?.extraWritableRoots ?? []);
      };

      // Filled after Face attaches — closures below read it at spawn time.
      const sessionCwdBox: {
        get?: (sessionId: string) => string | undefined;
      } = {};
      const sessionWorkspaceRoot = (
        sessionId: string | undefined,
      ): string =>
        (sessionId ? sessionCwdBox.get?.(sessionId)?.trim() : undefined) ||
        config.runtime.workspaceRoot;

      const sharedPty =
        !sshWorld &&
        (config.runtime.preset === "harness" ||
          config.runtime.preset === "server")
          ? createDefaultPtyAccess({
              workspaceRoot: config.runtime.workspaceRoot,
              resolveWorkspaceRoot: sessionWorkspaceRoot,
            })
          : undefined;

      const sharedShell =
        config.runtime.preset === "harness" || config.runtime.preset === "server"
          ? createLocalShell({
              subprocess: sshWorld
                ? sshWorld.subprocess
                : envWorld
                  ? envWorld.subprocess
                  : createLocalSubprocess(),
              defaultCwd: config.runtime.workspaceRoot,
              // Same dir as hostReadableRoots — job_output spill paths are tool-readable.
              spillDir: defaultSpillDir(),
              // Face `bash.backend`: auto follows OS; bash/cmd/pwsh pin the interpreter.
              resolveBackend: () => {
                const rt = faceBox.runtime;
                if (!rt) return undefined;
                const bashNs = rt.settingsNamespaces.view("bash").value as Record<
                  string,
                  unknown
                >;
                const raw =
                  typeof bashNs.backend === "string"
                    ? bashNs.backend.trim().toLowerCase()
                    : "auto";
                if (raw === "bash" || raw === "cmd" || raw === "pwsh") return raw;
                return undefined;
              },
              // Host-wide shared registry — sandbox confine resolves lazily so
              // Face settings + per-session sandboxMode / session cwd are read
              // at spawn time, not at shell creation (faceBox / sessionCwd
              // arrive later). This is the production path the harness
              // preset's `sharedShell ??` branch would otherwise bypass.
              prepareArgv: createHostShellPrepareArgv({
                workspaceRoot: config.runtime.workspaceRoot,
                readWorkspaceRoot: sessionWorkspaceRoot,
                readSandboxSettings: () => {
                  const rt = faceBox.runtime;
                  if (!rt) return undefined;
                  return rt.settingsNamespaces.view("sandbox").value as Record<
                    string,
                    unknown
                  >;
                },
                // Same allowlist as fs tools (Settings base / Host fallback
                // includes product home) ∪ session path-overreach grants.
                readExtraWritableRoots: (sessionId) => {
                  // Outsource desks (and worn desk children): the desk's own
                  // whitelist ∪ session overreach grants — never company
                  // Settings roots / `{XRK_HOME}` base.
                  const deskId = channelDeskIdForSession(sessionId);
                  if (deskId) {
                    const deskRoots = channelDeskWritableRoots(deskId);
                    const session =
                      sessionId && faceBox.runtime
                        ? faceBox.runtime.pathAllowlist.list(sessionId)
                        : [];
                    return session.length > 0
                      ? [...deskRoots, ...session]
                      : [...deskRoots];
                  }
                  const roots = readPermissionExtraWritableRoots();
                  const base =
                    roots.length > 0 ? [...roots] : [resolveXrkHome()];
                  const session =
                    sessionId && faceBox.runtime
                      ? faceBox.runtime.pathAllowlist.list(sessionId)
                      : [];
                  const out =
                    session.length > 0 ? [...base, ...session] : base;
                  // Linked worktree: grant validated git common dir (non-Win).
                  if (sessionId && faceBox.runtime) {
                    const wsId =
                      faceBox.runtime.workspaces.workspaceIdOf(sessionId);
                    const wsKind = wsId
                      ? faceBox.runtime.workspaces.get(wsId)?.kind
                      : undefined;
                    if (!isChannelWorkspaceId(wsId, wsKind)) {
                      const cwd = resolveSessionCwd(
                        faceBox.runtime,
                        sessionId,
                      );
                      const grant = resolveLinkedWorktreeGitCommonDir(cwd, {
                        alreadyWritableRoots: out,
                      });
                      if (grant) out.push(grant);
                    }
                  }
                  return out;
                },
                readSandboxMode: (sessionId) => {
                  const rt = faceBox.runtime;
                  const wsId = sessionId
                    ? rt?.workspaces.workspaceIdOf(sessionId)
                    : undefined;
                  // Outsource desks (and worn desk children): never
                  // danger-full-access (legacy pins ignored). Protocol seats
                  // (IM) keep their locked full-access branch below.
                  if (sessionId) {
                    const deskId = channelDeskIdForSession(sessionId);
                    if (deskId && !isLockedFullAccessWorkspaceId(deskId)) {
                      const mode = effectiveSandboxMode(
                        readSessionEvents(store, sessionId),
                      );
                      return mode === "danger-full-access"
                        ? "workspace-write"
                        : mode;
                    }
                  }
                  // 向阳 / IM only: shell matches locked full access (no confine).
                  if (
                    sessionId &&
                    rt &&
                    isLockedFullAccessWorkspaceId(wsId)
                  ) {
                    return "danger-full-access";
                  }
                  return effectiveSandboxMode(
                    sessionId ? readSessionEvents(store, sessionId) : [],
                  );
                },
                remoteExecution: sshWorld !== undefined,
                env: process.env,
              }),
            })
          : undefined;

      /** Session-keyed browser pages — survives agent invalidate (Hermes task_id map). */
      const sharedBrowser =
        config.runtime.preset === "harness" || config.runtime.preset === "server"
          ? createBrowserRuntimeRegistry()
          : undefined;

      const ensureSession = (sid?: string) => newSession(store, sid).id;

      const faceBox: {
        approvals?: FaceApprovalBroker;
        questions?: FaceQuestionBroker;
        runtime?: FaceRuntime;
      } = {};

      /**
       * Per-session layered zones: global · workspace · agent · session.
       *
       * Each zone follows one axis, and each axis is resolved from live facts —
       * never from the seat's current shape alone:
       * - workspace → the room the session lives in (`workspaceIdOf`).
       * - agent → the *person*, whether it is wearing a dispatched child link
       *   (subagent) or sitting in its own office (agent-home identity).
       * - session → the delegation TREE root, so a parent and every child it
       *   spawns share one workbench. `humanFacingSessionId` walks the parent
       *   chain and stops at forks, exactly the boundary we want.
       */
      /** Seat-title word for the agent memory zone (Settings ui-presence). */
      const sessionAgentTitle = (
        rt: FaceRuntime | undefined,
      ): string | undefined => {
        if (!rt) return undefined;
        // Prefer `locale.preference`; older Desktop builds only wrote `ui.locale`.
        const localeNs = rt.settingsNamespaces.view("locale")
          .value as Record<string, unknown>;
        const uiNs = rt.settingsNamespaces.view("ui")
          .value as Record<string, unknown>;
        const localeRaw =
          localeNs.preference ?? uiNs.locale;
        return readSeatTitles(
          rt.settingsNamespaces.view("ui-presence").value as Record<
            string,
            unknown
          >,
          readUiLocalePreference(
            typeof localeRaw === "string"
              ? { preference: localeRaw }
              : localeNs,
          ),
        ).agent;
      };
      const curatedMemoryForSession = (sessionId: string): MemoryProvider => {
        const rt = faceBox.runtime;
        const workspaceId = rt?.workspaces.workspaceIdOf(sessionId);
        const treeRoot = rt?.subagents.humanFacingSessionId(sessionId) ?? sessionId;
        const wsRowMem = workspaceId ? rt?.workspaces.get(workspaceId) : undefined;
        // Channel desks never inherit company home / roster memory zones.
        const channelIsolated = Boolean(
          workspaceId && isChannelWorkspaceId(workspaceId, wsRowMem?.kind),
        );
        // One resolver for "which person wears this seat" — the same function
        // the seat card uses, so memory and identity can never disagree.
        const agentId = channelIsolated
          ? undefined
          : rt
            ? sessionSeatMemberId(rt, sessionId)
            : undefined;
        const agentLabel = sessionAgentTitle(rt);
        const memNs = rt?.settingsNamespaces.view("curated-memory").value as
          | Record<string, unknown>
          | undefined;
        const limits = memNs
          ? {
              ...(typeof memNs.memoryLimit === "number"
                ? { memory: memNs.memoryLimit }
                : {}),
              ...(typeof memNs.userLimit === "number"
                ? { user: memNs.userLimit }
                : {}),
            }
          : undefined;
        const deskPath = wsRowMem?.path?.trim();
        const layered = createLayeredCuratedMemoryStore({
          sessionId: treeRoot,
          ...(workspaceId ? { workspaceId } : {}),
          ...(agentId ? { agentId } : {}),
          defaultScope: agentId ? "agent" : "session",
          ...(agentLabel ? { agentLabel } : {}),
          ...(limits ? { limits } : {}),
          ...(channelIsolated
            ? {
                excludeScopes: ["global", "agent"] as const,
                ...(deskPath
                  ? { memoryRoot: path.join(deskPath, ".xrk", "memories") }
                  : {}),
              }
            : {}),
        });
        return Object.assign(layered, {
          providerName: "layered",
          isAvailable: () => true,
        });
      };
      const consolidateCuratedMemoryForSession = (sessionId: string): void => {
        try {
          const rt = faceBox.runtime;
          const memEnvRaw = String(process.env.XRK_CURATED_MEMORY ?? "").trim();
          let enabled = memEnvRaw !== "" ? memEnvRaw !== "0" : true;
          let phase2Llm = false;
          if (memEnvRaw === "" && rt) {
            const memNs = rt.settingsNamespaces.view("curated-memory")
              .value as Record<string, unknown>;
            enabled = memNs.enabled !== false;
            phase2Llm = memNs.phase2Llm === true;
          }
          const phase2Env = String(
            process.env.XRK_CURATED_MEMORY_PHASE2 ?? "",
          ).trim();
          if (phase2Env === "1" || phase2Env.toLowerCase() === "true") {
            phase2Llm = true;
          }
          if (!enabled) return;
          const userTexts: string[] = [];
          const assistantTexts: string[] = [];
          for (const event of readSessionEvents(store, sessionId)) {
            if (event.type === "user/message") {
              if (!isHumanUserMessageSource(event.source)) continue;
              const text = flattenText(event.content).trim();
              if (text) userTexts.push(text);
              continue;
            }
            if (event.type === "assistant/message") {
              const text = flattenText(event.content ?? "").trim();
              if (text) assistantTexts.push(text);
            }
          }
          if (userTexts.length === 0) return;
          // Fold into this session's layered zones (not the home-wide global store).
          const memStore = curatedMemoryForSession(sessionId);
          void (async () => {
            let phase2Complete:
              | ((prompt: string) => Promise<string>)
              | undefined;
            if (phase2Llm) {
              const llm = llmResolverBox.resolve?.(sessionId);
              if (llm?.chat) {
                phase2Complete = async (prompt) => {
                  const out = await llm.chat({
                    messages: [{ role: "user", content: prompt }],
                  });
                  return String(out.content ?? "");
                };
              }
            }
            const report = await runCuratedMemoryConsolidate({
              store: memStore,
              sessionId,
              userTexts,
              assistantTexts,
              ...(phase2Complete ? { phase2Complete } : {}),
              ...(phase2Llm ? { phase2Requested: true } : {}),
              providerKind: memStore.providerName,
            });
            if (rt) {
              rt.curatedMemoryConsolidate = {
                sessionId: report.sessionId,
                at: report.at,
                phase1Written: report.phase1Written,
                phase2: report.phase2,
                phase2Written: report.phase2Written,
                ...(report.skipped ? { skipped: report.skipped } : {}),
                ...(report.providerKind
                  ? { providerKind: report.providerKind }
                  : {}),
              };
            }
          })();
        } catch {
          /* best-effort — Host stop / archive must continue */
        }
      };
      const runWorkspaceSkillCurator = (): void => {
        try {
          void runSkillCurator({
            workspaceRoot: config.runtime.workspaceRoot,
          });
        } catch {
          /* best-effort — Host stop must continue */
        }
      };
      const llmResolverBox: {
        resolve?: (sessionId: string) => LlmAdapter | undefined;
      } = {};
      const pluginSettingsBox: {
        read?: () => {
          maxParallelToolCalls?: number;
          maxSteps?: number;
          autoContinueOnMaxTokens?: boolean;
          autoContinueMaxRounds?: number;
          toolOrder?: readonly string[];
          toolSettle?: "serial" | "parallel";
          llmRetryMaxRetries?: number;
          bashLimits?: {
            timeoutMs?: number;
            maxOutputBytes?: number;
            foregroundYieldMs?: number;
          };
          compaction?: {
            strategy?:
              | "prune-summary"
              | "prune-only"
              | "summary-only"
              | "off";
          };
          toolResultMaxInlineBytes?: number;
          webSearch?: import("@xrkseek/exec-web").SearchAccessConfig;
          workspaceInject?: {
            readonly maxChars?: number;
            readonly homeVendors?: readonly ("agents" | "claude" | "codex")[];
            readonly workspaceVendors?: readonly (
              | "agents"
              | "claude"
              | "codex"
              | "cursor"
              | "github"
            )[];
            readonly extraStandingRoots?: readonly {
              readonly scope: "home" | "workspace";
              readonly path: string;
            }[];
            readonly extraWorkspaceRoots?: readonly string[];
            readonly includeUserHomeSkills?: boolean;
            readonly includeWorkspaceConvention?: boolean;
            readonly audience?: "user" | "subagent" | "minimal";
            readonly injectProfile?:
              | "company"
              | "seat"
              | "sandbox-thin"
              | "sandbox-zero";
          };
          sessionTelemetry?: import("@xrkseek/session-telemetry").SessionTelemetryProductConfig;
          sandbox?: import("@xrkseek/exec-sandbox").SandboxProductConfig;
          computerUseProduct?: import("@xrkseek/exec-computer-use").ComputerUseProductConfig;
          computerUseEnv?: NodeJS.ProcessEnv;
          gitAttribution?: {
            readonly enabled?: boolean;
          };
          browserProduct?: import("@xrkseek/exec-web").BrowserProductConfig;
          voiceProduct?: import("@xrkseek/exec-voice").VoiceProductConfig;
          voiceEnv?: NodeJS.ProcessEnv;
          imageGenProduct?: import("@xrkseek/exec-image-gen").ImageGenProductConfig;
          imageGenEnv?: NodeJS.ProcessEnv;
          videoGenProduct?: import("@xrkseek/exec-video-gen").VideoGenProductConfig;
          videoGenEnv?: NodeJS.ProcessEnv;
          videoAnalyzeProduct?: import("@xrkseek/exec-video-analyze").VideoAnalyzeProductConfig;
          videoAnalyzeEnv?: NodeJS.ProcessEnv;
          curatedMemory?: false | MemoryProvider;
          /** Face `locale.preference` — reasoning/reply language directive. */
          locale?: "zh" | "en" | "ja";
        };
      } = {};
      const sessionPresetBox: {
        get?: (sessionId: string) => string | undefined;
      } = {};
      const hostStatusBox: {
        publish?: (sessionId: string, running: boolean) => void;
      } = {};
      /**
       * False once stop() begins. Gates deferred drain-idle publishes,
       * post-listen plugin/warmup work, and MCP boot timers so they cannot
       * race a closed session store or a torn-down loader.
       */
      let hostLive = true;

      const lineage: { parentOf: (sessionId: string) => string | undefined } = {
        parentOf: () => undefined,
      };

      // Sidebar agent-opens / agent-terminals — Host registries (not plugin host.mjs).
      const agentOpenRegistry = new AgentOpenRegistry();
      const agentPtyRegistry = new AgentPtyRegistry();
      // Filled in attachExtras — Desktop HTTP PTY (no WS upgrade when listen:false).
      const sidebarPtyHttp: {
        handle?: (req: IncomingMessage, res: ServerResponse) => boolean;
      } = {};
      const cronBox: { scheduler?: CronScheduler | undefined } = {};

      /** text_to_speech only on 老板-created seats (creator sticky ≠ later 委派方). */
      const ensureBossTextToSpeech = (
        agent: { tools?: { get(name: string): unknown; register(tool: unknown): void } },
        sid: string,
      ): void => {
        const rt = faceBox.runtime;
        if (!rt || !agent.tools) return;
        if (!sessionCreatedByBoss(rt, sid)) return;
        if (agent.tools.get("text_to_speech")) return;
        const ttsNs = rt.settingsNamespaces.view("tts").value as Record<
          string,
          unknown
        >;
        if (ttsNs.enabled !== true) return;
        const ttsBase =
          typeof ttsNs.baseUrl === "string" && ttsNs.baseUrl.trim()
            ? ttsNs.baseUrl.trim()
            : undefined;
        const ttsVoice =
          typeof ttsNs.voice === "string" && ttsNs.voice.trim()
            ? ttsNs.voice.trim()
            : undefined;
        const ttsVoiceEn =
          typeof ttsNs.voiceEn === "string" && ttsNs.voiceEn.trim()
            ? ttsNs.voiceEn.trim()
            : undefined;
        const ttsLanguageRaw =
          typeof ttsNs.language === "string"
            ? ttsNs.language.trim().toLowerCase()
            : "";
        const ttsLanguage =
          ttsLanguageRaw === "zh" ||
          ttsLanguageRaw === "en" ||
          ttsLanguageRaw === "auto"
            ? ttsLanguageRaw
            : undefined;
        const ttsModel =
          typeof ttsNs.model === "string" && ttsNs.model.trim()
            ? ttsNs.model.trim()
            : undefined;
        const ttsProxy =
          typeof ttsNs.proxy === "string" && ttsNs.proxy.trim()
            ? ttsNs.proxy.trim()
            : undefined;
        const voiceKey =
          rt.credentials.peek("voice.openai")?.trim() ||
          process.env.XRK_VOICE_OPENAI_KEY?.trim() ||
          "";
        const voiceEnv: NodeJS.ProcessEnv | undefined = voiceKey
          ? { ...process.env, XRK_VOICE_OPENAI_KEY: voiceKey }
          : undefined;
        const ttsEngine =
          typeof ttsNs.engine === "string" && ttsNs.engine.trim()
            ? ttsNs.engine.trim().toLowerCase()
            : "edge";
        const access = createVoiceAccess({
          direction: "tts",
          engine: ttsEngine,
          ...(ttsBase ? { baseUrl: ttsBase } : {}),
          ...(ttsVoice ? { voice: ttsVoice } : {}),
          ...(ttsModel ? { model: ttsModel } : {}),
          ...(ttsProxy ? { proxy: ttsProxy } : {}),
          ...(voiceEnv ? { env: voiceEnv } : {}),
        });
        agent.tools.register(
          createSpeakTool({
            direction: "tts",
            engine: ttsEngine,
            ...(access.service ? { service: access.service } : {}),
            ...(voiceEnv ? { env: voiceEnv } : {}),
            ...(ttsVoice !== undefined || ttsVoiceEn !== undefined
              ? {
                  voices: {
                    ...(ttsVoice !== undefined ? { zh: ttsVoice } : {}),
                    ...(ttsVoiceEn !== undefined ? { en: ttsVoiceEn } : {}),
                  },
                }
              : {}),
            ...(ttsLanguage !== undefined ? { language: ttsLanguage } : {}),
            attachments,
          }),
        );
      };

      const resolveAgent = async (sessionId: string) => {
        // Cache composition binding only — never treat AgentHandle as transcript source (ADR-0003).
        const parentSessionId = lineage.parentOf(sessionId);
        // Light ensure before composition freezes workspaceRoot: mapped cwd
        // (worktree / working_directory) and product channel desks (ACP/…) so a
        // deleted empty desk rematerializes instead of spawning with a missing cwd.
        const earlyWsId = faceRuntime.workspaces.workspaceIdOf(sessionId);
        const earlyWsRow = earlyWsId
          ? faceRuntime.workspaces.get(earlyWsId)
          : undefined;
        if (
          faceBox.runtime &&
          (faceBox.runtime.sessionCwds.has(sessionId) ||
            earlyWsRow?.kind === "channel")
        ) {
          await ensureSessionWorkingDirectory(
            faceBox.runtime,
            sessionId,
          ).catch(() => undefined);
        }
        const sessionRoot =
          sessionCwdBox.get?.(sessionId) ?? config.runtime.workspaceRoot;
        const wsId = earlyWsId;
        const wsRow = earlyWsRow;
        const agentPreset =
          wsId === IM_WORKSPACE_ID
            ? IM_AGENT_PRESET_ID
            : wsId === XIANGYANG_WORKSPACE_ID
              ? QICHUANG_AGENT_PRESET_ID
              : sessionPresetBox.get?.(sessionId) ??
                (faceBox.runtime
                  ? effectiveSessionAgentPreset(faceBox.runtime, sessionId)
                  : undefined) ??
                config.runtime.preset;
        // MCP *usage*: global + session workspace `.xrk/mcp.json`, plus the
        // seated member's agent-home overlay when distinct (skills already
        // travel with the member — home MCP rides along the same way).
        // Channel sandboxes are isolated: desk `.xrk/mcp.json` only — no
        // company Host MCP, no agent-home overlay.
        // Config/mount Settings tools stay on 奇创 (Face bind).
        const channelIsolated = isChannelWorkspaceId(wsId, wsRow?.kind);
        let mcpSessionRoot = "";
        let mcpHomeRoot = "";
        let sessionMcpOverlay = emptyWorkspaceMcpOverlay();
        let homeMcpOverlay = emptyWorkspaceMcpOverlay();
        {
          const root = (wsRow?.path ?? sessionRoot).trim();
          if (root) {
            mcpSessionRoot = root;
            sessionMcpOverlay = readWorkspaceMcpJson(mcpSessionRoot);
          }
          if (!channelIsolated) {
            const rt = faceBox.runtime;
            const memberId = rt ? sessionSeatMemberId(rt, sessionId) : undefined;
            if (memberId && rt) {
              const homeRow = rt.workspaces.findAgentHomeByMember(memberId);
              // Prefer registered agent-home path; else disk agent-homes/<id>.
              const rosterHome = rt.agentRoster.home?.trim();
              const homePath =
                homeRow?.path?.trim() ||
                (rosterHome
                  ? path.join(rosterHome, "agent-homes", memberId)
                  : "");
              if (homePath && homePath !== mcpSessionRoot) {
                mcpHomeRoot = homePath;
                homeMcpOverlay = readWorkspaceMcpJson(mcpHomeRoot);
              }
            }
          }
        }
        const workspaceMcpOverlay = channelIsolated
          ? sessionMcpOverlay
          : mergeWorkspaceMcpOverlays(sessionMcpOverlay, homeMcpOverlay);
        {
          const prevMcpFp = workspaceMcpFpBySession.get(sessionId);
          const fpKey = `${wsId ?? ""}\0${mcpSessionRoot}\0${mcpHomeRoot}\0${workspaceMcpOverlay.fingerprint}`;
          if (prevMcpFp !== undefined && prevMcpFp !== fpKey) {
            // Prefer Face invalidate so process-local Face maps stay in sync
            // with agentCache (soft-defer still owned by Host invalidateAgent).
            if (faceBox.runtime?.invalidateAgent) {
              await faceBox.runtime.invalidateAgent(sessionId);
            } else {
              await deferBusyAgentInvalidate({
                sessionId,
                drainActive: drainActiveBox.isActive(sessionId),
                busy: agentCache.isBusy(sessionId),
                materializing: agentCache.isMaterializing(sessionId),
                defer: (id) => {
                  pendingAgentInvalidate.add(id);
                },
                invalidate: (id) => agentCache.invalidate(id),
              });
            }
          }
          workspaceMcpFpBySession.set(sessionId, fpKey);
        }
        {
          // Nekowhale Settings remount flips tools; invalidate when set changes.
          const fp = getDshCompat()?.communityHostToolsFingerprint();
          if (fp !== undefined) {
            const prev = communityToolsFpBySession.get(sessionId);
            if (prev !== undefined && prev !== fp) {
              if (faceBox.runtime?.invalidateAgent) {
                await faceBox.runtime.invalidateAgent(sessionId);
              } else {
                await deferBusyAgentInvalidate({
                  sessionId,
                  drainActive: drainActiveBox.isActive(sessionId),
                  busy: agentCache.isBusy(sessionId),
                  materializing: agentCache.isMaterializing(sessionId),
                  defer: (id) => {
                    pendingAgentInvalidate.add(id);
                  },
                  invalidate: (id) => agentCache.invalidate(id),
                });
              }
            }
            communityToolsFpBySession.set(sessionId, fp);
          }
        }
        // Settings `permission.extraWritableRoots` + session pathAccessMode
        // are live getters inside the composition — /permission and Settings
        // hot-switch without agentCache invalidate mid-turn.
        return agentCache.resolve(
          sessionId,
          async () => {
            const pluginSettings = pluginSettingsBox.read?.() ?? {};
            // Child inject: same standing + convention as parents; only XRK.md
            // ledger is audience-gated. Advanced pack skills → child catalog.
            let childWorkspaceInject:
              | {
                  readonly audience?: "subagent" | "minimal";
                  readonly injectProfile?:
                    | "company"
                    | "seat"
                    | "sandbox-thin"
                    | "sandbox-zero";
                  readonly extraSkillDirs?: readonly string[];
                }
              | undefined;
            if (parentSessionId) {
              const link = faceBox.runtime?.subagents.getByChild(sessionId);
              const audience =
                link?.inject === "subagent"
                  ? ("subagent" as const)
                  : ("minimal" as const);
              const extraSkillDirs: string[] = [];
              const memberId = link?.memberId?.trim();
              const rt = faceBox.runtime;
              // Channel children keep the desk's sandbox inject — do not upgrade
              // to seat (would pull skill-catalog / workspace convention).
              // Worn channel children (`subagent(channel_id=…)` on the caller
              // cwd) are outsource locale too: resolveSessionInjectProfile
              // checks the worn channel link first, then channel membership,
              // then falls back to seat for plain member/agent children.
              const channelChildInject = rt
                ? resolveSessionInjectProfile(rt, sessionId, {
                    parentSessionId,
                    audience,
                  })
                : undefined;
              if (memberId && rt && link && !channelIsolated) {
                const rosterWs = canvasWorkspaceIdForSession(
                  rt,
                  link.parentSessionId,
                );
                const member = rt.agentRoster.get(rosterWs, memberId);
                if (member?.kind === "advanced") {
                  const skillsRoot = memberPackSkillsDir(
                    member.scope === "global" ? "global" : rosterWs,
                    member.id,
                    rt.agentRoster.home,
                  );
                  if (existsSync(skillsRoot)) {
                    extraSkillDirs.push(skillsRoot);
                  }
                }
              }
              childWorkspaceInject = {
                audience,
                injectProfile: channelChildInject ?? "seat",
                ...(extraSkillDirs.length > 0 ? { extraSkillDirs } : {}),
              };
            } else {
              // Top-level identity (干员家): seat InjectProfile (no company encyclopedia).
              const identity =
                faceBox.runtime?.sessionIdentities.get(sessionId);
              if (identity) {
                const rt = faceBox.runtime;
                const home = rt?.agentRoster.findHome(identity.memberId);
                const member = home && rt
                  ? rt.agentRoster.get(home.rosterWorkspaceId, identity.memberId)
                  : undefined;
                const audience =
                  member?.inject === "subagent"
                    ? ("subagent" as const)
                    : ("minimal" as const);
                const extraSkillDirs: string[] = [];
                if (member?.kind === "advanced" && rt && home) {
                  const skillsRoot = memberPackSkillsDir(
                    member.scope === "global" ? "global" : home.rosterWorkspaceId,
                    member.id,
                    rt.agentRoster.home,
                  );
                  if (existsSync(skillsRoot)) {
                    extraSkillDirs.push(skillsRoot);
                  }
                }
                childWorkspaceInject = {
                  audience,
                  injectProfile: "seat",
                  ...(extraSkillDirs.length > 0 ? { extraSkillDirs } : {}),
                };
              } else if (faceBox.runtime) {
                // Coding / channel / 向阳: DeployManifest or company default.
                const injectProfile = resolveSessionInjectProfile(
                  faceBox.runtime,
                  sessionId,
                );
                if (injectProfile !== "company") {
                  childWorkspaceInject = { injectProfile };
                }
              }
            }
            const curatedMemoryAgentLabel = sessionAgentTitle(faceBox.runtime);
            // Global (± merged deny) + session overlay plugins + home overlay
            // plugins (session same-name wins when both roots define a server).
            // Channel: desk overlay only — strip every Host `mcp:*` first.
            const sessionMcpPlugins =
              mcpSessionRoot && sessionMcpOverlay.servers.length > 0
                ? await workspaceMcpPool.ensure(
                    mcpSessionRoot,
                    sessionMcpOverlay,
                  )
                : [];
            const homeMcpPlugins =
              !channelIsolated &&
              mcpHomeRoot &&
              homeMcpOverlay.servers.length > 0
                ? await workspaceMcpPool.ensure(mcpHomeRoot, homeMcpOverlay)
                : [];
            const overlayById = new Map<string, (typeof sessionMcpPlugins)[number]>();
            for (const plugin of homeMcpPlugins) overlayById.set(plugin.id, plugin);
            for (const plugin of sessionMcpPlugins) {
              overlayById.set(plugin.id, plugin);
            }
            const basePlugins = channelIsolated
              ? pluginsWithoutMcpTools(loader.list())
              : filterPluginsForWorkspaceMcp(
                  loader.list(),
                  workspaceMcpOverlay,
                );
            const pluginsForSession = [
              ...basePlugins,
              ...overlayById.values(),
            ];
            const productHome = resolveXrkHome();
            const agent = await factory({
              sessionId,
              store,
              workspaceRoot: sessionRoot,
              ...(wsRow?.title ? { workspaceDisplayTitle: wsRow.title } : {}),
              plugins: pluginsForSession,
              attachments,
              // Company seats: product home covers spill / attachments / memories.
              // Channel desks: desk + spill + attachments only — never whole
              // `{XRK_HOME}` (would expose company MEMORY / credentials dirs).
              hostReadableRoots: channelDeskIdForSession(sessionId)
                ? [
                    sessionRoot,
                    defaultSpillDir(),
                    resolveLocalAttachmentsRoot(productHome),
                    resolveLocalAttachmentCacheRoot(productHome),
                  ]
                : [productHome],
              extraWritableRoots: () => {
                // Outsource desks (and worn desk children) read the desk's own
                // whitelist only — never company Settings writable roots.
                const deskId = channelDeskIdForSession(sessionId);
                if (deskId) return channelDeskWritableRoots(deskId);
                const roots = readPermissionExtraWritableRoots();
                const base =
                  roots.length > 0 ? [...roots] : [productHome];
                // DSH sandbox-policy-git: linked worktree needs the shared
                // `.git` common dir writable for commit under workspace-write.
                // Windows process confinement ignores extra roots — skip.
                const cwd = faceBox.runtime
                  ? resolveSessionCwd(faceBox.runtime, sessionId)
                  : sessionRoot;
                const grant = resolveLinkedWorktreeGitCommonDir(cwd, {
                  alreadyWritableRoots: [...base, sessionRoot],
                });
                if (grant) base.push(grant);
                return base;
              },
              // Live gate: chip / Settings flip without agent recreate.
              // 向阳 / IM: locked path-open. Outsource desks stay jailed even when
              // an older pin left danger-full-access on the session log.
              pathAccessMode: () => {
                if (channelDeskIdForSession(sessionId)) {
                  const mode = effectiveSandboxMode(
                    readSessionEvents(store, sessionId),
                  );
                  return pathAccessModeFromSandbox(
                    mode === "danger-full-access" ? "workspace-write" : mode,
                  );
                }
                const rt = faceBox.runtime;
                if (
                  rt &&
                  isLockedFullAccessWorkspaceId(
                    rt.workspaces.workspaceIdOf(sessionId),
                  )
                ) {
                  return "open";
                }
                return pathAccessModeFromSandbox(
                  effectiveSandboxMode(readSessionEvents(store, sessionId)),
                );
              },
              readSessionPathAllowlist: () => {
                const rt = faceBox.runtime;
                if (!rt) return [];
                // Resident eviction forgets the in-memory map; cron/IM/drain
                // turns may never call session.history — refill from the log.
                rt.pathAllowlist.hydrate(rt.store, sessionId);
                return rt.pathAllowlist.list(sessionId);
              },
              clearSessionPathOnce: () => {
                faceBox.runtime?.pathAllowlist.clearOnce(sessionId);
              },
              // Always register tool_search — even while Face is still booting.
              // Omitting toolSearchState used to dump every deferred MCP schema
              // onto the wire (~100k+ tokens). Live getters attach to Face
              // disclosure once runtime is assigned.
              toolSearchState: {
                listExpanded: () =>
                  faceBox.runtime?.toolDisclosure.listExpanded(sessionId) ??
                  new Set(),
                expand: (names) => {
                  faceBox.runtime?.toolDisclosure.expand(sessionId, names);
                },
              },
              routeAllowsImage: () =>
                faceForModality.current
                  ? liveRouteAllowsImageInput(faceForModality.current, sessionId)
                  : false,
              ...(agentPreset ? { agentPreset } : {}),
              resolveImage: async (attachmentId) => {
                const stored = await attachments.readImage(attachmentId);
                return {
                  mediaType: stored.ref.mediaType,
                  data: stored.data,
                  ref: stored.ref,
                };
              },
              resolveFilePath: (ref) => attachments.fileHostPath?.(ref),
              ...(sharedPty ? { ptyService: sharedPty.service } : {}),
              ...(sharedShell ? { shellJobs: sharedShell } : {}),
              ...(sharedBrowser ? { browserRuntime: sharedBrowser } : {}),
              ...(cronBox.scheduler && !cronAgentDepth.getStore()
                ? {
                    cronScheduler: cronBox.scheduler,
                    cronAgentRoute: () => {
                      const face = faceBox.runtime;
                      if (!face) return undefined;
                      try {
                        // Stamp durable membership, not canvasWorkspaceIdForSession
                        // (that falls back to defaultId for unbound seats and would
                        // park 干员家-created jobs under the 经理 default workspace).
                        // workspaceId must NOT depend on provider/model — missing
                        // route used to drop the whole defaults object and leave
                        // agent jobs unstamped → runAgent skipped attach → 未分组.
                        let workspaceId =
                          face.workspaces.workspaceIdOf(sessionId)?.trim() ||
                          "";
                        // Identity / roster seats without membership yet: recover
                        // the bound agent-home so create still stamps a workspace.
                        if (!workspaceId) {
                          const memberId = sessionSeatMemberId(
                            face,
                            sessionId,
                          )?.trim();
                          if (memberId) {
                            workspaceId =
                              face.workspaces
                                .findAgentHomeByMember(memberId)
                                ?.workspaceId?.trim() || "";
                          }
                        }
                        const sel = resolveSessionModelSelection(
                          face,
                          sessionId,
                        );
                        const provider = sel.provider?.trim() || "";
                        const model = sel.model?.trim() || "";
                        if (!workspaceId && !provider && !model) {
                          return undefined;
                        }
                        return {
                          ...(provider ? { provider } : {}),
                          ...(model ? { model } : {}),
                          ...(workspaceId ? { workspaceId } : {}),
                        };
                      } catch {
                        return undefined;
                      }
                    },
                  }
                : {}),
              ...(sshWorld
                ? {
                    fs: sshWorld.fs,
                    remoteExecution: true as const,
                    codeRuntime: sshWorld.codeRuntime,
                  }
                : envWorld
                  ? { fs: envWorld.fs }
                  : {}),
              // Always register vault tools; peek/list no-op until Face is ready.
              browserVault: {
                list() {
                  const rt = faceBox.runtime;
                  if (!rt) return [];
                  return listCredentialSlots(rt)
                    .filter((s) => s.configured)
                    .map((s) => ({
                      handle: s.id,
                      label: s.label,
                      kind: "credential" as const,
                    }));
                },
                peek(handle: string) {
                  return faceBox.runtime?.credentials.peek(handle);
                },
              },
              ...(llmResolverBox.resolve
                ? { resolveLlm: llmResolverBox.resolve }
                : {}),
              ...(pluginSettings.maxParallelToolCalls !== undefined
                ? { maxParallelToolCalls: pluginSettings.maxParallelToolCalls }
                : {}),
              ...(pluginSettings.maxSteps !== undefined
                ? { maxSteps: pluginSettings.maxSteps }
                : {}),
              ...(pluginSettings.autoContinueOnMaxTokens !== undefined
                ? {
                    autoContinueOnMaxTokens:
                      pluginSettings.autoContinueOnMaxTokens,
                  }
                : {}),
              ...(pluginSettings.autoContinueMaxRounds !== undefined
                ? {
                    autoContinueMaxRounds: pluginSettings.autoContinueMaxRounds,
                  }
                : {}),
              ...(pluginSettings.toolOrder !== undefined
                ? { toolOrder: pluginSettings.toolOrder }
                : {}),
              ...(pluginSettings.toolSettle !== undefined
                ? { toolSettle: pluginSettings.toolSettle }
                : {}),
              ...(pluginSettings.llmRetryMaxRetries !== undefined
                ? { llmRetryMaxRetries: pluginSettings.llmRetryMaxRetries }
                : {}),
              ...(pluginSettings.bashLimits
                ? { bashLimits: pluginSettings.bashLimits }
                : {}),
              ...(pluginSettings.compaction
                ? { compaction: pluginSettings.compaction }
                : {}),
              ...(pluginSettings.toolResultMaxInlineBytes !== undefined
                ? {
                    toolResultMaxInlineBytes:
                      pluginSettings.toolResultMaxInlineBytes,
                  }
                : {}),
              ...(pluginSettings.locale
                ? { locale: pluginSettings.locale }
                : {}),
              ...(pluginSettings.webSearch
                ? { webSearch: pluginSettings.webSearch }
                : {}),
              ...(() => {
                // Channel = independent company: desk `{path}/.xrk` productDir
                // (not `{XRK_HOME}`), DeployManifest inject profile, global
                // `~/.agents` via homeConvention — never company Settings
                // extras / community Host skill dirs / 干员 pack skills.
                const settingsInject = pluginSettings.workspaceInject as
                  | {
                      readonly maxChars?: number;
                      readonly homeVendors?: readonly (
                        | "agents"
                        | "claude"
                        | "codex"
                      )[];
                      readonly workspaceVendors?: readonly (
                        | "agents"
                        | "claude"
                        | "codex"
                        | "cursor"
                        | "github"
                      )[];
                      readonly extraStandingRoots?: readonly {
                        readonly scope: "home" | "workspace";
                        readonly path: string;
                      }[];
                      readonly extraWorkspaceRoots?: readonly string[];
                      readonly includeUserHomeSkills?: boolean;
                      readonly includeWorkspaceConvention?: boolean;
                      readonly extraSkillDirs?: readonly string[];
                    }
                  | undefined;
                // Worn channel children (`subagent(channel_id=…)` on the
                // caller cwd) are outsource locale too: desk productDir +
                // DeployManifest inject, no company Settings extras /
                // community Host skill dirs.
                const wornChannelId = faceBox.runtime
                  ? resolveInheritedWornChannelId(faceBox.runtime, sessionId)
                  : undefined;
                if (channelIsolated || wornChannelId) {
                  const deskRoot = channelIsolated
                    ? sessionRoot
                    : faceBox.runtime?.workspaces
                        .get(wornChannelId!)
                        ?.path?.trim() || sessionRoot;
                  const deskProduct = path.join(deskRoot, ".xrk");
                  return {
                    workspaceInject: {
                      // Whitelist: never spread company Settings extras
                      // (extraStandingRoots / extraSkillDirs / homeVendors …).
                      ...(typeof settingsInject?.maxChars === "number"
                        ? { maxChars: settingsInject.maxChars }
                        : {}),
                      ...(childWorkspaceInject ?? {
                        injectProfile: resolveSessionInjectProfile(
                          faceBox.runtime!,
                          sessionId,
                        ),
                      }),
                      productDir: deskProduct,
                      // 外包 thin：家约定只认业界 `~/.agents`（zero 的
                      // homeConvention=false 会把此白名单 AND 成空）。
                      homeVendors: ["agents"] as const,
                    },
                  };
                }
                const communitySkills =
                  getDshCompat()?.listCommunityHostSkillDirs() ?? [];
                const baseExtra = [
                  ...(settingsInject?.extraSkillDirs ?? []),
                  ...((childWorkspaceInject as
                    | { readonly extraSkillDirs?: readonly string[] }
                    | undefined)?.extraSkillDirs ?? []),
                  ...communitySkills,
                ];
                if (
                  !settingsInject &&
                  !childWorkspaceInject &&
                  communitySkills.length === 0
                ) {
                  return {};
                }
                return {
                  workspaceInject: {
                    ...(settingsInject ?? {}),
                    ...(childWorkspaceInject ?? {}),
                    ...(baseExtra.length > 0
                      ? { extraSkillDirs: baseExtra }
                      : {}),
                  },
                };
              })(),
              ...(pluginSettings.sessionTelemetry
                ? { sessionTelemetry: pluginSettings.sessionTelemetry }
                : {}),
              ...(pluginSettings.sandbox
                ? { sandbox: pluginSettings.sandbox }
                : {}),
              ...(pluginSettings.computerUseProduct
                ? { computerUseProduct: pluginSettings.computerUseProduct }
                : {}),
              ...(pluginSettings.computerUseEnv
                ? { computerUseEnv: pluginSettings.computerUseEnv }
                : {}),
              ...(pluginSettings.gitAttribution
                ? { gitAttribution: pluginSettings.gitAttribution }
                : {}),
              ...(pluginSettings.browserProduct
                ? { browserProduct: pluginSettings.browserProduct }
                : {}),
              ...(pluginSettings.voiceProduct
                ? { voiceProduct: pluginSettings.voiceProduct }
                : {}),
              ...(pluginSettings.voiceEnv
                ? { voiceEnv: pluginSettings.voiceEnv }
                : {}),
              ...(pluginSettings.imageGenProduct
                ? { imageGenProduct: pluginSettings.imageGenProduct }
                : {}),
              ...(pluginSettings.imageGenEnv
                ? { imageGenEnv: pluginSettings.imageGenEnv }
                : {}),
              ...(pluginSettings.videoGenProduct
                ? { videoGenProduct: pluginSettings.videoGenProduct }
                : {}),
              ...(pluginSettings.videoGenEnv
                ? { videoGenEnv: pluginSettings.videoGenEnv }
                : {}),
              ...(pluginSettings.videoAnalyzeProduct
                ? { videoAnalyzeProduct: pluginSettings.videoAnalyzeProduct }
                : {}),
              ...(pluginSettings.videoAnalyzeEnv
                ? { videoAnalyzeEnv: pluginSettings.videoAnalyzeEnv }
                : {}),
              ...(pluginSettings.curatedMemory === false
                ? { curatedMemory: false as const }
                : { curatedMemory: curatedMemoryForSession(sessionId) }),
              ...(curatedMemoryAgentLabel
                ? { curatedMemoryAgentLabel }
                : {}),
              ...(faceBox.runtime
                ? {
                    contextFragmentProviders: [
                      createInstructionAuthorityFragmentProvider(),
                      createSessionCapabilityFragmentProvider(faceBox.runtime),
                      createSessionPostureFragmentProvider(faceBox.runtime),
                      createSessionLanesFragmentProvider(faceBox.runtime),
                      createBossStatusFragmentProvider(faceBox.runtime),
                      createSeatIdentityFragmentProvider(faceBox.runtime),
                      createCollabBoardFragmentProvider(faceBox.runtime),
                      ...((dsh) =>
                        dsh
                          ? [dsh.createCommunityPromptFragmentProvider()]
                          : [])(getDshCompat()),
                    ],
                    workingDirectoryTools: {
                      get: () => resolveSessionCwd(faceBox.runtime!, sessionId),
                      set: async (cd) => {
                        const out = await setSessionWorkingDirectory(
                          faceBox.runtime!,
                          sessionId,
                          cd,
                        );
                        if (!out.ok) return { ok: false as const, error: out.error };
                        return {
                          ok: true as const,
                          cwd: out.cwd,
                          changed: out.changed,
                        };
                      },
                    },
                    ...(isOptionalBundleEnabledAt(
                      resolvedPluginsDir,
                      "git-worktrees",
                    )
                      ? {
                          createWorktreeTools: {
                            create: async (request: {
                              readonly name?: string;
                              readonly from?: string;
                            }) => {
                              const face = faceBox.runtime!;
                              const source = resolveSessionCwd(face, sessionId);
                              const created = createSessionWorktree(source, request);
                              if (!created.ok) {
                                return {
                                  ok: false as const,
                                  error: created.error,
                                };
                              }
                              const entered = await setSessionWorkingDirectory(
                                face,
                                sessionId,
                                created.value.path,
                              );
                              if (!entered.ok) {
                                return {
                                  ok: false as const,
                                  error: `${entered.error}. Checkout retained at ${created.value.path} (branch ${created.value.branch}).`,
                                };
                              }
                              return {
                                ok: true as const,
                                path: created.value.path,
                                branch: created.value.branch,
                                baseCommit: created.value.baseCommit,
                                repositoryRoot: created.value.repositoryRoot,
                                cwd: entered.cwd,
                              };
                            },
                          },
                        }
                      : {}),
                  }
                : {}),
              // Claude Code `$.ui.ask` → Face question broker (same surface as
              // ask_user). Live getter: Face may finish wiring after this
              // composition starts building during boot.
              userQuestions: {
                ask: (input: {
                  readonly questions: readonly import("@xrkseek/server-face").FaceQuestionItem[];
                  readonly agent: {
                    readonly session: { readonly id: string };
                  };
                  readonly signal?: AbortSignal;
                }) => {
                  const broker =
                    faceBox.questions ?? faceBox.runtime?.questions;
                  if (!broker) {
                    return Promise.reject(
                      new Error(
                        "$.ui.ask: Face question broker is not ready yet",
                      ),
                    );
                  }
                  return broker.ask(
                    input.agent.session.id,
                    input.questions,
                    input.signal,
                  );
                },
              },
              ...((dsh) =>
                dsh
                  ? {
                      autoReviewPre: dsh.createAutoReviewToolPre({
                        xrkHome: resolveXrkHome(),
                        // Plugins master switch + session Auto preset (both required).
                        isEnabled: () => {
                          const ns = faceRuntime.settingsNamespaces.view(
                            "auto-review",
                          ).value as Record<string, unknown>;
                          return ns.enabled === true;
                        },
                        // Session Auto gate: resolveSessionEvents → folded permission/preset.
                        product: () => {
                          const ns = faceRuntime.settingsNamespaces.view(
                            "auto-review",
                          ).value as Record<string, unknown>;
                          const classifierUrl =
                            typeof ns.classifierUrl === "string"
                              ? ns.classifierUrl.trim()
                              : "";
                          const classifierToken =
                            faceRuntime.credentials
                              .peek("auto-review.classifier")
                              ?.trim() ||
                            process.env.XRK_AUTO_REVIEW_CLASSIFIER_TOKEN?.trim() ||
                            "";
                          return {
                            ...(classifierUrl ? { classifierUrl } : {}),
                            ...(classifierToken ? { classifierToken } : {}),
                          };
                        },
                        locale: () => pluginSettings.locale,
                        // Current-session provider/model via Face routing adapter.
                        resolveLlm: () => llmResolverBox.resolve?.(sessionId),
                        resolveCwd: () =>
                          sessionCwdBox.get?.(sessionId) ??
                          sessionRoot ??
                          config.runtime.workspaceRoot,
                        resolveSessionEvents: () =>
                          readSessionEvents(store, sessionId),
                        // DSH: classifier deny + approval never → final AUTO_REVIEW_DENIED;
                        // under ask (Auto default) → Face defer-ask.
                        resolveDenyAction: () =>
                          effectiveApprovalPolicy(
                            readSessionEvents(store, sessionId),
                          ) === "never"
                            ? "deny"
                            : "ask",
                        ...(faceRuntime.permissionAuto.lifecycle()
                          ? {
                              lifecycle:
                                faceRuntime.permissionAuto.lifecycle()!,
                            }
                          : {}),
                      }),
                    }
                  : {})(getDshCompat()),
            });
            if (faceBox.approvals) {
              agent.setApprovalHandler(faceBox.approvals.handlerFor(sessionId));
            }
            // Community Cordis host tools (nekowhale sticker_* / meme_render…).
            // Tracked set so Settings remount can unregister dropped tools.
            if (agent.tools) {
              const tracked = new Set<string>();
              getDshCompat()?.syncCommunityHostToolsOnto(agent.tools, tracked);
              communityToolsTrackedBySession.set(sessionId, tracked);
            }
            // ask_user: Face resolveAgent rebinds once.
            if (agent.tools && faceBox.runtime) {
              const imSession =
                faceBox.runtime.workspaces.workspaceIdOf(sessionId) ===
                IM_WORKSPACE_ID;
              // Product IM tools — native Host + server-http (no dsh-compat).
              if (imSession) {
                bindImTools(agent.tools, {
                  sessionId,
                  xrkHome: resolveXrkHome(),
                });
                // Summon coding teams in other workspaces (Face binds roster /
                // session_query / workspace_list; no presence/thread/canvas).
                bindSubagentTools(agent.tools, {
                  runtime: faceBox.runtime,
                  parentSessionId: sessionId,
                });
              } else {
                const profile = resolveAgentPresetProfile(
                  agentPreset,
                  config.runtime.preset,
                );
                const outsourceLocale = isOutsourceToolLocale(
                  faceBox.runtime,
                  sessionId,
                );
                let outsourceMaySpawn = false;
                if (outsourceLocale) {
                  const deskId =
                    resolveInheritedWornChannelId(faceBox.runtime, sessionId) ||
                    faceBox.runtime.workspaces.workspaceIdOf(sessionId) ||
                    "";
                  const deploy = deskId
                    ? readChannelDeploy(resolveXrkHome(), deskId)
                    : undefined;
                  outsourceMaySpawn = toolSurfaceProfile(
                    deploy?.toolSurface,
                  ).maySpawn;
                }
                if (
                  profile.subagents.mode === "on" ||
                  (outsourceLocale && outsourceMaySpawn)
                ) {
                  // No ceilings passed: the tool resolves them live from
                  // Settings ∩ badge, so what `analytics` reports is what spawn
                  // enforces (freezing them here desynced the two).
                  bindSubagentTools(agent.tools, {
                    runtime: faceBox.runtime,
                    parentSessionId: sessionId,
                    ...(outsourceLocale ? { locale: "outsource" as const } : {}),
                  });
                }
                // Match Face coding branch: session_* only when office is on.
                // Outsource / Shell / 轻工具面 must not inherit company query catalog.
                if (!outsourceLocale && profile.tools.office === true) {
                  bindSessionQueryTools(agent.tools, {
                    runtime: faceBox.runtime,
                    parentSessionId: sessionId,
                  });
                }
                const prefs = loadSidebarPrefs(resolveXrkHome()).value;
                if (
                  prefs.agentOpenTools === true ||
                  prefs.agentTerminalTools === true
                ) {
                  bindSidebarAgentTools(agent.tools, {
                    sessionId,
                    agentOpens: agentOpenRegistry,
                    agentPty: agentPtyRegistry,
                    resolveCwd: (sid) =>
                      resolveSessionCwd(faceBox.runtime!, sid) ??
                      faceBox.runtime!.workspaceRoot,
                    readPrefs: () => loadSidebarPrefs(resolveXrkHome()).value,
                    readShellOverrides: () => {
                      const p = loadSidebarPrefs(resolveXrkHome()).value;
                      const shell =
                        typeof p.terminalShell === "string" &&
                        p.terminalShell.trim()
                          ? p.terminalShell.trim()
                          : undefined;
                      const shellArgsRaw =
                        typeof p.terminalShellArgs === "string"
                          ? p.terminalShellArgs.trim()
                          : "";
                      const shellArgs =
                        shellArgsRaw.length > 0
                          ? shellArgsRaw.split(/\s+/).filter(Boolean)
                          : undefined;
                      return {
                        ...(shell ? { shell } : {}),
                        ...(shellArgs ? { shellArgs } : {}),
                      };
                    },
                  });
                }
              }
              // TTS: bound after Face bindSessionAgent (see ensureBossTextToSpeech)
              // so opener / boss-created is known and voice mask already ran.
            }
            // Role deny projection (Codex `role.rs`: a role may only weaken).
            // A subagent with role=reviewer/researcher must not carry write /
            // shell / web / delegation tools even though the preset allows
            // them: the reminder text is advisory, this is the hard cut.
            const roleLink = faceBox.runtime?.subagents?.getByChild(sessionId);
            if (roleLink && agent.tools) {
              applyRosterToolPolicy(
                agent.tools,
                roleLink.role,
                roleLink.tools,
              );
            }
            return agent;
          },
          parentSessionId ? { parentSessionId } : undefined,
        ).then(async (agent) => {
          // Face wiring for agents Host resolves on its own paths — createDrain
          // (slash `agent.steer`, cron admits, subagent + job notices,
          // cross-session thread_message), cron runs, HTTP /api/chat. Binding
          // only inside Face `resolveAgent` left those turns with a catalog
          // shorter than the system prompt ("Unknown tool: presence_set") and
          // no job notices. Runs on cache hits too, so an agent first built
          // before the Face runtime was ready heals on its next resolve.
          if (!faceBox.runtime) await faceRuntimeReady;
          faceBox.runtime?.bindSessionAgent(sessionId, agent);
          // After Face voice mask: mount TTS only when 老板 created this seat.
          ensureBossTextToSpeech(agent, sessionId);
          // Cache hits still need live community tool sync (Settings remount
          // between turns without full agent rebuild when fingerprint matches
          // name set but execute bodies changed — replace in place).
          // `replace` resets `exposure`; always re-apply disclosure *after*
          // community sync + TTS so PI / standing Deferred stays honest.
          if (agent.tools) {
            let tracked = communityToolsTrackedBySession.get(sessionId);
            if (!tracked) {
              tracked = new Set();
              communityToolsTrackedBySession.set(sessionId, tracked);
            }
            getDshCompat()?.syncCommunityHostToolsOnto(agent.tools, tracked);
            const communityFp = getDshCompat()?.communityHostToolsFingerprint();
            if (communityFp !== undefined) {
              communityToolsFpBySession.set(sessionId, communityFp);
            }
            if (faceBox.runtime) {
              const badge = effectiveSessionAgentPreset(
                faceBox.runtime,
                sessionId,
              );
              if (badge === "minimal") {
                applyMinimalStandingDeferredExposure(agent.tools);
              } else {
                applyStandingDeferredExposure(agent.tools);
              }
            }
          }
          return agent;
        });
      };

      const hub: SessionDrainHub = createSessionDrainHub({
        createDrain: (sessionId) => async ({ signal }) => {
          const snapshot = (): Promise<void> => {
            const face = faceBox.runtime;
            // Soft-bounded; overlaps LLM via continueTurn.beforeTools.
            if (!face || signal.aborted) return Promise.resolve();
            return snapshotSessionWorkspace(face, sessionId, {
              budgetMs: SNAPSHOT_DRAIN_BUDGET_MS,
            }).then(() => undefined);
          };
          try {
            const agent = await resolveAgent(sessionId);
            // Delivery queue rule (docs/session-delivery.md §3):
            // one continueTurn ⇒ one promote; runTurn owns tool continuation
            // without promoting further inbox items. Loop until inbox empty
            // (pending admits OR dangling promote-without-user/message).
            while (agent.hasInboxWork()) {
              if (signal.aborted) {
                throw hostAbortError(signal.reason);
              }
              // Hermes-style: snapshot worktree before tools mutate files.
              // Start immediately and pass as beforeTools so it overlaps the
              // LLM; do not await serially before continueTurn (that pinned
              // Queue/Steer chrome on large monorepos).
              const pendingBefore = agent.pendingAdmits().length;
              const danglingBefore = agent.danglingPromotedAdmits().length;
              const snapP = snapshot();
              try {
                const result = await agent.continueTurn({
                  signal,
                  beforeTools: () => snapP,
                });
                await snapP;
                lastDrainResult.set(sessionId, result);
              } catch {
                await snapP.catch(() => undefined);
                if (signal.aborted) {
                  throw hostAbortError(signal.reason);
                }
                // One failed turn must not strand later inbox admits (mute-after
                // truncation). If the inbox did not shrink, stop to avoid a
                // tight fail loop; abort still exits above.
                if (
                  agent.pendingAdmits().length >= pendingBefore
                  && agent.danglingPromotedAdmits().length >= danglingBefore
                ) {
                  break;
                }
              }
            }
          } finally {
            publishDrainIdle(
              hub,
              sessionId,
              (sid, running) => {
                if (
                  !running &&
                  "flush" in store &&
                  typeof (store as { flush?: (sessionId?: string) => void }).flush ===
                    "function"
                ) {
                  (store as { flush: (sessionId?: string) => void }).flush(sid);
                }
                if (!running) {
                  // Invalidate this session if it was deferred mid-turn, then flush
                  // other pending ids that are idle (incl. parents held only to
                  // protect a nested busy child — see agent-cache onHold).
                  // Always go through Face `invalidateAgent` when present so
                  // rememberedTools / jobs / bands / queue fp are dropped with
                  // the AgentHandle — bare agentCache.invalidate left Face maps
                  // pointing at a disposed agent after soft-defer flush.
                  const disposePending = async (id: string): Promise<void> => {
                    const faceRt = faceBox.runtime;
                    if (faceRt?.invalidateAgent) {
                      await faceRt.invalidateAgent(id, { force: true });
                      return;
                    }
                    await agentCache.invalidate(id);
                  };
                  if (pendingAgentInvalidate.has(sid)) {
                    pendingAgentInvalidate.delete(sid);
                    void disposePending(sid).then(() => mcpDeferred.flush());
                  }
                  for (const pending of [...pendingAgentInvalidate]) {
                    if (pending === sid) continue;
                    if (
                      drainActiveBox.isActive(pending) ||
                      agentCache.isBusy(pending) ||
                      agentCache.isMaterializing(pending)
                    ) {
                      continue;
                    }
                    // Idle parent held only for a nested worker: wait until that
                    // child is no longer protected, else parent.dispose cascades.
                    if (
                      agentCache.hasProtectedNestedChild(pending, (id) =>
                        pendingAgentInvalidate.has(id) ||
                        drainActiveBox.isActive(id) ||
                        agentCache.isBusy(id) ||
                        agentCache.isMaterializing(id),
                      )
                    ) {
                      continue;
                    }
                    pendingAgentInvalidate.delete(pending);
                    void disposePending(pending);
                  }
                  if (!pendingAgentInvalidate.has(sid)) {
                    void mcpDeferred.flush();
                  }
                }
                hostStatusBox.publish?.(sid, running);
              },
              () => hostLive,
            );
          }
        },
      });

      const drain: SessionDrainControl = wireDrainStatus(
        hub,
        (sessionId, running) => {
          hostStatusBox.publish?.(sessionId, running);
        },
        lastDrainResult,
      );
      drainActiveBox.isActive = (sessionId) => drain.isActive(sessionId);
      drainActiveBox.activeIds = () => hub.activeIds();

      const cronHostOptions = {
        productHome: resolveXrkHome(),
        workspaceRoot: config.runtime.workspaceRoot,
        runAgent: async (
          job: import("@xrkseek/server-cron").CronJob,
          signal?: AbortSignal,
        ) => {
          const run = job.run;
          if (run.kind !== "agent") {
            return {
              ok: false,
              output: "",
              error: "not an agent job",
            };
          }
          return cronAgentDepth.run(true, async () => {
            const session = store.create();
            const face = faceBox.runtime;
            const label = job.name?.trim() || job.id;
            const promptText = run.prompt.trim() || `执行定时任务：${label}`;
            try {
              // Inherit the job's captured route so unattended runs match the
              // session that created the cronjob (not Host agent-default).
              if (run.provider && run.model && face) {
                face.sessionModels.set(session.id, {
                  provider: run.provider,
                  model: run.model,
                });
              }
              try {
                face?.titles.rename(session.id, `[cron] ${label}`);
              } catch {
                // title normalize can reject empty — ignore
              }
              // Membership + 主线: switchTo alone left cron sessions in 未分组
              // (sidebar groups by workspaces.membership, not thread binds).
              // Prefer the job's stamped workspaceId (createCronTools inherits
              // the creating seat's canvas). Do NOT fall back to defaultId via
              // canvasWorkspaceIdForSession on a brand-new unbound session —
              // that parked 干员家 jobs under the 经理 default workspace.
              if (face) {
                try {
                  const workspaceId = run.workspaceId?.trim() || "";
                  if (workspaceId) {
                    const workspace = face.workspaces.attachSession(
                      session.id,
                      workspaceId,
                    );
                    // Unknown / deleted workspaceId → attach returns undefined.
                    // Refuse the run instead of prompting into 未分组 with the
                    // wrong canvas / memory seat.
                    if (!workspace) {
                      return {
                        ok: false,
                        output: "",
                        error: `cron workspace not found: ${workspaceId}`,
                        sessionId: session.id,
                      };
                    }
                    // 干员家 cron: bind seat identity to boundMember. Without
                    // this, Overview/floor paint fall through to 经理 look even
                    // though the session sits under 施工员 in the sidebar.
                    const homeBound =
                      workspace.kind === "agent-home"
                        ? workspace.boundMemberId?.trim() ?? ""
                        : "";
                    if (homeBound) {
                      face.sessionIdentities.bind({
                        sessionId: session.id,
                        memberId: homeBound,
                        workspaceId,
                      });
                    }
                    const thread = face.sessionThreads.upsert(workspaceId, {
                      id: "th_cron_scheduled",
                      title: "定时任务",
                      brief: "Host cron agent runs",
                    });
                    if (thread) {
                      face.sessionThreads.switchTo(
                        workspaceId,
                        session.id,
                        thread.id,
                      );
                    }
                    publishSessionAdded(face, session.id);
                    publishWorkspaceChanged(face, workspace);
                    void persistWorkspaceDoc(face, face.workspaces).catch(
                      () => {
                        /* best-effort durable membership */
                      },
                    );
                  }
                } catch {
                  // thread / membership best-effort
                }
              }
              // Face admit as 老板 (human_face / kind:user) — same ownership as
              // the boss clicking the scheduled task. Prefer queue+drain over
              // bare continueTurn so transcript chrome + wake match UI composer.
              if (face) {
                const prompted = await dispatchFaceMethod(
                  face,
                  "session.prompt",
                  `cron-p-${job.id}-${Date.now().toString(36)}`,
                  {
                    sessionId: session.id,
                    mode: "queue",
                    content: [{ type: "text", text: promptText }],
                  },
                );
                if (!prompted.result.ok) {
                  return {
                    ok: false,
                    output: "",
                    error:
                      prompted.result.ok === false
                        ? prompted.result.error.message
                        : `session.prompt failed for cron ${job.id}`,
                    sessionId: session.id,
                  };
                }
                const result = await drain.run(session.id);
                return {
                  ok: true,
                  output: result?.text ?? "",
                  sessionId: session.id,
                };
              }
              // No Face yet (boot race) — bare turn still stamps kind:user = 老板.
              const agent = await resolveAgent(session.id);
              const result = await agent.continueTurn({
                text: promptText,
                ...(signal ? { signal } : {}),
              });
              return {
                ok: true,
                output: result.text,
                sessionId: session.id,
              };
            } finally {
              // Ephemeral cron sessions must not retain AgentHandle in agentCache
              // (each composition is heavy; ticker would OOM over hours).
              lastDrainResult.delete(session.id);
              hub.forget(session.id);
              try {
                await faceBox.runtime?.onSessionFinalize?.(session.id);
              } catch {
                // best-effort memory/browser cleanup
              }
              if (faceBox.runtime?.invalidateAgent) {
                await faceBox.runtime.invalidateAgent(session.id);
              } else {
                await agentCache.invalidate(session.id);
              }
            }
          });
        },
        onError: (err: unknown) => {
          log?.warn(
            `cron: ${err instanceof Error ? err.message : String(err)}`,
          );
        },
      };
      /**
       * Face `cron.enabled` SoT when `XRK_CRON` unset; env non-empty is CI bypass.
       * Returns whether the scheduler presence changed (tools need invalidate).
       */
      const applyCronScheduler = (product?: {
        readonly enabled: boolean;
      }): boolean => {
        const next = createHostCron({
          ...cronHostOptions,
          ...(product ? { product } : {}),
        });
        if (!next) {
          if (!cronBox.scheduler) return false;
          cronBox.scheduler.stop();
          cronBox.scheduler = undefined;
          log?.info("cron ticker stopped");
          return true;
        }
        if (cronBox.scheduler) return false;
        cronBox.scheduler = next;
        next.start();
        log?.info("cron ticker started (~/.xrk/cron/jobs.json)");
        return true;
      };
      // Env-only until Face is ready; re-applied below with Settings product.
      applyCronScheduler();

      const webOverlay = await resolveWebPluginOverlay(resolvedPluginsDir);
      const overlayBoot = webOverlay
        ? loadBootManifestFromWebDist(webOverlay)
        : undefined;
      // Defense only: reconcileBoot already omits soft-disabled ids. Still
      // filter here so a stale web/boot.json cannot load a disabled client
      // (including inventory key/name aliases).
      const disabledIds = readDisabledPluginIdsAt(resolvedPluginsDir);
      const packageIndex = readManagedPackageIndexAt(resolvedPluginsDir);
      const filteredOverlay =
        overlayBoot === undefined || disabledIds.size === 0
          ? overlayBoot
          : {
              rev: overlayBoot.rev,
              entries: overlayBoot.entries.filter(
                (e) => !isPluginSoftDisabledAt(e.id, disabledIds, packageIndex),
              ),
            };
      // Mutable live boot: soft-disable / install rewrites pluginsDir web/boot.json.
      // HTML inject and inventory must re-read the overlay, or a browser reload
      // after install still serves the start-of-process graph (needsRestart ghost).
      const liveBoot = {
        current: applyXrkProductBootPolicy(
          ensureXrkPlatformClientBootEntries(
            mergeWebBootManifests(
              resolveWebBootManifest(config.runtime.webDist),
              filteredOverlay,
            ),
            config.runtime.webDist,
          ),
        ),
      };
      // Same array reference is passed to webStatic.extraRoots — must update in
      // place when the first client install creates `{pluginsDir}/web` mid-process,
      // or reload injects the new boot row while `/plugins/<id>/client.js` 404s.
      const liveExtraRoots: string[] = webOverlay ? [webOverlay] : [];
      const faceWebPlugins: { id: string }[] = [];
      /** User overlay only — Settings soft-remounts these without product HMR. */
      const liveOverlayBoot: {
        current: {
          rev: string;
          entries: {
            id: string;
            url: string;
            rev: string;
            inject: readonly string[];
          }[];
        };
      } = {
        current: {
          rev: filteredOverlay?.rev ?? "none",
          entries: (filteredOverlay?.entries ?? []).map((e) => ({
            id: e.id,
            url: e.url,
            rev: e.rev,
            inject: e.inject ?? [],
          })),
        },
      };
      const refreshFaceWebPlugins = async () => {
        if (!config.runtime.webDist) {
          faceWebPlugins.splice(0, faceWebPlugins.length);
          liveExtraRoots.splice(0, liveExtraRoots.length);
          liveBoot.current = {
            rev: liveBoot.current.rev,
            entries: [],
          };
          liveOverlayBoot.current = { rev: "none", entries: [] };
          return;
        }
        const overlayRoot = await resolveWebPluginOverlay(resolvedPluginsDir);
        liveExtraRoots.splice(0, liveExtraRoots.length);
        if (overlayRoot) liveExtraRoots.push(overlayRoot);
        const nextOverlay = overlayRoot
          ? loadBootManifestFromWebDist(overlayRoot)
          : undefined;
        const disabled = readDisabledPluginIdsAt(resolvedPluginsDir);
        const index = readManagedPackageIndexAt(resolvedPluginsDir);
        const filtered =
          nextOverlay === undefined || disabled.size === 0
            ? nextOverlay
            : {
                rev: nextOverlay.rev,
                entries: nextOverlay.entries.filter(
                  (e) => !isPluginSoftDisabledAt(e.id, disabled, index),
                ),
              };
        liveOverlayBoot.current = {
          rev: filtered?.rev ?? "none",
          entries: (filtered?.entries ?? []).map((e) => ({
            id: e.id,
            url: e.url,
            rev: e.rev,
            inject: e.inject ?? [],
          })),
        };
        const nextBoot = applyXrkProductBootPolicy(
          ensureXrkPlatformClientBootEntries(
            mergeWebBootManifests(
              resolveWebBootManifest(config.runtime.webDist),
              filtered,
            ),
            config.runtime.webDist,
          ),
        );
        liveBoot.current = nextBoot;
        faceWebPlugins.splice(
          0,
          faceWebPlugins.length,
          ...nextBoot.entries.map((e) => ({ id: e.id })),
        );
        const bus = faceBox.runtime?.bus;
        if (bus) {
          publishRemoteEvent(bus, "plugin-inventory/boot-changed", [
            liveOverlayBoot.current.rev,
          ]);
        }
      };
      faceWebPlugins.push(...liveBoot.current.entries.map((e) => ({ id: e.id })));
      const hostWireRef: { ctx?: DshCompatOptions } = {};
      const syncCordisHostApplied = () => {
        const applied =
          (getDshCompat()?.listHostAppliedPackages() as
            | readonly {
                readonly packageName: string;
                readonly rpcChannels: readonly string[];
              }[]
            | undefined) ?? [];
        hostPublic.cordisHostApplied = applied.map((row) => row.packageName);
        hostPublic.cordisHostPackages = applied.map((row) => ({
          packageName: row.packageName,
          rpcChannels: [...row.rpcChannels],
        }));
      };
      // Late `plugin add @xrkseek/dsh-compat` must re-attach upgrades / IM /
      // wallet wire — attachExtras and hostWireCtx are one-shot at boot.
      const dshUpgradeBox: {
        server?: Server;
        checkAuth?: (req: IncomingMessage) => boolean;
        closer: { close(): void };
      } = { closer: { close() {} } };
      const reattachDshCompatUpgrades = (): void => {
        if (!dshUpgradeBox.server || !dshUpgradeBox.checkAuth) return;
        dshUpgradeBox.closer.close();
        dshUpgradeBox.closer =
          getDshCompat()?.attachDshCompatUpgrades(dshUpgradeBox.server, {
            checkAuth: dshUpgradeBox.checkAuth,
          }) ?? { close() {} };
      };
      const seedDshSettingsNamespaces = (
        runtime: ReturnType<typeof createFaceRuntime>,
      ): void => {
        const dshDefaults = getDshCompat()?.DSH_SETTINGS_DEFAULTS as
          | Record<string, Record<string, unknown>>
          | undefined;
        if (!dshDefaults) return;
        for (const ns of Object.keys(dshDefaults)) {
          const slot = runtime.settingsNamespaces.ensure(ns);
          const seed = dshDefaults[ns];
          if (seed && Object.keys(slot.base).length === 0) {
            slot.base = { ...seed };
          }
        }
      };
      const assignCommunityHostWirePorts = (
        ctx: DshCompatOptions,
        runtime: ReturnType<typeof createFaceRuntime>,
        dsh: DshCompatApi,
      ): void => {
        Object.assign(ctx, {
          tokenLedger: {
            ...createCostMeterUsageBridge(runtime),
            ...createUsageStatsBridgeFromFace(runtime),
          },
          walletPort: dsh.createXrkWalletPort({
            xrkHome: resolveXrkHome(),
            face: createWalletFaceBridgeFromFace(runtime),
          }),
          resolveCommunityLiveMeter:
            createCommunityLiveMeterFromFace(runtime),
        });
      };
      // PIN / LAN gate handlers are rebound when dsh appears mid-session
      // (created after mobileAccessOptions — see pinAccessBox.rebind).
      const pinAccessBox: {
        gate: (req: IncomingMessage) => boolean;
        handler: (
          req: IncomingMessage,
          res: ServerResponse,
        ) => Promise<boolean>;
        rebind: () => void;
      } = {
        // Fail closed until rebind (all surfaces — no open WAN window pre-listen).
        gate: (_req) => false,
        handler: async () => false,
        rebind: () => {},
      };
      const dshStagedOnDisk = (): boolean => {
        const roots = [
          path.join(resolvedPluginsDir, "@xrkseek", "dsh-compat"),
          path.join(resolvedPluginsDir, "dsh-compat"),
        ];
        return roots.some((root) =>
          existsSync(path.join(root, "xrk.plugin.json")),
        );
      };
      const detachDshCompatRuntime = async (
        reason: string,
      ): Promise<void> => {
        const dsh = getDshCompat();
        // Native IM admit stays armed across compat detach — product ws_im
        // must not depend on optional @xrkseek/dsh-compat.
        void dsh?.disposeDesktopLanShare();
        dshUpgradeBox.closer.close();
        dshUpgradeBox.closer = { close() {} };
        if (
          loader.list().some((plugin) => plugin.id === DSH_COMPAT_HOST_PLUGIN_ID)
        ) {
          await loader.unregister(DSH_COMPAT_HOST_PLUGIN_ID);
        }
        resetDshCompatCache();
        pinAccessBox.rebind();
        syncCordisHostApplied();
        refreshFacePlugins();
        log?.info(`dsh-compat runtime detached (${reason})`);
      };
      const rewireDshCompatAfterLoad = async (
        reason: string,
      ): Promise<void> => {
        const dsh = getDshCompat();
        if (!dsh) return;
        const rt = faceBox.runtime;
        const ctx = hostWireRef.ctx;
        // Ports before ensure so the first live public-handler rebuild sees them.
        if (ctx && rt) {
          assignCommunityHostWirePorts(ctx, rt, dsh);
        }
        if (rt) seedDshSettingsNamespaces(rt);
        // Product IM admit stays native (armed when Face is ready) — compat
        // rewire must not re-own setImFaceAdmitHook.
        pinAccessBox.rebind();
        await dsh.ensureDshCompatHostPlugin(loader);
        reattachDshCompatUpgrades();
        if (ctx) {
          await dsh.prewarmDshCompatAdapters(ctx);
        }
        syncCordisHostApplied();
        refreshFacePlugins();
        log?.info(`dsh-compat runtime rewired (${reason})`);
      };
      /**
       * After plugin sync: discover staged package, or detach zombie host fiber.
       * `hadDshBefore` must be sampled **before** any ensure/tryLoad in the
       * caller — otherwise a pre-reconcile ensure flips the flag and skips
       * rewire (Desktop PIN stay fail-closed; upgrades/IM never attach).
       */
      const syncDshCompatAfterPluginReconcile = async (
        touchesDshCompat: boolean,
        hadDshBefore: boolean,
      ): Promise<void> => {
        const staged = dshStagedOnDisk();
        if (!staged) {
          // Never bare-resolve workspace node_modules after uninstall.
          resetDshCompatCache();
          if (
            hadDshBefore ||
            loader.list().some(
              (plugin) => plugin.id === DSH_COMPAT_HOST_PLUGIN_ID,
            )
          ) {
            await detachDshCompatRuntime("plugin-sync-uninstalled");
          } else {
            pinAccessBox.rebind();
            refreshFacePlugins();
          }
          return;
        }
        if (!hadDshBefore || touchesDshCompat) {
          if (!hadDshBefore) resetDshCompatCache();
          await loadDshCompat({ searchDirs: [resolvedPluginsDir] });
        }
        if (getDshCompat() && (!hadDshBefore || touchesDshCompat)) {
          await rewireDshCompatAfterLoad(
            hadDshBefore ? "plugin-sync-reload" : "plugin-sync-first-load",
          );
        } else {
          refreshFacePlugins();
        }
      };
      const secretStore = await resolveSecretStore(process.env);
      // Face owns the per-session agent wiring (tool set + job notices), and
      // Host's drain can resolve an agent during createFaceRuntime's own
      // pending-admit replay — before `faceBox.runtime` is assigned below. Wait
      // for it there so the first post-restart turn is not the one that ships a
      // catalog short of the system prompt.
      let signalFaceRuntimeReady: () => void = () => {};
      const faceRuntimeReady = new Promise<void>((resolve) => {
        signalFaceRuntimeReady = resolve;
      });
      const faceRuntime = createFaceRuntime({
        store,
        resolveAgent,
        // Heal orphan delegated subtrees / excess blanks / hot archived rows.
        bootStoreRepair: true,
        workspaceRoot: config.runtime.workspaceRoot,
        ...(sshWorld
          ? {
              remoteExecution: true as const,
              ...(localHostRoot !== undefined ? { localHostRoot } : {}),
              directoryBackend: createSshDirectoryBackend(sshWorld),
            }
          : {}),
        // Face settings / credentials / workspaces.json / host-settings → harness home.
        productDir: resolveXrkHome(),
        ...(secretStore ? { secretStore } : {}),
        tools: createStandingToolRegistry({
          workspaceRoot: config.runtime.workspaceRoot,
          preset: config.runtime.preset,
        }),
        version:
          options?.version?.trim()
          || process.env.XRK_PRODUCT_VERSION?.trim()
          || "0.0.0",
        defaultAgentPreset: canonicalAgentPresetId(config.runtime.preset),
        registry,
        attachments,
        // Face intake only (InputBar paste). Live adapter modalities come from
        // Registry — official DeepSeek text models stay text-only; vision-exp
        // declares image; MCP/prompt gate on that.
        inputModalities: ["text", "image"],
        ...(sessionsDir
          ? {
              subagentPersistPath: path.join(sessionsDir, "subagents.json"),
              goalPersistPath: path.join(sessionsDir, "goals.json"),
              feedbackSlicesDir: path.join(sessionsDir, "feedback-slices"),
              listProjectionCachePath: path.join(
                sessionsDir,
                "projection-list-cache.json",
              ),
            }
          : {}),
        plugins: facePlugins,
        removeUserPlugin: async (spec) => {
          const result = await runPluginMutate({
            action: "remove",
            spec,
            pluginsDir: resolvedPluginsDir,
          });
          return facePluginMutateResult(result);
        },
        updateUserPlugin: async (spec, options) => {
          const result = await runPluginMutate({
            action: "add",
            spec,
            pluginsDir: resolvedPluginsDir,
            ...(options?.registry?.trim()
              ? { registry: options.registry.trim() }
              : {}),
            ...(options?.proxy?.trim()
              ? { proxy: options.proxy.trim() }
              : {}),
            ...(options?.onChunk !== undefined
              ? { onChunk: options.onChunk }
              : {}),
          });
          return facePluginMutateResult(result);
        },
        syncManagedProcessPlugins: async (options) => {
          if (!managedPluginsRootReady()) return;
          const reloadIds = options?.reloadIds ?? [];
          const touchesDshCompat = reloadIds.some((id) => {
            const n = id.trim().toLowerCase();
            return (
              n === "@xrkseek/dsh-compat" ||
              n === "dsh-compat" ||
              n === DSH_COMPAT_HOST_PLUGIN_ID ||
              n.includes("dsh-compat")
            );
          });
          // Sample before ensure — see syncDshCompatAfterPluginReconcile.
          const hadDshBefore = Boolean(getDshCompat());
          // Prefer package-module ensure before disk host.mjs (preserveIds +
          // live.has). When staged is new, tryLoad first so ensure wins.
          if (touchesDshCompat || dshStagedOnDisk()) {
            if (!getDshCompat()) resetDshCompatCache();
            await loadDshCompat({
              searchDirs: [resolvedPluginsDir],
            });
            if (getDshCompat()) {
              await getDshCompat()!.ensureDshCompatHostPlugin(loader);
            }
          }
          const synced = await reconcileManagedProcessPlugins(
            loader,
            resolvedPluginsDir,
            {
              ...(options?.reloadIds !== undefined
                ? { reloadIds: options.reloadIds }
                : {}),
              preserveIds: [...builtInPreserveIds],
            },
          );
          loadedPluginIds = [...synced.ids];
          managedPluginsSettled = true;
          for (const failure of synced.failures) {
            log?.warn(
              `plugin load failed (${failure.id}): ${failure.message}`,
            );
          }
          await syncDshCompatAfterPluginReconcile(
            touchesDshCompat,
            hadDshBefore,
          );
          await refreshFaceWebPlugins();
          await invalidateAgents();
        },
        ...(mcpFileSourced
          ? {
              syncMcpServers: async (
                servers: readonly McpServerDraft[],
                options?: { readonly allowConnect?: boolean },
              ) => {
                mcpAllowConnect = resolveMcpAllowConnect(
                  config,
                  options?.allowConnect,
                );
                const result = await enqueueMcpReconcile(
                  "reconcile",
                  mcpDraftsToSpecs(servers),
                  mcpAllowConnect,
                );
                return {
                  failures: result.failures,
                  parked: result.parked,
                };
              },
            }
          : {}),
        // Settings → 向日葵免费 egress: remount sidecar + re-probe without Host restart.
        // Serialized so overlapping Saves cannot dispose/load the same plugin twice.
        // Reads `faceBox.runtime` (assigned after createFaceRuntime returns).
        syncSunflowerFree: (() => {
          let chain: Promise<unknown> = Promise.resolve();
          return () => {
            const run = async () => {
              const rt = faceBox.runtime;
              if (!rt) {
                return { loaded: false, unloaded: false };
              }
              registry.unregisterBrand(SUNFLOWER_FREE_BRAND_ID);
              const result = await remountSunflowerFreePlugin(loader, rt);
              refreshFacePlugins();
              await invalidateAgents();
              log?.info(
                `sunflower-free remount loaded=${result.loaded} unloaded=${result.unloaded}`,
              );
              return result;
            };
            const next = chain.then(run, run);
            chain = next.then(
              () => undefined,
              () => undefined,
            );
            return next;
          };
        })(),
        ...(config.runtime.webDist
          ? { webPlugins: faceWebPlugins }
          : {}),
        clientBootOverlay: () => liveOverlayBoot.current,
        hostPublic,
        cordisHostBridge: {
          // Community host.mjs / Cordis fiber — optional @xrkseek/dsh-compat.
          // Process-plugin install still calls apply best-effort; never throw.
          applyHostHalf: async (packageName: string) => {
            const dsh = getDshCompat();
            if (!dsh) {
              return {
                ok: false,
                message:
                  "@xrkseek/dsh-compat not installed — skipping host.mjs apply",
              };
            }
            const ctx = hostWireRef.ctx;
            if (!ctx) {
              return { ok: false, message: "Host wire not initialized" };
            }
            const ok = await dsh.applyHostPackageByName(ctx, packageName);
            if (ok) syncCordisHostApplied();
            return ok
              ? { ok: true }
              : {
                  ok: false,
                  message: "host.mjs apply failed or package missing",
                };
          },
          invokeRpc: async (channel, endpoint, rpcPayload) => {
            const dsh = getDshCompat();
            if (!dsh) {
              throw new Error(
                "@xrkseek/dsh-compat not installed — community RPC unavailable",
              );
            }
            const ctx = hostWireRef.ctx;
            if (!ctx) {
              throw new Error("Host wire not initialized");
            }
            return dsh.invokeDshCompatRpc(ctx, channel, endpoint, rpcPayload);
          },
          stopHostHalf: async (packageName: string) => {
            const dsh = getDshCompat();
            if (!dsh) return;
            await dsh.stopHostPackage(packageName);
            syncCordisHostApplied();
          },
        },
        bootstrapApiKey: config.credentials.apiKey,
        policy,
        ...(config.runtime.policyFile
          ? { settingsDocumentPath: path.resolve(config.runtime.policyFile) }
          : {}),
        invalidateAgent: (sessionId, opts) =>
          deferBusyAgentInvalidate({
            sessionId,
            drainActive: drainActiveBox.isActive(sessionId),
            busy: agentCache.isBusy(sessionId),
            materializing: agentCache.isMaterializing(sessionId),
            ...(opts?.force === true ? { force: true } : {}),
            defer: (id) => {
              pendingAgentInvalidate.add(id);
            },
            invalidate: (id) => agentCache.invalidate(id),
          }),
        onSessionFinalize: (sessionId) => {
          // Wipe/archive ran cancel+finalize — drop soft-defer bookkeeping so a
          // later drain-idle flush does not re-invalidate a gone session.
          pendingAgentInvalidate.delete(sessionId);
          workspaceMcpFpBySession.delete(sessionId);
          communityToolsFpBySession.delete(sessionId);
          consolidateCuratedMemoryForSession(sessionId);
          sharedBrowser?.drop(sessionId);
        },
        // Always wire — bridge methods no-op via getDshCompat() until install.
        ...createAutoReviewBridgeFromHost(resolveXrkHome()),
        ...(sharedPty
          ? {
              // Agent terminal_* registry only — never sidebar user PTYs.
              hasPtyActivity: () => sharedPty.service.hasActivity(),
            }
          : {}),
        drain: {
          wake: (sessionId) => drain.wake(sessionId),
          cancel: (sessionId, opts) => drain.cancel(sessionId, opts),
          isActive: (sessionId) => drain.isActive(sessionId),
          run: (sessionId) => hub.run(sessionId),
        },
        ...(sharedShell ? { shell: sharedShell } : {}),
      });
      // Guardian / auto-review Host bridge: publish Auto in the permissions
      // catalog for the Host lifetime (DSH registerAuto). Dispose migrates live
      // Auto sessions to Full access and aborts in-flight reviews.
      const unregisterPermissionAuto = faceRuntime.permissionAuto.registerAuto(
        () => {
          /* admit: integration is accepting selections while Host is up */
        },
        {
          migrateAway: () => {
            migrateAutoSessionsToFullAccess(
              store,
              faceRuntime.permissionAuto,
              sharedPty
                ? { hasPtyActivity: () => sharedPty.service.hasActivity() }
                : undefined,
            );
          },
        },
      );
      // Community settings namespaces when dsh-compat already resolved at boot.
      seedDshSettingsNamespaces(faceRuntime);
      faceForModality.current = faceRuntime;
      faceBox.approvals = faceRuntime.approvals;
      faceBox.questions = faceRuntime.questions;
      faceBox.runtime = faceRuntime;
      signalFaceRuntimeReady();
      // Native IM bridge → Face **ws_im** (no dsh-compat required).
      setImFaceAdmitHook(
        createImFaceAdmitHook({
          face: faceRuntime,
          xrkHome: resolveXrkHome(),
        }),
      );
      // A2A AdapterPort honesty from Settings/env (handler also refreshes per request).
      try {
        const ns = faceRuntime.settingsNamespaces.view("a2a-inbound")
          .value as Record<string, unknown>;
        syncA2aBridgeHonesty(
          resolveA2aInboundEnabled(process.env, {
            enabled: ns.enabled === true,
          }),
        );
      } catch {
        syncA2aBridgeHonesty(resolveA2aInboundEnabled(process.env));
      }
      // Isolating WorkflowEngine needs Cordis peers (often absent in Desktop
      // installs). Never block HTTP listen on a failed `import()` walk — Desktop
      // already defers process plugins; mount after listen there too.
      let workflowMount:
        | Awaited<ReturnType<typeof tryMountHostIsolatingWorkflowEngine>>
        | undefined;
      const applyWorkflowMount = (
        mount: Awaited<ReturnType<typeof tryMountHostIsolatingWorkflowEngine>>,
      ): void => {
        workflowMount = mount;
        if (mount !== undefined) {
          Object.assign(hostPublic, {
            workflowEngine: {
              provider: mount.provider,
              createAgentBridged: true as const,
              toolsBridged: mount.toolsBridged,
            },
          });
          return;
        }
        // Expected on product Host installs without Cordis peers — not a
        // user-facing failure. info (not warn) so splash logs stay calm.
        log?.info(
          "optional workflow engine skipped (Cordis peers absent — normal for product Host)",
        );
      };
      const mountWorkflowEngine = async (): Promise<void> => {
        applyWorkflowMount(await tryMountHostIsolatingWorkflowEngine(faceRuntime));
      };
      if (!deferManagedPlugins) {
        await mountWorkflowEngine();
      }
      sessionCwdBox.get = (sessionId) =>
        resolveSessionCwd(faceRuntime, sessionId);
      sessionPresetBox.get = (sessionId) =>
        faceRuntime.sessionAgentPresets.get(sessionId);
      hostStatusBox.publish = (sessionId, running) => {
        // stop() closes the SQLite store before deferred idle timers fire;
        // subagent completion delivery must not readEvents after that.
        if (!hostLive) return;
        faceRuntime.bus.publishHost({
          type: "host/session-status",
          sessionId,
          running,
        });
        faceRuntime.onSessionDrainStatus(sessionId, running);
      };
      llmResolverBox.resolve = (sessionId) =>
        createSessionRoutingLlm(faceRuntime, sessionId);
      pluginSettingsBox.read = () => {
        const loop = faceRuntime.settingsNamespaces.view("agent-loop").value as Record<
          string,
          unknown
        >;
        const bash = faceRuntime.settingsNamespaces.view("bash").value as Record<
          string,
          unknown
        >;
        const webSearchNs = faceRuntime.settingsNamespaces.view("web-search")
          .value as Record<string, unknown>;
        const telemetryNs = faceRuntime.settingsNamespaces.view("session-telemetry")
          .value as Record<string, unknown>;
        const maxParallelToolCalls =
          typeof loop.maxParallelToolCalls === "number" &&
          Number.isFinite(loop.maxParallelToolCalls) &&
          loop.maxParallelToolCalls > 0
            ? Math.floor(loop.maxParallelToolCalls)
            : undefined;
        const maxSteps =
          typeof loop.maxSteps === "number" &&
          Number.isFinite(loop.maxSteps) &&
          loop.maxSteps > 0
            ? Math.floor(loop.maxSteps)
            : undefined;
        // Schema default is true; treat omit as on so Settings UI "开" matches Host.
        const autoContinueOnMaxTokens = loop.autoContinueOnMaxTokens !== false;
        const autoContinueMaxRoundsRaw = loop.autoContinueMaxRounds;
        const autoContinueMaxRounds =
          typeof autoContinueMaxRoundsRaw === "number" &&
          Number.isFinite(autoContinueMaxRoundsRaw) &&
          autoContinueMaxRoundsRaw >= 1 &&
          autoContinueMaxRoundsRaw <= 10
            ? Math.floor(autoContinueMaxRoundsRaw)
            : undefined;
        const toolOrderRaw = loop.toolOrder;
        const toolOrder =
          Array.isArray(toolOrderRaw) &&
          toolOrderRaw.length > 0 &&
          toolOrderRaw.every((x) => typeof x === "string")
            ? (toolOrderRaw)
            : undefined;
        const toolSettleRaw = loop.toolSettle;
        const toolSettle =
          toolSettleRaw === "serial" || toolSettleRaw === "parallel"
            ? toolSettleRaw
            : undefined;
        const llmRetryMaxRetriesRaw = loop.llmRetryMaxRetries;
        const llmRetryMaxRetries =
          typeof llmRetryMaxRetriesRaw === "number" &&
          Number.isFinite(llmRetryMaxRetriesRaw) &&
          llmRetryMaxRetriesRaw >= 0
            ? Math.floor(llmRetryMaxRetriesRaw)
            : undefined;
        const compactionStrategyRaw = String(
          loop.compactionStrategy ?? "",
        ).trim();
        const compactionStrategy =
          compactionStrategyRaw === "prune-summary" ||
          compactionStrategyRaw === "prune-only" ||
          compactionStrategyRaw === "summary-only" ||
          compactionStrategyRaw === "off"
            ? compactionStrategyRaw
            : undefined;
        const softBudgetTriggerPercent =
          typeof loop.softBudgetTriggerPercent === "number" &&
          Number.isFinite(loop.softBudgetTriggerPercent) &&
          loop.softBudgetTriggerPercent >= 50 &&
          loop.softBudgetTriggerPercent <= 100
            ? Math.floor(loop.softBudgetTriggerPercent)
            : undefined;
        const compactRecentMaxTokens =
          typeof loop.compactRecentMaxTokens === "number" &&
          Number.isFinite(loop.compactRecentMaxTokens) &&
          loop.compactRecentMaxTokens >= 2_000
            ? Math.floor(loop.compactRecentMaxTokens)
            : undefined;
        const softBudgetPeelAttempts =
          typeof loop.softBudgetPeelAttempts === "number" &&
          Number.isFinite(loop.softBudgetPeelAttempts) &&
          loop.softBudgetPeelAttempts >= 0
            ? Math.floor(loop.softBudgetPeelAttempts)
            : undefined;
        const toolResultMaxInlineBytes =
          typeof loop.toolResultMaxInlineBytes === "number" &&
          Number.isFinite(loop.toolResultMaxInlineBytes) &&
          loop.toolResultMaxInlineBytes >= 0
            ? Math.floor(loop.toolResultMaxInlineBytes)
            : undefined;
        const timeoutMs =
          typeof bash.timeoutMs === "number" &&
          Number.isFinite(bash.timeoutMs) &&
          bash.timeoutMs > 0
            ? Math.floor(bash.timeoutMs)
            : undefined;
        // DSH bash-local default 64_000 — always present so capture is bounded.
        const maxOutputBytes =
          typeof bash.maxOutputBytes === "number" &&
          Number.isFinite(bash.maxOutputBytes) &&
          bash.maxOutputBytes > 0
            ? Math.floor(bash.maxOutputBytes)
            : 64_000;
        const foregroundYieldMs =
          typeof bash.foregroundYieldMs === "number" &&
          Number.isFinite(bash.foregroundYieldMs) &&
          bash.foregroundYieldMs >= 250
            ? Math.min(30_000, Math.floor(bash.foregroundYieldMs))
            : undefined;
        const provider =
          typeof webSearchNs.provider === "string"
            ? webSearchNs.provider.trim()
            : "";
        const region =
          typeof webSearchNs.region === "string"
            ? webSearchNs.region.trim()
            : "";
        const tavily = faceRuntime.credentials.peek("web.tavily");
        const brave = faceRuntime.credentials.peek("web.brave");
        // Dedicated web.deepseek, else chat llm.deepseek / env (same Bearer key).
        const deepseek =
          faceRuntime.credentials.peek("web.deepseek") ??
          faceRuntime.credentials.peek("llm.deepseek") ??
          process.env.XRK_DEEPSEEK_SEARCH_API_KEY?.trim() ??
          process.env.DEEPSEEK_API_KEY?.trim();
        const webSearch: import("@xrkseek/exec-web").SearchAccessConfig = {
          ...(provider && provider !== "auto" ? { provider } : {}),
          ...(region ? { region } : {}),
          ...(tavily || process.env.XRK_TAVILY_API_KEY?.trim()
            ? {
                tavilyApiKey:
                  tavily ?? process.env.XRK_TAVILY_API_KEY?.trim() ?? "",
              }
            : {}),
          ...(brave || process.env.XRK_BRAVE_SEARCH_API_KEY?.trim()
            ? {
                braveApiKey:
                  brave ?? process.env.XRK_BRAVE_SEARCH_API_KEY?.trim() ?? "",
              }
            : {}),
          ...(deepseek ? { deepseekApiKey: deepseek } : {}),
        };
        const injectConvention = readWorkspaceInjectConvention(
          faceRuntime.settingsNamespaces,
        );
        const injectMaxChars = injectConvention.maxChars;
        const homeVendors = injectConvention.homeVendors;
        const workspaceVendors = injectConvention.workspaceVendors;
        const extraStandingRoots = injectConvention.extraStandingRoots;
        const extraWorkspaceRoots = injectConvention.extraWorkspaceRoots;
        const telModeRaw =
          typeof telemetryNs.mode === "string"
            ? telemetryNs.mode.trim().toLowerCase()
            : "off";
        const telMode =
          telModeRaw === "memory" || telModeRaw === "otlp" || telModeRaw === "off"
            ? telModeRaw
            : "off";
        const telEndpoint =
          typeof telemetryNs.endpoint === "string" && telemetryNs.endpoint.trim()
            ? telemetryNs.endpoint.trim()
            : undefined;
        const sessionTelemetry: import("@xrkseek/session-telemetry").SessionTelemetryProductConfig =
          {
            mode: telMode,
            ...(telEndpoint ? { endpoint: telEndpoint } : {}),
          };
        const sandboxNs = faceRuntime.settingsNamespaces.view("sandbox")
          .value as Record<string, unknown>;
        const sbBackendRaw =
          typeof sandboxNs.backend === "string"
            ? sandboxNs.backend.trim().toLowerCase()
            : "workspace";
        const sbBackend =
          sbBackendRaw === "docker" ||
          sbBackendRaw === "bwrap" ||
          sbBackendRaw === "windows" ||
          sbBackendRaw === "workspace"
            ? sbBackendRaw
            : "workspace";
        const sbImage =
          typeof sandboxNs.dockerImage === "string" && sandboxNs.dockerImage.trim()
            ? sandboxNs.dockerImage.trim()
            : undefined;
        const sbNetRaw =
          typeof sandboxNs.dockerNetwork === "string"
            ? sandboxNs.dockerNetwork.trim().toLowerCase()
            : "";
        const sbNetwork =
          sbNetRaw === "bridge" || sbNetRaw === "none" ? sbNetRaw : undefined;
        const sbModeRaw =
          typeof sandboxNs.windowsMode === "string"
            ? sandboxNs.windowsMode.trim()
            : "";
        const sbMode =
          sbModeRaw === "workspace-write" ||
          sbModeRaw === "read-only" ||
          sbModeRaw === "danger-full-access"
            ? sbModeRaw
            : undefined;
        const sandbox: import("@xrkseek/exec-sandbox").SandboxProductConfig = {
          backend: sbBackend,
          ...(sbImage ? { dockerImage: sbImage } : {}),
          ...(sbNetwork ? { dockerNetwork: sbNetwork } : {}),
          ...(sbMode ? { windowsMode: sbMode } : {}),
        };
        const computerUseNs = faceRuntime.settingsNamespaces.view("computer-use")
          .value as Record<string, unknown>;
        const cuModeRaw =
          typeof computerUseNs.mode === "string"
            ? computerUseNs.mode.trim().toLowerCase()
            : "agent-desktop";
        const computerUseProduct: import("@xrkseek/exec-computer-use").ComputerUseProductConfig =
          {
            mode:
              cuModeRaw === "off"
                ? "off"
                : cuModeRaw === "uia" ||
                    cuModeRaw === "background" ||
                    cuModeRaw === "agent-desktop"
                  ? cuModeRaw
                  : "agent-desktop",
          };
        const gitAttrNs = faceRuntime.settingsNamespaces.view("git-attribution")
          .value as Record<string, unknown>;
        const gitAttribution = {
          enabled: gitAttrNs.enabled !== false,
        };
        const backgroundHelper =
          faceRuntime.credentials.peek("computer.background")?.trim() ||
          process.env.XRK_COMPUTER_USE_BACKGROUND?.trim() ||
          "";
        // Always pin absolute agent-* bins (+ overlay-safe desktop image) so a
        // clean Desktop / Host install does not depend on PATH or shell leftovers.
        const computerUseEnv: NodeJS.ProcessEnv = { ...process.env };
        if (backgroundHelper) {
          computerUseEnv.XRK_COMPUTER_USE_BACKGROUND = backgroundHelper;
        }
        pinAgentDesktopEnv(computerUseEnv);
        const browserNs = faceRuntime.settingsNamespaces.view("browser")
          .value as Record<string, unknown>;
        const brModeRaw =
          typeof browserNs.mode === "string"
            ? browserNs.mode.trim().toLowerCase()
            : "agent-browser";
        const brCdpUrl =
          typeof browserNs.cdpUrl === "string" && browserNs.cdpUrl.trim()
            ? browserNs.cdpUrl.trim()
            : undefined;
        const brExecutable =
          typeof browserNs.executablePath === "string" &&
          browserNs.executablePath.trim()
            ? browserNs.executablePath.trim()
            : undefined;
        const brBinaryRaw =
          typeof browserNs.browserBinary === "string"
            ? browserNs.browserBinary.trim().toLowerCase()
            : "auto";
        const brBrowserBinary =
          brBinaryRaw === "edge" ||
          brBinaryRaw === "chrome" ||
          brBinaryRaw === "bundled"
            ? brBinaryRaw
            : "auto";
        const brProfile =
          typeof browserNs.profile === "string" && browserNs.profile.trim()
            ? browserNs.profile.trim()
            : undefined;
        const brProxy =
          typeof browserNs.proxy === "string" && browserNs.proxy.trim()
            ? browserNs.proxy.trim()
            : undefined;
        const brStatePath =
          typeof browserNs.statePath === "string" && browserNs.statePath.trim()
            ? browserNs.statePath.trim()
            : undefined;
        const brChromeArgs =
          typeof browserNs.chromeArgs === "string" && browserNs.chromeArgs.trim()
            ? browserNs.chromeArgs.trim()
            : undefined;
        const browserProduct: import("@xrkseek/exec-web").BrowserProductConfig = {
          mode:
            brModeRaw === "off"
              ? "off"
              : brModeRaw === "cdp"
                ? "cdp"
                : brModeRaw === "http"
                  ? "http"
                  : "agent-browser",
          ...(brCdpUrl ? { cdpUrl: brCdpUrl } : {}),
          // Schema default is headed=true; only force headless when the card says false.
          ...(browserNs.headed === false ? { headed: false } : { headed: true }),
          browserBinary: brBrowserBinary,
          ...(brExecutable ? { executablePath: brExecutable } : {}),
          ...(brChromeArgs ? { chromeArgs: brChromeArgs } : {}),
          ...(brProfile ? { profile: brProfile } : {}),
          ...(brProxy ? { proxy: brProxy } : {}),
          // Schema default is true; only force false when the card says so.
          restore: browserNs.restore !== false,
          ...(browserNs.autoConnect === true ? { autoConnect: true } : {}),
          ...(brStatePath ? { statePath: brStatePath } : {}),
        };
        // Pin agent-browser + system Chrome/Edge onto process.env so browser_*
        // (which reads process.env) works without PATH on a clean Desktop Host.
        pinAgentBrowserEnv(process.env);
        if (brExecutable) {
          process.env.AGENT_BROWSER_EXECUTABLE_PATH = brExecutable;
        } else {
          const chrome = resolveAgentBrowserExecutable(
            process.env,
            brBrowserBinary,
          );
          if (chrome) {
            process.env.AGENT_BROWSER_EXECUTABLE_PATH = chrome;
          }
        }
        if (computerUseEnv.XRK_AGENT_DESKTOP) {
          process.env.XRK_AGENT_DESKTOP = computerUseEnv.XRK_AGENT_DESKTOP;
        }
        if (computerUseEnv.AGENT_DESKTOP_HOME) {
          process.env.AGENT_DESKTOP_HOME = computerUseEnv.AGENT_DESKTOP_HOME;
        }
        const asrNs = faceRuntime.settingsNamespaces.view("asr")
          .value as Record<string, unknown>;
        const asrEnabled = asrNs.enabled === true;
        const asrEngineRaw =
          typeof asrNs.engine === "string"
            ? asrNs.engine.trim().toLowerCase()
            : "local";
        const asrBase =
          typeof asrNs.baseUrl === "string" && asrNs.baseUrl.trim()
            ? asrNs.baseUrl.trim()
            : undefined;
        const voiceProduct: import("@xrkseek/exec-voice").VoiceProductConfig = {
          mode: asrEnabled
            ? asrEngineRaw === "openai"
              ? "openai"
              : "local"
            : "off",
          ...(asrBase ? { baseUrl: asrBase } : {}),
        };
        const voiceKey =
          faceRuntime.credentials.peek("voice.openai")?.trim() ||
          process.env.XRK_VOICE_OPENAI_KEY?.trim() ||
          "";
        const voiceEnv: NodeJS.ProcessEnv | undefined = voiceKey
          ? { ...process.env, XRK_VOICE_OPENAI_KEY: voiceKey }
          : undefined;
        const imageNs = faceRuntime.settingsNamespaces.view("image-gen")
          .value as Record<string, unknown>;
        const imageModeRaw =
          typeof imageNs.mode === "string"
            ? imageNs.mode.trim().toLowerCase()
            : "off";
        const imageBase =
          typeof imageNs.baseUrl === "string" && imageNs.baseUrl.trim()
            ? imageNs.baseUrl.trim()
            : undefined;
        const imageModel =
          typeof imageNs.model === "string" && imageNs.model.trim()
            ? imageNs.model.trim()
            : undefined;
        const imageGenProduct: import("@xrkseek/exec-image-gen").ImageGenProductConfig =
          {
            mode:
              imageModeRaw === "openai" ||
              imageModeRaw === "fal" ||
              imageModeRaw === "xai" ||
              imageModeRaw === "openrouter" ||
              imageModeRaw === "deepinfra" ||
              imageModeRaw === "krea" ||
              imageModeRaw === "meta-ai"
                ? imageModeRaw
                : "off",
            ...(imageBase ? { baseUrl: imageBase } : {}),
            ...(imageModel ? { model: imageModel } : {}),
          };
        const imageOpenAiKey =
          faceRuntime.credentials.peek("image.openai")?.trim() ||
          process.env.XRK_IMAGE_GEN_OPENAI_KEY?.trim() ||
          "";
        const imageFalKey =
          faceRuntime.credentials.peek("image.fal")?.trim() ||
          process.env.XRK_IMAGE_GEN_FAL_KEY?.trim() ||
          process.env.FAL_KEY?.trim() ||
          "";
        const imageXaiKey =
          faceRuntime.credentials.peek("image.xai")?.trim() ||
          process.env.XRK_IMAGE_GEN_XAI_KEY?.trim() ||
          process.env.XAI_API_KEY?.trim() ||
          "";
        const imageOpenRouterKey =
          faceRuntime.credentials.peek("image.openrouter")?.trim() ||
          process.env.XRK_IMAGE_GEN_OPENROUTER_KEY?.trim() ||
          process.env.OPENROUTER_API_KEY?.trim() ||
          "";
        const imageDeepInfraKey =
          faceRuntime.credentials.peek("image.deepinfra")?.trim() ||
          process.env.XRK_IMAGE_GEN_DEEPINFRA_KEY?.trim() ||
          process.env.DEEPINFRA_API_KEY?.trim() ||
          "";
        const imageKreaKey =
          faceRuntime.credentials.peek("image.krea")?.trim() ||
          process.env.XRK_IMAGE_GEN_KREA_KEY?.trim() ||
          process.env.KREA_API_KEY?.trim() ||
          "";
        const imageMetaKey =
          faceRuntime.credentials.peek("image.meta-ai")?.trim() ||
          process.env.XRK_IMAGE_GEN_META_KEY?.trim() ||
          process.env.META_MODEL_API_KEY?.trim() ||
          "";
        const imageGenEnv: NodeJS.ProcessEnv = { ...process.env };
        if (imageOpenAiKey) imageGenEnv.XRK_IMAGE_GEN_OPENAI_KEY = imageOpenAiKey;
        if (imageFalKey) imageGenEnv.XRK_IMAGE_GEN_FAL_KEY = imageFalKey;
        if (imageXaiKey) imageGenEnv.XRK_IMAGE_GEN_XAI_KEY = imageXaiKey;
        if (imageOpenRouterKey) {
          imageGenEnv.XRK_IMAGE_GEN_OPENROUTER_KEY = imageOpenRouterKey;
        }
        if (imageDeepInfraKey) {
          imageGenEnv.XRK_IMAGE_GEN_DEEPINFRA_KEY = imageDeepInfraKey;
        }
        if (imageKreaKey) imageGenEnv.XRK_IMAGE_GEN_KREA_KEY = imageKreaKey;
        if (imageMetaKey) imageGenEnv.XRK_IMAGE_GEN_META_KEY = imageMetaKey;
        const videoNs = faceRuntime.settingsNamespaces.view("video-gen")
          .value as Record<string, unknown>;
        const videoModeRaw =
          typeof videoNs.mode === "string"
            ? videoNs.mode.trim().toLowerCase()
            : "off";
        const videoBase =
          typeof videoNs.baseUrl === "string" && videoNs.baseUrl.trim()
            ? videoNs.baseUrl.trim()
            : undefined;
        const videoModel =
          typeof videoNs.model === "string" && videoNs.model.trim()
            ? videoNs.model.trim()
            : undefined;
        const videoGenProduct: import("@xrkseek/exec-video-gen").VideoGenProductConfig =
          {
            mode:
              videoModeRaw === "openai" ||
              videoModeRaw === "fal" ||
              videoModeRaw === "xai" ||
              videoModeRaw === "openrouter" ||
              videoModeRaw === "deepinfra"
                ? videoModeRaw
                : "off",
            ...(videoBase ? { baseUrl: videoBase } : {}),
            ...(videoModel ? { model: videoModel } : {}),
          };
        const videoOpenAiKey =
          faceRuntime.credentials.peek("video.openai")?.trim() ||
          process.env.XRK_VIDEO_GEN_OPENAI_KEY?.trim() ||
          "";
        const videoFalKey =
          faceRuntime.credentials.peek("video.fal")?.trim() ||
          process.env.XRK_VIDEO_GEN_FAL_KEY?.trim() ||
          process.env.FAL_KEY?.trim() ||
          "";
        const videoXaiKey =
          faceRuntime.credentials.peek("video.xai")?.trim() ||
          process.env.XRK_VIDEO_GEN_XAI_KEY?.trim() ||
          process.env.XAI_API_KEY?.trim() ||
          "";
        const videoOpenRouterKey =
          faceRuntime.credentials.peek("video.openrouter")?.trim() ||
          process.env.XRK_VIDEO_GEN_OPENROUTER_KEY?.trim() ||
          process.env.OPENROUTER_API_KEY?.trim() ||
          "";
        const videoDeepInfraKey =
          faceRuntime.credentials.peek("video.deepinfra")?.trim() ||
          process.env.XRK_VIDEO_GEN_DEEPINFRA_KEY?.trim() ||
          process.env.DEEPINFRA_API_KEY?.trim() ||
          "";
        const videoGenEnv: NodeJS.ProcessEnv = { ...process.env };
        if (videoOpenAiKey) videoGenEnv.XRK_VIDEO_GEN_OPENAI_KEY = videoOpenAiKey;
        if (videoFalKey) videoGenEnv.XRK_VIDEO_GEN_FAL_KEY = videoFalKey;
        if (videoXaiKey) videoGenEnv.XRK_VIDEO_GEN_XAI_KEY = videoXaiKey;
        if (videoOpenRouterKey) {
          videoGenEnv.XRK_VIDEO_GEN_OPENROUTER_KEY = videoOpenRouterKey;
        }
        if (videoDeepInfraKey) {
          videoGenEnv.XRK_VIDEO_GEN_DEEPINFRA_KEY = videoDeepInfraKey;
        }
        const videoAnalyzeNs = faceRuntime.settingsNamespaces.view(
          "video-analyze",
        ).value as Record<string, unknown>;
        const videoAnalyzeModeRaw =
          typeof videoAnalyzeNs.mode === "string"
            ? videoAnalyzeNs.mode.trim().toLowerCase()
            : "off";
        const videoAnalyzeBase =
          typeof videoAnalyzeNs.baseUrl === "string" &&
          videoAnalyzeNs.baseUrl.trim()
            ? videoAnalyzeNs.baseUrl.trim()
            : undefined;
        const videoAnalyzeModel =
          typeof videoAnalyzeNs.model === "string" &&
          videoAnalyzeNs.model.trim()
            ? videoAnalyzeNs.model.trim()
            : undefined;
        const videoAnalyzeProduct: import("@xrkseek/exec-video-analyze").VideoAnalyzeProductConfig =
          {
            mode: videoAnalyzeModeRaw === "openai" ? "openai" : "off",
            ...(videoAnalyzeBase ? { baseUrl: videoAnalyzeBase } : {}),
            ...(videoAnalyzeModel ? { model: videoAnalyzeModel } : {}),
          };
        const videoAnalyzeKey =
          faceRuntime.credentials.peek("video-analyze.openai")?.trim() ||
          process.env.XRK_VIDEO_ANALYZE_OPENAI_KEY?.trim() ||
          "";
        const videoAnalyzeEnv: NodeJS.ProcessEnv | undefined = videoAnalyzeKey
          ? { ...process.env, XRK_VIDEO_ANALYZE_OPENAI_KEY: videoAnalyzeKey }
          : undefined;
        const localeNs = faceRuntime.settingsNamespaces.view("locale")
          .value as Record<string, unknown>;
        const asLocale = (raw: unknown): "zh" | "en" | "ja" | undefined =>
          raw === "zh" || raw === "en" || raw === "ja" ? raw : undefined;
        // Explicit Settings choice wins; older desktop builds stored the shell
        // language in the `ui` namespace (`ui.locale`) and never wrote
        // `locale.preference`, so honour it instead of dropping to the
        // language-agnostic prompt fallback (reasoning drifted to English).
        const localePref =
          asLocale(localeNs.preference) ??
          asLocale(
            (
              faceRuntime.settingsNamespaces.view("ui")
                .value as Record<string, unknown>
            ).locale,
          );
        const memNs = faceRuntime.settingsNamespaces.view("curated-memory")
          .value as Record<string, unknown>;
        const memFaceOn = memNs.enabled !== false;
        const memEnvRaw = String(process.env.XRK_CURATED_MEMORY ?? "").trim();
        const curatedMemoryEnabled =
          memEnvRaw !== "" ? memEnvRaw !== "0" : memFaceOn;
        return {
          ...(maxParallelToolCalls !== undefined ? { maxParallelToolCalls } : {}),
          ...(maxSteps !== undefined ? { maxSteps } : {}),
          // Always pass the boolean — omit would look like "unset" and a future
          // kernel default-on would make Settings Off a no-op again.
          autoContinueOnMaxTokens,
          ...(autoContinueMaxRounds !== undefined
            ? { autoContinueMaxRounds }
            : {}),
          ...(toolOrder !== undefined ? { toolOrder } : {}),
          ...(toolSettle !== undefined ? { toolSettle } : {}),
          ...(llmRetryMaxRetries !== undefined ? { llmRetryMaxRetries } : {}),
          ...(compactionStrategy !== undefined ||
          softBudgetTriggerPercent !== undefined ||
          compactRecentMaxTokens !== undefined ||
          softBudgetPeelAttempts !== undefined
            ? {
                compaction: {
                  ...(compactionStrategy !== undefined
                    ? { strategy: compactionStrategy }
                    : {}),
                  ...(softBudgetTriggerPercent !== undefined
                    ? {
                        softBudgetTriggerRatio:
                          softBudgetTriggerPercent / 100,
                      }
                    : {}),
                  ...(compactRecentMaxTokens !== undefined
                    ? { compactRecentMaxTokens }
                    : {}),
                  ...(softBudgetPeelAttempts !== undefined
                    ? { softBudgetPeelAttempts }
                    : {}),
                },
              }
            : {}),
          ...(toolResultMaxInlineBytes !== undefined
            ? { toolResultMaxInlineBytes }
            : {}),
          bashLimits: {
            ...(timeoutMs !== undefined ? { timeoutMs } : {}),
            maxOutputBytes,
            ...(foregroundYieldMs !== undefined
              ? { foregroundYieldMs }
              : {}),
          },
          webSearch,
          workspaceInject: {
            ...(injectMaxChars !== undefined ? { maxChars: injectMaxChars } : {}),
            homeVendors,
            workspaceVendors,
            ...(extraStandingRoots.length > 0
              ? { extraStandingRoots }
              : {}),
            ...(extraWorkspaceRoots.length > 0
              ? { extraWorkspaceRoots }
              : {}),
          },
          sessionTelemetry,
          sandbox,
          computerUseProduct,
          ...(computerUseEnv ? { computerUseEnv } : {}),
          gitAttribution,
          browserProduct,
          voiceProduct,
          ...(voiceEnv ? { voiceEnv } : {}),
          imageGenProduct,
          ...(imageGenEnv ? { imageGenEnv } : {}),
          videoGenProduct,
          ...(videoGenEnv ? { videoGenEnv } : {}),
          videoAnalyzeProduct,
          ...(videoAnalyzeEnv ? { videoAnalyzeEnv } : {}),
          ...(!curatedMemoryEnabled ? { curatedMemory: false as const } : {}),
          ...(localePref ? { locale: localePref } : {}),
          // Auto-review pre is built per session in resolveAgent (needs resolveLlm).
        };
      };
      {
        const cronNs = faceRuntime.settingsNamespaces.view("cron")
          .value as Record<string, unknown>;
        applyCronScheduler({ enabled: cronNs.enabled !== false });
      }
      faceRuntime.bus.subscribeHost((_rpcId, frame) => {
        if (frame.type !== "host/remote-event") return;
        const event = frame.event;
        if (
          event === "llm/adapters-updated" ||
          event === "credentials/updated" ||
          // Face fires this only when ui-presence titleScheme / title* change
          // (mood / kit stay on document-updated + boss-status broadcast).
          event === "settings/seat-titles-updated"
        ) {
          void invalidateAgents();
          return;
        }
          if (event === "settings/document-updated") {
          const ns = frame.args[0];
          if (ns === "auto-review") {
            // enabled + classifier URL/token are read live (isEnabled / product).
            // No agent remount required for the next tool call.
            return;
          }
          if (ns === "cron") {
            const cronNs = faceRuntime.settingsNamespaces.view("cron")
              .value as Record<string, unknown>;
            const changed = applyCronScheduler({
              enabled: cronNs.enabled !== false,
            });
            if (changed) void invalidateAgents();
            return;
          }
          // llm-deepseek / llm-pi-ai: Face publishes `llm/adapters-updated` only
          // when adapter-affecting fields change (not providerOrder). Catalog
          // order refreshes via document-updated alone — do not remount Agents.
          if (ns === "browser") {
            // Product flags (headed / profile / proxy / restore) bind at
            // agent-browser launch. Drop every live session so the next tool
            // call rebuilds with the new fingerprint — invalidate alone would
            // reuse the old CLI daemon via the registry.
            sharedBrowser?.dispose();
            void invalidateAgents();
            return;
          }
          if (
            ns === "agent-default-model" ||
            ns === "agent-loop" ||
            ns === "bash" ||
            ns === "web-search" ||
            ns === "sandbox" ||
            ns === "computer-use" ||
            ns === "git-attribution" ||
            ns === "voice" ||
            ns === "tts" ||
            ns === "asr" ||
            ns === "image-gen" ||
            ns === "video-gen" ||
            ns === "video-analyze" ||
            ns === "curated-memory" ||
            ns === "workspace-inject" ||
            ns === "locale"
          ) {
            void invalidateAgents();
          }
        }
      });
      // Summoning session id is for identity / workspace inject only.
      // Agent scopes stay siblings under the host root so one session's
      // dispose cannot abort another.
      lineage.parentOf = (sessionId) => {
        const link = faceRuntime.subagents.getByChild(sessionId);
        if (!link || link.mode === "fork") return undefined;
        return link.parentSessionId;
      };
      notifyMcpOverlay = () => {
        refreshFacePlugins();
        if (lastMcpReconcileOverlay) {
          faceRuntime.mcpSyncOverlay = {
            connectFailures: lastMcpReconcileOverlay.connectFailures,
            parked: lastMcpReconcileOverlay.parked,
            connecting: lastMcpReconcileOverlay.connecting,
          };
        }
        const slot = faceRuntime.settingsNamespaces.ensure("mcp");
        publishRemoteEvent(faceRuntime.bus, "settings/document-updated", [
          "mcp",
          slot.revision,
        ]);
      };

      const bindHost = String(config.runtime.host ?? "127.0.0.1").trim();
      const ownLanHosts = (() => {
        const h = bindHost.toLowerCase();
        const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
        if (!m) return [] as string[];
        const a = Number(m[1]);
        const b = Number(m[2]);
        if (
          a === 10 ||
          (a === 192 && b === 168) ||
          (a === 172 && b >= 16 && b <= 31) ||
          (a === 169 && b === 254)
        ) {
          return [h];
        }
        return [] as string[];
      })();
      // Desktop: Settings may start a LAN share gateway in front of loopback.
      // CLI / ordinary web / phone leave lanShareEnabled unset.
      const loopbackOriginBox = { current: "" };
      const mobileAccessOptions = {
        xrkHome: resolveXrkHome(),
        ...(ownLanHosts.length > 0 ? { ownLanHosts } : {}),
        ...(desktopShell
          ? {
              lanShareEnabled: true as const,
              // Tunnel sidecars (樱花 / frp / cpolar) often leave Host as
              // 127.0.0.1 and set X-Forwarded-Host to the public name — honor
              // that raise so share-on visitors still hit the PIN plane.
              trustProxy: true as const,
              resolveLoopbackOrigin: () => loopbackOriginBox.current,
            }
          : {}),
      };
      {
        const dshGate = getDshCompat();
        if (desktopShell) {
          dshGate?.resetDesktopLanShareOnBoot(mobileAccessOptions);
        }
      }
          pinAccessBox.rebind = () => {
        const dsh = getDshCompat();
        if (dsh) {
          pinAccessBox.gate =
            dsh.createMobileAccessGateChecker(mobileAccessOptions);
          pinAccessBox.handler =
            dsh.createMobileAccessGateHandler(mobileAccessOptions);
          return;
        }
        // No dsh: fail-closed remote; loopback / trusted LAN peer free.
        pinAccessBox.gate = createDesktopFailClosedGateChecker(ownLanHosts);
        pinAccessBox.handler =
          createDesktopFailClosedGateHandler(ownLanHosts);
      };
      pinAccessBox.rebind();
      if (!getDshCompat()) {
        log?.info(
          desktopShell
            ? "desktop PIN fail-closed (dsh-compat not installed — remote denied until plugin add)"
            : "access gate fail-closed without dsh-compat (remote needs API key or plugin add)",
        );
      }

      /** Bearer / x-api-key for automation; elevates past PIN on WAN/LAN. */
      const requestHostApiKey = (r: IncomingMessage): string | undefined => {
        const auth = r.headers.authorization;
        const headerKey = r.headers["x-api-key"];
        const bearer =
          typeof auth === "string" && auth.startsWith("Bearer ")
            ? auth.slice("Bearer ".length)
            : undefined;
        return (
          bearer ?? (typeof headerKey === "string" ? headerKey : undefined)
        );
      };
      const apiKeyElevates = (r: IncomingMessage): boolean => {
        const expected = effectiveHostApiKey(faceRuntime);
        if (!expected) return false;
        return timingSafeStringEqual(requestHostApiKey(r), expected);
      };
      // PIN / local peer gate · API key elevates. pinAccessBox rebinds with dsh.
      const faceCheckAuth = (r: IncomingMessage) =>
        pinAccessBox.gate(r) || apiKeyElevates(r);
      const mobileAccessPublicHandler = async (
        req: IncomingMessage,
        res: ServerResponse,
      ) => {
        if (apiKeyElevates(req)) return false;
        return pinAccessBox.handler(req, res);
      };

      // Product shells: load dsh-compat after listen (same class as deferred
      // process plugins). CLI/CI keep pre-listen so headless Face inventory is
      // complete before the first request.
      if (!deferManagedPlugins) {
        const dsh = await loadDshCompat({
          searchDirs: [resolvedPluginsDir],
        });
        if (dsh) {
          await dsh.ensureDshCompatHostPlugin(loader);
          // Face inventory reads `facePlugins`, not the loader directly.
          refreshFacePlugins();
        } else {
          log?.info("dsh-compat not installed — skipping community host plugin");
        }
      }
      // 向日葵免费车道：随产品内置的 LLM 插件。车道不可达时插件返回空
      // `llmBrands`，该 provider 不会进入 registry/catalog，启动不受影响。
      // 出口代理来自 Settings → 向日葵免费（空 = 直连），loader 无参加载
      // 插件，所以先桥接到 env 再 load。
      // createPlugin may spawn Bun + fetch Kilo — never await on the spawn
      // critical path (DSH listen-first); see runOptionalWarmupAfterListen.
      applySunflowerFreeEgressSettings(faceRuntime);

      /** Cordis LIVE_KEYS remount watchers (nekowhale / peers). */
      const communitySettingsWatchers = new Map<string, Set<() => void>>();
      faceRuntime.bus.subscribeHost((_rpcId, frame) => {
        if (
          frame.type !== "host/remote-event" ||
          frame.event !== "settings/document-updated"
        ) {
          return;
        }
        const ns =
          typeof frame.args?.[0] === "string" ? frame.args[0].trim() : "";
        if (!ns) return;
        // Face UI `settings.mutate` path — same LIVE remount as Cordis set().
        communitySettingsWatchers.get(ns)?.forEach((cb) => {
          try {
            cb();
          } catch {
            /* ignore */
          }
        });
      });

      const hostWireCtx = {
        pluginsDir: resolvedPluginsDir,
        xrkHome: resolveXrkHome(),
        workspaceRoot: faceRuntime.workspaceRoot,
        defaultCwd: faceRuntime.workspaceRoot,
        resolveSessionCwd: (sessionId: string) =>
          resolveSessionCwd(faceRuntime, sessionId),
        // Desktop share + PIN gate options must survive dsh-compat wire normalize
        // so `/api/mobile-access/control` starts the 0.0.0.0 gateway (not a fake URL).
        ...(ownLanHosts.length > 0 ? { ownLanHosts } : {}),
        ...(desktopShell
          ? {
              lanShareEnabled: true as const,
              trustProxy: true as const,
              resolveLoopbackOrigin: () => loopbackOriginBox.current,
            }
          : {}),
        // PIN gate HTML follows Settings Appearance (Face live → yaml fallback).
        getThemePreference: (): "light" | "dark" | "system" => {
          const theme = faceRuntime.uiSettings.theme;
          return theme === "light" || theme === "dark" || theme === "system"
            ? theme
            : "system";
        },
        resolveAutoReviewClassifierProduct: () => {
          const ns = faceRuntime.settingsNamespaces.view("auto-review")
            .value as Record<string, unknown>;
          const classifierUrl =
            typeof ns.classifierUrl === "string" ? ns.classifierUrl.trim() : "";
          const classifierToken =
            faceRuntime.credentials.peek("auto-review.classifier")?.trim() ||
            process.env.XRK_AUTO_REVIEW_CLASSIFIER_TOKEN?.trim() ||
            "";
          return {
            ...(classifierUrl ? { classifierUrl } : {}),
            ...(classifierToken ? { classifierToken } : {}),
          };
        },
        approveAutoReviewPending: (args: {
          readonly index: number;
          readonly sessionId?: string;
        }) => {
          if (!args.sessionId) {
            return {
              allowed: false,
              note: "sessionId required to locate a pending Face approval",
            };
          }
          const outcome = approvePendingAutoReview(
            faceRuntime.approvals,
            args.sessionId,
            args.index,
          );
          return {
            allowed: outcome.kind === "allowed",
            note: outcome.note,
            ...(outcome.kind === "allowed"
              ? { toolName: outcome.toolName }
              : {}),
          };
        },
        resolveMemoryEmbedProduct: () => {
          const ns = faceRuntime.settingsNamespaces.view("memory-embed")
            .value as Record<string, unknown>;
          const url = typeof ns.url === "string" ? ns.url.trim() : "";
          const collection =
            typeof ns.collection === "string" ? ns.collection.trim() : "";
          const token =
            faceRuntime.credentials.peek("memory-embed.token")?.trim() ||
            process.env.XRK_MEMORY_EMBED_TOKEN?.trim() ||
            "";
          return {
            ...(url ? { url } : {}),
            ...(token ? { token } : {}),
            ...(collection ? { collection } : {}),
            ...(typeof ns.embeddingsUrl === "string" && ns.embeddingsUrl.trim()
              ? { embeddingsUrl: ns.embeddingsUrl.trim() }
              : {}),
            ...(typeof ns.embeddingsModel === "string" &&
            ns.embeddingsModel.trim()
              ? { embeddingsModel: ns.embeddingsModel.trim() }
              : {}),
          };
        },
        syncCommunityLlmProvider: async (args: {
          readonly providerId: string;
          readonly displayName: string;
          readonly baseUrl: string;
          readonly apiKey: string;
          readonly models: readonly {
            readonly id: string;
            readonly name?: string;
            readonly contextWindow?: number;
            readonly maxTokens?: number;
            readonly softBudgetMaxTokens?: number;
            readonly inputModalities?: readonly ("text" | "image")[];
            readonly reasoning?: {
              readonly efforts: readonly {
                readonly id: string;
                readonly name: string;
                readonly description?: string;
              }[];
              readonly defaultEffort?: string;
            };
          }[];
        }) => {
          const providerId = args.providerId.trim().toLowerCase();
          if (!providerId || !args.baseUrl.trim() || args.models.length === 0) {
            return;
          }
          const baseURL = args.baseUrl.trim().replace(/\/+$/, "");
          const llmPiAi = faceRuntime.settingsNamespaces.view("llm-pi-ai").value;
          const collide = communityLoopbackBaseUrlCollision(
            providerId,
            baseURL,
            llmPiAi,
          );
          if (collide) {
            console.warn(
              `[host] syncCommunityLlmProvider refuse ${providerId}: baseURL ${baseURL} collides with ${collide}`,
            );
            return;
          }
          const apiKeyEnv = `${providerId
            .replace(/[^a-z0-9]+/g, "_")
            .replace(/^_|_$/g, "")
            .toUpperCase()}_API_KEY`;
          const prev = existingPiAiProvider(llmPiAi, providerId);
          const prevDisplay =
            typeof prev?.displayName === "string" ? prev.displayName.trim() : "";
          const prevApi = typeof prev?.api === "string" ? prev.api.trim() : "";
          const prevKeyEnv =
            typeof prev?.apiKeyEnv === "string" ? prev.apiKeyEnv.trim() : "";
          const mutate = await settingsMutateFace(faceRuntime, {
            ns: "llm-pi-ai",
            ops: [
              {
                op: "set",
                path: ["providers", providerId],
                value: {
                  ...(prev ?? {}),
                  displayName: prevDisplay || args.displayName,
                  api: prevApi || "openai-chat",
                  baseURL,
                  apiKeyEnv: prevKeyEnv || apiKeyEnv,
                  models: mergeCommunityProviderModels(
                    args.models,
                    prev?.models,
                  ),
                },
              },
            ],
          });
          if (!mutate.ok) {
            console.warn(
              `[host] syncCommunityLlmProvider settings failed for ${providerId}:`,
              mutate.error?.message ?? mutate.error,
            );
            return;
          }
          const cred = await credentialsSet(faceRuntime, {
            slotId: `llm.${providerId}`,
            value: args.apiKey,
          });
          if (!cred.ok) {
            console.warn(
              `[host] syncCommunityLlmProvider credentials failed for ${providerId}:`,
              cred.error?.message ?? cred.error,
            );
          }
        },
        ensureCommunitySettingsNamespace: (
          namespace: string,
          defaults: Record<string, unknown>,
        ) => {
          const ns = namespace.trim();
          const slot = faceRuntime.settingsNamespaces.ensure(ns);
          slot.applies = "live";
          if (Object.keys(slot.base).length === 0 && Object.keys(defaults).length > 0) {
            slot.base = { ...defaults };
          }
          if (
            Object.keys(slot.user).length === 0 &&
            Object.keys(defaults).length > 0
          ) {
            // Seed + durable yaml (DSH first-open defaults).
            const seed = faceRuntime.settingsNamespaces.mutate(
              ns,
              Object.entries(defaults).map(([key, value]) => ({
                op: "set" as const,
                path: [key],
                value,
              })),
            );
            if (seed.ok) {
              void persistSettingsDocument(
                faceRuntime,
                faceRuntime.settingsNamespaces,
              ).catch((err: unknown) => {
                console.warn(
                  `[host] community settings seed persist failed ns=${ns}:`,
                  err instanceof Error ? err.message : err,
                );
              });
            }
          }
          return {
            get: () =>
              ({
                ...slot.base,
                ...slot.user,
              }) as Record<string, unknown>,
            set(patch: Record<string, unknown>) {
              const ops = Object.entries(patch).map(([key, value]) => ({
                op: "set" as const,
                path: [key],
                value,
              }));
              if (ops.length === 0) return;
              const result = faceRuntime.settingsNamespaces.mutate(ns, ops);
              if (!result.ok) {
                console.warn(
                  `[host] community settings mutate failed ns=${ns}: ${result.message}`,
                );
                return;
              }
              communitySettingsWatchers.get(ns)?.forEach((cb) => {
                try {
                  cb();
                } catch {
                  /* watcher errors must not break Cordis set */
                }
              });
              void persistSettingsDocument(
                faceRuntime,
                faceRuntime.settingsNamespaces,
              )
                .then(() => {
                  publishRemoteEvent(
                    faceRuntime.bus,
                    "settings/document-updated",
                    [ns, result.view.revision],
                  );
                })
                .catch((err: unknown) => {
                  console.warn(
                    `[host] community settings persist failed ns=${ns}:`,
                    err instanceof Error ? err.message : err,
                  );
                });
            },
          };
        },
        watchCommunitySettingsNamespace: (
          namespace: string,
          onChange: () => void,
        ) => {
          const ns = namespace.trim();
          if (!ns) return () => undefined;
          let set = communitySettingsWatchers.get(ns);
          if (!set) {
            set = new Set();
            communitySettingsWatchers.set(ns, set);
          }
          set.add(onChange);
          const watchers = set;
          return () => {
            watchers.delete(onChange);
            if (watchers.size === 0) communitySettingsWatchers.delete(ns);
          };
        },
        sidebarFace: createSidebarFaceBridgeFromFace(faceRuntime, {
          ...(sharedShell ? { shell: sharedShell } : {}),
        }),
        harnessConnector: createHarnessConnectorBridgeFromFace(faceRuntime),
        policy,
        resolvePolicyAsk: async (args: {
          readonly subject: { readonly kind: string };
          readonly reason: string;
          readonly sessionId?: string;
        }) => {
          if (!args.sessionId) return undefined;
          return faceRuntime.approvals.requestHostGate(args.sessionId, {
            kind: args.subject.kind,
            reason: args.reason,
            summary: JSON.stringify(args.subject),
          });
        },
        // Mobile `xrk-mobile-host` remounts prompt/tools after Settings flips
        // without restarting the guest engine.
        syncManagedProcessPlugins: async (options?: {
          readonly reloadIds?: readonly string[];
        }) => {
          await faceRuntime.syncManagedProcessPlugins?.(options);
        },
      };
      hostWireRef.ctx = hostWireCtx;
      {
        const dshWire = getDshCompat();
        if (dshWire) {
          assignCommunityHostWirePorts(hostWireCtx, faceRuntime, dshWire);
        }
      }

      // Upgrade/public routes lazy-ensure the registry on first hit; prewarm
      // only avoids a cold first request — scheduled in runOptionalWarmupAfterListen.
      syncCordisHostApplied();

      const http = createHttpServer({
        host: config.runtime.host,
        port: config.runtime.port,
        apiKey: config.credentials.apiKey,
        corsOrigin: config.runtime.corsOrigin,
        rateLimitPerMinute: config.runtime.rateLimitPerMinute,
        store,
        ensureSession,
        resolveAgent,
        drain,
        tryHandlePublic: chainPublicHandlers(
          // Desktop PTY SSE must run before createSidebarPublicHandler — the
          // sidebar JSON-RPC surface would otherwise 405 GET /sidebar/api/pty/stream.
          (req, res) => sidebarPtyHttp.handle?.(req, res) === true,
          createA2aInboundPublicHandler({
            host: config.runtime.host,
            port: config.runtime.port,
            face: faceRuntime,
            resolveProduct: () => {
              try {
                const ns = faceRuntime.settingsNamespaces.view("a2a-inbound")
                  .value as Record<string, unknown>;
                return {
                  enabled: ns.enabled === true,
                  ...(typeof ns.sessionId === "string"
                    ? { sessionId: ns.sessionId }
                    : {}),
                  ...(typeof ns.timeoutMs === "number"
                    ? { timeoutMs: ns.timeoutMs }
                    : {}),
                };
              } catch {
                return undefined;
              }
            },
          }),
          mobileAccessPublicHandler,
          createImBridgePublicHandler({
            xrkHome: () => resolveXrkHome(),
          }),
          createSidebarPublicHandler({
            xrkHome: resolveXrkHome(),
            defaultCwd: faceRuntime.workspaceRoot,
            resolveSessionCwd: (sessionId: string) =>
              resolveSessionCwd(faceRuntime, sessionId),
            sidebarFace: hostWireCtx.sidebarFace,
            pluginsDir: resolvedPluginsDir,
            agentRegistries: {
              closeAgentPty: (uuid) => agentPtyRegistry.close(uuid),
            },
            policy,
            resolvePolicyAsk: hostWireCtx.resolvePolicyAsk,
            onPrefsChanged: (_value, patch) => {
              if (
                Object.prototype.hasOwnProperty.call(patch, "agentOpenTools") ||
                Object.prototype.hasOwnProperty.call(patch, "agentTerminalTools")
              ) {
                void invalidateAgents();
              }
            },
          }),
          createXrkPluginPublicHandler({
            pluginsDir: resolvedPluginsDir,
            xrkHome: resolveXrkHome(),
          }),
          createLiveHostPluginsPublicHandler(
            () => loader.list(),
            hostWireCtx,
          ),
        ),
        ...(log
          ? {
              onAccess: (info) => {
                log.debug(
                  `http ${info.method} ${info.path} → ${info.status}`,
                );
              },
            }
          : {}),
        ...(config.runtime.webDist
          ? {
              webStatic: {
                root: config.runtime.webDist,
                // Live array: refreshFaceWebPlugins mutates after first client install.
                extraRoots: liveExtraRoots,
                transformIndex: (html: string) => {
                  // Match client-ui-theme / Face ui-theme fontSize bounds (12–17).
                  const themeNs = faceRuntime.settingsNamespaces.view(
                    "ui-theme",
                  ).value as { fontSize?: unknown };
                  const fontRaw = themeNs?.fontSize;
                  const fontSize =
                    typeof fontRaw === "number" &&
                    Number.isInteger(fontRaw) &&
                    fontRaw >= 12 &&
                    fontRaw <= 17
                      ? fontRaw
                      : 14;
                  const withBoot = injectBootThemeIntoHtml(
                    injectCommunityIndexGlobalsIntoHtml(
                      injectBootIntoHtml(
                        html,
                        liveBoot.current,
                        faceRuntime.version,
                      ),
                      getDshCompat()?.listCommunityIndexGlobals() ?? [],
                    ),
                    faceRuntime.uiSettings.theme,
                    fontSize,
                  );
                  return (
                    getDshCompat()?.injectMobileAccessShellIntoHtml(withBoot) ??
                    withBoot
                  );
                },
              },
            }
          : {}),
        tryHandleExtraApi: (req, res) => {
          // Backup if a future reorder puts SPA before public PTY (primary is
          // the tryHandlePublic head hook above).
          if (sidebarPtyHttp.handle?.(req, res) === true) return true;
          // Host cron read API first (`/api/cron/*`), then Face extras.
          const cronApi = createCronApiHandler({
            resolveScheduler: () => cronBox.scheduler,
            checkAuth: faceCheckAuth,
          });
          if (cronApi(req, res)) return true;
          return tryHandleFaceHttp(req, res, faceRuntime, {
            apiKey: effectiveHostApiKey(faceRuntime),
            checkAuth: faceCheckAuth,
          });
        },
        attachExtras: (server) => {
          const face = attachFaceUpgrades(server, faceRuntime, {
            apiKey: effectiveHostApiKey(faceRuntime),
            checkAuth: faceCheckAuth,
          });
          dshUpgradeBox.server = server;
          dshUpgradeBox.checkAuth = faceCheckAuth;
          reattachDshCompatUpgrades();
          // Sidebar interactive PTY is Host-local node-pty — not SSH. Skip when
          // remote so defaultCwd is never a remote POSIX path on the Host disk.
          const sidebarPty = sshWorld
            ? {
                close() {},
                tryHandleHttp() {
                  return false;
                },
              }
            : attachSidebarPtyUpgrades(server, {
                defaultCwd: faceRuntime.workspaceRoot,
                checkAuth: faceCheckAuth,
                agentPty: agentPtyRegistry,
                agentOpens: agentOpenRegistry,
              });
          sidebarPtyHttp.handle = (req, res) =>
            sidebarPty.tryHandleHttp(req, res);
          return {
            close() {
              delete sidebarPtyHttp.handle;
              sidebarPty.close();
              agentPtyRegistry.disposeAll();
              agentOpenRegistry.dispose();
              dshUpgradeBox.closer.close();
              delete dshUpgradeBox.server;
              delete dshUpgradeBox.checkAuth;
              setImFaceAdmitHook(undefined);
              syncImBridgeHonesty(false, "IM admit cleared (host stop)");
              setImToolPorts(undefined);
              face.close();
              unregisterPermissionAuto();
              // Do not tryLoad on stop — that can re-import after detach and
              // leave a process-wide cache pointing at a half-torn module.
              const dshStop = getDshCompat();
              void dshStop?.disposeDesktopLanShare();
              try {
                dshStop?.shutdownDshCompatServices();
              } catch (err: unknown) {
                const message = err instanceof Error ? err.message : String(err);
                log?.warn(`dsh-compat shutdown: ${message}`);
              }
              resetDshCompatCache();
            },
          };
        },
      });

      const shouldListen = config.runtime.listen !== false;
      const addr = shouldListen
        ? await http.listen()
        : { host: config.runtime.host, port: 0 };
      process.env.XRK_SERVE_HOST = String(addr.host);
      process.env.XRK_SERVE_PORT = String(addr.port);
      // Share gateway always proxies to loopback Face (Desktop Host ADR).
      loopbackOriginBox.current = `http://127.0.0.1:${String(addr.port)}`;
      if (shouldListen) {
        log?.info(`listening ${config.runtime.host}:${addr.port}`);
        const armed = getDshCompat()?.armAccessGateForListen(
          mobileAccessOptions,
          String(addr.host),
          addr.port,
        );
        if (armed?.armed) {
          log?.info(
            `access gate armed · open ${armed.origin} (non-bind / public Host; PIN in Settings / gate UI — not logged)`,
          );
        }
      } else {
        log?.info("http stack ready (listen disabled — pipe / fetch transport)");
      }
      const runOptionalWarmupAfterListen = async (): Promise<void> => {
        if (!hostLive) return;
        // Product shells: post-listen ensure + full rewire (PIN / upgrades /
        // IM / ports). Early boot may have loaded the module before Face wire
        // existed — rewire is idempotent and closes the first-paint gap.
        if (deferManagedPlugins) {
          const hadDshBefore = Boolean(getDshCompat());
          const dsh = await loadDshCompat({
            searchDirs: [resolvedPluginsDir],
          });
          if (dsh) {
            await rewireDshCompatAfterLoad(
              hadDshBefore ? "post-listen-ensure" : "post-listen-first-load",
            );
            if (!hostLive) return;
            if (shouldListen && !hadDshBefore) {
              const armed = dsh.armAccessGateForListen(
                mobileAccessOptions,
                String(addr.host),
                addr.port,
              );
              if (armed?.armed) {
                log?.info(
                  `access gate armed · open ${armed.origin} (post-listen dsh; PIN in Settings / gate UI — not logged)`,
                );
              }
            }
          } else {
            log?.info(
              "dsh-compat not installed — skipping community host plugin",
            );
          }
        }
        // Defense in depth: if preserveIds ever drops sunflower, re-ensure
        // so SIDECAR_KEY / sidecar stay alive for the free lane.
        // After listen: await direct→proxy cascade (does not block HTTP bind).
        const prevAwait = process.env.XRK_SUNFLOWER_AWAIT_PROBE;
        process.env.XRK_SUNFLOWER_AWAIT_PROBE = "1";
        try {
          await ensureSunflowerFreePlugin(loader);
        } finally {
          if (prevAwait === undefined) {
            delete process.env.XRK_SUNFLOWER_AWAIT_PROBE;
          } else {
            process.env.XRK_SUNFLOWER_AWAIT_PROBE = prevAwait;
          }
        }
        if (!hostLive) return;
        refreshFacePlugins();
        rebuildPolicyEngine();
        {
          const dsh = await loadDshCompat({
            searchDirs: [resolvedPluginsDir],
          });
          if (dsh) await dsh.prewarmDshCompatAdapters(hostWireCtx);
        }
        if (!hostLive) return;
        syncCordisHostApplied();
        // Background npm view for Settings update badges — never blocks listen.
        schedulePluginUpdateProbeWarm(faceRuntime);
      };
      if (deferManagedPlugins) {
        // Desktop: workflow mount is optional Cordis — kick in parallel with
        // process-plugin reconcile so a missing stub never delays HTTP ready.
        void mountWorkflowEngine().catch((err: unknown) => {
          if (!hostLive) return;
          const message = err instanceof Error ? err.message : String(err);
          log?.warn(`desktop workflow mount failed: ${message}`);
        });
        void loadManagedPlugins()
          .then(async () => {
            if (!hostLive) return;
            await runOptionalWarmupAfterListen();
            if (!hostLive) return;
            log?.info(
              `process plugins ready (${String(loadedPluginIds.length)})`,
            );
          })
          .catch((err: unknown) => {
            if (!hostLive) return;
            const message = err instanceof Error ? err.message : String(err);
            log?.warn(`desktop process-plugin reconcile failed: ${message}`);
          });
      } else {
        void runOptionalWarmupAfterListen()
          .then(() => {
            if (!hostLive) return;
            log?.info("optional boot warmup ready (sunflower · dsh-compat)");
          })
          .catch((err: unknown) => {
            if (!hostLive) return;
            const message = err instanceof Error ? err.message : String(err);
            log?.warn(`optional boot warmup failed: ${message}`);
          });
      }
      let mcpBootTimer: ReturnType<typeof setTimeout> | undefined;
      {
        // Env/config specs auto-connect after HTTP (CI/headless).
        // File-sourced Settings share Face `ensureMcpLiveIfIdle` with
        // settings.describe — Allow on remounts without Desktop restart.
        //
        // Quiet window after listen: do not spawn N MCP stdio children in the
        // same tick as Desktop/CLI first paint — Host ready must stay snappy;
        // MCP may catch up slowly (user-visible Settings "连接中" is fine).
        // Face `mcpBootQuietUntilMs` also gates describe-triggered ensure so
        // splash handshake cannot steal the quiet window.
        const MCP_BOOT_QUIET_MS = 2_500;
        faceRuntime.mcpBootQuietUntilMs = Date.now() + MCP_BOOT_QUIET_MS;
        if (mcpFileSourced) {
          const mcpUser = faceRuntime.settingsNamespaces.ensure("mcp").user;
          const n = Array.isArray(mcpUser.servers) ? mcpUser.servers.length : 0;
          // Pass through unset so resolve falls to host-settings / product default
          // (schema allowConnect: true). Do not coerce missing → false.
          const faceAllow =
            typeof mcpUser.allowConnect === "boolean"
              ? mcpUser.allowConnect
              : undefined;
          mcpAllowConnect = resolveMcpAllowConnect(config, faceAllow);
          if (n > 0 && !mcpAllowConnect) {
            log?.info(
              `mcp file-sourced ${n} deferred until Settings save (allow=off)`,
            );
          } else if (n > 0) {
            log?.info(
              `mcp file-sourced ${n} quiet ${String(MCP_BOOT_QUIET_MS)}ms then connect`,
            );
            ensureMcpLiveIfIdle(faceRuntime);
          }
        } else if (mcpSpecs.length > 0) {
          log?.info(
            `mcp boot quiet ${String(MCP_BOOT_QUIET_MS)}ms then connect (${String(mcpSpecs.length)})`,
          );
          mcpBootTimer = setTimeout(() => {
            mcpBootTimer = undefined;
            if (mcpClosed || !hostLive) return;
            void enqueueMcpReconcile(
              "boot",
              mcpSpecs,
              mcpAllowConnect,
            ).catch((err: unknown) => {
              if (!hostLive) return;
              const message = err instanceof Error ? err.message : String(err);
              log?.warn(`mcp background connect failed: ${message}`);
            });
          }, MCP_BOOT_QUIET_MS);
          mcpBootTimer.unref?.();
        }
      }
      let status: HostInstance["status"] = "running";
      let stopPromise: Promise<void> | undefined;

      const instance: HostInstance = {
        id,
        config,
        store,
        loader,
        get loadedPluginIds() {
          return loadedPluginIds;
        },
        http,
        drain,
        get status() {
          return status;
        },
        health() {
          return {
            ok: status === "running",
            status,
            ...(shouldListen ? { port: addr.port } : {}),
            mcpAllowConnect,
            ...(deferManagedPlugins && !managedPluginsSettled
              ? { pluginsDeferred: true as const }
              : {}),
            ...(loadedPluginIds.length
              ? { plugins: loadedPluginIds }
              : {}),
          };
        },
        async stop() {
          if (stopPromise) return stopPromise;
          // Drop deferred drain-idle / post-listen / MCP boot work before SQLite close.
          hostLive = false;
          status = "stopped";
          stopPromise = (async () => {
            mcpClosed = true;
            if (mcpBootTimer !== undefined) {
              clearTimeout(mcpBootTimer);
              mcpBootTimer = undefined;
            }
            cronBox.scheduler?.stop();
            policyFileWatch?.dispose();
            // Desktop / phone quit budgets are tight (SIGKILL / process death).
            // Hydrating every session for curated-memory on stop (70+ × large
            // logs) blows the budget → stale sessions.write.lock → slow reopen.
            // Browser / CLI keep the full finalize; product shells use archive/idle.
            if (!isFastQuitSurface(hostSurface)) {
              for (const sessionId of store.list()) {
                consolidateCuratedMemoryForSession(sessionId);
              }
              runWorkspaceSkillCurator();
            }
            await http.close();
            // Stop agents first so nothing appends after we close the store.
            await agentCache.dispose();
            // Free sessions.write.lock before MCP/PTY drain. Desktop quit
            // budgets SIGKILL mid-teardown; holding the lock through 10 MCP
            // disconnects is what makes "close → reopen" wait on a dead PID.
            if ("close" in store && typeof store.close === "function") {
              store.close();
            }
            try {
              await workspaceMcpPool.disposeAll();
            } catch {
              // Host stop must continue even if workspace MCP pool teardown fails.
            }
            workspaceMcpFpBySession.clear();
            try {
              await workflowMount?.dispose();
            } catch {
              // Host stop must continue even if workflow engine teardown fails.
            }
            if (sharedShell) {
              try {
                await sharedShell.dispose();
              } catch {
                // Host stop must continue even if jobs teardown partially fails.
              }
            }
            if (sharedBrowser) {
              try {
                sharedBrowser.dispose();
              } catch {
                // Host stop must continue even if browser CDP teardown fails.
              }
            }
            if (sshWorld) {
              try {
                sshWorld.dispose();
              } catch {
                // Host stop must continue even if SSH ControlMaster exit fails.
              }
            }
            if (envWorld) {
              try {
                envWorld.dispose();
              } catch {
                // Host stop must continue even if pluggable exec world teardown fails.
              }
            }
            if (sharedPty) {
              try {
                await sharedPty.service.dispose();
              } catch {
                // Host stop must continue even if PTY cleanup partially fails.
              }
            }
            invariantsRegistry?.dispose();
            // Parallel dispose — serial MCP/stdio teardown made quit (and
            // Desktop reopen while the old child drained) feel multi-second.
            await Promise.all(
              loader.list().map((p) =>
                loader.unregister(p.id).catch(() => undefined),
              ),
            );
            instances.delete(id);
          })();
          return stopPromise;
        },
      };

      instances.set(id, instance);
      return instance;
    },

    get(id) {
      return instances.get(id);
    },

    list() {
      return [...instances.values()];
    },

    async stop(id) {
      const inst = instances.get(id);
      if (inst) await inst.stop();
    },

    async stopAll() {
      await Promise.all([...instances.values()].map((i) => i.stop()));
    },
  };
}
