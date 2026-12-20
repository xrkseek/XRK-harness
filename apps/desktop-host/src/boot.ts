/**
 * Boot XRK Host via createHostManager (compose / Face / serve stack) on
 * **127.0.0.1 loopback** ([ADR-0008](../../../docs/adr/0008-desktop-shell-private-host.md)).
 *
 * Same posture as DSH Desktop: Electron loads `http://127.0.0.1:<port>`;
 * Node IPC is lifecycle-only. No Electron framed Face pipes (ConPTY-safe).
 *
 * Heavy Host graph is loaded **after** the first stderr line — otherwise the
 * Desktop child sits silent for ~2s while `@xrkseek/server-host` compiles.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentFactory, HostInstance } from "@xrkseek/server-host";

export const DESKTOP_HOST_PACKAGE_NAME =
  "@xrkseek/harness-desktop-host" as const;

export interface BootedDesktopHost {
  readonly instance: HostInstance;
  readonly hostVersion: string;
  /** Loopback Face origin, e.g. `http://127.0.0.1:43129`. */
  readonly origin: string;
  fetch(request: Request): Promise<Response>;
  dispose(): Promise<void>;
}

function packageVersion(): string {
  try {
    const pkgPath = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "package.json",
    );
    const raw = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      version?: string;
    };
    return typeof raw.version === "string" ? raw.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function hostLog(kind: "info" | "warn" | "error", msg: string): void {
  const prefix =
    kind === "info"
      ? DESKTOP_HOST_PACKAGE_NAME
      : `${DESKTOP_HOST_PACKAGE_NAME} ${kind}`;
  process.stderr.write(`${prefix}: ${msg}\n`);
}

/**
 * Advertise Face `canOpenPath` / pickDirectory for this Desktop Host process.
 * Reuses existing `host.openPath` · `host.pickDirectory` — no second opener.
 */
export function declareDesktopNativeOpenCapabilities(
  env: NodeJS.ProcessEnv = process.env,
): void {
  env.XRK_NATIVE_OPEN = "1";
}

/**
 * Declare `XRK_SURFACE=desktop` so Workspace inject emits `## Runtime surface`
 * and the model can tell the Electron shell from `xrkh web` / browser.
 * Does not overwrite an explicit env value (CI / nested Host).
 */
export function declareDesktopRuntimeSurface(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env.XRK_SURFACE === undefined) env.XRK_SURFACE = "desktop";
}

/**
 * Spawn the standard Host composition listening on 127.0.0.1 (ephemeral port).
 * Declares native path capabilities (`XRK_NATIVE_OPEN`) and runtime surface
 * (`XRK_SURFACE=desktop`) so Face / inject match the Electron shell.
 * Establishes `{XRK_HOME}` seeds in the background so loopback listen is not
 * blocked by hashing the seed tree.
 */
export async function bootXrkDesktopHost(options: {
  readonly projectDir: string;
  readonly webDist?: string;
  readonly workspaceRoot?: string;
}): Promise<BootedDesktopHost> {
  declareDesktopNativeOpenCapabilities();
  declareDesktopRuntimeSurface();

  const bootStarted = Date.now();
  hostLog("info", "starting…");

  // Listen-critical graph only. `preset-server` (~1.5s alone, ~0.2–0.3s on
  // top of server-host when parallel) waits until the first agent resolve so
  // cold reopen can match warm Host ready + session.list as closely as the
  // remaining server-host floor allows. Seeds stay fully off the critical path.
  const [
    { createHostManager },
    { defaultSessionsDir, loadHostConfig, resolveXrkHome },
    { clearHostLock, writeHostLock },
  ] = await Promise.all([
    import("@xrkseek/server-host"),
    import("@xrkseek/server-config"),
    import("@xrkseek/harness-cli/host-lock"),
  ]);
  hostLog(
    "info",
    `host modules ready (${Date.now() - bootStarted}ms)`,
  );

  const home = resolveXrkHome();
  // Do not block loopback listen on hashing/copying skill seeds.
  void import("@xrkseek/harness-cli/home-seeds")
    .then(({ establishProductHomeSeeds }) =>
      establishProductHomeSeeds(home, (msg) => {
        hostLog("info", msg);
      }),
    )
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      hostLog("warn", `home seeds: ${message}`);
    });

  const webDist =
    options.webDist?.trim() ||
    process.env.XRK_DESKTOP_WEB_DIST?.trim() ||
    process.env.XRK_WEB_DIST?.trim() ||
    path.resolve(options.projectDir, "web-dist");

  // Packaged desktop cwd is `resources/host`; never treat that as a coding
  // workspace. Default to 向阳空间 so Face `create(launchRoot)` is a no-op.
  const workspaceRoot =
    options.workspaceRoot?.trim() ||
    process.env.XRK_WORKSPACE_ROOT?.trim() ||
    path.join(resolveXrkHome(), "xiangyang-workspace");

  const config = loadHostConfig({
    patch: {
      workspaceRoot,
      webDist,
      // DSH Desktop posture: loopback only — never 0.0.0.0.
      host: "127.0.0.1",
      port: 0,
      listen: true,
      preset: "harness",
    },
  });

  // Same as `xrkh serve --persist`: share ~/.xrk/sessions with CLI/web.
  const sessionsDir =
    config.runtime.sessionsDir?.trim() || defaultSessionsDir();

  hostLog("info", "binding Host…");
  const manager = createHostManager();
  // Lazy harness factory: first turn / pending-admit replay pays preset-server;
  // HTTP listen + session.list do not.
  let harnessFactory: AgentFactory | undefined;
  let harnessFactoryLoading: Promise<AgentFactory> | undefined;
  const loadHarnessFactory = (): Promise<AgentFactory> => {
    if (harnessFactory) return Promise.resolve(harnessFactory);
    if (!harnessFactoryLoading) {
      harnessFactoryLoading = import("@xrkseek/preset-server").then(
        ({ createServerAgentFactory }) => {
          harnessFactory = createServerAgentFactory({
            workspaceRoot: config.runtime.workspaceRoot,
          });
          return harnessFactory;
        },
      );
    }
    return harnessFactoryLoading;
  };
  const factory: AgentFactory = async (input) => {
    const create = await loadHarnessFactory();
    return create(input);
  };
  // Prefetch while Face/store/HTTP bind — overlaps the ~150ms residual
  // preset-server graph without pinning "modules ready".
  void loadHarnessFactory();
  const hostVersion = packageVersion();
  const instance = await manager.spawn(
    {
      ...config,
      runtime: {
        ...config.runtime,
        sessionsDir,
        host: "127.0.0.1",
        port: 0,
        listen: true,
      },
    },
    factory,
    {
      // Prefer Electron app version when the shell stamped XRK_PRODUCT_VERSION;
      // otherwise Face falls back to this desktop-host package stamp.
      version: process.env.XRK_PRODUCT_VERSION?.trim() || hostVersion,
      logger: {
        info: (msg) => {
          hostLog("info", msg);
        },
        debug: () => undefined,
        warn: (msg) => {
          hostLog("warn", msg);
        },
        error: (msg) => {
          hostLog("error", msg);
        },
      },
    },
  );

  const port = instance.health().port;
  if (typeof port !== "number" || port <= 0) {
    await instance.stop();
    throw new Error(
      `${DESKTOP_HOST_PACKAGE_NAME}: Host did not bind a loopback port`,
    );
  }
  const origin = `http://127.0.0.1:${String(port)}`;
  try {
    writeHostLock(port);
  } catch (error) {
    hostLog(
      "warn",
      `host lock not written: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  return {
    instance,
    hostVersion: process.env.XRK_PRODUCT_VERSION?.trim() || hostVersion,
    origin,
    fetch: (request) => instance.http.fetch(request),
    dispose: () => {
      clearHostLock(port);
      return instance.stop();
    },
  };
}
