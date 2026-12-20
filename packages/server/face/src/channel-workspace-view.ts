/**
 * Enrich channel WorkspaceView rows with DeployManifest + honest bridge state.
 * Sidebar / hero consume `channel` — never fake-green disconnected bridges.
 */
import {
  bridgeLooksLive,
  createChannelAdapterPort,
  type ChannelAdapterPort,
  type ChannelBridgeState,
} from "./channel-adapter-port.js";
import { readChannelDeploy, writeChannelDeploy } from "./channel-deploy-store.js";
import {
  CHANNEL_SEED_LEGACY_TITLES,
  channelSeedSpec,
  type ChannelBridgeKind,
  type ChannelToolSurfaceId,
} from "./channel-workspace.js";
import type { FaceRuntime } from "./context.js";
import { resolveHarnessHome } from "./settings-document.js";
import type { FaceWorkspaceView } from "./workspace-registry.js";

/** Wire summary for kind=channel rows (apiproxy WorkspaceView.channel). */
export interface ChannelWorkspaceMeta {
  readonly toolSurface: ChannelToolSurfaceId;
  readonly bridges: readonly ChannelBridgeKind[];
  /** Aggregate honesty across declared bridges. */
  readonly bridgeState: ChannelBridgeState;
  readonly seed?: boolean;
  /** Mint template id when the desk came from a preset ball. */
  readonly template?: "chat" | "research" | "lightTools" | "custom";
  /**
   * Client locale key stem: `a2a` | `acp` | `lightTools` | `im` | `custom`.
   * UI maps to `channel.seed.*` / `channel.landing.*`.
   */
  readonly hintKey: "a2a" | "acp" | "lightTools" | "im" | "custom";
  /** Deploy hang affinity — manager multi-dim edit. */
  readonly hang: "sunflower" | "coding" | "both";
  readonly injectProfile: string;
  /** Optional allow|deny tool names on custom desks. */
  readonly tools?: {
    readonly mode: "allow" | "deny";
    readonly names: readonly string[];
  };
  /** Desk-level extra writable dirs (whitelist under workspace-write). */
  readonly extraWritableRoots?: readonly string[];
}

export type WorkspaceViewWithChannel = FaceWorkspaceView & {
  readonly channel?: ChannelWorkspaceMeta;
};

/** Process-wide AdapterPort — IM honesty matrix / probes report here. */
let sharedPort: ChannelAdapterPort | undefined;

/** Host / Face share one honesty matrix (do not mint a fresh disconnected port per list). */
export function channelAdapterPort(): ChannelAdapterPort {
  if (!sharedPort) sharedPort = createChannelAdapterPort();
  return sharedPort;
}

/** Test hook — reset singleton between cases. */
export function resetChannelAdapterPortForTests(
  port?: ChannelAdapterPort,
): void {
  sharedPort = port ?? createChannelAdapterPort();
}

function hintKeyFor(
  workspaceId: string,
  toolSurface: ChannelToolSurfaceId,
): ChannelWorkspaceMeta["hintKey"] {
  if (workspaceId === "ws_a2a" || toolSurface === "a2a-peer") return "a2a";
  if (workspaceId === "ws_acp" || toolSurface === "acp-editor") return "acp";
  if (
    workspaceId === "ws_opencode_compat" ||
    toolSurface === "opencode-compat"
  ) {
    return "lightTools";
  }
  if (workspaceId === "ws_im" || toolSurface === "im-channel") return "im";
  return "custom";
}

/**
 * Resolve aggregate bridge state for a DeployManifest.
 * `none`-only → wired (local desk). External bridges: live only when the
 * AdapterPort reports wired for every required id.
 */
export function resolveChannelBridgeState(
  bridges: readonly ChannelBridgeKind[],
  port: ChannelAdapterPort = channelAdapterPort(),
): ChannelBridgeState {
  const needed = bridges.length > 0 ? bridges : (["none"] as const);
  if (needed.every((b) => b === "none")) return "wired";

  const statuses = port.status();
  const byId = new Map(statuses.map((s) => [s.id, s] as const));
  let sawError = false;
  let sawUnknown = false;
  for (const id of needed) {
    if (id === "none") continue;
    const row = byId.get(id);
    if (!row) {
      sawUnknown = true;
      continue;
    }
    if (row.state === "error") sawError = true;
    else if (row.state === "unknown") sawUnknown = true;
    else if (!bridgeLooksLive(row.state)) return "disconnected";
  }
  if (sawError) return "error";
  if (sawUnknown) return "unknown";
  return "wired";
}

/** Build channel meta from disk DeployManifest (+ seed defaults). */
export function channelMetaOf(
  productHome: string,
  workspaceId: string,
): ChannelWorkspaceMeta | undefined {
  const deploy = readChannelDeploy(productHome, workspaceId);
  if (!deploy) return undefined;
  return {
    toolSurface: deploy.toolSurface,
    bridges: [...deploy.bridges],
    bridgeState: resolveChannelBridgeState(deploy.bridges),
    ...(deploy.seed ? { seed: true } : {}),
    ...(deploy.template ? { template: deploy.template } : {}),
    hintKey: hintKeyFor(workspaceId, deploy.toolSurface),
    hang: deploy.hang,
    injectProfile: deploy.injectProfile,
    ...(deploy.tools
      ? {
          tools: {
            mode: deploy.tools.mode,
            names: [...deploy.tools.names],
          },
        }
      : {}),
    ...(deploy.extraWritableRoots?.length
      ? { extraWritableRoots: [...deploy.extraWritableRoots] }
      : {}),
  };
}

/** List / host-frame enrichment for kind=channel. */
export function withChannelMeta(
  runtime: FaceRuntime,
  row: FaceWorkspaceView,
): WorkspaceViewWithChannel {
  if (row.kind !== "channel") return row;
  const productHome = resolveHarnessHome(runtime);
  const channel = channelMetaOf(productHome, row.workspaceId);
  return channel ? { ...row, channel } : row;
}

/**
 * Rewrite legacy English acronym titles on seed rows (A2A / ACP / OpenCode)
 * to product display titles. Idempotent.
 */
export function migrateChannelSeedTitles(
  runtime: FaceRuntime,
): boolean {
  let changed = false;
  for (const [workspaceId, legacy] of Object.entries(
    CHANNEL_SEED_LEGACY_TITLES,
  )) {
    const seed = channelSeedSpec(workspaceId);
    if (!seed) continue;
    const row = runtime.workspaces.get(workspaceId);
    if (!row) continue;
    if (legacy.includes(row.title)) {
      runtime.workspaces.rename(workspaceId, seed.title);
      changed = true;
    }
  }
  // Also refresh DeployManifest title when still legacy.
  const productHome = resolveHarnessHome(runtime);
  for (const seed of Object.keys(CHANNEL_SEED_LEGACY_TITLES)) {
    const spec = channelSeedSpec(seed);
    if (!spec) continue;
    const deploy = readChannelDeploy(productHome, seed);
    if (!deploy) continue;
    const legacy = CHANNEL_SEED_LEGACY_TITLES[seed] ?? [];
    if (legacy.includes(deploy.title)) {
      writeChannelDeploy(productHome, { ...deploy, title: spec.title });
      changed = true;
    }
  }
  return changed;
}
