/**
 * Read Face `workspace-inject` convention allowlists (Settings SoT).
 * Defaults = all vendors; explicit empty array = none.
 * Legacy `homeConvention` / `workspaceConvention` booleans still map.
 * Extra standing roots: tagged `extraStandingRoots` + legacy
 * `extraWorkspaceRoots` strings.
 */

import {
  coalesceExtraStandingRoots,
  resolveHomeVendors,
  resolveWorkspaceVendors,
  workspacePathsOf,
  type ExtraStandingRoot,
  type HomeVendorId,
  type WorkspaceVendorId,
} from "@xrkseek/workspace";

export interface WorkspaceInjectConventionSettings {
  readonly homeVendors: readonly HomeVendorId[];
  readonly workspaceVendors: readonly WorkspaceVendorId[];
  /** Tagged extra standing roots (home + workspace). */
  readonly extraStandingRoots: readonly ExtraStandingRoot[];
  /**
   * Workspace-scoped paths only — convenience for call sites that have not
   * switched to {@link extraStandingRoots} yet.
   */
  readonly extraWorkspaceRoots: readonly string[];
  readonly maxChars?: number;
}

type SettingsView = {
  view(ns: string): {
    readonly value: unknown;
    readonly user?: unknown;
  };
};

/**
 * Rewrite legacy coarse booleans into vendor arrays on the user layer.
 * Also lifts `extraWorkspaceRoots: string[]` into tagged
 * `extraStandingRoots` when the latter is absent.
 * Safe to run on every hydrate; returns whether the slot was mutated.
 *
 * Must run before Face base defaults for `homeVendors` / `workspaceVendors`
 * land in the merged view — otherwise `homeConvention: false` is masked by
 * the base full allowlist.
 */
export function migrateWorkspaceInjectLegacyVendors(
  user: Record<string, unknown>,
): boolean {
  let migrated = false;
  if (!Array.isArray(user.homeVendors) && user.homeConvention === false) {
    user.homeVendors = [];
    migrated = true;
  }
  if (
    !Array.isArray(user.workspaceVendors) &&
    user.workspaceConvention === false
  ) {
    user.workspaceVendors = [];
    migrated = true;
  }
  if (Object.hasOwn(user, "homeConvention")) {
    delete user.homeConvention;
    migrated = true;
  }
  if (Object.hasOwn(user, "workspaceConvention")) {
    delete user.workspaceConvention;
    migrated = true;
  }
  if (
    !Array.isArray(user.extraStandingRoots)
    && Array.isArray(user.extraWorkspaceRoots)
  ) {
    const coalesced = coalesceExtraStandingRoots({
      extraWorkspaceRoots: user.extraWorkspaceRoots,
    });
    user.extraStandingRoots = coalesced.map((r) => ({
      scope: r.scope,
      path: r.path,
    }));
    delete user.extraWorkspaceRoots;
    migrated = true;
  }
  return migrated;
}

/**
 * Parse `workspace-inject` namespace for Host-aligned inject / skill.list gates.
 *
 * Resolves allowlists from the **user** layer (presence), not the merged
 * value — Face `base` carries full-list defaults for Settings paint.
 * Extra roots use the user layer when present, else the merged value.
 */
export function readWorkspaceInjectConvention(
  settingsNamespaces: SettingsView,
): WorkspaceInjectConventionSettings {
  const view = settingsNamespaces.view("workspace-inject");
  const raw =
    view.value && typeof view.value === "object" && !Array.isArray(view.value)
      ? (view.value as Record<string, unknown>)
      : {};
  const user =
    view.user && typeof view.user === "object" && !Array.isArray(view.user)
      ? (view.user as Record<string, unknown>)
      : {};
  const injectMaxCharsRaw = raw.injectMaxChars;
  const maxChars =
    typeof injectMaxCharsRaw === "number" &&
    Number.isFinite(injectMaxCharsRaw) &&
    injectMaxCharsRaw >= 4_000
      ? Math.min(128_000, Math.floor(injectMaxCharsRaw))
      : undefined;
  const standingRaw = Object.hasOwn(user, "extraStandingRoots")
    ? user.extraStandingRoots
    : raw.extraStandingRoots;
  const legacyRaw = Object.hasOwn(user, "extraWorkspaceRoots")
    ? user.extraWorkspaceRoots
    : raw.extraWorkspaceRoots;
  const extraStandingRoots = coalesceExtraStandingRoots({
    extraStandingRoots: standingRaw,
    extraWorkspaceRoots: legacyRaw,
  });
  return {
    homeVendors: resolveHomeVendors({
      homeVendors: Object.hasOwn(user, "homeVendors")
        ? user.homeVendors
        : undefined,
      homeConvention: user.homeConvention,
    }),
    workspaceVendors: resolveWorkspaceVendors({
      workspaceVendors: Object.hasOwn(user, "workspaceVendors")
        ? user.workspaceVendors
        : undefined,
      workspaceConvention: user.workspaceConvention,
    }),
    extraStandingRoots,
    extraWorkspaceRoots: workspacePathsOf(extraStandingRoots),
    ...(maxChars !== undefined ? { maxChars } : {}),
  };
}
