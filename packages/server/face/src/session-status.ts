/**
 * Shared session Status snapshot — Hermes-style single field set for `/status`
 * slash text and the Overview Status tab (`session.status` Face RPC).
 */
import {
  listPendingAdmits,
  readSessionEvents,
  sessionEventCount,
} from "@xrkseek/core-session";
import {
  foldPlanMode,
  isHumanUserMessageSource,
  type UserMessageSource,
} from "@xrkseek/protocol";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { resolvePaintSeatMemberId } from "./agent-home-boundary.js";
import type { FaceRuntime } from "./context.js";
import {
  formatPermissionStatusLabel,
  permissionSelectFromEvents,
} from "./permissions.js";
import { resolveSessionModelSelection } from "./model-catalog.js";
import { resolveSessionCwd } from "./session-cwd.js";
import {
  buildFaceChannelDiscover,
  resolveImGatewayWired,
} from "./process-channels.js";
import type { JobView } from "./adapt/job-view.js";
import type { CostUsageProjection } from "./projections/units/cost-usage.js";
import type {
  ContextTimelineCompactReason,
  ContextTimelineEvent,
  ContextTimelineProjection,
} from "./projections/units/context-timeline.js";
import type { AgentTeamTask } from "./agent-team-tasks.js";
import {
  appearanceLookWire,
  displayMemberName,
  MANAGER_MEMBER_ID,
  parseMemberAppearance,
  SUNFLOWER_MEMBER_ID,
  type AppearanceLookWire,
  type MemberAppearance,
} from "./agent-roster-store.js";
import {
  catalogSeedDisplayLabel,
  sunflowerDisplayLabel,
} from "./catalog-seed-labels.js";
import {
  isLockedFullAccessWorkspaceId,
  XIANGYANG_WORKSPACE_ID,
} from "./xiangyang-workspace.js";
import {
  outsourceSandboxLabel,
  readSeatTitles,
  readUiLocalePreference,
  type SeatTitleLocale,
  type SeatTitles,
} from "./seat-titles.js";
import { resolveChildParentSeat } from "./seat-identity.js";
import {
  dressingFromPresence,
  type PresenceSticker,
} from "./presence-dressing.js";
import {
  channelLeadBallFromPresence,
  channelLeadDisplayLabel,
} from "./channel-lead-dressing.js";
import { isChannelWorkspaceId } from "./channel-workspace.js";
import {
  costMeterGetState,
  costMeterLedgerRevision,
} from "./cost-meter-store.js";
import { resolveSubagentQuota } from "./subagent-tools.js";
import { isChildSessionActive, isTurnRunning } from "./external-agent-runtime.js";
import { effectiveSessionAgentPreset } from "./session-agent-preset.js";
import {
  describeChildOutcome,
  formatDescribedChildOutcome,
  type ChildOutcome,
} from "./adapt/subagent-notice.js";
import {
  readStatusSnapshotCache,
  statusSnapshotRevision,
  writeStatusSnapshotCache,
} from "./status-snapshot-cache.js";
import { readSessionOpener } from "./session-opener.js";
import { canvasWorkspaceIdForSession } from "./canvas-tools.js";

export interface SessionStatusJobRow {
  readonly id: string;
  readonly status: string;
  readonly label?: string;
}

export interface SessionStatusSubagentLive {
  readonly id: string;
  readonly label?: string;
  readonly activity: "running" | "inactive";
  /**
   * How this child's last turn ended. `activity: inactive` is shared by a
   * finished child and one the parent's wait budget cut off — the graph
   * used to paint both as "done".
   */
  readonly outcome?: ChildOutcome;
  readonly mode: string;
  /** Route this child runs on, `provider/model` (same shape `/status` prints). */
  readonly model?: string;
  readonly liveText?: string;
  readonly liveTool?: string;
  /** Child inbox admits waiting as queue (not yet drained). */
  readonly queued?: number;
  /** Child inbox admits waiting as steer. */
  readonly steering?: number;
  /** External runtime kind when this child is ACP / app-server backed. */
  readonly externalKind?: "acp" | "app-server";
  /**
   * `live` = process handle attached; `cold` = sidecar handle only (Host
   * restart / dispose) — follow-up may attempt reopen via thread/resume.
   */
  readonly externalResume?: "live" | "cold";
  /** Roster id when this child was dispatched from Team. */
  readonly memberId?: string;
  /**
   * Child ball look (spawn freeze / roster). Parent Overview paints this so
   * own-child 回传 is visible as a ball without stealing the 委派方 lead.
   */
  readonly look?: AppearanceLookWire;
}

/** Per-model live session cap for Status + model `analytics`. */
export interface SessionStatusSubagentQuota {
  /** Lineage depth (informational; not a hard ceiling). */
  readonly depth: number;
  /** Always 0 — depth is no longer capped. */
  readonly maxDepth: number;
  /** Live sessions on this session's provider/model. */
  readonly active: number;
  /** Cap for that route (default 5). */
  readonly maxActive: number;
  readonly delegated: number;
  readonly slotsFree: number;
  readonly provider?: string;
  readonly model?: string;
}

export interface SessionStatusGraph {
  readonly nodes: readonly {
    readonly id: string;
    readonly label: string;
    readonly role?: string;
    /** Delegation depth from the status session root (0 = root). */
    readonly depth?: number;
    /** Joined from `subagents.live` when the node is a registered child. */
    readonly activity?: "running" | "inactive";
    /**
     * Last-turn fate, same axis as `subagents.live[].outcome`.
     *
     * `live` only lists this session's own descendants, but the board is also
     * opened on a child — there a sibling (or the parent) sits on the graph
     * with no `live` row, so without this axis the board's "missing verdict →
     * done" fallback paints a killed sibling as a completion.
     */
    readonly outcome?: ChildOutcome;
    /** Roster id when this node is a Team-dispatched child. */
    readonly memberId?: string;
    /** Child ball look for board / Overview (omit on root). */
    readonly look?: AppearanceLookWire;
  }[];
  readonly edges: readonly {
    readonly from: string;
    readonly to: string;
    readonly kind: string;
    readonly label?: string;
  }[];
}

export interface SessionStatusCostBuckets {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly reasoning: number;
  readonly cost: number;
}

/** Per-session costUsage totals + model breakdown (Face projection). */
export interface SessionStatusCost extends SessionStatusCostBuckets {
  readonly byModel: Readonly<Record<string, SessionStatusCostBuckets>>;
  readonly byProviderModel: Readonly<Record<string, SessionStatusCostBuckets>>;
}

/** One ranked row for Overview / `/status` (session or ledger). */
export interface SessionStatusCostModelRow {
  readonly key: string;
  readonly input: number;
  readonly output: number;
  readonly cost: number;
}

/**
 * Cross-session cost-meter ledger fold (today / month / total + top models).
 * Same file ledger as `costMeter/getState` · tokenledger — not a second SoT.
 */
export interface SessionStatusBilling {
  readonly todayCost: number;
  readonly monthCost: number;
  readonly totalCost: number;
  readonly todayTokens: number;
  readonly monthTokens: number;
  /** Month window, ranked by cost then tokens (max 8). */
  readonly byModel: readonly SessionStatusCostModelRow[];
  /** Month window `provider:model`, ranked (max 8). */
  readonly byProviderModel: readonly SessionStatusCostModelRow[];
  /** Recent daily points from ledger history (Hermes insights / dsh-wallet). */
  readonly dailyTrend: readonly SessionStatusBillingDay[];
}

/** One day on the billing trend sparkline. */
export interface SessionStatusBillingDay {
  readonly date: string;
  readonly cost: number;
  readonly tokens: number;
}

/**
 * Fleet health for Status (subagents · jobs · channels) — Hermes StatusPage
 * style operator glance, not a separate monitoring product.
 */
export type SessionStatusFleetHealth = "ok" | "warn" | "critical";

export interface SessionStatusFleetAlert {
  readonly id: string;
  readonly severity: "info" | "warn" | "critical";
  readonly message: string;
}

export interface SessionStatusFleet {
  readonly health: SessionStatusFleetHealth;
  readonly runningJobs: number;
  readonly runningSubagents: number;
  readonly slotsFree: number;
  readonly queuedInbox: number;
  readonly channelAlerts: number;
  readonly alerts: readonly SessionStatusFleetAlert[];
}

export interface SessionStatusChannels {
  readonly process: readonly {
    readonly pluginId: string;
    readonly channelId: string;
    readonly displayName?: string;
  }[];
  readonly im: readonly {
    readonly channelId: string;
    readonly displayName: string;
    readonly wired: string;
  }[];
  readonly note: string;
  /** Discover stubs / bridge-only IM that need operator attention. */
  readonly alerts: readonly SessionStatusFleetAlert[];
}

export interface SessionStatusTimeline {
  readonly total: number;
  readonly system: number;
  readonly tools: number;
  readonly user: number;
  readonly inject: number;
  readonly assistant: number;
  readonly tool: number;
  readonly requestCount: number;
  readonly eventCount: number;
  readonly model?: string;
  readonly provider?: string;
  readonly contextWindow?: number;
  /** Distinct inject source labels (kind · form · plugin name). */
  readonly injectSources: readonly string[];
  /** Latest compaction reason when any compaction event exists. */
  readonly lastCompactReason?: ContextTimelineCompactReason;
  /** Latest shadowedTokenCount from compaction (when logged). */
  readonly lastShadowedTokens?: number;
  /** Count of prune events that cite a spill path. */
  readonly spillCount: number;
  /** Count of tool-result prune / spill boundary events. */
  readonly pruneCount: number;
}

/** Soft-budget / overflow stage chain folded from durable timeline events. */
export type SessionStatusCompactionPipeline =
  | "none"
  | "prune"
  | "summary"
  | "prune→summary";

export type SessionStatusCompactionStage = "prune" | "summary";

/**
 * Prune-first then summary observability (DSH-aligned stages on the Status
 * surface — no extra protocol events; folds existing prune + compaction rows).
 */
export interface SessionStatusCompaction {
  /** Last completed stage chain within one turn (or across latest markers). */
  readonly pipeline: SessionStatusCompactionPipeline;
  /** Ordered stages for that last pipeline (empty when `none`). */
  readonly stages: readonly SessionStatusCompactionStage[];
  /**
   * Configured soft-budget strategy (Face `agent-loop.compactionStrategy`).
   * Distinct from last-turn `pipeline` (what actually ran).
   */
  readonly strategy?:
    | "prune-summary"
    | "prune-only"
    | "summary-only"
    | "off";
  readonly lastReason?: ContextTimelineCompactReason;
  readonly lastShadowedTokens?: number;
  readonly pruneCount: number;
  /** Count of `context/compaction` (summary) timeline rows. */
  readonly summaryCount: number;
  readonly spillCount: number;
  /**
   * Recent unique spill files (newest last; capped). Each row may include
   * basename · bytes · head/tail preview when the file is still on disk.
   */
  readonly spillPaths?: readonly SessionStatusSpillEntry[];
  /**
   * Live latch: turn or manual `/compact` holds the agent busy bit
   * (compact and turn are mutually exclusive on the same latch).
   */
  readonly phase: "idle" | "busy";
}

/** One tool-result spill file surfaced on Status / Context browse. */
export interface SessionStatusSpillEntry {
  readonly path: string;
  /** Basename for the overview list. */
  readonly name: string;
  /** On-disk UTF-8 byte length when the file is readable. */
  readonly bytes?: number;
  /** Head/tail peek (capped); absent when the file is missing. */
  readonly preview?: string;
  /** Tool name from the prune/spill timeline row when known. */
  readonly tool?: string;
}

/**
 * Queue vs turn mutual exclusion facts for the Overview Status column.
 * Compact shares the agent latch with the turn — queue still FIFO-accepts.
 */
export interface SessionStatusDelivery {
  readonly turnActive: boolean;
  readonly queued: number;
  readonly steering: number;
  /** True when the drain latch is still held — `/compact` returns busy. */
  readonly compactBlockedByTurn: boolean;
  /** Admits with delivery=queue still land while the latch is held. */
  readonly queueAcceptedWhileBusy: true;
  /** Steer placement only applies while a turn is active. */
  readonly steerRequiresActiveTurn: true;
  /** One-line operator note (slash + Overview). */
  readonly note: string;
}

export interface SessionStatusTeamTask {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly revision: number;
  readonly childSessionId?: string;
  readonly role?: string;
  readonly humanOwned?: boolean;
  readonly schemaValid?: boolean;
  readonly worktreePath?: string;
  readonly worktreeBranch?: string;
  readonly worktreeId?: string;
  /** Managed lease status (`active` · `retained` · `reclaimed` · `lost`) when known. */
  readonly worktreeLeaseStatus?: string;
  /** Truncated completion / failure preview from the task board. */
  readonly resultPreview?: string;
  /**
   * External-agent resume surface for the bound child (`live` process vs
   * `cold` sidecar-only). Same values as `subagents.live[].externalResume`.
   */
  readonly externalResume?: "live" | "cold";
}

/** Structured Status facts shared by slash `/status` and Overview. */
export interface SessionStatusSnapshot {
  readonly sessionId: string;
  readonly badge: string;
  readonly permission: string;
  readonly plan: "on" | "off";
  readonly theme: string;
  readonly model: { readonly provider: string; readonly model: string };
  readonly cwd: string;
  readonly events: number;
  readonly jobs: readonly SessionStatusJobRow[];
  readonly subagents: {
    readonly live: readonly SessionStatusSubagentLive[];
    readonly graph: SessionStatusGraph;
    /** Face agent-loop ∩ badge ceilings + live active count. */
    readonly quota: SessionStatusSubagentQuota;
  };
  /** Agent Teams task board (delivery · result · pause/takeover). */
  readonly teamTasks: readonly SessionStatusTeamTask[];
  readonly cost: SessionStatusCost;
  /** Host-wide ledger fold (cross-session · cross-model). */
  readonly billing: SessionStatusBilling;
  /** Subagent / job / channel health glance. */
  readonly fleet: SessionStatusFleet;
  /**
   * Sticky Overview emotion ball when AI called `presence_set`.
   * Absent → client derives from delivery / fleet activity.
   */
  readonly presence?: {
    readonly emotionId: string;
    readonly tips?: string;
    readonly source: "tool";
    readonly updatedAt: number;
  };
  /** Child ball look. Always set for subagent sessions so Settings 装扮 cannot leak. */
  readonly companionBall?: AppearanceLookWire;
  /** Parent 干员 look when the parent is itself a child; omit → home Settings ball. */
  readonly parentCompanionBall?: AppearanceLookWire;
  /**
   * Immediate parent's sticky Overview (委派方 copy). Child dual-ball reads this
   * so the home seat does not fall back to ambient 待机.
   */
  readonly parentPresence?: {
    readonly emotionId: string;
    readonly tips?: string;
    readonly source: "tool";
    readonly updatedAt: number;
  };
  /**
   * Immediate parent's live beat for the child dual-ball 委派方 seat.
   * Mux `running` can lag Face drain; this is the same latch / descendant
   * walk as the team graph.
   */
  readonly parentDelivery?: {
    readonly turnActive: boolean;
    readonly queued: number;
    readonly steering: number;
    readonly runningSubs: number;
  };
  /**
   * Overview dual-ball. Immediate parent is the 委派方 (root → Settings ball;
   * parent is itself a child → `parentCompanionBall` + `parentLabel`).
   */
  readonly delegate?: {
    readonly parentSessionId: string;
    readonly childLabel: string;
    readonly parentLabel?: string;
    /**
     * Which Settings seat title the UI prefixes onto `childLabel`.
     * Project home → manager; identity agent-home / tool children → agent;
     * 向阳 → sunflower (manager title + sunflower formal);
     * channel sandbox → channel (外包负责人 · desk title).
     */
    readonly childSeat: "manager" | "agent" | "sunflower" | "channel";
    /** Roster id for Overview live nick/look (optional; old Hosts omit). */
    readonly childMemberId?: string;
    /** Roster id of the 委派方 when it is a Team seat (optional). */
    readonly parentMemberId?: string;
    /**
     * N 委派方 (root → … → immediate). UI paints left stack → 1 child.
     * Order: optional `:boss`, collab peers, opener / subagent ancestors;
     * last entry is `parentSessionId` (lead). Cap 4. AI layers may carry `look`.
     * Same roster seat from different sessions is keyed by real `sessionId`.
     */
    readonly parents?: readonly {
      readonly sessionId: string;
      readonly label?: string;
      readonly memberId?: string;
      /** Live look of that session (roster / spawn) — not a hardcoded seat skin. */
      readonly look?: NonNullable<SessionStatusSnapshot["companionBall"]>;
      /**
       * Why this layer is on the left stack.
       * - boss: UI composer (human)
       * - opener: inheritFrom / orch create source session
       * - peer: session collab (mutual)
       * - ancestor: subagent walk mid-chain
       */
      readonly kind?: "boss" | "opener" | "peer" | "ancestor";
      /**
       * Live presence of the source session (same emotion/tips as that
       * session's own Overview ball). Omitted for `:boss`.
       */
      readonly presence?: {
        readonly emotionId: string;
        readonly tips?: string;
        readonly source: "tool";
        readonly updatedAt: number;
      };
      /** Live delivery of the source session (turn / queue / steer / subs). */
      readonly delivery?: {
        readonly turnActive: boolean;
        readonly queued: number;
        readonly steering: number;
        readonly runningSubs: number;
      };
    }[];
  };
  readonly timeline: SessionStatusTimeline;
  /** Prune → summary stage fold + live busy phase. */
  readonly compaction: SessionStatusCompaction;
  /** Queue / steer / turn latch mutual exclusion. */
  readonly delivery: SessionStatusDelivery;
  readonly channels: SessionStatusChannels;
  /** Last curated-memory consolidate (Host pipeline; optional). */
  readonly curatedMemory?: SessionStatusCuratedMemory;
}

/** Host curated-memory consolidate glance (Hermes memory_status-style). */
export interface SessionStatusCuratedMemory {
  readonly sessionId: string;
  readonly at: number;
  readonly phase1Written: number;
  readonly phase2: string;
  readonly phase2Written: number;
  readonly skipped?: string;
  readonly providerKind?: string;
}

function jobRow(view: JobView): SessionStatusJobRow {
  return {
    id: view.id,
    status: view.status,
    ...(view.label ? { label: view.label } : {}),
  };
}

function teamTaskRow(
  task: AgentTeamTask,
  runtime: FaceRuntime,
): SessionStatusTeamTask {
  const lease =
    task.worktreeId !== undefined
      ? runtime.managedWorktrees.get(task.worktreeId)
      : undefined;
  const externalResume = task.childSessionId
    ? runtime.externalAgents.resumeState(task.childSessionId)
    : undefined;
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    revision: task.revision,
    ...(task.childSessionId ? { childSessionId: task.childSessionId } : {}),
    ...(task.role ? { role: task.role } : {}),
    ...(task.humanOwned ? { humanOwned: true } : {}),
    ...(task.schemaValid !== undefined
      ? { schemaValid: task.schemaValid }
      : {}),
    ...(task.worktreePath ? { worktreePath: task.worktreePath } : {}),
    ...(task.worktreeBranch ? { worktreeBranch: task.worktreeBranch } : {}),
    ...(task.worktreeId ? { worktreeId: task.worktreeId } : {}),
    ...(lease?.status ? { worktreeLeaseStatus: lease.status } : {}),
    ...(task.resultPreview ? { resultPreview: task.resultPreview } : {}),
    ...(externalResume ? { externalResume } : {}),
  };
}

const ZERO_BUCKETS: SessionStatusCostBuckets = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: 0,
  cost: 0,
};

function asBuckets(raw: unknown): SessionStatusCostBuckets {
  if (!raw || typeof raw !== "object") return ZERO_BUCKETS;
  const v = raw as Record<string, unknown>;
  const n = (k: string) =>
    typeof v[k] === "number" && Number.isFinite(v[k]) ? (v[k]) : 0;
  return {
    input: n("input"),
    output: n("output"),
    cacheRead: n("cacheRead"),
    cacheWrite: n("cacheWrite"),
    reasoning: n("reasoning"),
    cost: n("cost"),
  };
}

function asBucketMap(
  raw: unknown,
): Record<string, SessionStatusCostBuckets> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, SessionStatusCostBuckets> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key.trim()) continue;
    out[key] = asBuckets(value);
  }
  return out;
}

function dayTokens(buckets: {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
}): number {
  return (
    buckets.input +
    buckets.output +
    buckets.cacheRead +
    buckets.cacheWrite +
    buckets.reasoning
  );
}

/** Rank map rows by cost, then tokens (Hermes insights-style top models). */
export function rankCostModelRows(
  map: Readonly<Record<string, SessionStatusCostBuckets>>,
  limit = 8,
): SessionStatusCostModelRow[] {
  return Object.entries(map)
    .map(([key, b]) => ({
      key,
      input: b.input,
      output: b.output,
      cost: b.cost,
      _tokens: dayTokens(b),
    }))
    .sort(
      (a, b) =>
        b.cost - a.cost ||
        b._tokens - a._tokens ||
        a.key.localeCompare(b.key),
    )
    .slice(0, Math.max(0, limit))
    .map(({ key, input, output, cost }) => ({ key, input, output, cost }));
}

function costFromProjection(
  costRaw: CostUsageProjection | undefined,
): SessionStatusCost {
  return {
    input: costRaw?.input ?? 0,
    output: costRaw?.output ?? 0,
    cacheRead: costRaw?.cacheRead ?? 0,
    cacheWrite: costRaw?.cacheWrite ?? 0,
    reasoning: costRaw?.reasoning ?? 0,
    cost: costRaw?.cost ?? 0,
    byModel: asBucketMap(costRaw?.byModel),
    byProviderModel: asBucketMap(costRaw?.byProviderModel),
  };
}

/** Billing strip folds the whole ledger — memo by mtime across Status rebuilds. */
let billingMem:
  | { readonly rev: string; readonly billing: SessionStatusBilling }
  | undefined;

function billingFromLedger(): SessionStatusBilling {
  try {
    const rev = costMeterLedgerRevision();
    if (billingMem?.rev === rev) return billingMem.billing;
    const state = costMeterGetState();
    const month = state.month;
    const history = [...(state.history ?? [])].sort((a, b) =>
      a.date.localeCompare(b.date),
    );
    const dailyTrend: SessionStatusBillingDay[] = history.slice(-14).map((day) => ({
      date: day.date,
      cost: day.cost,
      tokens: dayTokens(day),
    }));
    const billing: SessionStatusBilling = {
      todayCost: state.today.cost,
      monthCost: month.cost,
      totalCost: state.total.cost,
      todayTokens: dayTokens(state.today),
      monthTokens: dayTokens(month),
      byModel: rankCostModelRows(asBucketMap(month.byModel)),
      byProviderModel: rankCostModelRows(asBucketMap(month.byProviderModel)),
      dailyTrend,
    };
    billingMem = { rev, billing };
    return billing;
  } catch {
    return {
      todayCost: 0,
      monthCost: 0,
      totalCost: 0,
      todayTokens: 0,
      monthTokens: 0,
      byModel: [],
      byProviderModel: [],
      dailyTrend: [],
    };
  }
}

function channelAlertsFromDiscover(channels: {
  readonly process: readonly { readonly channelId: string; readonly displayName?: string }[];
  readonly im: readonly {
    readonly channelId: string;
    readonly displayName: string;
    readonly wired: string;
  }[];
  readonly note: string;
  readonly imGatewayWired?: string;
}): SessionStatusFleetAlert[] {
  const alerts: SessionStatusFleetAlert[] = [];
  const stubIm = channels.im.filter(
    (im) =>
      im.wired === "bridge" ||
      im.wired === "stub" ||
      im.wired === "discover",
  );
  if (stubIm.length > 0) {
    const gateway = channels.imGatewayWired?.trim() || "bridge";
    alerts.push({
      id: "im:discover-stubs",
      severity: "info",
      message: `${stubIm.length} IM Face ids are discover stubs (Host gateway=${gateway}; not native vendor SDKs)`,
    });
  }
  if (channels.process.length === 0 && stubIm.length === channels.im.length) {
    alerts.push({
      id: "channels:empty",
      severity: "info",
      message: "No process channels; IM entries are discover stubs only",
    });
  }
  if (channels.note.trim()) {
    alerts.push({
      id: "channels:note",
      severity: "info",
      message: channels.note.trim().slice(0, 160),
    });
  }
  return alerts.slice(0, 8);
}

function buildFleet(input: {
  readonly jobs: readonly SessionStatusJobRow[];
  readonly live: readonly SessionStatusSubagentLive[];
  readonly quota: SessionStatusSubagentQuota;
  readonly channelAlerts: readonly SessionStatusFleetAlert[];
  readonly turnActive: boolean;
}): SessionStatusFleet {
  const runningJobs = input.jobs.filter((j) => j.status === "running").length;
  const runningSubagents = input.live.filter((s) => s.activity === "running").length;
  const queuedInbox = input.live.reduce(
    (n, s) => n + (s.queued ?? 0) + (s.steering ?? 0),
    0,
  );
  const alerts: SessionStatusFleetAlert[] = [...input.channelAlerts];
  if (input.quota.slotsFree <= 0 && input.quota.maxActive > 0) {
    const route =
      input.quota.provider && input.quota.model
        ? `${input.quota.provider}/${input.quota.model}`
        : "model";
    alerts.unshift({
      id: "fleet:slots",
      severity: "warn",
      message: `${route} session cap full (${input.quota.active}/${input.quota.maxActive})`,
    });
  }
  if (queuedInbox > 0) {
    alerts.unshift({
      id: "fleet:inbox",
      severity: "warn",
      message: `${queuedInbox} child inbox admit(s) waiting (steer/interrupt)`,
    });
  }
  let health: SessionStatusFleetHealth = "ok";
  if (alerts.some((a) => a.severity === "critical")) health = "critical";
  else if (alerts.some((a) => a.severity === "warn")) health = "warn";
  return {
    health,
    runningJobs,
    runningSubagents,
    slotsFree: input.quota.slotsFree,
    queuedInbox,
    channelAlerts: input.channelAlerts.length,
    alerts: alerts.slice(0, 12),
  };
}

function injectSourceLabel(ev: Extract<ContextTimelineEvent, { kind: "inject" }>): string {
  if (ev.name) return `${ev.source ?? ev.form ?? "inject"}:${ev.name}`;
  if (ev.source) return ev.source;
  if (ev.form) return ev.form;
  return "inject";
}

const SPILL_PREVIEW_BUDGET = 480;

/**
 * Peek a spill file for Status/Context browse (basename · bytes · head/tail).
 * Missing files still return a path+name row so the operator can see the locator.
 */
export function peekSpillEntry(
  filePath: string,
  options?: { readonly tool?: string; readonly previewBudget?: number },
): SessionStatusSpillEntry {
  const name = path.basename(filePath) || filePath;
  const tool = options?.tool?.trim();
  const budget = Math.max(80, options?.previewBudget ?? SPILL_PREVIEW_BUDGET);
  try {
    const bytes = statSync(filePath).size;
    const text = readFileSync(filePath, "utf8");
    let preview = text;
    if (Buffer.byteLength(preview, "utf8") > budget) {
      const head = text.slice(0, Math.floor(budget / 3));
      const tail = text.slice(-Math.floor(budget / 3));
      preview = `${head}\n…\n${tail}`;
    }
    preview = preview.trim();
    if (preview.length > 600) preview = `${preview.slice(0, 600)}…`;
    return {
      path: filePath,
      name,
      bytes,
      ...(preview ? { preview } : {}),
      ...(tool ? { tool } : {}),
    };
  } catch {
    return {
      path: filePath,
      name,
      ...(tool ? { tool } : {}),
    };
  }
}

function summarizeTimelineEvents(
  events: readonly ContextTimelineEvent[] | undefined,
): Pick<
  SessionStatusTimeline,
  | "injectSources"
  | "lastCompactReason"
  | "lastShadowedTokens"
  | "spillCount"
  | "pruneCount"
> & {
  readonly summaryCount: number;
  readonly pipeline: SessionStatusCompactionPipeline;
  readonly stages: readonly SessionStatusCompactionStage[];
  readonly spillPaths: readonly SessionStatusSpillEntry[];
} {
  const injectSources: string[] = [];
  const seen = new Set<string>();
  let lastCompactReason: ContextTimelineCompactReason | undefined;
  let lastShadowedTokens: number | undefined;
  let spillCount = 0;
  let pruneCount = 0;
  let summaryCount = 0;
  const spillPathList: SessionStatusSpillEntry[] = [];
  const spillPathSeen = new Set<string>();
  // Per-turn markers for prune-first → summary pairing (DSH soft-budget order).
  const turnPrune = new Set<number>();
  const turnSummary = new Map<number, ContextTimelineCompactReason>();
  let lastStageTurn = -1;
  for (const ev of events ?? []) {
    if (ev.kind === "inject") {
      const label = injectSourceLabel(ev);
      if (!seen.has(label)) {
        seen.add(label);
        injectSources.push(label);
      }
      continue;
    }
    if (ev.kind === "compaction") {
      summaryCount += 1;
      lastCompactReason = ev.reason;
      if (typeof ev.shadowedTokenCount === "number") {
        lastShadowedTokens = ev.shadowedTokenCount;
      }
      turnSummary.set(ev.turn, ev.reason);
      if (ev.turn >= lastStageTurn) lastStageTurn = ev.turn;
      continue;
    }
    if (ev.kind === "prune") {
      pruneCount += 1;
      if (ev.spill) spillCount += 1;
      const filePath =
        typeof ev.spillPath === "string" ? ev.spillPath.trim() : "";
      if (filePath && !spillPathSeen.has(filePath)) {
        spillPathSeen.add(filePath);
        spillPathList.push(
          peekSpillEntry(filePath, {
            ...(ev.tool ? { tool: ev.tool } : {}),
          }),
        );
      }
      turnPrune.add(ev.turn);
      if (ev.turn >= lastStageTurn) lastStageTurn = ev.turn;
    }
  }
  let pipeline: SessionStatusCompactionPipeline = "none";
  const stages: SessionStatusCompactionStage[] = [];
  if (lastStageTurn >= 0) {
    const hadPrune = turnPrune.has(lastStageTurn);
    const hadSummary = turnSummary.has(lastStageTurn);
    if (hadPrune && hadSummary) {
      pipeline = "prune→summary";
      stages.push("prune", "summary");
    } else if (hadPrune) {
      pipeline = "prune";
      stages.push("prune");
    } else if (hadSummary) {
      pipeline = "summary";
      stages.push("summary");
    }
  }
  return {
    injectSources,
    ...(lastCompactReason ? { lastCompactReason } : {}),
    ...(lastShadowedTokens !== undefined
      ? { lastShadowedTokens }
      : {}),
    spillCount,
    pruneCount,
    summaryCount,
    pipeline,
    stages,
    spillPaths: spillPathList.slice(-12),
  };
}

function deliveryNote(input: {
  readonly turnActive: boolean;
  readonly compactBlockedByTurn: boolean;
  readonly queued: number;
  readonly steering: number;
}): string {
  if (input.turnActive) {
    const q =
      input.queued > 0
        ? `queue ${input.queued} waiting`
        : "queue accepts";
    const s =
      input.steering > 0
        ? ` · steer ${input.steering}`
        : " · steer ok while turn runs";
    return `turn active · compact blocked · ${q}${s}`;
  }
  if (input.compactBlockedByTurn) {
    return "idle · drain settling · compact blocked · queue accepts";
  }
  if (input.queued > 0 || input.steering > 0) {
    return `idle · queue ${input.queued} · steer ${input.steering} (steer needs an active turn)`;
  }
  return "idle · queue accepts · compact available when agent idle";
}

function liveLineText(
  events: ReturnType<typeof readSessionEvents>,
): { text?: string; tool?: string } {
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]!;
    if (ev.type === "assistant/chunk") {
      if (ev.kind === "tool-call" && ev.toolName) {
        return { tool: ev.toolName };
      }
      const text = ev.text?.trim();
      if (text) {
        return { text: text.length > 120 ? `${text.slice(0, 120)}…` : text };
      }
      continue;
    }
    if (ev.type === "tool/call") {
      return { tool: ev.call?.name || "tool" };
    }
    if (ev.type === "assistant/message") {
      const content = ev.content as unknown;
      const text =
        typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content
                .map((p: unknown) =>
                  p && typeof p === "object" && "text" in p
                    ? String((p).text)
                    : "",
                )
                .join("")
            : "";
      const trimmed = text.trim();
      if (trimmed) {
        return {
          text: trimmed.length > 120 ? `${trimmed.slice(0, 120)}…` : trimmed,
        };
      }
    }
  }
  return {};
}

/**
 * Child Overview ball. A child with no roster look still gets a default
 * blob/cream (no kit) so the client does not fall back to home Settings
 * (shape / color / 装扮).
 */
type CompanionAppearanceLink = {
  readonly memberId?: string;
  /** Spawn snapshot or roster row — always normalized before wire. */
  readonly appearance?: unknown;
};

const DEFAULT_COMPANION_LOOK: MemberAppearance = {
  shape: "blob",
  color: "cream",
};

/**
 * Boss look from Settings `ui-presence` (plugin costume). Not a roster member —
 * the human operator seat on Overview 委派 pairs.
 */
function bossBallFromPresence(
  user: Record<string, unknown>,
  stickers: readonly PresenceSticker[],
): AppearanceLookWire {
  const dressing = dressingFromPresence(user);
  const shape =
    typeof user.shape === "string" && user.shape ? user.shape : "blob";
  const color =
    typeof user.color === "string" && user.color ? user.color : "cream";
  // Non-empty overlays only — empty strings must not become truthy leftovers.
  // appearanceLookWire drops overlays when a builtin kit owns the slot.
  const overlayHat =
    typeof user.overlayHat === "string" && user.overlayHat.trim()
      ? user.overlayHat
      : undefined;
  const overlayGlasses =
    typeof user.overlayGlasses === "string" && user.overlayGlasses.trim()
      ? user.overlayGlasses
      : undefined;
  const overlayHeld =
    typeof user.overlayHeld === "string" && user.overlayHeld.trim()
      ? user.overlayHeld
      : undefined;
  const bodyColor =
    typeof user.bodyColor === "string" ? user.bodyColor.trim() : "";
  const eyeColor =
    typeof user.eyeColor === "string" ? user.eyeColor.trim() : "";
  return appearanceLookWire(
    {
      shape: shape as never,
      color: color as never,
      ...(bodyColor ? { bodyColor } : {}),
      ...(eyeColor ? { eyeColor } : {}),
      ...(typeof user.size === "number" ? { size: user.size } : {}),
      kitHat: dressing.kitHat,
      kitGlasses: dressing.kitGlasses,
      kitHeld: dressing.kitHeld,
      ...(overlayHat ? { overlayHat } : {}),
      ...(overlayGlasses ? { overlayGlasses } : {}),
      ...(overlayHeld ? { overlayHeld } : {}),
    },
    stickers,
  );
}

type RosterMemberRow = NonNullable<
  ReturnType<FaceRuntime["agentRoster"]["get"]>
>;

function rosterMemberById(
  runtime: FaceRuntime,
  memberId: string,
): RosterMemberRow | undefined {
  const id = memberId.trim();
  if (!id) return undefined;
  const home = runtime.agentRoster.findHome(id);
  return home ? runtime.agentRoster.get(home.rosterWorkspaceId, id) : undefined;
}

function childSeatForMemberId(
  memberId: string,
): "manager" | "agent" {
  // 向日葵 = Xiangyang 经理席对位 — paint with Settings manager title (not a
  // separate wire seat; older clients still accept legacy `sunflower`).
  if (
    memberId === MANAGER_MEMBER_ID
    || memberId === SUNFLOWER_MEMBER_ID
  ) {
    return "manager";
  }
  return "agent";
}

type PresenceLookWire = AppearanceLookWire;

type DelegateParentPaint = NonNullable<
  NonNullable<SessionStatusSnapshot["delegate"]>["parents"]
>[number];

/** Short token so two 经理 seats from different sessions stay distinguishable. */
function shortSessionToken(sessionId: string): string {
  const id = sessionId.trim();
  if (id.length <= 8) return id;
  return id.slice(-8);
}

function withSessionGlance(label: string, sessionId: string): string {
  const short = shortSessionToken(sessionId);
  if (!label.trim()) return short;
  if (label.includes(short)) return label;
  return `${label} · ${short}`;
}

/** True when `maybeChildId` is a real tool child of `parentSessionId`. */
function isDelegatedChildOf(
  runtime: FaceRuntime,
  parentSessionId: string,
  maybeChildId: string,
): boolean {
  const link = runtime.subagents.getByChild(maybeChildId);
  return Boolean(
    link && link.mode !== "fork" && link.parentSessionId === parentSessionId,
  );
}

/**
 * Collab peers for Overview left stack (干员 / peer seats — not tool children).
 * Skip auto-mesh `sibling`. Keep `collab` and other explicit labels.
 * If this seat is itself a tool child, skip its parent hop — that seat is
 * painted by the subagent walk, not as a mutual peer.
 */
function listCollabPeerSessionIds(
  runtime: FaceRuntime,
  sessionId: string,
): string[] {
  const hops = runtime.agentTeams.neighbors(sessionId, "peer");
  const selfChild = runtime.subagents.getByChild(sessionId);
  const selfParentId =
    selfChild && selfChild.mode !== "fork"
      ? selfChild.parentSessionId
      : "";
  const out: string[] = [];
  for (const hop of hops) {
    if (hop.label === "sibling") continue;
    if (!runtime.store.has(hop.id)) continue;
    // Only skip true tool-child edges (harness spawn). Agent-home 干员 peers
    // (测员 / 排障员) stay — 向日葵 has no subagent tools.
    if (isDelegatedChildOf(runtime, sessionId, hop.id)) continue;
    if (selfParentId && hop.id === selfParentId) continue;
    out.push(hop.id);
  }
  return out;
}

/**
 * Look for a real session ball: prefer that session's own spawn/identity
 * appearance, else its office seat roster — never a fixed 经理 skin.
 */
function lookForSourceSession(
  runtime: FaceRuntime,
  sourceSessionId: string,
  dressingStickers: ReturnType<typeof dressingFromPresence>["stickers"],
  seatTitles: SeatTitles,
  uiLocale: SeatTitleLocale,
): {
  /** Always set — omit used to leak Settings 老板 on Overview peeks. */
  readonly look: PresenceLookWire;
  readonly memberId?: string;
  readonly label: string;
} {
  const asChild = runtime.subagents.getByChild(sourceSessionId);
  if (asChild && asChild.mode !== "fork") {
    const seat = resolveChildParentSeat(
      runtime,
      sourceSessionId,
      seatTitles,
      uiLocale,
    );
    const linked =
      typeof asChild.memberId === "string" ? asChild.memberId.trim() : "";
    const wornChannelId = asChild.channelWorkspaceId?.trim() ?? "";
    // Anonymous tool child: its own spawn snapshot only. Never borrow the
    // walked seat member — that painted the dispatcher's 经理 look on the
    // parent's 委派方 stack while the child's own companionBall stayed the
    // default blob (same child, two looks). Anonymous stays unlabeled, same
    // rule as resolveDelegatedChildPaint. Wear → 外包负责人 desk look.
    const memberId = linked;
    const presenceUser = runtime.settingsNamespaces.view("ui-presence")
      .value as Record<string, unknown>;
    // Always paint. Missing appearance → DEFAULT_COMPANION_LOOK (cream blob),
    // never undefined → client Settings 老板.
    const look =
      (wornChannelId
        ? channelLeadBallFromPresence(
            presenceUser,
            wornChannelId,
            dressingStickers,
          )
        : companionBallForMember(
            runtime,
            memberId
              ? {
                  memberId,
                  ...(asChild.appearance ? { appearance: asChild.appearance } : {}),
                }
              : asChild,
            dressingStickers,
          )) ?? appearanceLookWire(DEFAULT_COMPANION_LOOK, dressingStickers);
    const label = wornChannelId
      ? channelLeadDisplayLabel(
          runtime.workspaces.get(wornChannelId)?.title?.trim() ||
            asChild.label?.trim() ||
            "",
          presenceUser,
          wornChannelId,
          outsourceSandboxLabel(seatTitles, uiLocale),
        )
      : asChild.label?.trim() || seat.label?.trim() || seatTitles.agent;
    return {
      look,
      ...(memberId ? { memberId } : {}),
      label,
    };
  }
  const identity = runtime.sessionIdentities.get(sourceSessionId);
  if (identity?.memberId) {
    const look =
      companionBallForMember(
        runtime,
        { memberId: identity.memberId },
        dressingStickers,
      ) ?? appearanceLookWire(DEFAULT_COMPANION_LOOK, dressingStickers);
    const seat = resolveChildParentSeat(
      runtime,
      sourceSessionId,
      seatTitles,
      uiLocale,
    );
    return {
      look,
      memberId: identity.memberId,
      label: seat.label?.trim() || seatTitles.agent,
    };
  }
  const seat = resolveChildParentSeat(
    runtime,
    sourceSessionId,
    seatTitles,
    uiLocale,
  );
  // Office/manager seat without a roster id still gets a ball look — never
  // omit and let Overview paint Settings 老板 on every peek.
  const look =
    companionBallForMember(
      runtime,
      seat.memberId ? { memberId: seat.memberId } : {},
      dressingStickers,
    ) ?? appearanceLookWire(DEFAULT_COMPANION_LOOK, dressingStickers);
  return {
    look,
    ...(seat.memberId ? { memberId: seat.memberId } : {}),
    label: seat.label?.trim() || seatTitles.manager,
  };
}

function paintSessionAsDelegateParent(
  runtime: FaceRuntime,
  peerSessionId: string,
  dressingStickers: ReturnType<typeof dressingFromPresence>["stickers"],
  seatTitles: SeatTitles,
  uiLocale: SeatTitleLocale,
  kind: "opener" | "peer" | "ancestor",
): DelegateParentPaint {
  const painted = lookForSourceSession(
    runtime,
    peerSessionId,
    dressingStickers,
    seatTitles,
    uiLocale,
  );
  return {
    sessionId: peerSessionId,
    label: withSessionGlance(painted.label, peerSessionId),
    ...(painted.memberId ? { memberId: painted.memberId } : {}),
    look: painted.look,
    kind,
  };
}

function pushUniqueParent(
  parents: DelegateParentPaint[],
  row: DelegateParentPaint,
): void {
  if (parents.some((p) => p.sessionId === row.sessionId)) return;
  parents.push(row);
}

/**
 * Cap at 4. Paint order is peek… → lead (last = full-size 委派方).
 * Drop from the front — never the last (lead) entry.
 */
function capDelegateParents(
  parents: DelegateParentPaint[],
): DelegateParentPaint[] {
  const next = [...parents];
  while (next.length > 4) {
    next.shift();
  }
  return next;
}

/** Append 老板 when the human has spoken (order may still reshuffle by bubble). */
function pushBossLead(
  parents: DelegateParentPaint[],
  sessionId: string,
  bossLabel: string,
): void {
  const already = parents.some(
    (p) => p.kind === "boss" || p.sessionId.endsWith(":boss"),
  );
  if (already) return;
  parents.push({
    sessionId: `${sessionId}:boss`,
    label: bossLabel,
    kind: "boss",
  });
}

/**
 * Rank 委派方 keys by durable bubble recency (higher = more recent).
 * Human UI composer → `${sessionId}:boss`; seat / handoff → `fromSessionId`.
 * Own tool-child 回传 counts: after report-back the child ball joins the
 * main session's left 委派方 stack (same as peer / opener speech).
 * Also hydrates {@link FaceRuntime.sessionHumanSpoke} from the log so a
 * restarted Host still pins 老板 after the operator has typed.
 */
function recentBubbleSpeakerRanks(
  runtime: FaceRuntime,
  sessionId: string,
  events: ReturnType<typeof readSessionEvents>,
): Map<string, number> {
  const ranks = new Map<string, number>();
  let tick = 0;
  let sawHuman = false;
  for (const ev of events) {
    if (!ev || typeof ev !== "object") continue;
    if ((ev as { type?: unknown }).type !== "user/message") continue;
    const source = (ev as { source?: UserMessageSource }).source;
    if (isHumanUserMessageSource(source)) {
      sawHuman = true;
      ranks.set(`${sessionId}:boss`, ++tick);
      continue;
    }
    if (!source || typeof source !== "object") continue;
    if (source.kind !== "seat" && source.kind !== "handoff") continue;
    const from =
      typeof source.fromSessionId === "string"
        ? source.fromSessionId.trim()
        : "";
    if (!from || from === sessionId) continue;
    ranks.set(from, ++tick);
  }
  if (sawHuman) runtime.sessionHumanSpoke.add(sessionId);
  return ranks;
}

/**
 * Stable reorder: most recent bubble speaker becomes lead (last).
 * Unranked parents keep relative order ahead of ranked ones with equal ties.
 */
function orderParentsByRecentBubble(
  parents: DelegateParentPaint[],
  ranks: Map<string, number>,
): void {
  if (parents.length < 2 || ranks.size === 0) return;
  const rankOf = (row: DelegateParentPaint): number => {
    if (row.kind === "boss" || row.sessionId.endsWith(":boss")) {
      return ranks.get(row.sessionId) ?? 0;
    }
    return ranks.get(row.sessionId) ?? 0;
  };
  parents.sort((a, b) => rankOf(a) - rankOf(b));
}

/**
 * Office / identity Overview pair.
 * - UI composer → 老板 (Settings mood) is the lead 委派方 when human spoke
 *   (last bubble attribution); AI opener/peers peek behind.
 * - Opened by 经理·向日葵·干员 (distinct seat) → source session is 委派方
 *   (keyed by real source session id) until the human speaks.
 * - Session collab peers → mutual 委派方 (each paints the other).
 */
function paintOfficeDelegatePair(args: {
  readonly runtime: FaceRuntime;
  readonly sessionId: string;
  readonly events: ReturnType<typeof readSessionEvents>;
  readonly identity: { readonly memberId: string } | undefined;
  readonly workspaceId: string | undefined;
  readonly dressingStickers: ReturnType<typeof dressingFromPresence>["stickers"];
  readonly bossBall: PresenceLookWire;
  readonly managerBall: PresenceLookWire | undefined;
  readonly sunflowerBall: PresenceLookWire | undefined;
  readonly managerMember: RosterMemberRow | undefined;
  readonly uiLocale: SeatTitleLocale;
  readonly seatTitles: SeatTitles;
}): {
  companionBall: PresenceLookWire | undefined;
  parentCompanionBall: PresenceLookWire | undefined;
  delegate: NonNullable<SessionStatusSnapshot["delegate"]>;
} {
  const {
    runtime,
    sessionId,
    events,
    identity,
    workspaceId,
    dressingStickers,
    bossBall,
    managerBall,
    sunflowerBall,
    managerMember,
    uiLocale,
    seatTitles,
  } = args;

  let companionBall: PresenceLookWire | undefined;
  let childMemberId: string | undefined;
  let childSeat: "manager" | "agent" | "sunflower" | "channel";
  let childLabel: string;

  const wsKind = workspaceId
    ? runtime.workspaces.get(workspaceId)?.kind
    : undefined;
  const presenceUser = runtime.settingsNamespaces.view("ui-presence")
    .value as Record<string, unknown>;

  if (identity) {
    const identityMember = rosterMemberById(runtime, identity.memberId);
    companionBall = companionBallForMember(
      runtime,
      { memberId: identity.memberId },
      dressingStickers,
    );
    childMemberId = identity.memberId;
    childSeat = childSeatForMemberId(identity.memberId);
    childLabel = paintRosterMemberLabel(
      identity.memberId,
      identityMember,
      uiLocale,
      seatTitles,
      identity.memberId,
    );
  } else if (workspaceId === XIANGYANG_WORKSPACE_ID) {
    companionBall = sunflowerBall;
    childMemberId = SUNFLOWER_MEMBER_ID;
    childSeat = "manager";
    childLabel = sunflowerDisplayLabel(uiLocale);
  } else if (isChannelWorkspaceId(workspaceId, wsKind)) {
    // 外包沙盒: independent 外包负责人 seat — never paint 经理 cream ball.
    const desk = workspaceId
      ? runtime.workspaces.get(workspaceId)?.title?.trim()
      : undefined;
    companionBall = channelLeadBallFromPresence(
      presenceUser,
      workspaceId ?? "",
      dressingStickers,
    );
    childMemberId = undefined;
    childSeat = "channel";
    childLabel = channelLeadDisplayLabel(
      desk || "",
      presenceUser,
      workspaceId ?? "",
      outsourceSandboxLabel(seatTitles, uiLocale),
    );
  } else {
    // No identity bind: one walk covers agent-home bound, UI-fork lineage,
    // anonymous ancestry, and project 经理 — drop the duplicate agent-home branch.
    const walked =
      resolvePaintSeatMemberId(runtime, sessionId)?.trim() ?? "";
    if (walked && walked !== MANAGER_MEMBER_ID) {
      const seatMember = rosterMemberById(runtime, walked);
      companionBall = companionBallForMember(
        runtime,
        { memberId: walked },
        dressingStickers,
      );
      childMemberId = walked;
      childSeat = childSeatForMemberId(walked);
      childLabel = paintRosterMemberLabel(
        walked,
        seatMember,
        uiLocale,
        seatTitles,
        walked,
      );
    } else if (wsKind === "agent-home") {
      companionBall = undefined;
      childMemberId = undefined;
      childSeat = "agent";
      childLabel = seatTitles.agent;
    } else {
      companionBall = managerBall;
      childMemberId = MANAGER_MEMBER_ID;
      childSeat = "manager";
      childLabel = paintRosterMemberLabel(
        MANAGER_MEMBER_ID,
        managerMember,
        uiLocale,
        seatTitles,
        seatTitles.manager,
      );
    }
  }

  const opener = readSessionOpener(runtime, sessionId);
  const openerSourceId = opener?.sourceSessionId ?? "";
  const humanSpoke = runtime.sessionHumanSpoke.has(sessionId);

  const parents: DelegateParentPaint[] = [];
  for (const peerId of listCollabPeerSessionIds(runtime, sessionId)) {
    if (openerSourceId && peerId === openerSourceId) continue;
    pushUniqueParent(
      parents,
      paintSessionAsDelegateParent(
        runtime,
        peerId,
        dressingStickers,
        seatTitles,
        uiLocale,
        "peer",
      ),
    );
  }

  // Opener owns lead when a distinct source session dispatched this seat.
  // Same roster member is fine (经理 A → 经理 B): `sourceSessionId` keeps the
  // two sessions distinguishable — do not drop opener just because memberId
  // matches the child seat (that used to leave only 老板 on B).
  if (openerSourceId && openerSourceId !== sessionId) {
    pushUniqueParent(
      parents,
      paintSessionAsDelegateParent(
        runtime,
        openerSourceId,
        dressingStickers,
        seatTitles,
        uiLocale,
        "opener",
      ),
    );
  }

  // Bubble ranks hydrate humanSpoke from the durable log (Host restart path).
  const bubbleRanks = recentBubbleSpeakerRanks(runtime, sessionId, events);
  const spoke =
    humanSpoke || runtime.sessionHumanSpoke.has(sessionId);
  // Human typed here → always keep 老板 on the left stack (even alone).
  if (spoke) {
    pushBossLead(parents, sessionId, seatTitles.boss);
  }
  // Ranked speakers missing from the stack (own-child 回传, etc.) — paint them.
  for (const fromId of bubbleRanks.keys()) {
    if (fromId.endsWith(":boss")) continue;
    if (parents.some((p) => p.sessionId === fromId)) continue;
    pushUniqueParent(
      parents,
      paintSessionAsDelegateParent(
        runtime,
        fromId,
        dressingStickers,
        seatTitles,
        uiLocale,
        isDelegatedChildOf(runtime, sessionId, fromId) ? "peer" : "opener",
      ),
    );
  }
  orderParentsByRecentBubble(parents, bubbleRanks);

  const capped = capDelegateParents(parents);
  const lead = capped.length > 0 ? capped[capped.length - 1] : undefined;

  if (lead) {
    const leadIsBoss = lead.kind === "boss" || lead.sessionId.endsWith(":boss");
    const leadLook = leadIsBoss
      ? bossBall
      : (lead.look
        ?? (lead.memberId
          ? companionBallForMember(
              runtime,
              { memberId: lead.memberId },
              dressingStickers,
            )
          : undefined));
    return {
      companionBall,
      parentCompanionBall: leadLook ?? bossBall,
      delegate: {
        // Synthetic `:boss` is not a real session — keep the office seat id so
        // Overview `officeBossSeat` and presence mux still resolve.
        parentSessionId: leadIsBoss ? sessionId : lead.sessionId,
        childLabel,
        childSeat,
        ...(childMemberId ? { childMemberId } : {}),
        ...(lead.label ? { parentLabel: lead.label } : {}),
        ...(lead.memberId ? { parentMemberId: lead.memberId } : {}),
        parents: capped,
      },
    };
  }

  // Default / human-joined seat: 老板 is 委派方 (Settings mood).
  return {
    companionBall,
    parentCompanionBall: bossBall,
    delegate: {
      parentSessionId: sessionId,
      childLabel,
      childSeat,
      ...(childMemberId ? { childMemberId } : {}),
    },
  };
}

/** Catalog seed → locale formal（nick）; else live roster formal（nick）. */
function paintRosterMemberLabel(
  memberId: string,
  member: RosterMemberRow | undefined,
  uiLocale: SeatTitleLocale,
  seatTitles: SeatTitles,
  fallbackName: string,
): string {
  return (
    catalogSeedDisplayLabel(memberId, uiLocale, {
      seatTitles,
      ...(member?.nickname ? { nickname: member.nickname } : {}),
    })
    ?? (member
      ? displayMemberName(member.name.trim() || fallbackName, member.nickname)
      : fallbackName)
  );
}

/**
 * Overview dual-ball child caption. Prefer spawn `memberId`; older events omit
 * it and we match the frozen spawn label to the Team panel roster name once.
 */
function resolveDelegatedChildPaint(
  runtime: FaceRuntime,
  sessionId: string,
  childLink: {
    memberId?: string;
    label: string;
    channelWorkspaceId?: string;
  },
  uiLocale: SeatTitleLocale,
  seatTitles: SeatTitles,
): {
  childLabel: string;
  childMemberId: string;
  childSeat: "manager" | "agent" | "channel";
} {
  const wornChannelId = childLink.channelWorkspaceId?.trim() ?? "";
  if (wornChannelId) {
    const presenceUser = runtime.settingsNamespaces.view("ui-presence")
      .value as Record<string, unknown>;
    const desk =
      runtime.workspaces.get(wornChannelId)?.title?.trim() || childLink.label;
    return {
      childLabel: channelLeadDisplayLabel(
        desk,
        presenceUser,
        wornChannelId,
        outsourceSandboxLabel(seatTitles, uiLocale),
      ),
      childMemberId: "",
      childSeat: "channel",
    };
  }
  const linkedId =
    typeof childLink.memberId === "string" ? childLink.memberId.trim() : "";
  let member = linkedId ? rosterMemberById(runtime, linkedId) : undefined;
  let memberId = linkedId;
  if (!member) {
    const spawnLabel = childLink.label?.trim() ?? "";
    if (spawnLabel && spawnLabel !== "untitled") {
      // Canvas for Team panel lookup only — do NOT invent the parent's paint
      // seat as this child's memberId (anonymous mid stays unlabeled).
      const walkForCanvas =
        resolvePaintSeatMemberId(runtime, sessionId)?.trim() ?? "";
      const homeWs = walkForCanvas
        ? runtime.workspaces.findAgentHomeByMember(walkForCanvas)?.workspaceId
        : undefined;
      const canvas =
        runtime.workspaces.workspaceIdOf(sessionId)
        ?? homeWs
        ?? runtime.workspaces.defaultId();
      const hit = runtime.agentRoster
        .listForTeamPanel(canvas)
        .find((row) => row.name.trim() === spawnLabel);
      if (hit) {
        member = hit;
        memberId = hit.id;
      }
    }
  }
  const id = memberId || member?.id || "";
  return {
    childLabel: paintRosterMemberLabel(
      id,
      member,
      uiLocale,
      seatTitles,
      childLink.label,
    ),
    childMemberId: id,
    childSeat: childSeatForMemberId(id),
  };
}

/**
 * Live roster look when `memberId` is set (open subagents / identity sessions
 * follow Team edits). Falls back to the frozen spawn snapshot otherwise.
 * Roster rows already hold {@link MemberAppearance}; spawn snapshots still go
 * through {@link parseMemberAppearance} so new look fields cannot silently
 * drop out of the Status wire the way a hand-picked field list did.
 */
function companionBallForMember(
  runtime: FaceRuntime,
  link: CompanionAppearanceLink | undefined,
  stickers: ReturnType<typeof dressingFromPresence>["stickers"] = [],
): AppearanceLookWire | undefined {
  if (!link) return undefined;
  const memberId = typeof link.memberId === "string" ? link.memberId.trim() : "";
  const member = memberId ? rosterMemberById(runtime, memberId) : undefined;
  if (member?.appearance) {
    return appearanceLookWire(member.appearance, stickers);
  }
  // Link present but no look yet → default blob/cream (blocks Settings kit leak).
  return appearanceLookWire(
    parseMemberAppearance(link.appearance, DEFAULT_COMPANION_LOOK),
    stickers,
  );
}

/** Child / live / graph look — wear desks use 外包负责人, else roster/spawn. */
function companionBallForChildLink(
  runtime: FaceRuntime,
  link:
    | (CompanionAppearanceLink & { readonly channelWorkspaceId?: string })
    | undefined,
  stickers: ReturnType<typeof dressingFromPresence>["stickers"] = [],
  presenceUser?: Record<string, unknown>,
): AppearanceLookWire | undefined {
  if (!link) return undefined;
  const worn = link.channelWorkspaceId?.trim() ?? "";
  if (worn) {
    const user =
      presenceUser ??
      (runtime.settingsNamespaces.view("ui-presence").value as Record<
        string,
        unknown
      >);
    return channelLeadBallFromPresence(user, worn, stickers);
  }
  return companionBallForMember(runtime, link, stickers);
}

/**
 * Build the Status snapshot for one session.
 * Same facts feed `/status` text and Face `session.status`.
 *
 * Soft-poll hits this every few seconds: reuse a revision-keyed cache so a
 * finished multi‑MB session does not re-walk its (and every child's) log on
 * each tick. Live signals (drain · jobs · presence · teams) participate in
 * the revision fingerprint.
 */
export function buildSessionStatusSnapshot(
  runtime: FaceRuntime,
  sessionId: string,
): SessionStatusSnapshot {
  const revision = statusSnapshotRevision(runtime, sessionId);
  const cached = readStatusSnapshotCache(sessionId, revision);
  if (cached !== undefined) return cached;
  const snapshot = buildSessionStatusSnapshotUncached(runtime, sessionId);
  writeStatusSnapshotCache(sessionId, revision, snapshot);
  return snapshot;
}

/** Uncached builder — tests that assert fold freshness can call this directly. */
export function buildSessionStatusSnapshotUncached(
  runtime: FaceRuntime,
  sessionId: string,
): SessionStatusSnapshot {
  const events = readSessionEvents(runtime.store, sessionId);
  const badge = effectiveSessionAgentPreset(runtime, sessionId);
  const earlyWsId = runtime.workspaces.workspaceIdOf(sessionId);
  const earlyWsKind = earlyWsId
    ? runtime.workspaces.get(earlyWsId)?.kind
    : undefined;
  let permission = permissionSelectFromEvents(events).currentValue;
  // Match Host jail: outsource desks never advertise danger-full even when a
  // legacy pin left that preset on the session log.
  if (
    earlyWsId &&
    isChannelWorkspaceId(earlyWsId, earlyWsKind) &&
    !isLockedFullAccessWorkspaceId(earlyWsId) &&
    (permission === "danger-full-access" || permission === "auto")
  ) {
    permission = "workspace-write";
  }
  const plan = foldPlanMode(events) ? "on" : "off";
  const model = resolveSessionModelSelection(runtime, sessionId);
  const cwd = resolveSessionCwd(runtime, sessionId);
  // One dressing parse for the whole Status build (child rows + office balls).
  // Soft-poll hits this path often — do not call dressingFromPresence twice.
  const presenceUserEarly = runtime.settingsNamespaces.view("ui-presence")
    .value as Record<string, unknown>;
  const dressingEarly = dressingFromPresence(presenceUserEarly);

  const jobs = (runtime.jobViewsFor(sessionId) ?? []).map(jobRow);

  // Whole delegated subtree, not just direct children. Walk registry ∪ team
  // graph so live rows / board edges stay complete. Each node's `activity` is
  // **own drain only** (sidebar may still aggregate descendants separately;
  // the Overview graph must not paint an idle parent as running).
  const team = runtime.agentTeams.view(sessionId);
  const latchHeld = runtime.drain.isActive(sessionId);
  const turnActive = isTurnRunning(runtime, sessionId);
  interface DelegatedNode {
    readonly id: string;
    readonly mode: string;
    readonly label?: string;
  }
  const childrenOf = new Map<string, DelegatedNode[]>();
  const addChild = (parent: string, node: DelegatedNode): void => {
    const bucket = childrenOf.get(parent);
    if (bucket === undefined) childrenOf.set(parent, [node]);
    else if (!bucket.some((n) => n.id === node.id)) bucket.push(node);
  };
  // Seed only the reachable subtree via byParent index — never scan every
  // global subagent link (entries()) on soft-poll Status rebuilds.
  const seedParents = new Set<string>([sessionId]);
  for (const edge of team.edges) {
    if (edge.kind !== "delegates") continue;
    seedParents.add(edge.from);
  }
  for (const parent of seedParents) {
    for (const link of runtime.subagents.listDelegated(parent)) {
      addChild(link.parentSessionId, {
        id: link.childSessionId,
        mode: link.mode,
        ...(link.label ? { label: link.label } : {}),
      });
    }
  }
  for (const edge of team.edges) {
    if (edge.kind !== "delegates") continue;
    const known = runtime.subagents.get(edge.from, edge.to);
    const label = known?.label || edge.label;
    addChild(edge.from, {
      id: edge.to,
      mode: known?.mode ?? "delegated",
      ...(label ? { label } : {}),
    });
  }
  const levels: DelegatedNode[][] = [];
  const seen = new Set<string>([sessionId]);
  let frontier = [sessionId];
  while (frontier.length > 0) {
    const level: DelegatedNode[] = [];
    const next: string[] = [];
    for (const id of frontier) {
      // Lazy-fill grandchildren only when the BFS reaches their parent.
      if (!childrenOf.has(id) && !seedParents.has(id)) {
        for (const link of runtime.subagents.listDelegated(id)) {
          addChild(link.parentSessionId, {
            id: link.childSessionId,
            mode: link.mode,
            ...(link.label ? { label: link.label } : {}),
          });
        }
      }
      for (const node of childrenOf.get(id) ?? []) {
        if (seen.has(node.id)) continue;
        seen.add(node.id);
        level.push(node);
        next.push(node.id);
      }
    }
    if (level.length === 0) break;
    levels.push(level);
    frontier = next;
  }
  // `live` lists this session's own descendants. The board may also open on a
  // child (one-shot preview) where parent/siblings share the team graph — walk
  // the whole tree so every node gets an own-drain verdict (no upward bubble).
  const activeOwn = new Set<string>();
  const ordered: string[] = [];
  const walked = new Set<string>([sessionId]);
  const walk = (id: string): void => {
    for (const node of childrenOf.get(id) ?? []) {
      if (walked.has(node.id)) continue;
      walked.add(node.id);
      walk(node.id);
    }
    ordered.push(id);
  };
  walk(sessionId);
  const childIdSet = new Set<string>();
  for (const bucket of childrenOf.values()) {
    for (const node of bucket) childIdSet.add(node.id);
  }
  for (const node of team.nodes) {
    // Skip closed sessions still listed on a stale peer edge — walking them
    // would invent live/outcome rows for nodes the board must not show.
    if (!runtime.store.has(node.id)) continue;
    if (!childIdSet.has(node.id)) walk(node.id);
  }
  for (const id of ordered) {
    if (isChildSessionActive(runtime, id)) activeOwn.add(id);
  }

  // One hydrate per child id for this Status build (live rows + graph share it).
  const childLogCache = new Map<string, ReturnType<typeof readSessionEvents>>();
  const childLog = (id: string): ReturnType<typeof readSessionEvents> => {
    let hit = childLogCache.get(id);
    if (hit === undefined) {
      hit = readSessionEvents(runtime.store, id);
      childLogCache.set(id, hit);
    }
    return hit;
  };

  const live: SessionStatusSubagentLive[] = [];
  for (const level of levels) {
    for (const node of level) {
      if (!runtime.store.has(node.id)) continue;
      const childEvents = childLog(node.id);
      const activity = activeOwn.has(node.id)
        ? ("running" as const)
        : ("inactive" as const);
      const line = activeOwn.has(node.id) ? liveLineText(childEvents) : {};
      const pending = listPendingAdmits(childEvents, node.id);
      let queued = 0;
      let steering = 0;
      for (const admit of pending) {
        if (admit.delivery === "steer") steering += 1;
        else queued += 1;
      }
      const externalKind = runtime.externalAgents.kind(node.id);
      const externalResume = runtime.externalAgents.resumeState(node.id);
      // An external child's model belongs to its own CLI; reporting a Face
      // route there would be a claim Face cannot back.
      const childModel = externalKind
        ? undefined
        : resolveSessionModelSelection(runtime, node.id);
      const childLink = runtime.subagents.getByChild(node.id);
      const childLook =
        childLink && childLink.mode !== "fork"
          ? companionBallForChildLink(
              runtime,
              childLink,
              dressingEarly.stickers,
              presenceUserEarly,
            )
          : undefined;
      const childMemberId =
        typeof childLink?.memberId === "string"
          ? childLink.memberId.trim()
          : "";
      live.push({
        id: node.id,
        activity,
        outcome: describeChildOutcome(childEvents),
        mode: node.mode,
        ...(childModel ? { model: `${childModel.provider}/${childModel.model}` } : {}),
        ...(node.label ? { label: node.label } : {}),
        ...(line.text ? { liveText: line.text } : {}),
        ...(line.tool ? { liveTool: line.tool } : {}),
        ...(queued > 0 ? { queued } : {}),
        ...(steering > 0 ? { steering } : {}),
        ...(externalKind ? { externalKind } : {}),
        ...(externalResume ? { externalResume } : {}),
        ...(childMemberId ? { memberId: childMemberId } : {}),
        ...(childLook ? { look: childLook } : {}),
      });
    }
  }

  // Concurrency caps stay direct-child scoped — they gate this session's slots.
  const quota = resolveSubagentQuota(runtime, sessionId);

  // Terminal axis for every node on the board, not just `live` rows: when the
  // board is opened on a child the sibling and parent nodes carry no `live`
  // row, and the client renders a missing verdict as "done".
  const outcomeById = new Map<string, ChildOutcome>();
  for (const node of team.nodes) {
    if (!runtime.store.has(node.id)) continue;
    outcomeById.set(node.id, describeChildOutcome(childLog(node.id)));
  }

  // Drop board nodes whose session store is gone (closed child still hanging
  // on a stale peer edge). Keep the viewing session even if hydration races.
  const boardIds = new Set<string>();
  for (const n of team.nodes) {
    if (n.id === sessionId || runtime.store.has(n.id)) boardIds.add(n.id);
  }
  const graph: SessionStatusGraph = {
    nodes: team.nodes
      .filter((n) => boardIds.has(n.id))
      .map((n) => {
        // Own drain only. Missing activity used to fall through to "done" on the
        // client — always emit inactive|running from this session's drain latch.
        const running =
          n.id === sessionId
            ? turnActive
            : activeOwn.has(n.id) || isChildSessionActive(runtime, n.id);
        const outcome = outcomeById.get(n.id);
        const graphLink =
          n.id === sessionId
            ? undefined
            : runtime.subagents.getByChild(n.id);
        const graphLook =
          graphLink && graphLink.mode !== "fork"
            ? companionBallForChildLink(
                runtime,
                graphLink,
                dressingEarly.stickers,
                presenceUserEarly,
              )
            : undefined;
        const graphMemberId =
          typeof graphLink?.memberId === "string"
            ? graphLink.memberId.trim()
            : "";
        return {
          id: n.id,
          label: n.label,
          ...(n.role ? { role: n.role } : {}),
          ...(n.depth !== undefined ? { depth: n.depth } : {}),
          activity: running ? ("running" as const) : ("inactive" as const),
          ...(outcome ? { outcome } : {}),
          ...(graphMemberId ? { memberId: graphMemberId } : {}),
          ...(graphLook ? { look: graphLook } : {}),
        };
      }),
    edges: team.edges
      .filter((e) => boardIds.has(e.from) && boardIds.has(e.to))
      .map((e) => ({
        from: e.from,
        to: e.to,
        kind: e.kind,
        ...(e.label ? { label: e.label } : {}),
      })),
  };
  const teamTasks = runtime.agentTeamTasks
    .list(sessionId)
    .slice(0, 24)
    .map((t) => teamTaskRow(t, runtime));

  const snap = runtime.projections.snapshot(sessionId);
  const costRaw = snap.values.costUsage as CostUsageProjection | undefined;
  const cost = costFromProjection(costRaw);
  const billing = billingFromLedger();

  const tlRaw = snap.values.contextTimeline as
    | ContextTimelineProjection
    | undefined;
  const current = tlRaw?.current;
  const eventSummary = summarizeTimelineEvents(tlRaw?.events);
  const timeline: SessionStatusTimeline = {
    total: current?.total ?? 0,
    system: current?.system ?? 0,
    tools: current?.tools ?? 0,
    user: current?.user ?? 0,
    inject: current?.inject ?? 0,
    assistant: current?.assistant ?? 0,
    tool: current?.tool ?? 0,
    requestCount: tlRaw?.requests?.length ?? 0,
    eventCount: tlRaw?.events?.length ?? 0,
    ...(tlRaw?.model ? { model: tlRaw.model } : {}),
    ...(tlRaw?.provider ? { provider: tlRaw.provider } : {}),
    ...(tlRaw?.contextWindow !== undefined
      ? { contextWindow: tlRaw.contextWindow }
      : {}),
    injectSources: eventSummary.injectSources,
    ...(eventSummary.lastCompactReason
      ? { lastCompactReason: eventSummary.lastCompactReason }
      : {}),
    ...(eventSummary.lastShadowedTokens !== undefined
      ? { lastShadowedTokens: eventSummary.lastShadowedTokens }
      : {}),
    spillCount: eventSummary.spillCount,
    pruneCount: eventSummary.pruneCount,
  };

  const pending = listPendingAdmits(events, sessionId);
  let queued = 0;
  let steering = 0;
  for (const admit of pending) {
    if (admit.delivery === "steer") steering += 1;
    else queued += 1;
  }
  const loopValue = runtime.settingsNamespaces.view("agent-loop").value as Record<
    string,
    unknown
  >;
  const strategyRaw = String(loopValue.compactionStrategy ?? "").trim();
  const strategy =
    strategyRaw === "prune-summary" ||
    strategyRaw === "prune-only" ||
    strategyRaw === "summary-only" ||
    strategyRaw === "off"
      ? strategyRaw
      : "prune-summary";
  const compaction: SessionStatusCompaction = {
    pipeline: eventSummary.pipeline,
    stages: eventSummary.stages,
    strategy,
    ...(eventSummary.lastCompactReason
      ? { lastReason: eventSummary.lastCompactReason }
      : {}),
    ...(eventSummary.lastShadowedTokens !== undefined
      ? { lastShadowedTokens: eventSummary.lastShadowedTokens }
      : {}),
    pruneCount: eventSummary.pruneCount,
    summaryCount: eventSummary.summaryCount,
    spillCount: eventSummary.spillCount,
    ...(eventSummary.spillPaths.length > 0
      ? { spillPaths: eventSummary.spillPaths }
      : {}),
    phase: turnActive ? "busy" : "idle",
  };
  const delivery: SessionStatusDelivery = {
    turnActive,
    queued,
    steering,
    compactBlockedByTurn: latchHeld,
    queueAcceptedWhileBusy: true,
    steerRequiresActiveTurn: true,
    note: deliveryNote({
      turnActive,
      compactBlockedByTurn: latchHeld,
      queued,
      steering,
    }),
  };

  const discover = buildFaceChannelDiscover(runtime.plugins, {
    imGatewayWired: resolveImGatewayWired(),
  });
  const channelAlertRows = channelAlertsFromDiscover({
    process: discover.process,
    im: discover.im,
    note: discover.note,
    imGatewayWired: discover.imGatewayWired,
  });
  const channels: SessionStatusChannels = {
    process: discover.process.map((p) => ({
      pluginId: p.pluginId,
      channelId: p.channelId,
      ...(p.displayName ? { displayName: p.displayName } : {}),
    })),
    im: discover.im.map((c) => ({
      channelId: c.channelId,
      displayName: c.displayName,
      wired: c.wired,
    })),
    note: discover.note,
    alerts: channelAlertRows,
  };
  const fleet = buildFleet({
    jobs,
    live,
    quota,
    channelAlerts: channelAlertRows,
    turnActive,
  });

  const mem = runtime.curatedMemoryConsolidate;
  const curatedMemory: SessionStatusCuratedMemory | undefined = mem
    ? {
        sessionId: mem.sessionId,
        at: mem.at,
        phase1Written: mem.phase1Written,
        phase2: mem.phase2,
        phase2Written: mem.phase2Written,
        ...(mem.skipped ? { skipped: mem.skipped } : {}),
        ...(mem.providerKind ? { providerKind: mem.providerKind } : {}),
      }
    : undefined;

  const listedPresence = (id: string) => {
    let row = runtime.presence.get(id);
    if (!row) {
      // Host restart wipes process sticky — hydrate from durable thread bind
      // so the floor / Overview ball matches the surviving 支线 caption.
      const ws =
        runtime.workspaces.workspaceIdOf(id)
        ?? (() => {
          try {
            return canvasWorkspaceIdForSession(runtime, id);
          } catch {
            return undefined;
          }
        })();
      const bind = ws ? runtime.sessionThreads.bindOf(ws, id) : undefined;
      if (bind?.emotionId) {
        row = runtime.presence.set(id, {
          emotionId: bind.emotionId,
          ...(bind.sideline ? { tips: bind.sideline } : {}),
        });
      }
    }
    if (!row) return undefined;
    return {
      emotionId: row.emotionId,
      source: row.source,
      updatedAt: row.updatedAt,
      ...(row.tips ? { tips: row.tips } : {}),
    };
  };
  const presence = listedPresence(sessionId);
  const childLinkRaw = runtime.subagents.getByChild(sessionId);
  // Legacy mode:"fork" links and UI forkLineage must not drive the
  // 委派方 / 被委派方 Overview pair — those sessions use home presence.
  const childLink =
    childLinkRaw && childLinkRaw.mode !== "fork" ? childLinkRaw : undefined;
  const parentLink = childLink
    ? runtime.subagents.getByChild(childLink.parentSessionId)
    : undefined;
  const parentDelegated =
    parentLink && parentLink.mode !== "fork" ? parentLink : undefined;
  const presenceUser = presenceUserEarly;
  const localeUser = runtime.settingsNamespaces.view("locale")
    .value as Record<string, unknown>;
  const uiLocale = readUiLocalePreference(localeUser);
  const seatTitles = readSeatTitles(presenceUser, uiLocale);
  const dressing = dressingEarly;
  const bossBall = bossBallFromPresence(presenceUser, dressing.stickers);
  const identity = !childLink
    ? runtime.sessionIdentities.get(sessionId)
    : undefined;
  const managerHome = runtime.agentRoster.findHome(MANAGER_MEMBER_ID);
  const managerMember = managerHome
    ? runtime.agentRoster.get(managerHome.rosterWorkspaceId, MANAGER_MEMBER_ID)
    : undefined;
  const managerBall = companionBallForMember(
    runtime,
    { memberId: MANAGER_MEMBER_ID },
    dressing.stickers,
  );
  const sunflowerBall = companionBallForMember(
    runtime,
    { memberId: SUNFLOWER_MEMBER_ID },
    dressing.stickers,
  );
  const workspaceId = runtime.workspaces.workspaceIdOf(sessionId);
  // Project sessions: Overview is always Boss → 经理 (委派 UI), not a single
  // Settings ball. Xiangyang uses Boss → 向日葵. Identity agent-homes are the
  // same Boss → 干员 pair. Tool children: own look + immediate parent
  // (经理 / 向日葵 / mid), never paint the human 老板 as the left seat.
  let companionBall: SessionStatusSnapshot["companionBall"];
  let parentCompanionBall: SessionStatusSnapshot["companionBall"];
  let delegate: SessionStatusSnapshot["delegate"];
  if (childLink) {
    companionBall = companionBallForChildLink(
      runtime,
      childLink,
      dressing.stickers,
      presenceUser,
    );
    const parentSeat = resolveChildParentSeat(
      runtime,
      childLink.parentSessionId,
      seatTitles,
      uiLocale,
    );
    if (parentDelegated) {
      parentCompanionBall = companionBallForMember(
        runtime,
        parentDelegated,
        dressing.stickers,
      );
    } else if (parentSeat.memberId) {
      parentCompanionBall = companionBallForMember(
        runtime,
        { memberId: parentSeat.memberId },
        dressing.stickers,
      );
    } else if (parentSeat.surface === "channel") {
      const parentWs = runtime.workspaces.workspaceIdOf(
        childLink.parentSessionId,
      );
      parentCompanionBall = channelLeadBallFromPresence(
        presenceUser,
        parentWs ?? "",
        dressing.stickers,
      );
    } else {
      parentCompanionBall = managerBall;
    }
    const parentLabel =
      parentDelegated?.label?.trim() || parentSeat.label;
    const childPaint = resolveDelegatedChildPaint(
      runtime,
      sessionId,
      childLink,
      uiLocale,
      seatTitles,
    );
    const parents: DelegateParentPaint[] = [];
    // Collab peers first (behind lead); subagent walk ends with immediate parent.
    for (const peerId of listCollabPeerSessionIds(runtime, sessionId)) {
      if (peerId === childLink.parentSessionId) continue;
      pushUniqueParent(
        parents,
        paintSessionAsDelegateParent(
          runtime,
          peerId,
          dressing.stickers,
          seatTitles,
          uiLocale,
          "peer",
        ),
      );
    }
    let walkId: string | undefined = childLink.parentSessionId;
    const seenParents = new Set<string>();
    const walkRows: DelegateParentPaint[] = [];
    // Leave room for optional `:boss` so the stack never exceeds 4.
    while (walkId && !seenParents.has(walkId) && walkRows.length < 3) {
      seenParents.add(walkId);
      const asChild = runtime.subagents.getByChild(walkId);
      const walkSeat = resolveChildParentSeat(
        runtime,
        walkId,
        seatTitles,
        uiLocale,
      );
      const rawLabel =
        walkId === childLink.parentSessionId
          ? parentLabel
          : asChild?.label?.trim() || walkSeat.label;
      const look = asChild
        ? companionBallForMember(runtime, asChild, dressing.stickers)
        : walkSeat.memberId
          ? companionBallForMember(
              runtime,
              { memberId: walkSeat.memberId },
              dressing.stickers,
            )
          : undefined;
      walkRows.unshift({
        sessionId: walkId,
        ...(rawLabel
          ? { label: withSessionGlance(rawLabel, walkId) }
          : {}),
        ...(walkSeat.memberId ? { memberId: walkSeat.memberId } : {}),
        ...(look ? { look } : {}),
        // Immediate parent is the lead 委派方; higher links are ancestors.
        kind:
          walkId === childLink.parentSessionId ? "opener" : "ancestor",
      });
      walkId = asChild?.parentSessionId;
    }
    for (const row of walkRows) pushUniqueParent(parents, row);
    // Recent bubble speaker owns the full-size 委派方 seat (老板 or AI).
    const bubbleRanks = recentBubbleSpeakerRanks(runtime, sessionId, events);
    if (runtime.sessionHumanSpoke.has(sessionId)) {
      pushBossLead(parents, sessionId, seatTitles.boss);
    }
    for (const fromId of bubbleRanks.keys()) {
      if (fromId.endsWith(":boss")) continue;
      if (parents.some((p) => p.sessionId === fromId)) continue;
      pushUniqueParent(
        parents,
        paintSessionAsDelegateParent(
          runtime,
          fromId,
          dressing.stickers,
          seatTitles,
          uiLocale,
          "peer",
        ),
      );
    }
    orderParentsByRecentBubble(parents, bubbleRanks);
    const cappedParents = capDelegateParents(parents);
    const leadParent =
      cappedParents.length > 0
        ? cappedParents[cappedParents.length - 1]
        : undefined;
    const leadIsBoss =
      leadParent?.kind === "boss"
      || Boolean(leadParent?.sessionId.endsWith(":boss"));
    if (leadIsBoss) {
      parentCompanionBall = bossBall;
    } else if (leadParent?.look) {
      parentCompanionBall = leadParent.look;
    } else if (leadParent?.memberId) {
      parentCompanionBall = companionBallForMember(
        runtime,
        { memberId: leadParent.memberId },
        dressing.stickers,
      );
    }
    delegate = {
      // Real tool parent for mux / ask-parent; stack lead may still be `:boss`.
      parentSessionId: childLink.parentSessionId,
      childLabel: childPaint.childLabel,
      childSeat: childPaint.childSeat,
      parentLabel: leadParent?.label ?? parentLabel,
      parents: cappedParents,
      ...(childPaint.childMemberId
        ? { childMemberId: childPaint.childMemberId }
        : {}),
      ...(leadIsBoss
        ? {}
        : leadParent?.memberId
          ? { parentMemberId: leadParent.memberId }
          : parentSeat.memberId
            ? { parentMemberId: parentSeat.memberId }
            : {}),
    };
  } else {
    // Office / identity home: opener (经理·向日葵·干员) may own the left seat;
    // default left is 老板. Recent bubble speaker pins the full-size 委派方.
    const officePaint = paintOfficeDelegatePair({
      runtime,
      sessionId,
      events,
      identity,
      workspaceId,
      dressingStickers: dressing.stickers,
      bossBall,
      managerBall,
      sunflowerBall,
      managerMember,
      uiLocale,
      seatTitles,
    });
    companionBall = officePaint.companionBall;
    parentCompanionBall = officePaint.parentCompanionBall;
    delegate = officePaint.delegate;
  }
  // Lead 委派方 = real source session when present (opener / peer / parent).
  // Never invent a synthetic id — balls are individuals keyed by sessionId.
  const leadParentId = (() => {
    const id = delegate?.parentSessionId?.trim() || "";
    if (!id || id === sessionId) return undefined;
    if (id.endsWith(":boss")) return undefined;
    return id;
  })();
  const homeId =
    childLink?.parentSessionId
    ?? leadParentId
    ?? team.edges.find((e) => e.kind === "delegates" && e.to === sessionId)?.from;
  // Settings boss mood only when this session's left seat IS the human boss
  // (parentSessionId === self). Opener-/peer-led seats sync the source session.
  const officeBossSeat =
    !childLink && delegate?.parentSessionId === sessionId;
  const officeBossPresence = officeBossSeat
    ? (() => {
        const moodRaw =
          typeof presenceUser.moodId === "string"
            ? presenceUser.moodId.trim()
            : "";
        const moodId = moodRaw || "16";
        const statusLine =
          typeof presenceUser.statusLine === "string"
            ? presenceUser.statusLine.trim().slice(0, 80)
            : "";
        const moodAt =
          typeof presenceUser.moodAt === "number" &&
          Number.isFinite(presenceUser.moodAt)
            ? presenceUser.moodAt
            : Date.now();
        return {
          emotionId: moodId,
          source: "tool" as const,
          updatedAt: moodAt,
          ...(statusLine ? { tips: statusLine } : {}),
        };
      })()
    : undefined;

  const deliveryOf = (id: string) => {
    if (!id || id.endsWith(":boss") || !runtime.store.has(id)) return undefined;
    const parentTurn = isTurnRunning(runtime, id);
    const parentEvents = readSessionEvents(runtime.store, id);
    const parentPending = listPendingAdmits(parentEvents, id);
    let parentQueued = 0;
    let parentSteering = 0;
    for (const admit of parentPending) {
      if (admit.delivery === "steer") parentSteering += 1;
      else parentQueued += 1;
    }
    return {
      turnActive: parentTurn,
      queued: parentQueued,
      steering: parentSteering,
      runningSubs: (childrenOf.get(id) ?? []).filter((n) =>
        activeOwn.has(n.id) || isChildSessionActive(runtime, n.id),
      ).length,
    };
  };

  // Each parents[] layer carries that session's own presence + delivery so
  // Overview balls stay independent individuals (no shared hardcoded skin).
  if (delegate?.parents && delegate.parents.length > 0) {
    const enriched = delegate.parents.map((row) => {
      if (row.kind === "boss" || row.sessionId.endsWith(":boss")) return row;
      const rowPresence = listedPresence(row.sessionId);
      const rowDelivery = deliveryOf(row.sessionId);
      return {
        ...row,
        ...(rowPresence ? { presence: rowPresence } : {}),
        ...(rowDelivery ? { delivery: rowDelivery } : {}),
      };
    });
    delegate = { ...delegate, parents: enriched };
  }

  const parentPresence =
    officeBossPresence ?? (homeId ? listedPresence(homeId) : undefined);
  const parentDelivery = homeId ? deliveryOf(homeId) : undefined;

  return {
    sessionId,
    badge,
    permission,
    plan,
    theme: runtime.uiSettings.theme,
    model: { provider: model.provider, model: model.model },
    cwd,
    events: sessionEventCount(runtime.store, sessionId),
    jobs,
    subagents: { live, graph, quota },
    teamTasks,
    cost,
    billing,
    fleet,
    ...(presence ? { presence } : {}),
    ...(parentPresence ? { parentPresence } : {}),
    ...(parentDelivery ? { parentDelivery } : {}),
    ...(companionBall ? { companionBall } : {}),
    ...(parentCompanionBall ? { parentCompanionBall } : {}),
    ...(delegate ? { delegate } : {}),
    timeline,
    compaction,
    delivery,
    channels,
    ...(curatedMemory ? { curatedMemory } : {}),
  };
}

/** Format the shared snapshot as `/status` command text. */
export function formatSessionStatusText(snap: SessionStatusSnapshot): string {
  const lines: string[] = [
    `badge: ${snap.badge}`,
    `permission: ${formatPermissionStatusLabel(snap.permission)}`,
    ...(snap.permission === "auto"
      ? [
          "auto-review classifiers: heuristic | http | session-llm (URL/env → http; Host LLM → session-llm; else heuristic)",
        ]
      : []),
    // Omit when off — product has no plan-mode surface; only surface rare folds.
    ...(snap.plan === "on" ? ([`plan: on`] as const) : []),
    `theme: ${snap.theme} (/theme light|dark|system)`,
    `model: ${snap.model.provider || "?"}/${snap.model.model || "?"}`,
    `cwd: ${snap.cwd}`,
    `events: ${snap.events}`,
  ];

  if (snap.presence) {
    lines.push(
      `presence: ${snap.presence.emotionId}` +
        (snap.presence.tips ? ` (${snap.presence.tips})` : "") +
        ` [tool @ ${snap.presence.updatedAt}]`,
    );
  } else {
    lines.push("presence: (auto — Overview derives from delivery/fleet)");
  }

  if (snap.delegate) {
    const from = snap.delegate.parentLabel ?? snap.delegate.parentSessionId;
    lines.push(
      `delegate: ${from} → ${snap.delegate.childLabel} (${snap.delegate.parentSessionId})`,
    );
  }

  const runningJobs = snap.jobs.filter((j) => j.status === "running");
  lines.push(
    `jobs: ${snap.jobs.length} total` +
      (runningJobs.length > 0 ? ` (${runningJobs.length} running)` : ""),
  );
  for (const job of snap.jobs.slice(0, 8)) {
    lines.push(
      `  - ${job.id}${job.label ? ` (${job.label})` : ""} [${job.status}]`,
    );
  }

  const runningSubs = snap.subagents.live.filter(
    (s) => s.activity === "running",
  );
  const q = snap.subagents.quota;
  const queuedSubs = snap.subagents.live.reduce(
    (n, s) => n + (s.queued ?? 0) + (s.steering ?? 0),
    0,
  );
  lines.push(
    `subagents: ${snap.subagents.live.length} delegated` +
      (runningSubs.length > 0 ? `, ${runningSubs.length} live` : "") +
      (q.maxActive > 0
        ? ` · quota ${q.provider || "?"}/${q.model || "?"} sessions ${q.active}/${q.maxActive}` +
          ` · slots_free ${q.slotsFree}`
        : " · quota off (subagents disabled)") +
      (queuedSubs > 0 ? ` · child_inbox ${queuedSubs}` : "") +
      `; graph ${snap.subagents.graph.nodes.length} nodes / ${snap.subagents.graph.edges.length} edges`,
  );
  for (const node of snap.subagents.graph.nodes.slice(0, 12)) {
    if (node.id === snap.sessionId && snap.subagents.graph.nodes.length > 1) {
      continue;
    }
    const bits = [
      node.role ?? "node",
      node.depth !== undefined ? `d=${node.depth}` : undefined,
      node.activity,
    ].filter(Boolean);
    lines.push(`  · ${node.label}${bits.length ? ` [${bits.join(" · ")}]` : ""}`);
  }
  for (const sub of runningSubs.slice(0, 8)) {
    const tip = sub.liveTool
      ? `tool:${sub.liveTool}`
      : sub.liveText
        ? sub.liveText
        : sub.mode;
    const inbox =
      (sub.queued ?? 0) > 0 || (sub.steering ?? 0) > 0
        ? ` q=${sub.queued ?? 0}/steer=${sub.steering ?? 0}`
        : "";
    const ext =
      sub.externalKind
        ? ` · ext:${sub.externalKind}${sub.externalResume ? `/${sub.externalResume}` : ""}`
        : "";
    lines.push(`  - ${sub.label ?? sub.id} [${tip}]${inbox}${ext}`);
  }
  for (const sub of snap.subagents.live
    .filter(
      (s) =>
        s.activity !== "running" &&
        (s.externalResume === "cold" ||
          (s.queued ?? 0) > 0 ||
          (s.steering ?? 0) > 0 ||
          (s.outcome !== undefined &&
            s.outcome.kind !== "completed" &&
            s.outcome.kind !== "none")),
    )
    .slice(0, 4)) {
    const ext =
      sub.externalKind
        ? ` · ext:${sub.externalKind}${sub.externalResume ? `/${sub.externalResume}` : ""}`
        : "";
    const verdict = sub.outcome
      ? formatDescribedChildOutcome(sub.outcome)
      : "idle";
    lines.push(
      `  - ${sub.label ?? sub.id} [idle · ${verdict} · q=${sub.queued ?? 0}/steer=${sub.steering ?? 0}]${ext}`,
    );
  }

  const openTasks = snap.teamTasks.filter(
    (t) =>
      t.status === "pending" ||
      t.status === "in_progress" ||
      t.status === "paused",
  );
  lines.push(
    `team tasks: ${snap.teamTasks.length} total` +
      (openTasks.length > 0 ? ` (${openTasks.length} open)` : ""),
  );
  for (const task of snap.teamTasks.slice(0, 8)) {
    const bits = [
      task.status,
      task.role ? `role:${task.role}` : null,
      task.humanOwned ? "human" : null,
      task.externalResume ? `ext/${task.externalResume}` : null,
      task.childSessionId ? `child:${task.childSessionId}` : null,
      task.worktreeBranch ? `wt:${task.worktreeBranch}` : null,
      task.schemaValid === false
        ? "schema!"
        : task.schemaValid === true
          ? "schema_ok"
          : null,
    ].filter(Boolean);
    lines.push(`  - ${task.title} [${bits.join(" · ")}] (${task.id})`);
    if (task.resultPreview) {
      lines.push(`      result: ${task.resultPreview}`);
    }
    if (task.worktreePath) {
      lines.push(`      worktree: ${task.worktreePath}`);
    }
    if (task.worktreeLeaseStatus) {
      lines.push(
        `      worktree_lease: ${task.worktreeLeaseStatus}` +
          (task.worktreeLeaseStatus === "retained"
            ? " (ff-only merge blocked — lease kept; Status「合回」或 Face worktree.merge)"
            : task.worktreeLeaseStatus === "active"
              ? " (Status「合回」→ Face worktree.merge)"
              : ""),
      );
    }
  }

  lines.push(
    `cost: $${snap.cost.cost.toFixed(4)} (in ${snap.cost.input} · out ${snap.cost.output}` +
      (snap.cost.cacheRead ? ` · cacheR ${snap.cost.cacheRead}` : "") +
      (snap.cost.reasoning ? ` · reason ${snap.cost.reasoning}` : "") +
      ")",
  );
  const sessionModels = rankCostModelRows(snap.cost.byProviderModel, 6);
  if (sessionModels.length > 0) {
    lines.push("  by model (this session):");
    for (const row of sessionModels) {
      lines.push(
        `    - ${row.key}: $${row.cost.toFixed(4)} (in ${row.input} · out ${row.output})`,
      );
    }
  }
  lines.push(
    `billing: today $${snap.billing.todayCost.toFixed(4)}` +
      ` · month $${snap.billing.monthCost.toFixed(4)}` +
      ` · total $${snap.billing.totalCost.toFixed(4)}` +
      ` (cross-session ledger)`,
  );
  if (snap.billing.dailyTrend.length > 0) {
    const recent = snap.billing.dailyTrend.slice(-7);
    lines.push(
      `  daily: ${recent.map((d) => `${d.date.slice(5)}=$${d.cost.toFixed(2)}`).join(" · ")}`,
    );
  }
  if (snap.billing.byProviderModel.length > 0) {
    lines.push("  by model (month ledger):");
    for (const row of snap.billing.byProviderModel.slice(0, 6)) {
      lines.push(
        `    - ${row.key}: $${row.cost.toFixed(4)} (in ${row.input} · out ${row.output})`,
      );
    }
  }

  lines.push(
    `fleet: ${snap.fleet.health}` +
      ` · jobs ${snap.fleet.runningJobs} running` +
      ` · subs ${snap.fleet.runningSubagents} live` +
      ` · slots_free ${snap.fleet.slotsFree}` +
      (snap.fleet.queuedInbox > 0 ? ` · inbox ${snap.fleet.queuedInbox}` : "") +
      (snap.fleet.channelAlerts > 0
        ? ` · channel_alerts ${snap.fleet.channelAlerts}`
        : ""),
  );
  for (const alert of snap.fleet.alerts.slice(0, 6)) {
    lines.push(`  - [${alert.severity}] ${alert.message}`);
  }

  lines.push(
    `timeline: total ${snap.timeline.total}` +
      ` (sys ${snap.timeline.system} · tools ${snap.timeline.tools}` +
      ` · user ${snap.timeline.user} · inject ${snap.timeline.inject}` +
      ` · asst ${snap.timeline.assistant} · tool ${snap.timeline.tool})` +
      `; ${snap.timeline.requestCount} requests · ${snap.timeline.eventCount} ctx events`,
  );
  if (snap.timeline.injectSources.length > 0) {
    lines.push(
      `  inject sources: ${snap.timeline.injectSources.slice(0, 8).join(", ")}` +
        (snap.timeline.injectSources.length > 8
          ? ` (+${snap.timeline.injectSources.length - 8})`
          : ""),
    );
  }
  if (snap.timeline.lastCompactReason) {
    lines.push(
      `  last compact: ${snap.timeline.lastCompactReason}` +
        (snap.timeline.lastShadowedTokens !== undefined
          ? ` · shadowed ${snap.timeline.lastShadowedTokens}`
          : ""),
    );
  }
  if (snap.timeline.pruneCount > 0 || snap.timeline.spillCount > 0) {
    lines.push(
      `  prune: ${snap.timeline.pruneCount} · spill: ${snap.timeline.spillCount}`,
    );
  }

  const stageLabel =
    snap.compaction.stages.length > 0
      ? snap.compaction.stages.join("→")
      : snap.compaction.pipeline;
  lines.push(
    `compaction: ${snap.compaction.phase}` +
      ` · pipeline ${stageLabel}` +
      (snap.compaction.strategy
        ? ` · strategy ${snap.compaction.strategy}`
        : "") +
      (snap.compaction.lastReason
        ? ` · last ${snap.compaction.lastReason}`
        : "") +
      (snap.compaction.lastShadowedTokens !== undefined
        ? ` · shadowed ${snap.compaction.lastShadowedTokens}`
        : "") +
      ` · prune ${snap.compaction.pruneCount}` +
      ` · summary ${snap.compaction.summaryCount}` +
      (snap.compaction.spillCount > 0
        ? ` · spill ${snap.compaction.spillCount}`
        : ""),
  );
  if (snap.compaction.spillPaths && snap.compaction.spillPaths.length > 0) {
    for (const entry of snap.compaction.spillPaths.slice(-6)) {
      const bits = [
        entry.name,
        entry.tool ? `tool:${entry.tool}` : null,
        entry.bytes !== undefined ? `${entry.bytes}B` : null,
      ].filter(Boolean);
      lines.push(`  spill: ${bits.join(" · ")} · ${entry.path}`);
      if (entry.preview) {
        const oneLine = entry.preview.replace(/\s+/g, " ").slice(0, 120);
        lines.push(`      preview: ${oneLine}`);
      }
    }
  }
  lines.push(
    `delivery: ${snap.delivery.note}` +
      ` · queued ${snap.delivery.queued}` +
      ` · steering ${snap.delivery.steering}` +
      (snap.delivery.compactBlockedByTurn ? " · compact↔turn exclusive" : ""),
  );

  if (snap.curatedMemory) {
    const m = snap.curatedMemory;
    lines.push(
      `curated-memory: phase1 +${m.phase1Written}` +
        ` · phase2 ${m.phase2}` +
        (m.phase2Written > 0 ? ` +${m.phase2Written}` : "") +
        (m.skipped ? ` · skipped ${m.skipped}` : "") +
        (m.providerKind ? ` · provider ${m.providerKind}` : "") +
        ` · at ${new Date(m.at).toISOString()}`,
    );
  }

  const wiredIm = snap.channels.im.filter((c) => c.wired !== "bridge" && c.wired !== "discover");
  lines.push(
    `channels: ${snap.channels.process.length} process` +
      ` · ${snap.channels.im.length} im discover` +
      (wiredIm.length > 0
        ? ` (native-wired: ${wiredIm.map((c) => `${c.channelId}=${c.wired}`).join(", ")})`
        : " (stubs · Host gateway via env)"),
  );
  if (snap.channels.note.trim()) {
    lines.push(`  note:${snap.channels.note.trim()}`);
  }

  return lines.join("\n");
}
