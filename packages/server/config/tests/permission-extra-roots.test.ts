import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  sanitizeExtraWritableRoot,
  sanitizeExtraWritableRoots,
} from "../src/permission-extra-roots.js";

describe("sanitizeExtraWritableRoot (server-config)", () => {
  it("keeps absolute dedicated directories and expands ~", () => {
    const home = path.join(os.tmpdir(), "xrk-config-extra-ok");
    expect(sanitizeExtraWritableRoot(home)).toBe(path.resolve(home));
    expect(sanitizeExtraWritableRoot("~/xrk-config-probe")).toBe(
      path.join(os.homedir(), "xrk-config-probe"),
    );
  });

  it("drops relative paths and filesystem roots", () => {
    expect(sanitizeExtraWritableRoot("..")).toBeUndefined();
    expect(sanitizeExtraWritableRoot(path.parse(os.tmpdir()).root)).toBeUndefined();
  });
});

describe("sanitizeExtraWritableRoots", () => {
  it("filters and dedupes", () => {
    const a = path.join(os.tmpdir(), "xrk-cfg-a");
    expect(sanitizeExtraWritableRoots([a, "rel", a, null])).toEqual([
      path.resolve(a),
    ]);
  });
});
