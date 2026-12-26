import { createAgent, type AgentHandle } from "@xrkseek/core-agent";
import { createHarnessMods } from "./mods.js";
import {
  createMemorySessionStore,
  readSessionEvents,
  type CompactionOptions,
  type SessionStore,
} from "@xrkseek/core-session";
import { prepareFaceSessionReferences } from "@xrkseek/xrk-session-reference/prepare-face";
import {
  createSystemPromptAssembler,
  type SystemPromptAssembler,
} from "@xrkseek/core-system-prompt";
import {
  applyStandingDeferredExposure,
  createReadTracker,
  createStdTools,
  createToolPipeline,
  createToolRegistry,
  createToolSearchTool,
  createWorkingDirectoryTool,
  createCreateWorktreeTool,
  createWriteIntentGuard,
  extractPathArg,
  subagentRoutingPrompt,
  SESSION_QUERY_ROUTING_PROMPT_TEXT,
  type ToolDefinition,
  type ToolPipeline,
  type ToolRegistry,
  type ToolSearchState,
  type WorkingDirectoryToolsOptions,
  type CreateWorktreeToolsOptions,
} from "@xrkseek/core-tools";
import {
  createFsLocalProvider,
  createFsTools,
  createPathOverreachPre,
  createReadImageTool,
  formatFsRoutingPrompt,
  formatShellRoutingPrompt,
  imageMediaTypeForPath,
  isWorkspaceImagePath,
  type FsService,
} from "@xrkseek/exec-fs";
import type { AttachmentStore } from "@xrkseek/attachment";
import {
  formatBrowserGuidance,
  formatWebFamilyGuidance,
  createDefaultWebAccess,
  createWebTools,
  createBrowserTools,
  createBrowserVaultTools,
  browserProductConfigKey,
  createBrowserSession,
  sanitizeAgentBrowserSessionName,
  type BrowserVaultAccess,
  type WebAccess,
} from "@xrkseek/exec-web";
import {
  formatComputerUseGuidance,
  createComputerUseTools,
  createDefaultComputerUseAccess,
  isComputerUseEnabled,
  type ComputerUseService,
} from "@xrkseek/exec-computer-use";
import { formatGitAttributionGuidance } from "./git-attribution.js";
import {
  createVoiceAccess,
  createVoiceTools,
  voicePromptText,
  type VoiceService,
} from "@xrkseek/exec-voice";
import { createA2aTools } from "@xrkseek/a2a";
import {
  IMAGE_GEN_PROMPT_TEXT,
  createDefaultImageGenAccess,
  createImageGenTools,
  type ImageGenService,
} from "@xrkseek/exec-image-gen";
import {
  VIDEO_GEN_PROMPT_TEXT,
  createDefaultVideoGenAccess,
  createVideoGenTools,
  type VideoGenService,
} from "@xrkseek/exec-video-gen";
import {
  VIDEO_ANALYZE_PROMPT_TEXT,
  createDefaultVideoAnalyzeAccess,
  createVideoAnalyzeTools,
  type VideoAnalyzeService,
} from "@xrkseek/exec-video-analyze";
import {
  CURATED_MEMORY_PROMPT_TEXT,
  CURATED_MEMORY_FRAGMENT_MAX_CHARS,
  createCuratedMemoryLiveGate,
  createCuratedMemoryTools,
  createScopedCuratedMemoryTools,
  resolveMemoryProvider,
  scopedCuratedMemoryPromptText,
  writeReusableNotesAfterTurn,
  runCuratedMemoryConsolidate,
  type CuratedMemoryStore,
} from "@xrkseek/exec-memory";
import {
  LSP_PROMPT_TEXT,
  createDefaultLspAccess,
  createLspTools,
  type LspService,
} from "@xrkseek/exec-lsp";
import {
  PTY_PROMPT_TEXT,
  createDefaultPtyAccess,
  createPtyTools,
  type TerminalSessionService,
} from "@xrkseek/exec-pty";
import {
  createSandboxStack,
  createSandboxWrapGuard,
  createHardlineArgvPre,
  type SandboxBackendKind,
  type SandboxService,
  type WindowsSandboxMode,
} from "@xrkseek/exec-sandbox";
import {
  CRON_PROMPT_TEXT,
  createCronTools,
  type CronScheduler,
} from "@xrkseek/server-cron";
import {
  createBashTools,
  createLocalShell,
  createSessionScopedShell,
  toJobView,
} from "@xrkseek/exec-shell";
import { createLocalSubprocess } from "@xrkseek/exec-subprocess";
import { defaultSpillDir } from "@xrkseek/server-config";
import {
  createRegistryCodeToolBridge,
  createRunCodeTool,
  createWorkerCodeRuntime,
} from "@xrkseek/code-runtime";
import {
  appendContextFragments,
  createAdditionalContextFragment,
  createContextFragmentPipeline,
  fragmentsToPrepareContexts,
  type ContextFragmentPipeline,
  type ContextFragmentProvider,
} from "@xrkseek/context-fragments";
import type { LlmAdapter } from "@xrkseek/llm";
import { createReplayAdapter } from "@xrkseek/llm-replay";
import {
  createPolicyToolPre,
  createSessionReadOnlyToolPre,
  createWritePathSecurityPre,
  createWritePathSecurityPost,
  type PolicyEngine,
} from "@xrkseek/policy";
import {
  effectiveApprovalPolicy,
  effectiveSandboxMode,
  flattenText,
  isHumanUserMessageSource,
  pathAccessModeFromSandbox,
  shouldConfineSandbox,
} from "@xrkseek/protocol";
import {
  createLifecycleWebhookNotifier,
  createPolicyEngineFromPlugins,
  createShellHookPost,
  createShellHookPre,
  createShellLifecycleHooks,
  defaultLifecycleWebhookPaths,
  defaultShellHookPaths,
  loadLifecycleWebhooks,
  loadShellHooksConfig,
  wireCompositionHooks,
  wireCompositionTools,
  wireCompositionPrompts,
  type LifecycleWebhookFetch,
  type LifecycleWebhookNotifier,
  type LifecycleWebhookTarget,
  type RegisteredPlugin,
  type ShellHookCommand,
  type ShellHookRunner,
  type ShellHooksConfig,
  type ShellLifecycleHooks,
} from "@xrkseek/server-loader";
import {
  createDefaultSessionTelemetryAccess,
  wrapStoreForSessionTelemetry,
  type SessionTelemetrySink,
} from "@xrkseek/session-telemetry";
import path from "node:path";
import {
  createWorkspaceInjector,
  createWorkspaceToolOutputPersist,
  createSkillTools,
  createProposeSkillTool,
  createSlashResolver,
  loadOfficeRecipes,
  mergeRecipesById,
  appendWorkspaceInjectsIfChanged,
  resolveProductHome,
  standingSkillToolSourceOptions,
  injectProfilePolicy,
  resolveInjectProfile,
  noteLearningLoopTurn,
  consumeLearningLoopNudge,
  learningLoopNudgeText,
  type ResolveWorkspaceInjectOptions,
  type WorkspaceInjector,
} from "@xrkseek/workspace";

export const presetId = "harness" as const;

export type PresentationMode = "tools" | "code";

/** false = skip; true/omit = inject from `{root}/.xrk`; object = tune. */
export type WorkspaceInjectOption =
  | boolean
  | Omit<ResolveWorkspaceInjectOptions, "root">;

function ensureSession(store: SessionStore, id?: string): string {
  if (id) {
    if (store.has(id)) return id;
    return store.create(id).id;
  }
  return store.create().id;
}

export interface HarnessCompositionOptions {
  readonly workspaceRoot: string;
  /** Sidebar workspace title — prepended to durable inject (display-only). */
  readonly workspaceDisplayTitle?: string;
  readonly llm?: LlmAdapter;
  readonly system?: string;
  /**
   * Face `locale.preference` (Settings SoT). Drives the `language` prompt
   * section — reasoning + replies follow it. Omitted = match the user's own
   * language (still never defaults to English-only reasoning).
   */
  readonly locale?: "zh" | "en" | "ja";
  readonly sessionStore?: SessionStore;
  readonly sessionId?: string;
  /**
   * Where Claude Code plugins are installed. Defaults to
   * `<productHome>/plugins/claude-code`; set it for tests or a deployment that
   * keeps plugin directories elsewhere. A missing directory means "no plugins".
   */
  readonly claudeCodePluginsRoot?: string;
  /**
   * Face question broker (or test double) for Claude Code `$.ui.ask`.
   * Host wires this from `FaceQuestionBroker` when spawning a session agent.
   */
  readonly userQuestions?: import("@xrkseek/claude-code-mods").UserQuestionsService;
  readonly fs?: FsService;
  /**
   * When true, skip local `path.resolve` workspace sandbox (SSH / remote cwd).
   * Deny-list still applies. Host sets this with `@xrkseek/exec-ssh` providers.
   */
  readonly remoteExecution?: boolean;
  /**
   * Sandbox Provider kind (same `SandboxService` Definition). Default from
   * `XRK_SANDBOX_BACKEND` or `workspace`. `docker` needs `XRK_SANDBOX_DOCKER_IMAGE`
   * (or `sandboxDockerImage`). `bwrap` is Linux-only. `windows` needs a
   * Codex-style helper (`XRK_SANDBOX_WINDOWS_HELPER` or `sandboxWindowsHelper`)
   * and fails closed without it.
   */
  readonly sandboxBackend?: SandboxBackendKind;
  /** Docker image when `sandboxBackend` / env is `docker`. */
  readonly sandboxDockerImage?: string;
  /** Docker `--network` when backend is `docker` (`none` | `bridge`). */
  readonly sandboxDockerNetwork?: import("@xrkseek/exec-sandbox").DockerNetworkMode;
  /** Windows helper binary when `sandboxBackend` / env is `windows`. */
  readonly sandboxWindowsHelper?: string;
  /** Windows permission posture (default `workspace-write`). */
  readonly sandboxWindowsMode?: WindowsSandboxMode;
  /** Windows network egress (default false). */
  readonly sandboxWindowsNetwork?: boolean;
  /**
   * Face `sandbox` product (Settings SoT). Ignored when `XRK_SANDBOX_BACKEND`
   * is set (CI bypass).
   */
  readonly sandboxProduct?: import("@xrkseek/exec-sandbox").SandboxProductConfig;
  /**
   * Face `computer-use` product (Settings SoT). Ignored when `XRK_COMPUTER_USE`
   * is set (CI bypass).
   */
  readonly computerUseProduct?: import("@xrkseek/exec-computer-use").ComputerUseProductConfig;
  /**
   * Env overlay for computer-use resolve (Host merges Credentials helper path).
   */
  readonly computerUseEnv?: NodeJS.ProcessEnv;
  /**
   * Face `git-attribution` (Settings → General). Default on: Co-authored-by
   * trailer for agent-authored commits / PRs. User can turn off.
   */
  readonly gitAttribution?: import("./git-attribution.js").GitAttributionProduct;
  /**
   * Face `browser` product (Settings SoT). Ignored when `XRK_BROWSER_CDP_URL`
   * / `BROWSER_CDP_URL` is set (CI bypass).
   */
  readonly browserProduct?: import("@xrkseek/exec-web").BrowserProductConfig;
  /**
   * Host-shared browser runtime registry (Hermes task_id → session map).
   * When set, composition reuses one BrowserSession per `sessionId`
   * across agent invalidate; Host stop / session finalize owns teardown.
   */
  readonly browserRuntime?: import("@xrkseek/exec-web").BrowserRuntimeRegistry;
  /**
   * Opaque browser vault (Hermes browser_vault_*). Host wires Face credentials;
   * secrets never appear in tool results.
   */
  readonly browserVault?: BrowserVaultAccess;
  /**
   * Face `voice` product (Settings SoT). Ignored when `XRK_VOICE` is set.
   */
  readonly voiceProduct?: import("@xrkseek/exec-voice").VoiceProductConfig;
  /** Env overlay for voice (Host merges Credentials key). */
  readonly voiceEnv?: NodeJS.ProcessEnv;
  /**
   * Face `image-gen` product (Settings SoT). Ignored when `XRK_IMAGE_GEN` is set.
   */
  readonly imageGenProduct?: import("@xrkseek/exec-image-gen").ImageGenProductConfig;
  /** Env overlay for image-gen (Host merges Credentials key). */
  readonly imageGenEnv?: NodeJS.ProcessEnv;
  /**
   * Face `video-gen` product (Settings SoT). Ignored when `XRK_VIDEO_GEN` is set.
   */
  readonly videoGenProduct?: import("@xrkseek/exec-video-gen").VideoGenProductConfig;
  /** Env overlay for video-gen (Host merges Credentials key). */
  readonly videoGenEnv?: NodeJS.ProcessEnv;
  /**
   * Face `video-analyze` product (Settings SoT). Ignored when `XRK_VIDEO_ANALYZE` is set.
   */
  readonly videoAnalyzeProduct?: import("@xrkseek/exec-video-analyze").VideoAnalyzeProductConfig;
  /** Env overlay for video-analyze (Host merges Credentials key). */
  readonly videoAnalyzeEnv?: NodeJS.ProcessEnv;
  /** Optional override of the whole sandbox stack (tests). */
  readonly sandbox?: SandboxService;
  /**
   * Host cron scheduler — registers `cronjob`. Default: off in composition;
   * Host passes the live scheduler when `XRK_CRON` is not `0`.
   */
  readonly cronScheduler?: CronScheduler;
  /**
   * Live resolver for the creating session's LLM route — stamped onto new
   * agent cron jobs when tool args omit provider/model.
   */
  readonly cronAgentRoute?: () =>
    | {
        readonly provider?: string;
        readonly model?: string;
        readonly workspaceId?: string;
      }
    | undefined;
  /** Optional `run_code` backend (SSH Node or local worker). */
  readonly codeRuntime?: import("@xrkseek/code-runtime").CodeRuntime;
  readonly assemble?: boolean;
  /** Default `tools`. `code` adds experimental `run_code` (still keeps fs/shell). */
  readonly presentation?: PresentationMode;
  /**
   * Wire product workspace as durable `user/message` injects (skill catalog +
   * agent-instructions) at turn start. Default: on when assemble is enabled.
   * See docs/workspace-inject.md. Layered **apart** from
   * {@link contextFragments} (ephemeral / turn-scoped fragments).
   */
  readonly workspaceInject?: WorkspaceInjectOption;
  /**
   * Pluggable context-fragment pipeline (Codex-shaped additional_context /
   * recap / …). Default: empty live pipeline. `false` disables. Pass a
   * pipeline to reuse; or use `contextFragmentProviders` to register on the
   * default. See docs/context-fragments.md.
   */
  readonly contextFragments?: boolean | ContextFragmentPipeline;
  /** Providers registered on the composition fragment pipeline (ignored when `contextFragments: false`). */
  readonly contextFragmentProviders?: readonly ContextFragmentProvider[];
  /** Char budget per collect phase (default 8000). */
  readonly contextFragmentBudgetChars?: number;
  /**
   * Load `{productDir}/recipes/*.yaml` for `/id …` expand on turns.
   * Default: on when assemble is enabled. `false` skips recipes only;
   * `/skill-name` still expands when assemble is on. string = recipes dir.
   * See docs/slash-recipes.md.
   */
  readonly slashRecipes?: boolean | string;
  /** Extra tools registered after builtins (name clash throws). */
  readonly extraTools?: readonly ToolDefinition[];
  /**
   * Session working_directory tool (read/change cwd). Host Face wires get/set.
   * When omitted, the tool is not registered.
   */
  readonly workingDirectoryTools?: WorkingDirectoryToolsOptions;
  /**
   * Optional create_worktree tool (experimental). Host registers when the
   * `git-worktrees` process plugin is loaded.
   */
  readonly createWorktreeTools?: CreateWorktreeToolsOptions;
  /** Host plugins — `kind: tools` merged after extras; explicit names win. */
  readonly plugins?: readonly RegisteredPlugin[];
  /**
   * Register bash + job_* tools. Default: on.
   * `false` skips (PI badge / fs+session-only surfaces).
   */
  readonly bashTools?: boolean;
  /**
   * Register `skill` + `propose_skill`. Default: on.
   * `false` skips (PI badge — skills start at Shell).
   */
  readonly skillTools?: boolean;
  /**
   * Register `web_search` / `web_fetch`. Default: on (`createDefaultWebAccess`).
   * `false` skips. Pass a `WebAccess` to inject search/fetch in tests.
   */
  readonly webTools?: boolean | WebAccess;
  /**
   * Register `computer_use` (desktop AX tree + input). Default: on.
   * `false` skips. Pass a `ComputerUseService` to inject. Without
   * Settings / `XRK_COMPUTER_USE=uia|agent-desktop|memory` / inject → tool still
   * visible, execute is an honest error. Separate from browser_*.
   */
  readonly computerUseTools?: boolean | ComputerUseService;
  /**
   * Register the ASR Host tools (`voice_transcribe` · `voice_session`).
   * Default: on. `false` skips. Pass a `VoiceService` to inject.
   * The Host passes `voiceProduct` from Settings `asr.enabled` / `asr.engine`;
   * switch off (or an engine with no usable credential) means no listen tools
   * at all. `text_to_speech` is bound separately from `tts.enabled`.
   */
  readonly voiceTools?: boolean | VoiceService;
  /**
   * Register A2A outbound tools (`a2a_discover` · `a2a_call` · `a2a_list` ·
   * `a2a_history`). Default: on. `false` skips.
   * Peers from `XRK_A2A_AGENTS` / `{XRK_HOME}/a2a_agents.json`; empty peers
   * still register (list/discover stay honest).
   */
  readonly a2aTools?: boolean;
  /**
   * Register `image_generate` (text-to-image). Default: on.
   * `false` skips. Pass an `ImageGenService` to inject.
   * Without a usable Provider (`XRK_IMAGE_GEN` + key / Settings mode +
   * Credentials / `memory` / inject) → **no tool** (same as ASR listen:
   * do not waste catalog + prompt tokens on a surface that can only refuse).
   */
  readonly imageGenTools?: boolean | ImageGenService;
  /**
   * Register `video_generate` (text-to-video, async job lifecycle). Default: on.
   * `false` skips. Pass a `VideoGenService` to inject.
   * Without a usable Provider → **no tool** (no catalog / prompt waste).
   */
  readonly videoGenTools?: boolean | VideoGenService;
  /**
   * Register `video_analyze` (video understanding; Hermes-style). Default: on.
   * `false` skips. Pass a `VideoAnalyzeService` to inject.
   * Without a usable Provider → **no tool**. Not browser_vision / not video_generate.
   */
  readonly videoAnalyzeTools?: boolean | VideoAnalyzeService;
  /**
   * Register `memory` (curated MEMORY.md / USER.md). Default: on.
   * `false` skips. Pass a `CuratedMemoryStore` to inject (tests).
   * Host Plugins → Curated memory (or `XRK_CURATED_MEMORY=0`)
   * can disable. The system-prompt block is frozen when this composition is created.
   * Tool writes update disk only. Not the Mnemon document library.
   */
  readonly curatedMemory?: false | CuratedMemoryStore;
  /**
   * Word for the agent memory zone in prompt headers / policy text (Settings
   * seat titles: 干员 · 水手 · 成员 · …). Omitted → neutral "member".
   */
  readonly curatedMemoryAgentLabel?: string;
  /**
   * Register `lsp`. Default: on. `false` skips.
   * Pass an `LspService` to inject in tests. No `XRK_LSP_COMMAND` / inject →
   * **no tool** (do not waste catalog tokens on a surface that can only refuse).
   */
  readonly lspTools?: boolean | LspService;
  /**
   * Register PTY six-pack (`terminal_open/send/read/signal/close/list`).
   * Default: on. `false` skips. Pass a `TerminalSessionService` to inject
   * (Host shares one registry across agent invalidate for sandbox fence).
   * Missing `node-pty` → tools still visible, `terminal_open` is an honest error.
   * `terminal_send` supports `run_in_background` via composition shell jobs (`pty-send`).
   */
  readonly ptyTools?: boolean | TerminalSessionService;
  /**
   * Shared jobs registry (Host). When set, composition scopes it by `sessionId`
   * and does not dispose it — Host stop owns teardown.
   */
  readonly shell?: import("@xrkseek/exec-shell").ShellService;
  /** Optional policy engine → `pipeline.onPre(createPolicyToolPre)`. */
  readonly policy?: PolicyEngine;
  /**
   * Optional auto-review classifier pre-handler (heuristic | http | session-llm).
   * Session Auto permission = no sandbox + per-call review.
   * Host wires `createAutoReviewToolPre` (Settings · slash · HTTP). Ask → Face approval.
   *
   * **Order lock (DSH `tools/pre-execute` prepend):** composition always
   * installs this via {@link ToolPipeline.prependPre}, so it classifies
   * **before** soft floors registered with `onPre` (hardline · write-path ·
   * policy · read-only · shell hooks · kind:hooks). Do not switch to `onPre`
   * — that would run after soft denies and break `defer-ask` + downstream.
   */
  readonly autoReviewPre?: import("@xrkseek/core-tools").PreHandler;
  /**
   * Shell hooks (`hooks.json`). Default: load `~/.xrk/hooks.json`
   * then `{workspace}/.xrk/hooks.json`. Supports PreToolUse · PostToolUse ·
   * UserPromptSubmit · Stop · PreCompact · PostCompact · SubagentStart/Stop
   * (Claude PascalCase + Codex camelCase). `false` disables.
   */
  readonly shellHooks?:
    | false
    | {
        readonly commands?: readonly ShellHookCommand[];
        /** Full multi-event config (tests). Overrides path load when set. */
        readonly config?: ShellHooksConfig;
        readonly paths?: readonly string[];
        readonly defaultTimeoutMs?: number;
        readonly runner?: ShellHookRunner;
      };
  /**
   * Outbound lifecycle webhooks (`webhooks.json`). Default: load
   * `~/.xrk/webhooks.json` then `{workspace}/.xrk/webhooks.json`.
   * `false` disables. Notify-only (never blocks turns/tools).
   */
  readonly lifecycleWebhooks?:
    | false
    | {
        readonly targets?: readonly LifecycleWebhookTarget[];
        readonly paths?: readonly string[];
        readonly fetchImpl?: LifecycleWebhookFetch;
        readonly env?: NodeJS.ProcessEnv;
      };
  /**
   * Session telemetry (OpenTelemetry OTLP/HTTP logs). Default: resolve from
   * Face `session-telemetry` product and/or `XRK_TELEMETRY` / OTEL_* env
   * (`XRK_TELEMETRY` is the CI bypass). `false` disables. Pass a `sink` to inject.
   * Capture is notify-only (never blocks turns).
   */
  readonly sessionTelemetry?:
    | false
    | SessionTelemetrySink
    | {
        readonly sink?: SessionTelemetrySink;
        readonly env?: NodeJS.ProcessEnv;
        readonly product?: import("@xrkseek/session-telemetry").SessionTelemetryProductConfig;
        readonly fetchImpl?: import("@xrkseek/session-telemetry").OtlpFetch;
        readonly serviceName?: string;
      };
  /** Host vision: resolve attachment bytes for image user content. */
  readonly resolveImage?: Parameters<typeof createAgent>[0]["resolveImage"];
  /** Host: AttachmentStore.fileHostPath → absolute path for uploaded files. */
  readonly resolveFilePath?: Parameters<typeof createAgent>[0]["resolveFilePath"];
  /**
   * Absolute host directories `read_file` may open outside the workspace.
   * Host / composition default is product home (`{XRK_HOME}` — spill,
   * attachments, memories). Writes use `extraWritableRoots`.
   * Getter is re-read on every resolve.
   */
  readonly hostReadableRoots?:
    | readonly string[]
    | (() => readonly string[]);
  /**
   * Absolute directories the file tools may WRITE by absolute path, in
   * addition to the workspace root. Host fills this from Settings
   * `permission.extraWritableRoots` (base includes product home). Symlink
   * escape stays denied; relative paths always resolve under the workspace.
   * Getter is re-read on every resolve (Settings hot switch, no agent rebuild).
   */
  readonly extraWritableRoots?:
    | readonly string[]
    | (() => readonly string[]);
  /**
   * Path gate from session sandbox (`pathAccessModeFromSandbox`).
   * `open` = danger-full-access / Auto (no workspace jail on fs).
   * Live getter preferred so `/permission` matches without agent rebuild.
   */
  readonly pathAccessMode?:
    | import("@xrkseek/protocol").PathAccessMode
    | (() => import("@xrkseek/protocol").PathAccessMode);
  /**
   * Live session object-path allowlist (Once / Whitelist overreach grants).
   * Merged into fs + path-overreach pre on every resolve.
   * Once = session-memory only; Whitelist = durable `path/allowlisted`.
   */
  readonly readSessionPathAllowlist?: () => readonly string[];
  /** Clear ephemeral Once path grants after each tool settle. */
  readonly clearSessionPathOnce?: () => void;
  /**
   * Progressive disclosure — session expanded Deferred names + expand hook
   * for `tool_search`. Host wires Face `toolDisclosure`.
   */
  readonly toolSearchState?: ToolSearchState;
  /** Durable image store — enables `read_image` when set. */
  readonly attachments?: AttachmentStore;
  /** Gate `read_image` on live route image modality (Host). */
  readonly routeAllowsImage?: () => boolean;
  /**
   * Context compaction. Default soft budgets + overflow retry + `/compact`.
   * `false` skips overflow retry; manual compact still works.
   */
  readonly compaction?: false | CompactionOptions;
  /** Face `agent-loop.maxParallelToolCalls` — bounds parallel tool settles. */
  readonly maxParallelToolCalls?: number;
  /** Face `agent-loop.toolSettle` — `parallel` (default) or force `serial`. */
  readonly toolSettle?: "serial" | "parallel";
  /**
   * Face `agent-loop.llmRetryMaxRetries`.
   * `0` disables step retries; omit uses kernel default (5).
   */
  readonly llmRetryMaxRetries?: number;
  /**
   * Max LLM steps per user turn. Default **32** (harness/server).
   * Face `agent-loop.maxSteps` overrides when Host injects it.
   */
  readonly maxSteps?: number;
  /**
   * Face `agent-loop.autoContinueOnMaxTokens` — inject a synthetic「继续」
   * and keep the turn open when the model hits its output token cap.
   */
  readonly autoContinueOnMaxTokens?: boolean;
  /**
   * Face `agent-loop.autoContinueMaxRounds` — max synthetic resumes per turn.
   */
  readonly autoContinueMaxRounds?: number;
  /**
   * Face `agent-loop.toolOrder` — DSH-style wire order with one `' '` rest.
   * Forwarded into `assemble.toolOrder`.
   */
  readonly toolOrder?: readonly string[];
  /** Face `bash.timeoutMs` / `maxOutputBytes` / `foregroundYieldMs` — applied to the bash tool. */
  readonly bashLimits?: {
    readonly timeoutMs?: number;
    readonly maxOutputBytes?: number;
    readonly foregroundYieldMs?: number;
  };
  /**
   * Face `agent-loop.toolResultMaxInlineBytes` — spill ceiling (`0` disables).
   * Omit → kernel default 64_000.
   */
  readonly toolResultMaxInlineBytes?: number;
  /** Face `agent-loop.maxRequestImages` — retained image high-water. */
  readonly maxRequestImages?: number;
  /** Face `agent-loop.maxRequestImageLowWater` — count drain floor. */
  readonly maxRequestImageLowWater?: number;
  /**
   * Face `web-search` + Credentials vault (structured; preferred over env).
   */
  readonly webSearch?: import("@xrkseek/exec-web").SearchAccessConfig;
  /**
   * Register `tool:subagent` routing prompt. Default true.
   * Frugal / no-subagent session badges set false (Host still gates bindSubagentTools).
   */
  readonly subagentRouting?: boolean;
  /**
   * Delegation posture for the routing prompt: `explicit` = spawn only when
   * asked; `proactive` = spawning is an approved strategy. From the session
   * badge's `delegation` field (Codex `multi_agent.rs` keeps these as two
   * mutually exclusive mode messages rather than one blended prompt).
   */
  readonly delegationMode?: "explicit" | "proactive";
}

export interface HarnessComposition {
  readonly id: typeof presetId;
  readonly description: string;
  readonly workspaceRoot: string;
  readonly fs: FsService;
  readonly workspace: WorkspaceInjector;
  /** Live fragment pipeline (undefined when `contextFragments: false`). */
  readonly contextFragments?: ContextFragmentPipeline;
  readonly tools: ToolRegistry;
  readonly pipeline: ToolPipeline;
  readonly llm: LlmAdapter;
  readonly store: SessionStore;
  readonly sessionId: string;
  readonly prompts: SystemPromptAssembler;
  /** File-driven shell lifecycle hooks (turn/compact/subagent); undefined when disabled/empty. */
  readonly shellLifecycle?: ShellLifecycleHooks;
  createAgent(): Promise<AgentHandle>;
  dumpConfig(patch?: Record<string, unknown>): Record<string, unknown>;
  /** Cancel background jobs + await settlement (composition teardown). */
  dispose(): Promise<void>;
}

function shouldInject(
  assemble: boolean | undefined,
  opt: WorkspaceInjectOption | undefined,
): boolean {
  if (opt === false) return false;
  if (assemble === false) return false;
  return true;
}

function toInjectOptions(
  root: string,
  opt: WorkspaceInjectOption | undefined,
  displayTitle?: string,
): ResolveWorkspaceInjectOptions {
  const extra = typeof opt === "object" && opt ? opt : {};
  return {
    root,
    ...extra,
    ...(displayTitle?.trim() ? { displayTitle: displayTitle.trim() } : {}),
  };
}

function wrapStoreForLifecycleWebhooks(
  store: SessionStore,
  notifier: LifecycleWebhookNotifier | undefined,
  sessionId: string,
  shellLifecycle?: ShellLifecycleHooks,
): SessionStore {
  if (!notifier && !shellLifecycle) return store;
  return {
    create: (id) => store.create(id),
    get: (id) => store.get(id),
    has: (id) => store.has(id),
    list: () => store.list(),
    readEvents: (id, from, to) => store.readEvents(id, from, to),
    ...(store.listHints
      ? { listHints: (id: string) => store.listHints!(id) }
      : {}),
    ...(store.isLoaded
      ? { isLoaded: (id: string) => store.isLoaded!(id) }
      : {}),
    append(id, event) {
      if (id === sessionId && event.type === "context/compaction") {
        shellLifecycle?.fire("PreCompact", {
          turn_id: event.turnId,
          reason: event.reason,
          trigger: event.reason,
        });
      }
      const isFirstTurn =
        id === sessionId &&
        event.type === "turn/start" &&
        store.readEvents(id).every((e) => e.type !== "turn/start");
      const logged = store.append(id, event);
      if (id === sessionId) {
        if (event.type === "turn/start") {
          notifier?.fire({
            hookEventName: "turn/start",
            turnId: event.turnId,
          });
          if (isFirstTurn) {
            shellLifecycle?.fire("SessionStart", {
              turn_id: event.turnId,
              source: "startup",
            });
          }
          shellLifecycle?.fire("UserPromptSubmit", {
            turn_id: event.turnId,
          });
        } else if (event.type === "turn/end") {
          notifier?.fire({
            hookEventName: "turn/end",
            turnId: event.turnId,
            extra: { reason: event.reason },
          });
          shellLifecycle?.fire("Stop", {
            turn_id: event.turnId,
            reason: event.reason,
          });
          const kind =
            event.reason &&
            typeof event.reason === "object" &&
            "kind" in event.reason
              ? String((event.reason as { kind?: unknown }).kind)
              : "";
          if (kind === "aborted" || kind === "interrupted") {
            shellLifecycle?.fire("Interrupt", {
              turn_id: event.turnId,
              reason: event.reason,
            });
          }
        } else if (event.type === "context/compaction") {
          shellLifecycle?.fire("PostCompact", {
            turn_id: event.turnId,
            reason: event.reason,
            trigger: event.reason,
          });
        }
      }
      return logged;
    },
  };
}

/**
 * Badge delta only for *missing* tools. Delegation posture lives solely in
 * `tool:subagent` (`subagentRoutingPrompt`) — do not duplicate it here.
 * Empty when the live surface is full (assembler skips empty sections).
 */
function formatToolSurfacePack(input: {
  readonly hasBash: boolean;
  readonly web: boolean;
  readonly lsp: boolean;
  readonly pty: boolean;
  readonly subagents: boolean;
}): string {
  const absent: string[] = [];
  if (!input.hasBash) absent.push("bash");
  if (!input.web) absent.push("web");
  if (!input.lsp) absent.push("lsp");
  if (!input.pty) absent.push("pty");
  if (!input.subagents) absent.push("subagent");
  if (absent.length === 0) return "";
  const lines = [
    `Tool surface: no ${absent.join("/")}. Say so when asked; do not invent missing tools.`,
  ];
  if (!input.subagents) {
    lines.push("Delegation: off — Skill or do the work yourself.");
  }
  return lines.join("\n");
}

/** Prefer a live getter / non-empty list; else product-home fallback. */
function rootsOrHome(
  roots: readonly string[] | (() => readonly string[]) | undefined,
  productHome: string,
): readonly string[] | (() => readonly string[]) {
  if (typeof roots === "function") return roots;
  if (roots && roots.length > 0) return roots;
  return [productHome];
}

function resolveRootsNow(
  roots: readonly string[] | (() => readonly string[]) | undefined,
  productHome: string,
): readonly string[] {
  if (typeof roots === "function") {
    const live = roots();
    return live.length > 0 ? live : [productHome];
  }
  return roots && roots.length > 0 ? roots : [productHome];
}

/**
 * In-process disclosure when Host does not pass Face `toolDisclosure`.
 * `tool_search` must exist so Deferred MCP can be expanded; without it,
 * `listForModel` keeps Deferred off the wire (no soft-budget schema dump).
 */
function ephemeralToolSearchState(): ToolSearchState {
  const expanded = new Set<string>();
  return {
    listExpanded: () => expanded,
    expand(names) {
      for (const name of names) {
        const trimmed = name.trim();
        if (trimmed) expanded.add(trimmed);
      }
    },
  };
}

/** Composition: fs + shell + sandbox guards + workspace inject. */
export function createHarnessComposition(
  options: HarnessCompositionOptions,
): HarnessComposition {
  const productHome = resolveProductHome();
  const fs =
    options.fs ??
    createFsLocalProvider({
      root: options.workspaceRoot,
      // Same options Host wires: product home is readable/writable by absolute path.
      hostReadableRoots: rootsOrHome(options.hostReadableRoots, productHome),
      extraWritableRoots: rootsOrHome(options.extraWritableRoots, productHome),
      ...(options.pathAccessMode
        ? { pathAccessMode: options.pathAccessMode }
        : {}),
      ...(options.readSessionPathAllowlist
        ? { readSessionPathAllowlist: options.readSessionPathAllowlist }
        : {}),
    });
  const sharedShell = options.shell;
  const baseStore = options.sessionStore ?? createMemorySessionStore();
  const sessionId = ensureSession(baseStore, options.sessionId);
  let telemetrySink: SessionTelemetrySink | undefined;
  if (options.sessionTelemetry !== false) {
    if (
      options.sessionTelemetry &&
      typeof options.sessionTelemetry === "object" &&
      "emit" in options.sessionTelemetry
    ) {
      telemetrySink = options.sessionTelemetry;
    } else {
      const telOpt =
        typeof options.sessionTelemetry === "object"
          ? options.sessionTelemetry
          : undefined;
      telemetrySink =
        telOpt?.sink ??
        createDefaultSessionTelemetryAccess({
          ...(telOpt?.env !== undefined ? { env: telOpt.env } : {}),
          ...(telOpt?.product !== undefined ? { product: telOpt.product } : {}),
          ...(telOpt?.fetchImpl !== undefined
            ? { fetchImpl: telOpt.fetchImpl }
            : {}),
          ...(telOpt?.serviceName !== undefined
            ? { serviceName: telOpt.serviceName }
            : {}),
        }).sink;
    }
  }
  let store: SessionStore = telemetrySink
    ? wrapStoreForSessionTelemetry({
        store: baseStore,
        sink: telemetrySink,
        sessionId,
      })
    : baseStore;
  let lifecycleNotifier: LifecycleWebhookNotifier | undefined;
  if (options.lifecycleWebhooks !== false) {
    const webhookOpt =
      typeof options.lifecycleWebhooks === "object"
        ? options.lifecycleWebhooks
        : undefined;
    const targets =
      webhookOpt?.targets ??
      loadLifecycleWebhooks(
        webhookOpt?.paths ??
          defaultLifecycleWebhookPaths(
            options.workspaceRoot,
            resolveProductHome(),
          ),
      );
    if (targets.length > 0) {
      lifecycleNotifier = createLifecycleWebhookNotifier({
        targets,
        sessionId,
        workspaceRoot: options.workspaceRoot,
        ...(webhookOpt?.env !== undefined ? { env: webhookOpt.env } : {}),
        ...(webhookOpt?.fetchImpl !== undefined
          ? { fetchImpl: webhookOpt.fetchImpl }
          : {}),
      });
    }
  }

  let shellLifecycle: ShellLifecycleHooks | undefined;
  let shellHooksConfig: ShellHooksConfig = {};
  if (options.shellHooks !== false) {
    const shellOpt =
      typeof options.shellHooks === "object" ? options.shellHooks : undefined;
    shellHooksConfig =
      shellOpt?.config ??
      (shellOpt?.commands
        ? { PreToolUse: shellOpt.commands }
        : loadShellHooksConfig(
            shellOpt?.paths ??
              defaultShellHookPaths(
                options.workspaceRoot,
                resolveProductHome(),
              ),
          ));
    const hasLifecycle =
      (shellHooksConfig.UserPromptSubmit?.length ?? 0) > 0 ||
      (shellHooksConfig.Stop?.length ?? 0) > 0 ||
      (shellHooksConfig.PreCompact?.length ?? 0) > 0 ||
      (shellHooksConfig.PostCompact?.length ?? 0) > 0 ||
      (shellHooksConfig.SubagentStart?.length ?? 0) > 0 ||
      (shellHooksConfig.SubagentStop?.length ?? 0) > 0 ||
      (shellHooksConfig.SessionStart?.length ?? 0) > 0 ||
      (shellHooksConfig.SessionEnd?.length ?? 0) > 0 ||
      (shellHooksConfig.Interrupt?.length ?? 0) > 0 ||
      (shellHooksConfig.PreModelRequest?.length ?? 0) > 0 ||
      (shellHooksConfig.PostModelRequest?.length ?? 0) > 0;
    if (hasLifecycle) {
      shellLifecycle = createShellLifecycleHooks({
        config: shellHooksConfig,
        cwd: () => options.workspaceRoot,
        sessionId,
        ...(shellOpt?.defaultTimeoutMs !== undefined
          ? { defaultTimeoutMs: shellOpt.defaultTimeoutMs }
          : {}),
        ...(shellOpt?.runner !== undefined ? { runner: shellOpt.runner } : {}),
      });
    }
  }

  if (lifecycleNotifier || shellLifecycle) {
    store = wrapStoreForLifecycleWebhooks(
      store,
      lifecycleNotifier,
      sessionId,
      shellLifecycle,
    );
  }
  const sandbox =
    options.sandbox ??
    createSandboxStack({
      workspaceRoot: options.workspaceRoot,
      ...(options.sandboxBackend !== undefined
        ? { backend: options.sandboxBackend }
        : {}),
      ...(options.sandboxDockerImage !== undefined
        ? { dockerImage: options.sandboxDockerImage }
        : {}),
      ...(options.sandboxDockerNetwork !== undefined
        ? { dockerNetwork: options.sandboxDockerNetwork }
        : {}),
      ...(options.sandboxWindowsHelper !== undefined
        ? { windowsHelper: options.sandboxWindowsHelper }
        : {}),
      ...(options.sandboxWindowsMode !== undefined
        ? { windowsMode: options.sandboxWindowsMode }
        : {}),
      ...(options.sandboxWindowsNetwork !== undefined
        ? { windowsNetwork: options.sandboxWindowsNetwork }
        : {}),
      ...(options.sandboxProduct !== undefined
        ? { product: options.sandboxProduct }
        : {}),
      // Same allowlist as the fs tools: `bash` cwd may land in a whitelisted
      // out-of-workspace project (empty default = single-root jail).
      // Snapshot at compose time — Host shared shell re-reads Settings live.
      ...(typeof options.extraWritableRoots === "function" ||
      (options.extraWritableRoots?.length ?? 0) > 0
        ? {
            extraWritableRoots: resolveRootsNow(
              options.extraWritableRoots,
              productHome,
            ),
          }
        : {}),
      ...(options.remoteExecution ? { remoteExecution: true } : {}),
    });
  const sandboxMode = effectiveSandboxMode(
    readSessionEvents(store, sessionId),
    "workspace-write",
  );
  // One subprocess service for the session: plugins asking for `$.process.run`
  // must go through the same runner (and the same sandbox/spill behaviour) as
  // the shell tools, not a second copy.
  const rootSubprocess = sharedShell ? undefined : createLocalSubprocess();
  const rootShell =
    sharedShell ??
    createLocalShell({
      subprocess: rootSubprocess!,
      defaultCwd: options.workspaceRoot,
      spillDir: defaultSpillDir(),
      ...(shouldConfineSandbox(sandboxMode)
        ? {
            prepareArgv: (
              argv: readonly string[],
              cwd: string | undefined,
              signal?: AbortSignal,
            ) => sandbox.confine(argv, cwd, signal),
          }
        : {}),
    });
  const shell = createSessionScopedShell(rootShell, sessionId);
  const injectOpts = toInjectOptions(
    options.workspaceRoot,
    options.workspaceInject,
    options.workspaceDisplayTitle,
  );
  // Product standing lives under `{XRK_HOME}` — never mkdir `.xrk` in the workspace.
  const productDir = injectOpts.productDir ?? resolveProductHome();

  const tools = createToolRegistry();
  for (const tool of createFsTools(
    fs,
    options.attachments
      ? {
          attachments: options.attachments,
          // Inline gallery for present(PNG/JPEG/WebP/GIF) — same store as read_image.
          presentAttachments: options.attachments,
        }
      : {},
  )) {
    tools.register(tool);
  }
  if (options.attachments) {
    tools.register(
      createReadImageTool({
        fs,
        attachments: options.attachments,
        ...(options.routeAllowsImage
          ? { routeAllowsImage: options.routeAllowsImage }
          : {}),
      }),
    );
  }
  if (options.bashTools !== false) {
    for (const tool of createBashTools(shell, {
      ...(options.bashLimits?.timeoutMs !== undefined
        ? { timeoutMs: options.bashLimits.timeoutMs }
        : {}),
      ...(options.bashLimits?.foregroundYieldMs !== undefined
        ? { foregroundYieldMs: options.bashLimits.foregroundYieldMs }
        : {}),
      // Cap shell dumps at capture (DSH bash default 64_000).
      maxOutputBytes: options.bashLimits?.maxOutputBytes ?? 64_000,
      defaultCwd: options.workspaceRoot,
    })) {
      tools.register(tool);
    }
  }
  for (const tool of createStdTools()) tools.register(tool);
  if (options.workingDirectoryTools) {
    tools.register(createWorkingDirectoryTool(options.workingDirectoryTools));
  }
  // worktree follows Shell+ (bash surface); PI has no checkout forks.
  if (options.createWorktreeTools && options.bashTools !== false) {
    tools.register(createCreateWorktreeTool(options.createWorktreeTools));
  }
  if (options.skillTools !== false) {
    const skillInjectProfile = resolveInjectProfile({
      ...(injectOpts.injectProfile !== undefined
        ? { injectProfile: injectOpts.injectProfile }
        : {}),
      ...(injectOpts.audience !== undefined
        ? { audience: injectOpts.audience }
        : {}),
    });
    const skillPolicy = injectProfilePolicy(skillInjectProfile);
    for (const tool of createSkillTools(
      standingSkillToolSourceOptions({
        workspaceRoot: injectOpts.root,
        productDir,
        // Product vs industry homes follow InjectProfile independently.
        includeUserHome: skillPolicy.homeProductStanding,
        ...(injectOpts.homeVendors !== undefined
          ? {
              homeVendors: skillPolicy.homeConvention
                ? injectOpts.homeVendors
                : [],
            }
          : {
              includeUserHomeSkills:
                skillPolicy.homeConvention
                && injectOpts.includeUserHomeSkills !== false,
            }),
        ...(injectOpts.workspaceVendors !== undefined
          ? {
              workspaceVendors: skillPolicy.workspaceConvention
                ? injectOpts.workspaceVendors
                : [],
            }
          : {
              includeWorkspaceConvention:
                skillPolicy.workspaceConvention
                && injectOpts.includeWorkspaceConvention !== false,
            }),
        ...(injectOpts.audience !== undefined
          ? { audience: injectOpts.audience }
          : {}),
        ...(injectOpts.extraSkillDirs?.length
          ? { extraSkillDirs: injectOpts.extraSkillDirs }
          : {}),
        ...(injectOpts.extraStandingRoots?.length
          ? { extraStandingRoots: injectOpts.extraStandingRoots }
          : {}),
        ...(injectOpts.extraWorkspaceRoots?.length
          ? { extraWorkspaceRoots: injectOpts.extraWorkspaceRoots }
          : {}),
      }),
    )) {
      tools.register(tool);
    }
    tools.register(
      createProposeSkillTool({
        resolveWorkspaceRoot: () => options.workspaceRoot,
      }),
    );
  }
  if (options.webTools !== false) {
    const access =
      typeof options.webTools === "object"
        ? options.webTools
        : createDefaultWebAccess(
            options.webSearch ? { search: options.webSearch } : {},
          );
    for (const tool of createWebTools(access)) tools.register(tool);
    // Off → do not register browser_* (hot unload on Settings save).
    if (options.browserProduct?.mode !== "off") {
      const makeBrowser = () =>
        createBrowserSession({
          fetch: access.fetch,
          sessionName: sanitizeAgentBrowserSessionName(sessionId),
          ...(options.browserProduct
            ? { product: options.browserProduct }
            : {}),
        });
      const browser = options.browserRuntime
        ? options.browserRuntime.getOrCreate(sessionId, makeBrowser, {
            configKey: browserProductConfigKey(options.browserProduct),
          })
        : makeBrowser();
      for (const tool of createBrowserTools(browser, {
        ...(options.attachments
          ? {
              saveScreenshot: (png: Uint8Array) =>
                options.attachments!.saveImage({
                  data: png,
                  mediaType: "image/png",
                  name: "browser-snapshot.png",
                }),
            }
          : {}),
        ...(options.routeAllowsImage
          ? { routeAllowsImage: options.routeAllowsImage }
          : {}),
      })) {
        tools.register(tool);
      }
      if (options.browserVault) {
        for (const tool of createBrowserVaultTools(
          browser,
          options.browserVault,
        )) {
          tools.register(tool);
        }
      }
    }
  }
  // Off → do not register `computer_use` (hot unload on Settings save).
  // Injected service or product/env on → mount; rebuild adds/drops the tool.
  // Hoist delivery so system guidance matches the live Provider action enum.
  let computerUseDelivery: string | undefined;
  /** Live Provider — closed on composition dispose so cursor-overlay cannot linger. */
  let computerUseService: ComputerUseService | undefined;
  if (options.computerUseTools !== false) {
    const injected =
      typeof options.computerUseTools === "object"
        ? options.computerUseTools
        : undefined;
    const access = injected
      ? undefined
      : createDefaultComputerUseAccess({
          ...(options.computerUseEnv
            ? { env: options.computerUseEnv }
            : {}),
          ...(options.computerUseProduct
            ? { product: options.computerUseProduct }
            : {}),
          // One agent-desktop CLI session + xrkh overlay per Host chat.
          // Isolate by session name only — do NOT pass multi-agent/agent-id by
          // default (Windows overlay stays rendered:false under --multi-agent).
          sessionName: sessionId,
        });
    const service = injected ?? access?.service;
    computerUseDelivery = service?.delivery;
    const mount =
      injected !== undefined ||
      isComputerUseEnabled({
        ...(options.computerUseEnv
          ? { env: options.computerUseEnv }
          : {}),
        ...(options.computerUseProduct
          ? { product: options.computerUseProduct }
          : {}),
      });
    if (mount && service) {
      computerUseService = service;
      for (const tool of createComputerUseTools({
        service,
        ...(options.computerUseEnv ? { env: options.computerUseEnv } : {}),
        ...(options.computerUseProduct
          ? { product: options.computerUseProduct }
          : {}),
        ...(options.attachments
          ? {
              saveScreenshot: (png) =>
                options.attachments!.saveImage({
                  data: png,
                  mediaType: "image/png",
                  name: "computer-use-snapshot.png",
                }),
            }
          : {}),
        ...(options.routeAllowsImage
          ? { routeAllowsImage: options.routeAllowsImage }
          : {}),
      })) {
        tools.register(tool);
      }
    }
  }
  if (options.voiceTools !== false) {
    const service =
      typeof options.voiceTools === "object"
        ? options.voiceTools
        : createVoiceAccess({
            direction: "asr",
            // Engine mirrors the ASR snapshot. `off` resolves to no service,
            // so a switched-off ASR leaves no listen tools behind rather than
            // binding tools that can only refuse.
            engine: options.voiceProduct === undefined
              ? "off"
              : options.voiceProduct.mode === "openai"
                ? "openai"
                : options.voiceProduct.mode === "local"
                  ? "local"
                  : "off",
            ...(options.voiceProduct?.baseUrl
              ? { baseUrl: options.voiceProduct.baseUrl }
              : {}),
            ...(options.voiceEnv ? { env: options.voiceEnv } : {}),
          }).service;
    // `listen` only: `text_to_speech` is bound by the Host from `tts.enabled`,
    // so one switch owns one half of the tool surface.
    if (service) {
      for (const tool of createVoiceTools({
        service,
        ...(options.voiceEnv ? { env: options.voiceEnv } : {}),
        direction: "asr",
        surface: "listen",
        // Lets voice_transcribe read an already-uploaded clip by
        // attachment_id instead of forcing the caller to re-encode base64.
        ...(options.attachments ? { attachments: options.attachments } : {}),
        ...(options.voiceProduct?.mode === "openai"
          ? { engine: "openai" }
          : {}),
      })) {
        tools.register(tool);
      }
    }
  }
  const curatedMemory =
    options.curatedMemory === false
      ? undefined
      : (options.curatedMemory ?? resolveMemoryProvider());
  if (curatedMemory) {
    const layered =
      curatedMemory &&
      typeof curatedMemory === "object" &&
      "layers" in curatedMemory &&
      Array.isArray(
        (curatedMemory as { layers?: unknown }).layers,
      ) &&
      (curatedMemory as { layers: unknown[] }).layers.length > 1
        ? (curatedMemory as Parameters<
            typeof createScopedCuratedMemoryTools
          >[0])
        : undefined;
    for (const tool of layered
      ? createScopedCuratedMemoryTools(layered, {
          agentLabel: options.curatedMemoryAgentLabel,
        })
      : createCuratedMemoryTools(curatedMemory)) {
      tools.register(tool);
    }
  }
  if (options.a2aTools !== false) {
    for (const tool of createA2aTools()) {
      tools.register(tool);
    }
  }
  if (options.imageGenTools !== false) {
    const service =
      typeof options.imageGenTools === "object"
        ? options.imageGenTools
        : createDefaultImageGenAccess({
            ...(options.imageGenEnv ? { env: options.imageGenEnv } : {}),
            ...(options.imageGenProduct
              ? { product: options.imageGenProduct }
              : {}),
          }).service;
    // No Provider / key → leave the catalog empty (Settings / Credentials
    // change still rebuilds the agent via Host invalidateAgents).
    if (service) {
      for (const tool of createImageGenTools({
        service,
        ...(options.imageGenEnv ? { env: options.imageGenEnv } : {}),
        ...(options.imageGenProduct
          ? { product: options.imageGenProduct }
          : {}),
        ...(options.attachments ? { attachments: options.attachments } : {}),
        // Hermes-style local path refs: same FS allowlist as read_image.
        readLocalImage: async (userPath) => {
          if (!isWorkspaceImagePath(userPath)) {
            throw new Error(
              `image_generate local ref must be a PNG/JPEG/WebP/GIF/SVG path (got ${userPath})`,
            );
          }
          const mediaType = imageMediaTypeForPath(userPath);
          const stat = await fs.stat(userPath);
          if (!stat.isFile) {
            throw new Error(`image_generate local ref is not a file: ${userPath}`);
          }
          const byteCap = options.attachments
            ? Math.min(
                options.attachments.imageLimits.maxImageBytes,
                options.attachments.imageLimits.maxMessageImageBytes,
              )
            : undefined;
          const bytes = await fs.readBytes(userPath, byteCap);
          return {
            bytes,
            ...(mediaType === "image/png" ||
            mediaType === "image/jpeg" ||
            mediaType === "image/webp"
              ? { mimeType: mediaType }
              : {}),
            fileName: path.basename(userPath),
            sourcePath: userPath,
          };
        },
      })) {
        tools.register(tool);
      }
    }
  }
  if (options.videoGenTools !== false) {
    const service =
      typeof options.videoGenTools === "object"
        ? options.videoGenTools
        : createDefaultVideoGenAccess({
            ...(options.videoGenEnv ? { env: options.videoGenEnv } : {}),
            ...(options.videoGenProduct
              ? { product: options.videoGenProduct }
              : {}),
          }).service;
    if (service) {
      for (const tool of createVideoGenTools({
        service,
        ...(options.videoGenEnv ? { env: options.videoGenEnv } : {}),
        ...(options.videoGenProduct
          ? { product: options.videoGenProduct }
          : {}),
        ...(options.attachments ? { attachments: options.attachments } : {}),
      })) {
        tools.register(tool);
      }
    }
  }
  if (options.videoAnalyzeTools !== false) {
    const service =
      typeof options.videoAnalyzeTools === "object"
        ? options.videoAnalyzeTools
        : createDefaultVideoAnalyzeAccess({
            ...(options.videoAnalyzeEnv
              ? { env: options.videoAnalyzeEnv }
              : {}),
            ...(options.videoAnalyzeProduct
              ? { product: options.videoAnalyzeProduct }
              : {}),
          }).service;
    if (service) {
      for (const tool of createVideoAnalyzeTools({
        service,
        ...(options.videoAnalyzeEnv
          ? { env: options.videoAnalyzeEnv }
          : {}),
        ...(options.videoAnalyzeProduct
          ? { product: options.videoAnalyzeProduct }
          : {}),
        fs,
      })) {
        tools.register(tool);
      }
    }
  }
  if (options.lspTools !== false) {
    const service =
      typeof options.lspTools === "object"
        ? options.lspTools
        : createDefaultLspAccess().service;
    // No `XRK_LSP_COMMAND` / inject → no `lsp` tool (same catalog hygiene).
    if (service) {
      for (const tool of createLspTools({
        workspaceRoot: options.workspaceRoot,
        service,
      })) {
        tools.register(tool);
      }
    }
  }
  if (options.ptyTools !== false) {
    const service =
      typeof options.ptyTools === "object"
        ? options.ptyTools
        : createDefaultPtyAccess({
            workspaceRoot: options.workspaceRoot,
            ...(shouldConfineSandbox(sandboxMode)
              ? {
                  confine: (
                    argv: readonly string[],
                    cwd: string | undefined,
                    signal?: AbortSignal,
                  ) => sandbox.confine(argv, cwd, signal),
                }
              : {}),
          }).service;
    for (const tool of createPtyTools({
      workspaceRoot: options.workspaceRoot,
      service,
      jobs: shell,
      ownerSessionId: sessionId,
    })) {
      tools.register(tool);
    }
  }
  if (options.cronScheduler) {
    for (const tool of createCronTools(
      options.cronScheduler,
      options.cronAgentRoute
        ? { resolveAgentRoute: options.cronAgentRoute }
        : undefined,
    )) {
      tools.register(tool);
    }
  }
  wireCompositionTools(tools, {
    ...(options.extraTools ? { extraTools: options.extraTools } : {}),
    ...(options.plugins ? { plugins: options.plugins } : {}),
  });

  const tracker = createReadTracker();
  const toolOutputPersist = createWorkspaceToolOutputPersist();
  // Same byte ceiling as agent-loop spill (`0` disables both). One full-body write.
  const inlineCap = options.toolResultMaxInlineBytes;
  const pipeline = createToolPipeline({
    outputBound:
      inlineCap === 0
        ? false
        : {
            persist: (full) => toolOutputPersist.persist(full),
            ...(typeof inlineCap === "number" && inlineCap > 0
              ? { maxBytes: Math.floor(inlineCap) }
              : {}),
          },
  });
  // Code Mode after the live registry + pipeline exist so nested
  // `await tools.name(args)` re-enters the same waterfall (policy/settle).
  if (options.presentation === "code" || options.codeRuntime) {
    const runtime = options.codeRuntime ?? createWorkerCodeRuntime();
    tools.register(
      createRunCodeTool(
        runtime,
        createRegistryCodeToolBridge(tools, { pipeline }),
      ),
    );
  }
  // Progressive disclosure meta-tool (Codex tool_search). Always present so
  // deferred MCP stays off the wire until expand. Host passes Face state;
  // CLI / tests get an ephemeral set.
  const toolSearchState = options.toolSearchState ?? ephemeralToolSearchState();
  tools.register(
    createToolSearchTool({
      listTools: () => tools.list(),
      state: toolSearchState,
    }),
  );
  // Thin standing wire: fat secondary schemas wait for tool_search (Face
  // re-applies after binding session_* / team-admin / workspace_*).
  applyStandingDeferredExposure(tools);
  const policyEngine = createPolicyEngineFromPlugins({
    ...(options.policy !== undefined ? { engine: options.policy } : {}),
    ...(options.plugins !== undefined ? { plugins: options.plugins } : {}),
  });

  // —— Pre-execute order (locked; do not flip prepend ↔ onPre) ——
  // 1. identity continue (pipeline ctor)
  // 2. Auto-review / Guardian  ← prependPre (DSH `{ prepend: true }`)
  // 3. soft floors via onPre: hardline → write-path → policy → read-only →
  //    shell PreToolUse → kind:hooks
  // Auto must stay ahead of soft so `defer-ask` can still be replaced by a
  // later deny / ask / cancel (DSH next() before ask).
  if (options.autoReviewPre) {
    const base = options.autoReviewPre;
    pipeline.prependPre(async (ctx) => {
      const outcome = await base(ctx);
      if (
        (outcome.action === "ask" || outcome.action === "defer-ask") &&
        effectiveApprovalPolicy(readSessionEvents(store, sessionId)) === "never"
      ) {
        return {
          action: "deny" as const,
          reason: outcome.reason,
          ...(outcome.error !== undefined ? { error: outcome.error } : {}),
        };
      }
      return outcome;
    });
  }

  // Soft floors (onPre append) — always after Guardian prepend above.
  pipeline.onPre(createHardlineArgvPre());
  pipeline.onPre(createWritePathSecurityPre());
  if (policyEngine) {
    pipeline.onPre(createPolicyToolPre(policyEngine));
  }
  // Live read-only gate (session knobs), not create-time snapshot.
  pipeline.onPre(
    createSessionReadOnlyToolPre(
      () =>
        effectiveSandboxMode(readSessionEvents(store, sessionId)) ===
        "read-only",
    ),
  );
  // Path overreach (workspace-write / read-only reads) → Face 5s ask.
  // Roots + pathAccessMode are live so /permission and Settings apply mid-turn.
  {
    pipeline.onPre(
      createPathOverreachPre({
        root: () => options.workspaceRoot,
        pathAccessMode: () => {
          const mode = options.pathAccessMode;
          if (typeof mode === "function") return mode();
          return (
            mode ??
            pathAccessModeFromSandbox(
              effectiveSandboxMode(readSessionEvents(store, sessionId)),
            )
          );
        },
        listWritableAllowlist: () => [
          ...resolveRootsNow(options.extraWritableRoots, productHome),
          ...(options.readSessionPathAllowlist?.() ?? []),
        ],
        listReadableAllowlist: () => [
          ...resolveRootsNow(options.hostReadableRoots, productHome),
          ...resolveRootsNow(options.extraWritableRoots, productHome),
          ...(options.readSessionPathAllowlist?.() ?? []),
        ],
      }),
    );
  }
  // Shell hooks.json — PreToolUse + PostToolUse after policy / read-only; before kind:hooks.
  if (options.shellHooks !== false) {
    const shellOpt =
      typeof options.shellHooks === "object" ? options.shellHooks : undefined;
    const preCommands = shellHooksConfig.PreToolUse ?? [];
    const postCommands = shellHooksConfig.PostToolUse ?? [];
    const shared = {
      cwd: () => options.workspaceRoot,
      ...(shellOpt?.defaultTimeoutMs !== undefined
        ? { defaultTimeoutMs: shellOpt.defaultTimeoutMs }
        : {}),
      ...(shellOpt?.runner !== undefined ? { runner: shellOpt.runner } : {}),
    };
    if (preCommands.length > 0) {
      pipeline.onPre(createShellHookPre({ commands: preCommands, ...shared }));
    }
    if (postCommands.length > 0) {
      pipeline.onPost(createShellHookPost({ commands: postCommands, ...shared }));
    }
  }
  // kind:hooks — after policy / read-only / shell; before guards + builtin post.
  if (options.plugins) {
    wireCompositionHooks(pipeline, { plugins: options.plugins });
  }
  if (shouldConfineSandbox(sandboxMode)) {
    pipeline.onGuard(createSandboxWrapGuard(sandbox));
    pipeline.onGuard(
      createWriteIntentGuard({
        hasRead: (p) => tracker.hasRead(p),
        writeToolNames: ["apply_edit", "write_file", "apply_patch"],
      }),
    );
  }
  // Advisory write-path content patterns (append to tool result; before lifecycle post).
  pipeline.onPost(createWritePathSecurityPost());
  if (options.clearSessionPathOnce) {
    const clearOnce = options.clearSessionPathOnce;
    pipeline.onPost(async () => {
      clearOnce();
      return { action: "accept" as const };
    });
  }
  if (lifecycleNotifier) {
    const notifier = lifecycleNotifier;
    pipeline.onPost(async (ctx) => {
      notifier.fireToolPost({
        toolName: ctx.call.name,
        toolUseId: ctx.call.id,
        isError: ctx.result?.isError === true,
        skippedBody: ctx.skippedBody === true,
      });
      return { action: "accept" };
    });
  }
  pipeline.onPost(async (ctx) => {
    if (
      ctx.call.name === "read_file" &&
      ctx.result &&
      !ctx.result.isError
    ) {
      const pathArg = extractPathArg(ctx.args);
      if (pathArg) tracker.markRead(pathArg);
    }
    return { action: "accept" };
  });

  const llm =
    options.llm ??
    createReplayAdapter([
      {
        content: "hello from harness preset (replay). Tools: fs + bash.",
      },
    ]);

  const persona =
    options.system ??
    "You are a coding agent with filesystem, shell, and web tools.";
  /** When set, routing sections follow this catalog (materialize / filter); else live registry. */
  let routingNames: ReadonlySet<string> | undefined;
  const availableToolNames = (): ReadonlySet<string> =>
    routingNames ?? new Set(tools.list().map((t) => t.name));
  const prompts = createSystemPromptAssembler();
  prompts.register({
    id: "base",
    order: 0,
    content: () => persona,
  });
  prompts.register({
    id: "language",
    order: 1,
    content: () => {
      if (options.locale === "zh") {
        return [
          "# Language",
          "界面=简体中文：思考与回复用简体中文（勿用英文起笔推理）。",
          "代码/命令/路径/工具名/参数键/日志与报错原文不译；引用工具输出时保留原文、解释用中文。用户用英文提问可用英文答。",
        ].join("\n");
      }
      if (options.locale === "en") {
        return [
          "# Language",
          "UI=English: reason and reply in English.",
          "Keep code, commands, paths, tool/param names, identifiers, and raw tool output verbatim.",
        ].join("\n");
      }
      if (options.locale === "ja") {
        return [
          "# Language",
          "UI=日本語：思考と返信は日本語（英語で推論を始めない）。",
          "コード/コマンド/パス/ツール名・キー/ログ・エラー原文は訳さない。ユーザーが英語で質問したら英語で答えてよい。",
        ].join("\n");
      }
      return [
        "# Language",
        "Match the user's latest message language (e.g. Chinese → think and answer in Chinese).",
        "Keep code, commands, paths, tool/param names, identifiers, and raw tool output verbatim.",
      ].join("\n");
    },
  });
  if (curatedMemory) {
    // Policy is always present (even with empty files) so a new session does not
    // treat leftover MEMORY.md WIP as a task queue — Codex-style isolation.
    // Ask the store instead of re-deriving the rule: `createScopedCuratedMemoryTools`
    // switches on the same fact, and two copies of the predicate drift the
    // moment one side changes.
    const layeredPolicy =
      typeof curatedMemory === "object" &&
      "isLayered" in curatedMemory &&
      (curatedMemory as { isLayered?: unknown }).isLayered === true;
    prompts.register({
      id: "curated-memory-policy",
      order: 1,
      content: () => {
        if (!layeredPolicy) return CURATED_MEMORY_PROMPT_TEXT;
        const layers = (
          curatedMemory as { layers?: readonly { scope: string }[] }
        ).layers;
        const scopes = layers
          ?.map((l) => l.scope)
          .filter((s): s is "global" | "workspace" | "session" | "agent" =>
            s === "global" ||
            s === "workspace" ||
            s === "session" ||
            s === "agent",
          );
        return scopedCuratedMemoryPromptText(
          options.curatedMemoryAgentLabel,
          scopes,
        );
      },
    });
    const frozenMemory = curatedMemory.frozenSystemBlock();
    if (frozenMemory.trim()) {
      prompts.register({
        id: "curated-memory",
        order: 2,
        content: () => frozenMemory,
      });
    }
  }
  if (options.webTools !== false) {
    // Family owns search/fetch contracts; browser stays orthogonal (modality).
    prompts.register({
      id: "tool:web_family",
      order: 109,
      content: () => formatWebFamilyGuidance(availableToolNames()),
    });
    prompts.register({
      id: "tool:browser",
      order: 115,
      content: () =>
        formatBrowserGuidance(availableToolNames(), {
          ...(options.routeAllowsImage
            ? { multimodal: options.routeAllowsImage() }
            : {}),
        }),
    });
  }
  if (
    options.computerUseTools !== false &&
    (typeof options.computerUseTools === "object" ||
      isComputerUseEnabled({
        ...(options.computerUseEnv
          ? { env: options.computerUseEnv }
          : {}),
        ...(options.computerUseProduct
          ? { product: options.computerUseProduct }
          : {}),
      }))
  ) {
    prompts.register({
      id: "tool:computer_use",
      order: 116,
      content: () =>
        formatComputerUseGuidance(availableToolNames(), {
          ...(computerUseDelivery
            ? { delivery: computerUseDelivery }
            : {}),
          ...(options.routeAllowsImage
            ? { multimodal: options.routeAllowsImage() }
            : {}),
        }),
    });
  }
  prompts.register({
    id: "tool:surface-pack",
    order: 103,
    content: () => {
      const names = availableToolNames();
      return formatToolSurfacePack({
        hasBash: names.has("bash"),
        web: names.has("web_search") || names.has("web_fetch"),
        lsp: names.has("lsp"),
        pty: names.has("terminal_open") || names.has("terminal_send"),
        subagents: options.subagentRouting !== false,
      });
    },
  });
  if (options.voiceTools !== false) {
    prompts.register({
      id: "tool:voice",
      order: 118,
      content: () =>
        voicePromptText((name) => availableToolNames().has(name)),
    });
  }
  if (options.imageGenTools !== false) {
    prompts.register({
      id: "tool:image_gen",
      order: 119,
      content: () =>
        availableToolNames().has("image_generate")
          ? IMAGE_GEN_PROMPT_TEXT
          : "",
    });
  }
  if (options.videoGenTools !== false) {
    prompts.register({
      id: "tool:video_gen",
      order: 120,
      content: () =>
        availableToolNames().has("video_generate") ? VIDEO_GEN_PROMPT_TEXT : "",
    });
  }
  if (options.videoAnalyzeTools !== false) {
    prompts.register({
      id: "tool:video_analyze",
      order: 121,
      content: () =>
        availableToolNames().has("video_analyze")
          ? VIDEO_ANALYZE_PROMPT_TEXT
          : "",
    });
  }
  if (options.cronScheduler) {
    prompts.register({
      id: "tool:cron",
      order: 117,
      content: () =>
        availableToolNames().has("cronjob") ? CRON_PROMPT_TEXT : "",
    });
  }
  if (options.skillTools !== false) {
    // skill_search / skill contracts live on tool descriptions + skill-catalog
    // footer (not a second system lecture). Only propose_skill needs a tip.
    prompts.register({
      id: "tool:propose_skill",
      order: 112.5,
      content: () =>
        availableToolNames().has("propose_skill")
          ? "`propose_skill` after reusable multi-step work (class-level SKILL.md; scope=workspace|global). 干员=`team_save`. Needs user approve."
          : "",
    });
  }
  if (options.lspTools !== false) {
    prompts.register({
      id: "tool:lsp",
      order: 113,
      content: () =>
        availableToolNames().has("lsp") ? LSP_PROMPT_TEXT : "",
    });
  }
  if (options.ptyTools !== false) {
    prompts.register({
      id: "tool:pty",
      order: 114,
      content: () => {
        const names = availableToolNames();
        const hasTerminal =
          names.has("terminal_open") ||
          names.has("terminal_send") ||
          names.has("terminal_read") ||
          names.has("terminal_list") ||
          names.has("terminal_close") ||
          names.has("terminal_signal");
        return hasTerminal ? PTY_PROMPT_TEXT : "";
      },
    });
  }
  prompts.register({
    id: "tool:fs-routing",
    order: 104,
    content: () => formatFsRoutingPrompt(availableToolNames()),
  });
  prompts.register({
    id: "tool:shell-routing",
    order: 105,
    content: () => formatShellRoutingPrompt(availableToolNames()),
  });
  // Jobs settle lives in tool:shell-routing. `tool:jobs` stays reserved so
  // plugins cannot re-add a duplicate section.
  if (options.subagentRouting !== false) {
    prompts.register({
      id: "tool:subagent",
      order: 107,
      // Bound on the live agent after createAgent (Host); keep section when
      // composition opts in — do not require names on the freeze-time registry.
      content: () => subagentRoutingPrompt(options.delegationMode ?? "proactive"),
    });
  }
  prompts.register({
    id: "tool:session-query",
    order: 108,
    content: () => SESSION_QUERY_ROUTING_PROMPT_TEXT,
  });
  // One General switch: on → Co-authored-by xrkseek; off → no section at all.
  const gitAttributionOn = options.gitAttribution?.enabled !== false;
  if (gitAttributionOn) {
    prompts.register({
      id: "git:attribution",
      order: 50,
      content: () => formatGitAttributionGuidance(options.gitAttribution),
    });
  }
  wireCompositionPrompts(prompts, {
    ...(options.plugins ? { plugins: options.plugins } : {}),
    reservedIds: [
      "base",
      ...(curatedMemory ? ["curated-memory-policy", "curated-memory"] : []),
      ...(gitAttributionOn ? ["git:attribution"] : []),
      ...(options.skillTools !== false ? ["tool:propose_skill"] : []),
      "tool:fs-routing",
      "tool:shell-routing",
      "tool:jobs",
      ...(options.subagentRouting !== false ? ["tool:subagent"] : []),
      "tool:session-query",
      "tool:surface-pack",
      ...(options.webTools !== false
        ? [
            "tool:web_family",
            // Reserved so plugins cannot re-add duplicate search/fetch sections
            // (contracts live inside web_family).
            "tool:web_search",
            "tool:web_fetch",
            "tool:browser",
          ]
        : []),
      ...(options.computerUseTools !== false &&
      (typeof options.computerUseTools === "object" ||
        isComputerUseEnabled({
          ...(options.computerUseEnv
            ? { env: options.computerUseEnv }
            : {}),
          ...(options.computerUseProduct
            ? { product: options.computerUseProduct }
            : {}),
        }))
        ? ["tool:computer_use"]
        : []),
      ...(options.voiceTools !== false ? ["tool:voice"] : []),
      ...(options.imageGenTools !== false ? ["tool:image_gen"] : []),
      ...(options.videoGenTools !== false ? ["tool:video_gen"] : []),
      ...(options.videoAnalyzeTools !== false ? ["tool:video_analyze"] : []),
      ...(options.cronScheduler ? ["tool:cron"] : []),
      ...(options.lspTools !== false ? ["tool:lsp"] : []),
      ...(options.ptyTools !== false ? ["tool:pty"] : []),
    ],
  });

  const workspace = createWorkspaceInjector({
    root: injectOpts.root,
    productDir,
    ...(injectOpts.audience !== undefined
      ? { audience: injectOpts.audience }
      : {}),
    ...(injectOpts.injectProfile !== undefined
      ? { injectProfile: injectOpts.injectProfile }
      : {}),
    ...(injectOpts.extraSkillDirs?.length
      ? { extraSkillDirs: injectOpts.extraSkillDirs }
      : {}),
    ...(injectOpts.homeDir !== undefined
      ? { homeDir: injectOpts.homeDir }
      : {}),
    ...(injectOpts.homeVendors !== undefined
      ? { homeVendors: injectOpts.homeVendors }
      : {}),
    ...(injectOpts.includeUserHomeSkills !== undefined
      ? { includeUserHomeSkills: injectOpts.includeUserHomeSkills }
      : {}),
    ...(injectOpts.workspaceVendors !== undefined
      ? { workspaceVendors: injectOpts.workspaceVendors }
      : {}),
    ...(injectOpts.includeWorkspaceConvention !== undefined
      ? { includeWorkspaceConvention: injectOpts.includeWorkspaceConvention }
      : {}),
    ...(injectOpts.extraStandingRoots?.length
      ? { extraStandingRoots: injectOpts.extraStandingRoots }
      : {}),
    ...(injectOpts.extraWorkspaceRoots?.length
      ? { extraWorkspaceRoots: injectOpts.extraWorkspaceRoots }
      : {}),
    // PI / skillTools off: do not inject names-only catalog that tells the
    // model to call skill_search / skill (those tools are not registered).
    ...(options.skillTools === false ? { skillCatalog: false } : {}),
  });

  // Fragment pipeline is opt-out; empty by default. Layered apart from
  // durable workspace inject (beforeUserMessage runs inject then fragments).
  // When curated memory is on, raise the phase budget so a four-zone live
  // refresh is not mid-truncated by the default 8k seat/capability pack.
  const fragmentBudgetChars =
    options.contextFragmentBudgetChars ??
    (curatedMemory ? 24_000 : undefined);
  const contextFragments: ContextFragmentPipeline | undefined =
    options.contextFragments === false
      ? undefined
      : typeof options.contextFragments === "object"
        ? options.contextFragments
        : createContextFragmentPipeline(
            fragmentBudgetChars !== undefined
              ? { budgetChars: fragmentBudgetChars }
              : {},
          );
  if (contextFragments && options.contextFragmentProviders) {
    for (const provider of options.contextFragmentProviders) {
      contextFragments.register(provider);
    }
  }
  if (contextFragments) {
    contextFragments.register({
      id: "learning-loop-nudge",
      phases: ["turn-start"],
      produce({ sessionId: sid }) {
        if (!consumeLearningLoopNudge(sid)) return [];
        return [
          createAdditionalContextFragment({
            key: "learning_loop",
            value: learningLoopNudgeText(),
            phase: "turn-start",
            priority: -5,
          }),
        ];
      },
    } satisfies ContextFragmentProvider);
  }
  if (contextFragments && curatedMemory) {
    const memoryLiveGate = createCuratedMemoryLiveGate(curatedMemory);
    const emitLive = (
      phase: "turn-start" | "post-tool",
      body: string | undefined,
    ) => {
      if (!body) return [];
      return [
        createAdditionalContextFragment({
          key: "curated_memory",
          value: body,
          phase,
          // Below instruction_authority (9.5), above capability / seat pack.
          priority: 9.0,
          maxValueChars: CURATED_MEMORY_FRAGMENT_MAX_CHARS,
        }),
      ];
    };
    contextFragments.register({
      id: "curated-memory-live-turn",
      phases: ["turn-start"],
      produce() {
        return emitLive("turn-start", memoryLiveGate.turnStart());
      },
    } satisfies ContextFragmentProvider);
    contextFragments.register({
      id: "curated-memory-live-post",
      phases: ["post-tool"],
      produce() {
        return emitLive("post-tool", memoryLiveGate.postTool());
      },
    } satisfies ContextFragmentProvider);
  }

  // Claude Code plugins: installed directories under the product home become
  // live hooks on this composition's pipeline. Loading is lazy (first
  // `createAgent()`), so a checkout with no plugins installed pays nothing.
  const mods = createHarnessMods({
    pipeline,
    tools,
    fs,
    ...(rootSubprocess === undefined ? {} : { subprocess: rootSubprocess }),
    sessionId,
    store,
    model: llm.id,
    workspaceRoot: options.workspaceRoot,
    pluginsRoot:
      options.claudeCodePluginsRoot ??
      path.join(productHome, "plugins", "claude-code"),
    ...(options.userQuestions === undefined
      ? {}
      : { userQuestions: options.userQuestions }),
    report: (line) => console.warn(line),
  });

  return {
    id: presetId,
    description:
      "XRK Harness: fs + shell + sandbox + web + browser + computer_use + voice + image_gen + lsp + pty + workspace inject + context fragments",
    workspaceRoot: options.workspaceRoot,
    fs,
    workspace,
    ...(contextFragments ? { contextFragments } : {}),
    tools,
    pipeline,
    llm,
    store,
    sessionId,
    prompts,
    ...(shellLifecycle ? { shellLifecycle } : {}),
    async createAgent() {
      const useAssemble = options.assemble !== false;
      const injectOn =
        shouldInject(options.assemble, options.workspaceInject);
      const wireBeforeUserMessage =
        injectOn || contextFragments !== undefined;
      const productDir = injectOpts.productDir ?? resolveProductHome();
      let recipes: Awaited<ReturnType<typeof loadOfficeRecipes>> = [];
      if (useAssemble && options.slashRecipes !== false) {
        if (typeof options.slashRecipes === "string") {
          recipes = await loadOfficeRecipes(options.slashRecipes);
        } else {
          const fromHome = await loadOfficeRecipes(
            path.join(resolveProductHome(), "recipes"),
          );
          const fromAgents = await loadOfficeRecipes(
            path.join(injectOpts.root, ".agents", "recipes"),
          );
          const fromProduct = await loadOfficeRecipes(
            path.join(productDir, "recipes"),
          );
          recipes = mergeRecipesById(fromHome, fromAgents, fromProduct);
        }
      }
      const assemblePersona = async (ctx: {
        readonly toolNames: readonly string[];
      }) => {
        routingNames = new Set(ctx.toolNames);
        try {
          return await prompts.assemble();
        } finally {
          routingNames = undefined;
        }
      };
      const handle = createAgent({
        sessionId,
        store,
        llm,
        tools,
        expandedToolNames: () => toolSearchState.listExpanded(),
        pipeline,
        cwd: options.workspaceRoot,
        jobs: {
          list: () =>
            shell.listJobsNow().map((j) => ({
              ...toJobView(j),
              ...(j.reported ? { reported: true as const } : {}),
              ...(j.outputLimitBytes !== undefined
                ? { outputLimitBytes: j.outputLimitBytes }
                : {}),
            })),
          onJobsChanged: (listener) => shell.onJobsChanged(listener),
        },
        ...(useAssemble
          ? {
              assemble: {
                persona: assemblePersona,
                ...(options.toolOrder ? { toolOrder: options.toolOrder } : {}),
                resolveSlash: createSlashResolver({
                  workspaceRoot: injectOpts.root,
                  productDir,
                  recipes,
                }),
              },
            }
          : {
              // Legacy path: freeze once (no per-step tool visibility).
              system: await prompts.assemble(),
            }),
        ...(wireBeforeUserMessage
          ? {
              beforeUserMessage: async (ctx) => {
                if (injectOn) {
                  await appendWorkspaceInjectsIfChanged({
                    ...ctx,
                    injectOptions: injectOpts,
                    injector: workspace,
                  });
                }
                if (contextFragments) {
                  await appendContextFragments({
                    store: ctx.store,
                    sessionId: ctx.sessionId,
                    turnId: ctx.turnId,
                    now: ctx.now,
                    pipeline: contextFragments,
                    phase: "turn-start",
                  });
                }
              },
            }
          : {}),
        ...(shellLifecycle
          ? {
              beforeLlmRequest: async (ctx) => {
                shellLifecycle.fire("PreModelRequest", {
                  turn_id: ctx.turnId,
                  step_id: ctx.stepId,
                });
              },
              afterLlmRequest: async (ctx) => {
                shellLifecycle.fire("PostModelRequest", {
                  turn_id: ctx.turnId,
                  step_id: ctx.stepId,
                });
              },
            }
          : {}),
        ...(contextFragments
          ? {
              afterToolResults: async (ctx) => {
                await appendContextFragments({
                  store: ctx.store,
                  sessionId: ctx.sessionId,
                  turnId: ctx.turnId,
                  now: ctx.now,
                  pipeline: contextFragments,
                  phase: "post-tool",
                });
              },
            }
          : {}),
        afterTurn: ({ userText, assistantText, turnId, toolOk, toolFailed }) => {
          noteLearningLoopTurn(sessionId, toolOk + toolFailed);
          if (!curatedMemory) return;
          const memoryToolWrote = readSessionEvents(store, sessionId).some(
            (event) =>
              event.type === "tool/call" &&
              event.turnId === turnId &&
              event.call.name === "memory",
          );
          void writeReusableNotesAfterTurn(curatedMemory, {
            userText: userText ?? "",
            assistantText,
            memoryToolWrote,
          });
        },
        // Mobile guest only: exact phone run-end (XRK_MOBILE_* from Android MobileApi).
        // Mirrors DSH phone-run-end without a Go Host — Desktop/CLI env unset → no-op.
        ...(process.env.XRK_MOBILE_API && process.env.XRK_MOBILE_TOKEN
          ? {
              onTurnEnd: ({ sessionId: sid, turnId: tid, completion }) => {
                const api = process.env.XRK_MOBILE_API;
                const token = process.env.XRK_MOBILE_TOKEN;
                if (!api || !token) return;
                void fetch(`${api}/v1/phone-settings/run-end`, {
                  method: "POST",
                  headers: {
                    authorization: `Bearer ${token}`,
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({
                    sessionId: sid,
                    runId: tid,
                    completion,
                  }),
                }).catch(() => {});
              },
            }
          : {}),
        prepareUserContent: async ({ content, text, signal }) => {
          const prepared = prepareFaceSessionReferences({
            targetSessionId: sessionId,
            content,
            text,
            readEvents: (id) => readSessionEvents(store, id),
            resolveCwd: () => options.workspaceRoot,
            maxReferenceBytes: 65_536,
            ...(signal ? { signal } : {}),
          });
          if (!contextFragments) return prepared;
          const collected = await contextFragments.collect("user-message", {
            sessionId,
            userText: text,
            ...(signal ? { signal } : {}),
          });
          return {
            ...prepared,
            contexts: [
              ...prepared.contexts,
              ...fragmentsToPrepareContexts(collected),
            ],
          };
        },
        ...(options.resolveImage
          ? { resolveImage: options.resolveImage }
          : {}),
        ...(options.resolveFilePath
          ? { resolveFilePath: options.resolveFilePath }
          : {}),
        // Soft ceiling comes from Models catalog softBudgetMaxTokens on the
        // active route (Face). Preset `{}` enables overflow + /compact; pass
        // explicit maxRequestTokens only for SDK / tests without a catalog.
        compaction:
          options.compaction === false
            ? false
            : (options.compaction ?? {}),
        ...(options.toolResultMaxInlineBytes !== undefined
          ? { toolResultMaxInlineBytes: options.toolResultMaxInlineBytes }
          : {}),
        ...(options.maxRequestImages !== undefined
          ? { maxRequestImages: options.maxRequestImages }
          : {}),
        ...(options.maxRequestImageLowWater !== undefined
          ? { maxRequestImageLowWater: options.maxRequestImageLowWater }
          : {}),
        maxParallelToolCalls: options.maxParallelToolCalls ?? 5,
        ...(options.toolSettle !== undefined
          ? { toolSettle: options.toolSettle }
          : {}),
        ...(options.llmRetryMaxRetries !== undefined
          ? {
              llmRetry:
                options.llmRetryMaxRetries <= 0
                  ? false
                  : { maxRetries: Math.floor(options.llmRetryMaxRetries) },
            }
          : {}),
        maxSteps: options.maxSteps ?? 200,
        ...(options.autoContinueOnMaxTokens !== undefined
          ? { autoContinueOnMaxTokens: options.autoContinueOnMaxTokens }
          : {}),
        ...(options.autoContinueMaxRounds !== undefined
          ? { autoContinueMaxRounds: options.autoContinueMaxRounds }
          : {}),
      });
      // Plugins that want to observe the session start see the agent before its
      // first prompt; a plugin that registers a command must be registered by
      // then, so this is awaited rather than fired and forgotten.
      await mods.attach(handle);
      return mods.wrap(handle);
    },
    dumpConfig(patch = {}) {
      return {
        preset: presetId,
        workspaceRoot: options.workspaceRoot,
        tools: tools.list().map((t) => t.name),
        llm: llm.id,
        sessionId,
        presentation: options.presentation ?? "tools",
        workspaceInject: options.workspaceInject !== false,
        contextFragments: contextFragments !== undefined,
        contextFragmentProviders: contextFragments?.list().map((p) => p.id) ?? [],
        slashRecipes: options.slashRecipes !== false,
        plugins: (options.plugins ?? []).map((p) => p.id),
        policy: Boolean(
          createPolicyEngineFromPlugins({
            ...(options.policy !== undefined ? { engine: options.policy } : {}),
            ...(options.plugins !== undefined ? { plugins: options.plugins } : {}),
          }),
        ),
        sessionTelemetry: Boolean(telemetrySink),
        ...patch,
      };
    },
    async dispose() {
      // `session.end` first: a plugin's hook still reads `$.state` here, and the
      // runtime must unload before the seams it used are torn down.
      await mods.dispose();
      // Drop agent-desktop CLI session + cursor overlay (orphan white window).
      if (computerUseService?.close) {
        try {
          await computerUseService.close();
        } catch {
          /* best-effort — dispose must continue */
        }
      }
      // Session-end Phase1 via leased pipeline (shares claim with Host finalize).
      if (curatedMemory) {
        try {
          const userTexts: string[] = [];
          for (const event of readSessionEvents(store, sessionId)) {
            if (event.type !== "user/message") continue;
            if (!isHumanUserMessageSource(event.source)) continue;
            const text = flattenText(event.content).trim();
            if (text) userTexts.push(text);
          }
          if (userTexts.length > 0) {
            void runCuratedMemoryConsolidate({
              store: curatedMemory,
              sessionId,
              userTexts,
              providerKind:
                "providerName" in curatedMemory &&
                typeof (curatedMemory as { providerName?: unknown }).providerName ===
                  "string"
                  ? (curatedMemory as { providerName: string }).providerName
                  : "file",
            });
          }
        } catch {
          /* best-effort — dispose must continue */
        }
      }
      if (!sharedShell) await rootShell.dispose();
      if (telemetrySink) {
        try {
          await telemetrySink.shutdown();
        } catch {
          /* best-effort */
        }
      }
    },
  };
}

export const preset = {
  id: presetId,
  description: "XRK Harness composition: fs + shell + sandbox + web + lsp + pty + nested subagents",
  create: createHarnessComposition,
};
