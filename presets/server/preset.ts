import type { AgentHandle } from "@xrkseek/core-agent";
import type { SessionStore } from "@xrkseek/core-session";
import type { LlmAdapter } from "@xrkseek/llm";
import { resolveLlmFromEnv } from "@xrkseek/llm-registry";
import { createReplayAdapter } from "@xrkseek/llm-replay";
import type { PolicyEngine } from "@xrkseek/policy";
import { createHarnessComposition } from "@xrkseek/preset-harness";
import { resolveAgentPresetProfile } from "@xrkseek/server-face";
import type { AgentFactory } from "@xrkseek/server-host";

export const presetId = "server" as const;

export interface ServerCompositionOptions {
  readonly workspaceRoot: string;
  readonly llm?: LlmAdapter;
  /** Optional policy wired into harness pipeline. */
  readonly policy?: PolicyEngine;
  /** Env for `XRK_LLM_PRESET` (default `process.env`). */
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * Host-plane composition: returns an AgentFactory for server/host spawn.
 * Preset wires plugins from the host factory input into harness tools.
 * Session `agentPreset` selects tool flags + subagent routing (Face catalog).
 * When `llm` omitted: `resolveLlmFromEnv` if `XRK_LLM_PRESET` set, else replay.
 */
export function createServerAgentFactory(
  options: ServerCompositionOptions,
): AgentFactory {
  const fallbackLlm =
    options.llm ??
    resolveLlmFromEnv(options.env ?? process.env)?.adapter ??
    createReplayAdapter([
      {
        content: "hello from server preset (replay).",
      },
    ]);

  return async ({
    sessionId,
    store,
    workspaceRoot,
    workspaceDisplayTitle,
    agentPreset,
    plugins,
    resolveImage,
    hostReadableRoots,
    extraWritableRoots,
    pathAccessMode,
    readSessionPathAllowlist,
    clearSessionPathOnce,
    toolSearchState,
    ptyService,
    shellJobs,
    browserRuntime,
    cronScheduler,
    cronAgentRoute,
    resolveLlm,
    attachments,
    routeAllowsImage,
    maxParallelToolCalls,
    maxSteps,
    autoContinueOnMaxTokens,
    autoContinueMaxRounds,
    toolOrder,
    toolSettle,
    llmRetryMaxRetries,
    bashLimits,
    compaction,
    toolResultMaxInlineBytes,
    maxRequestImages,
    maxRequestImageLowWater,
    webSearch,
    workspaceInject,
    fs,
    remoteExecution,
    codeRuntime,
    sessionTelemetry,
    sandbox,
    computerUseProduct,
    computerUseEnv,
    browserProduct,
    browserVault,
    voiceProduct,
    voiceEnv,
    imageGenProduct,
    imageGenEnv,
    videoGenProduct,
    videoGenEnv,
    curatedMemory,
    curatedMemoryAgentLabel,
    locale,
    autoReviewPre,
    contextFragmentProviders,
    workingDirectoryTools,
    createWorktreeTools,
    userQuestions,
  }) => {
    const llm =
      resolveLlm?.(sessionId) ??
      options.llm ??
      resolveLlmFromEnv(options.env ?? process.env)?.adapter ??
      fallbackLlm;

    const profile = resolveAgentPresetProfile(agentPreset, "harness");

    const composition = createHarnessComposition({
      workspaceRoot: workspaceRoot || options.workspaceRoot,
      ...(workspaceDisplayTitle
        ? { workspaceDisplayTitle }
        : {}),
      sessionStore: store,
      sessionId,
      llm,
      assemble: true,
      plugins,
      subagentRouting: profile.subagentRouting,
      delegationMode: profile.delegation,
      bashTools: profile.tools.bash,
      skillTools: profile.tools.skill,
      webTools: profile.tools.web,
      lspTools: profile.tools.lsp,
      // A2A peer tools are for IM / manager desks — not Shell / 轻工具面.
      a2aTools: !(
        profile.id === "shell" ||
        profile.id === "minimal" ||
        profile.id === "frugal"
      ),
      ...(profile.tools.pty
        ? ptyService
          ? { ptyTools: ptyService }
          : {}
        : { ptyTools: false }),
      ...(remoteExecution ? { remoteExecution: true, ptyTools: false } : {}),
      ...(fs ? { fs } : {}),
      ...(codeRuntime ? { codeRuntime } : {}),
      ...(options.policy ? { policy: options.policy } : {}),
      ...(autoReviewPre ? { autoReviewPre } : {}),
      ...(resolveImage ? { resolveImage } : {}),
      ...(attachments ? { attachments } : {}),
      ...(routeAllowsImage ? { routeAllowsImage } : {}),
      ...(hostReadableRoots?.length ? { hostReadableRoots } : {}),
      ...(extraWritableRoots?.length ? { extraWritableRoots } : {}),
      ...(pathAccessMode ? { pathAccessMode } : {}),
      ...(readSessionPathAllowlist
        ? { readSessionPathAllowlist }
        : {}),
      ...(clearSessionPathOnce ? { clearSessionPathOnce } : {}),
      ...(toolSearchState ? { toolSearchState } : {}),
      ...(shellJobs ? { shell: shellJobs } : {}),
      ...(browserRuntime ? { browserRuntime } : {}),
      ...(cronScheduler ? { cronScheduler } : {}),
      ...(cronAgentRoute ? { cronAgentRoute } : {}),
      ...(maxParallelToolCalls !== undefined ? { maxParallelToolCalls } : {}),
      ...(maxSteps !== undefined ? { maxSteps } : {}),
      ...(autoContinueOnMaxTokens !== undefined
        ? { autoContinueOnMaxTokens }
        : {}),
      ...(autoContinueMaxRounds !== undefined
        ? { autoContinueMaxRounds }
        : {}),
      ...(toolOrder !== undefined ? { toolOrder } : {}),
      ...(toolSettle !== undefined ? { toolSettle } : {}),
      ...(llmRetryMaxRetries !== undefined ? { llmRetryMaxRetries } : {}),
      ...(bashLimits ? { bashLimits } : {}),
      ...(compaction ? { compaction } : {}),
      ...(toolResultMaxInlineBytes !== undefined
        ? { toolResultMaxInlineBytes }
        : {}),
      ...(maxRequestImages !== undefined ? { maxRequestImages } : {}),
      ...(maxRequestImageLowWater !== undefined
        ? { maxRequestImageLowWater }
        : {}),
      ...(webSearch ? { webSearch } : {}),
      ...(workspaceInject !== undefined ? { workspaceInject } : {}),
      ...(sessionTelemetry
        ? { sessionTelemetry: { product: sessionTelemetry } }
        : {}),
      ...(sandbox ? { sandboxProduct: sandbox } : {}),
      ...(computerUseProduct
        ? { computerUseProduct }
        : {}),
      ...(computerUseEnv ? { computerUseEnv } : {}),
      ...(browserProduct ? { browserProduct } : {}),
      ...(browserVault ? { browserVault } : {}),
      ...(voiceProduct ? { voiceProduct } : {}),
      ...(voiceEnv ? { voiceEnv } : {}),
      ...(imageGenProduct ? { imageGenProduct } : {}),
      ...(imageGenEnv ? { imageGenEnv } : {}),
      ...(videoGenProduct ? { videoGenProduct } : {}),
      ...(videoGenEnv ? { videoGenEnv } : {}),
      // Forward the per-session layered store itself. Passing only the `false`
      // switch made every Host session fall back to `resolveMemoryProvider()`
      // (home-only, single zone) inside the harness composition, so the four
      // zones never reached the system prompt: `isLayered` stayed false, the
      // policy text fell back to "two files", and nothing was labelled by zone.
      ...(curatedMemory === false
        ? { curatedMemory: false as const }
        : curatedMemory
          ? { curatedMemory }
          : {}),
      ...(curatedMemoryAgentLabel
        ? { curatedMemoryAgentLabel }
        : {}),
      ...(locale ? { locale } : {}),
      ...(contextFragmentProviders
        ? { contextFragmentProviders }
        : {}),
      ...(workingDirectoryTools ? { workingDirectoryTools } : {}),
      ...(createWorktreeTools ? { createWorktreeTools } : {}),
      ...(userQuestions ? { userQuestions } : {}),
    });
    return composition.createAgent();
  };
}

export function createServerComposition(options: ServerCompositionOptions) {
  return {
    id: presetId,
    description: "Server host plane: harness tools + agent factory",
    workspaceRoot: options.workspaceRoot,
    createAgentFactory: () => createServerAgentFactory(options),
    dumpConfig(patch: Record<string, unknown> = {}) {
      return {
        preset: presetId,
        workspaceRoot: options.workspaceRoot,
        plane: "host",
        policy: Boolean(options.policy),
        ...patch,
      };
    },
  };
}

export const preset = {
  id: presetId,
  description: "HTTP host composition: harness tools + agent factory (no business logic)",
  create: createServerComposition,
  createAgentFactory: createServerAgentFactory,
};

export type { AgentHandle, SessionStore };
