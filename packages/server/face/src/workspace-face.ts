/**
 * Face U2 workspace surface — real `@xrkseek/workspace` inject + product dir inventory.
 * No fake empty trees; path stays under workspaceRoot.
 */

import { access, readdir, stat } from "node:fs/promises";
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
import { IM_WORKSPACE_ID } from "./im-workspace.js";
import { XIANGYANG_WORKSPACE_ID } from "./xiangyang-workspace.js";
import { resolveImGatewayWired } from "./process-channels.js";
import { ensureImWorkspace } from "./im-workspace-ensure.js";
import { effectiveSessionAgentPreset } from "./session-agent-preset.js";
import {
  ensureOrchestrationFullAccess,
  formatPermissionStatusLabel,
  permissionSelectFromEvents,
} from "./permissions.js";
import { isOrchestrationWorkspaceId } from "./xiangyang-workspace.js";
import { publishWorkspaceChanged } from "./workspace-member-look.js";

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

export function resolveProductDir(root: string): string {
  // Workspace inject / skills stay under the project; user settings use resolveHarnessHome.
  return path.resolve(root, ".xrk");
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
    return {
      ok: true,
      value: {
        root,
        productDir: resolveProductDir(root),
        productExists: false,
        canOpenPath: false,
        agentsDir: path.join(root, ".agents"),
        agentsExists: false,
        remoteExecution: true,
      },
    };
  }
  const productDir = resolveProductDir(root);
  const productExists = await exists(productDir);
  const agentsDir = path.join(root, ".agents");
  const agentsExists = await exists(agentsDir);
  return {
    ok: true,
    value: {
      root,
      productDir,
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
  const productDir = resolveProductDir(root);
  if (runtime.remoteExecution) {
    return {
      ok: true,
      value: {
        productDir,
        exists: false,
        truncated: false,
        entries: [],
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
  const listed = await listProductTree(productDir);
  return {
    ok: true,
    value: {
      productDir,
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
  const productDir = resolveProductDir(root);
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

  const resolved = await resolveWorkspaceInject({
    root,
    productDir,
    maxChars,
    ...(displayTitle ? { displayTitle } : {}),
    ...(sessionPolicy ? { sessionPolicy } : {}),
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
  const refreshed = runtime.workspaces.list(runtime.store.list());
  // Hide empty ws_im on bridge (no external IM); show when gateway wired.
  const { withBoundMemberLook } = await import("./workspace-member-look.js");
  const items = refreshed.items
    .filter((row) => {
      if (row.workspaceId !== IM_WORKSPACE_ID) return true;
      if (row.sessionIds.length > 0) return true;
      return gateway !== "bridge";
    })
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
  await persistWorkspaceDoc(runtime, runtime.workspaces);
  publishWorkspaceChanged(runtime, result.workspace);
  return { ok: true, value: result };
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
  const deletingKind = runtime.workspaces.get(workspaceId)?.kind;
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
