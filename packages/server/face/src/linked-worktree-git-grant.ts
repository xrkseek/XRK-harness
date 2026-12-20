/**
 * Linked worktree → validated shared Git directory for workspace-write grants.
 *
 * Port of DSH `sandbox-policy-git` / `linkedWorktree` (architecture note
 * 2026-11-18): a Session cwd that is a linked worktree stores index/HEAD under
 * `<common>/worktrees/<name>`, outside the checkout. Without registering
 * `<common>`, `git add` / `git commit` fail under workspace-write.
 *
 * Only grant when the Git directory itself names this checkout (pointer
 * cross-check). A forgeable `.git` file under the Session root alone is not
 * enough. Windows skipped — process confinement ignores extra writable roots.
 */

import {
  lstatSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";

/** `gitdir:` line of a linked worktree's `.git` file. */
const GITDIR_POINTER = /^gitdir:[ \t]*(.+?)[ \t\r]*$/m;

/** Cap for pointer files (one path line; PATH_MAX ≤ 4096). */
const POINTER_BYTES = 8192;

export interface LinkedWorktreeDirs {
  /** Canonical Git directory shared by every checkout of the repository. */
  readonly common: string;
  /** Canonical `<common>/worktrees/<name>` admin directory. */
  readonly administration: string;
}

/** Lexical containment: `path` is `root` or a descendant. */
export function pathWithin(root: string, target: string): boolean {
  const rest = relative(root, target);
  return (
    rest === "" ||
    (rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest))
  );
}

function readPointerFile(filePath: string): string | undefined {
  try {
    const st = lstatSync(filePath);
    if (!st.isFile() || st.size > POINTER_BYTES) return undefined;
    const text = readFileSync(filePath, "utf8").trim();
    return text.length === 0 ? undefined : text;
  } catch {
    return undefined;
  }
}

function directoryAt(pathLike: string, cwd: string): string | undefined {
  const abs = isAbsolute(pathLike) ? pathLike : resolve(cwd, pathLike);
  try {
    if (!statSync(abs).isDirectory()) return undefined;
    return realpathSync(abs);
  } catch {
    return undefined;
  }
}

function isGitDirectory(common: string): boolean {
  try {
    return (
      lstatSync(join(common, "HEAD")).isFile() &&
      lstatSync(join(common, "objects")).isDirectory() &&
      lstatSync(join(common, "refs")).isDirectory()
    );
  } catch {
    return false;
  }
}

/**
 * Resolve the shared Git directory for a linked worktree at `root`.
 * Returns undefined for main checkouts, subdirs, submodules, or forged pointers.
 */
export function resolveLinkedWorktreeLayout(
  root: string,
): LinkedWorktreeDirs | undefined {
  const checkout = directoryAt(root, root);
  if (checkout === undefined) return undefined;

  const gitText = readPointerFile(join(checkout, ".git"));
  if (gitText === undefined) return undefined;
  const target = GITDIR_POINTER.exec(gitText)?.[1];
  if (target === undefined) return undefined;

  const administration = directoryAt(target, checkout);
  if (
    administration === undefined ||
    basename(dirname(administration)) !== "worktrees"
  ) {
    return undefined;
  }

  const common = dirname(dirname(administration));
  const commonPointer = readPointerFile(join(administration, "commondir"));
  if (commonPointer === undefined) return undefined;
  if (directoryAt(commonPointer, administration) !== common) return undefined;

  const back = readPointerFile(join(administration, "gitdir"));
  if (back === undefined) return undefined;
  let backAbs: string;
  let expectedGitFile: string;
  try {
    backAbs = realpathSync(
      isAbsolute(back) ? back : resolve(administration, back),
    );
    expectedGitFile = realpathSync(join(checkout, ".git"));
  } catch {
    return undefined;
  }
  if (backAbs !== expectedGitFile) return undefined;

  if (pathWithin(common, checkout) || pathWithin(checkout, common)) {
    return undefined;
  }
  if (!isGitDirectory(common)) return undefined;
  return { common, administration };
}

/**
 * Common Git dir to append to `extraWritableRoots`, or undefined when the
 * layout is missing / forgeable / Windows.
 *
 * Forgeable: admin dir already lies under an existing writable root (except
 * when that root *is* the common dir we would grant — then skip as no-op).
 */
export function resolveLinkedWorktreeGitCommonDir(
  checkoutRoot: string,
  options: {
    readonly alreadyWritableRoots?: readonly string[];
    readonly platform?: NodeJS.Platform;
  } = {},
): string | undefined {
  if ((options.platform ?? process.platform) === "win32") return undefined;
  const found = resolveLinkedWorktreeLayout(checkoutRoot);
  if (found === undefined) return undefined;

  for (const granted of options.alreadyWritableRoots ?? []) {
    const dir = directoryAt(granted, granted);
    if (dir === undefined) continue;
    if (dir === found.common) return undefined;
    if (pathWithin(dir, found.administration)) return undefined;
  }
  return found.common;
}
