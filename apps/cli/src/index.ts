import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { helpText, parseArgs } from "./parse-args.js";
import { jsonFlagRequested, writeJsonError } from "./json-stream.js";
import { readCliVersion } from "./product-paths.js";

/**
 * Arm Node ≥22 compile cache before Host command modules load.
 * Desktop child already sets `NODE_COMPILE_CACHE`; CLI `web`/`serve` did not —
 * every cold start re-parsed the server-host ESM graph (~1s+).
 */
export function armCliNodeCompileCache(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const existing = env.NODE_COMPILE_CACHE?.trim();
  if (existing) return existing;
  const home =
    env.XRK_HOME?.trim() ||
    env.XRK_DSH_HOME?.trim() ||
    env.DSH_HOME?.trim() ||
    path.join(homedir(), ".xrk");
  const dir = path.join(path.resolve(home), "cache", "cli-compile");
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    return undefined;
  }
  env.NODE_COMPILE_CACHE = dir;
  return dir;
}

export { helpText, parseArgs, readCliVersion };
// Home-seed helpers: import `@xrkseek/harness-cli/home-seeds` (not this barrel) —
// re-exporting them here forced every `xrkh` invocation to parse the seed tree
// module before the first log line.

/**
 * Commands that host an agent runtime → the surface the model should assume.
 * `tui` is absent on purpose: it attaches to an existing Host, so the surface
 * stays whatever the Host declared.
 */
const COMMAND_SURFACE: Partial<Record<string, string>> = {
  serve: "web",
  run: "cli",
  acp: "acp",
};

/**
 * Declare `XRK_SURFACE` for Host-hosting commands (feeds the model's
 * `## Runtime surface` inject). Never overrides an inherited value — the
 * Desktop Host declares `desktop` before any CLI command could run.
 * @param command - parsed CLI command.
 */
export function declareRuntimeSurface(command: string): void {
  const surface = COMMAND_SURFACE[command];
  if (surface === undefined) return;
  if (process.env.XRK_SURFACE === undefined) process.env.XRK_SURFACE = surface;
}

const HOST_RUNTIME_COMMANDS = new Set([
  "run",
  "serve",
  "acp",
  "restart",
  "tui",
]);

/** Host commands need Node ≥26 LTS (`AbortSignal.any`, `engines.node`). */
export function assertHostNodeRuntime(
  version = process.versions.node,
  abortAny = typeof AbortSignal.any === "function",
): void {
  const major = Number(version.split(".")[0] ?? 0);
  if (major < 26 || !abortAny) {
    throw new Error(
      `xrkh requires Node.js >= 26 LTS (current: v${version})`,
    );
  }
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (jsonFlagRequested(argv)) {
      writeJsonError(process.stdout, message);
    } else {
      console.error(`error: ${message}`);
      console.error(helpText());
    }
    return 1;
  }

  if (args.version && !args.help) {
    process.stdout.write(`${readCliVersion()}\n`);
    return 0;
  }

  if (args.command === "help" || args.help) {
    process.stdout.write(helpText());
    return 0;
  }

  declareRuntimeSurface(args.command);

  try {
    if (HOST_RUNTIME_COMMANDS.has(args.command)) {
      assertHostNodeRuntime();
      // Before dynamic-importing serve/run — otherwise every cold start
      // recompiles the server-host graph with an empty cache.
      armCliNodeCompileCache();
    }
    // Command modules are loaded lazily: bare `--version` / `--help` /
    // parse errors are answered before any command module (and its
    // `@xrkseek/server-*` dependency tree) is compiled. Commands that do
    // host an agent runtime (`serve`, `run`, `acp`) still pay the full tree,
    // but only when actually invoked.
    switch (args.command) {
      case "run": {
        process.stderr.write("xrkh: loading runtime…\n");
        const { runCommand } = await import("./commands/run.js");
        return await runCommand(args);
      }
      case "doctor": {
        const { runDoctor } = await import("./commands/doctor.js");
        const result = await runDoctor(args.workspace);
        for (const c of result.checks) {
          process.stdout.write(`${c.ok ? "ok" : "FAIL"}  ${c.name}: ${c.detail}\n`);
        }
        return result.ok ? 0 : 1;
      }
      case "prepare-tools": {
        const { runPrepareTools } = await import("./commands/prepare-tools.js");
        const result = await runPrepareTools({ force: args.force });
        for (const line of result.lines) {
          process.stdout.write(`${line}\n`);
        }
        if (!result.ok) {
          process.stderr.write(
            "prepare-tools incomplete — Desktop app ships both CLIs; or fix network/registry and retry.\n",
          );
        }
        return result.ok ? 0 : 1;
      }
      case "dump-config": {
        const { runDumpConfig } = await import("./commands/dump-config.js");
        await runDumpConfig(args);
        return 0;
      }
      case "serve": {
        // Visible before serve.js + server-host graph evaluate (cold disk).
        process.stderr.write("xrkh web: loading…\n");
        const { runServe } = await import("./commands/serve.js");
        return await runServe(args);
      }
      case "restart": {
        const { runRestart } = await import("./commands/restart.js");
        return await runRestart(args);
      }
      case "plugin": {
        const { runPlugin } = await import("./commands/plugin.js");
        return await runPlugin(args.pluginArgv);
      }
      case "skill": {
        const { runSkill } = await import("./commands/skill.js");
        return await runSkill(args.skillArgv);
      }
      case "mcp": {
        const { runMcp } = await import("./commands/mcp.js");
        return await runMcp(args.mcpArgv);
      }
      case "acp": {
        const { runAcp } = await import("./commands/acp.js");
        return await runAcp(args);
      }
      case "tui": {
        const { runTui } = await import("./commands/tui.js");
        return await runTui(args);
      }
      default:
        process.stdout.write(helpText());
        return 0;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (args.json) {
      writeJsonError(process.stdout, message);
    } else {
      console.error(`error: ${message}`);
    }
    return 1;
  }
}
