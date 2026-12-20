/**
 * Single ordered candidate list for standing skill-catalog **and** the `skill`
 * tool (and Face `skill.list` / `/skills`). Callers pass the list to
 * {@link resolveSkillDirs} (`skillDirs:`) so missing roots are skipped and
 * clash order stays identical.
 *
 * Candidate roots (existence skipped later). Catalog **display / truncate**
 * order is {@link orderSkillsForCatalogBudget}: 公文包 → workspace → seeds/globals.
 * Name-clash: `preferredSkillDirs` / `extraSkillDirs` beat workspace.
 *
 * Two **independent** home axes (outsource sandboxes skip product, keep industry):
 * 1. Product-home `{XRK_HOME}/skills` — relocatable; gate
 *    {@link StandingCatalogSkillDirOptions.includeUserHome}
 * 2. Industry OS homes — Settings `homeVendors` allowlist (never remapped by
 *    `XRK_HOME`)
 * 3. Workspace vendor trees (`workspaceVendors`) + `{productDir}/skills`
 * 4. `extraSkillDirs` (公文包)
 *
 * Progressive disclosure = catalog names → `skill_search` blurbs → `skill` body.
 */
import path from "node:path";
import { homedir } from "node:os";
import {
  DEFAULT_HOME_VENDORS,
  DEFAULT_WORKSPACE_VENDORS,
  homeSkillRelsForVendors,
  workspaceSkillRelsForVendors,
  type HomeVendorId,
  type WorkspaceVendorId,
} from "./convention-vendors.js";
import {
  coalesceExtraStandingRoots,
  homePathsOf,
  workspacePathsOf,
  type ExtraStandingRoot,
} from "./extra-standing-roots.js";
import { WORKSPACE_PRODUCT_SKILL_REL_DIRS } from "./inject-sources.js";
import { resolveUserProductHome } from "./user-product-home.js";
import type { SkillDirSourceOptions } from "./skill-dirs.js";

export interface StandingCatalogSkillDirOptions {
  readonly workspaceRoot: string;
  readonly productDir?: string;
  readonly audience?: "user" | "subagent" | "minimal";
  readonly extraSkillDirs?: readonly string[];
  /**
   * Product-home `{XRK_HOME}/skills` (relocatable). Default true.
   * Sandbox / seat / hermetic set false — does **not** affect industry homes.
   */
  readonly includeUserHome?: boolean;
  /**
   * Industry home vendor allowlist. Explicit list (incl. empty = none).
   * When omitted, legacy {@link includeUserHomeSkills} applies (default all).
   */
  readonly homeVendors?: readonly HomeVendorId[];
  /**
   * @deprecated Prefer {@link homeVendors}. `false` → no industry home skills.
   */
  readonly includeUserHomeSkills?: boolean;
  /**
   * Workspace convention vendor allowlist. Explicit list (incl. empty = none).
   * When omitted, legacy {@link includeWorkspaceConvention} applies.
   */
  readonly workspaceVendors?: readonly WorkspaceVendorId[];
  /**
   * @deprecated Prefer {@link workspaceVendors}. `false` → no convention skills.
   */
  readonly includeWorkspaceConvention?: boolean;
  /** Extra standing roots → `{base}/{rel}/skills` (home or workspace). */
  readonly extraStandingRoots?: readonly ExtraStandingRoot[];
  /**
   * @deprecated Prefer {@link extraStandingRoots} with `scope: 'workspace'`.
   */
  readonly extraWorkspaceRoots?: readonly string[];
  readonly homeDir?: string;
}

function resolveHomeVendorsOption(
  options: StandingCatalogSkillDirOptions,
): readonly HomeVendorId[] {
  if (options.homeVendors !== undefined) return options.homeVendors;
  if (options.includeUserHomeSkills === false) return [];
  return DEFAULT_HOME_VENDORS;
}

function resolveWorkspaceVendorsOption(
  options: StandingCatalogSkillDirOptions,
): readonly WorkspaceVendorId[] {
  if (options.workspaceVendors !== undefined) return options.workspaceVendors;
  if (options.includeWorkspaceConvention === false) return [];
  return DEFAULT_WORKSPACE_VENDORS;
}

/**
 * Ordered absolute skill-root **candidates** (may not exist on disk yet).
 */
export function standingCatalogSkillDirCandidates(
  options: StandingCatalogSkillDirOptions,
): readonly string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (abs: string) => {
    const key = path.resolve(abs);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(key);
  };

  // Product `{XRK_HOME}/skills` — only this tree moves with XRK_HOME.
  if (options.includeUserHome !== false) {
    push(path.join(resolveUserProductHome(options.homeDir), "skills"));
  }
  const extraRoots = coalesceExtraStandingRoots({
    ...(options.extraStandingRoots !== undefined
      ? { extraStandingRoots: options.extraStandingRoots }
      : {}),
    ...(options.extraWorkspaceRoots !== undefined
      ? { extraWorkspaceRoots: options.extraWorkspaceRoots }
      : {}),
  });
  // Industry Agent homes — always under OS home (or test homeDir), never XRK_HOME.
  const home = path.resolve(options.homeDir ?? homedir());
  const homeVendors = resolveHomeVendorsOption(options);
  if (homeVendors.length > 0) {
    for (const rel of homeSkillRelsForVendors(homeVendors)) {
      push(path.join(home, rel));
    }
  }
  for (const rel of homePathsOf(extraRoots)) {
    push(path.join(home, ...rel.split("/"), "skills"));
  }

  {
    const root = path.resolve(options.workspaceRoot);
    for (const rel of WORKSPACE_PRODUCT_SKILL_REL_DIRS) {
      push(path.join(root, rel));
    }
    for (const rel of workspaceSkillRelsForVendors(
      resolveWorkspaceVendorsOption(options),
    )) {
      push(path.join(root, rel));
    }
    if (options.productDir) {
      push(path.join(path.resolve(options.productDir), "skills"));
    }
    for (const rel of workspacePathsOf(extraRoots)) {
      push(path.join(root, ...rel.split("/"), "skills"));
    }
  }

  if (options.extraSkillDirs?.length) {
    for (const dir of options.extraSkillDirs) {
      push(path.resolve(dir));
    }
  }

  return out;
}

/**
 * Options for {@link createSkillTools} / {@link listSkills} — same roots as
 * the standing catalog. `workspaceRoot` is kept for name-clash layering even
 * when discovery uses the explicit `skillDirs` list.
 */
export function standingSkillToolSourceOptions(
  options: StandingCatalogSkillDirOptions,
): SkillDirSourceOptions {
  return {
    skillDirs: standingCatalogSkillDirCandidates(options),
    workspaceRoot: options.workspaceRoot,
  };
}
