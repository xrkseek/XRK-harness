/**
 * desk_self — channel outsource desk revises its own DeployManifest
 * (tools allowlist / title). Progressive: standing Deferred; short schema.
 * Not IM (`ws_im`) — gateway desks keep orchestration lock.
 */

import type { ToolDefinition, ToolRegistry } from "@xrkseek/core-tools";
import type { FaceRuntime } from "./context.js";
import {
  patchChannelDeploy,
  readChannelDeploy,
} from "./channel-deploy-store.js";
import { IM_WORKSPACE_ID, isChannelWorkspaceId } from "./channel-workspace.js";
import { isToolPolicyName, parseMemberToolPolicy } from "./agent-roster-store.js";
import { sanitizeOutsourceToolPolicy } from "./tool-assign-locale.js";
import { resolveHarnessHome } from "./settings-document.js";
import { publishWorkspaceChanged } from "./workspace-member-look.js";
import { persistWorkspaceDoc } from "./workspace-store.js";

function registerTool(tools: ToolRegistry, tool: ToolDefinition): void {
  if (tools.get(tool.name)) tools.replace(tool);
  else tools.register(tool);
}

function readArgs(args: unknown): Record<string, unknown> {
  return args && typeof args === "object" && !Array.isArray(args)
    ? (args as Record<string, unknown>)
    : {};
}

/** Invalidate live agents on the desk + children wearing this DeployManifest. */
async function invalidateDeskSessions(
  runtime: FaceRuntime,
  workspaceId: string,
): Promise<void> {
  if (!runtime.invalidateAgent) return;
  const seen = new Set<string>();
  const bump = async (sessionId: string) => {
    if (seen.has(sessionId)) return;
    seen.add(sessionId);
    try {
      await runtime.invalidateAgent!(sessionId, { force: true });
    } catch {
      /* next turn rebuilds */
    }
  };
  const row = runtime.workspaces.peekView(workspaceId);
  if (row) {
    for (const sessionId of row.sessionIds) await bump(sessionId);
  }
  for (const link of runtime.subagents.entries()) {
    if (
      link.mode !== "fork" &&
      link.channelWorkspaceId?.trim() === workspaceId
    ) {
      await bump(link.childSessionId);
    }
  }
}

/**
 * Bind `desk_self` for a non-IM, hand-minted channel DeployManifest.
 * `deskWorkspaceId` overrides session membership (worn subagent on caller cwd).
 * Template-minted desks (轻聊/调研/轻编码/custom) and protocol seeds are
 * fixed blueprints: the panel owns their tool freedom — no `desk_self`.
 */
export function bindChannelDeskTools(
  tools: ToolRegistry,
  options: {
    readonly runtime: FaceRuntime;
    readonly sessionId: string;
    /** When set, revise this desk even if the session sits elsewhere. */
    readonly deskWorkspaceId?: string;
  },
): void {
  const { runtime, sessionId } = options;
  const wsId =
    options.deskWorkspaceId?.trim() ||
    runtime.workspaces.workspaceIdOf(sessionId);
  const kind = wsId ? runtime.workspaces.get(wsId)?.kind : undefined;
  if (!wsId || wsId === IM_WORKSPACE_ID || !isChannelWorkspaceId(wsId, kind)) {
    return;
  }
  // Worn child (desk ≠ its own membership; cwd stays on the caller workspace):
  // the wear is read-only over the DeployManifest — no desk_self.
  if (runtime.workspaces.workspaceIdOf(sessionId) !== wsId) return;

  // Template desks (chat / research / lightTools / custom) and protocol seeds
  // are fixed blueprints: the panel owns their freedom, so the seat gets no
  // desk_self to rewrite the allowlist (it is exempt from allow trimming).
  const deploy = readChannelDeploy(resolveHarnessHome(runtime), wsId);
  if (!deploy || deploy.seed === true || deploy.template !== undefined) return;

  registerTool(tools, {
    name: "desk_self",
    description:
      "Revise THIS outsource desk DeployManifest: tools allowlist and/or title. " +
      "If this desk blacklisted a Host tool, pass tools=null or rewrite deny — remounts. " +
      "Omit fields to keep. Prefer patching tools over dumping catalogs.",
    exposure: "deferred",
    parameters: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Display title. Omit to keep.",
        },
        tools: {
          type: "object",
          properties: {
            mode: { type: "string" },
            names: { type: "array", items: { type: "string" } },
          },
          additionalProperties: false,
          description:
            "allow|deny tool names (max 128). Pass null to clear allowlist (surface profile only).",
        },
      },
      additionalProperties: false,
    },
    presentCall: (args) => ({
      card: "generic",
      kind: "other",
      title: typeof (args as { title?: string })?.title === "string"
        ? `desk_self · ${String((args as { title?: string }).title)}`
        : "desk_self",
      rawInput: args,
    }),
    execute: async (args) => {
      const a = readArgs(args);
      const hasTitle = typeof a.title === "string" && a.title.trim().length > 0;
      const hasTools = a.tools !== undefined;
      if (!hasTitle && !hasTools) {
        return {
          content: "desk_self: pass title and/or tools (null clears tools)",
          isError: true,
        };
      }
      const home = resolveHarnessHome(runtime);
      const prev = readChannelDeploy(home, wsId);
      if (!prev) {
        return { content: `desk_self: no DeployManifest for ${wsId}`, isError: true };
      }
      let toolsPatch:
        | ReturnType<typeof parseMemberToolPolicy>
        | null
        | undefined;
      if (hasTools) {
        if (a.tools === null) toolsPatch = null;
        else {
          // Wider than roster: reuse createChannel parser bounds via names slice.
          // Strip company-locale names + allow-mode config mounts (MCP default).
          const parsed = parseMemberToolPolicy(a.tools);
          let candidate: { mode: "allow" | "deny"; names: string[] };
          if (!parsed) {
            const o = a.tools as Record<string, unknown>;
            const mode =
              o?.mode === "allow" || o?.mode === "deny" ? o.mode : undefined;
            const names = Array.isArray(o?.names)
              ? o.names
                  .flatMap((n) =>
                    typeof n === "string" && n.trim() && isToolPolicyName(n.trim())
                      ? [n.trim().toLowerCase()]
                      : [],
                  )
                  .slice(0, 128)
              : [];
            if (!mode || names.length === 0) {
              return {
                content:
                  'desk_self: tools needs { mode: "allow"|"deny", names: [...] } or null',
                isError: true,
              };
            }
            candidate = { mode, names };
          } else {
            candidate = { mode: parsed.mode, names: [...parsed.names] };
          }
          const cleaned = sanitizeOutsourceToolPolicy(candidate);
          if (!cleaned) {
            return {
              content:
                "desk_self: tools list empty after dropping company-only / default-mount names",
              isError: true,
            };
          }
          toolsPatch = cleaned;
        }
      }
      if (hasTitle) {
        const title = String(a.title).trim();
        runtime.workspaces.rename(wsId, title);
      }
      const next = patchChannelDeploy(home, wsId, {
        ...(toolsPatch !== undefined ? { tools: toolsPatch } : {}),
        ...(hasTitle ? { title: String(a.title).trim() } : {}),
      });
      if (!next) {
        return { content: "desk_self: patch failed", isError: true };
      }
      if (hasTitle) await persistWorkspaceDoc(runtime, runtime.workspaces);
      const row = runtime.workspaces.get(wsId);
      if (row) publishWorkspaceChanged(runtime, row);
      await invalidateDeskSessions(runtime, wsId);
      const deploy = readChannelDeploy(home, wsId);
      return {
        content: JSON.stringify({
          workspaceId: wsId,
          deploy: deploy
            ? {
                title: deploy.title,
                toolSurface: deploy.toolSurface,
                tools: deploy.tools ?? null,
              }
            : null,
          next: "tools apply on next agent bind / turn",
        }),
      };
    },
  });
}
