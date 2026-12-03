/**
 * Product Host default WorkflowEngine mount: Isolating Provider + Face
 * createAgent bridge + Code Mode–shaped `await tools.*` subset.
 *
 * Loads `@xrkseek/xrk-workflow` via dynamic import so CLI / npm installs that
 * lack Cordis stub peers (or still resolve a `.ts` entry) soft-skip instead of
 * crashing Host boot (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`).
 *
 * Types are structural (not imported from the stub): stub `lib/` is gitignored
 * and CI `tsc` must not depend on a pre-emitted `lib/types`.
 */
import { createRequire } from "node:module";
import { createRegistryCodeToolBridge } from "@xrkseek/code-runtime";
import { Context } from "@xrkseek/cordis";
import { readSessionEvents } from "@xrkseek/core-session";
import type { FaceRuntime } from "@xrkseek/server-face";
import {
  boundChildAnswer,
  dispatchFaceMethod,
  isChildSessionActive,
  lastAssistantBodyText,
  waitSessionDrainIdle,
} from "@xrkseek/server-face";

/** Nested orchestrators that must not re-enter from workflow scripts. */
const WORKFLOW_TOOL_BLOCKLIST = new Set(["run_code", "workflow", "ralph"]);

/** Non-literal so `tsc` does not resolve stub package types (lib/ is gitignored). */
const XRK_WORKFLOW_SPEC = "@xrkseek/xrk-workflow";

interface WorkflowStartRequest {
  readonly script: string;
  readonly parent: unknown;
  readonly signal?: AbortSignal;
  readonly args?: unknown;
  readonly maxTotalAgents?: number;
  readonly meta: { readonly name: string; readonly description: string };
}

interface WorkflowToolBridge {
  listNames(): string[];
  call(
    name: string,
    args: Record<string, unknown> | undefined,
    signal?: AbortSignal,
  ): Promise<{ content: string; isError?: boolean }>;
}

interface WorkflowEngine {
  start(request: WorkflowStartRequest): {
    readonly result: Promise<{
      readonly stopReason: string;
      readonly agentsStarted: number;
      readonly value: unknown;
    }>;
    dispose(): void | Promise<void>;
  };
}

type IsolatingWorkflowEngineCtor = new (
  ctx: Context,
  options?: {
    readonly createAgent?: (
      request: WorkflowStartRequest,
      call: { label: string; prompt: string; phase?: string },
    ) => Promise<unknown>;
    readonly toolBridge?: WorkflowToolBridge;
  },
) => WorkflowEngine;

export interface HostWorkflowEngineMount {
  readonly provider: "isolating";
  readonly createAgentBridged: true;
  readonly toolsBridged: boolean;
  readonly engine: WorkflowEngine;
  readonly dispose: () => Promise<void>;
}

function parentSessionId(parent: WorkflowStartRequest["parent"]): string | undefined {
  const session = (parent as { session?: { id?: unknown } }).session;
  return typeof session?.id === "string" && session.id.trim() !== ""
    ? session.id
    : undefined;
}

async function waitDrainIdle(
  runtime: FaceRuntime,
  sessionId: string,
  signal?: AbortSignal,
): Promise<void> {
  await waitSessionDrainIdle(runtime, sessionId, {
    ...(signal ? { signal } : {}),
    kind: "workflow agent",
  });
}

/**
 * Bridge Isolating `agent()` calls into Face one-shot children under the
 * workflow parent session. Returns structured-cloneable JSON only.
 */
export function createFaceWorkflowCreateAgent(runtime: FaceRuntime) {
  return async (
    request: WorkflowStartRequest,
    call: { label: string; prompt: string; phase?: string },
  ): Promise<{ readonly childId: string; readonly text: string; readonly label: string }> => {
    const parentId = parentSessionId(request.parent);
    if (parentId === undefined) {
      throw new Error("workflow createAgent: parent.session.id is required");
    }
    const created = await dispatchFaceMethod(
      runtime,
      "session.create",
      `wf-agent-${Date.now()}`,
      {
        parentSessionId: parentId,
        label: call.label.slice(0, 120),
        mode: "one-shot",
      },
    );
    if (!created.result.ok) {
      throw new Error(created.result.error.message);
    }
    const childId = String(
      (created.result.value as { sessionId: string }).sessionId,
    );
    const prompted = await dispatchFaceMethod(
      runtime,
      "session.prompt",
      `wf-agent-p-${childId}`,
      {
        sessionId: childId,
        mode: "queue",
        content: [{ type: "text", text: call.prompt }],
      },
    );
    if (!prompted.result.ok) {
      throw new Error(prompted.result.error.message);
    }
    try {
      await waitDrainIdle(runtime, childId, request.signal);
    } catch (err) {
      // One-shot children skip idle notices. Promote before the wait error
      // surfaces so a later settle still steers into the parent session.
      if (isChildSessionActive(runtime, childId)) {
        runtime.subagents.promoteToContinuable(childId);
      }
      throw err;
    }
    const raw = lastAssistantBodyText(
      readSessionEvents(runtime.store, childId),
    );
    return {
      childId,
      text: boundChildAnswer(parentId, childId, raw),
      label: call.label,
    };
  };
}

/**
 * Face standing registry → workflow `tools.*` (Code Mode bridge, blocklist applied).
 */
export function createFaceWorkflowToolBridge(
  runtime: FaceRuntime,
): WorkflowToolBridge | undefined {
  const registry = runtime.tools;
  if (!registry) return undefined;
  const inner = createRegistryCodeToolBridge(registry);
  return {
    listNames() {
      return inner.listNames().filter((n) => !WORKFLOW_TOOL_BLOCKLIST.has(n));
    },
    async call(name, args, signal) {
      if (WORKFLOW_TOOL_BLOCKLIST.has(name)) {
        return {
          content: `nested ${name} is not allowed from workflow scripts`,
          isError: true,
        };
      }
      return inner.call(name, args, signal);
    },
  };
}

/**
 * Sync probe before `import()` — a failed Cordis resolve can burn hundreds of
 * ms walking `node_modules` on the Desktop listen-critical path.
 */
export function isXrkWorkflowPackageResolvable(
  resolve: (specifier: string) => string = createRequire(import.meta.url).resolve,
): boolean {
  try {
    resolve(XRK_WORKFLOW_SPEC);
    return true;
  } catch {
    return false;
  }
}

/**
 * Mount IsolatingWorkflowEngine on a dedicated Cordis Context.
 * Returns `undefined` when the Cordis workflow stub cannot load under Node
 * (missing peers / type-stripping ban under node_modules).
 *
 * @param deps - optional test override for IsolatingWorkflowEngine so Vitest
 *   can inject the TypeScript source without resolving stub `lib/types`.
 */
export async function tryMountHostIsolatingWorkflowEngine(
  runtime: FaceRuntime,
  deps?: {
    readonly IsolatingWorkflowEngine?: IsolatingWorkflowEngineCtor;
  },
): Promise<HostWorkflowEngineMount | undefined> {
  let IsolatingWorkflowEngine = deps?.IsolatingWorkflowEngine;
  if (IsolatingWorkflowEngine === undefined) {
    // Packaged Desktop / CLI without Cordis peers: skip before dynamic import.
    if (!isXrkWorkflowPackageResolvable()) {
      return undefined;
    }
    try {
      const mod = (await import(XRK_WORKFLOW_SPEC)) as {
        IsolatingWorkflowEngine: IsolatingWorkflowEngineCtor;
      };
      IsolatingWorkflowEngine = mod.IsolatingWorkflowEngine;
    } catch {
      // Missing Cordis peers or Node refusing .ts under node_modules — Host still boots.
      return undefined;
    }
  }
  if (typeof IsolatingWorkflowEngine !== "function") {
    return undefined;
  }
  const ctx = new Context();
  (ctx as { logger?: { warn: (m: string) => void } }).logger = {
    warn: (m) => {
      try {
        console.warn(`[workflowEngine] ${m}`);
      } catch {
        /* ignore */
      }
    },
  };
  const toolBridge = createFaceWorkflowToolBridge(runtime);
  const engine = new IsolatingWorkflowEngine(ctx, {
    createAgent: createFaceWorkflowCreateAgent(runtime),
    ...(toolBridge ? { toolBridge } : {}),
  });
  return {
    provider: "isolating",
    createAgentBridged: true,
    toolsBridged: toolBridge !== undefined,
    engine,
    dispose: async () => {
      try {
        await (ctx as { stop?: () => Promise<void> | void }).stop?.();
      } catch {
        /* Host stop must continue */
      }
    },
  };
}

/** @deprecated Prefer {@link tryMountHostIsolatingWorkflowEngine} (async soft-fail). */
export async function mountHostIsolatingWorkflowEngine(
  runtime: FaceRuntime,
): Promise<HostWorkflowEngineMount> {
  const mount = await tryMountHostIsolatingWorkflowEngine(runtime);
  if (mount === undefined) {
    throw new Error(
      "xrk host: Isolating WorkflowEngine unavailable (Cordis @xrkseek/xrk-workflow failed to load)",
    );
  }
  return mount;
}
