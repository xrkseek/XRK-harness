#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const r = spawnSync("npx", ["tsc", "-b", "--pretty", "false"], {
  stdio: "inherit",
  shell: true,
  cwd: ROOT,
});
if (r.status !== 0) process.exit(r.status ?? 1);

// CLI listen-critical cold bundle (Desktop already builds host.cold.js).
const cold = spawnSync(
  process.execPath,
  [path.join("apps", "cli", "scripts", "bundle-serve-cold.mjs")],
  { stdio: "inherit", cwd: ROOT },
);
if (cold.status !== 0) process.exit(cold.status ?? 1);

process.exit(0);
