/**
 * Electron Desktop Fetch mark — shared by platform mobile-access gate
 * and apps/desktop host-process. Keep the literal identical across surfaces.
 */

/** Request header set by Desktop shell Fetch (value `"1"` / `"true"`). */
export const DESKTOP_SHELL_MARK_HEADER = "x-xrk-desktop-shell";

/** Set by Desktop LAN share proxy when forwarding remote hops. */
export const DESKTOP_SHARE_PROXY_HEADER = "x-xrk-desktop-share";
