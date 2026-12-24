/**
 * Model-facing thread_* — discovery + mail + delete.
 * 主线 / 支线 chrome is owned by todo_write({ title, todos }) — no upsert/switch tools.
 */
import type { ToolDefinition, ToolRegistry } from "@xrkseek/core-tools";
import {
  sessionToolContext,
  threadMessageDescription,
} from "./session-tool-copy.js";
import { readSessionEvents } from "@xrkseek/core-session";
import type { FaceRuntime } from "./context.js";
import { canvasWorkspaceIdForSession } from "./canvas-tools.js";
import { dispatchFaceMethod } from "./dispatch.js";
import { formatToolError } from "./face-error-text.js";
import { boundChildAnswer } from "./adapt/subagent-answer-bound.js";
import {
  clampPeerWaitMs,
  PEER_WAIT_DEFAULT_MS,
  PEER_WAIT_MIN_MS,
  waitForPeerAssistantReply,
} from "./peer-session-wait.js";
import {
  armPeerCollabAfterPrompt,
  breakMutualPeerSyncWait,
  clearPeerCollabAfterSyncReply,
  formatMutualPeerWaitAsyncNotice,
  promoteFailedSyncPeerWait,
} from "./peer-collab-handoff.js";
import {
  formatPeerCollabPrompt,
  peerThreadMessageProblem,
  sameDelegatedParent,
  teamPeerLinked,
} from "./session-thread-message.js";
import {
  publishSessionThreads,
  sessionIdsOnThread,
} from "./session-thread-publish.js";
import {
  isAgentHomeSession,
  refuseCrossAgentHomeLane,
  refuseCrossAgentHomeWorkspace,
} from "./agent-home-boundary.js";
import { readWorkspaceDiscoverySettings } from "./workspace-discovery.js";

export interface BindSessionThreadToolsOptions {
  readonly runtime: FaceRuntime;
  readonly sessionId: string;
  /**
   * Legacy: only `thread_message` (sibling / peer-edge collab). Prefer
   * {@link ownLane} so children get list + delete for their own pin.
   */
  readonly messageOnly?: boolean;
  /**
   * Delegated children: `thread_message` + `thread_list` + sole-owned `thread_delete`.
   * 主线 title comes from todo_write — not a separate upsert tool.
   */
  readonly ownLane?: boolean;
}

function registerTool(tools: ToolRegistry, tool: ToolDefinition): void {
  if (tools.get(tool.name)) return;
  tools.register(tool);
}

function readArgs(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== "object" || Array.isArray(args)) return {};
  return args as Record<string, unknown>;
}

function sidelineOf(
  runtime: FaceRuntime,
  workspaceId: string,
  targetId: string,
): string | undefined {
  const bind = runtime.sessionThreads.bindOf(workspaceId, targetId);
  const text = bind?.sideline ?? runtime.presence.get(targetId)?.tips;
  return text ? text : undefined;
}

/**
 * Catalog rows for this workspace only: 主线 entries plus parent sessions
 * already attached. Unbound sessions (first-message sidebar titles) stay out.
 */
export function listWorkspaceThreadCatalog(
  runtime: FaceRuntime,
  workspaceId: string,
  selfId: string,
): ReadonlyArray<{
  readonly id: string;
  readonly title: string;
  readonly brief: string;
  readonly updatedAt: number;
  readonly sessions: ReadonlyArray<{
    readonly sessionId: string;
    readonly self: boolean;
    readonly sideline?: string;
  }>;
}> {
  const binds = runtime.sessionThreads.listBinds(workspaceId);
  return runtime.sessionThreads.list(workspaceId).map((thread) => ({
    id: thread.id,
    title: thread.title,
    brief: thread.brief,
    updatedAt: thread.updatedAt,
    sessions: binds.flatMap((row) => {
      if (row.threadId !== thread.id) return [];
      // Include delegated children — they mint their own 主线 for discovery.
      const sideline = sidelineOf(runtime, workspaceId, row.sessionId);
      const child = Boolean(runtime.subagents.getByChild(row.sessionId));
      return [
        {
          sessionId: row.sessionId,
          self: row.sessionId === selfId,
          ...(child ? { child: true as const } : {}),
          ...(sideline ? { sideline } : {}),
        },
      ];
    }),
  }));
}

/** Register thread_* (or only `thread_message` when `messageOnly`). */
export function bindSessionThreadTools(
  tools: ToolRegistry,
  options: BindSessionThreadToolsOptions,
): void {
  const {
    runtime,
    sessionId,
    messageOnly = false,
    ownLane = false,
  } = options;
  const ws = () => canvasWorkspaceIdForSession(runtime, sessionId);
  const childLane = ownLane || messageOnly;

  const registerThreadMessage = (): void => {
  registerTool(tools, {
    name: "thread_message",
    description:
      "Message another session by session_id. wait=true (default) returns the next assistant reply.",
    dynamicSchema: () => {
      // Keep description free of live sibling id lists — those change every
      // spawn and bust provider KV prefix reuse (DSH: tools[] must stay byte-stable).
      const { kind, surface } = sessionToolContext(runtime, sessionId);
      return {
        description: threadMessageDescription({
          kind,
          messageOnly: childLane,
          fromAgentHome: isAgentHomeSession(runtime, sessionId),
          ...(surface !== undefined ? { surface } : {}),
        }),
      };
    },
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: childLane
            ? "Sibling or peer-edge session id (turn-start squad board, session_inspect, or parent spawn ids)."
            : "Target parent session id (thread_list, collab board, workspace_session_prompt, or session_search).",
        },
        message: { type: "string", description: "What the peer should do or answer." },
        wait: {
          type: "boolean",
          description: "If true (default), wait for the peer's assistant reply.",
        },
        timeout_ms: {
          type: "number",
          description: `Wait budget in ms (default ${PEER_WAIT_DEFAULT_MS}; min ${PEER_WAIT_MIN_MS}).`,
        },
      },
      required: ["session_id", "message"],
      additionalProperties: false,
    },
    presentCall: (args) => ({
      card: "generic",
      title: "thread_message",
      kind: "execute",
      rawInput: args,
    }),
    execute: async (args, signal) => {
      const a = readArgs(args);
      const targetId = String(a.session_id ?? "").trim();
      const message = String(a.message ?? "").trim();
      const selfLink = runtime.subagents.getByChild(sessionId);
      const targetLink = runtime.subagents.getByChild(targetId);
      const selfDelegated = Boolean(selfLink && selfLink.mode !== "fork");
      const targetDelegated = Boolean(targetLink && targetLink.mode !== "fork");
      const sameParent =
        selfDelegated &&
        targetDelegated &&
        sameDelegatedParent(
          selfLink?.parentSessionId,
          targetLink?.parentSessionId,
        );
      const peerLinked =
        (selfLink &&
          teamPeerLinked(
            runtime.agentTeams.view(selfLink.parentSessionId).edges,
            sessionId,
            targetId,
          )) ||
        teamPeerLinked(
          runtime.agentTeams.view(sessionId).edges,
          sessionId,
          targetId,
        );
      // Settings siblingScope=none: same-parent children cannot mail each other
      // even when auto-mesh added a label=sibling peer edge. Explicit peer
      // links between non-siblings still work.
      const discovery = readWorkspaceDiscoverySettings(runtime);
      const siblingOk =
        discovery.siblingScope === "same-delegator"
          ? Boolean(sameParent || peerLinked)
          : Boolean(peerLinked && !sameParent);
      // Surface the Settings knob before the generic "use send_message" path.
      if (
        childLane &&
        sameParent &&
        discovery.siblingScope === "none"
      ) {
        return {
          content:
            "thread_message: siblingScope=none — children cannot message each other (Settings → Workspace discovery)",
          isError: true,
        };
      }
      const problem = peerThreadMessageProblem({
        selfId: sessionId,
        targetId,
        targetExists: Boolean(targetId && runtime.store.has(targetId)),
        targetIsChild: targetDelegated && !siblingOk,
        siblingOk,
      });
      if (problem) return { content: problem, isError: true };
      const laneProblem = refuseCrossAgentHomeLane(runtime, sessionId, targetId);
      if (laneProblem) {
        return { content: `thread_message: ${laneProblem}`, isError: true };
      }
      if (childLane && !siblingOk) {
        return {
          content:
            "thread_message: delegated children may only message siblings under the same parent, or a team peer edge",
          isError: true,
        };
      }
      if (!message) {
        return { content: "thread_message requires message", isError: true };
      }
      const selfWs = ws();
      const selfThread = runtime.sessionThreads.bindOf(selfWs, sessionId);
      const fromTitle = selfThread
        ? runtime.sessionThreads.get(selfWs, selfThread.threadId)?.title
        : undefined;
      // Monotonic suffix so repeated A→B steers do not collide in rpcAdmitMap.
      const rpcId = `tool-th-msg-${sessionId}-${targetId}-${Date.now().toString(36)}`;
      const seqAtSend = readSessionEvents(runtime.store, targetId).length;
      const wait = a.wait !== false;
      const prompted = await dispatchFaceMethod(
        runtime,
        "session.prompt",
        rpcId,
        {
          sessionId: targetId,
          mode: "steer",
          // Collaboration speech — mutual 委派方; never forge kind:user / 老板.
          seatChannel: "peer",
          fromSessionId: sessionId,
          content: [
            {
              type: "text",
              text: formatPeerCollabPrompt({
                fromSessionId: sessionId,
                ...(fromTitle ? { fromThreadTitle: fromTitle } : {}),
                message,
                awaitingReply: wait,
              }),
            },
          ],
        },
      );
      if (!prompted.result.ok) {
        return { content: formatToolError(prompted.result.error), isError: true };
      }
      const admitId = runtime.rpcAdmitMap.get(rpcId);
      // One channel with subagent courier×handoff: arm always; sync success clears.
      armPeerCollabAfterPrompt({
        runtime,
        peerSessionId: targetId,
        waiterSessionId: sessionId,
        seqAtSend,
        wait,
        ...(admitId ? { admitId } : {}),
        rpcId,
      });
      if (!wait) {
        return { content: `delivered to ${targetId} (steer)` };
      }
      // Peer already wait:true on us → blocking would deadlock both drains.
      if (
        breakMutualPeerSyncWait({
          runtime,
          peerSessionId: targetId,
          waiterSessionId: sessionId,
        })
      ) {
        return { content: formatMutualPeerWaitAsyncNotice(targetId) };
      }
      const timeoutMs = clampPeerWaitMs(a.timeout_ms);
      let waited: Awaited<ReturnType<typeof waitForPeerAssistantReply>>;
      try {
        waited = await waitForPeerAssistantReply(
          runtime,
          targetId,
          seqAtSend,
          timeoutMs,
          signal,
          {
            yieldSessionId: sessionId,
            ...(admitId ? { admitId } : {}),
            rpcId,
            shouldBreak: () =>
              breakMutualPeerSyncWait({
                runtime,
                peerSessionId: targetId,
                waiterSessionId: sessionId,
              }),
          },
        );
      } catch (err) {
        // Turn cancelled mid-wait (user 「？」 / Stop): keep the courier channel
        // as async so the peer reply still lands as [会话协作] handoff.
        if (err instanceof Error && err.name === "AbortError") {
          promoteFailedSyncPeerWait({
            runtime,
            peerSessionId: targetId,
            waiterSessionId: sessionId,
          });
        }
        throw err;
      }
      if ("mutualWait" in waited) {
        return { content: formatMutualPeerWaitAsyncNotice(targetId) };
      }
      if ("yielded" in waited) {
        // Soft-detach (停止等待 / steer / wait budget while peer still runs).
        promoteFailedSyncPeerWait({
          runtime,
          peerSessionId: targetId,
          waiterSessionId: sessionId,
        });
        return {
          content:
            `thread_message: wait detached (peer ${targetId} kept running; ` +
            `reply arrives as [会话协作] handoff)`,
        };
      }
      if ("reply" in waited) {
        clearPeerCollabAfterSyncReply({
          runtime,
          peerSessionId: targetId,
          waiterSessionId: sessionId,
        });
        return {
          content: `reply from ${targetId}:\n${boundChildAnswer(
            sessionId,
            targetId,
            waited.reply,
          )}`,
        };
      }
      // Timeout / quiet peer — promote leftover sync arm (peer may still run).
      promoteFailedSyncPeerWait({
        runtime,
        peerSessionId: targetId,
        waiterSessionId: sessionId,
      });
      return { content: `thread_message: ${waited.error}`, isError: true };
    },
  });
  };

  registerThreadMessage();
  if (messageOnly && !ownLane) return;

  registerTool(tools, {
    name: "thread_list",
    description:
      "List workspace 主线 catalog + bound session ids (discovery). " +
      "Optional workspace_id. Unbound sessions → session_search.",
    parameters: {
      type: "object",
      properties: {
        workspace_id: {
          type: "string",
          description: "Optional Face workspace id (default: this session's workspace).",
        },
      },
      additionalProperties: false,
    },
    isConcurrencySafe: () => true,
    presentCall: (args) => ({
      card: "generic",
      title: "thread_list",
      kind: "search",
      rawInput: args ?? {},
    }),
    execute: async (args) => {
      const a = readArgs(args);
      const requested = String(a.workspace_id ?? "").trim();
      const workspaceId = requested || ws();
      if (requested && !runtime.workspaces.get(workspaceId)) {
        return {
          content: `thread_list: unknown workspace_id ${workspaceId}`,
          isError: true,
        };
      }
      if (requested) {
        const laneProblem = refuseCrossAgentHomeWorkspace(
          runtime,
          sessionId,
          workspaceId,
        );
        if (laneProblem) {
          return { content: `thread_list: ${laneProblem}`, isError: true };
        }
      }
      return {
        content: JSON.stringify({
          workspaceId,
          threads: listWorkspaceThreadCatalog(runtime, workspaceId, sessionId),
          bind: runtime.sessionThreads.bindOf(workspaceId, sessionId) ?? null,
        }),
      };
    },
  });

  registerTool(tools, {
    name: "thread_delete",
    description:
      "Delete a 主线 this session solely owns (after todo_write title pin). Does not delete sessions.",
    parameters: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
    presentCall: (args) => ({
      card: "generic",
      title: "thread_delete",
      kind: "execute",
      rawInput: args,
    }),
    execute: async (args) => {
      const id = String(readArgs(args).id ?? "").trim();
      const workspaceId = ws();
      const affected = sessionIdsOnThread(runtime, workspaceId, id);
      if (affected.length > 0) {
        if (!affected.includes(sessionId)) {
          return {
            content: "thread_delete: not bound to this 主线",
            isError: true,
          };
        }
        if (affected.some((sid) => sid !== sessionId)) {
          return {
            content: "thread_delete: pin still shared",
            isError: true,
          };
        }
      }
      const ok = runtime.sessionThreads.remove(workspaceId, id);
      if (!ok) {
        return { content: "thread_delete: unknown 主线 id", isError: true };
      }
      publishSessionThreads(runtime, workspaceId, affected);
      return { content: JSON.stringify({ workspaceId, deleted: true, id }) };
    },
  });
}
