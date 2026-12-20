import { access, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { InstructionChange } from "./durable-inject.js";
import {
  DEFAULT_HOME_VENDORS,
  DEFAULT_WORKSPACE_VENDORS,
  homeConventionProfileFromVendors,
  workspaceConventionProfileFromVendors,
  type HomeVendorId,
  type WorkspaceVendorId,
} from "./convention-vendors.js";
import type { ConventionInjectProfile } from "./inject-sources.js";
import {
  injectProfilePolicy,
  resolveInjectProfile,
  type InjectProfileId,
} from "./inject-profile.js";
import {
  boundInstructionFile,
  clipToBudget,
  type InjectBudget,
} from "./inject-budget.js";
import {
  DEFAULT_MARKDOWN_DIR_MAX_DEPTH,
  claimScanDir,
  claimScanEntry,
  claimScanRoot,
  createScanBudget,
  nextScanDepth,
  shouldSkipScanDir,
  type ScanBudget,
} from "./scan-guards.js";
import {
  coalesceExtraStandingRoots,
  homePathsOf,
  workspacePathsOf,
  type ExtraStandingRoot,
} from "./extra-standing-roots.js";
import {
  resolveUserProductHome,
  userProductHomeLogicalPrefix,
} from "./user-product-home.js";

export interface InstructionSection {
  /** Stable path for `changes[]` and section headers (posix-style). */
  readonly path: string;
  readonly body: string;
}

export interface CollectEcosystemInstructionsOptions {
  readonly root: string;
  readonly productDir: string;
  readonly budget: InjectBudget;
  /**
   * Product home `{XRK_HOME}` / `~/.xrk` standing. Relocatable.
   * Does **not** gate industry `~/.agents` (see {@link includeUserHomeSkills}).
   */
  readonly includeUserHome?: boolean;
  /**
   * Industry home vendor allowlist. Explicit (incl. empty = none).
   * When omitted, legacy {@link includeUserHomeSkills} (default all).
   */
  readonly homeVendors?: readonly HomeVendorId[];
  /**
   * @deprecated Prefer {@link homeVendors}. `false` → no industry home inject.
   */
  readonly includeUserHomeSkills?: boolean;
  /**
   * Workspace convention vendor allowlist. Explicit (incl. empty = none).
   * When omitted, legacy {@link includeWorkspaceConvention} (default all).
   */
  readonly workspaceVendors?: readonly WorkspaceVendorId[];
  /**
   * @deprecated Prefer {@link workspaceVendors}. `false` → no workspace vendors.
   */
  readonly includeWorkspaceConvention?: boolean;
  /**
   * Extra standing roots (Settings `extraStandingRoots`). Home-scoped under
   * OS home; workspace-scoped under the project root. Same file shape as `.xrk`.
   */
  readonly extraStandingRoots?: readonly ExtraStandingRoot[];
  /**
   * @deprecated Prefer {@link extraStandingRoots} with `scope: 'workspace'`.
   * Merged by {@link coalesceExtraStandingRoots}.
   */
  readonly extraWorkspaceRoots?: readonly string[];
  /** Test override for OS user-home root (default `os.homedir()`). */
  readonly homeDir?: string;
  /**
   * Legacy: only gated manager ledger `XRK.md` when no {@link injectProfile}.
   * Prefer {@link injectProfile} (0.9 寸土寸金).
   */
  readonly audience?: "user" | "subagent" | "minimal";
  /**
   * How much standing / convention enters durable inject.
   * When set, wins over audience for handbook layers.
   */
  readonly injectProfile?: InjectProfileId;
  readonly includeSkills?: boolean;
}

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function readIfExists(p: string): Promise<string | undefined> {
  try {
    const raw = await readFile(p, "utf8");
    return boundInstructionFile(raw);
  } catch {
    return undefined;
  }
}

function stripMdcFrontmatter(raw: string): string {
  const body = raw.replace(/^\uFEFF/, "");
  if (!body.startsWith("---")) return body;
  const end = body.indexOf("\n---", 3);
  if (end <= 0) return body;
  return body.slice(end + 4).replace(/^\r?\n/, "");
}

/** Frontmatter gate: `xrk-inject: false` skips Host product inject (Cursor may still read the file). */
function markdownHostInjectEnabled(raw: string): boolean {
  const body = raw.replace(/^\uFEFF/, "");
  if (!body.startsWith("---")) return true;
  const end = body.indexOf("\n---", 3);
  if (end <= 0) return true;
  const fm = body.slice(3, end);
  return !/^xrk-inject:\s*false\s*$/im.test(fm);
}

/** @deprecated Prefer {@link markdownHostInjectEnabled}. */
function mdcHostInjectEnabled(raw: string): boolean {
  return markdownHostInjectEnabled(raw);
}

/** Drop leading YAML frontmatter so inject body stays model-facing prose. */
function stripYamlFrontmatter(raw: string): string {
  const body = raw.replace(/^\uFEFF/, "");
  if (!body.startsWith("---")) return raw;
  const end = body.indexOf("\n---", 3);
  if (end <= 0) return raw;
  return body.slice(end + 4).replace(/^\r?\n/, "");
}

function isAgentsImportOnly(text: string): boolean {
  const trimmed = text.trim();
  return /^@AGENTS\.md\s*$/i.test(trimmed);
}

/** Same-layer project-doc precedence (Codex `agents_md.rs`). */
const AGENTS_DOC_CANDIDATES = ["AGENTS.override.md", "AGENTS.md"] as const;

/** Nearest ancestor (or self) holding a `.git` marker — Codex default project root. */
async function agentsProjectRoot(start: string): Promise<string> {
  let cur = path.resolve(start);
  for (;;) {
    if (await exists(path.join(cur, ".git"))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return path.resolve(start);
    cur = parent;
  }
}

/**
 * Codex-style AGENTS discovery: project root → cwd, each level takes the first
 * hit of `AGENTS.override.md` > `AGENTS.md` > `CLAUDE.md` (fallback).
 * Budget clipping + truncation events reuse the shared inject budget.
 */
async function pushAgentsHierarchy(
  sections: InstructionSection[],
  root: string,
  budget: InjectBudget,
  seen: Set<string>,
): Promise<void> {
  const base = path.resolve(root);
  const top = await agentsProjectRoot(base);
  const dirs: string[] = [];
  let cur = base;
  for (;;) {
    dirs.unshift(cur);
    if (cur === top) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  for (const dir of dirs) {
    const rel = path.relative(base, dir).replace(/\\/g, "/");
    const prefix = rel ? `${rel}/` : "";
    let pushed = false;
    for (const name of AGENTS_DOC_CANDIDATES) {
      const abs = path.join(dir, name);
      if (!(await exists(abs))) continue;
      await pushFile(sections, abs, `${prefix}${name}`, budget, seen);
      pushed = true;
      break;
    }
    if (pushed) continue;
    const claude = path.join(dir, "CLAUDE.md");
    const raw = await readIfExists(claude);
    if (!raw?.trim() || isAgentsImportOnly(raw)) continue;
    await pushFile(sections, claude, `${prefix}CLAUDE.md`, budget, seen);
  }
}

async function pushFile(
  sections: InstructionSection[],
  absPath: string,
  logicalPath: string,
  budget: InjectBudget,
  seen: Set<string>,
): Promise<void> {
  const raw = await readIfExists(absPath);
  if (!raw?.trim()) return;
  if (!markdownHostInjectEnabled(raw)) return;
  const body = stripYamlFrontmatter(raw);
  if (!body.trim()) return;
  const digest = body.trim();
  if (seen.has(digest)) return;
  const clipped = clipToBudget(logicalPath, body, budget);
  if (!clipped.trim()) return;
  seen.add(digest);
  sections.push({ path: logicalPath, body: clipped });
}

async function pushMarkdownDir(
  sections: InstructionSection[],
  dir: string,
  prefix: string,
  budget: InjectBudget,
  seen: Set<string>,
  depth: number,
  scan: ScanBudget,
  options?: { readonly stripMdc?: boolean },
): Promise<void> {
  if (budget.left <= 0 || scan.stopped) return;
  // Exist before claiming scan roots — missing `rules/` must not burn the
  // shared root budget (home + workspace product standing each probe once).
  if (!(await exists(dir))) return;
  if (depth === 0 && !claimScanRoot(scan)) return;
  if (!claimScanDir(scan)) return;
  const names = (await readdir(dir)).sort();
  for (const name of names) {
    if (scan.stopped) break;
    if (shouldSkipScanDir(name)) continue;
    const abs = path.join(dir, name);
    let entryStat;
    try {
      entryStat = await stat(abs);
    } catch {
      continue;
    }
    if (entryStat.isDirectory()) {
      const nextDepth = nextScanDepth(depth, DEFAULT_MARKDOWN_DIR_MAX_DEPTH);
      if (nextDepth === null) continue;
      await pushMarkdownDir(
        sections,
        abs,
        `${prefix}${name}/`,
        budget,
        seen,
        nextDepth,
        scan,
        options,
      );
      continue;
    }
    if (!/\.(md|mdc|markdown)$/i.test(name)) continue;
    if (!claimScanEntry(scan, entryStat.size)) {
      if (scan.stopped) break;
      continue;
    }
    const raw = await readIfExists(abs);
    if (!raw?.trim()) continue;
    if (name.endsWith(".mdc") && !mdcHostInjectEnabled(raw)) continue;
    let body = raw;
    if (options?.stripMdc || name.endsWith(".mdc")) {
      body = stripMdcFrontmatter(raw);
    }
    if (!body.trim()) continue;
    const logical = `${prefix}${name}`.replace(/\\/g, "/");
    const digest = body.trim();
    if (seen.has(digest)) continue;
    const clipped = clipToBudget(logical, body, budget);
    if (!clipped.trim()) continue;
    seen.add(digest);
    sections.push({ path: logical, body: clipped });
  }
}

const PRODUCT_STANDING_FILES = [
  // Persona / standing under product dirs (`{XRK_HOME}` and workspace `.xrk/`).
  // Host seeds home `AGENTS.md` + `SOUL.md` + `XRK.md` (fingerprint refresh).
  // User-authored persona overlays: `{workspace}/.xrk/{SOUL,IDENTITY,USER,TOOLS}.md`.
  // Industry `.agents/` is AGENTS / rules / context / skills only (no SOUL inject).
  // Standing USER.md ≠ curated `{XRK_HOME}/memories/USER.md` (exec-memory).
  "SOUL.md",
  "USER.md",
  "IDENTITY.md",
  "TOOLS.md",
  "AGENTS.md",
] as const;

/**
 * Same standing dirs / digest path as {@link PRODUCT_STANDING_FILES}, but only
 * for workspace-frequent seats (经理 · 向日葵 · coding/IM parents = audience=user).
 * Never pushed for 干员家 / delegated children (`subagent` | `minimal`).
 */
const MANAGER_STANDING_FILES = ["XRK.md"] as const;

/** Multi-vendor convention paths under one base directory. */
async function pushConventionLayer(
  sections: InstructionSection[],
  base: string,
  logicalPrefix: string,
  budget: InjectBudget,
  seen: Set<string>,
  profile: ConventionInjectProfile,
  scan: ScanBudget,
): Promise<void> {
  const lp = (suffix: string) =>
    logicalPrefix ? `${logicalPrefix}${suffix}` : suffix;

  if (profile.codexAgents) {
    await pushFile(
      sections,
      path.join(base, ".codex", "AGENTS.md"),
      lp(".codex/AGENTS.md"),
      budget,
      seen,
    );
  }
  if (profile.codexRootMd) {
    await pushFile(
      sections,
      path.join(base, "CODEX.md"),
      lp("CODEX.md"),
      budget,
      seen,
    );
  }

  if (profile.claude) {
    await pushFile(
      sections,
      path.join(base, ".claude", "CLAUDE.md"),
      lp(".claude/CLAUDE.md"),
      budget,
      seen,
    );
    await pushMarkdownDir(
      sections,
      path.join(base, ".claude", "rules"),
      lp(".claude/rules/"),
      budget,
      seen,
      0,
      scan,
    );
  }

  if (profile.agents) {
    await pushFile(
      sections,
      path.join(base, ".agents", "AGENTS.md"),
      lp(".agents/AGENTS.md"),
      budget,
      seen,
    );
    await pushMarkdownDir(
      sections,
      path.join(base, ".agents", "rules"),
      lp(".agents/rules/"),
      budget,
      seen,
      0,
      scan,
    );
    // Progressive disclosure (home + workspace): AGENTS + rules stand;
    // `.agents/context/**` stays on-demand via `skill` / AGENTS pointers.
    // Dumping the folder was a context disaster (duplicate domain notes).
  }

  if (profile.cursorRules) {
    await pushMarkdownDir(
      sections,
      path.join(base, ".cursor", "rules"),
      lp(".cursor/rules/"),
      budget,
      seen,
      0,
      scan,
      { stripMdc: true },
    );
  }

  if (profile.github) {
    await pushFile(
      sections,
      path.join(base, ".github", "copilot-instructions.md"),
      lp(".github/copilot-instructions.md"),
      budget,
      seen,
    );
    await pushMarkdownDir(
      sections,
      path.join(base, ".github", "instructions"),
      lp(".github/instructions/"),
      budget,
      seen,
      0,
      scan,
    );
  }
}

async function pushProductStanding(
  sections: InstructionSection[],
  productDir: string,
  logicalPrefix: string,
  budget: InjectBudget,
  seen: Set<string>,
  scan: ScanBudget,
): Promise<void> {
  if (!(await exists(productDir))) return;

  for (const name of PRODUCT_STANDING_FILES) {
    await pushFile(
      sections,
      path.join(productDir, name),
      `${logicalPrefix}${name}`,
      budget,
      seen,
    );
  }

  const assistant =
    (await readIfExists(path.join(productDir, "assistant.md"))) ??
    (await readIfExists(path.join(productDir, "ASSISTANT.md")));
  if (assistant?.trim()) {
    const assistantPath = (await exists(path.join(productDir, "assistant.md")))
      ? `${logicalPrefix}assistant.md`
      : `${logicalPrefix}ASSISTANT.md`;
    const clipped = clipToBudget(assistantPath, assistant, budget);
    if (clipped.trim()) {
      const digest = clipped.trim();
      if (!seen.has(digest)) {
        seen.add(digest);
        sections.push({ path: assistantPath, body: clipped });
      }
    }
  }

  const ctxDir = path.join(productDir, "context");
  if (await exists(ctxDir)) {
    const files = (await readdir(ctxDir)).sort();
    for (const f of files) {
      await pushFile(
        sections,
        path.join(ctxDir, f),
        `${logicalPrefix}context/${f}`,
        budget,
        seen,
      );
    }
  }

  const rulesMdLower = path.join(productDir, "rules.md");
  const rulesMdUpper = path.join(productDir, "RULES.md");
  if (await exists(rulesMdLower)) {
    await pushFile(
      sections,
      rulesMdLower,
      `${logicalPrefix}rules.md`,
      budget,
      seen,
    );
  } else if (await exists(rulesMdUpper)) {
    await pushFile(
      sections,
      rulesMdUpper,
      `${logicalPrefix}RULES.md`,
      budget,
      seen,
    );
  }

  // Same shape as `.agents/rules` / `.cursor/rules`: a folder of md/mdc.
  // Friends drop `~/.xrk/rules/*.md` expecting inject — only `rules.md` used
  // to land; the directory was a silent no-op (向日葵 / home product).
  await pushMarkdownDir(
    sections,
    path.join(productDir, "rules"),
    `${logicalPrefix}rules/`,
    budget,
    seen,
    0,
    scan,
    { stripMdc: true },
  );

  const subagents = await readIfExists(path.join(productDir, "subagents.md"));
  if (subagents?.trim()) {
    const clipped = clipToBudget(`${logicalPrefix}subagents.md`, subagents, budget);
    if (clipped.trim()) {
      const digest = clipped.trim();
      if (!seen.has(digest)) {
        seen.add(digest);
        sections.push({ path: `${logicalPrefix}subagents.md`, body: clipped });
      }
    }
  }
}

/** Manager / 向日葵 ledger under the same product dirs as AGENTS.md. */
async function pushManagerStanding(
  sections: InstructionSection[],
  productDir: string,
  logicalPrefix: string,
  budget: InjectBudget,
  seen: Set<string>,
): Promise<void> {
  if (!(await exists(productDir))) return;
  for (const name of MANAGER_STANDING_FILES) {
    await pushFile(
      sections,
      path.join(productDir, name),
      `${logicalPrefix}${name}`,
      budget,
      seen,
    );
  }
}

/**
 * Gather agent instruction markdown from multi-vendor convention paths.
 * Policy: {@link injectProfilePolicy} · {@link HOME_CONVENTION_INJECT} ·
 * {@link WORKSPACE_CONVENTION_INJECT}.
 *
 * Skills trees are handled separately (skill catalog); gated by profile.skillCatalog.
 */
export async function collectEcosystemInstructions(
  options: CollectEcosystemInstructionsOptions,
): Promise<InstructionSection[]> {
  const root = path.resolve(options.root);
  const productDir = path.resolve(options.productDir);
  const sections: InstructionSection[] = [];
  const seen = new Set<string>();
  const scan = createScanBudget();
  const includeProductHome = options.includeUserHome !== false;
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
  const profile = injectProfilePolicy(
    resolveInjectProfile({
      ...(options.injectProfile !== undefined
        ? { injectProfile: options.injectProfile }
        : {}),
      ...(options.audience !== undefined ? { audience: options.audience } : {}),
    }),
  );
  const homeProduct = resolveUserProductHome(options.homeDir);
  const homeProductPrefix = userProductHomeLogicalPrefix(options.homeDir);
  const home = path.resolve(options.homeDir ?? homedir());

  // Product `{XRK_HOME}` — relocatable; independent of industry home.
  if (includeProductHome && profile.homeProductStanding) {
    await pushProductStanding(
      sections,
      homeProduct,
      homeProductPrefix,
      options.budget,
      seen,
      scan,
    );
  }
  // Industry `~/.agents` … — always OS home; never follows XRK_HOME.
  if (homeVendors.length > 0 && profile.homeConvention) {
    await pushConventionLayer(
      sections,
      home,
      "~/",
      options.budget,
      seen,
      homeConventionProfileFromVendors(homeVendors),
      scan,
    );
  }
  // Settings home-scoped extras — OS home overlays (same shape as `.xrk`).
  const extraRoots = coalesceExtraStandingRoots({
    ...(options.extraStandingRoots !== undefined
      ? { extraStandingRoots: options.extraStandingRoots }
      : {}),
    ...(options.extraWorkspaceRoots !== undefined
      ? { extraWorkspaceRoots: options.extraWorkspaceRoots }
      : {}),
  });
  const homeExtras = homePathsOf(extraRoots);
  // Home-scoped extras are company product-home overlays: never into a
  // sandbox/seat that has no homeProductStanding.
  if (includeProductHome && profile.homeProductStanding && homeExtras.length > 0) {
    for (const rel of homeExtras) {
      const abs = path.join(home, ...rel.split("/"));
      const prefix = `~/${rel.replace(/\/$/, "")}/`;
      await pushProductStanding(
        sections,
        abs,
        prefix,
        options.budget,
        seen,
        scan,
      );
      if (profile.managerLedger) {
        await pushManagerStanding(sections, abs, prefix, options.budget, seen);
      }
    }
  }
  if (includeProductHome && profile.managerLedger) {
    await pushManagerStanding(
      sections,
      homeProduct,
      homeProductPrefix,
      options.budget,
      seen,
    );
    await pushFile(
      sections,
      path.join(home, "XRK.md"),
      "~/XRK.md",
      options.budget,
      seen,
    );
  }

  if (profile.managerLedger) {
    await pushFile(
      sections,
      path.join(root, "XRK.md"),
      "XRK.md",
      options.budget,
      seen,
    );
  }

  if (workspaceVendors.length > 0 && profile.workspaceConvention) {
    const workspaceProfile: ConventionInjectProfile =
      workspaceConventionProfileFromVendors(workspaceVendors, {
        cursorRules: profile.cursorRules,
      });
    await pushConventionLayer(
      sections,
      root,
      "",
      options.budget,
      seen,
      workspaceProfile,
      scan,
    );
  }

  if (profile.workspaceProductStanding) {
    await pushProductStanding(
      sections,
      productDir,
      ".xrk/",
      options.budget,
      seen,
      scan,
    );
  }
  if (profile.managerLedger) {
    await pushManagerStanding(
      sections,
      productDir,
      ".xrk/",
      options.budget,
      seen,
    );
  }

  // Settings workspace-scoped extras — after product `.xrk`, before root AGENTS.md.
  const workspaceExtras = workspacePathsOf(extraRoots);
  if (profile.workspaceProductStanding && workspaceExtras.length > 0) {
    for (const rel of workspaceExtras) {
      const abs = path.join(root, ...rel.split("/"));
      const prefix = `${rel.replace(/\/$/, "")}/`;
      await pushProductStanding(
        sections,
        abs,
        prefix,
        options.budget,
        seen,
        scan,
      );
      if (profile.managerLedger) {
        await pushManagerStanding(sections, abs, prefix, options.budget, seen);
      }
    }
  }

  if (profile.rootAgents) {
    await pushAgentsHierarchy(sections, root, options.budget, seen);
  }

  return sections;
}

export function sectionsToInstructionBlocks(
  sections: readonly InstructionSection[],
): string[] {
  // Provenance: every section names its source path so the model can tell a
  // project doc from a persona doc even after compaction drops the headers
  // (Codex `agents_md.rs` keeps the same lineage).
  return sections.map(
    (s) =>
      `## ${s.path}\n> source: ${s.path}\n${s.body}`,
  );
}

export function sectionsToInstructionChanges(
  sections: readonly InstructionSection[],
): InstructionChange[] {
  return sections.map((s) => ({
    action: "merge" as const,
    path: s.path,
  }));
}
