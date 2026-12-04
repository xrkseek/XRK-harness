import type { ToolDefinition, ToolResultContent } from "@xrkseek/core-tools";
import type { CronScheduler } from "./scheduler.js";
import { nextRunAt } from "./schedule.js";
import {
  CronError,
  isCronError,
  type CronDelivery,
  type CronJobCreateInput,
  type CronRun,
  type CronSchedule,
} from "./types.js";
import { formatCronOutput } from "./runner.js";

function fail(err: unknown): ToolResultContent {
  const message = isCronError(err)
    ? `Error: ${err.message}`
    : `Error: ${err instanceof Error ? err.message : String(err)}`;
  return { content: message, isError: true };
}

function parseSchedule(args: Record<string, unknown>): CronSchedule {
  const kind = String(args.schedule_kind ?? args.scheduleKind ?? "").trim();
  if (kind === "every") {
    return {
      kind: "every",
      everySeconds: Number(args.every_seconds ?? args.everySeconds),
    };
  }
  if (kind === "at") {
    return { kind: "at", at: String(args.at ?? "").trim() };
  }
  if (kind === "cron") {
    return { kind: "cron", expr: String(args.cron_expr ?? args.expr ?? "").trim() };
  }
  throw new CronError(
    "schedule_kind must be every | at | cron",
    "CRON_ARGS",
  );
}

function parseRun(
  args: Record<string, unknown>,
  defaults?: CronAgentRouteDefaults,
): CronRun {
  const kind = String(args.run_kind ?? args.runKind ?? "agent").trim();
  if (kind === "script") {
    return {
      kind: "script",
      command: String(args.command ?? "").trim(),
      ...(args.cwd !== undefined ? { cwd: String(args.cwd) } : {}),
    };
  }
  const providerRaw = String(args.provider ?? "").trim();
  const modelRaw = String(args.model ?? "").trim();
  const workspaceRaw = String(args.workspace_id ?? args.workspaceId ?? "").trim();
  const provider = providerRaw || defaults?.provider?.trim() || "";
  const model = modelRaw || defaults?.model?.trim() || "";
  const workspaceId = workspaceRaw || defaults?.workspaceId?.trim() || "";
  return {
    kind: "agent",
    prompt: String(args.prompt ?? "").trim(),
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(workspaceId ? { workspaceId } : {}),
  };
}

/** Optional route stamped onto agent jobs when create args omit provider/model. */
export interface CronAgentRouteDefaults {
  readonly provider?: string;
  readonly model?: string;
  /** Creating session's canvas workspace id for 主线 grouping. */
  readonly workspaceId?: string;
}

function parseDelivery(args: Record<string, unknown>): CronDelivery | undefined {
  const kind = String(args.delivery_kind ?? args.deliveryKind ?? "").trim();
  if (!kind || kind === "none") return { kind: "none" };
  if (kind === "webhook") {
    return {
      kind: "webhook",
      url: String(args.delivery_url ?? args.url ?? "").trim(),
      ...(args.secret_env || args.secretEnv
        ? { secretEnv: String(args.secret_env ?? args.secretEnv) }
        : {}),
    };
  }
  if (kind === "file") {
    return {
      kind: "file",
      path: String(args.delivery_path ?? args.path ?? "").trim(),
    };
  }
  throw new CronError(
    "delivery_kind must be none | webhook | file",
    "CRON_ARGS",
  );
}

export const CRON_PROMPT_TEXT =
  "`cronjob`: Host ticker (not OS crontab). run_kind=agent|script; delivery_kind=webhook|file. " +
  "Actions: create, list, pause, resume, run, remove, runs.";

/**
 * Model-facing `cronjob` tool (Hermes-style action discriminator).
 *
 * @param defaults Optional live resolver — Host stamps the creating session's
 *   provider/model onto agent jobs when the tool args omit them.
 */
export function createCronTools(
  scheduler: CronScheduler,
  defaults?: {
    readonly resolveAgentRoute?: () => CronAgentRouteDefaults | undefined;
  },
): ToolDefinition[] {
  const tool: ToolDefinition<Record<string, unknown>> = {
    name: "cronjob",
    description:
      "Manage Host scheduled tasks (create, list, pause, resume, run, remove, or inspect runs). " +
      "Creating a job needs schedule_kind (every / at / cron) and run_kind (agent / script). " +
      "Agent jobs inherit the current session model and workspace membership unless you pass " +
      "provider/model/workspace_id. Without workspace_id the run parks under 未分组. " +
      "Results can POST to a webhook or append to a file.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["create", "list", "pause", "resume", "run", "remove", "runs"],
        },
        id: {
          type: "string",
          description: "Job id for pause/resume/run/remove/runs.",
        },
        limit: {
          type: "number",
          description: "Max rows for action=runs (default 20).",
        },
        name: { type: "string" },
        schedule_kind: {
          type: "string",
          enum: ["every", "at", "cron"],
        },
        every_seconds: { type: "number" },
        at: { type: "string", description: "ISO-8601 timestamp for schedule_kind=at." },
        cron_expr: {
          type: "string",
          description: "5-field UTC cron (min hour dom mon dow).",
        },
        run_kind: { type: "string", enum: ["agent", "script"] },
        prompt: { type: "string", description: "Agent prompt when run_kind=agent." },
        provider: {
          type: "string",
          description: "Optional LLM provider for run_kind=agent (defaults to current session).",
        },
        model: {
          type: "string",
          description: "Optional LLM model for run_kind=agent (defaults to current session).",
        },
        workspace_id: {
          type: "string",
          description:
            "Optional Face workspace id for agent runs (defaults to the creating session's membership). " +
            "Stamps sidebar grouping + canvas/memory seat for the unattended session.",
        },
        command: { type: "string", description: "Shell command when run_kind=script." },
        cwd: { type: "string" },
        delivery_kind: {
          type: "string",
          enum: ["none", "webhook", "file"],
        },
        delivery_url: { type: "string" },
        delivery_path: { type: "string" },
        secret_env: { type: "string" },
      },
      required: ["action"],
    },
    async execute(args) {
      const action = String(args?.action ?? "").trim();
      try {
        if (action === "list") {
          const jobs = scheduler.store.list();
          return {
            content:
              jobs.length === 0
                ? "No cron jobs."
                : jobs
                    .map(
                      (j) =>
                        `${j.id} enabled=${j.enabled} next=${j.nextRunAt ?? "-"} ` +
                        `run=${j.run.kind} last=${j.lastStatus ?? "-"}` +
                        (j.name ? ` name=${j.name}` : "") +
                        (j.run.kind === "agent" && j.run.workspaceId
                          ? ` workspace=${j.run.workspaceId}`
                          : "") +
                        (j.run.kind === "agent" && j.run.model
                          ? ` model=${j.run.provider ?? ""}/${j.run.model}`
                          : ""),
                    )
                    .join("\n"),
          };
        }
        if (action === "runs") {
          const ledger = scheduler.executions;
          if (!ledger) {
            return {
              content: "Error: execution ledger is not configured on this Host",
              isError: true,
            };
          }
          const jobId = String(args?.id ?? "").trim();
          const limitRaw = Number(args?.limit ?? 20);
          const rows = ledger.list({
            ...(jobId ? { jobId } : {}),
            limit: Number.isFinite(limitRaw) ? limitRaw : 20,
          });
          if (rows.length === 0) {
            return { content: jobId ? `No runs for ${jobId}.` : "No cron runs." };
          }
          return {
            content: rows
              .map(
                (r) =>
                  `${r.finishedAt} ${r.status} job=${r.jobId}` +
                  (r.jobName ? ` name=${r.jobName}` : "") +
                  ` chars=${r.outputChars}` +
                  (r.error ? ` err=${r.error}` : "") +
                  (r.sessionId ? ` session=${r.sessionId}` : ""),
              )
              .join("\n"),
          };
        }
        if (action === "create") {
          const delivery = parseDelivery(args ?? {});
          let routeDefaults: CronAgentRouteDefaults | undefined;
          try {
            routeDefaults = defaults?.resolveAgentRoute?.();
          } catch {
            routeDefaults = undefined;
          }
          const input: CronJobCreateInput = {
            schedule: parseSchedule(args ?? {}),
            run: parseRun(args ?? {}, routeDefaults),
            ...(args?.name !== undefined ? { name: String(args.name) } : {}),
            ...(delivery !== undefined ? { delivery } : {}),
          };
          const job = scheduler.store.create(input);
          return {
            content: `created ${job.id} next=${job.nextRunAt ?? "null"}`,
          };
        }
        const id = String(args?.id ?? "").trim();
        if (!id) {
          return { content: "Error: id is required", isError: true };
        }
        if (action === "pause") {
          scheduler.store.update(id, { enabled: false });
          return { content: `paused ${id}` };
        }
        if (action === "resume") {
          const job = scheduler.store.get(id);
          if (!job) {
            return { content: `Error: not found ${id}`, isError: true };
          }
          const next = nextRunAt(job.schedule);
          scheduler.store.update(id, {
            enabled: true,
            nextRunAt: next,
          });
          return { content: `resumed ${id} next=${next}` };
        }
        if (action === "remove") {
          const ok = scheduler.store.remove(id);
          return ok
            ? { content: `removed ${id}` }
            : { content: `Error: not found ${id}`, isError: true };
        }
        if (action === "run") {
          const result = await scheduler.runNow(id);
          const job = scheduler.store.get(id);
          return {
            content: job
              ? formatCronOutput(job, result)
              : result.output || result.error || "done",
            ...(result.ok ? {} : { isError: true }),
          };
        }
        return {
          content: "Error: action must be create|list|pause|resume|run|remove|runs",
          isError: true,
        };
      } catch (err) {
        return fail(err);
      }
    },
    isConcurrencySafe: (args) => {
      const a = String(args?.action ?? "");
      return a === "list" || a === "runs";
    },
  };
  return [tool];
}
