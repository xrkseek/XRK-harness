/**
 * Product first-launch workspace fixtures (distinct from protocol reserves).
 *
 * Boot ensures:
 * - coding `ws_coding_default` titled 「default」 (经理 pane: 向阳 + this)
 * - 干员家 for catalog 施工员 (`mem_seed_worker`)
 * - three outsource desks (轻聊 / 调研 / 轻编码) — same templates as the
 *   「外包沙盒」preset rail, not A2A/ACP/轻工具面 protocol ids
 *
 * Idempotent: missing → mint; already present → leave user renames/paths alone.
 * Deletable; next Host boot recreates when absent (like IM after connect).
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { FaceRuntime } from "./context.js";
import { mintAgentHomeForMember } from "./agent-home.js";
import { XIANGYANG_WORKSPACE_ID } from "./xiangyang-workspace.js";
import {
  writeChannelDeploy,
  readChannelDeploy,
} from "./channel-deploy-store.js";
import { channelSandboxesRoot } from "./channel-sandbox-home.js";
import type { ChannelMintTemplateId } from "./channel-workspace.js";
import { persistWorkspaceDoc } from "./workspace-store.js";
import { resolveHarnessHome } from "./settings-document.js";
import { publishWorkspaceChanged } from "./workspace-member-look.js";

/** Stable coding workspace id — second 经理 seat beside 向阳. */
export const DEFAULT_CODING_WORKSPACE_ID = "ws_coding_default";

/** Wire / English product title (UI may leave as-is). */
export const DEFAULT_CODING_WORKSPACE_TITLE = "default";

/** Dir under Harness home (`~/.xrk/default-workspace`). */
export const DEFAULT_CODING_WORKSPACE_DIR = "default-workspace";

/** Catalog 施工员 — one default 干员家 on first launch. */
export const DEFAULT_AGENT_HOME_MEMBER_ID = "mem_seed_worker";

export type ProductOutsourceSeedSpec = {
  readonly workspaceId: string;
  readonly title: string;
  readonly dirName: string;
  readonly template: ChannelMintTemplateId;
};

/**
 * Product outsource defaults — mirror CHANNEL_PRESET_RAIL (chat / research /
 * lightTools). Stable ids so boot recreate is deterministic.
 */
export const PRODUCT_OUTSOURCE_SEEDS: readonly ProductOutsourceSeedSpec[] = [
  {
    workspaceId: "ws_outsource_chat",
    title: "轻聊",
    dirName: "chat",
    template: "chat",
  },
  {
    workspaceId: "ws_outsource_research",
    title: "调研",
    dirName: "research",
    template: "research",
  },
  {
    workspaceId: "ws_outsource_light",
    title: "轻编码",
    dirName: "light-tools",
    template: "lightTools",
  },
];

export function defaultCodingWorkspacePath(productHome: string): string {
  return path.join(path.resolve(productHome), DEFAULT_CODING_WORKSPACE_DIR);
}

export function productOutsourceDeskPath(
  productHome: string,
  dirName: string,
): string {
  return path.join(channelSandboxesRoot(productHome), dirName);
}

function ensureCodingDefault(runtime: FaceRuntime, productHome: string): boolean {
  if (runtime.workspaces.get(DEFAULT_CODING_WORKSPACE_ID)) return false;
  const abs = defaultCodingWorkspacePath(productHome);
  mkdirSync(abs, { recursive: true });
  // Path already claimed by another row → skip (do not steal).
  const hit = runtime.workspaces.findByPath(abs);
  if (hit && hit.workspaceId !== DEFAULT_CODING_WORKSPACE_ID) return false;
  const ensured = runtime.workspaces.ensureReserved(
    DEFAULT_CODING_WORKSPACE_ID,
    abs,
    DEFAULT_CODING_WORKSPACE_TITLE,
    { kind: "project" },
  );
  if (ensured.created) {
    publishWorkspaceChanged(runtime, ensured.workspace);
  }
  return ensured.created;
}

function ensureOutsourceSeed(
  runtime: FaceRuntime,
  productHome: string,
  seed: ProductOutsourceSeedSpec,
): boolean {
  if (runtime.workspaces.get(seed.workspaceId)) {
    // Desk row exists — still ensure deploy JSON if wiped.
    if (!readChannelDeploy(productHome, seed.workspaceId)) {
      writeChannelDeploy(productHome, {
        version: 1,
        workspaceId: seed.workspaceId,
        title: seed.title,
        members: [],
        toolSurface: "opencode-compat",
        injectProfile: "sandbox-zero",
        bridges: ["none"],
        hang: "coding",
        template: seed.template,
        seed: true,
      });
    }
    return false;
  }
  const abs = productOutsourceDeskPath(productHome, seed.dirName);
  mkdirSync(abs, { recursive: true });
  const hit = runtime.workspaces.findByPath(abs);
  if (hit && hit.workspaceId !== seed.workspaceId) {
    // Collision with a user desk on the same slug — leave alone.
    return false;
  }
  const ensured = runtime.workspaces.ensureReserved(
    seed.workspaceId,
    abs,
    seed.title,
    { kind: "channel" },
  );
  writeChannelDeploy(productHome, {
    version: 1,
    workspaceId: seed.workspaceId,
    title: seed.title,
    members: [],
    toolSurface: "opencode-compat",
    injectProfile: "sandbox-zero",
    bridges: ["none"],
    hang: "coding",
    template: seed.template,
    seed: true,
  });
  if (ensured.created) {
    publishWorkspaceChanged(runtime, ensured.workspace);
  }
  return ensured.created;
}

async function ensureWorkerAgentHome(
  runtime: FaceRuntime,
): Promise<boolean> {
  const existing = runtime.workspaces.findAgentHomeByMember(
    DEFAULT_AGENT_HOME_MEMBER_ID,
  );
  if (existing) return false;
  const listed = runtime.agentRoster
    .listVisible(XIANGYANG_WORKSPACE_ID)
    .find((row) => row.id === DEFAULT_AGENT_HOME_MEMBER_ID);
  if (!listed) return false;
  const minted = await mintAgentHomeForMember(
    runtime,
    listed,
    XIANGYANG_WORKSPACE_ID,
  );
  return minted.created;
}

/**
 * Ensure product default workspaces after 向阳 is reserved.
 * Safe to call on every Face boot / workspace.list refresh.
 */
export async function ensureProductWorkspaceSeeds(
  runtime: FaceRuntime,
): Promise<{ readonly created: boolean }> {
  const productHome = resolveHarnessHome(runtime);
  let created = false;
  if (ensureCodingDefault(runtime, productHome)) created = true;
  for (const seed of PRODUCT_OUTSOURCE_SEEDS) {
    if (ensureOutsourceSeed(runtime, productHome, seed)) created = true;
  }
  if (await ensureWorkerAgentHome(runtime)) created = true;
  if (created) {
    await persistWorkspaceDoc(runtime, runtime.workspaces).catch(() => {
      /* in-memory seeds still usable */
    });
  }
  return { created };
}

/** Test / doctor helper — true when a product outsource seed id is known. */
export function isProductOutsourceSeedId(
  workspaceId: string | undefined,
): boolean {
  if (!workspaceId) return false;
  const id = workspaceId.trim();
  return PRODUCT_OUTSOURCE_SEEDS.some((s) => s.workspaceId === id);
}
