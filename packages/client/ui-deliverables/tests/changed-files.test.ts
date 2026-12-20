import { describe, expect, it } from "vitest";
import { diffHunksFromWorkspaceFileDiff } from "../src/client/workspace-file-diff-hunk.ts";

describe("diffHunksFromWorkspaceFileDiff", () => {
  it("rebuilds DiffBlock texts from coarse hunks", () => {
    const hunks = diffHunksFromWorkspaceFileDiff({
      kind: "text",
      path: "a.ts",
      display: "a.ts",
      before: false,
      after: true,
      coarse: true,
      hunks: [
        {
          oldStart: 1,
          oldLines: 0,
          newStart: 1,
          newLines: 2,
          lines: ["+one", "+two"],
        },
      ],
    });
    expect(hunks).toEqual([{
      path: "a.ts",
      oldText: null,
      newText: "one\ntwo\n",
    }]);
  });

  it("returns an empty list for binary diffs", () => {
    expect(
      diffHunksFromWorkspaceFileDiff({
        kind: "binary",
        path: "a.bin",
        display: "a.bin",
      }),
    ).toEqual([]);
  });

  it("feeds DiffBlock an empty newText for whole-file delete", () => {
    const hunks = diffHunksFromWorkspaceFileDiff({
      kind: "text",
      path: "gone.ts",
      display: "gone.ts",
      before: true,
      after: false,
      coarse: true,
      hunks: [
        {
          oldStart: 1,
          oldLines: 1,
          newStart: 1,
          newLines: 0,
          lines: ["-gone"],
        },
      ],
    });
    expect(hunks).toEqual([{
      path: "gone.ts",
      oldText: "gone\n",
      newText: "",
    }]);
  });
});
