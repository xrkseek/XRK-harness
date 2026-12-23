import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  isDshCompatPackageName,
  isDshCompatStageComplete,
  stageDshCompatRuntimeDeps,
} from "../src/plugin/stage-dsh-compat.js";

const temps: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of temps.splice(0)) {
    rmSync(d, { recursive: true, force: true });
  }
});

function writeMinimalStage(dir: string): void {
  mkdirSync(path.join(dir, "dist"), { recursive: true });
  writeFileSync(path.join(dir, "xrk.plugin.json"), '{"id":"dsh-compat-host"}\n');
  writeFileSync(path.join(dir, "dist", "index.js"), "export {}\n");
  writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "@xrkseek/dsh-compat", version: "0.9.0" }, null, 2),
  );
}

describe("stage-dsh-compat", () => {
  it("recognizes package name aliases", () => {
    expect(isDshCompatPackageName("@xrkseek/dsh-compat")).toBe(true);
    expect(isDshCompatPackageName("dsh-compat")).toBe(true);
    expect(isDshCompatPackageName("other")).toBe(false);
  });

  it("copies vendored node_modules and marks stage complete", () => {
    const root = tempDir("xrk-dsh-stage-");
    const unpacked = path.join(root, "unpacked");
    const dest = path.join(root, "dest");
    writeMinimalStage(dest);
    const markerDir = path.join(
      unpacked,
      "node_modules",
      "@xrkseek",
      "xrk-home-paths",
    );
    mkdirSync(markerDir, { recursive: true });
    writeFileSync(
      path.join(markerDir, "package.json"),
      JSON.stringify({ name: "@xrkseek/xrk-home-paths", version: "0.1.0" }),
    );

    stageDshCompatRuntimeDeps(unpacked, dest);

    expect(isDshCompatStageComplete(dest)).toBe(true);
    expect(
      existsSync(
        path.join(
          dest,
          "node_modules",
          "@xrkseek",
          "xrk-home-paths",
          "package.json",
        ),
      ),
    ).toBe(true);
  });

  it("throws when neither vendored deps nor npm install can supply the marker", () => {
    const root = tempDir("xrk-dsh-fail-");
    const unpacked = path.join(root, "unpacked");
    const dest = path.join(root, "dest");
    mkdirSync(unpacked, { recursive: true });
    writeMinimalStage(dest);
    // Empty package.json dependencies → stagePluginRuntimeDeps returns true
    // without creating the marker.
    writeFileSync(
      path.join(dest, "package.json"),
      JSON.stringify({ name: "@xrkseek/dsh-compat", version: "0.9.0" }),
    );

    expect(() => stageDshCompatRuntimeDeps(unpacked, dest)).toThrow(
      /xrk-home-paths/,
    );
    expect(isDshCompatStageComplete(dest)).toBe(false);
  });

  it("is incomplete when xrk.plugin.json exists without runtime deps", () => {
    const dest = tempDir("xrk-dsh-inc-");
    writeMinimalStage(dest);
    expect(isDshCompatStageComplete(dest)).toBe(false);
  });
});
