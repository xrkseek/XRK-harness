/**
 * DSH-aligned settings namespace schemas + composition bases for Face `settings.describe`.
 */
import Schema from "@xrkseek/schemastery";
import { resolveXrkHome } from "@xrkseek/server-config";
import type { FaceSchemaEnvelope } from "./face-schema.js";
import {
  FACE_LOCALE_SCHEMA,
  FACE_MCP_SCHEMA,
  FACE_ONBOARDING_SCHEMA,
  FACE_PERMISSION_SCHEMA,
  FACE_THEME_SCHEMA,
  FACE_FONT_SIZE_DEFAULT,
} from "./face-schema.js";
import { HOST_CLI_PRESET_IDS } from "./presets-catalog.js";
import {
  MEMBER_COLORS,
  MEMBER_KITS,
  MEMBER_SHAPES,
} from "./agent-roster-store.js";

/** Product home is the default extra-writable root (Settings → Permissions). */
function permissionSettingsBase(): {
  defaultPreset: "workspace-write";
  extraWritableRoots: string[];
} {
  return {
    defaultPreset: "workspace-write",
    extraWritableRoots: [resolveXrkHome()],
  };
}

/** Wire protocols the models settings UI may offer (custom / gateway routes). */
const PI_AI_PROTOCOLS = [
  "openai-chat",
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "gemini-generate",
] as const;

export const DEFAULT_DEEPSEEK_MODELS: ReadonlyArray<{
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly contextWindow: number;
  readonly maxTokens: number;
  /** Soft compact ceiling (orthogonal to contextWindow). */
  readonly softBudgetMaxTokens: number;
  /** Omitted → derived from softBudgetMaxTokens by `resolveSoftBudgetTokens`. */
  readonly softBudgetKeepTokens: number;
  readonly softBudgetBufferTokens: number;
  readonly inputModalities: Array<"text" | "image">;
}> = [
  {
    id: "deepseek-flash",
    name: "DeepSeek-V41-Flash",
    description: "",
    contextWindow: 1_000_000,
    maxTokens: 384_000,
    softBudgetMaxTokens: 350_000,
    softBudgetKeepTokens: 24_000,
    softBudgetBufferTokens: 4_000,
    inputModalities: ["text", "image"],
  },
  {
    id: "deepseek-v4-pro",
    name: "DeepSeek V4 Pro",
    description: "",
    contextWindow: 1_000_000,
    maxTokens: 384_000,
    softBudgetMaxTokens: 350_000,
    softBudgetKeepTokens: 24_000,
    softBudgetBufferTokens: 4_000,
    inputModalities: ["text"],
  },
];

const DeepSeekCatalogModelSchema = Schema.object({
  id: Schema.string().required(),
  name: Schema.string(),
  description: Schema.string(),
  contextWindow: Schema.number().step(1).min(1),
  maxTokens: Schema.number().step(1).min(1),
  /**
   * Soft-budget ceiling; omit → platform default min(window×90%, 350k) when
   * window ≥8k. Runtime / resolve still Codex-clamps to uncapped window×90%.
   * step(1) — Codex 90% yields values like 235929 / 58982; step(1000) blocked
   * every Models mutate (e.g. create provider) once any catalog row stored one.
   */
  softBudgetMaxTokens: Schema.number().step(1).min(1),
  /** Optional overrides; absent → `resolveSoftBudgetTokens` derives them. */
  softBudgetKeepTokens: Schema.number().step(1).min(1),
  softBudgetBufferTokens: Schema.number().step(1).min(0),
  /** Live sessions on this route; omit → agent-loop.maxConcurrentModelSessions. */
  maxConcurrentSessions: Schema.number().step(1).min(1).max(64),
  // Empty = unset (UI treats as text); do not use .min(1) — legacy rows
  // with `[]` must not block unrelated settings.mutate (community LLM sync).
  inputModalities: Schema.array(Schema.union(["text", "image"])),
  /**
   * Optional HTTP(S) proxy for this model only (beats provider `proxy`).
   * Empty / `direct` / `none` → no proxy; omit → inherit provider then env.
   */
  proxy: Schema.string(),
});

const DeepSeekConfig = Schema.object({
  apiKeyEnv: Schema.string().role("credential-ref"),
  baseURL: Schema.string(),
  /** Optional HTTP(S) proxy for every model on this provider (model `proxy` wins). */
  proxy: Schema.string(),
  reasoningEffort: Schema.union(["off", "low", "high", "max"]),
  defaultContextWindow: Schema.number().step(1).min(1),
  maxTokens: Schema.number().step(1).min(1),
  models: Schema.array(DeepSeekCatalogModelSchema).default(
    [...DEFAULT_DEEPSEEK_MODELS] as unknown as Schemastery.TypeT<
      typeof DeepSeekCatalogModelSchema
    >[],
  ),
});

const PiAiProvider = Schema.object({
  apiKeyEnv: Schema.string().role("credential-ref"),
  baseURL: Schema.string(),
  /** Optional HTTP(S) proxy for this provider (per-model `proxy` overrides). */
  proxy: Schema.string(),
  api: Schema.union([...PI_AI_PROTOCOLS]),
  displayName: Schema.string(),
  reasoning: Schema.union([
    "off",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ]),
  headers: Schema.dict(Schema.string()),
  models: Schema.array(
    Schema.object({
      id: Schema.string().required(),
      name: Schema.string(),
      contextWindow: Schema.number().step(1).min(1),
      maxTokens: Schema.number().step(1).min(1),
      // Same as DeepSeek catalog: allow Codex 90% integers (not multiples of 1000).
      softBudgetMaxTokens: Schema.number().step(1).min(1),
      softBudgetKeepTokens: Schema.number().step(1).min(1),
      softBudgetBufferTokens: Schema.number().step(1).min(0),
      maxConcurrentSessions: Schema.number().step(1).min(1).max(64),
      // Same modality toggle the Models → Capacities row edits (DeepSeek catalog too).
      inputModalities: Schema.array(Schema.union(["text", "image"])),
      /** Optional HTTP(S) proxy; beats provider `proxy` when set. */
      proxy: Schema.string(),
      // Community / discover menus (OFM `reasoning.efforts`, DSH dict form).
      reasoning: Schema.object({
        efforts: Schema.array(
          Schema.object({
            id: Schema.string().required(),
            name: Schema.string(),
            description: Schema.string(),
          }),
        ),
        defaultEffort: Schema.string(),
      }),
      reasoningEfforts: Schema.any(),
      defaultReasoningEffort: Schema.string(),
    }),
  ),
});

const PiAiConfig = Schema.object({
  providers: Schema.dict(PiAiProvider),
  /**
   * Settings → Models list order (`llm.providers` ids, including brands like
   * `deepseek-official` that are not under `providers.*`). Unknown ids ignored;
   * missing ids append in discovery order.
   */
  providerOrder: Schema.array(Schema.string()),
});

const AgentDefaultModelConfig = Schema.object({
  provider: Schema.string(),
  model: Schema.string(),
  reasoningEffort: Schema.union([
    "off",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ]),
});

const AgentPresetsConfig = Schema.object({
  default: Schema.union([...HOST_CLI_PRESET_IDS]),
});

/**
 * 向日葵免费车道的出口配置（与其它 LLM 提供方代理分开）。
 *
 * OpenCode 探测级联：**先直连**，0 可用后再试本字段给出的候选代理。
 * 取值：留空 / `auto` = 直连失败后探测本机回环常见口；显式 URL = 直连失败后
 * 用该代理；`off` = 只直连、永不试代理。保存后 Host 热重挂并重新级联探测。
 * Kilo 车道另见 `kiloProxy`（默认直连）。
 */
const SunflowerFreeConfig = Schema.object({
  // Cascade candidate only: probe tries direct first; this value is used when
  // direct yields 0 usable models. empty/auto → loopback discover; off → never.
  openCodeProxy: Schema.string()
    .default("")
    .description(
      "OpenCode egress candidate (direct first). URL, auto, or off. Save re-probes.",
    ),
  kiloProxy: Schema.string()
    .default("")
    .description("Kilo lane proxy (default direct). URL, auto, or off."),
});

const BashConfig = Schema.object({
  /**
   * Shell interpreter. `auto` follows the Host OS (Windows → pwsh, else bash).
   * Explicit `bash` / `cmd` / `pwsh` pins the backend for every command.
   */
  backend: Schema.union(["auto", "bash", "cmd", "pwsh"]).default("auto"),
  /** Hard kill for one foreground command (product default 60s). */
  timeoutMs: Schema.number().step(1).min(1).default(60_000),
  /** Per-stream capture cap (DSH bash-local default 64_000). */
  maxOutputBytes: Schema.number().step(1).min(1).default(64_000),
  /**
   * Foreground bash yield (ms): return early with job id while the process
   * keeps running. Codex unified_exec clamps 250–30_000.
   */
  foregroundYieldMs: Schema.number().step(1).min(250).max(30_000).default(30_000),
});

const AgentLoopConfig = Schema.object({
  /** Cap parallel tool settles in one step. Product default 5. */
  maxParallelToolCalls: Schema.number().step(1).min(1).default(5),
  /** Max LLM steps per user turn (tool rounds). Product default 1000. */
  maxSteps: Schema.number().step(1).min(1).default(1000),
  /**
   * Resume automatically when a model stops at its output token cap.
   * Product default on: a truncated mid-task reply should keep going without
   * a manual nudge (Settings can still turn it off).
   */
  autoContinueOnMaxTokens: Schema.boolean().default(true),
  /** Maximum automatic continuations per turn (independent of maxSteps). */
  autoContinueMaxRounds: Schema.number().step(1).min(1).max(10).default(10),
  /**
   * DSH toolOrder: tool name list with exactly one `' '` rest marker.
   * Empty / omit → lexicographic wire order. Editable via Plugins.
   */
  toolOrder: Schema.array(Schema.string()),
  /**
   * Tool settle mode. `parallel` (default) uses `isConcurrencySafe` barriers;
   * `serial` forces exclusive execution for every call.
   */
  toolSettle: Schema.union(["parallel", "serial"]).default("parallel"),
  /**
   * Max provider retries within one LLM step (`0` disables).
   * Omit → kernel default (30).
   */
  llmRetryMaxRetries: Schema.number().step(1).min(0).default(30),
  /**
   * Soft-budget strategy family (DSH prune→summary posture).
   * Soft ceiling numbers live on Models catalog (`softBudgetMaxTokens`).
   * `prune-summary` (default) · `prune-only` · `summary-only` · `off`.
   */
  compactionStrategy: Schema.union([
    "prune-summary",
    "prune-only",
    "summary-only",
    "off",
  ]).default("prune-summary"),
  /**
   * Soft-budget pre-trigger as percent of softMax (Codex ~90%). Soft ceiling
   * numbers stay on Models; this only advances when auto-compact starts.
   */
  softBudgetTriggerPercent: Schema.number().step(1).min(50).max(100).default(90),
  /**
   * Cap for post-compact `recent` tokens (Codex user-tail budget). Default 20_000.
   */
  compactRecentMaxTokens: Schema.number().step(1_000).min(2_000).default(20_000),
  /**
   * Extra keep-halving passes after the standard two soft-budget summaries.
   */
  softBudgetPeelAttempts: Schema.number().step(1).min(0).max(8).default(3),
  /**
   * Spill plain-text tool results over this UTF-8 byte ceiling (DSH spill-policy).
   * `0` disables spill (not recommended). Default 64_000.
   */
  toolResultMaxInlineBytes: Schema.number().step(1_000).min(0).default(64_000),
  /**
   * Soft count cap for retained request images (high-water). Crossing this
   * drains oldest images down to `maxRequestImageLowWater`. Default 50.
   */
  maxRequestImages: Schema.number().step(1).min(1).max(500).default(50),
  /**
   * Count low-water after a high-water trip: how many newest images stay on
   * the wire. Clamped to `maxRequestImages`. Default 15.
   */
  maxRequestImageLowWater: Schema.number().step(1).min(1).max(500).default(15),
  /**
   * Default max live sessions per provider/model route (parent + subagent
   * count equally). Per-model `maxConcurrentSessions` in the Models catalog
   * overrides this. Routes are independent (A/x ≠ B/x).
   */
  maxConcurrentModelSessions: Schema.number().step(1).min(1).max(64).default(5),
});

/**
 * Desktop shell lifecycle (Codex `prevent_idle_sleep` + turn-complete notify).
 * Electron main acquires a system sleep inhibitor while any session turn runs.
 * The display may still blank; only idle *system* sleep is blocked.
 *
 * Codex does **not** auto-close agents after a fixed idle window; its 5-minute
 * figure is `background_terminal_max_timeout` (poll cap for background PTY).
 * Continuable children stay open until the parent calls `close_agent`.
 */
const DesktopConfig = Schema.object({
  /**
   * Keep the machine awake while a session is running (default off).
   * Desktop only — CLI / headless Hosts ignore this.
   */
  preventIdleSleep: Schema.boolean().default(false),
  /**
   * Fire an OS notification when a background session finishes
   * (Codex `notify` / TUI completion notice). Default on.
   */
  notifyOnComplete: Schema.boolean().default(true),
  /**
   * When to show the completion notification.
   * `unfocused` (default) skips while this window has focus; `always` always fires.
   */
  notifyFocusPolicy: Schema.union(["unfocused", "always"]).default("unfocused"),
});

/**
 * Codex-style git attribution (General). When on, guidance asks the agent to
 * append a fixed `Co-authored-by: xrkseek <…>` trailer. Does **not** change
 * git config or commit Author (stays the human's local identity). Default on.
 */
const GitAttributionConfig = Schema.object({
  enabled: Schema.boolean().default(true),
});

const WebSearchConfig = Schema.object({
  provider: Schema.union([
    "auto",
    "tavily",
    "brave",
    "deepseek",
    "parallel-free",
    "duckduckgo",
  ]),
  region: Schema.string(),
});

/** Session telemetry: Settings SoT; `XRK_TELEMETRY` remains CI bypass. */
const SessionTelemetryConfig = Schema.object({
  mode: Schema.union(["off", "memory", "otlp"]).default("off"),
  /** OTLP/HTTP logs endpoint when mode is `otlp`. */
  endpoint: Schema.string(),
});

/**
 * Exec sandbox backend (Plugins card). Env `XRK_SANDBOX_*` remains CI bypass.
 * Helper path / bins stay env-only (machine-local).
 */
const SandboxConfig = Schema.object({
  backend: Schema.union(["workspace", "docker", "bwrap", "windows"]).default(
    "workspace",
  ),
  dockerImage: Schema.string(),
  dockerNetwork: Schema.union(["none", "bridge"]).default("none"),
  windowsMode: Schema.union([
    "workspace-write",
    "read-only",
    "danger-full-access",
  ]).default("workspace-write"),
});

/**
 * Desktop computer-use (Plugins card). Env `XRK_COMPUTER_USE` remains CI bypass.
 * Background helper path uses Credentials `XRK_COMPUTER_USE_BACKGROUND`.
 * `agent-desktop` shells Vercel Labs agent-desktop (bundled in Desktop Host).
 * `off` unregisters the tool on the next agent rebuild (hot unload).
 */
const ComputerUseConfig = Schema.object({
  // Fresh homes default on (agent-desktop): Desktop Host ships the CLI; AX
  // headless does not steal the mouse until headed=true. Users can still set
  // off from the Plugins card. Env `XRK_COMPUTER_USE` remains the CI bypass.
  mode: Schema.union([
    "off",
    "agent-desktop",
    "uia",
    "background",
  ]).default("agent-desktop"),
});

/**
 * Page-level browser_* (Plugins card): HTTP snapshot, Chrome DevTools, or
 * Vercel Labs `agent-browser` CLI (bundled in Desktop Host).
 * Non-empty `XRK_BROWSER_CDP_URL` / `BROWSER_CDP_URL` remains CI bypass for CDP.
 */
const BrowserConfig = Schema.object({
  /** `off` unregisters browser_* on the next agent rebuild (hot unload). */
  mode: Schema.union(["off", "agent-browser", "http", "cdp"]).default(
    "agent-browser",
  ),
  cdpUrl: Schema.string().default(""),
  /**
   * Show Chromium window when mode is agent-browser (AGENT_BROWSER_HEADED).
   * Default on: watching the page is the usable Desktop path; CI / headless
   * Hosts flip this off (or use HTTP snapshot mode).
   */
  headed: Schema.boolean().default(true),
  /**
   * Which browser to launch when `executablePath` is empty.
   * `auto` (default): system Edge/Chrome first — no download / proxy.
   * `edge` / `chrome`: prefer that family. `bundled`: only `agent-browser install` cache.
   */
  browserBinary: Schema.union(["auto", "edge", "chrome", "bundled"]).default(
    "auto",
  ),
  /**
   * Optional absolute path to a Chromium browser (overrides `browserBinary`).
   * Empty → resolve from `browserBinary` (system Edge/Chrome, or install cache).
   */
  executablePath: Schema.string().default(""),
  /**
   * Extra Chromium launch flags for agent-browser (`--args` / `AGENT_BROWSER_ARGS`).
   * Comma or newline separated. Empty → Host applies a platform default
   * (Windows: `--no-sandbox` so elevated Hosts do not die on DevToolsActivePort).
   */
  chromeArgs: Schema.string().default(""),
  /**
   * Chrome profile name (`Default`, `Profile 1`) or a custom profile directory.
   * Reuses that profile's cookies / login when agent-browser launches Chromium
   * (`--profile` / `AGENT_BROWSER_PROFILE`). Empty = fresh profile per session.
   * Close Chrome first when pointing at a live system profile.
   */
  profile: Schema.string().default(""),
  /**
   * HTTP(S) proxy for agent-browser launches, e.g. `http://127.0.0.1:7897`.
   * Empty = direct (`--proxy` / `AGENT_BROWSER_PROXY`).
   */
  proxy: Schema.string().default(""),
  /**
   * Auto-save / restore cookies + localStorage keyed by the Host session
   * (`--restore`). Keeps login across agent rebuilds without a system profile.
   */
  restore: Schema.boolean().default(true),
  /**
   * Attach to an already-running Chrome (with remote debugging) to reuse its
   * live tabs and auth (`--auto-connect`). Off by default — surprising when
   * Chrome is not listening.
   */
  autoConnect: Schema.boolean().default(false),
  /**
   * Load a saved auth state JSON before first navigation (`--state` /
   * `AGENT_BROWSER_STATE`). Empty = none. Pair with `agent-browser state save`.
   */
  statePath: Schema.string().default(""),
});

/**
 * Host cron ticker master switch (Plugins card).
 * Env `XRK_CRON=0` remains CI bypass (force off).
 */
const CronConfig = Schema.object({
  enabled: Schema.boolean().default(true),
});

/**
 * Speech-to-text (Plugins → ASR card). Env `XRK_VOICE` remains CI bypass.
 * Cloud key via Credentials `XRK_VOICE_OPENAI_KEY` (shared with TTS).
 *
 * `enabled` owns one thing: the composer's dictation seat. Leaving it on says
 * every desktop pointed at this Host may show the mic; `engine` picks what
 * runs behind it — SenseVoice on this Host, or an OpenAI-compatible
 * `/audio/transcriptions` endpoint.
 */
const AsrConfig = Schema.object({
  enabled: Schema.boolean().default(false),
  engine: Schema.union(["local", "openai"]).default("local"),
  baseUrl: Schema.string().default(""),
  /**
   * Optional HTTP(S) proxy for asset downloads, e.g. `http://127.0.0.1:7897`.
   * Empty means direct. This key must stay declared here: `Schema.object`
   * strips undeclared keys, so a field the card saves but the schema omits is
   * silently dropped on write — and the downloader then reads `undefined` and
   * goes direct while the UI still shows the address the user typed.
   */
  downloadProxy: Schema.string().default(""),
});

/**
 * Text-to-speech (Plugins → TTS card). Env `XRK_VOICE` remains CI bypass.
 *
 * `enabled` binds `text_to_speech` on **老板-created** seats only (sidebar /
 * composer — including Minimal / IM when the boss opened them). Seat-opened
 * peers and delegated children never get it, even if the boss later speaks.
 * `engine: edge` speaks through Microsoft's Read Aloud neural voices (free,
 * no key, needs network); `engine: local` uses Host OS voices; `engine: openai`
 * posts to an OpenAI-compatible `/audio/speech` endpoint.
 */
/** Edge Chinese default — keep Settings + engine fallback on the same short name. */
export const TTS_DEFAULT_VOICE_ZH = "zh-CN-XiaoxiaoNeural";
/** Edge English default (Settings `voiceEn`). */
export const TTS_DEFAULT_VOICE_EN = "en-US-AriaNeural";

/**
 * Fill blank Edge voice rows so an older settings.yaml with `voice: ""` still
 * paints 晓晓 / Aria in Settings instead of「引擎默认」. Never clears a pick.
 */
export function normalizeTtsViewValue(
  value: Record<string, unknown>,
): Record<string, unknown> {
  const engine =
    typeof value.engine === "string" && value.engine.trim() !== ""
      ? value.engine.trim()
      : "edge";
  if (engine !== "edge") return value;
  const voice =
    typeof value.voice === "string" ? value.voice.trim() : "";
  const voiceEn =
    typeof value.voiceEn === "string" ? value.voiceEn.trim() : "";
  if (voice !== "" && voiceEn !== "") return value;
  return {
    ...value,
    ...(voice === "" ? { voice: TTS_DEFAULT_VOICE_ZH } : {}),
    ...(voiceEn === "" ? { voiceEn: TTS_DEFAULT_VOICE_EN } : {}),
  };
}

const TtsConfig = Schema.object({
  enabled: Schema.boolean().default(false),
  // `edge` is the default: free Microsoft neural voices over WebSocket, no
  // key and no model download. `local` (OS SAPI / say / espeak-ng) stays as
  // the offline fallback; `openai` remains for a paid endpoint.
  engine: Schema.union(["edge", "local", "openai"]).default("edge"),
  baseUrl: Schema.string().default(""),
  /**
   * Chinese (or default) voice id: an Edge short name, an OS voice name, or a
   * provider voice id. `text_to_speech` uses this row for `zh` clips.
   * Defaults to Edge 晓晓 so Settings never lands on a blank「引擎默认」while
   * English already ships Aria — `local` / `openai` users re-pick.
   */
  voice: Schema.string().default(TTS_DEFAULT_VOICE_ZH),
  /**
   * English voice id, used for `en` clips and for `auto` calls whose text
   * reads as English. Defaults to an Edge English voice so an out-of-the-box
   * Host never reads English with a Chinese mouth; `local` users point it at
   * an installed English voice instead.
   */
  voiceEn: Schema.string().default(TTS_DEFAULT_VOICE_EN),
  /** Spoken language for `text_to_speech`: `auto` sniffs the text. */
  language: Schema.union(["auto", "zh", "en"]).default("auto"),
  /** OpenAI-compatible TTS model; ignored by edge / local. */
  model: Schema.string().default(""),
  /**
   * Optional HTTP(S) CONNECT proxy for Edge WebSocket / OpenAI `/audio/speech`
   * (e.g. `http://127.0.0.1:7897`). Empty = direct. Same honesty rule as ASR
   * `downloadProxy`: must stay declared so Schema.object does not strip it.
   */
  proxy: Schema.string().default(""),
});

/**
 * Image generation (Plugins card). Env `XRK_IMAGE_GEN` remains CI bypass.
 * Keys via Credentials: openai · fal · xai · openrouter · deepinfra · krea · meta-ai.
 */
const ImageGenConfig = Schema.object({
  mode: Schema.union([
    "off",
    "openai",
    "fal",
    "xai",
    "openrouter",
    "deepinfra",
    "krea",
    "meta-ai",
  ]).default("off"),
  baseUrl: Schema.string().default(""),
  model: Schema.string().default(""),
});

/**
 * Video generation (Plugins card). Env `XRK_VIDEO_GEN` remains CI bypass.
 * Keys via Credentials: openai · fal · xai · openrouter · deepinfra.
 */
const VideoGenConfig = Schema.object({
  mode: Schema.union([
    "off",
    "openai",
    "fal",
    "xai",
    "openrouter",
    "deepinfra",
  ]).default("off"),
  baseUrl: Schema.string().default(""),
  model: Schema.string().default(""),
});

/**
 * Video analysis / understanding (Plugins card). Env `XRK_VIDEO_ANALYZE` remains CI bypass.
 * API key via Credentials `XRK_VIDEO_ANALYZE_OPENAI_KEY`. Distinct from browser_vision.
 */
const VideoAnalyzeConfig = Schema.object({
  mode: Schema.union(["off", "openai"]).default("off"),
  baseUrl: Schema.string().default(""),
  model: Schema.string().default(""),
});

/**
 * Curated MEMORY.md / USER.md (Plugins card).
 * Env `XRK_CURATED_MEMORY=0` remains CI bypass (force off).
 */
const CuratedMemoryConfig = Schema.object({
  enabled: Schema.boolean().default(true),
  /**
   * Session-end Phase2 LLM extract into MEMORY.md (needs a resolvable session LLM).
   * Env `XRK_CURATED_MEMORY_PHASE2=1` also enables.
   */
  phase2Llm: Schema.boolean().default(false),
  /**
   * Per-zone char cap for MEMORY.md (each of the four zones counts on its own).
   * Applies to sessions built after the change; existing frozen blocks keep
   * the cap they were built with.
   */
  memoryLimit: Schema.number().step(100).min(200).max(20000).default(2200),
  /**
   * Per-zone char cap for USER.md (who-the-user-is profile).
   * Step is 25 (not 100): the shipped default 1375 must remain schema-valid —
   * a step-100 default would make schemastery reject the section and the
   * Plugins card would stay `available: false` forever.
   */
  userLimit: Schema.number().step(25).min(200).max(20000).default(1375),
});

/**
 * A2A inbound public routes (Plugins card).
 * Non-empty `XRK_A2A_INBOUND` remains CI bypass (`0` force off).
 * Agent Card + message/send (+ tasks get/list/cancel). No SSE / push / subscribe.
 */
const A2aInboundConfig = Schema.object({
  /** Enable Agent Card + POST /a2a message/send (Face session inject). */
  enabled: Schema.boolean().default(false),
  /** Pin Face session id; empty → a2a-<contextId>. */
  sessionId: Schema.string().default(""),
  /** Wait for assistant body (ms); 0 = default 120000. */
  timeoutMs: Schema.number().step(1000).min(0).max(600_000).default(0),
});

/**
 * Auto-review HTTP classifier (Plugins → Advanced).
 * Token via Credentials `XRK_AUTO_REVIEW_CLASSIFIER_TOKEN`.
 * Non-empty `XRK_AUTO_REVIEW_CLASSIFIER_URL` remains CI bypass.
 */
const AutoReviewConfig = Schema.object({
  /**
   * Process master switch. Tool pre still requires session permission Auto.
   * Both gates must pass before classify runs.
   */
  enabled: Schema.boolean().default(false),
  /**
   * POST endpoint for verdict JSON. Empty → session-llm when Host has a model,
   * else local heuristic. Env `XRK_AUTO_REVIEW_CLASSIFIER_URL` bypasses.
   */
  classifierUrl: Schema.string().default(""),
});

/**
 * External vector memory sidecar (Plugins → Advanced).
 * Token via Credentials `XRK_MEMORY_EMBED_TOKEN`.
 * Non-empty `XRK_MEMORY_EMBED_URL` remains CI bypass.
 */
const MemoryEmbedConfig = Schema.object({
  /** HTTP base for sidecar /search · /health; empty = embedded host only. */
  url: Schema.string().default(""),
  /** Optional collection / index name passed to sidecar /search. */
  collection: Schema.string().default(""),
  /** OpenAI-compatible embeddings base (…/v1 or …/v1/embeddings). */
  embeddingsUrl: Schema.string().default(""),
  /** Embeddings model id (default text-embedding-3-small when URL set via env). */
  embeddingsModel: Schema.string().default(""),
});

/**
 * External subagent runtimes (Plugins card): ACP / Codex app-server / Claude Code.
 * Non-empty `XRK_ACP_AGENT` / `XRK_CODEX_APP_SERVER` / `XRK_CLAUDE_CODE` remain CI bypass.
 */
const ExternalAgentConfig = Schema.object({
  /** Spawn command for `runtime=acp` (e.g. `xrkh acp`). Empty = require env. */
  acpAgent: Schema.string().default(""),
  /** Spawn command for `runtime=app-server` (default `codex app-server` when empty). */
  codexAppServer: Schema.string().default(""),
  /** Spawn command for `runtime=claude-code` (default `claude` when empty; Host adds `-p`). */
  claudeCode: Schema.string().default(""),
});

export const DEFAULT_WORKSPACE_INJECT_MAX_CHARS = 32_000;

const HOME_VENDOR_UNION = Schema.union(["agents", "claude", "codex"]);
const WORKSPACE_VENDOR_UNION = Schema.union([
  "agents",
  "claude",
  "codex",
  "cursor",
  "github",
]);

const WorkspaceInjectConfig = Schema.object({
  /** Total character budget for rules + skills catalog inject (per turn). */
  injectMaxChars: Schema.number()
    .step(1000)
    .min(4_000)
    .max(128_000)
    .default(DEFAULT_WORKSPACE_INJECT_MAX_CHARS),
  /**
   * Industry OS-home convention vendors to inject (instructions + skills).
   * Always under OS home; never remapped by `XRK_HOME`. Default all three.
   * Explicit empty = none. AND’d with InjectProfile.homeConvention.
   */
  homeVendors: Schema.array(HOME_VENDOR_UNION).default([
    "agents",
    "claude",
    "codex",
  ]),
  /**
   * Workspace convention vendors. Default all five. Does **not** gate
   * `{workspace}/.xrk/` or root `AGENTS.md`. Explicit empty = none.
   */
  workspaceVendors: Schema.array(WORKSPACE_VENDOR_UNION).default([
    "agents",
    "claude",
    "codex",
    "cursor",
    "github",
  ]),
  /**
   * Extra standing roots (same shape as `.xrk`). `scope: home` → under OS
   * home; `scope: workspace` → under the project. Relative path only.
   */
  extraStandingRoots: Schema.array(
    Schema.object({
      scope: Schema.union(["home", "workspace"]).required(),
      path: Schema.string().required(),
    }),
  ).default([]),
  /**
   * @deprecated Prefer {@link extraStandingRoots} with `scope: 'workspace'`.
   * Still read and merged for older Settings files.
   */
  extraWorkspaceRoots: Schema.array(Schema.string()).default([]),
});

/**
 * workspace_list 活跃窗。默认只回活跃画布；模型用 includeInactive / query 找休眠。
 * Active window for workspace_list. Default hides dormant; AI finds via includeInactive / query.
 */
const WorkspaceDiscoveryConfig = Schema.object({
  /** 距上次提问/触碰仍算活跃的小时数（向阳/IM/当前画布始终钉住）。Hours since last prompt/touch → still active (Xiangyang/IM/current always pinned). */
  activeWindowHours: Schema.number().step(1).min(1).max(8760).default(168),
  /** 未开 includeInactive 时最多返回几条。Cap when includeInactive is off. */
  maxActiveItems: Schema.number().step(1).min(1).max(100).default(16),
  /** 含休眠（includeInactive / query）时的硬上限。Hard cap when listing dormant / query hits. */
  maxListItems: Schema.number().step(1).min(1).max(200).default(40),
  /** session_search: rank same-workspace hits first (still includes others). */
  preferSameWorkspace: Schema.boolean().default(true),
  /** session_search / peer tools: when false, peer discovery returns empty. */
  peerSessionDiscovery: Schema.boolean().default(true),
  /** Child squad board + thread_message: same-delegator siblings see each other; none = parent-only. */
  siblingScope: Schema.union(["same-delegator", "none"]).default("same-delegator"),
  /** team_graph view: clamp delegate BFS depth (root=0; 1 = direct children only). */
  maxDepth: Schema.number().step(1).min(1).max(3).default(1),
});

const UiConversationConfig = Schema.object({
  busyEnter: Schema.union(["queue", "steer"]).default("queue"),
  toolsDefaultExpanded: Schema.boolean().default(false),
  /**
   * How much of a settled Turn's process run the transcript keeps visible.
   * Client Settings row + `ui-conversation` scope; Host does not remount Agents.
   * Retired `compact` is rewritten to `standard` on Face mutate (not in the
   * wire union — client schema-form cannot rehydrate Schema.transform).
   */
  transcriptView: Schema.union([
    "standard",
    "detailed",
    "verbose",
  ]).default("standard"),
});

const DEFAULT_BOSS_STATUS_PRESETS_JSON = JSON.stringify([
  "摸鱼中",
  "认真打工",
  "开会中",
  "咖啡续命",
  "别催我",
  "灵感来了",
  "等回复",
  "深潜 debug",
]);

/** Companion body shape + named palette in session header / Status rail (client ui-plan). */
const UiPresenceConfig = Schema.object({
  /** When false, hide the ball; chat / Status / tools keep working. */
  enabled: Schema.boolean().default(true),
  shape: Schema.union([...MEMBER_SHAPES]).default("blob"),
  color: Schema.union([...MEMBER_COLORS]).default("cream"),
  kit: Schema.union([...MEMBER_KITS]).default("none"),
  kitHat: Schema.string().default("none"),
  kitGlasses: Schema.string().default("none"),
  kitHeld: Schema.string().default("none"),
  overlayHat: Schema.string().default(""),
  overlayGlasses: Schema.string().default(""),
  overlayHeld: Schema.string().default(""),
  stickers: Schema.string().default("[]"),
  /** Operator (Boss) work mood — emotion-ball id shown on Overview left seat. */
  moodId: Schema.string().default("16"),
  /** Free-text status under the Boss ball (e.g. 摸鱼中). */
  statusLine: Schema.string().default(""),
  /** Optional Boss call-name for `<seat_identity>` (e.g. 阿凯). */
  bossNickname: Schema.string().default(""),
  /**
   * Per-channel-desk 外包负责人 nick + look (JSON map keyed by workspaceId).
   * Edited in Team roster · channel lane.
   */
  channelLeads: Schema.string().default("{}"),
  moodAt: Schema.number().default(0),
  /** JSON string[] of tip chips; edited in Plugins → 表情球. */
  statusPresets: Schema.string().default(DEFAULT_BOSS_STATUS_PRESETS_JSON),
  /**
   * Seat titles (独立于表情球外观开关). Preset id + four editable strings;
   * empty custom fields fall back to the preset.
   */
  titleScheme: Schema.union([
    "office",
    "corp",
    "crew",
    "guild",
  ] as const).default("office"),
  /** Empty = follow titleScheme × UI locale; non-empty = free-form any language. */
  titleBoss: Schema.string().default(""),
  titleManager: Schema.string().default(""),
  titleAgent: Schema.string().default(""),
  titleOutsource: Schema.string().default(""),
});

/**
 * Settings base for `llm-pi-ai`: zero-config routes only.
 * Registry brands surface via `llm.providers` as the Settings add directory.
 */
function buildPiAiCatalogBase(): Record<string, unknown> {
  // 出厂不带任何 provider profile：模型列表默认只显示随产品内置的免费车道。
  // Ollama / DeepSeek 等仍在 Registry 里，用户可在 Settings → 模型 手动添加。
  return { providers: {} };
}

export interface FaceSettingsNamespaceSpec {
  readonly ns: string;
  readonly schema: FaceSchemaEnvelope | ReturnType<(typeof Schema)["object"]>;
  readonly base: Record<string, unknown>;
  readonly applies: "live" | "restart";
}

function schemasteryJson(
  schema: ReturnType<(typeof Schema)["object"]>,
): unknown {
  return JSON.parse(JSON.stringify(schema.toJSON()));
}

export const FACE_PRODUCT_SETTINGS_NAMESPACES: readonly FaceSettingsNamespaceSpec[] =
  [
    {
      ns: "ui-onboarding",
      schema: FACE_ONBOARDING_SCHEMA,
      base: {},
      applies: "live",
    },
    {
      ns: "locale",
      schema: FACE_LOCALE_SCHEMA,
      // `system` → follow OS / browser; never force English on fresh installs.
      base: { preference: "system" },
      applies: "live",
    },
    {
      ns: "ui-theme",
      schema: FACE_THEME_SCHEMA,
      base: { preference: "system", fontSize: FACE_FONT_SIZE_DEFAULT },
      applies: "live",
    },
    {
      ns: "ui-presence",
      schema: schemasteryJson(UiPresenceConfig) as FaceSchemaEnvelope,
      base: {
        enabled: true,
        shape: "blob",
        color: "cream",
        kit: "none",
        kitHat: "none",
        kitGlasses: "none",
        kitHeld: "none",
        overlayHat: "",
        overlayGlasses: "",
        overlayHeld: "",
        stickers: "[]",
        moodId: "16",
        statusLine: "",
        bossNickname: "",
        channelLeads: "{}",
        moodAt: 0,
        statusPresets: DEFAULT_BOSS_STATUS_PRESETS_JSON,
        titleScheme: "office",
        titleBoss: "",
        titleManager: "",
        titleAgent: "",
        titleOutsource: "",
      },
      applies: "live",
    },
    {
      ns: "permission",
      schema: FACE_PERMISSION_SCHEMA,
      // Lazy: module-load would freeze ambient XRK_HOME and miss Face test /
      // Desktop relocated harness homes.
      get base(): Record<string, unknown> {
        return permissionSettingsBase();
      },
      applies: "live",
    },
    {
      ns: "agent-default-model",
      schema: schemasteryJson(AgentDefaultModelConfig) as FaceSchemaEnvelope,
      // 出厂不写死某家 provider：留空后 `resolveSessionModelSelection` 取模型
      // 目录首项（目录只收「路由可用」的 provider），用户显式选过则以用户为准。
      base: {},
      applies: "live",
    },
    {
      // Host 若接线 `syncSunflowerFree`，保存后热重挂 sidecar + 重探（live）；
      // 未接线时仍提示 restart。
      ns: "sunflower-free",
      schema: schemasteryJson(SunflowerFreeConfig) as FaceSchemaEnvelope,
      base: { openCodeProxy: "", kiloProxy: "" },
      applies: "live",
    },
    {
      ns: "agent-presets",
      schema: schemasteryJson(AgentPresetsConfig) as FaceSchemaEnvelope,
      base: { default: "harness" },
      applies: "live",
    },
    {
      ns: "llm-deepseek",
      schema: schemasteryJson(DeepSeekConfig) as FaceSchemaEnvelope,
      base: {
        apiKeyEnv: "DEEPSEEK_API_KEY",
        baseURL: "https://api.deepseek.com",
        defaultContextWindow: 1_000_000,
        maxTokens: 384_000,
        models: [...DEFAULT_DEEPSEEK_MODELS],
      },
      applies: "live",
    },
    {
      ns: "llm-pi-ai",
      schema: schemasteryJson(PiAiConfig) as FaceSchemaEnvelope,
      base: buildPiAiCatalogBase(),
      applies: "live",
    },
    {
      ns: "bash",
      schema: schemasteryJson(BashConfig) as FaceSchemaEnvelope,
      base: {
        backend: "auto",
        timeoutMs: 60_000,
        maxOutputBytes: 64_000,
        foregroundYieldMs: 30_000,
      },
      applies: "live",
    },
    {
      ns: "agent-loop",
      schema: schemasteryJson(AgentLoopConfig) as FaceSchemaEnvelope,
      base: {
        maxParallelToolCalls: 5,
        maxSteps: 1000,
        autoContinueOnMaxTokens: true,
        autoContinueMaxRounds: 10,
        toolSettle: "parallel",
        llmRetryMaxRetries: 30,
        compactionStrategy: "prune-summary",
        softBudgetTriggerPercent: 90,
        compactRecentMaxTokens: 20_000,
        softBudgetPeelAttempts: 3,
        toolResultMaxInlineBytes: 64_000,
        maxRequestImages: 50,
        maxRequestImageLowWater: 15,
        maxConcurrentModelSessions: 5,
      },
      applies: "live",
    },
    {
      ns: "web-search",
      schema: schemasteryJson(WebSearchConfig) as FaceSchemaEnvelope,
      base: { provider: "auto" },
      applies: "live",
    },
    {
      ns: "session-telemetry",
      schema: schemasteryJson(SessionTelemetryConfig) as FaceSchemaEnvelope,
      base: { mode: "off" },
      // Sink wraps the store at composition create; Host restart picks up changes.
      applies: "restart",
    },
    {
      ns: "sandbox",
      schema: schemasteryJson(SandboxConfig) as FaceSchemaEnvelope,
      base: {
        backend: "workspace",
        dockerNetwork: "none",
        windowsMode: "workspace-write",
      },
      // createSandboxStack + wrap-guard rebuild on agent invalidate.
      applies: "live",
    },
    {
      ns: "computer-use",
      schema: schemasteryJson(ComputerUseConfig) as FaceSchemaEnvelope,
      base: { mode: "agent-desktop" },
      // Provider rebuilds with tools on agent invalidate.
      applies: "live",
    },
    {
      ns: "browser",
      schema: schemasteryJson(BrowserConfig) as FaceSchemaEnvelope,
      base: {
        mode: "agent-browser",
        cdpUrl: "",
        headed: true,
        browserBinary: "auto",
        executablePath: "",
        chromeArgs: "",
        profile: "",
        proxy: "",
        restore: true,
        autoConnect: false,
        statePath: "",
      },
      // createBrowserSession rebuilds on agent invalidate.
      applies: "live",
    },
    {
      ns: "cron",
      schema: schemasteryJson(CronConfig) as FaceSchemaEnvelope,
      base: { enabled: true },
      // Host start/stop ticker + invalidateAgents for cronjob tool.
      applies: "live",
    },
    {
      ns: "asr",
      schema: schemasteryJson(AsrConfig) as FaceSchemaEnvelope,
      base: { enabled: false, engine: "local", baseUrl: "" },
      applies: "live",
    },
    {
      ns: "tts",
      schema: schemasteryJson(TtsConfig) as FaceSchemaEnvelope,
      base: {
        enabled: false,
        engine: "edge",
        baseUrl: "",
        voice: TTS_DEFAULT_VOICE_ZH,
        voiceEn: TTS_DEFAULT_VOICE_EN,
        language: "auto",
        model: "",
        proxy: "",
      },
      applies: "live",
    },
    {
      ns: "image-gen",
      schema: schemasteryJson(ImageGenConfig) as FaceSchemaEnvelope,
      base: { mode: "off", baseUrl: "", model: "" },
      applies: "live",
    },
    {
      ns: "video-gen",
      schema: schemasteryJson(VideoGenConfig) as FaceSchemaEnvelope,
      base: { mode: "off", baseUrl: "", model: "" },
      applies: "live",
    },
    {
      ns: "video-analyze",
      schema: schemasteryJson(VideoAnalyzeConfig) as FaceSchemaEnvelope,
      base: { mode: "off", baseUrl: "", model: "" },
      applies: "live",
    },
    {
      ns: "curated-memory",
      schema: schemasteryJson(CuratedMemoryConfig) as FaceSchemaEnvelope,
      // Keep base in sync with Schema defaults — incomplete base + step-invalid
      // defaults made the client schema-decode fail and hid the Plugins card.
      base: {
        enabled: true,
        phase2Llm: false,
        memoryLimit: 2200,
        userLimit: 1375,
      },
      // enabled: next idle agent rebuild adds/drops the tool + frozen block.
      // phase2Llm: read at session end; saving this ns still invalidates idle agents.
      applies: "live",
    },
    {
      ns: "a2a-inbound",
      schema: schemasteryJson(A2aInboundConfig) as FaceSchemaEnvelope,
      base: { enabled: false, sessionId: "", timeoutMs: 0 },
      // Public routes re-read product each request (no Host restart).
      applies: "live",
    },
    {
      ns: "auto-review",
      schema: schemasteryJson(AutoReviewConfig) as FaceSchemaEnvelope,
      base: { enabled: false, classifierUrl: "" },
      // Enable + classifier resolve live (Host tool pre + /auto-review/classify).
      applies: "live",
    },
    {
      ns: "memory-embed",
      schema: schemasteryJson(MemoryEmbedConfig) as FaceSchemaEnvelope,
      base: { url: "", collection: "", embeddingsUrl: "", embeddingsModel: "" },
      // Sidecar resolves per embedding.search / status (Host injects product).
      applies: "live",
    },
    {
      ns: "external-agent",
      schema: schemasteryJson(ExternalAgentConfig) as FaceSchemaEnvelope,
      base: { acpAgent: "", codexAppServer: "", claudeCode: "" },
      // Launch command resolves per subagent external turn.
      applies: "live",
    },
    {
      ns: "workspace-inject",
      schema: schemasteryJson(WorkspaceInjectConfig) as FaceSchemaEnvelope,
      base: {
        injectMaxChars: DEFAULT_WORKSPACE_INJECT_MAX_CHARS,
        homeVendors: ["agents", "claude", "codex"],
        workspaceVendors: ["agents", "claude", "codex", "cursor", "github"],
        extraStandingRoots: [],
        extraWorkspaceRoots: [],
      },
      applies: "live",
    },
    {
      ns: "workspace-discovery",
      schema: schemasteryJson(WorkspaceDiscoveryConfig) as FaceSchemaEnvelope,
      base: {
        activeWindowHours: 168,
        maxActiveItems: 16,
        maxListItems: 40,
        preferSameWorkspace: true,
        peerSessionDiscovery: true,
        siblingScope: "same-delegator",
        maxDepth: 1,
      },
      applies: "live",
    },
    {
      ns: "ui-conversation",
      schema: schemasteryJson(UiConversationConfig) as FaceSchemaEnvelope,
      base: {
        busyEnter: "queue",
        toolsDefaultExpanded: false,
        transcriptView: "standard",
      },
      applies: "live",
    },
    {
      ns: "desktop",
      schema: schemasteryJson(DesktopConfig) as FaceSchemaEnvelope,
      base: {
        preventIdleSleep: false,
        notifyOnComplete: true,
        notifyFocusPolicy: "unfocused",
      },
      // Desktop main peeks settings.yaml + renderer IPC; live toggle.
      applies: "live",
    },
    {
      ns: "git-attribution",
      schema: schemasteryJson(GitAttributionConfig) as FaceSchemaEnvelope,
      base: { enabled: true },
      // Prompt guidance re-reads on agent rebuild / next turn.
      applies: "live",
    },
    {
      ns: "mcp",
      schema: FACE_MCP_SCHEMA,
      // Product default: master switch on so pasted servers hot-mount without
      // an extra click. Policy `mcp.connect` is still deny until Host elevates
      // from this flag (or XRK_MCP_ALLOW).
      base: { servers: [], allowConnect: true },
      applies: "live",
    },
  ];

export function schemaEnvelopeOf(
  spec: FaceSettingsNamespaceSpec,
): FaceSchemaEnvelope | unknown {
  return spec.schema;
}
