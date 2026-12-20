/**
 * Standing inject policy — single source of truth for Host workspace inject.
 *
 * XRK-Harness posture (Codex-aligned progressive disclosure):
 * - **Platform stays thin**: standing instructions = AGENTS + rules (+ product
 *   persona). Fat dumps belong in skills / on-demand notes — not every turn.
 * - **User choice**: a one-line rule in `~/.agents/rules` or `~/.xrk/rules` (or
 *   the workspace twins) still injects; global and project are both first-class.
 * - **`.xrk/` native first** — wins on skill name clash within a layer.
 * - **Workspace convention vendors are additive**: if `.agents` / `.claude` /
 *   `.cursor/rules` / `.codex` / root `AGENTS.md` exist, **each is attempted**
 *   (content-deduped) so multi-agent tools can share one repo.
 * - **`.agents/context/**` (home + workspace)**: not standing-injected —
 *   progressive (skill / AGENTS pointers). Fingerprint must not track it.
 * - **`.agents/skills` (home + workspace)**: standing catalog **names only** →
 *   `skill_search` / `skill` body (same PD as product-home skills).
 * - **Home `~/.cursor/**`**: never injected (Cursor IDE maintainer tree).
 * - **Workspace `{root}/.cursor/rules/**`**: injected for manager/user seats when
 *   present (`xrk-inject: false` opts out); skipped for `subagent` / `minimal`.
 * - **Two home axes (do not conflate)**:
 *   - **Product home** `{XRK_HOME}` / `~/.xrk` — relocatable; many may exist
 *     on one machine (smoke, Desktop, plugins). Gate: `includeUserHome` /
 *     `homeProductStanding`.
 *   - **Industry home** `~/.agents` · `~/.claude` · `~/.codex` — always OS
 *     home; **never** remapped by `XRK_HOME`. Gate: `includeUserHomeSkills` /
 *     `homeConvention`. Same posture as “no home `~/.cursor`, yes workspace
 *     `.cursor/rules`”.
 * - **Skills catalog**: workspace + (optional) product-home skills + industry
 *   home skills. Hermetic tests set `includeUserHomeSkills: false` and/or a
 *   fake `homeDir`.
 */

/** Which convention paths to scan under one base directory (home or workspace). */
export interface ConventionInjectProfile {
  /** `{base}/.codex/AGENTS.md` */
  readonly codexAgents: boolean;
  /** `{base}/CODEX.md` — workspace only (not home). */
  readonly codexRootMd: boolean;
  /** `{base}/.claude/CLAUDE.md` + `.claude/rules/**` */
  readonly claude: boolean;
  /** `{base}/.agents/AGENTS.md` + rules (not `context/` — that is skill-on-demand) */
  readonly agents: boolean;
  /** `{base}/.cursor/rules/**` — **never** on home; workspace only. */
  readonly cursorRules: boolean;
  /** `{base}/.github/copilot-instructions.md` + instructions/** — workspace only. */
  readonly github: boolean;
}

/** Global layer (`~/*`) — cross-project persona. No Cursor maintainer paths. */
export const HOME_CONVENTION_INJECT: ConventionInjectProfile = {
  codexAgents: true,
  codexRootMd: false,
  claude: true,
  agents: true,
  cursorRules: false,
  github: false,
};

/** Workspace layer (`{root}/*`) — project overlay; includes project `.cursor/rules`. */
export const WORKSPACE_CONVENTION_INJECT: ConventionInjectProfile = {
  codexAgents: true,
  codexRootMd: true,
  claude: true,
  agents: true,
  cursorRules: true,
  github: true,
};

/** XRK-native vendor priority — lower index wins on name clash (within the same layer). */
export const SKILL_VENDOR_PRIORITY = [
  ".xrk/skills",
  ".agents/skills",
  ".cursor/skills",
  ".claude/skills",
  ".codex/skills",
] as const;

/**
 * Industry Agent skill roots under **OS home** (never remapped by `XRK_HOME`).
 * No `.xrk/skills` (product) and no `.cursor/skills` (IDE maintainer tree).
 */
export const HOME_CONVENTION_SKILL_REL_DIRS = [
  ".agents/skills",
  ".claude/skills",
  ".codex/skills",
] as const;

/**
 * @deprecated Prefer {@link HOME_CONVENTION_SKILL_REL_DIRS} + product
 * `{XRK_HOME}/skills` via {@link resolveUserProductHome}. Kept as the union
 * for legacy `resolveSkillDirs` home scans.
 */
export const USER_HOME_SKILL_REL_DIRS = [
  ".xrk/skills",
  ...HOME_CONVENTION_SKILL_REL_DIRS,
] as const;

/** Product skills under workspace (always with workspace product standing). */
export const WORKSPACE_PRODUCT_SKILL_REL_DIRS = [".xrk/skills"] as const;

/**
 * Convention vendor skills under workspace (gated by
 * {@link StandingCatalogSkillDirOptions.includeWorkspaceConvention}).
 */
export const WORKSPACE_CONVENTION_SKILL_REL_DIRS = [
  ".agents/skills",
  ".cursor/skills",
  ".claude/skills",
  ".codex/skills",
] as const;

/** Relative skill roots under workspace — standing catalog + `skill` tool. */
export const WORKSPACE_SKILL_REL_DIRS = [
  ...WORKSPACE_PRODUCT_SKILL_REL_DIRS,
  ...WORKSPACE_CONVENTION_SKILL_REL_DIRS,
] as readonly string[];

/**
 * Workspace fingerprint markers that belong to convention vendors only
 * (skipped when Settings `workspaceConvention` is off).
 */
export const WORKSPACE_CONVENTION_FINGERPRINT_MARKERS = [
  ".agents/AGENTS.md",
  ".agents/rules",
  ".claude/CLAUDE.md",
  ".codex/AGENTS.md",
  ".cursor/rules",
  "CODEX.md",
  ".github/copilot-instructions.md",
  ".github/instructions",
] as const;

/**
 * Home-layer fingerprint markers under the OS user home (stat-only).
 * Product `.xrk/*` markers are resolved separately via {@link resolveUserProductHome}.
 *
 * **Not listed:** `.agents/context` — progressive disclosure (not standing-
 * injected). Fingerprinting it would rewrite durable instructions whenever
 * the user edited on-demand notes.
 */
export const HOME_OS_INSTRUCTION_FINGERPRINT_MARKERS = [
  ".agents/AGENTS.md",
  ".agents/rules",
  ".claude/CLAUDE.md",
  ".codex/AGENTS.md",
  /** Manager-only ledger (`audience=user`); fingerprint always tracked. */
  "XRK.md",
] as const;

/** Standing files under the global product home (`XRK_HOME` / `~/.xrk`). */
export const HOME_PRODUCT_INSTRUCTION_FINGERPRINT_MARKERS = [
  "AGENTS.md",
  "SOUL.md",
  "USER.md",
  "IDENTITY.md",
  "TOOLS.md",
  "assistant.md",
  "rules.md",
  /** Folder of md/mdc — same posture as `~/.agents/rules`. */
  "rules",
  "context",
  "subagents.md",
  /** Manager / 向日葵 ledger (audience=user only at inject time). */
  "XRK.md",
] as const;

/**
 * Workspace-relative home-shaped markers (includes `.xrk/*` under the workspace root).
 * Do not use against OS home when `XRK_HOME` may differ from `~/.xrk`.
 */
export const HOME_INSTRUCTION_FINGERPRINT_MARKERS = [
  ".xrk/AGENTS.md",
  ".xrk/SOUL.md",
  ".xrk/USER.md",
  ".xrk/IDENTITY.md",
  ".xrk/TOOLS.md",
  ".xrk/assistant.md",
  ".xrk/rules.md",
  ".xrk/rules",
  ".xrk/context",
  ".xrk/subagents.md",
  ".xrk/XRK.md",
  ...HOME_OS_INSTRUCTION_FINGERPRINT_MARKERS,
] as const;

export const WORKSPACE_INSTRUCTION_FINGERPRINT_MARKERS = [
  ...HOME_INSTRUCTION_FINGERPRINT_MARKERS,
  ".cursor/rules",
  "CODEX.md",
  /** Manager-only project ledger (`audience=user`). */
  "XRK.md",
  ".github/copilot-instructions.md",
  ".github/instructions",
  "AGENTS.md",
  "CLAUDE.md",
  "assistant.md",
  "rules.md",
  "subagents.md",
] as const;
