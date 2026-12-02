import type { ToolCall, ToolResult } from "./tools.js";
import type { MessageContent } from "./content.js";
import type { TokenUsage } from "./token-usage.js";
import type { WorkspaceChangesSummary } from "./workspace-changes.js";
import { randomUUID } from "node:crypto";

/** Append-only session facts (M0 minimal set). */

export interface SessionEventBase {
  readonly type: string;
  readonly ts: number;
  /**
   * Forward-compat: when a newer Harness writes a type this build does not
   * know, `true` lets the reader skip the row; omit / false → refuse the log
   * (DSH `ignorable` — prefer refuse over a silently truncated rebuild).
   */
  readonly ignorable?: true;
}

export interface TurnStartEvent extends SessionEventBase {
  readonly type: "turn/start";
  readonly turnId: string;
}

/** Live cancel source (DSH `AgentCancelCause`). */
export type AgentCancelCause =
  | { readonly kind: "user" }
  | { readonly kind: "parent" }
  | { readonly kind: "hook"; readonly reason: string }
  | { readonly kind: "disposed" };

/**
 * Durable cancel cause on `turn/end` (DSH `TurnEndCancelCause`).
 * `legacy` covers bare `AbortSignal` aborts without a typed reason.
 */
export type TurnEndCancelCause =
  | AgentCancelCause
  | { readonly kind: "legacy" };

/** Why a turn ended (DSH wire subset; merge-extensible at Face boundary). */
export type TurnEndReason =
  | { readonly kind: "completed" }
  | { readonly kind: "aborted"; readonly reason: TurnEndCancelCause }
  | { readonly kind: "error"; readonly error: unknown }
  | { readonly kind: "max-tokens" }
  | { readonly kind: "interrupted" }
  | { readonly kind: "blocked" }
  /** Synthetic closer when a fork seeds an unfinished parent turn. */
  | { readonly kind: "forked" };

/** Coerce `AbortSignal.reason` / unknown into a durable cancel cause. */
export function parseTurnEndCancelCause(raw: unknown): TurnEndCancelCause {
  if (raw !== null && typeof raw === "object" && "kind" in raw) {
    const rec = raw as { kind?: unknown; reason?: unknown };
    const kind = rec.kind;
    if (
      kind === "user" ||
      kind === "parent" ||
      kind === "disposed" ||
      kind === "legacy"
    ) {
      return { kind };
    }
    if (kind === "hook" && typeof rec.reason === "string") {
      return { kind: "hook", reason: rec.reason };
    }
  }
  return { kind: "legacy" };
}

export interface TurnEndEvent extends SessionEventBase {
  readonly type: "turn/end";
  readonly turnId: string;
  readonly reason: TurnEndReason;
}

/**
 * Marks the end of an inherited fork prefix (DSH `session/end-seed`).
 * Only constructor / {@link forkSession} may append this; plugins treat an
 * unmatched `compaction/start` before this marker as a prior lifecycle.
 */
export interface SessionEndSeedEvent extends SessionEventBase {
  readonly type: "session/end-seed";
  /** True when the preceding events were copied from a parent session. */
  readonly inherited?: boolean;
}

export interface StepStartEvent extends SessionEventBase {
  readonly type: "step/start";
  readonly turnId: string;
  readonly stepId: string;
}

export interface StepEndEvent extends SessionEventBase {
  readonly type: "step/end";
  readonly turnId: string;
  readonly stepId: string;
}

/**
 * Durable producer of a `user/message` (DSH MessageSource subset).
 * `kind: "user"` (or omit) = human / promoted admit.
 * `seat` / `handoff` = identity speech bubbles (group chat with 经理).
 * Catalog / plugin / fragment kinds = Face「上下文注入」disclosure chrome.
 * All stay model-visible via `deriveMessages`.
 */
export type UserMessageSource =
  | { readonly kind: "user" }
  | {
      /**
       * AI / peer seat speech admitted as a model-visible `user/message`.
       * Not human UI composer — use {@link isHumanUserMessageSource} to tell.
       * `channel: "parent"` = 委派方 (opener / subagent parent).
       * `channel: "peer"` = 协作对端 (mutual).
       */
      readonly kind: "seat";
      readonly form: "speech";
      readonly channel: "parent" | "peer";
      /** Real author session id (not a synthetic `:opener` / `:boss`). */
      readonly fromSessionId: string;
      readonly memberId?: string;
      readonly label?: string;
    }
  | {
      /**
       * Async report-back / stop steered into a waiter session
       * (subagent · peer-collab · thread-stop). Transcript paints as an
       * identity speech bubble (`form` stays `"notice"` on the wire for
       * model-facing notice bodies; UI classifies by `kind`).
       */
      readonly kind: "handoff";
      readonly form: "notice";
      /**
       * - subagent: child → parent completion / stop report-back
       * - parent-inbox: boss spoke into a child; mirrored onto the parent
       *   (forward attribution — not the same as subagent handoff)
       * - peer-collab / thread-stop: other waiters
       */
      readonly via: "subagent" | "parent-inbox" | "peer-collab" | "thread-stop";
      readonly fromSessionId: string;
      readonly label?: string;
      readonly memberId?: string;
    }
  | {
      readonly kind: "skill-catalog";
      readonly form: "catalog";
      readonly entries: readonly {
        readonly name: string;
        readonly description: string;
      }[];
      /** True when this row replaces a prior catalog (digest change). */
      readonly update?: boolean;
      /** Stable digest of the model-facing catalog body (Host change detection). */
      readonly digest?: string;
      readonly budgetTruncations?: readonly WorkspaceBudgetTruncation[];
    }
  | {
      readonly kind: "agent-instructions";
      readonly form: "instructions";
      readonly changes: readonly {
        readonly action: "set" | "merge" | "clear";
        readonly path?: string;
      }[];
      readonly digest?: string;
      readonly budgetTruncations?: readonly WorkspaceBudgetTruncation[];
    }
  | {
      /** Cross-session `@session` snapshot inject (Face prepare / DSH recall). */
      readonly kind: "session-reference";
      readonly form: "recall";
      readonly version: 1;
      readonly references: readonly {
        readonly sessionId: string;
        readonly label: string;
        readonly capturedThroughSeq: number | null;
        readonly compacted: boolean;
        readonly originalMessages: number;
        readonly retainedMessages: number;
        readonly omittedMessages: number;
        readonly omittedBytes: number;
        readonly truncated: boolean;
        readonly inputIndex: number;
      }[];
    }
  | {
      /**
       * Pluggable turn-scoped fragment (additional_context / recap / …).
       * Layered apart from durable workspace inject (skill-catalog / instructions).
       */
      readonly kind: "context-fragment";
      readonly form: "fragment";
      readonly fragmentId: string;
      readonly fragmentKind: "additional_context" | "recap" | "generic";
      /**
       * Stable digest of the model-facing body. Host skips re-append when the
       * latest same fragmentId still matches (prefix-cache + log bloat).
       */
      readonly digest?: string;
      /** True when this row replaces a prior fragment with a new digest. */
      readonly update?: boolean;
      readonly budgetTruncations?: readonly WorkspaceBudgetTruncation[];
    }
  | {
      readonly kind: "plugin";
      readonly plugin?: string;
      readonly form?: string;
      readonly [key: string]: unknown;
    }
  | {
      /**
       * Loop-injected continuation after a max-tokens truncation
       * (`agent-loop.autoContinueOnMaxTokens`). Content is the user text
       * "继续"; the transcript shows that message, not a hidden inject row.
       */
      readonly kind: "auto-continue";
      /** Which consecutive auto-continue this is (1-based). */
      readonly round: number;
    }
  | {
      /**
       * Standing tool **name** set changed vs the prior `request/header`
       * (DSH dynamic-tool-updates). Schema-only tweaks do not emit this.
       * Model-visible via `deriveMessages`; Face shows it as context inject.
       */
      readonly kind: "tool-registry";
      readonly form: "update";
      readonly added: readonly string[];
      readonly removed: readonly string[];
      /** 0-based log index of the new `request/header` this update refers to. */
      readonly headerSeq?: number;
    };

/** Budget clip recorded on durable workspace injects (was inject-result-only). */
export interface WorkspaceBudgetTruncation {
  readonly section: string;
  readonly originalChars: number;
  readonly keptChars: number;
}

export interface UserMessageEvent extends SessionEventBase {
  readonly type: "user/message";
  readonly turnId: string;
  /**
   * Stable Face / client row id. Required for multiple `user/message` rows in
   * one turn (durable injects + human). Face wire uses this as `data.id`; when
   * absent (old logs), wire falls back to `` `${turnId}:${seq}` ``.
   */
  readonly messageId?: string;
  /** Plain string (legacy) or ContentBlock[] (text + image refs). */
  readonly content: MessageContent;
  /**
   * Producer of this message. Omit or `{ kind: "user" }` for human prompts.
   * Non-user kinds are durable context injects (skill catalog, workspace
   * instructions, plugins) — still model-visible.
   */
  readonly source?: UserMessageSource;
  /**
   * Face / client optimism id (echo of unary `rpcId` from `session.prompt`).
   * Ignored by `deriveMessages` — not model-visible.
   */
  readonly rpcId?: string;
  /**
   * Extra client echo ids when several steers coalesce into one `user/message`
   * (primary remains `rpcId`). Ignored by `deriveMessages`.
   */
  readonly rpcIds?: readonly string[];
}

/** Mint a unique `user/message.messageId` (Face conversation node identity). */
export function newUserMessageId(): string {
  return `umsg_${randomUUID()}`;
}

/** True when the message is a human / promoted admit (not durable context inject). */
export function isHumanUserMessageSource(
  source: UserMessageSource | undefined,
): boolean {
  return source === undefined || source.kind === "user";
}

/**
 * True when this `user/message` settles a promoted admit (closes the
 * promote→user/message crash window). Includes seat / handoff / plugin steers
 * and auto-continue — not durable context injects (skill-catalog, …).
 */
export function isAdmitSpeechUserMessageSource(
  source: UserMessageSource | undefined,
): boolean {
  if (source === undefined || source.kind === "user") return true;
  if (source.kind === "seat" || source.kind === "handoff") return true;
  if (source.kind === "auto-continue") return true;
  if (source.kind === "plugin") return true;
  return false;
}

/**
 * Speech / handoff role for Overview + transcript chrome.
 * - boss: UI composer (`kind: "user"`)
 * - delegator: seat speech from opener / parent AI
 * - peer: seat speech from a collab partner
 * - handoff: async report-back notice (not live speech)
 * - inject: every other durable producer
 */
export type MessageSpeechRole =
  | "boss"
  | "delegator"
  | "peer"
  | "handoff"
  | "inject";

export function messageSpeechRole(
  source: UserMessageSource | undefined,
): MessageSpeechRole {
  if (source === undefined || source.kind === "user") return "boss";
  if (source.kind === "seat") {
    return source.channel === "peer" ? "peer" : "delegator";
  }
  if (source.kind === "handoff") return "handoff";
  return "inject";
}

/** Author session id when source carries one (seat / handoff / plugin bags). */
export function messageAuthorSessionId(
  source: UserMessageSource | undefined,
): string | undefined {
  if (!source) return undefined;
  if (source.kind === "seat" || source.kind === "handoff") {
    const id = source.fromSessionId?.trim();
    return id || undefined;
  }
  if (source.kind === "plugin") {
    const peer = typeof source.peerSessionId === "string"
      ? source.peerSessionId.trim()
      : "";
    if (peer) return peer;
    const child = typeof source.childSessionId === "string"
      ? source.childSessionId.trim()
      : "";
    if (child) return child;
  }
  return undefined;
}

export interface AssistantChunkEvent extends SessionEventBase {
  readonly type: "assistant/chunk";
  readonly turnId: string;
  readonly stepId: string;
  /**
   * Text / reasoning payload. Empty when `kind` is `"usage"`.
   * For `kind: "tool-call"`, mirrors {@link argumentsDelta} (pack/search convenience).
   */
  readonly text: string;
  /**
   * Default `"text"`. Reasoning uses a separate Face mux chunk type.
   * `"usage"` — provider token sample mid-stream.
   * `"tool-call"` — streamed tool-call argument fragment (DSH tool-call-delta).
   */
  readonly kind?: "text" | "reasoning" | "usage" | "tool-call";
  /** DSH StreamChunk index; reasoning=0 text=1; tool-call uses vendor tool index. */
  readonly index?: number;
  /** Present when `kind` is `"usage"` (also allowed on text chunks for soft forward-compat). */
  readonly usage?: TokenUsage;
  /** Required when `kind` is `"tool-call"`. */
  readonly toolCallId?: string;
  /** Optional tool name when first seen on the stream. */
  readonly toolName?: string;
  /** JSON arguments fragment when `kind` is `"tool-call"`. */
  readonly argumentsDelta?: string;
}

export interface AssistantMessageEvent extends SessionEventBase {
  readonly type: "assistant/message";
  readonly turnId: string;
  readonly stepId: string;
  readonly content: string;
  readonly toolCalls?: readonly ToolCall[];
  /** Optional thinking text when the model exposed reasoning (not model-visible history). */
  readonly reasoning?: string;
  /** User cancelled mid-stream; prefix was finalized from logged chunks (DSH rc.8). */
  readonly interrupted?: boolean;
  /** Provider token sample when the adapter reported usage (Face sessionStats). */
  readonly usage?: TokenUsage;
}

export interface ToolCallEvent extends SessionEventBase {
  readonly type: "tool/call";
  readonly turnId: string;
  readonly stepId: string;
  readonly call: ToolCall;
}

export interface ToolResultEvent extends SessionEventBase {
  readonly type: "tool/result";
  readonly turnId: string;
  readonly stepId: string;
  readonly result: ToolResult;
}

/** Pending user input — not model-visible until promoted + user/message. */
export type PromptDelivery = "steer" | "queue";

export function isPromptDelivery(value: unknown): value is PromptDelivery {
  return value === "steer" || value === "queue";
}

/**
 * Normalize optional client/API delivery.
 * - omit / null / "" → `undefined` (admit layer treats as queue)
 * - `"steer"` | `"queue"` → as-is
 * - anything else → `undefined` and sets `ok: false` via return discriminant
 */
export function parsePromptDelivery(
  value: unknown,
):
  | { readonly ok: true; readonly delivery: PromptDelivery | undefined }
  | { readonly ok: false } {
  if (value === undefined || value === null || value === "") {
    return { ok: true, delivery: undefined };
  }
  if (isPromptDelivery(value)) {
    return { ok: true, delivery: value };
  }
  return { ok: false };
}

export interface PromptAdmittedEvent extends SessionEventBase {
  readonly type: "prompt/admitted";
  readonly admitId: string;
  readonly content: MessageContent;
  /**
   * Inbox delivery mode. Omitted ⇒ `"queue"` (FIFO; see docs/session-delivery.md).
   * `"steer"` = interrupt-at-turn-boundary (promote preferred over queue).
   */
  readonly delivery?: PromptDelivery;
  /**
   * Client submission echo id (`beginSubmission` / `session.prompt` requestId).
   * Durable so Host restart can rebuild Face `admitRpcMap` and stamp
   * `user/message.rpcId` on promote (docs/session-delivery.md).
   */
  readonly rpcId?: string;
  /**
   * Durable producer of this admit. When present, promote stamps the same
   * `source` onto `user/message` (plugin notices, auto-continue, …). Omit for
   * ordinary human / queue prompts (`kind: "user"`).
   */
  readonly source?: UserMessageSource;
}

/** Marks an admit as consumed into a turn (still not a chat message by itself). */
export interface PromptPromotedEvent extends SessionEventBase {
  readonly type: "prompt/promoted";
  readonly admitId: string;
}

/**
 * Withdraw a pending admit from the inbox (edit/remove/steer rewrite).
 * Log-only — never model-visible.
 */
export interface PromptWithdrawnEvent extends SessionEventBase {
  readonly type: "prompt/withdrawn";
  readonly admitId: string;
}

/**
 * System safety injection (loop / mistake). Durable & typed — unlike Cline's
 * opaque user-text notices. `deriveMessages` projects as `role: user` so the
 * model still sees it; hosts/UI filter by `type` / `kind`.
 */
export type SafetyNoticeKind =
  | "loop_soft"
  | "loop_hard"
  | "mistake_limit"
  | "api_error";

export interface SafetyNoticePayload {
  readonly kind: SafetyNoticeKind;
  readonly content: string;
  readonly toolName?: string;
  readonly count?: number;
}

export interface SafetyNoticeEvent
  extends SessionEventBase, SafetyNoticePayload {
  readonly type: "safety/notice";
  readonly turnId: string;
}

/**
 * Context compaction checkpoint. Log is never truncated — `deriveMessages`
 * starts the model window at the latest compaction (OpenCode-style).
 */
export type CompactionReason = "auto" | "overflow" | "manual";

export interface ContextCompactionEvent extends SessionEventBase {
  readonly type: "context/compaction";
  readonly turnId?: string;
  readonly reason: CompactionReason;
  /** Anchored summary (model-facing). */
  readonly summary: string;
  /** Verbatim recent tail kept outside the summarized head. */
  readonly recent: string;
  /**
   * Heuristic tokens of the surface window this compaction replaces
   * (DSH shadowedTokenCount). When omitted, Face meter folds at delta 0.
   */
  readonly shadowedTokenCount?: number;
}

/**
 * Log-only session title (UI / Face projections).
 * Never enters `deriveMessages` / model window.
 */
export type SessionTitleSource =
  | { readonly kind: "fallback" }
  | { readonly kind: "user" };

export interface SessionTitleEvent extends SessionEventBase {
  readonly type: "session/title";
  /** Normalized non-empty title. */
  readonly title: string;
  readonly source: SessionTitleSource;
  /** Face seqs of `user/message` used for fallback; empty for user rename. */
  readonly messageSeqs?: readonly number[];
}

/**
 * Tool pipeline requested human approval (`ask`).
 * Log-only — not model-visible; Face / Host rebuild pending UI from these.
 */
export type ApprovalDecisionSource = "user" | "cancel" | "timeout";

export interface ApprovalAskedEvent extends SessionEventBase {
  readonly type: "approval/asked";
  readonly approvalId: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly reason: string;
  /** Optional truncated args preview (never secrets-bearing by convention). */
  readonly argsSummary?: string;
  /**
   * UX category (Codex-style network vs sandbox escalation vs ordinary tool
   * vs path-overreach). Optional for back-compat with older logs.
   */
  readonly category?: "tool" | "network" | "escalation" | "path-overreach";
  /** When category=network, optional host/protocol for the approval card. */
  readonly networkHost?: string;
  readonly networkProtocol?: string;
  readonly turnId?: string;
  readonly stepId?: string;
}

export interface ApprovalDecidedEvent extends SessionEventBase {
  readonly type: "approval/decided";
  readonly approvalId: string;
  readonly decision: "allow" | "deny";
  readonly source: ApprovalDecisionSource;
}

/**
 * Slash-command admission (Face `commands/execute`). Log-only — not
 * model-visible. Pair with `command/done` via `commandId`.
 */
export type CommandSource = { readonly kind: "user" };

export interface CommandRunEvent extends SessionEventBase {
  readonly type: "command/run";
  readonly commandId: string;
  readonly name: string;
  /** Verbatim text after the command name, including leading whitespace. */
  readonly args?: string;
  readonly source: CommandSource;
}

export interface CommandDoneEvent extends SessionEventBase {
  readonly type: "command/done";
  readonly commandId: string;
  readonly kind: "success" | "error";
  readonly text?: string;
  readonly sourceEventSeq?: number;
}

/** Standing plan snapshot (DSH `todo/write`); Face `todos` projection. */
export type TodoItemStatus = "pending" | "in_progress" | "completed";

export interface TodoItem {
  readonly content: string;
  readonly status: TodoItemStatus;
}

export interface TodoWriteEvent extends SessionEventBase {
  readonly type: "todo/write";
  readonly todos: readonly TodoItem[];
}

/** DSH permission-presets knob — log-only; Face `permissions` projection. */
export type SandboxMode =
  | "read-only"
  | "workspace-write"
  | "danger-full-access";

export type ApprovalPolicy = "ask" | "never";

export interface PermissionPresetEvent extends SessionEventBase {
  readonly type: "permission/preset";
  readonly preset: string;
}

export interface SandboxModeEvent extends SessionEventBase {
  readonly type: "sandbox/mode";
  readonly mode: SandboxMode;
}

export interface ApprovalPolicyEvent extends SessionEventBase {
  readonly type: "approval/policy";
  readonly policy: ApprovalPolicy;
}

/**
 * Session object path allowlist entry (workspace-write / read-only overreach
 * "Whitelist"). Path is a normalized absolute file or directory — not a tool name.
 */
export interface PathAllowlistedEvent extends SessionEventBase {
  readonly type: "path/allowlisted";
  readonly path: string;
}

/** DSH plan-mode — log-only; Face `plan` projection. Last one wins. */
export interface PlanModeEvent extends SessionEventBase {
  readonly type: "plan/mode";
  readonly active: boolean;
}

/** Human session remark (DSH `feedback/record`). Log-only; not model-visible. */
export type FeedbackCategory =
  | "task-result"
  | "instruction-following"
  | "product-interaction"
  | "service-stability"
  | "resource-cost"
  | "security-privacy-permission"
  | "other";

export interface FeedbackRecordEvent extends SessionEventBase {
  readonly type: "feedback/record";
  /** Free-text remark; omitted when blank. */
  readonly text?: string;
  /** Fixed product category when the human picked one. */
  readonly category?: FeedbackCategory;
  /** Sidecar id for the related conversation slice written at record time. */
  readonly sliceId?: string;
}

/** Per-conversation LLM route snapshot (DSH `LlmCallConfig` subset). */
export interface LlmRequestConfig {
  readonly provider: string;
  readonly model: string;
  readonly reasoningEffort?: string;
  /** Provider-advertised context capacity when known (Face contextPressure). */
  readonly contextWindow?: number;
  /**
   * Soft-budget proactive compact ceiling for this model (Models catalog).
   * Orthogonal to {@link contextWindow}: 1M window + 300k soft budget is valid.
   */
  readonly softBudgetMaxTokens?: number;
  /** Optional keep-tail override for auto-compact; else derived from soft max. */
  readonly softBudgetKeepTokens?: number;
  /** Optional soft-ceiling buffer; else derived from soft max. */
  readonly softBudgetBufferTokens?: number;
}

export type RequestHeaderReason = "initial" | "resume" | "change";

/** Tool schema row logged on `request/header` for Face contextBreakdown. */
export interface RequestHeaderToolSchema {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
}

/** Non-history request envelope snapshot (DSH `request/header`). Not model-visible. */
export interface RequestHeaderEvent extends SessionEventBase {
  readonly type: "request/header";
  readonly turnId: string;
  readonly reason: RequestHeaderReason;
  readonly header: {
    readonly config: LlmRequestConfig;
    /**
     * Assembled system prompt. Prefer writing this only on the first header
     * after session start / compaction (series baseline hydrate). Later
     * changes should store {@link systemTokens} + {@link systemHash} only.
     */
    readonly system?: string;
    /** Soft-budget token price of `system` (Face meter; avoids re-walking text). */
    readonly systemTokens?: number;
    /** Short fingerprint of `system` for change detection without full body. */
    readonly systemHash?: string;
    /** Standing tool schemas for this request (optional; Face estimate). */
    readonly tools?: readonly RequestHeaderToolSchema[];
    /** Soft-budget token price of `tools` (Face meter). */
    readonly toolsTokens?: number;
    readonly adapterDefaults?: {
      readonly reasoningEffort?: boolean;
      readonly maxTokens?: boolean;
    };
  };
}

/** Durable record that a provider retry wait was scheduled (DSH llm/retry). */
export interface LlmRetryEvent extends SessionEventBase {
  readonly type: "llm/retry";
  readonly turnId: string;
  readonly stepId: string;
  readonly retryId: string;
  readonly retry: number;
  readonly maxRetries?: number;
  readonly delayMs: number;
  readonly mode: "normal" | "always";
  readonly failure: {
    readonly message: string;
    readonly code: string;
    readonly status?: number;
    readonly providerRetryAfterMs?: number;
  };
  readonly provider?: string;
}

/** Durable transition after a retry wait completed (DSH llm/retry-started). */
export interface LlmRetryStartedEvent extends SessionEventBase {
  readonly type: "llm/retry-started";
  readonly turnId: string;
  readonly stepId: string;
  readonly retryId: string;
  readonly retry: number;
}

/**
 * Permanently omit selected input-image occurrences from subsequent model
 * requests. `seq` is the 0-based durable-log index of a `user/message` or
 * `tool/result`. `imageIndexes` are zero-based depth-first image indexes
 * within that event's content (including already-offloaded images). Message
 * events stay unchanged; deriveMessages projects `ImageBlock.offloaded`.
 */
export interface ImageOffloadTarget {
  readonly seq: number;
  readonly imageIndexes: readonly number[];
}

export interface ImageOffloadEvent extends SessionEventBase {
  readonly type: "image/offload";
  readonly targets: readonly ImageOffloadTarget[];
}

/**
 * Turn-end changed-files announcement (DSH `workspace/changes`).
 * Log-only — Face `workspaceChanges` projection; not model-visible.
 * Summary is embedded so cold reopen can render the conversation card without
 * Host-only capture memory. Per-file hunks stay on-demand (`WorkspaceFileDiff`).
 */
export interface WorkspaceChangesEvent extends SessionEventBase {
  readonly type: "workspace/changes";
  readonly turnId: string;
  readonly summary: WorkspaceChangesSummary;
}

/**
 * Model-declared final deliverables (DSH `deliverables/presented`).
 * Emitted by the `present` tool; log-only — Face `deliverables` rendering
 * folds the paths into the turn-tail produced list. Files must already exist
 * and be accessible through the Session filesystem.
 */
export interface PresentedFile {
  readonly path: string;
  readonly description?: string;
}

export interface DeliverablesPresentedEvent extends SessionEventBase {
  readonly type: "deliverables/presented";
  readonly turnId: string;
  readonly callId: string;
  readonly files: readonly PresentedFile[];
}

/**
 * Effective session working directory after a successful change.
 * Log-only for deriveMessages; Face / tools read via sessionCwds + this event.
 * The immutable project anchor (workspace membership / create-time root) is separate.
 */
export interface WorkingDirectoryChangeEvent extends SessionEventBase {
  readonly type: "working-directory/change";
  /** Absolute directory used by subsequent directory-based operations. */
  readonly cwd: string;
}

/**
 * Experimental plugin-owned session state (DSH `appendPluginRecord` semantic).
 * Log-only — not model-visible. Closed-union form of open `plugin:*` types.
 */
export interface PluginRecordEvent extends SessionEventBase {
  readonly type: "plugin/record";
  /** Lowercase plugin id segment (no slashes). */
  readonly pluginId: string;
  /** Lowercase slash-separated key under the plugin. */
  readonly key: string;
  /** JSON-serializable payload (frozen at append). */
  readonly data: unknown;
}

/**
 * Background job admitted to the live registry (DSH `job/registered`).
 * Log-only — reconstructs execution intervals after registry restart.
 * `jobId` is a UUID (stable across restarts); `liveId` is the process-local
 * control id (`bash-N` / `pty-send-N`) used by job_kill / job_output.
 */
export interface JobRegisteredEvent extends SessionEventBase {
  readonly type: "job/registered";
  readonly jobId: string;
  readonly liveId: string;
  readonly kind: string;
  readonly label: string;
  /** Registry epoch-ms when the live row was created. */
  readonly startedAt: number;
  /** Optional creating tool call when the producer supplied one. */
  readonly toolCallId?: string;
}

/**
 * Background job reached a terminal status (DSH `job/settled`).
 * Missing settled rows stay incomplete — never inferred on read/restart.
 */
export interface JobSettledEvent extends SessionEventBase {
  readonly type: "job/settled";
  readonly jobId: string;
  readonly liveId: string;
  readonly status: "exited" | "killed" | "failed";
  /** Registry epoch-ms when the terminal snapshot committed. */
  readonly finishedAt: number;
  /**
   * True when the producer `done` promise fulfilled; false when it rejected
   * or teardown forced a terminal row without a clean report.
   */
  readonly producerReported: boolean;
  readonly exitCode?: number | null;
  readonly detail?: string;
}

export type SessionEvent =
  | TurnStartEvent
  | TurnEndEvent
  | SessionEndSeedEvent
  | StepStartEvent
  | StepEndEvent
  | UserMessageEvent
  | AssistantChunkEvent
  | AssistantMessageEvent
  | ToolCallEvent
  | ToolResultEvent
  | PromptAdmittedEvent
  | PromptPromotedEvent
  | PromptWithdrawnEvent
  | SafetyNoticeEvent
  | ContextCompactionEvent
  | SessionTitleEvent
  | ApprovalAskedEvent
  | ApprovalDecidedEvent
  | CommandRunEvent
  | CommandDoneEvent
  | TodoWriteEvent
  | PermissionPresetEvent
  | SandboxModeEvent
  | ApprovalPolicyEvent
  | PathAllowlistedEvent
  | PlanModeEvent
  | FeedbackRecordEvent
  | RequestHeaderEvent
  | LlmRetryEvent
  | LlmRetryStartedEvent
  | ImageOffloadEvent
  | WorkspaceChangesEvent
  | DeliverablesPresentedEvent
  | WorkingDirectoryChangeEvent
  | PluginRecordEvent
  | JobRegisteredEvent
  | JobSettledEvent;


const SESSION_EVENT_TYPES = new Set<SessionEvent["type"]>([
  "turn/start",
  "turn/end",
  "session/end-seed",
  "step/start",
  "step/end",
  "user/message",
  "assistant/chunk",
  "assistant/message",
  "tool/call",
  "tool/result",
  "prompt/admitted",
  "prompt/promoted",
  "prompt/withdrawn",
  "safety/notice",
  "context/compaction",
  "session/title",
  "approval/asked",
  "approval/decided",
  "command/run",
  "command/done",
  "todo/write",
  "permission/preset",
  "sandbox/mode",
  "approval/policy",
  "path/allowlisted",
  "plan/mode",
  "feedback/record",
  "request/header",
  "llm/retry",
  "llm/retry-started",
  "image/offload",
  "workspace/changes",
  "deliverables/presented",
  "working-directory/change",
  "plugin/record",
  "job/registered",
  "job/settled",
]);

/**
 * Event types a tool may emit through `emitToolEvent` (agent-loop side
 * events). Control-plane events (turn/start, user/message, …) are Host-owned
 * and never tool-emitted. Agent-loop hard-gates on this set — adding a
 * tool-emittable event here is the only place to extend it.
 */
export const TOOL_EMITTABLE_EVENT_TYPES: readonly SessionEvent["type"][] = [
  "todo/write",
  "plan/mode",
  "deliverables/presented",
] as const;

/**
 * Loose type gate (known `type` + numeric `ts`).
 * For I/O / JSONL import use `parseSessionEvent` / `isValidSessionEvent`.
 */
export function isSessionEvent(value: unknown): value is SessionEvent {
  if (value === null || typeof value !== "object") return false;
  const v = value as { type?: unknown; ts?: unknown };
  return (
    typeof v.type === "string" &&
    SESSION_EVENT_TYPES.has(v.type as SessionEvent["type"]) &&
    typeof v.ts === "number"
  );
}
