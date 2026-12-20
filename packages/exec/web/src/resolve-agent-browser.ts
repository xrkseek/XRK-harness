/**
 * Resolve the Vercel Labs `agent-browser` CLI binary.
 * Precedence: env → native binary under host/cwd/`XRK_HOME/tools` node_modules → PATH name.
 */

import { accessSync, constants as fsConstants } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

function isPresent(candidate: string): boolean {
  try {
    accessSync(candidate, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/** Platform-native binary filenames shipped by the npm postinstall. */
function nativeNames(binName: string): string[] {
  const { platform, arch } = process;
  if (platform === "win32") {
    return [
      `${binName}-win32-${arch}.exe`,
      `${binName}-win32-x64.exe`,
      `${binName}-win32-arm64.exe`,
    ];
  }
  if (platform === "darwin") {
    return [
      `${binName}-darwin-${arch}`,
      `${binName}-darwin-arm64`,
      `${binName}-darwin-x64`,
    ];
  }
  return [
    `${binName}-linux-${arch}`,
    `${binName}-linux-x64`,
    `${binName}-linux-arm64`,
    `${binName}-linux-musl-x64`,
    `${binName}-linux-musl-arm64`,
  ];
}

function pushPackageBins(out: string[], packageRoot: string, binName: string): void {
  const binDir = path.join(packageRoot, "bin");
  // Prefer native .exe before extensionless shims (Windows cannot execFile shims).
  out.push(path.join(binDir, `${binName}.exe`));
  for (const name of nativeNames(binName)) {
    out.push(path.join(binDir, name));
  }
  out.push(path.join(binDir, binName), path.join(binDir, `${binName}.js`));
}

function isSpawnableCandidate(candidate: string): boolean {
  if (!isPresent(candidate)) return false;
  if (process.platform !== "win32") return true;
  const base = path.basename(candidate).toLowerCase();
  if (base.endsWith(".exe") || base.endsWith(".cmd") || base.endsWith(".bat")) {
    return true;
  }
  // Extensionless npm shim — not spawnable via execFile on Windows.
  if (base === "agent-browser" || !path.extname(base)) return false;
  return true;
}

/** Monorepo / Desktop Host / user-vendor roots that ship the CLI under node_modules. */
function searchRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const cwd = process.cwd();
  const roots = [
    cwd,
    path.resolve(cwd, ".."),
    path.join(cwd, "apps", "desktop-host"),
    path.resolve(cwd, "..", "apps", "desktop-host"),
    path.join(cwd, "desktop-host"),
  ];
  const xrkHome = String(env.XRK_HOME ?? "").trim();
  if (xrkHome) {
    roots.push(
      path.join(xrkHome, "tools", "agent-browser"),
      path.join(xrkHome, "tools"),
    );
  }
  // Dedupe while preserving order.
  return [...new Set(roots.map((r) => path.normalize(r)))];
}

function candidates(
  binName: string,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const out: string[] = [];
  const packageName = "agent-browser";
  const resourcesPath = (process as NodeJS.Process & {
    resourcesPath?: string;
  }).resourcesPath;
  const resources = typeof resourcesPath === "string" ? resourcesPath : "";
  if (resources) {
    const hostMods = path.join(resources, "host", "node_modules");
    // Native package bins BEFORE .bin shims.
    pushPackageBins(out, path.join(hostMods, packageName), binName);
    out.push(
      path.join(hostMods, ".bin", `${binName}.cmd`),
      path.join(hostMods, ".bin", `${binName}.exe`),
      path.join(hostMods, ".bin", binName),
    );
  }
  for (const root of searchRoots(env)) {
    const mods = path.join(root, "node_modules");
    pushPackageBins(out, path.join(mods, packageName), binName);
    out.push(
      path.join(mods, ".bin", `${binName}.cmd`),
      path.join(mods, ".bin", `${binName}.exe`),
      path.join(mods, ".bin", binName),
    );
  }
  for (const pkgJsonPath of [
    path.join(process.cwd(), "package.json"),
    path.join(process.cwd(), "apps", "desktop-host", "package.json"),
  ]) {
    try {
      const req = createRequire(pkgJsonPath);
      const pkgJson = req.resolve(`${packageName}/package.json`);
      pushPackageBins(out, path.dirname(pkgJson), binName);
    } catch {
      // package not reachable from this package.json
    }
  }
  try {
    const req = createRequire(import.meta.url);
    const pkgJson = req.resolve(`${packageName}/package.json`);
    pushPackageBins(out, path.dirname(pkgJson), binName);
  } catch {
    // not installed beside this module
  }
  return out;
}

/**
 * @param env - process env (tests inject).
 * @returns absolute path or bare `agent-browser` for PATH lookup.
 */
export function resolveAgentBrowserBin(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const override = String(env.XRK_AGENT_BROWSER ?? "").trim();
  if (override) return override;
  for (const candidate of candidates("agent-browser", env)) {
    if (isSpawnableCandidate(candidate)) return candidate;
  }
  return "agent-browser";
}

/**
 * Pin `XRK_AGENT_BROWSER` to an absolute binary when Host/cwd ships it.
 * Call at composition build so browser_* does not depend on PATH.
 */
export function pinAgentBrowserEnv(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const bin = resolveAgentBrowserBin(env);
  if (bin !== "agent-browser" && path.isAbsolute(bin)) {
    env.XRK_AGENT_BROWSER = bin;
  }
  return bin;
}

/** Vendor install prefix for CLI users (`xrkh prepare tools`). */
export function agentBrowserVendorPrefix(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const home =
    String(env.XRK_HOME ?? "").trim() ||
    path.join(os.homedir(), ".xrk");
  return path.join(path.resolve(home), "tools", "agent-browser");
}
