/**
 * Face U2 workspace surface — real `@xrkseek/workspace` inject + product dir inventory.
 * No fake empty trees; path stays under workspaceRoot.
 */

import { access, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { readSessionEvents } from "@xrkseek/core-session";
import {
  resolveWorkspaceInject,
} from "@xrkseek/workspace";
import type { FaceRuntime } from "./context.js";
import type { FaceRpcResult } from "./types.js";
import { resolveSessionCwd } from "./session-cwd.js";
import { canOpenNativePath } from "./host-open-path.js";
import { fullyQualified } from "./host-directory.js";
import { persistWorkspaceDoc } from "./workspace-store.js";
import { sessionCancel } from "./handlers/session.js";
import { killLiveSessionJobs } from "./handlers/job.js";
import { collectArchiveActivity } from "./session-archive-activity.js";
import {
  archiveDelegatedDescendants,
  unarchiveDelegatedDescendants,
} from "./session-subtree.js";
import { isBuiltInChannelId } from "./im-workspace.js";
import { XIANGYANG_WORKSPACE_ID } from "./xiangyang-workspace.js";
import { resolveImGatewayWired } from "./process-channels.js";
import { ensureImWorkspace } from "./im-workspace-ensure.js";
import {
  ensureChannelSeeds,
  isProductVisibleChannelRow,
} from "./channel-workspace-ensure.js";
import {
  deleteChannelDeploy,
  patchChannelDeploy,
  readChannelDeploy,
  writeChannelDeploy,
} from "./channel-deploy-store.js";
import {
  isChannelMintTemplateId,
  isChannelWorkspaceId,
  isProtocolChannelSeedId,
  type ChannelBridgeKind,
  type ChannelToolSurfaceId,
} from "./channel-workspace.js";
import type { InjectProfileId } from "@xrkseek/workspace";
import { persistSettingsDocument, resolveHarnessHome } from "./settings-document.js";
import { resolveSessionInjectProfile } from "./resolve-inject-profile.js";
import { resolveInheritedWornChannelId } from "./channel-predicates.js";
import { effectiveSessionAgentPreset } from "./session-agent-preset.js";
import { isToolPolicyName, parseMemberToolPolicy } from "./agent-roster-store.js";
import type { ChannelToolPolicy } from "./channel-workspace.js";
import { sanitizeOutsourceToolPolicy } from "./tool-assign-locale.js";
import {
  sanitizeExtraWritableRoot,
  sanitizeExtraWritableRoots,
} from "@xrkseek/server-config";

/**
 * Parse a desk-level extra writable roots payload: an array of absolute,
 * dedicated directories (drive / FS roots rejected — they widen nothing).
 * `[]` clears the desk whitelist.
 */
function parseExtraWritableRootsPayload(
  raw: unknown,
):
  | { readonly ok: true; readonly roots: readonly string[] }
  | { readonly ok: false; readonly message: string } {
  if (!Array.isArray(raw)) {
    return {
      ok: false,
      message: "extraWritableRoots must be an array of absolute directory paths",
    };
  }
  const bad: string[] = [];
  const entries: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") {
      bad.push(String(entry));
      continue;
    }
    if (sanitizeExtraWritableRoot(entry) === undefined) {
      bad.push(entry.trim() || "(empty)");
      continue;
    }
    entries.push(entry);
  }
  if (bad.length > 0) {
    return {
      ok: false,
      message: `extraWritableRoots: entries must be absolute dedicated directories (got ${bad.join(", ")})`,
    };
  }
  return { ok: true, roots: sanitizeExtraWritableRoots(entries) };
}

/** Channel create allows a wider allowlist than roster member caps (48). */
function parseChannelToolsPayload(raw: unknown): ChannelToolPolicy | undefined {
  const base = parseMemberToolPolicy(raw);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    if (!base) return undefined;
    return sanitizeOutsourceToolPolicy(base);
  }
  const o = raw as Record<string, unknown>;
  const mode = o.mode === "allow" || o.mode === "deny" ? o.mode : undefined;
  if (!mode || !Array.isArray(o.names)) {
    if (!base) return undefined;
    return sanitizeOutsourceToolPolicy(base);
  }
  const names = o.names
    .flatMap((n) => {
      const name = typeof n === "string" ? n.trim().toLowerCase() : "";
      return name && isToolPolicyName(name) ? [name] : [];
    })
    .slice(0, 128);
  if (names.length === 0) return undefined;
  return sanitizeOutsourceToolPolicy({ mode, names });
}
import {
  ensureOrchestrationFullAccess,
  formatPermissionStatusLabel,
  permissionSelectFromEvents,
} from "./permissions.js";
import { isOrchestrationWorkspaceId } from "./xiangyang-workspace.js";
import {
  publishWorkspaceChanged,
  withBoundMemberLook,
} from "./workspace-member-look.js";

const MAX_LIST_ENTRIES = 200;
const MAX_LIST_DEPTH = 5;
const PREVIEW_CHARS = 160;

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Workspace overlay root: `{workspaceRoot}/.xrk` (inject · local skills).
 * Not harness home — that is {@link resolveHarnessHome} / `XRK_HOME`.
 */
export function resolveWorkspaceOverlayDir(root: string): string {
  return path.resolve(root, ".xrk");
}

/**
 * @deprecated Use {@link resolveWorkspaceOverlayDir}. The old name collided with
 * Face `productDir` (harness home) and caused agents to write settings into the
 * project tree.
 */
export function resolveProductDir(root: string): string {
  return resolveWorkspaceOverlayDir(root);
}

function payloadSessionId(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const sessionId = (payload as { sessionId?: unknown }).sessionId;
  return typeof sessionId === "string" && sessionId.trim()
    ? sessionId.trim()
    : undefined;
}

/** Session cwd when `sessionId` is present; else Host serve root. */
export function resolveFaceWorkspaceRoot(
  runtime: FaceRuntime,
  payload?: unknown,
): string {
  const sessionId = payloadSessionId(payload);
  if (sessionId) return resolveSessionCwd(runtime, sessionId);
  return path.resolve(runtime.workspaceRoot);
}

/** Ensure candidate resolves under root (or equals root). */
export function assertUnderRoot(root: string, candidate: string): string {
  const base = path.resolve(root);
  const abs = path.resolve(candidate);
  const rel = path.relative(base, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new PathEscapeError(`path escapes workspace root: ${candidate}`);
  }
  return abs;
}

export class PathEscapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PathEscapeError";
  }
}

export interface WorkspaceProductEntry {
  readonly path: string;
  readonly kind: "file" | "dir";
  readonly bytes?: number;
}

export async function listProductTree(
  productDir: string,
  options?: { maxEntries?: number; maxDepth?: number },
): Promise<{
  readonly entries: WorkspaceProductEntry[];
  readonly truncated: boolean;
  readonly exists: boolean;
}> {
  const maxEntries = options?.maxEntries ?? MAX_LIST_ENTRIES;
  const maxDepth = options?.maxDepth ?? MAX_LIST_DEPTH;
  if (!(await exists(productDir))) {
    return { entries: [], truncated: false, exists: false };
  }
  const entries: WorkspaceProductEntry[] = [];
  let truncated = false;

  async function walk(dir: string, rel: string, depth: number): Promise<void> {
    if (truncated || depth > maxDepth) {
      if (depth > maxDepth) truncated = true;
      return;
    }
    const names = (await readdir(dir)).sort();
    for (const name of names) {
      if (entries.length >= maxEntries) {
        truncated = true;
        return;
      }
      const abs = path.join(dir, name);
      const childRel = rel ? `${rel}/${name}` : name;
      const s = await stat(abs);
      if (s.isDirectory()) {
        entries.push({ path: childRel.replace(/\\/g, "/"), kind: "dir" });
        await walk(abs, childRel, depth + 1);
      } else if (s.isFile()) {
        entries.push({
          path: childRel.replace(/\\/g, "/"),
          kind: "file",
          bytes: s.size,
        });
      }
    }
  }

  await walk(productDir, "", 0);
  return { entries, truncated, exists: true };
}

function blockHeading(text: string): string {
  const line = text.split(/\r?\n/, 1)[0]?.trim() ?? "";
  if (line.startsWith("## ")) return line.slice(3).trim();
  return line.slice(0, 48) || "(block)";
}

export async function workspaceDescribe(
  runtime: FaceRuntime,
  _rpcId?: string,
  payload?: unknown,
): Promise<FaceRpcResult<unknown>> {
  const root = resolveFaceWorkspaceRoot(runtime, payload);
  // Under SSH, `.xrk` / `.agents` live on the remote tree — local exists() would lie.
  if (runtime.remoteExecution) {
    const overlayDir = resolveWorkspaceOverlayDir(root);
    return {
      ok: true,
      value: {
        root,
        // productDir = legacy alias of overlayDir (`{root}/.xrk`).
        productDir: overlayDir,
        overlayDir,
        productExists: false,
        canOpenPath: false,
        agentsDir: path.join(root, ".agents"),
        agentsExists: false,
        remoteExecution: true,
      },
    };
  }
  // Wire: `overlayDir` = `{root}/.xrk`; `productDir` kept as legacy alias.
  const overlayDir = resolveWorkspaceOverlayDir(root);
  const productExists = await exists(overlayDir);
  const agentsDir = path.join(root, ".agents");
  const agentsExists = await exists(agentsDir);
  return {
    ok: true,
    value: {
      root,
      productDir: overlayDir,
      overlayDir,
      productExists,
      canOpenPath: canOpenNativePath(),
      agentsDir,
      agentsExists,
    },
  };
}

export async function workspaceListProduct(
  runtime: FaceRuntime,
  _rpcId?: string,
  payload?: unknown,
): Promise<FaceRpcResult<unknown>> {
  const root = resolveFaceWorkspaceRoot(runtime, payload);
  const overlayDir = resolveWorkspaceOverlayDir(root);
  if (runtime.remoteExecution) {
    return {
      ok: true,
      value: {
        productDir: overlayDir,
        overlayDir,
        exists: false,
        truncated: false,
        entries: [],
        remoteExecution: true,
      },
    };
  }
  try {
    assertUnderRoot(root, overlayDir);
  } catch (err) {
    return {
      ok: false,
      error: {
        code: "path-escape",
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }
  const listed = await listProductTree(overlayDir);
  return {
    ok: true,
    value: {
      productDir: overlayDir,
      overlayDir,
      exists: listed.exists,
      truncated: listed.truncated,
      entries: listed.entries,
    },
  };
}

export async function workspacePreviewInject(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : {};
  const maxChars =
    typeof p.maxChars === "number" && p.maxChars > 0 ? p.maxChars : 32_000;
  const includeText = p.includeText === true;
  const root = resolveFaceWorkspaceRoot(runtime, payload);
  const productDir = resolveWorkspaceOverlayDir(root);
  if (runtime.remoteExecution) {
    return {
      ok: true,
      value: {
        productDir,
        totalChars: 0,
        blockCount: 0,
        blocks: [],
        events: [],
        remoteExecution: true,
      },
    };
  }
  try {
    assertUnderRoot(root, productDir);
  } catch (err) {
    return {
      ok: false,
      error: {
        code: "path-escape",
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }

  const sessionId = payloadSessionId(payload);
  const displayTitle =
    typeof p.displayTitle === "string" && p.displayTitle.trim()
      ? p.displayTitle.trim()
      : (() => {
          if (!sessionId) return undefined;
          const wsId = runtime.workspaces.workspaceIdOf(sessionId);
          const title = wsId
            ? runtime.workspaces.get(wsId)?.title
            : undefined;
          return title?.trim() || undefined;
        })();
  const sessionPolicy = sessionId && runtime.store.has(sessionId)
    ? {
        badge: effectiveSessionAgentPreset(runtime, sessionId),
        permission: formatPermissionStatusLabel(
          permissionSelectFromEvents(
            readSessionEvents(runtime.store, sessionId),
          ).currentValue,
        ),
      }
    : undefined;

  // Preview must match the runtime: channel desks preview under their
  // DeployManifest injectProfile (not company standing), and sandbox profiles
  // see only the industry `~/.agents` home convention.
  const previewProfile: InjectProfileId | undefined = sessionId
    ? resolveSessionInjectProfile(runtime, sessionId)
    : (() => {
        const row = runtime.workspaces.findByPath(root);
        if (!row || !isChannelWorkspaceId(row.workspaceId, row.kind)) {
          return undefined;
        }
        return (
          readChannelDeploy(resolveHarnessHome(runtime), row.workspaceId)
            ?.injectProfile ?? "sandbox-thin"
        );
      })();
  const sandboxPreview =
    previewProfile === "sandbox-thin" || previewProfile === "sandbox-zero";

  const resolved = await resolveWorkspaceInject({
    root,
    productDir,
    maxChars,
    ...(displayTitle ? { displayTitle } : {}),
    ...(sessionPolicy ? { sessionPolicy } : {}),
    ...(previewProfile ? { injectProfile: previewProfile } : {}),
    ...(sandboxPreview ? { homeVendors: ["agents"] as const } : {}),
  });

  const blocks = resolved.blocks.map((text, index) => ({
    index,
    heading: blockHeading(text),
    chars: text.length,
    ...(includeText
      ? { preview: text.slice(0, PREVIEW_CHARS) }
      : {}),
  }));

  return {
    ok: true,
    value: {
      productDir,
      totalChars: resolved.blocks.reduce((n, b) => n + b.length, 0),
      blockCount: blocks.length,
      blocks,
      events: resolved.events,
    },
  };
}

/**
 * Face `workspace.list` — registry of workspaces + archived sessions.
 */
export async function workspaceListFace(
  runtime: FaceRuntime,
): Promise<FaceRpcResult<unknown>> {
  const gateway = resolveImGatewayWired();
  // Create ws_im only when a real gateway is connected (not on Face boot).
  if (gateway !== "bridge") {
    await ensureImWorkspace(runtime);
  }
  // Protocol deploy JSON + product fixtures (coding default · 施工员 · 外包三桌).
  // Still does not boot-mint A2A/ACP/轻工具面 protocol reserves.
  await ensureChannelSeeds(runtime);
  const refreshed = runtime.workspaces.list(runtime.store.list());
  // Protocol reserves (IM/A2A/ACP/light) stay out of the product sidebar until
  // used (sessions) or IM gateway is live. Product outsource seeds are listed.

  const { withBoundMemberLook } = await import("./workspace-member-look.js");
  const items = refreshed.items
    .filter((row) =>
      isProductVisibleChannelRow({
        workspaceId: row.workspaceId,
        sessionIds: row.sessionIds,
        gateway,
      }),
    )
    .map((row) => withBoundMemberLook(runtime, row));
  return {
    ok: true,
    value: {
      ...refreshed,
      items,
    },
  };
}

export async function workspaceCreateFace(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : {};
  const raw = typeof p.path === "string" ? p.path.trim() : "";
  if (!raw) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "path required" },
    };
  }
  // Reject cwd/current-drive relatives (`C:`, `\work`, `./x`); accept `C:\` / UNC / POSIX abs.
  if (!fullyQualified(raw)) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: `Workspace path is not fully qualified: '${raw}'`,
      },
    };
  }
  const result = runtime.workspaces.create(raw);
  if (isBuiltInChannelId(result.workspace.workspaceId)) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: "workspace.create: reserved channel seed id — use workspace.createChannel",
      },
    };
  }
  await persistWorkspaceDoc(runtime, runtime.workspaces);
  publishWorkspaceChanged(runtime, result.workspace);
  return { ok: true, value: result };
}

/** Channel desks take sandbox inject profiles only — company/seat never leak in. */
const CHANNEL_INJECT_PROFILES = new Set<InjectProfileId>([
  "sandbox-thin",
  "sandbox-zero",
]);

const TOOL_SURFACES = new Set<ChannelToolSurfaceId>([
  "im-channel",
  "a2a-peer",
  "acp-editor",
  "opencode-compat",
  "custom",
]);

const BRIDGE_KINDS = new Set<ChannelBridgeKind>([
  "im-gateway",
  "a2a",
  "acp",
  "none",
  "custom",
]);

/**
 * Face `workspace.createChannel` — mint a user outsource sandbox (kind=channel).
 * Not an agent-home; writes DeployManifest under XRK_HOME/channel-deploys.
 */
export async function workspaceCreateChannelFace(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : {};
  const title = typeof p.title === "string" ? p.title.trim() : "";
  // Desk dir is Host-derived under `{XRK_HOME}/channel-sandboxes/` — same
  // shape as 干员 agent-homes. Callers never pick an arbitrary absolute path.
  if (typeof p.path === "string" && p.path.trim()) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message:
          "workspace.createChannel: path is not accepted — desk dir is minted under channel-sandboxes",
      },
    };
  }
  const productHome = resolveHarnessHome(runtime);
  const { mintDefaultChannelSandboxDir } = await import(
    "./channel-sandbox-home.js"
  );
  // Slug seed — not the display title. Bare "sandbox" on the rail was a
  // hole when clients omitted title; keep desk/ as folder default.
  const raw = mintDefaultChannelSandboxDir(productHome, title || "desk");
  const hangRaw = typeof p.hang === "string" ? p.hang.trim() : "coding";
  const hang =
    hangRaw === "sunflower" || hangRaw === "coding" || hangRaw === "both"
      ? hangRaw
      : "coding";
  // Default to the local light desk — not fat `custom`/Harness — so「添加外包」
  // stays a sandbox, not a second coding project.
  const surfaceRaw =
    typeof p.toolSurface === "string" ? p.toolSurface.trim() : "opencode-compat";
  const toolSurface = TOOL_SURFACES.has(surfaceRaw as ChannelToolSurfaceId)
    ? (surfaceRaw as ChannelToolSurfaceId)
    : "opencode-compat";
  const injectDefault =
    toolSurface === "opencode-compat" ? "sandbox-zero" : "sandbox-thin";
  const injectRaw =
    typeof p.injectProfile === "string" ? p.injectProfile.trim() : "";
  if (injectRaw && !CHANNEL_INJECT_PROFILES.has(injectRaw as InjectProfileId)) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message:
          "workspace.createChannel: injectProfile must be sandbox-thin | sandbox-zero",
      },
    };
  }
  const injectProfile = (injectRaw || injectDefault) as InjectProfileId;
  const bridgesIn = Array.isArray(p.bridges) ? p.bridges : ["none"];
  const bridges = bridgesIn
    .map((b) => (typeof b === "string" ? b.trim() : ""))
    .filter((b): b is ChannelBridgeKind => BRIDGE_KINDS.has(b as ChannelBridgeKind));
  const membersIn = Array.isArray(p.members) ? p.members : [];
  const members = membersIn
    .map((m) => (typeof m === "string" ? m.trim() : ""))
    .filter(Boolean);
  const toolsPolicy = parseChannelToolsPayload(p.tools);
  const templateRaw =
    typeof p.template === "string" ? p.template.trim() : "";
  const template = isChannelMintTemplateId(templateRaw)
    ? templateRaw
    : undefined;
  let extraWritableRoots: readonly string[] | undefined;
  if (p.extraWritableRoots !== undefined) {
    const parsedRoots = parseExtraWritableRootsPayload(p.extraWritableRoots);
    if (!parsedRoots.ok) {
      return {
        ok: false,
        error: { code: "invalid-payload", message: parsedRoots.message },
      };
    }
    extraWritableRoots = parsedRoots.roots;
  }
  const hit = runtime.workspaces.findByPath(raw);
  if (hit && isBuiltInChannelId(hit.workspaceId)) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: "workspace.createChannel: cannot overwrite built-in seed id",
      },
    };
  }
  if (hit && hit.kind !== "channel") {
    return {
      ok: false,
      error: {
        code: "workspace-path-conflict",
        message: `workspace.createChannel: path already belongs to a ${hit.kind ?? "project"} workspace (${hit.workspaceId})`,
      },
    };
  }
  const result = runtime.workspaces.createChannel({
    absPath: raw,
    // Prefer caller title; never publish bare folder slug "sandbox" as the label.
    title: title || "Outsource desk",
  });
  writeChannelDeploy(productHome, {
    version: 1,
    workspaceId: result.workspace.workspaceId,
    title: result.workspace.title,
    members,
    toolSurface,
    injectProfile,
    bridges: bridges.length > 0 ? bridges : ["none"],
    hang,
    ...(template ? { template } : {}),
    ...(toolsPolicy ? { tools: toolsPolicy } : {}),
    ...(extraWritableRoots && extraWritableRoots.length > 0
      ? { extraWritableRoots }
      : {}),
  });
  await persistWorkspaceDoc(runtime, runtime.workspaces);
  publishWorkspaceChanged(runtime, result.workspace);
  const workspace = withBoundMemberLook(runtime, result.workspace);
  return {
    ok: true,
    value: {
      workspace,
      created: result.created,
      deploy: readChannelDeploy(productHome, result.workspace.workspaceId),
    },
  };
}

/**
 * Face `workspace.patchChannel` — manager / UI revises DeployManifest
 * (tools allowlist · inject · hang) and optional title on a channel desk.
 * Built-in IM seed may rename but tools stay locked to im-channel profile.
 */
export async function workspacePatchChannelFace(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : {};
  const workspaceId =
    typeof p.workspaceId === "string" ? p.workspaceId.trim() : "";
  if (!workspaceId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "workspaceId required" },
    };
  }
  const row = runtime.workspaces.get(workspaceId);
  if (!row || row.kind !== "channel") {
    return {
      ok: false,
      error: {
        code: "workspace-not-found",
        message: `not a channel workspace: ${workspaceId}`,
      },
    };
  }
  const productHome = resolveHarnessHome(runtime);
  const prev = readChannelDeploy(productHome, workspaceId);
  if (!prev) {
    return {
      ok: false,
      error: {
        code: "not-found",
        message: `no DeployManifest for ${workspaceId}`,
      },
    };
  }
  // Protocol seed desks (IM / A2A / ACP / 轻工具面): title rename only.
  const isProtocolDesk = isProtocolChannelSeedId(workspaceId);
  const titleRaw = typeof p.title === "string" ? p.title.trim() : "";
  const hangRaw = typeof p.hang === "string" ? p.hang.trim() : "";
  const hang =
    hangRaw === "sunflower" || hangRaw === "coding" || hangRaw === "both"
      ? hangRaw
      : undefined;
  const injectRaw =
    typeof p.injectProfile === "string" ? p.injectProfile.trim() : "";
  if (injectRaw && !CHANNEL_INJECT_PROFILES.has(injectRaw as InjectProfileId)) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message:
          "workspace.patchChannel: injectProfile must be sandbox-thin | sandbox-zero",
      },
    };
  }
  const injectProfile = injectRaw
    ? (injectRaw as InjectProfileId)
    : undefined;
  const surfaceRaw =
    typeof p.toolSurface === "string" ? p.toolSurface.trim() : "";
  const toolSurface = TOOL_SURFACES.has(surfaceRaw as ChannelToolSurfaceId)
    ? (surfaceRaw as ChannelToolSurfaceId)
    : undefined;
  let toolsPolicy: ReturnType<typeof parseChannelToolsPayload> | null | undefined;
  if (p.tools === null) toolsPolicy = null;
  else if (p.tools !== undefined) {
    toolsPolicy = parseChannelToolsPayload(p.tools);
    if (!toolsPolicy) {
      return {
        ok: false,
        error: {
          code: "invalid-payload",
          message: 'tools needs { mode: "allow"|"deny", names: [...] } or null',
        },
      };
    }
  }
  let extraWritableRoots: readonly string[] | undefined;
  if (p.extraWritableRoots !== undefined) {
    const parsedRoots = parseExtraWritableRootsPayload(p.extraWritableRoots);
    if (!parsedRoots.ok) {
      return {
        ok: false,
        error: { code: "invalid-payload", message: parsedRoots.message },
      };
    }
    extraWritableRoots = parsedRoots.roots;
  }
  if (
    isProtocolDesk
    && (
      toolsPolicy !== undefined
      || extraWritableRoots !== undefined
      || injectProfile
      || hang
      || toolSurface
    )
  ) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message:
          "protocol desk: only title may be patched (tools/inject/hang/surface/roots locked)",
      },
    };
  }
  if (
    !titleRaw
    && toolsPolicy === undefined
    && extraWritableRoots === undefined
    && !injectProfile
    && !hang
    && !toolSurface
  ) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message:
          "pass title and/or tools / injectProfile / hang / toolSurface / extraWritableRoots",
      },
    };
  }
  if (titleRaw) {
    const renamed = runtime.workspaces.rename(workspaceId, titleRaw);
    if (!renamed) {
      return {
        ok: false,
        error: {
          code: "workspace-name-conflict",
          message: "title conflict or rename failed",
        },
      };
    }
  }
  patchChannelDeploy(productHome, workspaceId, {
    ...(toolsPolicy !== undefined ? { tools: toolsPolicy } : {}),
    ...(extraWritableRoots !== undefined ? { extraWritableRoots } : {}),
    ...(injectProfile ? { injectProfile } : {}),
    ...(hang ? { hang } : {}),
    ...(toolSurface ? { toolSurface } : {}),
    ...(titleRaw ? { title: titleRaw } : {}),
  });
  await persistWorkspaceDoc(runtime, runtime.workspaces);
  const workspace = withBoundMemberLook(
    runtime,
    runtime.workspaces.peekView(workspaceId)!,
  );
  publishWorkspaceChanged(runtime, workspace);
  const remount =
    toolsPolicy !== undefined || injectProfile !== undefined || toolSurface !== undefined;
  if (remount && runtime.invalidateAgent) {
    const targets = new Set<string>(workspace.sessionIds);
    // Worn `subagent(channel_id=…)` children (and their descendants) read the
    // desk DeployManifest too — invalidate them with the desk sessions.
    for (const link of runtime.subagents.entries()) {
      if (
        resolveInheritedWornChannelId(runtime, link.childSessionId) ===
        workspaceId
      ) {
        targets.add(link.childSessionId);
      }
    }
    for (const sessionId of targets) {
      try {
        await runtime.invalidateAgent(sessionId, { force: true });
      } catch {
        /* next turn */
      }
    }
  }
  return {
    ok: true,
    value: {
      workspace,
      deploy: readChannelDeploy(productHome, workspaceId),
    },
  };
}

export async function workspaceRenameFace(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : {};
  const workspaceId =
    typeof p.workspaceId === "string" ? p.workspaceId.trim() : "";
  const title = typeof p.title === "string" ? p.title : "";
  if (!workspaceId || !title.trim()) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: "workspaceId and non-blank title required",
      },
    };
  }
  // Only 向阳空间 keeps a fixed product title; IM may be renamed / deleted.
  if (workspaceId === XIANGYANG_WORKSPACE_ID) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: `reserved workspace ${workspaceId} cannot be renamed`,
      },
    };
  }
  const workspace = runtime.workspaces.rename(workspaceId, title);
  if (!workspace) {
    return {
      ok: false,
      error: {
        code: "workspace-not-found",
        message: `unknown workspaceId: ${workspaceId}`,
      },
    };
  }
  await persistWorkspaceDoc(runtime, runtime.workspaces);
  publishWorkspaceChanged(runtime, workspace);
  return { ok: true, value: { workspace } };
}

export async function workspaceArchiveSessionFace(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : {};
  const sessionId =
    typeof p.sessionId === "string" ? p.sessionId.trim() : "";
  if (!sessionId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "sessionId required" },
    };
  }
  const force = p.force === true;
  // Refuse while work is still burning tokens/jobs — unless the client
  // confirms with force. Idle archive stays one-shot (no confirmation tax).
  const activity = collectArchiveActivity(runtime, sessionId);
  if (activity.length > 0 && !force) {
    return {
      ok: false,
      error: {
        code: "session-active",
        message:
          "session still has running work; pass force:true to stop and archive",
        details: { sessionId, activity: [...activity] },
      },
    };
  }
  // Archive is the sidebar “put this away” path after edit-fork; stop the
  // original turn so a leftover drain does not keep writing behind the child.
  // Stop does not abort workers — but archive *is* lifecycle: delegated
  // descendants follow the parent off the hot store (forks stay independent).
  // Idle: answer after registry + flush; parent/child cancel + offload share
  // one setImmediate batch so sidebar archive is not gated on drain join.
  // Force+activity: await cancel/finalize (and child cancel) so stoppedActivity
  // stays honest before the RPC returns.
  const idle = activity.length === 0;
  // Kill jobs on the hot path for both branches (idempotent with sessionCancel).
  killLiveSessionJobs(runtime.shell, sessionId);
  if (!idle) {
    await sessionCancel(runtime, `archive-${sessionId}`, {
      sessionId,
    });
    killLiveSessionJobs(runtime.shell, sessionId);
    try {
      await runtime.onSessionFinalize?.(sessionId);
    } catch {
      /* Host Phase1 is best-effort */
    }
  }
  const descendantIds = await archiveDelegatedDescendants(runtime, sessionId, {
    offload: false,
    cancel: !idle,
  });
  const result = runtime.workspaces.archiveSession(sessionId);
  // Drop wait-yield docks now — idle cancel/offload is deferred, and a
  // reconnect baseline must not resurrect 「停止等待」 for an archived row.
  runtime.waitYield.forgetSession(sessionId);
  for (const id of descendantIds) {
    runtime.waitYield.forgetSession(id);
  }
  runtime.bus.publishHost({
    type: "host/archived-sessions-changed",
    archivedSessionIds: result.archivedSessionIds,
  });
  runtime.bus.publishHost({
    type: "host/pinned-sessions-changed",
    pinnedSessionIds: result.pinnedSessionIds,
  });
  await persistWorkspaceDoc(runtime, runtime.workspaces, { flush: true });
  const offloadIds = [sessionId, ...descendantIds];
  setImmediate(() => {
    void (async () => {
      if (idle) {
        try {
          await sessionCancel(runtime, `archive-${sessionId}`, { sessionId });
        } catch {
          /* best-effort */
        }
        try {
          await runtime.onSessionFinalize?.(sessionId);
        } catch {
          /* Host Phase1 */
        }
        for (const id of descendantIds) {
          try {
            await sessionCancel(runtime, `archive-child-${id}`, { sessionId: id });
          } catch {
            /* best-effort */
          }
          try {
            await runtime.onSessionFinalize?.(id);
          } catch {
            /* Host Phase1 */
          }
        }
      }
      for (const id of offloadIds) {
        try {
          runtime.store.offloadToArchive?.(id);
        } catch {
          /* memory stores / missing id */
        }
      }
      try {
        runtime.store.reclaimStorage?.();
      } catch {
        /* best-effort */
      }
    })();
  });
  return {
    ok: true,
    value: {
      archivedSessionIds: result.archivedSessionIds,
      pinnedSessionIds: result.pinnedSessionIds,
      ...(force && activity.length > 0 ? { stoppedActivity: activity } : {}),
    },
  };
}

export async function workspaceUnarchiveSessionFace(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : {};
  const sessionId =
    typeof p.sessionId === "string" ? p.sessionId.trim() : "";
  if (!sessionId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "sessionId required" },
    };
  }
  try {
    runtime.store.restoreFromArchive?.(sessionId);
  } catch {
    /* memory stores / missing id */
  }
  runtime.workspaces.unarchiveSession(sessionId);
  unarchiveDelegatedDescendants(runtime, sessionId);
  const archivedSessionIds = [...runtime.workspaces.list(runtime.store.list()).archivedSessionIds];
  runtime.bus.publishHost({
    type: "host/archived-sessions-changed",
    archivedSessionIds,
  });
  await persistWorkspaceDoc(runtime, runtime.workspaces, { flush: true });
  return { ok: true, value: { archivedSessionIds } };
}

export async function workspacePinSessionFace(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : {};
  const sessionId =
    typeof p.sessionId === "string" ? p.sessionId.trim() : "";
  if (!sessionId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "sessionId required" },
    };
  }
  // Pin clears archive membership — restore the log to the hot DB first.
  // Delegated children followed the parent into archive; bring them back too
  // (same as workspace.unarchiveSession), else they stay cold ghosts.
  try {
    runtime.store.restoreFromArchive?.(sessionId);
  } catch {
    /* memory stores / missing id */
  }
  const result = runtime.workspaces.pinSession(sessionId);
  unarchiveDelegatedDescendants(runtime, sessionId);
  runtime.bus.publishHost({
    type: "host/archived-sessions-changed",
    archivedSessionIds: result.archivedSessionIds,
  });
  runtime.bus.publishHost({
    type: "host/pinned-sessions-changed",
    pinnedSessionIds: result.pinnedSessionIds,
  });
  await persistWorkspaceDoc(runtime, runtime.workspaces, { flush: true });
  return {
    ok: true,
    value: {
      archivedSessionIds: result.archivedSessionIds,
      pinnedSessionIds: result.pinnedSessionIds,
    },
  };
}

export async function workspaceUnpinSessionFace(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : {};
  const sessionId =
    typeof p.sessionId === "string" ? p.sessionId.trim() : "";
  if (!sessionId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "sessionId required" },
    };
  }
  const pinnedSessionIds = runtime.workspaces.unpinSession(sessionId);
  runtime.bus.publishHost({
    type: "host/pinned-sessions-changed",
    pinnedSessionIds,
  });
  await persistWorkspaceDoc(runtime, runtime.workspaces, { flush: true });
  return { ok: true, value: { pinnedSessionIds } };
}

export async function workspacePinWorkspaceFace(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : {};
  const workspaceId =
    typeof p.workspaceId === "string" ? p.workspaceId.trim() : "";
  if (!workspaceId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "workspaceId required" },
    };
  }
  const pinnedWorkspaceIds = runtime.workspaces.pinWorkspace(workspaceId);
  if (!pinnedWorkspaceIds) {
    return {
      ok: false,
      error: {
        code: "workspace-not-found",
        message: `unknown workspaceId: ${workspaceId}`,
      },
    };
  }
  const workspaceIds = runtime.workspaces.displayOrder();
  runtime.bus.publishHost({
    type: "host/pinned-workspaces-changed",
    pinnedWorkspaceIds,
  });
  runtime.bus.publishHost({
    type: "host/workspace-order-changed",
    workspaceIds,
  });
  await persistWorkspaceDoc(runtime, runtime.workspaces, { flush: true });
  return { ok: true, value: { pinnedWorkspaceIds, workspaceIds } };
}

export async function workspaceUnpinWorkspaceFace(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : {};
  const workspaceId =
    typeof p.workspaceId === "string" ? p.workspaceId.trim() : "";
  if (!workspaceId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "workspaceId required" },
    };
  }
  if (!runtime.workspaces.get(workspaceId)) {
    return {
      ok: false,
      error: {
        code: "workspace-not-found",
        message: `unknown workspaceId: ${workspaceId}`,
      },
    };
  }
  const pinnedWorkspaceIds = runtime.workspaces.unpinWorkspace(workspaceId);
  const workspaceIds = runtime.workspaces.displayOrder();
  runtime.bus.publishHost({
    type: "host/pinned-workspaces-changed",
    pinnedWorkspaceIds,
  });
  runtime.bus.publishHost({
    type: "host/workspace-order-changed",
    workspaceIds,
  });
  await persistWorkspaceDoc(runtime, runtime.workspaces, { flush: true });
  return { ok: true, value: { pinnedWorkspaceIds, workspaceIds } };
}

export async function workspaceDeleteFace(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : {};
  const workspaceId =
    typeof p.workspaceId === "string" ? p.workspaceId.trim() : "";
  if (!workspaceId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "workspaceId required" },
    };
  }
  // 向阳空间 is the undeletable product home; IM may be deleted (recreated on connect).
  if (workspaceId === XIANGYANG_WORKSPACE_ID) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: `reserved workspace ${workspaceId} cannot be deleted`,
      },
    };
  }
  // Read kind before delete() drops the row — agent-home releases ungroup into
  // 干员「未分组」(identity kept); project releases park in archive for purge.
  const deletingRow = runtime.workspaces.get(workspaceId);
  const deletingKind = deletingRow?.kind;
  const result = runtime.workspaces.delete(workspaceId);
  if (!result.ok) {
    if (result.reason.startsWith("unknown")) {
      return {
        ok: false,
        error: {
          code: "workspace-not-found",
          message: result.reason,
          details: { workspaceId },
        },
      };
    }
    return {
      ok: false,
      error: {
        code: "internal",
        message: result.reason,
        details: {},
      },
    };
  }
  // Park released *project* logs in archive (+ offload) so Settings can purge.
  // agent-home identity sessions stay live and unbound (sidebar 未分组).
  const archivedReleased: string[] = [];
  if (deletingKind !== "agent-home") {
    for (const sessionId of result.movedSessionIds) {
      if (!runtime.store.has(sessionId)) continue;
      if (runtime.workspaces.isArchived(sessionId)) {
        archivedReleased.push(sessionId);
        continue;
      }
      await sessionCancel(runtime, `workspace-delete-${sessionId}`, {
        sessionId,
      });
      await archiveDelegatedDescendants(runtime, sessionId);
      try {
        runtime.store.offloadToArchive?.(sessionId);
      } catch {
        /* memory store / already cold */
      }
      runtime.workspaces.archiveSession(sessionId);
      archivedReleased.push(sessionId);
    }
  }
  if (archivedReleased.length > 0) {
    try {
      runtime.store.reclaimStorage?.();
    } catch {
      /* reclaim optional */
    }
  }
  // Channel desk cleanup — drop its DeployManifest, the Host-minted sandbox
  // dir (only when it really sits under channel-sandboxes), and the per-desk
  // 外包负责人 dressing entry in Settings ui-presence.channelLeads.
  if (deletingKind === "channel") {
    const productHome = resolveHarnessHome(runtime);
    deleteChannelDeploy(productHome, workspaceId);
    const deskPath =
      typeof deletingRow?.path === "string" ? deletingRow.path.trim() : "";
    if (deskPath) {
      const { channelSandboxesRoot } = await import("./channel-sandbox-home.js");
      const root = channelSandboxesRoot(productHome);
      const absDesk = path.resolve(deskPath);
      const rel = path.relative(root, absDesk);
      if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
        try {
          await rm(absDesk, { recursive: true, force: true });
        } catch {
          /* best effort */
        }
      }
    }
    try {
      const slot = runtime.settingsNamespaces.ensure("ui-presence");
      const user = slot.user ?? {};
      const raw =
        typeof user.channelLeads === "string" ? user.channelLeads : "";
      if (raw.trim()) {
        const parsed = JSON.parse(raw) as unknown;
        if (
          parsed
          && typeof parsed === "object"
          && !Array.isArray(parsed)
          && Object.prototype.hasOwnProperty.call(parsed, workspaceId)
        ) {
          const next = { ...(parsed as Record<string, unknown>) };
          delete next[workspaceId];
          slot.user = { ...user, channelLeads: JSON.stringify(next) };
          await persistSettingsDocument(runtime, runtime.settingsNamespaces);
        }
      }
    } catch {
      /* malformed channelLeads JSON → leave settings untouched */
    }
  }
  await persistWorkspaceDoc(runtime, runtime.workspaces);
  runtime.bus.publishHost({
    type: "host/workspace-removed",
    workspaceId,
  });
  if (archivedReleased.length > 0) {
    runtime.bus.publishHost({
      type: "host/archived-sessions-changed",
      archivedSessionIds: runtime.workspaces.list(runtime.store.list())
        .archivedSessionIds,
    });
  }
  return {
    ok: true,
    value: {
      deleted: true as const,
      ...(archivedReleased.length > 0
        ? { archivedSessionIds: archivedReleased }
        : {}),
    },
  };
}

export async function workspaceInsertBeforeFace(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : {};
  const workspaceId =
    typeof p.workspaceId === "string" ? p.workspaceId.trim() : "";
  const beforeRaw =
    typeof p.beforeId === "string"
      ? p.beforeId.trim()
      : typeof p.beforeWorkspaceId === "string"
        ? p.beforeWorkspaceId.trim()
        : "";
  const beforeId = beforeRaw.length > 0 ? beforeRaw : undefined;
  if (!workspaceId) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: "workspaceId required",
      },
    };
  }
  const moved = runtime.workspaces.insertBefore(workspaceId, beforeId);
  if (!moved) {
    return {
      ok: false,
      error: {
        code: "workspace-not-found",
        message: "unknown workspaceId or beforeId",
      },
    };
  }
  await persistWorkspaceDoc(runtime, runtime.workspaces);
  const workspaceIds = moved.items.map((w) => w.workspaceId);
  runtime.bus.publishHost({
    type: "host/workspace-order-changed",
    workspaceIds,
  });
  runtime.bus.publishHost({
    type: "host/pinned-workspaces-changed",
    pinnedWorkspaceIds: moved.pinnedWorkspaceIds,
  });
  return {
    ok: true,
    value: {
      workspaceIds,
      pinnedWorkspaceIds: moved.pinnedWorkspaceIds,
    },
  };
}

export async function workspaceInsertSessionBeforeFace(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : {};
  const sessionId =
    typeof p.sessionId === "string" ? p.sessionId.trim() : "";
  const beforeSessionId =
    typeof p.beforeSessionId === "string" ? p.beforeSessionId.trim() : "";
  if (!sessionId || !beforeSessionId) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: "sessionId and beforeSessionId required",
      },
    };
  }
  const workspace = runtime.workspaces.insertSessionBefore(
    sessionId,
    beforeSessionId,
  );
  if (!workspace) {
    return {
      ok: false,
      error: {
        code: "workspace-not-found",
        message: "session not in a live workspace",
      },
    };
  }
  // Drag into IM / 向阳空间: lock the only allowed permission (full access).
  if (
    isOrchestrationWorkspaceId(workspace.workspaceId) &&
    runtime.store.has(sessionId)
  ) {
    ensureOrchestrationFullAccess(runtime.store, sessionId, {
      autoGate: runtime.permissionAuto,
    });
  }
  publishWorkspaceChanged(runtime, workspace);
  return { ok: true, value: { workspace } };
}
