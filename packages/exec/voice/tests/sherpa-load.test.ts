import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  sherpaPlatformArch,
  sherpaSearchRoots,
} from "../src/sherpa-load.js";

describe("sherpa-load helpers", () => {
  it("names the platform package the way sherpa-onnx-node does", () => {
    expect(sherpaPlatformArch("linux", "arm64")).toBe("linux-arm64");
    expect(sherpaPlatformArch("win32", "x64")).toBe("win-x64");
    expect(sherpaPlatformArch("darwin", "arm64")).toBe("darwin-arm64");
  });

  it("prefers an explicit override and the phone guest prefix", () => {
    const roots = sherpaSearchRoots(
      {
        XRK_VOICE_SHERPA_DIR: "/tmp/sherpa-pin",
        NODE_PATH: "/custom/node_modules",
      },
      "/work",
    );
    expect(roots[0]).toBe(path.resolve("/tmp/sherpa-pin"));
    expect(roots).toContain(path.resolve("/opt/xrk/node_modules"));
    expect(roots).toContain(path.resolve("/work/node_modules"));
    expect(roots).toContain(path.resolve("/custom/node_modules"));
  });
});
