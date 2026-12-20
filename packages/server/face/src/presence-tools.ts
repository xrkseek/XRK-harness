/**
 * `presence_set` — Overview mood + optional tips when there is no todo beat.
 * Multi-step 支线 comes from todo_write in_progress.
 */
import type { ToolDefinition, ToolRegistry } from "@xrkseek/core-tools";
import type { FaceRuntime } from "./context.js";
import { canvasWorkspaceIdForSession } from "./canvas-tools.js";
import {
  formatPresenceEmotionToolHint,
  isKnownPresenceEmotionId,
} from "./presence-emotions.js";
import { publishSessionThread } from "./session-thread-publish.js";

export interface BindPresenceToolsOptions {
  readonly runtime: FaceRuntime;
  readonly sessionId: string;
}

function registerTool(tools: ToolRegistry, tool: ToolDefinition): void {
  // Keep the first instance. resolveAgent rebinds Face tools every open;
  // replace() minting a new object identity makes materializeTools settle
  // return "Stale tool call: presence_set" mid-turn.
  if (tools.get(tool.name)) return;
  tools.register(tool);
}

function readArgs(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== "object" || Array.isArray(args)) return {};
  return args as Record<string, unknown>;
}

/** Register `presence_set` on a live agent tool registry. */
export function bindPresenceTools(
  tools: ToolRegistry,
  options: BindPresenceToolsOptions,
): void {
  const { runtime, sessionId } = options;
  const catalogHint = formatPresenceEmotionToolHint();
  // Multi-step 支线 follows todo in_progress — presence_set is mood / no-todo caption.
  const description =
    "Sticky mood (+ tips only when no open todo). tips ≤200. "
    + `Catalog: ${catalogHint}. "auto" clears mood. Do not use 38 to decline.`;

  registerTool(tools, {
    name: "presence_set",
    description,
    parameters: {
      type: "object",
      properties: {
        emotionId: {
          type: "string",
          description:
            'Known emotion id from the catalog (e.g. "30", "16", "19") or "auto" to clear sticky override.',
        },
        tips: {
          type: "string",
          description:
            "支线 caption when no open todo (≤200). Ball off still applies.",
        },
      },
      required: ["emotionId"],
    },
    isConcurrencySafe: () => true,
    presentCall: (args) => ({
      card: "generic",
      title: "presence_set",
      kind: "other",
      rawInput: args,
    }),
    async execute(args) {
      const a = readArgs(args);
      const rawId = String(a.emotionId ?? "").trim();
      const tips =
        typeof a.tips === "string" ? a.tips.trim().slice(0, 200) : undefined;

      if (!rawId) {
        return { content: "presence_set: emotionId required", isError: true };
      }

      const workspaceId = canvasWorkspaceIdForSession(runtime, sessionId);

      if (rawId.toLowerCase() === "auto") {
        runtime.presence.clear(sessionId);
        // Keep durable 支线 caption; only drop the mood so the ball can sleep.
        const prev = runtime.sessionThreads.bindOf(workspaceId, sessionId);
        if (prev) {
          runtime.sessionThreads.setSideline(
            workspaceId,
            sessionId,
            prev.sideline ?? "",
            { emotionId: null },
          );
          publishSessionThread(runtime, workspaceId, sessionId);
        }
        return {
          content: JSON.stringify({
            sessionId,
            emotionId: "auto",
            cleared: true,
          }),
        };
      }

      if (!isKnownPresenceEmotionId(rawId)) {
        return {
          content:
            `presence_set: unknown emotionId "${rawId}". Use a catalog id or "auto". Catalog: ${catalogHint}`,
          isError: true,
        };
      }

      const state = runtime.presence.set(sessionId, {
        emotionId: rawId,
        ...(tips ? { tips } : {}),
      });
      // Persist mood + 支线 together. Process sticky alone dies on Host restart
      // and left a sleeping floor ball under a live sidebar caption.
      const prev = runtime.sessionThreads.bindOf(workspaceId, sessionId);
      const caption = tips ?? prev?.sideline ?? "";
      runtime.sessionThreads.setSideline(workspaceId, sessionId, caption, {
        emotionId: rawId,
      });
      publishSessionThread(runtime, workspaceId, sessionId);
      return {
        content: JSON.stringify({
          sessionId,
          emotionId: state.emotionId,
          ...(state.tips ? { tips: state.tips } : {}),
          source: state.source,
          updatedAt: state.updatedAt,
        }),
      };
    },
  });
}
