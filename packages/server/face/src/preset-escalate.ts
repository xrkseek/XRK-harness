/**
 * Escalate-only mid-session agent-preset changes (0.9).
 * Coding-manager desks may upgrade tools (PI→Shell→…); never downgrade in-place.
 */

import {
  canonicalAgentPresetId,
  isWorkspaceLockedAgentPreset,
} from "./presets-catalog.js";

const ESCALATE_RANK: Readonly<Record<string, number>> = {
  minimal: 0,
  shell: 1,
  frugal: 2,
  shallow: 3,
  harness: 4,
};

export function codingPresetEscalateRank(id: string): number | undefined {
  const badge = canonicalAgentPresetId(id);
  if (isWorkspaceLockedAgentPreset(badge)) return undefined;
  return ESCALATE_RANK[badge];
}

/**
 * True when `to` is a same-or-higher coding desk than `from`.
 * Workspace-locked badges never escalate through this gate.
 */
export function isEscalateOnlyPresetChange(
  from: string,
  to: string,
): boolean {
  const fromRank = codingPresetEscalateRank(from);
  const toRank = codingPresetEscalateRank(to);
  if (fromRank === undefined || toRank === undefined) return false;
  return toRank >= fromRank;
}

export function escalateOnlyRejectReason(
  from: string,
  to: string,
): string | undefined {
  const fromId = canonicalAgentPresetId(from);
  const toId = canonicalAgentPresetId(to);
  if (isWorkspaceLockedAgentPreset(fromId) || isWorkspaceLockedAgentPreset(toId)) {
    return "workspace-locked presets cannot escalate via coding desk picker";
  }
  if (isEscalateOnlyPresetChange(fromId, toId)) return undefined;
  return `preset change is escalate-only (cannot go ${fromId} → ${toId}; fork a new session to step down)`;
}
