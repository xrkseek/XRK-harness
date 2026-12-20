/**
 * Face U2 settings + credentials — public settings writable; secrets never logged / never on disk.
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { access, constants, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import yaml from "js-yaml";
import {
  mcpServersForbiddenEnvMessage,
  parseJsonText,
  parseMcpServersValue,
  pickMcpAllowedEnv,
  sanitizeExtraWritableRoots,
} from "@xrkseek/server-config";
import {
  coalesceExtraStandingRoots,
  workspacePathsOf,
} from "@xrkseek/workspace";
import Schema from "@xrkseek/schemastery";
import type { FaceRuntime } from "./context.js";
import type { FaceRpcResult } from "./types.js";
import { canOpenNativePath, openNativePath } from "./host-open-path.js";
import { publishRemoteEvent } from "./remote-event.js";
import {
  FACE_EMPTY_OBJECT_SCHEMA,
  FACE_MCP_SCHEMA,
  FACE_LOCALE_SCHEMA,
  FACE_THEME_SCHEMA,
  isFacePermissionSettingsPreset,
} from "./face-schema.js";
import { applyLivePermissionDefaultPreset } from "./permissions.js";
import {
  readBossStatusFields,
  scheduleBossStatusBroadcast,
} from "./boss-status-broadcast.js";
import { coerceRetiredPresenceUserFields } from "./agent-roster-store.js";
import {
  ConfigParseError,
  ensureSettingsDocument,
  mergeLayers,
  persistCredentialsFile,
  persistSettingsDocument,
  resolveHarnessHome,
  settingsYamlPath,
  validateSettingsNamespace,
} from "./settings-document.js";
import { loadSlotFromSecretStore, syncSlotToSecretStore } from "@xrkseek/secrets";
import {
  classifyConfigDoc,
  isEnoent,
  keepLastGoodMessage,
  refuseOverwriteDetail,
} from "./last-good-config.js";
import { mcpAllowFromLayers } from "./mcp-allow.js";
import {
  FACE_PRODUCT_SETTINGS_NAMESPACES,
  normalizeTtsViewValue,
  schemaEnvelopeOf,
} from "./settings-schemas.js";
import { buildFaceChannelDiscover, resolveImGatewayWired } from "./process-channels.js";
import { listSettingsProviderCredentialRefs } from "./llm-provider-context.js";

/** Fill empty vault slots from the OS keyring / memory SecretStore when available. */
export async function hydrateCredentialsFromSecretStore(
  runtime: FaceRuntime,
): Promise<void> {
  const store = runtime.secretStore;
  if (!store?.available) return;
  for (const slot of listCredentialSlots(runtime)) {
    if (runtime.credentials.peek(slot.id)) continue;
    try {
      const value = await loadSlotFromSecretStore(store, slot.id);
      if (value) runtime.credentials.setFromFile(slot.id, value);
    } catch {
      /* per-slot keyring miss / error — keep going */
    }
  }
}

export type UiTheme = "system" | "light" | "dark";

export interface FaceUiSettings {
  theme: UiTheme;
  locale: string;
}

export interface FaceHostPublicSettings {
  readonly host: string;
  readonly port: number;
  readonly workspaceRoot: string;
  readonly preset: string;
  readonly corsOrigin: string;
  readonly rateLimitPerMinute: number;
  readonly pluginsDir?: string;
  readonly webDistConfigured: boolean;
  /** Community packages whose `host.mjs` apply succeeded via dsh-compat. */
  readonly cordisHostApplied?: readonly string[];
  /** Per-package RPC channels from successful host.mjs apply. */
  readonly cordisHostPackages?: readonly {
    readonly packageName: string;
    readonly rpcChannels: readonly string[];
  }[];
  /** Process `kind: channel` rows wired on Host spawn (inventory). */
  readonly processChannels?: readonly {
    readonly pluginId: string;
    readonly channelId: string;
    readonly displayName?: string;
  }[];
  /**
   * Cordis WorkflowEngine Host default (Isolating + Face createAgent + tools.*).
   * Full sandboxed Node PTC process confinement is not claimed.
   */
  readonly workflowEngine?: {
    readonly provider: "isolating";
    readonly createAgentBridged: true;
    readonly toolsBridged: boolean;
  };
}

export interface FaceCordisHostBridge {
  readonly applyHostHalf?: (
    packageName: string,
  ) => Promise<{ readonly ok: boolean; readonly message?: string }>;
  readonly invokeRpc?: (
    channel: string,
    endpoint: string,
    payload: Record<string, unknown>,
  ) => Promise<unknown>;
  readonly stopHostHalf?: (packageName: string) => Promise<void>;
}

export interface CredentialSlotView {
  readonly id: string;
  readonly label: string;
  readonly envVar?: string;
  /** True if env or in-memory vault has a non-empty value. Never returns the value. */
  readonly configured: boolean;
  readonly source: "env" | "vault" | "file" | "none";
}

const UI_THEMES = new Set<UiTheme>(["system", "light", "dark"]);
const MAX_LOCALE = 32;
const MAX_SECRET = 8192;

/** Resolve OS / env language for `preference: system` and fresh defaults. */
export function detectHostLocale(): "zh" | "en" | "ja" {
  const candidates = [
    process.env.XRK_LOCALE,
    process.env.LANG,
    process.env.LC_ALL,
    process.env.LC_MESSAGES,
    Intl.DateTimeFormat().resolvedOptions().locale,
  ];
  for (const raw of candidates) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const lower = raw.trim().toLowerCase().replace(/_/g, "-");
    if (lower.startsWith("zh")) return "zh";
    if (lower.startsWith("ja")) return "ja";
    if (lower.startsWith("en")) return "en";
  }
  return "zh";
}

/** Client locale plugin ships `zh` | `en` | `ja` | `system`. */
function faceLocalePreference(locale: string): "zh" | "en" | "ja" {
  const lower = locale.trim().toLowerCase();
  if (lower === "system" || lower === "") return detectHostLocale();
  if (lower.startsWith("zh")) return "zh";
  if (lower.startsWith("ja")) return "ja";
  if (lower.startsWith("en")) return "en";
  return detectHostLocale();
}

const LOCALE_SCHEMA = FACE_LOCALE_SCHEMA;
const THEME_SCHEMA = FACE_THEME_SCHEMA;

function applyFaceUiPref(
  runtime: FaceRuntime,
  ns: string,
  value: Record<string, unknown>,
): void {
  if (ns === "ui") {
    if (typeof value.theme === "string" && UI_THEMES.has(value.theme as UiTheme)) {
      runtime.uiSettings.theme = value.theme as UiTheme;
    }
    if (typeof value.locale === "string" && value.locale.trim()) {
      runtime.uiSettings.locale = value.locale.trim().slice(0, MAX_LOCALE);
    }
  }
  if (ns === "ui-theme") {
    const pref = value.preference;
    if (typeof pref === "string" && UI_THEMES.has(pref as UiTheme)) {
      runtime.uiSettings.theme = pref as UiTheme;
    }
  }
  if (ns === "locale") {
    const pref = value.preference;
    if (typeof pref === "string" && pref.trim()) {
      runtime.uiSettings.locale = faceLocalePreference(pref);
    }
  }
}

export function defaultUiSettings(): FaceUiSettings {
  return { theme: "system", locale: detectHostLocale() };
}

export class FaceCredentialVault {
  /**
   * In-memory vault. `null` is a delete tombstone so `persistCredentialsFile`
   * can drop the env ref from `.credentials.yaml` — deleting the Map entry
   * instead left the yaml key alive across clear/unset (Models delete looked
   * stuck / keys resurrected on reload).
   */
  private readonly overrides = new Map<string, string | null>();
  /** Values loaded from `.credentials.yaml` (reported as `source: file`). */
  private readonly fileBacked = new Set<string>();

  peek(slotId: string): string | undefined {
    const v = this.overrides.get(slotId);
    return typeof v === "string" && v.length > 0 ? v : undefined;
  }

  hasOverride(slotId: string): boolean {
    return this.peek(slotId) !== undefined;
  }

  isFileBacked(slotId: string): boolean {
    return this.fileBacked.has(slotId);
  }

  setFromFile(slotId: string, value: string): void {
    this.overrides.set(slotId, value);
    this.fileBacked.add(slotId);
  }

  set(slotId: string, value: string | null): void {
    if (value === null || value === "") {
      this.overrides.set(slotId, null);
      this.fileBacked.delete(slotId);
      return;
    }
    this.overrides.set(slotId, value);
    this.fileBacked.delete(slotId);
  }

  listFileBackedSlots(): { slotId: string; value: string | null }[] {
    return [...this.fileBacked].map((slotId) => ({
      slotId,
      value: this.overrides.get(slotId) ?? null,
    }));
  }

  /** Every in-memory override eligible for `.credentials.yaml` persistence. */
  listPersistedSlots(): { slotId: string; value: string | null }[] {
    return [...this.overrides.entries()].map(([slotId, value]) => ({
      slotId,
      value,
    }));
  }

  /** Test / diagnostics — never expose via Face RPC. */
  size(): number {
    return this.overrides.size;
  }
}

function envHas(env: NodeJS.ProcessEnv, name: string | undefined): boolean {
  if (!name) return false;
  const v = env[name];
  return typeof v === "string" && v.trim().length > 0;
}

export function listCredentialSlots(
  runtime: FaceRuntime,
  env: NodeJS.ProcessEnv = process.env,
): CredentialSlotView[] {
  const vault = runtime.credentials;
  const slots: CredentialSlotView[] = [];

  const hostEnv = "XRK_API_KEY";
  const hostVault = vault.peek("host.apiKey");
  const hostEnvOk = envHas(env, hostEnv) || Boolean(runtime.bootstrapApiKey?.trim());
    slots.push({
      id: "host.apiKey",
      label: "Host API key",
      envVar: hostEnv,
      configured: Boolean(hostVault) || hostEnvOk,
      source: vault.isFileBacked("host.apiKey")
        ? "file"
        : hostVault
          ? "vault"
          : hostEnvOk
            ? "env"
            : "none",
    });

  for (const brand of runtime.registry.listBrands()) {
    if (!brand.apiKeyEnv) continue;
    const id = `llm.${brand.id}`;
    const v = vault.peek(id);
    const e = envHas(env, brand.apiKeyEnv);
    slots.push({
      id,
      label: `${brand.displayName} API key`,
      envVar: brand.apiKeyEnv,
      configured: Boolean(v) || e,
      source: vault.isFileBacked(id)
        ? "file"
        : v
          ? "vault"
          : e
            ? "env"
            : "none",
    });
  }

  for (const web of [
    {
      id: "web.tavily",
      label: "Tavily API key",
      envVar: "XRK_TAVILY_API_KEY",
    },
    {
      id: "web.brave",
      label: "Brave Search API key",
      envVar: "XRK_BRAVE_SEARCH_API_KEY",
    },
    {
      id: "web.deepseek",
      label: "DeepSeek Search API key",
      envVar: "XRK_DEEPSEEK_SEARCH_API_KEY",
    },
    {
      id: "computer.background",
      label: "Computer-use background helper",
      envVar: "XRK_COMPUTER_USE_BACKGROUND",
    },
    {
      id: "voice.openai",
      label: "Voice OpenAI API key",
      envVar: "XRK_VOICE_OPENAI_KEY",
    },
    {
      id: "image.openai",
      label: "Image-gen OpenAI API key",
      envVar: "XRK_IMAGE_GEN_OPENAI_KEY",
    },
    {
      id: "image.fal",
      label: "Image-gen FAL API key",
      envVar: "XRK_IMAGE_GEN_FAL_KEY",
    },
    {
      id: "image.xai",
      label: "Image-gen xAI API key",
      envVar: "XRK_IMAGE_GEN_XAI_KEY",
    },
    {
      id: "image.openrouter",
      label: "Image-gen OpenRouter API key",
      envVar: "XRK_IMAGE_GEN_OPENROUTER_KEY",
    },
    {
      id: "image.deepinfra",
      label: "Image-gen DeepInfra API key",
      envVar: "XRK_IMAGE_GEN_DEEPINFRA_KEY",
    },
    {
      id: "image.krea",
      label: "Image-gen Krea API key",
      envVar: "XRK_IMAGE_GEN_KREA_KEY",
    },
    {
      id: "image.meta-ai",
      label: "Image-gen Meta Model API key",
      envVar: "XRK_IMAGE_GEN_META_KEY",
    },
    {
      id: "video.openai",
      label: "Video-gen OpenAI API key",
      envVar: "XRK_VIDEO_GEN_OPENAI_KEY",
    },
    {
      id: "video.fal",
      label: "Video-gen FAL API key",
      envVar: "XRK_VIDEO_GEN_FAL_KEY",
    },
    {
      id: "video.xai",
      label: "Video-gen xAI API key",
      envVar: "XRK_VIDEO_GEN_XAI_KEY",
    },
    {
      id: "video.openrouter",
      label: "Video-gen OpenRouter API key",
      envVar: "XRK_VIDEO_GEN_OPENROUTER_KEY",
    },
    {
      id: "video.deepinfra",
      label: "Video-gen DeepInfra API key",
      envVar: "XRK_VIDEO_GEN_DEEPINFRA_KEY",
    },
    {
      id: "video-analyze.openai",
      label: "Video-analyze OpenAI API key",
      envVar: "XRK_VIDEO_ANALYZE_OPENAI_KEY",
    },
    {
      id: "auto-review.classifier",
      label: "Auto-review classifier token",
      envVar: "XRK_AUTO_REVIEW_CLASSIFIER_TOKEN",
    },
    {
      id: "memory-embed.token",
      label: "Memory embed sidecar token",
      envVar: "XRK_MEMORY_EMBED_TOKEN",
    },
  ] as const) {
    const v = vault.peek(web.id);
    const e = envHas(env, web.envVar);
    slots.push({
      id: web.id,
      label: web.label,
      envVar: web.envVar,
      configured: Boolean(v) || e,
      source: vault.isFileBacked(web.id)
        ? "file"
        : v
          ? "vault"
          : e
            ? "env"
            : "none",
    });
  }

  // Custom / settings-declared providers (e.g. llm-pi-ai route `xyt` → XYT_API_KEY).
  const brandIds = new Set(runtime.registry.listBrands().map((b) => b.id));
  const seenEnv = new Set(
    slots.map((s) => s.envVar).filter((x): x is string => Boolean(x)),
  );
  for (const { providerId, apiKeyEnv } of listSettingsProviderCredentialRefs(
    runtime,
  )) {
    if (brandIds.has(providerId)) continue;
    const id = `llm.${providerId}`;
    if (slots.some((s) => s.id === id) || seenEnv.has(apiKeyEnv)) continue;
    seenEnv.add(apiKeyEnv);
    const v = vault.peek(id);
    const e = envHas(env, apiKeyEnv);
    slots.push({
      id,
      label: `${providerId} API key`,
      envVar: apiKeyEnv,
      configured: Boolean(v) || e,
      source: vault.isFileBacked(id)
        ? "file"
        : v
          ? "vault"
          : e
            ? "env"
            : "none",
    });
  }

  return slots;
}

/** Effective Host API key: vault override wins, else bootstrap env/config value. */
export function effectiveHostApiKey(runtime: FaceRuntime): string {
  return runtime.credentials.peek("host.apiKey") ?? runtime.bootstrapApiKey ?? "";
}

export async function settingsGet(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const scope =
    typeof p.scope === "string" && p.scope.trim() ? p.scope.trim() : undefined;

  const ui = { ...runtime.uiSettings };
  const host = runtime.hostPublic;
  const llm = {
    brands: runtime.registry.listBrands().map((b) => ({
      id: b.id,
      displayName: b.displayName,
      defaultModel: b.defaultModel ?? null,
      apiKeyEnv: b.apiKeyEnv ?? null,
    })),
    routable: runtime.registry.listRoutable(),
  };

  const scopes = [
    {
      id: "ui",
      writable: true,
      keys: ["theme", "locale"] as const,
    },
    {
      id: "host",
      writable: false,
      keys: [
        "host",
        "port",
        "workspaceRoot",
        "preset",
        "corsOrigin",
        "rateLimitPerMinute",
        "xrkHome",
        "pluginsDir",
        "webDistConfigured",
      ] as const,
    },
    {
      id: "llm",
      writable: false,
      keys: ["brands", "routable"] as const,
    },
  ];

  const values: Record<string, unknown> = {
    ui,
    ...(host ? { host } : { host: null }),
    llm,
  };

  if (scope) {
    if (!(scope in values) && scope !== "ui" && scope !== "host" && scope !== "llm") {
      return {
        ok: false,
        error: {
          code: "settings-scope-not-found",
          message: `unknown scope: ${scope}`,
        },
      };
    }
    return {
      ok: true,
      value: {
        scopes: scopes.filter((s) => s.id === scope),
        values: { [scope]: values[scope] ?? null },
      },
    };
  }

  return { ok: true, value: { scopes, values } };
}

export async function settingsSet(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const scope = typeof p.scope === "string" ? p.scope.trim() : "";
  const patch =
    p.patch && typeof p.patch === "object"
      ? (p.patch as Record<string, unknown>)
      : undefined;

  if (!scope || !patch) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: "scope and patch required",
      },
    };
  }

  if (scope === "host" || scope === "llm") {
    return {
      ok: false,
      error: {
        code: "settings-readonly",
        message: `scope "${scope}" is read-only`,
      },
    };
  }

  if (scope !== "ui") {
    return {
      ok: false,
      error: {
        code: "settings-scope-not-found",
        message: `unknown scope: ${scope}`,
      },
    };
  }

  if ("theme" in patch) {
    const theme = String(patch.theme);
    if (!UI_THEMES.has(theme as UiTheme)) {
      return {
        ok: false,
        error: {
          code: "settings-invalid",
          message: "theme must be system|light|dark",
        },
      };
    }
    const mut = await settingsMutateFace(runtime, {
      ns: "ui-theme",
      ops: [{ op: "set", path: ["preference"], value: theme }],
    });
    if (!mut.ok) return mut;
  }
  if ("locale" in patch) {
    const locale = String(patch.locale).trim();
    if (!locale || locale.length > MAX_LOCALE) {
      return {
        ok: false,
        error: {
          code: "settings-invalid",
          message: `locale must be 1..${MAX_LOCALE} chars`,
        },
      };
    }
    const mut = await settingsMutateFace(runtime, {
      ns: "locale",
      ops: [
        {
          op: "set",
          path: ["preference"],
          value: faceLocalePreference(locale),
        },
      ],
    });
    if (!mut.ok) return mut;
  }

  return { ok: true, value: { scope: "ui", values: { ...runtime.uiSettings } } };
}

export async function credentialsList(
  runtime: FaceRuntime,
): Promise<FaceRpcResult<unknown>> {
  return {
    ok: true,
    value: {
      slots: listCredentialSlots(runtime),
      persistence: "memory-or-env",
      note: "Face never returns secret values; vault is process-memory only",
    },
  };
}

function resolveCredentialSlotId(
  runtime: FaceRuntime,
  refOrSlot: string,
): string | undefined {
  const slots = listCredentialSlots(runtime);
  const byId = slots.find((s) => s.id === refOrSlot);
  if (byId) return byId.id;
  const byEnv = slots.find((s) => s.envVar === refOrSlot);
  return byEnv?.id;
}

/** DSH `credentials/updated` uses CredentialRef (env var name when known). */
function emitCredentialRemote(runtime: FaceRuntime, slotId: string): void {
  const slot = listCredentialSlots(runtime).find((s) => s.id === slotId);
  publishRemoteEvent(runtime.bus, "credentials/updated", [slot?.envVar ?? slotId]);
  if (slotId.startsWith("llm.")) {
    publishRemoteEvent(runtime.bus, "llm/adapters-updated", []);
  }
}

/** Face `credentials.describe({ refs })` — never returns secret values. */
export async function credentialsDescribe(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const refs = Array.isArray(p.refs)
    ? p.refs.filter((x): x is string => typeof x === "string" && x.trim() !== "")
    : [];
  if (refs.length === 0) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "refs string[] required" },
    };
  }
  const credentials: Record<
    string,
    { configured: boolean; source?: string; writable: boolean }
  > = {};
  for (const ref of refs) {
    const slotId = resolveCredentialSlotId(runtime, ref.trim());
    if (!slotId) {
      credentials[ref] = { configured: false, writable: true };
      continue;
    }
    const view = listCredentialSlots(runtime).find((s) => s.id === slotId)!;
    credentials[ref] = {
      configured: view.configured,
      ...(view.source !== "none" ? { source: view.source } : {}),
      writable: true,
    };
  }
  return { ok: true, value: { credentials } };
}

export async function credentialsSet(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  // Face/shell: { ref, value } · XRK console: { slotId, value }
  const rawRef =
    typeof p.ref === "string"
      ? p.ref.trim()
      : typeof p.slotId === "string"
        ? p.slotId.trim()
        : "";
  const slotId = rawRef ? resolveCredentialSlotId(runtime, rawRef) : undefined;
  if (!slotId) {
    return {
      ok: false,
      error: {
        code: rawRef ? "credentials-slot-not-found" : "invalid-payload",
        message: rawRef
          ? `unknown credential ref: ${rawRef}`
          : "ref or slotId required",
      },
    };
  }

  const clear = p.clear === true || p.value === null || p.value === "";
  if (clear) {
    runtime.credentials.set(slotId, null);
    await persistCredentialsFile(runtime);
    // Keyring is best-effort — never await OS CredMgr / keytar on the Face
    // RPC path (Windows deletePassword can hang and freeze Settings).
    void syncSlotToSecretStore(runtime.secretStore, slotId, null).catch(() => {});
    emitCredentialRemote(runtime, slotId);
    return {
      ok: true,
      value: {
        slotId,
        configured: listCredentialSlots(runtime).find((s) => s.id === slotId)
          ?.configured,
        source: listCredentialSlots(runtime).find((s) => s.id === slotId)?.source,
        cleared: true,
      },
    };
  }

  if (typeof p.value !== "string") {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: "value string required (or clear: true)",
      },
    };
  }
  if (p.value.length > MAX_SECRET) {
    return {
      ok: false,
      error: {
        code: "credentials-too-large",
        message: `value max ${MAX_SECRET} chars`,
      },
    };
  }

  runtime.credentials.set(slotId, p.value);
  await persistCredentialsFile(runtime);
  // Same as clear: yaml is durable; keyring must not stall credentials.set.
  void syncSlotToSecretStore(runtime.secretStore, slotId, p.value).catch(() => {});
  const slot = listCredentialSlots(runtime).find((s) => s.id === slotId)!;
  emitCredentialRemote(runtime, slotId);
  return {
    ok: true,
    value: {
      slotId,
      configured: slot.configured,
      source: slot.source,
      cleared: false,
    },
  };
}

/** Face `credentials.unset({ ref })` → empty object. */
export async function credentialsUnset(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const rawRef =
    typeof p.ref === "string"
      ? p.ref.trim()
      : typeof p.slotId === "string"
        ? p.slotId.trim()
        : "";
  const slotId = rawRef ? resolveCredentialSlotId(runtime, rawRef) : undefined;
  if (!slotId) {
    return {
      ok: false,
      error: {
        code: rawRef ? "credentials-slot-not-found" : "invalid-payload",
        message: rawRef
          ? `unknown credential ref: ${rawRef}`
          : "ref or slotId required",
      },
    };
  }
  // Match credentials.set(clear): vault first, then best-effort keyring, then
  // remote events. Skipping persist left yaml keys alive across restart; awaiting
  // keytar here also froze the Models delete dialog on Windows.
  runtime.credentials.set(slotId, null);
  await persistCredentialsFile(runtime);
  void syncSlotToSecretStore(runtime.secretStore, slotId, null).catch(() => {});
  emitCredentialRemote(runtime, slotId);
  return { ok: true, value: {} };
}

/** Face SettingsNamespaceView (minimal fields the product shell reads). */
export interface FaceSettingsNamespaceView {
  readonly ns: string;
  readonly schema: unknown;
  readonly value: unknown;
  readonly base?: unknown;
  readonly user?: unknown;
  readonly applies: "live" | "restart";
  readonly secrets: readonly { readonly path: string[]; readonly set: boolean }[];
  readonly revision: number;
}

export type FaceSettingsPathOp =
  | { readonly op: "set"; readonly path: string[]; readonly value: unknown }
  | { readonly op: "unset"; readonly path: string[] };

function setAtPath(
  root: Record<string, unknown>,
  path: readonly string[],
  value: unknown,
): void {
  if (path.length === 0) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const key of Object.keys(root)) delete root[key];
      Object.assign(root, value as Record<string, unknown>);
    }
    return;
  }
  let cur: Record<string, unknown> = root;
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i]!;
    const next = cur[key];
    if (!next || typeof next !== "object" || Array.isArray(next)) {
      cur[key] = {};
    }
    cur = cur[key] as Record<string, unknown>;
  }
  cur[path[path.length - 1]!] = value;
}

function unsetAtPath(root: Record<string, unknown>, path: readonly string[]): void {
  if (path.length === 0) {
    for (const key of Object.keys(root)) delete root[key];
    return;
  }
  let cur: Record<string, unknown> = root;
  for (let i = 0; i < path.length - 1; i++) {
    const next = cur[path[i]!];
    if (!next || typeof next !== "object" || Array.isArray(next)) return;
    cur = next as Record<string, unknown>;
  }
  delete cur[path[path.length - 1]!];
}

/**
 * Process-memory settings namespaces for Face (welcome notice, etc.).
 * Most ns stay in memory; `mcp.servers` also persist to host-settings.json
 * (and live-remount when Host wires `syncMcpServers`).
 */
export class FaceSettingsNamespaces {
  private readonly map = new Map<
    string,
    {
      user: Record<string, unknown>;
      revision: number;
      base: Record<string, unknown>;
      schema: unknown;
      applies: "live" | "restart";
    }
  >();

  ensure(ns: string): {
    user: Record<string, unknown>;
    revision: number;
    base: Record<string, unknown>;
    schema: unknown;
    applies: "live" | "restart";
  } {
    let slot = this.map.get(ns);
    if (!slot) {
      slot = {
        user: {},
        revision: 0,
        // MCP product default: Allow connect on (same as FACE_PRODUCT mcp base).
        // Seed before first describe so mcpAllowFromLayers / idle ensure do not
        // circular-read an empty slot as deny.
        base: ns === "mcp" ? { servers: [], allowConnect: true } : {},
        schema: ns === "mcp" ? FACE_MCP_SCHEMA : FACE_EMPTY_OBJECT_SCHEMA,
        applies: "live",
      };
      this.map.set(ns, slot);
    }
    return slot;
  }

  /**
   * Every namespace id currently held (product + community dynamic, e.g.
   * `theme-endfield` after a Cordis-compat Config mutate).
   */
  ids(): readonly string[] {
    return [...this.map.keys()];
  }

  view(
    ns: string,
    base?: Record<string, unknown>,
    schema?: unknown,
    applies?: "live" | "restart",
  ): FaceSettingsNamespaceView {
    const slot = this.ensure(ns);
    if (base !== undefined) slot.base = base;
    if (schema !== undefined) slot.schema = schema;
    if (applies !== undefined) slot.applies = applies;
    const merged = mergeLayers(slot.base, slot.user);
    return {
      ns,
      schema: slot.schema,
      // Edge blank voice rows → 晓晓 / Aria for Settings paint; never wipe picks.
      // Permission roots: show only absolute dedicated dirs (Host / mutate same filter).
      value:
        ns === "tts"
          ? normalizeTtsViewValue(merged)
          : ns === "permission"
            ? normalizePermissionViewValue(merged)
            : ns === "workspace-inject"
              ? normalizeWorkspaceInjectViewValue(merged)
              : ns === "ui-conversation"
                ? normalizeUiConversationViewValue(merged)
                : merged,
      base: { ...slot.base },
      user: { ...slot.user },
      applies: slot.applies,
      secrets: [],
      revision: slot.revision,
    };
  }

  mutate(
    ns: string,
    ops: readonly FaceSettingsPathOp[],
    expectedRevision?: number,
  ):
    | { ok: true; view: FaceSettingsNamespaceView }
    | { ok: false; code: string; message: string } {
    const slot = this.ensure(ns);
    if (expectedRevision !== undefined && expectedRevision !== slot.revision) {
      return {
        ok: false,
        code: "settings-conflict",
        message: "expectedRevision mismatch",
      };
    }
    const nextUser = { ...slot.user };
    for (const op of ops) {
      if (op.op === "set") {
        let value = op.value;
        // Parser accepts Cursor-style maps; FACE_MCP_SCHEMA stores arrays only.
        if (ns === "mcp") {
          const normalized = normalizeMcpServersOp(op.path, value);
          if (!normalized.ok) {
            return {
              ok: false,
              code: "settings-invalid",
              message: normalized.message,
            };
          }
          value = normalized.value;
        }
        setAtPath(nextUser, op.path, value);
      } else unsetAtPath(nextUser, op.path);
    }
    // Coerce before validate so a stale `color: ice` does not reject `enabled`.
    if (ns === "ui-presence") coerceRetiredPresenceUserFields(nextUser);
    // Drop relative / drive-root writable roots so settings.yaml never stores
    // junk that widens the jail (Host also sanitizes on read).
    if (ns === "permission" && Array.isArray(nextUser.extraWritableRoots)) {
      nextUser.extraWritableRoots = [
        ...sanitizeExtraWritableRoots(nextUser.extraWritableRoots),
      ];
    }
    // Extra standing roots: keep only portable relative paths (reject `..` /
    // outside-home absolutes) so Settings paint matches inject readers.
    if (ns === "workspace-inject") {
      sanitizeWorkspaceInjectUserRoots(nextUser);
    }
    // Retired `compact` → `standard` (same migration as client ConversationSettings).
    if (ns === "ui-conversation" && nextUser.transcriptView === "compact") {
      nextUser.transcriptView = "standard";
    }
    const merged = mergeLayers(
      slot.base,
      nextUser,
    );
    const invalid = validateNamespaceValue(ns, merged);
    if (invalid) {
      return { ok: false, code: "settings-invalid", message: invalid };
    }
    slot.user = nextUser;
    slot.revision += 1;
    return { ok: true, view: this.view(ns) };
  }
}

/** Paint-time filter: chips never show relative / drive-root junk still on disk. */
function normalizePermissionViewValue(
  merged: Record<string, unknown>,
): Record<string, unknown> {
  const roots = merged.extraWritableRoots;
  if (!Array.isArray(roots)) return merged;
  return {
    ...merged,
    extraWritableRoots: [...sanitizeExtraWritableRoots(roots)],
  };
}

/**
 * Drop invalid / absolute-outside-home standing roots from the merged view so
 * Settings chips match what inject readers will actually load.
 */
function normalizeWorkspaceInjectViewValue(
  merged: Record<string, unknown>,
): Record<string, unknown> {
  const standing = coalesceExtraStandingRoots({
    extraStandingRoots: merged.extraStandingRoots,
    extraWorkspaceRoots: merged.extraWorkspaceRoots,
  });
  return {
    ...merged,
    extraStandingRoots: standing.map((r) => ({
      scope: r.scope,
      path: r.path,
    })),
    extraWorkspaceRoots: [...workspacePathsOf(standing)],
  };
}

/** Paint-time: retired `compact` → `standard` so client schema decode succeeds. */
function normalizeUiConversationViewValue(
  merged: Record<string, unknown>,
): Record<string, unknown> {
  if (merged.transcriptView !== "compact") return merged;
  return { ...merged, transcriptView: "standard" };
}

/** Rewrite user-layer standing roots before validate + persist. */
function sanitizeWorkspaceInjectUserRoots(
  user: Record<string, unknown>,
): void {
  if (Array.isArray(user.extraStandingRoots)) {
    const standing = coalesceExtraStandingRoots({
      extraStandingRoots: user.extraStandingRoots,
      extraWorkspaceRoots: user.extraWorkspaceRoots,
    });
    user.extraStandingRoots = standing.map((r) => ({
      scope: r.scope,
      path: r.path,
    }));
    if (Object.hasOwn(user, "extraWorkspaceRoots")) {
      delete user.extraWorkspaceRoots;
    }
    return;
  }
  if (Array.isArray(user.extraWorkspaceRoots)) {
    const standing = coalesceExtraStandingRoots({
      extraWorkspaceRoots: user.extraWorkspaceRoots,
    });
    user.extraStandingRoots = standing.map((r) => ({
      scope: r.scope,
      path: r.path,
    }));
    delete user.extraWorkspaceRoots;
  }
}

function validateNamespaceValue(
  ns: string,
  value: Record<string, unknown>,
): string | undefined {
  const fromDoc = validateSettingsNamespace(ns, value);
  if (fromDoc) return fromDoc;
  if (ns === "permission") {
    const preset = value.defaultPreset;
    if (preset !== undefined && !isFacePermissionSettingsPreset(preset)) {
      return `unknown permission preset: ${String(preset)}`;
    }
  }
  if (ns === "ui-theme") {
    const pref = value.preference;
    if (
      pref !== undefined &&
      typeof pref === "string" &&
      !UI_THEMES.has(pref as UiTheme)
    ) {
      return `unknown theme preference: ${pref}`;
    }
  }
  if (ns === "mcp") {
    const mcpErr = validateMcpServersValue(value.servers);
    if (mcpErr) return mcpErr;
  }
  return validateWithProductSchema(ns, value);
}

/** Schemastery check for Face product namespaces (catches type mismatches like MCP toolCount). */
function validateWithProductSchema(
  ns: string,
  value: Record<string, unknown>,
): string | undefined {
  const spec = FACE_PRODUCT_SETTINGS_NAMESPACES.find((s) => s.ns === ns);
  if (!spec) return undefined;
  try {
    const schema = new Schema(schemaEnvelopeOf(spec) as Schema);
    schema(value);
    return undefined;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

export interface FaceMcpServerDraft {
  readonly serverName: string;
  readonly command?: string;
  readonly url?: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  /** Required when `cwd` resolves under the Host workspace. */
  readonly cwdAllowWorkspace?: boolean;
  /** Proxy-only env (HTTP_PROXY / …); secrets stay in Credentials. */
  readonly env?: Readonly<Record<string, string>>;
  /** Per-server soft switch; false keeps the row listed but not connected. */
  readonly enabled?: boolean;
}

/** Parse Face/host-settings MCP drafts. Proxy env kept; other env keys rejected. */
export function parseFaceMcpServers(raw: unknown): FaceMcpServerDraft[] {
  const forbidden = mcpServersForbiddenEnvMessage(raw);
  if (forbidden) throw new Error(forbidden);
  return parseMcpServersValue(raw, { throwOnInvalid: true, keepEnv: true }).map(
    (row) => {
      const env = pickMcpAllowedEnv(row.env);
      return {
        serverName: row.serverName,
        ...(row.url ? { url: row.url } : {}),
        ...(row.command ? { command: row.command } : {}),
        ...(row.args && row.args.length > 0 ? { args: [...row.args] } : {}),
        ...(row.cwd ? { cwd: row.cwd } : {}),
        ...(row.cwdAllowWorkspace === true ? { cwdAllowWorkspace: true } : {}),
        ...(row.enabled === false ? { enabled: false } : {}),
        ...(env ? { env } : {}),
      };
    },
  );
}

/**
 * Coerce mcp.servers set values to the array shape FACE_MCP_SCHEMA expects.
 * `parseMcpServersValue` also accepts Cursor maps / `{ mcpServers: … }`.
 */
function normalizeMcpServersOp(
  path: readonly string[],
  value: unknown,
): { ok: true; value: unknown } | { ok: false; message: string } {
  try {
    if (path.length === 1 && path[0] === "servers") {
      return { ok: true, value: parseFaceMcpServers(value) };
    }
    if (
      path.length === 0 &&
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      "servers" in value
    ) {
      const next = { ...(value as Record<string, unknown>) };
      next.servers = parseFaceMcpServers(next.servers);
      return { ok: true, value: next };
    }
    return { ok: true, value };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

function validateMcpServersValue(raw: unknown): string | undefined {
  const forbidden = mcpServersForbiddenEnvMessage(raw);
  if (forbidden) return forbidden;
  try {
    parseFaceMcpServers(raw);
    return undefined;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

const MCP_SETTINGS_NOTE_RESTART =
  "Saved to ~/.xrk/host-settings.json — applies on next Host spawn.";

function mcpApplies(runtime: FaceRuntime): "live" | "restart" {
  return typeof runtime.syncMcpServers === "function" ? "live" : "restart";
}

/** Live Hosts need no note — Settings MCP card copy already covers remount. */
function mcpSettingsNote(runtime: FaceRuntime): string {
  return mcpApplies(runtime) === "live" ? "" : MCP_SETTINGS_NOTE_RESTART;
}

function mcpHealthOf(plugin: { mcpHealth?: unknown }): "connected" | "reconnecting" | "gave-up" {
  const raw = plugin.mcpHealth;
  if (raw === "reconnecting" || raw === "gave-up" || raw === "connected") return raw;
  return "connected";
}

function mcpConnected(runtime: FaceRuntime): readonly {
  readonly id: string;
  readonly serverName: string;
  readonly kind: string;
  readonly toolCount: number;
  readonly status: "connected" | "reconnecting" | "gave-up";
}[] {
  return (runtime.plugins ?? [])
    .filter((p) => p.id.startsWith("mcp:"))
    .map((p) => ({
      id: p.id,
      serverName: p.id.slice("mcp:".length),
      kind: p.kind,
      toolCount: p.tools?.length ?? 0,
      status: mcpHealthOf(p),
    }));
}

function mcpAllowFromRuntime(runtime: FaceRuntime): boolean {
  return mcpAllowFromLayers(runtime.settingsNamespaces.ensure("mcp"));
}

/** In-flight idle remount per Face runtime (boot + describe share one pass). */
const mcpIdleEnsureInflight = new WeakMap<FaceRuntime, Promise<void>>();

/**
 * When Allow is on and every desired server is still idle, kick
 * `syncMcpServers` once. Host boot and `settings.describe` share this so a
 * stuck file-sourced list remounts without Desktop restart or a re-save.
 */
export function ensureMcpLiveIfIdle(runtime: FaceRuntime): void {
  if (mcpIdleEnsureInflight.has(runtime)) return;
  if (typeof runtime.syncMcpServers !== "function") return;
  if (!mcpAllowFromRuntime(runtime)) return;
  let servers: FaceMcpServerDraft[];
  try {
    servers = mcpServersFromRuntime(runtime);
  } catch {
    return;
  }
  if (servers.length === 0) return;

  const overlay = runtime.mcpSyncOverlay;
  if ((overlay.connecting ?? []).length > 0) return;
  const connected = new Set(mcpConnected(runtime).map((c) => c.serverName));
  const parked = new Set(overlay.parked);
  const failed = new Set(
    overlay.connectFailures.map((f) => f.serverName),
  );
  const desired = servers.map((s) => s.serverName);
  const allIdle = desired.every(
    (name) =>
      !connected.has(name) && !parked.has(name) && !failed.has(name),
  );
  if (!allIdle) return;

  // Claim the gate before awaiting so concurrent describe/boot cannot start a
  // second remount. Host onConnectProgress owns the connecting overlay.
  const sync = runtime.syncMcpServers;
  const quietUntil = runtime.mcpBootQuietUntilMs;
  const quietDelayMs =
    typeof quietUntil === "number" ? Math.max(0, quietUntil - Date.now()) : 0;
  const run = (async () => {
    try {
      if (quietDelayMs > 0) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, quietDelayMs);
          timer.unref?.();
        });
        // Re-check after quiet: mutate may have already connected / parked.
        if (typeof runtime.syncMcpServers !== "function") return;
        if (!mcpAllowFromRuntime(runtime)) return;
        let nextServers: FaceMcpServerDraft[];
        try {
          nextServers = mcpServersFromRuntime(runtime);
        } catch {
          return;
        }
        if (nextServers.length === 0) return;
        const nextOverlay = runtime.mcpSyncOverlay;
        if ((nextOverlay.connecting ?? []).length > 0) return;
        const nextConnected = new Set(
          mcpConnected(runtime).map((c) => c.serverName),
        );
        const nextParked = new Set(nextOverlay.parked);
        const nextFailed = new Set(
          nextOverlay.connectFailures.map((f) => f.serverName),
        );
        const nextDesired = nextServers.map((s) => s.serverName);
        const stillIdle = nextDesired.every(
          (name) =>
            !nextConnected.has(name) &&
            !nextParked.has(name) &&
            !nextFailed.has(name),
        );
        if (!stillIdle) return;
        servers = nextServers;
      }
      await sync(servers, { allowConnect: true });
    } catch (err) {
      runtime.mcpSyncOverlay = {
        ...runtime.mcpSyncOverlay,
        connecting: [],
      };
      console.warn(
        `[face] mcp idle ensure failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    } finally {
      mcpIdleEnsureInflight.delete(runtime);
    }
  })();
  mcpIdleEnsureInflight.set(runtime, run);
}

function mcpDescribeBase(
  runtime: FaceRuntime,
  connectFailures?: readonly {
    readonly serverName: string;
    readonly message: string;
  }[],
  parkedExplicit?: readonly string[],
): Record<string, unknown> {
  const overlay = runtime.mcpSyncOverlay;
  const failures = connectFailures ?? overlay.connectFailures;
  const connected = mcpConnected(runtime);
  // Only Host overlay / explicit mutate results define `parked`. Never treat
  // "not mounted yet" as parked — that made Settings show 已停放 while boot
  // was still connecting (or when file-sourced spawn is deferred).
  const parked = parkedExplicit ?? overlay.parked;
  const connecting = overlay.connecting ?? [];
  return {
    servers: [],
    allowConnect: mcpAllowFromRuntime(runtime),
    connected,
    parked: [...parked],
    connecting: [...connecting],
    note: mcpSettingsNote(runtime),
    ...(failures.length > 0 ? { connectFailures: failures } : {}),
  };
}

function mcpMutateRejected(ops: readonly FaceSettingsPathOp[]): string | undefined {
  for (const op of ops) {
    if (op.path.length === 0) continue;
    const head = op.path[0];
    if (head !== "servers" && head !== "allowConnect") {
      return "mcp only accepts servers and allowConnect (connected/parked are live overlays)";
    }
  }
  return undefined;
}

/**
 * Whether an llm-* mutate should rebuild Host adapters / Agents.
 * `providerOrder` only reorders the Models catalog — no adapter remount.
 */
function llmMutateNeedsAdapterRefresh(
  ops: readonly FaceSettingsPathOp[],
): boolean {
  if (ops.length === 0) return false;
  return ops.some((op) => {
    const head = op.path[0];
    return head !== "providerOrder";
  });
}

/** Face `settings.describe` — namespaces[] for welcome / forms. */
export async function settingsDescribeFace(
  runtime: FaceRuntime,
): Promise<FaceRpcResult<unknown>> {
  // File-sourced idle list: remount without re-save / Desktop restart.
  ensureMcpLiveIfIdle(runtime);
  const namespaces: FaceSettingsNamespaceView[] = [
    runtime.settingsNamespaces.view(
      "ui",
      {
        theme: runtime.uiSettings.theme,
        locale: runtime.uiSettings.locale,
      },
      FACE_EMPTY_OBJECT_SCHEMA,
    ),
  ];
  for (const spec of FACE_PRODUCT_SETTINGS_NAMESPACES) {
    if (spec.ns === "mcp") {
      namespaces.push(
        runtime.settingsNamespaces.view(
          "mcp",
          mcpDescribeBase(runtime),
          FACE_MCP_SCHEMA,
          mcpApplies(runtime),
        ),
      );
      continue;
    }
    if (spec.ns === "locale") {
      namespaces.push(
        runtime.settingsNamespaces.view(
          "locale",
          { preference: faceLocalePreference(runtime.uiSettings.locale) },
          LOCALE_SCHEMA,
        ),
      );
      continue;
    }
    if (spec.ns === "ui-theme") {
      namespaces.push(
        runtime.settingsNamespaces.view(
          "ui-theme",
          {
            ...spec.base,
            preference: runtime.uiSettings.theme,
          },
          THEME_SCHEMA,
        ),
      );
      continue;
    }
    namespaces.push(
      runtime.settingsNamespaces.view(
        spec.ns,
        spec.base,
        schemaEnvelopeOf(spec),
        spec.applies,
      ),
    );
  }
  if (runtime.hostPublic) {
    namespaces.push(
      runtime.settingsNamespaces.view(
        "host",
        { ...runtime.hostPublic },
        FACE_EMPTY_OBJECT_SCHEMA,
      ),
    );
    namespaces.push(
      runtime.settingsNamespaces.view(
        "process-channels",
        {
          ...buildFaceChannelDiscover(runtime.plugins, {
            imGatewayWired: resolveImGatewayWired(),
          }),
        },
        FACE_EMPTY_OBJECT_SCHEMA,
        "live",
      ),
    );
  }
  // Community Cordis Config / theme namespaces already hydrated or mutated.
  const listed = new Set(namespaces.map((row) => row.ns));
  for (const ns of runtime.settingsNamespaces.ids()) {
    if (listed.has(ns)) continue;
    if (ns === "mcp") continue;
    const slot = runtime.settingsNamespaces.ensure(ns);
    // Skip empty never-touched slots from ensure()-only probes.
    if (Object.keys(slot.user).length === 0 && slot.revision === 0) continue;
    namespaces.push(
      runtime.settingsNamespaces.view(ns, {}, FACE_EMPTY_OBJECT_SCHEMA, "live"),
    );
  }
  return {
    ok: true,
    value: {
      writable: true,
      hasDocument: true,
      namespaces,
    },
  };
}

/** Face `settings.mutate` — path ops (welcome notice ack). */
export async function settingsMutateFace(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const ns = typeof p.ns === "string" ? p.ns.trim() : "";
  const opsRaw = Array.isArray(p.ops) ? p.ops : null;
  if (!ns || !opsRaw) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: "ns and ops required",
      },
    };
  }
  const ops: FaceSettingsPathOp[] = [];
  for (const raw of opsRaw) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    const path = Array.isArray(o.path)
      ? o.path.filter((x): x is string => typeof x === "string")
      : [];
    if (o.op === "unset") ops.push({ op: "unset", path });
    else if (o.op === "set") ops.push({ op: "set", path, value: o.value });
  }
  const expected =
    typeof p.expectedRevision === "number" ? p.expectedRevision : undefined;
  if (ns === "mcp") {
    const mcpReject = mcpMutateRejected(ops);
    if (mcpReject) {
      console.warn(`[face] settings.mutate rejected ns=mcp: ${mcpReject}`);
      return {
        ok: false,
        error: { code: "settings-invalid", message: mcpReject, details: { ns } },
      };
    }
  }
  const slot = runtime.settingsNamespaces.ensure(ns);
  const snapshotUser = structuredClone(slot.user);
  const snapshotRevision = slot.revision;
  const result = runtime.settingsNamespaces.mutate(ns, ops, expected);
  if (!result.ok) {
    console.warn(
      `[face] settings.mutate rejected ns=${ns} code=${result.code}: ${result.message}`,
    );
    return {
      ok: false,
      error: { code: result.code, message: result.message, details: { ns } },
    };
  }
  const rollback = (): void => {
    slot.user = snapshotUser;
    slot.revision = snapshotRevision;
  };
  applyFaceUiPref(runtime, ns, result.view.value as Record<string, unknown>);
  if (ns === "mcp") {
    const applies = mcpApplies(runtime);
    const allowConnect = mcpAllowFromRuntime(runtime);
    let servers: FaceMcpServerDraft[];
    try {
      servers = mcpServersFromRuntime(runtime);
    } catch (err) {
      rollback();
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[face] settings.mutate mcp parse failed; rolled back: ${message}`);
      return {
        ok: false,
        error: {
          code: "settings-invalid",
          message,
          details: { ns },
        },
      };
    }
    slot.user = { servers, allowConnect };
    slot.applies = applies;
    try {
      await persistHostSettings(runtime);
    } catch (err) {
      rollback();
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[face] settings.mutate mcp persist failed; rolled back: ${message}`);
      return {
        ok: false,
        error: {
          code: "settings-persist-failed",
          message,
          details: { ns },
        },
      };
    }
    let connectFailures: readonly {
      readonly serverName: string;
      readonly message: string;
    }[] = [];
    let parked: readonly string[] = [];
    if (runtime.syncMcpServers) {
      const synced = await runtime.syncMcpServers(servers, {
        allowConnect,
      });
      connectFailures = synced.failures;
      parked = synced.parked ?? [];
      // Persist settle into Face overlay so the next describe (and mutate
      // response) sees failures/parked even when sync is a thin test double
      // that does not push Host lastMcpReconcileOverlay.
      runtime.mcpSyncOverlay = {
        connectFailures,
        parked,
        connecting: [],
      };
    }
    // Publish so other clients pick up the new servers/allow revision.
    publishRemoteEvent(runtime.bus, "settings/document-updated", [
      ns,
      result.view.revision,
    ]);
    return {
      ok: true,
      value: runtime.settingsNamespaces.view(
        "mcp",
        mcpDescribeBase(runtime, connectFailures, parked),
        FACE_MCP_SCHEMA,
        applies,
      ),
    };
  }
  try {
    await persistSettingsDocument(runtime, runtime.settingsNamespaces);
  } catch (err) {
    rollback();
    const message = err instanceof Error ? err.message : String(err);
    console.warn(
      `[face] settings.mutate persist failed ns=${ns}; rolled back: ${message}`,
    );
    return {
      ok: false,
      error: {
        code: "settings-persist-failed",
        message,
        details: { ns },
      },
    };
  }
  // Persist succeeded — then notify Host (DSH: persist before observers).
  publishRemoteEvent(runtime.bus, "settings/document-updated", [
    ns,
    result.view.revision,
  ]);
  if (ns === "ui-presence") {
    const nextPresence = result.view.value as Record<string, unknown>;
    scheduleBossStatusBroadcast(
      runtime,
      readBossStatusFields(snapshotUser),
      readBossStatusFields(nextPresence),
    );
    // Title scheme / custom words → remount Agents so agentLabel + memory zone
    // chrome hot-switch. Mood / kit stay on boss-status broadcast only.
    // Path ops only — do not fingerprint merged view (base defaults look like
    // a title write when the user layer was still empty).
    const titlePathTouched = ops.some((op) => {
      const key = op.path[0];
      return (
        key === "titleScheme"
        || key === "titleBoss"
        || key === "titleManager"
        || key === "titleAgent"
        || key === "titleOutsource"
      );
    });
    if (titlePathTouched) {
      publishRemoteEvent(runtime.bus, "settings/seat-titles-updated", []);
    }
  }
  if (ns === "permission") {
    await applyLivePermissionDefaultPreset(
      runtime,
      snapshotUser,
      result.view.value,
    );
  }
  // Catalog order (`providerOrder`) is Settings-only: clients refresh via
  // `settings/document-updated`. Remounting every Agent on reorder made the
  // whole shell flash. Adapter rebuild stays on real provider/model/key edits.
  if (
    (ns === "llm-deepseek" || ns === "llm-pi-ai") &&
    llmMutateNeedsAdapterRefresh(ops)
  ) {
    publishRemoteEvent(runtime.bus, "llm/adapters-updated", []);
  }
  if (ns === "sunflower-free" && runtime.syncSunflowerFree) {
    try {
      await runtime.syncSunflowerFree();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[face] sunflower-free remount failed: ${message}`);
    }
    // Sidecar URL / model list may have changed — refresh adapters & catalog.
    publishRemoteEvent(runtime.bus, "llm/adapters-updated", []);
  }
  return { ok: true, value: result.view };
}

/** Face `settings.update` — merge patch into namespace user layer. */
export async function settingsUpdateFace(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const ns = typeof p.ns === "string" ? p.ns.trim() : "";
  const patch =
    p.patch && typeof p.patch === "object" && !Array.isArray(p.patch)
      ? (p.patch as Record<string, unknown>)
      : null;
  if (!ns || !patch) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: "ns and patch required",
      },
    };
  }
  const ops: FaceSettingsPathOp[] = Object.entries(patch).map(([key, value]) => ({
    op: "set" as const,
    path: [key],
    value,
  }));
  return settingsMutateFace(runtime, {
    ns,
    ops,
    ...(typeof p.expectedRevision === "number"
      ? { expectedRevision: p.expectedRevision }
      : {}),
  });
}

/** Face `settings.replace` — replace entire user section for ns. */
export async function settingsReplaceFace(
  runtime: FaceRuntime,
  payload: unknown,
): Promise<FaceRpcResult<unknown>> {
  const p =
    payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const ns = typeof p.ns === "string" ? p.ns.trim() : "";
  const section =
    p.section && typeof p.section === "object" && !Array.isArray(p.section)
      ? (p.section as Record<string, unknown>)
      : null;
  if (!ns || !section) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: "ns and section required",
      },
    };
  }
  return settingsMutateFace(runtime, {
    ns,
    ops: [{ op: "set", path: [], value: section }],
    ...(typeof p.expectedRevision === "number"
      ? { expectedRevision: p.expectedRevision }
      : {}),
  });
}

async function fileExists(target: string): Promise<boolean> {
  try {
    await access(target, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function hostSettingsPath(runtime: FaceRuntime): string {
  return path.join(resolveHarnessHome(runtime), "host-settings.json");
}

function mcpServersFromRuntime(runtime: FaceRuntime): FaceMcpServerDraft[] {
  return parseFaceMcpServers(
    runtime.settingsNamespaces.ensure("mcp").user.servers,
  );
}

/** Desired MCP drafts currently in the Face namespace (for inventory / toggles). */
export function listFaceMcpDesiredServers(
  runtime: FaceRuntime,
): readonly FaceMcpServerDraft[] {
  try {
    return mcpServersFromRuntime(runtime);
  } catch {
    return [];
  }
}

export function faceMcpAllowConnect(runtime: FaceRuntime): boolean {
  return mcpAllowFromRuntime(runtime);
}

/**
 * Per-server soft switch from Plugins → Plugin list.
 * Persists `enabled` on the draft, then hot-reconciles when Host wires sync.
 */
export async function setFaceMcpServerEnabled(
  runtime: FaceRuntime,
  serverName: string,
  enabled: boolean,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const name = serverName.trim();
  if (!name) return { ok: false, error: "server name required" };
  let servers: FaceMcpServerDraft[];
  try {
    servers = mcpServersFromRuntime(runtime);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  const index = servers.findIndex((row) => row.serverName === name);
  if (index < 0) return { ok: false, error: "mcp server not found" };
  const next = servers.map((row, i) => {
    if (i !== index) return row;
    if (enabled) {
      const { enabled: _drop, ...rest } = row as FaceMcpServerDraft & {
        enabled?: boolean;
      };
      return rest;
    }
    return { ...row, enabled: false };
  });
  const allowConnect = mcpAllowFromRuntime(runtime);
  const slot = runtime.settingsNamespaces.ensure("mcp");
  slot.user = { servers: next, allowConnect };
  slot.applies = mcpApplies(runtime);
  try {
    await persistHostSettings(runtime);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  if (runtime.syncMcpServers) {
    const synced = await runtime.syncMcpServers(next, { allowConnect });
    runtime.mcpSyncOverlay = {
      connectFailures: synced.failures,
      parked: synced.parked ?? [],
      connecting: [],
    };
  }
  publishRemoteEvent(runtime.bus, "settings/document-updated", [
    "mcp",
    slot.revision,
  ]);
  return { ok: true };
}

/** Slash `/mcp` inventory text (desired servers + live mount status). */
export function formatMcpInventoryText(
  runtime: FaceRuntime,
  options: { readonly verbose?: boolean } = {},
): string {
  ensureMcpLiveIfIdle(runtime);
  let servers: FaceMcpServerDraft[] = [];
  try {
    servers = mcpServersFromRuntime(runtime);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return `MCP servers unavailable (parse failed; keeping last good in memory): ${message}`;
  }
  const allow = mcpAllowFromRuntime(runtime);
  const connected = mcpConnected(runtime);
  const byName = new Map(connected.map((c) => [c.serverName, c]));
  const lines: string[] = [
    `Allow connect: ${allow ? "yes" : "no"}`,
    `Desired servers: ${servers.length}`,
  ];
  if (servers.length === 0) {
    lines.push(
      "(none) — add servers in Plugins → Plugin config",
    );
  } else {
    for (const s of servers) {
      const live = byName.get(s.serverName);
      const transport = s.url
        ? s.url
        : `${s.command ?? "?"}${(s.args ?? []).length ? ` ${(s.args ?? []).join(" ")}` : ""}`;
      const status = live
        ? `${live.status}, ${live.toolCount} tools`
        : allow
          ? "not mounted"
          : "parked (connect off)";
      lines.push(`- ${s.serverName}: ${transport} · ${status}`);
      if (options.verbose && s.cwd) {
        lines.push(`    cwd: ${s.cwd}`);
      }
    }
  }
  const extras = connected.filter(
    (c) => !servers.some((s) => s.serverName === c.serverName),
  );
  for (const c of extras) {
    lines.push(`- ${c.serverName}: (live only) · ${c.status}, ${c.toolCount} tools`);
  }
  if (options.verbose) {
    const tools = (runtime.plugins ?? [])
      .filter((p) => p.id.startsWith("mcp:"))
      .flatMap((p) => (p.tools ?? []).map((t) => t.name));
    lines.push(`Mounted tools: ${tools.length}`);
    for (const name of tools.slice(0, 40)) {
      lines.push(`  · ${name}`);
    }
    if (tools.length > 40) lines.push(`  … +${tools.length - 40} more`);
  }
  return lines.join("\n");
}

/** Last successfully parsed host-settings.json mcp section (keyed by abs path). */
const lastGoodHostMcpByFile = new Map<
  string,
  {
    readonly servers: FaceMcpServerDraft[];
    readonly allowConnect: boolean;
  }
>();

/** Test helper — clear host-settings last-good cache. */
export function resetLastGoodHostMcpCache(): void {
  lastGoodHostMcpByFile.clear();
}

/**
 * One-shot: legacy `settings.yaml` `mcp:` → Face namespace + host-settings.json.
 * Host never reads yaml; without this, yaml-only MCP never mounts.
 * Writes host-settings synchronously so Host remount after Face boot sees it.
 */
function tryMigrateMcpFromSettingsYaml(runtime: FaceRuntime): boolean {
  const yamlPath = settingsYamlPath(runtime);
  let raw: string;
  try {
    raw = readFileSync(yamlPath, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return false;
  }
  let parsed: unknown;
  try {
    parsed = yaml.load(raw);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return false;
  }
  const mcp = (parsed as Record<string, unknown>).mcp;
  if (!mcp || typeof mcp !== "object" || Array.isArray(mcp)) return false;
  const section = mcp as { servers?: unknown; allowConnect?: unknown };
  const servers = parseFaceMcpServers(section.servers);
  const allowConnect = section.allowConnect === true;
  if (servers.length === 0 && !allowConnect) return false;
  const slot = runtime.settingsNamespaces.ensure("mcp");
  slot.user = { servers, allowConnect };
  slot.applies = mcpApplies(runtime);
  const dump = hostSettingsPath(runtime);
  const key = path.resolve(dump);
  try {
    mkdirSync(path.dirname(dump), { recursive: true });
    const body = {
      note: "Redacted Host snapshot. Secrets are never written here.",
      ui: runtime.uiSettings,
      host: runtime.hostPublic ?? null,
      mcp: { servers, allowConnect },
    };
    writeFileSync(dump, `${JSON.stringify(body, null, 2)}\n`, "utf8");
    lastGoodHostMcpByFile.set(key, {
      servers: structuredClone(servers),
      allowConnect,
    });
  } catch (err) {
    console.warn(
      `[face] migrate mcp from settings.yaml failed: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
  return true;
}

/** Load `~/.xrk/host-settings.json` mcp.servers (+ allowConnect) into the namespace user layer. */
export function hydrateFaceHostSettings(runtime: FaceRuntime): void {
  const file = hostSettingsPath(runtime);
  const key = path.resolve(file);
  const lastGood = lastGoodHostMcpByFile.get(key);
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (err) {
    if (isEnoent(err)) {
      tryMigrateMcpFromSettingsYaml(runtime);
      return;
    }
    console.warn(
      keepLastGoodMessage(
        file,
        err instanceof Error ? err.message : String(err),
      ),
    );
    if (lastGood) {
      const slot = runtime.settingsNamespaces.ensure("mcp");
      slot.user = {
        servers: structuredClone(lastGood.servers),
        allowConnect: lastGood.allowConnect,
      };
      slot.applies = mcpApplies(runtime);
    }
    return;
  }
  try {
    const parsed = parseJsonText(raw);
    const classified = classifyConfigDoc(parsed, undefined);
    if (classified.status === "invalid") {
      throw new Error(classified.error);
    }
    if (classified.status !== "ok") {
      throw new Error("host-settings.json: unexpected load status");
    }
    const root = classified.doc as {
      mcp?: {
        servers?: unknown;
        allowConnect?: unknown;
      };
    };
    if (root.mcp?.servers === undefined) {
      // Truncated write — keep last good rather than wiping Face MCP.
      if (lastGood) {
        console.warn(
          keepLastGoodMessage(file, "mcp.servers missing"),
        );
        const slot = runtime.settingsNamespaces.ensure("mcp");
        slot.user = {
          servers: structuredClone(lastGood.servers),
          allowConnect:
            root.mcp?.allowConnect === true
              ? true
              : lastGood.allowConnect,
        };
        slot.applies = mcpApplies(runtime);
        return;
      }
    }
    const servers = parseFaceMcpServers(root.mcp?.servers);
    const allowConnect = root.mcp?.allowConnect === true;
    const slot = runtime.settingsNamespaces.ensure("mcp");
    slot.user = { servers, allowConnect };
    slot.applies = mcpApplies(runtime);
    lastGoodHostMcpByFile.set(key, {
      servers: structuredClone(servers),
      allowConnect,
    });
  } catch (err) {
    console.warn(
      keepLastGoodMessage(
        file,
        err instanceof Error ? err.message : String(err),
      ),
    );
    if (lastGood) {
      const slot = runtime.settingsNamespaces.ensure("mcp");
      slot.user = {
        servers: structuredClone(lastGood.servers),
        allowConnect: lastGood.allowConnect,
      };
      slot.applies = mcpApplies(runtime);
    }
  }
}

async function persistHostSettings(runtime: FaceRuntime): Promise<void> {
  const dump = hostSettingsPath(runtime);
  const key = path.resolve(dump);
  await mkdir(path.dirname(dump), { recursive: true });
  let previous: Record<string, unknown> = {};
  if (await fileExists(dump)) {
    let raw: string;
    try {
      raw = await readFile(dump, "utf8");
    } catch (err) {
      throw new ConfigParseError(
        dump,
        refuseOverwriteDetail(
          err instanceof Error ? err.message : String(err),
        ),
      );
    }
    try {
      const classified = classifyConfigDoc(parseJsonText(raw), undefined);
      if (classified.status === "invalid") {
        throw new ConfigParseError(
          dump,
          refuseOverwriteDetail(classified.error),
        );
      }
      if (classified.status !== "ok") {
        throw new ConfigParseError(
          dump,
          refuseOverwriteDetail("unexpected load status"),
        );
      }
      previous = classified.doc;
    } catch (err) {
      if (err instanceof ConfigParseError) throw err;
      throw new ConfigParseError(
        dump,
        refuseOverwriteDetail(
          err instanceof Error ? err.message : String(err),
        ),
      );
    }
  }
  const servers = mcpServersFromRuntime(runtime);
  const allowConnect = mcpAllowFromRuntime(runtime);
  const prevMcp =
    previous.mcp && typeof previous.mcp === "object" && !Array.isArray(previous.mcp)
      ? { ...(previous.mcp as Record<string, unknown>) }
      : {};
  delete prevMcp.mountWorkspaceId;
  const body = {
    ...previous,
    note: "Redacted Host snapshot. Secrets are never written here.",
    ui: runtime.uiSettings,
    host: runtime.hostPublic ?? previous.host ?? null,
    policyFile:
      runtime.settingsDocumentPath && path.isAbsolute(runtime.settingsDocumentPath)
        ? runtime.settingsDocumentPath
        : (previous.policyFile ?? null),
    mcp: {
      ...prevMcp,
      servers,
      allowConnect,
    },
  };
  await writeFile(dump, `${JSON.stringify(body, null, 2)}\n`, "utf8");
  lastGoodHostMcpByFile.set(key, {
    servers: structuredClone(servers),
    allowConnect,
  });
}

/**
 * Host-resolved settings document. Ignores any client-supplied path.
 * Prefer `XRK_POLICY_FILE` when present; otherwise a redacted dump under `.xrk/`.
 */
export async function prepareSettingsDocument(runtime: FaceRuntime): Promise<string> {
  const pinned = runtime.settingsDocumentPath?.trim();
  if (pinned && path.isAbsolute(pinned) && (await fileExists(pinned))) {
    return pinned;
  }
  return ensureSettingsDocument(runtime);
}

/**
 * Face pathless `settings.openDocument`.
 * Wire value is only `{ opened: true }` (DSH schema); non-desktop → NI.
 */
export async function settingsOpenDocument(
  runtime: FaceRuntime,
): Promise<FaceRpcResult<{ opened: true }>> {
  let target: string;
  try {
    target = await prepareSettingsDocument(runtime);
  } catch (err) {
    return {
      ok: false,
      error: {
        code: "internal",
        message: `settings document preparation failed: ${err instanceof Error ? err.message : String(err)}`,
      },
    };
  }
  if (!canOpenNativePath()) {
    return {
      ok: false,
      error: {
        code: "not-implemented",
        message: "settings.openDocument unsupported on this platform",
      },
    };
  }
  try {
    if (runtime.openNativePath) {
      await runtime.openNativePath(target);
    } else {
      await openNativePath(target);
    }
    return { ok: true, value: { opened: true } };
  } catch (err) {
    return {
      ok: false,
      error: {
        code: "internal",
        message: `settings document open failed: ${err instanceof Error ? err.message : String(err)}`,
      },
    };
  }
}
