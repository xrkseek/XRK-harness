import { readSessionEvents, sessionEventCount } from "@xrkseek/core-session";
import type { PluginCommandSource } from "@xrkseek/core-agent";
import { resolveXrkHome } from "@xrkseek/server-config";
import {
  listStandingCatalogSkills,
  loadOfficeRecipes,
  mergeRecipesById,
  type Recipe,
} from "@xrkseek/workspace";
import path from "node:path";
import type { FaceRpcResult } from "./types.js";
import type { FaceRuntime } from "./context.js";
import {
  collectFacePluginCommands,
  type FacePluginCommand,
} from "./plugin-inventory.js";
import {
  applyPermissionPreset,
  permissionSelectFromEvents,
} from "./permissions.js";
import { isOrchestrationWorkspaceId } from "./xiangyang-workspace.js";
import { commitPlanMode } from "./plan-mode.js";
import { narrateAutoReviewCommand } from "./projections/units/auto-review.js";
import { parseAutoReviewSlashInput } from "./auto-review-slash.js";
import { approvePendingAutoReview } from "./auto-review-approve.js";
import { formatMcpInventoryText, settingsMutateFace } from "./settings-credentials.js";
import { resolveSessionModelSelection } from "./model-catalog.js";
import { selectSessionModel } from "./select-session-model.js";
import { formatToolError } from "./face-error-text.js";
import {
  FEEDBACK_TEXT_MAX_CHARS,
  recordSessionFeedback,
} from "./session-feedback.js";
import {
  buildSessionStatusSnapshot,
  formatSessionStatusText,
} from "./session-status.js";
import {
  checkpointDiagnostic,
  formatCheckpointList,
  formatRestorePlan,
  formatRestoreResult,
  resolveRollbackTarget,
  workspaceCheckpointStoreForSession,
} from "./workspace-checkpoint.js";
import { resolveSessionCwd } from "./session-cwd.js";
import { resolveSessionInjectProfile } from "./resolve-inject-profile.js";
import { standingCatalogOptionsForInjectProfile } from "./skill-standing-options.js";
import { readWorkspaceInjectConvention } from "./workspace-inject-settings.js";

export type SlashRecipesLoader = () => Promise<readonly Recipe[]> | readonly Recipe[];

/**
 * Home system recipes (`{XRK_HOME}/recipes`, seeded by CLI) then workspace
 * `.agents/recipes` then `.xrk/recipes` (later id wins).
 *
 * @param harnessHome - optional harness home override (Face test `productDir` /
 *   `XRK_HOME`). Defaults to {@link resolveXrkHome}.
 */
export function defaultRecipesLoader(
  workspaceRoot: string,
  harnessHome?: string,
): SlashRecipesLoader {
  return async () => {
    const home = harnessHome?.trim()
      ? path.resolve(harnessHome)
      : resolveXrkHome();
    const homeRecipes = await loadOfficeRecipes(path.join(home, "recipes"));
    const agents = await loadOfficeRecipes(
      path.join(workspaceRoot, ".agents", "recipes"),
    );
    const product = await loadOfficeRecipes(
      path.join(workspaceRoot, ".xrk", "recipes"),
    );
    return mergeRecipesById(homeRecipes, agents, product);
  };
}

/** DSH command name (lowercase, no slash). */
const COMMAND_NAME = /^[a-z][a-z0-9_-]*$/u;

export interface FaceCommandDescriptor {
  readonly name: string;
  readonly description: string;
  readonly input?: { readonly hint: string };
}

export interface FaceCommandExecution {
  readonly commandId: string;
  readonly result: {
    readonly kind: "success" | "error";
    readonly text?: string;
  };
}

/**
 * Parse `/name` + remainder without normalizing trailing input.
 * Unknown / non-command lines → undefined（与 DSH `parseCommand` 同形）.
 */
export function parseFaceCommandLine(
  line: string,
): { readonly name: string; readonly rawInput: string } | undefined {
  const match = /^\/([a-z][a-z0-9_-]*)(?=$|[\t\n\r ])/u.exec(line);
  const name = match?.[1];
  if (!name) return undefined;
  return { name, rawInput: line.slice(match[0].length) };
}

export async function listFaceCommandDescriptors(
  loadRecipes: SlashRecipesLoader | undefined,
  plugins?: FaceRuntime["plugins"],
  /**
   * Commands the session's plugin host contributes (Claude Code mods).
   *
   * Listed **after** builtins and process plugins: a name Face already answers
   * must keep answering it, or a plugin could quietly take over `/compact`.
   * Recipes keep priority too — `/some-recipe` is a prompt template the user
   * wrote, and a plugin reusing that id would shadow it.
   */
  extras?: readonly FaceCommandDescriptor[],
): Promise<readonly FaceCommandDescriptor[]> {
  const pluginCommands = collectFacePluginCommands(plugins);
  const used = new Set(pluginCommands.map((c) => c.name));
  const fromPlugins: FaceCommandDescriptor[] = pluginCommands
    .filter((c) => COMMAND_NAME.test(c.name))
    .map((c) => ({
      name: c.name,
      description: c.description,
      ...(c.input ? { input: c.input } : {}),
    }));

  const recipes = loadRecipes ? await loadRecipes() : [];
  const builtins: FaceCommandDescriptor[] = [
    ...(used.has("compact")
      ? []
      : [
          {
            name: "compact",
            description: "Compact older conversation history",
          },
        ]),
    ...(used.has("export")
      ? []
      : [
          {
            name: "export",
            description: "Download this Session log as a ZIP archive",
          },
        ]),
    ...(used.has("feedback")
      ? []
      : [
          {
            name: "feedback",
            description: "Record feedback about this session",
            input: { hint: "<text>" },
          },
        ]),
    ...(used.has("goal")
      ? []
      : [
          {
            name: "goal",
            description: "Set or replace the session goal",
            input: { hint: "objective" },
          },
        ]),
    ...(used.has("permission")
      ? []
      : [
          {
            name: "permission",
            description:
              "Switch sandbox mode + approval policy (not the session tool badge)",
            input: { hint: "<mode>" },
          },
        ]),
    ...(used.has("mcp")
      ? []
      : [
          {
            name: "mcp",
            description:
              "List configured MCP servers and mount status (/mcp verbose for detail)",
            input: { hint: "[verbose]" },
          },
        ]),
    ...(used.has("status")
      ? []
      : [
          {
            name: "status",
            description: "Show session badge, permission, theme, model, cwd",
          },
        ]),
    ...(used.has("model")
      ? []
      : [
          {
            name: "model",
            description:
              "Show or switch provider/model (Codex-style /model provider/model)",
            input: { hint: "[provider/model]" },
          },
        ]),
    ...(used.has("theme")
      ? []
      : [
          {
            name: "theme",
            description: "Set appearance preference (live): light|dark|system",
            input: { hint: "light|dark|system" },
          },
        ]),
    ...(used.has("skills")
      ? []
      : [
          {
            name: "skills",
            description: "List workspace skills",
          },
        ]),
    ...(used.has("auto-review")
      ? []
      : [
          {
            name: "auto-review",
            description: "Toggle AI auto-review or approve a denied retry",
            input: { hint: "on|off|approve <n>" },
          },
        ]),
    ...(used.has("rollback")
      ? []
      : [
          {
            name: "rollback",
            description:
              "List or restore workspace file checkpoints (shadow git; not session.fork)",
            input: { hint: "[n|id|seq:N] [--prune] | plan <n|id>" },
          },
        ]),
  ];
  used.add("goal");
  used.add("permission");
  used.add("plan");
  used.add("mcp");
  used.add("status");
  used.add("model");
  used.add("theme");
  used.add("skills");
  used.add("auto-review");
  used.add("rollback");
  used.add("compact");
  used.add("export");
  used.add("feedback");
  // Recipes stay listed for discovery; Face does not execute them — session.prompt
  // admits `/id` so assemble expands (skills/recipes). Builtins/plugins only here.
  const fromRecipes = recipes
    .filter((r) => COMMAND_NAME.test(r.id) && !used.has(r.id))
    .map((r) => {
      const hint = r.parameters.map((p) => p.name).join(" ");
      return {
        name: r.id,
        description: `${r.description ?? r.title} (expands into the prompt)`,
        ...(hint ? { input: { hint } } : {}),
      };
    });

  const reserved = new Set([
    ...used,
    ...fromRecipes.map((descriptor) => descriptor.name),
  ]);
  const fromMods: FaceCommandDescriptor[] = (extras ?? [])
    .filter((c) => COMMAND_NAME.test(c.name) && !reserved.has(c.name))
    .map((c) => ({
      name: c.name,
      description: c.description,
      ...(c.input ? { input: c.input } : {}),
    }));

  return [...fromPlugins, ...builtins, ...fromMods, ...fromRecipes].sort((a, b) =>
    a.name < b.name ? -1 : 1,
  );
}

/**
 * Execute a Face builtin or process `kind: commands` plugin.
 * Workspace recipes are listed but not executed here — return `undefined` so
 * `session.prompt` admits the slash line and assemble expands it.
 * Miss (syntax / unknown name) → `undefined`（不入账，与 DSH 一致）.
 */
export async function executeFaceCommand(
  runtime: FaceRuntime,
  sessionId: string,
  line: string,
): Promise<FaceCommandExecution | undefined> {
  const parsed = parseFaceCommandLine(line);
  if (!parsed) return undefined;

  const pluginHit = collectFacePluginCommands(runtime.plugins).find(
    (c) => c.name === parsed.name,
  );
  if (pluginHit) {
    return settlePluginCommand(runtime, sessionId, parsed, pluginHit);
  }

  if (parsed.name === "goal") {
    const created = runtime.goals.create(sessionId, parsed.rawInput);
    if (!created.ok) {
      return appendCommandPair(runtime, sessionId, parsed, {
        kind: "error",
        text: formatToolError(created.error),
      });
    }
    return appendCommandPair(runtime, sessionId, parsed, {
      kind: "success",
      text: `goal ${created.value.ref.id}`,
    });
  }

  if (parsed.name === "permission") {
    const name = parsed.rawInput.trim();
    const autoLive = runtime.permissionAuto.isLive();
    if (name === "") {
      const current = permissionSelectFromEvents(
        readSessionEvents(runtime.store, sessionId),
        { autoLive },
      ).currentValue;
      return appendCommandPair(runtime, sessionId, parsed, {
        kind: "success",
        text: `current permission mode ${current} (available: ${runtime.permissionAuto.catalogNames().join(", ")})`,
      });
    }
    // Settings / Access apply to coding workspaces; IM / 奇创 stay full access.
    if (
      isOrchestrationWorkspaceId(runtime.workspaces.workspaceIdOf(sessionId))
    ) {
      return appendCommandPair(runtime, sessionId, parsed, {
        kind: "error",
        text: "permission locked to full access on IM / Xiangyang",
      });
    }
    const applied = applyPermissionPreset(runtime.store, sessionId, name, {
      ...(runtime.hasPtyActivity
        ? { hasPtyActivity: () => runtime.hasPtyActivity!() }
        : {}),
      autoGate: runtime.permissionAuto,
    });
    if (!applied.ok) {
      return appendCommandPair(runtime, sessionId, parsed, {
        kind: "error",
        text: applied.message,
      });
    }
    // Path / approval / read-only gates read session knobs live — no agent
    // invalidate. Mid-turn /permission stays seamless.
    return appendCommandPair(runtime, sessionId, parsed, {
      kind: "success",
      text: `permission mode ${name}`,
    });
  }

  if (parsed.name === "mcp") {
    const arg = parsed.rawInput.trim().toLowerCase();
    if (arg !== "" && arg !== "verbose") {
      return appendCommandPair(runtime, sessionId, parsed, {
        kind: "error",
        text: "Usage: /mcp [verbose]. Attach or edit servers in Plugins.",
      });
    }
    return appendCommandPair(runtime, sessionId, parsed, {
      kind: "success",
      text: formatMcpInventoryText(runtime, { verbose: arg === "verbose" }),
    });
  }

  if (parsed.name === "status") {
    if (parsed.rawInput.trim().length > 0) {
      return appendCommandPair(runtime, sessionId, parsed, {
        kind: "error",
        text: "Usage: /status",
      });
    }
    const text = formatSessionStatusText(
      buildSessionStatusSnapshot(runtime, sessionId),
    );
    return appendCommandPair(runtime, sessionId, parsed, {
      kind: "success",
      text,
    });
  }

  if (parsed.name === "theme") {
    const pref = parsed.rawInput.trim().toLowerCase();
    if (pref !== "light" && pref !== "dark" && pref !== "system") {
      return appendCommandPair(runtime, sessionId, parsed, {
        kind: "error",
        text: "Usage: /theme light|dark|system",
      });
    }
    const mut = await settingsMutateFace(runtime, {
      ns: "ui-theme",
      ops: [{ op: "set", path: ["preference"], value: pref }],
    });
    if (!mut.ok) {
      return appendCommandPair(runtime, sessionId, parsed, {
        kind: "error",
        text: formatToolError(mut.error),
      });
    }
    return appendCommandPair(runtime, sessionId, parsed, {
      kind: "success",
      text: `Appearance ${pref} (live)`,
    });
  }

  if (parsed.name === "model") {
    const raw = parsed.rawInput.trim();
    if (!raw) {
      const model = resolveSessionModelSelection(runtime, sessionId);
      return appendCommandPair(runtime, sessionId, parsed, {
        kind: "success",
        text: `Current model: ${model.provider}/${model.model}${
          model.reasoningEffort ? ` (effort ${model.reasoningEffort})` : ""
        }\nSwitch: /model <provider>/<model>`,
      });
    }
    const slash = raw.indexOf("/");
    const provider =
      slash > 0 ? raw.slice(0, slash).trim() : raw.split(/\s+/)[0] ?? "";
    const model =
      slash > 0
        ? raw.slice(slash + 1).trim().split(/\s+/)[0] ?? ""
        : raw.split(/\s+/).slice(1).join(" ").trim();
    if (!provider || !model) {
      return appendCommandPair(runtime, sessionId, parsed, {
        kind: "error",
        text: "Usage: /model [provider/model]",
      });
    }
    const selected = await selectSessionModel(runtime, {
      sessionId,
      provider,
      model,
    });
    if (!selected.ok) {
      return appendCommandPair(runtime, sessionId, parsed, {
        kind: "error",
        text: formatToolError(selected.error),
      });
    }
    return appendCommandPair(runtime, sessionId, parsed, {
      kind: "success",
      text: `Model set to ${selected.value.selected.provider}/${selected.value.selected.model}`,
    });
  }

  if (parsed.name === "skills") {
    if (parsed.rawInput.trim().length > 0) {
      return appendCommandPair(runtime, sessionId, parsed, {
        kind: "error",
        text: "Usage: /skills",
      });
    }
    const skillsRoot = path.resolve(resolveSessionCwd(runtime, sessionId));
    const injectProfile = resolveSessionInjectProfile(runtime, sessionId);
    const convention = readWorkspaceInjectConvention(runtime.settingsNamespaces);
    const catalogOpts = standingCatalogOptionsForInjectProfile(
      skillsRoot,
      injectProfile,
      {
        homeVendors: convention.homeVendors,
        workspaceVendors: convention.workspaceVendors,
        ...(convention.extraStandingRoots.length > 0
          ? { extraStandingRoots: convention.extraStandingRoots }
          : {}),
        ...(convention.extraWorkspaceRoots.length > 0
          ? { extraWorkspaceRoots: convention.extraWorkspaceRoots }
          : {}),
      },
    );
    const { skillCatalogEnabled, ...listOpts } = catalogOpts;
    if (!skillCatalogEnabled) {
      return appendCommandPair(runtime, sessionId, parsed, {
        kind: "success",
        text: "Skills catalog is off for this session's inject profile.",
      });
    }
    const skills = await listStandingCatalogSkills(listOpts);
    if (skills.length === 0) {
      return appendCommandPair(runtime, sessionId, parsed, {
        kind: "success",
        text: "No skills found under product-home / workspace skill roots.",
      });
    }
    const lines = skills.map((s) => {
      const desc = s.description?.trim()
        ? ` — ${s.description.trim().slice(0, 80)}`
        : "";
      return `- ${s.name}${desc}`;
    });
    return appendCommandPair(runtime, sessionId, parsed, {
      kind: "success",
      text: `Skills (${skills.length}):\n${lines.join("\n")}`,
    });
  }

  if (parsed.name === "auto-review") {
    const snap = runtime.projections.snapshot(sessionId) as {
      autoReview?: { enabled?: boolean };
    };
    const current = snap.autoReview;
    const enabledBefore = current?.enabled ?? false;
    const action = parseAutoReviewSlashInput(parsed.rawInput);
    let text: string;
    if (action?.kind === "approve") {
      const outcome = approvePendingAutoReview(
        runtime.approvals,
        sessionId,
        action.index,
      );
      runtime.autoReviewSlashPersist?.(parsed.rawInput);
      text =
        outcome.kind === "allowed"
          ? outcome.note
          : `auto-review approve: ${outcome.note}`;
    } else {
      text = narrateAutoReviewCommand(parsed.rawInput, enabledBefore);
      runtime.autoReviewSlashPersist?.(parsed.rawInput);
    }
    return appendCommandPair(
      runtime,
      sessionId,
      parsed,
      { kind: "success", text },
      undefined,
      parsed.rawInput,
    );
  }

  if (parsed.name === "plan") {
    // Legacy slash: settle inactive so old `command/run name=plan` does not
    // leave projection pending. Not advertised in commands/list.
    const execution = appendCommandPair(runtime, sessionId, parsed, {
      kind: "success",
      text: "ok",
    });
    commitPlanMode(runtime.store, sessionId, false);
    return execution;
  }

  if (parsed.name === "export") {
    if (parsed.rawInput.trim().length > 0) {
      return appendCommandPair(runtime, sessionId, parsed, {
        kind: "error",
        text: "The Web /export command does not accept a path.",
      });
    }
    return appendCommandPair(runtime, sessionId, parsed, {
      kind: "success",
      text: "Session log download requested.",
    });
  }

  if (parsed.name === "feedback") {
    const text = parsed.rawInput.trim();
    if (!text) {
      return appendCommandPair(
        runtime,
        sessionId,
        parsed,
        {
          kind: "error",
          text: "Feedback text is required. Usage: /feedback <text>",
        },
        undefined,
        null,
      );
    }
    if (text.length > FEEDBACK_TEXT_MAX_CHARS) {
      return appendCommandPair(
        runtime,
        sessionId,
        parsed,
        {
          kind: "error",
          text: `Feedback text must be at most ${FEEDBACK_TEXT_MAX_CHARS} characters.`,
        },
        undefined,
        null,
      );
    }
    const commandId = mintCommandId();
    const ts = Date.now();
    runtime.store.append(sessionId, {
      type: "command/run",
      ts,
      commandId,
      name: "feedback",
      source: { kind: "user" },
    });
    recordSessionFeedback(
      runtime.store,
      sessionId,
      { text },
      {
        ...(runtime.feedbackSlicesDir !== undefined
          ? { slicesDir: runtime.feedbackSlicesDir }
          : {}),
        ts: ts + 1,
      },
    );
    const summarySeq = sessionEventCount(runtime.store, sessionId);
    const ack = `Feedback recorded for session ${sessionId}. Session sharing is not configured.`;
    runtime.store.append(sessionId, {
      type: "command/done",
      ts: ts + 2,
      commandId,
      kind: "success",
      text: ack,
      sourceEventSeq: summarySeq,
    });
    return {
      commandId,
      result: {
        kind: "success",
        text: ack,
      },
    };
  }

  if (parsed.name === "compact") {
    if (parsed.rawInput.trim().length > 0) {
      return appendCommandPair(runtime, sessionId, parsed, {
        kind: "error",
        text: "Usage: /compact (no arguments)",
      });
    }
    const agent = await runtime.resolveAgent(sessionId);
    if (agent.isBusy()) {
      return appendCommandPair(runtime, sessionId, parsed, {
        kind: "error",
        text: "Compaction is unavailable because this process has an active compaction, or the agent is not idle.",
      });
    }
    if (!agent.compactNow) {
      return appendCommandPair(runtime, sessionId, parsed, {
        kind: "error",
        text: "Compaction is unavailable on this agent.",
      });
    }
    try {
      const out = await agent.compactNow();
      if (!out.compacted) {
        const text =
          out.reason === "busy"
            ? "Compaction is unavailable because this process has an active compaction, or the agent is not idle."
            : out.reason === "summary"
              ? "Compaction could not produce a useful summary. The conversation is unchanged."
              : "No compactable history yet.";
        return appendCommandPair(runtime, sessionId, parsed, {
          kind: out.reason === "empty" ? "success" : "error",
          text,
        });
      }
      return appendCommandPair(
        runtime,
        sessionId,
        parsed,
        {
          kind: "success",
          text: `Compacted ${out.shadowedMessages ?? 0} history items (~${out.shadowedTokens ?? 0} tokens).`,
        },
        undefined,
        undefined,
        out.summarySeq,
      );
    } catch (err) {
      return appendCommandPair(runtime, sessionId, parsed, {
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (parsed.name === "rollback") {
    const tokens = parsed.rawInput.trim().split(/\s+/u).filter(Boolean);
    const prune = tokens.includes("--prune");
    const args = tokens.filter((t) => t !== "--prune");
    try {
      const store = workspaceCheckpointStoreForSession(runtime, sessionId);
      const sessionRows = store
        .list()
        .filter((r) => r.sessionId === sessionId);

      if (args.length === 0) {
        return appendCommandPair(runtime, sessionId, parsed, {
          kind: "success",
          text: formatCheckpointList(
            sessionRows,
            checkpointDiagnostic(runtime, sessionId, sessionRows),
          ),
        });
      }

      if (args[0] === "plan") {
        const token = args.slice(1).join(" ").trim();
        if (!token) {
          return appendCommandPair(runtime, sessionId, parsed, {
            kind: "error",
            text: "Usage: /rollback plan <n|id|seq:N>",
          });
        }
        const target = resolveRollbackTarget(store, sessionId, token);
        if (!target) {
          return appendCommandPair(runtime, sessionId, parsed, {
            kind: "error",
            text: `Unknown checkpoint ${token}`,
          });
        }
        const plan = await store.planRestore(target.id);
        return appendCommandPair(runtime, sessionId, parsed, {
          kind: "success",
          text: formatRestorePlan(plan),
        });
      }

      const token = args.join(" ").trim();
      const target = resolveRollbackTarget(store, sessionId, token);
      if (!target) {
        const diagnostic = checkpointDiagnostic(runtime, sessionId, sessionRows);
        return appendCommandPair(runtime, sessionId, parsed, {
          kind: "error",
          text: [
            `Unknown checkpoint ${token}. Try /rollback to list.`,
            ...(diagnostic ? [`Diagnosis: ${diagnostic}`] : []),
          ].join("\n"),
        });
      }
      const result = await store.restore(target.id, { prune });
      const eventCount = sessionEventCount(runtime.store, sessionId);
      const chatSeq = target.seq;
      // `seq:N` resolves to the newest point at or before N — say so when the
      // point is older, otherwise "restored seq 4" for a `seq:38` request
      // reads like a bug.
      const requestedSeq = /^seq:(-?\d+)$/iu.exec(token);
      const seqNote =
        requestedSeq !== null && Number(requestedSeq[1]) !== chatSeq
          ? ` Nearest point is seq ${chatSeq} (at or before ${requestedSeq[1]}); no checkpoint was taken in between.`
          : "";
      return appendCommandPair(runtime, sessionId, parsed, {
        kind: "success",
        text:
          formatRestoreResult({
            ...result,
            chatSeq,
            eventCount,
            chatAhead: eventCount > chatSeq,
            chatTruncated: false,
          }) + seqNote,
      });
    } catch (err) {
      const diagnostic = checkpointDiagnostic(
        runtime,
        sessionId,
        workspaceCheckpointStoreForSession(runtime, sessionId)
          .list()
          .filter((r) => r.sessionId === sessionId),
      );
      return appendCommandPair(runtime, sessionId, parsed, {
        kind: "error",
        text: [
          err instanceof Error ? err.message : String(err),
          ...(diagnostic ? [`Diagnosis: ${diagnostic}`] : []),
        ].join("\n"),
      });
    }
  }

  // Last resort: commands the session's plugin host registered (Claude Code
  // mods). Asked after everything Face knows, so a builtin or process plugin
  // always wins a name a plugin happens to reuse.
  const source = await pluginCommandSource(runtime, sessionId);
  if (source !== undefined) {
    const hit = source.list().find((command) => command.name === parsed.name);
    if (hit !== undefined) {
      return settleHostCommand(runtime, sessionId, parsed, source);
    }
  }

  // Recipes / unknown names: not Face commands — caller admits as text.
  return undefined;
}

function mintCommandId(): string {
  return `cmd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * The extra command source the session's agent carries, if its host wraps one.
 *
 * `resolveAgent` is cached Host-side, so this does not rebuild a composition;
 * a session that never had an agent gets one here, which is what makes the
 * plugin's `session.start` registrations exist in the first place.
 */
async function pluginCommandSource(
  runtime: FaceRuntime,
  sessionId: string,
): Promise<PluginCommandSource | undefined> {
  const agent = await runtime
    .resolveAgent(sessionId)
    .catch(() => undefined);
  return agent?.pluginCommands;
}

/**
 * Run one command off a host-contributed source.
 *
 * The source appends its own `command/run` / `command/done` pair and reports
 * the id (its contract), so this records nothing: a typed `/name` and a
 * `$.command.run` from inside a plugin leave one pair each, never two.
 */
async function settleHostCommand(
  runtime: FaceRuntime,
  sessionId: string,
  parsed: { readonly name: string; readonly rawInput: string },
  source: PluginCommandSource,
): Promise<FaceCommandExecution> {
  try {
    const execution = await source.execute(`/${parsed.name}${parsed.rawInput}`);
    if (execution !== undefined) return execution;
  } catch (err) {
    // A source that throws instead of answering still leaves the run visible.
    return appendCommandPair(runtime, sessionId, parsed, {
      kind: "error",
      text: err instanceof Error ? err.message : String(err),
    });
  }
  return appendCommandPair(runtime, sessionId, parsed, {
    kind: "error",
    text: `/${parsed.name} is registered but answered nothing`,
  });
}

async function settlePluginCommand(
  runtime: FaceRuntime,
  sessionId: string,
  parsed: { readonly name: string; readonly rawInput: string },
  command: FacePluginCommand,
): Promise<FaceCommandExecution> {
  const commandId = mintCommandId();
  let result: { kind: "success" | "error"; text?: string };
  try {
    result = await command.handler({
      sessionId,
      rawInput: parsed.rawInput,
      commandId,
    });
  } catch (err) {
    result = {
      kind: "error",
      text: err instanceof Error ? err.message : String(err),
    };
  }
  return appendCommandPair(runtime, sessionId, parsed, result, commandId);
}

function appendCommandPair(
  runtime: FaceRuntime,
  sessionId: string,
  parsed: { readonly name: string; readonly rawInput: string },
  result: { kind: "success" | "error"; text?: string },
  commandId?: string,
  args?: string | null,
  sourceEventSeq?: number,
): FaceCommandExecution {
  const id = commandId ?? mintCommandId();
  const ts = Date.now();
  const recorded =
    args === null
      ? undefined
      : args !== undefined
        ? args
        : parsed.rawInput
          ? parsed.rawInput
          : undefined;
  runtime.store.append(sessionId, {
    type: "command/run",
    ts,
    commandId: id,
    name: parsed.name,
    source: { kind: "user" },
    ...(recorded !== undefined ? { args: recorded } : {}),
  });
  runtime.store.append(sessionId, {
    type: "command/done",
    ts: ts + 1,
    commandId: id,
    kind: result.kind,
    ...(result.text !== undefined ? { text: result.text } : {}),
    ...(sourceEventSeq !== undefined ? { sourceEventSeq } : {}),
  });
  return { commandId: id, result };
}

/**
 * Face-level slash on `session.prompt`.
 * DSH unary value only allows `command.kind: "success"` — unknown `/name`
 * is not a command (admit as text). Failed known command → `command-error`.
 */
export async function tryFaceSlashCommand(
  runtime: FaceRuntime,
  sessionId: string,
  text: string,
): Promise<FaceRpcResult<{
  accepted: true;
  command?: { kind: "success"; text?: string };
}> | undefined> {
  const trimmed = text.trim();
  if (!parseFaceCommandLine(trimmed)) return undefined;
  const execution = await executeFaceCommand(runtime, sessionId, trimmed);
  if (!execution) return undefined;
  if (execution.result.kind === "error") {
    return {
      ok: false,
      error: {
        code: "command-error",
        message: execution.result.text ?? "command failed",
      },
    };
  }
  return {
    ok: true,
    value: {
      accepted: true,
      command: {
        kind: "success",
        ...(execution.result.text !== undefined
          ? { text: execution.result.text }
          : {}),
      },
    },
  };
}
