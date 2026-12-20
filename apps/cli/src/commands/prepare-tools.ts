/**
 * Install agent-browser + agent-desktop into `{XRK_HOME}/tools/*` so a clean
 * `npm i -g` CLI (which strips those CLIs from the tarball) can still run
 * browser_* and computer_use without a Desktop Host bundle.
 */

import { existsSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { resolveXrkHome } from "@xrkseek/server-config";
import {
  agentDesktopVendorPrefix,
  pinAgentDesktopEnv,
  resolveAgentDesktopBin,
} from "@xrkseek/exec-computer-use";
import {
  agentBrowserVendorPrefix,
  pinAgentBrowserEnv,
  resolveAgentBrowserBin,
  resolveAgentBrowserExecutable,
} from "@xrkseek/exec-web";

export interface PrepareToolsResult {
  readonly ok: boolean;
  readonly lines: readonly string[];
}

function npmInstall(pkg: string, prefix: string): { ok: boolean; detail: string } {
  mkdirSync(prefix, { recursive: true });
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawnSync(
    npm,
    [
      "install",
      "--prefix",
      prefix,
      "--no-save",
      "--no-fund",
      "--no-audit",
      pkg,
    ],
    {
      encoding: "utf8",
      timeout: 10 * 60 * 1000,
      windowsHide: true,
      env: {
        ...process.env,
        // Official registry only — matches release-net notes (no npmmirror).
        npm_config_registry:
          process.env.npm_config_registry?.trim() || "https://registry.npmjs.org/",
      },
    },
  );
  if (result.status === 0) {
    return { ok: true, detail: `installed ${pkg} → ${prefix}` };
  }
  const err = String(result.stderr || result.stdout || `exit ${result.status}`).trim();
  return {
    ok: false,
    detail: `npm install ${pkg} failed: ${err.slice(0, 400)}`,
  };
}

/**
 * Ensure browser + desktop agent CLIs resolve under this process env.
 * Idempotent: skips npm when a spawnable binary already resolves.
 */
export async function runPrepareTools(
  options: { readonly force?: boolean } = {},
): Promise<PrepareToolsResult> {
  const lines: string[] = [];
  const home = resolveXrkHome();
  process.env.XRK_HOME = home;
  lines.push(`XRK_HOME=${home}`);

  const force = options.force === true;
  let ok = true;

  const browserBefore = resolveAgentBrowserBin(process.env);
  if (force || browserBefore === "agent-browser" || !path.isAbsolute(browserBefore)) {
    const prefix = agentBrowserVendorPrefix(process.env);
    const installed = npmInstall("agent-browser@0.45.0", prefix);
    lines.push(installed.detail);
    ok = ok && installed.ok;
  } else {
    lines.push(`agent-browser already at ${browserBefore}`);
  }

  const desktopBefore = resolveAgentDesktopBin(process.env);
  if (force || desktopBefore === "agent-desktop" || !path.isAbsolute(desktopBefore)) {
    const prefix = agentDesktopVendorPrefix(process.env);
    const installed = npmInstall("agent-desktop@1.4.0", prefix);
    lines.push(installed.detail);
    ok = ok && installed.ok;
  } else {
    lines.push(`agent-desktop already at ${desktopBefore}`);
  }

  pinAgentBrowserEnv(process.env);
  pinAgentDesktopEnv(process.env);
  const browserBin = resolveAgentBrowserBin(process.env);
  const desktopBin = resolveAgentDesktopBin(process.env);
  lines.push(
    path.isAbsolute(browserBin)
      ? `resolve agent-browser=${browserBin}`
      : `resolve agent-browser=MISSING (run again or npm i -g agent-browser)`,
  );
  lines.push(
    path.isAbsolute(desktopBin)
      ? `resolve agent-desktop=${desktopBin}`
      : `resolve agent-desktop=MISSING (run again or npm i -g agent-desktop)`,
  );

  const chrome = resolveAgentBrowserExecutable(process.env, "auto");
  if (chrome) {
    lines.push(`system browser=${chrome}`);
  } else {
    lines.push(
      "system browser=MISSING — install Chrome or Edge, or run `agent-browser install` then set Settings → Browser → executable path",
    );
    // Missing Chromium is a soft fail on doctor; still mark prepare incomplete.
    ok = false;
  }

  if (!path.isAbsolute(browserBin) || !path.isAbsolute(desktopBin)) {
    ok = false;
  }

  return { ok, lines };
}

/** True when vendor prefixes already contain a package.json (installed once). */
export function vendorToolsPresent(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    existsSync(path.join(agentBrowserVendorPrefix(env), "node_modules", "agent-browser")) &&
    existsSync(path.join(agentDesktopVendorPrefix(env), "node_modules", "agent-desktop"))
  );
}
