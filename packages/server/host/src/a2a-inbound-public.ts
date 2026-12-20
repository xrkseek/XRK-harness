/**
 * Optional A2A inbound public routes (Agent Card + message/send).
 * Enabled when Settings `a2a-inbound.enabled` or env `XRK_A2A_INBOUND=1`
 * (non-empty env is CI bypass: `0` force off, other values force on).
 *
 * When a Face runtime is passed, `message/send` admits into Face **`ws_a2a`**
 * (a2a-peer tool surface) — not coding / not `ws_im`. Framed peer text →
 * `session.prompt`, then wait for the next assistant body.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { readSessionEvents } from "@xrkseek/core-session";
import {
  createA2aInboundHandler,
  wrapA2aInboundText,
} from "@xrkseek/a2a";
import {
  A2A_WORKSPACE_ID,
  dispatchFaceMethod,
  ensureA2aWorkspace,
  IM_AGENT_PRESET_ID,
  lastAssistantBodyText,
  reportChannelBridge,
  type FaceRuntime,
} from "@xrkseek/server-face";

function envOn(raw: string | undefined): boolean {
  const v = raw?.trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

/** Product Settings `a2a-inbound` (Face namespace). */
export interface A2aInboundProductSettings {
  readonly enabled?: boolean;
  /**
   * Pin Face session id for **all** peers/contexts.
   * Empty → `a2a-<peerSlug>-<contextSlug>` (peer-isolated).
   * Pinning is single-tenant; do not share a pin across untrusted peers.
   */
  readonly sessionId?: string;
  /** Wait for assistant body (ms). */
  readonly timeoutMs?: number;
}

/**
 * Resolve whether A2A inbound routes are live.
 * Non-empty `XRK_A2A_INBOUND` wins (CI bypass); else product `enabled`.
 */
export function resolveA2aInboundEnabled(
  env: NodeJS.ProcessEnv = process.env,
  product?: A2aInboundProductSettings,
): boolean {
  const raw = String(env.XRK_A2A_INBOUND ?? "").trim();
  if (raw !== "") return envOn(raw);
  return product?.enabled === true;
}

function inboundTimeoutMs(
  env: NodeJS.ProcessEnv,
  product?: A2aInboundProductSettings,
): number {
  const fromProduct = product?.timeoutMs;
  if (
    typeof fromProduct === "number" &&
    Number.isFinite(fromProduct) &&
    fromProduct >= 1_000
  ) {
    return Math.min(fromProduct, 600_000);
  }
  const n = Number(env.XRK_A2A_INBOUND_TIMEOUT_MS ?? "");
  if (Number.isFinite(n) && n >= 1_000) return Math.min(n, 600_000);
  return 120_000;
}

/** Path-safe slug for peer / context segments (Hermes-style). */
export function a2aInboundSlug(raw: string, max = 32): string {
  return (
    raw
      .trim()
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, max) || "default"
  );
}

/**
 * Stable Face session id for an A2A context.
 * Default: `a2a-<peer>-<context>` so peers cannot squat each other's desk.
 * Pin (`XRK_A2A_INBOUND_SESSION` / Settings) → single shared session (explicit).
 */
export function a2aInboundSessionId(
  contextId: string,
  env: NodeJS.ProcessEnv = process.env,
  product?: A2aInboundProductSettings,
  peer?: string,
): string {
  const pinned =
    env.XRK_A2A_INBOUND_SESSION?.trim() || product?.sessionId?.trim();
  if (pinned) return pinned;
  const peerSlug = a2aInboundSlug(peer?.trim() || "peer", 24);
  const ctxSlug = a2aInboundSlug(contextId, 40);
  return `a2a-${peerSlug}-${ctxSlug}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Create or re-attach session under **`ws_a2a`** (a2a-peer surface). */
async function ensureA2aSession(
  face: FaceRuntime,
  sessionId: string,
  peer: string,
): Promise<void> {
  await ensureA2aWorkspace(face);
  if (face.store.has(sessionId)) {
    face.workspaces.attachSession(sessionId, A2A_WORKSPACE_ID);
    return;
  }
  const created = await dispatchFaceMethod(
    face,
    "session.create",
    `a2a-c-${Date.now().toString(36)}`,
    {
      sessionId,
      label: `a2a:${peer}`,
      workspaceId: A2A_WORKSPACE_ID,
      // Seed desk locks a2a-peer via DeployManifest; preset matches channel seed.
      agentPreset: IM_AGENT_PRESET_ID,
    },
  );
  if (created.result.ok) return;
  if (face.store.has(sessionId)) {
    face.workspaces.attachSession(sessionId, A2A_WORKSPACE_ID);
    return;
  }
  throw new Error(
    created.result.ok === false
      ? created.result.error.message
      : `session.create failed for ${sessionId}`,
  );
}

/**
 * Admit framed A2A text into Face `ws_a2a` and return the next assistant body
 * (or a timeout / empty-turn note).
 */
export async function admitA2aInboundToFace(
  face: FaceRuntime,
  input: {
    readonly text: string;
    readonly contextId: string;
    readonly taskId: string;
    readonly peer: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly product?: A2aInboundProductSettings;
  },
): Promise<string> {
  const env = input.env ?? process.env;
  const product = input.product;
  const sessionId = a2aInboundSessionId(
    input.contextId,
    env,
    product,
    input.peer,
  );
  const framed = wrapA2aInboundText(input.peer, input.text);
  await ensureA2aSession(face, sessionId, input.peer);

  const beforeLen = readSessionEvents(face.store, sessionId).length;
  const prompted = await dispatchFaceMethod(
    face,
    "session.prompt",
    `a2a-p-${input.taskId}`,
    {
      sessionId,
      mode: "queue",
      content: [{ type: "text", text: framed }],
    },
  );
  if (!prompted.result.ok) {
    throw new Error(
      prompted.result.ok === false
        ? prompted.result.error.message
        : `session.prompt failed for ${sessionId}`,
    );
  }

  const timeoutMs = inboundTimeoutMs(env, product);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const reply = lastAssistantBodyText(
      readSessionEvents(face.store, sessionId).slice(beforeLen),
    );
    if (reply) return reply;
    await sleep(150);
  }
  const late = lastAssistantBodyText(
    readSessionEvents(face.store, sessionId).slice(beforeLen),
  );
  if (late) return late;
  return (
    `[A2A] Face session ${sessionId} had no assistant reply within ` +
    `${timeoutMs}ms (task ${input.taskId}; peer ${input.peer})`
  );
}

/** Flip AdapterPort `a2a` honesty when inbound is live / off. */
export function syncA2aBridgeHonesty(
  enabled: boolean,
  detail?: string,
): void {
  reportChannelBridge(
    "a2a",
    enabled ? "wired" : "disconnected",
    detail ??
      (enabled
        ? "A2A inbound Agent Card + POST /a2a live"
        : "A2A inbound off"),
  );
}

export function createA2aInboundPublicHandler(options?: {
  readonly env?: NodeJS.ProcessEnv;
  readonly host?: string;
  readonly port?: number;
  /** When set, message/send injects into Face `ws_a2a` (otherwise persist + echo). */
  readonly face?: FaceRuntime;
  /** Live Settings `a2a-inbound` (re-read each request). */
  readonly resolveProduct?: () => A2aInboundProductSettings | undefined;
}): (req: IncomingMessage, res: ServerResponse) => boolean | Promise<boolean> {
  const env = options?.env ?? process.env;
  const authRequired = Boolean(
    env.XRK_A2A_BEARER_TOKEN?.trim() ||
      env.A2A_BEARER_TOKEN?.trim() ||
      env.XRK_A2A_PEER_TOKENS?.trim() ||
      env.A2A_PEER_TOKENS?.trim(),
  );
  // Bind safety: no token ⇒ localhost only, even if a host was requested.
  // Never advertise 0.0.0.0 / :: on the Agent Card (unusable peer URL).
  const rawHost = authRequired
    ? (options?.host ?? env.XRK_A2A_PUBLIC_HOST ?? "127.0.0.1").trim()
    : "127.0.0.1";
  const host =
    !rawHost ||
    rawHost === "0.0.0.0" ||
    rawHost === "::" ||
    rawHost === "[::]"
      ? "127.0.0.1"
      : rawHost;
  const port =
    options?.port ??
    (Number(env.XRK_A2A_PUBLIC_PORT) || Number(env.PORT) || 0);
  const base =
    env.XRK_A2A_PUBLIC_URL?.trim() ||
    (port > 0 ? `http://${host}:${port}/a2a` : `http://${host}/a2a`);
  const face = options?.face;

  let inner:
    | ((
        req: IncomingMessage,
        res: ServerResponse,
      ) => boolean | Promise<boolean>)
    | undefined;
  let lastHonesty: boolean | undefined;

  const ensureInner = () => {
    if (inner) return inner;
    inner = createA2aInboundHandler({
      url: base,
      env,
      name: env.XRK_A2A_AGENT_NAME?.trim() || "XRK Harness",
      description: face
        ? "XRK Host A2A inbound — message/send admits into Face ws_a2a (a2a-peer)."
        : "XRK Host A2A inbound (Agent Card + message/send). Face session injection optional.",
      ...(face
        ? {
            onMessage: (msg) => {
              const product = options?.resolveProduct?.();
              return admitA2aInboundToFace(face, {
                ...msg,
                env,
                ...(product ? { product } : {}),
              });
            },
          }
        : {}),
    });
    return inner;
  };

  return async (req, res) => {
    const product = options?.resolveProduct?.();
    const enabled = resolveA2aInboundEnabled(env, product);
    if (lastHonesty !== enabled) {
      syncA2aBridgeHonesty(enabled);
      lastHonesty = enabled;
    }
    if (!enabled) return false;
    return ensureInner()(req, res);
  };
}
