import type { TodoItem, TodoItemStatus } from "@xrkseek/protocol";
import type { ToolDefinition, ToolExecuteExtras } from "./definition.js";
import { createSettingsTools } from "./settings-tools.js";

export const EXIT_PLAN_MODE = "exit_plan_mode";
export const PLAN_REVIEW_ID = "plan-review";
export const PLAN_APPROVE_LABEL = "Approve";
export const PLAN_KEEP_LABEL = "Keep planning";

export interface PlanReviewAnswer {
  readonly approved: boolean;
  readonly feedback?: string;
  readonly dismissed?: boolean;
}

export interface StdToolsOptions {
  /** Interactive ask; if unset, ask_user returns isError. */
  askUser?: (question: string) => Promise<string>;
  /** Host Settings get/mutate (Face bind). */
  settingsGet?: import("./settings-tools.js").SettingsToolsOptions["get"];
  settingsMutate?: import("./settings-tools.js").SettingsToolsOptions["mutate"];
}

const TODO_STATUSES = new Set<TodoItemStatus>([
  "pending",
  "in_progress",
  "completed",
]);

function toWireTodos(
  rows: { id: string; content: string; status: string }[],
): TodoItem[] | undefined {
  const out: TodoItem[] = [];
  for (const t of rows) {
    const content = t.content.trim();
    if (!content) return undefined;
    if (!TODO_STATUSES.has(t.status as TodoItemStatus)) return undefined;
    out.push({ content, status: t.status as TodoItemStatus });
  }
  return out;
}

/** Standard session tools: todo_write + ask_user + settings_*. */
export function createStdTools(
  options: StdToolsOptions = {},
): ToolDefinition[] {
  const todos: { id: string; content: string; status: string }[] = [];
  /** Catalog baseline — Face wrap syncs title→主线 / in_progress→支线. */
  const todoWriteDescription =
    "Session standing plan + 主线. Pass title (主线) and/or todos[]. " +
    "in_progress → 支线. Title-only revises the pin without wiping the list. " +
    "Finish a step → completed same turn; promote next pending. " +
    "Statuses: pending | in_progress | completed.";
  return [
    {
      name: "todo_write",
      description: todoWriteDescription,
      parameters: {
        type: "object",
        properties: {
          merge: { type: "boolean" },
          title: {
            type: "string",
            description: "Session 主线 / sidebar title.",
          },
          brief: {
            type: "string",
            description: "Optional one-line 主线 brief for discovery.",
          },
          emotionId: {
            type: "string",
            description: "Overview mood id (optional).",
          },
          todos: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                content: { type: "string" },
                status: {
                  type: "string",
                  description: "pending | in_progress | completed",
                },
                emotionId: {
                  type: "string",
                  description: "Mood for this step when in_progress.",
                },
              },
            },
          },
        },
      },
      async execute(args, _signal, extras?: ToolExecuteExtras) {
        const a = args as {
          merge?: boolean;
          title?: string;
          brief?: string;
          todos?: { id: string; content: string; status: string }[];
        };
        const title =
          typeof a.title === "string" ? a.title.replace(/\s+/g, " ").trim() : "";
        const hasTodos = Array.isArray(a.todos);
        if (!hasTodos && !title) {
          return {
            content: "todo_write: pass title and/or todos[]",
            isError: true,
          };
        }
        if (hasTodos) {
          const next = a.todos ?? [];
          if (!a.merge) {
            todos.length = 0;
          }
          for (const t of next) {
            const i = todos.findIndex((x) => x.id === t.id);
            if (i >= 0) todos[i] = t;
            else todos.push(t);
          }
          const wire = toWireTodos(todos);
          if (wire && extras) {
            extras.emitToolEvent("todo/write", { todos: wire });
          } else if (next.length === 0 && extras) {
            // Explicit empty list clears the standing plan.
            extras.emitToolEvent("todo/write", { todos: [] });
          }
        }
        return {
          content: JSON.stringify(
            {
              ...(title ? { title } : {}),
              ...(typeof a.brief === "string" ? { brief: a.brief } : {}),
              todos,
            },
            null,
            2,
          ),
        };
      },
      presentCall: (args) => ({
        card: "generic",
        title: "Update todo list",
        kind: "other",
        rawInput: args,
      }),
    },
    {
      name: "ask_user",
      description:
        "Ask the user when the answer would materially change the deliverable and cannot be recovered from context or inputs. " +
        "Prefer one blocking ask. With choices, recommended label first + \"(Recommended)\". " +
        "`questions` (stable ids, optional options / multi_select / detail) or `question` (free-text).",
      parameters: {
        type: "object",
        properties: {
          question: {
            type: "string",
            description:
              "Single free-text question (shortcut; use questions[] when offering choices).",
          },
          questions: {
            type: "array",
            description: "One or more questions; each id is echoed in the answer.",
            items: {
              type: "object",
              properties: {
                id: {
                  type: "string",
                  description: "Stable id; echoed in the answer.",
                },
                question: {
                  type: "string",
                  description: "The question to ask.",
                },
                header: {
                  type: "string",
                  description: "Optional short heading.",
                },
                detail: {
                  type: "string",
                  description:
                    "Optional longer body shown under the question (e.g. plan markdown).",
                },
                options: {
                  type: "array",
                  description:
                    'Optional choices. If recommending one, put it first and append "(Recommended)" to the label.',
                  items: {
                    type: "object",
                    properties: {
                      label: { type: "string" },
                      description: { type: "string" },
                    },
                    required: ["label"],
                  },
                },
                multi_select: {
                  type: "boolean",
                  description: "Allow more than one option. Defaults to false.",
                },
                intent: {
                  type: "object",
                  description:
                    "Optional presentation hint for the shell (e.g. plan-review card). Omit on casual asks.",
                  properties: {
                    kind: {
                      type: "string",
                      description: 'Presentation kind (e.g. "plan-review").',
                    },
                    approve: {
                      type: "string",
                      description: "Label of the approve option when kind needs one.",
                    },
                  },
                  required: ["kind", "approve"],
                },
              },
              required: ["id", "question"],
            },
          },
          mode: {
            type: "string",
            description:
              'Ask settlement mode. Omit or "legacy" = block until answered. ' +
              '"timed" = Host deadline; timeout returns pending and a late answer may arrive as a user message.',
          },
          timeout_ms: {
            type: "number",
            description:
              'When mode is "timed": deadline length in ms (Host default 120000). Pass -1 to force legacy blocking.',
          },
        },
      },
      presentCall: (args) => {
        const a = args as {
          question?: string;
          questions?: { question?: string }[];
        };
        const title =
          a.question?.trim() ||
          a.questions?.find((q) => q.question?.trim())?.question ||
          "Ask user";
        return {
          card: "generic",
          title: String(title),
          kind: "other",
          rawInput: args,
        };
      },
      async execute(args) {
        const a = args as {
          question?: string;
          questions?: { id?: string; question?: string; header?: string }[];
        };
        const questions = Array.isArray(a.questions)
          ? a.questions
              .map((q) => ({
                id: String(q?.id ?? "").trim(),
                question: String(q?.question ?? "").trim(),
                header: String(q?.header ?? "").trim(),
              }))
              .filter((q) => q.question.length > 0)
          : [];
        const q =
          String(a.question ?? "").trim() ||
          questions.map((row) => row.question).join("\n") ||
          "";
        if (!options.askUser) {
          const preview =
            questions.length > 0
              ? questions
                  .map((row) =>
                    row.id
                      ? `[${row.id}] ${row.header ? `${row.header}: ` : ""}${row.question}`
                      : row.question,
                  )
                  .join("\n")
              : q;
          return {
            content: `ask_user unavailable (no UI): ${preview || "(empty)"}`,
            isError: true,
          };
        }
        if (!q) {
          return { content: "ask_user: empty question", isError: true };
        }
        const answer = await options.askUser(q);
        return { content: answer };
      },
    },
    ...createSettingsTools({
      ...(options.settingsGet ? { get: options.settingsGet } : {}),
      ...(options.settingsMutate ? { mutate: options.settingsMutate } : {}),
    }),
  ];
}

const EXIT_DESCRIPTION =
  "Use only in plan mode. Present your complete plan as markdown, starting with a # heading that names it. " +
  "On approval, leave plan mode and carry it out. On feedback, revise and present again.";

/** The plan's first markdown heading (any level), or undefined when it has none. */
export function firstPlanHeading(plan: string): string | undefined {
  for (const line of plan.split("\n")) {
    const match = /^#{1,6}\s+(.+?)\s*$/u.exec(line);
    if (match) return match[1];
  }
  return undefined;
}

export function createExitPlanModeTool(options: {
  isActive: () => boolean;
  askReview?: (
    plan: string,
    signal?: AbortSignal,
  ) => Promise<PlanReviewAnswer>;
}): ToolDefinition {
  return {
    name: EXIT_PLAN_MODE,
    description: EXIT_DESCRIPTION,
    parameters: {
      type: "object",
      properties: {
        plan: {
          type: "string",
          description:
            "The complete plan, as markdown, starting with a # heading that names it.",
        },
      },
      required: ["plan"],
    },
    presentCall: (args) => {
      const plan = String((args as { plan?: unknown }).plan ?? "");
      return {
        card: "generic",
        title: firstPlanHeading(plan) ?? "Plan",
        kind: "other",
        content: [{ type: "text", text: plan }],
      };
    },
    presentResult: (_args, result) => ({
      card: "generic",
      title: "Plan review",
      content: [{ type: "text" as const, text: result.content }],
    }),
    async execute(args, signal, extras?: ToolExecuteExtras) {
      const plan = String((args as { plan?: unknown }).plan ?? "");
      if (!options.isActive()) {
        return {
          content: `${EXIT_PLAN_MODE} is only available in plan mode`,
          isError: true,
        };
      }
      if (!/^#\s+\S/u.test(plan.trim())) {
        return {
          content: `${EXIT_PLAN_MODE} requires a non-empty markdown plan starting with a # heading`,
          isError: true,
        };
      }
      if (!options.askReview) {
        return {
          content:
            "no user-questions channel is available to review the plan; ask the user to switch the session mode instead",
          isError: true,
        };
      }
      let review: PlanReviewAnswer;
      try {
        review = await options.askReview(plan, signal);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { content: msg, isError: true };
      }
      if (review.dismissed) {
        return {
          content:
            "The user dismissed the plan review to speak instead; stay in plan mode, stop here, and wait for their message.",
          isError: true,
        };
      }
      if (!review.approved) {
        const feedback = review.feedback?.trim() ?? "";
        return {
          content:
            feedback === ""
              ? "The user chose to keep planning; revise the plan and present it again."
              : `The user chose to keep planning; their feedback: ${feedback}`,
          isError: true,
        };
      }
      extras?.emitToolEvent("plan/mode", { active: false });
      return {
        content:
          "Plan approved — plan mode exited; carry out the plan starting with your next step.",
      };
    },
  };
}
