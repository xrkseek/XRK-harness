/**
 * Model catalog + shared default selection (DSH `agent-default-model` parity).
 */
import { asBrandModelEntry, type BrandEntry } from "@xrkseek/llm-registry";
import { readSessionEvents } from "@xrkseek/core-session";
import type { FaceRuntime } from "./context.js";
import { DEFAULT_DEEPSEEK_MODELS } from "./settings-schemas.js";
import { mergeLayers, persistSettingsDocument } from "./settings-document.js";
import { lastRequestHeaderSelection } from "./adapt/model-route.js";
import {
  catalogGroupIdFromProviderOrderEntry,
  listDeclaredPiAiProviders,
  orderProvidersByPreference,
  piAiProviderProfile,
  providerHasUsableCredential,
  providerRouteServed,
  readProviderOrder,
  resolveProviderBinding,
} from "./llm-provider-context.js";

/** Selectable reasoning levels for one catalog model (composer ModelSelect). */
export interface FaceModelReasoning {
  readonly efforts: readonly {
    readonly id: string;
    readonly name: string;
    readonly description?: string;
  }[];
  readonly defaultEffort?: string;
}

export interface FaceModelEntry {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly contextWindow?: number;
  /** Soft-budget proactive compact ceiling (orthogonal to contextWindow). */
  readonly softBudgetMaxTokens?: number;
  readonly softBudgetKeepTokens?: number;
  readonly softBudgetBufferTokens?: number;
  /**
   * Max live sessions on this provider/model (parent + subagent).
   * Omit → agent-loop.maxConcurrentModelSessions (default 5).
   */
  readonly maxConcurrentSessions?: number;
  /** Declared intake modalities (Settings-editable; adapter may still gate). */
  readonly inputModalities?: readonly ("text" | "image")[];
  /** DeepSeek-style thinking intensity when the route exposes it. */
  readonly reasoning?: FaceModelReasoning;
}

/** Wire efforts for official DeepSeek chat (`thinking` / `reasoning_effort`). */
const DEEPSEEK_REASONING_EFFORTS: FaceModelReasoning["efforts"] = [
  { id: "off", name: "Off" },
  { id: "low", name: "Low" },
  { id: "high", name: "High" },
  { id: "max", name: "Max" },
];

const DEEPSEEK_REASONING_IDS = new Set(
  DEEPSEEK_REASONING_EFFORTS.map((effort) => effort.id),
);

export interface FaceModelProviderGroup {
  readonly id: string;
  readonly name: string;
  readonly models: readonly FaceModelEntry[];
}

export interface FaceModelSelection {
  readonly provider: string;
  readonly model: string;
  readonly reasoningEffort?: string;
}

function mergedNamespace(
  runtime: FaceRuntime,
  ns: string,
): Record<string, unknown> {
  const slot = runtime.settingsNamespaces.ensure(ns);
  return mergeLayers(
    slot.base,
    slot.user,
  );
}

function positiveIntField(
  row: object,
  key: string,
): number | undefined {
  const raw = (row as Record<string, unknown>)[key];
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return raw;
  return undefined;
}

/** Buffer may be 0 (no headroom). */
function nonNegIntField(
  row: object,
  key: string,
): number | undefined {
  const raw = (row as Record<string, unknown>)[key];
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0) return raw;
  return undefined;
}

/** Settings / sync row → Face reasoning (community + hand-edited pi-ai). */
function reasoningFromRow(row: object): FaceModelReasoning | undefined {
  const o = row as Record<string, unknown>;
  const nested = o.reasoning;
  const source =
    nested && typeof nested === "object" && !Array.isArray(nested)
      ? (nested as Record<string, unknown>)
      : o;

  // DSH pi-ai YAML: reasoningEfforts: { off: null, high: "high" }
  if (source.reasoningEfforts === false) return undefined;
  if (
    source.reasoningEfforts &&
    typeof source.reasoningEfforts === "object" &&
    !Array.isArray(source.reasoningEfforts)
  ) {
    const efforts: FaceModelReasoning["efforts"][number][] = [];
    for (const [rawId, wire] of Object.entries(
      source.reasoningEfforts as Record<string, unknown>,
    )) {
      const id = rawId.trim();
      if (!id || wire === false) continue;
      efforts.push({
        id,
        name: id.charAt(0).toUpperCase() + id.slice(1),
      });
    }
    if (efforts.length === 0) return undefined;
    return withRowDefaultEffort(efforts, source);
  }

  const list = Array.isArray(source.efforts)
    ? source.efforts
    : Array.isArray(source.reasoningEfforts)
      ? source.reasoningEfforts
      : undefined;
  if (!list || list.length === 0) return undefined;
  const efforts: FaceModelReasoning["efforts"][number][] = [];
  for (const item of list) {
    if (typeof item === "string" && item.trim()) {
      const id = item.trim();
      efforts.push({
        id,
        name: id.charAt(0).toUpperCase() + id.slice(1),
      });
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const effort = item as Record<string, unknown>;
    const id = typeof effort.id === "string" ? effort.id.trim() : "";
    if (!id) continue;
    const name =
      typeof effort.name === "string" && effort.name.trim()
        ? effort.name.trim()
        : id;
    const description =
      typeof effort.description === "string" && effort.description.trim()
        ? effort.description.trim()
        : undefined;
    efforts.push({
      id,
      name,
      ...(description !== undefined ? { description } : {}),
    });
  }
  if (efforts.length === 0) return undefined;
  return withRowDefaultEffort(efforts, source);
}

function withRowDefaultEffort(
  efforts: FaceModelReasoning["efforts"][number][],
  source: Record<string, unknown>,
): FaceModelReasoning {
  // OFM openai-gateway uses `default`; Face / DSH also use defaultEffort.
  const defaultRaw =
    source.defaultEffort ?? source.defaultReasoningEffort ?? source.default;
  const defaultEffort =
    typeof defaultRaw === "string" &&
    defaultRaw.trim() &&
    efforts.some((effort) => effort.id === defaultRaw.trim())
      ? defaultRaw.trim()
      : undefined;
  return {
    efforts,
    ...(defaultEffort !== undefined ? { defaultEffort } : {}),
  };
}

function asModelRows(raw: unknown): FaceModelEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: FaceModelEntry[] = [];
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const id = String((row as { id?: unknown }).id ?? "").trim();
    if (!id) continue;
    const nameRaw = (row as { name?: unknown }).name;
    const name =
      typeof nameRaw === "string" && nameRaw.trim() ? nameRaw.trim() : id;
    const descRaw = (row as { description?: unknown }).description;
    const contextWindow = positiveIntField(row, "contextWindow");
    const softBudgetMaxTokens = positiveIntField(row, "softBudgetMaxTokens");
    const softBudgetKeepTokens = positiveIntField(row, "softBudgetKeepTokens");
    const softBudgetBufferTokens = nonNegIntField(
      row,
      "softBudgetBufferTokens",
    );
    const maxConcurrentSessions = positiveIntField(row, "maxConcurrentSessions");
    const modsRaw = (row as { inputModalities?: unknown }).inputModalities;
    const inputModalities = Array.isArray(modsRaw)
      ? modsRaw
          .map((m) => String(m).trim())
          .filter((m): m is "text" | "image" => m === "text" || m === "image")
      : undefined;
    const reasoning = reasoningFromRow(row);
    out.push({
      id,
      name,
      ...(typeof descRaw === "string" && descRaw.trim()
        ? { description: descRaw.trim() }
        : {}),
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      ...(softBudgetMaxTokens !== undefined ? { softBudgetMaxTokens } : {}),
      ...(softBudgetKeepTokens !== undefined ? { softBudgetKeepTokens } : {}),
      ...(softBudgetBufferTokens !== undefined
        ? { softBudgetBufferTokens }
        : {}),
      ...(maxConcurrentSessions !== undefined
        ? { maxConcurrentSessions }
        : {}),
      ...(inputModalities && inputModalities.length > 0
        ? { inputModalities: [...new Set(inputModalities)] }
        : {}),
      ...(reasoning !== undefined ? { reasoning } : {}),
    });
  }
  return out;
}

/** Settings `llm-deepseek.reasoningEffort` when valid; else High. */
function deepseekReasoning(runtime: FaceRuntime): FaceModelReasoning {
  const merged = mergedNamespace(runtime, "llm-deepseek");
  const raw = merged.reasoningEffort;
  const defaultEffort =
    typeof raw === "string" && DEEPSEEK_REASONING_IDS.has(raw) ? raw : "high";
  return {
    efforts: DEEPSEEK_REASONING_EFFORTS.map((effort) => ({ ...effort })),
    defaultEffort,
  };
}

function withDeepseekReasoning(
  models: readonly FaceModelEntry[],
  reasoning: FaceModelReasoning,
): FaceModelEntry[] {
  return models.map((model) =>
    model.reasoning === undefined ? { ...model, reasoning } : model,
  );
}

function deepseekModels(runtime: FaceRuntime): FaceModelEntry[] {
  const merged = mergedNamespace(runtime, "llm-deepseek");
  const reasoning = deepseekReasoning(runtime);
  const fromSettings = asModelRows(merged.models);
  if (fromSettings.length > 0) return withDeepseekReasoning(fromSettings, reasoning);
  return withDeepseekReasoning(
    DEFAULT_DEEPSEEK_MODELS.map((m) => ({
      id: m.id,
      name: m.name,
      ...(m.description ? { description: m.description } : {}),
      ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
      ...(m.softBudgetMaxTokens
        ? { softBudgetMaxTokens: m.softBudgetMaxTokens }
        : {}),
      ...(m.inputModalities ? { inputModalities: m.inputModalities } : {}),
    })),
    reasoning,
  );
}

function piAiProviderModels(
  runtime: FaceRuntime,
  brandId: string,
): FaceModelEntry[] {
  const profile = piAiProviderProfile(runtime, brandId);
  if (!profile) return [];
  return asModelRows(profile.models);
}

function brandModelsAsFace(brand: BrandEntry): FaceModelEntry[] {
  const fromBrand = (brand.models ?? [])
    .map((spec) => asBrandModelEntry(spec))
    .filter((entry) => entry.id.length > 0);
  if (fromBrand.length > 0) {
    return fromBrand.map((entry) => ({
      id: entry.id,
      name: entry.name ?? entry.id,
      ...(entry.description ? { description: entry.description } : {}),
      ...(entry.contextWindow !== undefined
        ? { contextWindow: entry.contextWindow }
        : {}),
      ...(entry.inputModalities
        ? { inputModalities: entry.inputModalities }
        : {}),
      ...(entry.reasoning !== undefined ? { reasoning: entry.reasoning } : {}),
    }));
  }
  if (brand.defaultModel) {
    return [{ id: brand.defaultModel, name: brand.defaultModel }];
  }
  return [];
}

function modelsForBrand(
  runtime: FaceRuntime,
  brand: BrandEntry,
): FaceModelEntry[] {
  if (brand.id === "deepseek") return deepseekModels(runtime);
  // Self-routed plugin brands own their roster (listing-first). A thin
  // settings profile must not hide plugin rows (e.g. free-lane catalogs).
  const selfRouted = brand.autoCatalog === true && Boolean(brand.defaultModel);
  if (selfRouted) return brandModelsAsFace(brand);
  const configured = piAiProviderModels(runtime, brand.id);
  if (configured.length > 0) return configured;
  // A brand that is its own complete route lists catalog models (or
  // defaultModel) without a user profile; everything else still needs
  // `llm-pi-ai.providers.<id>`.
  if (piAiProviderProfile(runtime, brand.id)) {
    return brandModelsAsFace(brand);
  }
  return [];
}

/** Alias of {@link providerRouteServed} (DSH name kept for handlers). */
export function routeServed(runtime: FaceRuntime, provider: string): boolean {
  return providerRouteServed(runtime, provider);
}

/**
 * Whether the composer can send on this pin: provider credentials + (when the
 * catalog lists models) the pinned model id still exists. A deleted catalog
 * row must flip `session.models.routable` false so the UI blocks send until
 * the user picks a live route — provider-only checks left dead pins "green".
 */
export function selectionRoutable(
  runtime: FaceRuntime,
  selection: FaceModelSelection | null | undefined,
): boolean {
  if (!selection) return false;
  const provider = selection.provider.trim();
  const model = selection.model.trim();
  if (!provider || !model) return false;
  if (!routeServed(runtime, provider)) return false;
  const known = lookupProviderModelIds(runtime, provider);
  if (known.length === 0) return true;
  return known.includes(model);
}

/** Provider-grouped catalog for composer + `llm.models` (no `"default"` placeholders). */
export function buildFaceModelCatalog(
  runtime: FaceRuntime,
): { groups: FaceModelProviderGroup[]; failures: [] } {
  const groups: FaceModelProviderGroup[] = [];
  for (const brand of runtime.registry.listBrands()) {
    if (brand.id === "deepseek") {
      // 没配凭证就不进目录：默认列表只留随产品内置的车道。配好 key 后
      // 下一次读目录就会带出来（applies: "live"）。
      if (!providerHasUsableCredential(runtime, brand.id)) continue;
      const models = deepseekModels(runtime);
      if (models.length === 0) continue;
      groups.push({ id: brand.id, name: brand.displayName, models });
      continue;
    }
    if (!brand.baseUrl && brand.id !== "ollama") continue;
    // A self-routed brand (plugin declares `autoCatalog` + `defaultModel`) is
    // already a complete route; every other brand needs a user profile first.
    const selfRouted = brand.autoCatalog === true && Boolean(brand.defaultModel);
    if (!selfRouted && !piAiProviderProfile(runtime, brand.id)) continue;
    const models = modelsForBrand(runtime, brand);
    if (models.length === 0) continue;
    groups.push({
      id: brand.id,
      name: brand.displayName,
      models,
    });
  }
  // A provider can be both a registry brand and a declared pi-ai provider. The
  // second loop used to push unconditionally, so the composer showed two
  // headers with the same id. First source wins: the registry branch above
  // already carries the richer model rows.
  const groupedIds = new Set(groups.map((group) => group.id));
  for (const declared of listDeclaredPiAiProviders(runtime)) {
    if (groupedIds.has(declared.id)) continue;
    if (!declared.baseUrl || declared.models.length === 0) continue;
    // Re-read profile models so reasoning / soft-budget fields survive
    // (DeclaredPiAiProvider.models is a thinner inventory shape).
    const models = asModelRows(piAiProviderProfile(runtime, declared.id)?.models);
    if (models.length === 0) continue;
    groupedIds.add(declared.id);
    groups.push({
      id: declared.id,
      name: declared.displayName,
      models,
    });
  }
  // Same Settings → Models long-press order (`llm-pi-ai.providerOrder`).
  const preferred = readProviderOrder(runtime)?.map(
    catalogGroupIdFromProviderOrderEntry,
  );
  const ordered = orderProvidersByPreference(
    groups.map((group) => ({ provider: group.id, group })),
    preferred,
  ).map((row) => row.group);
  // Order is the user's, full stop.
  //
  // Self-routed brands (zero-config lanes like sunflower-free) used to be
  // force-pinned above this list. That shipped well while a free lane was the
  // only thing a fresh install could reach, but once those lanes live in
  // Settings → Models as ordinary rows, pinning them fights the user: their
  // own configured provider gets pushed below a brand they never chose, every
  // time, with no control in the UI to undo it. Being zero-config is a
  // reason to *list* a brand, not a reason to outrank the user's picks.
  return { groups: ordered, failures: [] };
}

/** Look up catalog contextWindow for a selection (Face contextPressure denominator). */
export function lookupModelContextWindow(
  runtime: FaceRuntime,
  selection: FaceModelSelection,
): number | undefined {
  return findCatalogModel(runtime, selection)?.contextWindow;
}

/** Soft-budget fields from the catalog row for the active selection. */
export function lookupModelSoftBudget(
  runtime: FaceRuntime,
  selection: FaceModelSelection,
): {
  readonly softBudgetMaxTokens?: number;
  readonly softBudgetKeepTokens?: number;
  readonly softBudgetBufferTokens?: number;
} {
  const m = findCatalogModel(runtime, selection);
  if (!m) return {};
  return {
    ...(m.softBudgetMaxTokens !== undefined
      ? { softBudgetMaxTokens: m.softBudgetMaxTokens }
      : {}),
    ...(m.softBudgetKeepTokens !== undefined
      ? { softBudgetKeepTokens: m.softBudgetKeepTokens }
      : {}),
    ...(m.softBudgetBufferTokens !== undefined
      ? { softBudgetBufferTokens: m.softBudgetBufferTokens }
      : {}),
  };
}

/** Catalog-declared intake modalities for a selection (adapter create extras). */
export function lookupModelInputModalities(
  runtime: FaceRuntime,
  selection: FaceModelSelection,
): readonly ("text" | "image")[] | undefined {
  return findCatalogModel(runtime, selection)?.inputModalities;
}

/**
 * Whether the catalog row advertises thinking levels for this selection.
 *
 * Only such a route may put a chosen level on the wire: a gateway that never
 * declared levels has no promise to honor, and sending `reasoning_effort` to an
 * unknown endpoint is how a working model starts answering 400.
 */
export function modelAdvertisesReasoning(
  runtime: FaceRuntime,
  selection: FaceModelSelection,
): boolean {
  const reasoning = findCatalogModel(runtime, selection)?.reasoning;
  return reasoning !== undefined && reasoning.efforts.length > 0;
}

/**
 * Declared effort ids for a selection, or undefined when the row advertises
 * none (a gateway with no promise cannot reject a level).
 */
export function lookupModelReasoningEfforts(
  runtime: FaceRuntime,
  selection: FaceModelSelection,
): readonly string[] | undefined {
  const reasoning = findCatalogModel(runtime, selection)?.reasoning;
  if (reasoning === undefined || reasoning.efforts.length === 0) return undefined;
  return reasoning.efforts.map((effort) => effort.id);
}

/**
 * Drop a reasoning effort the catalog row does not advertise.
 *
 * Used on inherit / soft pin paths: a parent on `effort=max` must not fail a
 * child spawn onto a free / no-effort model (`effort-unsupported`). Explicit
 * Settings / tool `reasoning_effort` still goes through {@link selectSessionModel}
 * and stays a hard refuse.
 */
export function stripUnsupportedEffort(
  runtime: FaceRuntime,
  selection: FaceModelSelection,
): FaceModelSelection {
  const effort = selection.reasoningEffort?.trim() ?? "";
  if (!effort) {
    return { provider: selection.provider, model: selection.model };
  }
  const legal = lookupModelReasoningEfforts(runtime, selection);
  if (legal === undefined || legal.includes(effort)) {
    return {
      provider: selection.provider,
      model: selection.model,
      reasoningEffort: effort,
    };
  }
  return { provider: selection.provider, model: selection.model };
}

/**
 * Catalog rows for one provider id.
 *
 * Single source for "what models does this provider expose": brand rosters
 * (deepseek settings/defaults, self-routed plugin brands, pi-ai profiles) and
 * declared pi-ai providers that never registered a brand. `findCatalogModel`
 * and {@link lookupProviderModelIds} both go through it — no second traversal.
 */
function providerModelRows(
  runtime: FaceRuntime,
  provider: string,
): readonly FaceModelEntry[] {
  const brand = runtime.registry.listBrands().find((b) => b.id === provider);
  if (brand) return modelsForBrand(runtime, brand);
  if (provider === "deepseek") return deepseekModels(runtime);
  return piAiProviderModels(runtime, provider);
}

function findCatalogModel(
  runtime: FaceRuntime,
  selection: FaceModelSelection,
): FaceModelEntry | undefined {
  return providerModelRows(runtime, selection.provider).find(
    (m) => m.id === selection.model,
  );
}

/**
 * Catalog row for a selection, or undefined when the catalog has none.
 *
 * Public door for callers that must distinguish "this model is a typo" from
 * "this provider has no catalog inventory at all" — the latter is a pure
 * custom gateway and must not be refused.
 */
export function lookupCatalogModel(
  runtime: FaceRuntime,
  selection: FaceModelSelection,
): FaceModelEntry | undefined {
  return findCatalogModel(runtime, selection);
}

/** Model ids the catalog knows for a provider (empty = no inventory). */
export function lookupProviderModelIds(
  runtime: FaceRuntime,
  provider: string,
): readonly string[] {
  const id = provider.trim();
  if (!id) return [];
  return providerModelRows(runtime, id).map((row) => row.id);
}

/** Shared default from `agent-default-model` settings namespace. */
export function resolveAgentDefaultModel(
  runtime: FaceRuntime,
): FaceModelSelection | undefined {
  const merged = mergedNamespace(runtime, "agent-default-model");
  const provider = String(merged.provider ?? "").trim();
  const model = String(merged.model ?? "").trim();
  if (!provider || !model) return undefined;
  const effortRaw = merged.reasoningEffort;
  return {
    provider,
    model,
    ...(typeof effortRaw === "string" && effortRaw.trim()
      ? { reasoningEffort: effortRaw.trim() }
      : {}),
  };
}

/**
 * Resolve current selection: session override → last `request/header` in the
 * log → saved Settings default → first routable catalog row.
 * Catalog / default must not replace a route the session already ran.
 */
export function resolveSessionModelSelection(
  runtime: FaceRuntime,
  sessionId: string,
): FaceModelSelection {
  const override = runtime.sessionModels.get(sessionId);
  if (override) return override;

  const cached = sessionId
    ? runtime.sessionRouteFromLog.get(sessionId)
    : undefined;
  if (cached) return cached;

  if (sessionId && runtime.store.has(sessionId)) {
    const fromLog = lastRequestHeaderSelection(
      readSessionEvents(runtime.store, sessionId),
    );
    if (fromLog) {
      runtime.sessionRouteFromLog.set(sessionId, fromLog);
      return fromLog;
    }
  }

  const saved = resolveAgentDefaultModel(runtime);
  if (saved) {
    try {
      resolveProviderBinding(runtime, {
        provider: saved.provider,
        model: saved.model,
      });
      return saved;
    } catch {
      /* fall through */
    }
  }

  // Catalog is already filtered to routable routes. Prefer the first group’s
  // first model (self-routed free lanes pin first) — never hard-pick DeepSeek.
  const catalogGroups = buildFaceModelCatalog(runtime).groups;
  const headGroup = catalogGroups[0];
  const headModel = headGroup?.models[0];
  if (headGroup && headModel) {
    return { provider: headGroup.id, model: headModel.id };
  }

  const credentialed = runtime.registry
    .listBrands()
    .filter(
      (b) =>
        (b.baseUrl || b.id === "ollama") &&
        providerHasUsableCredential(runtime, b.id) &&
        routeServed(runtime, b.id),
    );
  for (const brand of credentialed) {
    const { groups } = buildFaceModelCatalog(runtime);
    const group = groups.find((g) => g.id === brand.id);
    const first = group?.models[0];
    if (first) return { provider: brand.id, model: first.id };
    if (brand.defaultModel) {
      return { provider: brand.id, model: brand.defaultModel };
    }
  }

  // No routable catalog and no saved default — leave unset (composer shows
  // empty; do not hard-pick DeepSeek).
  return { provider: "", model: "" };
}

/**
 * Copy the source session's effective route onto `toId` (in-memory only).
 * New Session uses this so a conversation that never called `selectModel`
 * still lands the composer on the same provider/model Status already shows.
 */
export function pinInheritedSessionModel(
  runtime: FaceRuntime,
  fromId: string,
  toId: string,
): boolean {
  if (!fromId || fromId === toId) return false;
  if (!runtime.store.has(fromId) || !runtime.store.has(toId)) return false;
  runtime.sessionModels.set(
    toId,
    stripUnsupportedEffort(
      runtime,
      resolveSessionModelSelection(runtime, fromId),
    ),
  );
  return true;
}

export async function saveAgentDefaultModel(
  runtime: FaceRuntime,
  selection: FaceModelSelection,
): Promise<void> {
  const slot = runtime.settingsNamespaces.ensure("agent-default-model");
  slot.user = {
    provider: selection.provider,
    model: selection.model,
    ...(selection.reasoningEffort
      ? { reasoningEffort: selection.reasoningEffort }
      : {}),
  };
  slot.revision += 1;
  await persistSettingsDocument(runtime, runtime.settingsNamespaces);
}
