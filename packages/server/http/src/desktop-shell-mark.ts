/**
 * Electron Desktop Fetch mark — shared by Host fail-closed PIN fallback,
 * dsh-compat mobile-gate, and apps/desktop host-process.
 * Keep the literal identical across those surfaces.
 */

/** Request header set by Desktop shell Fetch (value `"1"` / `"true"`). */
export const DESKTOP_SHELL_MARK_HEADER = "x-xrk-desktop-shell";

/** Set by Desktop LAN share proxy when forwarding remote hops. */
export const DESKTOP_SHARE_PROXY_HEADER = "x-xrk-desktop-share";
