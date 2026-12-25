/** Typed preload operations exposed only by the Electron shell (ADR-0008). */

import type { DesktopLocale } from "./locale.js";

/** IPC channel names private to the desktop application bundle. */
export const DESKTOP_IPC = {
  localeGet: "xrk-desktop:locale-get",
  appVersion: "xrk-desktop:app-version",
  updatesCheck: "xrk-desktop:updates-check",
  updatesInstall: "xrk-desktop:updates-install",
  updatesSnapshot: "xrk-desktop:updates-snapshot",
  updatesState: "xrk-desktop:updates-state",
  windowMinimize: "xrk-desktop:window-minimize",
  windowMaximizeToggle: "xrk-desktop:window-maximize-toggle",
  windowClose: "xrk-desktop:window-close",
  windowIsMaximized: "xrk-desktop:window-is-maximized",
  windowMaximized: "xrk-desktop:window-maximized",
  windowReload: "xrk-desktop:window-reload",
  /** True once Desktop Host Fetch is wired into `xrk-app://` (Face ready). */
  hostReadyGet: "xrk-desktop:host-ready-get",
  /** Push when Host Fetch attaches (renderer may await before Face connect). */
  hostReady: "xrk-desktop:host-ready",
  /** Push when Host spawn/ready fails (renderer fails splash loud). */
  hostFailed: "xrk-desktop:host-failed",
  /** Sticky Host failure message after `hostFailed` (null when none). */
  hostFailedGet: "xrk-desktop:host-failed-get",
  /** Current Host bring-up phase (`starting` | `attaching` | `ready`). */
  hostPhaseGet: "xrk-desktop:host-phase-get",
  /** Push Host bring-up phase for splash hints. */
  hostPhase: "xrk-desktop:host-phase",
  /** After restart budget exhaustion: clear sticky and schedule bring-up again. */
  hostRebring: "xrk-desktop:host-rebring",
  cliCommandGet: "xrk-desktop:cli-command-get",
  cliCommandSet: "xrk-desktop:cli-command-set",
  /** Codex-style prevent idle system sleep while a turn runs. */
  preventIdleSleepGet: "xrk-desktop:prevent-idle-sleep-get",
  preventIdleSleepSetEnabled: "xrk-desktop:prevent-idle-sleep-set-enabled",
  preventIdleSleepSetTurnRunning:
    "xrk-desktop:prevent-idle-sleep-set-turn-running",
  /** Active + pending product-home path (outside `{XRK_HOME}`; restart to apply). */
  productHomeGet: "xrk-desktop:product-home-get",
  productHomeSet: "xrk-desktop:product-home-set",
  /** Quit + relaunch so a saved product-home pref takes effect. */
  productHomeRelaunch: "xrk-desktop:product-home-relaunch",
  /**
   * Paste OS clipboard into the focused renderer element (`webContents.paste`).
   * Used when sync `clipboard.readText` misses delayed formats (e.g. WeChat)
   * but Ctrl+V still works — `document.execCommand('paste')` is blocked in
   * sandboxed Chromium.
   */
  clipboardPaste: "xrk-desktop:clipboard-paste",
} as const;

/** Snapshot for Desktop Settings product-home field. */
export interface DesktopProductHomeState {
  /** Path Host is using this process (`XRK_HOME` for the child). */
  readonly activePath: string;
  /** Pref on disk (may differ until restart). Empty string = no pref. */
  readonly prefPath: string;
  /** `env` | `pref` | `default` — what selected `activePath`. */
  readonly source: "env" | "pref" | "default";
  /** True when pref differs from the path this process booted with. */
  readonly restartRequired: boolean;
  /**
   * Validation / write failure from the last `set` (cleared on successful
   * `get` / `set`). Stable codes — renderer maps to locale.
   */
  readonly error?:
    | "empty"
    | "relative"
    | "root"
    | "user-data"
    | "not-directory"
    | "too-long"
    | "invalid"
    | "write-failed"
    | "env-locked";
}

/** Renderer bridge marker (≠ Host framed-pipe protocol version). */
export const DESKTOP_BRIDGE_PROTOCOL_VERSION = 1 as const;

/** Desktop release update state for desktop-owned UI. */
export interface DesktopUpdateState {
  readonly phase:
    | "idle"
    | "checking"
    | "available"
    | "installing"
    | "ready"
    | "error";
  readonly version?: string;
  readonly message?: string;
  /** Download percent 0–100 while prefetching (`available`) or installing. */
  readonly percent?: number;
}

/**
 * Narrow bridge through contextIsolation.
 * Plugin install surface (`plugin-install-surface.ts`) is a deferred Desktop
 * *profile* pnpm design — product Settings install uses Face
 * `pluginInventory/install` → `xrkh plugin add` instead.
 * preload wiring stays phase 2 until `isDesktopPluginInstallReady()`.
 */
/** Frameless shell window controls (renderer-drawn min/max/close + reload). */
export interface XrkDesktopWindowApi {
  minimize(): Promise<void>;
  /** Toggle maximize / restore. */
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  isMaximized(): Promise<boolean>;
  subscribeMaximized(listener: (maximized: boolean) => void): () => void;
  /** Reload the product renderer (client-half remount; Host stays up). */
  reload(): Promise<void>;
}

export interface XrkDesktopApi {
  readonly protocolVersion: typeof DESKTOP_BRIDGE_PROTOCOL_VERSION;
  /** Host OS for chrome layout (`darwin` → native traffic lights). */
  readonly platform: NodeJS.Platform;
  locale(): Promise<DesktopLocale>;
  /** Packaged Desktop release (`app.getVersion()`). */
  version(): Promise<string>;
  readonly updates: {
    check(): Promise<DesktopUpdateState>;
    snapshot(): Promise<DesktopUpdateState>;
    install(): Promise<void>;
    subscribe(listener: (state: DesktopUpdateState) => void): () => void;
  };
  readonly window: XrkDesktopWindowApi;
  /**
   * Local filesystem helpers for the sandboxed renderer.
   * `pathForFile` uses Electron `webUtils.getPathForFile` (must stay in preload).
   */
  readonly files: {
    /** Absolute OS path for a dropped/picked File, or undefined when unavailable. */
    pathForFile(file: File): string | undefined;
  };
  /**
   * OS clipboard via Electron's `clipboard` module (preload only).
   * Bypasses Chromium `navigator.clipboard` permission — required for
   * product context-menu Paste when Ctrl+V still works.
   * Missing on older bridges / browser.
   */
  readonly clipboard?: {
    /** Sync read of the OS text clipboard (may be `""`). */
    readText(): string;
    /** Sync write; returns false when the shell refused the write. */
    writeText(text: string): boolean;
    /**
     * Ask main to run `webContents.paste()` (same path as Ctrl+V).
     * Returns true when the invoke was accepted; missing on older bridges.
     */
    paste?(): boolean;
  };
  /**
   * Desktop-owned `xrkh` on the user PATH. Missing on older bridges.
   * Default is linked; turning it off removes only this app's shim.
   */
  readonly cliCommand?: {
    get(): Promise<{ linked: boolean; binDir: string }>;
    set(linked: boolean): Promise<{ linked: boolean; binDir: string }>;
  };
  /**
   * Keep the machine awake while any session turn is running.
   * Missing on older bridges / browser.
   */
  readonly preventIdleSleep?: {
    get(): Promise<{
      enabled: boolean;
      turnRunning: boolean;
      blocking: boolean;
    }>;
    setEnabled(enabled: boolean): Promise<{
      enabled: boolean;
      turnRunning: boolean;
      blocking: boolean;
    }>;
    setTurnRunning(running: boolean): Promise<{
      enabled: boolean;
      turnRunning: boolean;
      blocking: boolean;
    }>;
  };
  /**
   * Relocatable product home (`{XRK_HOME}`). Pref lives under Electron
   * userData — outside the home itself. Apply requires full app restart.
   */
  readonly productHome?: {
    get(): Promise<DesktopProductHomeState>;
    /** Persist pref. Pass `null` / empty to clear. Does not move Host mid-flight. */
    set(path: string | null): Promise<DesktopProductHomeState>;
    /** Quit and relaunch Desktop so a pending pref becomes active. */
    relaunch(): Promise<void>;
  };
}
