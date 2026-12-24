/**
 * Electron process entry ([ADR-0008](../../../docs/adr/0008-desktop-shell-private-host.md)).
 *
 * Wires: single-instance · window lifecycle · private Host on **127.0.0.1
 * loopback** (DSH Desktop posture) · narrow preload · update coordinator.
 * Product UI stays on `xrk-app://` for the whole session; Host Fetch is
 * bridged into the custom protocol after IPC `ready` (no loopback remount).
 */

import path from "node:path";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  powerSaveBlocker,
  protocol,
  session,
  shell,
} from "electron";
import {
  desktopMediaPermissionCheckHandler,
  desktopMediaPermissionRequestHandler,
} from "./media-permissions.js";
import { DESKTOP_BUILDER_CONFIG } from "./package-targets.js";
import { registerDesktopIpcHandlers } from "./desktop-ipc.js";
import {
  preventIdleSleepPrefPath,
  readPreventIdleSleepEnabled,
  resolvePreventIdleSleepEnabled,
  writePreventIdleSleepEnabled,
} from "./prevent-idle-sleep.js";
import { DesktopSleepInhibitor } from "./sleep-inhibitor.js";
import {
  getDesktopHostPhase,
  getLastHostFailure,
  isDesktopHostFetchReady,
  markDesktopHostFetchReady,
  publishDesktopHostFailed,
  publishDesktopHostPhase,
  resetDesktopHostFetchReady,
  scheduleDesktopHostFetchAttach,
  type DesktopHostBringUpHandle,
} from "./desktop-host-attach.js";
import { startDesktopMain } from "./desktop-bootstrap.js";
import {
  desktopSplashBackgroundColor,
  resolveDesktopColorScheme,
  resolveDesktopShellLocaleTag,
  resolveDesktopThemePreference,
  type DesktopColorScheme,
} from "./boot-appearance.js";
import {
  attachDesktopNavigationGuard,
  desktopAppIndexUrl,
  DESKTOP_PROTOCOL_PRIVILEGES,
  DESKTOP_PROTOCOL_SCHEME,
  handleDesktopProtocolRequest,
} from "./protocol.js";
import {
  DESKTOP_WEB_PREFERENCES,
  DESKTOP_WINDOW_DEFAULTS,
  desktopWindowPlatformOptions,
} from "./window-lifecycle.js";
import { isDesktopUpdateFeedEnabled } from "./app-update-config.js";
import { tryCreateDesktopElectronUpdater } from "./desktop-electron-updater.js";
import {
  installDesktopApplicationMenu,
  publishDesktopUpdateState,
  runDesktopManualUpdateCheck,
} from "./desktop-update-shell.js";
import { resolveDesktopLocale } from "./locale.js";
import { DESKTOP_IPC, type DesktopUpdateState } from "./ipc.js";
import { DesktopUpdateCoordinator } from "./update-coordinator.js";
import {
  DesktopUpdateSchedule,
  resolveDesktopUpdateScheduleConfig,
} from "./update-schedule.js";
import {
  resolveDesktopWebRoot,
  resolveDesktopWindowIconPath,
} from "./web-root.js";
import {
  applyCliCommandLink,
  cliCommandBinDir,
  cliCommandPrefPath,
  mergePosixProfile,
  POSIX_CLI_PROFILES,
  readCliCommandEnabled,
  writeCliCommandEnabled,
} from "./cli-command.js";
import { DesktopHostProcess } from "./host-process.js";
import {
  resolvePackagedDesktopHostRuntime,
  resolveUnpackagedDesktopHostRuntime,
} from "./host-runtime.js";
import {
  resolveDesktopDevelopmentLayout,
  resolveDesktopHarnessHome,
  resolveDesktopHostCompileCacheDir,
} from "./paths.js";
import {
  productHomePrefPath,
  readProductHomePref,
  validateProductHomePath,
  writeProductHomePref,
} from "./product-home-pref.js";
import type { DesktopProductHomeState } from "./ipc.js";
import { XRK_HOME_ENVS } from "@xrkseek/server-config";

/** Sandboxed preload must be CommonJS (`emit-preload.mjs` → `preload-app.cjs`). */
const PRELOAD_APP = fileURLToPath(
  new URL("./preload-app.cjs", import.meta.url),
);
const DESKTOP_APP_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

/** Electron userData — never under `{XRK_HOME}` (chicken-egg for home pref). */
function desktopElectronUserData(): string {
  if (app.isPackaged) return app.getPath("userData");
  return resolveDesktopDevelopmentLayout(DESKTOP_APP_ROOT).electronUserData;
}

function desktopProductHomePrefFile(): string {
  return productHomePrefPath(desktopElectronUserData());
}

function harnessHomeEnvSet(env: NodeJS.ProcessEnv = process.env): boolean {
  for (const key of XRK_HOME_ENVS) {
    const raw = env[key]?.trim();
    if (raw) return true;
  }
  return false;
}

/** Boot-time harness home — sticky for this process (pref edits need restart). */
let bootHarnessHome: string | undefined;
let bootHarnessSource: "env" | "pref" | "default" | undefined;

function resolveDefaultDesktopHome(): string {
  return resolveDesktopHarnessHome({
    isPackaged: app.isPackaged,
    desktopAppRoot: DESKTOP_APP_ROOT,
  });
}

/** Harness home for pre-Host Settings peeks (theme + locale). */
function desktopHarnessHome(): string {
  if (bootHarnessHome !== undefined) return bootHarnessHome;
  if (harnessHomeEnvSet()) {
    bootHarnessSource = "env";
  } else if (readProductHomePref(desktopProductHomePrefFile())) {
    bootHarnessSource = "pref";
  } else {
    bootHarnessSource = "default";
  }
  const pref = readProductHomePref(desktopProductHomePrefFile());
  bootHarnessHome = resolveDesktopHarnessHome({
    isPackaged: app.isPackaged,
    desktopAppRoot: DESKTOP_APP_ROOT,
    ...(pref !== undefined ? { productHomePref: pref } : {}),
  });
  return bootHarnessHome;
}

function desktopProductHomeState(): DesktopProductHomeState {
  const activePath = desktopHarnessHome();
  const prefPath = readProductHomePref(desktopProductHomePrefFile()) ?? "";
  const nextPath = harnessHomeEnvSet()
    ? resolveDesktopHarnessHome({
        isPackaged: app.isPackaged,
        desktopAppRoot: DESKTOP_APP_ROOT,
        env: process.env,
      })
    : prefPath || resolveDefaultDesktopHome();
  return {
    activePath,
    prefPath,
    source: bootHarnessSource ?? "default",
    restartRequired: path.resolve(nextPath) !== path.resolve(activePath),
  };
}

/**
 * Shell locale tag: product Settings `locale.preference` wins over OS so
 * splash hints / menus / IPC match Language in Settings before Host is up.
 */
function desktopShellLocaleTag(): string {
  return resolveDesktopShellLocaleTag(desktopHarnessHome(), app.getLocale());
}

/** Product window / dialog title — owned by `locale.ts` dictionaries. */
function desktopWindowTitle(): string {
  return resolveDesktopLocale(desktopShellLocaleTag()).messages.windowTitle;
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: DESKTOP_PROTOCOL_PRIVILEGES.scheme,
    privileges: { ...DESKTOP_PROTOCOL_PRIVILEGES.privileges },
  },
]);

// Jump list / pin title use app.getName(). Packaged package.json `name` is the
// npm id; unpackaged Electron defaults to "Electron".
app.setName(DESKTOP_BUILDER_CONFIG.productName);

// Isolate unpackaged Electron from the installed product before the
// single-instance lock (Windows mutex keys off userData). `dev:desktop`
// stamps ELECTRON_USER_DATA_DIR → `.desktop-build/development/electron-user-data`.
const electronUserDataDir = process.env.ELECTRON_USER_DATA_DIR?.trim();
if (electronUserDataDir) {
  mkdirSync(electronUserDataDir, { recursive: true });
  app.setPath("userData", electronUserDataDir);
}

// Windows: must call before creating windows. Electron's fallback AUMID is
// `electron.app.<ProductName>` (application_info_win.cc). Share one id with
// Start Menu / Desktop shortcuts — never with monorepo electron.exe (.dev).
if (process.platform === "win32") {
  app.setAppUserModelId(
    app.isPackaged
      ? DESKTOP_BUILDER_CONFIG.appId
      : `${DESKTOP_BUILDER_CONFIG.appId}.dev`,
  );
}

/** Resolve splash floor from durable Settings (Host not up yet). */
function resolveBootColorScheme(): DesktopColorScheme {
  return resolveDesktopColorScheme(
    resolveDesktopThemePreference(desktopHarnessHome()),
    nativeTheme.shouldUseDarkColors,
  );
}

/**
 * Brand icon path for the main window.
 * git-repository-manager: `icon: path.join(__dirname, 'assets', 'icon.ico')`
 * — pass a **string path**, not `nativeImage.createFromPath` (asar → empty).
 */
function resolveMainWindowBrandIconPath(): string | undefined {
  return resolveDesktopWindowIconPath({
    platform: process.platform,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    desktopAppRoot: DESKTOP_APP_ROOT,
  });
}

function createMainBrowserWindow(): BrowserWindow {
  // git-repository-manager: only `icon: path.join(__dirname, 'assets', 'icon.ico')`.
  // No setIcon / setAppDetails — those fight Win32 AUMID + shortcut grouping.
  const brandIconPath = resolveMainWindowBrandIconPath();
  const colorScheme = resolveBootColorScheme();
  const window = new BrowserWindow({
    ...DESKTOP_WINDOW_DEFAULTS,
    backgroundColor: desktopSplashBackgroundColor(colorScheme),
    ...desktopWindowPlatformOptions(process.platform),
    title: desktopWindowTitle(),
    ...(brandIconPath !== undefined ? { icon: brandIconPath } : {}),
    webPreferences: {
      ...DESKTOP_WEB_PREFERENCES,
      preload: PRELOAD_APP,
    },
  });
  window.setTitle(desktopWindowTitle());
  // Deny in-app popups; open https OAuth / verify URLs in the system browser.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https:") || url.startsWith("http:")) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });
  attachDesktopNavigationGuard(window.webContents, DESKTOP_PROTOCOL_SCHEME);
  // Abort Host auto-restart on close; kick Host shutdown so sessions.lock can
  // free before a fast relaunch (before-quit awaits the same stop promise).
  window.on("close", () => {
    desktopAbsorbQuit = false;
    void requestDesktopHostShutdown();
  });
  return window;
}

function focusedOrPrimaryWindow(): BrowserWindow | undefined {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused !== null && focused !== undefined && !focused.isDestroyed()) {
    return focused;
  }
  return BrowserWindow.getAllWindows().find((window) => !window.isDestroyed());
}

function broadcastUpdate(state: DesktopUpdateState): DesktopUpdateState {
  return publishDesktopUpdateState(BrowserWindow.getAllWindows(), state);
}

/**
 * Host Fetch bridge for `xrk-app://` (set after IPC `ready`, cleared on
 * detach / quit). Product HTML stays on packaged disk; Face / sidebar /
 * community HTTP forward here.
 */
let desktopHostFetchApp:
  | ((request: Request) => Promise<Response>)
  | undefined;

/** Product index on `xrk-app://` — one document for Host + plugin splash. */
function loadProductShell(window: BrowserWindow): void {
  void window.loadURL(
    desktopAppIndexUrl(DESKTOP_PROTOCOL_SCHEME, {
      platform: process.platform,
      colorScheme: resolveBootColorScheme(),
    }),
  );
}

let desktopHost: DesktopHostProcess | undefined;
/** Active bring-up scheduler (auto-restart + manual rebring). */
let desktopHostBringUp: DesktopHostBringUpHandle | undefined;
/** Single-flight Host teardown (window close + before-quit share one stop). */
let desktopHostShutdown: Promise<void> | undefined;
/**
 * Single-flight quit gate: Host stop → either rebring (shortcut during quit)
 * or allow process exit. Must arm exactly once per quit attempt so a
 * second-instance flag set before the first before-quit still resumes.
 */
let desktopQuitArm: Promise<void> | undefined;
/** After awaited Host stop, allow before-quit to proceed without re-blocking. */
let desktopHostShutdownDone = false;
/**
 * Shortcut relaunch while we were exiting: cancel quit and rebring Host after
 * the in-flight stop finishes (avoids splash on a dying Host).
 */
let desktopRelaunchDuringQuit = false;
/** Set while quitting so Host exit does not auto-restart into a dying app. */
let desktopQuitting = false;
/**
 * Update `quitAndInstall` path: never cancel quit into a shortcut rebring.
 */
let desktopUpdateRestarting = false;
/**
 * After cancelling quit + rebring, absorb the trailing `window-all-closed` →
 * `app.quit()` so it does not tear down the Host we just respawned.
 * Cleared on the next real window close.
 */
let desktopAbsorbQuit = false;
let updateCoordinator: DesktopUpdateCoordinator | undefined;
let updateSchedule: DesktopUpdateSchedule | undefined;
/** Codex-style idle-sleep inhibitor (display may still blank). */
let sleepInhibitor: DesktopSleepInhibitor | undefined;

/** Hard ceiling so a wedged Host never leaves the shell "Not responding". */
const DESKTOP_QUIT_HOST_BUDGET_MS = 3_500;

/**
 * Stop the Desktop Host once. Window close starts this early; before-quit
 * awaits it so a double-click relaunch does not hit a live sessions.lock.
 */
function requestDesktopHostShutdown(): Promise<void> {
  desktopQuitting = true;
  desktopHostFetchApp = undefined;
  resetDesktopHostFetchReady();
  const host = desktopHost;
  desktopHost = undefined;
  if (host === undefined) {
    return desktopHostShutdown ?? Promise.resolve();
  }
  // Tight budgets: prefer a dead-PID reclaimable lock over a 10s graceful hang.
  // Sum (1.5+1+1) ≤ quit budget so withQuitBudget rarely races ahead of SIGKILL.
  desktopHostShutdown ??= host
    .stop({ gracefulMs: 1_500, termMs: 1_000, killMs: 1_000 })
    .catch((error: unknown) => {
      console.error(error);
    });
  return desktopHostShutdown;
}

function noteDesktopRelaunchDuringQuit(): void {
  if (desktopUpdateRestarting) return;
  if (!desktopQuitting && desktopHostShutdown === undefined) return;
  desktopRelaunchDuringQuit = true;
}

function resumeDesktopAfterQuitRelaunch(): void {
  desktopRelaunchDuringQuit = false;
  desktopQuitting = false;
  desktopHostShutdown = undefined;
  desktopHostShutdownDone = false;
  desktopQuitArm = undefined;
  // window-all-closed may still call app.quit() after this resume.
  desktopAbsorbQuit = true;
  const webRoot = desktopWebRoot;
  if (webRoot === undefined) return;
  if (desktopHostBringUp !== undefined) {
    desktopHostBringUp.rebring();
    return;
  }
  beginDesktopHostBringUp(webRoot);
}

function withQuitBudget(stop: Promise<void>): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(), DESKTOP_QUIT_HOST_BUDGET_MS);
    timer.unref?.();
    void stop.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * One stop → one decision (rebring vs exit). Window-close may already have
 * started `requestDesktopHostShutdown`; before-quit and second-instance share
 * this arm so relaunch never loses the resume finally.
 */
function armDesktopHostQuit(): Promise<void> {
  if (desktopQuitArm !== undefined) return desktopQuitArm;
  sleepInhibitor?.dispose();
  sleepInhibitor = undefined;
  desktopQuitArm = withQuitBudget(requestDesktopHostShutdown()).finally(() => {
    desktopQuitArm = undefined;
    if (desktopRelaunchDuringQuit && !desktopUpdateRestarting) {
      resumeDesktopAfterQuitRelaunch();
      return;
    }
    desktopHostShutdownDone = true;
    app.quit();
  });
  return desktopQuitArm;
}

function ensureSleepInhibitor(): DesktopSleepInhibitor {
  if (sleepInhibitor === undefined) {
    sleepInhibitor = new DesktopSleepInhibitor(powerSaveBlocker);
    sleepInhibitor.setEnabled(
      resolvePreventIdleSleepEnabled(desktopHarnessHome()),
    );
  }
  return sleepInhibitor;
}

async function startDesktopHostCarrier(
  webRoot: string,
  hooks: {
    readonly onSpawned?: () => void;
    readonly attempt?: number;
  } = {},
): Promise<DesktopHostProcess | undefined> {
  try {
    const runtime = app.isPackaged
      ? resolvePackagedDesktopHostRuntime(process.resourcesPath)
      : resolveUnpackagedDesktopHostRuntime({
          desktopAppRoot: DESKTOP_APP_ROOT,
          webDist: webRoot,
        });
    const xrkHome = desktopHarnessHome();
    const attempt = hooks.attempt ?? 0;
    const host = new DesktopHostProcess(runtime.nodeExecutable, runtime.projectDir, {
      entry: runtime.entry,
      // Cold start may be slow; mid-session restarts must not pin UI for 120s.
      readyTimeoutMs: attempt === 0 ? 120_000 : 30_000,
      env: {
        XRK_HOME: xrkHome,
        XRK_WEB_DIST: runtime.webDist,
        // Bundled harness-cli — Settings plugin mutate never falls back to PATH.
        XRK_HARNESS_BIN: runtime.harnessCliBin,
        XRK_SURFACE: "desktop",
        NODE_COMPILE_CACHE: resolveDesktopHostCompileCacheDir(xrkHome),
      },
      ...(hooks.onSpawned !== undefined ? { onSpawned: hooks.onSpawned } : {}),
      onEarlyDeath: () => {
        desktopHostFetchApp = undefined;
        if (desktopHost !== undefined) desktopHost = undefined;
        resetDesktopHostFetchReady();
      },
    });
    await host.start();
    desktopHost = host;
    return host;
  } catch (error) {
    // Scheduler retries, then onFailed shows this message. Swallowing it
    // replaced the real cause (session lock, missing node) with a generic line.
    console.error(error);
    throw error instanceof Error ? error : new Error(String(error));
  }
}

let desktopWebRoot: string | undefined;

function liveHostWindows(): Electron.WebContents[] {
  return BrowserWindow.getAllWindows()
    .filter((win) => !win.isDestroyed())
    .map((win) => win.webContents);
}

function beginDesktopHostBringUp(webRoot: string): void {
  resetDesktopHostFetchReady();
  desktopHostBringUp = scheduleDesktopHostFetchAttach({
    start: (hooks) =>
      startDesktopHostCarrier(webRoot, {
        attempt: hooks.attempt,
        ...(hooks.onSpawned !== undefined ? { onSpawned: hooks.onSpawned } : {}),
      }),
    onPhase: (phase) => {
      publishDesktopHostPhase(phase, DESKTOP_IPC.hostPhase, liveHostWindows());
    },
    attach: (host) => {
      // Keep the existing `xrk-app://` document — wire Fetch, then mark ready
      // so the same React splash continues into plugin / Face boot.
      // Missing origin is handled by the scheduler (stop + restart budget).
      if (host.faceOrigin === undefined) return;
      desktopHostFetchApp = (request) => host.fetch(request);
      markDesktopHostFetchReady(
        DESKTOP_IPC.hostReady,
        DESKTOP_IPC.hostPhase,
        liveHostWindows(),
      );
    },
    detach: () => {
      desktopHostFetchApp = undefined;
      desktopHost = undefined;
    },
    restartMaxAttempts: 5,
    restartDelayMs: 750,
    shouldAbortRestart: () => desktopQuitting,
    onFailed: (error) => {
      publishDesktopHostFailed(
        DESKTOP_IPC.hostFailed,
        liveHostWindows(),
        error.message,
      );
      // Mid-session death already has footer / splash retry chrome. A blocking
      // OS dialog on top of a reconnecting renderer is how the shell feels
      // "frozen" (custom close needs IPC). Cold start (no window yet) still
      // needs the box.
      const liveWindows = BrowserWindow.getAllWindows().filter(
        (win) => !win.isDestroyed(),
      );
      if (liveWindows.length === 0) {
        dialog.showErrorBox(
          desktopWindowTitle(),
          `Desktop Host failed to start:\n${error.message}`,
        );
      }
    },
  });
}

const ownsDesktopInstance = startDesktopMain(app, {
  createWindow: () => createMainBrowserWindow(),
  loadPrimary: (window) => {
    // React HARNESS splash from packaged webRoot — Host Fetch attaches later
    // without remounting (seamless Host → plugins → Face).
    loadProductShell(window as BrowserWindow);
  },
  getWindowCount: () => BrowserWindow.getAllWindows().length,
  singleInstance: {
    onSecondInstance: () => {
      noteDesktopRelaunchDuringQuit();
      // If before-quit already armed a stop, keep the gate; otherwise a
      // window-close-only teardown still needs the resume finally.
      if (desktopRelaunchDuringQuit) void armDesktopHostQuit();
    },
  },
  onInstanceOwned: () => {
    try {
      desktopWebRoot = resolveDesktopWebRoot({
        isPackaged: app.isPackaged,
        appPath: app.getAppPath(),
        resourcesPath: process.resourcesPath,
      });
    } catch (error) {
      console.error(error);
      dialog.showErrorBox(
        desktopWindowTitle(),
        error instanceof Error ? error.message : String(error),
      );
      app.quit();
      return;
    }
    beginDesktopHostBringUp(desktopWebRoot);
  },
  onReady: () => {
    const webRoot = desktopWebRoot;
    if (webRoot === undefined) return;
    const xrkHome = desktopHarnessHome();
    const overlayRoot = path.join(xrkHome, "plugins", "web");
    // Host ASR (composer mic + Settings 「试一句」) needs media capture on
    // `xrk-app://` / loopback. Context-menu Paste uses `xrkDesktop.clipboard`
    // (Electron module), not Chromium clipboard-read.
    session.defaultSession.setPermissionRequestHandler(
      (webContents, permission, callback, details) => {
        desktopMediaPermissionRequestHandler(
          webContents,
          permission,
          callback,
          details,
        );
      },
    );
    session.defaultSession.setPermissionCheckHandler(
      (webContents, permission, requestingOrigin) =>
        desktopMediaPermissionCheckHandler(
          webContents,
          permission,
          requestingOrigin,
        ),
    );
    protocol.handle(DESKTOP_PROTOCOL_SCHEME, (request) =>
      handleDesktopProtocolRequest(request, {
        webRoot,
        overlayRoot,
        ...(desktopHostFetchApp !== undefined
          ? { fetchApp: desktopHostFetchApp }
          : {}),
      }),
    );
    registerDesktopShellIpc();
    void bootstrapDesktopUpdates();
  },
});

app.on("before-quit", (event) => {
  if (desktopHostShutdownDone) return;
  if (desktopAbsorbQuit) {
    desktopAbsorbQuit = false;
    event.preventDefault();
    return;
  }
  event.preventDefault();
  void armDesktopHostQuit();
});

const execFileAsync = promisify(execFile);

/**
 * User PATH via the Environment API (async).
 * Avoid spawnSync here — Settings →「命令行 xrkh」get/set used to freeze the
 * whole Electron UI while PowerShell started.
 */
async function queryWindowsUserPath(): Promise<string> {
  const { stdout } = await execFileAsync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "[Environment]::GetEnvironmentVariable('Path','User')",
    ],
    { encoding: "utf8", windowsHide: true },
  );
  return String(stdout ?? "").replace(/\r?\n$/, "");
}

async function writeWindowsUserPath(next: string): Promise<void> {
  await execFileAsync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "[Environment]::SetEnvironmentVariable('Path', $env:XRK_USER_PATH, 'User')",
    ],
    {
      windowsHide: true,
      env: { ...process.env, XRK_USER_PATH: next },
    },
  );
}

function persistPosixCliPath(binDir: string, enabled: boolean): void {
  const home = app.getPath("home");
  for (const name of POSIX_CLI_PROFILES) {
    const file = path.join(home, name);
    let existing = "";
    try {
      existing = readFileSync(file, "utf8");
    } catch {
      if (!enabled) continue;
    }
    const next = mergePosixProfile(existing, binDir, enabled);
    if (next !== existing) writeFileSync(file, next);
  }
}

/** Pref-only snapshot for the Settings switch — never touches User PATH. */
function readDesktopCliCommandState(): { linked: boolean; binDir: string } {
  const xrkHome = desktopHarnessHome();
  const binDir = cliCommandBinDir(xrkHome);
  const pref = cliCommandPrefPath(xrkHome);
  let raw: string | undefined;
  try {
    raw = readFileSync(pref, "utf8");
  } catch {
    raw = undefined;
  }
  return { linked: readCliCommandEnabled(raw), binDir };
}

/**
 * Rewrite `{XRK_HOME}/bin/xrkh` to this install and put that directory first
 * on the user PATH when enabled. Missing pref means **off** (opt-in via
 * Settings → General). Failures stay off the UI boot path.
 */
async function syncDesktopCliCommand(
  enabled?: boolean,
): Promise<{ linked: boolean; binDir: string }> {
  const xrkHome = desktopHarnessHome();
  const binDir = cliCommandBinDir(xrkHome);
  const pref = cliCommandPrefPath(xrkHome);
  if (enabled !== undefined) {
    mkdirSync(xrkHome, { recursive: true });
    writeFileSync(pref, writeCliCommandEnabled(enabled));
  }
  let raw: string | undefined;
  try {
    raw = readFileSync(pref, "utf8");
  } catch {
    raw = undefined;
  }
  const linked = readCliCommandEnabled(raw);
  let nodePath = "";
  let cliBinPath = "";
  try {
    const runtime = app.isPackaged
      ? resolvePackagedDesktopHostRuntime(process.resourcesPath)
      : resolveUnpackagedDesktopHostRuntime({
          desktopAppRoot: DESKTOP_APP_ROOT,
          ...(desktopWebRoot !== undefined ? { webDist: desktopWebRoot } : {}),
        });
    nodePath = runtime.nodeExecutable;
    cliBinPath = runtime.harnessCliBin;
  } catch (error) {
    console.error(error);
    if (linked) return { linked: false, binDir };
  }
  let userPath = process.env.PATH ?? "";
  if (process.platform === "win32") {
    userPath = await queryWindowsUserPath();
  }
  const result = applyCliCommandLink({
    xrkHome,
    nodePath,
    cliBinPath,
    platform: process.platform,
    enabled: linked,
    readUserPath: () => userPath,
    writeUserPath: (next) => {
      userPath = next;
    },
  });
  if (process.platform === "win32") {
    await writeWindowsUserPath(userPath);
  } else {
    persistPosixCliPath(result.binDir, result.linked);
  }
  return { linked: result.linked, binDir: result.binDir };
}

function registerDesktopShellIpc(): void {
  // PATH sync is async PowerShell — defer so Host bring-up and first paint
  // are not queued behind User PATH work (DSH listen-first).
  setImmediate(() => {
    void syncDesktopCliCommand().catch((error) => {
      console.error(error);
    });
  });
  registerDesktopIpcHandlers(ipcMain, {
    getLocale: () => desktopShellLocaleTag(),
    getAppVersion: () => app.getVersion(),
    getUpdateState: () => updateCoordinator?.state ?? { phase: "idle" },
    checkUpdates: async () => {
      if (updateCoordinator === undefined) return { phase: "idle" };
      return updateSchedule !== undefined
        ? updateSchedule.check(true, true)
        : updateCoordinator.check(true);
    },
    installUpdate: async () => {
      if (updateCoordinator === undefined) {
        throw new Error("xrk desktop: update install is not configured");
      }
      await updateCoordinator.install();
    },
    windowFromEvent: (event) => {
      const sender = (event as { sender?: Parameters<
        typeof BrowserWindow.fromWebContents
      >[0] } | null)?.sender;
      if (sender === undefined || sender === null) return undefined;
      const win = BrowserWindow.fromWebContents(sender);
      if (win === null || win.isDestroyed()) return undefined;
      return win;
    },
    isHostReady: () => isDesktopHostFetchReady(),
    getHostFailed: () => getLastHostFailure() ?? null,
    getHostPhase: () => getDesktopHostPhase(),
    rebringHost: () => {
      desktopHostBringUp?.rebring();
    },
    // Pref read only — never spawn PowerShell on Settings paint.
    getCliCommand: () => readDesktopCliCommandState(),
    setCliCommand: (linked) => syncDesktopCliCommand(linked),
    // Arm from settings.yaml / JSON before the first renderer turn IPC.
    getPreventIdleSleep: () => ensureSleepInhibitor().snapshot(),
    setPreventIdleSleepEnabled: (enabled) => {
      const inhibitor = ensureSleepInhibitor();
      // Keep the JSON mirror aligned with Face even when the in-memory
      // inhibitor already matches (yaml peek can arm before the file exists).
      const home = desktopHarnessHome();
      const pref = preventIdleSleepPrefPath(home);
      let diskMatches: boolean;
      try {
        if (existsSync(pref)) {
          diskMatches =
            readPreventIdleSleepEnabled(readFileSync(pref, "utf8")) ===
            enabled;
        } else {
          // Default-off: no file is the durable form of `false`.
          diskMatches = enabled === false;
        }
      } catch {
        diskMatches = false;
      }
      if (!diskMatches) {
        try {
          mkdirSync(home, { recursive: true });
          writeFileSync(pref, writePreventIdleSleepEnabled(enabled));
        } catch (error) {
          console.error(
            "[desktop] prevent-idle-sleep pref write failed",
            error,
          );
        }
      }
      return inhibitor.setEnabled(enabled);
    },
    setPreventIdleSleepTurnRunning: (running) =>
      ensureSleepInhibitor().setTurnRunning(running),
    getProductHome: () => desktopProductHomeState(),
    setProductHome: (homePath) => {
      if (harnessHomeEnvSet()) {
        return { ...desktopProductHomeState(), error: "env-locked" };
      }
      const prefFile = desktopProductHomePrefFile();
      if (homePath === null || homePath.trim() === "") {
        try {
          writeProductHomePref(prefFile, null);
        } catch (error) {
          console.error("[desktop] product-home pref clear failed", error);
          return { ...desktopProductHomeState(), error: "write-failed" };
        }
        return desktopProductHomeState();
      }
      const checked = validateProductHomePath(
        homePath,
        desktopElectronUserData(),
      );
      if (!checked.ok) {
        return { ...desktopProductHomeState(), error: checked.error };
      }
      try {
        // Ensure the target exists as a directory so the next boot does not
        // surprise the user with a missing-home failure (pointer-only; no copy).
        mkdirSync(checked.path, { recursive: true });
        writeProductHomePref(prefFile, checked.path);
      } catch (error) {
        console.error("[desktop] product-home pref write failed", error);
        return { ...desktopProductHomeState(), error: "write-failed" };
      }
      return desktopProductHomeState();
    },
    relaunchForProductHome: () => {
      // Same quit gate as update install — do not cancel into shortcut rebring.
      desktopUpdateRestarting = true;
      app.relaunch();
      app.quit();
    },
  });
  // Peek settings.yaml / JSON now so a turn that starts before the Settings
  // card mounts still sees the durable preventIdleSleep preference.
  ensureSleepInhibitor();

  installDesktopApplicationMenu({
    menu: Menu,
    getLocale: () => desktopShellLocaleTag(),
    onCheckUpdates: () => {
      if (updateCoordinator === undefined) return;
      const active = updateCoordinator;
      const activeSchedule = updateSchedule;
      void runDesktopManualUpdateCheck({
        coordinator: active,
        check: () =>
          activeSchedule !== undefined
            ? activeSchedule.check(true, true)
            : active.check(true),
        locale: resolveDesktopLocale(desktopShellLocaleTag()),
        dialog,
        parentWindow: focusedOrPrimaryWindow(),
      }).catch((error: unknown) => {
        console.error(error);
      });
    },
    platform: process.platform,
  });
}

async function bootstrapDesktopUpdates(): Promise<void> {
  const feedEnabled = (): boolean =>
    isDesktopUpdateFeedEnabled({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      forceEnable: process.env.XRK_DESKTOP_UPDATE_FORCE === "1",
    });

  const unsignedFeed = existsSync(
    path.join(process.resourcesPath, "unsigned-update.json"),
  );
  const electronUpdater = await tryCreateDesktopElectronUpdater(
    unsignedFeed ? { verifyUpdateCodeSignature: false } : {},
  );

  if (electronUpdater !== undefined) {
    updateCoordinator = new DesktopUpdateCoordinator({
      publish: broadcastUpdate,
      updater: electronUpdater,
      enabled: feedEnabled,
      currentVersion: () => app.getVersion(),
      beforeRestart: async () => {
        // Installer restart must exit — do not treat a late shortcut as rebring.
        desktopUpdateRestarting = true;
        desktopRelaunchDuringQuit = false;
        await withQuitBudget(requestDesktopHostShutdown());
        desktopHostShutdown = undefined;
      },
    });
    if (feedEnabled()) {
      try {
        updateSchedule = new DesktopUpdateSchedule(
          updateCoordinator,
          resolveDesktopUpdateScheduleConfig(process.env),
        );
        void updateSchedule.check(false, true).catch((error: unknown) => {
          console.error(error);
        });
      } catch (error) {
        console.error(error);
      }
    }
  }
}

export { ownsDesktopInstance };
