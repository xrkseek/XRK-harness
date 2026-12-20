/**
 * Resolve InjectProfile for a Face session (0.9 寸土寸金).
 * Channel sandboxes → DeployManifest; 干员/子代理 → seat; coding/向阳 → company.
 * Worn channel children (link.channelWorkspaceId) use Deploy inject even when
 * membership stays on the parent coding workspace.
 */

import type { InjectProfileId } from "@xrkseek/workspace";
import type { FaceRuntime } from "./context.js";
import { readChannelDeploy } from "./channel-deploy-store.js";
import { isChannelWorkspaceId } from "./channel-workspace.js";
import { resolveInheritedWornChannelId } from "./channel-predicates.js";
import { isAgentHomeWorkspace } from "./agent-home-boundary.js";
import { resolveHarnessHome } from "./settings-document.js";

export function resolveSessionInjectProfile(
  runtime: FaceRuntime,
  sessionId: string,
  options?: {
    readonly parentSessionId?: string;
    readonly audience?: "user" | "subagent" | "minimal";
  },
): InjectProfileId {
  const home = resolveHarnessHome(runtime);
  const wornChannelId = resolveInheritedWornChannelId(runtime, sessionId);
  if (wornChannelId) {
    const deploy = readChannelDeploy(home, wornChannelId);
    return deploy?.injectProfile ?? "sandbox-thin";
  }
  const wsId = runtime.workspaces.workspaceIdOf(sessionId);
  const kind = wsId ? runtime.workspaces.get(wsId)?.kind : undefined;
  // Channel DeployManifest wins over identity/member pins (sandbox ≠ 干员家).
  if (isChannelWorkspaceId(wsId, kind)) {
    const deploy = readChannelDeploy(home, wsId ?? "");
    return deploy?.injectProfile ?? "sandbox-thin";
  }
  // Delegated / identity seats: seat handbook only (no ~/.xrk encyclopedia).
  if (
    options?.parentSessionId ||
    options?.audience === "subagent" ||
    options?.audience === "minimal" ||
    runtime.sessionIdentities.get(sessionId)
  ) {
    return "seat";
  }
  if (!wsId) return "company";
  if (isAgentHomeWorkspace(runtime, wsId)) return "seat";
  return "company";
}
