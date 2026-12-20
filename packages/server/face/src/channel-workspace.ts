/**
 * Channel / outsource sandbox workspaces (0.9).
 * IM / A2A / ACP / 轻工具面 are **protocol / tool-surface reserves** (lazy admit),
 * not product sidebar fixtures. Product outsource desks are boot-minted
 * template rows (轻聊 / 调研 / 轻编码 — see product-workspace-seeds) plus
 * further user-minted `kind=channel` desks (plus IM when the gateway is live).
 */

import type { InjectProfileId } from "@xrkseek/workspace";

/** Built-in / user channel sandbox ids. */
export const IM_WORKSPACE_ID = "ws_im";
export const A2A_WORKSPACE_ID = "ws_a2a";
export const ACP_WORKSPACE_ID = "ws_acp";
export const OPENCODE_COMPAT_WORKSPACE_ID = "ws_opencode_compat";

export const IM_WORKSPACE_TITLE = "IM";
/** Product display title — not the bare protocol acronym. */
export const A2A_WORKSPACE_TITLE = "A2A 互联";
export const ACP_WORKSPACE_TITLE = "ACP 协作";
/**
 * Local alternate tool-surface demo (bash/PTY/skills). Not the OpenCode
 * product / gateway — id stays `ws_opencode_compat`.
 */
export const OPENCODE_COMPAT_WORKSPACE_TITLE = "轻工具面";

/** Legacy disk titles rewritten by {@link migrateChannelSeedTitles}. */
export const CHANNEL_SEED_LEGACY_TITLES: Readonly<
  Record<string, readonly string[]>
> = {
  [A2A_WORKSPACE_ID]: ["A2A"],
  [ACP_WORKSPACE_ID]: ["ACP"],
  [OPENCODE_COMPAT_WORKSPACE_ID]: ["OpenCode"],
};

/** Session agent-preset badge for IM channel sessions. */
export const IM_AGENT_PRESET_ID = "im";

export type ChannelBridgeKind =
  | "im-gateway"
  | "a2a"
  | "acp"
  | "none"
  | "custom";

export type ChannelToolSurfaceId =
  | "im-channel"
  | "a2a-peer"
  | "acp-editor"
  | "opencode-compat"
  | "custom";

/** Outsource mint-template ids (mirror of the client preset rail). */
export type ChannelMintTemplateId =
  | "chat"
  | "research"
  | "lightTools"
  | "custom";

export function isChannelMintTemplateId(
  value: unknown,
): value is ChannelMintTemplateId {
  return (
    value === "chat" ||
    value === "research" ||
    value === "lightTools" ||
    value === "custom"
  );
}

/**
 * Optional tool allow|deny on a channel desk (same shape as roster
 * {@link MemberToolPolicy}). When set, Face trims the live registry after bind.
 */
export interface ChannelToolPolicy {
  readonly mode: "allow" | "deny";
  readonly names: readonly string[];
}

/** DeployManifest — what a sandbox carries (members · surface · inject · bridges). */
export interface ChannelDeployManifest {
  readonly version: 1;
  readonly workspaceId: string;
  /** Roster member ids allowed in this sandbox (empty = no auto-bind). */
  readonly members: readonly string[];
  readonly toolSurface: ChannelToolSurfaceId;
  readonly injectProfile: InjectProfileId;
  readonly bridges: readonly ChannelBridgeKind[];
  /**
   * Legacy wire field — sidebar placement ignores it (desks always hang under
   * 外包沙盒). Kept for DeployManifest JSON compat; prefer omit on new writes.
   */
  readonly hang: "sunflower" | "coding" | "both";
  readonly title: string;
  /** Product seed — recreatable after delete. */
  readonly seed?: boolean;
  /**
   * Mint template this desk came from (轻聊 chat / 调研 research / 轻编码
   * lightTools / custom). Template desks are fixed blueprints: the panel owns
   * their tool freedom — no `desk_self` self-widening.
   */
  readonly template?: ChannelMintTemplateId;
  /**
   * User-picked tool surface for custom outsource desks.
   * Omitted on protocol seeds (IM / A2A / ACP / light) that use profile flags.
   */
  readonly tools?: ChannelToolPolicy;
  /**
   * Desk-level extra writable directories (absolute, dedicated). Whitelist
   * for the sandbox's fs / shell jail under workspace-write — the desk's own
   * list, never company Settings `permission.extraWritableRoots`.
   */
  readonly extraWritableRoots?: readonly string[];
}

export interface ChannelSeedSpec {
  readonly workspaceId: string;
  readonly title: string;
  readonly dirName: string;
  readonly agentPreset: string;
  readonly manifest: Omit<ChannelDeployManifest, "workspaceId" | "title"> & {
    readonly title?: string;
  };
}

/**
 * Reserved protocol desks (deploy JSON + admit paths). None of these are
 * boot-minted into the product sidebar — see {@link isProtocolChannelSeedId}.
 */
export const CHANNEL_SEED_SPECS: readonly ChannelSeedSpec[] = [
  {
    workspaceId: IM_WORKSPACE_ID,
    title: IM_WORKSPACE_TITLE,
    dirName: "im-workspace",
    agentPreset: IM_AGENT_PRESET_ID,
    manifest: {
      version: 1,
      members: [],
      toolSurface: "im-channel",
      injectProfile: "sandbox-thin",
      bridges: ["im-gateway"],
      hang: "sunflower",
      seed: true,
    },
  },
  {
    workspaceId: A2A_WORKSPACE_ID,
    title: A2A_WORKSPACE_TITLE,
    dirName: "a2a-workspace",
    agentPreset: IM_AGENT_PRESET_ID,
    manifest: {
      version: 1,
      members: [],
      toolSurface: "a2a-peer",
      injectProfile: "sandbox-thin",
      bridges: ["a2a"],
      hang: "both",
      seed: true,
    },
  },
  {
    workspaceId: ACP_WORKSPACE_ID,
    title: ACP_WORKSPACE_TITLE,
    dirName: "acp-workspace",
    agentPreset: "frugal",
    manifest: {
      version: 1,
      members: [],
      toolSurface: "acp-editor",
      injectProfile: "sandbox-thin",
      bridges: ["acp"],
      hang: "coding",
      seed: true,
    },
  },
  {
    workspaceId: OPENCODE_COMPAT_WORKSPACE_ID,
    title: OPENCODE_COMPAT_WORKSPACE_TITLE,
    dirName: "opencode-compat-workspace",
    // Same default as any user-minted opencode-compat desk (toolSurfaceProfile
    // .preferPreset) — a seed must not run a different badge than its surface.
    agentPreset: "frugal",
    manifest: {
      version: 1,
      members: [],
      toolSurface: "opencode-compat",
      injectProfile: "sandbox-zero",
      bridges: ["none"],
      hang: "coding",
      seed: true,
    },
  },
];

const SEED_BY_ID = new Map(
  CHANNEL_SEED_SPECS.map((s) => [s.workspaceId, s] as const),
);

export function channelSeedSpec(
  workspaceId: string,
): ChannelSeedSpec | undefined {
  return SEED_BY_ID.get(workspaceId.trim());
}

export function isBuiltInChannelId(workspaceId: string | undefined): boolean {
  if (!workspaceId) return false;
  return SEED_BY_ID.has(workspaceId.trim());
}

/**
 * Protocol / tool-surface reserve ids — not user-minted product desks.
 * Same set as {@link isBuiltInChannelId}; named for list/hide call sites.
 */
export function isProtocolChannelSeedId(
  workspaceId: string | undefined,
): boolean {
  return isBuiltInChannelId(workspaceId);
}

export function isImWorkspaceId(workspaceId: string | undefined): boolean {
  return workspaceId === IM_WORKSPACE_ID;
}

/** Any channel sandbox (seed or user-created with kind=channel). */
export function isChannelWorkspaceId(
  workspaceId: string | undefined,
  kind?: string,
): boolean {
  if (!workspaceId) return false;
  if (kind === "channel") return true;
  return isBuiltInChannelId(workspaceId);
}

export function buildDeployManifest(
  seed: ChannelSeedSpec,
): ChannelDeployManifest {
  return {
    version: 1,
    workspaceId: seed.workspaceId,
    title: seed.title,
    members: seed.manifest.members,
    toolSurface: seed.manifest.toolSurface,
    injectProfile: seed.manifest.injectProfile,
    bridges: seed.manifest.bridges,
    hang: seed.manifest.hang,
    ...(seed.manifest.seed ? { seed: true } : {}),
  };
}
