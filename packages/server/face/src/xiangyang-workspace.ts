/**
 * Reserved product default workspace — first-launch home for xrkh care.
 * Distinct from IM (`ws_im`), which is created only when a gateway connects.
 */

import path from "node:path";
import {
  IM_WORKSPACE_ID,
  isChannelWorkspaceId,
} from "./channel-workspace.js";

/** Registry id for the product default workspace (stable across upgrades). */
export const XIANGYANG_WORKSPACE_ID = "ws_default";

/** Wire / English product title (UI zh remaps to 向阳空间). */
export const XIANGYANG_WORKSPACE_TITLE = "Xiangyang";

/** Dir name under product home (`~/.xrk/xiangyang-workspace`). */
export const XIANGYANG_WORKSPACE_DIR = "xiangyang-workspace";

/** Locked tool-surface badge for sessions in 向阳空间. */
export const QICHUANG_AGENT_PRESET_ID = "qichuang";

export function isXiangyangWorkspaceId(
  workspaceId: string | undefined,
): boolean {
  return workspaceId === XIANGYANG_WORKSPACE_ID;
}

/**
 * 向阳 + channel sandboxes — orchestration surfaces (UI / attach / hang).
 * Prefer passing `kind` when known so user-created channels match.
 *
 * Not the same as locked full-disk access — see
 * {@link isLockedFullAccessWorkspaceId}.
 */
export function isOrchestrationWorkspaceId(
  workspaceId: string | undefined,
  kind?: string,
): boolean {
  return (
    workspaceId === XIANGYANG_WORKSPACE_ID ||
    isChannelWorkspaceId(workspaceId, kind)
  );
}

/**
 * Seats that pin danger-full-access + path-open (shell/fs not confined).
 * Only 向阳 + IM gateway desk — ACP / light-tools / A2A / user channels stay
 * sandboxed so outsource isolation is real.
 */
export function isLockedFullAccessWorkspaceId(
  workspaceId: string | undefined,
): boolean {
  if (!workspaceId) return false;
  return (
    workspaceId === XIANGYANG_WORKSPACE_ID ||
    workspaceId === IM_WORKSPACE_ID
  );
}

/** Absolute path for the reserved 向阳空间 directory. */
export function xiangyangWorkspacePath(productHome: string): string {
  return path.join(path.resolve(productHome), XIANGYANG_WORKSPACE_DIR);
}
