/**
 * Face HTTP unary + mux/host WebSocket / SSE 挂载。
 *
 * Downlinks: `xrkh web` uses WebSocket upgrades; Desktop `xrk-app://` cannot
 * upgrade, so GET on the same paths serves SSE (same frames) over Host fetch/pipe
 * (ADR-0008).
 */

import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import { listPendingAdmits, readSessionEvents } from "@xrkseek/core-session";
import { WebSocketServer, type WebSocket } from "ws";
import {
  attachmentContentDisposition,
  classifyAttachmentExposure,
  maxFaceUnaryBodyBytes,
} from "@xrkseek/server-http";
import { runWithAttachmentExposure } from "./attachment-exposure-context.js";
import type { FaceRuntime } from "./context.js";
import { dispatchFaceMethod } from "./dispatch.js";
import { approvalRequestedFrame } from "./approvals.js";
import { questionRequestedFrame } from "./questions.js";
import { toQueueItems } from "./queue.js";
import {
  FACE_WS_PATHS,
  faceMethodFromPath,
  HttpBodyTooLargeError,
  isFaceRespondPath,
  isFaceWsPath,
  parseFaceRpcRequest,
  readHttpBody,
  sendJson,
  serverRequestFrame,
  settleFaceRespond,
} from "./wire/index.js";
import {
  buildSessionExportZip,
  isSessionExportPath,
  sessionExportFilename,
} from "./session-export.js";
import {
  FACE_WS_APP_KEEPALIVE_INTERVAL_MS,
  FACE_WS_APP_KEEPALIVE_TEXT,
  FACE_WS_HEARTBEAT_INTERVAL_MS,
  startWsHeartbeat,
} from "./ws-heartbeat.js";
import { createWsSendQueue } from "./ws-send-queue.js";

/**
 * Arm Face app-level keepalive on one accepted socket so browser WebSocket
 * clients (Mobile / Web) can idle-detect half-open peers. Bypasses the send
 * queue so congestion cannot starve the heartbeat text.
 * @param intervalMs - cadence; `0` / negative disables.
 */
function armWsAppKeepalive(ws: WebSocket, intervalMs: number): () => void {
  if (!(intervalMs > 0)) return () => {};
  const timer = setInterval(() => {
    if (ws.readyState !== ws.OPEN) return;
    try {
      ws.send(FACE_WS_APP_KEEPALIVE_TEXT);
    } catch {
      // Peer already closing; close handler clears the timer.
    }
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

export interface AttachFaceOptions {
  readonly apiKey: string;
  checkAuth(req: IncomingMessage): boolean;
  /**
   * Mux/host WebSocket Ping cadence (ms). Defaults to
   * {@link FACE_WS_HEARTBEAT_INTERVAL_MS}; tests may shorten it.
   */
  readonly heartbeatIntervalMs?: number;
  /**
   * App-level `: keepalive` cadence (ms). Defaults to
   * {@link FACE_WS_APP_KEEPALIVE_INTERVAL_MS}; tests may shorten it.
   * `0` disables (protocol Ping/Pong still runs).
   */
  readonly appKeepaliveIntervalMs?: number;
}

export { FACE_WS_PATHS, faceMethodFromPath, isFaceWsPath };

type FaceDownlinkFrame = ReturnType<typeof serverRequestFrame>;

/** Soft-detach wait dock rows still live when a host stream opens. */
function writeHostWaitYieldBaseline(
  runtime: FaceRuntime,
  send: (frame: FaceDownlinkFrame) => void,
): void {
  for (const row of runtime.waitYield.snapshotLive()) {
    send(
      serverRequestFrame(newRpcId(), {
        type: "host/session-wait-yield",
        sessionId: row.sessionId,
        active: {
          kind: row.active.kind,
          count: row.active.count,
          ...(row.active.label !== undefined ? { label: row.active.label } : {}),
        },
      }),
    );
  }
}

/** Initial mux snapshot (sessions · queue · projections · pending UI). */
function writeMuxBaseline(
  runtime: FaceRuntime,
  send: (frame: FaceDownlinkFrame) => void,
): void {
  for (const sessionId of runtime.store.list()) {
    send(
      serverRequestFrame(newRpcId(), {
        type: "session/subscribed",
        sessionId,
        lastSeq: runtime.seq.last(sessionId),
      }),
    );
    // Cold / offloaded: skip full hydrate (reconnect OOM + archive read-only).
    const loaded = runtime.store.isLoaded?.(sessionId) ?? true;
    const offloaded = runtime.store.isOffloaded?.(sessionId) === true;
    if (loaded && !offloaded) {
      const pendingAdmits = listPendingAdmits(
        runtime.store.readInboxRecoverEvents?.(sessionId)
          ?? readSessionEvents(runtime.store, sessionId),
        sessionId,
      );
      if (pendingAdmits.length > 0) {
        send(
          serverRequestFrame(newRpcId(), {
            type: "session/queue",
            sessionId,
            items: toQueueItems(pendingAdmits, runtime.admitRpcMap),
          }),
        );
      }
      const snap = runtime.projections.snapshot(sessionId);
      for (const [key, value] of Object.entries(snap.values)) {
        send(
          serverRequestFrame(newRpcId(), {
            type: "session/projection",
            sessionId,
            key,
            value,
            seq: snap.asOfSeq < 0 ? 0 : snap.asOfSeq,
          }),
        );
      }
    }
    for (const item of runtime.approvals.listPending(sessionId)) {
      send(serverRequestFrame(item.rpcId, approvalRequestedFrame(item)));
    }
    for (const item of runtime.questions.listPending(sessionId)) {
      send(serverRequestFrame(item.rpcId, questionRequestedFrame(item)));
    }
    const jobViews = runtime.jobViewsFor(sessionId);
    if (jobViews && jobViews.length > 0) {
      send(
        serverRequestFrame(newRpcId(), {
          type: "session/jobs",
          sessionId,
          jobs: jobViews,
        }),
      );
    }
    const band = runtime.bandSnapshotFor(sessionId);
    if (band !== undefined) {
      send(
        serverRequestFrame(newRpcId(), {
          type: "session/band",
          sessionId,
          generation: band.generation,
          tree: band.tree,
        }),
      );
    }
  }
}

/**
 * SSE downlink for Desktop pipe / non-upgrade GET on Face event paths.
 * Frame body matches the WebSocket handlers.
 */
function tryHandleFaceEventSse(
  req: IncomingMessage,
  res: ServerResponse,
  runtime: FaceRuntime,
  options: AttachFaceOptions,
): boolean {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (!isFaceWsPath(url.pathname)) return false;
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendJson(res, 405, { error: "method not allowed" });
    return true;
  }
  if (!options.checkAuth(req)) {
    sendJson(res, 401, { error: "unauthorized" });
    return true;
  }

  const headers = {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive",
  } as const;
  if (req.method === "HEAD") {
    res.writeHead(200, { ...headers });
    res.end();
    return true;
  }

  res.writeHead(200, { ...headers });
  // Comment so idle host streams still open the carrier (apiproxy sseResponse).
  res.write(": connected\n\n");

  const send = (frame: FaceDownlinkFrame): void => {
    if (res.writableEnded || res.destroyed) return;
    res.write(`data: ${JSON.stringify(frame)}\n\n`);
  };

  const isMux = url.pathname.endsWith("mux");
  if (isMux) writeMuxBaseline(runtime, send);
  else writeHostWaitYieldBaseline(runtime, send);
  const off = isMux
    ? runtime.bus.subscribeMux((rpcId, frame) => {
        send(serverRequestFrame(rpcId, frame));
      })
    : runtime.bus.subscribeHost((rpcId, frame) => {
        send(serverRequestFrame(rpcId, frame));
      });

  // Desktop custom-protocol / proxy idle cuts close quiet SSE; comment
  // keepalives keep the mux downlink alive between session frames.
  const keepalive = setInterval(() => {
    if (res.writableEnded || res.destroyed) return;
    res.write(": keepalive\n\n");
  }, 15_000);

  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    clearInterval(keepalive);
    off();
  };
  req.on("close", cleanup);
  res.on("close", cleanup);
  return true;
}

/**
 * 若路径是 Face unary、事件 SSE 或 `/api/respond`，接管响应并返回 true。
 */
export function tryHandleFaceHttp(
  req: IncomingMessage,
  res: ServerResponse,
  runtime: FaceRuntime,
  options: AttachFaceOptions,
): boolean {
  if (tryHandleFaceEventSse(req, res, runtime, options)) return true;

  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (isFaceRespondPath(url.pathname)) {
    return handleFaceRespond(req, res, runtime, options);
  }
  if (isSessionExportPath(url.pathname)) {
    return handleSessionExport(req, res, runtime, options, url);
  }

  const method = faceMethodFromPath(url.pathname);
  if (method === undefined) return false;

  if (req.method !== "POST") {
    sendJson(res, 405, { error: "method not allowed" });
    return true;
  }
  if (!options.checkAuth(req)) {
    sendJson(res, 401, { error: "unauthorized" });
    return true;
  }

  void (async () => {
    // Classify before buffering so body size tracks upload admit, not vision.
    const exposure = classifyAttachmentExposure(req);
    try {
      const raw = await readHttpBody(req, {
        maxBytes: maxFaceUnaryBodyBytes(exposure),
      });
      const parsed = parseFaceRpcRequest(JSON.parse(raw || "{}") as unknown);
      const response = await runWithAttachmentExposure(exposure, () =>
        dispatchFaceMethod(runtime, method, parsed.rpcId, parsed.payload),
      );
      sendJson(res, 200, response);
    } catch (err) {
      if (err instanceof HttpBodyTooLargeError) {
        sendJson(res, 413, { error: err.message, code: err.code });
        return;
      }
      sendJson(res, 400, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  })();
  return true;
}

function handleSessionExport(
  req: IncomingMessage,
  res: ServerResponse,
  runtime: FaceRuntime,
  options: AttachFaceOptions,
  url: URL,
): boolean {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendJson(res, 405, { error: "method not allowed" });
    return true;
  }
  if (!options.checkAuth(req)) {
    sendJson(res, 401, { error: "unauthorized" });
    return true;
  }
  const sessionId = url.searchParams.get("sessionId")?.trim() ?? "";
  if (!sessionId) {
    sendJson(res, 400, { error: "sessionId required" });
    return true;
  }
  if (!runtime.store.has(sessionId)) {
    sendJson(res, 404, { error: "session not found" });
    return true;
  }
  const includeDescendants = url.searchParams.get("includeDescendants") !== "false";
  const filename = sessionExportFilename(sessionId);
  const headers = {
    "content-type": "application/zip",
    "content-disposition": attachmentContentDisposition(filename),
    "cache-control": "no-store",
  };
  if (req.method === "HEAD") {
    res.writeHead(200, headers);
    res.end();
    return true;
  }
  void (async () => {
    try {
      const zip = await buildSessionExportZip(
        runtime,
        sessionId,
        includeDescendants,
      );
      res.writeHead(200, {
        ...headers,
        "content-length": zip.length,
      });
      res.end(zip);
    } catch (err) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  })();
  return true;
}

function handleFaceRespond(
  req: IncomingMessage,
  res: ServerResponse,
  runtime: FaceRuntime,
  options: AttachFaceOptions,
): boolean {
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "method not allowed" });
    return true;
  }
  if (!options.checkAuth(req)) {
    sendJson(res, 401, { error: "unauthorized" });
    return true;
  }

  void (async () => {
    try {
      const raw = await readHttpBody(req);
      const body = JSON.parse(raw || "{}") as unknown;
      sendJson(res, 200, settleFaceRespond(runtime, body));
    } catch (err) {
      sendJson(res, 400, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  })();
  return true;
}

export function attachFaceUpgrades(
  server: Server,
  runtime: FaceRuntime,
  options: AttachFaceOptions,
): { close(): void } {
  const muxWss = new WebSocketServer({ noServer: true });
  const hostWss = new WebSocketServer({ noServer: true });
  const heartbeat = startWsHeartbeat(
    [muxWss, hostWss],
    options.heartbeatIntervalMs ?? FACE_WS_HEARTBEAT_INTERVAL_MS,
  );
  let closed = false;
  const onUpgrade = (
    req: IncomingMessage,
    socket: import("node:stream").Duplex,
    head: Buffer,
  ) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (!isFaceWsPath(url.pathname)) {
      return;
    }
    if (!options.checkAuth(req)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    const wss = url.pathname.endsWith("mux") ? muxWss : hostWss;
    wss.handleUpgrade(req, socket, head, (ws) => {
      heartbeat.watch(ws);
      wss.emit("connection", ws, req);
    });
  };

  server.on("upgrade", onUpgrade);

  const appKeepaliveMs =
    options.appKeepaliveIntervalMs ?? FACE_WS_APP_KEEPALIVE_INTERVAL_MS;

  muxWss.on("connection", (ws: WebSocket) => {
    const queue = createWsSendQueue(ws);
    const stopKeepalive = armWsAppKeepalive(ws, appKeepaliveMs);
    writeMuxBaseline(runtime, (frame) => {
      queue.sendJson(frame);
    });
    const off = runtime.bus.subscribeMux((rpcId, frame) => {
      queue.sendJson(serverRequestFrame(rpcId, frame));
    });
    ws.on("close", () => {
      stopKeepalive();
      off();
    });
  });

  hostWss.on("connection", (ws: WebSocket) => {
    const queue = createWsSendQueue(ws);
    const stopKeepalive = armWsAppKeepalive(ws, appKeepaliveMs);
    writeHostWaitYieldBaseline(runtime, (frame) => {
      queue.sendJson(frame);
    });
    const off = runtime.bus.subscribeHost((rpcId, frame) => {
      queue.sendJson(serverRequestFrame(rpcId, frame));
    });
    ws.on("close", () => {
      stopKeepalive();
      off();
    });
  });

  return {
    close() {
      if (closed) return;
      closed = true;
      heartbeat.stop();
      server.off("upgrade", onUpgrade);
      for (const client of muxWss.clients) {
        try {
          client.terminate();
        } catch {
          // ignore
        }
      }
      for (const client of hostWss.clients) {
        try {
          client.terminate();
        } catch {
          // ignore
        }
      }
      muxWss.close();
      hostWss.close();
    },
  };
}

/** 仅 Face 的测试/边车服务器。 */
export function createFaceOnlyServer(
  runtime: FaceRuntime,
  options: AttachFaceOptions & { host?: string; port?: number },
): {
  listen(): Promise<{ host: string; port: number }>;
  close(): Promise<void>;
  readonly server: Server;
} {
  const server = createServer((req, res) => {
    if (tryHandleFaceHttp(req, res, runtime, options)) return;
    if (req.method === "GET" && req.url === "/health") {
      sendJson(res, 200, { ok: true });
      return;
    }
    sendJson(res, 404, { error: "not found" });
  });
  const upgrades = attachFaceUpgrades(server, runtime, options);
  let closing: Promise<void> | undefined;
  return {
    server,
    async listen() {
      const host = options.host ?? "127.0.0.1";
      const port = options.port ?? 0;
      await new Promise<void>((resolve) => {
        server.listen(port, host, () => resolve());
      });
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        throw new Error("face: failed to bind");
      }
      return { host, port: addr.port };
    },
    async close() {
      if (closing) return closing;
      closing = (async () => {
        upgrades.close();
        if (typeof server.closeAllConnections === "function") {
          server.closeAllConnections();
        }
        await new Promise<void>((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
        });
      })();
      return closing;
    },
  };
}

export async function handleFaceHttpRequest(
  runtime: FaceRuntime,
  method: string,
  body: unknown,
): Promise<unknown> {
  const parsed = parseFaceRpcRequest(body);
  return dispatchFaceMethod(runtime, method, parsed.rpcId, parsed.payload);
}

function newRpcId(): string {
  return `rpc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}
