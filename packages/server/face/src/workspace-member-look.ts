/**
 * Attach live roster appearance onto agent-home WorkspaceView rows for the
 * sidebar 干员 pane (CompanionBall on the workspace header).
 */
import type { FaceRuntime } from "./context.js";
import {
  appearanceLookWire,
  type AppearanceLookWire,
} from "./agent-roster-store.js";
import { dressingFromPresence } from "./presence-dressing.js";
import {
  withChannelMeta,
  type WorkspaceViewWithChannel,
} from "./channel-workspace-view.js";
import type { FaceWorkspaceView } from "./workspace-registry.js";

export type BoundMemberAppearance = AppearanceLookWire;

export type WorkspaceViewWithMemberLook = WorkspaceViewWithChannel & {
  readonly boundMemberAppearance?: BoundMemberAppearance;
};

/** Resolve current Team look for an agent-home row (undefined for projects). */
export function boundMemberAppearanceOf(
  runtime: FaceRuntime,
  row: Pick<FaceWorkspaceView, "kind" | "boundMemberId">,
): BoundMemberAppearance | undefined {
  if (row.kind !== "agent-home") return undefined;
  const memberId = row.boundMemberId?.trim() ?? "";
  if (!memberId) return undefined;
  const home = runtime.agentRoster.findHome(memberId);
  const member = home
    ? runtime.agentRoster.get(home.rosterWorkspaceId, memberId)
    : undefined;
  if (!member?.appearance) return undefined;
  const stickers = dressingFromPresence(
    runtime.settingsNamespaces.view("ui-presence").value as Record<string, unknown>,
  ).stickers;
  return appearanceLookWire(member.appearance, stickers);
}

/** List / host-frame enrichment (Team look + channel deploy/bridge meta). */
export function withBoundMemberLook(
  runtime: FaceRuntime,
  row: FaceWorkspaceView,
): WorkspaceViewWithMemberLook {
  const withChannel = withChannelMeta(runtime, row);
  const look = boundMemberAppearanceOf(runtime, withChannel);
  return look
    ? { ...withChannel, boundMemberAppearance: look }
    : withChannel;
}

/**
 * Publish `host/workspace-changed` with live Team look on agent-home rows.
 * Session attach / rename / move must use this — a bare registry view would
 * wipe `boundMemberAppearance` and leave the 干员 pane showing only a folder.
 *
 * Always rehydrate sessionIds from the registry. Callers like Team appearance
 * updates pass {@link FaceWorkspaceRegistry.findAgentHomeByMember} (no
 * sessionIds); shipping `sessionIds: []` used to wipe client membership and
 * leave a blank agent-home session stuck on the 「选择工作区」 hero.
 */
export function publishWorkspaceChanged(
  runtime: FaceRuntime,
  row: FaceWorkspaceView | Omit<FaceWorkspaceView, "sessionIds">,
): void {
  const hydrated = runtime.workspaces.peekView(row.workspaceId);
  const workspace: FaceWorkspaceView = hydrated ?? (
    "sessionIds" in row ? row : { ...row, sessionIds: [] }
  );
  runtime.bus.publishHost({
    type: "host/workspace-changed",
    workspace: withBoundMemberLook(runtime, workspace),
  });
}
