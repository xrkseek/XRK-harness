/**
 * Face HTTP 读写辅助（无业务）。
 */

import type { IncomingMessage, ServerResponse } from "node:http";

export class HttpBodyTooLargeError extends Error {
  readonly code = "BODY_TOO_LARGE" as const;

  constructor(maxBytes: number) {
    super(`request body exceeds ${maxBytes} bytes`);
    this.name = "HttpBodyTooLargeError";
  }
}

/**
 * Buffer the request body as UTF-8 text.
 * When {@link maxBytes} is set, reject early on Content-Length or streaming size.
 */
export function readHttpBody(
  req: IncomingMessage,
  options?: { readonly maxBytes?: number },
): Promise<string> {
  const maxBytes = options?.maxBytes;
  return new Promise((resolve, reject) => {
    if (maxBytes !== undefined) {
      const cl = req.headers["content-length"];
      if (typeof cl === "string" && cl.trim() !== "") {
        const n = Number(cl);
        if (Number.isFinite(n) && n > maxBytes) {
          req.resume();
          reject(new HttpBodyTooLargeError(maxBytes));
          return;
        }
      }
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      req.removeAllListeners("data");
      req.removeAllListeners("end");
      req.resume();
      reject(err);
    };
    req.on("data", (c: Buffer | string) => {
      const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
      size += buf.byteLength;
      if (maxBytes !== undefined && size > maxBytes) {
        fail(new HttpBodyTooLargeError(maxBytes));
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (err) => fail(err instanceof Error ? err : new Error(String(err))));
  });
}

export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
): void {
  if (res.headersSent) return;
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(data),
  });
  res.end(data);
}
