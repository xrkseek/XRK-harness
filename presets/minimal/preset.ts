import { createAgent, type AgentHandle } from "@xrkseek/core-agent";
import {
  createMemorySessionStore,
  readSessionEvents,
  type CompactionOptions,
  type SessionStore,
} from "@xrkseek/core-session";
import { prepareFaceSessionReferences } from "@xrkseek/xrk-session-reference/prepare-face";
import {
  createSystemPromptAssembler,
  type SystemPromptAssembler,
} from "@xrkseek/core-system-prompt";
import {
  applyStandingDeferredExposure,
  createReadTracker,
  createToolPipeline,
  createToolRegistry,
  createToolSearchTool,
  createWriteIntentGuard,
  extractPathArg,
  type ToolDefinition,
  type ToolPipeline,
  type ToolRegistry,
  type ToolSearchState,
} from "@xrkseek/core-tools";
import {
  createFsLocalProvider,
  createFsTools,
  type FsService,
} from "@xrkseek/exec-fs";
import type { LlmAdapter } from "@xrkseek/llm";
import { createReplayAdapter } from "@xrkseek/llm-replay";
import {
  createPolicyToolPre,
  createSessionReadOnlyToolPre,
  type PolicyEngine,
} from "@xrkseek/policy";
import {
  effectiveSandboxMode,
  shouldConfineSandbox,
} from "@xrkseek/protocol";
import {
  wireCompositionHooks,
  wireCompositionTools,
  wireCompositionPrompts,
  createPolicyEngineFromPlugins,
  type RegisteredPlugin,
} from "@xrkseek/server-loader";
import path from "node:path";
import {
  createWorkspaceInjector,
  createWorkspaceToolOutputPersist,
  createSkillTools,
  createProposeSkillTool,
  createSlashResolver,
  loadOfficeRecipes,
  appendWorkspaceInjectsIfChanged,
  standingSkillToolSourceOptions,
  type ResolveWorkspaceInjectOptions,
  type WorkspaceInjector,
} from "@xrkseek/workspace";

export const presetId = "minimal" as const;

function ensureSession(store: SessionStore, id?: string): string {
  if (id) {
    if (store.has(id)) return id;
    return store.create(id).id;
  }
  return store.create().id;
}

/** In-process disclosure when Host does not pass Face toolDisclosure. */
function ephemeralToolSearchState(): ToolSearchState {
  const expanded = new Set<string>();
  return {
    listExpanded: () => expanded,
    expand(names) {
      for (const name of names) {
        const trimmed = name.trim();
        if (trimmed) expanded.add(trimmed);
      }
    },
  };
}

/** false = skip; true/omit = inject from `{root}/.xrk`; object = tune. */
export type WorkspaceInjectOption =
  | boolean
  | Omit<ResolveWorkspaceInjectOptions, "root">;

export interface MinimalCompositionOptions {
  readonly workspaceRoot: string;
  /** Sidebar workspace title — prepended to durable inject (display-only). */
  readonly workspaceDisplayTitle?: string;
  readonly llm?: LlmAdapter;
  readonly system?: string;
  readonly sessionStore?: SessionStore;
  readonly sessionId?: string;
  readonly fs?: FsService;
  readonly assemble?: boolean;
  /**
   * Wire product workspace as durable `user/message` injects (skill catalog +
   * agent-instructions) at turn start. Default: on when assemble is enabled.
   * See docs/workspace-inject.md.
   */
  readonly workspaceInject?: WorkspaceInjectOption;
  /**
   * Load `{productDir}/recipes/*.yaml` for `/id …` expand on turns.
   * Default: on when assemble is enabled. `false` skips recipes only;
   * `/skill-name` still expands when assemble is on. string = recipes dir.
   * See docs/slash-recipes.md.
   */
  readonly slashRecipes?: boolean | string;
  /** Extra tools registered after builtins (name clash throws). */
  readonly extraTools?: readonly ToolDefinition[];
  /** Host plugins — `kind: tools` merged after extras; explicit names win. */
  readonly plugins?: readonly RegisteredPlugin[];
  /** Optional policy engine → `pipeline.onPre(createPolicyToolPre)`. */
  readonly policy?: PolicyEngine;
  /** Host vision: resolve attachment bytes for image user content. */
  readonly resolveImage?: Parameters<typeof createAgent>[0]["resolveImage"];
  /**
   * Context compaction. Default `{}` enables overflow retry + `/compact`.
   * `false` skips overflow retry; manual compact still works.
   */
  readonly compaction?: false | CompactionOptions;
  /**
   * Face Host progressive disclosure state. Without this, PI seats have no
   * `tool_search` and Deferred schemas cannot expand (0.9 hole).
   */
  readonly toolSearchState?: ToolSearchState;
}

export interface MinimalComposition {
  readonly id: typeof presetId;
  readonly description: string;
  readonly workspaceRoot: string;
  readonly fs: FsService;
  readonly workspace: WorkspaceInjector;
  readonly tools: ToolRegistry;
  readonly pipeline: ToolPipeline;
  readonly llm: LlmAdapter;
  readonly store: SessionStore;
  readonly sessionId: string;
  readonly prompts: SystemPromptAssembler;
  createAgent(): Promise<AgentHandle>;
  dumpConfig(patch?: Record<string, unknown>): Record<string, unknown>;
}

function shouldInject(
  assemble: boolean | undefined,
  opt: WorkspaceInjectOption | undefined,
): boolean {
  if (opt === false) return false;
  if (assemble === false) return false;
  return true;
}

function toInjectOptions(
  root: string,
  opt: WorkspaceInjectOption | undefined,
  displayTitle?: string,
): ResolveWorkspaceInjectOptions {
  const extra = typeof opt === "object" && opt ? opt : {};
  return {
    root,
    ...extra,
    ...(displayTitle?.trim() ? { displayTitle: displayTitle.trim() } : {}),
  };
}

/** Composition only — fs tools, no shell. */
export function createMinimalComposition(
  options: MinimalCompositionOptions,
): MinimalComposition {
  const fs =
    options.fs ?? createFsLocalProvider({ root: options.workspaceRoot });
  const injectOpts = toInjectOptions(
    options.workspaceRoot,
    options.workspaceInject,
    options.workspaceDisplayTitle,
  );
  const productDir =
    injectOpts.productDir ?? path.join(injectOpts.root, ".xrk");
  const tools = createToolRegistry();
  for (const tool of createFsTools(fs)) {
    tools.register(tool);
  }
  for (const tool of createSkillTools(
    standingSkillToolSourceOptions({
      workspaceRoot: injectOpts.root,
      productDir,
      ...(injectOpts.audience !== undefined
        ? { audience: injectOpts.audience }
        : {}),
      ...(injectOpts.extraSkillDirs?.length
        ? { extraSkillDirs: injectOpts.extraSkillDirs }
        : {}),
    }),
  )) {
    tools.register(tool);
  }
  tools.register(
    createProposeSkillTool({
      resolveWorkspaceRoot: () => options.workspaceRoot,
    }),
  );
  wireCompositionTools(tools, {
    ...(options.extraTools ? { extraTools: options.extraTools } : {}),
    ...(options.plugins ? { plugins: options.plugins } : {}),
  });

  const tracker = createReadTracker();
  const toolOutputPersist = createWorkspaceToolOutputPersist();
  const store = options.sessionStore ?? createMemorySessionStore();
  const sessionId = ensureSession(store, options.sessionId);
  const pipeline = createToolPipeline({
    outputBound: { persist: (full) => toolOutputPersist.persist(full) },
  });
  // Same contract as harness: tool_search always present so Deferred MCP
  // stays off the wire until expand. Face then applies PI-stricter Deferred.
  const toolSearchState = options.toolSearchState ?? ephemeralToolSearchState();
  tools.register(
    createToolSearchTool({
      listTools: () => tools.list(),
      state: toolSearchState,
    }),
  );
  applyStandingDeferredExposure(tools);
  const policyEngine = createPolicyEngineFromPlugins({
    ...(options.policy !== undefined ? { engine: options.policy } : {}),
    ...(options.plugins !== undefined ? { plugins: options.plugins } : {}),
  });
  if (policyEngine) {
    pipeline.onPre(createPolicyToolPre(policyEngine));
  }
  const sandboxMode = effectiveSandboxMode(
    readSessionEvents(store, sessionId),
    "workspace-write",
  );
  pipeline.onPre(
    createSessionReadOnlyToolPre(
      () =>
        effectiveSandboxMode(readSessionEvents(store, sessionId)) ===
        "read-only",
    ),
  );
  if (options.plugins) {
    wireCompositionHooks(pipeline, { plugins: options.plugins });
  }
  if (shouldConfineSandbox(sandboxMode)) {
    pipeline.onGuard(
      createWriteIntentGuard({
        hasRead: (p) => tracker.hasRead(p),
        writeToolNames: ["apply_edit", "apply_patch"],
      }),
    );
  }
  pipeline.onPost(async (ctx) => {
    if (
      ctx.call.name === "read_file" &&
      ctx.result &&
      !ctx.result.isError
    ) {
      const pathArg = extractPathArg(ctx.args);
      if (pathArg) tracker.markRead(pathArg);
    }
    return { action: "accept" };
  });

  const llm =
    options.llm ??
    createReplayAdapter([
      {
        content:
          "hello from minimal preset (replay). Tools: read_file, write_file, apply_edit, glob, grep.",
      },
    ]);

  const persona =
    options.system ??
    "You are a helpful coding agent with read_file, write_file, apply_edit, glob, grep, and skill.";
  const prompts = createSystemPromptAssembler();
  prompts.register({
    id: "base",
    order: 0,
    content: () => persona,
  });
  wireCompositionPrompts(prompts, {
    ...(options.plugins ? { plugins: options.plugins } : {}),
    reservedIds: ["base"],
  });

  const workspace = createWorkspaceInjector({
    root: injectOpts.root,
    ...(injectOpts.productDir !== undefined
      ? { productDir: injectOpts.productDir }
      : {}),
    ...(injectOpts.audience !== undefined
      ? { audience: injectOpts.audience }
      : {}),
    ...(injectOpts.injectProfile !== undefined
      ? { injectProfile: injectOpts.injectProfile }
      : {}),
    ...(injectOpts.extraSkillDirs?.length
      ? { extraSkillDirs: injectOpts.extraSkillDirs }
      : {}),
    ...(injectOpts.extraStandingRoots?.length
      ? { extraStandingRoots: injectOpts.extraStandingRoots }
      : {}),
    ...(injectOpts.extraWorkspaceRoots?.length
      ? { extraWorkspaceRoots: injectOpts.extraWorkspaceRoots }
      : {}),
    ...(injectOpts.homeDir !== undefined
      ? { homeDir: injectOpts.homeDir }
      : {}),
    ...(injectOpts.homeVendors !== undefined
      ? { homeVendors: injectOpts.homeVendors }
      : {}),
    ...(injectOpts.workspaceVendors !== undefined
      ? { workspaceVendors: injectOpts.workspaceVendors }
      : {}),
  });

  return {
    id: presetId,
    description:
      "Minimal: fs tools + write-intent + workspace inject + replay LLM",
    workspaceRoot: options.workspaceRoot,
    fs,
    workspace,
    tools,
    pipeline,
    llm,
    store,
    sessionId,
    prompts,
    async createAgent() {
      const system = await prompts.assemble();
      const useAssemble = options.assemble !== false;
      const injectOn =
        shouldInject(options.assemble, options.workspaceInject);
      const productDir =
        injectOpts.productDir ?? path.join(injectOpts.root, ".xrk");
      let recipes: Awaited<ReturnType<typeof loadOfficeRecipes>> = [];
      if (useAssemble && options.slashRecipes !== false) {
        const recipesDir =
          typeof options.slashRecipes === "string"
            ? options.slashRecipes
            : path.join(productDir, "recipes");
        recipes = await loadOfficeRecipes(recipesDir);
      }
      return createAgent({
        sessionId,
        store,
        llm,
        tools,
        pipeline,
        cwd: options.workspaceRoot,
        system,
        ...(useAssemble
          ? {
              assemble: {
                persona: system,
                resolveSlash: createSlashResolver({
                  workspaceRoot: injectOpts.root,
                  productDir,
                  recipes,
                }),
              },
            }
          : {}),
        ...(injectOn
          ? {
              beforeUserMessage: async (ctx) => {
                await appendWorkspaceInjectsIfChanged({
                  ...ctx,
                  injectOptions: injectOpts,
                  injector: workspace,
                });
              },
            }
          : {}),
        prepareUserContent: ({ content, text, signal }) =>
          prepareFaceSessionReferences({
            targetSessionId: sessionId,
            content,
            text,
            readEvents: (id) => readSessionEvents(store, id),
            resolveCwd: () => options.workspaceRoot,
            maxReferenceBytes: 65_536,
            ...(signal ? { signal } : {}),
          }),
        ...(options.resolveImage
          ? { resolveImage: options.resolveImage }
          : {}),
        compaction:
          options.compaction === false ? false : (options.compaction ?? {}),
        maxSteps: 8,
      });
    },
    dumpConfig(patch = {}) {
      return {
        preset: presetId,
        workspaceRoot: options.workspaceRoot,
        tools: tools.list().map((t) => t.name),
        llm: llm.id,
        sessionId,
        workspaceInject: options.workspaceInject !== false,
        slashRecipes: options.slashRecipes !== false,
        plugins: (options.plugins ?? []).map((p) => p.id),
        policy: Boolean(
          createPolicyEngineFromPlugins({
            ...(options.policy !== undefined ? { engine: options.policy } : {}),
            ...(options.plugins !== undefined ? { plugins: options.plugins } : {}),
          }),
        ),
        ...patch,
      };
    },
  };
}

export const preset = {
  id: presetId,
  description: "Minimal composition: fs + skill + std tools (no bash / PTY)",
  create: createMinimalComposition,
};
