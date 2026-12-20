#!/usr/bin/env node
/**
 * Cold-start CLI Host graph: one ESM file for listen-critical imports.
 *
 * Desktop already ships `host.cold.js`. CLI / mobile ENGINE_TGZ still paid the
 * monorepo server-host ESM walk (~1–1.5s) on every `xrkh web` cold open.
 *
 * Usage:
 *   node apps/cli/scripts/bundle-serve-cold.mjs
 * Requires: apps/cli/dist/serve-cold-entry.js (tsc) + esbuild (apps/desktop).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const CLI_ROOT = path.join(ROOT, "apps", "cli");
const DESKTOP_ROOT = path.join(ROOT, "apps", "desktop");

const entry = path.join(CLI_ROOT, "dist", "serve-cold-entry.js");
const outFile = path.join(CLI_ROOT, "dist", "serve-runtime.cold.js");
const metaFile = path.join(CLI_ROOT, "dist", "serve-runtime.cold.meta.json");

if (!existsSync(entry)) {
  process.stderr.write(
    `bundle-serve-cold: missing ${path.relative(ROOT, entry)} (run tsc -b apps/cli first)\n`,
  );
  process.exit(1);
}

async function loadEsbuild() {
  try {
    return await import("esbuild");
  } catch {
    const req = createRequire(path.join(DESKTOP_ROOT, "package.json"));
    try {
      return req("esbuild");
    } catch {
      process.stderr.write(
        "bundle-serve-cold: esbuild missing — install into apps/desktop devDependencies\n",
      );
      process.exit(1);
    }
  }
}

/** Native / optional leaves — resolve from installed node_modules at runtime. */
const EXTERNAL = [
  "electron",
  "sharp",
  "@resvg/resvg-js",
  "@resvg/resvg-js-*",
  "sherpa-onnx-node",
  "sherpa-onnx-*",
  "agent-browser",
  "agent-desktop",
  "node-pty",
  "koffi",
];

const esbuild = await loadEsbuild();
const started = Date.now();
const result = await esbuild.build({
  absWorkingDir: CLI_ROOT,
  entryPoints: [entry],
  outfile: outFile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node26",
  sourcemap: false,
  logLevel: "warning",
  banner: {
    js: "import { createRequire as __xrkColdRequire } from 'node:module'; const require = __xrkColdRequire(import.meta.url);",
  },
  external: EXTERNAL,
  packages: "bundle",
  metafile: true,
});

const bytes = existsSync(outFile) ? readFileSync(outFile).byteLength : 0;
const meta = {
  entry: path.relative(ROOT, entry).replaceAll("\\", "/"),
  out: path.relative(ROOT, outFile).replaceAll("\\", "/"),
  bytes,
  mb: Number((bytes / (1024 * 1024)).toFixed(2)),
  ms: Date.now() - started,
  inputs: result.metafile ? Object.keys(result.metafile.inputs).length : 0,
};
mkdirSync(path.dirname(metaFile), { recursive: true });
writeFileSync(metaFile, `${JSON.stringify(meta, null, 2)}\n`);
process.stdout.write(
  `bundle-serve-cold: ${meta.out} (${String(meta.mb)} MB, ${String(meta.inputs)} inputs, ${String(meta.ms)}ms)\n`,
);

const smoke = spawnSync(
  process.execPath,
  [
    "--input-type=module",
    "-e",
    `const m = await import(${JSON.stringify(pathToFileURL(outFile).href)});
     for (const k of [
       "createHostManager",
       "loadHostConfig",
       "resolveXrkHome",
       "defaultSessionsDir",
       "isHostRuntimePresetId",
       "resolveAgentPresetProfile",
     ]) {
       if (typeof m[k] !== "function") throw new Error("missing export " + k);
     }
     console.log("bundle-serve-cold smoke ok");`,
  ],
  { cwd: CLI_ROOT, encoding: "utf8" },
);
if ((smoke.status ?? 1) !== 0) {
  process.stderr.write(smoke.stderr || smoke.stdout || "smoke failed\n");
  process.exit(smoke.status ?? 1);
}
process.stdout.write(smoke.stdout || "");
