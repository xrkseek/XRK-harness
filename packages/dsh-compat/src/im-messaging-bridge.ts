/**
 * Community-facing IM messaging surface.
 * Core store / normalize / send / list / admit live in @xrkseek/server-http
 * (native Host). This module re-exports them and keeps HTTP handlers that
 * stamp the dsh-compat adapter id for community clients.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { assertImPublicIngressAuthorized } from "@xrkseek/im-gateway-contract";
import {
  ingestImWebhook,
  listImMessages,
  normalizeImAttachments,
  sendImMessage,
  setImFaceAdmitHook,
  type ImAttachment,
  type ImAttachmentKind,
  type ImFaceAdmitHook,
  type ImMessageRow,
} from "@xrkseek/server-http";
import { handleImGatewaySidecarHttp } from "./im-gateway-sidecar.js";
import { sendJson } from "./underlying/http-json.js";
import { DSH_COMPAT_ADAPTER } from "./meta.js";
import { parseJsonBody } from "./underlying/http-kit.js";

export {
  ingestImWebhook,
  listImMessages,
  normalizeImAttachments,
  sendImMessage,
  setImFaceAdmitHook,
  type ImAttachment,
  type ImAttachmentKind,
  type ImFaceAdmitHook,
  type ImMessageRow,
};

function imIngressAuthOrReject(
  req: IncomingMessage,
  res: ServerResponse,
): boolean {
  const auth = assertImPublicIngressAuthorized({
    remoteAddress: req.socket.remoteAddress,
    authorization:
      typeof req.headers.authorization === "string"
        ? req.headers.authorization
        : undefined,
    gatewayTokenHeader:
      typeof req.headers["x-im-gateway-token"] === "string"
        ? req.headers["x-im-gateway-token"]
        : undefined,
    apiKeyHeader:
      typeof req.headers["x-api-key"] === "string"
        ? req.headers["x-api-key"]
        : undefined,
  });
  if (auth.ok) return true;
  sendJson(res, 401, {
    ok: false,
    code: auth.code,
    message: auth.message,
    adapter: DSH_COMPAT_ADAPTER,
  });
  return false;
}

export function handleImMessagingRpc(
  channel: string,
  endpoint: string,
  payload: Record<string, unknown>,
  xrkHome: string | undefined,
): Record<string, unknown> | null {
  if (
    endpoint === "message.send" ||
    endpoint === "messages.send" ||
    endpoint === "bot.send" ||
    endpoint === "send"
  ) {
    return { ...sendImMessage(xrkHome, channel, payload), adapter: DSH_COMPAT_ADAPTER };
  }
  if (
    endpoint === "message.list" ||
    endpoint === "messages.list" ||
    endpoint === "messages.recent" ||
    endpoint === "messages"
  ) {
    return { ...listImMessages(xrkHome, channel, payload), adapter: DSH_COMPAT_ADAPTER };
  }
  if (
    endpoint === "connection.keepalive" ||
    endpoint === "connection.ping" ||
    endpoint === "connection.stream"
  ) {
    return {
      ok: true,
      channel,
      mode: "xrk-bridge",
      transport: "http-poll",
      streamPath: `/api/im/${channel}/stream`,
      adapter: DSH_COMPAT_ADAPTER,
    };
  }
  if (endpoint === "webhook.status" || endpoint === "webhook.health") {
    const listed = listImMessages(xrkHome, channel, { limit: 512 });
    const inbound = (
      (listed.messages as ImMessageRow[] | undefined) ?? []
    ).filter((m) => m.direction === "inbound").length;
    return {
      ok: true,
      channel,
      ingress: "xrk-bridge",
      inboundCount: inbound,
      adapter: DSH_COMPAT_ADAPTER,
    };
  }
  return null;
}

export async function handleImMessagingHttp(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  xrkHome: string | undefined,
): Promise<boolean> {
  if (await handleImGatewaySidecarHttp(req, res, pathname, xrkHome)) {
    return true;
  }
  if (await handleImMessagingStream(req, res, pathname, xrkHome)) {
    return true;
  }
  const method = (req.method ?? "GET").toUpperCase();
  const webhookMatch = /^\/api\/im\/([^/]+)\/webhook$/.exec(pathname);
  if (webhookMatch && method === "POST") {
    if (!imIngressAuthOrReject(req, res)) return true;
    const channel = decodeURIComponent(webhookMatch[1]!);
    const body = await parseJsonBody(req);
    const botId =
      typeof body.botId === "string" ? body.botId.trim() : undefined;
    const row = ingestImWebhook(xrkHome, channel, body, botId);
    sendJson(res, 200, {
      ok: true,
      received: true,
      messageId: row.id,
      channel,
      mode: "xrk-bridge",
      adapter: DSH_COMPAT_ADAPTER,
    });
    return true;
  }
  const listMatch = /^\/api\/im\/([^/]+)\/messages$/.exec(pathname);
  if (listMatch && (method === "GET" || method === "HEAD")) {
    if (!imIngressAuthOrReject(req, res)) return true;
    const channel = decodeURIComponent(listMatch[1]!);
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const botId = url.searchParams.get("botId") ?? undefined;
    const limit = Number(url.searchParams.get("limit") ?? "32");
    const out = listImMessages(xrkHome, channel, {
      ...(botId ? { botId } : {}),
      limit: Number.isFinite(limit) ? limit : 32,
    });
    sendJson(res, 200, { ...out, adapter: DSH_COMPAT_ADAPTER });
    return true;
  }
  const sendMatch = /^\/api\/im\/([^/]+)\/send$/.exec(pathname);
  if (sendMatch && method === "POST") {
    if (!imIngressAuthOrReject(req, res)) return true;
    const channel = decodeURIComponent(sendMatch[1]!);
    const body = await parseJsonBody(req);
    sendJson(res, 200, {
      ...sendImMessage(xrkHome, channel, body),
      adapter: DSH_COMPAT_ADAPTER,
    });
    return true;
  }
  return false;
}

/** Long-poll / SSE message stream for IM bridge clients (no Cordis socket). */
export async function handleImMessagingStream(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  xrkHome: string | undefined,
): Promise<boolean> {
  const streamMatch = /^\/api\/im\/([^/]+)\/stream$/.exec(pathname);
  if (!streamMatch) return false;
  const method = (req.method ?? "GET").toUpperCase();
  if (method !== "GET") {
    sendJson(res, 405, { error: "method not allowed" });
    return true;
  }
  if (!imIngressAuthOrReject(req, res)) return true;
  const channel = decodeURIComponent(streamMatch[1]!);
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const since = url.searchParams.get("since") ?? "";
  const accept = String(req.headers.accept ?? "");
  const useSse = accept.includes("text/event-stream");
  const initial = listImMessages(xrkHome, channel, { limit: 32 });
  const messages = (initial.messages as ImMessageRow[]).filter(
    (m) => !since || m.createdAt > since,
  );
  if (useSse) {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    res.write(
      `event: snapshot\ndata: ${JSON.stringify({ ok: true, channel, messages })}\n\n`,
    );
    res.write(`event: ping\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);
    res.end();
    return true;
  }
  sendJson(res, 200, {
    ok: true,
    channel,
    messages,
    mode: "xrk-bridge-poll",
    adapter: DSH_COMPAT_ADAPTER,
  });
  return true;
}
