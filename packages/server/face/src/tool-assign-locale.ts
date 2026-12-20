/**
 * Assignable-tool locale for manager mint / edit UIs.
 *
 * - `company` — office / roster / 主线·支线 / propose_skill / workspace orch…
 *   Shown when assigning tools to 干员 (Agent Team). Never persisted on
 *   outsource DeployManifest allow|deny lists.
 * - `general` — Host generics (filesystem / shell / web / media / system /
 *   UI) + MCP (`mcp__*`) + `desk_self` + thin `subagent`.
 *   Shown for 外包 (Channel lead) and also included in 干员 catalogs.
 *
 * MCP is a general capability: config-mount (allow-lists must not strip
 * `mcp__*`). Company seats mount Host global MCP by default and may add
 * `{workspace}/.xrk/mcp.json`; outsource desks use desk mcp.json only.
 * Do not put mcp__ names into surface allow-list diffs.
 */

import { parsePublicToolName } from "@xrkseek/mcp";
import {
  isConfigMountToolName,
  isToolPolicyName,
} from "./agent-roster-store.js";

/** Which manager catalog a tool name belongs to. */
export type ToolAssignLocale = "company" | "general";

/** Exact company-office / roster / collab tool names. */
const COMPANY_EXACT = new Set(
  [
    "propose_skill",
    "team_graph",
    "team_list",
    "team_create",
    "team_save",
    "team_import",
    "team_ready",
    "team_remove",
    "team_export",
    "team_self",
    "agent_roster",
    "spawn_agent",
    "list_agents",
    "send_message",
    "followup_task",
    "set_agent_model",
    "list_models",
    "wait_agent",
    "interrupt_agent",
    "close_agent",
    "workspace_session_prompt",
  ].map((n) => n.toLowerCase()),
);

/**
 * Classify a live tool name for manager assignment catalogs.
 * MCP → general. Company prefixes → company. Everything else → general.
 */
export function classifyToolAssignLocale(name: string): ToolAssignLocale {
  const key = name.trim().toLowerCase();
  if (!key) return "general";
  if (parsePublicToolName(name) || key.startsWith("mcp__")) return "general";
  if (key === "desk_self") return "general";
  // Thin subagent stays general (outsource may spawn); roster flavor is bind-time.
  if (key === "subagent") return "general";
  if (COMPANY_EXACT.has(key)) return "company";
  if (
    key.startsWith("team_") ||
    key.startsWith("presence_") ||
    key.startsWith("thread_") ||
    key.startsWith("session_") ||
    key.startsWith("workspace_") ||
    key.startsWith("canvas_") ||
    key.startsWith("goal_") ||
    key.startsWith("agent_") ||
    key.endsWith("_agent") ||
    key.startsWith("settings_")
  ) {
    return "company";
  }
  return "general";
}

/** True when a name may appear on an outsource DeployManifest tools policy. */
export function isOutsourceAssignableToolName(name: string): boolean {
  return classifyToolAssignLocale(name) === "general";
}

/**
 * Sanitize allow|deny names for an outsource desk:
 * - drop company-localized names
 * - on allow mode, drop config-mount names (MCP / always-on Host mounts)
 *   so they stay orthogonal to surface carving
 */
export function sanitizeOutsourceToolNames(
  names: readonly string[],
  mode: "allow" | "deny",
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const name = raw.trim().toLowerCase();
    if (!name || seen.has(name)) continue;
    if (!isToolPolicyName(name)) continue;
    if (!isOutsourceAssignableToolName(name)) continue;
    if (mode === "allow" && isConfigMountToolName(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out.slice(0, 128);
}

/** Apply {@link sanitizeOutsourceToolNames} to a policy; undefined if empty. */
export function sanitizeOutsourceToolPolicy(policy: {
  readonly mode: "allow" | "deny";
  readonly names: readonly string[];
}): { readonly mode: "allow" | "deny"; readonly names: string[] } | undefined {
  const names = sanitizeOutsourceToolNames(policy.names, policy.mode);
  if (names.length === 0) return undefined;
  return { mode: policy.mode, names };
}

/**
 * Strip company-localized tools from a live registry (outsource locale).
 *
 * The Host preset registers `settings_get` / `settings_mutate` (createStdTools)
 * and `propose_skill` (standing layer) before Face binds; an outsource desk is
 * "another company's AI" — company tools (settings_* / team_* / thread_* /
 * presence_* / workspace_* / canvas_* / goal_* / session_* / agent_* …) must
 * not stay on the wire. a2a_* and desk_self stay (general).
 */
export function stripCompanyLocaleTools(tools: {
  list(): readonly { readonly name: string }[];
  unregister(name: string): boolean;
}): string[] {
  const removed: string[] = [];
  for (const row of [...tools.list()]) {
    if (classifyToolAssignLocale(row.name) !== "company") continue;
    if (tools.unregister(row.name)) removed.push(row.name);
  }
  return removed;
}
