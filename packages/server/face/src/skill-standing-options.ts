/**
 * Standing skill catalog / tool roots keyed by session inject profile.
 * Outsource desks must not see company `{XRK_HOME}/skills`.
 */

import path from "node:path";
import {
  DEFAULT_HOME_VENDORS,
  DEFAULT_WORKSPACE_VENDORS,
  injectProfilePolicy,
  standingSkillToolSourceOptions,
  type ExtraStandingRoot,
  type HomeVendorId,
  type InjectProfileId,
  type StandingCatalogSkillDirOptions,
  type WorkspaceVendorId,
} from "@xrkseek/workspace";

export type StandingCatalogListOptions = StandingCatalogSkillDirOptions & {
  readonly skillCatalogEnabled: boolean;
};

/**
 * Options for {@link listStandingCatalogSkills} / skill.read loadSkill —
 * same includeUserHome gate as Host createWorkspaceInjector + harness preset.
 */
export function standingCatalogOptionsForInjectProfile(
  workspaceRoot: string,
  injectProfile: InjectProfileId,
  options?: {
    readonly homeDir?: string;
    readonly audience?: "user" | "subagent" | "minimal";
    readonly productDir?: string;
    /** Settings `homeVendors` (AND’d with profile.homeConvention). */
    readonly homeVendors?: readonly HomeVendorId[];
    /** Settings `workspaceVendors` (AND’d with profile.workspaceConvention). */
    readonly workspaceVendors?: readonly WorkspaceVendorId[];
    /** Settings `extraStandingRoots` (home + workspace overlays). */
    readonly extraStandingRoots?: readonly ExtraStandingRoot[];
    /**
     * @deprecated Prefer {@link extraStandingRoots} with `scope: 'workspace'`.
     */
    readonly extraWorkspaceRoots?: readonly string[];
    /** @deprecated Prefer {@link homeVendors}. */
    readonly includeUserHomeSkills?: boolean;
    /** @deprecated Prefer {@link workspaceVendors}. */
    readonly includeWorkspaceConvention?: boolean;
  },
): StandingCatalogListOptions {
  const root = path.resolve(workspaceRoot);
  const productDir = options?.productDir ?? path.join(root, ".xrk");
  const policy = injectProfilePolicy(injectProfile);
  const homeVendors: readonly HomeVendorId[] = !policy.homeConvention
    ? []
    : options?.homeVendors !== undefined
      ? options.homeVendors
      : options?.includeUserHomeSkills === false
        ? []
        : DEFAULT_HOME_VENDORS;
  const workspaceVendors: readonly WorkspaceVendorId[] =
    !policy.workspaceConvention
      ? []
      : options?.workspaceVendors !== undefined
        ? options.workspaceVendors
        : options?.includeWorkspaceConvention === false
          ? []
          : DEFAULT_WORKSPACE_VENDORS;
  return {
    workspaceRoot: root,
    productDir,
    audience: options?.audience ?? "user",
    includeUserHome: policy.homeProductStanding,
    includeUserHomeSkills: policy.homeConvention,
    homeVendors,
    workspaceVendors,
    skillCatalogEnabled: policy.skillCatalog,
    ...(options?.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    ...(options?.extraStandingRoots?.length
      ? { extraStandingRoots: options.extraStandingRoots }
      : {}),
    ...(options?.extraWorkspaceRoots?.length
      ? { extraWorkspaceRoots: options.extraWorkspaceRoots }
      : {}),
  };
}

/** Options for loadSkill / createSkillTools-shaped Face reads. */
export function standingSkillSourceForInjectProfile(
  workspaceRoot: string,
  injectProfile: InjectProfileId,
  options?: {
    readonly homeDir?: string;
    readonly audience?: "user" | "subagent" | "minimal";
    readonly productDir?: string;
    readonly homeVendors?: readonly HomeVendorId[];
    readonly workspaceVendors?: readonly WorkspaceVendorId[];
    readonly extraStandingRoots?: readonly ExtraStandingRoot[];
    readonly extraWorkspaceRoots?: readonly string[];
    readonly includeUserHomeSkills?: boolean;
    readonly includeWorkspaceConvention?: boolean;
  },
): ReturnType<typeof standingSkillToolSourceOptions> {
  const catalog = standingCatalogOptionsForInjectProfile(
    workspaceRoot,
    injectProfile,
    options,
  );
  const { skillCatalogEnabled: _enabled, ...dirOptions } = catalog;
  return standingSkillToolSourceOptions(dirOptions);
}
