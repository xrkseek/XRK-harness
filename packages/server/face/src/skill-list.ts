/**
 * skill.list — Face RPC over standing catalog roots
 * (`standingCatalogSkillDirCandidates`: product-home `{XRK_HOME}/skills` +
 * workspace vendors; optional other home vendors). Same roots as inject
 * catalog and the `skill` tool.
 * Also lists standing inject documents (AGENTS.md · …) and the session cwd label.
 * Missing roots are skipped; nothing is created.
 */

import path from "node:path";
import type { FaceRuntime } from "./context.js";
import type { FaceRpcResult } from "./types.js";
import {
  listSkillsFromWorkspace,
  listStandingCatalogSkills,
  type SkillSummary,
} from "@xrkseek/workspace";
import {
  classifySkillSource,
  type SkillListSource,
} from "./skill-source.js";
import {
  listInjectDocuments,
  type InjectDocumentEntry,
} from "./skill-documents.js";
import { listSessionInjectDocuments } from "./session-inject-documents.js";
import { resolveSessionCwd } from "./session-cwd.js";
import { resolveSessionInjectProfile } from "./resolve-inject-profile.js";
import { standingCatalogOptionsForInjectProfile } from "./skill-standing-options.js";
import { resolveAgentPresetProfile } from "./presets-catalog.js";
import { effectiveSessionAgentPreset } from "./session-agent-preset.js";
import { readWorkspaceInjectConvention } from "./workspace-inject-settings.js";

export type SkillEntry = Pick<
  SkillSummary,
  "name" | "description" | "whenToUse" | "modelInvocable" | "userInvocable"
> & {
  readonly source: SkillListSource;
};

/** Workspace label carried on catalog responses (no secrets). */
export interface SkillListWorkspace {
  /** Absolute session / Host cwd used for the scan. */
  readonly cwd: string;
  /** Basename of cwd for UI chrome. */
  readonly label: string;
}

/**
 * Prompt-text context ledger for Inject (never tool schemas — those are Runtime).
 * Categories partition `documents[].bytes`.
 */
export interface SkillListContextCost {
  /** Sum of every inject document's billable bytes. */
  readonly totalChars: number;
  /** Turn-start `session://*` fragments (capability · seat · memory · …). */
  readonly sessionTurnChars: number;
  /** Standing workspace / home instruction files. */
  readonly standingChars: number;
  /** `skills://catalog` standing XML (skill bodies stay off until `skill` tool). */
  readonly skillCatalogChars: number;
}

/** skill.list response value. */
export interface SkillListValue {
  readonly skills: readonly SkillEntry[];
  readonly workspace: SkillListWorkspace;
  readonly documents: readonly InjectDocumentEntry[];
  readonly contextCost: SkillListContextCost;
}

function injectContextCost(
  documents: readonly InjectDocumentEntry[],
): SkillListContextCost {
  let sessionTurnChars = 0;
  let standingChars = 0;
  let skillCatalogChars = 0;
  for (const doc of documents) {
    if (doc.kind === "skill-catalog" || doc.path === "skills://catalog") {
      skillCatalogChars += doc.bytes;
    } else if (doc.layer === "session") {
      sessionTurnChars += doc.bytes;
    } else {
      standingChars += doc.bytes;
    }
  }
  return {
    totalChars: sessionTurnChars + standingChars + skillCatalogChars,
    sessionTurnChars,
    standingChars,
    skillCatalogChars,
  };
}

export { listSkillsFromWorkspace };
export type { SkillListSource, SkillListLayer, SkillListVendor } from "./skill-source.js";
export type { InjectDocumentEntry, InjectDocumentLayer } from "./skill-documents.js";

function toEntry(skill: SkillSummary, workspaceRoot: string): SkillEntry {
  return {
    name: skill.name,
    description: skill.description,
    ...(skill.whenToUse ? { whenToUse: skill.whenToUse } : {}),
    modelInvocable: skill.modelInvocable,
    userInvocable: skill.userInvocable,
    source: classifySkillSource(skill.directory, workspaceRoot),
  };
}

function workspaceLabel(cwd: string): SkillListWorkspace {
  const resolved = path.resolve(cwd);
  return {
    cwd: resolved,
    label: path.basename(resolved) || resolved,
  };
}

export async function skillList(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<SkillListValue>> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "sessionId required" },
    };
  }
  const sessionId = String(
    (payload as Record<string, unknown>).sessionId ?? "",
  ).trim();
  if (!sessionId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "sessionId required" },
    };
  }
  const root = path.resolve(resolveSessionCwd(runtime, sessionId));
  const injectProfile = resolveSessionInjectProfile(runtime, sessionId);
  const convention = readWorkspaceInjectConvention(runtime.settingsNamespaces);
  const catalogOpts = standingCatalogOptionsForInjectProfile(root, injectProfile, {
    homeVendors: convention.homeVendors,
    workspaceVendors: convention.workspaceVendors,
    ...(convention.extraStandingRoots.length > 0
      ? { extraStandingRoots: convention.extraStandingRoots }
      : {}),
    ...(convention.extraWorkspaceRoots.length > 0
      ? { extraWorkspaceRoots: convention.extraWorkspaceRoots }
      : {}),
  });
  const { skillCatalogEnabled, ...listOpts } = catalogOpts;
  // Inject catalog only when the badge mounts skill tools (Host skillTools).
  // Slash / Skills panel still lists `skills` for user invocation.
  const skillToolsOn = resolveAgentPresetProfile(
    effectiveSessionAgentPreset(runtime, sessionId),
  ).tools.skill;
  const skillCatalogOn = skillCatalogEnabled && skillToolsOn;
  const [skills, standing] = await Promise.all([
    // skillCatalogEnabled off (e.g. sandbox-zero): the model-facing list is
    // off too — the durable inject gate alone was not enough.
    skillCatalogEnabled
      ? listStandingCatalogSkills(listOpts).then((rows) =>
          rows.map((s) => toEntry(s, root)),
        )
      : Promise.resolve([] as SkillEntry[]),
    listInjectDocuments(root, {
      injectProfile,
      skillCatalog: skillCatalogOn,
      homeVendors: convention.homeVendors,
      workspaceVendors: convention.workspaceVendors,
      ...(convention.extraStandingRoots.length > 0
        ? { extraStandingRoots: convention.extraStandingRoots }
        : {}),
      ...(convention.extraWorkspaceRoots.length > 0
        ? { extraWorkspaceRoots: convention.extraWorkspaceRoots }
        : {}),
      ...(convention.maxChars !== undefined
        ? { maxChars: convention.maxChars }
        : {}),
    }),
  ]);
  // Session turn-start fragments first so badge / permission are visible.
  const documents = [
    ...listSessionInjectDocuments(runtime, sessionId),
    ...standing,
  ];
  return {
    ok: true,
    value: {
      skills,
      workspace: workspaceLabel(root),
      documents,
      contextCost: injectContextCost(documents),
    },
  };
}
