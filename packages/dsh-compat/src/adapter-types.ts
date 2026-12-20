/**
 * Plugin-declared host wire — no central plugin catalog in the kernel.
 */
import type {
  CordisHttpHandler,
  CordisRpcHandler,
} from "./cordis-registry.js";
import type {
  SidebarHostOptions,
  SidebarFaceBridge,
} from "@xrkseek/server-http/sidebar";
import type { TokenLedgerOptions } from "./tokenledger.js";
import type { HarnessConnectorOptions } from "./harness-connector.js";
import type { WalletOptions } from "./wallet.js";
import type { CommunityLiveMeter } from "./community-live-state.js";
import type { XrkPluginServicesOptions } from "@xrkseek/server-http";

export interface DshAdapterMeta {
  readonly id: string;
  readonly package?: string;
  readonly description?: string;
  readonly httpPrefixes?: readonly string[];
  readonly rpcChannels?: readonly string[];
}

export interface DshHttpRoute {
  readonly match: (pathname: string) => boolean;
  readonly handle: CordisHttpHandler;
}

export interface DshAdapterContribution {
  readonly meta: DshAdapterMeta;
  readonly rpc?: Readonly<Record<string, CordisRpcHandler>>;
  readonly http?: readonly DshHttpRoute[];
}

/** HTTP route declared in plugin `xrk.host.json`. */
export interface PluginHostHttpRoute {
  readonly prefix: string;
  /** XRK provider id — see {@link XRK_HOST_PROVIDERS}. */
  readonly provider: string;
  readonly options?: Record<string, unknown>;
}

/** RPC channel declared in plugin `xrk.host.json`. */
export interface PluginHostRpcRoute {
  readonly channel: string;
  readonly provider: string;
  readonly options?: Record<string, unknown>;
}

/**
 * Host manifest shipped with an installed client/process plugin.
 * File: `xrk.host.json` or `package.json` → `xrkseek.host` / `dsh.host`.
 */
export interface PluginHostManifest {
  readonly id?: string;
  readonly http?: readonly PluginHostHttpRoute[];
  readonly rpc?: readonly PluginHostRpcRoute[];
  /** Legacy shorthand → normalized to `xrk-stub` HTTP routes. */
  readonly httpPrefixes?: readonly string[];
  readonly rpcChannels?: readonly string[];
  readonly incomplete?: string;
}

export type DshCompatWireOptions = XrkPluginServicesOptions &
  SidebarHostOptions & {
    readonly sidebarFace?: SidebarFaceBridge;
  } &
  TokenLedgerOptions &
  HarnessConnectorOptions &
  Pick<WalletOptions, "walletPort" | "face" | "xrkHome"> & {
    /**
     * Face session meter for community pets (whale-girl context / workstate).
     * Wired by Host; absent → community-root keeps stub zeros for those fields.
     */
    readonly resolveCommunityLiveMeter?: () =>
      | CommunityLiveMeter
      | Promise<CommunityLiveMeter>;
    readonly workspaceRoot?: string;
    /**
     * Honor X-Forwarded-Host for mobile-access WAN/LAN gate class
     * (or set env `XRK_TRUST_PROXY=1`).
     */
    readonly trustProxy?: boolean;
    /**
     * Desktop temporary share: Settings toggle starts a `0.0.0.0` gateway.
     * Host sets this when `XRK_SURFACE=desktop`.
     */
    readonly lanShareEnabled?: boolean;
    /**
     * Loopback Face origin for the share reverse proxy
     * (e.g. `http://127.0.0.1:43129`). Required when {@link lanShareEnabled}.
     */
    readonly resolveLoopbackOrigin?: () => string;
    /**
     * Bind / own LAN hosts treated as local by the mobile PIN gate.
     */
    readonly ownLanHosts?: readonly string[];
    /**
     * Face `ui-theme.preference` for PIN gate first-paint (Host wires live).
     * Absent → peek `settings.yaml` under `xrkHome`, else `system`.
     */
    readonly getThemePreference?: () => "light" | "dark" | "system";
    /**
     * Face `auto-review` product + Credentials token for the HTTP classifier.
     * Called per classify/status so Settings saves apply without Host restart.
     */
    readonly resolveAutoReviewClassifierProduct?: () => {
      readonly classifierUrl?: string;
      readonly classifierToken?: string;
    };
    /**
     * Allow the Nth pending Auto-review Face approval (0-based).
     * Wired by Host from {@link FaceApprovalBroker}.
     */
    readonly approveAutoReviewPending?: (args: {
      readonly index: number;
      readonly sessionId?: string;
    }) => {
      readonly allowed: boolean;
      readonly note: string;
      readonly toolName?: string;
    };
    /**
     * Face `memory-embed` product + Credentials token for the vector sidecar.
     * Called per noema embedding.search/status so Settings saves apply live.
     */
    readonly resolveMemoryEmbedProduct?: () => {
      readonly url?: string;
      readonly token?: string;
      readonly collection?: string;
    };
    /**
     * Sync a community Cordis LLM adapter (e.g. WorkBuddy loopback) into Face
     * `llm-pi-ai.providers.<id>` + credential vault so product chat can route.
     */
    readonly syncCommunityLlmProvider?: (args: {
      readonly providerId: string;
      readonly displayName: string;
      readonly baseUrl: string;
      readonly apiKey: string;
      readonly models: readonly {
        readonly id: string;
        readonly name?: string;
        readonly contextWindow?: number;
        readonly maxTokens?: number;
        readonly softBudgetMaxTokens?: number;
        readonly inputModalities?: readonly ("text" | "image")[];
        readonly reasoning?: {
          readonly efforts: readonly {
            readonly id: string;
            readonly name: string;
            readonly description?: string;
          }[];
          readonly defaultEffort?: string;
        };
      }[];
    }) => void | Promise<void>;
    /**
     * Face-backed settings namespace for community Cordis `installSection`
     * (e.g. `nekowhale-stickers` LIVE_KEYS). Writes persist to `settings.yaml`
     * like DSH. Absent → in-memory volatile map.
     */
    readonly ensureCommunitySettingsNamespace?: (
      namespace: string,
      defaults: Record<string, unknown>,
    ) => {
      get(): Record<string, unknown>;
      set(patch: Record<string, unknown>): void;
    };
    /**
     * Watch Face/Cordis writes to a community settings namespace (DSH LIVE_KEYS
     * remount path). Fires on bridge `set` and Face `settings.mutate`.
     */
    readonly watchCommunitySettingsNamespace?: (
      namespace: string,
      onChange: () => void,
    ) => () => void;
  };

export type HostProviderPartial = Pick<DshAdapterContribution, "http" | "rpc">;

export type HostProviderFn = (
  ctx: DshCompatWireOptions,
  route: PluginHostHttpRoute | PluginHostRpcRoute,
  pkgRoot: string,
  packageName: string,
) => HostProviderPartial | Promise<HostProviderPartial>;
