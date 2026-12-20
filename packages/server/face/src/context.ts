import type { AttachmentStore } from "@xrkseek/attachment";
import type { AgentHandle } from "@xrkseek/core-agent";
import type {
  SessionDrainCancelOptions,
  SessionRecord,
  SessionStore,
} from "@xrkseek/core-session";
import type { ToolDefinition, ToolRegistry } from "@xrkseek/core-tools";
import type { JobView } from "./adapt/job-view.js";
import type { ProviderRegistry } from "@xrkseek/llm-registry";
import type { PolicyEngine } from "@xrkseek/policy";
import type { ShellService } from "@xrkseek/exec-shell";
import type { FaceBus } from "./bus.js";
import type { FaceSeqClock } from "./seq.js";
import type {
  FaceProjectionRegistry,
  FaceTitleController,
} from "./projections/index.js";
import type { FaceListProjectionCache } from "./projections/list-checkpoint-cache.js";
import type {
  FaceProcessPlugin,
  FaceWebPlugin,
} from "./plugin-inventory.js";
import type { SlashRecipesLoader } from "./slash.js";
import type {
  FaceCredentialVault,
  FaceCordisHostBridge,
  FaceHostPublicSettings,
  FaceMcpServerDraft,
  FaceSettingsNamespaces,
  FaceUiSettings,
} from "./settings-credentials.js";
import type { FaceApprovalBroker } from "./approvals.js";
import type { FaceQuestionBroker } from "./questions.js";
import type { FaceParentAskBroker } from "./parent-ask.js";
import type { FacePermissionAutoGate } from "./permission-auto.js";
import type { SessionPathAllowlist } from "./path-allowlist.js";
import type { SessionToolDisclosure } from "./tool-disclosure.js";
import type { FaceWorkspaceRegistry } from "./workspace-registry.js";
import type { FaceSubagentRegistry } from "./subagent-registry.js";
import type { ExternalAgentSessionRegistry } from "./external-agent-runtime.js";
import type { AgentTeamGraph } from "./agent-team-graph.js";
import type { AgentTeamTaskBoard } from "./agent-team-tasks.js";
import type { ManagedWorktreeManager } from "./managed-worktree.js";
import type { FaceMessageFeedbackStore } from "./message-feedback.js";
import type { FaceGoalStore } from "./goal-store.js";
import type { FaceCanvasStore } from "./canvas-store.js";
import type { FacePresenceStore } from "./presence-store.js";
import type { FaceWireIdMaps } from "./adapt/wire-ids.js";
import type { FaceInboxWireMaps } from "./adapt/inbox-wire.js";
import type {
  DirectoryListingView,
} from "./host-directory.js";
import type { FaceRpcResult } from "./types.js";

/**
 * When Host runs with SSH remote cwd, Web browse RPCs use this backend
 * instead of the local filesystem (paths are remote POSIX coordinates).
 */
export interface FaceDirectoryBackend {
  list(payload: unknown): Promise<FaceRpcResult<DirectoryListingView>>;
  create(payload: unknown): Promise<FaceRpcResult<{ path: string }>>;
}

export interface FaceDrain {
  wake(sessionId: string): void;
  cancel(sessionId: string, options?: SessionDrainCancelOptions): Promise<void>;
  isActive(sessionId: string): boolean;
  /** Wait until the session drain settles (Host hub.run). */
  run?(sessionId: string): Promise<void>;
}

/** Client echo waiting to stamp the next human `user/message`. */
export interface FacePendingUserEcho {
  readonly rpc: string;
  /** True when the matching admit used `delivery: "steer"`. */
  readonly steer: boolean;
}

export interface FaceRuntime {
  /** Durable image blobs; omit → image prompt / session.attachment unavailable. */
  readonly attachments?: AttachmentStore;
  /**
   * Declared input modalities for Host precheck (DSH-aligned).
   * Default `["text"]` — images rejected before save unless `"image"` is listed.
   */
  readonly inputModalities?: readonly ("text" | "image")[];
  readonly store: SessionStore;
  ensureSession(id?: string): string;
  resolveAgent(sessionId: string): Promise<AgentHandle>;
  /**
   * Bind the per-session Face wiring onto an agent: session tool set
   * (`presence_set` / `canvas_*` / `thread_*` / goal / `team_*` /
   * `propose_skill` …) plus the job-completion subscription.
   *
   * Host drives turns without {@link resolveAgent} (`createDrain` for slash
   * `agent.steer`, cron admits, subagent + job notices, cross-session
   * `thread_message`; cron runs; HTTP `/api/chat`), so binding cannot live in
   * `resolveAgent` alone: an agent rebuilt on those paths used to reach the
   * model with a catalog short of the system prompt ("Unknown tool:
   * presence_set") and to miss job notices. Tool binding is idempotent per
   * registry — rebinding would re-`replace()` ask_user and make settle answer
   * "Stale tool call". Safe to call on every resolve.
   */
  bindSessionAgent(sessionId: string, agent: AgentHandle): void;
  readonly drain: FaceDrain;
  readonly registry: ProviderRegistry;
  readonly workspaceRoot: string;
  /**
   * True when tool cwd / fs / bash ride SSH (`XRK_SSH_*`).
   * Native openPath · OS folder picker · sidebar PTY stay host-local and are gated off.
   */
  readonly remoteExecution?: boolean;
  /**
   * Local Host cwd before SSH workspace swap (settings / product home anchor).
   * Absent when not remote.
   */
  readonly localHostRoot?: string;
  /** SSH-backed `host.listDirectory` / `host.createDirectory` (remote POSIX). */
  readonly directoryBackend?: FaceDirectoryBackend;
  /**
   * Harness home override for tests (`resolveHarnessHome` / `XRK_HOME`).
   * Host leaves unset. Not `{workspace}/.xrk` (that is
   * `resolveWorkspaceOverlayDir`).
   */
  readonly productDir?: string;
  readonly version: string;
  readonly defaultAgentPreset?: string;
  readonly bus: FaceBus;
  readonly seq: FaceSeqClock;
  readonly projections: FaceProjectionRegistry;
  /**
   * Cold list column for `title` / `sessionListMetadata` (Codex-style).
   * Written on list-key changes and before SQLite LRU eviction.
   */
  readonly listProjectionCache: FaceListProjectionCache;
  /**
   * Host fairness budget for `session.list` assembly (ms of work before yield).
   * Default 16 when omitted.
   */
  readonly listWorkSliceMs?: number;
  readonly titles: FaceTitleController;
  /** rpcId (unary) → admitId */
  readonly rpcAdmitMap: Map<string, string>;
  /** admitId → rpcId (reverse for queue / stamp) */
  readonly admitRpcMap: Map<string, string>;
  /**
   * FIFO of client echo ids awaiting the next human `user/message` stamp.
   * Consecutive steers drain onto one coalesced row (`rpcId` + `rpcIds`);
   * queue items stay one-to-one with later human rows.
   */
  readonly pendingUserRpc: Map<string, FacePendingUserEcho[]>;
  readonly sessionModels: Map<
    string,
    { provider: string; model: string; reasoningEffort?: string }
  >;
  /**
   * Last billed usage route for Status / cost meter (per-session). Cleared on
   * wipe / invalidate so a reused id cannot inherit another session's route.
   */
  readonly costMeterRoutes: Map<string, { provider: string; model: string }>;
  /**
   * Last `request/header` route folded from the session log (per-session).
   * Fills on first resolve miss; refreshed when a new header is appended.
   * Avoids re-scanning long logs on every `session.models` / occupancy call.
   */
  readonly sessionRouteFromLog: Map<
    string,
    { provider: string; model: string; reasoningEffort?: string }
  >;
  /**
   * sessionId → roster member that opened / dispatched the session
   * (Overview 委派方 when not the human 老板 alone).
   */
  readonly sessionOpeners: Map<
    string,
    import("./session-opener.js").SessionOpenerRecord
  >;
  /** Sessions where the UI composer (human_face) has admitted at least once. */
  readonly sessionHumanSpoke: Set<string>;
  /** sessionId → agentPreset id */
  readonly sessionAgentPresets: Map<string, string>;
  /** sessionId → project cwd (DSH session.list / blank reuse). */
  readonly sessionCwds: Map<string, string>;
  /**
   * Sessions known to contain image-bearing user/admit content.
   * Maintained on append; first miss may scan once then mark {@link sessionImageScanned}.
   */
  readonly sessionHasImage: Set<string>;
  /** Sessions whose image presence has been resolved (hit or miss). */
  readonly sessionImageScanned: Set<string>;
  /** In-memory workspace registry for the product shell. */
  readonly workspaces: FaceWorkspaceRegistry;
  /** Direct subagent children (tool spawn / create-with-parent). */
  readonly subagents: FaceSubagentRegistry;
  /** UI exploratory fork lineage (`origin: fork`); not the delegation graph. */
  readonly forkLineage: import("./fork-lineage.js").FaceForkLineageStore;
  /**
   * Live ACP / app-server subprocesses keyed by Face child session id.
   * Same list / send / interrupt / wait surface as in-process continuable.
   */
  readonly externalAgents: ExternalAgentSessionRegistry;
  /** Delegation + peer team graph (persisted next to the subagent sidecar). */
  readonly agentTeams: AgentTeamGraph;
  /** Thin task board (delivery · result · pause/takeover) beside the graph. */
  readonly agentTeamTasks: AgentTeamTaskBoard;
  /** Managed git worktree leases (allocate / reclaim / Teams bind). */
  readonly managedWorktrees: ManagedWorktreeManager;
  /** Per-session assistant-message ratings (process-local CAS). */
  readonly messageFeedback: FaceMessageFeedbackStore;
  /**
   * Directory for conversation-slice JSON on session feedback
   * (`feedback/record` · `sessionFeedback/record`).
   */
  readonly feedbackSlicesDir?: string;
  /** Per-session Goal sidecar (projection key `goal`). */
  readonly goals: FaceGoalStore;
  /** Workspace-scoped Canvas documents (`{XRK_HOME}/canvases/<workspaceId>/`). */
  readonly canvases: FaceCanvasStore;
  /** Workspace 主线 catalog + per-session 支线. */
  readonly sessionThreads: import("./session-thread-store.js").FaceSessionThreadStore;
  /** Workspace Agent Team 干员 roster. */
  readonly agentRoster: import("./agent-roster-store.js").FaceAgentRosterStore;
  /**
   * Top-level identity sessions (sidebar 干员 pane): main Agent = roster
   * member, not a subagent child.
   */
  readonly sessionIdentities: import("./session-identity-store.js").FaceSessionIdentityStore;
  /**
   * Session-collab report-back waiters (`thread_message` /
   * `workspace_session_prompt`) — same one-channel discipline as subagent
   * courier×handoff (idle completion vs stop; wait:true clears on success).
   */
  readonly peerCollabWaiters: import("./peer-collab-handoff.js").FacePeerCollabWaiters;
  /** Per-session Overview emotion-ball sticky state (`presence_set`). */
  readonly presence: FacePresenceStore;
  /** Session-scoped turn/step numbers for DSH wire events. */
  readonly wireIds: FaceWireIdMaps;
  /** Session-scoped inbox splice projectors for live mux. */
  readonly inboxWire: FaceInboxWireMaps;
  readonly loadSlashRecipes?: SlashRecipesLoader;
  /** Process plugins (`XRK_PLUGINS_DIR` / MCP) for inventory + slash. */
  readonly plugins?: readonly FaceProcessPlugin[];
  /**
   * Host live-applies Face MCP desired servers when sourced from
   * host-settings.json (env empty). Absent → mutate stays `applies: restart`.
   * Returns per-server connect failures and parked names.
   */
  readonly syncMcpServers?: (
    servers: readonly FaceMcpServerDraft[],
    options?: { readonly allowConnect?: boolean },
  ) => Promise<{
    readonly failures: readonly {
      readonly serverName: string;
      readonly message: string;
    }[];
    readonly parked?: readonly string[];
  }>;
  /**
   * Host live-remounts the bundled sunflower-free LLM plugin after Settings
   * egress changes (apply env → clear probe cache → dispose sidecar → load +
   * re-probe). Absent → UI still saves, but catalog needs a Host restart.
   */
  readonly syncSunflowerFree?: () => Promise<{
    readonly loaded: boolean;
    readonly unloaded: boolean;
  }>;
  /**
   * Last `syncMcpServers` overlay (parked / connectFailures). Mutate writes;
   * describe/get read so Settings UI does not reclassify failures as parked.
   */
  mcpSyncOverlay: {
    connectFailures: readonly {
      readonly serverName: string;
      readonly message: string;
    }[];
    parked: readonly string[];
    /** Desired names currently connecting (serial boot/reconcile progress). */
    connecting?: readonly string[];
  };
  /**
   * Epoch ms until which {@link ensureMcpLiveIfIdle} waits before spawning.
   * Host sets this at listen so first paint is not stolen by N stdio children;
   * explicit mutate/`syncMcpServers` bypasses this gate.
   */
  mcpBootQuietUntilMs?: number;
  /** Standing / remembered tool presenters (wire tools get). */
  readonly getTool?: (
    sessionId: string,
    name: string,
  ) => Pick<ToolDefinition, "presentCall" | "presentResult"> | undefined;
  /** Product-shell `boot.json` entries (assembled client plugins). */
  readonly webPlugins?: readonly FaceWebPlugin[];
  /** Mutable UI prefs (theme/locale) — not secrets. */
  readonly uiSettings: FaceUiSettings;
  /** Read-only host public snapshot (from host spawn). */
  readonly hostPublic?: FaceHostPublicSettings;
  /** On-demand Cordis `host.mjs` apply (Host wires after dsh-compat prewarm). */
  readonly cordisHostBridge?: FaceCordisHostBridge;
  /** In-memory credential overrides — never session-logged. */
  readonly credentials: FaceCredentialVault;
  /**
   * Optional OS keyring / memory SecretStore overlay (`XRK_SECRETS_BACKEND`).
   * Face `.credentials.yaml` remains the default durable SoT.
   */
  readonly secretStore?: import("@xrkseek/secrets").SecretStore;
  /** Face settings namespaces (welcome notice, etc.). */
  readonly settingsNamespaces: FaceSettingsNamespaces;
  /** Bootstrap Host API key from env/config (before vault override). */
  readonly bootstrapApiKey?: string;
  /** Optional policy engine (e.g. from XRK_POLICY_FILE) for provider.use gates. */
  readonly policy?: PolicyEngine;
  /**
   * Absolute path to a local settings/policy document.
   * Opened by `settings.openDocument` — request carries no filesystem path.
   */
  readonly settingsDocumentPath?: string;
  /** Native opener; default platform `openNativePath`. */
  openNativePath?(target: string): Promise<void>;
  /** Native folder chooser; default platform `pickNativeDirectory`. Cancel → `null`. */
  pickNativeDirectory?(signal: AbortSignal): Promise<string | null>;
  /**
   * Remove a user-installed plugin (`xrkh plugin remove`). Host wires
   * CLI mutate; absent → inventory remove returns a CLI hint.
   */
  removeUserPlugin?(spec: string): Promise<{
    readonly ok: boolean;
    readonly error?: string;
    readonly stdout?: string;
    readonly stderr?: string;
  }>;
  /**
   * Reinstall / bump a user plugin (`xrkh plugin add <spec>`). Spec is the
   * inventory `source` when known, else `name@latest`.
   */
  updateUserPlugin?(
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
  ): Promise<{
    readonly ok: boolean;
    readonly error?: string;
    readonly stdout?: string;
    readonly stderr?: string;
  }>;
  /**
   * After soft-disable / remove / update mutates disk: Host reconciles the
   * in-process plugin loader (unload disabled / missing, load newly enabled).
   * Pass `reloadIds` after install/update so already-live process plugins
   * remount from disk. Client overlay soft-remounts on install / enable /
   * update / reload and soft-unloads on disable / delete via
   * `clientBootOverlay` + boot-changed (hard-refresh only on failure).
   */
  syncManagedProcessPlugins?(options?: {
    readonly reloadIds?: readonly string[];
  }): Promise<void>;
  /**
   * Live user-overlay client boot graph (`{pluginsDir}/web/boot.json` after
   * soft-disable filter). Settings soft-remounts these without product HMR.
   */
  clientBootOverlay?(): {
    readonly rev: string;
    readonly entries: readonly {
      readonly id: string;
      readonly url: string;
      readonly rev: string;
      readonly inject: readonly string[];
    }[];
  };
  /**
   * Standing tool registry (preset layer) when no live agent is remembered.
   * Host wires Isolating WorkflowEngine `tools.*` from this.
   */
  readonly tools?: ToolRegistry;
  /** Human approval waiters (tool policy `ask`). */
  readonly approvals: FaceApprovalBroker;
  /**
   * Session object-path allowlist (workspace-write overreach Whitelist / Once).
   * Shared view with child sessions via {@link SessionPathAllowlist.inherit}.
   */
  readonly pathAllowlist: SessionPathAllowlist;
  /** Session-expanded Deferred tools (`tool_search`). */
  readonly toolDisclosure: SessionToolDisclosure;
  /** DSH user-questions (`question/requested` + `/api/respond`). */
  readonly questions: FaceQuestionBroker;
  /**
   * Child → parent-agent ask waiters (`ask` / `answer_ask`).
   * Not a human question card — parent AI must answer_ask.
   */
  readonly parentAsk: FaceParentAskBroker;
  /**
   * Guardian Auto catalog gate (`registerAuto`). Auto is absent from
   * permissions options until an integration mounts.
   */
  readonly permissionAuto: FacePermissionAutoGate;
  /**
   * Drop cached agent when preset / cwd changes (host wires). May be async
   * (compose dispose). `force` tears down even mid-materialize (worktree bind).
   * Host soft-defer returns `deferred` so Face keeps maps until dispose.
   */
  invalidateAgent?(
    sessionId: string,
    opts?: { readonly force?: boolean },
  ): void | Promise<void | "deferred" | "disposed">;
  /**
   * Session leaving the live set (archive / Host stop). Host may run curated-memory
   * Phase1 consolidate. Best-effort; failures must not block Face.
   */
  onSessionFinalize?(sessionId: string): void | Promise<void>;
  /**
   * Last curated-memory consolidate report (Host updates after Phase1/2).
   * Optional — Status / `/status` surface when present.
   */
  curatedMemoryConsolidate?: {
    sessionId: string;
    at: number;
    phase1Written: number;
    phase2: string;
    phase2Written: number;
    skipped?: string;
    providerKind?: string;
  };
  /** When true, `/permission` refuses sandbox mode changes while **Agent**
   * `terminal_*` PTY sessions are open or spawning (CV DSH terminal-bash
   * sandbox fence). Sidebar user terminals must not be reported here.
   */
  hasPtyActivity?(): boolean;
  /** Host persists `/auto-review` slash to dsh-compat HTTP store (~/.xrk). */
  autoReviewSlashPersist?(args: string): void;
  /** Publish store appends as mux session/event. */
  watchSession(sessionId: string): void;
  /** Drop coalesced chunk-mux frames for a wiped session (no publish). */
  dropHeldChunkMux?(sessionId: string): void;
  /**
   * Wipe-only: drop process-local accumulators that soft `invalidateAgent`
   * must keep (tool-arg maps, turnUiIdle, sticky presence, status soft-poll).
   * Resident eviction clears the same rows; model/cwd remount must not.
   */
  forgetSessionLocalState?(sessionId: string): void;
  /**
   * Wipe-only, before `store.delete`: drop admit↔rpc pairs (and notice admit
   * marks) for this session's still-pending / dangling promotes. Also works
   * after orphan wipe when the log is already gone (side index).
   */
  forgetSessionAdmitMaps?(sessionId: string): void;
  /**
   * Record admitId ↔ echo rpc (and optional Face wire rpcId when it differs).
   * Keeps reverse map + session side index in sync for wipe / stamp.
   */
  rememberAdmitRpc?(
    sessionId: string,
    admitId: string,
    echoRpc: string,
    faceRpcId?: string,
  ): void;
  publishQueue(sessionId: string): void;
  /**
   * Run `fn` without per-admit `session/queue` mux frames. Queue edit/steer
   * rewrite withdraws then re-admits; intermediate empties make the client
   * treat the row as FIFO-claimed (fake send). Caller publishes once after.
   */
  withQueuePublishSuppressed<T>(fn: () => T): T;
  publishApprovals(sessionId: string): void;
  /**
   * DSH `session/jobs`. `undefined` = no registry (emit nothing).
   * Empty array is a live set that just cleared (still pushed on change).
   */
  jobViewsFor(sessionId: string): JobView[] | undefined;
  publishJobs(sessionId: string, opts?: { baseline?: boolean }): void;
  /**
   * Soft-detach hub for wait-class tools (`wait_agent` · peer sync wait ·
   * subagent foreground wait). UI `session.yieldWait` / steer admit call
   * {@link import("./wait-yield.js").WaitYieldHub.yield}; children keep running.
   */
  readonly waitYield: import("./wait-yield.js").WaitYieldHub;
  /**
   * Latest Claude Code mods AbovePrompt snapshot for a session, if any.
   * Used as the mux subscribe baseline (like jobs).
   */
  bandSnapshotFor(
    sessionId: string,
  ):
    | {
        readonly generation: number;
        readonly tree: readonly unknown[] | null;
      }
    | undefined;
  /** Run a band button press through the agent's pluginBand source. */
  pressBand(
    sessionId: string,
    generation: number,
    actionId: string,
  ): Promise<
    | {
        readonly generation: number;
        readonly tree: readonly unknown[] | null;
      }
    | undefined
  >;
  /**
   * Stop / cancel published `running:false` while the drain latch may still
   * be joining. Status `delivery.turnActive` follows this bit so Overview
   * presence matches the session list; compact still keys off `drain.isActive`.
   */
  markTurnUiIdle(sessionId: string): void;
  isTurnUiIdle(sessionId: string): boolean;
  /**
   * Copy parent log into a new session without inventing title/fallback rows
   * (replay path).
   */
  forkSession(
    sourceId: string,
    boundaryIndex?: number,
    childId?: string,
  ): SessionRecord;
  /**
   * Host drain status hook. Continuable children notify the parent on idle
   * (always wake). Idle notifies are epoch-scoped: a later `running:true`
   * drops in-flight stale delivers; transient resolve failures retry once on
   * the same idle stretch.
   */
  onSessionDrainStatus(sessionId: string, running: boolean): void;
  /**
   * Suppress the parent completion steer for a continuable child (interrupt /
   * cancel). Must be called *before* draining the child to idle so the
   * cancel→idle race cannot re-admit a "finished a turn" notice.
   * Cleared when the child drain goes running again (resume via send_message).
   */
  suppressOwnedSubagentCompletion(childSessionId: string): void;
  /**
   * Tell the parent why a continuable child was stopped, and suppress the
   * later idle "finished a turn" steer for this stretch.
   */
  notifyOwnedSubagentStopped(
    childSessionId: string,
    reason: "user" | "parent" | "takeover",
  ): void;
  /**
   * Arm a parent-inbox mirror for a human follow-up into a continuable child.
   * Keyed by the child's `admitId` so queued text stays off the manager until
   * that admit's `prompt/promoted`. External workers pass `admitId: null` to
   * deliver immediately. Tool-/orch- prompts skip this.
   */
  armOwnedSubagentUserPromptMirror(
    childSessionId: string,
    preview: string,
    admitId: string | null,
  ): void;
  /**
   * Deliver the mirror for `prompt/promoted`. Tries the exact admit first; a
   * double-admitted retry promotes an id we never armed, so it falls back to
   * this child's oldest pending follow-up instead of losing the notice.
   */
  flushOwnedSubagentUserPromptMirror(
    admitId: string,
    childSessionId: string,
  ): void;
  /**
   * Drop a pending mirror without notifying the parent (`prompt/withdrawn`).
   */
  dropOwnedSubagentUserPromptMirror(admitId: string): void;
  /** Shared shell registry for session-scoped job kill / background RPC. */
  readonly shell?: ShellService;
}
