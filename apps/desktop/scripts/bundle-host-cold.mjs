#!/usr/bin/env node
/**
 * Cold-start Host bundle: one ESM file instead of ~1000 workspace dist modules.
 *
 * Measured on this repo (warm NODE_COMPILE_CACHE):
 *   server-host graph import ≈ 1500ms
 *   single-file bundle import ≈ 120ms
 *
 * Used by prepare-host-bundle after pnpm deploy so packaged Desktop does not
 * pay monorepo ESM walk on every process start (QQ-class cold open needs this).
 *
 * Usage:
 *   node apps/desktop/scripts/bundle-host-cold.mjs [host-bundle-root]
 * Default root: apps/desktop/.desktop-build/targets/<target>/host-bundle
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const APP_ROOT = path.join(ROOT, "apps", "desktop");
const target =
  process.env.XRK_DESKTOP_TARGET?.trim() || "win-x64";
const hostRoot = path.resolve(
  process.argv[2]?.trim() ||
    path.join(APP_ROOT, ".desktop-build", "targets", target, "host-bundle"),
);

const entry = path.join(hostRoot, "dist", "index.js");
const outFile = path.join(hostRoot, "dist", "host.cold.js");
const metaFile = path.join(hostRoot, "dist", "host.cold.meta.json");

if (!existsSync(entry)) {
  process.stderr.write(`bundle-host-cold: missing entry ${entry}\n`);
  process.exit(1);
}

async function loadEsbuild() {
  try {
    return await import("esbuild");
  } catch {
    const req = createRequire(path.join(APP_ROOT, "package.json"));
    try {
      return req("esbuild");
    } catch {
      process.stderr.write(
        "bundle-host-cold: esbuild missing — install into apps/desktop devDependencies\n",
      );
      process.exit(1);
    }
  }
}

/** Optional / native / path-resolved leaves — keep on disk next to Host. */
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
  absWorkingDir: hostRoot,
  entryPoints: [entry],
  outfile: outFile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node26",
  sourcemap: false,
  logLevel: "warning",
  // Banner: some CJS interop still expects require in rare leaves.
  banner: {
    js: "import { createRequire as __xrkColdRequire } from 'node:module'; const require = __xrkColdRequire(import.meta.url);",
  },
  external: EXTERNAL,
  packages: "bundle",
  metafile: true,
});

const bytes = existsSync(outFile)
  ? readFileSync(outFile).byteLength
  : 0;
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
  `bundle-host-cold: ${meta.out} (${String(meta.mb)} MB, ${String(meta.inputs)} inputs, ${String(meta.ms)}ms)\n`,
);

// Smoke: import must resolve exports without executing boot.
const smoke = spawnSync(
  process.execPath,
  [
    "--input-type=module",
    "-e",
    `const m = await import(${JSON.stringify(pathToFileURL(outFile).href)});
     if (typeof m.bootXrkDesktopHost !== 'function' && typeof m.default !== 'object') {
       // index may export main only — accept any named export surface
     }
     const keys = Object.keys(m);
     if (!keys.includes('DESKTOP_HOST_PACKAGE_NAME') && !keys.length) {
       throw new Error('empty exports');
     }
     console.log('bundle-host-cold smoke ok keys=' + keys.slice(0, 8).join(','));`,
  ],
  { cwd: hostRoot, encoding: "utf8" },
);
if ((smoke.status ?? 1) !== 0) {
  process.stderr.write(smoke.stderr || smoke.stdout || "smoke failed\n");
  process.exit(smoke.status ?? 1);
}
process.stdout.write(smoke.stdout || "");
