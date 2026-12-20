import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  pathWithin,
  resolveLinkedWorktreeGitCommonDir,
  resolveLinkedWorktreeLayout,
} from "../src/linked-worktree-git-grant.js";

const temps: string[] = [];

afterEach(() => {
  for (const d of temps.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

function tempRoot(): string {
  const d = mkdtempSync(path.join(tmpdir(), "xrk-wt-grant-"));
  temps.push(d);
  return d;
}

/** Minimal linked-worktree layout (`git worktree add` shape). */
function seedLinkedWorktree(root: string): {
  checkout: string;
  common: string;
  administration: string;
} {
  const common = path.join(root, "repo.git");
  const administration = path.join(common, "worktrees", "feature");
  const checkout = path.join(root, "feature-wt");
  mkdirSync(path.join(common, "objects"), { recursive: true });
  mkdirSync(path.join(common, "refs"), { recursive: true });
  mkdirSync(administration, { recursive: true });
  mkdirSync(checkout, { recursive: true });
  writeFileSync(path.join(common, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(path.join(administration, "commondir"), "../..\n");
  writeFileSync(
    path.join(administration, "gitdir"),
    `${path.join(checkout, ".git")}\n`,
  );
  writeFileSync(
    path.join(checkout, ".git"),
    `gitdir: ${administration}\n`,
  );
  return { checkout, common, administration };
}

describe("linked-worktree-git-grant", () => {
  it("resolves common dir for a valid linked worktree", () => {
    const root = tempRoot();
    const { checkout, common, administration } = seedLinkedWorktree(root);
    const found = resolveLinkedWorktreeLayout(checkout);
    expect(found).toEqual({
      common: path.resolve(common),
      administration: path.resolve(administration),
    });
    expect(
      resolveLinkedWorktreeGitCommonDir(checkout, { platform: "linux" }),
    ).toBe(path.resolve(common));
  });

  it("skips Windows even when the layout is valid", () => {
    const root = tempRoot();
    const { checkout } = seedLinkedWorktree(root);
    expect(
      resolveLinkedWorktreeGitCommonDir(checkout, { platform: "win32" }),
    ).toBeUndefined();
  });

  it("rejects a forged .git file that does not round-trip", () => {
    const root = tempRoot();
    const checkout = path.join(root, "fake");
    mkdirSync(checkout, { recursive: true });
    writeFileSync(
      path.join(checkout, ".git"),
      `gitdir: ${path.join(root, "nowhere")}\n`,
    );
    expect(resolveLinkedWorktreeLayout(checkout)).toBeUndefined();
  });

  it("rejects when administration already lies under a writable root", () => {
    const root = tempRoot();
    const { checkout, common, administration } = seedLinkedWorktree(root);
    expect(
      resolveLinkedWorktreeGitCommonDir(checkout, {
        platform: "linux",
        alreadyWritableRoots: [path.dirname(administration)],
      }),
    ).toBeUndefined();
    // Already holding the common dir → no-op (not a forge expansion).
    expect(
      resolveLinkedWorktreeGitCommonDir(checkout, {
        platform: "linux",
        alreadyWritableRoots: [common],
      }),
    ).toBeUndefined();
  });

  it("pathWithin is lexical containment", () => {
    expect(pathWithin("/a/b", "/a/b/c")).toBe(true);
    expect(pathWithin("/a/b", "/a/b")).toBe(true);
    expect(pathWithin("/a/b", "/a/c")).toBe(false);
  });
});
