/**
 * `xrkh web` / `serve` — Host spawn entry.
 *
 * Heavy `@xrkseek/server-*` / preset graphs load **after** the first log line so
 * cold start is not a multi-second silent gap before anything prints.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PolicyEngine } from "@xrkseek/policy";
import type { AgentFactory } from "@xrkseek/server-host";
import { assertSafeHost, type ParsedArgs } from "../parse-args.js";
import {
  ensureProductWebDist,
  readCliVersion,
  repoRoot,
} from "../product-paths.js";
import { createCliLogger, resolveLogLevel, type CliLogger } from "../log.js";
import { clearHostLock, writeHostLock } from "../host-lock.js";
import { forceFreeXrkPort } from "../port.js";
import { reportCliStartupFailure } from "../startup-diagnostics.js";

function openProductUrl(url: string, log: CliLogger): void {
  const platform = process.platform;
  const child =
    platform === "win32"
      ? spawn("cmd.exe", ["/c", "start", "", url], {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        })
      : spawn(platform === "darwin" ? "open" : "xdg-open", [url], {
          detached: true,
          stdio: "ignore",
        });
  child.once("error", (err) => {
    log.warn(`could not open browser: ${err.message}`);
  });
  child.unref();
}

/** Listen-critical Host helpers shared by cold bundle and graph fallback. */
type ServeRuntime = {
  resolveAgentPresetProfile: (typeof import("@xrkseek/server-face"))["resolveAgentPresetProfile"];
  loadHostConfig: (typeof import("@xrkseek/server-config"))["loadHostConfig"];
  defaultSessionsDir: (typeof import("@xrkseek/server-config"))["defaultSessionsDir"];
  resolveXrkHome: (typeof import("@xrkseek/server-config"))["resolveXrkHome"];
  isHostRuntimePresetId: (typeof import("@xrkseek/server-config"))["isHostRuntimePresetId"];
  createHostManager: (typeof import("@xrkseek/server-host"))["createHostManager"];
};

/**
 * Listen-critical surface. Prefer `serve-runtime.cold.js` (single-file bundle)
 * so cold `xrkh web` / mobile guest skip the ~1000-module ESM walk. Fall back
 * to workspace packages when the cold file is absent (incomplete build).
 * Preset-server / minimal / llm / policy stay lazy until first agent resolve.
 */
type ServeRuntimeLoad = {
  readonly runtime: ServeRuntime;
  readonly via: "cold" | "graph";
};

async function loadServeRuntime(): Promise<ServeRuntimeLoad> {
  try {
    // Produced by apps/cli/scripts/bundle-serve-cold.mjs after tsc (not a TS input).
    const coldUrl = new URL("../serve-runtime.cold.js", import.meta.url);
    const cold = (await import(coldUrl.href)) as Partial<ServeRuntime>;
    if (
      typeof cold.createHostManager === "function" &&
      typeof cold.loadHostConfig === "function" &&
      typeof cold.resolveAgentPresetProfile === "function" &&
      typeof cold.defaultSessionsDir === "function" &&
      typeof cold.resolveXrkHome === "function" &&
      typeof cold.isHostRuntimePresetId === "function"
    ) {
      return {
        via: "cold",
        runtime: {
          resolveAgentPresetProfile: cold.resolveAgentPresetProfile,
          loadHostConfig: cold.loadHostConfig,
          defaultSessionsDir: cold.defaultSessionsDir,
          resolveXrkHome: cold.resolveXrkHome,
          isHostRuntimePresetId: cold.isHostRuntimePresetId,
          createHostManager: cold.createHostManager,
        },
      };
    }
  } catch {
    // Missing cold artifact — graph path below.
  }
  const [
    { resolveAgentPresetProfile },
    {
      loadHostConfig,
      defaultSessionsDir,
      resolveXrkHome,
      isHostRuntimePresetId,
    },
    { createHostManager },
  ] = await Promise.all([
    import("@xrkseek/server-face"),
    import("@xrkseek/server-config"),
    import("@xrkseek/server-host"),
  ]);
  return {
    via: "graph",
    runtime: {
      resolveAgentPresetProfile,
      loadHostConfig,
      defaultSessionsDir,
      resolveXrkHome,
      isHostRuntimePresetId,
      createHostManager,
    },
  };
}

/**
 * Agent factory that loads harness / minimal compositions on first use.
 * Prefetch the default harness path so the first turn overlaps bind work.
 */
export function createLazyServeAgentFactory(
  rt: ServeRuntime,
  hostPreset: string,
  workspaceRoot: string,
  policy?: PolicyEngine,
): AgentFactory {
  let harnessFactory: AgentFactory | undefined;
  let harnessLoading: Promise<AgentFactory> | undefined;
  let minimalParts:
    | {
        createMinimalComposition: (typeof import("@xrkseek/preset-minimal"))["createMinimalComposition"];
        resolveLlmFromEnv: (typeof import("@xrkseek/llm-registry"))["resolveLlmFromEnv"];
      }
    | undefined;
  let minimalLoading: Promise<NonNullable<typeof minimalParts>> | undefined;

  const loadHarnessFactory = (): Promise<AgentFactory> => {
    if (harnessFactory) return Promise.resolve(harnessFactory);
    if (!harnessLoading) {
      harnessLoading = import("@xrkseek/preset-server").then(
        ({ createServerAgentFactory }) => {
          harnessFactory = createServerAgentFactory({
            workspaceRoot,
            ...(policy ? { policy } : {}),
          });
          return harnessFactory;
        },
      );
    }
    return harnessLoading;
  };

  const loadMinimalParts = (): Promise<NonNullable<typeof minimalParts>> => {
    if (minimalParts) return Promise.resolve(minimalParts);
    if (!minimalLoading) {
      minimalLoading = Promise.all([
        import("@xrkseek/preset-minimal"),
        import("@xrkseek/llm-registry"),
      ]).then(([minimal, llm]) => {
        minimalParts = {
          createMinimalComposition: minimal.createMinimalComposition,
          resolveLlmFromEnv: llm.resolveLlmFromEnv,
        };
        return minimalParts;
      });
    }
    return minimalLoading;
  };

  const factory: AgentFactory = async (input) => {
    const profile = rt.resolveAgentPresetProfile(input.agentPreset, hostPreset);
    if (profile.composition === "minimal") {
      const parts = await loadMinimalParts();
      const fromFace = input.resolveLlm?.(input.sessionId);
      const fromEnv = fromFace
        ? undefined
        : parts.resolveLlmFromEnv(process.env);
      const composition = parts.createMinimalComposition({
        workspaceRoot: input.workspaceRoot || workspaceRoot,
        sessionStore: input.store,
        sessionId: input.sessionId,
        assemble: true,
        plugins: input.plugins,
        ...(fromFace
          ? { llm: fromFace }
          : fromEnv
            ? { llm: fromEnv.adapter }
            : {}),
        ...(policy ? { policy } : {}),
        ...(input.resolveImage ? { resolveImage: input.resolveImage } : {}),
        ...(input.toolSearchState
          ? { toolSearchState: input.toolSearchState }
          : {}),
      });
      return composition.createAgent();
    }
    const create = await loadHarnessFactory();
    return create(input);
  };

  // Prefetch harness while Face/store/HTTP bind (Desktop Host same class).
  void loadHarnessFactory();
  return factory;
}

export async function runServe(args: ParsedArgs): Promise<number> {
  const log = createCliLogger(
    resolveLogLevel({ verbose: args.verbose, quiet: args.quiet }),
  );
  // First visible line — before the server-host ESM graph compiles.
  log.info("xrkh web: starting…");

  try {
    return await runServeInner(args, log);
  } catch (err) {
    await reportCliStartupFailure(err, args.preset);
    return 1;
  }
}

async function runServeInner(
  args: ParsedArgs,
  log: CliLogger,
): Promise<number> {
  const loadStarted = Date.now();
  // Plugin inventory is only needed after listen (reconcile / list). Loading it
  // here pinned cold open on a ~1s CLI plugin graph beside the Host cold file.
  const [loaded, { establishProductHomeSeeds }] = await Promise.all([
    loadServeRuntime(),
    import("../user-skill-seeds.js"),
  ]);
  const rt = loaded.runtime;
  log.info(
    `xrkh web: host modules ready via ${loaded.via} (${Date.now() - loadStarted}ms)`,
  );

  // Product establish: seed system data (~/.xrk), never the workspace.
  // First home: await so the first prompt sees standing/skills. Warm home:
  // background like Desktop Host — fingerprinting the seed tree must not pin
  // cold `xrkh web` listen (reboot / reopen).
  const home = rt.resolveXrkHome();
  const seedLog = (msg: string) => {
    log.info(msg);
  };
  const standingManifest = path.join(home, ".standing-seed-manifest.json");
  const firstHomeEstablish = !existsSync(standingManifest);
  const seedWork = establishProductHomeSeeds(home, seedLog).catch(
    (err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      log.warn(`home seeds: ${message}`);
      return undefined;
    },
  );
  if (firstHomeEstablish) {
    await seedWork;
  } else {
    void seedWork;
  }

  const patch: Record<string, unknown> = {
    ...args.patch,
    workspaceRoot: args.workspace,
    preset: args.preset,
  };
  if (args.host) patch.host = args.host;
  if (args.port !== undefined) patch.port = args.port;

  const config = rt.loadHostConfig({ patch });
  assertSafeHost(config.runtime.host);

  if (args.force && config.runtime.port > 0) {
    await forceFreeXrkPort(config.runtime.port, log);
  }

  const preset = rt.isHostRuntimePresetId(args.preset)
    ? args.preset
    : config.runtime.preset;

  const policy = config.runtime.policyFile
    ? await (async () => {
        const { createPolicyEngineFromFile } = await import("@xrkseek/policy");
        return createPolicyEngineFromFile(config.runtime.policyFile!);
      })()
    : undefined;

  const webDist = await ensureProductWebDist(config.runtime.webDist);
  const sessionsDir = args.persist
    ? (config.runtime.sessionsDir?.trim() || rt.defaultSessionsDir())
    : undefined;

  log.info("xrkh web: binding Host…");
  const manager = rt.createHostManager();
  const factory = createLazyServeAgentFactory(
    rt,
    preset,
    config.runtime.workspaceRoot,
    policy,
  );
  const runtime = {
    ...config.runtime,
    preset,
    webDist,
  } as typeof config.runtime & { sessionsDir?: string };
  if (sessionsDir) runtime.sessionsDir = sessionsDir;
  else delete runtime.sessionsDir;

  const instance = await manager.spawn(
    {
      ...config,
      runtime,
    },
    factory,
    { logger: log, version: readCliVersion() },
  );

  const health = instance.health();
  const port = health.port ?? config.runtime.port;
  const origin = `http://${config.runtime.host}:${port}`;
  if (port > 0) writeHostLock(port);
  log.info(`xrkh serve  ${origin}/`);
  const uiRel = path.relative(repoRoot(), webDist) || webDist;
  log.info(`  workspace=${config.runtime.workspaceRoot}`);
  log.info(
    `  preset=${preset}  ui=${uiRel}  sessions=${sessionsDir ?? "memory"}`,
  );
  log.info(
    `  mcpAllow=${health.mcpAllowConnect ? "on" : "off"}  log=${log.level}`,
  );
  // After listen: plugin inventory / reconcile (was on the cold-open critical path).
  const pluginApi = await import("../plugin/index.js");
  const pluginsDir =
    config.runtime.pluginsDir?.trim() ||
    (existsSync(pluginApi.resolvePluginsDir())
      ? pluginApi.resolvePluginsDir()
      : undefined);
  if (pluginsDir) {
    // Heal bare↔scoped ModuleLoader stamps left by older installs, prune
    // orphan staging, refresh web/boot.json before the shell boots plugins.
    pluginApi.reconcilePluginsDir(pluginsDir, {
      log: (line) => log.info(line),
      warn: (line) => log.warn(line),
    });
    const inventory = pluginApi.listPlugins({ pluginsDir });
    const processIds = health.plugins ?? [];
    const processTip = health.pluginsDeferred
      ? "deferred"
      : String(processIds.length);
    log.info(
      `  pluginsDir=${pluginsDir}  inventory=${inventory.length}  process=${processTip}`,
    );
    if (log.level === "debug") {
      const pluginLog = log.child("plugin");
      for (const e of inventory) {
        pluginLog.debug(`${e.name}@${e.version} (${e.kind})`);
      }
      for (const id of processIds) {
        pluginLog.debug(`process ${id}`);
      }
      const bootPath = path.join(pluginsDir, "web", "boot.json");
      if (existsSync(bootPath)) {
        try {
          const boot = JSON.parse(readFileSync(bootPath, "utf8")) as {
            entries?: readonly { id?: string }[];
          };
          pluginLog.debug(
            `web overlay boot entries=${boot.entries?.length ?? 0}`,
          );
        } catch (err: unknown) {
          pluginLog.warn(
            `web/boot.json unreadable: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
    }
  } else {
    log.info("  pluginsDir=(none)");
  }
  if (config.credentials.apiKey) {
    log.info("  apiKey=set");
  }
  if (policy) log.info("  policy=on");
  const userHome = path.resolve(os.homedir());
  const ws = path.resolve(config.runtime.workspaceRoot);
  if (ws === userHome || ws.startsWith(userHome + path.sep + ".xrk")) {
    log.info(
      "  tip: workspace is your user home (or ~/.xrk) — prefer `cd <project> && xrkh web`",
    );
  }
  log.info(
    "  tip: Ctrl+C stop · `xrkh restart` stops this Host · `web --force` only kills verified XRK listeners",
  );

  if (args.open) {
    openProductUrl(`${origin}/`, log);
  }

  /**
   * Idempotent stop. First Ctrl+C starts teardown; further signals force-exit
   * so a hung `http.close` (open SSE / WS) cannot spam "shutting down..." or
   * stack Server `close` listeners (MaxListenersExceededWarning).
   */
  let stopState: "running" | "stopping" = "running";
  const onSignal = (signal: NodeJS.Signals) => {
    if (stopState === "stopping") {
      log.warn(`${signal} again — force exit`);
      process.exit(1);
      return;
    }
    stopState = "stopping";
    log.info("shutting down...");
    if (port > 0) clearHostLock(port);
    void manager
      .stopAll()
      .then(() => {
        process.exit(0);
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        log.error(`shutdown failed: ${message}`);
        process.exit(1);
      });
  };
  process.on("SIGINT", () => {
    onSignal("SIGINT");
  });
  process.on("SIGTERM", () => {
    onSignal("SIGTERM");
  });

  await new Promise(() => {});
  return 0;
}

/** Dump server-preset config for `dump-config --preset server`. */
export async function dumpServeConfig(
  args: ParsedArgs,
): Promise<Record<string, unknown>> {
  const { createServerComposition } = await import("@xrkseek/preset-server");
  return createServerComposition({
    workspaceRoot: args.workspace,
  }).dumpConfig(args.patch);
}
