/**
 * Session-scoped inject documents for skill.list / skill.read — the same
 * turn-start fragments Host actually injects (authority · capability · posture ·
 * boss · seat · collab · curated-memory), so the Inject catalog stays honest.
 */

import path from "node:path";
import {
  createInstructionAuthorityRegistry,
} from "@xrkseek/workspace";
import {
  createLayeredCuratedMemoryStore,
  formatCuratedMemoryLiveBody,
  scopedCuratedMemoryPromptText,
} from "@xrkseek/exec-memory";
import type { FaceRuntime } from "./context.js";
import { sessionSeatMemberId } from "./agent-home-boundary.js";
import {
  formatBossStatusInjectBody,
  isBossStatusAudienceSession,
  readBossStatusFields,
} from "./boss-status-broadcast.js";
import { formatCollabBoard } from "./collab-board.js";
import { formatSeatIdentity } from "./seat-identity.js";
import { formatSessionCapability } from "./session-capability.js";
import { formatSessionLanes } from "./session-lanes.js";
import { formatSessionPosture } from "./session-posture.js";
import { readSeatTitles, readUiLocalePreference } from "./seat-titles.js";
import { isChannelWorkspaceId } from "./channel-workspace.js";
import type {
  InjectDocumentEntry,
  InjectDocumentKind,
} from "./skill-documents.js";

/** Logical path for the turn-start `<instruction_authority>` fragment. */
export const SESSION_AUTHORITY_PATH = "session://instruction-authority";

/** Logical path for the turn-start `<session_capability>` fragment. */
export const SESSION_CAPABILITY_PATH = "session://capability";

/** Logical path for the turn-start `<session_posture>` fragment. */
export const SESSION_POSTURE_PATH = "session://posture";

/** Logical path for the turn-start `<boss_status>` fragment. */
export const SESSION_BOSS_STATUS_PATH = "session://boss-status";

/** Logical path for the turn-start `<seat_identity>` fragment. */
export const SESSION_SEAT_IDENTITY_PATH = "session://seat-identity";

/** Logical path for the turn-start collab board fragment. */
export const SESSION_COLLAB_PATH = "session://collab-board";

/** Logical path for the turn-start `<session_lanes>` fragment. */
export const SESSION_LANES_PATH = "session://lanes";

/**
 * Logical path for curated-memory runtime inject (policy + freeze body that
 * Host actually registers; live fragment status). Not a fake empty-zone census.
 */
export const SESSION_MEMORY_PATH = "session://memory";

const instructionAuthorityRegistry = createInstructionAuthorityRegistry();

function wrapAuthority(body: string): string {
  return `<instruction_authority>\n${body}\n</instruction_authority>`;
}

function wrapCapability(body: string): string {
  return `<session_capability>\n${body}\n</session_capability>`;
}

function wrapPosture(body: string): string {
  return `<session_posture>\n${body}\n</session_posture>`;
}

function wrapBoss(body: string): string {
  return `<boss_status>\n${body}\n</boss_status>`;
}

function wrapSeat(body: string): string {
  return `<seat_identity>\n${body}\n</seat_identity>`;
}

function wrapLanes(body: string): string {
  return `<session_lanes>\n${body}\n</session_lanes>`;
}

function entry(
  path: string,
  kind: InjectDocumentKind,
  content: string,
  /** Override when catalog chrome ≠ billable prompt chars (e.g. memory ledger). */
  billableChars?: number,
): InjectDocumentEntry {
  return {
    path,
    layer: "session",
    kind,
    bytes: billableChars ?? content.length,
  };
}

function formatBossStatusDocument(
  runtime: FaceRuntime,
  sessionId: string,
): string {
  if (!isBossStatusAudienceSession(runtime, sessionId)) return "";
  const presenceUser = runtime.settingsNamespaces.view("ui-presence")
    .value as Record<string, unknown>;
  const localeUser = runtime.settingsNamespaces.view("locale")
    .value as Record<string, unknown>;
  const fields = readBossStatusFields(presenceUser);
  const titles = readSeatTitles(
    presenceUser,
    readUiLocalePreference(localeUser),
  );
  return formatBossStatusInjectBody(fields, titles);
}

/**
 * List live session inject fragments for this session.
 * Order matches Host turn-start priority (high → low).
 */
export function listSessionInjectDocuments(
  runtime: FaceRuntime,
  sessionId: string,
): readonly InjectDocumentEntry[] {
  const out: InjectDocumentEntry[] = [];
  const authority = instructionAuthorityRegistry.formatCard();
  if (authority.trim()) {
    out.push(
      entry(
        SESSION_AUTHORITY_PATH,
        "instruction-authority",
        wrapAuthority(authority),
      ),
    );
  }
  const capability = formatSessionCapability(runtime, sessionId);
  if (capability) {
    out.push(
      entry(
        SESSION_CAPABILITY_PATH,
        "session-capability",
        wrapCapability(capability),
      ),
    );
  }
  const posture = formatSessionPosture(runtime, sessionId);
  if (posture) {
    out.push(
      entry(SESSION_POSTURE_PATH, "session-posture", wrapPosture(posture)),
    );
  }
  // Priority order: posture (8.5) → lanes (8.25) → boss (8.2) → seat → collab (8).
  const lanes = formatSessionLanes(runtime, sessionId);
  if (lanes) {
    out.push(entry(SESSION_LANES_PATH, "session-lanes", wrapLanes(lanes)));
  }
  const boss = formatBossStatusDocument(runtime, sessionId);
  if (boss) {
    out.push(
      entry(SESSION_BOSS_STATUS_PATH, "boss-status", wrapBoss(boss)),
    );
  }
  const seat = formatSeatIdentity(runtime, sessionId);
  if (seat) {
    out.push(
      entry(SESSION_SEAT_IDENTITY_PATH, "seat-identity", wrapSeat(seat)),
    );
  }
  const board = formatCollabBoard(runtime, sessionId);
  if (board) {
    out.push(
      entry(
        SESSION_COLLAB_PATH,
        "collab-board",
        `<external_collab_board>${board}</external_collab_board>`,
      ),
    );
  }
  const memory = formatSessionMemoryDocument(runtime, sessionId);
  if (memory) {
    out.push(
      entry(
        SESSION_MEMORY_PATH,
        "session-memory",
        memory.content,
        memory.billableChars,
      ),
    );
  }
  return out;
}

/** How many entry titles to peek when a zone actually has rows. */
const MEMORY_TITLE_PEEK = 12;

function formatEntryTitles(ids: readonly string[]): string {
  const clip = (s: string) => {
    const one = s.replace(/\s+/g, " ").trim();
    return one.length > 48 ? `${one.slice(0, 48)}…` : one;
  };
  const shown = ids.slice(0, MEMORY_TITLE_PEEK).map(clip);
  const more = ids.length - shown.length;
  return shown.join(", ") + (more > 0 ? ` (+${more})` : "");
}

type SessionMemoryDocument = {
  readonly content: string;
  /** Chars Host actually puts on the prompt (policy + freeze + live if emitting). */
  readonly billableChars: number;
};

/**
 * Inject-catalog card for curated memory — `bytes` = billable prompt chars only.
 * Catalog chrome / zone inventory are not counted as inject cost.
 * Tool schema for `memory` belongs on Runtime, not here.
 */
function formatSessionMemoryDocument(
  runtime: FaceRuntime,
  sessionId: string,
): SessionMemoryDocument | undefined {
  const memNs = runtime.settingsNamespaces.view("curated-memory")
    .value as Record<string, unknown>;
  if (memNs.enabled === false) return undefined;

  const workspaceId = runtime.workspaces.workspaceIdOf(sessionId);
  const wsRow = workspaceId ? runtime.workspaces.get(workspaceId) : undefined;
  const channelIsolated = Boolean(
    workspaceId && isChannelWorkspaceId(workspaceId, wsRow?.kind),
  );
  const treeRoot =
    runtime.subagents.humanFacingSessionId(sessionId) ?? sessionId;
  const agentId = channelIsolated
    ? undefined
    : sessionSeatMemberId(runtime, sessionId);
  const presenceUser = runtime.settingsNamespaces.view("ui-presence")
    .value as Record<string, unknown>;
  const localeUser = runtime.settingsNamespaces.view("locale")
    .value as Record<string, unknown>;
  const titles = readSeatTitles(
    presenceUser,
    readUiLocalePreference(localeUser),
  );
  const limits = {
    ...(typeof memNs.memoryLimit === "number"
      ? { memory: memNs.memoryLimit }
      : {}),
    ...(typeof memNs.userLimit === "number" ? { user: memNs.userLimit } : {}),
  };
  const deskPath = wsRow?.path?.trim();
  const layered = createLayeredCuratedMemoryStore({
    sessionId: treeRoot,
    ...(workspaceId ? { workspaceId } : {}),
    ...(agentId ? { agentId } : {}),
    defaultScope: agentId ? "agent" : "session",
    agentLabel: titles.agent,
    ...(Object.keys(limits).length > 0 ? { limits } : {}),
    ...(channelIsolated
      ? {
          excludeScopes: ["global", "agent"] as const,
          ...(deskPath
            ? { memoryRoot: path.join(deskPath, ".xrk", "memories") }
            : {}),
        }
      : {}),
  });

  const scopes = layered.layers.map((l) => l.scope);
  const policy = scopedCuratedMemoryPromptText(
    titles.agent,
    scopes.filter(
      (s): s is "global" | "workspace" | "session" | "agent" =>
        s === "global" ||
        s === "workspace" ||
        s === "session" ||
        s === "agent",
    ),
  );
  const freeze = layered.frozenSystemBlock().trim();
  const live = (layered.liveSystemBlock?.() ?? layered.frozenSystemBlock()).trim();
  const liveWouldEmit = live.length > 0 && live !== freeze;
  const liveBody = liveWouldEmit ? formatCuratedMemoryLiveBody(layered) : "";
  const billableChars =
    policy.length + freeze.length + (liveWouldEmit ? liveBody.length : 0);

  const lines: string[] = [
    `<session_memory billable_chars=${billableChars}>`,
    `seat: treeRoot=${treeRoot}` +
      (workspaceId ? ` · workspace=${workspaceId}` : "") +
      (agentId ? ` · agent=${agentId}` : " · agent=(none)") +
      ` · defaultWrite=${layered.defaultScope}` +
      (channelIsolated ? " · channelIsolated" : ""),
    "",
    "## billable (Host prompt — counted in Inject bytes)",
    `# standing curated-memory-policy · ${policy.length} chars`,
    policy,
    "",
  ];

  if (freeze) {
    lines.push(
      `# standing curated-memory freeze · ${freeze.length} chars`,
      freeze,
      "",
    );
  } else {
    lines.push("# standing curated-memory freeze · 0 chars (omitted)", "");
  }

  if (liveWouldEmit) {
    lines.push(
      `# turn fragment external_curated_memory · ${liveBody.length} chars`,
      `<external_curated_memory>`,
      liveBody,
      `</external_curated_memory>`,
      "",
    );
  } else {
    lines.push(
      `# turn fragment external_curated_memory · idle (not emitted)`,
      "",
    );
  }

  lines.push("## inventory (not prompt text — zone open map only)");
  lines.push(
    `zones: ${scopes.join(" · ")} (defaultWrite=${layered.defaultScope})`,
  );
  for (const layer of layered.layers) {
    const memIds = layer.store.listEntries("memory");
    const userIds = layer.store.listEntries("user");
    const mem = Array.isArray(memIds) ? memIds : [];
    const user = Array.isArray(userIds) ? userIds : [];
    const mark =
      layer.scope === layered.defaultScope ? " ← default write" : "";
    lines.push(
      `  ${layer.scope}: MEMORY ${mem.length} · USER ${user.length}${mark}`,
    );
    if (mem.length > 0) {
      lines.push(`    MEMORY titles: ${formatEntryTitles(mem)}`);
    }
    if (user.length > 0) {
      lines.push(`    USER titles: ${formatEntryTitles(user)}`);
    }
  }

  const snap = runtime.curatedMemoryConsolidate;
  if (snap && snap.sessionId === sessionId) {
    lines.push(
      `last consolidate: phase1 +${snap.phase1Written}, phase2=${snap.phase2}` +
        (snap.phase2Written ? ` +${snap.phase2Written}` : "") +
        (snap.skipped ? ` (skipped: ${snap.skipped})` : "") +
        (snap.providerKind ? ` · provider=${snap.providerKind}` : ""),
    );
  }
  lines.push(
    "note: `memory` tool schema cost is on Runtime · mutate hits disk; live fragment only when freeze moves.",
  );
  lines.push("</session_memory>");
  return { content: lines.join("\n"), billableChars };
}

/**
 * Read one session inject document by logical path.
 * @returns undefined when path is unknown or the fragment is empty for this session.
 */
export function readSessionInjectDocument(
  runtime: FaceRuntime,
  sessionId: string,
  logicalPath: string,
): { readonly path: string; readonly content: string } | undefined {
  if (logicalPath === SESSION_AUTHORITY_PATH) {
    const body = instructionAuthorityRegistry.formatCard();
    if (!body.trim()) return undefined;
    return { path: SESSION_AUTHORITY_PATH, content: wrapAuthority(body) };
  }
  if (logicalPath === SESSION_CAPABILITY_PATH) {
    const body = formatSessionCapability(runtime, sessionId);
    if (!body) return undefined;
    return { path: SESSION_CAPABILITY_PATH, content: wrapCapability(body) };
  }
  if (logicalPath === SESSION_POSTURE_PATH) {
    const body = formatSessionPosture(runtime, sessionId);
    if (!body) return undefined;
    return { path: SESSION_POSTURE_PATH, content: wrapPosture(body) };
  }
  if (logicalPath === SESSION_BOSS_STATUS_PATH) {
    const body = formatBossStatusDocument(runtime, sessionId);
    if (!body) return undefined;
    return { path: SESSION_BOSS_STATUS_PATH, content: wrapBoss(body) };
  }
  if (logicalPath === SESSION_SEAT_IDENTITY_PATH) {
    const body = formatSeatIdentity(runtime, sessionId);
    if (!body) return undefined;
    return { path: SESSION_SEAT_IDENTITY_PATH, content: wrapSeat(body) };
  }
  if (logicalPath === SESSION_COLLAB_PATH) {
    const body = formatCollabBoard(runtime, sessionId);
    if (!body) return undefined;
    return {
      path: SESSION_COLLAB_PATH,
      content: `<external_collab_board>${body}</external_collab_board>`,
    };
  }
  if (logicalPath === SESSION_LANES_PATH) {
    const body = formatSessionLanes(runtime, sessionId);
    if (!body) return undefined;
    return { path: SESSION_LANES_PATH, content: wrapLanes(body) };
  }
  if (logicalPath === SESSION_MEMORY_PATH) {
    const body = formatSessionMemoryDocument(runtime, sessionId);
    if (!body) return undefined;
    return { path: SESSION_MEMORY_PATH, content: body.content };
  }
  return undefined;
}
