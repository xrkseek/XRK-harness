/** Electron session handlers: grant product-origin media for Host ASR. */

export type DesktopPermissionRequest = {
  readonly permission: string;
};

export type DesktopPermissionCheckHandler = (
  webContents: unknown,
  permission: string,
  callback: (granted: boolean) => void,
  details?: { readonly requestingUrl?: string; readonly isMainFrame?: boolean },
) => void;

export type DesktopPermissionRequestHandler = (
  webContents: unknown,
  permission: string,
  callback: (granted: boolean) => void,
  details?: { readonly requestingUrl?: string; readonly isMainFrame?: boolean },
) => void;

const MEDIA_PERMISSIONS = new Set([
  "media",
  "mediaKeySystem",
  "microphone",
  "camera",
  "audioCapture",
  "videoCapture",
]);

/** True when this permission is the Host ASR / WebRTC capture family. */
export function isDesktopMediaPermission(permission: string): boolean {
  return MEDIA_PERMISSIONS.has(permission);
}

/**
 * Allow media capture from the product shell (`xrk-app://` or loopback Host).
 * Other origins stay denied.
 *
 * Clipboard is not granted here: the product context menu reads/writes OS
 * text via `xrkDesktop.clipboard` (Electron module), not Chromium's
 * permissioned `navigator.clipboard`.
 */
export function shouldGrantDesktopMedia(
  permission: string,
  requestingUrl: string | undefined,
): boolean {
  if (!isDesktopMediaPermission(permission)) return false;
  const url = (requestingUrl ?? "").trim().toLowerCase();
  if (url.startsWith("xrk-app:")) return true;
  if (url.startsWith("http://127.0.0.1") || url.startsWith("http://localhost")) {
    return true;
  }
  if (url.startsWith("https://127.0.0.1") || url.startsWith("https://localhost")) {
    return true;
  }
  return false;
}

/** session.setPermissionRequestHandler body. */
export function desktopMediaPermissionRequestHandler(
  _webContents: unknown,
  permission: string,
  callback: (granted: boolean) => void,
  details?: { readonly requestingUrl?: string },
): void {
  callback(shouldGrantDesktopMedia(permission, details?.requestingUrl));
}

/** session.setPermissionCheckHandler body (query before the prompt). */
export function desktopMediaPermissionCheckHandler(
  _webContents: unknown,
  permission: string,
  requestingOrigin: string,
): boolean {
  return shouldGrantDesktopMedia(permission, requestingOrigin);
}
