/**
 * Settings allowlists for industry / workspace convention vendors.
 * Product `{XRK_HOME}` and workspace `.xrk/` are **not** in these lists.
 */

import type { ConventionInjectProfile } from "./inject-sources.js";
import {
  HOME_CONVENTION_INJECT,
  WORKSPACE_CONVENTION_INJECT,
} from "./inject-sources.js";

/** Industry OS-home vendor ids (Settings `homeVendors`). */
export const HOME_VENDOR_IDS = ["agents", "claude", "codex"] as const;
export type HomeVendorId = (typeof HOME_VENDOR_IDS)[number];

/** Workspace vendor ids (Settings `workspaceVendors`). */
export const WORKSPACE_VENDOR_IDS = [
  "agents",
  "claude",
  "codex",
  "cursor",
  "github",
] as const;
export type WorkspaceVendorId = (typeof WORKSPACE_VENDOR_IDS)[number];

const HOME_VENDOR_SET = new Set<string>(HOME_VENDOR_IDS);
const WORKSPACE_VENDOR_SET = new Set<string>(WORKSPACE_VENDOR_IDS);

export const DEFAULT_HOME_VENDORS: readonly HomeVendorId[] = [...HOME_VENDOR_IDS];
export const DEFAULT_WORKSPACE_VENDORS: readonly WorkspaceVendorId[] = [
  ...WORKSPACE_VENDOR_IDS,
];

/** Skill relative dirs under a base for each home vendor. */
export const HOME_VENDOR_SKILL_REL: Record<HomeVendorId, string> = {
  agents: ".agents/skills",
  claude: ".claude/skills",
  codex: ".codex/skills",
};

/** Skill relative dirs under workspace for each workspace vendor (no github). */
export const WORKSPACE_VENDOR_SKILL_REL: Partial<
  Record<WorkspaceVendorId, string>
> = {
  agents: ".agents/skills",
  claude: ".claude/skills",
  codex: ".codex/skills",
  cursor: ".cursor/skills",
};

function isHomeVendorId(value: string): value is HomeVendorId {
  return HOME_VENDOR_SET.has(value);
}

function isWorkspaceVendorId(value: string): value is WorkspaceVendorId {
  return WORKSPACE_VENDOR_SET.has(value);
}

/** Stable allowlist order (Settings / UI / yaml). */
export function canonicalizeHomeVendors(
  vendors: readonly HomeVendorId[],
): readonly HomeVendorId[] {
  const set = new Set(vendors);
  return HOME_VENDOR_IDS.filter((id) => set.has(id));
}

/** Stable allowlist order (Settings / UI / yaml). */
export function canonicalizeWorkspaceVendors(
  vendors: readonly WorkspaceVendorId[],
): readonly WorkspaceVendorId[] {
  const set = new Set(vendors);
  return WORKSPACE_VENDOR_IDS.filter((id) => set.has(id));
}

/**
 * Parse Settings `homeVendors`. Explicit array (incl. empty) wins.
 * Missing array + legacy `homeConvention: false` → none.
 * Missing both → default full list.
 *
 * Callers reading a **merged** Face view (base←user) must pass the **user**
 * layer’s `homeVendors` / `homeConvention` only — otherwise base defaults
 * look like an explicit allowlist and suppress legacy `false`.
 */
export function resolveHomeVendors(options: {
  readonly homeVendors?: unknown;
  readonly homeConvention?: unknown;
}): readonly HomeVendorId[] {
  if (Array.isArray(options.homeVendors)) {
    return canonicalizeHomeVendors(
      options.homeVendors
        .filter((x): x is string => typeof x === "string")
        .map((x) => x.trim())
        .filter(isHomeVendorId),
    );
  }
  if (options.homeConvention === false) return [];
  return DEFAULT_HOME_VENDORS;
}

/**
 * Parse Settings `workspaceVendors` (same omit / legacy / explicit rules).
 */
export function resolveWorkspaceVendors(options: {
  readonly workspaceVendors?: unknown;
  readonly workspaceConvention?: unknown;
}): readonly WorkspaceVendorId[] {
  if (Array.isArray(options.workspaceVendors)) {
    return canonicalizeWorkspaceVendors(
      options.workspaceVendors
        .filter((x): x is string => typeof x === "string")
        .map((x) => x.trim())
        .filter(isWorkspaceVendorId),
    );
  }
  if (options.workspaceConvention === false) return [];
  return DEFAULT_WORKSPACE_VENDORS;
}

/** Mask {@link HOME_CONVENTION_INJECT} by Settings home vendor allowlist. */
export function homeConventionProfileFromVendors(
  vendors: readonly HomeVendorId[],
): ConventionInjectProfile {
  const set = new Set(vendors);
  return {
    ...HOME_CONVENTION_INJECT,
    agents: set.has("agents"),
    claude: set.has("claude"),
    codexAgents: set.has("codex"),
    codexRootMd: false,
    cursorRules: false,
    github: false,
  };
}

/**
 * Mask {@link WORKSPACE_CONVENTION_INJECT} by Settings workspace vendors.
 * `cursorRules` also AND’d with InjectProfile.cursorRules at call site.
 */
export function workspaceConventionProfileFromVendors(
  vendors: readonly WorkspaceVendorId[],
  options?: { readonly cursorRules?: boolean },
): ConventionInjectProfile {
  const set = new Set(vendors);
  return {
    ...WORKSPACE_CONVENTION_INJECT,
    agents: set.has("agents"),
    claude: set.has("claude"),
    codexAgents: set.has("codex"),
    codexRootMd: set.has("codex"),
    cursorRules: set.has("cursor") && options?.cursorRules !== false,
    github: set.has("github"),
  };
}

export function homeSkillRelsForVendors(
  vendors: readonly HomeVendorId[],
): readonly string[] {
  return vendors.map((id) => HOME_VENDOR_SKILL_REL[id]);
}

export function workspaceSkillRelsForVendors(
  vendors: readonly WorkspaceVendorId[],
): readonly string[] {
  const out: string[] = [];
  for (const id of vendors) {
    const rel = WORKSPACE_VENDOR_SKILL_REL[id];
    if (rel) out.push(rel);
  }
  return out;
}

/** True when at least one industry home vendor is allowed. */
export function hasHomeVendors(vendors: readonly HomeVendorId[]): boolean {
  return vendors.length > 0;
}

/** True when at least one workspace convention vendor is allowed. */
export function hasWorkspaceVendors(
  vendors: readonly WorkspaceVendorId[],
): boolean {
  return vendors.length > 0;
}
