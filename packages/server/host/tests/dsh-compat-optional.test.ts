import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { stagedDshCompatIncompleteHint } from "../src/dsh-compat-optional.js";

const temps: string[] = [];

afterEach(() => {
  for (const d of temps.splice(0)) {
    rmSync(d, { recursive: true, force: true });
  }
});

describe("stagedDshCompatIncompleteHint", () => {
  it("returns repair hint when xrk.plugin.json exists without xrk-home-paths", () => {
    const root = mkdtempSync(path.join(tmpdir(), "xrk-dsh-opt-"));
    temps.push(root);
    mkdirSync(path.join(root, "dist"), { recursive: true });
    writeFileSync(path.join(root, "xrk.plugin.json"), '{"id":"dsh-compat-host"}\n');
    writeFileSync(path.join(root, "dist", "index.js"), "export {}\n");

    const hint = stagedDshCompatIncompleteHint(root);
    expect(hint).toMatch(/xrk-home-paths/);
  });

  it("returns undefined when marker deps are present", () => {
    const root = mkdtempSync(path.join(tmpdir(), "xrk-dsh-ok-"));
    temps.push(root);
    writeFileSync(path.join(root, "xrk.plugin.json"), '{"id":"dsh-compat-host"}\n');
    const markerDir = path.join(
      root,
      "node_modules",
      "@xrkseek",
      "xrk-home-paths",
    );
    mkdirSync(markerDir, { recursive: true });
    writeFileSync(
      path.join(markerDir, "package.json"),
      JSON.stringify({ name: "@xrkseek/xrk-home-paths" }),
    );

    expect(stagedDshCompatIncompleteHint(root)).toBeUndefined();
  });

  it("returns undefined when nothing is staged", () => {
    const root = mkdtempSync(path.join(tmpdir(), "xrk-dsh-empty-"));
    temps.push(root);
    expect(stagedDshCompatIncompleteHint(root)).toBeUndefined();
  });
});
