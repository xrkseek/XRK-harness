/**
 * Build the narrow `xrkDesktop` bridge without importing Electron (testable).
 * No raw ipc / fs / shell — only typed locale + update channels.
 */

import {
  DESKTOP_BRIDGE_PROTOCOL_VERSION,
  DESKTOP_IPC,
  type DesktopProductHomeState,
  type DesktopUpdateState,
  type XrkDesktopApi,
} from "./ipc.js";
import type { DesktopLocale } from "./locale.js";

export interface DesktopBridgeIpc {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on(
    channel: string,
    listener: (event: unknown, ...args: unknown[]) => void,
  ): void;
  off(
    channel: string,
    listener: (event: unknown, ...args: unknown[]) => void,
  ): void;
}

/** Create the contextBridge payload for the main product renderer. */
export function createXrkDesktopBridgeApi(
  ipc: DesktopBridgeIpc,
  platform: NodeJS.Platform = process.platform,
): XrkDesktopApi {
  return {
    protocolVersion: DESKTOP_BRIDGE_PROTOCOL_VERSION,
    platform,
    locale: () => ipc.invoke(DESKTOP_IPC.localeGet) as Promise<DesktopLocale>,
    version: () => ipc.invoke(DESKTOP_IPC.appVersion) as Promise<string>,
    updates: {
      check: () =>
        ipc.invoke(DESKTOP_IPC.updatesCheck) as Promise<DesktopUpdateState>,
      snapshot: () =>
        ipc.invoke(DESKTOP_IPC.updatesSnapshot) as Promise<DesktopUpdateState>,
      install: async () => {
        await ipc.invoke(DESKTOP_IPC.updatesInstall);
      },
      subscribe: (listener) => {
        const handle = (_event: unknown, state: unknown): void => {
          listener(state as DesktopUpdateState);
        };
        ipc.on(DESKTOP_IPC.updatesState, handle);
        return () => {
          ipc.off(DESKTOP_IPC.updatesState, handle);
        };
      },
    },
    window: {
      minimize: async () => {
        await ipc.invoke(DESKTOP_IPC.windowMinimize);
      },
      toggleMaximize: async () => {
        await ipc.invoke(DESKTOP_IPC.windowMaximizeToggle);
      },
      close: async () => {
        await ipc.invoke(DESKTOP_IPC.windowClose);
      },
      isMaximized: () =>
        ipc.invoke(DESKTOP_IPC.windowIsMaximized) as Promise<boolean>,
      subscribeMaximized: (listener) => {
        const handle = (_event: unknown, maximized: unknown): void => {
          listener(maximized === true);
        };
        ipc.on(DESKTOP_IPC.windowMaximized, handle);
        return () => {
          ipc.off(DESKTOP_IPC.windowMaximized, handle);
        };
      },
      reload: async () => {
        await ipc.invoke(DESKTOP_IPC.windowReload);
      },
    },
    // Filled by preload with `webUtils.getPathForFile` (File cannot cross IPC).
    files: {
      pathForFile: () => undefined,
    },
    cliCommand: {
      get: () =>
        ipc.invoke(DESKTOP_IPC.cliCommandGet) as Promise<{
          linked: boolean;
          binDir: string;
        }>,
      set: (linked: boolean) =>
        ipc.invoke(DESKTOP_IPC.cliCommandSet, linked) as Promise<{
          linked: boolean;
          binDir: string;
        }>,
    },
    preventIdleSleep: {
      get: () =>
        ipc.invoke(DESKTOP_IPC.preventIdleSleepGet) as Promise<{
          enabled: boolean;
          turnRunning: boolean;
          blocking: boolean;
        }>,
      setEnabled: (enabled: boolean) =>
        ipc.invoke(
          DESKTOP_IPC.preventIdleSleepSetEnabled,
          enabled,
        ) as Promise<{
          enabled: boolean;
          turnRunning: boolean;
          blocking: boolean;
        }>,
      setTurnRunning: (running: boolean) =>
        ipc.invoke(
          DESKTOP_IPC.preventIdleSleepSetTurnRunning,
          running,
        ) as Promise<{
          enabled: boolean;
          turnRunning: boolean;
          blocking: boolean;
        }>,
    },
    productHome: {
      get: () =>
        ipc.invoke(DESKTOP_IPC.productHomeGet) as Promise<DesktopProductHomeState>,
      set: (homePath: string | null) =>
        ipc.invoke(
          DESKTOP_IPC.productHomeSet,
          homePath,
        ) as Promise<DesktopProductHomeState>,
      relaunch: () =>
        ipc.invoke(DESKTOP_IPC.productHomeRelaunch) as Promise<void>,
    },
  };
}
