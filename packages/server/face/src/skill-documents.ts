/**
 * Runtime inject catalog for Settings UI — same paths Host actually injects
 * (collectEcosystemInstructions + standing skill catalog), not a static guess list.
 */

import path from "node:path";
import {
  collectEcosystemInstructions,
  createInjectBudget,
  DEFAULT_HOME_VENDORS,
  DEFAULT_WORKSPACE_VENDORS,
  formatAvailableSkillsXml,
  injectProfilePolicy,
  listStandingCatalogSkills,
  type HomeVendorId,
  type InjectProfileId,
  type WorkspaceVendorId,
} from "@xrkseek/workspace";
import { standingCatalogOptionsForInjectProfile } from "./skill-standing-options.js";

/** Catalog layer for one inject document. */
export type InjectDocumentLayer = "workspace" | "home" | "session";

/** Kind of standing / turn-start inject payload. */
export type InjectDocumentKind =
  | "instruction"
  | "skill-catalog"
  | "instruction-authority"
  | "session-capability"
  | "session-posture"
  | "boss-status"
  | "seat-identity"
  | "collab-board"
  | "session-lanes"
  | "session-memory";

/** One inject document row (exists in the live inject set). */
export interface InjectDocumentEntry {
  readonly path: string;
  readonly layer: InjectDocumentLayer;
  readonly kind: InjectDocumentKind;
  /** Characters in the clipped inject body. */
  readonly bytes: number;
}

/** Synthetic path for the model-facing skill catalog card. */
export const SKILL_CATALOG_PATH = "skills://catalog";

const LIST_BUDGET_CHARS = 128_000;
const MAX_DOCUMENT_CHARS = 200_000;

function layerForPath(logicalPath: string): InjectDocumentLayer {
  if (logicalPath.startsWith("~/") || logicalPath.startsWith("~/.xrk")) {
    return "home";
  }
  return "workspace";
}

/**
 * List inject sections Host would put on the standing prompt for this cwd.
 * Pass {@link options.injectProfile} so channel sandboxes do not list manager
 * ledger `XRK.md` (sandbox-thin / sandbox-zero).
 */
function resolveDocHomeVendors(
  policyHomeConvention: boolean,
  options?: {
    readonly homeVendors?: readonly HomeVendorId[]
    readonly includeUserHomeSkills?: boolean
  },
): readonly HomeVendorId[] {
  if (!policyHomeConvention) return [];
  if (options?.homeVendors !== undefined) return options.homeVendors;
  if (options?.includeUserHomeSkills === false) return [];
  return DEFAULT_HOME_VENDORS;
}

function resolveDocWorkspaceVendors(
  policyWorkspaceConvention: boolean,
  options?: {
    readonly workspaceVendors?: readonly WorkspaceVendorId[]
    readonly includeWorkspaceConvention?: boolean
  },
): readonly WorkspaceVendorId[] {
  if (!policyWorkspaceConvention) return [];
  if (options?.workspaceVendors !== undefined) return options.workspaceVendors;
  if (options?.includeWorkspaceConvention === false) return [];
  return DEFAULT_WORKSPACE_VENDORS;
}

export async function listInjectDocuments(
  workspaceRoot: string,
  options?: {
    readonly homeDir?: string
    readonly maxChars?: number
    readonly injectProfile?: InjectProfileId
    readonly audience?: "user" | "subagent" | "minimal"
    /**
     * Override inject-profile skill-catalog gate. PI / badges without skill
     * tools pass false so Inject matches Host (no howto→missing tools).
     */
    readonly skillCatalog?: boolean
    readonly homeVendors?: readonly HomeVendorId[]
    readonly workspaceVendors?: readonly WorkspaceVendorId[]
    readonly extraWorkspaceRoots?: readonly string[]
    /** @deprecated Prefer {@link homeVendors}. */
    readonly includeUserHomeSkills?: boolean
    /** @deprecated Prefer {@link workspaceVendors}. */
    readonly includeWorkspaceConvention?: boolean
  },
): Promise<readonly InjectDocumentEntry[]> {
  const root = path.resolve(workspaceRoot);
  const productDir = path.join(root, ".xrk");
  const injectProfile = options?.injectProfile ?? "company";
  const audience = options?.audience ?? "user";
  const maxChars = options?.maxChars ?? LIST_BUDGET_CHARS;
  const budget = createInjectBudget(maxChars);
  const policy = injectProfilePolicy(injectProfile);
  const homeVendors = resolveDocHomeVendors(policy.homeConvention, options);
  const workspaceVendors = resolveDocWorkspaceVendors(
    policy.workspaceConvention,
    options,
  );
  const sections = await collectEcosystemInstructions({
    root,
    productDir,
    budget,
    includeUserHome: policy.homeProductStanding,
    homeVendors,
    workspaceVendors,
    audience,
    injectProfile,
    ...(options?.extraWorkspaceRoots?.length
      ? { extraWorkspaceRoots: options.extraWorkspaceRoots }
      : {}),
    ...(options?.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
  });

  const out: InjectDocumentEntry[] = sections
    .filter((s) => s.body.trim().length > 0)
    .map((s) => ({
      path: s.path,
      layer: layerForPath(s.path),
      kind: "instruction" as const,
      bytes: s.body.length,
    }));

  // Standing skill catalog (= Host inject + skill tool roots).
  // sandbox-zero / PI skillTools off: omit skills://catalog document.
  const catalogOpts = standingCatalogOptionsForInjectProfile(root, injectProfile, {
    audience,
    productDir,
    homeVendors,
    workspaceVendors,
    ...(options?.extraWorkspaceRoots?.length
      ? { extraWorkspaceRoots: options.extraWorkspaceRoots }
      : {}),
    ...(options?.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
  });
  const skillCatalogOn =
    options?.skillCatalog !== undefined
      ? options.skillCatalog
      : catalogOpts.skillCatalogEnabled;
  if (skillCatalogOn) {
    const { skillCatalogEnabled: _e, ...listOpts } = catalogOpts;
    const skills = await listStandingCatalogSkills(listOpts);
    const catalog = formatAvailableSkillsXml(skills);
    if (catalog.trim()) {
      out.push({
        path: SKILL_CATALOG_PATH,
        layer: "workspace",
        kind: "skill-catalog",
        bytes: catalog.length,
      });
    }
  }

  return out;
}

/**
 * Read one inject document body by logical path from the live inject set.
 */
export async function readInjectDocument(
  workspaceRoot: string,
  logicalPath: string,
  options?: {
    readonly homeDir?: string
    readonly maxChars?: number
    readonly injectProfile?: InjectProfileId
    readonly audience?: "user" | "subagent" | "minimal"
    readonly skillCatalog?: boolean
    readonly homeVendors?: readonly HomeVendorId[]
    readonly workspaceVendors?: readonly WorkspaceVendorId[]
    readonly extraWorkspaceRoots?: readonly string[]
    readonly includeUserHomeSkills?: boolean
    readonly includeWorkspaceConvention?: boolean
  },
): Promise<{ readonly path: string; readonly content: string } | undefined> {
  const root = path.resolve(workspaceRoot);
  const injectProfile = options?.injectProfile ?? "company";
  const audience = options?.audience ?? "user";
  const productDir = path.join(root, ".xrk");
  const policy = injectProfilePolicy(injectProfile);
  const homeVendors = resolveDocHomeVendors(policy.homeConvention, options);
  const workspaceVendors = resolveDocWorkspaceVendors(
    policy.workspaceConvention,
    options,
  );

  if (logicalPath === SKILL_CATALOG_PATH) {
    const policyOn = policy.skillCatalog;
    const skillCatalogOn =
      options?.skillCatalog !== undefined ? options.skillCatalog : policyOn;
    if (!skillCatalogOn) {
      return undefined;
    }
    const catalogOpts = standingCatalogOptionsForInjectProfile(
      root,
      injectProfile,
      {
        audience,
        productDir,
        homeVendors,
        workspaceVendors,
        ...(options?.extraWorkspaceRoots?.length
          ? { extraWorkspaceRoots: options.extraWorkspaceRoots }
          : {}),
        ...(options?.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
      },
    );
    const { skillCatalogEnabled: _e, ...listOpts } = catalogOpts;
    const skills = await listStandingCatalogSkills(listOpts);
    const catalog = formatAvailableSkillsXml(skills);
    if (!catalog.trim()) return undefined;
    return { path: SKILL_CATALOG_PATH, content: catalog };
  }

  const maxChars = options?.maxChars ?? LIST_BUDGET_CHARS;
  const budget = createInjectBudget(maxChars);
  const sections = await collectEcosystemInstructions({
    root,
    productDir,
    budget,
    includeUserHome: policy.homeProductStanding,
    homeVendors,
    workspaceVendors,
    audience,
    injectProfile,
    ...(options?.extraWorkspaceRoots?.length
      ? { extraWorkspaceRoots: options.extraWorkspaceRoots }
      : {}),
    ...(options?.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
  });
  const hit = sections.find((s) => s.path === logicalPath);
  if (!hit?.body.trim()) return undefined;
  const content =
    hit.body.length > MAX_DOCUMENT_CHARS
      ? `${hit.body.slice(0, MAX_DOCUMENT_CHARS)}\n\n… [truncated]`
      : hit.body;
  return { path: hit.path, content };
}
