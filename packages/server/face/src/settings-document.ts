/**
 * File-backed `settings.yaml` + `.credentials.yaml` for CLI / Face (DSH-shaped).
 */
import { readFileSync } from "node:fs";
import {
  access,
  constants,
  mkdir,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import yaml from "js-yaml";
import { resolveXrkHome } from "@xrkseek/server-config";
import type { FaceRuntime } from "./context.js";
import {
  FACE_PRODUCT_SETTINGS_NAMESPACES,
  schemaEnvelopeOf,
} from "./settings-schemas.js";
import {
  MEMBER_COLORS,
  MEMBER_KITS,
  MEMBER_SHAPES,
  coerceRetiredPresenceUserFields,
  parseMemberBallSize,
} from "./agent-roster-store.js";
import {
  GLASSES_BUILTINS,
  HAT_BUILTINS,
  HELD_BUILTINS,
  parseOverlayImage,
  parseSlotPick,
  parseStickers,
} from "./presence-dressing.js";
import {
  FACE_AGENT_PRESET_IDS,
  canonicalAgentPresetId,
  isCodingAgentPresetSettingsId,
} from "./presets-catalog.js";
import {
  isFacePermissionSettingsPreset,
  validateFaceFontSize,
} from "./face-schema.js";
import {
  listSettingsProviderCredentialRefs,
  providerApiKeyEnv,
} from "./llm-provider-context.js";
import { mergeLayers } from "./settings-layers.js";
import type { FaceSettingsNamespaces } from "./settings-credentials.js";
import { migrateWorkspaceInjectLegacyVendors } from "./workspace-inject-settings.js";
import {
  ConfigParseError,
  classifyConfigDoc,
  isEnoent,
  keepLastGoodMessage,
  refuseOverwriteDetail,
  type ConfigDocLoad,
} from "./last-good-config.js";

export { mergeLayers } from "./settings-layers.js";
export { ConfigParseError } from "./last-good-config.js";

/**
 * Harness home: explicit Face `productDir` (tests isolate settings/workspaces),
 * else `XRK_HOME` / `~/.xrk`. Not the workspace overlay — that is always
 * `{workspaceRoot}/.xrk` via `resolveWorkspaceOverlayDir`.
 */
export function resolveHarnessHome(runtime: FaceRuntime): string {
  if (runtime.productDir?.trim()) return path.resolve(runtime.productDir);
  return resolveXrkHome();
}

export function settingsYamlPath(runtime: FaceRuntime): string {
  return path.join(resolveHarnessHome(runtime), "settings.yaml");
}

export function credentialsYamlPath(runtime: FaceRuntime): string {
  return path.join(resolveHarnessHome(runtime), ".credentials.yaml");
}

/** Last successfully parsed `settings.yaml` docs (keyed by abs path). */
const lastGoodSettingsYamlByFile = new Map<string, Record<string, unknown>>();
/** Last successfully parsed `.credentials.yaml` docs (keyed by abs path). */
const lastGoodCredentialsYamlByFile = new Map<
  string,
  Record<string, unknown>
>();
/**
 * Serialize settings.yaml / credentials.yaml writers per absolute path.
 * Hydrate can fire-and-forget a migrate persist while Settings.mutate writes
 * the same file — overlapping read/write would otherwise leave a truncated
 * document that classify as "root must be a mapping object".
 */
const yamlPersistChainByFile = new Map<string, Promise<unknown>>();

async function withYamlPersistLock<T>(
  file: string,
  run: () => Promise<T>,
): Promise<T> {
  const key = path.resolve(file);
  const prev = yamlPersistChainByFile.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => gate, () => gate);
  yamlPersistChainByFile.set(key, tail);
  await prev.catch(() => {});
  try {
    return await run();
  } finally {
    release();
    if (yamlPersistChainByFile.get(key) === tail) {
      yamlPersistChainByFile.delete(key);
    }
  }
}

/** Test helper — clear last-good caches between isolated productDir cases. */
export function resetLastGoodConfigCaches(): void {
  lastGoodSettingsYamlByFile.clear();
  lastGoodCredentialsYamlByFile.clear();
  yamlPersistChainByFile.clear();
}

function loadYamlDocument(
  file: string,
  lastGood: Record<string, unknown> | undefined,
): ConfigDocLoad {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  } catch (err) {
    if (isEnoent(err)) {
      // Absence is empty — not "keep last good" (that applies to corrupt reload).
      return { status: "missing", doc: {} };
    }
    return {
      status: "invalid",
      error: err instanceof Error ? err.message : String(err),
      doc: lastGood ? structuredClone(lastGood) : {},
    };
  }
  try {
    return classifyConfigDoc(yaml.load(raw), lastGood);
  } catch (err) {
    return {
      status: "invalid",
      error: err instanceof Error ? err.message : String(err),
      doc: lastGood ? structuredClone(lastGood) : {},
    };
  }
}

/**
 * Read YAML mapping. Missing → empty. Invalid → warn + last good for this file
 * (never silently pretend the file was empty for overwrite).
 */
function loadYamlFile(
  file: string,
  kind: "settings" | "credentials",
): Record<string, unknown> {
  const key = path.resolve(file);
  const cache =
    kind === "settings"
      ? lastGoodSettingsYamlByFile
      : lastGoodCredentialsYamlByFile;
  const lastGood = cache.get(key);
  const loaded = loadYamlDocument(file, lastGood);
  if (loaded.status === "ok") {
    cache.set(key, structuredClone(loaded.doc));
    return loaded.doc;
  }
  if (loaded.status === "invalid") {
    console.warn(keepLastGoodMessage(file, loaded.error));
  }
  return loaded.doc;
}

async function fileExists(target: string): Promise<boolean> {
  try {
    await access(target, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/** Default agent preset: settings document → CLI boot preset → harness. */
export function resolveDefaultAgentPreset(runtime: FaceRuntime): string {
  const slot = runtime.settingsNamespaces.ensure("agent-presets");
  const merged = mergeLayers(
    { default: runtime.defaultAgentPreset ?? "harness" },
    slot.user,
  );
  const id = merged.default;
  // IM / Qichuang are workspace-locked — never a coding-workspace Settings default.
  if (typeof id === "string" && isCodingAgentPresetSettingsId(id)) {
    return canonicalAgentPresetId(id);
  }
  const boot = runtime.defaultAgentPreset ?? "harness";
  if (isCodingAgentPresetSettingsId(boot)) {
    return canonicalAgentPresetId(boot);
  }
  return "harness";
}

/** Product Face namespaces that own settings.yaml sections (exclude mcp SoT). */
const PRODUCT_YAML_NS = new Set(
  FACE_PRODUCT_SETTINGS_NAMESPACES.map((spec) => spec.ns).filter(
    (ns) => ns !== "mcp",
  ),
);

/**
 * Retired `voice` section (`mode` / `baseUrl` / `speakTools`), split into
 * `asr` + `tts`.
 */
const LEGACY_VOICE_NS = "voice";

/**
 * Map one legacy `voice` section onto the two new namespaces.
 *
 * A section the new cards already saved wins: re-running this on a file that
 * still carries the old key (an interrupted boot, a hand edit) must not undo
 * the user's newer choice.
 * @returns whether anything was written, so the caller can persist the split.
 */
/**
 * Old product base forced `locale.preference: en`. Snap that forced default to
 * `system` so UI / seat titles follow the machine (explicit zh/en/ja stay).
 */
function migrateLocaleSystemDefault(runtime: FaceRuntime): boolean {
  const slot = runtime.settingsNamespaces.ensure("locale");
  if (slot.user.preference !== "en") return false;
  slot.user = { ...slot.user, preference: "system" };
  return true;
}

function migrateLegacyVoice(
  runtime: FaceRuntime,
  legacy: Record<string, unknown>,
): boolean {
  const mode = typeof legacy.mode === "string"
    ? legacy.mode.trim().toLowerCase()
    : "off";
  const baseUrl = typeof legacy.baseUrl === "string" ? legacy.baseUrl.trim() : "";
  const asr = runtime.settingsNamespaces.ensure("asr");
  const tts = runtime.settingsNamespaces.ensure("tts");
  let migrated = false;
  if (Object.keys(asr.user).length === 0) {
    asr.user = {
      enabled: mode === "openai" || mode === "local",
      engine: mode === "openai" ? "openai" : "local",
      ...(baseUrl === "" ? {} : { baseUrl }),
    };
    migrated = true;
  }
  if (Object.keys(tts.user).length === 0) {
    tts.user = {
      // `speakTools` was the old TTS switch; `mode` only ever governed STT.
      enabled: legacy.speakTools === true,
      // A user who had OpenAI selected for voice was speaking through it.
      engine: mode === "openai" ? "openai" : "local",
      ...(baseUrl === "" ? {} : { baseUrl }),
    };
    migrated = true;
  }
  return migrated;
}

export function hydrateFaceSettingsDocument(runtime: FaceRuntime): void {
  const doc = loadYamlFile(settingsYamlPath(runtime), "settings");
  for (const spec of FACE_PRODUCT_SETTINGS_NAMESPACES) {
    // MCP SoT is `host-settings.json` (hydrateFaceHostSettings / persistHostSettings).
    // Skipping yaml here avoids dual-source Face vs Host boot (Host never reads yaml).
    if (spec.ns === "mcp") continue;
    const section =
      doc[spec.ns] &&
      typeof doc[spec.ns] === "object" &&
      !Array.isArray(doc[spec.ns])
        ? (doc[spec.ns] as Record<string, unknown>)
        : {};
    const slot = runtime.settingsNamespaces.ensure(spec.ns);
    slot.base = { ...spec.base };
    slot.schema = schemaEnvelopeOf(spec);
    slot.applies = spec.applies;
    slot.user = structuredClone(section);
  }
  // Split-era migration: read the retired section once, then persist so the
  // split is durable and the old key stops being re-read on every boot.
  const legacyVoice = doc[LEGACY_VOICE_NS];
  if (
    legacyVoice
    && typeof legacyVoice === "object"
    && !Array.isArray(legacyVoice)
    && migrateLegacyVoice(runtime, legacyVoice as Record<string, unknown>)
  ) {
    void persistSettingsDocument(runtime, runtime.settingsNamespaces).catch(
      (err: unknown) => {
        console.warn(
          `[face] legacy voice → asr/tts persist failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      },
    );
  }
  // Community theme / Cordis Config namespaces (theme-endfield, …) persist as
  // sibling yaml keys. Hydrate any non-product object section so configForms
  // survives restart without embedding Cordis configEditor.
  for (const [key, raw] of Object.entries(doc)) {
    if (PRODUCT_YAML_NS.has(key) || key === "mcp" || key === LEGACY_VOICE_NS) continue;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const slot = runtime.settingsNamespaces.ensure(key);
    slot.user = structuredClone(raw as Record<string, unknown>);
    slot.applies = "live";
  }
  if (migrateLocaleSystemDefault(runtime)) {
    void persistSettingsDocument(runtime, runtime.settingsNamespaces).catch(
      (err: unknown) => {
        console.warn(
          `[face] locale en → system persist failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      },
    );
  }
  // Retired palette ids (ice/sand/…) must not brick the whole ui-presence
  // namespace — Plugins → 表情球 enabled writes share the same validate gate.
  if (
    coerceRetiredPresenceUserFields(
      runtime.settingsNamespaces.ensure("ui-presence").user,
    )
  ) {
    void persistSettingsDocument(runtime, runtime.settingsNamespaces).catch(
      (err: unknown) => {
        console.warn(
          `[face] ui-presence legacy color migrate persist failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      },
    );
  }
  if (
    migrateWorkspaceInjectLegacyVendors(
      runtime.settingsNamespaces.ensure("workspace-inject").user,
    )
  ) {
    void persistSettingsDocument(runtime, runtime.settingsNamespaces).catch(
      (err: unknown) => {
        console.warn(
          `[face] workspace-inject legacy vendor migrate persist failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      },
    );
  }
  applyUiFromSettings(runtime);
  loadCredentialsFile(runtime);
}

function applyUiFromSettings(runtime: FaceRuntime): void {
  const locale = runtime.settingsNamespaces.ensure("locale").user.preference;
  if (typeof locale === "string" && locale.trim()) {
    runtime.uiSettings.locale = locale.trim().toLowerCase().startsWith("zh")
      ? "zh"
      : "en";
  }
  const theme = runtime.settingsNamespaces.ensure("ui-theme").user.preference;
  if (theme === "system" || theme === "light" || theme === "dark") {
    runtime.uiSettings.theme = theme;
  }
}

export function loadCredentialsFile(runtime: FaceRuntime): void {
  const doc = loadYamlFile(credentialsYamlPath(runtime), "credentials");
  for (const [ref, value] of Object.entries(doc)) {
    if (typeof value !== "string" || !value.trim()) continue;
    const slotId = resolveCredentialSlotForRef(runtime, ref);
    if (!slotId) continue;
    runtime.credentials.setFromFile(slotId, value);
  }
}

function resolveCredentialSlotForRef(
  runtime: FaceRuntime,
  ref: string,
): string | undefined {
  if (ref === "XRK_API_KEY") return "host.apiKey";
  if (ref === "XRK_TAVILY_API_KEY") return "web.tavily";
  if (ref === "XRK_BRAVE_SEARCH_API_KEY") return "web.brave";
  if (ref === "XRK_DEEPSEEK_SEARCH_API_KEY") return "web.deepseek";
  if (ref === "XRK_COMPUTER_USE_BACKGROUND") return "computer.background";
  if (ref === "XRK_VOICE_OPENAI_KEY") return "voice.openai";
  if (ref === "XRK_IMAGE_GEN_OPENAI_KEY") return "image.openai";
  if (ref === "XRK_IMAGE_GEN_FAL_KEY") return "image.fal";
  if (ref === "XRK_IMAGE_GEN_XAI_KEY") return "image.xai";
  if (ref === "XRK_IMAGE_GEN_OPENROUTER_KEY") return "image.openrouter";
  if (ref === "XRK_IMAGE_GEN_DEEPINFRA_KEY") return "image.deepinfra";
  if (ref === "XRK_IMAGE_GEN_KREA_KEY") return "image.krea";
  if (ref === "XRK_IMAGE_GEN_META_KEY") return "image.meta-ai";
  if (ref === "XRK_VIDEO_GEN_OPENAI_KEY") return "video.openai";
  if (ref === "XRK_VIDEO_GEN_FAL_KEY") return "video.fal";
  if (ref === "XRK_VIDEO_GEN_XAI_KEY") return "video.xai";
  if (ref === "XRK_VIDEO_GEN_OPENROUTER_KEY") return "video.openrouter";
  if (ref === "XRK_VIDEO_GEN_DEEPINFRA_KEY") return "video.deepinfra";
  if (ref === "XRK_VIDEO_ANALYZE_OPENAI_KEY") return "video-analyze.openai";
  if (ref === "XRK_AUTO_REVIEW_CLASSIFIER_TOKEN") return "auto-review.classifier";
  if (ref === "XRK_MEMORY_EMBED_TOKEN") return "memory-embed.token";
  for (const brand of runtime.registry.listBrands()) {
    if (brand.apiKeyEnv === ref) return `llm.${brand.id}`;
  }
  for (const { providerId, apiKeyEnv } of listSettingsProviderCredentialRefs(
    runtime,
  )) {
    if (apiKeyEnv === ref) return `llm.${providerId}`;
  }
  return undefined;
}

function credentialRefForSlot(
  runtime: FaceRuntime,
  slotId: string,
): string | undefined {
  if (slotId === "host.apiKey") return "XRK_API_KEY";
  if (slotId === "web.tavily") return "XRK_TAVILY_API_KEY";
  if (slotId === "web.brave") return "XRK_BRAVE_SEARCH_API_KEY";
  if (slotId === "web.deepseek") return "XRK_DEEPSEEK_SEARCH_API_KEY";
  if (slotId === "computer.background") return "XRK_COMPUTER_USE_BACKGROUND";
  if (slotId === "voice.openai") return "XRK_VOICE_OPENAI_KEY";
  if (slotId === "image.openai") return "XRK_IMAGE_GEN_OPENAI_KEY";
  if (slotId === "image.fal") return "XRK_IMAGE_GEN_FAL_KEY";
  if (slotId === "image.xai") return "XRK_IMAGE_GEN_XAI_KEY";
  if (slotId === "image.openrouter") return "XRK_IMAGE_GEN_OPENROUTER_KEY";
  if (slotId === "image.deepinfra") return "XRK_IMAGE_GEN_DEEPINFRA_KEY";
  if (slotId === "image.krea") return "XRK_IMAGE_GEN_KREA_KEY";
  if (slotId === "image.meta-ai") return "XRK_IMAGE_GEN_META_KEY";
  if (slotId === "video.openai") return "XRK_VIDEO_GEN_OPENAI_KEY";
  if (slotId === "video.fal") return "XRK_VIDEO_GEN_FAL_KEY";
  if (slotId === "video.xai") return "XRK_VIDEO_GEN_XAI_KEY";
  if (slotId === "video.openrouter") return "XRK_VIDEO_GEN_OPENROUTER_KEY";
  if (slotId === "video.deepinfra") return "XRK_VIDEO_GEN_DEEPINFRA_KEY";
  if (slotId === "video-analyze.openai") return "XRK_VIDEO_ANALYZE_OPENAI_KEY";
  if (slotId === "auto-review.classifier") return "XRK_AUTO_REVIEW_CLASSIFIER_TOKEN";
  if (slotId === "memory-embed.token") return "XRK_MEMORY_EMBED_TOKEN";
  const brandId = slotId.startsWith("llm.") ? slotId.slice("llm.".length) : "";
  if (!brandId) return undefined;
  const brand = runtime.registry.listBrands().find((b) => b.id === brandId);
  if (brand?.apiKeyEnv) return brand.apiKeyEnv;
  return providerApiKeyEnv(runtime, brandId);
}

export async function persistCredentialsFile(runtime: FaceRuntime): Promise<void> {
  const file = credentialsYamlPath(runtime);
  return withYamlPersistLock(file, async () => {
    const key = path.resolve(file);
    await mkdir(path.dirname(file), { recursive: true });
    const loaded = loadYamlDocument(file, lastGoodCredentialsYamlByFile.get(key));
    if (loaded.status === "invalid") {
      throw new ConfigParseError(
        file,
        refuseOverwriteDetail(loaded.error),
      );
    }
    if (loaded.status === "ok") {
      lastGoodCredentialsYamlByFile.set(key, structuredClone(loaded.doc));
    }
    const previous =
      loaded.status === "missing"
        ? {}
        : structuredClone(loaded.doc);
    const next = { ...previous };
    for (const slot of runtime.credentials.listPersistedSlots()) {
      const ref = credentialRefForSlot(runtime, slot.slotId);
      if (!ref) continue;
      if (slot.value === null) delete next[ref];
      else next[ref] = slot.value;
    }
    await writeFile(file, yaml.dump(next, { lineWidth: 120 }), "utf8");
    lastGoodCredentialsYamlByFile.set(key, structuredClone(next));
  });
}

export async function persistSettingsDocument(
  runtime: FaceRuntime,
  namespaces: FaceSettingsNamespaces,
): Promise<void> {
  const file = settingsYamlPath(runtime);
  return withYamlPersistLock(file, async () => {
    const key = path.resolve(file);
    await mkdir(path.dirname(file), { recursive: true });
    const loaded = loadYamlDocument(file, lastGoodSettingsYamlByFile.get(key));
    if (loaded.status === "invalid") {
      // DSH: unparsable on-disk document fails the write loud — do not wipe.
      throw new ConfigParseError(
        file,
        refuseOverwriteDetail(loaded.error),
      );
    }
    if (loaded.status === "ok") {
      lastGoodSettingsYamlByFile.set(key, structuredClone(loaded.doc));
    }
    const previous =
      loaded.status === "missing"
        ? {}
        : structuredClone(loaded.doc);
    // Retired `voice` section — split into `asr` + `tts`, never written back.
    delete previous[LEGACY_VOICE_NS];
    for (const spec of FACE_PRODUCT_SETTINGS_NAMESPACES) {
      if (spec.ns === "mcp") continue;
      const slot = namespaces.ensure(spec.ns);
      if (Object.keys(slot.user).length === 0) {
        delete previous[spec.ns];
      } else {
        previous[spec.ns] = structuredClone(slot.user);
      }
    }
    // Persist community dynamic namespaces (theme Config / plugin prefs) that
    // Face `ensure`d via settings.mutate — same durable path as DSH settings.yaml.
    const skipCommunityYaml = new Set([
      ...PRODUCT_YAML_NS,
      "mcp",
      "ui",
      "host",
      "process-channels",
      LEGACY_VOICE_NS,
    ]);
    for (const ns of namespaces.ids()) {
      if (skipCommunityYaml.has(ns)) continue;
      const slot = namespaces.ensure(ns);
      if (Object.keys(slot.user).length === 0) {
        delete previous[ns];
      } else {
        previous[ns] = structuredClone(slot.user);
      }
    }
    await writeFile(file, yaml.dump(previous, { lineWidth: 120 }), "utf8");
    lastGoodSettingsYamlByFile.set(key, structuredClone(previous));
  });
}

export async function ensureSettingsDocument(runtime: FaceRuntime): Promise<string> {
  const file = settingsYamlPath(runtime);
  if (!(await fileExists(file))) {
    await persistSettingsDocument(runtime, runtime.settingsNamespaces);
  }
  return file;
}

export function validateSettingsNamespace(
  ns: string,
  merged: Record<string, unknown>,
): string | undefined {
  if (ns === "permission") {
    const preset = merged.defaultPreset;
    if (preset !== undefined && !isFacePermissionSettingsPreset(preset)) {
      return `unknown permission preset: ${String(preset)}`;
    }
  }
  if (ns === "agent-presets") {
    const id = merged.default;
    if (id !== undefined) {
      const raw = String(id);
      if (!FACE_AGENT_PRESET_IDS.has(raw)) {
        return `unknown agent preset: ${raw}`;
      }
      if (!isCodingAgentPresetSettingsId(raw)) {
        return `agent preset ${raw} is workspace-locked (IM / Qichuang) — Settings default is coding-only`;
      }
    }
  }
  if (ns === "ui-theme") {
    const pref = merged.preference;
    if (
      pref !== undefined &&
      pref !== "system" &&
      pref !== "light" &&
      pref !== "dark"
    ) {
      return `unknown theme preference: ${String(pref)}`;
    }
    const fontSize = merged.fontSize;
    const fontErr = validateFaceFontSize(fontSize);
    if (fontErr) return fontErr;
  }
  if (ns === "ui-presence") {
    const shape = merged.shape;
    if (
      shape !== undefined
      && !MEMBER_SHAPES.includes(shape as (typeof MEMBER_SHAPES)[number])
    ) {
      return `unknown presence shape: ${String(shape)}`;
    }
    const color = merged.color;
    if (
      color !== undefined
      && !MEMBER_COLORS.includes(color as (typeof MEMBER_COLORS)[number])
    ) {
      return `unknown presence color: ${String(color)}`;
    }
    if (
      merged.size !== undefined
      && parseMemberBallSize(merged.size) === undefined
    ) {
      return `invalid presence size: ${String(merged.size)}`;
    }
    const kit = merged.kit;
    if (
      kit !== undefined
      && !MEMBER_KITS.includes(kit as (typeof MEMBER_KITS)[number])
    ) {
      return `unknown presence kit: ${String(kit)}`;
    }
    for (const key of ["overlayHat", "overlayGlasses", "overlayHeld"] as const) {
      const raw = merged[key];
      if (raw === undefined || raw === "") continue;
      if (!parseOverlayImage(raw)) {
        return `invalid presence ${key}`;
      }
    }
    if (merged.stickers !== undefined && merged.stickers !== "") {
      const rows = parseStickers(merged.stickers);
      if (typeof merged.stickers === "string") {
        try {
          const parsed = JSON.parse(merged.stickers) as unknown;
          if (Array.isArray(parsed) && parsed.length > rows.length) {
            return "invalid presence stickers";
          }
        } catch {
          return "invalid presence stickers";
        }
      }
    }
    if (
      merged.kitHat !== undefined
      && parseSlotPick(merged.kitHat, HAT_BUILTINS) === undefined
    ) {
      return `unknown presence kitHat: ${String(merged.kitHat)}`;
    }
    if (
      merged.kitGlasses !== undefined
      && parseSlotPick(merged.kitGlasses, GLASSES_BUILTINS) === undefined
    ) {
      return `unknown presence kitGlasses: ${String(merged.kitGlasses)}`;
    }
    if (
      merged.kitHeld !== undefined
      && parseSlotPick(merged.kitHeld, HELD_BUILTINS) === undefined
    ) {
      return `unknown presence kitHeld: ${String(merged.kitHeld)}`;
    }
  }
  if (ns === "auto-review") {
    const url = String(merged.classifierUrl ?? "").trim();
    if (url && !/^https?:\/\//i.test(url)) {
      return "auto-review.classifierUrl must be an http(s) URL, or empty for heuristic";
    }
  }
  if (ns === "memory-embed") {
    const url = String(merged.url ?? "").trim();
    if (url && !/^https?:\/\//i.test(url)) {
      return "memory-embed.url must be an http(s) URL, or empty for embedded host";
    }
  }
  return undefined;
}

/**
 * Sync peek of one namespace's user layer from `{harnessHome}/settings.yaml`.
 * Used by Host before Face exists (SSH world must bind workspaceRoot at spawn).
 */
export function peekSettingsYamlSection(
  harnessHome: string,
  ns: string,
): Record<string, unknown> | undefined {
  const file = path.join(path.resolve(harnessHome), "settings.yaml");
  const doc = loadYamlFile(file, "settings");
  const section = doc[ns];
  if (
    section === null ||
    section === undefined ||
    typeof section !== "object" ||
    Array.isArray(section)
  ) {
    return undefined;
  }
  return section as Record<string, unknown>;
}
