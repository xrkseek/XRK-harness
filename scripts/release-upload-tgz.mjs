#!/usr/bin/env node
/**
 * Attach staged CLI (+ SDK) tarballs to an existing GitHub Release.
 * Run only after C-end installers are on the Release (rule xrk-release-flow).
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STAGE = path.join(ROOT, ".release", "harness-cli");
const skipSdk = process.env.XRK_RELEASE_SKIP_SDK === "1";

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd ?? ROOT,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, ...opts.env },
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

function ghToken() {
  return (
    process.env.GITHUB_TOKEN ||
    spawnSync("gh", ["auth", "token"], {
      encoding: "utf8",
      shell: process.platform === "win32",
    }).stdout?.trim()
  );
}

if (!existsSync(path.join(STAGE, "package.json"))) {
  console.error("release-upload-tgz: missing .release/harness-cli");
  process.exit(1);
}

const ver = JSON.parse(
  readFileSync(path.join(STAGE, "package.json"), "utf8").replace(/^\uFEFF/, ""),
).version;
const tag = `v${ver}`;
const releaseTgz = path.join(ROOT, ".release", `xrkseek-harness-cli-${ver}.tgz`);
const sdkTgz = path.join(ROOT, ".release", `xrkseek-harness-${ver}.tgz`);

if (!existsSync(releaseTgz)) {
  console.error(`release-upload-tgz: missing ${releaseTgz}`);
  process.exit(1);
}

const assets = [releaseTgz];
if (!skipSdk) {
  if (!existsSync(sdkTgz)) {
    console.error(`release-upload-tgz: missing ${sdkTgz}`);
    process.exit(1);
  }
  assets.push(sdkTgz);
}

const token = ghToken();
if (!token) {
  console.error("release-upload-tgz: gh auth login (or GITHUB_TOKEN)");
  process.exit(1);
}
const ghEnv = { GH_TOKEN: token, GITHUB_TOKEN: token };

const view = spawnSync("gh", ["release", "view", tag], {
  cwd: ROOT,
  encoding: "utf8",
  shell: process.platform === "win32",
  env: { ...process.env, ...ghEnv },
});
if (view.status !== 0) {
  console.error(`release-upload-tgz: missing GitHub Release ${tag}`);
  process.exit(1);
}

run("gh", ["release", "upload", tag, ...assets, "--clobber"], { env: ghEnv });
console.log(`release-upload-tgz: ${tag} ok`);
