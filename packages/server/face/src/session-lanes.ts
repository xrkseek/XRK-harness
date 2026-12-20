/**
 * Turn-start `<session_lanes>` — live chrome for this session.
 *
 * One fact one place: open todo **lines** live in standingPlanMessage;
 * this card is sidebar chrome (主线 title + 支线 when it is not the active step).
 * No tool lectures — contracts stay on tool descriptions / standing habits.
 */

import type { FaceRuntime } from "./context.js";
import { canvasWorkspaceIdForSession } from "./canvas-tools.js";
import { isPlaceholderThread } from "./session-thread-store.js";

const TITLE_MAX = 80;
const TIP_MAX = 120;

function clip(value: string, max: number): string {
  const one = value.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : `${one.slice(0, max - 1)}…`;
}

type TodoRow = {
  readonly content?: string;
  readonly status?: string;
};

function todoSnapshot(
  runtime: FaceRuntime,
  sessionId: string,
): {
  readonly open: number;
  readonly settled: boolean;
  readonly active?: string;
} {
  const raw = runtime.projections.stateOf(sessionId, "todos") as
    | ReadonlyArray<TodoRow>
    | null
    | undefined;
  if (!raw || raw.length === 0) return { open: 0, settled: false };
  const openRows = raw.filter(
    (t) => t.status !== "completed" && t.status !== "cancelled",
  );
  const settled =
    openRows.length === 0 &&
    raw.every((t) => t.status === "completed" || t.status === "cancelled");
  const active = openRows.find((t) => t.status === "in_progress");
  const activeText =
    typeof active?.content === "string" ? active.content.trim() : "";
  return {
    open: openRows.length,
    settled,
    ...(activeText ? { active: activeText } : {}),
  };
}

/**
 * Compact lanes card for this session (parents + delegated children).
 * Empty only when the session is unknown.
 */
export function formatSessionLanes(
  runtime: FaceRuntime,
  sessionId: string,
): string {
  if (!runtime.store.has(sessionId)) return "";
  const workspaceId = canvasWorkspaceIdForSession(runtime, sessionId);
  const bind = runtime.sessionThreads.bindOf(workspaceId, sessionId);
  const thread = bind
    ? runtime.sessionThreads.get(workspaceId, bind.threadId)
    : undefined;
  const realThread =
    thread && !isPlaceholderThread(thread) ? thread : undefined;
  const sideline =
    bind?.sideline?.trim() ||
    runtime.presence.get(sessionId)?.tips?.trim() ||
    "";
  const todos = todoSnapshot(runtime, sessionId);
  const idle =
    !realThread && !sideline && todos.open === 0 && !todos.settled;

  if (idle) {
    return "idle — multi-step → todo_write({ title, todos })";
  }

  const lines: string[] = [];
  if (realThread) {
    lines.push(
      `主线: 「${clip(realThread.title, TITLE_MAX)}」` +
        (realThread.brief.trim()
          ? ` · ${clip(realThread.brief, TIP_MAX)}`
          : "") +
        ` · id=${realThread.id}`,
    );
  } else {
    lines.push("主线: none");
  }

  // 支线 only when it adds signal beyond the active todo step.
  // Open todo lines live in standingPlanMessage — do not restate count/step.
  const activeNorm = todos.active?.replace(/\s+/g, " ").trim() ?? "";
  const sideNorm = sideline.replace(/\s+/g, " ").trim();
  if (sideNorm && sideNorm !== activeNorm) {
    lines.push(`支线: ${clip(sideNorm, TIP_MAX)}`);
  }

  return lines.join("\n");
}

export function createSessionLanesFragmentProvider(runtime: FaceRuntime): {
  readonly id: "session-lanes";
  readonly phases: readonly ["turn-start"];
  produce(ctx: { readonly sessionId: string }): readonly {
    readonly id: string;
    readonly kind: "additional_context";
    readonly text: string;
    readonly phase: "turn-start";
    readonly priority: number;
  }[];
} {
  return {
    id: "session-lanes",
    phases: ["turn-start"],
    produce({ sessionId }) {
      const value = formatSessionLanes(runtime, sessionId);
      if (!value) return [];
      return [
        {
          id: "additional_context.session_lanes",
          kind: "additional_context",
          text: `<session_lanes>\n${value}\n</session_lanes>`,
          phase: "turn-start",
          // Between posture (8.5) and collab board (8) — always visible.
          priority: 8.25,
        },
      ];
    },
  };
}
