import { access, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import {
  HOME_CONVENTION_SKILL_REL_DIRS,
  WORKSPACE_SKILL_REL_DIRS,
} from "./inject-sources.js";
import { shouldSkipScanDir } from "./scan-guards.js";
import { resolveUserProductHome } from "./user-product-home.js";

/** Shared skill-source options (DSH / Codex multi-root). */
export interface SkillDirSourceOptions {
  readonly workspaceRoot?: string;
  readonly productDir?: string;
  readonly skillDirs?: readonly string[];
  /** Always appended after the primary roots (干员 pack skills on children). */
  readonly extraSkillDirs?: readonly string[];
  /** Clash / catalog-budget prefer (usually same as extraSkillDirs). */
  readonly preferredSkillDirs?: readonly string[];
  /** Product `{XRK_HOME}/skills` (relocatable). Default true. */
  readonly includeUserHome?: boolean;
  /**
   * Industry `~/.agents/skills` … under OS home (never remapped by XRK_HOME).
   * Default true — independent of {@link includeUserHome}.
   */
  readonly includeUserHomeSkills?: boolean;
  /**
   * When `workspaceRoot` is set, include workspace vendor skill trees
   * (default **true**). Set false to resolve home-only roots.
   */
  readonly includeWorkspaceSkills?: boolean;
  readonly homeDir?: string;
}

async function dirExists(p: string): Promise<boolean> {
  try {
    await access(p);
    const st = await stat(p);
    return st.isDirectory();
  } catch {
    return false;
  }
}

/**
 * Existing skill directories only — never creates paths.
 * Order: product home → industry homes → project vendors → productDir/skills.
 * Prefer passing an explicit `skillDirs` list from
 * {@link standingCatalogSkillDirCandidates}.
 */
export async function resolveSkillDirs(
  options: SkillDirSourceOptions,
): Promise<readonly string[]> {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = async (abs: string) => {
    const key = path.resolve(abs);
    if (seen.has(key)) return;
    if (!(await dirExists(key))) return;
    seen.add(key);
    out.push(key);
  };

  if (options.skillDirs && options.skillDirs.length > 0) {
    for (const dir of options.skillDirs) {
      await push(path.resolve(dir));
    }
  } else {
    if (options.workspaceRoot) {
      const root = path.resolve(options.workspaceRoot);
      const includeProduct = options.includeUserHome !== false;
      // Legacy callers only set includeUserHome: false for hermetic desks —
      // treat unset includeUserHomeSkills as following that gate. Standing
      // catalog always passes an explicit skillDirs list instead.
      const includeConvention =
        options.includeUserHomeSkills !== undefined
          ? options.includeUserHomeSkills
          : includeProduct;
      if (includeProduct) {
        await push(path.join(resolveUserProductHome(options.homeDir), "skills"));
      }
      if (includeConvention) {
        const home = path.resolve(options.homeDir ?? homedir());
        for (const rel of HOME_CONVENTION_SKILL_REL_DIRS) {
          await push(path.join(home, rel));
        }
      }
      if (options.includeWorkspaceSkills !== false) {
        for (const rel of WORKSPACE_SKILL_REL_DIRS) {
          await push(path.join(root, rel));
        }
      }
    }

    if (options.productDir) {
      await push(path.join(path.resolve(options.productDir), "skills"));
    }
  }

  if (options.extraSkillDirs?.length) {
    for (const dir of options.extraSkillDirs) {
      await push(path.resolve(dir));
    }
  }

  return out;
}

const SKILL_DIR_ENTRY_CAP = 512;

/** Directory entry count + max mtime — O(children) stats, no SKILL.md reads. */
export async function skillDirFingerprint(skillsRoot: string): Promise<string> {
  const root = path.resolve(skillsRoot);
  try {
    const names = (await readdir(root))
      .filter((n) => !shouldSkipScanDir(n))
      .sort();
    let count = 0;
    let maxMtime = 0;
    const capped = names.slice(0, SKILL_DIR_ENTRY_CAP);
    for (const name of capped) {
      const dir = path.join(root, name);
      try {
        const st = await stat(dir);
        if (!st.isDirectory()) continue;
        count++;
        maxMtime = Math.max(maxMtime, st.mtimeMs);
        try {
          const skillMd = await stat(path.join(dir, "SKILL.md"));
          maxMtime = Math.max(maxMtime, skillMd.mtimeMs);
        } catch {
          /* no SKILL.md */
        }
      } catch {
        continue;
      }
    }
    const truncated = names.length > SKILL_DIR_ENTRY_CAP ? "+trunc" : "";
    return `skills:${root}:${count}:${maxMtime}${truncated}`;
  } catch {
    return `skills:${root}:missing`;
  }
}

export async function skillDirsFingerprint(
  dirs: readonly string[],
): Promise<string> {
  const parts: string[] = [];
  for (const dir of dirs) {
    parts.push(await skillDirFingerprint(dir));
  }
  return parts.join("|");
}
