import type {
  CompactionReason,
  SafetyNoticeKind,
  SessionEvent,
  UserMessageSource,
  WorkspaceBudgetTruncation,
} from "./session-events.js";
import { isPromptDelivery } from "./session-events.js";
import type { ToolCall, ToolResult } from "./tools.js";
import {
  isContentBlock,
  type MessageContent,
} from "./content.js";
import { parseTokenUsage } from "./token-usage.js";

const SAFETY_KINDS = new Set([
  "loop_soft",
  "loop_hard",
  "mistake_limit",
  "api_error",
]);

const COMPACTION_REASONS = new Set(["auto", "overflow", "manual"]);

/** Discriminator for loaders that may skip forward-compat rows. */
export type SessionEventParseCode =
  | "unknown-ignorable"
  | "unknown-required";

export class SessionEventParseError extends Error {
  constructor(
    message: string,
    readonly path: string = "",
    readonly code?: SessionEventParseCode,
  ) {
    super(path ? `${path}: ${message}` : message);
    this.name = "SessionEventParseError";
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseBudgetTruncations(
  raw: unknown,
  path: string,
): readonly WorkspaceBudgetTruncation[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new SessionEventParseError("budgetTruncations must be array", path);
  }
  const out: WorkspaceBudgetTruncation[] = [];
  for (let i = 0; i < raw.length; i++) {
    const row = raw[i];
    if (!isObject(row)) {
      throw new SessionEventParseError("invalid truncation row", `${path}[${i}]`);
    }
    const originalChars = row.originalChars;
    const keptChars = row.keptChars;
    if (typeof originalChars !== "number" || !Number.isFinite(originalChars)) {
      throw new SessionEventParseError(
        "originalChars must be number",
        `${path}[${i}]`,
      );
    }
    if (typeof keptChars !== "number" || !Number.isFinite(keptChars)) {
      throw new SessionEventParseError(
        "keptChars must be number",
        `${path}[${i}]`,
      );
    }
    out.push({
      section: reqString(row, "section", `${path}[${i}]`),
      originalChars,
      keptChars,
    });
  }
  return out;
}

/**
 * Parse optional durable `user/message.source` (DSH MessageSource subset).
 * Unknown plugin-shaped kinds are kept as `{ kind: "plugin", ... }` bags.
 */
function parseUserMessageSource(
  raw: unknown,
  path: string,
): UserMessageSource | undefined {
  if (raw === undefined) return undefined;
  if (!isObject(raw) || typeof raw.kind !== "string" || !raw.kind) {
    throw new SessionEventParseError("source.kind required", path);
  }
  const kind = raw.kind;
  const budgetTruncations = parseBudgetTruncations(
    raw.budgetTruncations,
    `${path}.budgetTruncations`,
  );
  const digest =
    typeof raw.digest === "string" ? raw.digest : undefined;

  if (kind === "user") {
    return { kind: "user" };
  }

  if (kind === "seat") {
    if (raw.form !== undefined && raw.form !== "speech") {
      throw new SessionEventParseError('seat form must be "speech"', path);
    }
    const channel = raw.channel;
    if (channel !== "parent" && channel !== "peer") {
      throw new SessionEventParseError(
        'seat.channel must be "parent" | "peer"',
        path,
      );
    }
    const fromSessionId = reqString(raw, "fromSessionId", path);
    const memberId =
      typeof raw.memberId === "string" && raw.memberId.trim()
        ? raw.memberId.trim()
        : undefined;
    const label =
      typeof raw.label === "string" && raw.label.trim()
        ? raw.label.trim()
        : undefined;
    return {
      kind: "seat",
      form: "speech",
      channel,
      fromSessionId,
      ...(memberId ? { memberId } : {}),
      ...(label ? { label } : {}),
    };
  }

  if (kind === "handoff") {
    if (raw.form !== undefined && raw.form !== "notice") {
      throw new SessionEventParseError('handoff form must be "notice"', path);
    }
    const via = raw.via;
    if (
      via !== "subagent"
      && via !== "parent-inbox"
      && via !== "peer-collab"
      && via !== "thread-stop"
    ) {
      throw new SessionEventParseError(
        'handoff.via must be "subagent" | "parent-inbox" | "peer-collab" | "thread-stop"',
        path,
      );
    }
    const fromSessionId = reqString(raw, "fromSessionId", path);
    const memberId =
      typeof raw.memberId === "string" && raw.memberId.trim()
        ? raw.memberId.trim()
        : undefined;
    const label =
      typeof raw.label === "string" && raw.label.trim()
        ? raw.label.trim()
        : undefined;
    return {
      kind: "handoff",
      form: "notice",
      via,
      fromSessionId,
      ...(memberId ? { memberId } : {}),
      ...(label ? { label } : {}),
    };
  }

  if (kind === "skill-catalog") {
    if (raw.form !== undefined && raw.form !== "catalog") {
      throw new SessionEventParseError(
        'skill-catalog form must be "catalog"',
        path,
      );
    }
    const entriesRaw = raw.entries;
    if (!Array.isArray(entriesRaw)) {
      throw new SessionEventParseError("entries must be array", path);
    }
    const entries: { name: string; description: string }[] = [];
    for (let i = 0; i < entriesRaw.length; i++) {
      const row = entriesRaw[i];
      if (!isObject(row)) {
        throw new SessionEventParseError("invalid catalog entry", `${path}.entries[${i}]`);
      }
      entries.push({
        name: reqString(row, "name", `${path}.entries[${i}]`),
        description: reqString(row, "description", `${path}.entries[${i}]`),
      });
    }
    return {
      kind: "skill-catalog",
      form: "catalog",
      entries,
      ...(raw.update === true ? { update: true } : {}),
      ...(digest !== undefined ? { digest } : {}),
      ...(budgetTruncations !== undefined ? { budgetTruncations } : {}),
    };
  }

  if (kind === "agent-instructions") {
    if (raw.form !== undefined && raw.form !== "instructions") {
      throw new SessionEventParseError(
        'agent-instructions form must be "instructions"',
        path,
      );
    }
    const changesRaw = raw.changes;
    if (!Array.isArray(changesRaw)) {
      throw new SessionEventParseError("changes must be array", path);
    }
    const changes: {
      action: "set" | "merge" | "clear";
      path?: string;
    }[] = [];
    for (let i = 0; i < changesRaw.length; i++) {
      const row = changesRaw[i];
      if (!isObject(row)) {
        throw new SessionEventParseError("invalid change", `${path}.changes[${i}]`);
      }
      const action = row.action;
      if (action !== "set" && action !== "merge" && action !== "clear") {
        throw new SessionEventParseError(
          'change.action must be "set" | "merge" | "clear"',
          `${path}.changes[${i}]`,
        );
      }
      const filePath =
        typeof row.path === "string" ? row.path : undefined;
      changes.push({
        action,
        ...(filePath !== undefined ? { path: filePath } : {}),
      });
    }
    return {
      kind: "agent-instructions",
      form: "instructions",
      changes,
      ...(digest !== undefined ? { digest } : {}),
      ...(budgetTruncations !== undefined ? { budgetTruncations } : {}),
    };
  }

  if (kind === "session-reference") {
    if (raw.form !== undefined && raw.form !== "recall") {
      throw new SessionEventParseError(
        'session-reference form must be "recall"',
        path,
      );
    }
    if (raw.version !== 1) {
      throw new SessionEventParseError(
        "session-reference version must be 1",
        path,
      );
    }
    const refsRaw = raw.references;
    if (!Array.isArray(refsRaw)) {
      throw new SessionEventParseError("references must be array", path);
    }
    const references: {
      sessionId: string;
      label: string;
      capturedThroughSeq: number | null;
      compacted: boolean;
      originalMessages: number;
      retainedMessages: number;
      omittedMessages: number;
      omittedBytes: number;
      truncated: boolean;
      inputIndex: number;
    }[] = [];
    for (let i = 0; i < refsRaw.length; i++) {
      const row = refsRaw[i];
      if (!isObject(row)) {
        throw new SessionEventParseError(
          "invalid reference",
          `${path}.references[${i}]`,
        );
      }
      const captured = row.capturedThroughSeq;
      if (
        captured !== null &&
        (typeof captured !== "number" || !Number.isSafeInteger(captured))
      ) {
        throw new SessionEventParseError(
          "capturedThroughSeq must be null or safe integer",
          `${path}.references[${i}]`,
        );
      }
      references.push({
        sessionId: reqString(row, "sessionId", `${path}.references[${i}]`),
        label: reqString(row, "label", `${path}.references[${i}]`),
        capturedThroughSeq: captured,
        compacted: row.compacted === true,
        originalMessages: reqSafeInt(
          row,
          "originalMessages",
          `${path}.references[${i}]`,
        ),
        retainedMessages: reqSafeInt(
          row,
          "retainedMessages",
          `${path}.references[${i}]`,
        ),
        omittedMessages: reqSafeInt(
          row,
          "omittedMessages",
          `${path}.references[${i}]`,
        ),
        omittedBytes: reqSafeInt(
          row,
          "omittedBytes",
          `${path}.references[${i}]`,
        ),
        truncated: row.truncated === true,
        inputIndex: reqSafeInt(row, "inputIndex", `${path}.references[${i}]`),
      });
    }
    return {
      kind: "session-reference",
      form: "recall",
      version: 1,
      references,
    };
  }

  if (kind === "context-fragment") {
    if (raw.form !== undefined && raw.form !== "fragment") {
      throw new SessionEventParseError(
        'context-fragment form must be "fragment"',
        path,
      );
    }
    const fragmentId = reqString(raw, "fragmentId", path);
    const fragmentKind = raw.fragmentKind;
    if (
      fragmentKind !== "additional_context" &&
      fragmentKind !== "recap" &&
      fragmentKind !== "generic"
    ) {
      throw new SessionEventParseError(
        'fragmentKind must be "additional_context" | "recap" | "generic"',
        path,
      );
    }
    return {
      kind: "context-fragment",
      form: "fragment",
      fragmentId,
      fragmentKind,
      ...(digest !== undefined ? { digest } : {}),
      ...(raw.update === true ? { update: true } : {}),
      ...(budgetTruncations !== undefined ? { budgetTruncations } : {}),
    };
  }

  if (kind === "auto-continue") {
    const round = raw.round;
    if (
      typeof round !== "number" ||
      !Number.isSafeInteger(round) ||
      round < 1
    ) {
      throw new SessionEventParseError(
        "auto-continue round must be a positive integer",
        path,
      );
    }
    return { kind: "auto-continue", round };
  }

  if (kind === "tool-registry") {
    if (raw.form !== undefined && raw.form !== "update") {
      throw new SessionEventParseError(
        'tool-registry form must be "update"',
        path,
      );
    }
    const added = parseStringNameList(raw.added, `${path}.added`);
    const removed = parseStringNameList(raw.removed, `${path}.removed`);
    const headerSeq = raw.headerSeq;
    if (
      headerSeq !== undefined &&
      (typeof headerSeq !== "number" ||
        !Number.isSafeInteger(headerSeq) ||
        headerSeq < 0)
    ) {
      throw new SessionEventParseError(
        "headerSeq must be a non-negative safe integer",
        path,
      );
    }
    return {
      kind: "tool-registry",
      form: "update",
      added,
      removed,
      ...(headerSeq !== undefined ? { headerSeq } : {}),
    };
  }

  // plugin + forward-compat opaque kinds: keep as plugin bag when kind is plugin,
  // otherwise wrap unknown kinds as plugin with the durable kind string preserved
  // via a `plugin` label when absent.
  if (kind === "plugin") {
    const out: { kind: "plugin"; plugin?: string; form?: string; [key: string]: unknown } = {
      kind: "plugin",
    };
    for (const [k, v] of Object.entries(raw)) {
      if (k === "kind") continue;
      out[k] = v;
    }
    return out;
  }

  // Unknown producer kinds: preserve for Face opaque rendering (merge-extensible).
  return {
    kind: "plugin",
    plugin: kind,
    ...Object.fromEntries(
      Object.entries(raw).filter(([k]) => k !== "kind"),
    ),
  };
}

function parseStringNameList(raw: unknown, path: string): string[] {
  if (!Array.isArray(raw)) {
    throw new SessionEventParseError("must be a string array", path);
  }
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const name = raw[i];
    if (typeof name !== "string" || !name.trim()) {
      throw new SessionEventParseError(
        "each entry must be a non-empty string",
        `${path}[${i}]`,
      );
    }
    out.push(name);
  }
  return out;
}

function reqString(
  obj: Record<string, unknown>,
  key: string,
  path: string,
): string {
  const v = obj[key];
  if (typeof v !== "string") {
    throw new SessionEventParseError(`expected string "${key}"`, path);
  }
  return v;
}

function reqSafeInt(
  obj: Record<string, unknown>,
  key: string,
  path: string,
): number {
  const v = obj[key];
  if (typeof v !== "number" || !Number.isSafeInteger(v)) {
    throw new SessionEventParseError(
      `expected safe integer "${key}"`,
      path,
    );
  }
  return v;
}

function optString(
  obj: Record<string, unknown>,
  key: string,
): string | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string") {
    throw new SessionEventParseError(`expected string "${key}"`);
  }
  return v;
}

function optNumber(
  obj: Record<string, unknown>,
  key: string,
): number | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new SessionEventParseError(`expected number "${key}"`);
  }
  return v;
}

function parseToolCall(value: unknown, path: string): ToolCall {
  if (!isObject(value)) {
    throw new SessionEventParseError("expected tool call object", path);
  }
  return {
    id: reqString(value, "id", path),
    name: reqString(value, "name", path),
    arguments: value.arguments,
  };
}

function parseToolResult(value: unknown, path: string): ToolResult {
  if (!isObject(value)) {
    throw new SessionEventParseError("expected tool result object", path);
  }
  const isError = value.isError;
  if (isError !== undefined && typeof isError !== "boolean") {
    throw new SessionEventParseError("isError must be boolean", path);
  }
  const meta = value.meta;
  if (meta !== undefined) {
    if (meta === null || typeof meta !== "object" || Array.isArray(meta)) {
      throw new SessionEventParseError("meta must be a JSON object", path);
    }
  }
  let error: ToolResult["error"];
  const errorRaw = value.error;
  if (errorRaw !== undefined) {
    if (!isObject(errorRaw)) {
      throw new SessionEventParseError("error must be an object", path);
    }
    error = {
      name: reqString(errorRaw, "name", `${path}.error`),
      code: reqString(errorRaw, "code", `${path}.error`),
    };
  }
  return {
    toolCallId: reqString(value, "toolCallId", path),
    name: reqString(value, "name", path),
    content: parseMessageContent(value.content, `${path}.content`),
    ...(isError === true ? { isError: true as const } : {}),
    ...(error !== undefined ? { error } : {}),
    ...(meta !== undefined
      ? { meta: meta as Readonly<Record<string, unknown>> }
      : {}),
  };
}

function parseToolCalls(
  value: unknown,
  path: string,
): readonly ToolCall[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new SessionEventParseError("toolCalls must be array", path);
  }
  return value.map((c, i) => parseToolCall(c, `${path}[${i}]`));
}

function parseMessageContent(value: unknown, path: string): MessageContent {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) {
    throw new SessionEventParseError(
      "content must be string or ContentBlock[]",
      path,
    );
  }
  const blocks = value.map((block, i) => {
    if (!isContentBlock(block)) {
      throw new SessionEventParseError("invalid ContentBlock", `${path}[${i}]`);
    }
    return block;
  });
  return blocks;
}

/**
 * Strict parse of an unknown value into a `SessionEvent`.
 * Prefer this over the loose type-only `isSessionEvent` for I/O boundaries.
 */
export function parseSessionEvent(value: unknown): SessionEvent {
  if (!isObject(value)) {
    throw new SessionEventParseError("expected object");
  }
  const type = value.type;
  if (typeof type !== "string") {
    throw new SessionEventParseError("expected string type");
  }
  const ts = value.ts;
  if (typeof ts !== "number" || !Number.isFinite(ts)) {
    throw new SessionEventParseError("expected finite number ts");
  }

  switch (type) {
    case "turn/start":
      return {
        type,
        ts,
        turnId: reqString(value, "turnId", type),
      };
    case "turn/end": {
      const reasonRaw = value.reason;
      if (!isObject(reasonRaw) || typeof reasonRaw.kind !== "string") {
        throw new SessionEventParseError("reason must be an object with kind", type);
      }
      const kind = reasonRaw.kind;
      if (
        kind !== "completed"
        && kind !== "aborted"
        && kind !== "error"
        && kind !== "max-tokens"
        && kind !== "interrupted"
        && kind !== "blocked"
        && kind !== "forked"
      ) {
        throw new SessionEventParseError(`unknown turn/end reason kind "${kind}"`, type);
      }
      return {
        type,
        ts,
        turnId: reqString(value, "turnId", type),
        reason: reasonRaw as import("./session-events.js").TurnEndReason,
      };
    }
    case "session/end-seed": {
      const inherited = value.inherited;
      if (inherited !== undefined && typeof inherited !== "boolean") {
        throw new SessionEventParseError("inherited must be a boolean", type);
      }
      return {
        type,
        ts,
        ...(inherited === true ? { inherited: true as const } : {}),
      };
    }
    case "step/start":
    case "step/end":
      return {
        type,
        ts,
        turnId: reqString(value, "turnId", type),
        stepId: reqString(value, "stepId", type),
      };
    case "user/message": {
      const rpcId = optString(value, "rpcId");
      const messageId = optString(value, "messageId");
      const source = parseUserMessageSource(value.source, `${type}.source`);
      const rpcIdsRaw = value.rpcIds;
      const rpcIds = Array.isArray(rpcIdsRaw)
        ? rpcIdsRaw.filter((id): id is string => typeof id === "string" && id.length > 0)
        : undefined;
      return {
        type,
        ts,
        turnId: reqString(value, "turnId", type),
        content: parseMessageContent(value.content, `${type}.content`),
        ...(messageId !== undefined ? { messageId } : {}),
        ...(source !== undefined ? { source } : {}),
        ...(rpcId !== undefined ? { rpcId } : {}),
        ...(rpcIds !== undefined && rpcIds.length > 0 ? { rpcIds } : {}),
      };
    }
    case "assistant/chunk": {
      const kindRaw = value.kind;
      const kind =
        kindRaw === "reasoning" ||
        kindRaw === "text" ||
        kindRaw === "usage" ||
        kindRaw === "tool-call"
          ? kindRaw
          : undefined;
      const index =
        typeof value.index === "number" && Number.isFinite(value.index)
          ? Math.floor(value.index)
          : undefined;
      const usage =
        value.usage === undefined
          ? undefined
          : (() => {
              try {
                return parseTokenUsage(value.usage);
              } catch (err) {
                throw new SessionEventParseError(
                  err instanceof Error ? err.message : "invalid usage",
                  `${type}.usage`,
                );
              }
            })();
      if (kind === "usage" && usage === undefined) {
        throw new SessionEventParseError(
          'kind "usage" requires usage object',
          type,
        );
      }
      const toolCallId = optString(value, "toolCallId");
      const toolName = optString(value, "toolName");
      const argumentsDelta = optString(value, "argumentsDelta");
      if (kind === "tool-call") {
        if (!toolCallId) {
          throw new SessionEventParseError(
            'kind "tool-call" requires toolCallId',
            type,
          );
        }
        const delta =
          argumentsDelta ??
          (typeof value.text === "string" ? value.text : "");
        return {
          type,
          ts,
          turnId: reqString(value, "turnId", type),
          stepId: reqString(value, "stepId", type),
          text: delta,
          kind: "tool-call" as const,
          ...(index !== undefined ? { index } : {}),
          toolCallId,
          ...(toolName !== undefined ? { toolName } : {}),
          argumentsDelta: delta,
        };
      }
      const text =
        kind === "usage"
          ? typeof value.text === "string"
            ? value.text
            : ""
          : reqString(value, "text", type);
      return {
        type,
        ts,
        turnId: reqString(value, "turnId", type),
        stepId: reqString(value, "stepId", type),
        text,
        ...(kind ? { kind } : {}),
        ...(index !== undefined ? { index } : {}),
        ...(usage !== undefined ? { usage } : {}),
      };
    }
    case "assistant/message": {
      const toolCalls = parseToolCalls(value.toolCalls, `${type}.toolCalls`);
      const reasoning = optString(value, "reasoning");
      const interrupted =
        value.interrupted === undefined
          ? undefined
          : value.interrupted === true
            ? true
            : (() => {
                throw new SessionEventParseError(
                  'expected boolean "interrupted"',
                  type,
                );
              })();
      const usage =
        value.usage === undefined
          ? undefined
          : (() => {
              try {
                return parseTokenUsage(value.usage);
              } catch (err) {
                throw new SessionEventParseError(
                  err instanceof Error ? err.message : "invalid usage",
                  `${type}.usage`,
                );
              }
            })();
      return {
        type,
        ts,
        turnId: reqString(value, "turnId", type),
        stepId: reqString(value, "stepId", type),
        content: reqString(value, "content", type),
        ...(toolCalls ? { toolCalls } : {}),
        ...(reasoning !== undefined ? { reasoning } : {}),
        ...(interrupted !== undefined ? { interrupted } : {}),
        ...(usage !== undefined ? { usage } : {}),
      };
    }
    case "tool/call":
      return {
        type,
        ts,
        turnId: reqString(value, "turnId", type),
        stepId: reqString(value, "stepId", type),
        call: parseToolCall(value.call, `${type}.call`),
      };
    case "tool/result":
      return {
        type,
        ts,
        turnId: reqString(value, "turnId", type),
        stepId: reqString(value, "stepId", type),
        result: parseToolResult(value.result, `${type}.result`),
      };
    case "prompt/admitted": {
      const delivery = value.delivery;
      if (delivery !== undefined && !isPromptDelivery(delivery)) {
        throw new SessionEventParseError(
          'delivery must be "steer" | "queue"',
          type,
        );
      }
      const rpcId = optString(value, "rpcId");
      const source = parseUserMessageSource(value.source, `${type}.source`);
      return {
        type,
        ts,
        admitId: reqString(value, "admitId", type),
        content: parseMessageContent(value.content, `${type}.content`),
        ...(delivery === "steer" ? { delivery: "steer" as const } : {}),
        // persist queue explicitly if client sent it
        ...(delivery === "queue" ? { delivery: "queue" as const } : {}),
        ...(rpcId !== undefined ? { rpcId } : {}),
        ...(source !== undefined ? { source } : {}),
      };
    }
    case "prompt/promoted":
      return {
        type,
        ts,
        admitId: reqString(value, "admitId", type),
      };
    case "prompt/withdrawn":
      return {
        type,
        ts,
        admitId: reqString(value, "admitId", type),
      };
    case "safety/notice": {
      const kind = reqString(value, "kind", type);
      if (!SAFETY_KINDS.has(kind)) {
        throw new SessionEventParseError(`unknown safety kind "${kind}"`, type);
      }
      const toolName = optString(value, "toolName");
      const count = optNumber(value, "count");
      return {
        type,
        ts,
        turnId: reqString(value, "turnId", type),
        kind: kind as SafetyNoticeKind,
        content: reqString(value, "content", type),
        ...(toolName !== undefined ? { toolName } : {}),
        ...(count !== undefined ? { count } : {}),
      };
    }
    case "context/compaction": {
      const reason = reqString(value, "reason", type);
      if (!COMPACTION_REASONS.has(reason)) {
        throw new SessionEventParseError(
          `unknown compaction reason "${reason}"`,
          type,
        );
      }
      const turnId = optString(value, "turnId");
      const shadowedRaw = value.shadowedTokenCount;
      let shadowedTokenCount: number | undefined;
      if (shadowedRaw !== undefined) {
        if (
          typeof shadowedRaw !== "number" ||
          !Number.isInteger(shadowedRaw) ||
          shadowedRaw < 0
        ) {
          throw new SessionEventParseError(
            "shadowedTokenCount must be a non-negative integer",
            `${type}.shadowedTokenCount`,
          );
        }
        shadowedTokenCount = shadowedRaw;
      }
      return {
        type,
        ts,
        reason: reason as CompactionReason,
        summary: reqString(value, "summary", type),
        recent: reqString(value, "recent", type),
        ...(turnId !== undefined ? { turnId } : {}),
        ...(shadowedTokenCount !== undefined ? { shadowedTokenCount } : {}),
      };
    }
    case "session/title": {
      const sourceRaw = value.source;
      if (
        sourceRaw === null ||
        typeof sourceRaw !== "object" ||
        !("kind" in sourceRaw)
      ) {
        throw new SessionEventParseError("source.kind required", type);
      }
      const kind = Reflect.get(sourceRaw, "kind");
      if (kind !== "fallback" && kind !== "user") {
        throw new SessionEventParseError(
          'source.kind must be "fallback" | "user"',
          type,
        );
      }
      const messageSeqs = Reflect.get(value, "messageSeqs");
      let seqs: readonly number[] | undefined;
      if (messageSeqs !== undefined) {
        if (
          !Array.isArray(messageSeqs) ||
          !messageSeqs.every((n) => typeof n === "number" && Number.isFinite(n))
        ) {
          throw new SessionEventParseError(
            "messageSeqs must be number[]",
            type,
          );
        }
        seqs = messageSeqs as number[];
      }
      return {
        type,
        ts,
        title: reqString(value, "title", type),
        source: { kind },
        ...(seqs !== undefined ? { messageSeqs: seqs } : {}),
      };
    }
    case "approval/asked": {
      const argsSummary = optString(value, "argsSummary");
      const turnId = optString(value, "turnId");
      const stepId = optString(value, "stepId");
      const categoryRaw = optString(value, "category");
      const category =
        categoryRaw === "tool" ||
        categoryRaw === "network" ||
        categoryRaw === "escalation" ||
        categoryRaw === "path-overreach"
          ? categoryRaw
          : undefined;
      const networkHost = optString(value, "networkHost");
      const networkProtocol = optString(value, "networkProtocol");
      return {
        type,
        ts,
        approvalId: reqString(value, "approvalId", type),
        toolCallId: reqString(value, "toolCallId", type),
        toolName: reqString(value, "toolName", type),
        reason: reqString(value, "reason", type),
        ...(argsSummary !== undefined ? { argsSummary } : {}),
        ...(category !== undefined ? { category } : {}),
        ...(networkHost !== undefined ? { networkHost } : {}),
        ...(networkProtocol !== undefined ? { networkProtocol } : {}),
        ...(turnId !== undefined ? { turnId } : {}),
        ...(stepId !== undefined ? { stepId } : {}),
      };
    }
    case "path/allowlisted": {
      return {
        type,
        ts,
        path: reqString(value, "path", type),
      };
    }
    case "approval/decided": {
      const decisionRaw = reqString(value, "decision", type);
      if (decisionRaw !== "allow" && decisionRaw !== "deny") {
        throw new SessionEventParseError(
          'decision must be "allow" | "deny"',
          type,
        );
      }
      const sourceRaw = reqString(value, "source", type);
      if (
        sourceRaw !== "user" &&
        sourceRaw !== "cancel" &&
        sourceRaw !== "timeout"
      ) {
        throw new SessionEventParseError(
          'source must be "user" | "cancel" | "timeout"',
          type,
        );
      }
      return {
        type,
        ts,
        approvalId: reqString(value, "approvalId", type),
        decision: decisionRaw,
        source: sourceRaw,
      };
    }
    case "command/run": {
      const args = optString(value, "args");
      const sourceRaw = value.source;
      if (
        sourceRaw === null ||
        typeof sourceRaw !== "object" ||
        !("kind" in sourceRaw) ||
        Reflect.get(sourceRaw, "kind") !== "user"
      ) {
        throw new SessionEventParseError('source.kind must be "user"', type);
      }
      return {
        type,
        ts,
        commandId: reqString(value, "commandId", type),
        name: reqString(value, "name", type),
        source: { kind: "user" },
        ...(args !== undefined ? { args } : {}),
      };
    }
    case "command/done": {
      const kindRaw = reqString(value, "kind", type);
      if (kindRaw !== "success" && kindRaw !== "error") {
        throw new SessionEventParseError(
          'kind must be "success" | "error"',
          type,
        );
      }
      const text = optString(value, "text");
      const sourceEventSeq = optNumber(value, "sourceEventSeq");
      return {
        type,
        ts,
        commandId: reqString(value, "commandId", type),
        kind: kindRaw,
        ...(text !== undefined ? { text } : {}),
        ...(sourceEventSeq !== undefined ? { sourceEventSeq } : {}),
      };
    }
    case "todo/write": {
      const todosRaw = value.todos;
      if (!Array.isArray(todosRaw)) {
        throw new SessionEventParseError("todos must be array", type);
      }
      const todos: {
        content: string;
        status: "pending" | "in_progress" | "completed";
      }[] = [];
      for (let i = 0; i < todosRaw.length; i++) {
        const row = todosRaw[i];
        if (row === null || typeof row !== "object") {
          throw new SessionEventParseError("invalid todo item", `${type}[${i}]`);
        }
        const content = Reflect.get(row, "content");
        const status = Reflect.get(row, "status");
        if (typeof content !== "string" || !content.trim()) {
          throw new SessionEventParseError(
            "todo.content must be non-empty string",
            `${type}[${i}]`,
          );
        }
        if (
          status !== "pending" &&
          status !== "in_progress" &&
          status !== "completed"
        ) {
          throw new SessionEventParseError(
            'todo.status must be "pending" | "in_progress" | "completed"',
            `${type}[${i}]`,
          );
        }
        todos.push({ content: content.trim(), status });
      }
      return { type, ts, todos };
    }
    case "permission/preset":
      return {
        type,
        ts,
        preset: reqString(value, "preset", type),
      };
    case "sandbox/mode": {
      const mode = reqString(value, "mode", type);
      if (
        mode !== "read-only" &&
        mode !== "workspace-write" &&
        mode !== "danger-full-access"
      ) {
        throw new SessionEventParseError(
          'mode must be "read-only" | "workspace-write" | "danger-full-access"',
          type,
        );
      }
      return { type, ts, mode };
    }
    case "approval/policy": {
      const policy = reqString(value, "policy", type);
      if (policy !== "ask" && policy !== "never") {
        throw new SessionEventParseError(
          'policy must be "ask" | "never"',
          type,
        );
      }
      return { type, ts, policy };
    }
    case "plan/mode": {
      const active = value.active;
      if (typeof active !== "boolean") {
        throw new SessionEventParseError("active must be boolean", type);
      }
      return { type, ts, active };
    }
    case "feedback/record": {
      const textRaw = value.text;
      const text =
        typeof textRaw === "string" && textRaw.trim().length > 0
          ? textRaw.trim()
          : undefined;
      const categoryRaw = value.category;
      const category =
        categoryRaw === "task-result" ||
        categoryRaw === "instruction-following" ||
        categoryRaw === "product-interaction" ||
        categoryRaw === "service-stability" ||
        categoryRaw === "resource-cost" ||
        categoryRaw === "security-privacy-permission" ||
        categoryRaw === "other"
          ? categoryRaw
          : undefined;
      if (categoryRaw !== undefined && category === undefined) {
        throw new SessionEventParseError("invalid feedback category", type);
      }
      const sliceIdRaw = value.sliceId;
      const sliceId =
        typeof sliceIdRaw === "string" && sliceIdRaw.trim().length > 0
          ? sliceIdRaw.trim()
          : undefined;
      return {
        type,
        ts,
        ...(text !== undefined ? { text } : {}),
        ...(category !== undefined ? { category } : {}),
        ...(sliceId !== undefined ? { sliceId } : {}),
      };
    }
    case "request/header": {
      const reasonRaw = value.reason;
      const reason =
        reasonRaw === "initial" ||
        reasonRaw === "resume" ||
        reasonRaw === "change"
          ? reasonRaw
          : undefined;
      if (!reason) {
        throw new SessionEventParseError("invalid request/header reason", type);
      }
      const headerRaw = value.header;
      if (!headerRaw || typeof headerRaw !== "object" || Array.isArray(headerRaw)) {
        throw new SessionEventParseError("header required", type);
      }
      const configRaw = (headerRaw as { config?: unknown }).config;
      if (!configRaw || typeof configRaw !== "object" || Array.isArray(configRaw)) {
        throw new SessionEventParseError("header.config required", type);
      }
      const configRecord = configRaw as Record<string, unknown>;
      const provider = reqString(configRecord, "provider", `${type}.config`);
      const model = reqString(configRecord, "model", `${type}.config`);
      const reasoningEffort = optString(configRecord, "reasoningEffort");
      const contextWindowRaw = configRecord.contextWindow;
      const contextWindow =
        typeof contextWindowRaw === "number" &&
        Number.isInteger(contextWindowRaw) &&
        contextWindowRaw > 0
          ? contextWindowRaw
          : undefined;
      const systemRaw = (headerRaw as { system?: unknown }).system;
      const system =
        typeof systemRaw === "string" && systemRaw.length > 0
          ? systemRaw
          : undefined;
      const systemTokensRaw = (headerRaw as { systemTokens?: unknown })
        .systemTokens;
      const systemTokens =
        typeof systemTokensRaw === "number" &&
        Number.isFinite(systemTokensRaw) &&
        systemTokensRaw >= 0
          ? Math.floor(systemTokensRaw)
          : undefined;
      const systemHashRaw = (headerRaw as { systemHash?: unknown }).systemHash;
      const systemHash =
        typeof systemHashRaw === "string" && systemHashRaw.length > 0
          ? systemHashRaw
          : undefined;
      const toolsTokensRaw = (headerRaw as { toolsTokens?: unknown })
        .toolsTokens;
      const toolsTokens =
        typeof toolsTokensRaw === "number" &&
        Number.isFinite(toolsTokensRaw) &&
        toolsTokensRaw >= 0
          ? Math.floor(toolsTokensRaw)
          : undefined;
      const toolsRaw = (headerRaw as { tools?: unknown }).tools;
      let tools:
        | {
            name: string;
            description: string;
            parameters: Record<string, unknown>;
          }[]
        | undefined;
      if (Array.isArray(toolsRaw)) {
        tools = [];
        for (const row of toolsRaw) {
          if (!row || typeof row !== "object") continue;
          const r = row as Record<string, unknown>;
          const name = typeof r.name === "string" ? r.name.trim() : "";
          if (!name) continue;
          const description =
            typeof r.description === "string" ? r.description : "";
          const parameters =
            r.parameters &&
            typeof r.parameters === "object" &&
            !Array.isArray(r.parameters)
              ? (r.parameters as Record<string, unknown>)
              : {};
          tools.push({ name, description, parameters });
        }
        if (tools.length === 0) tools = undefined;
      }
      const adapterDefaultsRaw = (headerRaw as { adapterDefaults?: unknown })
        .adapterDefaults;
      let adapterDefaults:
        | { reasoningEffort?: boolean; maxTokens?: boolean }
        | undefined;
      if (
        adapterDefaultsRaw !== undefined &&
        typeof adapterDefaultsRaw === "object" &&
        !Array.isArray(adapterDefaultsRaw)
      ) {
        adapterDefaults = {};
        const re = (adapterDefaultsRaw as { reasoningEffort?: unknown })
          .reasoningEffort;
        const mt = (adapterDefaultsRaw as { maxTokens?: unknown }).maxTokens;
        if (re === true) adapterDefaults.reasoningEffort = true;
        if (mt === true) adapterDefaults.maxTokens = true;
        if (Object.keys(adapterDefaults).length === 0) adapterDefaults = undefined;
      }
      return {
        type,
        ts,
        turnId: reqString(value, "turnId", type),
        reason,
        header: {
          config: {
            provider,
            model,
            ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
            ...(contextWindow !== undefined ? { contextWindow } : {}),
          },
          ...(system !== undefined ? { system } : {}),
          ...(systemTokens !== undefined ? { systemTokens } : {}),
          ...(systemHash !== undefined ? { systemHash } : {}),
          ...(tools !== undefined ? { tools } : {}),
          ...(toolsTokens !== undefined ? { toolsTokens } : {}),
          ...(adapterDefaults ? { adapterDefaults } : {}),
        },
      };
    }
    case "llm/retry": {
      const modeRaw = value.mode;
      const mode =
        modeRaw === "normal" || modeRaw === "always" ? modeRaw : undefined;
      if (!mode) {
        throw new SessionEventParseError("invalid llm/retry mode", type);
      }
      const failureRaw = value.failure;
      if (
        !failureRaw ||
        typeof failureRaw !== "object" ||
        Array.isArray(failureRaw)
      ) {
        throw new SessionEventParseError("failure required", type);
      }
      const f = failureRaw as Record<string, unknown>;
      const delayMs = value.delayMs;
      if (typeof delayMs !== "number" || !Number.isFinite(delayMs) || delayMs < 0) {
        throw new SessionEventParseError("delayMs must be a non-negative number", type);
      }
      const retry = value.retry;
      if (typeof retry !== "number" || !Number.isInteger(retry) || retry < 1) {
        throw new SessionEventParseError("retry must be a positive integer", type);
      }
      const maxRetriesRaw = value.maxRetries;
      const maxRetries =
        typeof maxRetriesRaw === "number" &&
        Number.isInteger(maxRetriesRaw) &&
        maxRetriesRaw >= 0
          ? maxRetriesRaw
          : undefined;
      const statusRaw = f.status;
      const status =
        typeof statusRaw === "number" && Number.isInteger(statusRaw)
          ? statusRaw
          : undefined;
      const pra = f.providerRetryAfterMs;
      const providerRetryAfterMs =
        typeof pra === "number" && Number.isFinite(pra) && pra >= 0
          ? pra
          : undefined;
      const provider = optString(value, "provider");
      return {
        type,
        ts,
        turnId: reqString(value, "turnId", type),
        stepId: reqString(value, "stepId", type),
        retryId: reqString(value, "retryId", type),
        retry,
        ...(maxRetries !== undefined ? { maxRetries } : {}),
        delayMs,
        mode,
        failure: {
          message: reqString(f, "message", `${type}.failure`),
          code: reqString(f, "code", `${type}.failure`),
          ...(status !== undefined ? { status } : {}),
          ...(providerRetryAfterMs !== undefined
            ? { providerRetryAfterMs }
            : {}),
        },
        ...(provider !== undefined ? { provider } : {}),
      };
    }
    case "llm/retry-started": {
      const retry = value.retry;
      if (typeof retry !== "number" || !Number.isInteger(retry) || retry < 1) {
        throw new SessionEventParseError("retry must be a positive integer", type);
      }
      return {
        type,
        ts,
        turnId: reqString(value, "turnId", type),
        stepId: reqString(value, "stepId", type),
        retryId: reqString(value, "retryId", type),
        retry,
      };
    }
    case "image/offload": {
      const targetsRaw = value.targets;
      if (!Array.isArray(targetsRaw) || targetsRaw.length === 0) {
        throw new SessionEventParseError(
          "targets must be a nonempty array",
          type,
        );
      }
      const seenSeq = new Set<number>();
      const targets: import("./session-events.js").ImageOffloadTarget[] = [];
      for (let ti = 0; ti < targetsRaw.length; ti++) {
        const row = targetsRaw[ti];
        if (row === null || typeof row !== "object" || Array.isArray(row)) {
          throw new SessionEventParseError(
            "invalid target",
            `${type}.targets[${ti}]`,
          );
        }
        const seq = Reflect.get(row, "seq");
        const indexesRaw = Reflect.get(row, "imageIndexes");
        if (
          typeof seq !== "number" ||
          !Number.isSafeInteger(seq) ||
          seq < 0 ||
          Object.is(seq, -0)
        ) {
          throw new SessionEventParseError(
            "seq must be a non-negative safe integer",
            `${type}.targets[${ti}]`,
          );
        }
        if (seenSeq.has(seq)) {
          throw new SessionEventParseError(
            `duplicate target seq ${seq}`,
            type,
          );
        }
        seenSeq.add(seq);
        if (!Array.isArray(indexesRaw) || indexesRaw.length === 0) {
          throw new SessionEventParseError(
            "imageIndexes must be a nonempty array",
            `${type}.targets[${ti}]`,
          );
        }
        let previous = -1;
        const imageIndexes: number[] = [];
        for (let ii = 0; ii < indexesRaw.length; ii++) {
          const index = indexesRaw[ii];
          if (
            typeof index !== "number" ||
            !Number.isSafeInteger(index) ||
            index < 0 ||
            Object.is(index, -0) ||
            index <= previous
          ) {
            throw new SessionEventParseError(
              "imageIndexes must be strictly increasing non-negative safe integers",
              `${type}.targets[${ti}]`,
            );
          }
          previous = index;
          imageIndexes.push(index);
        }
        targets.push({ seq, imageIndexes });
      }
      return { type, ts, targets };
    }
    case "workspace/changes": {
      const turnId = reqString(value, "turnId", type);
      const summaryRaw = Reflect.get(value, "summary");
      if (
        summaryRaw === null ||
        typeof summaryRaw !== "object" ||
        Array.isArray(summaryRaw)
      ) {
        throw new SessionEventParseError("summary required", type);
      }
      const summaryObj = summaryRaw as Record<string, unknown>;
      const summaryTurn = Reflect.get(summaryObj, "turnId");
      const cwd = Reflect.get(summaryObj, "cwd");
      const filesRaw = Reflect.get(summaryObj, "files");
      const total = Reflect.get(summaryObj, "total");
      const added = Reflect.get(summaryObj, "added");
      const deleted = Reflect.get(summaryObj, "deleted");
      if (typeof summaryTurn !== "string" || !summaryTurn.trim()) {
        throw new SessionEventParseError("summary.turnId required", type);
      }
      if (summaryTurn !== turnId) {
        throw new SessionEventParseError(
          "summary.turnId must match event.turnId",
          type,
        );
      }
      if (typeof cwd !== "string") {
        throw new SessionEventParseError("summary.cwd must be string", type);
      }
      if (!Array.isArray(filesRaw)) {
        throw new SessionEventParseError("summary.files must be array", type);
      }
      if (
        typeof total !== "number" ||
        !Number.isFinite(total) ||
        total < 0 ||
        typeof added !== "number" ||
        !Number.isFinite(added) ||
        added < 0 ||
        typeof deleted !== "number" ||
        !Number.isFinite(deleted) ||
        deleted < 0
      ) {
        throw new SessionEventParseError(
          "summary total/added/deleted must be non-negative numbers",
          type,
        );
      }
      const files: import("./workspace-changes.js").WorkspaceChangedFile[] = [];
      for (let i = 0; i < filesRaw.length; i++) {
        const row = filesRaw[i];
        if (row === null || typeof row !== "object" || Array.isArray(row)) {
          throw new SessionEventParseError(
            "invalid changed file",
            `${type}.summary.files[${i}]`,
          );
        }
        const path = Reflect.get(row, "path");
        const display = Reflect.get(row, "display");
        const fAdded = Reflect.get(row, "added");
        const fDeleted = Reflect.get(row, "deleted");
        const binary = Reflect.get(row, "binary");
        const oversized = Reflect.get(row, "oversized");
        if (typeof path !== "string" || !path.trim()) {
          throw new SessionEventParseError(
            "file.path must be non-empty string",
            `${type}.summary.files[${i}]`,
          );
        }
        if (typeof display !== "string" || !display.trim()) {
          throw new SessionEventParseError(
            "file.display must be non-empty string",
            `${type}.summary.files[${i}]`,
          );
        }
        if (
          typeof fAdded !== "number" ||
          !Number.isFinite(fAdded) ||
          fAdded < 0 ||
          typeof fDeleted !== "number" ||
          !Number.isFinite(fDeleted) ||
          fDeleted < 0
        ) {
          throw new SessionEventParseError(
            "file.added/deleted must be non-negative numbers",
            `${type}.summary.files[${i}]`,
          );
        }
        if (binary !== undefined && binary !== true) {
          throw new SessionEventParseError(
            "file.binary must be true when set",
            `${type}.summary.files[${i}]`,
          );
        }
        if (oversized !== undefined && oversized !== true) {
          throw new SessionEventParseError(
            "file.oversized must be true when set",
            `${type}.summary.files[${i}]`,
          );
        }
        files.push({
          path,
          display,
          added: fAdded,
          deleted: fDeleted,
          ...(binary === true ? { binary: true as const } : {}),
          ...(oversized === true ? { oversized: true as const } : {}),
        });
      }
      const snapshotRaw = Reflect.get(summaryObj, "snapshot");
      let snapshot:
        | { readonly before: string; readonly after: string }
        | undefined;
      if (snapshotRaw !== undefined) {
        if (
          snapshotRaw === null ||
          typeof snapshotRaw !== "object" ||
          Array.isArray(snapshotRaw)
        ) {
          throw new SessionEventParseError("invalid summary.snapshot", type);
        }
        const before = Reflect.get(snapshotRaw, "before");
        const after = Reflect.get(snapshotRaw, "after");
        if (typeof before !== "string" || typeof after !== "string") {
          throw new SessionEventParseError(
            "summary.snapshot.before/after must be strings",
            type,
          );
        }
        snapshot = { before, after };
      }
      return {
        type,
        ts,
        turnId,
        summary: {
          turnId,
          cwd,
          files,
          total,
          added,
          deleted,
          ...(snapshot ? { snapshot } : {}),
        },
      };
    }
    case "deliverables/presented": {
      const turnId = reqString(value, "turnId", type);
      const callId = reqString(value, "callId", type);
      const filesRaw = value.files;
      if (!Array.isArray(filesRaw)) {
        throw new SessionEventParseError("files must be array", type);
      }
      if (filesRaw.length === 0) {
        throw new SessionEventParseError(
          "files must not be empty",
          type,
        );
      }
      const files: import("./session-events.js").PresentedFile[] = [];
      for (let i = 0; i < filesRaw.length; i++) {
        const row = filesRaw[i];
        if (row === null || typeof row !== "object" || Array.isArray(row)) {
          throw new SessionEventParseError(
            "invalid presented file",
            `${type}.files[${i}]`,
          );
        }
        const path = Reflect.get(row, "path");
        const description = Reflect.get(row, "description");
        if (typeof path !== "string" || !path.trim()) {
          throw new SessionEventParseError(
            "file.path must be non-empty string",
            `${type}.files[${i}]`,
          );
        }
        let desc: string | undefined;
        if (description !== undefined) {
          if (typeof description !== "string" || !description.trim()) {
            throw new SessionEventParseError(
              "file.description must be non-empty string when set",
              `${type}.files[${i}]`,
            );
          }
          desc = description.trim();
        }
        files.push({ path, ...(desc !== undefined ? { description: desc } : {}) });
      }
      return { type, ts, turnId, callId, files };
    }
    case "working-directory/change": {
      const cwd = value.cwd;
      if (typeof cwd !== "string" || !cwd.trim()) {
        throw new SessionEventParseError(
          "cwd must be a non-empty string",
          type,
        );
      }
      return { type, ts, cwd: cwd.trim() };
    }
    case "plugin/record": {
      const pluginId = value.pluginId;
      const key = value.key;
      if (typeof pluginId !== "string" || !/^[a-z][a-z0-9-]*$/.test(pluginId)) {
        throw new SessionEventParseError(
          'pluginId must match /^[a-z][a-z0-9-]*$/',
          type,
        );
      }
      if (
        typeof key !== "string" ||
        !/^[a-z][a-z0-9-]*(\/[a-z][a-z0-9-]*)*$/.test(key)
      ) {
        throw new SessionEventParseError(
          "key must be lowercase slash-separated segments",
          type,
        );
      }
      let data: unknown;
      try {
        data = JSON.parse(JSON.stringify(value.data));
      } catch {
        throw new SessionEventParseError(
          "data must be JSON-serializable",
          type,
        );
      }
      return { type, ts, pluginId, key, data };
    }
    case "job/registered": {
      const jobId = reqString(value, "jobId", type);
      const liveId = reqString(value, "liveId", type);
      const kind = reqString(value, "kind", type);
      const label = reqString(value, "label", type);
      const startedAt = value.startedAt;
      if (typeof startedAt !== "number" || !Number.isFinite(startedAt)) {
        throw new SessionEventParseError(
          "startedAt must be a finite number",
          type,
        );
      }
      const toolCallId =
        value.toolCallId === undefined
          ? undefined
          : reqString(value, "toolCallId", type);
      return {
        type,
        ts,
        jobId,
        liveId,
        kind,
        label,
        startedAt,
        ...(toolCallId !== undefined ? { toolCallId } : {}),
      };
    }
    case "job/settled": {
      const jobId = reqString(value, "jobId", type);
      const liveId = reqString(value, "liveId", type);
      const status = value.status;
      if (status !== "exited" && status !== "killed" && status !== "failed") {
        throw new SessionEventParseError(
          'status must be "exited" | "killed" | "failed"',
          type,
        );
      }
      const finishedAt = value.finishedAt;
      if (typeof finishedAt !== "number" || !Number.isFinite(finishedAt)) {
        throw new SessionEventParseError(
          "finishedAt must be a finite number",
          type,
        );
      }
      if (typeof value.producerReported !== "boolean") {
        throw new SessionEventParseError(
          "producerReported must be a boolean",
          type,
        );
      }
      const exitCode = value.exitCode;
      if (
        exitCode !== undefined &&
        exitCode !== null &&
        (typeof exitCode !== "number" || !Number.isFinite(exitCode))
      ) {
        throw new SessionEventParseError(
          "exitCode must be a finite number or null",
          type,
        );
      }
      const detail =
        value.detail === undefined
          ? undefined
          : reqString(value, "detail", type);
      return {
        type,
        ts,
        jobId,
        liveId,
        status,
        finishedAt,
        producerReported: value.producerReported,
        ...(exitCode !== undefined ? { exitCode } : {}),
        ...(detail !== undefined ? { detail } : {}),
      };
    }
    default:
      if (value.ignorable === true) {
        throw new SessionEventParseError(
          `unknown ignorable event type "${type}"`,
          type,
          "unknown-ignorable",
        );
      }
      throw new SessionEventParseError(
        `unknown event type "${type}"`,
        type,
        "unknown-required",
      );
  }
}

/** Throw `SessionEventParseError` if invalid; return typed event. */
export function assertSessionEvent(value: unknown): SessionEvent {
  return parseSessionEvent(value);
}

/** Soft check — true iff `parseSessionEvent` succeeds. */
export function isValidSessionEvent(value: unknown): value is SessionEvent {
  try {
    parseSessionEvent(value);
    return true;
  } catch {
    return false;
  }
}
