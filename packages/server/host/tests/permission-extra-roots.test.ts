import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  sanitizeExtraWritableRoot,
  sanitizeExtraWritableRoots,
} from "../src/permission-extra-roots.js";

describe("sanitizeExtraWritableRoot", () => {
  it("keeps absolute dedicated directories", () => {
    const home = path.join(os.tmpdir(), "xrk-extra-root-ok");
    expect(sanitizeExtraWritableRoot(home)).toBe(path.resolve(home));
  });

  it("expands ~/ under the OS home", () => {
    expect(sanitizeExtraWritableRoot("~/xrk-extra-probe")).toBe(
      path.join(os.homedir(), "xrk-extra-probe"),
    );
  });

  it("drops relative paths instead of resolving against cwd", () => {
    expect(sanitizeExtraWritableRoot("relative-dir")).toBeUndefined();
    expect(sanitizeExtraWritableRoot("..")).toBeUndefined();
    expect(sanitizeExtraWritableRoot("./data")).toBeUndefined();
  });

  it("drops filesystem / drive roots", () => {
    const root = path.parse(os.tmpdir()).root;
    expect(sanitizeExtraWritableRoot(root)).toBeUndefined();
  });

  it("drops null bytes and empty", () => {
    expect(sanitizeExtraWritableRoot("")).toBeUndefined();
    expect(sanitizeExtraWritableRoot("   ")).toBeUndefined();
    expect(
      sanitizeExtraWritableRoot(`${path.join(os.tmpdir(), "x")}\0evil`),
    ).toBeUndefined();
  });
});

describe("sanitizeExtraWritableRoots", () => {
  it("filters, resolves, and dedupes", () => {
    const a = path.join(os.tmpdir(), "xrk-extra-a");
    const b = path.join(os.tmpdir(), "xrk-extra-b");
    expect(
      sanitizeExtraWritableRoots([
        a,
        "relative",
        path.parse(a).root,
        a,
        b,
        null,
        12,
      ]),
    ).toEqual([path.resolve(a), path.resolve(b)]);
  });
});
