import path from "node:path";
import type { AttachmentStore } from "@xrkseek/attachment";
import {
  forkSession,
  listDanglingPromotedAdmits,
  listPendingAdmits,
  listSessionsNeedingInboxRecover,
  newSession,
  readSessionEvents,
  sessionEventCount,
  type PersistentSessionStore,
  type SessionStore,
} from "@xrkseek/core-session";
import { echoRpcForAdmit, rebuildAdmitRpcMaps } from "./admit-rpc-rebuild.js";
import type { AgentHandle } from "@xrkseek/core-agent";
import {
  applyStandingDeferredExposure,
  type ToolRegistry,
} from "@xrkseek/core-tools";
import {
  syncIdentityPlaybooksFromShellTool,
  syncIdentityPlaybooksFromWriteTool,
} from "./agent-identity-sync.js";
import {
  createProviderRegistry,
  type ProviderRegistry,
} from "@xrkseek/llm-registry";
import type { PolicyEngine } from "@xrkseek/policy";
import type { ShellService } from "@xrkseek/exec-shell";
import type { SessionEvent } from "@xrkseek/protocol";
import {
  contentHasImage,
  isHumanUserMessageSource,
  newUserMessageId,
} from "@xrkseek/protocol";
import { createFaceBus, type FaceBus } from "./bus.js";
import { createChunkMuxBatcher } from "./chunk-mux-batch.js";
import type { FaceDrain, FaceDirectoryBackend, FacePendingUserEcho, FaceRuntime } from "./context.js";
import { createFacePermissionAutoGate } from "./permission-auto.js";
import { createFaceSeqClock, type FaceSeqClock } from "./seq.js";
import {
  createFaceListProjectionCache,
  createFaceProjectionRegistry,
  FaceTitleController,
  humanTitleSourceText,
  softAttachmentTitleSource,
  installDefaultFaceProjections,
  listProjectionIdentityFromHints,
  type FaceListProjectionCache,
  type FaceProjectionRegistry,
} from "./projections/index.js";
import { sessionListProjectionKeys } from "./projections/snapshot-keys.js";
import { FaceInboxWireMaps, FaceToolArgMaps, toMuxSessionEvent, routeFromRequestHeader, FACE_USAGE_ROUTE_PLACEHOLDER } from "./adapt/index.js";
import {
  formatJobCompletionNotice,
  isSettledJobStatus,
  jobCompletionNoticeSummary,
  jobViews,
  type FaceJobsSource,
  type JobView,
} from "./adapt/job-view.js";
import { wireJobSessionJournal } from "./job-session-journal.js";
import { createWaitYieldHub } from "./wait-yield.js";
import {
  formatSubagentCompletionNotice,
  subagentNoticeSource,
  formatSubagentStopNotice,
  formatSubagentUserPromptNotice,
  lastAssistantBodyText,
  type SubagentStopReason,
} from "./adapt/subagent-notice.js";
import { parentInboxHandoffSource } from "./message-source.js";
import { hasDurableHandoffForCurrentStretch } from "./handoff-idempotent.js";
import {
  forgetModelSessionLive,
  noteModelSessionLive,
} from "./model-session-cap.js";
import { resolveSessionModelSelection } from "./model-catalog.js";
import { boundChildAnswer } from "./adapt/subagent-answer-bound.js";
import { validateOutputAgainstSchema } from "./agent-team-output.js";
import { toQueueItems } from "./queue.js";
import type {
  FaceProcessPlugin,
  FaceWebPlugin,
} from "./plugin-inventory.js";
import {
  defaultRecipesLoader,
  type SlashRecipesLoader,
} from "./slash.js";
import {
  FaceCredentialVault,
  FaceSettingsNamespaces,
  defaultUiSettings,
  hydrateCredentialsFromSecretStore,
  hydrateFaceHostSettings,
  type FaceHostPublicSettings,
  type FaceCordisHostBridge,
  type FaceMcpServerDraft,
  type FaceUiSettings,
} from "./settings-credentials.js";
import {
  hydrateFaceSettingsDocument,
  resolveHarnessHome,
} from "./settings-document.js";
import { FaceApprovalBroker, approvalRequestedFrame, approvalResolvedFrame } from "./approvals.js";
import { SessionPathAllowlist } from "./path-allowlist.js";
import { SessionToolDisclosure } from "./tool-disclosure.js";
import {
  FaceQuestionBroker,
  bindAskUserTool,
  formatLateQuestionSteer,
  formatQuestionAnswer,
  questionRequestedFrame,
  questionResolvedFrame,
} from "./questions.js";
import { bindSettingsTools } from "./settings-agent-tools.js";
import { bindSessionQueryTools } from "./session-query-tools.js";
import { bindGoalTools } from "./goal-tools.js";
import { bindCanvasTools } from "./canvas-tools.js";
import { bindSessionThreadTools } from "./session-thread-tools.js";
import { bindAgentRosterTools } from "./agent-roster-tools.js";
import {
  applyDelegatedInheritMask,
  applyRosterToolPolicy,
  isCatalogSeedMemberId,
} from "./agent-roster-store.js";
import { resolveOfficeSelfMemberId } from "./agent-home-boundary.js";
import {
  FacePeerCollabWaiters,
  deliverPeerCollabIdleHandoffs,
} from "./peer-collab-handoff.js";
import {
  FaceParentAskBroker,
  bindAskParentTool,
  bindAnswerAskTool,
  formatParentAskNotice,
} from "./parent-ask.js";
import {
  applyBossVoiceToolMask,
  readSessionOpener,
} from "./session-opener.js";
import { FacePresenceStore } from "./presence-store.js";
import { bindPresenceTools } from "./presence-tools.js";
import { bindTodoLaneTools } from "./todo-lane-tools.js";
import { bindProposeSkillTool } from "./propose-skill.js";
import { resolveSessionCwd } from "./session-cwd.js";
import { FaceWorkspaceRegistry } from "./workspace-registry.js";
import {
  FaceSessionIdentityStore,
  sessionIdentitiesPath,
} from "./session-identity-store.js";
import {
  hydrateWorkspaceRegistry,
  persistWorkspaceDoc,
} from "./workspace-store.js";
import { IM_WORKSPACE_ID, isChannelWorkspaceId } from "./im-workspace.js";
import {
  isOutsourceToolLocale,
  resolveWornChannelWorkspaceId,
} from "./channel-predicates.js";
import { stripCompanyLocaleTools } from "./tool-assign-locale.js";
import { readChannelDeploy } from "./channel-deploy-store.js";
import { bindChannelDeskTools } from "./channel-desk-tools.js";
import { bindImWorkspaceTools } from "./im-workspace-tools.js";
import { bindWorkspaceOrchestrateTools } from "./workspace-orchestrate-tools.js";
import {
  isPeerCollabBadge,
  resolveAgentPresetProfile,
} from "./presets-catalog.js";
import { effectiveSessionAgentPreset } from "./session-agent-preset.js";
import {
  XIANGYANG_WORKSPACE_ID,
  XIANGYANG_WORKSPACE_TITLE,
  xiangyangWorkspacePath,
} from "./xiangyang-workspace.js";
import { seedXiangyangSkills } from "./xiangyang-skills.js";
import { bindXiangyangWorkspaceTools } from "./xiangyang-workspace-tools.js";
import { ensureProductWorkspaceSeeds } from "./product-workspace-seeds.js";
import { runLegacyPatchesOnBoot } from "./legacy-patches/index.js";

import { FaceSubagentRegistry, subagentOwnedEvents } from "./subagent-registry.js";
import { repairSessionStoreOnBoot } from "./session-subtree.js";
import { FaceForkLineageStore } from "./fork-lineage.js";
import { ExternalAgentSessionRegistry, externalAgentHandlesPath } from "./external-agent-runtime.js";
import { AgentTeamGraph, agentTeamGraphPath } from "./agent-team-graph.js";
import {
  AgentTeamTaskBoard,
  agentTeamTasksPath,
} from "./agent-team-tasks.js";
import {
  ManagedWorktreeManager,
  managedWorktreesPath,
} from "./managed-worktree.js";
import { FaceMessageFeedbackStore } from "./message-feedback.js";
import { FaceGoalStore } from "./goal-store.js";
import { FaceCanvasStore } from "./canvas-store.js";
import { FaceSessionThreadStore } from "./session-thread-store.js";
import { FaceAgentRosterStore } from "./agent-roster-store.js";
import { FaceWireIdMaps } from "./adapt/wire-ids.js";
import { clearStatusSnapshotCache } from "./status-snapshot-cache.js";
import { configureCostMeterHome } from "./cost-meter-store.js";
import { resolveXrkHome } from "@xrkseek/server-config";
import {
  loadSessionModelSelections,
  sessionModelsPath,
} from "./session-model-store.js";
import {
  loadSessionAgentPresets,
  sessionAgentPresetsPath,
} from "./session-agent-preset-store.js";
import {
  createPermissionRequestGate,
  createShellLifecycleHooks,
  defaultShellHookPaths,
  loadShellHooksConfig,
} from "@xrkseek/server-loader";
import type { AutoReviewLiveStats } from "./projections/units/auto-review.js";
import {
  applyCostMeterUsageSample,
  usageSampleFromMessage,
} from "./cost-meter-record.js";
export interface CreateFaceRuntimeOptions {
  readonly store: SessionStore;
  readonly resolveAgent: (sessionId: string) => Promise<AgentHandle>;
  readonly drain: FaceDrain;
  readonly workspaceRoot: string;
  /** SSH remote execution world — see {@link FaceRuntime.remoteExecution}. */
  readonly remoteExecution?: boolean;
  /** Local Host cwd before SSH swap — see {@link FaceRuntime.localHostRoot}. */
  readonly localHostRoot?: string;
  /** SSH-backed directory browse — see {@link FaceRuntime.directoryBackend}. */
  readonly directoryBackend?: FaceDirectoryBackend;
  /** Override harness home for settings/creds (default `~/.xrk`). Workspace inject stays `{workspaceRoot}/.xrk`. */
  readonly productDir?: string;
  readonly version?: string;
  readonly defaultAgentPreset?: string;
  readonly registry?: ProviderRegistry;
  readonly bus?: FaceBus;
  readonly seq?: FaceSeqClock;
  readonly projections?: FaceProjectionRegistry;
  readonly skipDefaultProjections?: boolean;
  readonly loadSlashRecipes?: SlashRecipesLoader;
  /** Process plugins for `pluginInventory/list` + `commands/*`. */
  readonly plugins?: readonly FaceProcessPlugin[];
  /**
   * Host live-applies Face `mcp.servers` when MCP is sourced from
   * host-settings.json (env empty).
   */
  readonly syncMcpServers?: (
    servers: readonly FaceMcpServerDraft[],
  ) => Promise<{
    readonly failures: readonly {
      readonly serverName: string;
      readonly message: string;
    }[];
  }>;
  /**
   * Host live-remounts sunflower-free after Settings egress changes
   * (see {@link FaceRuntime.syncSunflowerFree}).
   */
  readonly syncSunflowerFree?: () => Promise<{
    readonly loaded: boolean;
    readonly unloaded: boolean;
  }>;
  /** Product-shell boot entries listed in inventory. */
  readonly webPlugins?: readonly FaceWebPlugin[];
  /**
   * Host may return `deferred` when soft-deferring a busy turn — Face keeps
   * job/band/handoff maps until a later dispose reports `disposed` (or void).
   */
  readonly invalidateAgent?: (
    sessionId: string,
    opts?: { readonly force?: boolean },
  ) => void | Promise<void | "deferred" | "disposed">;
  /**
   * Host Phase1 / teardown hook when a session leaves the live set
   * (archive). Optional — Host may also run consolidate on stop.
   */
  readonly onSessionFinalize?: (sessionId: string) => void | Promise<void>;
  /**
   * Run serial boot store repair (orphan / blank / archive offload) after
   * hydrate. Opt-in — product Host sets true; Face unit tests leave unset so
   * fire-and-forget prune cannot race fixtures created on the next tick.
   */
  readonly bootStoreRepair?: boolean;
  /** Public host runtime snapshot for settings.get (no secrets). */
  readonly hostPublic?: FaceHostPublicSettings;
  /** Cordis panel `runHostHalf` → dsh-compat `host.mjs` apply. */
  readonly cordisHostBridge?: FaceCordisHostBridge;
  /** Initial Host API key from env (vault may override). */
  readonly bootstrapApiKey?: string;
  /** Optional SecretStore overlay (OS keyring / memory). */
  readonly secretStore?: import("@xrkseek/secrets").SecretStore;
  readonly uiSettings?: FaceUiSettings;
  readonly policy?: PolicyEngine;
  /**
   * Host-resolved settings document (e.g. `XRK_POLICY_FILE`).
   * `settings.openDocument` never takes a browser path.
   */
  readonly settingsDocumentPath?: string;
  /** Inject native opener (tests). Default `openNativePath`. */
  readonly openNativePath?: (target: string) => Promise<void>;
  /** Inject native folder chooser (tests). Default `pickNativeDirectory`. */
  readonly pickNativeDirectory?: (signal: AbortSignal) => Promise<string | null>;
  /** Host wires `xrkh plugin remove` for Settings inventory. */
  readonly removeUserPlugin?: (spec: string) => Promise<{
    readonly ok: boolean;
    readonly error?: string;
    readonly stdout?: string;
    readonly stderr?: string;
  }>;
  /** Host wires `xrkh plugin add` for Settings inventory update / install. */
  readonly updateUserPlugin?: (
    spec: string,
    options?: {
      readonly registry?: string;
      /** npm pack proxy for this install only (`xrkh plugin add --proxy`). */
      readonly proxy?: string;
      readonly onChunk?: (chunk: {
        readonly stream: "stdout" | "stderr";
        readonly text: string;
      }) => void;
    },
  ) => Promise<{
    readonly ok: boolean;
    readonly error?: string;
    readonly stdout?: string;
    readonly stderr?: string;
  }>;
  /**
   * Live-reconcile process plugins after inventory soft-disable / remove /
   * update (Host). Pass `reloadIds` to remount already-live ids. Client overlay
   * soft-remounts on install / enable / update / reload and soft-unloads on
   * disable / delete via `clientBootOverlay` + boot-changed (product omits
   * full HMR; hard-refresh only when unload/remount fails).
   */
  readonly syncManagedProcessPlugins?: (options?: {
    readonly reloadIds?: readonly string[];
  }) => Promise<void>;
  /**
   * Live user-overlay client boot graph for Settings soft remount.
   */
  readonly clientBootOverlay?: () => {
    readonly rev: string;
    readonly entries: readonly {
      readonly id: string;
      readonly url: string;
      readonly rev: string;
      readonly inject: readonly string[];
    }[];
  };
  /** Durable image store (default none → image RPCs unavailable). */
  readonly attachments?: AttachmentStore;
  /** Standing tool registry (preset layer) when no live agent is remembered. */
  readonly tools?: ToolRegistry;
  /** Standing / unowned jobs (DSH `ctx.jobs` without an owner). */
  readonly jobs?: FaceJobsSource;
  /**
   * When true, `/permission` refuses sandbox mode changes while **Agent**
   * `terminal_*` PTY sessions are open or spawning (CV DSH terminal-bash
   * sandbox fence). Sidebar user terminals must not be reported here.
   */
  readonly hasPtyActivity?: () => boolean;
  /** Host input modalities; default text-only. */
  readonly inputModalities?: readonly ("text" | "image")[];
  /** Host persists `/auto-review` slash to dsh-compat store (DSH panel HTTP). */
  readonly autoReviewSlashPersist?: (args: string) => void;
  /**
   * Overlay durable tool-pre / classify counters onto Face `autoReview`
   * projection wire (Host → `readAutoReviewStats`). Circuit deferred.
   */
  readonly readAutoReviewLiveStats?: () => AutoReviewLiveStats | undefined;
  /** Optional JSON sidecar for parent→child links (sessions directory). */
  readonly subagentPersistPath?: string;
  /** Optional JSON sidecar for Face goals (sessions directory). */
  readonly goalPersistPath?: string;
  /**
   * Directory for conversation-slice JSON written on session feedback
   * (`{sessionsDir}/feedback-slices`).
   */
  readonly feedbackSlicesDir?: string;
  /**
   * Cold `session.list` projection column (`title` · `sessionListMetadata`).
   * Typical path: `{sessionsDir}/projection-list-cache.json`.
   */
  readonly listProjectionCachePath?: string;
  /** Shared shell job registry (harness/server preset). */
  readonly shell?: ShellService;
}

function admittedWasSteer(
  store: SessionStore,
  sessionId: string,
  admitId: string,
): boolean {
  try {
    for (const event of store.get(sessionId).events) {
      if (event.type === "prompt/admitted" && event.admitId === admitId) {
        return event.delivery === "steer";
      }
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Builds Face runtime and patches `store.append` in-place so REST + Face share
 * one log; mux receives adapted session/event (+ tool view) and projections.
 */
export function createFaceRuntime(options: CreateFaceRuntimeOptions): FaceRuntime {
  const bus = options.bus ?? createFaceBus();
  const chunkMux = createChunkMuxBatcher();
  const seq = options.seq ?? createFaceSeqClock();
  const store = options.store;
  const originalAppend = store.append.bind(store);
  const publishMuxNow = (frame: Parameters<typeof bus.publishMux>[0]): void => {
    bus.publishMux(frame);
  };

  const readEvents = (sessionId: string): readonly SessionEvent[] =>
    readSessionEvents(store, sessionId);

  const projections =
    options.projections ??
    createFaceProjectionRegistry({
      getEvents: readEvents,
    });

  const permissionAuto = createFacePermissionAutoGate();

  if (!options.skipDefaultProjections && !options.projections) {
    installDefaultFaceProjections(projections, {
      ...(options.attachments
        ? {
            imageLimits: options.attachments.imageLimits,
            fileLimits: options.attachments.fileLimits,
          }
        : {}),
      isAutoLive: () => permissionAuto.isLive(),
      ...(options.readAutoReviewLiveStats
        ? { readAutoReviewLiveStats: options.readAutoReviewLiveStats }
        : {}),
    });
  }

  const listProjectionCache: FaceListProjectionCache =
    createFaceListProjectionCache(options.listProjectionCachePath);
  /**
   * Persist list-tier before eviction. Must not swallow checkpoint errors —
   * a failed remember + successful evict drops live cells with no cold column
   * (silent untitled / blank-wrong cold `session.list`). Disk I/O failures are
   * best-effort inside the cache (in-memory row retained).
   */
  const rememberListProjections = (sessionId: string): void => {
    // Only the list-tier keys are cached; asking `checkpoint` for all ~17 units
    // folded the whole log for units that were never materialized.
    const hints = store.listHints?.(sessionId) ?? {
      lastEventTs: null,
      eventCount: 0,
      hasTurnStart: false,
      hasCommandRun: false,
    };
    listProjectionCache.remember(
      sessionId,
      projections.checkpoint(sessionId, {
        keys: [...sessionListProjectionKeys(projections)],
      }),
      listProjectionIdentityFromHints(hints),
    );
  };

  const rpcAdmitMap = new Map<string, string>();
  const admitRpcMap = new Map<string, string>();
  /**
   * admitId → sessionId so orphan wipe (log already gone) can still prune
   * admit↔rpc pairs without scanning a deleted session log.
   */
  const admitSessionByAdmit = new Map<string, string>();
  /** Handoff / notice steers — never enter pendingUserRpc; prune with admit map. */
  const noticeAdmitIds = new Set<string>();
  const forgetAdmitRpcPair = (admitId: string): void => {
    const rpc = admitRpcMap.get(admitId);
    admitRpcMap.delete(admitId);
    admitSessionByAdmit.delete(admitId);
    if (rpc) rpcAdmitMap.delete(rpc);
    // Face wire rpcId and client requestId / echoRpc often differ — purge every
    // reverse key that still points at this admit or the map leaks forever.
    for (const [key, id] of [...rpcAdmitMap]) {
      if (id === admitId) rpcAdmitMap.delete(key);
    }
    noticeAdmitIds.delete(admitId);
  };
  const rememberAdmitRpc = (
    sessionId: string,
    admitId: string,
    echoRpc: string,
    faceRpcId?: string,
  ): void => {
    admitRpcMap.set(admitId, echoRpc);
    rpcAdmitMap.set(echoRpc, admitId);
    if (faceRpcId && faceRpcId !== echoRpc) {
      rpcAdmitMap.set(faceRpcId, admitId);
    }
    admitSessionByAdmit.set(admitId, sessionId);
  };
  /** Last published `session/queue` fingerprint per session (skip identical mux). */
  const lastQueuePublishFp = new Map<string, string>();
  /** >0 while queue rewrite batches withdraw+re-admit (see withQueuePublishSuppressed). */
  let queuePublishSuppressDepth = 0;
  const pendingUserRpc = new Map<string, FacePendingUserEcho[]>();
  const sessionModels = new Map<
    string,
    { provider: string; model: string; reasoningEffort?: string }
  >();
  const sessionRouteFromLog = new Map<
    string,
    { provider: string; model: string; reasoningEffort?: string }
  >();
  const sessionOpeners = new Map<
    string,
    import("./session-opener.js").SessionOpenerRecord
  >();
  const sessionHumanSpoke = new Set<string>();
  const costMeterRoutes = new Map<string, { provider: string; model: string }>();
  const sessionAgentPresets = new Map<string, string>();
  const sessionCwds = new Map<string, string>();
  const sessionHasImage = new Set<string>();
  const sessionImageScanned = new Set<string>();
  const workspaces = new FaceWorkspaceRegistry(options.workspaceRoot);
  const agentTeams = new AgentTeamGraph(
    agentTeamGraphPath(options.subagentPersistPath),
  );
  const agentTeamTasks = new AgentTeamTaskBoard(
    agentTeamTasksPath(options.subagentPersistPath),
  );
  const managedWorktrees = new ManagedWorktreeManager(
    managedWorktreesPath(options.subagentPersistPath),
  );
  // A checkout can vanish while Face is down (`git worktree remove` by hand, a
  // pruned temp dir, `git branch -D`). Reconcile once at startup so a lease
  // never advertises 「合回」 for a merge that cannot run. Best-effort: a broken
  // lease must not block the runtime from coming up.
  try {
    managedWorktrees.reconcile();
  } catch {
    /* git unavailable / timeout — reconcile retries on the next boot */
  }
  const productHome = options.productDir?.trim() || resolveXrkHome();
  {
    const persisted = loadSessionModelSelections(sessionModelsPath(productHome));
    for (const [id, sel] of persisted) sessionModels.set(id, sel);
  }
  {
    // Tool-surface badges must survive LRU eviction + Host restart the same
    // way session models do. Clearing them on eviction made Status show
    // "(default)" / hide subagent Overview while createAgent fell back to the
    // Host CLI preset (often harness) and rebound `subagent` tools — Frugal
    // sessions could spawn children with no header badge and no Overview graph.
    const persisted = loadSessionAgentPresets(
      sessionAgentPresetsPath(productHome),
    );
    for (const [id, badge] of persisted) sessionAgentPresets.set(id, badge);
  }
  const shellHooksConfig = loadShellHooksConfig(
    defaultShellHookPaths(options.workspaceRoot, productHome),
  );
  const shellLifecycle = createShellLifecycleHooks({
    config: shellHooksConfig,
    cwd: () => options.workspaceRoot,
  });
  const permissionRequestGate =
    (shellHooksConfig.PermissionRequest?.length ?? 0) > 0
      ? createPermissionRequestGate({
          commands: shellHooksConfig.PermissionRequest ?? [],
          cwd: () => options.workspaceRoot,
        })
      : undefined;
  const subagents = new FaceSubagentRegistry(options.subagentPersistPath, {
    onAttach: (link) => {
      agentTeams.recordDelegation(link);
      shellLifecycle.fire("SubagentStart", {
        session_id: link.parentSessionId,
        agent_id: link.childSessionId,
        agent_type: link.label || "general-purpose",
        mode: link.mode,
      });
    },
    onStop: (link) => {
      shellLifecycle.fire("SubagentStop", {
        session_id: link.parentSessionId,
        agent_id: link.childSessionId,
        agent_type: link.label || "general-purpose",
        mode: link.mode,
      });
    },
  });
  // A corrupt sidecar (`loadFailed`) must not wipe durable delegation edges the
  // team graph persisted — keep them until the registry recovers.
  if (!subagents.loadFailed) agentTeams.rebuildDelegations(subagents.entries());
  // Drop graph ghosts for sessions already gone from the store (older Hosts
  // left islands after wipe because removeNode kept delegates edges).
  agentTeams.pruneMissingSessions(new Set(store.list()));
  const externalAgents = new ExternalAgentSessionRegistry(
    externalAgentHandlesPath(options.subagentPersistPath),
  );
  const messageFeedback = new FaceMessageFeedbackStore();
  const goals = new FaceGoalStore(options.goalPersistPath);
  const canvases = new FaceCanvasStore(productHome);
  const sessionThreads = new FaceSessionThreadStore(productHome);
  const forkLineage = new FaceForkLineageStore(
    options.subagentPersistPath
      ? path.join(path.dirname(options.subagentPersistPath), "fork-lineage.json")
      : undefined,
  );
  const agentRoster = new FaceAgentRosterStore(productHome);
  const sessionIdentities = new FaceSessionIdentityStore(
    sessionIdentitiesPath(productHome),
  );
  const peerCollabWaiters = new FacePeerCollabWaiters();
  const presence = new FacePresenceStore();
  const wireIds = new FaceWireIdMaps();
  const toolArgMaps = new FaceToolArgMaps();
  const inboxWire = new FaceInboxWireMaps(admitRpcMap);
  /**
   * Pending write-tool args keyed by `${sessionId}:${stepId}` so a successful
   * `tool/result` can hot-sync agent-home AGENTS.md / pack playbook.md.
   * Declared before eviction so the LRU callback can clear without TDZ.
   */
  const pendingIdentityWrites = new Map<
    string,
    { readonly name: string; readonly args: unknown }
  >();
  /** Filled after `invalidateAgent` is defined — drop cached AgentHandle on LRU. */
  const onResidentEvict: {
    fn?: (sessionId: string) => void | Promise<void>;
  } = {};
  if (
    typeof (store as PersistentSessionStore).bindSessionEviction === "function"
  ) {
    (store as PersistentSessionStore).bindSessionEviction((sessionId) => {
      try {
        rememberListProjections(sessionId);
      } catch {
        // Fail closed: keep live projection cells rather than evict with no
        // cold column (silent untitled / blank-wrong after restart).
        return;
      }
      projections.evictSession(sessionId);
      // Drop every session-scoped accumulator for the evicted session.
      // Missing any of these leaks per-session buckets into the long-running
      // host process and grows its heap without bound.
      toolArgMaps.clear(sessionId);
      wireIds.clear(sessionId);
      inboxWire.clear(sessionId);
      // Keep toolDisclosure across resident remount — expand names are tiny and
      // dropping them shrinks tools[] while series-baseline / request-header
      // caches stay (KV + model schema mismatch). Cleared on delete / log cut.
      // Once grants are memory-only; permanent rows rehydrate from the log on
      // next history/open (same pattern as wireIds.primeFromLog).
      pathAllowlist.forget(sessionId);
      clearStatusSnapshotCache(sessionId);
      costMeterRoutes.delete(sessionId);
      lastQueuePublishFp.delete(sessionId);
      // Cold eviction only — a still-running drain keeps its occupancy slot
      // until onSessionDrainStatus(false) or wipeDurableSession.
      if (!options.drain.isActive(sessionId)) {
        forgetModelSessionLive(sessionId);
      }
      // Keep sessionAgentPresets — pinned badge is tiny and disk-backed; dropping
      // it here desyncs Overview / header from the tools createAgent binds.
      sessionCwds.delete(sessionId);
      sessionHasImage.delete(sessionId);
      sessionImageScanned.delete(sessionId);
      sessionOpeners.delete(sessionId);
      sessionHumanSpoke.delete(sessionId);
      presence.forget(sessionId);
      turnUiIdle.delete(sessionId);
      for (const key of [...pendingIdentityWrites.keys()]) {
        if (key.startsWith(`${sessionId}:`)) pendingIdentityWrites.delete(key);
      }
      void onResidentEvict.fn?.(sessionId);
    });
  }
  const rememberedTools = new Map<string, ToolRegistry>();
  const rememberedJobs = new Map<string, NonNullable<AgentHandle["jobs"]>>();
  const jobUnsubs = new Map<string, () => void>();
  /** Job ids already notified (or already settled at bind). */
  const reportedJobIds = new Map<string, Set<string>>();
  /** Optimistic Stop: Status turnActive false while drain join still held. */
  const turnUiIdle = new Set<string>();
  /** Claude Code mods AbovePrompt watch aborts, by session. */
  const bandAborts = new Map<string, AbortController>();
  const rememberedBands = new Map<
    string,
    NonNullable<AgentHandle["pluginBand"]>
  >();
  const lastBand = new Map<
    string,
    { readonly generation: number; readonly tree: readonly unknown[] | null }
  >();

  const hasJobsRegistry = (): boolean =>
    options.jobs !== undefined || rememberedJobs.size > 0;

  const listJobViews = (sessionId: string): JobView[] => {
    const owned = rememberedJobs.get(sessionId)?.list() ?? [];
    const unowned = options.jobs?.list() ?? [];
    return jobViews([...unowned, ...owned]);
  };

  const jobViewsFor = (sessionId: string): JobView[] | undefined => {
    if (!hasJobsRegistry()) return undefined;
    return listJobViews(sessionId);
  };

  const publishJobs = (
    sessionId: string,
    opts?: { baseline?: boolean },
  ): void => {
    if (!hasJobsRegistry()) return;
    const views = listJobViews(sessionId);
    if (opts?.baseline && views.length === 0) return;
    bus.publishMux({ type: "session/jobs", sessionId, jobs: views });
  };

  const bindAgentJobs = (
    sessionId: string,
    agent: AgentHandle,
  ): void => {
    jobUnsubs.get(sessionId)?.();
    jobUnsubs.delete(sessionId);
    if (!agent.jobs) {
      rememberedJobs.delete(sessionId);
      reportedJobIds.delete(sessionId);
      return;
    }
    rememberedJobs.set(sessionId, agent.jobs);
    const reported = new Set<string>();
    for (const job of agent.jobs.list()) {
      if (isSettledJobStatus(job.status)) reported.add(job.id);
    }
    reportedJobIds.set(sessionId, reported);
    jobUnsubs.set(
      sessionId,
      agent.jobs.onJobsChanged(() => {
        publishJobs(sessionId);
        deliverOwnedJobCompletions(sessionId, agent);
      }),
    );
  };

  const publishBand = (
    sessionId: string,
    snap: {
      readonly generation: number;
      readonly tree: readonly unknown[] | null;
    },
  ): void => {
    lastBand.set(sessionId, snap);
    bus.publishMux({
      type: "session/band",
      sessionId,
      generation: snap.generation,
      tree: snap.tree,
    });
  };

  const bindAgentBand = (sessionId: string, agent: AgentHandle): void => {
    bandAborts.get(sessionId)?.abort();
    bandAborts.delete(sessionId);
    rememberedBands.delete(sessionId);
    if (!agent.pluginBand) {
      lastBand.delete(sessionId);
      return;
    }
    rememberedBands.set(sessionId, agent.pluginBand);
    const ac = new AbortController();
    bandAborts.set(sessionId, ac);
    const source = agent.pluginBand;
    void (async () => {
      try {
        for await (const snap of source.watch(ac.signal)) {
          if (ac.signal.aborted) break;
          publishBand(sessionId, snap);
        }
      } catch {
        // Aborted or agent disposed mid-watch.
      }
    })();
  };

  const bandSnapshotFor = (
    sessionId: string,
  ):
    | {
        readonly generation: number;
        readonly tree: readonly unknown[] | null;
      }
    | undefined => lastBand.get(sessionId);

  const pressBand = async (
    sessionId: string,
    generation: number,
    actionId: string,
  ): Promise<
    | {
        readonly generation: number;
        readonly tree: readonly unknown[] | null;
      }
    | undefined
  > => {
    const source =
      rememberedBands.get(sessionId) ??
      (await resolveAgent(sessionId).catch(() => undefined))?.pluginBand;
    if (source === undefined) return undefined;
    const snap = await source.press(generation, actionId);
    publishBand(sessionId, snap);
    return snap;
  };

  /**
   * DSH tool-jobs `onJobDone`: always steer + wake (busy or idle).
   * Wake budget was dropped — an idle parent after spawn must still run a
   * follow-up turn for the completion notice (same contract as subagent handoff).
   *
   * Steer matches Codex inject-into-running-turn: background jobs exist so the
   * agent can read results without waiting in the user FIFO queue.
   */
  const deliverOwnedJobCompletions = (
    sessionId: string,
    agent: AgentHandle,
  ): void => {
    if (!agent.jobs) return;
    const reported = reportedJobIds.get(sessionId) ?? new Set<string>();
    for (const job of agent.jobs.list()) {
      if (
        !isSettledJobStatus(job.status) ||
        reported.has(job.id) ||
        job.reported === true
      ) {
        continue;
      }
      reported.add(job.id);
      const receipt = agent.admit(
        formatJobCompletionNotice(job, job.outputLimitBytes),
        {
          delivery: "steer",
          source: {
            kind: "plugin",
            plugin: "job-completion",
            form: "notice",
            jobId: job.id,
            summary: jobCompletionNoticeSummary(job),
          },
        },
      );
      noticeAdmitIds.add(receipt.admitId);
      // Steer into a live turn; wake only when idle (else a redundant next 轮次
      // opens with the same notice as opener after turn/end).
      if (!options.drain.isActive(sessionId)) {
        options.drain.wake(sessionId);
      }
    }
    reportedJobIds.set(sessionId, reported);
  };

  /** Child session ids already notified for the current idle stretch. */
  const reportedSubagentIdle = new Set<string>();
  /**
   * Children whose next idle must NOT steer the parent (interrupt / cancel).
   * Cleared when the child drain goes running again so a later natural
   * completion can still notify.
   */
  const suppressSubagentCompletion = new Set<string>();
  /**
   * Bumped when a child drain goes running. In-flight idle notifies that
   * captured an older epoch are dropped (avoids duplicate steer after a
   * quick re-wake), and failed delivers may retry only on the same epoch.
   */
  const subagentIdleEpoch = new Map<string, number>();
  /** Failed deliver attempts in the current epoch (cap 1 auto-retry). */
  const subagentIdleFailCount = new Map<string, number>();
  /** One stop steer per idle stretch. A second cancel must not admit again. */
  const stopNoticeSent = new Set<string>();

  /**
   * Mirror job completions: when a continuable child drain goes idle, admit a
   * steer notice on the parent.
   *
   * Steer (not queue) matches Codex `inject_fragment_without_turn`: parent
   * must see child results at the next tool-step / turn boundary while still
   * running — subagent spawn is for fast information, not user-style FIFO.
   *
   * Waking an idle parent is required, not optional: an idle parent usually
   * means it spawned background children and ended its turn, so a queued-only
   * notice would strand the result until the human happened to type. Codex's
   * `trigger_turn=false` rides a separate mailbox consumer we do not have.
   */
  const deliverOwnedSubagentCompletion = (childSessionId: string): void => {
    const link = subagents.getByChild(childSessionId);
    // Continuable and one-shot both hand off via steer — tool results no longer
    // carry the answer body (single channel).
    if (!link || (link.mode !== "continuable" && link.mode !== "one-shot")) return;
    if (suppressSubagentCompletion.has(childSessionId)) return;
    if (reportedSubagentIdle.has(childSessionId)) return;
    // Host restart clears memory sets; durable parent log still has the notice.
    if (
      hasDurableHandoffForCurrentStretch(
        readEvents(link.parentSessionId),
        childSessionId,
        readEvents(childSessionId),
      )
    ) {
      reportedSubagentIdle.add(childSessionId);
      stopNoticeSent.add(childSessionId);
      return;
    }
    reportedSubagentIdle.add(childSessionId);
    subagents.notifyStop(link);
    const epoch = subagentIdleEpoch.get(childSessionId) ?? 0;
    const parentId = link.parentSessionId;
    void resolveAgent(parentId)
      .then((parent) => {
        // Child re-entered drain (or this stretch was cleared) — drop stale.
        if ((subagentIdleEpoch.get(childSessionId) ?? 0) !== epoch) return;
        if (suppressSubagentCompletion.has(childSessionId)) return;
        if (!reportedSubagentIdle.has(childSessionId)) return;
        const events = readEvents(childSessionId);
        // Re-check after async gap (another deliver may have landed).
        if (
          hasDurableHandoffForCurrentStretch(
            readEvents(parentId),
            childSessionId,
            events,
          )
        ) {
          return;
        }
        // A seeded child's log starts with the parent's transcript: answer
        // extraction must slice at the fork boundary or the parent's own last
        // reply is reported as the child's. Mirrors the foreground path.
        const owned = subagentOwnedEvents(link, events);
        const preview = lastAssistantBodyText(owned);
        const answer = preview
          ? boundChildAnswer(link.parentSessionId, childSessionId, preview)
          : "";
        // Which route the child actually ran on — a parent that only sees
        // "(QUOTA)" cannot name the model it has to move the child off.
        const childRoute = resolveSessionModelSelection(runtime, childSessionId);
        // Body lives only on this steer (tools must not duplicate answers).
        const receipt = parent.admit(
          formatSubagentCompletionNotice(link, owned, answer, childRoute),
          { delivery: "steer", source: subagentNoticeSource(link) },
        );
        noticeAdmitIds.add(receipt.admitId);
        subagentIdleFailCount.delete(childSessionId);
        // Idle parent (spawned and ended) must wake. A still-running parent
        // (one-shot wait / mid-turn) already has the steer for this turn —
        // waking would open a second 轮次 with the same handoff as opener.
        if (!options.drain.isActive(parentId)) {
          options.drain.wake(parentId);
        }
        const schema = agentTeamTasks.outputSchemaForChild(childSessionId);
        let schemaValid: boolean | undefined;
        let schemaErrors: readonly string[] | undefined;
        if (schema) {
          const checked = preview
            ? validateOutputAgainstSchema(preview, schema)
            : {
                valid: false as const,
                errors: ["child produced no assistant text"],
              };
          schemaValid = checked.valid;
          schemaErrors = checked.errors;
        }
        agentTeamTasks.completeByChild(childSessionId, {
          ok: true,
          ...(preview ? { preview } : {}),
          ...(schemaValid !== undefined ? { schemaValid } : {}),
          ...(schemaErrors && schemaErrors.length > 0
            ? { schemaErrors }
            : {}),
        });
      })
      .catch(() => {
        if ((subagentIdleEpoch.get(childSessionId) ?? 0) !== epoch) return;
        if (suppressSubagentCompletion.has(childSessionId)) return;
        reportedSubagentIdle.delete(childSessionId);
        const fails = subagentIdleFailCount.get(childSessionId) ?? 0;
        if (fails >= 1) return;
        subagentIdleFailCount.set(childSessionId, fails + 1);
        queueMicrotask(() => {
          if ((subagentIdleEpoch.get(childSessionId) ?? 0) !== epoch) return;
          if (suppressSubagentCompletion.has(childSessionId)) return;
          if (reportedSubagentIdle.has(childSessionId)) return;
          deliverOwnedSubagentCompletion(childSessionId);
        });
      });
  };

  const suppressOwnedSubagentCompletion = (childSessionId: string): void => {
    suppressSubagentCompletion.add(childSessionId);
    // Invalidate any in-flight idle deliver that already captured an epoch.
    subagentIdleEpoch.set(
      childSessionId,
      (subagentIdleEpoch.get(childSessionId) ?? 0) + 1,
    );
    reportedSubagentIdle.add(childSessionId);
    subagentIdleFailCount.delete(childSessionId);
    parentAsk.cancelForChild(childSessionId, "child stopped");
  };

  const notifyOwnedSubagentStopped = (
    childSessionId: string,
    reason: SubagentStopReason,
  ): void => {
    suppressOwnedSubagentCompletion(childSessionId);
    const link = subagents.getByChild(childSessionId);
    // Continuable + one-shot both use the courier handoff (v0.8 single
    // channel). Skipping one-shot here + suppress above stranded interrupt
    // with neither a stop notice nor a later completion notice.
    if (!link || (link.mode !== "continuable" && link.mode !== "one-shot")) {
      return;
    }
    if (stopNoticeSent.has(childSessionId)) return;
    const parentId = link.parentSessionId;
    if (
      hasDurableHandoffForCurrentStretch(
        readEvents(parentId),
        childSessionId,
        readEvents(childSessionId),
      )
    ) {
      stopNoticeSent.add(childSessionId);
      reportedSubagentIdle.add(childSessionId);
      return;
    }
    stopNoticeSent.add(childSessionId);
    void resolveAgent(parentId)
      .then((parent) => {
        if (!suppressSubagentCompletion.has(childSessionId)) return;
        const events = readEvents(childSessionId);
        if (
          hasDurableHandoffForCurrentStretch(
            readEvents(parentId),
            childSessionId,
            events,
          )
        ) {
          return;
        }
        const owned = subagentOwnedEvents(link, events);
        const preview = lastAssistantBodyText(owned);
        const answer = preview
          ? boundChildAnswer(parentId, childSessionId, preview)
          : "";
        const childRoute = resolveSessionModelSelection(runtime, childSessionId);
        const receipt = parent.admit(
          formatSubagentStopNotice(link, reason, owned, answer, childRoute),
          { delivery: "steer", source: subagentNoticeSource(link) },
        );
        noticeAdmitIds.add(receipt.admitId);
        // Idle parent must wake; a live parent already has the steer in-turn.
        if (!options.drain.isActive(parentId)) {
          options.drain.wake(parentId);
        }
      })
      .catch(() => undefined);
  };

  /**
   * Human follow-ups awaiting parent-inbox mirror, keyed by their `admitId`
   * (insertion order matters: the fallback below takes the oldest one).
   *
   * Admit-keyed alone lost notices in the field: a phone / gateway retry admits
   * the same text twice and promotes the id we never armed, so the pending row
   * stranded. Child-keyed alone dropped a second message the human sent while
   * the first was still queued. Keep the precise key and fall back to the
   * child's oldest pending row when a promoted id was never armed.
   */
  const pendingParentUserPromptMirrors = new Map<
    string,
    { readonly childSessionId: string; readonly preview: string }
  >();

  const deliverParentUserPromptMirror = (
    childSessionId: string,
    preview: string,
  ): void => {
    const link = subagents.getByChild(childSessionId);
    if (!link || link.mode !== "continuable") return;
    const parentId = link.parentSessionId;
    // Prefer live roster nick in the notice label (spawn-time label is formal).
    const memberId =
      typeof link.memberId === "string" ? link.memberId.trim() : "";
    let noticeLink = link;
    if (memberId) {
      const home = agentRoster.findHome(memberId);
      const member = home
        ? agentRoster.get(home.rosterWorkspaceId, memberId)
        : undefined;
      const nick = member?.nickname?.trim();
      const formal = member?.name?.trim() || link.label;
      if (nick) {
        noticeLink = { ...link, label: `${formal}（${nick}）` };
      }
    }
    void resolveAgent(parentId)
      .then((parent) => {
        // Boss spoke to the child — mirror as parent-inbox forward (not bare
        // kind:user, not via:subagent completion handoff). Never wake an idle
        // parent here: that was the 「经理也回你好」 bug. Completion / stop
        // still wake. Active parents consume the steer in-turn.
        const receipt = parent.admit(
          formatSubagentUserPromptNotice(noticeLink, preview),
          {
            delivery: "steer",
            source: parentInboxHandoffSource(noticeLink),
          },
        );
        noticeAdmitIds.add(receipt.admitId);
      })
      .catch(() => undefined);
  };

  const armOwnedSubagentUserPromptMirror = (
    childSessionId: string,
    preview: string,
    admitId: string | null,
  ): void => {
    const body = preview.trim();
    if (!body) return;
    const link = subagents.getByChild(childSessionId);
    if (!link || link.mode !== "continuable") return;
    // External workers: no local promote — deliver now.
    if (admitId === null) {
      deliverParentUserPromptMirror(childSessionId, body);
      return;
    }
    pendingParentUserPromptMirrors.set(admitId, {
      childSessionId,
      preview: body,
    });
  };

  const dropOwnedSubagentUserPromptMirror = (admitId: string): void => {
    // A withdrawn retry must not cancel the sibling admit that will run: only
    // the exact admit is dropped here.
    pendingParentUserPromptMirrors.delete(admitId);
  };

  const flushOwnedSubagentUserPromptMirror = (
    admitId: string,
    childSessionId: string,
  ): void => {
    let key: string | undefined = pendingParentUserPromptMirrors.has(admitId)
      ? admitId
      : undefined;
    if (key === undefined) {
      // Promoted id was never armed (double-admitted retry). Mirror this
      // child's oldest pending human follow-up instead of losing it.
      for (const [candidate, pending] of pendingParentUserPromptMirrors) {
        if (pending.childSessionId === childSessionId) {
          key = candidate;
          break;
        }
      }
    }
    if (key === undefined) return;
    const pending = pendingParentUserPromptMirrors.get(key);
    if (pending === undefined) return;
    pendingParentUserPromptMirrors.delete(key);
    deliverParentUserPromptMirror(pending.childSessionId, pending.preview);
  };

  const getTool = (sessionId: string, name: string) => {
    const fromAgent = rememberedTools.get(sessionId)?.get(name);
    if (fromAgent) return fromAgent;
    const fromStanding = options.tools?.get(name);
    if (fromStanding) return fromStanding;
    for (const plugin of options.plugins ?? []) {
      const hit = plugin.tools?.find((t) => t.name === name);
      if (hit) return hit;
    }
    return undefined;
  };

  const questions = new FaceQuestionBroker({
    onRequested(item) {
      bus.publishMux(questionRequestedFrame(item), item.rpcId);
    },
    onResolved(sessionId, questionRpcId, outcome) {
      bus.publishMux(questionResolvedFrame(sessionId, questionRpcId, outcome));
    },
    onLateAnswer(sessionId, questionRpcId, qs, answer) {
      // Second settlement: tool already returned pending; steer the late reply.
      // Stamp questionRpcId so concurrent late asks do not coalesce into one
      // chip (steerSpeechFamilyKey partitions on questionRpcId).
      const text = formatLateQuestionSteer(qs, answer);
      void options
        .resolveAgent(sessionId)
        .then((agent) => {
          agent.admit(text, {
            delivery: "steer",
            source: {
              kind: "plugin",
              plugin: "ask-user",
              form: "notice",
              questionRpcId,
            },
          });
          options.drain.wake(sessionId);
        })
        .catch(() => undefined);
    },
  });

  /** Child ask → parent AI (not human card). Wired after resolveAgent exists. */
  const parentAskBox: { current?: FaceParentAskBroker } = {};
  const parentAsk = new FaceParentAskBroker({
    onRequested(pending) {
      void options
        .resolveAgent(pending.parentSessionId)
        .then((agent) => {
          agent.admit(formatParentAskNotice(pending), {
            delivery: "steer",
            source: {
              kind: "plugin",
              plugin: "parent-ask",
              form: "notice",
              childSessionId: pending.childSessionId,
            },
          });
          options.drain.wake(pending.parentSessionId);
        })
        .catch(() => undefined);
    },
  });
  parentAskBox.current = parentAsk;

  /**
   * Registries whose Face tools are already bound. `ask_user`
   * rebinds through `replace()` (new object identity), so a second bind
   * inside one turn would make `materializeTools.settle` answer
   * "Stale tool call" for a call the snapshot already captured. One bind per
   * registry; the rest of the binders are keep-first anyway.
   */
  const sessionToolsBound = new WeakSet<ToolRegistry>();

  /**
   * Everything a per-session agent needs from Face: the session tool set and
   * the job-completion subscription.
   *
   * Host drives turns without going through {@link resolveAgent} —
   * `createDrain` (slash `agent.steer`, cron admits, subagent + job notices,
   * `thread_message` waking another session), cron runs, HTTP `/api/chat`. Both
   * used to bind only inside `resolveAgent`, so an agent rebuilt on those paths
   * reached the model with a catalog 16 tools short of the system prompt
   * ("Unknown tool: presence_set") and never received job notices. Host calls
   * this on every resolve, so a late Face runtime still self-heals.
   */
  const bindSessionAgent = (sessionId: string, agent: AgentHandle): void => {
    if (agent.tools && !sessionToolsBound.has(agent.tools)) {
      const runtime = runtimeBox.current;
      // Host may resolve an agent before the runtime box is filled; leave the
      // registry unbound so the next call still lands.
      if (runtime) {
        // Eviction drops pathAllowlist / cold wire maps; Host drain and cron
        // may bind without a prior session.history — restore from the log now.
        if (store.has(sessionId)) {
          pathAllowlist.hydrate(store, sessionId);
          // Restore tool_search expands after Host restart (header.tools).
          toolDisclosure.hydrate(store, sessionId);
          if (!wireIds.isPrimed(sessionId)) {
            wireIds.primeFromLog(sessionId, readEvents(sessionId));
          }
        }
        sessionToolsBound.add(agent.tools);
        rememberedTools.set(sessionId, agent.tools);
        // Tool surfaces:
        // - IM: channel + roster + orchestrate + thread (pin/mail peers) + search
        //   (Host binds im_send + subagent→coding). No canvas / ask_user.
        // - 奇创: orchestrate + thread + roster + presence + settings; no nested subagents.
        // - coding: full local tools + orchestrate (create/prompt peers) + thread.
        // 主线 = discovery pin only; thread_message works without it.
        const wsId = runtime.workspaces.workspaceIdOf(sessionId);
        if (wsId === IM_WORKSPACE_ID) {
          bindSessionQueryTools(agent.tools, {
            runtime,
            parentSessionId: sessionId,
          });
          bindAgentRosterTools(agent.tools, {
            runtime,
            sessionId,
          });
          bindImWorkspaceTools(agent.tools, { runtime, sessionId });
          bindSessionThreadTools(agent.tools, {
            runtime,
            sessionId,
          });
          // IM may spawn coding children — settle their ask without a boss card.
          bindAnswerAskTool(agent.tools, {
            parentSessionId: sessionId,
            broker: parentAsk,
          });
        } else if (wsId === XIANGYANG_WORKSPACE_ID) {
          bindSessionQueryTools(agent.tools, {
            runtime,
            parentSessionId: sessionId,
          });
          bindAgentRosterTools(agent.tools, {
            runtime,
            sessionId,
          });
          bindXiangyangWorkspaceTools(agent.tools, { runtime, sessionId });
          bindSessionThreadTools(agent.tools, {
            runtime,
            sessionId,
          });
          bindAskUserTool(agent.tools, (qs, signal, opts) =>
            questions
              .ask(sessionId, qs, signal, opts)
              .then(formatQuestionAnswer),
          );
          bindAnswerAskTool(agent.tools, {
            parentSessionId: sessionId,
            broker: parentAsk,
          });
          bindSettingsTools(agent.tools, runtime);
          bindPresenceTools(agent.tools, {
            runtime,
            sessionId,
          });
        } else {
          // Coding 经理席 stays tool-light: settings / workspace mint·delete live on 向阳.
          // (奇创 branch above still binds settings_*.)
          const childLink = runtime.subagents.getByChild(sessionId);
          const delegatedChild = childLink && childLink.mode !== "fork";
          const badge = effectiveSessionAgentPreset(runtime, sessionId);
          const codingProfile = resolveAgentPresetProfile(badge);
          // Outsource desks (and wear children) are a foreign-platform locale:
          // no company office / 主线·支线 / roster — only DeployManifest + Host generics.
          const outsourceLocale = isOutsourceToolLocale(runtime, sessionId);
          const officeOn =
            !outsourceLocale && codingProfile.tools.office === true;
          // Peer (thread_* / workspace_*) only on shallow|harness (+ IM/奇创 branches above).
          const peerCollab = !outsourceLocale && isPeerCollabBadge(badge);
          const opener = readSessionOpener(runtime, sessionId);
          const askOpener =
            !delegatedChild
            && opener
            && !runtime.sessionHumanSpoke.has(sessionId);
          if (delegatedChild && childLink) {
            bindAskParentTool(agent.tools, {
              childSessionId: sessionId,
              parentSessionId: childLink.parentSessionId,
              childLabel: childLink.label,
              broker: parentAsk,
            });
          } else if (askOpener && opener) {
            bindAskParentTool(agent.tools, {
              childSessionId: sessionId,
              parentSessionId: opener.sourceSessionId,
              childLabel:
                runtime.sessionIdentities.get(sessionId)?.memberId?.trim()
                || "opened-seat",
              broker: parentAsk,
            });
          } else {
            bindAskUserTool(agent.tools, (qs, signal, opts) =>
              questions
                .ask(sessionId, qs, signal, opts)
                .then(formatQuestionAnswer),
            );
            bindAnswerAskTool(agent.tools, {
              parentSessionId: sessionId,
              broker: parentAsk,
            });
          }
          if (officeOn) {
            bindSessionQueryTools(agent.tools, {
              runtime,
              parentSessionId: sessionId,
            });
            bindGoalTools(agent.tools, {
              runtime,
              sessionId,
            });
            // canvas_* is parent-only (DELEGATED_INHERIT_DENY) — never bind then strip.
            if (!delegatedChild) {
              bindCanvasTools(agent.tools, {
                runtime,
                sessionId,
              });
            }
          }
          if (!delegatedChild && peerCollab) {
            bindSessionThreadTools(agent.tools, {
              runtime,
              sessionId,
            });
            bindWorkspaceOrchestrateTools(agent.tools, {
              runtime,
              sessionId,
              mode: "coding",
            });
          } else if (delegatedChild && peerCollab) {
            // Own 主线 + sibling mail only — no workspace_* (parent opens peers).
            bindSessionThreadTools(agent.tools, {
              runtime,
              sessionId,
              ownLane: true,
            });
          }
          // Roster surface (self-consistent):
          // - 向阳/IM/coding 经理 (office): full team_* (mint / install / remove)
          // - custom agent-home / identity / member_id child: listOnly + team_self
          // - catalog mem_seed_* seat: listOnly only (no team_self — template, not evolvable)
          // - delegated child without member_id: listOnly when office is on
          {
            const officeSelfId = resolveOfficeSelfMemberId(runtime, sessionId);
            // Catalog seeds must not see team_self at all (not register-then-deny).
            const reviseSelfId =
              officeSelfId && !isCatalogSeedMemberId(officeSelfId)
                ? officeSelfId
                : undefined;
            if (delegatedChild && childLink) {
              if (officeSelfId || officeOn) {
                bindAgentRosterTools(agent.tools, {
                  runtime,
                  sessionId,
                  listOnly: true,
                  ...(reviseSelfId ? { selfMemberId: reviseSelfId } : {}),
                });
              }
            } else if (officeSelfId) {
              bindAgentRosterTools(agent.tools, {
                runtime,
                sessionId,
                listOnly: true,
                ...(reviseSelfId ? { selfMemberId: reviseSelfId } : {}),
              });
            } else if (officeOn) {
              bindAgentRosterTools(agent.tools, {
                runtime,
                sessionId,
              });
            }
          }
          if (officeOn) {
            bindPresenceTools(agent.tools, {
              runtime,
              sessionId,
            });
          }
        }
        const childLink = runtime.subagents.getByChild(sessionId);
        const isDelegatedChild = Boolean(
          childLink && childLink.mode !== "fork",
        );
        {
          const skillBadge = effectiveSessionAgentPreset(runtime, sessionId);
          // propose_skill is company parent-only — skip delegated + outsource locale.
          if (
            !isDelegatedChild &&
            !isOutsourceToolLocale(runtime, sessionId) &&
            resolveAgentPresetProfile(skillBadge).tools.skill
          ) {
            bindProposeSkillTool(agent.tools, {
              resolveWorkspaceRoot: () => resolveSessionCwd(runtime, sessionId),
              sessionId,
              ask: (qs, signal) => questions.ask(sessionId, qs, signal),
            });
          }
        }
        if (isDelegatedChild && childLink && agent.tools) {
          applyDelegatedInheritMask(agent.tools);
          // Role + member tools policy (child surface may be tighter than parent).
          applyRosterToolPolicy(agent.tools, childLink.role, childLink.tools);
        } else if (agent.tools) {
          const identity = runtime.sessionIdentities.get(sessionId);
          if (identity) {
            const home = runtime.agentRoster.findHome(identity.memberId);
            const member = home
              ? runtime.agentRoster.get(home.rosterWorkspaceId, identity.memberId)
              : undefined;
            if (member) {
              applyRosterToolPolicy(
                agent.tools,
                member.role,
                member.tools,
              );
            }
          }
        }
        // Outsource DeployManifest.tools + desk_self:
        // - session membership on a channel desk, or
        // - worn channel via subagent link.channelWorkspaceId (cwd stays parent).
        // Path / MCP still follow membership (caller site for wear).
        if (agent.tools) {
          const wornChannelId = resolveWornChannelWorkspaceId(
            runtime,
            sessionId,
          );
          const wsKind = wsId ? runtime.workspaces.get(wsId)?.kind : undefined;
          const deployWsId =
            wornChannelId ||
            (wsId &&
            wsId !== IM_WORKSPACE_ID &&
            isChannelWorkspaceId(wsId, wsKind)
              ? wsId
              : undefined);
          if (deployWsId && deployWsId !== IM_WORKSPACE_ID) {
            const deploy = readChannelDeploy(
              resolveHarnessHome(runtime),
              deployWsId,
            );
            if (deploy?.tools) {
              applyRosterToolPolicy(agent.tools, undefined, deploy.tools);
            }
            bindChannelDeskTools(agent.tools, {
              runtime,
              sessionId,
              deskWorkspaceId: deployWsId,
            });
          }
        }
        // Voice (TTS/ASR): boss-created seats only — creator sticky, not later 委派方.
        if (agent.tools) {
          applyBossVoiceToolMask(runtime, sessionId, agent.tools);
        }
        // Standing plan owns 主线/支线 chrome (title + in_progress); wrap before defer.
        if (agent.tools) {
          bindTodoLaneTools(agent.tools, { runtime, sessionId });
        }
        // After Face binds session_*/team-admin/workspace_*: same thin standing
        // wire as the harness preset (tool_search expands on demand).
        if (agent.tools) {
          applyStandingDeferredExposure(agent.tools);
        }
        // Outsource locale (channel desk / worn child): company-localized tools
        // never reach the model — the Host preset registers settings_* and
        // propose_skill before Face binds, and this desk is another company's AI.
        if (agent.tools && isOutsourceToolLocale(runtime, sessionId)) {
          stripCompanyLocaleTools(agent.tools);
        }
      }
    }
    bindAgentJobs(sessionId, agent);
    bindAgentBand(sessionId, agent);
  };

  const resolveAgent = async (sessionId: string) => {
    const agent = await options.resolveAgent(sessionId);
    bindSessionAgent(sessionId, agent);
    return agent;
  };

  const dropAgentFaceMaps = (sessionId: string): void => {
    // Agent-handle-tied only. Session-log state (pendingUserRpc, meter route)
    // survives soft remount / model switch / MCP overlay change — clearing
    // pendingUserRpc here orphaned client echoes until the next Host boot
    // rebuild (double bubble / stuck「发送中」). Wipe uses forgetSessionLocalState.
    rememberedTools.delete(sessionId);
    jobUnsubs.get(sessionId)?.();
    jobUnsubs.delete(sessionId);
    rememberedJobs.delete(sessionId);
    reportedJobIds.delete(sessionId);
    reportedSubagentIdle.delete(sessionId);
    stopNoticeSent.delete(sessionId);
    subagentIdleEpoch.delete(sessionId);
    subagentIdleFailCount.delete(sessionId);
    suppressSubagentCompletion.delete(sessionId);
    lastQueuePublishFp.delete(sessionId);
    // Do NOT forgetModelSessionLive here: soft remount /model /cwd while
    // drain-active must keep the occupancy slot until idle or wipe.
    bandAborts.get(sessionId)?.abort();
    bandAborts.delete(sessionId);
    rememberedBands.delete(sessionId);
    lastBand.delete(sessionId);
  };

  const invalidateAgent = options.invalidateAgent
    ? async (
      sessionId: string,
      opts?: { readonly force?: boolean },
    ) => {
        // Soft-defer keeps the AgentHandle alive — drop Face maps only when
        // Host actually disposed (or when the hook does not report outcome).
        const outcome = await options.invalidateAgent!(sessionId, opts);
        if (outcome === "deferred") return;
        dropAgentFaceMaps(sessionId);
      }
    : undefined;
  if (invalidateAgent) {
    onResidentEvict.fn = (sessionId) => invalidateAgent(sessionId);
  }

  if (options.jobs) {
    options.jobs.onJobsChanged(() => {
      for (const sessionId of store.list()) {
        publishJobs(sessionId);
      }
    });
  }

  // Owned shell jobs → durable job/registered + job/settled (G5).
  if (options.shell) {
    wireJobSessionJournal(options.shell, store);
  }

  const titleBox: { controller: FaceTitleController | undefined } = {
    controller: undefined,
  };

  const runtimeBox: { current: FaceRuntime | undefined } = {
    current: undefined,
  };

  /** While true, skip title fallback (event replay / fork must not invent log rows). */
  let replayingLog = false;

  configureCostMeterHome(options.productDir);

  const appendPatched = (
    id: string,
    event: Parameters<typeof originalAppend>[1],
  ) => {
    let next: SessionEvent = event;

    if (next.type === "prompt/promoted") {
      // Prefer live map; fall back to durable admitted.rpcId / legacy so a
      // wiped RAM map (or promote before map write) still stamps user/message.
      // Capture under a const so nested callbacks keep the promoted narrow
      // (outer `next` is `let SessionEvent` and loses the discriminant).
      const promoted = next;
      const admitted = readEvents(id).find(
        (ev) =>
          ev.type === "prompt/admitted" && ev.admitId === promoted.admitId,
      );
      let rpc = admitRpcMap.get(promoted.admitId);
      if (rpc === undefined) {
        rpc = echoRpcForAdmit({
          admitId: promoted.admitId,
          ...(admitted?.type === "prompt/admitted"
            && typeof admitted.rpcId === "string"
            ? { rpcId: admitted.rpcId }
            : {}),
        });
        rememberAdmitRpc(id, promoted.admitId, rpc);
      }
      // Client submission echoes are human-UI only. Seat / handoff / plugin
      // promotes must not enqueue: the stamp gate below is human-only, so a
      // leftover rpc sits until the next boss send and poisons that row
      // (wrong rpcId → durable bubble + stuck local echo = double 「?」).
      const admitSource =
        admitted?.type === "prompt/admitted" ? admitted.source : undefined;
      if (isHumanUserMessageSource(admitSource)) {
        const steer =
          admitted?.type === "prompt/admitted"
            ? admitted.delivery === "steer"
            : admittedWasSteer(store, id, promoted.admitId);
        const echo: FacePendingUserEcho = { rpc, steer };
        const queue = pendingUserRpc.get(id);
        if (queue === undefined) pendingUserRpc.set(id, [echo]);
        else queue.push(echo);
      }
    }

    if (
      next.type === "user/message"
      && next.rpcId === undefined
      && isHumanUserMessageSource(next.source)
    ) {
      // Stamp only the human prompt. Durable injects (skill-catalog / agent-
      // instructions) land before it via beforeUserMessage; consuming the
      // pending rpcId on those rows left the client echo unmatched forever
      // (double bubble + stuck waiting chrome). Consecutive steers drain onto
      // this row so a coalesced user/message retires every local echo; queue
      // items stay one-to-one with later turns.
      const queue = pendingUserRpc.get(id);
      if (queue !== undefined && queue.length > 0) {
        let take = 1;
        if (queue[0]?.steer === true) {
          while (take < queue.length && queue[take]?.steer === true) take += 1;
        }
        const batch = queue.splice(0, take);
        if (queue.length === 0) pendingUserRpc.delete(id);
        const primary = batch[0]?.rpc;
        const rest = batch.slice(1).map((item) => item.rpc);
        // Echo identity is now durable on user/message — drop RAM maps so
        // long-lived Hosts do not retain every historical admit↔rpc pair.
        for (const item of batch) {
          const admitId = rpcAdmitMap.get(item.rpc);
          if (admitId) forgetAdmitRpcPair(admitId);
          else rpcAdmitMap.delete(item.rpc);
        }
        if (primary) {
          next = {
            ...next,
            rpcId: primary,
            ...(rest.length > 0 ? { rpcIds: rest } : {}),
          };
        }
      }
    }

    // DSH: every UserMessage has a stable MessageId. Face conversation keys
    // rows by wire data.id (= messageId); bare turnId collides when durable
    // injects share a turn with the human prompt.
    if (
      next.type === "user/message" &&
      !replayingLog &&
      next.messageId === undefined
    ) {
      next = { ...next, messageId: newUserMessageId() };
    }

    if (
      !replayingLog &&
      next.type === "tool/call" &&
      (next.call.name === "write_file" ||
        next.call.name === "apply_edit" ||
        next.call.name === "apply_patch" ||
        next.call.name === "bash" ||
        next.call.name === "shell" ||
        next.call.name === "exec_command")
    ) {
      pendingIdentityWrites.set(`${id}:${next.stepId}`, {
        name: next.call.name,
        args: next.call.arguments,
      });
    }

    const frozen = originalAppend(id, next);
    // Hot sync: agent-homes/<id>/AGENTS.md write → roster + pack playbook.
    if (!replayingLog && frozen.type === "tool/result") {
      const key = `${id}:${frozen.stepId}`;
      const pending = pendingIdentityWrites.get(key);
      pendingIdentityWrites.delete(key);
      if (
        pending &&
        frozen.result.isError !== true &&
        runtimeBox.current
      ) {
        const resolveCwd = (sessionId: string) =>
          resolveSessionCwd(runtimeBox.current!, sessionId);
        if (
          pending.name === "bash" ||
          pending.name === "shell" ||
          pending.name === "exec_command"
        ) {
          syncIdentityPlaybooksFromShellTool(
            runtimeBox.current,
            id,
            pending.name,
            pending.args,
            resolveCwd,
          );
        } else {
          syncIdentityPlaybooksFromWriteTool(
            runtimeBox.current,
            id,
            pending.name,
            pending.args,
            resolveCwd,
          );
        }
      }
    }
    if (
      (frozen.type === "user/message" || frozen.type === "prompt/admitted")
      && frozen.content !== undefined
      && contentHasImage(frozen.content)
    ) {
      sessionHasImage.add(id);
      sessionImageScanned.add(id);
    }
    const eventSeq = seq.next(id);
    toolArgMaps.remember(id, frozen);
    // Cold map (process start or session eviction) would number this turnId
    // from 1. The shell keys 「第 N 轮」 by that wire turn, while turnOutline
    // and sessionStats already folded the durable log — prime before adapt.
    if (!wireIds.isPrimed(id)) {
      wireIds.primeFromLog(id, readEvents(id));
    }
    // Keep the live route map ahead of mux so assistant/message source matches
    // this attempt's request/header (cost-meter samples stay gated below).
    if (frozen.type === "request/header") {
      const route = routeFromRequestHeader(frozen);
      if (route) {
        costMeterRoutes.set(id, route);
        const effort = frozen.header?.config?.reasoningEffort?.trim();
        sessionRouteFromLog.set(id, {
          provider: route.provider,
          model: route.model,
          ...(effort ? { reasoningEffort: effort } : {}),
        });
      }
    }
    const modelRoute =
      costMeterRoutes.get(id) ?? sessionModels.get(id);
    chunkMux.publish(
      toMuxSessionEvent(id, frozen, eventSeq, {
        sessionId: id,
        ids: wireIds,
        inbox: inboxWire.forSession(id),
        toolArgs: toolArgMaps.forSession(id),
        getTool: (name) => getTool(id, name),
        ...(modelRoute ? { modelRoute } : {}),
      }),
      publishMuxNow,
    );
    projections.drive(id, frozen, eventSeq);
    if (!replayingLog) {
      if (frozen.type === "assistant/message" && frozen.usage) {
        const route =
          costMeterRoutes.get(id) ??
          sessionModels.get(id) ?? FACE_USAGE_ROUTE_PLACEHOLDER;
        const sample = usageSampleFromMessage(
          id,
          frozen,
          route.provider,
          route.model,
        );
        if (sample) applyCostMeterUsageSample(sample);
      }
    }
    if (
      frozen.type === "user/message" &&
      !replayingLog &&
      isHumanUserMessageSource(frozen.source)
    ) {
      // Tool-delegated children skip automatic fallback (sidebar noise).
      // UI forks stay in forkLineage, not subagents — still get titles.
      const childLink = subagents.getByChild(id);
      const delegatedChild = childLink && childLink.mode !== "fork";
      if (!delegatedChild) {
        // Reader prose first; pure-media openers fall back to the attachment
        // filename so the sidebar never shows a sha256 handle caption.
        const prose = humanTitleSourceText(frozen.content);
        const source =
          prose.trim() !== ""
            ? prose
            : softAttachmentTitleSource(frozen.content);
        titleBox.controller?.maybeFallbackFromUserMessage(
          id,
          eventSeq,
          source,
        );
      }
    }
    if (frozen.type === "prompt/promoted") {
      if (noticeAdmitIds.has(frozen.admitId)) {
        noticeAdmitIds.delete(frozen.admitId);
        // Handoff / notice steers never enter pendingUserRpc — prune here.
        forgetAdmitRpcPair(frozen.admitId);
      }
      // Human child follow-up → parent mirror only once this admit enters a step.
      flushOwnedSubagentUserPromptMirror(frozen.admitId, id);
    }
    if (frozen.type === "prompt/withdrawn") {
      dropOwnedSubagentUserPromptMirror(frozen.admitId);
      forgetAdmitRpcPair(frozen.admitId);
    }
    if (
      frozen.type === "prompt/admitted" ||
      frozen.type === "prompt/promoted" ||
      frozen.type === "prompt/withdrawn"
    ) {
      runtimeBox.current?.publishQueue(id);
    }
    if (
      (frozen.type === "turn/end" || frozen.type === "session/title")
      && !replayingLog
    ) {
      if (frozen.type === "turn/end") {
        const reasonKind =
          frozen.reason &&
          typeof frozen.reason === "object" &&
          typeof (frozen.reason as { kind?: unknown }).kind === "string"
            ? (frozen.reason as { kind: string }).kind
            : undefined;
        runtimeBox.current?.goals.onTurnEnd(id, reasonKind);
      }
      // DSH durability point: list-tier title/blank must survive a crash
      // before the next open/history page. Title backfill / rename also
      // checkpoint here so cold list does not keep showing untitled.
      try {
        rememberListProjections(id);
      } catch {
        // Same posture as LRU eviction: never fail the append; cold list
        // falls back to listHints until a later remember succeeds.
      }
    }
    return frozen;
  };

  store.append = appendPatched;

  const titles = new FaceTitleController({
    append: (sessionId, event) => appendPatched(sessionId, event),
    getEvents: readEvents,
    projections,
    // Soft titles never touch archive offload (read-only). Rename stays hard.
    canSoftMutate: (sessionId) => store.isOffloaded?.(sessionId) !== true,
  });
  titleBox.controller = titles;

  projections.onChanged((sessionId, key, value, changeSeq) => {
    bus.publishMux({
      type: "session/projection",
      sessionId,
      key,
      value,
      seq: changeSeq,
    });
  });

  const loadSlashRecipes =
    options.loadSlashRecipes ?? defaultRecipesLoader(options.workspaceRoot);

  const pathAllowlist = new SessionPathAllowlist();
  const toolDisclosure = new SessionToolDisclosure();
  const approvals = new FaceApprovalBroker(store, {
    onRequested(item) {
      bus.publishMux(approvalRequestedFrame(item), item.rpcId);
    },
    onResolved(sessionId, approvalId, outcome) {
      bus.publishMux(approvalResolvedFrame(sessionId, approvalId, outcome));
    },
    onPathOverreach(sessionId, absPath, mode) {
      if (mode === "whitelist") {
        pathAllowlist.addPermanent(sessionId, absPath, {
          persist: true,
          store,
        });
      } else {
        pathAllowlist.addOnce(sessionId, absPath);
      }
    },
  });
  if (permissionRequestGate) {
    approvals.setPermissionRequestGate(permissionRequestGate);
  }

  const waitYield = createWaitYieldHub();
  // Mirror attach/dispose onto a dedicated host frame so the shell dock follows
  // the hub (not tool-name heuristics) without racing Stop's running:false.
  waitYield.subscribe((sessionId, active) => {
    bus.publishHost({
      type: "host/session-wait-yield",
      sessionId,
      active: active
        ? {
            kind: active.kind,
            count: active.count,
            ...(active.label !== undefined ? { label: active.label } : {}),
          }
        : null,
    });
  });

  const runtime: FaceRuntime = {
    store,
    ...(options.attachments !== undefined
      ? { attachments: options.attachments }
      : {}),
    ...(options.inputModalities !== undefined
      ? { inputModalities: options.inputModalities }
      : {}),
    waitYield,
    ensureSession(id) {
      if (id) {
        if (store.has(id)) return id;
        return newSession(store, id).id;
      }
      return newSession(store).id;
    },
    resolveAgent,
    bindSessionAgent,
    drain: options.drain,
    registry: options.registry ?? createProviderRegistry(),
    workspaceRoot: options.workspaceRoot,
    ...(options.remoteExecution ? { remoteExecution: true as const } : {}),
    ...(options.localHostRoot !== undefined
      ? { localHostRoot: options.localHostRoot }
      : {}),
    ...(options.directoryBackend !== undefined
      ? { directoryBackend: options.directoryBackend }
      : {}),
    ...(options.productDir !== undefined
      ? { productDir: options.productDir }
      : {}),
    version: options.version ?? "0.0.0",
    uiSettings: options.uiSettings
      ? { ...options.uiSettings }
      : defaultUiSettings(),
    credentials: new FaceCredentialVault(),
    ...(options.secretStore !== undefined
      ? { secretStore: options.secretStore }
      : {}),
    settingsNamespaces: new FaceSettingsNamespaces(),
    ...(options.hostPublic !== undefined
      ? { hostPublic: options.hostPublic }
      : {}),
    ...(options.cordisHostBridge !== undefined
      ? { cordisHostBridge: options.cordisHostBridge }
      : {}),
    ...(options.bootstrapApiKey !== undefined
      ? { bootstrapApiKey: options.bootstrapApiKey }
      : {}),
    ...(options.policy !== undefined ? { policy: options.policy } : {}),
    ...(options.settingsDocumentPath !== undefined
      ? { settingsDocumentPath: options.settingsDocumentPath }
      : {}),
    ...(options.openNativePath !== undefined
      ? { openNativePath: options.openNativePath }
      : {}),
    ...(options.pickNativeDirectory !== undefined
      ? { pickNativeDirectory: options.pickNativeDirectory }
      : {}),
    ...(options.removeUserPlugin !== undefined
      ? { removeUserPlugin: options.removeUserPlugin }
      : {}),
    ...(options.updateUserPlugin !== undefined
      ? { updateUserPlugin: options.updateUserPlugin }
      : {}),
    ...(options.syncManagedProcessPlugins !== undefined
      ? { syncManagedProcessPlugins: options.syncManagedProcessPlugins }
      : {}),
    ...(options.clientBootOverlay !== undefined
      ? { clientBootOverlay: options.clientBootOverlay }
      : {}),
    bus,
    seq,
    projections,
    listProjectionCache,
    titles,
    approvals,
    pathAllowlist,
    toolDisclosure,
    questions,
    parentAsk,
    permissionAuto,
    rpcAdmitMap,
    admitRpcMap,
    pendingUserRpc,
    sessionModels,
    costMeterRoutes,
    sessionRouteFromLog,
    sessionOpeners,
    sessionHumanSpoke,
    sessionAgentPresets,
    sessionCwds,
    sessionHasImage,
    sessionImageScanned,
    workspaces,
    subagents,
    forkLineage,
    externalAgents,
    agentTeams,
    agentTeamTasks,
    managedWorktrees,
    messageFeedback,
    ...(options.feedbackSlicesDir !== undefined
      ? { feedbackSlicesDir: options.feedbackSlicesDir }
      : {}),
    goals,
    canvases,
    sessionThreads,
    agentRoster,
    sessionIdentities,
    peerCollabWaiters,
    presence,
    wireIds,
    inboxWire,
    loadSlashRecipes,
    ...(options.plugins !== undefined ? { plugins: options.plugins } : {}),
    ...(options.syncMcpServers !== undefined
      ? { syncMcpServers: options.syncMcpServers }
      : {}),
    ...(options.syncSunflowerFree !== undefined
      ? { syncSunflowerFree: options.syncSunflowerFree }
      : {}),
    mcpSyncOverlay: { connectFailures: [], parked: [], connecting: [] },
    ...(options.autoReviewSlashPersist !== undefined
      ? { autoReviewSlashPersist: options.autoReviewSlashPersist }
      : {}),
    getTool,
    ...(options.tools !== undefined ? { tools: options.tools } : {}),
    ...(options.webPlugins !== undefined
      ? { webPlugins: options.webPlugins }
      : {}),
    publishQueue(sessionId) {
      if (queuePublishSuppressDepth > 0) return;
      const pending = listPendingAdmits(readEvents(sessionId), sessionId);
      const items = toQueueItems(pending, admitRpcMap);
      // Fingerprint content itself (not just length) so same-length edits still
      // republish — length-only skipped live queue text updates.
      const fp = items
        .map((item) => {
          const rpc =
            typeof item.message.source === "object" &&
            item.message.source &&
            "rpcId" in item.message.source
              ? String(
                  (item.message.source as { rpcId?: string }).rpcId ?? "",
                )
              : "";
          const textBits = item.message.content
            .map((block) =>
              block.type === "text"
                ? `${block.text.length}:${block.text}`
                : `${block.type}:${block.attachment.attachmentId}`,
            )
            .join(",");
          return `${item.id}:${item.placement}:${rpc}:${textBits}`;
        })
        .join("|");
      if (lastQueuePublishFp.get(sessionId) === fp) return;
      lastQueuePublishFp.set(sessionId, fp);
      bus.publishMux({
        type: "session/queue",
        sessionId,
        items,
      });
    },
    withQueuePublishSuppressed(fn) {
      queuePublishSuppressDepth += 1;
      try {
        return fn();
      } finally {
        queuePublishSuppressDepth -= 1;
      }
    },
    publishApprovals(sessionId) {
      for (const item of approvals.listPending(sessionId)) {
        bus.publishMux(approvalRequestedFrame(item), item.rpcId);
      }
    },
    jobViewsFor,
    publishJobs,
    bandSnapshotFor,
    pressBand,
    markTurnUiIdle(sessionId) {
      turnUiIdle.add(sessionId);
    },
    isTurnUiIdle(sessionId) {
      return turnUiIdle.has(sessionId);
    },
    watchSession(sessionId) {
      publishJobs(sessionId, { baseline: true });
      const band = bandSnapshotFor(sessionId);
      if (band !== undefined) publishBand(sessionId, band);
    },
    dropHeldChunkMux(sessionId) {
      chunkMux.drop(sessionId);
    },
    forgetSessionLocalState(sessionId) {
      // Wipe path: always drop agent Face maps even when soft-invalidate
      // deferred the AgentHandle dispose (cancel should have idled first).
      dropAgentFaceMaps(sessionId);
      // Session-scoped (not agent-tied) — soft remount must not clear these.
      pendingUserRpc.delete(sessionId);
      costMeterRoutes.delete(sessionId);
      toolArgMaps.clear(sessionId);
      turnUiIdle.delete(sessionId);
      clearStatusSnapshotCache(sessionId);
      presence.forget(sessionId);
      sessionHumanSpoke.delete(sessionId);
      // Child wiped before promote — drop armed parent mirrors so a later
      // promote on a recycled path cannot ghost-notify the boss.
      for (const [admitId, pending] of pendingParentUserPromptMirrors) {
        if (pending.childSessionId === sessionId) {
          pendingParentUserPromptMirrors.delete(admitId);
        }
      }
    },
    forgetSessionAdmitMaps(sessionId) {
      if (store.has(sessionId)) {
        const events = readEvents(sessionId);
        for (const row of listPendingAdmits(events, sessionId)) {
          forgetAdmitRpcPair(row.admitId);
        }
        for (const row of listDanglingPromotedAdmits(events, sessionId)) {
          forgetAdmitRpcPair(row.admitId);
        }
        return;
      }
      // Orphan wipe: log already gone — prune by side index.
      for (const [admitId, sid] of [...admitSessionByAdmit]) {
        if (sid === sessionId) forgetAdmitRpcPair(admitId);
      }
    },
    rememberAdmitRpc,
    forkSession(sourceId, boundaryIndex, childId) {
      // Seed via store.seed (or originalAppend fallback): skip per-event mux /
      // title invent while copying a large prefix. Jump the mux watermark once,
      // then lazy-fold projections from the resident log (buildCell), not N drives.
      replayingLog = true;
      store.append = originalAppend;
      try {
        const child = forkSession(store, sourceId, boundaryIndex, childId);
        const n = sessionEventCount(store, child.id);
        if (n > 0) seq.ensureAtLeast(child.id, n);
        void projections.snapshot(child.id);
        return child;
      } finally {
        store.append = appendPatched;
        replayingLog = false;
      }
    },
    onSessionDrainStatus(sessionId, running) {
      noteModelSessionLive(runtime, sessionId, running);
      if (running) {
        turnUiIdle.delete(sessionId);
        subagentIdleEpoch.set(
          sessionId,
          (subagentIdleEpoch.get(sessionId) ?? 0) + 1,
        );
        reportedSubagentIdle.delete(sessionId);
        subagentIdleFailCount.delete(sessionId);
        // A fresh running stretch may complete naturally again.
        suppressSubagentCompletion.delete(sessionId);
        stopNoticeSent.delete(sessionId);
        peerCollabWaiters.markRunning(sessionId);
        return;
      }
      turnUiIdle.delete(sessionId);
      deliverOwnedSubagentCompletion(sessionId);
      deliverPeerCollabIdleHandoffs(runtime, sessionId);
    },
    suppressOwnedSubagentCompletion,
    notifyOwnedSubagentStopped,
    armOwnedSubagentUserPromptMirror,
    flushOwnedSubagentUserPromptMirror,
    dropOwnedSubagentUserPromptMirror,
    ...(options.defaultAgentPreset
      ? { defaultAgentPreset: options.defaultAgentPreset }
      : {}),
    ...(invalidateAgent ? { invalidateAgent } : {}),
    onSessionFinalize: async (sessionId) => {
      shellLifecycle.fire("SessionEnd", { session_id: sessionId });
      await options.onSessionFinalize?.(sessionId);
    },
    ...(options.hasPtyActivity
      ? { hasPtyActivity: options.hasPtyActivity }
      : {}),
    ...(options.shell ? { shell: options.shell } : {}),
  };
  runtimeBox.current = runtime;
  goals.bind(runtime);

  // Inbox SoT = session log. Prefer peek (no full-log hydrate) so offloaded
  // archive rows stay cold — loading them used to leave residents that later
  // list/title paths tried to mutate.
  for (const sessionId of listSessionsNeedingInboxRecover(store)) {
    let events;
    try {
      events =
        store.readInboxRecoverEvents?.(sessionId)
        ?? readSessionEvents(store, sessionId);
    } catch {
      continue;
    }
    const pending = listPendingAdmits(events, sessionId);
    const dangling = listDanglingPromotedAdmits(events, sessionId);
    rebuildAdmitRpcMaps(pending, {
      admitRpcMap,
      rpcAdmitMap,
      admitSessionByAdmit,
      sessionId,
    });
    rebuildAdmitRpcMaps(dangling, {
      admitRpcMap,
      rpcAdmitMap,
      admitSessionByAdmit,
      sessionId,
    });
    if (dangling.length > 0) {
      const echoes: FacePendingUserEcho[] = dangling
        .filter((row) => isHumanUserMessageSource(row.source))
        .map((row) => ({
          rpc: echoRpcForAdmit(row),
          steer: row.delivery === "steer",
        }));
      if (echoes.length > 0) pendingUserRpc.set(sessionId, echoes);
    }
    runtime.publishQueue(sessionId);
    const goal = goals.get(sessionId);
    if (goal && goal.phase === "active" && goal.activation === "disarmed") {
      continue;
    }
    if (pending.length === 0 && dangling.length === 0) continue;
    // Offloaded archive is read-only until ensureSessionHotWritable — do not wake.
    if (store.isOffloaded?.(sessionId) === true) continue;
    options.drain.wake(sessionId);
  }

  hydrateFaceSettingsDocument(runtime);
  void hydrateCredentialsFromSecretStore(runtime);
  hydrateFaceHostSettings(runtime);
  hydrateWorkspaceRegistry(runtime, workspaces);

  // Must run *after* hydrate — archived/membership are empty before import.
  const aliveSessionIds = new Set(store.list());
  if (workspaces.forgetAbsent(aliveSessionIds) > 0) {
    void persistWorkspaceDoc(runtime, workspaces);
  }
  // Second pass: hydrate may have restored / dropped rows after the early prune.
  agentTeams.pruneMissingSessions(aliveSessionIds);
  // Product default: 向阳空间 under ~/.xrk (always present; never folder basename).
  // IM (`ws_im`) is created only when a gateway connects / admits — not here.
  // Store repair (orphans → blanks → archive offload) + legacy patches chain
  // below — Host sets `bootStoreRepair`; unit tests leave it off.
  {
    const xyPath = xiangyangWorkspacePath(productHome);
    const ensured = workspaces.ensureReserved(
      XIANGYANG_WORKSPACE_ID,
      xyPath,
      XIANGYANG_WORKSPACE_TITLE,
    );
    // Keep CLI / Desktop `--workspace` as an extra coding workspace when it
    // is not the reserved 向阳空间 path. Packaged desktop used to pass
    // `resources/host` as cwd — never auto-create that install directory.
    // Linux guest (mobile proot) starts with cwd=/root and no --workspace;
    // that home must not become a second coding workspace on first boot.
    const launchRoot = path.resolve(options.workspaceRoot);
    const xyResolved = path.resolve(xyPath);
    const skipLaunchWorkspace =
      isPackagedHostInstallDir(launchRoot) || isLinuxGuestHomeLaunchRoot(launchRoot);
    if (launchRoot !== xyResolved && !skipLaunchWorkspace) {
      workspaces.create(launchRoot);
    }
    if (ensured.created || ensured.workspace.title !== XIANGYANG_WORKSPACE_TITLE) {
      void persistWorkspaceDoc(runtime, workspaces).catch(() => {
        /* fail closed: in-memory default still usable */
      });
    } else if (launchRoot !== xyResolved && !skipLaunchWorkspace) {
      void persistWorkspaceDoc(runtime, workspaces).catch(() => {
        /* best-effort */
      });
    }
    void seedXiangyangSkills(xyPath).catch(() => {
      /* skills seed is best-effort */
    });
    // Product defaults: coding「default」+ 施工员家 + 外包三桌（轻聊/调研/轻编码）.
    // After 向阳 so agent-home mint can list catalog against ws_default.
    void ensureProductWorkspaceSeeds(runtime).catch(() => {
      /* best-effort — Host still usable without fixtures */
    });
    // Legacy on-disk repairs (Xiangyang membership, hot title backfill, …).
    // After store offload repair when enabled so title patch skips archive rows.
    const legacy = () =>
      runLegacyPatchesOnBoot(runtime, { launchRoot }).catch(() => undefined);
    if (options.bootStoreRepair) {
      void repairSessionStoreOnBoot(runtime)
        .then(() => legacy())
        .catch(() => undefined);
    } else {
      void legacy();
    }
  }
  return runtime;
}

/** Packaged desktop host cwd: `{install}/resources/host`. Not a user workspace. */
function isPackagedHostInstallDir(absPath: string): boolean {
  const abs = path.resolve(absPath);
  return (
    path.basename(abs) === "host" &&
    path.basename(path.dirname(abs)) === "resources"
  );
}

/**
 * Mobile proot guest home. `xrkh serve` defaults `--workspace` to cwd (`/root`);
 * first install must keep only 向阳空间 — same class of skip as packaged host.
 * Compare via path.resolve so Windows unit tests hitting `/root` still match.
 */
function isLinuxGuestHomeLaunchRoot(absPath: string): boolean {
  const abs = path.resolve(absPath);
  return abs === path.resolve("/root") || abs === path.resolve("/root/workspace");
}
