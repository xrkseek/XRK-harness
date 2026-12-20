/**
 * Factory for the DSH community adapter as a `kind: host` process plugin.
 * Product install: `plugin add @xrkseek/dsh-compat` → Host tryLoad + ensure register.
 * Monorepo `extensions/dsh-compat` is docs/maintainer only (not auto-loaded).
 */
import type {
  HostPublicHandlerFn,
  HostWireContext,
  PluginLoader,
  RegisteredPlugin,
} from "@xrkseek/server-loader";
import { PLUGIN_KINDS } from "@xrkseek/server-loader";
import {
  createDshCompatPublicHandler,
  type DshCompatOptions,
  type TokenLedgerOptions,
  type XrkWalletPort,
} from "./index.js";
import { normalizeDshCompatWireCtx } from "./wire-normalize.js";

export const DSH_COMPAT_HOST_PLUGIN_ID = "dsh-compat-host";

export type DshCompatHostPluginOptions = Omit<
  DshCompatOptions,
  "pluginsDir" | "xrkHome" | "workspaceRoot" | "defaultCwd" | "resolveSessionCwd"
> & {
  readonly tokenLedger?: Pick<
    TokenLedgerOptions,
    "aggregateUsage" | "fetchBalance" | "listUsageProviders"
  >;
  readonly harnessConnector?: Pick<
    import("./harness-connector.js").HarnessConnectorOptions,
    "onJobAccepted"
  >;
  readonly walletPort?: XrkWalletPort;
};

/** Flatten {@link HostWireContext} for dsh-compat registry / HTTP (exported for Host prewarm). */
export function hostWireToDshCompatOptions(
  ctx: HostWireContext,
  extra: DshCompatHostPluginOptions = {},
): DshCompatOptions {
  const fromExtra = extra.tokenLedger;
  const merged: HostWireContext = {
    ...ctx,
    ...(fromExtra?.aggregateUsage || fromExtra?.fetchBalance
      ? {
          tokenLedger: {
            ...ctx.tokenLedger,
            ...(fromExtra.aggregateUsage
              ? { aggregateUsage: fromExtra.aggregateUsage }
              : {}),
            ...(fromExtra.fetchBalance
              ? { fetchBalance: fromExtra.fetchBalance }
              : {}),
          },
        }
      : {}),
    ...(extra.harnessConnector?.onJobAccepted
      ? {
          harnessConnector: {
            ...ctx.harnessConnector,
            onJobAccepted: extra.harnessConnector.onJobAccepted,
          },
        }
      : {}),
    ...(extra.walletPort ? { walletPort: extra.walletPort } : {}),
  };
  return normalizeDshCompatWireCtx(merged as Parameters<typeof normalizeDshCompatWireCtx>[0]);
}

function optionsFromWire(
  ctx: HostWireContext,
  extra: DshCompatHostPluginOptions = {},
): DshCompatOptions {
  return hostWireToDshCompatOptions(ctx, extra);
}

/**
 * Registerable Host plugin: one adapter surface for DSH community client plugins.
 * Prefer {@link ensureDshCompatHostPlugin} after Host `tryLoadDshCompat`.
 */
export function createDshCompatHostPlugin(
  extra: DshCompatHostPluginOptions = {},
): RegisteredPlugin {
  return {
    id: DSH_COMPAT_HOST_PLUGIN_ID,
    kind: PLUGIN_KINDS.host,
    createPublicHandler(ctx: HostWireContext): HostPublicHandlerFn {
      return createDshCompatPublicHandler(optionsFromWire(ctx, extra));
    },
  };
}

/**
 * Register the community adapter Host plugin from the already-resolved package
 * module (same instance as Host `tryLoadDshCompat`).
 *
 * Product path: `plugin add` stages under pluginsDir → Host path-imports →
 * this register. Do **not** also `loader.load` the staged `host.mjs` (that
 * would create a second module graph). `reconcileManagedProcessPlugins`
 * preserveIds keeps this registration.
 *
 * Monorepo `extensions/dsh-compat` is docs/maintainer only — not auto-loaded.
 */
export async function ensureDshCompatHostPlugin(
  loader: PluginLoader,
  _options: { readonly cwd?: string; readonly pluginsDir?: string } = {},
): Promise<void> {
  if (loader.list().some((p) => p.id === DSH_COMPAT_HOST_PLUGIN_ID)) return;
  loader.register(createDshCompatHostPlugin());
}
