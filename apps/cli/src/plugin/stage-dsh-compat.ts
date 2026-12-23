/**
 * Stage runtime deps for `@xrkseek/dsh-compat`.
 *
 * Process install skips nested `node_modules`. The published tarball vendors
 * them; without that tree Host path-import fails (`ERR_MODULE_NOT_FOUND`) and
 * Settings sticks on「待重启」while the package row stays enabled.
 */
import { cpSync, existsSync } from "node:fs";
import path from "node:path";
import { stagePluginRuntimeDeps } from "./stage-community-host.js";

/** Marker package every healthy dsh-compat stage must resolve. */
export const DSH_COMPAT_RUNTIME_MARKER = path.join(
  "node_modules",
  "@xrkseek",
  "xrk-home-paths",
  "package.json",
);

export function isDshCompatPackageName(name: string): boolean {
  const n = name.trim();
  return n === "@xrkseek/dsh-compat" || n === "dsh-compat";
}

export function dshCompatRuntimeMarkerPath(stageDir: string): string {
  return path.join(stageDir, DSH_COMPAT_RUNTIME_MARKER);
}

/** True when staged process install can be path-imported by Host. */
export function isDshCompatStageComplete(stageDir: string): boolean {
  return (
    existsSync(path.join(stageDir, "xrk.plugin.json")) &&
    existsSync(path.join(stageDir, "dist", "index.js")) &&
    existsSync(dshCompatRuntimeMarkerPath(stageDir))
  );
}

/**
 * Prefer the tarball's vendored `node_modules` (offline + exact graph). Fall
 * back to `npm install` into the stage. Throws when the marker is still absent.
 */
export function stageDshCompatRuntimeDeps(
  unpackedRoot: string,
  dest: string,
): void {
  const vendored = path.join(unpackedRoot, "node_modules");
  if (existsSync(vendored)) {
    cpSync(vendored, path.join(dest, "node_modules"), { recursive: true });
  } else {
    stagePluginRuntimeDeps(dest);
  }
  if (!existsSync(dshCompatRuntimeMarkerPath(dest))) {
    throw new Error(
      "dsh-compat stage missing node_modules/@xrkseek/xrk-home-paths — Host cannot load the community bridge",
    );
  }
}
