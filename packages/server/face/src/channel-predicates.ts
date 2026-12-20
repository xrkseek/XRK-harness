/**
 * Channel / IM workspace predicates (0.9 P0).
 * Prefer these over raw `=== IM_WORKSPACE_ID` for sandbox-wide gates.
 */
import type { FaceRuntime } from "./context.js";
import {
  IM_WORKSPACE_ID,
  isBuiltInChannelId,
  isChannelWorkspaceId,
  isImWorkspaceId,
  isProtocolChannelSeedId,
} from "./channel-workspace.js";
import { readChannelDeploy } from "./channel-deploy-store.js";
import { resolveHarnessHome } from "./settings-document.js";

export { isChannelWorkspaceId, isBuiltInChannelId, isImWorkspaceId, IM_WORKSPACE_ID };

/** Resolve kind from registry when available. */
export function workspaceKindOf(
  runtime: FaceRuntime,
  workspaceId: string | undefined,
): string | undefined {
  if (!workspaceId) return undefined;
  return runtime.workspaces.get(workspaceId)?.kind;
}

/** True for any channel sandbox (seed or user kind=channel). */
export function isChannelWorkspace(
  runtime: FaceRuntime,
  workspaceId: string | undefined,
): boolean {
  return isChannelWorkspaceId(workspaceId, workspaceKindOf(runtime, workspaceId));
}

/** Session attached to a channel sandbox. */
export function sessionIsChannel(
  runtime: FaceRuntime,
  sessionId: string,
): boolean {
  return isChannelWorkspace(
    runtime,
    runtime.workspaces.workspaceIdOf(sessionId),
  );
}

/**
 * IM-only gates (gateway tools, ws_im spawn rules).
 * Prefer {@link isChannelWorkspace} when the rule applies to all sandboxes.
 */
export function isImWorkspace(
  workspaceId: string | undefined,
): boolean {
  return isImWorkspaceId(workspaceId);
}

/**
 * Channel desk id a delegated child is wearing (cwd stays on the parent).
 * Empty when the child sits on a channel desk as membership, or is a 干员.
 */
export function resolveWornChannelWorkspaceId(
  runtime: FaceRuntime,
  sessionId: string,
): string | undefined {
  const link = runtime.subagents.getByChild(sessionId);
  if (!link || link.mode === "fork") return undefined;
  const id = link.channelWorkspaceId?.trim();
  return id || undefined;
}

/**
 * Worn channel desk id for this session — its own `subagent(channel_id=…)`
 * wear or an ancestor's (outsource locale / DeployManifest inject follow the
 * spawn subtree, so a thin grandchild never falls back to company locale).
 */
export function resolveInheritedWornChannelId(
  runtime: FaceRuntime,
  sessionId: string,
): string | undefined {
  const seen = new Set<string>();
  let cur: string | undefined = sessionId;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const worn = resolveWornChannelWorkspaceId(runtime, cur);
    if (worn) return worn;
    const link = runtime.subagents.getByChild(cur);
    if (link && link.mode !== "fork") {
      cur = link.parentSessionId;
      continue;
    }
    const fork = runtime.forkLineage.getByChild(cur);
    if (fork) {
      cur = fork.parentSessionId;
      continue;
    }
    break;
  }
  return undefined;
}

/**
 * Outsource / foreign-platform tool locale: sitting on a non-IM channel desk,
 * or a child wearing one. Company-localized tools (team_* · 主线/支线 ·
 * roster-flavored subagent) must not bind here — generic Host tools (bash /
 * image_generate / …) still may.
 */
export function isOutsourceToolLocale(
  runtime: FaceRuntime,
  sessionId: string,
): boolean {
  if (resolveInheritedWornChannelId(runtime, sessionId)) return true;
  const wsId = runtime.workspaces.workspaceIdOf(sessionId);
  if (!wsId || wsId === IM_WORKSPACE_ID) return false;
  return isChannelWorkspace(runtime, wsId);
}

/**
 * Refuse reason when `channel_id` cannot be worn via subagent.
 * Product desks only — protocol reserves and IM are not wear targets.
 */
export function wearableChannelProblem(
  runtime: FaceRuntime,
  workspaceId: string,
): string | undefined {
  const id = workspaceId.trim();
  if (!id) return "empty channel_id";
  if (id === IM_WORKSPACE_ID) {
    return "IM desk is dispatch-only; use workspace_id to retarget a coding workspace";
  }
  if (isProtocolChannelSeedId(id)) {
    return `protocol reserve "${id}" — add an outsource desk with that tool surface first`;
  }
  const row = runtime.workspaces.get(id);
  if (!row || !isChannelWorkspaceId(id, row.kind)) {
    return `unknown channel_id "${id}" (workspace_list product outsource desks)`;
  }
  const deploy = readChannelDeploy(resolveHarnessHome(runtime), id);
  if (!deploy) {
    return `channel_id "${id}" has no DeployManifest`;
  }
  return undefined;
}
