#!/usr/bin/env node
/**
 * Publish staged @xrkseek/dsh-compat only (not harness-cli / sdk).
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STAGE = path.join(ROOT, ".release", "dsh-compat");

function run(cmd, args, cwd = ROOT) {
  const r = spawnSync(cmd, args, {
    cwd,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, CI: "true" },
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

run("node", [path.join(ROOT, "scripts", "stage-dsh-compat-release.mjs")]);

if (!existsSync(path.join(STAGE, "package.json"))) {
  console.error("release-dsh-compat: missing staged package");
  process.exit(1);
}

const distTag = process.env.NPM_DIST_TAG?.trim();
const args = ["publish", STAGE, "--access", "public"];
if (distTag) args.push("--tag", distTag);

console.log(
  `release-dsh-compat: publishing @xrkseek/dsh-compat…${distTag ? ` (dist-tag ${distTag})` : ""}`,
);
if (!process.env.NPM_CONFIG_OTP && !process.env.NPM_OTP) {
  console.warn(
    "release-dsh-compat: no NPM_CONFIG_OTP / NPM_OTP — publish may fail if 2FA required",
  );
}

const r = spawnSync("npx", ["npm@10", ...args], {
  cwd: ROOT,
  stdio: "inherit",
  shell: process.platform === "win32",
  env: { ...process.env, CI: "true" },
});
if (r.status !== 0) {
  console.error(
    "release-dsh-compat: npm publish failed — if EOTP, set NPM_CONFIG_OTP",
  );
  process.exit(r.status ?? 1);
}

console.log("release-dsh-compat: ok");
