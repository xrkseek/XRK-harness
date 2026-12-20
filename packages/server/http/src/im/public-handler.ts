/**
 * Native Host public routes for IM bridge + gateway sidecar contract.
 * Always mounted — does not require @xrkseek/dsh-compat.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  IM_GATEWAY_ENV_TOKEN,
  IM_GATEWAY_ENV_URL,
  IM_GATEWAY_HOST_HEALTH_PATH,
  IM_GATEWAY_HOST_RELAY_PATH,
  assertImPublicIngressAuthorized,
  assertRelayAuthorized,
  parseRelayBody,
  probeImGatewaySidecar,
  readImGatewaySidecarConfig,
} from "@xrkseek/im-gateway-contract";
import { readBody, sendJson } from "../http-json.js";
import type { PublicRouteHandlerFn } from "../public-routes.js";
import {
  ingestImWebhook,
  listImMessages,
  sendImMessage,
  type ImMessageRow,
} from "./messaging.js";

async function parseJsonBody(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  const raw = await readBody(req);
  if (!raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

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
    adapter: "xrk-im-bridge",
  });
  return false;
}

export type CreateImBridgePublicHandlerOptions = {
  readonly xrkHome?: string | (() => string | undefined);
};

function resolveHome(
  options: CreateImBridgePublicHandlerOptions,
): string | undefined {
  const home = options.xrkHome;
  return typeof home === "function" ? home() : home;
}

/**
 * Claim `/api/im/*` bridge routes + gateway health/relay (ADR-0006).
 */
export function createImBridgePublicHandler(
  options: CreateImBridgePublicHandlerOptions = {},
): PublicRouteHandlerFn {
  return async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = url.pathname;
    const xrkHome = resolveHome(options);
    const method = (req.method ?? "GET").toUpperCase();

    if (
      pathname === IM_GATEWAY_HOST_HEALTH_PATH &&
      (method === "GET" || method === "HEAD")
    ) {
      const config = readImGatewaySidecarConfig(process.env);
      const probe = config ? await probeImGatewaySidecar(config) : undefined;
      sendJson(res, 200, {
        ok: true,
        configured: !!config,
        probe,
        relayPath: IM_GATEWAY_HOST_RELAY_PATH,
        env: [IM_GATEWAY_ENV_URL, IM_GATEWAY_ENV_TOKEN],
        adapter: "xrk-im-bridge",
        contract: "@xrkseek/im-gateway-contract",
        note: config
          ? "External sidecar configured."
          : "Native bridge up without XRK_IM_GATEWAY_*.",
      });
      return true;
    }

    if (pathname === IM_GATEWAY_HOST_RELAY_PATH && method === "POST") {
      const config = readImGatewaySidecarConfig(process.env);
      const auth = assertRelayAuthorized({
        remoteAddress: req.socket.remoteAddress,
        authorization:
          typeof req.headers.authorization === "string"
            ? req.headers.authorization
            : undefined,
        gatewayTokenHeader:
          typeof req.headers["x-im-gateway-token"] === "string"
            ? req.headers["x-im-gateway-token"]
            : undefined,
        config,
      });
      if (!auth.ok) {
        sendJson(res, 401, {
          ok: false,
          code: auth.code,
          message: auth.message,
        });
        return true;
      }
      const raw = await parseJsonBody(req);
      const parsed = parseRelayBody(raw);
      if (!parsed.ok) {
        sendJson(res, 400, {
          ok: false,
          code: parsed.code,
          message: parsed.message,
        });
        return true;
      }
      const { channel, botId, ...rest } = parsed.body;
      const row = ingestImWebhook(
        xrkHome,
        channel,
        { ...rest, channel, ...(botId ? { botId } : {}) },
        botId,
      );
      sendJson(res, 200, {
        ok: true,
        received: true,
        messageId: row.id,
        channel,
        mode: "sidecar-relay",
        adapter: "xrk-im-bridge",
        contract: "@xrkseek/im-gateway-contract",
      });
      return true;
    }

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
        adapter: "xrk-im-bridge",
      });
      return true;
    }

    const listMatch = /^\/api\/im\/([^/]+)\/messages$/.exec(pathname);
    if (listMatch && (method === "GET" || method === "HEAD")) {
      if (!imIngressAuthOrReject(req, res)) return true;
      const channel = decodeURIComponent(listMatch[1]!);
      const botId = url.searchParams.get("botId") ?? undefined;
      const limit = Number(url.searchParams.get("limit") ?? "32");
      sendJson(
        res,
        200,
        listImMessages(xrkHome, channel, {
          ...(botId ? { botId } : {}),
          limit: Number.isFinite(limit) ? limit : 32,
        }),
      );
      return true;
    }

    const sendMatch = /^\/api\/im\/([^/]+)\/send$/.exec(pathname);
    if (sendMatch && method === "POST") {
      if (!imIngressAuthOrReject(req, res)) return true;
      const channel = decodeURIComponent(sendMatch[1]!);
      const body = await parseJsonBody(req);
      sendJson(res, 200, sendImMessage(xrkHome, channel, body));
      return true;
    }

    const streamMatch = /^\/api\/im\/([^/]+)\/stream$/.exec(pathname);
    if (streamMatch && method === "GET") {
      if (!imIngressAuthOrReject(req, res)) return true;
      const channel = decodeURIComponent(streamMatch[1]!);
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
        res.write(
          `event: ping\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`,
        );
        res.end();
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        channel,
        messages,
        mode: "xrk-bridge-poll",
        adapter: "xrk-im-bridge",
      });
      return true;
    }

    return false;
  };
}
