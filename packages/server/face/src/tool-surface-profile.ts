/**
 * ToolSurfaceProfile — sandbox / seat tool composition beyond minimal|harness flags.
 * Channel DeployManifest.toolSurface maps here (0.9).
 */

import type { ChannelToolSurfaceId } from "./channel-workspace.js";
import type { AgentToolFlags, CatalogAgentPresetId } from "./presets-catalog.js";

export interface ToolSurfaceProfile {
  readonly id: ChannelToolSurfaceId | "coding-badge";
  readonly label: string;
  /** Prefer this coding badge when materializing a session in the sandbox. */
  readonly preferPreset: CatalogAgentPresetId;
  readonly tools: AgentToolFlags;
  /** Allow subagent / peer spawn from this surface. */
  readonly maySpawn: boolean;
  /** Short product note (Settings / doctor). */
  readonly note: string;
}

const CHANNEL_OFF: AgentToolFlags = {
  bash: false,
  skill: false,
  web: false,
  lsp: false,
  pty: false,
  office: false,
};

const OPENCODE_LIKE: AgentToolFlags = {
  bash: true,
  skill: true,
  web: true,
  lsp: false,
  pty: true,
  office: false,
};

const ACP_LIKE: AgentToolFlags = {
  bash: true,
  skill: true,
  web: false,
  lsp: true,
  pty: false,
  office: true,
};

const A2A_PEER: AgentToolFlags = {
  bash: false,
  skill: false,
  web: false,
  lsp: false,
  pty: false,
  office: true,
};

export const TOOL_SURFACE_PROFILES: Readonly<
  Record<ChannelToolSurfaceId, ToolSurfaceProfile>
> = {
  "im-channel": {
    id: "im-channel",
    label: "IM channel",
    preferPreset: "im",
    tools: CHANNEL_OFF,
    maySpawn: true,
    note: "Receive / route / dispatch into coding — no bash/web/PTY on the desk.",
  },
  "a2a-peer": {
    id: "a2a-peer",
    label: "A2A peer",
    preferPreset: "im",
    tools: A2A_PEER,
    maySpawn: true,
    note: "Thin peer surface + dispatch; A2A bridge required for live green.",
  },
  "acp-editor": {
    id: "acp-editor",
    label: "ACP editor",
    preferPreset: "frugal",
    tools: ACP_LIKE,
    maySpawn: false,
    note: "Editor-collab oriented tools (LSP/office); ACP bridge optional.",
  },
  "opencode-compat": {
    id: "opencode-compat",
    label: "OpenCode-like",
    // Frugal carries the web/lsp flags the template seeds promise (chat / research
    // both seed `web`); the Face outsource locale still strips company office.
    preferPreset: "frugal",
    tools: OPENCODE_LIKE,
    maySpawn: false,
    note: "Demo alternate composition (bash/PTY/skills) — not a third Host.",
  },
  custom: {
    id: "custom",
    label: "Custom",
    // Harness composition for Host generics; Face strips company office on
    // outsource locale. Thin subagent binds when maySpawn (not roster-flavored).
    preferPreset: "harness",
    tools: {
      bash: true,
      skill: true,
      web: true,
      lsp: true,
      pty: true,
      office: false,
    },
    maySpawn: true,
    note: "User-declared surface; DeployManifest tools + thin outsource spawn — not company office/roster.",
  },
};

export function toolSurfaceProfile(
  id: ChannelToolSurfaceId | undefined,
): ToolSurfaceProfile {
  if (!id) return TOOL_SURFACE_PROFILES.custom;
  return TOOL_SURFACE_PROFILES[id] ?? TOOL_SURFACE_PROFILES.custom;
}
