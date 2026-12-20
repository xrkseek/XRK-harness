#!/usr/bin/env node
/**
 * Stage @xrkseek/dsh-compat → .release/dsh-compat + xrkseek-dsh-compat-<ver>.tgz
 * Independent of harness-cli / sdk `pnpm release`. Underlying Host/http do not
 * depend on this package — only product surfaces (cli / desktop-host) do.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { copyDirSync } from "./copy-dir-sync.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PKG = path.join(ROOT, "packages", "dsh-compat", "package.json");
const STAGE = path.join(ROOT, ".release", "dsh-compat");
const NAME = "@xrkseek/dsh-compat";

function run(cmd, args, cwd = ROOT, extraEnv = {}) {
  const r = spawnSync(cmd, args, {
    cwd,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: {
      ...process.env,
      CI: "true",
      npm_config_confirm_modules_purge: "false",
      ...extraEnv,
    },
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

function hoistPnpmStore(nm) {
  const pnpmDir = path.join(nm, ".pnpm");
  if (!existsSync(pnpmDir)) return;
  for (const virtual of readdirSync(pnpmDir)) {
    const inner = path.join(pnpmDir, virtual, "node_modules");
    if (!existsSync(inner)) continue;
    for (const name of readdirSync(inner)) {
      if (name === ".bin") continue;
      const src = path.join(inner, name);
      if (name.startsWith("@")) {
        const scopeDest = path.join(nm, name);
        mkdirSync(scopeDest, { recursive: true });
        for (const pkg of readdirSync(src)) {
          const dest = path.join(scopeDest, pkg);
          rmSync(dest, { recursive: true, force: true });
          copyDirSync(path.join(src, pkg), dest);
        }
      } else {
        const dest = path.join(nm, name);
        rmSync(dest, { recursive: true, force: true });
        copyDirSync(src, dest);
      }
    }
  }
}

function bundledNames(nm) {
  const names = [];
  for (const name of readdirSync(nm)) {
    if (name.startsWith(".") || name === ".bin") continue;
    const full = path.join(nm, name);
    if (!statSync(full).isDirectory()) continue;
    if (name.startsWith("@")) {
      for (const pkg of readdirSync(full)) names.push(`${name}/${pkg}`);
    } else names.push(name);
  }
  return names;
}

const pkgSrc = JSON.parse(readFileSync(PKG, "utf8").replace(/^\uFEFF/, ""));
const ver = pkgSrc.version;
if (typeof ver !== "string" || !ver) {
  console.error("stage-dsh-compat: version missing");
  process.exit(1);
}

// Build this package and its dependencies only (not dependents).
run("pnpm", ["--filter", `...${NAME}`, "run", "--if-present", "build"], ROOT);

if (!existsSync(path.join(ROOT, "packages", "dsh-compat", "dist", "index.js"))) {
  console.error("stage-dsh-compat: missing dist/index.js — run pnpm build first");
  process.exit(1);
}

mkdirSync(path.join(ROOT, ".release"), { recursive: true });
rmSync(STAGE, { recursive: true, force: true });

run(
  "pnpm",
  ["--filter", NAME, "deploy", "--prod", "--legacy", STAGE],
  ROOT,
);

if (!existsSync(path.join(STAGE, "dist", "index.js"))) {
  console.error("stage-dsh-compat: deploy missed dist/index.js");
  process.exit(1);
}

const stagedPkgPath = path.join(STAGE, "package.json");
const staged = JSON.parse(
  readFileSync(stagedPkgPath, "utf8").replace(/^\uFEFF/, ""),
);
delete staged.private;
staged.version = ver;
hoistPnpmStore(path.join(STAGE, "node_modules"));
rmSync(path.join(STAGE, "node_modules", ".pnpm"), {
  recursive: true,
  force: true,
});

const names = bundledNames(path.join(STAGE, "node_modules"));
const dependencies = {};
for (const n of names) {
  const pj = path.join(STAGE, "node_modules", ...n.split("/"), "package.json");
  let v = "0.0.0";
  if (existsSync(pj)) {
    const p = JSON.parse(readFileSync(pj, "utf8").replace(/^\uFEFF/, ""));
    if (typeof p.version === "string") v = p.version;
  }
  dependencies[n] = v;
}
staged.dependencies = dependencies;
staged.bundleDependencies = names;
staged.files = [
  "dist",
  "host.mjs",
  "xrk.plugin.json",
  "README.md",
  "PACKAGE.md",
  "node_modules",
];
staged.description =
  staged.description ||
  "Optional XRK Host community adapter — install via plugin add.";
// Ensure publishable (pnpm deploy may keep private from workspace).
delete staged.private;
if (staged.peerDependencies && typeof staged.peerDependencies === "object") {
  for (const [k, v] of Object.entries(staged.peerDependencies)) {
    if (typeof v === "string" && v.startsWith("workspace:")) {
      staged.peerDependencies[k] = "*";
    }
  }
}
staged.publishConfig = {
  access: "public",
  registry: "https://registry.npmjs.org",
};
writeFileSync(stagedPkgPath, `${JSON.stringify(staged, null, 2)}\n`);

const releaseTgz = path.join(ROOT, ".release", `xrkseek-dsh-compat-${ver}.tgz`);
rmSync(releaseTgz, { force: true });
run("tar", ["-czf", releaseTgz, "-C", path.join(ROOT, ".release"), "dsh-compat"]);

console.log(`stage-dsh-compat: release ${releaseTgz}`);
console.log(`stage-dsh-compat: npm     ${STAGE}`);
console.log(
  `stage-dsh-compat: publish with: npx npm@10 publish ${STAGE} --access public`,
);
