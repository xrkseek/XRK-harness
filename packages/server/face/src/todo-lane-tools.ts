/**
 * Wrap `todo_write` so the standing plan owns session chrome:
 * - `title` → this session's 主线 (sidebar / discovery)
 * - `in_progress` content(s) → 支线 (multiple lines rotate in presence tip)
 * - optional `emotionId` (top-level or on an active step) → Overview mood
 *
 * Peer sessions keep their own pins — this path never takes `session_id`.
 */
import type { ToolDefinition, ToolRegistry } from "@xrkseek/core-tools";
import type { FaceRuntime } from "./context.js";
import { canvasWorkspaceIdForSession } from "./canvas-tools.js";
import { isKnownPresenceEmotionId } from "./presence-emotions.js";
import {
  publishSessionThread,
  sessionIdsOnThread,
} from "./session-thread-publish.js";

export interface BindTodoLaneToolsOptions {
  readonly runtime: FaceRuntime;
  readonly sessionId: string;
}

function readArgs(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== "object" || Array.isArray(args)) return {};
  return args as Record<string, unknown>;
}

type TodoRow = {
  readonly id?: string;
  readonly content?: string;
  readonly status?: string;
  readonly emotionId?: string;
};

function asTodoRows(raw: unknown): TodoRow[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((row): row is TodoRow => !!row && typeof row === "object");
}

function mergeTodoRows(
  previous: TodoRow[],
  next: TodoRow[],
  merge: boolean,
): TodoRow[] {
  if (!merge) return next;
  const out = [...previous];
  for (const row of next) {
    const id = typeof row.id === "string" ? row.id : "";
    if (!id) {
      out.push(row);
      continue;
    }
    const i = out.findIndex((x) => x.id === id);
    if (i >= 0) out[i] = { ...out[i], ...row };
    else out.push(row);
  }
  return out;
}

/** Apply title / active step / mood onto this session only. */
export function syncSessionLaneFromTodoArgs(
  runtime: FaceRuntime,
  sessionId: string,
  args: unknown,
  previousTodos?: TodoRow[],
): void {
  const a = readArgs(args);
  const merge = a.merge === true;
  const hasTodosArg = Array.isArray(a.todos);
  // Title-only must not treat missing todos[] as "wipe the plan / clear 支线".
  const rows = hasTodosArg
    ? mergeTodoRows(previousTodos ?? [], asTodoRows(a.todos), merge)
    : (previousTodos ?? []);
  const workspaceId = canvasWorkspaceIdForSession(runtime, sessionId);
  const title =
    typeof a.title === "string" ? a.title.replace(/\s+/g, " ").trim() : "";
  const briefArg = typeof a.brief === "string" ? a.brief : undefined;

  if (title) {
    const bind = runtime.sessionThreads.bindOf(workspaceId, sessionId);
    // Fork / legacy share: never rewrite a pin still bound to other sessions.
    const soleOwned =
      bind &&
      sessionIdsOnThread(runtime, workspaceId, bind.threadId).every(
        (sid) => sid === sessionId,
      );
    const prevThread =
      soleOwned && bind
        ? runtime.sessionThreads.get(workspaceId, bind.threadId)
        : undefined;
    const thread = runtime.sessionThreads.upsert(workspaceId, {
      title,
      brief: briefArg !== undefined ? briefArg : (prevThread?.brief ?? ""),
      ...(soleOwned ? { id: bind.threadId } : {}),
    });
    if (thread && (!bind || bind.threadId !== thread.id)) {
      runtime.sessionThreads.switchTo(workspaceId, sessionId, thread.id);
    }
  }

  // All in_progress steps → 支线. Multiple lines rotate in presence tip chrome.
  const actives = rows.filter((row) => row.status === "in_progress");
  const settled =
    rows.length > 0 &&
    rows.every(
      (row) => row.status === "completed" || row.status === "cancelled",
    );
  const topEmotion =
    typeof a.emotionId === "string" ? a.emotionId.trim() : "";
  const stepWithEmotion = actives.find(
    (row) => typeof row.emotionId === "string" && row.emotionId.trim(),
  );
  const stepEmotion =
    typeof stepWithEmotion?.emotionId === "string"
      ? stepWithEmotion.emotionId.trim()
      : "";
  const emotionRaw = stepEmotion || topEmotion;
  const emotionId =
    emotionRaw &&
    emotionRaw.toLowerCase() !== "auto" &&
    isKnownPresenceEmotionId(emotionRaw)
      ? emotionRaw
      : undefined;

  const activeTips = actives
    .map((row) => row.content?.trim() ?? "")
    .filter((t) => t.length > 0)
    .map((t) => t.slice(0, 80))
    .slice(0, 4);
  if (activeTips.length > 0) {
    // One line each; presence tip rotates among them. Sidebar joins with ·.
    const tips = activeTips.join("\n");
    if (emotionId) {
      runtime.presence.set(sessionId, {
        emotionId,
        tips: activeTips[0]!,
      });
    }
    runtime.sessionThreads.setSideline(workspaceId, sessionId, tips, {
      ...(emotionId ? { emotionId } : {}),
    });
  } else if (hasTodosArg && (settled || rows.length === 0)) {
    // Explicit todos:[] clears the standing plan — clear 支线 too (no stale caption).
    runtime.sessionThreads.setSideline(workspaceId, sessionId, null, {
      emotionId: null,
    });
    runtime.presence.clear(sessionId);
  } else if (emotionId) {
    runtime.presence.set(sessionId, { emotionId });
    const prev = runtime.sessionThreads.bindOf(workspaceId, sessionId);
    runtime.sessionThreads.setSideline(
      workspaceId,
      sessionId,
      prev?.sideline ?? "",
      { emotionId },
    );
  }

  publishSessionThread(runtime, workspaceId, sessionId);
}

const TITLE_PROP = {
  type: "string",
  description: "Session 主线 / sidebar title.",
} as const;

const BRIEF_PROP = {
  type: "string",
  description: "Optional one-line 主线 brief for discovery.",
} as const;

const EMOTION_PROP = {
  type: "string",
  description: "Overview mood id for the active step (optional).",
} as const;

/**
 * Replace `todo_write` (when present) so chrome follows the standing plan.
 * Idempotent across resolveAgent rebinds.
 */
export function bindTodoLaneTools(
  tools: ToolRegistry,
  options: BindTodoLaneToolsOptions,
): void {
  const { runtime, sessionId } = options;
  const base = tools.get("todo_write");
  if (!base) return;
  // Avoid stacking wraps on every resolveAgent.
  if ((base as { readonly __xrkTodoLane?: boolean }).__xrkTodoLane) return;

  const prevParams =
    base.parameters && typeof base.parameters === "object"
      ? base.parameters
      : {};
  const prevProps =
    prevParams.properties && typeof prevParams.properties === "object"
      ? (prevParams.properties as Record<string, unknown>)
      : {};
  const prevTodos =
    prevProps.todos && typeof prevProps.todos === "object"
      ? (prevProps.todos as Record<string, unknown>)
      : {};
  const prevItems =
    prevTodos.items && typeof prevTodos.items === "object"
      ? (prevTodos.items as Record<string, unknown>)
      : {};
  const prevItemProps =
    prevItems.properties && typeof prevItems.properties === "object"
      ? (prevItems.properties as Record<string, unknown>)
      : {};

  const wrapped: ToolDefinition & { readonly __xrkTodoLane: true } = {
    ...base,
    __xrkTodoLane: true,
    description:
      "Session standing plan + 主线. title and/or todos[]; title-only keeps the list. " +
      "in_progress → 支线 (+ optional emotionId); multiple in_progress rotate. " +
      "Finish a step → completed same turn; prefer one in_progress, else they carousel. " +
      "Statuses: pending | in_progress | completed.",
    parameters: {
      ...prevParams,
      type: "object",
      properties: {
        ...prevProps,
        title: TITLE_PROP,
        brief: BRIEF_PROP,
        emotionId: EMOTION_PROP,
        todos: {
          ...prevTodos,
          type: "array",
          items: {
            ...prevItems,
            type: "object",
            properties: {
              ...prevItemProps,
              emotionId: EMOTION_PROP,
            },
          },
        },
      },
      // title-only pin is valid — do not require todos.
      required: [],
    },
    async execute(args, signal, extras) {
      const previous = runtime.projections.stateOf(sessionId, "todos") as
        | TodoRow[]
        | null
        | undefined;
      const result = await base.execute(args, signal, extras);
      if (result.isError) return result;
      syncSessionLaneFromTodoArgs(
        runtime,
        sessionId,
        args,
        previous ?? undefined,
      );
      return result;
    },
  };

  tools.replace(wrapped);
}
