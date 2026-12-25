/**
 * Attachment **upload (admit)** ceilings by network exposure.
 *
 * Two layers (do not conflate):
 * 1. **Admit / upload** — how many blobs one prompt may persist (this file).
 *    loopback (phone guest → 127.0.0.1) is optimistic; lan tighter; wan strict.
 * 2. **Vision / request wire** — FIFO inline image|file blocks for the LLM.
 *    Still the AttachmentStore `imageLimits` / `fileLimits` (defaults ~20).
 *    Overflow past the wire budget stays handle-only for read_image / read_file.
 *
 * Classification follows TCP peer + effective Host (same anti-spoof rules as
 * the mobile PIN gate). Missing context defaults to **wan**.
 */
import type { IncomingMessage } from "node:http";
import {
  classifyRequestHost,
  effectiveRequestHost,
  isTrustedLocalPeer,
  type RequestHostClass,
} from "./gate-kit.js";

/** Per-prompt upload ceilings for one exposure class (not the LLM wire budget). */
export interface AttachmentExposureLimits {
  readonly exposure: RequestHostClass;
  /** Max fresh images one prompt may persist. */
  readonly maxAdmitImages: number;
  readonly maxAdmitImageBytes: number;
  /** Max fresh files one prompt may persist. */
  readonly maxAdmitFiles: number;
  readonly maxAdmitFileBytes: number;
}

/**
 * Upload ceilings only. Vision/inline caps stay on AttachmentStore limits.
 *
 * | class    | intent                                      |
 * |----------|---------------------------------------------|
 * | loopback | phone / Desktop shell on 127.0.0.1 — optimistic |
 * | lan      | same-LAN share — medium                     |
 * | wan      | public / unknown peer — no overflow upload  |
 */
export const ATTACHMENT_EXPOSURE_LIMITS: Readonly<
  Record<RequestHostClass, Omit<AttachmentExposureLimits, "exposure">>
> = {
  loopback: {
    maxAdmitImages: 100,
    maxAdmitImageBytes: 256 * 1024 * 1024,
    maxAdmitFiles: 100,
    maxAdmitFileBytes: 512 * 1024 * 1024,
  },
  lan: {
    maxAdmitImages: 40,
    maxAdmitImageBytes: 80 * 1024 * 1024,
    maxAdmitFiles: 40,
    maxAdmitFileBytes: 160 * 1024 * 1024,
  },
  wan: {
    // Match default store vision/file batch — public Host must not accept
    // "upload 80 then read later" as an unauthenticated dump surface.
    maxAdmitImages: 20,
    maxAdmitImageBytes: 20 * 1024 * 1024,
    maxAdmitFiles: 20,
    maxAdmitFileBytes: 40 * 1024 * 1024,
  },
};

export function attachmentLimitsForExposure(
  exposure: RequestHostClass,
): AttachmentExposureLimits {
  return { exposure, ...ATTACHMENT_EXPOSURE_LIMITS[exposure] };
}

/**
 * Max Face unary HTTP body for one exposure class.
 * base64 ≈ 4/3 raw admit bytes + JSON/text overhead; hard-capped.
 */
export function maxFaceUnaryBodyBytes(exposure: RequestHostClass): number {
  const admit = ATTACHMENT_EXPOSURE_LIMITS[exposure];
  const raw = admit.maxAdmitImageBytes + admit.maxAdmitFileBytes;
  return Math.min(384 * 1024 * 1024, Math.ceil((raw * 4) / 3) + 8 * 1024 * 1024);
}

/**
 * Resolve exposure for one Face unary / HTTP request.
 * Non-local TCP peer → always wan (Host header cannot unlock loopback/LAN).
 * Loopback/LAN peer → classify effective Host (XFH may *raise* for share).
 */
export function classifyAttachmentExposure(
  req: IncomingMessage,
  trustProxy = true,
): RequestHostClass {
  const peer = req.socket?.remoteAddress;
  if (!isTrustedLocalPeer(peer)) return "wan";
  return classifyRequestHost(effectiveRequestHost(req, trustProxy));
}
