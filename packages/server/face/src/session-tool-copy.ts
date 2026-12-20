/**
 * Dynamic catalog copy for collab tools — keyed by {@link SessionKind}.
 * Static ToolDefinition.description stays short; materializeTools merges these.
 *
 * Copy standard: human sentences; **no live id/roster lists in tools[]**
 * (those belong on turn-start fragments / tool results — DSH KV prefix).
 * Kind / surface verbs may vary; cross-tool routing said once.
 */
import type { FaceRuntime } from "./context.js";
import { formatRosterCatalog } from "./agent-roster-store.js";
import { canvasWorkspaceIdForSession } from "./canvas-tools.js";
import {
  deriveSessionKind,
  orchestratorSurface,
  type OrchestratorSurface,
  type SessionKind,
} from "./session-kind.js";
import { readWorkspaceDiscoverySettings } from "./workspace-discovery.js";
import {
  DEFAULT_SEAT_TITLE_SCHEME,
  seatTitlesForScheme,
  type SeatTitles,
} from "./seat-titles.js";

/** Test / omitted-titles fallback — same office×zh preset as Settings default. */
const DEFAULT_TITLES: SeatTitles = seatTitlesForScheme(
  DEFAULT_SEAT_TITLE_SCHEME,
  "zh",
);

function titlesOrDefault(titles?: SeatTitles): SeatTitles {
  return titles ?? DEFAULT_TITLES;
}

export function threadMessageDescription(input: {
  readonly kind: SessionKind;
  readonly messageOnly?: boolean;
  /**
   * @deprecated Ignored — live sibling ids belong on turn-start
   * `collab_board` / `session_inspect`, not in tools[] (KV-cache stable).
   */
  readonly siblingIds?: readonly string[];
  /** IM / 奇创 when this seat is an orchestrator. */
  readonly surface?: OrchestratorSurface;
  /** True when this seat sits on an agent-kind home canvas. */
  readonly fromAgentHome?: boolean;
}): string {
  if (input.messageOnly || input.kind === "delegated_child") {
    return (
      "Message a sibling (same parent) or team peer-edge by session_id. " +
      "Ids: turn-start squad board or session_inspect. " +
      "Simultaneous messaging → wait=false (mutual wait=true deadlocks). " +
      "wait=true → one-way ask in tool result. Parent→child → send_message / followup_task."
    );
  }
  const lane = input.fromAgentHome
    ? "same-lane homes, or agent-home↔向阳 (not project coding)"
    : input.surface === "qichuang"
      ? "same lane, or 向阳↔agent-home"
      : "same lane only (not agent-home)";
  return (
    `Message a parent peer by session_id (${lane}). ` +
    "主线 pin optional; delivery=steer. " +
    "Simultaneous messaging → wait=false. wait=true → one-way ask in tool result."
  );
}

/**
 * One-line 干员 pointer for list/spawn tools.
 * Full mint template lives in skill `xrk-delegate` + `team_save` description.
 */
export function packShareFlowHint(): string {
  return (
    "Member: team_save / team_import. Home: team_home. " +
    "Export: team_export. Catalog mem_seed_* cannot export."
  );
}

/** Short visibility note for import tool results. */
export function rosterScopeVisibility(
  scope: "global" | "workspace",
  rosterWorkspaceId: string,
): string {
  return scope === "global"
    ? "global — visible in every workspace team_list"
    : `workspace — only canvas ${rosterWorkspaceId}; other workspaces will not see this id`;
}

export function teamListDescription(input: {
  readonly listOnly: boolean;
  /** Child spawned with member_id may revise own playbook via team_self. */
  readonly selfRevise?: boolean;
  /**
   * @deprecated Ignored — live roster rows belong on turn-start
   * `collab_board` and in this tool's result body (KV-cache stable tools[]).
   */
  readonly catalog?: string;
  readonly titles?: SeatTitles;
}): string {
  void input.catalog;
  const t = titlesOrDefault(input.titles);
  const head = input.listOnly
    ? input.selfRevise
      ? "team_list + team_self: revise YOUR playbook/inject/tools/basePreset (durable; remounts this seat). " +
        "Own blacklist → team_self tools=null (or rewrite deny). " +
        `Editing your ${t.agent}工作区 AGENTS.md also hot-syncs the same playbook. No mint/export/remove of others.`
      : "Read-only roster. Siblings: squad board + thread_message."
    : `Spawn: subagent member_id (applies that member's tools+inject+playbook). ${packShareFlowHint()}`;
  return (
    `${head} ` +
    "Member ids: turn-start collab board; call this tool for full rows (mem_seed_* catalog seeds)."
  );
}

export function workspaceListDescription(
  surface: OrchestratorSurface | undefined,
  options?: { readonly fromAgentHome?: boolean; readonly titles?: SeatTitles },
): string {
  const t = titlesOrDefault(options?.titles);
  const next = options?.fromAgentHome
    ? `Next: workspace_session_prompt → thread_message (向阳 or peer ${t.agent}工作区).`
    : surface === "im" || surface === "channel"
      ? "Next: subagent(workspace_id) retarget coding, or workspace_session_prompt → thread_message."
      : surface === "qichuang"
        ? `Next: channel_create 外包沙盒 | team_home → ${t.agent}工作区 | subagent(member_id / channel_id).`
        : `Next: workspace_session_prompt → thread_message (其它${t.manager} peer); ` +
          `channel_create 外包沙盒 | subagent(member_id / channel_id) same cwd.`;
  return (
    `List workspaces (id·title·path·sessions). Active-only default (Settings workspace-discovery). ` +
    `Dormant: query or includeInactive. ${next}`
  );
}

export function workspaceSessionPromptDescription(input: {
  readonly surface: OrchestratorSurface | undefined;
  /** Fallback label when not orchestrator (coding). */
  readonly codingLabel?: string;
  readonly fromAgentHome?: boolean;
  readonly titles?: SeatTitles;
}): string {
  const t = titlesOrDefault(input.titles);
  const from = input.fromAgentHome
    ? `${t.agent}工作区 / 向阳 / ${t.manager}工作区 peer (all managers may open).`
    : input.surface === "im" || input.surface === "channel"
      ? "Any workspace peer (coding project / 干员 home / 外包沙盒). Coding child → subagent(workspace_id)."
      : input.surface === "qichuang"
        ? `其它${t.manager}工作区 peer / ${t.agent}工作区 / 外包沙盒.`
        : `${input.codingLabel ?? "coding"} ${t.manager}工作区 / ${t.agent}工作区 / 外包沙盒 peer. Nested work → subagent.`;
  return (
    `${from} Keep sessionId → thread_message. ` +
    `Simultaneous prompts → wait=false; wait=true → one-way ask in tool result.`
  );
}

export function subagentDescription(input: {
  readonly base: string;
  readonly surface: OrchestratorSurface | undefined;
  /**
   * @deprecated Ignored — live roster belongs on turn-start collab board /
   * team_list result (keep tools[] byte-stable for provider KV).
   */
  readonly catalog?: string;
}): string {
  void input.catalog;
  const cross =
    input.surface === "im"
      ? "Cross-workspace: workspace_list then workspace_id (or cwd). inherit_context must be false."
      : "Stay in this workspace — workspace_id / cwd are IM-only.";
  return (
    `${input.base} ${cross} ` +
    "Prefer member_id from turn-start collab board or team_list (干员), " +
    "or channel_id from workspace_list outsource desks (wear surface, same cwd). " +
    "member_id and channel_id are mutually exclusive."
  );
}

export function listAgentsDescription(kind: SessionKind): string {
  const scope =
    kind === "delegated_child"
      ? "Only children you spawned (teammates → squad board)."
      : "Your direct children (peers → thread_message).";
  return (
    `${scope} Header: provider/model · sessions used/max · slots_free · delegated · ` +
    `lineage_depth · parent_inbox (this session's queue/steer). ` +
    `Rows: id · label · mode · running · model · inbox · outcome. Caps: child_gap on capability.`
  );
}

export function sendMessageDescription(): string {
  return (
    "Parent→child (agent_id). Siblings/peers → thread_message. " +
    "steer = next tool-step; queue = wait idle. New task → followup_task. " +
    "Optional provider/model/reasoning_effort repins first (refused pin → no send). " +
    "Confirms delivery; answer arrives as steer notice."
  );
}

export function followupTaskDescription(): string {
  return (
    "New task for a continuable child (agent_id); wakes a steer turn. " +
    "Optional provider/model/reasoning_effort repins first (quota rescue). " +
    "Stay inside child_gap. Confirms delivery only — Host steers the result."
  );
}

/** Repin an existing child's route (hot switch, next model request). */
export function setAgentModelDescription(): string {
  return (
    "Repin a child you spawned (model / reasoning_effort). Ask first unless rescuing quota. " +
    "Applies on next model request. provider defaults to current; effort-only keeps provider/model. " +
    "Returns before → after."
  );
}

/** Compact routable catalog for picking a child's route + effort. */
export function listModelsDescription(): string {
  return (
    "Routable catalog for child route + effort: `- provider/model` rows with efforts, " +
    "default effort, live slots (using/max), `here` = this session. ≤80 rows. Read-only."
  );
}

export function teamGraphDescription(): string {
  return (
    "Delegates + peer graph. Same-parent siblings auto peer-link (label=sibling) on attach — announce needs no manual link. " +
    "action=view (default) · neighbors · link/unlink · role · remove · announce (send_message → peer neighbors)."
  );
}

export function interruptAgentDescription(): string {
  return (
    "Stop a running child (agent_id). Progress notice to parent; later idle completion suppressed. " +
    "Session kept — followup_task can resume. takeover=true pauses the task board. " +
    "Need the last answer now → close_agent."
  );
}

export function closeAgentDescription(): string {
  return (
    "Stop a child and return snapshot (running/idle + last assistant text). " +
    "Same interrupt path; session kept for followup_task. takeover=true pauses the task board."
  );
}

export function waitAgentDescription(): string {
  return (
    "Block until listed children are idle; return status (answer via steer handoff). " +
    "UI 停止等待 / parent steer soft-detaches without stopping children. " +
    "Use when this turn needs that answer now. Else end the turn — Host steers background completion."
  );
}

export function sessionInspectDescription(kind: SessionKind): string {
  const who =
    kind === "delegated_child"
      ? "Use ids from the turn-start squad board. Same-cwd transcript is session_read."
      : "Any known id (collab board, workspace_session_prompt, spawn). Same-cwd transcript is session_read.";
  return (
    "Metadata only: badge, permission, model, cwd, memberId, parent/child, presence, delivery, fleet, teamTasks. " +
    who
  );
}

/** Sibling session ids under the same parent (excludes self). */
export function listSiblingSessionIds(
  runtime: FaceRuntime,
  sessionId: string,
): readonly string[] {
  const self = runtime.subagents.getByChild(sessionId);
  if (!self || self.mode === "fork") return [];
  // Settings → Workspace discovery → siblingScope=none: children do not
  // discover each other (parent still lists them via list_agents).
  if (readWorkspaceDiscoverySettings(runtime).siblingScope === "none") {
    return [];
  }
  return runtime.subagents
    .listDelegated(self.parentSessionId)
    .map((link) => link.childSessionId)
    .filter((id) => id !== sessionId);
}

/** Live catalog string for the session's canvas workspace. */
export function liveRosterCatalog(
  runtime: FaceRuntime,
  sessionId: string,
): string {
  const ws = canvasWorkspaceIdForSession(runtime, sessionId);
  return formatRosterCatalog(runtime.agentRoster.listVisible(ws));
}

/** Convenience: kind + surface for one session. */
export function sessionToolContext(
  runtime: FaceRuntime,
  sessionId: string,
): {
  readonly kind: SessionKind;
  readonly surface: OrchestratorSurface | undefined;
} {
  return {
    kind: deriveSessionKind(runtime, sessionId),
    surface: orchestratorSurface(runtime, sessionId),
  };
}
