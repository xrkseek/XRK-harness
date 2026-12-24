import type { ToolDefinition, ToolRegistry } from "@xrkseek/core-tools";
import { SUBAGENT_ROUTING_PROMPT_TEXT } from "@xrkseek/core-tools";
import type { SessionEvent } from "@xrkseek/protocol";
import {
  effectiveApprovalPolicy,
  effectiveSandboxMode,
  pathAccessModeFromSandbox,
} from "@xrkseek/protocol";
import {
  listPendingAdmits,
  readSessionEvents,
  sessionHasPendingSteer,
} from "@xrkseek/core-session";
import { mergeWaitSignals, shouldSoftYieldWait } from "./wait-yield.js";
import { permissionSelectFromEvents } from "./permissions.js";
import type { FaceRuntime } from "./context.js";
import { dispatchFaceMethod } from "./dispatch.js";
import { wipeDurableSession } from "./session-subtree.js";
import { formatToolError } from "./face-error-text.js";
import {
  describeChildOutcome,
  formatChildOutcome,
  formatDescribedChildOutcome,
  lastAssistantBodyText,
  lastModelRetryNotice,
} from "./adapt/subagent-notice.js";
import {
  boundChildAnswer,
  SUBAGENT_ANSWER_INLINE_BYTES,
} from "./adapt/subagent-answer-bound.js";
export { boundChildAnswer, SUBAGENT_ANSWER_INLINE_BYTES };
import { subagentOwnedEvents } from "./subagent-registry.js";
import {
  FACE_AGENT_PRESET_IDS,
  canonicalAgentPresetId,
  resolveAgentPresetProfile,
} from "./presets-catalog.js";
import {
  effectiveSessionAgentPreset,
  pinSessionAgentPreset,
} from "./session-agent-preset.js";
import {
  ensureSessionWorkingDirectory,
  resolveSessionCwd,
} from "./session-cwd.js";
import { outsideWorkspaceJobNotice } from "./workspace-paths.js";
import { canvasWorkspaceIdForSession } from "./canvas-tools.js";
import { refuseCrossAgentHomeLane } from "./agent-home-boundary.js";
import { orchestratorSurface } from "./session-kind.js";
import {
  closeAgentDescription,
  followupTaskDescription,
  interruptAgentDescription,
  listAgentsDescription,
  listModelsDescription,
  sendMessageDescription,
  sessionToolContext,
  setAgentModelDescription,
  subagentDescription,
  teamGraphDescription,
  waitAgentDescription,
} from "./session-tool-copy.js";
import {
  isChannelWorkspace,
  wearableChannelProblem,
} from "./channel-predicates.js";
import { readChannelDeploy } from "./channel-deploy-store.js";
import { toolSurfaceProfile } from "./tool-surface-profile.js";
import {
  resolveDefaultAgentPreset,
  resolveHarnessHome,
} from "./settings-document.js";
import {
  ExternalAgentError,
  parseExternalAgentKind,
  parseExternalAgentProduct,
  runExternalAgentTurn,
  supportsExternalContinuable,
  startExternalContinuable,
  isChildSessionActive,
  type ExternalSpawn,
} from "./external-agent-runtime.js";
import {
  createSubagentWorktree,
  finalizeSubagentWorktree,
  formatWorktreeResult,
  worktreeContextNote,
  worktreeSkippedForRemote,
  type SubagentWorktree,
} from "./subagent-worktree.js";
import type { ManagedWorktreeLease } from "./managed-worktree.js";
import {
  buildFaceModelCatalog,
  resolveSessionModelSelection,
  stripUnsupportedEffort,
  type FaceModelSelection,
} from "./model-catalog.js";
import {
  modelSessionCapProblem,
  resolveModelSessionQuota,
} from "./model-session-cap.js";
import { selectSessionModel } from "./select-session-model.js";
import {
  appendOutputContract,
  buildOutputSchemaRetryMessage,
  coerceOutputSchema,
  validateOutputAgainstSchema,
  type OutputSchemaObject,
} from "./agent-team-output.js";
import {
  applySubagentSpawnPreamble,
  parseAgentTeamSpawnRole,
  rootUserAuthorizationBlock,
  type AgentTeamSpawnRole,
} from "./agent-team-roles.js";
import {
  isAgentTeamRole,
  type AgentTeamEdgeKind,
} from "./agent-team-graph.js";
import {
  formatMemberPackInventoryLines,
  listMemberPackInventory,
  resolveMemberPackHome,
  resolveMemberPackMaterialsDir,
} from "./agent-member-pack.js";
import {
  GLOBAL_ROSTER_ID,
  effectiveMemberBasePreset,
} from "./agent-roster-store.js";
import { liveMemberPlaybook } from "./agent-roster-tools.js";
import { bindRalphTool } from "./ralph-tool.js";
import {
  raceDrainRunSlice,
  SESSION_DRAIN_POLL_MS,
  SESSION_DRAIN_WAIT_MS,
  waitForSignalOrSlice,
  waitSessionDrainIdle,
} from "./wait-drain-idle.js";
import { readWorkspaceDiscoverySettings } from "./workspace-discovery.js";

const FOREGROUND_WAIT_MS = SESSION_DRAIN_WAIT_MS;
const WAIT_AGENT_DEFAULT_MS = 5 * 60 * 1000;
const WAIT_AGENT_MIN_MS = 1_000;
const POLL_MS = SESSION_DRAIN_POLL_MS;

export { SUBAGENT_ROUTING_PROMPT_TEXT };

/**
 * Status quota — per provider/model live session cap.
 * `depth` is lineage info only (no longer a hard ceiling).
 * `maxDepth` is always 0 (ceiling removed) — do not confuse with Settings
 * `workspace-discovery.maxDepth` (team_graph view BFS clamp).
 * `active`/`maxActive`/`slotsFree` map to that route's session usage.
 */
export interface SubagentQuotaCaps {
  readonly depth: number;
  /** Always 0 — nest depth is not capped. Not workspace-discovery.maxDepth. */
  readonly maxDepth: number;
  readonly active: number;
  readonly maxActive: number;
  readonly delegated: number;
  readonly slotsFree: number;
  readonly provider: string;
  readonly model: string;
}

/**
 * Models often put OpenRouter-style `provider/model` in the `model` field
 * alone (sess_mxoc6p8f: `model=commandcode/stealth/glyph-cluster:free` while
 * the parent provider is already `commandcode` → fake `model-unavailable`).
 * Strip a redundant `provider/` prefix once the resolved provider is known.
 * Do **not** split on `/` blindly — gateway model ids may contain slashes
 * (`commandcode` + `deepseek/deepseek-v4.1-flash`).
 */
export function stripRedundantProviderModelPrefix(
  provider: string,
  model: string,
): string {
  const p = provider.trim();
  const m = model.trim();
  if (!p || !m) return m;
  const prefix = `${p}/`;
  return m.startsWith(prefix) ? m.slice(prefix.length) : m;
}

/** Predicted child route before spawn (per-call pin, else parent inherit). */
export function predictChildModelSelection(
  runtime: FaceRuntime,
  parentSessionId: string,
  args?: {
    readonly provider?: string;
    readonly model?: string;
    readonly reasoningEffort?: string;
  },
): { provider: string; model: string; reasoningEffort?: string } {
  const providerRaw = args?.provider?.trim() ?? "";
  const modelRaw = args?.model?.trim() ?? "";
  const effortRaw = args?.reasoningEffort?.trim() ?? "";
  const parent = resolveSessionModelSelection(runtime, parentSessionId);
  const provider = providerRaw || parent.provider;
  const model = stripRedundantProviderModelPrefix(
    provider,
    modelRaw || parent.model,
  );
  // Explicit call effort stays as-is (selectSessionModel still hard-refuses).
  // Inherited parent effort is stripped when the child model cannot advertise it.
  const effort = effortRaw || parent.reasoningEffort || "";
  const predicted = {
    provider,
    model,
    ...(effort ? { reasoningEffort: effort } : {}),
  };
  return effortRaw
    ? predicted
    : stripUnsupportedEffort(runtime, predicted);
}

/**
 * Resolve live quota for Status (per-model session cap).
 */
export function resolveSubagentQuota(
  runtime: FaceRuntime,
  sessionId: string,
): SubagentQuotaCaps {
  const depth = subagentDepth(runtime, sessionId);
  const delegated = runtime.subagents.listDelegated(sessionId).length;
  const selection = resolveSessionModelSelection(runtime, sessionId);
  const modelQ = resolveModelSessionQuota(runtime, selection);
  const presetId = effectiveSessionAgentPreset(runtime, sessionId);
  const profile = resolveAgentPresetProfile(presetId);
  if (profile.subagents.mode === "off") {
    return {
      depth,
      maxDepth: 0,
      active: modelQ.using,
      maxActive: 0,
      delegated,
      slotsFree: 0,
      provider: modelQ.provider,
      model: modelQ.model,
    };
  }
  return {
    depth,
    maxDepth: 0,
    active: modelQ.using,
    maxActive: modelQ.max,
    delegated,
    slotsFree: modelQ.slotsFree,
    provider: modelQ.provider,
    model: modelQ.model,
  };
}

function childInboxCounts(
  runtime: FaceRuntime,
  childSessionId: string,
): { queued: number; steering: number } {
  if (!runtime.store.has(childSessionId)) {
    return { queued: 0, steering: 0 };
  }
  const pending = listPendingAdmits(
    readSessionEvents(runtime.store, childSessionId),
    childSessionId,
  );
  let queued = 0;
  let steering = 0;
  for (const admit of pending) {
    if (admit.delivery === "steer") steering += 1;
    else queued += 1;
  }
  return { queued, steering };
}
export {
  parseExternalAgentKind,
  parseExternalAgentProduct,
  runExternalAgentTurn,
  resolveExternalAgentLaunch,
  openExternalAgentLiveSession,
  supportsExternalContinuable,
  ExternalAgentError,
  ExternalAgentSessionRegistry,
  externalAgentHandlesPath,
  isChildSessionActive,
  isExternalAgentAttached,
  startExternalContinuable,
  promptExternalContinuable,
  interruptExternalContinuable,
  type ExternalAgentKind,
  type ContinuableExternalKind,
  type ExternalAgentLiveSession,
  type ExternalAgentHandleRecord,
  type ExternalAgentProductConfig,
  type ExternalSpawn,
  type RunExternalAgentOptions,
} from "./external-agent-runtime.js";

export function subagentDepth(
  runtime: FaceRuntime,
  sessionId: string,
): number {
  let depth = 0;
  let cur = sessionId;
  for (;;) {
    const link = runtime.subagents.getByChild(cur);
    if (!link) break;
    // UI/rewind forks are lineage only — they do not consume tool depth budget.
    if (link.mode !== "fork") depth += 1;
    cur = link.parentSessionId;
  }
  return depth;
}

async function waitDrainIdle(
  runtime: FaceRuntime,
  sessionId: string,
  signal?: AbortSignal,
  timeoutMs = FOREGROUND_WAIT_MS,
  /** Parent session that owns the wait (for soft-detach / 停止等待). */
  yieldOwnerSessionId?: string,
): Promise<"ok" | "yielded"> {
  const owner = yieldOwnerSessionId?.trim() || "";
  const attachment = owner
    ? runtime.waitYield.attach(owner, {
        kind: "subagent_foreground",
        label: sessionId,
      })
    : undefined;
  const pendingSteer = () =>
    Boolean(owner && sessionHasPendingSteer(runtime.store, owner));
  try {
    // Steer may have called yield() before this attach — pending inbox is
    // the durable signal so 插队 is not stranded behind the wait.
    if (attachment?.signal.aborted || pendingSteer()) {
      return "yielded";
    }
    const merged = mergeWaitSignals(signal, attachment?.signal);
    await waitSessionDrainIdle(runtime, sessionId, {
      ...(merged ? { signal: merged } : {}),
      timeoutMs,
      kind: "subagent",
    });
    return "ok";
  } catch (err) {
    if (
      shouldSoftYieldWait({
        yieldSignal: attachment?.signal,
        turnSignal: signal,
        err,
        pendingSteer: pendingSteer(),
      })
    ) {
      return "yielded";
    }
    throw err;
  } finally {
    attachment?.dispose();
  }
}

/**
 * How a parent gets work back out of a child that outlived the foreground
 * wait. One place on purpose: background spawn, timeout salvage and failure
 * replies must not drift apart, or a parent learns the recovery verbs only
 * on the happy path.
 */
export function childResumeHint(childId: string): string {
  return (
    `Child \`${childId}\` is running. When it settles, Host steers a completion notice into this session. ` +
    `If this turn has nothing else to do, end it and wait for that notice; if the next step needs the answer now, use \`wait_agent\`. ` +
    `Later: \`followup_task\` / \`send_message\` / \`list_agents\` / \`session_read\` / \`interrupt_agent\`. ` +
    `Read the child before spawning a replacement.`
  );
}

/**
 * The slice of a child's log the parent owns: seeded parent text never counts.
 * One read, two projections (`lastAssistantBodyText` for the salvaged answer,
 * `lastModelRetryNotice` for what its model request was doing).
 */
export function childOwnedEvents(
  runtime: Pick<FaceRuntime, "store" | "subagents">,
  childId: string,
): readonly SessionEvent[] {
  const link = runtime.subagents.getByChild(childId);
  return subagentOwnedEvents(link, readSessionEvents(runtime.store, childId));
}

export interface BindSubagentToolsOptions {
  readonly runtime: FaceRuntime;
  readonly parentSessionId: string;
  /**
   * `company` (default): roster `member_id` / outsource `channel_id` + 干员文案.
   * `outsource`: thin foreign-platform spawn — no company roster / 主线 team graph.
   */
  readonly locale?: "company" | "outsource";
  /** Override spawn for external runtimes (tests). */
  readonly externalSpawn?: ExternalSpawn;
  /** Override env for external launch resolution (tests). */
  readonly externalEnv?: NodeJS.ProcessEnv;
  /**
   * Foreground wait budget in ms (default {@link FOREGROUND_WAIT_MS}, 10 min).
   * A child that outruns it is not discarded — its answer is salvaged and the
   * parent gets the resume verbs — but the budget itself has to be raisable
   * for legitimately long research children.
   */
  readonly foregroundWaitMs?: number;
}

/** Create-payload pin so `session.create` reserves the child's real route. */
function childRouteCreatePin(route: {
  readonly provider: string;
  readonly model: string;
  readonly reasoningEffort?: string;
}): Record<string, string> {
  return {
    provider: route.provider,
    model: route.model,
    ...(route.reasoningEffort
      ? { reasoningEffort: route.reasoningEffort }
      : {}),
  };
}

/**
 * Undo a half-made spawn. `session.create` / `session.fork` already made the
 * child durable and registered its link, so any failure between there and a
 * successful `session.prompt` would otherwise leave an empty session in the
 * sidebar and a permanent entry in the catalog / quota counts.
 *
 * Full wipe (not a partial store.delete): the old path left workspace
 * membership / order / caches behind, and passed a lying `cascade:true` that
 * `session.cancel` never honored.
 */
async function discardUnstartedChild(
  runtime: FaceRuntime,
  childSessionId: string,
): Promise<void> {
  await wipeDurableSession(runtime, childSessionId);
}

/**
 * Reject a caller-supplied `task_id` another child already owns. Checked
 * *before* the child exists: rebinding the card would misdirect that child's
 * later idle notice (`completeByChild` keys on childSessionId).
 */
function taskIdConflict(
  runtime: FaceRuntime,
  taskIdHint: string | undefined,
): string | undefined {
  if (!taskIdHint) return undefined;
  const boundChild = runtime.agentTeamTasks.get(taskIdHint)?.childSessionId;
  return boundChild
    ? `subagent: task_id ${taskIdHint} is already bound to child ${boundChild}; use a different task_id`
    : undefined;
}

/** One child's route before/after a pin (see {@link pinChildRoute}). */
export interface PinnedChildRoute {
  readonly before: FaceModelSelection;
  readonly after: FaceModelSelection;
  /** Provider / model / effort actually moved — an idempotent pin is `false`. */
  readonly changed: boolean;
}

export type PinChildRouteResult =
  | ({ readonly ok: true } & PinnedChildRoute)
  | { readonly ok: false; readonly message: string };

/** `provider/model · effort x` for tool receipts. */
function routeLabel(selection: FaceModelSelection): string {
  const route = `${selection.provider}/${selection.model}`;
  return selection.reasoningEffort
    ? `${route} · effort ${selection.reasoningEffort}`
    : route;
}

/**
 * Receipt line for send_message / followup_task / set_agent_model: what the
 * child is **actually** on after the pin, not what was merely requested.
 */
export function formatPinnedRouteReceipt(
  childSessionId: string,
  pin: PinnedChildRoute,
): string {
  const routeMoved =
    pin.before.provider !== pin.after.provider ||
    pin.before.model !== pin.after.model;
  if (routeMoved) {
    return `route: ${pin.before.provider}/${pin.before.model} → ${routeLabel(pin.after)}`;
  }
  if (pin.changed) {
    // Effort-only switch: the route stays, the thinking level moves.
    const from = pin.before.reasoningEffort ?? "default";
    const to = pin.after.reasoningEffort ?? "default";
    return `route: ${pin.after.provider}/${pin.after.model} (unchanged) · effort ${from} → ${to}`;
  }
  return `route: ${childSessionId} already on ${routeLabel(pin.after)} (unchanged)`;
}

/**
 * Pin an **existing** child onto `provider/model` + `reasoning_effort`.
 *
 * Hot switch: `createSessionRoutingLlm` re-reads `sessionModels` on every
 * model request, so a running child picks the new route on its next request
 * (the in-flight one is untouched — never restart a turn to switch).
 *
 * Authorization is the lineage link: a session may only repin a child it
 * spawned. `reasoningEffort` alone keeps the child's current provider/model;
 * `model` alone keeps the child's current provider. External runtimes own
 * their model, so any Face-side pin there is refused rather than faked.
 */
export async function pinChildRoute(
  runtime: FaceRuntime,
  args: {
    readonly parentSessionId: string;
    readonly childSessionId: string;
    readonly provider?: string;
    readonly model?: string;
    readonly reasoningEffort?: string;
    /**
     * True at spawn time for an ACP / app-server / claude-code child: the
     * live registry hook does not exist yet then, so the caller states it.
     */
    readonly skipExternal?: boolean;
  },
): Promise<PinChildRouteResult> {
  const childSessionId = args.childSessionId.trim();
  if (!runtime.store.has(childSessionId)) {
    return {
      ok: false,
      message: `subagent: child session ${childSessionId} not found`,
    };
  }
  if (!runtime.subagents.get(args.parentSessionId, childSessionId)) {
    return {
      ok: false,
      message:
        `subagent: ${childSessionId} is not your child — ` +
        "only a session this one spawned can be repinned",
    };
  }
  const providerRaw = args.provider?.trim() ?? "";
  const modelRaw = args.model?.trim() ?? "";
  const effortRaw = args.reasoningEffort?.trim() ?? "";
  const external =
    args.skipExternal === true ||
    runtime.externalAgents.isAttached(childSessionId);
  // Refuse loudly rather than silently: an explicit model on an external
  // child would otherwise read as honored when the subprocess ignores it.
  if (external && (providerRaw || modelRaw || effortRaw)) {
    return {
      ok: false,
      message:
        "subagent: model / provider / reasoning_effort do not apply to an external runtime " +
        "(acp / app-server / claude-code) — the child CLI picks its own model. " +
        "Drop the argument, or use runtime=in-process.",
    };
  }
  const before = resolveSessionModelSelection(runtime, childSessionId);
  // No pin requested: report the route the child is already on.
  if (!providerRaw && !modelRaw && !effortRaw) {
    return { ok: true, before, after: before, changed: false };
  }
  const provider = providerRaw || before.provider;
  const model = stripRedundantProviderModelPrefix(
    provider,
    modelRaw || before.model,
  );
  if (!provider || !model) {
    return {
      ok: false,
      message:
        `subagent: ${childSessionId} has no pinned provider/model yet — ` +
        "pass both (list_models shows routable pairs)",
    };
  }
  // Explicit reasoning_effort stays loud (selectSessionModel hard-refuses).
  // Inherited before.effort is stripped when the target model cannot advertise
  // it — otherwise switching onto a free row fails the whole spawn batch.
  const effort = effortRaw
    ? effortRaw
    : (stripUnsupportedEffort(runtime, {
        provider,
        model,
        ...(before.reasoningEffort
          ? { reasoningEffort: before.reasoningEffort }
          : {}),
      }).reasoningEffort ?? "");
  const selected = await selectSessionModel(runtime, {
    sessionId: childSessionId,
    provider,
    model,
    ...(effort ? { reasoningEffort: effort } : {}),
  });
  if (!selected.ok) {
    return {
      ok: false,
      message: `subagent model: ${formatToolError(selected.error)}`,
    };
  }
  const after = selected.value.selected;
  const changed =
    before.provider !== after.provider ||
    before.model !== after.model ||
    (before.reasoningEffort ?? "") !== (after.reasoningEffort ?? "");
  return { ok: true, before, after, changed };
}

/**
 * Optional LLM target for a freshly created child (thin spawn wrapper).
 *
 * Precedence: the call's own `provider` / `model` / `reasoning_effort` →
 * the route `session.create` already copied from the parent.
 */
async function applySubagentModelOverride(
  runtime: FaceRuntime,
  args: {
    readonly parentSessionId: string;
    readonly childSessionId: string;
    readonly provider?: string;
    readonly model?: string;
    readonly reasoningEffort?: string;
    readonly skipExternal?: boolean;
  },
): Promise<{ ok: true } | { ok: false; message: string }> {
  const pinned = await pinChildRoute(runtime, args);
  return pinned.ok ? { ok: true } : { ok: false, message: pinned.message };
}

/** Spawn receipt line — the child's **actual** route, never the prediction. */
function childRouteReceipt(
  runtime: FaceRuntime,
  childSessionId: string,
): string {
  const selection = resolveSessionModelSelection(runtime, childSessionId);
  return selection.provider && selection.model
    ? `route: ${routeLabel(selection)}`
    : "route: unpinned — the child resolves provider/model per request";
}

/** Only strings reach the pin; anything else stays an "argument omitted". */
function routeArgsFrom(a: {
  readonly provider?: unknown;
  readonly model?: unknown;
  readonly reasoning_effort?: unknown;
}): { provider?: string; model?: string; reasoningEffort?: string } {
  const out: { provider?: string; model?: string; reasoningEffort?: string } =
    {};
  if (typeof a.provider === "string") out.provider = a.provider;
  if (typeof a.model === "string") out.model = a.model;
  if (typeof a.reasoning_effort === "string") {
    out.reasoningEffort = a.reasoning_effort;
  }
  return out;
}

function createSubagentTool(
  options: BindSubagentToolsOptions,
): ToolDefinition {
  const foregroundWaitMs = options.foregroundWaitMs ?? FOREGROUND_WAIT_MS;
  const outsourceLocale = options.locale === "outsource";
  const description = outsourceLocale
    ? "Delegate a self-contained task to a child session (separate context). " +
      "Default: continuable (run_in_background true) — follow up with followup_task / send_message / close_agent. " +
      "Set run_in_background false only for an explicit one-shot wait. " +
      "Omit provider/model/reasoning_effort to inherit this session. " +
      "This is a thin outsource desk spawn — no company roster / member_id / channel_id. " +
      "Put persona in the prompt. Answers over ~12KB spill to ~/.xrk/spill/tool-outputs/."
    : "Delegate a self-contained task to a subagent (separate session). " +
      "Default: continuable (run_in_background true) — follow up with followup_task / send_message / close_agent. " +
      "Set run_in_background false only when the user asked for a one-shot wait (10 min salvage on expiry). " +
      "Omit provider/model/reasoning_effort to inherit this session; ask the user before a non-default route. " +
      "Child identity is the Face spawn preamble — do not send it to AGENTS.md. " +
      "Prefer member_id from team_list (干员 tools+inject+playbook ≠ parent; child may team_self). " +
      "Or channel_id from workspace_list outsource desks (wear DeployManifest · same cwd; worn child is read-only — no desk_self). " +
      "member_id and channel_id are mutually exclusive. " +
      "Mint after real work: team_save name+playbook (kind=advanced +skills/files when packing) → team_ready if advanced → team_export. " +
      "propose_skill is SKILL.md only. " +
      "role is the fallback when no member/channel fits. Answers over ~12KB spill to ~/.xrk/spill/tool-outputs/.";
  const companyOnlyProps = outsourceLocale
    ? {}
    : {
        member_id: {
          type: "string",
          description:
            "Agent Team member id. Face applies that member's tools + inject + playbook (≠ parent). Child may team_self to revise own surfaces. Mutually exclusive with channel_id. Missing: team_save (not propose_skill).",
        },
        channel_id: {
          type: "string",
          description:
            "Product outsource desk id (kind=channel from workspace_list). " +
            "Child wears that DeployManifest (tool surface + thin inject + tools) but keeps THIS session's workspace/cwd. " +
            "Mutually exclusive with member_id. Protocol reserves / IM are not valid — mint an outsource desk first.",
        },
        workspace_id: {
          type: "string",
          description:
            "IM only (ws_im): Face workspace id for the child (from workspace_list). " +
            "Retarget membership into a coding workspace — not the same as channel_id (wear). " +
            "Coding parents cannot retarget — children inherit this session's workspace/cwd. " +
            "Requires inherit_context=false. Prefer over cwd when the workspace already exists. " +
            "Use when the IM job's files live in another workspace (otherwise the child inherits IM cwd / instructions).",
        },
        cwd: {
          type: "string",
          description:
            "IM only (ws_im): absolute path to adopt/create when workspace_id is omitted. " +
            "Coding parents cannot retarget. Requires inherit_context=false. Ignored when workspace_id is set.",
        },
        task_id: {
          type: "string",
          description:
            "Optional stable task id on the Agent Teams board (auto-minted when omitted).",
        },
        task_name: {
          type: "string",
          description:
            "Task board title (defaults to description / task_id).",
        },
      };
  return {
    name: "subagent",
    description,
    dynamicSchema: () => {
      const { runtime, parentSessionId } = options;
      if (outsourceLocale) {
        return { description };
      }
      return {
        description: subagentDescription({
          base: description,
          surface: orchestratorSurface(runtime, parentSessionId),
        }),
      };
    },
    parameters: {
      type: "object",
      properties: {
        description: {
          type: "string",
          description: "Short (3-5 word) label for the delegated task (sidebar).",
        },
        prompt: {
          type: "string",
          description:
            "Task for the subagent. Put the actual job here (paths, goals, constraints, any persona). " +
            "When inherit_context is false (default), the child does not see this conversation. " +
            "When inherit_context is true, build on the seeded completed turns. " +
            "Face already injects parent/child session ids — do not send the child to AGENTS.md to learn its role.",
        },
        inherit_context: {
          type: "boolean",
          description:
            "If true, seed the child with this session's completed-turn prefix (open turn excluded). Default false. Ignored for external runtimes.",
        },
        ...companyOnlyProps,
        agent_preset: {
          type: "string",
          description:
            "Child session badge (minimal|shell|frugal|shallow|harness). " +
            "When omitted and the parent is IM targeting another workspace, Face defaults to harness (not im).",
        },
        run_in_background: {
          type: "boolean",
          description:
            "Default true (continuable — return child id immediately). Set false only for an explicit one-shot wait. Supported for in-process and external acp / app-server (not claude-code).",
        },
        role: {
          type: "string",
          description: outsourceLocale
            ? "default | worker | researcher | reviewer | lead (alias: agent_type)."
            : "default | worker | researcher | reviewer | lead (alias: agent_type). Prefer member_id when set.",
        },
        agent_type: {
          type: "string",
          description: "Alias of role (Codex agent_type).",
        },
        output_schema: {
          type: "object",
          description:
            "Optional JSON Schema for the child's FINAL answer (Hermes OUTPUT CONTRACT). Validated after the turn; one correction turn on failure for foreground waits.",
        },
        provider: {
          type: "string",
          description:
            "Optional LLM provider for the child; omit to inherit this session.",
        },
        model: {
          type: "string",
          description:
            "Optional model id for the child; omit to inherit this session.",
        },
        reasoning_effort: {
          type: "string",
          description:
            "Optional reasoning effort when the selected model advertises efforts; omit to inherit.",
        },
        runtime: {
          type: "string",
          description:
            "Delegation runtime: in-process (default), acp (Settings external-agent.acpAgent / XRK_ACP_AGENT), app-server (Settings / XRK_CODEX_APP_SERVER), claude-code (Settings / XRK_CLAUDE_CODE).",
        },
        worktree: {
          type: "boolean",
          description:
            "If true and this session is a local git checkout, run the child in its own git worktree. " +
            "Skipped when the repo is not git or the terminal is remote. " +
            "The worktree is removed only when the child made zero commits and left the tree clean; otherwise it stays.",
        },
      },
      required: ["prompt"],
    },
    // Without this, settle-batch treats every `subagent` call as an exclusive
    // barrier — two tool calls in one turn run one-after-another, so Status
    // shows "1 subagent" even when the model asked for parallel siblings.
    isConcurrencySafe: () => true,
    presentCall: (args) => ({
      card: "generic",
      title: String(
        (args as { description?: string }).description?.trim() || "Subagent",
      ),
      kind: "execute",
      rawInput: args,
    }),
    async execute(args, signal) {
      const a = args as {
        description?: string;
        prompt?: string;
        inherit_context?: boolean;
        run_in_background?: boolean;
        runtime?: string;
        worktree?: boolean;
        role?: string;
        agent_type?: string;
        member_id?: string;
        channel_id?: string;
        workspace_id?: string;
        cwd?: string;
        agent_preset?: string;
        task_id?: string;
        task_name?: string;
        output_schema?: unknown;
        provider?: string;
        model?: string;
        reasoning_effort?: string;
      };
      const workspaceIdArg = String(a.workspace_id ?? "").trim();
      const cwdArg = String(a.cwd ?? "").trim();
      const channelIdArg = String(a.channel_id ?? "").trim();
      const agentPresetArg = String(a.agent_preset ?? "").trim();
      const parentWs = options.runtime.workspaces.workspaceIdOf(
        options.parentSessionId,
      );
      if (outsourceLocale) {
        if (
          String(a.member_id ?? "").trim() ||
          channelIdArg ||
          workspaceIdArg ||
          cwdArg
        ) {
          return {
            content:
              "subagent: outsource desk spawn is thin — no member_id / channel_id / workspace_id (put persona in prompt)",
            isError: true,
          };
        }
      }
      // Channel sandboxes (IM + peers) may dispatch into another Face workspace.
      // channel_id (wear) is separate — coding parents use that, not workspace_id.
      if (
        (workspaceIdArg || cwdArg) &&
        !isChannelWorkspace(options.runtime, parentWs)
      ) {
        return {
          content:
            "subagent: workspace_id/cwd only allowed from a channel sandbox (IM retarget); " +
            "to wear an outsource desk use channel_id (same cwd)",
          isError: true,
        };
      }
      if ((workspaceIdArg || cwdArg) && a.inherit_context === true) {
        return {
          content:
            "subagent: workspace_id/cwd require inherit_context=false",
          isError: true,
        };
      }
      if (workspaceIdArg && !options.runtime.workspaces.get(workspaceIdArg)) {
        return {
          content: `subagent: unknown workspace_id "${workspaceIdArg}" (workspace_list first)`,
          isError: true,
        };
      }
      if (agentPresetArg && !FACE_AGENT_PRESET_IDS.has(agentPresetArg)) {
        return {
          content: `subagent: unknown agent_preset "${agentPresetArg}"`,
          isError: true,
        };
      }
      const createAttach: {
        workspaceId?: string;
        cwd?: string;
        agentPreset?: string;
      } = {};
      if (workspaceIdArg) createAttach.workspaceId = workspaceIdArg;
      else if (cwdArg) createAttach.cwd = cwdArg;
      const leaveChannel =
        isChannelWorkspace(options.runtime, parentWs) &&
        Boolean(createAttach.workspaceId || createAttach.cwd) &&
        createAttach.workspaceId !== parentWs &&
        !isChannelWorkspace(options.runtime, createAttach.workspaceId);
      if (agentPresetArg) {
        createAttach.agentPreset = canonicalAgentPresetId(agentPresetArg);
      } else if (leaveChannel) {
        const def = resolveDefaultAgentPreset(options.runtime);
        createAttach.agentPreset =
          def === "im" || def === "minimal" ? "harness" : def;
      }
      // Defense in depth: Host should not bind this tool when the badge is
      // Frugal/minimal/shell. If a stale AgentHandle still carries it, refuse.
      const badge = effectiveSessionAgentPreset(
        options.runtime,
        options.parentSessionId,
      );
      if (resolveAgentPresetProfile(badge).subagents.mode === "off") {
        return {
          content:
            `subagent: session badge "${badge}" has subagents off ` +
            "(Frugal / PI / Shell). Switch to Shallow or XRK Harness for a new session.",
          isError: true,
        };
      }
      const promptBare = String(a.prompt ?? "").trim();
      if (!promptBare) {
        return { content: "subagent: empty prompt", isError: true };
      }
      let prompt = promptBare;
      const roleRaw = a.role ?? a.agent_type;
      let spawnRole: AgentTeamSpawnRole | undefined;
      if (roleRaw !== undefined && String(roleRaw).trim()) {
        spawnRole = parseAgentTeamSpawnRole(roleRaw);
        if (!spawnRole) {
          return {
            content:
              "subagent: role/agent_type must be default | worker | researcher | reviewer | lead",
            isError: true,
          };
        }
      }
      const memberId = String(a.member_id ?? "").trim();
      if (memberId && channelIdArg) {
        return {
          content:
            "subagent: member_id and channel_id are mutually exclusive",
          isError: true,
        };
      }
      if (channelIdArg && (workspaceIdArg || cwdArg)) {
        return {
          content:
            "subagent: channel_id and workspace_id/cwd are mutually exclusive — wear keeps the caller cwd",
          isError: true,
        };
      }
      let rosterMember:
        | ReturnType<typeof options.runtime.agentRoster.get>
        | undefined;
      let channelWear:
        | { readonly workspaceId: string; readonly title: string }
        | undefined;
      if (memberId) {
        const workspaceId =
          workspaceIdArg ||
          canvasWorkspaceIdForSession(
            options.runtime,
            options.parentSessionId,
          );
        rosterMember = options.runtime.agentRoster.get(workspaceId, memberId);
        if (!rosterMember) {
          const home = options.runtime.agentRoster.findHome(memberId);
          if (home && home.scope === "workspace" && home.rosterWorkspaceId !== workspaceId) {
            return {
              content:
                `subagent: member_id "${memberId}" is workspace-scoped on canvas ${home.rosterWorkspaceId} ` +
                `(not visible here). Open that workspace, or re-import with team_import scope=global.`,
              isError: true,
            };
          }
          return {
            content: `subagent: unknown member_id "${memberId}" (team_list first)`,
            isError: true,
          };
        }
        if (!rosterMember.ready) {
          return {
            content:
              `subagent: member_id "${memberId}" is not ready — parent must team_ready after pack env prep`,
            isError: true,
          };
        }
        prompt = `${liveMemberPlaybook(options.runtime, workspaceId, rosterMember).trim()}\n\nTASK:\n${promptBare}`;
        if (spawnRole === undefined && rosterMember.role !== "default") {
          spawnRole = rosterMember.role;
        }
        // Member surface wins over parent badge when caller did not pin agent_preset.
        if (!agentPresetArg) {
          createAttach.agentPreset = effectiveMemberBasePreset(rosterMember);
        }
      } else if (channelIdArg) {
        const wearProblem = wearableChannelProblem(
          options.runtime,
          channelIdArg,
        );
        if (wearProblem) {
          return { content: `subagent: ${wearProblem}`, isError: true };
        }
        const deploy = readChannelDeploy(
          resolveHarnessHome(options.runtime),
          channelIdArg,
        )!;
        const row = options.runtime.workspaces.get(channelIdArg);
        channelWear = {
          workspaceId: channelIdArg,
          title: row?.title?.trim() || deploy.title || channelIdArg,
        };
        // Wear surface badge; never move membership onto the desk.
        if (!agentPresetArg) {
          createAttach.agentPreset = toolSurfaceProfile(
            deploy.toolSurface,
          ).preferPreset;
        }
      }
      const memberSpawn = memberId ? { memberId } : {};
      const channelSpawn = channelWear
        ? { channelWorkspaceId: channelWear.workspaceId }
        : {};
      const schemaCoerce = coerceOutputSchema(a.output_schema);
      if (schemaCoerce.error) {
        return {
          content: `subagent: ${schemaCoerce.error}`,
          isError: true,
        };
      }
      const outputSchema: OutputSchemaObject | undefined = schemaCoerce.schema;
      const runtimeKind = parseExternalAgentKind(a.runtime);
      if (runtimeKind === undefined) {
        return {
          content:
            "subagent: runtime must be in-process | acp | app-server | claude-code",
          isError: true,
        };
      }
      if (runtimeKind !== "in-process") {
        // Default continuable; one-shot only when the caller sets false.
        const background = a.run_in_background !== false;
        // Prefer explicit workspace_id / cwd (IM → coding WS); else parent cwd.
        const externalCwd =
          (workspaceIdArg
            ? options.runtime.workspaces.get(workspaceIdArg)?.path
            : undefined) ||
          cwdArg ||
          resolveSessionCwd(options.runtime, options.parentSessionId);
        if (background && !supportsExternalContinuable(runtimeKind)) {
          return {
            content:
              "subagent: run_in_background is not supported for claude-code (print); use acp or app-server",
            isError: true,
          };
        }
        if (a.worktree === true) {
          // Worktree handling lives in the in-process branch below; silently
          // dropping the flag would have the child edit the parent's own
          // checkout while the caller believed it was isolated.
          return {
            content:
              "subagent: worktree is only supported for runtime=in-process " +
              "(an external runtime owns its own working directory).",
            isError: true,
          };
        }
        const childRoute = predictChildModelSelection(
          options.runtime,
          options.parentSessionId,
          {
            ...(typeof a.provider === "string" ? { provider: a.provider } : {}),
            ...(typeof a.model === "string" ? { model: a.model } : {}),
            ...(typeof a.reasoning_effort === "string"
              ? { reasoningEffort: a.reasoning_effort }
              : {}),
          },
        );
        const capProblem = modelSessionCapProblem(options.runtime, childRoute, {
          ...(createAttach.agentPreset
            ? { agentPreset: createAttach.agentPreset }
            : {}),
        });
        if (capProblem) {
          return { content: `subagent: ${capProblem}`, isError: true };
        }
        try {
          const product = parseExternalAgentProduct(
            options.runtime.settingsNamespaces.view("external-agent").value,
          );
          if (background && supportsExternalContinuable(runtimeKind)) {
            const label =
              String(a.description ?? "").trim() ||
              String(a.task_name ?? "").trim() ||
              `external-${runtimeKind}`;
            const created = await dispatchFaceMethod(
              options.runtime,
              "session.create",
              `tool-sa-ext-${Date.now()}`,
              {
                parentSessionId: options.parentSessionId,
                label,
                mode: "continuable",
                ...memberSpawn,
                ...channelSpawn,
                ...createAttach,
                ...childRouteCreatePin(childRoute),
                ...(spawnRole && spawnRole !== "default"
                  ? { role: spawnRole }
                  : {}),
              },
            );
            if (!created.result.ok) {
              return {
                content: `subagent create failed: ${formatToolError(created.result.error)}`,
                isError: true,
              };
            }
            const childId = String(
              (created.result.value as { sessionId: string }).sessionId,
            );
            const modelPin = await applySubagentModelOverride(options.runtime, {
              parentSessionId: options.parentSessionId,
              childSessionId: childId,
              ...(typeof a.provider === "string" ? { provider: a.provider } : {}),
              ...(typeof a.model === "string" ? { model: a.model } : {}),
              ...(typeof a.reasoning_effort === "string"
                ? { reasoningEffort: a.reasoning_effort }
                : {}),
              // An ACP / app-server / claude-code child runs on ITS OWN CLI
              // config; a Face-side pin cannot reach it. Recording one anyway
              // made `/status` and `list_agents` report a route the subprocess
              // never used, so the record is skipped rather than faked.
              skipExternal: true,
            });
            if (!modelPin.ok) {
              await discardUnstartedChild(options.runtime, childId);
              return { content: modelPin.message, isError: true };
            }
            const taskTitle =
              String(a.task_name ?? "").trim() || label;
            const taskIdConflictMsg = taskIdConflict(
              options.runtime,
              String(a.task_id ?? "").trim() || undefined,
            );
            if (taskIdConflictMsg) {
              await discardUnstartedChild(options.runtime, childId);
              return { content: taskIdConflictMsg, isError: true };
            }
            const task = options.runtime.agentTeamTasks.open({
              parentSessionId: options.parentSessionId,
              title: taskTitle,
              childSessionId: childId,
              ...(spawnRole && spawnRole !== "default"
                ? { role: spawnRole }
                : {}),
              ...(String(a.task_id ?? "").trim()
                ? { taskId: String(a.task_id).trim() }
                : {}),
            });
            if (outputSchema) {
              options.runtime.agentTeamTasks.setOutputSchema(
                task.id,
                outputSchema,
              );
            }
            await startExternalContinuable({
              runtime: options.runtime,
              faceSessionId: childId,
              kind: runtimeKind,
              cwd: externalCwd,
              prompt,
              background: true,
              ...(signal ? { signal } : {}),
              ...(options.externalEnv ? { env: options.externalEnv } : {}),
              ...(product ? { product } : {}),
              ...(options.externalSpawn
                ? { spawnImpl: options.externalSpawn }
                : {}),
            });
            return {
              content: [
                `Started background external subagent \`${childId}\` (${label} · ${runtimeKind}).`,
                `task ${task.id}` +
                  (spawnRole && spawnRole !== "default"
                    ? ` · role ${spawnRole}`
                    : ""),
                `route: external (${runtimeKind}) · child CLI owns the model`,
                childResumeHint(childId),
              ].join("\n"),
            };
          }
          const result = await runExternalAgentTurn({
            kind: runtimeKind,
            cwd: externalCwd,
            prompt,
            ...(signal ? { signal } : {}),
            ...(options.externalEnv ? { env: options.externalEnv } : {}),
            ...(product ? { product } : {}),
            ...(options.externalSpawn
              ? { spawnImpl: options.externalSpawn }
              : {}),
          });
          return {
            content:
              `[external:${result.kind}]\n${result.text}\n` +
              `route: external (${result.kind}) · child CLI owns the model`,
          };
        } catch (err) {
          const msg =
            err instanceof ExternalAgentError
              ? err.message
              : err instanceof Error
                ? err.message
                : String(err);
          return { content: `subagent external: ${msg}`, isError: true };
        }
      }
      const childRoute = predictChildModelSelection(
        options.runtime,
        options.parentSessionId,
        {
          ...(typeof a.provider === "string" ? { provider: a.provider } : {}),
          ...(typeof a.model === "string" ? { model: a.model } : {}),
          ...(typeof a.reasoning_effort === "string"
            ? { reasoningEffort: a.reasoning_effort }
            : {}),
        },
      );
      const capProblem = modelSessionCapProblem(options.runtime, childRoute, {
        ...(createAttach.agentPreset
          ? { agentPreset: createAttach.agentPreset }
          : {}),
      });
      if (capProblem) {
        return { content: `subagent: ${capProblem}`, isError: true };
      }
      // Default continuable; one-shot only when the caller sets false.
      const background = a.run_in_background !== false;
      const inherit = a.inherit_context === true;
      const label =
        String(a.description ?? "").trim() ||
        String(a.task_name ?? "").trim() ||
        channelWear?.title ||
        (background ? "subagent" : "subagent-task");
      const linkMode = background ? "continuable" : "one-shot";
      const parentCwd =
        (workspaceIdArg
          ? options.runtime.workspaces.get(workspaceIdArg)?.path
          : undefined) ||
        cwdArg ||
        resolveSessionCwd(options.runtime, options.parentSessionId);
      const taskTitle = String(a.task_name ?? "").trim() || label;
      const taskIdHint = String(a.task_id ?? "").trim() || undefined;
      // Before anything is allocated: reusing a task_id another child owns
      // must not leave a worktree or a session behind.
      const taskIdError = taskIdConflict(options.runtime, taskIdHint);
      if (taskIdError) {
        return { content: taskIdError, isError: true };
      }
      let isolated: SubagentWorktree | null = null;
      let managedLease: ManagedWorktreeLease | null = null;
      let worktreeSkip = "";
      if (a.worktree === true) {
        if (worktreeSkippedForRemote(options.runtime.remoteExecution)) {
          worktreeSkip = "worktree skipped: not a local terminal";
        } else {
          managedLease =
            options.runtime.managedWorktrees.allocate({
              parentCwd,
              parentSessionId: options.parentSessionId,
            }) ?? null;
          if (managedLease) {
            isolated = {
              path: managedLease.path,
              branch: managedLease.branch,
              repoRoot: managedLease.repoRoot,
              baseCommit: managedLease.baseCommit,
            };
          } else {
            // Fall back to one-shot create when the registry path fails.
            isolated = createSubagentWorktree(parentCwd);
            if (!isolated) {
              worktreeSkip =
                "worktree skipped: not a git repository or worktree add failed";
            }
          }
        }
      }
      let taskBody = prompt;
      if (outputSchema) {
        taskBody = appendOutputContract(taskBody, outputSchema);
      }
      taskBody = isolated
        ? `${taskBody}\n\n${worktreeContextNote(isolated)}`
        : taskBody;

      const openTask = (childSessionId: string) => {
        const task = options.runtime.agentTeamTasks.open({
          parentSessionId: options.parentSessionId,
          title: taskTitle,
          childSessionId,
          ...(spawnRole && spawnRole !== "default" ? { role: spawnRole } : {}),
          ...(taskIdHint ? { taskId: taskIdHint } : {}),
        });
        if (outputSchema) {
          options.runtime.agentTeamTasks.setOutputSchema(task.id, outputSchema);
        }
        if (managedLease) {
          options.runtime.managedWorktrees.bind(managedLease.id, {
            childSessionId,
            teamTaskId: task.id,
          });
          options.runtime.agentTeamTasks.bindWorktree(task.id, {
            path: managedLease.path,
            branch: managedLease.branch,
            id: managedLease.id,
          });
        } else if (isolated) {
          options.runtime.agentTeamTasks.bindWorktree(task.id, {
            path: isolated.path,
            branch: isolated.branch,
          });
        }
        return task;
      };

      const reclaimIsolated = (keep: boolean): string => {
        if (worktreeSkip) return worktreeSkip;
        if (!isolated) return "";
        if (keep) {
          return `[worktree] ${isolated.path}\nbranch ${isolated.branch}\nleft in place (child still running)`;
        }
        if (managedLease) {
          return formatWorktreeResult(
            options.runtime.managedWorktrees.reclaim(managedLease.id) ??
              finalizeSubagentWorktree(isolated),
          );
        }
        return formatWorktreeResult(finalizeSubagentWorktree(isolated));
      };

      const dropIsolated = (): void => {
        if (!isolated) return;
        if (managedLease) {
          options.runtime.managedWorktrees.reclaim(managedLease.id);
        } else {
          finalizeSubagentWorktree(isolated);
        }
      };

      /**
       * Codex `spawn_guard.rs` (RAII): a half-made spawn is torn down on
       * EVERY exit path, including an unexpected throw. Explicit
       * `discardUnstartedChild` calls cover the known failure branches; this
       * flag + finally is the backstop for anything they miss.
       */
      let started = false;
      const discardIfUnstarted = async (): Promise<void> => {
        if (started || !childId) return;
        started = true;
        dropIsolated();
        await discardUnstartedChild(options.runtime, childId);
      };

      let childId: string;
      /** Fork seed size — bounds the root-evidence slice below. */
      let seedCut = 0;
      if (inherit) {
        // A transport reject (not an RpcResult error) here would strand the
        // worktree lease allocated above; catch keeps the cleanup total.
        let forked;
        try {
          forked = await dispatchFaceMethod(
            options.runtime,
            "session.fork",
            `tool-sa-fork-${Date.now()}`,
            {
              sessionId: options.parentSessionId,
              linkMode,
              label,
              ...(spawnRole && spawnRole !== "default"
                ? { role: spawnRole }
                : {}),
            },
          );
        } catch {
          dropIsolated();
          return {
            content: "subagent seed failed: fork request errored",
            isError: true,
          };
        }
        if (!forked.result.ok) {
          // No completed turn yet — fall back to a fresh child (DSH fork omits seed).
          if (forked.result.error.code === "fork-unavailable") {
            const created = await dispatchFaceMethod(
              options.runtime,
              "session.create",
              `tool-sa-${Date.now()}`,
              {
                parentSessionId: options.parentSessionId,
                label,
                mode: linkMode,
                ...memberSpawn,
                ...channelSpawn,
                ...createAttach,
                ...childRouteCreatePin(childRoute),
                ...(spawnRole && spawnRole !== "default"
                  ? { role: spawnRole }
                  : {}),
              },
            );
            if (!created.result.ok) {
              dropIsolated();
              return {
                content: `subagent create failed: ${formatToolError(created.result.error)}`,
                isError: true,
              };
            }
            childId = String(
              (created.result.value as { sessionId: string }).sessionId,
            );
          } else {
            dropIsolated();
            return {
              content: `subagent seed failed: ${formatToolError(forked.result.error)}`,
              isError: true,
            };
          }
        } else {
          childId = String(
            (forked.result.value as { sessionId: string }).sessionId,
          );
          // Durable seed boundary: every answer read of this child must
          // slice from here, or the parent's last reply reads as its answer.
          seedCut = Number(
            (forked.result.value as { eventCount?: number }).eventCount ?? 0,
          );
          options.runtime.subagents.setSeedEventCount(childId, seedCut);
          if (channelWear) {
            options.runtime.subagents.setChannelWorkspaceId(
              childId,
              channelWear.workspaceId,
            );
          }
          if (rosterMember) {
            options.runtime.subagents.setMemberId(childId, rosterMember.id);
          }
          if (createAttach.agentPreset) {
            pinSessionAgentPreset(
              options.runtime,
              childId,
              createAttach.agentPreset,
            );
            void Promise.resolve(
              options.runtime.invalidateAgent?.(childId, { force: true }),
            ).catch(() => undefined);
          }
        }
      } else {
        const created = await dispatchFaceMethod(
          options.runtime,
          "session.create",
          `tool-sa-${Date.now()}`,
          {
            parentSessionId: options.parentSessionId,
            label,
            mode: linkMode,
            ...memberSpawn,
            ...channelSpawn,
            ...createAttach,
            ...childRouteCreatePin(childRoute),
            ...(spawnRole && spawnRole !== "default"
              ? { role: spawnRole }
              : {}),
          },
        );
        if (!created.result.ok) {
          dropIsolated();
          return {
            content: `subagent create failed: ${formatToolError(created.result.error)}`,
            isError: true,
          };
        }
        childId = String(
          (created.result.value as { sessionId: string }).sessionId,
        );
      }
      const modelPin = await applySubagentModelOverride(options.runtime, {
        parentSessionId: options.parentSessionId,
        childSessionId: childId,
        ...(typeof a.provider === "string" ? { provider: a.provider } : {}),
        ...(typeof a.model === "string" ? { model: a.model } : {}),
        ...(typeof a.reasoning_effort === "string"
          ? { reasoningEffort: a.reasoning_effort }
          : {}),
      });
      if (!modelPin.ok) {
        await discardIfUnstarted();
        return { content: modelPin.message, isError: true };
      }
      const spawnCwd = isolated?.path ?? parentCwd;
      let packHome: string | undefined;
      let packMaterials: string | undefined;
      let packInventoryLines: readonly string[] | undefined;
      if (isolated) {
        options.runtime.sessionCwds.set(childId, isolated.path);
        // Confirm the checkout still exists (DSH working-directory ensure);
        // failure must not abort spawn — next resolveAgent can recover.
        await ensureSessionWorkingDirectory(options.runtime, childId).catch(
          () => undefined,
        );
        // Worktree bind must win over any mid-build with the parent cwd
        // (`force`). Swallow so the prompt below still decides spawn fate.
        await Promise.resolve(
          options.runtime.invalidateAgent?.(childId, { force: true }),
        ).catch(() => undefined);
      } else if (rosterMember?.kind === "advanced") {
        // 公文包 (briefcase) only — session cwd stays parent workspace.
        const rosterWs =
          rosterMember.scope === "global"
            ? GLOBAL_ROSTER_ID
            : canvasWorkspaceIdForSession(
                options.runtime,
                options.parentSessionId,
              );
        const packOpts = {
          rosterWorkspaceId: rosterWs,
          memberId: rosterMember.id,
          ...(options.runtime.agentRoster.home
            ? { productHome: options.runtime.agentRoster.home }
            : {}),
        };
        packHome = resolveMemberPackHome(packOpts);
        packMaterials = resolveMemberPackMaterialsDir(packOpts);
        const inv = listMemberPackInventory(packOpts);
        if (inv) packInventoryLines = formatMemberPackInventoryLines(inv);
      }
      const childPrompt = applySubagentSpawnPreamble({
        prompt: taskBody,
        parentSessionId: options.parentSessionId,
        childSessionId: childId,
        mode: linkMode,
        label,
        ...(spawnRole ? { role: spawnRole } : {}),
        inheritContext: inherit,
        cwd: spawnCwd,
        isolatedWorktree: isolated !== null,
        ...(packHome ? { packHome } : {}),
        ...(packMaterials ? { packMaterials } : {}),
        ...(packInventoryLines ? { packInventoryLines } : {}),
        ...(rosterMember
          ? { memberId: rosterMember.id, inject: rosterMember.inject }
          : {}),
        ...((): {
          permissionInherit?: string;
          parentToolSurface?: string;
        } => {
          const parentEvents = readSessionEvents(
            options.runtime.store,
            options.parentSessionId,
          );
          const sandbox = effectiveSandboxMode(parentEvents);
          const pathMode = pathAccessModeFromSandbox(sandbox);
          const permission =
            permissionSelectFromEvents(parentEvents).currentValue;
          const approval = effectiveApprovalPolicy(parentEvents);
          return {
            permissionInherit: `${permission} (path=${pathMode}) · approval=${approval}`,
            parentToolSurface: effectiveSessionAgentPreset(
              options.runtime,
              options.parentSessionId,
            ),
          };
        })(),
        // The human's own asks: a child that only sees the parent's paraphrase
        // drifts from what was actually authorized (Codex
        // `control/user_authorization.rs`). A forked child already carries
        // these in its seeded transcript, so only add them beyond the cut.
        ...((): { userAuthorization?: string } => {
          const block = rootUserAuthorizationBlock({
            parentEvents: readSessionEvents(
              options.runtime.store,
              options.parentSessionId,
            ),
            ...(seedCut > 0 ? { sinceEventCount: seedCut } : {}),
          });
          return block ? { userAuthorization: block } : {};
        })(),
      });
      const task = openTask(childId);
      const worktreeLine = reclaimIsolated;
      // A transport-level reject (not an RpcResult error) must not leak the
      // child: the catch backstop tears the half-made spawn down.
      let prompted: Awaited<ReturnType<typeof dispatchFaceMethod>>;
      try {
        prompted = await dispatchFaceMethod(
          options.runtime,
          "session.prompt",
          `tool-sa-p-${childId}`,
          {
            sessionId: childId,
            mode: "queue",
            // First long message = 委派方 speech (经理 / nested 干员), not 老板.
            seatChannel: "parent",
            fromSessionId: options.parentSessionId,
            content: [{ type: "text", text: childPrompt }],
          },
        );
      } catch (err) {
        await discardIfUnstarted();
        const extra = worktreeLine(false);
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [`subagent prompt failed: ${message}`, extra]
            .filter(Boolean)
            .join("\n"),
          isError: true,
        };
      }
      if (!prompted.result.ok) {
        await discardIfUnstarted();
        const extra = worktreeLine(false);
        return {
          content: [`subagent prompt failed: ${formatToolError(prompted.result.error)}`, extra]
            .filter(Boolean)
            .join("\n"),
          isError: true,
        };
      }
      // Spawn accepted — the child is no longer a half-made shell.
      started = true;
      const outsideJob = outsideWorkspaceJobNotice(spawnCwd, prompt);
      if (background) {
        return {
          content: [
            `Started background subagent \`${childId}\` (${label}).`,
            `task ${task.id}` +
              (spawnRole && spawnRole !== "default" ? ` · role ${spawnRole}` : ""),
            inherit
              ? "Seeded with this session's completed turns (open turn excluded)."
              : undefined,
            outputSchema
              ? "OUTPUT CONTRACT attached; result will be schema-checked on idle."
              : undefined,
            childRouteReceipt(options.runtime, childId),
            childResumeHint(childId),
            worktreeLine(true) || undefined,
            outsideJob,
          ]
            .filter(Boolean)
            .join("\n"),
        };
      }
      let waitOutcome: "ok" | "yielded";
      try {
        waitOutcome = await waitDrainIdle(
          options.runtime,
          childId,
          signal,
          foregroundWaitMs,
          options.parentSessionId,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const timedOut = /timed out waiting/i.test(message);
        // The worker is its own session. A wait timeout or a parent abort
        // must not cancel it; a later idle still delivers the answer (inline
        // or spill) as a user message.
        const stillRunning = isChildSessionActive(options.runtime, childId);
        // One-shot children skip idle completion notices. If the wait ends
        // while the worker is still live, promote so a later settle still
        // steers into the parent (matches the comment below + background).
        if (stillRunning) {
          options.runtime.subagents.promoteToContinuable(childId);
        }
        const owned = childOwnedEvents(options.runtime, childId);
        const salvaged = lastAssistantBodyText(owned);
        const retrying = timedOut
          ? lastModelRetryNotice(owned)
          : undefined;
        options.runtime.agentTeamTasks.complete(task.id, {
          ok: false,
          preview: message,
        });
        // Keep the worktree while the child is still live — reclaiming here
        // would yank the cwd out from under an independent worker. Matches
        // the background-spawn path (`worktreeLine(true)`).
        const extra = worktreeLine(stillRunning);
        // Answers ship only via parent steer handoff — tool result stays status-only.
        // Still-running timeout = soft-detach (not isError): same as wait_agent
        // budget end / yielded — models must not start list_agents poll loops.
        const salvageLead = stillRunning
          ? `${message}; child still running — result will arrive as a steer handoff when it settles.`
          : salvaged
            ? `${message}; child finished before the wait expired — result will arrive as a steer handoff.`
            : `subagent failed: ${message}`;
        return {
          content: [
            salvageLead,
            timedOut || stillRunning ? childResumeHint(childId) : undefined,
            retrying,
            extra,
          ]
            .filter(Boolean)
            .join("\n"),
          ...(stillRunning ? {} : { isError: true }),
        };
      }
      if (waitOutcome === "yielded") {
        // Soft-detach: same posture as timeout while the child is still live.
        const stillRunning = isChildSessionActive(options.runtime, childId);
        if (stillRunning) {
          options.runtime.subagents.promoteToContinuable(childId);
        }
        options.runtime.agentTeamTasks.complete(task.id, {
          ok: false,
          preview: "wait detached",
        });
        const extra = worktreeLine(stillRunning);
        return {
          content: [
            stillRunning
              ? `Wait detached; child \`${childId}\` kept running — result arrives as a steer handoff when it settles.`
              : `Wait detached; child \`${childId}\` already idle — see steer handoff for answer.`,
            stillRunning ? childResumeHint(childId) : undefined,
            extra || undefined,
          ]
            .filter(Boolean)
            .join("\n"),
        };
      }
      const all = readSessionEvents(options.runtime.store, childId);
      // Never return seeded parent assistant text as the child's result.
      const link = options.runtime.subagents.getByChild(childId);
      const readOwned = () =>
        subagentOwnedEvents(
          link,
          readSessionEvents(options.runtime.store, childId),
        );
      let owned = subagentOwnedEvents(link, all);
      let text = lastAssistantBodyText(owned);
      let schemaValid: boolean | undefined;
      let schemaErrors: readonly string[] | undefined;
      if (outputSchema) {
        // An empty body cannot satisfy the contract either: a silent skip
        // would hand the parent `ok: true` with an unvalidated (missing)
        // answer, so treat "no text" as one more schema failure.
        let checked = text
          ? validateOutputAgainstSchema(text, outputSchema)
          : { valid: false as const, errors: ["child produced no assistant text"] };
        if (!checked.valid) {
          const retry = await dispatchFaceMethod(
            options.runtime,
            "session.prompt",
            `tool-sa-schema-${childId}`,
            {
              sessionId: childId,
              mode: "queue",
              seatChannel: "parent",
              fromSessionId: options.parentSessionId,
              content: [
                {
                  type: "text",
                  text: buildOutputSchemaRetryMessage(checked.errors),
                },
              ],
            },
          );
          if (retry.result.ok) {
            try {
              const retryWait = await waitDrainIdle(
                options.runtime,
                childId,
                signal,
                FOREGROUND_WAIT_MS,
                options.parentSessionId,
              );
              if (
                retryWait === "yielded" &&
                isChildSessionActive(options.runtime, childId)
              ) {
                options.runtime.subagents.promoteToContinuable(childId);
              }
            } catch {
              // Keep the first answer, but promote so a later settle still
              // steers if the schema-retry turn outlives this wait.
              if (isChildSessionActive(options.runtime, childId)) {
                options.runtime.subagents.promoteToContinuable(childId);
              }
            }
            owned = readOwned();
            text = lastAssistantBodyText(owned) || text;
            checked = text
              ? validateOutputAgainstSchema(text, outputSchema)
              : { valid: false as const, errors: ["child produced no assistant text"] };
          }
        }
        schemaValid = checked.valid;
        schemaErrors = checked.errors;
      }
      options.runtime.agentTeamTasks.complete(task.id, {
        // An unvalidated answer is not a successful delegation: the task
        // board must not read `completed` when the contract was skipped.
        ok: schemaValid !== false,
        ...(text ? { preview: text } : {}),
        ...(schemaValid !== undefined ? { schemaValid } : {}),
        ...(schemaErrors && schemaErrors.length > 0
          ? { schemaErrors }
          : {}),
      });
      // Schema-retry wait can time out while the child is still live; do not
      // reclaim the worktree out from under it.
      const extra = worktreeLine(
        isChildSessionActive(options.runtime, childId),
      );
      if (!text) {
        return {
          content: [
            `(subagent ${childId} finished with no assistant text)`,
            childRouteReceipt(options.runtime, childId),
            extra,
            outsideJob,
          ]
            .filter(Boolean)
            .join("\n"),
        };
      }
      const schemaLine =
        schemaValid === undefined
          ? undefined
          : schemaValid
            ? "schema_valid=true"
            : `schema_valid=false\n${(schemaErrors ?? []).map((e) => `- ${e}`).join("\n")}`;
      return {
        content: [
          `subagent ${childId} settled — answer delivered via steer handoff (not duplicated here).`,
          schemaLine,
          childRouteReceipt(options.runtime, childId),
          extra,
          outsideJob,
        ]
          .filter(Boolean)
          .join("\n"),
        ...(schemaValid === false ? { isError: true } : {}),
      };
    },
  };
}

function createListAgentsTool(
  options: BindSubagentToolsOptions,
): ToolDefinition {
  return {
    name: "list_agents",
    description: "List direct child subagents of this session.",
    dynamicSchema: () => ({
      description: listAgentsDescription(
        sessionToolContext(options.runtime, options.parentSessionId).kind,
      ),
    }),
    parameters: { type: "object", properties: {} },
    isConcurrencySafe: () => true,
    async execute() {
      const listed = await dispatchFaceMethod(
        options.runtime,
        "subagent.list",
        `tool-sa-list-${Date.now()}`,
        { parentSessionId: options.parentSessionId },
      );
      if (!listed.result.ok) {
        return {
          content: formatToolError(listed.result.error),
          isError: true,
        };
      }
      const value = listed.result.value as {
        entries?: Array<{
          kind?: string;
          id?: string;
          label?: string;
          mode?: string;
          activity?: string;
          reason?: string;
          model?: string;
        }>;
      };
      const entries = value.entries ?? [];
      const quota = resolveSubagentQuota(
        options.runtime,
        options.parentSessionId,
      );
      // Parent's own pending admits (steer/queue). This was the only signal
      // The old analytics tool carried this and nothing else that this tool
      // lacked; quota, per-child state, route and inbox are already above.
      const parentPending = listPendingAdmits(
        readSessionEvents(options.runtime.store, options.parentSessionId),
        options.parentSessionId,
      );
      let parentQueued = 0;
      let parentSteer = 0;
      for (const admit of parentPending) {
        if (admit.delivery === "steer") parentSteer += 1;
        else parentQueued += 1;
      }
      const header =
        (quota.maxActive > 0
          ? `quota ${quota.provider}/${quota.model} sessions ${quota.active}/${quota.maxActive}` +
            ` · slots_free ${quota.slotsFree}`
          : "quota off (subagents disabled by this session's badge)") +
        ` · delegated ${quota.delegated}` +
        (quota.depth > 0 ? ` · lineage_depth ${quota.depth}` : "") +
        ` · parent_inbox queue=${parentQueued} steer=${parentSteer}`;
      if (!entries.length) {
        return { content: `${header}\n(no subagents)` };
      }
      const lines = entries.map((e) => {
        if (e.kind === "diagnostic") {
          return `${e.id ?? "?"}\tdiagnostic\t${e.reason ?? "unavailable"}`;
        }
        const id = e.id ?? "?";
        const label = e.label ?? "subagent";
        const mode = e.mode ?? "?";
        const activity = e.activity ?? "idle";
        const inbox =
          id !== "?"
            ? childInboxCounts(options.runtime, id)
            : { queued: 0, steering: 0 };
        const route = e.model ? `\t${e.model}` : "";
        // `idle` alone reads the same for a child that finished and one the
        // parent's wait budget cut off; the outcome line is what separates
        // "delivered" from "killed".
        const outcome =
          id === "?" || e.kind === "diagnostic"
            ? ""
            : `\t${formatChildOutcome(
                readSessionEvents(options.runtime.store, id),
              )}`;
        return `${id}\t${label}\t${mode}\t${activity}${route}${outcome}\tq=${inbox.queued}\tsteer=${inbox.steering}`;
      });
      return { content: [header, ...lines].join("\n") };
    },
  };
}

function createSendMessageTool(
  options: BindSubagentToolsOptions,
): ToolDefinition {
  return {
    name: "send_message",
    description: "Follow up a continuable child subagent. Default delivery=steer.",
    dynamicSchema: () => ({
      description: sendMessageDescription(),
    }),
    parameters: {
      type: "object",
      properties: {
        agent_id: {
          type: "string",
          description: "Child session id from subagent / list_agents.",
        },
        message: { type: "string", description: "Follow-up text for the child." },
        delivery: {
          type: "string",
          description: "steer (default) or queue.",
        },
        provider: {
          type: "string",
          description:
            "Optional route repin before the prompt; defaults to the child's current provider.",
        },
        model: {
          type: "string",
          description:
            "Optional model repin before the prompt; needs provider unless the child is pinned.",
        },
        reasoning_effort: {
          type: "string",
          description:
            "Optional thinking level for the repinned route (keeps provider/model when alone).",
        },
      },
      required: ["agent_id", "message"],
    },
    async execute(args) {
      const a = args as {
        agent_id?: string
        message?: string
        delivery?: string
        provider?: unknown
        model?: unknown
        reasoning_effort?: unknown
      }
      const childId = String(a.agent_id ?? "").trim();
      const message = String(a.message ?? "").trim();
      if (!childId || !message) {
        return {
          content: "send_message requires agent_id and message",
          isError: true,
        };
      }
      const delivery =
        a.delivery === "queue" || a.delivery === "steer" ? a.delivery : "steer";
      // Repin first: a refused pin must send nothing (the caller believed the
      // child moved; delivering on the old quota is exactly the waste to avoid).
      const pin = await pinChildRoute(options.runtime, {
        parentSessionId: options.parentSessionId,
        childSessionId: childId,
        ...routeArgsFrom(a),
      });
      if (!pin.ok) return { content: pin.message, isError: true };
      const prompted = await dispatchFaceMethod(
        options.runtime,
        "subagent.prompt",
        `tool-sa-sm-${childId}`,
        {
          parentSessionId: options.parentSessionId,
          childSessionId: childId,
          mode: "continuable",
          delivery,
          content: [{ type: "text", text: message }],
        },
      );
      if (!prompted.result.ok) {
        const err = prompted.result.error;
        return {
          content: formatToolError(err),
          isError: true,
        };
      }
      // Task-board resume is owned by `subagent.prompt` (the SoT for every
      // delivery route); calling it again here double-bumped the revision.
      return {
        content: [
          `sent to ${childId} (${delivery})`,
          formatPinnedRouteReceipt(childId, pin),
        ].join("\n"),
      };
    },
  };
}

function createTeamGraphTool(
  options: BindSubagentToolsOptions,
): ToolDefinition {
  return {
    name: "team_graph",
    description:
      "Inspect or edit the Agent Teams collaboration graph (delegates + peer).",
    dynamicSchema: () => ({
      description: teamGraphDescription(),
    }),
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          description:
            "view | neighbors | link | unlink | role | remove | announce (default view).",
        },
        from: { type: "string", description: "Edge source session id (link/unlink)." },
        to: { type: "string", description: "Edge target session id (link/unlink)." },
        node_id: {
          type: "string",
          description: "Node session id (neighbors / role / remove).",
        },
        label: { type: "string", description: "Optional peer edge label (link)." },
        role: {
          type: "string",
          description: "delegator | worker | observer; omit to clear override.",
        },
        kind: {
          type: "string",
          description: "neighbors filter: delegates | peer (default any).",
        },
        message: {
          type: "string",
          description: "Announce body (announce).",
        },
        delivery: {
          type: "string",
          description: "announce delivery: steer (default) or queue.",
        },
      },
    },
    isConcurrencySafe: () => true,
    async execute(args) {
      const a = args as {
        action?: string;
        from?: string;
        to?: string;
        node_id?: string;
        label?: string;
        role?: string;
        kind?: string;
        message?: string;
        delivery?: string;
      };
      const action = String(a.action ?? "view").trim().toLowerCase() || "view";
      const graph = options.runtime.agentTeams;
      const root = options.parentSessionId;

      if (action === "link") {
        const from = String(a.from ?? "").trim();
        const to = String(a.to ?? "").trim();
        if (!from || !to) {
          return { content: "team_graph link requires from and to", isError: true };
        }
        const laneProblem = refuseCrossAgentHomeLane(options.runtime, from, to);
        if (laneProblem) {
          return { content: `team_graph link: ${laneProblem}`, isError: true };
        }
        const edge = graph.linkPeers(from, to, a.label);
        if (!edge) {
          return { content: "team_graph link failed (empty or self)", isError: true };
        }
        return {
          content: `linked peer ${edge.from} ↔ ${edge.to}${
            edge.label ? ` (${edge.label})` : ""
          }`,
        };
      }

      if (action === "unlink") {
        const from = String(a.from ?? "").trim();
        const to = String(a.to ?? "").trim();
        if (!from || !to) {
          return {
            content: "team_graph unlink requires from and to",
            isError: true,
          };
        }
        const ok = graph.unlinkPeers(from, to);
        return {
          content: ok
            ? `unlinked peer ${from} ↔ ${to}`
            : `no peer edge between ${from} and ${to}`,
          ...(ok ? {} : { isError: true }),
        };
      }

      if (action === "role") {
        const nodeId = String(a.node_id ?? "").trim();
        if (!nodeId) {
          return { content: "team_graph role requires node_id", isError: true };
        }
        const raw = a.role === undefined || a.role === null ? undefined : String(a.role).trim();
        const role =
          raw === undefined || raw === ""
            ? undefined
            : isAgentTeamRole(raw)
              ? raw
              : undefined;
        if (raw && !role) {
          return {
            content: "role must be delegator | worker | observer (or omit to clear)",
            isError: true,
          };
        }
        const effective = graph.setRole(nodeId, role);
        return {
          content: `role ${nodeId} → ${effective ?? "?"}${
            role === undefined ? " (derived)" : " (override)"
          }`,
        };
      }

      if (action === "remove") {
        const nodeId = String(a.node_id ?? "").trim();
        if (!nodeId) {
          return { content: "team_graph remove requires node_id", isError: true };
        }
        const ok = graph.removeNode(nodeId);
        return {
          content: ok
            ? `removed peer links / role for ${nodeId}`
            : `nothing to remove for ${nodeId}`,
          ...(ok ? {} : { isError: true }),
        };
      }

      if (action === "neighbors") {
        const nodeId = String(a.node_id ?? root).trim();
        const kindRaw = String(a.kind ?? "").trim().toLowerCase();
        const kind: AgentTeamEdgeKind | undefined =
          kindRaw === "delegates" || kindRaw === "peer" ? kindRaw : undefined;
        const hops = graph.neighbors(nodeId, kind);
        if (!hops.length) {
          return {
            content: `${nodeId}\t(no neighbors${kind ? ` kind=${kind}` : ""})`,
          };
        }
        const lines = hops.map(
          (h) =>
            `${h.id}\t${h.kind}\t${h.direction}${h.label ? `\t${h.label}` : ""}`,
        );
        return { content: [`${nodeId} neighbors:`, ...lines].join("\n") };
      }

      if (action === "announce") {
        const message = String(a.message ?? "").trim();
        if (!message) {
          return {
            content: "team_graph announce requires message",
            isError: true,
          };
        }
        const delivery =
          a.delivery === "queue" || a.delivery === "steer"
            ? a.delivery
            : "steer";
        const peers = graph.neighbors(root, "peer");
        if (!peers.length) {
          return { content: "no peer neighbors to announce to", isError: true };
        }
        const results: string[] = [];
        for (const peer of peers) {
          const prompted = await dispatchFaceMethod(
            options.runtime,
            "subagent.prompt",
            `tool-sa-ann-${peer.id}`,
            {
              parentSessionId: root,
              childSessionId: peer.id,
              mode: "continuable",
              delivery,
              content: [{ type: "text", text: message }],
            },
          );
          if (!prompted.result.ok) {
            results.push(`${peer.id}\tfail\t${formatToolError(prompted.result.error)}`);
            continue;
          }
          results.push(`${peer.id}\tok\t${delivery}`);
        }
        return {
          content: [`announce → ${peers.length} peer(s):`, ...results].join(
            "\n",
          ),
        };
      }

      if (action !== "view") {
        return {
          content:
            "action must be view | neighbors | link | unlink | role | remove | announce",
          isError: true,
        };
      }

      const view = graph.view(root);
      if (!view.nodes.length) {
        return { content: "(empty team graph)" };
      }
      // Settings maxDepth clamps how deep delegates appear in view (root=0).
      const maxDepth = readWorkspaceDiscoverySettings(
        options.runtime,
      ).maxDepth;
      const nodes = view.nodes.filter(
        (n) => n.depth === undefined || n.depth <= maxDepth,
      );
      const visible = new Set(nodes.map((n) => n.id));
      visible.add(root);
      const edges = view.edges.filter(
        (e) => visible.has(e.from) && visible.has(e.to),
      );
      const nodeLines = nodes.map((n) => {
        const bits = [
          n.role ?? "?",
          n.depth !== undefined ? `d=${n.depth}` : undefined,
        ].filter(Boolean);
        return `N\t${n.id}\t${n.label}\t${bits.join(" · ")}`;
      });
      const edgeLines = edges.map(
        (e) =>
          `E\t${e.kind}\t${e.from}\t${e.to}${e.label ? `\t${e.label}` : ""}`,
      );
      const clipped = view.nodes.length - nodes.length;
      return {
        content: [
          `team graph ${nodes.length}n/${edges.length}e` +
            (clipped > 0
              ? ` (maxDepth=${maxDepth}, clipped ${clipped})`
              : ""),
          ...nodeLines,
          ...edgeLines,
        ].join("\n"),
      };
    },
  };
}

function createFollowupTaskTool(
  options: BindSubagentToolsOptions,
): ToolDefinition {
  return {
    name: "followup_task",
    description:
      "Give an existing continuable subagent a new task and wake a turn (steer).",
    dynamicSchema: () => ({
      description: followupTaskDescription(),
    }),
    parameters: {
      type: "object",
      properties: {
        agent_id: {
          type: "string",
          description: "Child session id from subagent / list_agents.",
        },
        message: {
          type: "string",
          description: "New task text for the child (triggers a turn).",
        },
        provider: {
          type: "string",
          description:
            "Optional route repin before the turn; defaults to the child's current provider.",
        },
        model: {
          type: "string",
          description:
            "Optional model repin before the turn; needs provider unless the child is pinned.",
        },
        reasoning_effort: {
          type: "string",
          description:
            "Optional thinking level for the repinned route (keeps provider/model when alone).",
        },
      },
      required: ["agent_id", "message"],
    },
    async execute(args) {
      const a = args as {
        agent_id?: string;
        message?: string;
        provider?: unknown;
        model?: unknown;
        reasoning_effort?: unknown;
      };
      const childId = String(a.agent_id ?? "").trim();
      const message = String(a.message ?? "").trim();
      if (!childId || !message) {
        return {
          content: "followup_task requires agent_id and message",
          isError: true,
        };
      }
      // Repin first: an out-of-quota child must not be woken on the dead
      // route — that is the whole "manager rescues the child" flow.
      const pin = await pinChildRoute(options.runtime, {
        parentSessionId: options.parentSessionId,
        childSessionId: childId,
        ...routeArgsFrom(a),
      });
      if (!pin.ok) return { content: pin.message, isError: true };
      const prompted = await dispatchFaceMethod(
        options.runtime,
        "subagent.prompt",
        `tool-sa-fu-${childId}`,
        {
          parentSessionId: options.parentSessionId,
          childSessionId: childId,
          mode: "continuable",
          delivery: "steer",
          content: [{ type: "text", text: message }],
        },
      );
      if (!prompted.result.ok) {
        const err = prompted.result.error;
        return {
          content: formatToolError(err),
          isError: true,
        };
      }
      return {
        content: [
          `followup_task sent to ${childId} (steer)`,
          formatPinnedRouteReceipt(childId, pin),
        ].join("\n"),
      };
    },
  };
}

/** Total output lines for `list_models` — the catalog can hold hundreds of routes. */
const LIST_MODELS_MAX_LINES = 80;

/**
 * Parent repairs a child's route: the escape hatch when the child's model ran
 * out of quota mid-task. Hot switch — the next model request uses it.
 */
function createSetAgentModelTool(
  options: BindSubagentToolsOptions,
): ToolDefinition {
  return {
    name: "set_agent_model",
    description:
      "Repin a child subagent's provider / model / reasoning effort (own children only).",
    dynamicSchema: () => ({
      description: setAgentModelDescription(),
    }),
    parameters: {
      type: "object",
      properties: {
        agent_id: {
          type: "string",
          description: "Child session id from subagent / list_agents.",
        },
        provider: {
          type: "string",
          description: "Provider id; omit to keep the child's current provider.",
        },
        model: {
          type: "string",
          description: "Model id; omit to keep the child's current model.",
        },
        reasoning_effort: {
          type: "string",
          description:
            "Thinking level id; omit to keep the child's current effort.",
        },
      },
      required: ["agent_id"],
    },
    async execute(args) {
      const a = args as {
        agent_id?: unknown;
        provider?: unknown;
        model?: unknown;
        reasoning_effort?: unknown;
      };
      const childId = String(a.agent_id ?? "").trim();
      if (!childId) {
        return { content: "set_agent_model requires agent_id", isError: true };
      }
      const route = routeArgsFrom(a);
      if (!route.provider && !route.model && !route.reasoningEffort) {
        return {
          content:
            "set_agent_model: pass at least one of provider / model / reasoning_effort " +
            "(list_models shows routable pairs, efforts and free slots)",
          isError: true,
        };
      }
      const pin = await pinChildRoute(options.runtime, {
        parentSessionId: options.parentSessionId,
        childSessionId: childId,
        ...route,
      });
      if (!pin.ok) return { content: pin.message, isError: true };
      return {
        content: [
          formatPinnedRouteReceipt(childId, pin),
          "applies to the child's next model request — a live turn is not interrupted",
        ].join("\n"),
      };
    },
  };
}

/** Compact routable catalog: pick a child route (+ effort) and read slot use. */
function createListModelsTool(
  options: BindSubagentToolsOptions,
): ToolDefinition {
  return {
    name: "list_models",
    description:
      "List routable models with efforts and live session slots (read-only).",
    dynamicSchema: () => ({
      description: listModelsDescription(),
    }),
    parameters: { type: "object", properties: {} },
    isConcurrencySafe: () => true,
    async execute() {
      const runtime = options.runtime;
      const here = resolveSessionModelSelection(
        runtime,
        options.parentSessionId,
      );
      const { groups } = buildFaceModelCatalog(runtime);
      const total = groups.reduce((n, group) => n + group.models.length, 0);
      const header = [
        `models ${total}`,
        ...(here.provider && here.model ? [`here ${routeLabel(here)}`] : []),
      ].join(" · ");
      if (total === 0) {
        return {
          content:
            `${header}\n` +
            "(no routable models — add a provider in Settings → Models, then retry)",
        };
      }
      // 1 header line is always shown; a truncated tail line ("… N more")
      // eats one more, so the whole reply never exceeds the line budget.
      const rowBudget = LIST_MODELS_MAX_LINES - 1;
      const truncated = total > rowBudget;
      const rowCap = truncated ? rowBudget - 1 : rowBudget;
      const rows: string[] = [];
      outer: for (const group of groups) {
        for (const entry of group.models) {
          if (rows.length >= rowCap) break outer;
          const bits: string[] = [];
          const efforts = entry.reasoning?.efforts.map((effort) => effort.id);
          if (efforts && efforts.length > 0) {
            bits.push(`efforts: ${efforts.join("|")}`);
          }
          const defaultEffort = entry.reasoning?.defaultEffort;
          if (defaultEffort) bits.push(`default ${defaultEffort}`);
          const quota = resolveModelSessionQuota(runtime, {
            provider: group.id,
            model: entry.id,
          });
          bits.push(`slots ${quota.using}/${quota.max}`);
          if (here.provider === group.id && here.model === entry.id) {
            bits.push("here");
          }
          rows.push(`- ${group.id}/${entry.id}  ${bits.join("  ")}`);
        }
      }
      const lines = [header, ...rows];
      if (total > rows.length) lines.push(`… ${total - rows.length} more`);
      return { content: lines.join("\n") };
    },
  };
}

function parseWaitTargets(args: {
  targets?: unknown;
  agent_id?: unknown;
}): string[] {
  const out: string[] = [];
  const push = (raw: unknown) => {
    const id = String(raw ?? "").trim();
    if (id && !out.includes(id)) out.push(id);
  };
  if (Array.isArray(args.targets)) {
    for (const t of args.targets) push(t);
  } else if (typeof args.targets === "string" && args.targets.trim()) {
    for (const part of args.targets.split(/[\s,]+/)) push(part);
  }
  push(args.agent_id);
  return out;
}

function createWaitAgentTool(
  options: BindSubagentToolsOptions,
): ToolDefinition {
  return {
    name: "wait_agent",
    description:
      "Wait until listed children are idle; UI 停止等待 / steer soft-detaches.",
    dynamicSchema: () => ({
      description: waitAgentDescription(),
    }),
    parameters: {
      type: "object",
      properties: {
        targets: {
          type: "array",
          description: "Child session ids to wait on (from subagent / list_agents).",
          items: { type: "string" },
        },
        agent_id: {
          type: "string",
          description: "Convenience single-target alias of targets=[agent_id].",
        },
        timeout_ms: {
          type: "number",
          description: `Max wait in ms (default ${WAIT_AGENT_DEFAULT_MS}; max ${FOREGROUND_WAIT_MS}).`,
        },
      },
    },
    // Safe to overlap with other reads; wait itself is the barrier for answers.
    isConcurrencySafe: () => true,
    presentCall: (args) => {
      const a = args as { targets?: unknown; agent_id?: unknown };
      const targets = parseWaitTargets(a);
      const who =
        targets.length === 0
          ? "children"
          : targets.length === 1
            ? targets[0]!
            : `${targets.length} children`;
      return {
        card: "generic",
        title: `Waiting · ${who}`,
        kind: "search",
        rawInput: args,
        content: [
          {
            type: "text",
            text: "停止等待 detaches · Stop cancels the turn",
          },
        ],
      };
    },
    async execute(args, signal) {
      const a = args as {
        targets?: unknown;
        agent_id?: unknown;
        timeout_ms?: unknown;
      };
      const targets = parseWaitTargets(a);
      if (!targets.length) {
        return {
          content: "wait_agent requires targets or agent_id",
          isError: true,
        };
      }
      let timeoutMs = WAIT_AGENT_DEFAULT_MS;
      if (typeof a.timeout_ms === "number" && Number.isFinite(a.timeout_ms)) {
        timeoutMs = Math.min(
          FOREGROUND_WAIT_MS,
          Math.max(WAIT_AGENT_MIN_MS, Math.floor(a.timeout_ms)),
        );
      }
      for (const childId of targets) {
        const link = options.runtime.subagents.getByChild(childId);
        if (
          !link ||
          link.parentSessionId !== options.parentSessionId ||
          link.mode === "fork"
        ) {
          return {
            content: `wait_agent: ${childId} is not a delegated child of this session`,
            isError: true,
          };
        }
      }
      const attachment = options.runtime.waitYield.attach(
        options.parentSessionId,
        {
          kind: "wait_agent",
          label: targets.length === 1 ? targets[0] : `${targets.length} children`,
        },
      );
      const deadline = Date.now() + timeoutMs;
      const stillRunning = () =>
        targets.some((id) => isChildSessionActive(options.runtime, id));
      const promoteLiveTargets = () => {
        for (const childId of targets) {
          if (isChildSessionActive(options.runtime, childId)) {
            options.runtime.subagents.promoteToContinuable(childId);
          }
        }
      };
      const statusLines = (header: string): string[] => {
        const lines: string[] = [header];
        for (const childId of targets) {
          const running = isChildSessionActive(options.runtime, childId);
          const inbox = childInboxCounts(options.runtime, childId);
          lines.push(
            [
              childId,
              running ? "running" : "idle",
              `q=${inbox.queued}`,
              `steer=${inbox.steering}`,
              running
                ? "(still running — answer via steer handoff when idle)"
                : "(idle — see steer handoff for answer)",
            ].join("\t"),
          );
        }
        return lines;
      };
      const softDetach = () => {
        promoteLiveTargets();
        return {
          content: statusLines(
            "wait_agent detached (children kept running — answer via steer handoff)",
          ).join("\n"),
        };
      };
      const softDetachBudget = (budgetMs: number) => {
        promoteLiveTargets();
        return {
          content: statusLines(
            `wait_agent wait budget ended after ${budgetMs}ms (children kept running — answer via steer handoff)`,
          ).join("\n"),
        };
      };
      const pendingSteer = () =>
        sessionHasPendingSteer(options.runtime.store, options.parentSessionId);
      try {
        while (stillRunning()) {
          if (signal?.aborted) {
            // Parent Stop must not strand one-shot children without a later
            // completion notice — same promote as the timeout path.
            promoteLiveTargets();
            throw new DOMException("aborted", "AbortError");
          }
          if (attachment.signal.aborted || pendingSteer()) {
            return softDetach();
          }
          if (Date.now() > deadline) break;
          const remaining = Math.max(0, deadline - Date.now());
          const slice = Math.min(POLL_MS * 20, remaining);
          const merged = mergeWaitSignals(signal, attachment.signal);
          const activeOnes = targets.filter((id) =>
            isChildSessionActive(options.runtime, id),
          );
          if (
            activeOnes.length === 1 &&
            options.runtime.drain.run &&
            !options.runtime.externalAgents.isAttached(activeOnes[0]!)
          ) {
            try {
              const run = options.runtime.drain.run.bind(options.runtime.drain);
              const id = activeOnes[0]!;
              await raceDrainRunSlice({
                run: () => run(id),
                sliceMs: Math.max(POLL_MS, slice),
                ...(merged ? { signal: merged } : {}),
              });
            } catch (err) {
              if (
                shouldSoftYieldWait({
                  yieldSignal: attachment.signal,
                  turnSignal: signal,
                  err,
                  pendingSteer: pendingSteer(),
                })
              ) {
                return softDetach();
              }
              if (err instanceof Error && err.name === "AbortError") {
                promoteLiveTargets();
                throw err;
              }
              /* keep polling until deadline */
            }
          } else {
            try {
              await waitForSignalOrSlice({
                sliceMs: Math.max(POLL_MS, slice),
                ...(merged ? { signal: merged } : {}),
              });
            } catch (err) {
              if (
                shouldSoftYieldWait({
                  yieldSignal: attachment.signal,
                  turnSignal: signal,
                  err,
                  pendingSteer: pendingSteer(),
                })
              ) {
                return softDetach();
              }
              throw err;
            }
          }
        }
        // Budget exhausted while children are still mid-turn: same posture as
        // UI 「停止等待」 / peer-wait soft-yield — not isError (models otherwise
        // poll list_agents / bash sleep). Answer still arrives via steer handoff.
        if (stillRunning()) {
          return softDetachBudget(timeoutMs);
        }
        // Idle ≠ completed: dispose / abort / error / never-started must not
        // report success (models otherwise treat a dead child as done).
        let failed = false;
        const outcomeBits: string[] = [];
        for (const childId of targets) {
          const childEvents = readSessionEvents(options.runtime.store, childId);
          const outcome = describeChildOutcome(childEvents);
          outcomeBits.push(
            `${childId}: ${formatDescribedChildOutcome(outcome)}`,
          );
          if (
            outcome.kind === "aborted" ||
            outcome.kind === "error" ||
            outcome.kind === "interrupted" ||
            outcome.kind === "none" ||
            outcome.kind === "blocked"
          ) {
            failed = true;
          }
        }
        return {
          content: [
            ...statusLines(
              failed
                ? `wait_agent ended without a completed turn`
                : `wait_agent completed (${timeoutMs}ms budget)`,
            ),
            ...outcomeBits,
          ].join("\n"),
          ...(failed ? { isError: true } : {}),
        };
      } finally {
        attachment.dispose();
      }
    },
  };
}

async function interruptChildAgent(
  options: BindSubagentToolsOptions,
  childId: string,
  takeover: boolean,
  rpcPrefix: string,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }> {
  const stopped = await dispatchFaceMethod(
    options.runtime,
    "subagent.interrupt",
    `${rpcPrefix}-int-${childId}`,
    {
      parentSessionId: options.parentSessionId,
      childSessionId: childId,
      mode: "continuable",
      ...(takeover ? { takeover: true, reason: "takeover" } : { reason: "parent" }),
    },
  );
  if (!stopped.result.ok) {
    // one-shot children: fall back to session.cancel. Notify first so the
    // cancel's default user cause does not overwrite this parent/takeover reason.
    options.runtime.notifyOwnedSubagentStopped(
      childId,
      takeover ? "takeover" : "parent",
    );
    const cancelled = await dispatchFaceMethod(
      options.runtime,
      "session.cancel",
      `${rpcPrefix}-can-${childId}`,
      { sessionId: childId },
    );
    if (!cancelled.result.ok) {
      return { ok: false, message: formatToolError(stopped.result.error) };
    }
  }
  if (takeover) {
    options.runtime.agentTeamTasks.markTakeover(childId);
  }
  return { ok: true };
}

function createInterruptAgentTool(
  options: BindSubagentToolsOptions,
): ToolDefinition {
  return {
    name: "interrupt_agent",
    description: "Interrupt a running child subagent by session id.",
    dynamicSchema: () => ({
      description: interruptAgentDescription(),
    }),
    parameters: {
      type: "object",
      properties: {
        agent_id: {
          type: "string",
          description: "Child session id from subagent / list_agents.",
        },
        takeover: {
          type: "boolean",
          description:
            "If true, pause the task board entry and hand the child to a human; parent still gets a takeover notice.",
        },
      },
      required: ["agent_id"],
    },
    async execute(args) {
      const a = args as { agent_id?: string; takeover?: boolean };
      const childId = String(a.agent_id ?? "").trim();
      if (!childId) {
        return { content: "interrupt_agent requires agent_id", isError: true };
      }
      const takeover = a.takeover === true;
      const result = await interruptChildAgent(
        options,
        childId,
        takeover,
        "tool-sa",
      );
      if (!result.ok) {
        return { content: result.message, isError: true };
      }
      return {
        content: takeover
          ? `interrupted ${childId} (human takeover — task paused; parent was notified)`
          : `interrupted ${childId} (parent was notified with progress)`,
      };
    },
  };
}

/**
 * Same stop path as interrupt_agent; status-only tool result (answer via steer).
 */
function createCloseAgentTool(
  options: BindSubagentToolsOptions,
): ToolDefinition {
  return {
    name: "close_agent",
    description:
      "Stop a child; status only — last answer arrives as a steer handoff.",
    dynamicSchema: () => ({
      description: closeAgentDescription(),
    }),
    parameters: {
      type: "object",
      properties: {
        agent_id: {
          type: "string",
          description: "Child session id from subagent / list_agents.",
        },
        takeover: {
          type: "boolean",
          description:
            "If true, pause the task board entry and hand the child to a human.",
        },
      },
      required: ["agent_id"],
    },
    async execute(args) {
      const a = args as { agent_id?: string; takeover?: boolean };
      const childId = String(a.agent_id ?? "").trim();
      if (!childId) {
        return { content: "close_agent requires agent_id", isError: true };
      }
      const takeover = a.takeover === true;
      const result = await interruptChildAgent(
        options,
        childId,
        takeover,
        "tool-sa-close",
      );
      if (!result.ok) {
        return { content: result.message, isError: true };
      }
      const running = isChildSessionActive(options.runtime, childId);
      const outcome = formatChildOutcome(
        readSessionEvents(options.runtime.store, childId),
      );
      return {
        content: [
          takeover
            ? `closed ${childId} (human takeover — task paused)`
            : `closed ${childId}`,
          running ? "activity: still-running (cancel in flight)" : "activity: idle",
          `outcome: ${outcome}`,
          "answer: via steer handoff (not duplicated in this tool result)",
        ].join("\n"),
      };
    },
  };
}

/** Register model-facing subagent tools on a live Agent tool registry. */
export function bindSubagentTools(
  tools: ToolRegistry,
  options: BindSubagentToolsOptions,
): void {
  const outsourceLocale = options.locale === "outsource";
  const suite = [
    createSubagentTool(options),
    createListAgentsTool(options),
    createListModelsTool(options),
    createSendMessageTool(options),
    createSetAgentModelTool(options),
    // Company Agent Teams board — not on foreign-platform outsource desks.
    ...(outsourceLocale ? [] : [createTeamGraphTool(options)]),
    createFollowupTaskTool(options),
    createWaitAgentTool(options),
    createInterruptAgentTool(options),
    createCloseAgentTool(options),
  ];
  for (const tool of suite) {
    if (tools.get(tool.name)) {
      tools.replace(tool);
    } else {
      tools.register(tool);
    }
  }
  if (!outsourceLocale) {
    bindRalphTool(tools, options);
  }
}
