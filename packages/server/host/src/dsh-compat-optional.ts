/**
 * Optional community adapter (@xrkseek/dsh-compat).
 * Host has no hard dependency — load when the package resolves from
 * node_modules or a staged process-plugin tree under pluginsDir.
 * Spec is a runtime string so the product graph need not declare the package.
 */

import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** Loose API surface; concrete types live in the optional npm package. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DshCompatApi = any;

/** Wire options passed into compat upgrades / prewarm when present. */
export type DshCompatOptions = Record<string, unknown>;

/**
 * Process-wide module cache (one optional adapter graph per Node process).
 * Host stop / uninstall must {@link resetDshCompatCache} — do not tryLoad on
 * teardown or a second Host in the same process can see a torn module.
 */
let cached: DshCompatApi | null | undefined;

const PACKAGE_NAME = "@xrkseek/dsh-compat";

export type TryLoadDshCompatOptions = {
  /**
   * Extra roots to search for a staged process install
   * (`{dir}/@xrkseek/dsh-compat` or `{dir}/dsh-compat`).
   * Typically `{XRK_HOME}/plugins`.
   */
  readonly searchDirs?: readonly string[];
  /**
   * Also try `{cwd}/packages/dsh-compat` (monorepo maintainer checkout).
   * Default off — product Hosts must not silently pick up a sibling checkout
   * when the user has not installed the optional package.
   * Opt in with `true` or env `XRK_DSH_COMPAT_MONOREPO=1`.
   */
  readonly monorepoFallback?: boolean;
  readonly cwd?: string;
  /** Corrupt / broken entry found on disk — surface once (do not swallow). */
  readonly onWarn?: (message: string) => void;
};

function candidateEntries(pkgRoot: string): string[] {
  return [
    path.join(pkgRoot, "dist", "index.js"),
    path.join(pkgRoot, "index.js"),
  ];
}

function stagedPackageRoots(searchDir: string): string[] {
  const root = path.resolve(searchDir);
  return [
    path.join(root, "@xrkseek", "dsh-compat"),
    path.join(root, "dsh-compat"),
  ];
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Staged `{pluginsDir}/@xrkseek/dsh-compat` with `xrk.plugin.json` but no
 * vendored `@xrkseek/xrk-home-paths` — Host cannot path-import. Returns a
 * repair hint; `undefined` when the tree is absent or looks complete enough
 * to attempt ESM load.
 */
export function stagedDshCompatIncompleteHint(
  pkgRoot: string,
): string | undefined {
  const stagedManifest = path.join(pkgRoot, "xrk.plugin.json");
  if (!existsSync(stagedManifest)) return undefined;
  const marker = path.join(
    pkgRoot,
    "node_modules",
    "@xrkseek",
    "xrk-home-paths",
    "package.json",
  );
  if (existsSync(marker)) return undefined;
  return `dsh-compat staged incomplete (${pkgRoot}): missing node_modules/@xrkseek/xrk-home-paths — re-run xrkh plugin add @xrkseek/dsh-compat`;
}

async function importFromPackageRoot(
  pkgRoot: string,
  onWarn?: (message: string) => void,
): Promise<DshCompatApi | null> {
  // Staged install without vendored deps fails the same way every boot —
  // warn once with a repair hint before attempting ESM resolve.
  const blocked = stagedDshCompatIncompleteHint(pkgRoot);
  if (blocked) {
    onWarn?.(blocked);
    return null;
  }
  let sawEntry = false;
  for (const entry of candidateEntries(pkgRoot)) {
    if (!existsSync(entry)) continue;
    sawEntry = true;
    try {
      return await import(pathToFileURL(entry).href);
    } catch (err: unknown) {
      onWarn?.(
        `dsh-compat entry failed (${entry}): ${errMessage(err)}`,
      );
    }
  }
  if (sawEntry) {
    onWarn?.(
      `dsh-compat package root unusable (${pkgRoot}) — community bridge skipped`,
    );
  }
  return null;
}

/**
 * Drop a successful or failed cache so the next {@link tryLoadDshCompat}
 * re-resolves (e.g. after `plugin add @xrkseek/dsh-compat`).
 */
export function resetDshCompatCache(): void {
  cached = undefined;
}

/**
 * Resolve once on success. Failures are not sticky — a later call with
 * `searchDirs` (after plugin install) can still succeed.
 */
export async function tryLoadDshCompat(
  options: TryLoadDshCompatOptions = {},
): Promise<DshCompatApi | null> {
  if (cached != null) return cached;
  const onWarn = options.onWarn;

  try {
    const mod = await import(PACKAGE_NAME);
    cached = mod;
    return cached;
  } catch {
    /* Missing package is normal — fall through to staged / monorepo roots. */
  }

  for (const dir of options.searchDirs ?? []) {
    for (const pkgRoot of stagedPackageRoots(dir)) {
      const mod = await importFromPackageRoot(pkgRoot, onWarn);
      if (mod) {
        cached = mod;
        return cached;
      }
    }
  }

  const wantMonorepo =
    options.monorepoFallback === true ||
    process.env.XRK_DSH_COMPAT_MONOREPO === "1";
  const monorepo = wantMonorepo
    ? path.join(options.cwd ?? process.cwd(), "packages", "dsh-compat")
    : undefined;
  if (monorepo) {
    const mod = await importFromPackageRoot(monorepo, onWarn);
    if (mod) {
      cached = mod;
      return cached;
    }
  }

  return null;
}

/** Sync view after {@link tryLoadDshCompat} (or null if never loaded / missing). */
export function getDshCompat(): DshCompatApi | null {
  return cached ?? null;
}

export const DSH_COMPAT_HOST_PLUGIN_ID = "dsh-compat-host";
