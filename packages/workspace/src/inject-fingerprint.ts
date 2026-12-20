import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import {
  DEFAULT_HOME_VENDORS,
  DEFAULT_WORKSPACE_VENDORS,
  type HomeVendorId,
  type WorkspaceVendorId,
} from "./convention-vendors.js";
import {
  coalesceExtraStandingRoots,
  fingerprintMarkersForExtraRoot,
  homePathsOf,
  workspacePathsOf,
  type ExtraStandingRoot,
} from "./extra-standing-roots.js";
import {
  HOME_OS_INSTRUCTION_FINGERPRINT_MARKERS,
  HOME_PRODUCT_INSTRUCTION_FINGERPRINT_MARKERS,
  WORKSPACE_INSTRUCTION_FINGERPRINT_MARKERS,
} from "./inject-sources.js";
import {
  resolveSkillDirs,
  skillDirsFingerprint,
} from "./skill-dirs.js";
import { standingCatalogSkillDirCandidates } from "./standing-skill-dirs.js";
import { resolveUserProductHome } from "./user-product-home.js";

export interface InjectFingerprintOptions {
  readonly root: string;
  readonly productDir: string;
  /**
   * Product home `{XRK_HOME}` standing markers + `{XRK_HOME}/skills`.
   * Independent of industry home. Default true.
   */
  readonly includeUserHome?: boolean;
  readonly homeDir?: string;
  /** Industry home vendor allowlist. Explicit empty = none. */
  readonly homeVendors?: readonly HomeVendorId[];
  /**
   * @deprecated Prefer {@link homeVendors}.
   */
  readonly includeUserHomeSkills?: boolean;
  /** Workspace convention vendor allowlist. Explicit empty = none. */
  readonly workspaceVendors?: readonly WorkspaceVendorId[];
  /**
   * @deprecated Prefer {@link workspaceVendors}.
   */
  readonly includeWorkspaceConvention?: boolean;
  readonly extraSkillDirs?: readonly string[];
  /** Extra standing roots (Settings `extraStandingRoots`). */
  readonly extraStandingRoots?: readonly ExtraStandingRoot[];
  /**
   * @deprecated Prefer {@link extraStandingRoots} with `scope: 'workspace'`.
   */
  readonly extraWorkspaceRoots?: readonly string[];
  /** When `minimal` / `subagent`, skip home-convention instruction markers. */
  readonly audience?: "user" | "subagent" | "minimal";
  /**
   * When false, skill-dir markers are skipped (PI / skillTools off).
   * Undefined → fingerprint skill dirs as today.
   */
  readonly skillCatalog?: boolean;
}

async function markerFingerprint(base: string, rel: string): Promise<string> {
  const abs = path.join(base, ...rel.split("/"));
  try {
    const st = await stat(abs);
    return `${rel}:${st.mtimeMs}:${st.size}`;
  } catch {
    return `${rel}:missing`;
  }
}

function homeVendorForMarker(rel: string): HomeVendorId | "ledger" | null {
  if (rel.startsWith(".agents/")) return "agents";
  if (rel.startsWith(".claude/")) return "claude";
  if (rel.startsWith(".codex/")) return "codex";
  if (rel === "XRK.md") return "ledger";
  return null;
}

function workspaceVendorForMarker(
  rel: string,
): WorkspaceVendorId | "product" | null {
  if (rel.startsWith(".agents/")) return "agents";
  if (rel.startsWith(".claude/")) return "claude";
  if (rel.startsWith(".codex/") || rel === "CODEX.md") return "codex";
  if (rel.startsWith(".cursor/")) return "cursor";
  if (rel.startsWith(".github/")) return "github";
  if (rel.startsWith(".xrk/")) return "product";
  // Root AGENTS / CLAUDE / assistant / rules — not convention-vendor gated.
  return "product";
}

/**
 * Cheap invalidation token — stat markers only, no file reads.
 * Product home and industry home are fingerprinted on **separate** gates.
 */
export async function computeInjectFingerprint(
  options: InjectFingerprintOptions,
): Promise<string> {
  const root = path.resolve(options.root);
  const productDir = path.resolve(options.productDir);
  const parts: string[] = [`root:${root}`, `product:${productDir}`];

  const includeProduct = options.includeUserHome !== false;
  const homeVendors: readonly HomeVendorId[] =
    options.homeVendors !== undefined
      ? options.homeVendors
      : options.includeUserHomeSkills === false
        ? []
        : DEFAULT_HOME_VENDORS;
  const workspaceVendors: readonly WorkspaceVendorId[] =
    options.workspaceVendors !== undefined
      ? options.workspaceVendors
      : options.includeWorkspaceConvention === false
        ? []
        : DEFAULT_WORKSPACE_VENDORS;
  const homeSet = new Set(homeVendors);
  const workspaceSet = new Set(workspaceVendors);
  const skipHomeConvention =
    options.audience === "subagent" || options.audience === "minimal";

  if (homeVendors.length > 0 && !skipHomeConvention) {
    const home = path.resolve(options.homeDir ?? homedir());
    for (const rel of HOME_OS_INSTRUCTION_FINGERPRINT_MARKERS) {
      const vendor = homeVendorForMarker(rel);
      if (vendor === "ledger") {
        parts.push(`home:${await markerFingerprint(home, rel)}`);
        continue;
      }
      if (vendor && homeSet.has(vendor)) {
        parts.push(`home:${await markerFingerprint(home, rel)}`);
      }
    }
  }

  if (includeProduct) {
    const userProduct = resolveUserProductHome(options.homeDir);
    for (const rel of HOME_PRODUCT_INSTRUCTION_FINGERPRINT_MARKERS) {
      parts.push(
        `home-product:${await markerFingerprint(userProduct, rel)}`,
      );
    }
  }

  for (const rel of WORKSPACE_INSTRUCTION_FINGERPRINT_MARKERS) {
    const vendor = workspaceVendorForMarker(rel);
    if (vendor !== "product" && vendor !== null && !workspaceSet.has(vendor)) {
      continue;
    }
    parts.push(`ws:${await markerFingerprint(root, rel)}`);
  }
  parts.push(`ws-product:${await markerFingerprint(productDir, "AGENTS.md")}`);
  const extraRoots = coalesceExtraStandingRoots({
    ...(options.extraStandingRoots !== undefined
      ? { extraStandingRoots: options.extraStandingRoots }
      : {}),
    ...(options.extraWorkspaceRoots !== undefined
      ? { extraWorkspaceRoots: options.extraWorkspaceRoots }
      : {}),
  });
  const home = path.resolve(options.homeDir ?? homedir());
  for (const extra of homePathsOf(extraRoots)) {
    for (const rel of fingerprintMarkersForExtraRoot(extra)) {
      parts.push(`home-extra:${await markerFingerprint(home, rel)}`);
    }
  }
  for (const extra of workspacePathsOf(extraRoots)) {
    for (const rel of fingerprintMarkersForExtraRoot(extra)) {
      parts.push(`ws-extra:${await markerFingerprint(root, rel)}`);
    }
  }

  if (options.skillCatalog === false) {
    parts.push("skillCatalog:off");
  } else {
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
        ...(extraRoots.length > 0 ? { extraStandingRoots: extraRoots } : {}),
        includeUserHome: includeProduct,
        homeVendors,
        workspaceVendors,
        ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
      }),
    });
    parts.push(await skillDirsFingerprint(skillDirs));
  }

  return parts.join("|");
}

export { skillDirFingerprint, skillDirsFingerprint } from "./skill-dirs.js";
