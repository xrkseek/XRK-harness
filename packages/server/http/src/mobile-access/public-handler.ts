/**
 * Native Host public routes for mobile-access (PIN · pairing · Desktop share).
 * Always mounted — does not require @xrkseek/dsh-compat.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { PublicRouteHandlerFn } from "../public-routes.js";
import {
  handleMobileAccessHttp,
  isMobileAccessPath,
  type MobileAccessOptions,
} from "./mobile-access.js";

export type CreateMobileAccessPublicHandlerOptions = MobileAccessOptions;

/** Claim `/api/mobile-access/*` and `/mobile-access/*` before SPA static. */
export function createMobileAccessPublicHandler(
  options: CreateMobileAccessPublicHandlerOptions = {},
): PublicRouteHandlerFn {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (!isMobileAccessPath(url.pathname)) return false;
    return handleMobileAccessHttp(req, res, url.pathname, options);
  };
}
