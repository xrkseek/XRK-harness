/**
 * Cross-workspace orchestration tools — IM (`ws_im`), 奇创 (向阳空间), and coding.
 *
 * | Tool | IM | 奇创 | coding 经理 |
 * |---|---|---|---|
 * | workspace_list | yes | yes | yes |
 * | workspace_create | yes | yes | **no**（建仓/删仓 → 向阳） |
 * | channel_create (外包工作区) | yes | yes | yes |
 * | workspace_session_prompt (peer + wait reply) | yes | yes | yes |
 * | subagent + workspace_id | Host binds for IM only | never | never (local nested only) |
 *
 * workspace_session_prompt reaches every workspace kind (coding project /
 * 干员 home / 外包 sandbox). Agent-home targets open an identity session
 * (memberId = the home's bound member). Channel targets inherit the desk's
 * DeployManifest surface via session.create.
 *
 * Ongoing tasking to a known session_id: prefer `thread_message` (works without 主线).
 * Each session owns its own 主线 (`todo_write` title); peers discover via `thread_list`.
 */

import path from "node:path";
import type { ToolDefinition, ToolRegistry } from "@xrkseek/core-tools";
import { readSessionEvents } from "@xrkseek/core-session";
import type { FaceRuntime } from "./context.js";
import { isBuiltInChannelId } from "./im-workspace.js";
import { isChannelWorkspace } from "./channel-predicates.js";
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
import { XIANGYANG_WORKSPACE_ID } from "./xiangyang-workspace.js";
import { dispatchFaceMethod } from "./dispatch.js";
import { formatToolError } from "./face-error-text.js";
import {
  workspaceListDescription,
  workspaceSessionPromptDescription,
} from "./session-tool-copy.js";
import { orchestratorSurface } from "./session-kind.js";
import {
  isAgentHomeSession,
  isAgentHomeWorkspace,
} from "./agent-home-boundary.js";
import { listWorkspacesForDiscovery } from "./workspace-discovery.js";
import { resolveHarnessHome } from "./settings-document.js";
import {
  readSeatTitles,
  readUiLocalePreference,
} from "./seat-titles.js";

function liveTitles(runtime: FaceRuntime) {
  const presenceUser = runtime.settingsNamespaces.view("ui-presence")
    .value as Record<string, unknown>;
  const localeUser = runtime.settingsNamespaces.view("locale")
    .value as Record<string, unknown>;
  return readSeatTitles(presenceUser, readUiLocalePreference(localeUser));
}

/** True when absPath is under `{XRK_HOME}/agent-homes/` (干员家 tree). */
function isUnderAgentHomesRoot(
  runtime: FaceRuntime,
  absPath: string,
): boolean {
  const homesRoot = path.resolve(resolveHarnessHome(runtime), "agent-homes");
  const target = path.resolve(absPath);
  const rel = path.relative(homesRoot, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function registerTool(tools: ToolRegistry, tool: ToolDefinition): void {
  if (tools.get(tool.name)) return;
  tools.register(tool);
}

export type WorkspaceOrchestrateMode = "im" | "qichuang" | "coding";

export interface BindWorkspaceOrchestrateToolsOptions {
  readonly runtime: FaceRuntime;
  readonly sessionId: string;
  readonly mode: WorkspaceOrchestrateMode;
}

function fromLabel(mode: WorkspaceOrchestrateMode): string {
  if (mode === "im") return "IM";
  if (mode === "qichuang") return "Xiangyang";
  return "coding";
}

/**
 * Bind list / create / peer-session dispatch.
 * Does not bind `subagent` — Host does that for IM only.
 */
export function bindWorkspaceOrchestrateTools(
  tools: ToolRegistry,
  options: BindWorkspaceOrchestrateToolsOptions,
): void {
  const { runtime, sessionId, mode } = options;
  const label = fromLabel(mode);

  registerTool(tools, {
    name: "workspace_list",
    description:
      "List Face workspaces. Active-only default; query / includeInactive for dormant.",
    dynamicSchema: () => ({
      description: workspaceListDescription(
        orchestratorSurface(runtime, sessionId),
        {
          fromAgentHome: isAgentHomeSession(runtime, sessionId),
          titles: liveTitles(runtime),
        },
      ),
    }),
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Substring on id / title / path / member (includes dormant hits)",
        },
        includeInactive: {
          type: "boolean",
          description: "Include dormant canvases (default false)",
        },
        limit: {
          type: "number",
          description: "Soft cap (clamped by Settings maxListItems)",
        },
      },
      additionalProperties: false,
    },
    isConcurrencySafe: () => true,
    presentCall: (args) => ({
      card: "generic",
      title: "workspace_list",
      kind: "search",
      rawInput: args ?? {},
    }),
    async execute(args) {
      const a = (args ?? {}) as Record<string, unknown>;
      const result = listWorkspacesForDiscovery(runtime, sessionId, {
        ...(typeof a.query === "string" ? { query: a.query } : {}),
        ...(typeof a.includeInactive === "boolean"
          ? { includeInactive: a.includeInactive }
          : {}),
        ...(typeof a.limit === "number" ? { limit: a.limit } : {}),
      });
      // Lean wire: omit zero/absent meta; no activeWindowHours echo (Settings owns it).
      const payload: Record<string, unknown> = { items: result.items };
      if (result.omittedInactive > 0) {
        payload.omittedInactive = result.omittedInactive;
        payload.hint = "dormant omitted — query or includeInactive:true";
      }
      return { content: JSON.stringify(payload) };
    },
  });

  // workspace_create（建/接 coding project）只给 IM / 奇创；coding 经理建 project
  // 找向阳。外包桌（channel_create）所有经理席都有。
  if (mode !== "coding") {
    registerTool(tools, {
      name: "workspace_create",
      description:
        "Create or adopt a coding project workspace (absolute path) → workspaceId. " +
        "Agent-home: team_home (or UI 添加干员工作区), not this tool.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Fully qualified absolute directory",
          },
          title: { type: "string", description: "Optional display title" },
        },
        required: ["path"],
        additionalProperties: false,
      },
      isConcurrencySafe: () => false,
      presentCall: (args) => ({
        card: "generic",
        title: "workspace_create",
        kind: "other",
        rawInput: args ?? {},
      }),
      async execute(args) {
        const a = (args ?? {}) as Record<string, unknown>;
        const rawPath = String(a.path ?? "").trim();
        const title = String(a.title ?? "").trim();
        if (!rawPath) {
          return { content: "workspace_create: path required", isError: true };
        }
        {
          const abs = path.resolve(rawPath);
          const base = path.basename(abs).toLowerCase();
          if (
            isUnderAgentHomesRoot(runtime, abs)
            || base === "agent-home"
            || base === "agent_home"
          ) {
            return {
              content:
                "workspace_create: use team_home for agent-home",
              isError: true,
            };
          }
        }
        const created = await dispatchFaceMethod(
          runtime,
          "workspace.create",
          `orch-wc-${Date.now().toString(36)}`,
          { path: rawPath },
        );
        if (!created.result.ok) {
          return {
            content: `workspace_create: ${formatToolError(created.result.error)}`,
            isError: true,
          };
        }
        const value = created.result.value as {
          workspace: { workspaceId: string; path: string; title: string };
          created: boolean;
        };
        const id = value.workspace.workspaceId;
        if (
          id === XIANGYANG_WORKSPACE_ID ||
          isBuiltInChannelId(id) ||
          isChannelWorkspace(runtime, id)
        ) {
          return {
            content:
              "workspace_create: refused reserved / channel sandbox id — use workspace.createChannel",
            isError: true,
          };
        }
        if (title) {
          await dispatchFaceMethod(
            runtime,
            "workspace.rename",
            `orch-wr-${Date.now().toString(36)}`,
            { workspaceId: id, title },
          );
        }
        const row = runtime.workspaces.get(id);
        return {
          content: JSON.stringify({
            workspaceId: id,
            path: row?.path ?? value.workspace.path,
            title: row?.title ?? value.workspace.title,
            created: value.created,
          }),
        };
      },
    });
  }

  // 外包工作区 (channel sandbox) mint — same Face as UI 「添加外包」.
  // All manager seats (coding / 奇创 / IM) get this: an outsource desk is a
  // thin standalone workspace, not a company coding project (`workspace_create`
  // stays 奇创/IM-only; coding 经理 asks 向阳 for repo mint/delete).
  registerTool(tools, {
    name: "channel_create",
    description:
      "Create an 外包 sandbox (channel desk) — Host mints its dir under channel-sandboxes; no path arg. " +
      "Optional DeployManifest overrides: template (chat | research | lightTools | custom), toolSurface (opencode-compat | custom), injectProfile (sandbox-thin | sandbox-zero), " +
      "bridges, members, tools {mode, names}, extraWritableRoots. " +
      "Returns workspaceId; task it with workspace_session_prompt(workspaceId) or summon its 外包 with subagent(channel_id=…).",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Optional display title" },
        template: {
          type: "string",
          description:
            "chat | research | lightTools | custom — mint template recorded on the DeployManifest (template desks get no desk_self; omit for a hand-minted desk)",
        },
        toolSurface: {
          type: "string",
          description: "opencode-compat (default) | custom",
        },
        injectProfile: {
          type: "string",
          description: "sandbox-thin | sandbox-zero (default by surface)",
        },
        hang: {
          type: "string",
          description:
            "Deprecated no-op for sidebar (persisted only). Prefer omit — desks always list under 外包沙盒.",
        },
        bridges: { type: "array", items: { type: "string" } },
        members: { type: "array", items: { type: "string" } },
        tools: {
          type: "object",
          properties: {
            mode: { type: "string", enum: ["allow", "deny"] },
            names: { type: "array", items: { type: "string" } },
          },
          required: ["mode", "names"],
          additionalProperties: false,
        },
        extraWritableRoots: { type: "array", items: { type: "string" } },
      },
      additionalProperties: false,
    },
    isConcurrencySafe: () => false,
    presentCall: (args) => ({
      card: "generic",
      title: "channel_create",
      kind: "other",
      rawInput: args ?? {},
    }),
    async execute(args) {
      const a = (args ?? {}) as Record<string, unknown>;
      const payload: Record<string, unknown> = {};
      for (const key of [
        "title",
        "template",
        "toolSurface",
        "injectProfile",
        "hang",
      ] as const) {
        const v = a[key];
        if (typeof v === "string" && v.trim()) payload[key] = v.trim();
      }
      for (const key of ["bridges", "members", "extraWritableRoots"] as const) {
        if (Array.isArray(a[key])) payload[key] = a[key];
      }
      if (a.tools && typeof a.tools === "object") payload.tools = a.tools;
      const created = await dispatchFaceMethod(
        runtime,
        "workspace.createChannel",
        `orch-cc-${Date.now().toString(36)}`,
        payload,
      );
      if (!created.result.ok) {
        return {
          content: `channel_create: ${formatToolError(created.result.error)}`,
          isError: true,
        };
      }
      const value = created.result.value as {
        workspace: { workspaceId: string; title: string; path?: string };
      };
      return {
        content: JSON.stringify({
          workspaceId: value.workspace.workspaceId,
          title: value.workspace.title,
          path: value.workspace.path,
        }),
      };
    },
  });

  registerTool(tools, {
    name: "workspace_session_prompt",
    description:
      "Create or reuse a session in any workspace (coding project / 干员 home / 外包 sandbox) and send a prompt. Returns sessionId.",
    dynamicSchema: () => ({
      description: workspaceSessionPromptDescription({
        surface: orchestratorSurface(runtime, sessionId),
        codingLabel: label,
        fromAgentHome: isAgentHomeSession(runtime, sessionId),
        titles: liveTitles(runtime),
      }),
    }),
    parameters: {
      type: "object",
      properties: {
        workspace_id: { type: "string" },
        prompt: { type: "string" },
        session_id: { type: "string" },
        label: { type: "string" },
        wait: {
          type: "boolean",
          description: "If true (default), wait for the peer's assistant reply.",
        },
        timeout_ms: {
          type: "number",
          description: `Wait budget in ms (default ${PEER_WAIT_DEFAULT_MS}; min ${PEER_WAIT_MIN_MS}).`,
        },
      },
      required: ["workspace_id", "prompt"],
      additionalProperties: false,
    },
    isConcurrencySafe: () => false,
    presentCall: (args) => ({
      card: "generic",
      title: "workspace_session_prompt",
      kind: "other",
      rawInput: args ?? {},
    }),
    async execute(args, signal) {
      const a = (args ?? {}) as Record<string, unknown>;
      const workspaceId = String(a.workspace_id ?? "").trim();
      const prompt = String(a.prompt ?? "").trim();
      const sessionIdArg = String(a.session_id ?? "").trim();
      const sessionLabel = String(a.label ?? "").trim();
      const wait = a.wait !== false;
      if (!workspaceId || !prompt) {
        return {
          content: "workspace_session_prompt: workspace_id and prompt required",
          isError: true,
        };
      }
      // Coding 经理席的求助通道：Settings / 建仓 / 配置问题找向阳，
      // 所以 coding mode 允许投 ws_default（向日葵 author 席正常接话）。
      // IM / 奇创席仍按原规则拒。
      if (workspaceId === XIANGYANG_WORKSPACE_ID && mode !== "coding") {
        return {
          content:
            "workspace_session_prompt: refuse Xiangyang — pick a coding workspace",
          isError: true,
        };
      }
      /**
       * Agent-home takes only identity sessions (session.create validates
       * memberId ↔ that member's home). All manager seats (coding / 向阳 / IM)
       * may open one — the old fromHome/fromXy gate only added learning cost.
       * Channel sandbox targets are allowed too: session.create pins the desk's
       * DeployManifest surface.
       */
      const targetIsHome = isAgentHomeWorkspace(runtime, workspaceId);
      const homeMemberId = targetIsHome
        ? (runtime.workspaces.get(workspaceId)?.boundMemberId ?? "").trim()
        : "";
      if (targetIsHome) {
        if (!homeMemberId) {
          return {
            content: `workspace_session_prompt: agent-home ${workspaceId} has no bound member`,
            isError: true,
          };
        }
      }
      if (!runtime.workspaces.get(workspaceId)) {
        return {
          content: `workspace_session_prompt: unknown workspace_id ${workspaceId}`,
          isError: true,
        };
      }

      let targetId = sessionIdArg;
      if (targetId && runtime.store.has(targetId)) {
        const owner = runtime.workspaces.workspaceIdOf(targetId);
        if (owner !== workspaceId) {
          return {
            content: `workspace_session_prompt: session ${targetId} is not in ${workspaceId}`,
            isError: true,
          };
        }
      } else {
        const created = await dispatchFaceMethod(
          runtime,
          "session.create",
          `orch-sc-${Date.now().toString(36)}`,
          targetIsHome
            ? {
                ...(targetId ? { sessionId: targetId } : {}),
                workspaceId,
                ...(sessionLabel ? { label: sessionLabel } : {}),
                // Identity session: session.create requires the home's own
                // member. A generic session in an office would be an orphan
                // nobody seats — refuse rather than mint that shape.
                memberId: homeMemberId,
                // Same as subagent spawn: carry the caller's effective route
                // (incl. sunflower-free) instead of Settings default.
                inheritFrom: sessionId,
              }
            : {
                ...(targetId ? { sessionId: targetId } : {}),
                workspaceId,
                ...(sessionLabel ? { label: sessionLabel } : {}),
                agentPreset: "harness",
                inheritFrom: sessionId,
              },
        );
        if (!created.result.ok) {
          return {
            content: `workspace_session_prompt: create failed — ${formatToolError(created.result.error)}`,
            isError: true,
          };
        }
        const value = created.result.value as { sessionId?: string };
        targetId =
          typeof value.sessionId === "string" && value.sessionId.trim()
            ? value.sessionId.trim()
            : targetId;
        if (!targetId || !runtime.store.has(targetId)) {
          return {
            content: "workspace_session_prompt: create returned no sessionId",
            isError: true,
          };
        }
      }

      const seqAtSend = readSessionEvents(runtime.store, targetId).length;
      const rpcId = `orch-sp-${Date.now().toString(36)}`;
      const prompted = await dispatchFaceMethod(
        runtime,
        "session.prompt",
        rpcId,
        {
          sessionId: targetId,
          mode: wait ? "steer" : "queue",
          // AI→AI dispatch — not the UI composer. Durable seat source = caller.
          seatChannel: "parent",
          fromSessionId: sessionId,
          content: [
            {
              type: "text",
              text: `[from ${label} session ${sessionId}]\n\n${prompt}`,
            },
          ],
        },
      );
      if (!prompted.result.ok) {
        return {
          content: `workspace_session_prompt: prompt failed — ${formatToolError(prompted.result.error)}`,
          isError: true,
        };
      }
      const admitId = runtime.rpcAdmitMap.get(rpcId);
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
        return {
          content: JSON.stringify({
            workspaceId,
            sessionId: targetId,
            ok: true,
            wait: false,
          }),
        };
      }
      if (
        breakMutualPeerSyncWait({
          runtime,
          peerSessionId: targetId,
          waiterSessionId: sessionId,
        })
      ) {
        return {
          content: JSON.stringify({
            workspaceId,
            sessionId: targetId,
            ok: true,
            wait: false,
            mutualWait: true,
            notice: formatMutualPeerWaitAsyncNotice(targetId),
          }),
        };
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
        return {
          content: JSON.stringify({
            workspaceId,
            sessionId: targetId,
            ok: true,
            wait: false,
            mutualWait: true,
            notice: formatMutualPeerWaitAsyncNotice(targetId),
          }),
        };
      }
      if ("yielded" in waited) {
        // Soft-detach: UI 「停止等待」/ steer, or wait budget while peer still
        // runs — never isError; courier keeps the eventual reply.
        promoteFailedSyncPeerWait({
          runtime,
          peerSessionId: targetId,
          waiterSessionId: sessionId,
        });
        return {
          content: JSON.stringify({
            workspaceId,
            sessionId: targetId,
            ok: true,
            wait: false,
            yielded: true,
            notice:
              `wait detached (peer ${targetId} kept running; ` +
              `reply arrives as [会话协作] handoff)`,
          }),
        };
      }
      if ("reply" in waited) {
        clearPeerCollabAfterSyncReply({
          runtime,
          peerSessionId: targetId,
          waiterSessionId: sessionId,
        });
        return {
          content: JSON.stringify({
            workspaceId,
            sessionId: targetId,
            ok: true,
            wait: true,
            reply: boundChildAnswer(sessionId, targetId, waited.reply),
          }),
        };
      }
      promoteFailedSyncPeerWait({
        runtime,
        peerSessionId: targetId,
        waiterSessionId: sessionId,
      });
      return {
        content: `workspace_session_prompt: ${waited.error}`,
        isError: true,
      };
    },
  });
}
