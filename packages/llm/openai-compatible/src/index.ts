import {
  offloadRequestImages,
  DEFAULT_MAX_REQUEST_IMAGE_BYTES,
  requestImageOffloadPlaceholder,
} from "@xrkseek/attachment";
import {
  finalizeLlmChatResponse,
  collectLlmStream,
  classifyCaughtStreamError,
  ContextOverflowError,
  LlmError,
  mergeOutboundAttributionHeaders,
  mergeOutboundTraceHeaders,
  providerPolicyErrorCode,
  throwHttpLlmError,
  withExtraAbortSignal,
  withOpenAiFinishReason,
  withStreamIdleTimeout,
  UnsupportedContentError,
} from "@xrkseek/llm";
import type {
  LlmAdapter,
  LlmChatRequest,
  LlmChatResponse,
  LlmStreamEvent,
  SystemPromptUpdate,
} from "@xrkseek/llm";
import type {
  ChatMessage,
  MessageContent,
  ToolCall,
} from "@xrkseek/protocol";
import {
  asContentBlocks,
  combineAbortSignals,
  contentHasImage,
  flattenText,
  requestImageHandleText,
  tryParseOpenAiUsage,
} from "@xrkseek/protocol";
import {
  resolveDeepSeekThinkingWire,
  type DeepSeekThinkingDefaults,
} from "./deepseek-thinking.js";

export {
  resolveDeepSeekThinkingWire,
  type DeepSeekThinkingDefaults,
  type DeepSeekThinkingWire,
} from "./deepseek-thinking.js";

export type OpenAiAuthMode = "bearer" | "api-key" | "header";

export interface OpenAiCompatibleOptions {
  readonly id?: string;
  /** e.g. https://api.openai.com/v1 or a gateway base (no trailing slash required). */
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly model: string;
  /** Default `/chat/completions`. */
  readonly path?: string;
  readonly authMode?: OpenAiAuthMode;
  /** When authMode is `header`. */
  readonly authHeaderName?: string;
  readonly temperature?: number;
  readonly maxTokens?: number;
  /** Extra headers merged after auth. */
  readonly headers?: Record<string, string>;
  /** Inject for tests; default `globalThis.fetch`. */
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  /**
   * Per-event idle budget for `stream()`: how long the body may stay silent
   * between two events before the turn fails with `TIMEOUT` (retryable).
   * Default 300_000 ms (5 min, `DEFAULT_STREAM_IDLE_TIMEOUT_MS`). This is **not** the
   * overall request budget 鈥?that is {@link OpenAiCompatibleOptions.timeoutMs},
   * which wraps the whole `fetch`. Every event restarts this clock, so a long
   * answer that keeps streaming is never killed.
   */
  readonly idleTimeoutMs?: number;
  /**
   * When true (default), expose `stream()` for SSE text/reasoning deltas.
   * Set false to keep chat()-only adapters.
   */
  readonly enableStream?: boolean;
  /** Declared modalities; default `["text"]`. Include `"image"` for vision wire. */
  readonly inputModalities?: readonly ("text" | "image")[];
  /**
   * When `'in-history'`, the agent loop may append a changed system prompt
   * after cached history (KV-cache friendly). See `@xrkseek/llm` `LlmAdapter`.
   */
  readonly systemPromptUpdate?: SystemPromptUpdate;
  /** Max inlined base64 image bytes per request (DSH rc.8 default 20MiB). */
  readonly maxRequestImageBytes?: number;
  /**
   * When set, emit DeepSeek `thinking` / `reasoning_effort` from
   * {@link LlmChatRequest.reasoningEffort} + these defaults (DSH serialize).
   * Plain OpenAI gateways should leave this unset.
   */
  readonly deepseekThinking?: true | DeepSeekThinkingDefaults;
  /**
   * When true, a route that advertises thinking levels sends the chosen one as
   * `reasoning_effort` — the plain OpenAI-compatible spelling of the same fact
   * {@link deepseekThinking} emits for DeepSeek, without the `thinking` field.
   *
   * Off by default, and turned on per route only by callers that know the model
   * advertises levels: an unknown gateway may reject the parameter outright, and
   * a menu that changes nothing is worse than no menu.
   */
  readonly reasoningEffortWire?: true;
  /**
   * When set, replaces default `image_url` data-URL wire for vision requests.
   * Used by `@xrkseek/llm-deepseek` for official Files API (`dsh-v0.1.1-rc.2`).
   */
  readonly wireImagePart?: (
    stored: {
      readonly attachmentId: string;
      readonly mediaType: string;
      readonly data: Uint8Array;
      readonly ref?: import("@xrkseek/protocol").ImageAttachmentRef;
    },
    ctx: {
      readonly baseUrl: string;
      readonly apiKey: string;
      readonly fetch?: typeof fetch;
      readonly signal?: AbortSignal;
    },
  ) => Promise<WireContentPart>;
}

type WireContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } }
  | { type: "file"; file_id: string };

type WireMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | WireContentPart[] }
  | {
      role: "assistant";
      content: string;
      tool_calls?: {
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }[];
      /** DeepSeek / thinking models 鈥?required on prior tool turns. */
      reasoning_content?: string;
    }
  | {
      role: "tool";
      content: string | WireContentPart[];
      tool_call_id: string;
      name?: string;
    };

const REASONING_INDEX = 0;
const TEXT_INDEX = 1;
/**
 * Vendor `tool_calls[].index` starts at 0. The client partial packs reasoning
 * at 0 and visible text at 1 in the same block array — emitting tool deltas on
 * 0/1 clobbers Think / answer mid-stream (empty expand, missing tool chrome).
 * Park tools at 2+ so the three lanes never share a slot.
 */
const TOOL_CALL_INDEX_BASE = 2;

function buildEndpoint(baseUrl: string, path: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  const p = path.startsWith("/") ? path : `/${path}`;
  if (!base) throw new Error("openai-compatible: baseUrl required");
  return `${base}${p}`;
}

function bytesToBase64(data: Uint8Array): string {
  return Buffer.from(data).toString("base64");
}

async function userContentToWire(
  content: MessageContent,
  resolveImage: LlmChatRequest["resolveImage"],
  wireImagePart: OpenAiCompatibleOptions["wireImagePart"],
  wireCtx: {
    readonly baseUrl: string;
    readonly apiKey: string;
    readonly fetch?: typeof fetch;
    readonly signal?: AbortSignal;
  },
): Promise<string | WireContentPart[]> {
  if (typeof content === "string") return content;
  // Prefer vision parts when any non-offloaded image remains. Offloaded-only
  // content must still tell the model an image was present (never silent drop).
  if (!contentHasImage(content)) {
    const parts: WireContentPart[] = [];
    for (const block of asContentBlocks(content)) {
      if (block.type === "text") {
        if (block.text) parts.push({ type: "text", text: block.text });
        continue;
      }
      if (block.type === "image") {
        parts.push({
          type: "text",
          text: requestImageOffloadPlaceholder(block.attachment),
        });
        continue;
      }
      if (block.type === "file") {
        const name = block.attachment.name?.trim() || "file";
        parts.push({ type: "text", text: `[file attachment: ${name}]` });
      }
    }
    if (parts.length === 0) return flattenText(content);
    if (parts.every((p) => p.type === "text")) {
      return parts.map((p) => (p.type === "text" ? p.text : "")).join("");
    }
    return parts;
  }
  if (!resolveImage) {
    throw new UnsupportedContentError(
      "image content requires resolveImage on the LLM request",
    );
  }
  const parts: WireContentPart[] = [];
  for (const block of asContentBlocks(content)) {
    if (block.type === "text") {
      if (block.text) parts.push({ type: "text", text: block.text });
      continue;
    }
    if (block.type !== "image") continue;
    if (block.offloaded === true) {
      parts.push({
        type: "text",
        text: requestImageOffloadPlaceholder(block.attachment),
      });
      continue;
    }
    const stored = await resolveImage(block.attachment.attachmentId);
    const ref = stored.ref ?? block.attachment;
    parts.push({
      type: "text",
      text: requestImageHandleText(ref, {
        width: ref.width,
        height: ref.height,
      }),
    });
    if (wireImagePart && wireCtx.apiKey.trim()) {
      parts.push(
        await wireImagePart(
          {
            attachmentId: block.attachment.attachmentId,
            mediaType: stored.mediaType,
            data: stored.data,
            ref: block.attachment,
          },
          wireCtx,
        ),
      );
      continue;
    }
    const b64 = bytesToBase64(stored.data);
    parts.push({
      type: "image_url",
      image_url: {
        url: `data:${stored.mediaType};base64,${b64}`,
      },
    });
  }
  return parts.length ? parts : "";
}

async function toWireMessages(
  messages: readonly ChatMessage[],
  resolveImage: LlmChatRequest["resolveImage"],
  wireImagePart: OpenAiCompatibleOptions["wireImagePart"],
  wireCtx: {
    readonly baseUrl: string;
    readonly apiKey: string;
    readonly fetch?: typeof fetch;
    readonly signal?: AbortSignal;
  },
): Promise<WireMessage[]> {
  const out: WireMessage[] = [];
  for (const m of messages) {
    if (m.role === "system") {
      out.push({ role: "system", content: m.content });
      continue;
    }
    if (m.role === "user") {
      out.push({
        role: "user",
        content: await userContentToWire(
          m.content,
          resolveImage,
          wireImagePart,
          wireCtx,
        ),
      });
      continue;
    }
    if (m.role === "assistant") {
      const tool_calls = m.toolCalls?.map((c) => ({
        id: c.id,
        type: "function" as const,
        function: {
          name: c.name,
          arguments:
            typeof c.arguments === "string"
              ? c.arguments
              : JSON.stringify(c.arguments ?? {}),
        },
      }));
      const reasoning =
        typeof m.reasoning === "string" && m.reasoning.trim()
          ? m.reasoning
          : undefined;
      out.push({
        role: "assistant",
        content: m.content,
        ...(tool_calls?.length ? { tool_calls } : {}),
        ...(reasoning ? { reasoning_content: reasoning } : {}),
      });
      continue;
    }
    out.push({
      role: "tool",
      content: await userContentToWire(
        m.content,
        resolveImage,
        wireImagePart,
        wireCtx,
      ),
      tool_call_id: m.toolCallId,
      ...(m.name ? { name: m.name } : {}),
    });
  }
  return out;
}

function toWireTools(
  tools: LlmChatRequest["tools"],
):
  | {
      type: "function";
      function: {
        name: string;
        description: string;
        parameters: Record<string, unknown>;
      };
    }[]
  | undefined {
  if (!tools?.length) return undefined;
  return tools.map((t) => ({
    type: "function" as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));
}

function parseArguments(raw: unknown): unknown {
  if (typeof raw !== "string") return raw ?? {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return { _raw: raw };
  }
}

/**
 * Accept one streamed identity field for a tool call (DSH llm-deepseek
 * `acceptIdentity`). `id` / `name` are set once on the first delta; a
 * continuation that re-sends `""` or `null` means "no update", never clear.
 */
function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function parseToolCalls(raw: unknown): ToolCall[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const calls: ToolCall[] = [];
  raw.forEach((tc, index) => {
    if (!tc || typeof tc !== "object") return;
    const o = tc as {
      id?: unknown;
      function?: { name?: unknown; arguments?: unknown };
    };
    // Blank `name`/`id` count as missing (compat gateways often send "" later).
    const name = nonEmptyString(o.function?.name) ?? "unknown";
    const id =
      nonEmptyString(o.id) ?? `call_${index}_${name.replace(/\W/g, "_")}`;
    calls.push({
      id,
      name,
      arguments: parseArguments(o.function?.arguments),
    });
  });
  return calls.length ? calls : undefined;
}

function looksLikeOverflow(status: number, bodyText: string): boolean {
  if (status !== 400 && status !== 413) return false;
  const t = bodyText.toLowerCase();
  return (
    t.includes("context_length") ||
    t.includes("context length") ||
    t.includes("maximum context") ||
    t.includes("token limit") ||
    t.includes("too many tokens") ||
    t.includes("prompt is too long")
  );
}

/** 413 / payload-too-large that is about request body or images, not context window. */
function looksLikeRequestBodyLimit(status: number, bodyText: string): boolean {
  if (status !== 413) return false;
  if (looksLikeOverflow(status, bodyText)) return false;
  const t = bodyText.toLowerCase();
  return (
    t.includes("payload") ||
    t.includes("request entity") ||
    t.includes("request body") ||
    t.includes("content too large") ||
    t.includes("entity too large") ||
    t.includes("image") ||
    t.includes("file size") ||
    t.includes("too large") ||
    t.trim() === ""
  );
}

function buildAuthHeaders(
  options: OpenAiCompatibleOptions,
): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  const key = options.apiKey?.trim();
  if (!key) {
    return { ...headers, ...options.headers };
  }
  const mode = options.authMode ?? "bearer";
  if (mode === "api-key") {
    headers["api-key"] = key;
  } else if (mode === "header") {
    const name = options.authHeaderName?.trim();
    if (!name) {
      throw new Error(
        "openai-compatible: authMode=header requires authHeaderName",
      );
    }
    headers[name] = key;
  } else {
    headers.authorization = `Bearer ${key}`;
  }
  return mergeOutboundAttributionHeaders(
    mergeOutboundTraceHeaders({ ...headers, ...options.headers }),
  );
}

function requestSignal(
  options: OpenAiCompatibleOptions,
  request: LlmChatRequest,
): AbortSignal | undefined {
  const timeoutMs = options.timeoutMs;
  const timeoutSignal =
    timeoutMs !== undefined && timeoutMs > 0
      ? AbortSignal.timeout(timeoutMs)
      : undefined;
  if (request.signal && timeoutSignal) {
    return combineAbortSignals([request.signal, timeoutSignal]);
  }
  return request.signal ?? timeoutSignal;
}

async function buildBody(
  options: OpenAiCompatibleOptions,
  request: LlmChatRequest,
  stream: boolean,
): Promise<Record<string, unknown>> {
  const modalities = options.inputModalities ?? ["text"];
  for (const m of request.messages) {
    if (
      (m.role === "user" || m.role === "tool") &&
      contentHasImage(m.content)
    ) {
      if (!modalities.includes("image")) {
        throw new UnsupportedContentError(
          "image content is not supported on text-only LLM routes",
        );
      }
    }
  }
  const maxImageBytes =
    options.maxRequestImageBytes ?? DEFAULT_MAX_REQUEST_IMAGE_BYTES;
  const bounded = offloadRequestImages(request.messages, maxImageBytes);
  const wireCtx = {
    baseUrl: options.baseUrl,
    apiKey: options.apiKey ?? "",
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(request.signal === undefined ? {} : { signal: request.signal }),
  };
  const body: Record<string, unknown> = {
    model: options.model,
    messages: await toWireMessages(
      bounded,
      request.resolveImage,
      options.wireImagePart,
      wireCtx,
    ),
    stream,
  };
  const tools = toWireTools(request.tools);
  if (tools) body.tools = tools;
  const temperature =
    request.temperature !== undefined
      ? request.temperature
      : options.temperature;
  if (temperature !== undefined) body.temperature = temperature;
  if (options.maxTokens !== undefined) body.max_tokens = options.maxTokens;
  if (stream) body.stream_options = { include_usage: true };
  if (options.deepseekThinking) {
    const defaults: DeepSeekThinkingDefaults =
      options.deepseekThinking === true ? {} : options.deepseekThinking;
    const thinking = resolveDeepSeekThinkingWire(
      request.reasoningEffort,
      defaults,
    );
    if (thinking.thinking) body.thinking = thinking.thinking;
    if (thinking.reasoning_effort !== undefined) {
      body.reasoning_effort = thinking.reasoning_effort;
    }
  } else if (options.reasoningEffortWire === true) {
    const effort = wireReasoningEffort(request.reasoningEffort);
    if (effort !== undefined) body.reasoning_effort = effort;
  }
  return body;
}

/**
 * Wire spelling of a chosen thinking level for OpenAI-compatible gateways.
 *
 * Levels travel as the model's own vocabulary (gateways publish `max`, `xhigh`
 * and friends, and pass them through), except Off rungs (`off` / OFM
 * `disabled`), which OpenAI-compatible APIs spell `none`.
 */
export function wireReasoningEffort(effort: string | undefined): string | undefined {
  const trimmed = effort?.trim().toLowerCase();
  if (trimmed === undefined || trimmed.length === 0) return undefined;
  return trimmed === "off" || trimmed === "disabled" ? "none" : trimmed;
}

/** Map OpenAI `{ error: { message, type } }` (HTTP body or SSE frame) to LlmError. */
function throwOpenAiWireError(error: unknown, via: "chat" | "stream"): never {
  const errObj =
    typeof error === "object" && error !== null
      ? (error as { message?: unknown; type?: unknown })
      : undefined;
  const msg =
    typeof errObj?.message === "string"
      ? errObj.message
      : typeof error === "string"
        ? error
        : String(error);
  const errType =
    typeof errObj?.type === "string" ? errObj.type.toLowerCase() : "";
  const typeAndMsg = `${errType} ${msg}`;
  const policy = providerPolicyErrorCode(typeAndMsg);
  const code =
    policy ??
    (errType === "invalid_request_error" ||
    errType === "invalid_request" ||
    errType === "missingsessionid"
      ? "INVALID_REQUEST"
      : errType === "authentication_error" || errType === "auth_error"
        ? "AUTH"
        : errType === "insufficient_quota" || errType === "quota_exceeded"
          ? "QUOTA"
          : errType === "rate_limit_error" || errType === "rate_limit"
            ? "RATE_LIMIT"
            : "SERVER");
  throw new LlmError(
    `openai-compatible ${via} error: ${msg.slice(0, 800)}`,
    code,
    code === "SERVER" || code === "RATE_LIMIT" ? { status: 502 } : undefined,
  );
}

function parseChatJson(text: string): LlmChatResponse {
  let json: unknown;
  try {
    json = JSON.parse(text) as unknown;
  } catch (err) {
    throw new Error(
      `openai-compatible: invalid JSON response: ${text.slice(0, 200)}`,
      { cause: err },
    );
  }
  const root = json as { choices?: unknown[]; usage?: unknown; error?: unknown };
  if (root.error !== undefined && root.error !== null) {
    throwOpenAiWireError(root.error, "chat");
  }
  const choice = root?.choices?.[0] as
    | {
        finish_reason?: unknown;
        message?: {
          content?: unknown;
          tool_calls?: unknown;
          reasoning_content?: unknown;
          reasoning?: unknown;
        };
      }
    | undefined;
  const message = choice?.message;
  const content =
    typeof message?.content === "string" ? message.content : "";
  const toolCalls = parseToolCalls(message?.tool_calls);
  const reasoningRaw =
    typeof message?.reasoning_content === "string"
      ? message.reasoning_content
      : typeof message?.reasoning === "string"
        ? message.reasoning
        : undefined;
  const reasoning =
    reasoningRaw && reasoningRaw.trim() ? reasoningRaw : undefined;
  const usage = tryParseOpenAiUsage(root.usage);
  return finalizeLlmChatResponse(
    withOpenAiFinishReason(
      {
        content,
        ...(toolCalls ? { toolCalls } : {}),
        ...(reasoning ? { reasoning } : {}),
        ...(usage ? { usage } : {}),
      },
      choice?.finish_reason,
    ),
  );
}

type ToolCallAcc = {
  id?: string;
  name?: string;
  arguments: string;
};

async function* streamSse(
  res: Response,
): AsyncGenerator<LlmStreamEvent> {
  if (!res.body) {
    throw new Error("openai-compatible: empty stream body");
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let content = "";
  let reasoning = "";
  let usage: LlmChatResponse["usage"];
  let finishRaw: unknown;
  const toolAcc = new Map<number, ToolCallAcc>();

  const flushLine = function* (line: string): Generator<LlmStreamEvent> {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(":")) return;
    if (!trimmed.startsWith("data:")) return;
    const data = trimmed.slice("data:".length).trim();
    if (data === "[DONE]") return;
    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch {
      return;
    }
    const root = json as {
      choices?: unknown[];
      usage?: unknown;
      error?: unknown;
    };
    // Free-lane / OFM: status line is already 200 when the gateway refuses a
    // turn (decoy tool-only answer, upstream flake). The only honest signal
    // left is an SSE `{ error }` frame. Ignoring it used to finalize as empty
    // stop → EMPTY_RESPONSE; map like HTTP errors so llm/retry sees SERVER.
    if (root.error !== undefined && root.error !== null) {
      throwOpenAiWireError(root.error, "stream");
    }
    const parsedUsage = tryParseOpenAiUsage(root.usage);
    if (parsedUsage) {
      usage = parsedUsage;
      yield { type: "usage", usage: parsedUsage };
    }
    const choice = root?.choices?.[0] as
      | {
          finish_reason?: unknown;
          delta?: {
            content?: unknown;
            reasoning_content?: unknown;
            reasoning?: unknown;
            tool_calls?: unknown;
          };
        }
      | undefined;
    if (choice?.finish_reason !== undefined && choice.finish_reason !== null) {
      finishRaw = choice.finish_reason;
    }
    const delta = choice?.delta;
    if (!delta) return;

    const reasonPiece =
      typeof delta.reasoning_content === "string"
        ? delta.reasoning_content
        : typeof delta.reasoning === "string"
          ? delta.reasoning
          : "";
    if (reasonPiece) {
      reasoning += reasonPiece;
      yield {
        type: "reasoning-delta",
        index: REASONING_INDEX,
        text: reasonPiece,
      };
    }
    const textPiece =
      typeof delta.content === "string" ? delta.content : "";
    if (textPiece) {
      content += textPiece;
      yield { type: "text-delta", index: TEXT_INDEX, text: textPiece };
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const raw of delta.tool_calls) {
        if (!raw || typeof raw !== "object") continue;
        const tc = raw as {
          index?: number;
          id?: unknown;
          function?: { name?: unknown; arguments?: unknown };
        };
        const idx = typeof tc.index === "number" ? tc.index : 0;
        const cur = toolAcc.get(idx) ?? { arguments: "" };
        // Identity: keep only non-empty id/name ("" / null must not wipe).
        const idPiece = nonEmptyString(tc.id);
        const namePiece = nonEmptyString(tc.function?.name);
        if (idPiece) cur.id = idPiece;
        if (namePiece) cur.name = namePiece;
        const argsRaw = tc.function?.arguments;
        if (typeof argsRaw === "string") {
          cur.arguments += argsRaw;
        }
        toolAcc.set(idx, cur);
        const name = nonEmptyString(cur.name) ?? "unknown";
        const id =
          nonEmptyString(cur.id) ??
          `call_${idx}_${name.replace(/\W/g, "_")}`;
        const argsPiece = typeof argsRaw === "string" ? argsRaw : "";
        // Emit when we learn identity or receive an arguments fragment.
        if (idPiece || namePiece || argsPiece) {
          yield {
            type: "tool-call-delta" as const,
            index: TOOL_CALL_INDEX_BASE + idx,
            id,
            ...(nonEmptyString(cur.name) ? { name: cur.name } : {}),
            argumentsDelta: argsPiece,
          };
        }
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      yield* flushLine(line);
    }
  }
  if (buf.trim()) yield* flushLine(buf);

  const toolCalls: ToolCall[] = [];
  for (const [idx, acc] of [...toolAcc.entries()].sort((a, b) => a[0] - b[0])) {
    const name = nonEmptyString(acc.name) ?? "unknown";
    toolCalls.push({
      id:
        nonEmptyString(acc.id) ??
        `call_${idx}_${name.replace(/\W/g, "_")}`,
      name,
      arguments: parseArguments(acc.arguments),
    });
  }

  const finalized = finalizeLlmChatResponse(
    withOpenAiFinishReason(
      {
        content,
        ...(reasoning.trim() ? { reasoning } : {}),
        ...(toolCalls.length ? { toolCalls } : {}),
        ...(usage ? { usage } : {}),
      },
      finishRaw,
    ),
  );
  yield {
    type: "done",
    content: finalized.content,
    ...(finalized.reasoning ? { reasoning: finalized.reasoning } : {}),
    ...(finalized.toolCalls ? { toolCalls: finalized.toolCalls } : {}),
    ...(finalized.usage ? { usage: finalized.usage } : {}),
    ...(finalized.finishReason
      ? { finishReason: finalized.finishReason }
      : {}),
    ...(finalized.finishError
      ? { finishError: finalized.finishError }
      : {}),
  };
}

/**
 * OpenAI Chat Completions adapter with optional SSE stream + vision parts.
 */
export function createOpenAiCompatibleAdapter(
  options: OpenAiCompatibleOptions,
): LlmAdapter {
  const id = options.id ?? "openai-compatible";
  const endpoint = buildEndpoint(
    options.baseUrl,
    options.path ?? "/chat/completions",
  );
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const enableStream = options.enableStream !== false;
  const inputModalities = options.inputModalities ?? ["text"];

  async function post(
    request: LlmChatRequest,
    stream: boolean,
  ): Promise<Response> {
    if (request.signal?.aborted) {
      throw new DOMException("aborted", "AbortError");
    }
    try {
      const body = await buildBody(options, request, stream);
      const signal = requestSignal(options, request);
      const res = await doFetch(endpoint, {
        method: "POST",
        headers: buildAuthHeaders(options),
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      });
      if (!res.ok) {
        const text = await res.text();
        if (looksLikeOverflow(res.status, text)) {
          throw new ContextOverflowError(
            `openai-compatible overflow (${res.status}): ${text.slice(0, 400)}`,
          );
        }
        if (looksLikeRequestBodyLimit(res.status, text)) {
          throw new UnsupportedContentError(
            `openai-compatible request body too large (${res.status}): ${text.slice(0, 400)}`,
          );
        }
        throwHttpLlmError("openai-compatible", res.status, text, res.headers);
      }
      return res;
    } catch (err) {
      classifyCaughtStreamError(err, "openai-compatible");
    }
  }

  const adapter: LlmAdapter = {
    id,
    inputModalities,
    ...(options.systemPromptUpdate !== undefined
      ? { systemPromptUpdate: options.systemPromptUpdate }
      : {}),
    async chat(request: LlmChatRequest): Promise<LlmChatResponse> {
      const res = await post(request, false);
      const text = await res.text();
      return parseChatJson(text);
    },
  };

  if (enableStream) {
    adapter.stream = async function* (
      request: LlmChatRequest,
    ): AsyncIterable<LlmStreamEvent> {
      // The watchdog can only end the turn; only the request controller can
      // close the body read it walks away from.
      const idle = new AbortController();
      const res = await post(withExtraAbortSignal(request, idle.signal), true);
      try {
        yield* withStreamIdleTimeout(streamSse(res), {
          label: "openai-compatible",
          ...(request.signal ? { signal: request.signal } : {}),
          onIdleTimeout: () => idle.abort(),
          ...(options.idleTimeoutMs !== undefined
            ? { idleTimeoutMs: options.idleTimeoutMs }
            : {}),
        });
      } catch (err) {
        // Socket death mid-body (`terminated`) arrives here raw; classify it
        // so the retry loop sees TRANSPORT instead of UNKNOWN.
        classifyCaughtStreamError(err, "openai-compatible");
      }
    };
  }

  return adapter;
}

export { buildEndpoint as buildOpenAiCompatibleEndpoint };
export { collectLlmStream };
