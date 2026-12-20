/**
 * InjectProfile — how much standing handbook / convention enters durable inject.
 * Badge owns tools; this owns context weight (0.9 寸土寸金).
 *
 * - company: full product standing + conventions (coding / 向日葵 managers)
 * - seat: workspace + seat handbook only (干员 / delegated — no ~/.xrk encyclopedia)
 * - sandbox-thin / sandbox-zero: outsource desk as an **independent company** —
 *   desk `{ws}/.xrk` + `{ws}/.agents`; never company product-home `{XRK_HOME}`
 *   standing, manager ledger, or 干员 seat catalogs. thin also keeps OS-home
 *   `~/.agents` (never remapped by `XRK_HOME`) + desk skill catalog; zero is
 *   truly lean — no home convention, no skill-catalog durable inject.
 */

export const INJECT_PROFILE_IDS = [
  "company",
  "seat",
  "sandbox-thin",
  "sandbox-zero",
] as const;

export type InjectProfileId = (typeof INJECT_PROFILE_IDS)[number];

export function parseInjectProfileId(
  raw: unknown,
  fallback: InjectProfileId = "company",
): InjectProfileId {
  if (typeof raw !== "string") return fallback;
  const id = raw.trim() as InjectProfileId;
  return (INJECT_PROFILE_IDS as readonly string[]).includes(id) ? id : fallback;
}

/** Map legacy audience + optional explicit profile. Explicit profile wins. */
export function resolveInjectProfile(input: {
  readonly injectProfile?: InjectProfileId;
  readonly audience?: "user" | "subagent" | "minimal";
}): InjectProfileId {
  if (input.injectProfile) return input.injectProfile;
  if (input.audience === "subagent" || input.audience === "minimal") {
    return "seat";
  }
  return "company";
}

export interface InjectProfilePolicy {
  readonly id: InjectProfileId;
  /** `~/.xrk` AGENTS/SOUL/… */
  readonly homeProductStanding: boolean;
  /** `~/.agents` · `~/.claude` · `~/.codex` */
  readonly homeConvention: boolean;
  /** Manager ledger XRK.md (home + workspace) */
  readonly managerLedger: boolean;
  /** Workspace vendor conventions (.agents / .claude / …) */
  readonly workspaceConvention: boolean;
  /** `{workspace}/.cursor/rules` */
  readonly cursorRules: boolean;
  /** `{workspace}/.xrk` standing */
  readonly workspaceProductStanding: boolean;
  /** Root AGENTS.md / CLAUDE.md */
  readonly rootAgents: boolean;
  /** Standing skill-catalog durable inject */
  readonly skillCatalog: boolean;
}

/** True when the profile is an outsource / channel sandbox. */
export function isSandboxInjectProfile(id: InjectProfileId): boolean {
  return id === "sandbox-thin" || id === "sandbox-zero";
}

export function injectProfilePolicy(
  id: InjectProfileId,
): InjectProfilePolicy {
  switch (id) {
    case "sandbox-zero":
      return {
        id,
        // Independent company: no organic-company ~/.xrk handbook.
        homeProductStanding: false,
        // "Zero" = no home convention either (matches UI「零 — 不灌站立」).
        homeConvention: false,
        managerLedger: false,
        // Desk = this outsource company's workspace (only if user wrote files).
        workspaceConvention: true,
        cursorRules: true,
        workspaceProductStanding: true,
        rootAgents: true,
        skillCatalog: false,
      };
    case "sandbox-thin":
      return {
        id,
        homeProductStanding: false,
        homeConvention: true,
        managerLedger: false,
        workspaceConvention: true,
        cursorRules: true,
        workspaceProductStanding: true,
        rootAgents: true,
        // Desk + industry-home skills; skips company `{XRK_HOME}/skills`.
        skillCatalog: true,
      };
    case "seat":
      return {
        id,
        homeProductStanding: false,
        homeConvention: false,
        managerLedger: false,
        workspaceConvention: true,
        cursorRules: false,
        workspaceProductStanding: true,
        rootAgents: true,
        skillCatalog: true,
      };
    case "company":
    default:
      return {
        id: "company",
        homeProductStanding: true,
        homeConvention: true,
        managerLedger: true,
        workspaceConvention: true,
        cursorRules: true,
        workspaceProductStanding: true,
        rootAgents: true,
        skillCatalog: true,
      };
  }
}
