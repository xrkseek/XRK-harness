/**
 * Channel seed housekeeping. Product sidebar does **not** boot-mint A2A / ACP /
 * 轻工具面 — those are tool-surface / protocol reserves, lazy like IM.
 * {@link ensureChannelSeeds} writes protocol deploy JSON + retitles existing
 * rows, then ensures **product** fixtures (coding default · 施工员 · 外包三桌)
 * via {@link ensureProductWorkspaceSeeds}.
 */
import type { FaceRuntime } from "./context.js";
import {
  A2A_WORKSPACE_ID,
  ACP_WORKSPACE_ID,
  IM_WORKSPACE_ID,
  OPENCODE_COMPAT_WORKSPACE_ID,
  isProtocolChannelSeedId,
} from "./channel-workspace.js";
import { ensureSeedDeploys } from "./channel-deploy-store.js";
import { migrateChannelSeedTitles } from "./channel-workspace-view.js";
import { persistWorkspaceDoc } from "./workspace-store.js";
import { resolveHarnessHome } from "./settings-document.js";
import { ensureProductWorkspaceSeeds } from "./product-workspace-seeds.js";

/**
 * Protocol desks may still exist on disk from older installs. Never create them
 * on Face boot — admit / gateway paths call {@link ensureA2aWorkspace} /
 * {@link ensureImWorkspace} when needed. Product outsource / coding / 干员
 * fixtures are minted here (and on Face boot) via ensureProductWorkspaceSeeds.
 */
export async function ensureChannelSeeds(
  runtime: FaceRuntime,
  _options?: { readonly includeIm?: boolean },
): Promise<void> {
  const productHome = resolveHarnessHome(runtime);
  ensureSeedDeploys(productHome);
  const createdAny = migrateChannelSeedTitles(runtime);
  if (createdAny) {
    void persistWorkspaceDoc(runtime, runtime.workspaces).catch(() => {
      /* in-memory titles still usable */
    });
  }
  await ensureProductWorkspaceSeeds(runtime);
}

/**
 * Product sidebar「外包」: product seed desks + user-minted desks + live IM.
 * A2A / ACP / 轻工具面 are tool-surface / protocol reserves — never listed
 * (even if an old install left sessions on them).
 */
export function isProductVisibleChannelRow(input: {
  readonly workspaceId: string;
  readonly sessionIds: readonly string[];
  readonly gateway: string;
}): boolean {
  if (!isProtocolChannelSeedId(input.workspaceId)) return true;
  if (input.workspaceId === IM_WORKSPACE_ID) {
    if (input.sessionIds.length > 0) return true;
    return input.gateway !== "bridge";
  }
  return false;
}

/**
 * Affinity id map for protocol desks — **persisted / tested only**.
 * Product sidebar lists channels via {@link isProductVisibleChannelRow},
 * not by reading DeployManifest `hang`. Do not expose hang in TeamRoster
 * until a real consumer exists.
 */
export const CHANNEL_HANG_DEFAULTS = {
  sunflower: [IM_WORKSPACE_ID, A2A_WORKSPACE_ID] as const,
  coding: [ACP_WORKSPACE_ID, OPENCODE_COMPAT_WORKSPACE_ID] as const,
} as const;
