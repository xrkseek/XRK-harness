/**
 * Resolve `sherpa-onnx-node` for local SenseVoice from the Host runtime tree
 * (`/opt/xrk` on phone, Desktop installer peers). Prepends the platform package
 * to `LD_LIBRARY_PATH` / `DYLD_LIBRARY_PATH` before `require`.
 */

import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface SherpaOfflineRecognizer {
  createStream(): {
    acceptWaveform(audio: { samples: Float32Array; sampleRate: number }): void;
  };
  setConfig(config: object): void;
  decode(stream: {
    acceptWaveform(audio: { samples: Float32Array; sampleRate: number }): void;
  }): void;
  getResult(stream: {
    acceptWaveform(audio: { samples: Float32Array; sampleRate: number }): void;
  }): { text: string };
}

export type SherpaLoadResult =
  | { ok: true; OfflineRecognizer: new (config: object) => SherpaOfflineRecognizer }
  | { ok: false; reason: string };

/** sherpa-onnx-node platform package folder name (`linux-arm64`, `win-x64`, …). */
export function sherpaPlatformArch(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string {
  const os = platform === "win32" ? "win" : platform;
  return `${os}-${arch}`;
}

function unique(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of paths) {
    const next = path.resolve(raw);
    if (seen.has(next)) continue;
    seen.add(next);
    out.push(next);
  }
  return out;
}

/**
 * Directories that may contain `node_modules/sherpa-onnx-node`.
 * Order: explicit override → Host guest prefix → cwd → NODE_PATH → this package.
 */
export function sherpaSearchRoots(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): string[] {
  const roots: string[] = [];
  const pin = String(env.XRK_VOICE_SHERPA_DIR ?? "").trim();
  if (pin) roots.push(pin);

  // Phone guest Host prefix (proot): xrkh lives under /opt/xrk/node_modules.
  roots.push("/opt/xrk/node_modules");
  roots.push(path.join(cwd, "node_modules"));

  for (const entry of String(env.NODE_PATH ?? "").split(path.delimiter)) {
    const trimmed = entry.trim();
    if (trimmed) roots.push(trimmed);
  }

  // Walk up from the CLI entry (argv[1]) so a global `xrkh` still finds a
  // peer install next to harness-cli without relying on NODE_PATH.
  const entry = typeof process.argv[1] === "string" ? process.argv[1] : "";
  if (entry) {
    let dir = path.dirname(path.resolve(entry));
    for (let i = 0; i < 8; i++) {
      roots.push(path.join(dir, "node_modules"));
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }

  // Last: this package's own resolution graph (Desktop / pnpm workspace).
  try {
    roots.push(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "node_modules"));
  } catch {
    /* ignore */
  }

  return unique(roots);
}

function prependLibPath(addonDir: string, env: NodeJS.ProcessEnv): void {
  if (process.platform === "win32") return;
  if (!existsSync(addonDir)) return;
  const key = process.platform === "darwin" ? "DYLD_LIBRARY_PATH" : "LD_LIBRARY_PATH";
  const cur = String(env[key] ?? "");
  const parts = cur.split(path.delimiter).filter(Boolean);
  if (parts.includes(addonDir)) return;
  env[key] = parts.length === 0 ? addonDir : `${addonDir}${path.delimiter}${cur}`;
}

function loadFromRequire(
  req: NodeRequire,
  hintDir?: string,
  env: NodeJS.ProcessEnv = process.env,
): SherpaLoadResult {
  if (hintDir) {
    prependLibPath(path.join(hintDir, `sherpa-onnx-${sherpaPlatformArch()}`), env);
    prependLibPath(hintDir, env);
  }
  const sherpa = req("sherpa-onnx-node") as {
    OfflineRecognizer?: new (config: object) => SherpaOfflineRecognizer;
  };
  if (typeof sherpa?.OfflineRecognizer !== "function") {
    return { ok: false, reason: "sherpa-onnx-node OfflineRecognizer missing" };
  }
  return { ok: true, OfflineRecognizer: sherpa.OfflineRecognizer };
}

/**
 * Load the optional native binding. Prefer the Host runtime tree over a
 * workspace-only install so Settings 「Ready」 matches what `voice.transcribe` can run.
 */
export function tryLoadSherpa(
  env: NodeJS.ProcessEnv = process.env,
): SherpaLoadResult {
  const errors: string[] = [];

  // 1) Normal Node resolution from this module (Desktop / properly linked guest).
  try {
    const req = createRequire(import.meta.url);
    // When resolution succeeds, still pin LD_LIBRARY_PATH to the resolved package.
    let hint: string | undefined;
    try {
      hint = path.dirname(req.resolve("sherpa-onnx-node/package.json"));
    } catch {
      hint = undefined;
    }
    return loadFromRequire(req, hint, env);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  // 2) Explicit / guest / cwd / NODE_PATH candidates.
  for (const root of sherpaSearchRoots(env)) {
    const pkg = path.join(root, "sherpa-onnx-node", "package.json");
    if (!existsSync(pkg)) continue;
    try {
      const req = createRequire(pkg);
      return loadFromRequire(req, path.dirname(pkg), env);
    } catch (err) {
      errors.push(
        `${path.dirname(pkg)}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const detail = errors[0] ?? "sherpa-onnx-node is not installed";
  return {
    ok: false,
    reason: `${detail}. Install under Host runtime (/opt/xrk/node_modules), not workspace-only.`,
  };
}
