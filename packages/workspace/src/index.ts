import path from "node:path";
import { newUserMessageId } from "@xrkseek/protocol";
import {
  collectEcosystemInstructions,
  sectionsToInstructionBlocks,
  sectionsToInstructionChanges,
} from "./ecosystem-instructions.js";
import { formatSkillCatalog, listSkills, resolveSkillDirs, clearSkillListCache } from "./skills.js";
import {
  buildInstructionsPayload,
  buildSkillCatalogPayload,
  foldLatestWorkspaceInjectDigests,
  planWorkspaceInjectAppends,
  type WorkspaceBudgetEvent,
  type WorkspaceDurableInject,
  type WorkspaceInjectAppend,
} from "./durable-inject.js";
import { createInjectBudget } from "./inject-budget.js";
import {
  formatWorkspaceRootAnchor,
  resolveRuntimeSurface,
  type RuntimeSurface,
  type SessionPolicyAnchor,
} from "./workspace-anchor.js";
import { computeInjectFingerprint } from "./inject-fingerprint.js";
import { resolveUserProductHome } from "./user-product-home.js";
import { standingCatalogSkillDirCandidates } from "./standing-skill-dirs.js";
import {
  DEFAULT_HOME_VENDORS,
  DEFAULT_WORKSPACE_VENDORS,
  type HomeVendorId,
  type WorkspaceVendorId,
} from "./convention-vendors.js";
import {
  injectProfilePolicy,
  resolveInjectProfile,
  type InjectProfileId,
} from "./inject-profile.js";
import type { ExtraStandingRoot } from "./extra-standing-roots.js";

export type { WorkspaceBudgetEvent } from "./durable-inject.js";
export {
  INJECT_PROFILE_IDS,
  injectProfilePolicy,
  isSandboxInjectProfile,
  parseInjectProfileId,
  resolveInjectProfile,
  type InjectProfileId,
  type InjectProfilePolicy,
} from "./inject-profile.js";

export {
  collectEcosystemInstructions,
  sectionsToInstructionBlocks,
  sectionsToInstructionChanges,
  type CollectEcosystemInstructionsOptions,
  type InstructionSection,
} from "./ecosystem-instructions.js";

export {
  createInjectBudget,
  MAX_INSTRUCTION_FILE_BYTES,
  type InjectBudget,
} from "./inject-budget.js";

export type { RuntimeSurface, SessionPolicyAnchor } from "./workspace-anchor.js";
export {
  formatProductHomeAnchor,
  formatRuntimeSurfaceAnchor,
  formatSessionPolicyAnchor,
  isDesktopShellSurface,
  isFastQuitSurface,
  isListenFirstSurface,
  normalizeRuntimeSurface,
  RUNTIME_SURFACE_ENV,
} from "./workspace-anchor.js";
export { formatWorkspaceRootAnchor, resolveRuntimeSurface };

export type WorkspaceInjectResult = WorkspaceDurableInject;

export interface WorkspaceInjector {
  inject(options?: { maxChars?: number }): Promise<WorkspaceInjectResult>;
  /** Drop memoized inject (tests / hot reload). */
  clearCache(): void;
  /**
   * True when inject roots match the last successful `inject()` fingerprint
   * (Codex session cache / DSH digest fast path).
   */
  isDiskUnchanged(): Promise<boolean>;
}

export interface WorkspaceInjectorOptions {
  readonly root: string;
  /**
   * Standing / recipes overlay root for this injector.
   * Default `{root}/.xrk`. Harness preset often passes harness home (`XRK_HOME`)
   * so global standing wins; workspace `.xrk` still arrives via vendor roots.
   * **Not** FaceRuntime.`productDir` (that field is a harness-home *test*
   * override for settings/credentials — see rule `xrk-runtime-surface`).
   */
  readonly productDir?: string;
  /**
   * Product home `{XRK_HOME}` standing + skills (relocatable). Default true.
   * Independent of industry `~/.agents` — see {@link includeUserHomeSkills}.
   */
  readonly includeUserHome?: boolean;
  /**
   * Industry home vendor allowlist (instructions + skills). Explicit empty = none.
   * When omitted, legacy {@link includeUserHomeSkills} (default all).
   */
  readonly homeVendors?: readonly HomeVendorId[];
  /**
   * @deprecated Prefer {@link homeVendors}. `false` → no industry home.
   */
  readonly includeUserHomeSkills?: boolean;
  /**
   * Workspace convention vendor allowlist. Explicit empty = none.
   * Does not gate `{workspace}/.xrk/` or root `AGENTS.md`.
   */
  readonly workspaceVendors?: readonly WorkspaceVendorId[];
  /**
   * @deprecated Prefer {@link workspaceVendors}. `false` → no workspace vendors.
   */
  readonly includeWorkspaceConvention?: boolean;
  /**
   * Extra standing roots (Settings `extraStandingRoots`) — home or workspace.
   * Same file shape as `.xrk`.
   */
  readonly extraStandingRoots?: readonly ExtraStandingRoot[];
  /**
   * @deprecated Prefer {@link extraStandingRoots} with `scope: 'workspace'`.
   */
  readonly extraWorkspaceRoots?: readonly string[];
  /**
   * Legacy audience (maps to InjectProfile seat when subagent/minimal).
   * Prefer {@link injectProfile}.
   */
  readonly audience?: "user" | "subagent" | "minimal";
  /** 0.9 寸土寸金 — how much handbook enters durable inject. */
  readonly injectProfile?: InjectProfileId;
  /**
   * Extra skills roots merged into the standing catalog (e.g. advanced 干员
   * pack on children — never on the parent session).
   */
  readonly extraSkillDirs?: readonly string[];
  /** Test override for user-home root. */
  readonly homeDir?: string;
  /**
   * Override {@link InjectProfilePolicy.skillCatalog}.
   * PI / badges with `skillTools: false` must set `false` — names-only catalog
   * howto points at `skill_search` / `skill`, which are not on that wire.
   */
  readonly skillCatalog?: boolean;
}

/**
 * Multi-vendor instruction paths + skill catalog (see `ecosystem-instructions.ts`
 * and `docs/workspace-inject.md`). Durable: agent-instructions + skill-catalog
 * as separate `user/message` payloads; `blocks` kept for previewInject only.
 */
export function createWorkspaceInjector(
  options: WorkspaceInjectorOptions,
): WorkspaceInjector {
  const productDir = path.resolve(
    options.productDir ?? path.join(options.root, ".xrk"),
  );
  const root = path.resolve(options.root);
  let cachedInject: WorkspaceInjectResult | undefined;
  let cachedMaxChars: number | undefined;
  let cachedFingerprint: string | undefined;

  const resolveVendors = (profileHomeConvention: boolean, profileWorkspaceConvention: boolean) => {
    const homeVendors: readonly HomeVendorId[] = !profileHomeConvention
      ? []
      : options.homeVendors !== undefined
        ? options.homeVendors
        : options.includeUserHomeSkills === false
          ? []
          : DEFAULT_HOME_VENDORS;
    const workspaceVendors: readonly WorkspaceVendorId[] =
      !profileWorkspaceConvention
        ? []
        : options.workspaceVendors !== undefined
          ? options.workspaceVendors
          : options.includeWorkspaceConvention === false
            ? []
            : DEFAULT_WORKSPACE_VENDORS;
    return { homeVendors, workspaceVendors };
  };

  const fingerprintOptions = () => {
    const profile = injectProfilePolicy(
      resolveInjectProfile({
        ...(options.injectProfile !== undefined
          ? { injectProfile: options.injectProfile }
          : {}),
        ...(options.audience !== undefined
          ? { audience: options.audience }
          : {}),
      }),
    );
    const { homeVendors, workspaceVendors } = resolveVendors(
      profile.homeConvention,
      profile.workspaceConvention,
    );
    return {
      root,
      productDir,
      ...(options.audience !== undefined
        ? { audience: options.audience }
        : {}),
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
      includeUserHome:
        profile.homeProductStanding && options.includeUserHome !== false,
      homeVendors,
      workspaceVendors,
      ...(options.extraSkillDirs?.length
        ? { extraSkillDirs: options.extraSkillDirs }
        : {}),
      ...(options.extraStandingRoots?.length
        ? { extraStandingRoots: options.extraStandingRoots }
        : {}),
      ...(options.extraWorkspaceRoots?.length
        ? { extraWorkspaceRoots: options.extraWorkspaceRoots }
        : {}),
      ...(options.skillCatalog !== undefined
        ? { skillCatalog: options.skillCatalog }
        : {}),
    };
  };

  return {
    clearCache() {
      cachedInject = undefined;
      cachedMaxChars = undefined;
      cachedFingerprint = undefined;
      clearSkillListCache();
    },

    async isDiskUnchanged(): Promise<boolean> {
      if (cachedFingerprint === undefined) return false;
      const fp = await computeInjectFingerprint(fingerprintOptions());
      return fp === cachedFingerprint;
    },

    async inject({ maxChars = 32_000 } = {}) {
      const fingerprint = await computeInjectFingerprint(fingerprintOptions());
      if (
        cachedInject !== undefined
        && cachedMaxChars === maxChars
        && cachedFingerprint === fingerprint
      ) {
        return cachedInject;
      }

      const budget = createInjectBudget(maxChars);

      const profile = injectProfilePolicy(
        resolveInjectProfile({
          ...(options.injectProfile !== undefined
            ? { injectProfile: options.injectProfile }
            : {}),
          ...(options.audience !== undefined
            ? { audience: options.audience }
            : {}),
        }),
      );
      const { homeVendors, workspaceVendors } = resolveVendors(
        profile.homeConvention,
        profile.workspaceConvention,
      );
      const sections = await collectEcosystemInstructions({
        root,
        productDir,
        budget,
        ...(options.audience !== undefined
          ? { audience: options.audience }
          : {}),
        ...(options.injectProfile !== undefined
          ? { injectProfile: options.injectProfile }
          : {}),
        includeUserHome:
          profile.homeProductStanding && options.includeUserHome !== false,
        homeVendors,
        workspaceVendors,
        ...(options.extraStandingRoots?.length
          ? { extraStandingRoots: options.extraStandingRoots }
          : {}),
        ...(options.extraWorkspaceRoots?.length
          ? { extraWorkspaceRoots: options.extraWorkspaceRoots }
          : {}),
        ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
      });
      const instructionBlocks = sectionsToInstructionBlocks(sections);
      const changes = sectionsToInstructionChanges(sections);

      // Catalog + skill-tool roots: {@link standingCatalogSkillDirCandidates}.
      // Badge owns tools: when skill tools are off, skip catalog (no howto→missing tools).
      const skillCatalogOn =
        options.skillCatalog !== undefined
          ? options.skillCatalog
          : profile.skillCatalog;
      let skillCatalog: ReturnType<typeof buildSkillCatalogPayload> | undefined;
      let skillBlock = "";
      if (skillCatalogOn) {
        // Product home vs industry home follow inject-profile policy independently
        // (sandbox: no `{XRK_HOME}/skills`, still `~/.agents/skills`).
        const skillDirs = await resolveSkillDirs({
          skillDirs: standingCatalogSkillDirCandidates({
            workspaceRoot: root,
            productDir,
            ...(options.audience !== undefined
              ? { audience: options.audience }
              : {}),
            ...(options.extraSkillDirs?.length
              ? { extraSkillDirs: options.extraSkillDirs }
              : {}),
            ...(options.extraStandingRoots?.length
              ? { extraStandingRoots: options.extraStandingRoots }
              : {}),
            ...(options.extraWorkspaceRoots?.length
              ? { extraWorkspaceRoots: options.extraWorkspaceRoots }
              : {}),
            includeUserHome:
              profile.homeProductStanding
              && options.includeUserHome !== false,
            homeVendors,
            workspaceVendors,
            ...(options.homeDir !== undefined
              ? { homeDir: options.homeDir }
              : {}),
          }),
        });
        const preferred =
          options.extraSkillDirs?.length ? options.extraSkillDirs : undefined;
        const skills =
          skillDirs.length === 0
            ? []
            : await listSkills({
                skillDirs,
                workspaceRoot: root,
                ...(preferred ? { preferredSkillDirs: preferred } : {}),
              });
        skillCatalog = buildSkillCatalogPayload(skills, budget, {
          workspaceRoot: root,
          ...(preferred ? { preferredSkillDirs: preferred } : {}),
        });
        skillBlock = formatSkillCatalog(skills) ?? "";
      }

      const previewBlocks = [
        ...instructionBlocks,
        ...(skillBlock ? [skillBlock] : []),
      ];

      const instructions = buildInstructionsPayload(
        instructionBlocks,
        changes,
        budget.events,
      );

      cachedMaxChars = maxChars;
      cachedFingerprint = fingerprint;
      cachedInject = {
        instructionBlocks,
        blocks: previewBlocks,
        events: budget.events,
        ...(skillCatalog ? { skillCatalog } : {}),
        ...(instructions ? { instructions } : {}),
      };
      return cachedInject;
    },
  };
}

/** Test helper: assert root AGENTS.md path is not used as productDir default. */
export function isProductInjectPath(
  root: string,
  candidate: string,
): boolean {
  const agents = path.resolve(root, "AGENTS.md");
  return path.resolve(candidate) !== agents;
}

export {
  applyRecipe,
  loadOfficeRecipes,
  mergeRecipesById,
  loadRecipeFile,
  parseRecipeYaml,
  type Recipe,
  type RecipeParam,
} from "./recipes.js";

export {
  createSlashResolver,
  mapSlashRestToValues,
  parseSlashCommand,
  tryApplySlashRecipe,
  tryApplySlashSkill,
  type SlashCommand,
  type SlashRecipeResult,
} from "./slash.js";

export {
  HOME_CONVENTION_INJECT,
  HOME_CONVENTION_SKILL_REL_DIRS,
  HOME_INSTRUCTION_FINGERPRINT_MARKERS,
  HOME_OS_INSTRUCTION_FINGERPRINT_MARKERS,
  HOME_PRODUCT_INSTRUCTION_FINGERPRINT_MARKERS,
  SKILL_VENDOR_PRIORITY,
  USER_HOME_SKILL_REL_DIRS,
  WORKSPACE_CONVENTION_FINGERPRINT_MARKERS,
  WORKSPACE_CONVENTION_INJECT,
  WORKSPACE_CONVENTION_SKILL_REL_DIRS,
  WORKSPACE_INSTRUCTION_FINGERPRINT_MARKERS,
  WORKSPACE_PRODUCT_SKILL_REL_DIRS,
  WORKSPACE_SKILL_REL_DIRS,
  type ConventionInjectProfile,
} from "./inject-sources.js";

export {
  computeInjectFingerprint,
  type InjectFingerprintOptions,
} from "./inject-fingerprint.js";

export {
  DEFAULT_HOME_VENDORS,
  DEFAULT_WORKSPACE_VENDORS,
  HOME_VENDOR_IDS,
  HOME_VENDOR_SKILL_REL,
  WORKSPACE_VENDOR_IDS,
  WORKSPACE_VENDOR_SKILL_REL,
  canonicalizeHomeVendors,
  canonicalizeWorkspaceVendors,
  hasHomeVendors,
  hasWorkspaceVendors,
  homeConventionProfileFromVendors,
  homeSkillRelsForVendors,
  resolveHomeVendors,
  resolveWorkspaceVendors,
  workspaceConventionProfileFromVendors,
  workspaceSkillRelsForVendors,
  type HomeVendorId,
  type WorkspaceVendorId,
} from "./convention-vendors.js";

export {
  coalesceExtraStandingRoots,
  extraStandingRootKey,
  fingerprintMarkersForExtraRoot,
  homePathsOf,
  normalizeExtraStandingRelativePath,
  normalizeExtraStandingRoot,
  normalizeExtraWorkspaceRoot,
  relativizeUnderHome,
  resolveExtraStandingRoots,
  resolveExtraWorkspaceRoots,
  workspacePathsOf,
  type ExtraStandingRoot,
  type ExtraStandingRootScope,
  type NormalizeExtraStandingRootOptions,
} from "./extra-standing-roots.js";

export {
  createInstructionAuthorityRegistry,
  DEFAULT_INSTRUCTION_AUTHORITY,
  type InstructionAuthorityEntry,
  type InstructionAuthorityRegistry,
  type InstructionLane,
} from "./instruction-authority.js";

export {
  resolveUnderUserProductHome,
  resolveUserProductHome,
  userProductHomeLogicalPrefix,
} from "./user-product-home.js";

export {
  standingCatalogSkillDirCandidates,
  standingSkillToolSourceOptions,
  type StandingCatalogSkillDirOptions,
} from "./standing-skill-dirs.js";

export {
  formatSkillCatalog,
  isSkillName,
  listSkills,
  listSkillsFromWorkspace,
  listStandingCatalogSkills,
  listSkillsInDir,
  loadSkill,
  parseSkillMarkdown,
  renderSkillContent,
  resolveSkillDirs,
  type SkillDefinition,
  type SkillSourceOptions,
  type SkillSummary,
} from "./skills.js";

export { createSkillTools, presentSkillCall } from "./skill-tools.js";
export {
  createSkillSearchTool,
  searchSkillsByQuery,
  skillSearchDescription,
  SKILL_SEARCH_DEFAULT_LIMIT,
  SKILL_SEARCH_NAME,
} from "./skill-search.js";

export {
  buildProposedSkillMarkdown,
  clearLearningLoopNudge,
  consumeLearningLoopNudge,
  createProposeSkillTool,
  LEARNING_LOOP_COMPLEX_TOOL_THRESHOLD,
  learningLoopNudgeText,
  noteLearningLoopTurn,
  defaultGlobalSkillsRoot,
  parseProposeSkillScope,
  presentProposeSkillCall,
  PROPOSE_SKILL_TOOL,
  resetLearningLoopNudgeStateForTests,
  writeProposedSkill,
  type ProposeSkillConfirmResult,
  type ProposeSkillDraft,
  type ProposeSkillScope,
  type WriteProposedSkillOptions,
} from "./skill-propose.js";

export {
  DEFAULT_SKILL_STALE_AFTER_DAYS,
  SKILL_ARCHIVE_REL,
  listArchivedSkillDirs,
  readSkillCuratorStamp,
  runSkillCurator,
  type SkillCuratorCandidate,
  type SkillCuratorOptions,
  type SkillCuratorResult,
} from "./skill-curator.js";

export {
  installSkill,
  installSkillFromGit,
  installSkillFromLocalDir,
  isGitSkillSpec,
  listInstalledSkills,
  removeInstalledSkill,
  resolveInstalledSkillsRoot,
  SkillInstallError,
  WORKSPACE_SKILLS_REL_DIR,
  type InstalledSkillInfo,
  type SkillInstallOptions,
  type SkillInstallResult,
  type SkillInstallSourceKind,
} from "./skill-install.js";

export {
  createWorkspaceToolOutputPersist,
  resolveProductHome,
  resolveSpillRoot,
  type WorkspaceToolOutputPersist,
  type WorkspaceToolOutputPersistOptions,
} from "./tool-output-persist.js";

export {
  buildInstructionsPayload,
  buildSkillCatalogPayload,
  budgetEventsToTruncations,
  digestWorkspaceText,
  foldLatestWorkspaceInjectDigests,
  formatAvailableSkillsXml,
  SKILL_CATALOG_HOWTO,
  orderSkillsForCatalogBudget,
  planWorkspaceInjectAppends,
  type DurableInstructionsPayload,
  type DurableSkillCatalogPayload,
  type InstructionChange,
  type LatestWorkspaceInjectDigests,
  type WorkspaceDurableInject,
  type WorkspaceInjectAppend,
} from "./durable-inject.js";

export {
  recordShadowSkillSelection,
  scoreSkillAgainstQuery,
  selectSkillsForBudget,
  type SkillSelectMode,
  type SkillSelectOptions,
  type SkillSelectionResult,
} from "./skill-select.js";

/**
 * Options for resolving product-workspace injects.
 * Default product dir: `{root}/.xrk` plus ecosystem convention paths.
 */
export interface ResolveWorkspaceInjectOptions {
  readonly root: string;
  readonly productDir?: string;
  readonly maxChars?: number;
  /** Sidebar workspace title — injected as display-only (not a path). */
  readonly displayTitle?: string;
  /**
   * Shell surface hosting this runtime (`desktop` / `web` / `tui` / `acp` / `cli`).
   * Defaults to `XRK_SURFACE`; omitted = no `## Runtime surface` paragraph.
   */
  readonly surface?: RuntimeSurface;
  /**
   * Session badge (agent preset) + permission line for the model.
   * When set, disk-unchanged early skip is disabled so policy changes re-inject.
   */
  readonly sessionPolicy?: SessionPolicyAnchor;
  /**
   * Legacy audience → maps to InjectProfile `seat` when subagent/minimal.
   * Prefer {@link injectProfile}.
   */
  readonly audience?: "user" | "subagent" | "minimal";
  /** 0.9 寸土寸金 handbook weight. */
  readonly injectProfile?: InjectProfileId;
  /** Child-only pack skill roots (see WorkspaceInjectorOptions.extraSkillDirs). */
  readonly extraSkillDirs?: readonly string[];
  /** Test override for OS home (product-home anchor + injector homeDir). */
  readonly homeDir?: string;
  /** Settings `homeVendors` allowlist (empty = none). */
  readonly homeVendors?: readonly HomeVendorId[];
  /** @deprecated Prefer {@link homeVendors}. */
  readonly includeUserHomeSkills?: boolean;
  /** Settings `workspaceVendors` allowlist (empty = none). */
  readonly workspaceVendors?: readonly WorkspaceVendorId[];
  /** @deprecated Prefer {@link workspaceVendors}. */
  readonly includeWorkspaceConvention?: boolean;
  /** Extra standing roots (Settings `extraStandingRoots`). */
  readonly extraStandingRoots?: readonly ExtraStandingRoot[];
  /**
   * @deprecated Prefer {@link extraStandingRoots} with `scope: 'workspace'`.
   */
  readonly extraWorkspaceRoots?: readonly string[];
}

export interface ResolvedWorkspaceInject {
  readonly injector: WorkspaceInjector;
  readonly blocks: readonly string[];
  readonly instructionBlocks: readonly string[];
  readonly events: readonly WorkspaceBudgetEvent[];
  readonly durable: WorkspaceDurableInject;
}

/**
 * Create injector, then resolve durable + preview blocks.
 * Presets call this once per createAgent(); durable injects append at turn start.
 */
export async function resolveWorkspaceInject(
  options: ResolveWorkspaceInjectOptions,
  existingInjector?: WorkspaceInjector,
): Promise<ResolvedWorkspaceInject> {
  const injector =
    existingInjector ??
    createWorkspaceInjector({
      root: options.root,
      ...(options.productDir !== undefined
        ? { productDir: options.productDir }
        : {}),
      ...(options.audience !== undefined ? { audience: options.audience } : {}),
      ...(options.injectProfile !== undefined
        ? { injectProfile: options.injectProfile }
        : {}),
      ...(options.extraSkillDirs?.length
        ? { extraSkillDirs: options.extraSkillDirs }
        : {}),
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
      ...(options.homeVendors !== undefined
        ? { homeVendors: options.homeVendors }
        : {}),
      ...(options.includeUserHomeSkills !== undefined
        ? { includeUserHomeSkills: options.includeUserHomeSkills }
        : {}),
      ...(options.workspaceVendors !== undefined
        ? { workspaceVendors: options.workspaceVendors }
        : {}),
      ...(options.includeWorkspaceConvention !== undefined
        ? { includeWorkspaceConvention: options.includeWorkspaceConvention }
        : {}),
      ...(options.extraStandingRoots?.length
        ? { extraStandingRoots: options.extraStandingRoots }
        : {}),
      ...(options.extraWorkspaceRoots?.length
        ? { extraWorkspaceRoots: options.extraWorkspaceRoots }
        : {}),
    });

  const out = await injector.inject(
    options.maxChars !== undefined ? { maxChars: options.maxChars } : {},
  );

  const anchor = formatWorkspaceRootAnchor(
    options.root,
    options.displayTitle,
    options.surface ?? resolveRuntimeSurface(),
    options.sessionPolicy,
    resolveUserProductHome(options.homeDir),
  );
  const instructionBlocks = anchor
    ? [anchor, ...out.instructionBlocks]
    : out.instructionBlocks;
  const priorChanges = out.instructions?.source.changes ?? [{ action: "set" as const }];
  const instructionChanges = anchor
    ? [
        { action: "set" as const, path: "workspace-root" },
        { action: "set" as const, path: "product-home" },
        ...priorChanges,
      ]
    : priorChanges;
  const instructions = buildInstructionsPayload(
    instructionBlocks,
    instructionChanges,
    out.events,
  );
  const durable: WorkspaceDurableInject = {
    ...out,
    instructionBlocks,
    ...(instructions ? { instructions } : {}),
  };

  return {
    injector,
    blocks: anchor ? [anchor, ...out.blocks] : out.blocks,
    instructionBlocks,
    events: out.events,
    durable,
  };
}

/** Append durable workspace injects when digests changed (turn boundary). */
export async function appendWorkspaceInjectsIfChanged(input: {
  readonly store: {
    get(sessionId: string): {
      readonly events: readonly import("@xrkseek/protocol").SessionEvent[];
    };
    /** Prefer when present (same contract as SessionStore.readEvents). */
    readEvents?(
      sessionId: string,
      fromSeq?: number,
      toSeqExclusive?: number,
    ): readonly import("@xrkseek/protocol").SessionEvent[];
    append(
      sessionId: string,
      event: import("@xrkseek/protocol").SessionEvent,
    ): unknown;
  };
  readonly sessionId: string;
  readonly turnId: string;
  readonly now: () => number;
  readonly injectOptions: ResolveWorkspaceInjectOptions;
  /** Reuse preset injector so inject is memoized across turns (DSH digest path). */
  readonly injector?: WorkspaceInjector;
}): Promise<readonly WorkspaceInjectAppend[]> {
  const log =
    typeof input.store.readEvents === "function"
      ? input.store.readEvents(input.sessionId)
      : input.store.get(input.sessionId).events;
  const previous = foldLatestWorkspaceInjectDigests(log);

  // DSH / Codex: disk unchanged and session already has a standing inject → skip
  // full resolve (instructions and/or skill-catalog). Session policy (badge /
  // permission) is not on disk — when present, always re-resolve so digests move.
  const policy = input.injectOptions.sessionPolicy;
  const hasSessionPolicy = Boolean(
    policy?.badge?.trim() || policy?.permission?.trim(),
  );
  if (
    !hasSessionPolicy
    && input.injector !== undefined
    && (await input.injector.isDiskUnchanged())
    && (previous.instructions !== undefined
      || previous.skillCatalog !== undefined)
  ) {
    return [];
  }

  const resolved = await resolveWorkspaceInject(
    input.injectOptions,
    input.injector,
  );
  const appends = planWorkspaceInjectAppends({
    durable: resolved.durable,
    previous,
  });
  for (const row of appends) {
    input.store.append(input.sessionId, {
      type: "user/message",
      ts: input.now(),
      turnId: input.turnId,
      messageId: newUserMessageId(),
      content: row.content,
      source: row.source,
    });
  }
  return appends;
}
