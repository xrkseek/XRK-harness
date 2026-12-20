import { discoverOpenAiChatModels } from "@xrkseek/llm-registry";
import { defaultSoftBudgetMaxTokens } from "../community-llm-sync.js";
import { readSessionEvents } from "@xrkseek/core-session";
import {
  FACE_AGENT_PRESETS,
  FACE_AGENT_PRESET_IDS,
  SHALLOW_MAX_CONCURRENT_MODEL_SESSIONS,
  canonicalAgentPresetId,
  isPeerCollabBadge,
  resolveAgentPresetProfile,
} from "../presets-catalog.js";
import { DEFAULT_MAX_CONCURRENT_MODEL_SESSIONS } from "../model-session-cap.js";
import { resolveDefaultAgentPreset } from "../settings-document.js";
import { pinSessionAgentPreset, effectiveSessionAgentPreset } from "../session-agent-preset.js";
import { buildFaceModelCatalog, routeServed } from "../model-catalog.js";
import {
  listDeclaredPiAiProviders,
  orderProvidersByPreference,
  readOutboundProxyPreference,
  readProviderApiKey,
  readProviderOrder,
  readProviderRoute,
  resolveProviderBinding,
} from "../llm-provider-context.js";
import { fetchForOutboundProxy } from "../llm-outbound-proxy.js";
import { readSessionAttachment } from "../session-attachment.js";
import { sessionNotFoundMessage } from "../face-error-text.js";
import { asRecord, type FaceHandler } from "./types.js";
import { publishRemoteEvent } from "../remote-event.js";
import { isAgentHomeWorkspace } from "../agent-home-boundary.js";
import { escalateOnlyRejectReason } from "../preset-escalate.js";
import { isChannelWorkspaceId } from "../channel-workspace.js";
import { XIANGYANG_WORKSPACE_ID } from "../xiangyang-workspace.js";

export const agentPresetList: FaceHandler = async (runtime) => {
  const defaultId = canonicalAgentPresetId(resolveDefaultAgentPreset(runtime));
  return {
    ok: true,
    value: {
      presets: FACE_AGENT_PRESETS.map((p) => ({
        id: p.id,
        trust: "system" as const,
        isDefault: p.id === defaultId,
        name: p.displayName,
        description: p.description,
        ...(p.workspaceLocked ? { workspaceLocked: true as const } : {}),
      })),
      authorable: false,
      hasDocument: false,
    },
  };
};

export const agentPresetRead: FaceHandler = async (_runtime, _rpcId, payload) => {
  const p = asRecord(payload);
  const agentPreset = String(p.agentPreset ?? "").trim();
  if (!agentPreset) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "agentPreset required" },
    };
  }
  if (!FACE_AGENT_PRESET_IDS.has(agentPreset)) {
    return {
      ok: false,
      error: {
        code: "agent-preset-not-found",
        message: `unknown agentPreset: ${agentPreset}`,
        details: {
          agentPreset,
          available: [...FACE_AGENT_PRESET_IDS],
        },
      },
    };
  }
  const id = canonicalAgentPresetId(agentPreset);
  const info = FACE_AGENT_PRESETS.find((x) => x.id === id)!;
  const profile = resolveAgentPresetProfile(info.id);
  const toolBits = [
    "fs · session",
    profile.tools.bash ? "bash" : null,
    profile.tools.skill ? "skill" : null,
    profile.tools.pty ? "pty" : null,
    profile.tools.web ? "web" : null,
    profile.tools.lsp ? "lsp" : null,
    profile.tools.office ? "office" : null,
    isPeerCollabBadge(profile.id) ? "peer" : null,
  ].filter(Boolean);
  const subagentLine =
    profile.subagents.mode === "off"
      ? "subagents: off"
      : profile.id === "shallow"
        ? `subagents: on (shallow live cap ${SHALLOW_MAX_CONCURRENT_MODEL_SESSIONS} per model)`
        : `subagents: on (per-model live session cap, default ${DEFAULT_MAX_CONCURRENT_MODEL_SESSIONS}; routes are independent)`;
  const content = [
    `# ${info.displayName}`,
    "",
    info.description,
    "",
    `id: ${info.id}`,
    `composition: ${profile.composition}`,
    `tools: ${toolBits.join(" · ")}`,
    subagentLine,
    `planModeDefault: ${profile.planModeDefault}`,
    "trust: system",
    "authorable: false",
  ].join("\n");
  return {
    ok: true,
    value: {
      agentPreset: info.id,
      trust: "system" as const,
      content,
      name: info.displayName,
      description: info.description,
    },
  };
};

export const agentPresetSelect: FaceHandler = async (runtime, _rpcId, payload) => {
  const p = asRecord(payload);
  const sessionId = String(p.sessionId ?? "");
  const agentPreset = String(p.agentPreset ?? "");
  if (!sessionId || !agentPreset) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: "sessionId and agentPreset required",
      },
    };
  }
  if (!FACE_AGENT_PRESET_IDS.has(agentPreset)) {
    return {
      ok: false,
      error: {
        code: "agent-preset-not-found",
        message: `unknown agentPreset: ${agentPreset}`,
      },
    };
  }
  if (!runtime.store.has(sessionId)) {
    return {
      ok: false,
      error: { code: "session-not-found", message: sessionNotFoundMessage(sessionId) },
    };
  }
  const wsId = runtime.workspaces.workspaceIdOf(sessionId);
  const wsKind = wsId ? runtime.workspaces.get(wsId)?.kind : undefined;
  if (wsId === XIANGYANG_WORKSPACE_ID) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: "Xiangyang sessions are locked to Qichuang (qichuang)",
      },
    };
  }
  // Outsource sandboxes (channel) lock their DeployManifest tool surface.
  if (isChannelWorkspaceId(wsId, wsKind)) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message:
          "channel sandbox sessions use the DeployManifest tool surface — not coding desk badges",
      },
    };
  }
  // 干员家: roster basePreset only — chip must not re-pin coding badges.
  if (wsId && isAgentHomeWorkspace(runtime, wsId)) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message:
          "agent-home sessions follow the roster basePreset — Agent presets belong to the coding manager desk only",
      },
    };
  }
  // Coding manager desk: escalate-only mid-session (PI→Shell→…); no downgrade.
  const current = effectiveSessionAgentPreset(runtime, sessionId);
  const next = canonicalAgentPresetId(agentPreset);
  if (current !== next) {
    const reject = escalateOnlyRejectReason(current, next);
    if (reject) {
      return {
        ok: false,
        error: { code: "invalid-payload", message: reject },
      };
    }
  }
  pinSessionAgentPreset(runtime, sessionId, agentPreset);
  await runtime.invalidateAgent?.(sessionId);
  publishRemoteEvent(runtime.bus, "agent-preset/selected", [
    sessionId,
    next,
  ]);
  return {
    ok: true,
    value: { sessionId, agentPreset: next },
  };
};

/** DSH UI disables copy when `authorable: false`; if still called, use the closed error. */
export const agentPresetReadOnly: FaceHandler = async (_runtime, _rpcId, payload) => {
  const p = asRecord(payload);
  const agentPreset = String(p.agentPreset ?? "").trim() || "unknown";
  return {
    ok: false,
    error: {
      code: "agent-preset-read-only",
      message: "agent presets are not authorable on this host",
      details: { agentPreset, reason: "authorable: false" },
    },
  };
};

export const llmProviders: FaceHandler = async (runtime) => {
  const providers = runtime.registry.listBrands().map((b) => {
    if (b.id === "deepseek") {
      return {
        provider: "deepseek-official",
        displayName: "DeepSeek",
        settingsNs: "llm-deepseek",
        settingsPath: [] as string[],
        active: routeServed(runtime, b.id),
        declared: false,
      };
    }
    // Built-in free lane: egress lives on Face `sunflower-free` (not llm-pi-ai).
    if (b.id === "sunflower-free" || b.id === "sunflower-kilo") {
      return {
        provider: b.id,
        displayName: b.displayName,
        settingsNs: "sunflower-free",
        settingsPath: [] as string[],
        active: routeServed(runtime, b.id),
        declared: false,
      };
    }
    return {
      provider: b.id,
      displayName: b.displayName,
      settingsNs: "llm-pi-ai",
      settingsPath: ["providers", b.id],
      active: routeServed(runtime, b.id),
      declared: false,
    };
  });
  for (const declared of listDeclaredPiAiProviders(runtime)) {
    let error: string | undefined;
    if (!declared.api) {
      error = `llm-pi-ai: provider "${declared.id}" needs an api`;
    } else if (!declared.baseUrl) {
      error = `llm-pi-ai: provider "${declared.id}" needs a baseURL`;
    } else if (declared.models.length === 0) {
      error = `llm-pi-ai: provider "${declared.id}" resolves no models`;
    }
    providers.push({
      provider: declared.id,
      displayName: declared.displayName,
      settingsNs: "llm-pi-ai",
      settingsPath: ["providers", declared.id],
      active: routeServed(runtime, declared.id),
      declared: true,
      ...(error !== undefined ? { error } : {}),
    });
  }
  if (
    !providers.some(
      (p) => p.provider === "sunflower-free" || p.provider === "sunflower-kilo",
    )
  ) {
    providers.push({
      provider: "sunflower-free",
      displayName: "向日葵免费",
      settingsNs: "sunflower-free",
      settingsPath: [] as string[],
      active: false,
      declared: false,
    });
  }
  return {
    ok: true,
    value: {
      providers: orderProvidersByPreference(
        providers,
        readProviderOrder(runtime),
      ),
    },
  };
};

export const llmModels: FaceHandler = async (runtime) => {
  return { ok: true, value: buildFaceModelCatalog(runtime) };
};

/** Namespaces this Host can interrogate (OpenAI-compatible + Anthropic listing). */
const DISCOVERY_NS = new Set(["llm-deepseek", "llm-pi-ai"]);

function resolveDiscoveryBaseUrl(
  runtime: Parameters<FaceHandler>[0],
  provider: string | undefined,
  baseURL: string | undefined,
): { baseUrl?: string; authMode?: "bearer" | "api-key" } {
  if (provider) {
    try {
      const binding = resolveProviderBinding(runtime, {
        provider,
        model: "_",
        ...(baseURL ? { route: { baseUrl: baseURL } } : {}),
      });
      return {
        ...(binding.baseUrl ? { baseUrl: binding.baseUrl } : {}),
        authMode: binding.authMode,
      };
    } catch {
      const route = readProviderRoute(runtime, provider);
      const baseUrl = baseURL ?? route.baseUrl;
      return baseUrl ? { baseUrl } : {};
    }
  }
  return baseURL ? { baseUrl: baseURL } : {};
}

function resolveDiscoveryKey(
  runtime: Parameters<FaceHandler>[0],
  provider: string | undefined,
  apiKey: string | undefined,
): string | undefined {
  if (!provider) {
    const typed = apiKey?.trim();
    return typed || undefined;
  }
  try {
    return readProviderApiKey(runtime, provider, apiKey).apiKey;
  } catch {
    return undefined;
  }
}

export const llmDiscoverModels: FaceHandler = async (runtime, _rpcId, payload) => {
  const p = asRecord(payload);
  const settingsNs = String(p.settingsNs ?? "").trim();
  const providerRaw =
    typeof p.provider === "string" ? p.provider.trim() : "";
  const provider = providerRaw || undefined;
  const baseURL =
    typeof p.baseURL === "string" && p.baseURL.trim()
      ? p.baseURL.trim()
      : undefined;
  const api = typeof p.api === "string" ? p.api.trim() : undefined;
  const apiKey = typeof p.apiKey === "string" ? p.apiKey : undefined;

  if (!DISCOVERY_NS.has(settingsNs)) {
    return {
      ok: false,
      error: {
        code: "model-discovery-failed",
        message: `no model discovery is registered for "${settingsNs}"`,
        details: { settingsNs },
      },
    };
  }
  if (!provider && !baseURL) {
    return {
      ok: false,
      error: {
        code: "model-discovery-failed",
        message: "model discovery needs a provider route or a baseURL",
        details: { settingsNs },
      },
    };
  }

  const resolved = resolveDiscoveryBaseUrl(runtime, provider, baseURL);
  const key = resolveDiscoveryKey(runtime, provider, apiKey);
  // The probe leaves this machine exactly like a chat request would, so it
  // obeys the same per-provider proxy: a route that can only be reached through
  // 127.0.0.1:7897 must not report "unreachable" because the settings page
  // forgot the proxy it is storing two fields above.
  const proxyFetch =
    provider === undefined
      ? undefined
      : fetchForOutboundProxy(
          readOutboundProxyPreference(runtime, provider, ""),
        );

  try {
    const listed = await discoverOpenAiChatModels({
      ...(provider ? { provider } : {}),
      ...(resolved.baseUrl ? { baseUrl: resolved.baseUrl } : {}),
      ...(api ? { api } : {}),
      ...(key ? { apiKey: key } : {}),
      ...(resolved.authMode ? { authMode: resolved.authMode } : {}),
      ...(proxyFetch ? { fetch: proxyFetch, catalogFetch: proxyFetch } : {}),
    });
    const models = listed.map((model) => {
      const softBudgetMaxTokens = defaultSoftBudgetMaxTokens(model.contextWindow);
      return {
        ...model,
        ...(softBudgetMaxTokens !== undefined ? { softBudgetMaxTokens } : {}),
      };
    });
    return { ok: true, value: { models } };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: {
        code: "model-discovery-failed",
        message,
        details: {
          settingsNs,
          ...(resolved.baseUrl ? { baseURL: resolved.baseUrl } : {}),
        },
      },
    };
  }
};

export const sessionAttachment: FaceHandler = async (runtime, _rpcId, payload) => {
  const p = asRecord(payload);
  const sessionId = String(p.sessionId ?? "");
  const attachmentId = String(p.attachmentId ?? "");
  if (!sessionId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "sessionId required" },
    };
  }
  if (!runtime.attachments) {
    return {
      ok: false,
      error: {
        code: "attachment-unavailable",
        message: "attachment store not configured",
      },
    };
  }
  if (!runtime.store.has(sessionId)) {
    return {
      ok: false,
      error: {
        code: "session-not-found",
        message: sessionNotFoundMessage(sessionId),
        details: { sessionId },
      },
    };
  }
  const events = readSessionEvents(runtime.store, sessionId);
  const result = await readSessionAttachment({
    events,
    attachments: runtime.attachments,
    attachmentId,
  });
  if (!result.ok) {
    return {
      ok: false,
      error: { code: result.code, message: result.message },
    };
  }
  return { ok: true, value: result.value };
};
