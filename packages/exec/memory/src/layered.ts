/**
 * Layered curated memory: one tool surface, independent zones (global /
 * workspace / session / agent). Frozen system prompt concatenates each zone.
 */
import type { ToolDefinition, ToolResultContent } from "@xrkseek/core-tools";
import {
  createCuratedMemoryStore,
  type CuratedMemoryOperation,
  type CuratedMemoryLimits,
  type CuratedMemoryStore,
  type CuratedMemoryTarget,
  type CuratedMemoryWriteResult,
  type MemoryEntryAge,
  type MaybeAsync,
} from "./store.js";
import {
  canOpenCuratedMemoryScope,
  curatedMemoryDirFor,
  CURATED_MEMORY_SCOPE_KINDS,
  type CuratedMemoryScopeIds,
  type CuratedMemoryScopeKind,
} from "./scopes.js";
import { createCuratedMemoryTools, CURATED_MEMORY_PROMPT_TEXT } from "./tools.js";

export interface MemoryScopeLayer {
  readonly scope: CuratedMemoryScopeKind;
  readonly store: CuratedMemoryStore;
}

export interface CreateLayeredCuratedMemoryStoreOptions
  extends CuratedMemoryScopeIds {
  /**
   * Default write/list target when the tool omits `scope`.
   * Prefer session when present, else workspace, else global.
   */
  readonly defaultScope?: CuratedMemoryScopeKind;
  /**
   * Display word for the agent zone (Settings → seat titles, e.g. 干员 · 水手 ·
   * 成员). Prompt headers and the zoned policy text use it verbatim; the store
   * itself never hardcodes one scheme's word.
   */
  readonly agentLabel?: string;
  /**
   * Per-file char caps. Plugins → Curated memory owns the values;
   * omitted fields keep the shipped defaults (2200 / 1375).
   */
  readonly limits?: CuratedMemoryLimits;
  /**
   * Zones that must not open for this seat. Channel sandboxes exclude
   * `global` (and usually `agent`) so company home MEMORY never rides along.
   */
  readonly excludeScopes?: readonly CuratedMemoryScopeKind[];
}

/** Zone headers; the agent word comes from Settings seat titles. */
function scopeHeaders(
  agentLabel: string,
): Record<CuratedMemoryScopeKind, string> {
  return {
    global: "GLOBAL curated memory (home-wide)",
    workspace: "WORKSPACE curated memory",
    session: "SESSION curated memory (this conversation)",
    agent: `AGENT curated memory (this ${agentLabel} / roster member)`,
  };
}

function normalizedAgentLabel(raw: string | undefined): string {
  const text = raw?.trim();
  return text || "member";
}

function pickDefaultScope(
  layers: readonly MemoryScopeLayer[],
  preferred?: CuratedMemoryScopeKind,
): CuratedMemoryScopeKind {
  if (preferred && layers.some((l) => l.scope === preferred)) return preferred;
  for (const kind of ["session", "workspace", "agent", "global"] as const) {
    if (layers.some((l) => l.scope === kind)) return kind;
  }
  return "global";
}

/** Open every zone that has ids; includes global unless excluded. */
export function openCuratedMemoryLayers(
  ids: CuratedMemoryScopeIds & {
    readonly excludeScopes?: readonly CuratedMemoryScopeKind[];
  },
  limits?: CuratedMemoryLimits,
): MemoryScopeLayer[] {
  const exclude = new Set(ids.excludeScopes ?? []);
  const layers: MemoryScopeLayer[] = [];
  for (const scope of CURATED_MEMORY_SCOPE_KINDS) {
    if (exclude.has(scope)) continue;
    if (!canOpenCuratedMemoryScope(scope, ids)) continue;
    layers.push({
      scope,
      store: createCuratedMemoryStore({
        dir: curatedMemoryDirFor(scope, ids),
        ...(ids.env ? { env: ids.env } : {}),
        ...(limits ? { limits } : {}),
      }),
    });
  }
  return layers;
}

/**
 * A {@link CuratedMemoryStore} facade over several zones.
 * Mutations hit `defaultScope`; {@link frozenSystemBlock} merges all zones.
 */
export function createLayeredCuratedMemoryStore(
  options: CreateLayeredCuratedMemoryStoreOptions,
  ): CuratedMemoryStore & {
    readonly layers: readonly MemoryScopeLayer[];
    readonly defaultScope: CuratedMemoryScopeKind;
    /** True when more than one zone exists; the one "layered" predicate. */
    readonly isLayered: boolean;
    storeFor(scope: CuratedMemoryScopeKind): CuratedMemoryStore | undefined;
  } {
  const layers = openCuratedMemoryLayers(
    {
      ...options,
      ...(options.excludeScopes ? { excludeScopes: options.excludeScopes } : {}),
    },
    options.limits,
  );
  const defaultScope = pickDefaultScope(layers, options.defaultScope);
  const byScope = new Map(layers.map((l) => [l.scope, l.store] as const));
  const primary = byScope.get(defaultScope) ?? layers[0]!.store;
  const headers = scopeHeaders(normalizedAgentLabel(options.agentLabel));

  const storeFor = (scope: CuratedMemoryScopeKind) => byScope.get(scope);

  const facade: CuratedMemoryStore & {
    readonly layers: readonly MemoryScopeLayer[];
    readonly defaultScope: CuratedMemoryScopeKind;
    readonly isLayered: boolean;
    storeFor(scope: CuratedMemoryScopeKind): CuratedMemoryStore | undefined;
  } = {
      dir: primary.dir,
      layers,
      defaultScope,
      isLayered: layers.length > 1,
      storeFor,
    frozenPrompt(target) {
      return primary.frozenPrompt(target);
    },
    frozenSystemBlock() {
      const parts: string[] = [];
      for (const layer of layers) {
        const body = layer.store.frozenSystemBlock().trim();
        if (!body) continue;
        parts.push(`### ${headers[layer.scope]}\n${body}`);
      }
      return parts.join("\n\n");
    },
    liveSystemBlock() {
      const parts: string[] = [];
      for (const layer of layers) {
        const body = (
          layer.store.liveSystemBlock?.() ?? layer.store.frozenSystemBlock()
        ).trim();
        if (!body) continue;
        parts.push(`### ${headers[layer.scope]}\n${body}`);
      }
      return parts.join("\n\n");
    },
    listEntries(target) {
      return primary.listEntries(target);
    },
    add(target, content) {
      return primary.add(target, content);
    },
    replace(target, oldText, content) {
      return primary.replace(target, oldText, content);
    },
    remove(target, oldText) {
      return primary.remove(target, oldText);
    },
    applyBatch(target, operations) {
      return primary.applyBatch(target, operations);
    },
    staleEntries(target, limit) {
      return primary.staleEntries?.(target, limit) ?? [];
    },
  };
  return facade;
}

function asScope(
  raw: unknown,
  fallback: CuratedMemoryScopeKind,
): CuratedMemoryScopeKind | undefined {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const s = String(raw).trim();
  if ((CURATED_MEMORY_SCOPE_KINDS as readonly string[]).includes(s)) {
    return s as CuratedMemoryScopeKind;
  }
  return undefined;
}

/**
 * `memory` tool with a `scope` field (global|workspace|session|agent).
 * Falls back to {@link createCuratedMemoryTools} when only one layer exists.
 */
export function createScopedCuratedMemoryTools(
  layered: ReturnType<typeof createLayeredCuratedMemoryStore>,
  options: { readonly agentLabel?: string | undefined } = {},
): ToolDefinition[] {
  if (layered.layers.length <= 1) {
    return createCuratedMemoryTools(layered);
  }
  const base = createCuratedMemoryTools(layered)[0]!;
  const available = layered.layers.map((l) => l.scope);
  const agentLabel = normalizedAgentLabel(options.agentLabel);

  const tool: ToolDefinition = {
    ...base,
    description:
      `${base.description} ` +
      `Optional scope (${available.join("|")}) picks an independent zone — ` +
      `default ${layered.defaultScope}. Zones do not share entries.`,
    parameters: {
      type: "object",
      properties: {
        ...(base.parameters as { properties: Record<string, unknown> }).properties,
        scope: {
          type: "string",
          enum: [...available],
          description:
            `Memory zone among: ${available
              .map((s) =>
                s === "agent" ? `agent (${agentLabel})` : s,
              )
              .join(" · ")}. ` +
            `Default ${layered.defaultScope}.`,
        },
      },
      // Same as the flat tool: `target` only ever holds `memory`.
      required: [],
    },
    async execute(args): Promise<ToolResultContent> {
      const a =
        args && typeof args === "object"
          ? (args as Record<string, unknown>)
          : {};
      const scope = asScope(a.scope, layered.defaultScope);
      if (!scope) {
        return {
          isError: true,
          content: JSON.stringify({
            success: false,
            error: `Invalid memory scope '${String(a.scope)}'. Use: ${available.join(", ")}`,
          }),
        };
      }
      const store = layered.storeFor(scope);
      if (!store) {
        return {
          isError: true,
          content: JSON.stringify({
            success: false,
            error: `Memory scope '${scope}' is not available for this session.`,
          }),
        };
      }
      const [scopedTool] = createCuratedMemoryTools(store);
      if (scopedTool === undefined) {
        return {
          isError: true,
          content: JSON.stringify({
            success: false,
            error: `memory tool is unavailable for scope '${scope}'.`,
          }),
        };
      }
      const out = await scopedTool.execute(args);
      if (typeof out.content === "string" && out.content.startsWith("{")) {
        try {
          const json = JSON.parse(out.content) as Record<string, unknown>;
          return {
            ...out,
            content: JSON.stringify({ ...json, scope }),
          };
        } catch {
          /* keep original */
        }
      }
      return out;
    },
  };
  return [tool];
}

/** Policy text mentioning independent zones (when layered). */
export function scopedCuratedMemoryPromptText(
  agentLabel?: string,
  availableScopes?: readonly CuratedMemoryScopeKind[],
): string {
  const label = normalizedAgentLabel(agentLabel);
  const scopes =
    availableScopes && availableScopes.length > 0
      ? availableScopes
      : CURATED_MEMORY_SCOPE_KINDS;
  const hints: string[] = [];
  if (scopes.includes("session")) {
    hints.push("session for this conversation's facts");
  }
  if (scopes.includes("agent")) {
    hints.push(`agent for a ${label}'s private notes`);
  }
  if (scopes.includes("workspace")) {
    hints.push("workspace for project-wide facts");
  }
  if (scopes.includes("global")) {
    hints.push("global for home-wide preferences");
  }
  const hintText =
    hints.length > 0 ? ` Use ${hints.join(", ")}.` : "";
  return (
    CURATED_MEMORY_PROMPT_TEXT +
    ` Independent zones share the same tool: scope=${scopes.join("|")}.` +
    hintText +
    " Per-file char caps come from Plugins → Curated memory " +
    "(defaults: MEMORY.md 2200, USER.md 1375); when a cap blocks a write the " +
    "tool returns `prune_candidates`."
  );
}

/** Default zoned policy text (no seat-title override). */
export const SCOPED_CURATED_MEMORY_PROMPT_TEXT = scopedCuratedMemoryPromptText();

/** Re-export write helpers typing for layered facades. */
export type {
  CuratedMemoryOperation,
  CuratedMemoryTarget,
  CuratedMemoryWriteResult,
  MemoryEntryAge,
  MaybeAsync,
};
