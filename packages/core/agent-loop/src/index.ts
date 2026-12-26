import { createHash } from "node:crypto";
import { scheduler } from "node:timers/promises";
import { assertModelVisible, assertToolCallsSettled, assertAssistantToolCallAdjacency, deriveMessages, durableModelHistory, ensureDurableImageOffloads, estimateRequestTokens, estimateTokens, flushSession, isStandingPlanMessage, priceCurrentSurfaceWindow, projectedInputPressureTokens, pruneOversizedToolResults, pruneToolResultContent, promotePendingSteers, promotedUserMessageSource, repairOpenTurnEvents, settleDanglingTools, COMPACT_RECENT_MAX_TOKENS, DEFAULT_COMPACTION_KEEP_TOKENS, DEFAULT_MAX_REQUEST_IMAGE_BYTES, DEFAULT_MAX_REQUEST_IMAGES, IMAGE_OFFLOAD_COUNT_LOW_WATER, DEFAULT_SOFT_BUDGET_COMPACT_ATTEMPTS, DEFAULT_SOFT_BUDGET_PEEL_ATTEMPTS, SOFT_BUDGET_COMPACT_TRIGGER_RATIO, deriveAutoCompactMaxTokens, resolveSoftBudgetCeiling, resolveSoftBudgetTriggerTokens, resolveSoftBudgetTokens, resolveCompactionStrategy, type CompactionOptions, type SessionStore, readSessionEvents } from "@xrkseek/core-session";
import {
  assembleThreeLayers,
  isMetadataOnlyUserMessage,
  noteTimeContextInjected,
  parseTimeContextRefreshMs,
  shouldRefreshTimeContext,
  stabilizeToolsForSeries,
  type AssembledRequest,
} from "@xrkseek/core-system-prompt";
import {
  materializeTools,
  type FileDiff,
  type RunToolOutcome,
  type ToolPipeline,
  type ToolRegistry,
} from "@xrkseek/core-tools";
import {
  finalizeLlmChatResponse,
  CONTEXT_WINDOW_EXCEEDED_CODE,
  ContextOverflowError,
  describeUnknownError,
  isContextOverflowError,
  isEmptyResponseError,
  isIncompleteToolCallError,
  isLlmError,
  isProviderFinishError,
  isUnsupportedContentError,
  isUnsupportedReasoningEffortError,
  projectToolDeclarations,
  resolveTurnTraceContext,
  runWithTraceContext,
  type LlmAdapter,
  type LlmChatRequest,
  type LlmChatResponse,
  type ResolvedRetryPolicy,
  type SystemPromptUpdate,
} from "@xrkseek/llm";
import type {
  ChatMessage,
  FileAttachmentRef,
  MessageContent,
  SafetyNoticePayload,
  SessionEvent,
  TokenUsage,
  TurnEndReason,
  UserMessageSource,
} from "@xrkseek/protocol";
import {
  flattenText,
  newUserMessageId,
  parseSessionEvent,
  parseTurnEndCancelCause,
  projectFilesToText,
  projectImagesForTextModel,
  DEFAULT_PLAN_POLICY_SECTION,
  TOOL_EMITTABLE_EVENT_TYPES,
  foldPlanMode,
  pendingPlanTarget,
} from "@xrkseek/protocol";
import { resolveCompactionOptions, runCompaction } from "./compaction.js";
import { maybeAppendRequestHeader } from "./request-header-log.js";
import { boundToolResultContent } from "./tool-result-bound.js";
import { formatAutoContinueOnMaxTokensText } from "./auto-continue.js";
import {
  MAX_STEPS_PROMPT,
  MAX_STEPS_TOOL_DISABLED,
} from "./max-steps.js";
import { settleToolBatch, type ToolSettleMode } from "./settle-batch.js";
import {
  finalizeCancelledTurn,
  isAbortError,
  isAgentCancelCause,
} from "./cancel-finalize.js";
import {
  EMPTY_RESPONSE_FORCE_COMPACT_AFTER,
  invokeLlmWithRetry,
  resolveRetryPolicy,
} from "./llm-retry.js";
import { createDeltaCoalescer } from "./delta-coalesce.js";
import {
  appendWorkspaceChangesFromDiffs,
  fileDiffsFromToolPresenters,
} from "./workspace-changes-emit.js";
import {
  breakSeriesBaseline,
  hydrateSeriesBaselineFromLog,
  recallSeriesBaseline,
  rememberSeriesBaseline,
} from "./series-baseline.js";
import {
  breakToolsBaseline,
  hydrateToolsBaselineFromLog,
  recallToolsBaseline,
  rememberToolsBaseline,
} from "./tools-baseline.js";
import { placeSystemOnWire } from "./place-system-on-wire.js";

/** Context for a turn's persona (tool catalog after materialize / filter). */
export interface AssemblePersonaContext {
  readonly toolNames: readonly string[];
}

export type AssemblePersona =
  | string
  | ((
      ctx: AssemblePersonaContext,
    ) => string | Promise<string>);

export interface AssembleOptions {
  /**
   * Skeleton persona. String is static; function is rebuilt each provider
   * step from the materialized tool catalog (omit empty routing sections for
   * tools absent after filter / agent restriction).
   */
  readonly persona?: AssemblePersona;
  readonly mcpProtocol?: string;
  readonly owner?: string;
  readonly workspaceBlocks?: readonly string[];
  /**
   * Optional DSH `toolOrder` (exactly one `' '` rest). Forwarded to
   * `assembleThreeLayers`; omit → lexicographic tool wire order.
   */
  readonly toolOrder?: readonly string[];
  /** When false, skip three-layer and use legacy system+history. Default true if assemble set. */
  readonly enabled?: boolean;
  /**
   * Expand `/id …` (recipe or skill) before the user message is logged.
   * Return undefined to keep raw text. Typically wired to workspace `createSlashResolver`.
   */
  readonly resolveSlash?: (
    raw: string,
  ) =>
    | {
        readonly userPrompt: string;
        readonly systemExtra?: string;
        readonly recipeId?: string;
      }
    | undefined
    | Promise<
        | {
            readonly userPrompt: string;
            readonly systemExtra?: string;
            readonly recipeId?: string;
          }
        | undefined
      >;
}

async function resolveAssemblePersona(
  persona: AssemblePersona | undefined,
  toolNames: readonly string[],
): Promise<string | undefined> {
  if (persona === undefined) return undefined;
  if (typeof persona === "function") {
    return persona({ toolNames });
  }
  return persona;
}

export interface RunTurnInput {
  readonly sessionId: string;
  readonly userText: string;
  /**
   * Session log content for `user/message` (string or ContentBlock[]).
   * Defaults to `userText`. Images are persisted as refs; text-only routes
   * still store the image block and project stubs only on the LLM wire.
   */
  readonly userContent?: MessageContent;
  /**
   * Durable producer for the opening `user/message`. Prefer the admit's
   * stamped source (seat / handoff / plugin) via `promotedUserMessageSource`.
   * Omit → `{ kind: "user" }` (human UI composer / bare `agent.run({ text })`).
   */
  readonly userMessageSource?: UserMessageSource;
  /**
   * Resolve attachment bytes when user content includes image refs.
   * Required by vision adapters; unused on text-only routes.
   */
  readonly resolveImage?: LlmChatRequest["resolveImage"];
  /**
   * Resolve a durable file attachment to an absolute path the model may
   * `read_file`. When set, agent-loop projects FileBlocks to handle text
   * before every LLM request (via AttachmentStore.fileHostPath).
   */
  readonly resolveFilePath?: (ref: FileAttachmentRef) => string | undefined;
  readonly system?: string;
  readonly assemble?: AssembleOptions;
  readonly store: SessionStore;
  readonly llm: LlmAdapter;
  readonly tools: ToolRegistry;
  /**
   * Session-expanded Deferred tool names for progressive disclosure
   * (`tool_search`). Omit → materialize lists Direct only (Deferred stays
   * off the wire when `tool_search` is absent).
   */
  readonly expandedToolNames?: () => ReadonlySet<string>;
  readonly pipeline?: ToolPipeline;
  readonly signal?: AbortSignal;
  /**
   * Barrier before the first tool settle of this turn (Host workspace
   * snapshot). Runs in parallel with the LLM call when started earlier;
   * awaited only when tools are about to mutate the worktree. No-op when
   * the turn ends without tool calls.
   */
  readonly beforeTools?: () => void | Promise<void>;
  /**
   * After tool/result (+ deferContext) are appended, before `step/end`.
   * Harness uses this to append `post-tool` context fragments (not Auto-review).
   */
  readonly afterToolResults?: (ctx: {
    readonly store: SessionStore;
    readonly sessionId: string;
    readonly turnId: string;
    readonly stepId: string;
    readonly now: () => number;
  }) => void | Promise<void>;
  readonly maxSteps?: number;
  /**
   * Auto-continue on max-tokens truncation: when the model hits its output
   * token cap mid-turn, inject a synthetic `user/message`
   * ({@link AUTO_CONTINUE_ON_MAX_TOKENS_TEXT}) instead of ending the turn with
   * `max-tokens`. Default on at Face (`agent-loop.autoContinueOnMaxTokens`);
   * loop still requires the flag.
   */
  readonly autoContinueOnMaxTokens?: boolean;
  /**
   * Cap on consecutive auto-continues within one turn (default 10). Guards
   * against infinite loop when the provider keeps truncating at its cap.
   */
  readonly autoContinueMaxRounds?: number;
  readonly now?: () => number;
  /**
   * How to settle multiple tool calls in one step.
   * Default `parallel`: call-barrier → concurrent settle → result as each
   * body finishes; next LLM step still waits for the batch.
   * Use `serial` for strict one-at-a-time (e.g. heavy write tools).
   */
  readonly toolSettle?: ToolSettleMode;
  /**
   * Cap concurrent tool settles when `toolSettle` is `parallel`.
   * Face Plugins → Agent loop → `maxParallelToolCalls`.
   */
  readonly maxParallelToolCalls?: number;
  /**
   * Context compaction / overflow recovery (opt-in).
   * Pass `false` or omit to disable. Object enables auto + one overflow retry.
   */
  readonly compaction?: false | CompactionOptions;
  /**
   * Spill plain-text tool results over this UTF-8 ceiling (DSH spill-policy).
   * Omit → 64_000; `0` disables spill. Face: `agent-loop.toolResultMaxInlineBytes`.
   */
  readonly toolResultMaxInlineBytes?: number;
  /**
   * Soft count cap for retained request images (high-water). Omit → 50.
   * Face: `agent-loop.maxRequestImages`.
   */
  readonly maxRequestImages?: number;
  /**
   * Count low-water after a high-water trip (drain floor). Omit → 15.
   * Face: `agent-loop.maxRequestImageLowWater`.
   */
  readonly maxRequestImageLowWater?: number;
  /**
   * Provider request retries within a step (DSH llm-retry).
   * Default: normal mode, max 5, retry everything except the codes in
   * `nonRetryableCodes` (abort / auth / quota / bad request / context
   * overflow / deployment-locked capabilities). Pass `false` to disable.
   */
  readonly llmRetry?: false | Partial<ResolvedRetryPolicy>;
  /**
   * After `turn/start`, before the human `user/message`, append durable
   * context injects (skill catalog / agent-instructions). Presets wire
   * workspace digest checks here — must not put those into system.
   */
  readonly beforeUserMessage?: (ctx: {
    readonly store: SessionStore;
    readonly sessionId: string;
    readonly turnId: string;
    readonly now: () => number;
  }) => void | Promise<void>;
  /**
   * Immediately before each LLM chat/stream call (shell PreModelRequest).
   * Failures are swallowed so a hook cannot abort the turn.
   */
  readonly beforeLlmRequest?: (ctx: {
    readonly sessionId: string;
    readonly turnId: string;
    readonly stepId: string;
  }) => void | Promise<void>;
  /**
   * Immediately after each LLM chat/stream call settles (shell PostModelRequest).
   * Failures are swallowed.
   */
  readonly afterLlmRequest?: (ctx: {
    readonly sessionId: string;
    readonly turnId: string;
    readonly stepId: string;
  }) => void | Promise<void>;
  /**
   * Face cross-session `@session` prepare: rewrite mention tokens and return
   * zero-or-more context rows to append immediately after the human message.
   * Omit → no prepare.
   */
  readonly prepareUserContent?: (ctx: {
    readonly content: MessageContent;
    readonly text: string;
    readonly signal?: AbortSignal;
  }) =>
    | {
        readonly content: MessageContent;
        readonly text: string;
        readonly contexts: readonly {
          readonly content: MessageContent;
          readonly source?: UserMessageSource;
        }[];
      }
    | Promise<{
        readonly content: MessageContent;
        readonly text: string;
        readonly contexts: readonly {
          readonly content: MessageContent;
          readonly source?: UserMessageSource;
        }[];
      }>;
  /**
   * Session working directory for live / turn-end `workspace/changes` summaries.
   * Omit → `process.cwd()`. Face/Host pass the session project root.
   */
  readonly cwd?: string;
  /**
   * After every durable `turn/end` (success / cancel / error). Soft-fail.
   * Mobile phone task isolation uses this as exact host run-end (no Go Host).
   */
  readonly onTurnEnd?: (ctx: {
    readonly sessionId: string;
    readonly turnId: string;
    readonly completion: "completed" | "other" | "unknown";
  }) => void | Promise<void>;
}

export interface RunTurnResult {
  readonly turnId: string;
  readonly assistantText: string;
  readonly steps: number;
  readonly toolOk: number;
  readonly toolFailed: number;
}

async function notifyTurnEnd(
  input: RunTurnInput,
  turnId: string,
  completion: "completed" | "other" | "unknown",
): Promise<void> {
  if (!input.onTurnEnd) return;
  try {
    await input.onTurnEnd({
      sessionId: input.sessionId,
      turnId,
      completion,
    });
  } catch {
    // Soft: phone / webhook listeners must not fail the turn.
  }
}

function id(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

function append(
  store: SessionStore,
  sessionId: string,
  event: SessionEvent,
): void {
  store.append(sessionId, event);
}

/** Commit a queued `/plan` selection before the next request assembly. */
function commitPendingPlanMode(
  store: SessionStore,
  sessionId: string,
  now: () => number,
): void {
  const target = pendingPlanTarget(readSessionEvents(store, sessionId));
  if (target === null) return;
  append(store, sessionId, {
    type: "plan/mode",
    ts: now(),
    active: target,
  });
}

function llmAllowsImage(llm: LlmAdapter): boolean {
  return (llm.inputModalities ?? ["text"]).includes("image");
}

/** True when content carries durable image/file blocks (incl. offloaded images). */
function contentHasAttachmentBlocks(content: MessageContent): boolean {
  if (typeof content === "string") return false;
  return content.some((b) => b.type === "image" || b.type === "file");
}

function toLlmRequest(
  input: RunTurnInput,
  req: {
    messages: ChatMessage[];
    tools: AssembledRequest["tools"];
    toolAdditions?: readonly string[];
  },
): LlmChatRequest {
  let reasoningEffort: string | undefined;
  try {
    reasoningEffort =
      input.llm.ensureRoute?.()?.reasoningEffort ??
      input.llm.peekRoute?.()?.reasoningEffort;
  } catch {
    reasoningEffort = input.llm.peekRoute?.()?.reasoningEffort;
  }
  let messages = projectFilesToText(
    req.messages,
    (ref) => input.resolveFilePath?.(ref),
  );
  // Text-only routes: deterministic placeholders (incl. tool-role images) —
  // do not hard-fail mid-turn after a vision tool already settled.
  if (!llmAllowsImage(input.llm)) {
    messages = projectImagesForTextModel(messages);
  }
  // toolAdditions / deferLoading only when the adapter declared toolUpdate.
  const canToolUpdate = input.llm.toolUpdate !== undefined;
  const additions =
    canToolUpdate && req.toolAdditions?.length
      ? req.toolAdditions
      : undefined;
  const tools = req.tools.length
    ? canToolUpdate
      ? req.tools
      : req.tools.map(({ deferLoading: _d, ...t }) => t)
    : undefined;
  return {
    messages,
    ...(tools ? { tools } : {}),
    ...(additions ? { toolAdditions: additions } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.resolveImage && llmAllowsImage(input.llm)
      ? { resolveImage: input.resolveImage }
      : {}),
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
  };
}

/** Durable request/header tools — capability flags are wire-only. */
function headerToolsFromWire(
  tools: AssembledRequest["tools"],
): AssembledRequest["tools"] {
  return tools.map(({ deferLoading: _d, ...t }) => t);
}

/** Let Face WS Ping fire during a tight reasoning / tool-call delta burst. */
const STREAM_YIELD_INTERVAL_MS = 16;

async function invokeLlm(
  input: RunTurnInput,
  req: { messages: ChatMessage[]; tools: AssembledRequest["tools"] },
  onChunk: (chunk: {
    kind: "text" | "reasoning" | "usage" | "tool-call";
    index: number;
    text: string;
    usage?: TokenUsage;
    toolCallId?: string;
    toolName?: string;
    argumentsDelta?: string;
  }) => void,
  stepMeta?: { readonly turnId: string; readonly stepId: string },
): Promise<LlmChatResponse> {
  const hookCtx =
    stepMeta !== undefined
      ? {
          sessionId: input.sessionId,
          turnId: stepMeta.turnId,
          stepId: stepMeta.stepId,
        }
      : undefined;
  if (hookCtx && input.beforeLlmRequest) {
    try {
      await input.beforeLlmRequest(hookCtx);
    } catch {
      /* fail-open */
    }
  }
  try {
    return await invokeLlmBody(input, req, onChunk);
  } finally {
    if (hookCtx && input.afterLlmRequest) {
      try {
        await input.afterLlmRequest(hookCtx);
      } catch {
        /* fail-open */
      }
    }
  }
}

async function invokeLlmBody(
  input: RunTurnInput,
  req: { messages: ChatMessage[]; tools: AssembledRequest["tools"] },
  onChunk: (chunk: {
    kind: "text" | "reasoning" | "usage" | "tool-call";
    index: number;
    text: string;
    usage?: TokenUsage;
    toolCallId?: string;
    toolName?: string;
    argumentsDelta?: string;
  }) => void,
): Promise<LlmChatResponse> {
  const request = toLlmRequest(input, req);
  // Semantic durability checkpoint (DSH llm/stream): commit request/header,
  // prior tool/result, and any pending chunks before the provider call so a
  // crash cannot leave side-effecting work without a durable prefix.
  flushSession(input.store, input.sessionId);
  if (!input.llm.stream) {
    return finalizeLlmChatResponse(await input.llm.chat(request));
  }
  let content = "";
  let reasoning = "";
  let toolCalls: LlmChatResponse["toolCalls"];
  let usage: TokenUsage | undefined;
  let finishReason: LlmChatResponse["finishReason"];
  let finishError: LlmChatResponse["finishError"];
  let lastYieldAt = 0;
  const live = createDeltaCoalescer(onChunk);
  try {
    for await (const ev of input.llm.stream(request)) {
      if (input.signal?.aborted) {
        throw new DOMException("aborted", "AbortError");
      }
      if (ev.type === "reasoning-delta") {
        if (ev.text) {
          reasoning += ev.text;
          live.push({ kind: "reasoning", index: ev.index, text: ev.text });
        }
      } else if (ev.type === "text-delta") {
        if (ev.text) {
          content += ev.text;
          live.push({ kind: "text", index: ev.index, text: ev.text });
        }
      } else if (ev.type === "tool-call-delta") {
        live.push({
          kind: "tool-call",
          index: ev.index,
          text: ev.argumentsDelta,
          toolCallId: ev.id,
          ...(ev.name ? { toolName: ev.name } : {}),
          argumentsDelta: ev.argumentsDelta,
        });
      } else if (ev.type === "usage") {
        usage = ev.usage;
        live.push({ kind: "usage", index: 0, text: "", usage: ev.usage });
      } else if (ev.type === "done") {
        content = ev.content || content;
        if (ev.reasoning) reasoning = ev.reasoning;
        if (ev.toolCalls) toolCalls = ev.toolCalls;
        if (ev.usage) usage = ev.usage;
        if (ev.finishReason) finishReason = ev.finishReason;
        if (ev.finishError) finishError = ev.finishError;
      }
      const now = performance.now();
      if (now - lastYieldAt >= STREAM_YIELD_INTERVAL_MS) {
        lastYieldAt = now;
        live.flush();
        await scheduler.yield();
      }
    }
  } finally {
    live.flush();
  }
  return finalizeLlmChatResponse({
    content,
    ...(reasoning.trim() ? { reasoning } : {}),
    ...(toolCalls ? { toolCalls } : {}),
    ...(usage ? { usage } : {}),
    ...(finishReason ? { finishReason } : {}),
    ...(finishError ? { finishError } : {}),
  });
}

const SLASH_RECIPE_FRAGMENT_ID = "slash-recipe";

/** Last-wins digest for the slash-recipe context-fragment row. */
function latestSlashRecipeDigest(
  events: readonly SessionEvent[],
): string | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (ev?.type !== "user/message" || !ev.source) continue;
    if (ev.source.kind !== "context-fragment") continue;
    if (ev.source.fragmentId !== SLASH_RECIPE_FRAGMENT_ID) continue;
    if (typeof ev.source.digest === "string" && ev.source.digest.trim()) {
      return ev.source.digest.trim();
    }
    const body =
      typeof ev.content === "string" ? ev.content : flattenText(ev.content);
    return createHash("sha256").update(body, "utf8").digest("hex").slice(0, 16);
  }
  return undefined;
}

async function buildModelRequest(input: {
  events: readonly SessionEvent[];
  sessionId: string;
  system?: string;
  assemble?: AssembleOptions;
  /** Resolved persona for this step (string form of assemble.persona). */
  resolvedPersona?: string;
  tools: { list(): readonly { name: string; description: string; parameters: Record<string, unknown> }[] };
  nowIso: string;
  /** First LLM call in the turn still treats userText as skeleton user. */
  firstStep: boolean;
  userText: string;
  /** Model-declared mode; omit → always lead with system. */
  systemPromptUpdate?: SystemPromptUpdate;
  /** Leading system text retained for the current request series. */
  seriesBaselineSystem?: string;
}): Promise<{
  system?: string;
  messages: ChatMessage[];
  tools: AssembledRequest["tools"];
  seriesBaselineSystem?: string;
}> {
  const derived = deriveMessages(input.events);

  // Lexicographic here; assemble path re-orders via toolOrder when present.
  const toolDefs = [...input.tools.list()]
    .map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const useAssemble = input.assemble && input.assemble.enabled !== false;
  if (!useAssemble) {
    const planExtra = foldPlanMode(input.events)
      ? DEFAULT_PLAN_POLICY_SECTION
      : "";
    const system = [input.system, planExtra].filter((s) => s?.trim()).join("\n\n");
    const placed = placeSystemOnWire({
      systemText: system,
      history: derived,
      ...(input.systemPromptUpdate !== undefined
        ? { systemPromptUpdate: input.systemPromptUpdate }
        : {}),
      ...(input.seriesBaselineSystem !== undefined
        ? { seriesBaselineSystem: input.seriesBaselineSystem }
        : {}),
    });
    // Wire history ≡ log derivation (system lives in header / wire roles only).
    assertModelVisible(input.events, durableModelHistory(placed.messages));
    return {
      ...(system ? { system } : {}),
      messages: placed.messages,
      tools: toolDefs,
      ...(placed.seriesBaselineSystem !== undefined
        ? { seriesBaselineSystem: placed.seriesBaselineSystem }
        : {}),
    };
  }

  // Logged history is source of truth. On the first step, drop a *text-only*
  // trailing user message so three-layer can place it as skeleton user; later
  // steps keep full derived history (tools/results already logged).
  // Image/file blocks (including offloaded images) must stay in history —
  // lifting them into skeletonUser would stringify attachments away and the
  // model would never see the upload.
  //
  // Standing plan is always last for prefix-cache. Peel it before skeleton
  // lift so an open todo list cannot steal the human turn (otherwise
  // CURRENT_MESSAGE + opening clock never attach).
  let history = derived;
  let trailingStandingPlan: ChatMessage | undefined;
  if (history.length > 0) {
    const last = history[history.length - 1];
    if (last && isStandingPlanMessage(last)) {
      trailingStandingPlan = last;
      history = history.slice(0, -1);
    }
  }
  let skeletonText = "";
  if (input.firstStep && history.length > 0) {
    const last = history[history.length - 1];
    if (last?.role === "user" && !contentHasAttachmentBlocks(last.content)) {
      const lastText =
        typeof last.content === "string"
          ? last.content
          : flattenText(last.content);
      if (lastText === input.userText) {
        history = history.slice(0, -1);
        skeletonText = input.userText;
      }
    }
  }

  const planActive = foldPlanMode(input.events);
  const personaText =
    input.resolvedPersona !== undefined
      ? input.resolvedPersona
      : typeof input.assemble?.persona === "string"
        ? input.assemble.persona
        : input.system;
  const nowMs = Date.parse(input.nowIso) || Date.now();
  const timeRefreshMs = parseTimeContextRefreshMs(
    process.env.XRK_TIME_CONTEXT_REFRESH_MS,
  );
  // Opening step always stamps time in the volatile user suffix. Follow-ups
  // refresh via a system workspace block when the interval elapses (DSH
  // time-context refreshIntervalMs; default 60s) so long tool loops still see
  // a clock without rewriting the cached user prefix every step.
  if (input.firstStep && timeRefreshMs >= 0) {
    noteTimeContextInjected(input.sessionId, nowMs);
  }
  const refreshFollowUpTime =
    !input.firstStep &&
    shouldRefreshTimeContext(input.sessionId, nowMs, timeRefreshMs);
  const timeBlock = refreshFollowUpTime
    ? `time: ${input.nowIso}`
    : undefined;
  const assembled = assembleThreeLayers({
    skeletonSystem: {
      ...(personaText !== undefined ? { persona: personaText } : {}),
      ...(input.assemble?.mcpProtocol
        ? { mcpProtocol: input.assemble.mcpProtocol }
        : {}),
    },
    history,
    skeletonUser: { text: skeletonText || "\u200b" },
    volatile: {
      nowIso: input.nowIso,
      sessionId: input.sessionId,
      ...(input.assemble?.owner ? { owner: input.assemble.owner } : {}),
    },
    // Follow-ups: keep conversation prefix byte-stable for provider cache
    // (DSH append-only). Marker + opening clock only on the first step.
    includeCurrentMarker: input.firstStep === true,
    includeVolatileTime: input.firstStep === true,
    tools: toolDefs,
    ...(input.assemble?.toolOrder ? { toolOrder: input.assemble.toolOrder } : {}),
    ...(input.assemble?.workspaceBlocks || planActive || timeBlock
      ? {
          workspaceBlocks: [
            ...(input.assemble?.workspaceBlocks ?? []),
            ...(planActive ? [DEFAULT_PLAN_POLICY_SECTION] : []),
            ...(timeBlock ? [timeBlock] : []),
          ],
        }
      : {}),
  });

  // Invariant: a `user` turn with no human content reads to the model as "the
  // human just spoke", so it never goes on the wire. Assembly already folds the
  // volatile block into the live user turn; this is the same rule enforced at
  // the outbound edge.
  const historyMessages = assembled.messages.filter(
    (m) => !isMetadataOnlyUserMessage(m),
  );

  const placed = placeSystemOnWire({
    systemText: assembled.system,
    history: historyMessages,
    ...(input.systemPromptUpdate !== undefined
      ? { systemPromptUpdate: input.systemPromptUpdate }
      : {}),
    ...(input.seriesBaselineSystem !== undefined
      ? { seriesBaselineSystem: input.seriesBaselineSystem }
      : {}),
  });

  const messages =
    trailingStandingPlan !== undefined
      ? [...placed.messages, trailingStandingPlan]
      : placed.messages;

  return {
    system: assembled.system,
    messages,
    tools: assembled.tools,
    ...(placed.seriesBaselineSystem !== undefined
      ? { seriesBaselineSystem: placed.seriesBaselineSystem }
      : {}),
  };
}

/** Fail closed before every LLM call: settle ids + OpenAI tool-call adjacency. */
function assertReadyForLlm(events: readonly SessionEvent[]): void {
  assertToolCallsSettled(events);
  assertAssistantToolCallAdjacency(deriveMessages(events));
}

/**
 * Turn driver with optional three-layer assemble on the model request path.
 * Session log remains append-only source of truth; volatile user is ephemeral.
 */
export async function runTurn(input: RunTurnInput): Promise<RunTurnResult> {
  // One W3C trace-id for every outbound LLM call in this turn (inherit TRACEPARENT).
  return runWithTraceContext(resolveTurnTraceContext(), () => runTurnBody(input));
}

async function runTurnBody(input: RunTurnInput): Promise<RunTurnResult> {
  const now = input.now ?? Date.now;
  const maxSteps = input.maxSteps ?? 8;
  const turnId = id("turn");
  let assistantText = "";
  let steps = 0;
  let toolOk = 0;
  let toolFailed = 0;
  const compaction = resolveCompactionOptions(input.compaction);
  let overflowRecovered = false;
  // Image offload runs inside buildReq (after this turn's user/message is
  // logged). A turn-start pass here cannot see the new upload yet and only
  // duplicated the first buildReq scan.
  /** Leading system text for in-history KV-cache series (turn + cross-turn). */
  let seriesBaselineSystem: string | undefined = recallSeriesBaseline(
    input.sessionId,
    input.llm,
  );
  if (seriesBaselineSystem === undefined) {
    seriesBaselineSystem = hydrateSeriesBaselineFromLog(
      input.sessionId,
      input.llm,
      readSessionEvents(input.store, input.sessionId),
    );
  }
  /** Ordered tools[] wire (order + schema) for prefix-stable expand. */
  let toolsBaselineWire = recallToolsBaseline(input.sessionId, input.llm);
  if (toolsBaselineWire === undefined) {
    toolsBaselineWire = hydrateToolsBaselineFromLog(
      input.sessionId,
      input.llm,
      readSessionEvents(input.store, input.sessionId),
    );
  }

  let userText = input.userText;
  let userContent: MessageContent = input.userContent ?? input.userText;
  /** Slash recipe body — durable inject (not system) so series-baseline stays stable. */
  let slashRecipe: string | undefined;
  if (input.assemble?.resolveSlash) {
    const resolved = await input.assemble.resolveSlash(userText);
    if (resolved) {
      userText = resolved.userPrompt;
      if (typeof userContent === "string") {
        userContent = userText;
      }
      if (resolved.systemExtra?.trim()) {
        slashRecipe = resolved.systemExtra.trim();
      }
    }
  }

  // Text-only route + image admit: durable `user/message` keeps image refs so
  // the chat UI / edit-resubmit still see the attachment. `toLlmRequest`
  // projects placeholders for the model (same as rebuild-from-events).
  // Do not rewrite `userContent` here — that leaked stubs into the session log.

  // Fail-before-retry: close orphan open turns left by a prior false-idle /
  // crash (every turn/start without turn/end), then settle any dangling tools
  // so the model never sees open tool_calls without results.
  for (const ev of repairOpenTurnEvents(
    readSessionEvents(input.store, input.sessionId),
    now,
  )) {
    append(input.store, input.sessionId, ev);
  }
  const prior = settleDanglingTools(input.store, input.sessionId, { now });
  toolFailed += prior.settled.length;

  append(input.store, input.sessionId, {
    type: "turn/start",
    ts: now(),
    turnId,
  });
  const llmRetryPolicy = resolveRetryPolicy(input.llmRetry);
  const toolMaxRetries =
    llmRetryPolicy === false ? 0 : llmRetryPolicy.maxRetries;
  /** Per-tool FileDiff captures; refreshed into `workspace/changes` as tools settle. */
  const turnFileDiffs: FileDiff[] = [];
  const workspaceCwd = input.cwd ?? process.cwd();
  /** Skip redundant append when the capture set has not grown since the last emit. */
  let lastEmittedDiffCount = -1;
  const emitWorkspaceChanges = (): void => {
    if (turnFileDiffs.length === 0 || turnFileDiffs.length === lastEmittedDiffCount) {
      return;
    }
    if (
      appendWorkspaceChangesFromDiffs({
        store: input.store,
        sessionId: input.sessionId,
        turnId,
        cwd: workspaceCwd,
        diffs: turnFileDiffs,
        now,
      })
    ) {
      lastEmittedDiffCount = turnFileDiffs.length;
    }
  };

  let activeStepId: string | undefined;
  /** Sticky: once any step hits max-tokens, the turn ends that way (DSH). */
  let turnEndReason: TurnEndReason = { kind: "completed" };
  /** Consecutive auto-continues injected this turn (0 when disabled). */
  let autoContinueRounds = 0;
  const autoContinueMaxRounds =
    input.autoContinueMaxRounds ?? 10;

  try {
  if (input.beforeUserMessage) {
    await input.beforeUserMessage({
      store: input.store,
      sessionId: input.sessionId,
      turnId,
      now,
    });
  }

  let preparedContexts: readonly {
    readonly content: MessageContent;
    readonly source?: UserMessageSource;
  }[] = [];
  if (input.prepareUserContent) {
    const prepared = await input.prepareUserContent({
      content: userContent,
      text: userText,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    userContent = prepared.content;
    userText = prepared.text;
    preparedContexts = prepared.contexts;
  }

  // Slash recipe as context inject (DSH: live guidance after cached system
  // prefix). Same fragmentId last-wins — sticky until the next slash recipe
  // replaces it. Digest-gated: identical bodies must not re-append (last-wins
  // would relocate the row and bust the conversation prefix).
  if (slashRecipe) {
    const recipeContent = `## Recipe\n${slashRecipe}`;
    const recipeDigest = createHash("sha256")
      .update(recipeContent, "utf8")
      .digest("hex")
      .slice(0, 16);
    const priorRecipeDigest = latestSlashRecipeDigest(
      readSessionEvents(input.store, input.sessionId),
    );
    if (priorRecipeDigest !== recipeDigest) {
      append(input.store, input.sessionId, {
        type: "user/message",
        ts: now(),
        turnId,
        messageId: newUserMessageId(),
        content: recipeContent,
        source: {
          kind: "context-fragment",
          form: "fragment",
          fragmentId: SLASH_RECIPE_FRAGMENT_ID,
          fragmentKind: "additional_context",
          digest: recipeDigest,
          ...(priorRecipeDigest !== undefined ? { update: true as const } : {}),
        },
      });
    }
  }
  append(input.store, input.sessionId, {
    type: "user/message",
    ts: now(),
    turnId,
    messageId: newUserMessageId(),
    content: userContent,
    source: input.userMessageSource ?? { kind: "user" },
  });
  for (const ctx of preparedContexts) {
    append(input.store, input.sessionId, {
      type: "user/message",
      ts: now(),
      turnId,
      messageId: newUserMessageId(),
      content: ctx.content,
      ...(ctx.source ? { source: ctx.source } : {}),
    });
  }

  while (steps < maxSteps) {
    if (input.signal?.aborted) {
      throw new DOMException("aborted", "AbortError");
    }
    // After the first step's tools settle, claim pending steers (not
    // queues) so the next `chat()` sees them. Skip the opening step —
    // `continueTurn({ text })` must not steal inbox steers into that
    // request. Queues wait for drain idle.
    if (steps > 0) {
      const steered = promotePendingSteers(input.store, input.sessionId, {
        now,
      });
      if (steered) {
        append(input.store, input.sessionId, {
          type: "user/message",
          ts: now(),
          turnId,
          messageId: newUserMessageId(),
          content: steered.content,
          // Keep seat / handoff / plugin tags from the steered admits.
          source:
            promotedUserMessageSource(steered.receipts) ?? { kind: "user" },
        });
      }
    }
    steps += 1;
    commitPendingPlanMode(input.store, input.sessionId, now);
    const stepId = id("step");
    activeStepId = stepId;
    append(input.store, input.sessionId, {
      type: "step/start",
      ts: now(),
      turnId,
      stepId,
    });

    const isLastStep = steps >= maxSteps;
    if (isLastStep) {
      append(input.store, input.sessionId, {
        type: "user/message",
        ts: now(),
        turnId,
        messageId: newUserMessageId(),
        content: MAX_STEPS_PROMPT,
        source: {
          kind: "plugin",
          plugin: "agent-loop",
          form: "notice",
          reason: "max-steps",
        },
      });
    }
    const table = isLastStep
      ? undefined
      : materializeTools(input.tools, {
          ...(input.expandedToolNames
            ? { expandedToolNames: input.expandedToolNames() }
            : {}),
        });
    /**
     * Opening assemble (CURRENT_MESSAGE + volatile time) only on the first
     * buildReq of step 1. Soft-budget / overflow rebuilds within the same step
     * must not re-stamp those markers — they bust the conversation prefix.
     */
    let openingAssemble = steps === 1;
    /** Soft-budget summary rewrote the window — force a request/header rewrite. */
    let forceRequestHeader = false;

    const buildReq = async () => {
      // Oldest-first durable offload (DSH `offloadOldestImages`). Rewriting an
      // early image slot ends conversation KV reuse at that message — accepted
      // cost so the newest read stays visible. Do NOT breakSeriesBaseline /
      // breakToolsBaseline / forceRequestHeader here: DSH only bumps
      // contentGeneration and may log reason:"series" when config is unchanged;
      // wiping system/tools anchors would be an extra cache cliff we refuse.
      ensureDurableImageOffloads(
        input.store,
        input.sessionId,
        DEFAULT_MAX_REQUEST_IMAGE_BYTES,
        now,
        typeof input.maxRequestImages === "number" &&
          Number.isFinite(input.maxRequestImages) &&
          input.maxRequestImages >= 1
          ? Math.floor(input.maxRequestImages)
          : DEFAULT_MAX_REQUEST_IMAGES,
        typeof input.maxRequestImageLowWater === "number" &&
          Number.isFinite(input.maxRequestImageLowWater) &&
          input.maxRequestImageLowWater >= 1
          ? Math.floor(input.maxRequestImageLowWater)
          : IMAGE_OFFLOAD_COUNT_LOW_WATER,
      );
      const toolNames = (table?.list() ?? []).map((t) => t.name);
      const resolvedPersona = input.assemble
        ? await resolveAssemblePersona(input.assemble.persona, toolNames)
        : undefined;
      const built = await buildModelRequest({
        events: readSessionEvents(input.store, input.sessionId),
        sessionId: input.sessionId,
        ...(input.system !== undefined ? { system: input.system } : {}),
        ...(input.assemble ? { assemble: input.assemble } : {}),
        ...(resolvedPersona !== undefined
          ? { resolvedPersona }
          : {}),
        tools: table ?? { list: () => [] },
        nowIso: new Date(now()).toISOString(),
        firstStep: openingAssemble,
        userText,
        ...(input.llm.systemPromptUpdate !== undefined
          ? { systemPromptUpdate: input.llm.systemPromptUpdate }
          : {}),
        ...(seriesBaselineSystem !== undefined
          ? { seriesBaselineSystem }
          : {}),
      });
      openingAssemble = false;
      if (built.seriesBaselineSystem !== undefined) {
        seriesBaselineSystem = built.seriesBaselineSystem;
        rememberSeriesBaseline(
          input.sessionId,
          input.llm,
          built.seriesBaselineSystem,
        );
      }
      // Freeze tools[] order + standing schemas for the series: expand /
      // Direct add appends at the tail; survivors keep prior desc/params so
      // dynamicSchema jitter cannot bust SenseNova / compat prefix cache.
      const priorWire = toolsBaselineWire;
      const stableTools = stabilizeToolsForSeries(
        built.tools,
        priorWire,
        input.assemble?.toolOrder,
      );
      const priorNames = priorWire?.map((t) => t.name);
      // Capability gate: defer_loading + activations only when llm.toolUpdate
      // is set (Messages). Chat Completions / Gemini keep plain tools[].
      const projected = projectToolDeclarations({
        tools: stableTools,
        ...(priorNames !== undefined ? { priorNames } : {}),
        ...(input.llm.toolUpdate !== undefined
          ? { toolUpdate: input.llm.toolUpdate }
          : {}),
      });
      if (projected.rebuilt) {
        breakToolsBaseline(input.sessionId);
      }
      // Max-steps disables tools (empty list) — do not wipe the series anchor.
      if (projected.tools.length > 0) {
        toolsBaselineWire = projected.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        }));
        rememberToolsBaseline(input.sessionId, input.llm, toolsBaselineWire);
      }
      return {
        ...built,
        tools: projected.tools,
        ...(projected.activations.length > 0 && input.llm.toolUpdate
          ? { toolAdditions: projected.activations }
          : {}),
      };
    };

    let req = await buildReq();

    // Soft budget + overflow share `compactionStrategy`: prune→summary by default;
    // prune-only / summary-only / off select which stages run before fail-closed.
    // Ceiling: SDK max → catalog softBudget* → Codex derive floor(window×0.9).
    // Blank soft never disables proactive compact when a window (or SDK max) exists.
    {
      const route =
        input.llm.ensureRoute?.() ?? input.llm.peekRoute?.();
      const windowCap =
        typeof route?.contextWindow === "number" &&
        Number.isFinite(route.contextWindow) &&
        route.contextWindow >= 8_000
          ? Math.floor(route.contextWindow)
          : undefined;
      let softBudget = resolveSoftBudgetTokens({
        ...(compaction?.maxRequestTokens !== undefined
          ? { maxRequestTokens: compaction.maxRequestTokens }
          : {}),
        ...(compaction?.keepTokens !== undefined
          ? { keepTokens: compaction.keepTokens }
          : {}),
        ...(compaction?.bufferTokens !== undefined
          ? { bufferTokens: compaction.bufferTokens }
          : {}),
        ...(route?.softBudgetMaxTokens !== undefined
          ? { softBudgetMaxTokens: route.softBudgetMaxTokens }
          : {}),
        ...(route?.softBudgetKeepTokens !== undefined
          ? { softBudgetKeepTokens: route.softBudgetKeepTokens }
          : {}),
        ...(route?.softBudgetBufferTokens !== undefined
          ? { softBudgetBufferTokens: route.softBudgetBufferTokens }
          : {}),
        ...(windowCap !== undefined ? { contextWindow: windowCap } : {}),
      });
      // Ceiling clamp (with or without a usage ring): hard-cap to the
      // advertised window, then Codex earlier-only min(soft, window×90%).
      // Pressure to *enter* compact still prefers the ring via
      // max(local, projected) below — provider occupancy runs high.
      // 350k is only the platform default fill, not this runtime clamp.
      const windowForce =
        windowCap !== undefined
          ? deriveAutoCompactMaxTokens(windowCap)
          : undefined;
      if (softBudget !== undefined && windowCap !== undefined) {
        let maxRequestTokens = softBudget.maxRequestTokens;
        if (maxRequestTokens > windowCap) maxRequestTokens = windowCap;
        if (
          windowForce !== undefined &&
          maxRequestTokens > windowForce
        ) {
          maxRequestTokens = windowForce;
        }
        if (maxRequestTokens !== softBudget.maxRequestTokens) {
          softBudget = { ...softBudget, maxRequestTokens };
        }
      }
      if (
        compaction &&
        compaction.auto !== false &&
        softBudget !== undefined
      ) {
        const strategy = resolveCompactionStrategy(compaction);
        if (strategy !== "off") {
          const softCeiling = resolveSoftBudgetCeiling(
            softBudget.maxRequestTokens,
            softBudget.bufferTokens,
          );
          // Ring / Face keep provider pressure across compaction (surface
          // shadow). Soft-budget still uses max(estimate, projected) to
          // *enter* compact; after a successful swap in this step the sample
          // is pre-window and can sit ≫ post-swap estimate (tokenizer gap) —
          // remeasure with local only until the next usage or we fail-closed
          // on an unshrinkable residual.
          let trustProjected = true;
          const measure = () => {
            // Align with toLlmRequest: file handles + text-only image placeholders.
            let messages = projectFilesToText(
              req.messages,
              (ref) => input.resolveFilePath?.(ref),
            );
            if (!llmAllowsImage(input.llm)) {
              messages = projectImagesForTextModel(messages);
            }
            // Soft-budget density: CJK denser than chars/4 so no-usage (no
            // ring) routes do not under-compact. Meter fold stays fixed /4.
            const estimate = estimateRequestTokens({
              messages,
              tools: req.tools,
              density: "soft-budget",
              ...(req.system !== undefined ? { system: req.system } : {}),
              ...(input.llm.inputModalities !== undefined
                ? { inputModalities: input.llm.inputModalities }
                : {}),
            });
            if (!trustProjected) return estimate;
            const projected = projectedInputPressureTokens(
              readSessionEvents(input.store, input.sessionId),
            );
            return projected === undefined
              ? estimate
              : Math.max(estimate, projected);
          };
          let used = measure();
          // Face softBudgetTriggerPercent → ratio on CompactionOptions.
          // When soft max already is Codex window×0.9, skip a second ×ratio
          // (otherwise blank/force soft would compact near ~81% of the window).
          const triggerRatio =
            typeof compaction?.softBudgetTriggerRatio === "number" &&
            Number.isFinite(compaction.softBudgetTriggerRatio) &&
            compaction.softBudgetTriggerRatio > 0 &&
            compaction.softBudgetTriggerRatio <= 1
              ? compaction.softBudgetTriggerRatio
              : SOFT_BUDGET_COMPACT_TRIGGER_RATIO;
          const softTrigger = resolveSoftBudgetTriggerTokens({
            maxRequestTokens: softBudget.maxRequestTokens,
            triggerRatio,
            ...(windowForce !== undefined
              ? { windowForceTokens: windowForce }
              : {}),
          });
          // Trigger can sit above the buffer ceiling (small windows, or
          // trigger percent 100). Still compact once usage is over either line.
          if (used > softTrigger || used > softCeiling) {
            if (strategy === "prune-summary" || strategy === "prune-only") {
              const pruned = pruneOversizedToolResults(
                input.store,
                input.sessionId,
                {
                  now,
                  turnId,
                  stepId,
                },
              );
              // Late rewrite of early tool/result surfaces busts the chat
              // prefix — drop series anchors so the next wire rebaselines
              // honestly (write-time prune makes this a no-op for new results).
              if (pruned.pruned > 0) {
                seriesBaselineSystem = undefined;
                toolsBaselineWire = undefined;
                breakSeriesBaseline(input.sessionId);
                breakToolsBaseline(input.sessionId);
                forceRequestHeader = true;
              }
              // Always remeasure after the prune pass (DSH posture), even if pruned===0.
              req = await buildReq();
              used = measure();
            }
            if (strategy === "prune-summary" || strategy === "summary-only") {
              const recentCap =
                typeof compaction?.compactRecentMaxTokens === "number" &&
                Number.isFinite(compaction.compactRecentMaxTokens) &&
                compaction.compactRecentMaxTokens >= 2_000
                  ? Math.floor(compaction.compactRecentMaxTokens)
                  : COMPACT_RECENT_MAX_TOKENS;
              // Cap recent like Codex COMPACT_USER_MESSAGE_MAX_TOKENS (20k).
              let keep = Math.min(softBudget.keepTokens, recentCap);
              let compactAttempts = 0;
              const peelAttempts =
                typeof compaction?.softBudgetPeelAttempts === "number" &&
                Number.isFinite(compaction.softBudgetPeelAttempts) &&
                compaction.softBudgetPeelAttempts >= 0
                  ? Math.floor(compaction.softBudgetPeelAttempts)
                  : DEFAULT_SOFT_BUDGET_PEEL_ATTEMPTS;
              const maxAttempts =
                DEFAULT_SOFT_BUDGET_COMPACT_ATTEMPTS + peelAttempts;
              // Proactive: one pass once past softTrigger; peel only while over ceiling.
              while (
                compactAttempts < maxAttempts &&
                (used > softCeiling ||
                  (compactAttempts === 0 && used > softTrigger))
              ) {
                const did = await runCompaction({
                  store: input.store,
                  sessionId: input.sessionId,
                  llm: input.llm,
                  reason: "auto",
                  keepTokens: keep,
                  turnId,
                  stepId,
                  retry: llmRetryPolicy,
                  ...(input.signal ? { signal: input.signal } : {}),
                  now,
                });
                if (!did.compacted) break;
                compactAttempts += 1;
                // Compaction breaks the cached prefix → re-baseline system + tools.
                seriesBaselineSystem = undefined;
                toolsBaselineWire = undefined;
                breakSeriesBaseline(input.sessionId);
                breakToolsBaseline(input.sessionId);
                // Assembled system changed — force request/header (auto path
                // otherwise skips when route+tools are unchanged).
                forceRequestHeader = true;
                // Post-swap: provider sample is still the pre-window prompt;
                // trust local estimate until the next usage stamp.
                trustProjected = false;
                req = await buildReq();
                used = measure();
                if (used <= softCeiling) break;
                // After the standard passes, peel keep (Codex strips until fits).
                if (compactAttempts >= DEFAULT_SOFT_BUDGET_COMPACT_ATTEMPTS) {
                  const next = Math.max(1, Math.floor(keep / 2));
                  if (next >= keep) break;
                  keep = next;
                }
              }
            }
            if (used > softCeiling) {
              // Surface meter (chat window) is often far smaller than the outbound
              // request (tools + system + injects). Spell both so Settings → Models
              // soft-budget raises / tool_search fail-open are obvious when the
              // conversation looks "tiny".
              const surface = priceCurrentSurfaceWindow(
                readSessionEvents(input.store, input.sessionId),
              );
              const toolsTok =
                req.tools?.length ?
                  estimateTokens(JSON.stringify(req.tools))
                : 0;
              const toolsBit =
                toolsTok > 0 && toolsTok >= Math.max(surface, 1)
                  ? ` tools ~${toolsTok}`
                  : "";
              throw new ContextOverflowError(
                `request ~${used} tokens (conversation surface ~${surface}${toolsBit}) exceeds soft budget ${softCeiling} after ${strategy}`,
              );
            }
          }
        }
      }
    }

    // Step open: tools settled + OpenAI tool-call adjacency; non-assemble durable history ≡ deriveMessages.
    const snapEvents = readSessionEvents(input.store, input.sessionId);
    assertReadyForLlm(snapEvents);
    const assembled =
      input.assemble !== undefined && input.assemble.enabled !== false;
    if (!assembled) {
      assertModelVisible(
        snapEvents,
        durableModelHistory(req.messages),
      );
    }

    maybeAppendRequestHeader({
      store: input.store,
      sessionId: input.sessionId,
      turnId,
      llm: input.llm,
      now,
      ...(forceRequestHeader ? { reason: "change" as const } : {}),
      ...(req.system?.trim() ? { system: req.system } : {}),
      ...(req.tools.length
        ? { tools: headerToolsFromWire(req.tools) }
        : {}),
    });

    let response!: LlmChatResponse;
    const onChunk = (chunk: {
      kind: "text" | "reasoning" | "usage" | "tool-call";
      index: number;
      text: string;
      usage?: TokenUsage;
      toolCallId?: string;
      toolName?: string;
      argumentsDelta?: string;
    }) => {
      if (input.signal?.aborted) return;
      if (chunk.kind === "usage" && chunk.usage) {
        append(input.store, input.sessionId, {
          type: "assistant/chunk",
          ts: now(),
          turnId,
          stepId,
          text: "",
          kind: "usage",
          usage: chunk.usage,
        });
        return;
      }
      if (chunk.kind === "tool-call" && chunk.toolCallId) {
        const delta = chunk.argumentsDelta ?? chunk.text;
        append(input.store, input.sessionId, {
          type: "assistant/chunk",
          ts: now(),
          turnId,
          stepId,
          text: delta,
          kind: "tool-call",
          index: chunk.index,
          toolCallId: chunk.toolCallId,
          ...(chunk.toolName ? { toolName: chunk.toolName } : {}),
          argumentsDelta: delta,
        });
        return;
      }
      append(input.store, input.sessionId, {
        type: "assistant/chunk",
        ts: now(),
        turnId,
        stepId,
        text: chunk.text,
        kind: chunk.kind === "reasoning" ? "reasoning" : "text",
        index: chunk.index,
      });
    };
    // EMPTY_RESPONSE ≥5 → force one compaction regardless of soft-budget /
    // strategy off / compaction:false. Same runCompaction path as overflow.
    // If summarizer fails: hard-trim oversized tool results + visible notice
    // so the streak does not latch on an unchanged context.
    const rebuildAfterContextChange = async (): Promise<void> => {
      seriesBaselineSystem = undefined;
      toolsBaselineWire = undefined;
      breakSeriesBaseline(input.sessionId);
      breakToolsBaseline(input.sessionId);
      req = await buildReq();
      assertReadyForLlm(readSessionEvents(input.store, input.sessionId));
      maybeAppendRequestHeader({
        store: input.store,
        sessionId: input.sessionId,
        turnId,
        llm: input.llm,
        now,
        reason: "change",
        ...(req.system?.trim() ? { system: req.system } : {}),
        ...(req.tools.length
          ? { tools: headerToolsFromWire(req.tools) }
          : {}),
      });
    };
    const forceCompactAfterEmpty = async (): Promise<boolean> => {
      try {
        const did = await runCompaction({
          store: input.store,
          sessionId: input.sessionId,
          llm: input.llm,
          reason: "auto",
          keepTokens:
            compaction?.keepTokens ?? DEFAULT_COMPACTION_KEEP_TOKENS,
          turnId,
          stepId,
          retry: llmRetryPolicy,
          ...(input.signal ? { signal: input.signal } : {}),
          now,
        });
        if (did.compacted) {
          await rebuildAfterContextChange();
          return true;
        }
      } catch (compactErr) {
        if (input.signal?.aborted) throw compactErr;
      }
      // Hard-trim fallback: prune tool results so the next EMPTY attempt
      // sees a smaller window (compaction failed / returned nothing).
      const pruned = pruneOversizedToolResults(input.store, input.sessionId, {
        now,
        turnId,
        stepId,
        // Aggressive vs soft-budget prune — EMPTY path needs a real cut.
        thresholdChars: 4_000,
        headChars: 1_500,
        tailChars: 1_500,
      });
      input.store.append(input.sessionId, {
        type: "safety/notice",
        ts: now(),
        turnId,
        kind: "api_error",
        content:
          pruned.pruned > 0
            ? `EMPTY_RESPONSE ×${EMPTY_RESPONSE_FORCE_COMPACT_AFTER}: compaction failed; hard-trimmed ${pruned.pruned} oversized tool result(s) and retrying.`
            : `EMPTY_RESPONSE ×${EMPTY_RESPONSE_FORCE_COMPACT_AFTER}: compaction failed; no oversized tool results to trim — retrying on the same window.`,
      });
      if (pruned.pruned > 0) {
        await rebuildAfterContextChange();
        return true;
      }
      // Still return true so llm-retry resets the EMPTY streak (avoids latch).
      return true;
    };
    const emptyForceCompactOpts =
      llmRetryPolicy === false
        ? {}
        : {
            emptyResponseForceCompactAfter: EMPTY_RESPONSE_FORCE_COMPACT_AFTER,
            onEmptyResponseForceCompact: forceCompactAfterEmpty,
          };

    try {
      response = await invokeLlmWithRetry({
        invoke: (onBuffered) =>
          invokeLlm(input, req, onBuffered, { turnId, stepId }),
        flushChunk: onChunk,
        store: input.store,
        sessionId: input.sessionId,
        turnId,
        stepId,
        now,
        ...(input.signal ? { signal: input.signal } : {}),
        policy: llmRetryPolicy,
        provider: input.llm.id,
        ...emptyForceCompactOpts,
      });
    } catch (err) {
      if (
        compaction &&
        isContextOverflowError(err) &&
        !overflowRecovered
      ) {
        // Soft-budget may be `off`, but a provider-confirmed full window must
        // still recover once — otherwise a wrong/high contextWindow lets the
        // soft path never fire and the turn dies as a mysterious mid-step abort.
        const softStrategy = resolveCompactionStrategy(compaction);
        const strategy =
          softStrategy === "off" ? "prune-summary" : softStrategy;
        overflowRecovered = true;
        const allowPrune =
          strategy === "prune-summary" || strategy === "prune-only";
        const allowSummary =
          strategy === "prune-summary" || strategy === "summary-only";

        const retryAfterWindowChange = async (): Promise<LlmChatResponse> => {
          req = await buildReq();
          assertReadyForLlm(readSessionEvents(input.store, input.sessionId));
          maybeAppendRequestHeader({
            store: input.store,
            sessionId: input.sessionId,
            turnId,
            llm: input.llm,
            now,
            reason: "change",
            ...(req.system?.trim() ? { system: req.system } : {}),
            ...(req.tools.length
              ? { tools: headerToolsFromWire(req.tools) }
              : {}),
          });
          // Same retry budget as the step that hit overflow — bare invokeLlm
          // used to drop TRANSPORT/SERVER after a successful compact.
          return invokeLlmWithRetry({
            invoke: (onBuffered) =>
              invokeLlm(input, req, onBuffered, { turnId, stepId }),
            flushChunk: onChunk,
            store: input.store,
            sessionId: input.sessionId,
            turnId,
            stepId,
            now,
            ...(input.signal ? { signal: input.signal } : {}),
            policy: llmRetryPolicy,
            ...(input.llm.id ? { provider: input.llm.id } : {}),
            ...emptyForceCompactOpts,
          });
        };

        const summarizeOverflow = async (
          original: unknown,
        ): Promise<LlmChatResponse> => {
          // Summarizer failure must not mask the original overflow.
          let did: Awaited<ReturnType<typeof runCompaction>>;
          try {
            did = await runCompaction({
              store: input.store,
              sessionId: input.sessionId,
              llm: input.llm,
              reason: "overflow",
              keepTokens:
                compaction.keepTokens ?? DEFAULT_COMPACTION_KEEP_TOKENS,
              turnId,
              stepId,
              retry: llmRetryPolicy,
              ...(input.signal ? { signal: input.signal } : {}),
              now,
            });
          } catch (compactErr) {
            if (input.signal?.aborted) throw compactErr;
            throw original;
          }
          if (!did.compacted) throw original;
          seriesBaselineSystem = undefined;
          toolsBaselineWire = undefined;
          breakSeriesBaseline(input.sessionId);
          breakToolsBaseline(input.sessionId);
          return retryAfterWindowChange();
        };

        let pending: unknown = err;
        let cleared = false;

        if (allowPrune) {
          const pruned = pruneOversizedToolResults(input.store, input.sessionId, {
            now,
            turnId,
            stepId,
          });
          if (pruned.pruned > 0) {
            // foldChat replaces early callId surfaces in place — series prefix
            // is already gone; clear anchors before the retry wire.
            seriesBaselineSystem = undefined;
            toolsBaselineWire = undefined;
            breakSeriesBaseline(input.sessionId);
            breakToolsBaseline(input.sessionId);
            try {
              response = await retryAfterWindowChange();
              cleared = true;
            } catch (retryErr) {
              if (!isContextOverflowError(retryErr)) throw retryErr;
              pending = retryErr;
            }
          }
        }

        if (!cleared) {
          if (!allowSummary) throw pending;
          response = await summarizeOverflow(pending);
        }
      } else {
        throw err;
      }
    }

    // max-tokens is sticky for the turn; finalize already keep/dropped tools.
    // Still refuse to execute any leftover toolCalls on that finish.
    const hitMaxTokens = response.finishReason === "max-tokens";
    assistantText = response.content;
    const shouldAutoContinue =
      hitMaxTokens &&
      input.autoContinueOnMaxTokens === true &&
      autoContinueRounds < autoContinueMaxRounds;
    if (hitMaxTokens && !shouldAutoContinue) {
      turnEndReason = { kind: "max-tokens" };
    }
    const calls = hitMaxTokens ? [] : (response.toolCalls ?? []);
    append(input.store, input.sessionId, {
      type: "assistant/message",
      ts: now(),
      turnId,
      stepId,
      content: response.content,
      ...(calls.length ? { toolCalls: calls } : {}),
      ...(response.reasoning ? { reasoning: response.reasoning } : {}),
      ...(response.usage ? { usage: response.usage } : {}),
    });

    if (calls.length === 0) {
      append(input.store, input.sessionId, {
        type: "step/end",
        ts: now(),
        turnId,
        stepId,
      });
      activeStepId = undefined;
      if (shouldAutoContinue) {
        // Synthetic mid-turn resume: model-visible, Face-tagged, bounded by
        // `autoContinueMaxRounds`. Copy names keep/drop so the model does not
        // retry one giant tool arg until the round cap (see auto-continue.ts).
        autoContinueRounds += 1;
        append(input.store, input.sessionId, {
          type: "user/message",
          ts: now(),
          turnId,
          messageId: newUserMessageId(),
          content: formatAutoContinueOnMaxTokensText(response.droppedToolNames),
          source: { kind: "auto-continue", round: autoContinueRounds },
        });
        continue;
      }
      break;
    }

    if (isLastStep) {
      for (const call of calls) {
        append(input.store, input.sessionId, {
          type: "tool/call",
          ts: now(),
          turnId,
          stepId,
          call,
        });
        append(input.store, input.sessionId, {
          type: "tool/result",
          ts: now(),
          turnId,
          stepId,
          result: {
            toolCallId: call.id,
            name: call.name,
            content: MAX_STEPS_TOOL_DISABLED,
            isError: true,
          },
        });
        toolFailed += 1;
      }
      append(input.store, input.sessionId, {
        type: "step/end",
        ts: now(),
        turnId,
        stepId,
      });
      break;
    }

    const batchContexts: string[] = [];
    const batchSafety: SafetyNoticePayload[] = [];

    // Barrier 1: durable tool/call for every call before any body runs.
    for (const call of calls) {
      if (input.signal?.aborted) {
        throw new DOMException("aborted", "AbortError");
      }
      append(input.store, input.sessionId, {
        type: "tool/call",
        ts: now(),
        turnId,
        stepId,
        call,
      });
    }

    // Barrier 0: Host pre-turn snapshot (etc.) before any tool body runs.
    // Started earlier so it overlaps the LLM; only blocks at the tool edge.
    if (input.beforeTools) {
      await input.beforeTools();
    }

    // Semantic durability checkpoint (DSH tools/execute): every tool/call must
    // be on disk before any tool body runs, so crash repair never invents a
    // TOOL_NOT_STARTED settlement for work that already mutated the worktree.
    flushSession(input.store, input.sessionId);

    const publishSettledTool = (outcome: RunToolOutcome, callIndex: number): void => {
      for (const te of outcome.toolEvents) {
        if (!TOOL_EMITTABLE_EVENT_TYPES.includes(te.type as SessionEvent["type"])) continue;
        const payload =
          te.type === "deliverables/presented"
            ? {
                ...(te.payload && typeof te.payload === "object"
                  ? te.payload
                  : {}),
                turnId,
                callId: outcome.result.toolCallId,
              }
            : te.payload;
        try {
          const ev = parseSessionEvent({
            type: te.type,
            ts: now(),
            ...(payload && typeof payload === "object" ? payload : {}),
          });
          append(input.store, input.sessionId, ev);
        } catch {
          // Invalid side payload — skip; tool/result still settles.
        }
      }
      const bound = boundToolResultContent({
        sessionId: input.sessionId,
        callId: outcome.result.toolCallId,
        toolName: outcome.result.name,
        content: outcome.result.content,
        ...(input.toolResultMaxInlineBytes !== undefined
          ? { maxInlineBytes: input.toolResultMaxInlineBytes }
          : {}),
        ...(outcome.outputPaths?.[0]
          ? { savedPath: outcome.outputPaths[0] }
          : {}),
      });
      // Char-prune at write so soft-budget never rewrites early callIds later
      // (in-place surface edits bust provider KV prefixes mid-series).
      const pruned = pruneToolResultContent(bound.content);
      const settledResult = {
        ...outcome.result,
        content: pruned.content,
      };
      append(input.store, input.sessionId, {
        type: "tool/result",
        ts: now(),
        turnId,
        stepId,
        result: settledResult,
      });
      const call = calls[callIndex]!;
      turnFileDiffs.push(
        ...fileDiffsFromToolPresenters({
          name: settledResult.name,
          args: call.arguments,
          result: settledResult,
          getTool: (name) => input.tools.get(name),
        }),
      );
      if (outcome.result.isError) toolFailed += 1;
      else toolOk += 1;
      batchContexts.push(...outcome.additionalContexts);
      batchSafety.push(...outcome.safetyNotices);
      emitWorkspaceChanges();
    };

    const { aborted: settleAborted, outcomes } = await settleToolBatch({
      calls,
      registry: input.tools,
      materialization: table!,
      mode: input.toolSettle ?? "parallel",
      sessionId: input.sessionId,
      runId: turnId,
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.pipeline ? { pipeline: input.pipeline } : {}),
      ...(input.maxParallelToolCalls !== undefined
        ? { maxParallel: input.maxParallelToolCalls }
        : {}),
      ...(toolMaxRetries > 0 ? { maxRetries: toolMaxRetries } : {}),
      onOutcome: publishSettledTool,
    });

    if (settleAborted || input.signal?.aborted) {
      throw new DOMException("aborted", "AbortError");
    }

    for (const notice of batchSafety) {
      append(input.store, input.sessionId, {
        type: "safety/notice",
        ts: now(),
        turnId,
        kind: notice.kind,
        content: notice.content,
        ...(notice.toolName !== undefined ? { toolName: notice.toolName } : {}),
        ...(notice.count !== undefined ? { count: notice.count } : {}),
      });
    }

    for (const content of batchContexts) {
      append(input.store, input.sessionId, {
        type: "user/message",
        ts: now(),
        turnId,
        messageId: newUserMessageId(),
        content,
      });
    }

    if (input.afterToolResults) {
      await input.afterToolResults({
        store: input.store,
        sessionId: input.sessionId,
        turnId,
        stepId,
        now,
      });
    }

    append(input.store, input.sessionId, {
      type: "step/end",
      ts: now(),
      turnId,
      stepId,
    });
    activeStepId = undefined;

    // Any successful tool with concludesTurn ends the turn at this step.
    if (outcomes.some((o) => o.concludesTurn === true)) {
      break;
    }
  }

  emitWorkspaceChanges();
  append(input.store, input.sessionId, {
    type: "turn/end",
    ts: now(),
    turnId,
    reason: turnEndReason,
  });
  await notifyTurnEnd(input, turnId, "completed");

  return { turnId, assistantText, steps, toolOk, toolFailed };
  } catch (err) {
    // User stop / parent cancel: signal is aborted even when the thrown value
    // is the plain `{ kind: "user" }` reason (throwIfAborted) or an Error
    // named AbortError with message "[object Object]" from String(cause).
    if (isAbortError(err, input.signal) || input.signal?.aborted === true) {
      emitWorkspaceChanges();
      finalizeCancelledTurn({
        store: input.store,
        sessionId: input.sessionId,
        turnId,
        ...(activeStepId !== undefined ? { stepId: activeStepId } : {}),
        now,
        cancelCause: parseTurnEndCancelCause(
          isAgentCancelCause(err) ? err : input.signal?.reason,
        ),
      });
      await notifyTurnEnd(input, turnId, "other");
    } else if (
      isEmptyResponseError(err) ||
      isProviderFinishError(err) ||
      isIncompleteToolCallError(err) ||
      isUnsupportedReasoningEffortError(err) ||
      isContextOverflowError(err) ||
      isUnsupportedContentError(err) ||
      isLlmError(err)
    ) {
      if (activeStepId !== undefined) {
        append(input.store, input.sessionId, {
          type: "step/end",
          ts: now(),
          turnId,
          stepId: activeStepId,
        });
      }
      // ContextOverflowError / UnsupportedContentError are classified families
      // (see classifyCaughtStreamError) but are not LlmError — without an
      // explicit code they used to fall through to aborted/legacy and the UI
      // painted 「已停止」 instead of a turn error.
      const code = isContextOverflowError(err)
        ? CONTEXT_WINDOW_EXCEEDED_CODE
        : isUnsupportedContentError(err)
          ? "UNSUPPORTED_CONTENT"
          : ((err as { code?: string }).code ?? "UNKNOWN");
      const message = describeUnknownError(err);
      emitWorkspaceChanges();
      append(input.store, input.sessionId, {
        type: "turn/end",
        ts: now(),
        turnId,
        reason: {
          kind: "error",
          error: {
            message,
            code,
          },
        },
      });
      await notifyTurnEnd(input, turnId, "other");
    } else {
      // Unexpected throw after turn/start: close as turn/end *error*, never
      // aborted/legacy. Legacy painted 「已停止」 and hid the real failure
      // (invariant, tool pipeline bugs, unclassified throws).
      if (activeStepId !== undefined) {
        append(input.store, input.sessionId, {
          type: "step/end",
          ts: now(),
          turnId,
          stepId: activeStepId,
        });
      }
      emitWorkspaceChanges();
      append(input.store, input.sessionId, {
        type: "turn/end",
        ts: now(),
        turnId,
        reason: {
          kind: "error",
          error: {
            message: describeUnknownError(err),
            code: "UNKNOWN",
          },
        },
      });
      await notifyTurnEnd(input, turnId, "unknown");
    }
    throw err;
  }
}

export {
  AUTO_CONTINUE_ON_MAX_TOKENS_TEXT,
  AUTO_CONTINUE_USER_TEXT,
  formatAutoContinueOnMaxTokensText,
} from "./auto-continue.js";
export { MAX_STEPS_PROMPT, MAX_STEPS_TOOL_DISABLED } from "./max-steps.js";
export {
  settleToolBatch,
  type SettleToolBatchInput,
  type SettleToolBatchResult,
  type ToolSettleMode,
} from "./settle-batch.js";
export {
  runCompaction,
  type RunCompactionInput,
  type RunCompactionResult,
} from "./compaction.js";
export { EMPTY_RESPONSE_FORCE_COMPACT_AFTER } from "./llm-retry.js";
export {
  maybeAppendRequestHeader,
  forgetRequestHeaderCache,
  diffToolRegistryNames,
} from "./request-header-log.js";
export {
  boundToolResultContent,
  alreadySavedPath,
  parseSpillLocator,
  TOOL_RESULT_MAX_INLINE_BYTES,
} from "./tool-result-bound.js";
export {
  appendWorkspaceChangesFromDiffs,
  fileDiffsFromToolPresenters,
} from "./workspace-changes-emit.js";
export {
  breakSeriesBaseline,
  clearSeriesBaselineAnchors,
  hydrateSeriesBaselineFromLog,
  llmRouteKey,
  recallSeriesBaseline,
  rememberSeriesBaseline,
} from "./series-baseline.js";
export {
  breakToolsBaseline,
  clearToolsBaselineAnchors,
  hydrateToolsBaselineFromLog,
  recallToolsBaseline,
  rememberToolsBaseline,
} from "./tools-baseline.js";
export {
  placeSystemOnWire,
  systemAppendAfterBaseline,
} from "./place-system-on-wire.js";
export { forgetSessionProcessCaches } from "./session-process-caches.js";
