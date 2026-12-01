#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NODE = process.execPath;

const major = Number(process.versions.node.split(".")[0]);
if (!Number.isFinite(major) || major < 26) {
  console.error(
    `xrk-harness requires Node.js >= 26 (current: ${process.versions.node}). See .nvmrc.`,
  );
  process.exit(1);
}

/**
 * Directory of the first non-Cursor-helper `node` on PATH (Windows).
 * Do not hard-code a drive letter — Node may live on nvm/fnm/other disks.
 */
function resolveSystemNodeDir(env) {
  if (process.platform !== "win32") return null;
  try {
    const probed = spawnSync("where.exe", ["node"], {
      encoding: "utf8",
      env,
      windowsHide: true,
    });
    const lines = String(probed.stdout ?? "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .filter(
        (line) =>
          !/cursor[\\/].*helpers[\\/]node\.exe$/i.test(line),
      );
    if (lines[0]) return path.dirname(lines[0]);
  } catch {
    // fall through
  }
  const programFiles = env.ProgramFiles;
  if (typeof programFiles === "string" && programFiles.length > 0) {
    const candidate = path.join(programFiles, "nodejs");
    if (existsSync(path.join(candidate, "node.exe"))) return candidate;
  }
  return null;
}

/** Keep forked Vitest workers on Node ≥26 while preserving Windows system tools. */
function childEnv() {
  const env = { ...process.env };
  if (process.platform !== "win32") return env;

  const systemNode = resolveSystemNodeDir(env);
  const systemRoot = env.SystemRoot ?? "C:\\Windows";
  const programFiles = env.ProgramFiles ?? "C:\\Program Files";
  const essentials = [
    ...(systemNode ? [systemNode] : []),
    path.join(programFiles, "Git", "cmd"),
    path.join(systemRoot, "System32"),
    path.join(systemRoot, "System32", "Wbem"),
    systemRoot,
  ];
  const segments = (env.PATH ?? "")
    .split(";")
    .filter(
      (segment) =>
        segment.length > 0 && !/cursor[\\/].*helpers/i.test(segment),
    );
  const seen = new Set(segments.map((segment) => segment.toLowerCase()));
  for (const dir of essentials) {
    if (!seen.has(dir.toLowerCase())) {
      segments.push(dir);
      seen.add(dir.toLowerCase());
    }
  }
  if (!systemNode) {
    env.PATH = segments.join(";");
    return env;
  }
  const rest = segments.filter(
    (segment) => segment.toLowerCase() !== systemNode.toLowerCase(),
  );
  env.PATH = [systemNode, ...rest].join(";");
  return env;
}

function runNode(entry, args, { quiet = false } = {}) {
  const r = spawnSync(NODE, [entry, ...args], {
    // Quiet: keep GH Actions from treating stub emit `error TS` lines as
    // check annotations; status still gates exit.
    stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit",
    cwd: ROOT,
    env: childEnv(),
    encoding: "utf8",
  });
  if (r.status !== 0) {
    if (quiet) {
      if (r.stdout) process.stdout.write(r.stdout);
      if (r.stderr) process.stderr.write(r.stderr);
    }
    process.exit(r.status ?? 1);
  }
}

/** Kernel + CLI paths mirrored by root tsconfig.json references (not product shell / DSH stubs). */
const LINT_PATHS = [
  "packages/kernel",
  "packages/compose",
  "packages/protocol",
  "packages/core",
  "packages/llm",
  "packages/mcp",
  "packages/attachment",
  "packages/exec",
  "packages/workspace",
  "packages/policy",
  "packages/code-runtime",
  "packages/testkit",
  "packages/session",
  "packages/server",
  "packages/web-runtime",
  "packages/sdk",
  "packages/claude-code-mods",
  "presets",
  "apps/cli/src",
  "apps/desktop/src",
  "apps/desktop-host/src",
];

// Invoke repo-local CLIs through this script's Node (≥26), not `pnpm exec`
// (global pnpm on Windows may spawn IDE-bundled Node 22).
//
// Stub `lib/types` are gitignored (`packages/stubs/**/lib/`). Packages such as
// `@xrkseek/claude-code-mods` resolve `@xrkseek/xrk-*` via those emits — CI
// checkouts have no prior local build, so emit before `tsc -b`.
process.stdout.write("check: emit stub types…\n");
runNode(path.join(ROOT, "scripts/emit-stub-types.mjs"), [], { quiet: true });

// Shape/brand glyph tables are *generated* from the SVG engine (rings.js is the
// single source). `--check` fails on drift, so editing a ring silhouette can
// never ship a picker icon that no longer matches the ball it draws.
runNode(path.join(ROOT, "scripts/gen-shape-glyphs.mjs"), ["--check"]);

runNode(path.join(ROOT, "node_modules/typescript/bin/tsc"), [
  "-b",
  "--pretty",
  "false",
]);
// Design-token contract (undefined vars · WCAG AA · focus-ring · container names).
runNode(path.join(ROOT, "scripts/check-design-tokens.mjs"), []);
runNode(path.join(ROOT, "node_modules/eslint/bin/eslint.js"), [
  ...LINT_PATHS,
  "--cache",
  "--cache-location",
  ".eslintcache",
]);
// Desktop shell menus/dialogs: locale-owned copy (English fallback).
// Full Client tree shares this checker; AST roll-in deferred until inline copy migrates.
{
  const r = spawnSync(
    NODE,
    [
      "--experimental-strip-types",
      path.join(ROOT, "scripts/verify-client-ui-i18n.ts"),
      "--desktop-only",
    ],
    { stdio: "inherit", cwd: ROOT, env: childEnv() },
  );
  if (r.status !== 0) process.exit(r.status ?? 1);
}
{
  const r = spawnSync(
    NODE,
    [
      "--experimental-strip-types",
      path.join(ROOT, "scripts/verify-locale-parity.ts"),
    ],
    { stdio: "inherit", cwd: ROOT, env: childEnv() },
  );
  if (r.status !== 0) process.exit(r.status ?? 1);
}
{
  const r = spawnSync(
    NODE,
    [
      "--experimental-strip-types",
      path.join(ROOT, "scripts/verify-first-party-plug.ts"),
    ],
    { stdio: "inherit", cwd: ROOT, env: childEnv() },
  );
  if (r.status !== 0) process.exit(r.status ?? 1);
}
{
  const r = spawnSync(
    NODE,
    [
      "--experimental-strip-types",
      path.join(ROOT, "scripts/verify-release-notes-version.ts"),
    ],
    { stdio: "inherit", cwd: ROOT, env: childEnv() },
  );
  if (r.status !== 0) process.exit(r.status ?? 1);
}
runNode(path.join(ROOT, "node_modules/vitest/vitest.mjs"), ["run"]);
runNode(path.join(ROOT, "node_modules/vitest/vitest.mjs"), [
  "run",
  "--config",
  "vitest.kernel.config.ts",
  "--coverage",
]);
