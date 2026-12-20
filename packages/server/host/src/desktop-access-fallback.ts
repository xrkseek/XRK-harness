/**
 * PIN plane when optional @xrkseek/dsh-compat is absent (Desktop · CLI web · mobile).
 * Fail-closed for remote; loopback peer / Electron shell mark (loopback only) /
 * own LAN Host **with private peer** stay free. API key elevates in Host wire.
 * Header literal must match DESKTOP_SHELL_MARK_HEADER in dsh-compat mobile-gate-kit
 * and apps/desktop host-process (Host must not import the optional package).
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { isLoopbackAddress } from "@xrkseek/server-face";
import { DESKTOP_SHELL_MARK_HEADER } from "@xrkseek/server-http";

export { DESKTOP_SHELL_MARK_HEADER };

function headerFirst(
  value: string | string[] | undefined,
): string | undefined {
  if (value === undefined) return undefined;
  return Array.isArray(value) ? value[0] : value;
}

export function requestHasDesktopShellMark(req: IncomingMessage): boolean {
  const value = headerFirst(req.headers[DESKTOP_SHELL_MARK_HEADER]);
  return value === "1" || value === "true";
}

export function hostHeaderOnly(req: IncomingMessage): string {
  const host = headerFirst(req.headers.host);
  if (!host) return "";
  return host.split(",")[0]!.trim().split(":")[0]!.toLowerCase();
}

/** TCP peer that may trust Host / own-LAN free pass (not forgeable from WAN). */
export function isTrustedLocalPeer(address: string | undefined): boolean {
  if (isLoopbackAddress(address)) return true;
  if (!address) return false;
  const a = address.replace(/^::ffff:/i, "");
  if (/^10\./.test(a)) return true;
  if (/^192\.168\./.test(a)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(a)) return true;
  if (/^169\.254\./.test(a)) return true;
  return false;
}

export function isDesktopLocalWithoutDsh(
  req: IncomingMessage,
  ownLanHosts: readonly string[],
): boolean {
  const peer = req.socket.remoteAddress;
  // Electron→127 only — never honor a forged mark from a WAN TCP peer.
  if (requestHasDesktopShellMark(req) && isLoopbackAddress(peer)) return true;
  if (isLoopbackAddress(peer)) return true;
  if (!isTrustedLocalPeer(peer)) return false;
  const host = hostHeaderOnly(req);
  if (isLoopbackAddress(host)) return true;
  if (ownLanHosts.includes(host)) return true;
  return false;
}

function wantsHtmlResponse(req: IncomingMessage): boolean {
  const accept = req.headers.accept ?? "";
  const method = (req.method ?? "GET").toUpperCase();
  return (
    (method === "GET" || method === "HEAD") &&
    (accept.includes("text/html") ||
      accept === "" ||
      accept.includes("*/*"))
  );
}

/**
 * Deny remote Desktop access without dsh-compat.
 * @returns true when the response was finished (handled).
 */
export function denyDesktopRemoteWithoutDsh(
  req: IncomingMessage,
  res: ServerResponse,
): boolean {
  if (wantsHtmlResponse(req)) {
    res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
    res.end(
      "Remote access requires @xrkseek/dsh-compat (PIN / temporary share) or a configured Host API key.",
    );
    return true;
  }
  res.writeHead(403, { "content-type": "application/json; charset=utf-8" });
  res.end(
    JSON.stringify({
      error: "dsh_compat_required",
      mode: "none",
      hint: "install_dsh_compat_or_set_api_key",
    }),
  );
  return true;
}

/** Paths that stay open even when the Desktop PIN plane is fail-closed. */
export function isDesktopFailClosedExemptPath(pathname: string): boolean {
  return pathname === "/health" || pathname.startsWith("/mobile-access/");
}

/**
 * Sync gate for WebSocket / checkAuth when Desktop has no dsh-compat.
 */
export function createDesktopFailClosedGateChecker(
  ownLanHosts: readonly string[],
): (req: IncomingMessage) => boolean {
  return (req) => isDesktopLocalWithoutDsh(req, ownLanHosts);
}

/**
 * First public-route link when Desktop has no dsh-compat.
 * @returns true when response finished; false to continue the chain.
 */
export function createDesktopFailClosedGateHandler(
  ownLanHosts: readonly string[],
): (req: IncomingMessage, res: ServerResponse) => Promise<boolean> {
  return async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (isDesktopFailClosedExemptPath(url.pathname)) return false;
    if (isDesktopLocalWithoutDsh(req, ownLanHosts)) return false;
    return denyDesktopRemoteWithoutDsh(req, res);
  };
}
