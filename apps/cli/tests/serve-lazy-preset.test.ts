/**
 * Regression: cold `xrkh web` must not pay preset-server / minimal / policy
 * graphs before HTTP bind (Desktop Host already lazy-loads; CLI matched).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const serveSrc = readFileSync(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../src/commands/serve.ts",
  ),
  "utf8",
);

describe("serve listen-critical imports", () => {
  it("loadServeRuntime prefers cold bundle and keeps presets lazy", () => {
    const start = serveSrc.indexOf("async function loadServeRuntime");
    const end = serveSrc.indexOf("export function createLazyServeAgentFactory");
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const body = serveSrc.slice(start, end);
    expect(body).toContain("serve-runtime.cold.js");
    expect(body).toContain('via: "cold"');
    // Graph fallback still names the packages (cold miss / incomplete build).
    expect(body).toContain("@xrkseek/server-host");
    expect(body).toContain("@xrkseek/server-config");
    expect(body).toContain("@xrkseek/server-face");
    expect(body).not.toMatch(/@xrkseek\/preset-server/);
    expect(body).not.toMatch(/@xrkseek\/preset-minimal/);
    expect(body).not.toMatch(/@xrkseek\/llm-registry/);
    expect(body).not.toMatch(/@xrkseek\/policy/);
  });

  it("defers plugin inventory until after listen", () => {
    expect(serveSrc).toMatch(
      /host modules ready via[\s\S]*await import\("\.\.\/plugin\/index\.js"\)/,
    );
    const loadBlock = serveSrc.slice(
      serveSrc.indexOf("const loadStarted"),
      serveSrc.indexOf("const home = rt.resolveXrkHome"),
    );
    expect(loadBlock).not.toContain('import("../plugin/index.js")');
  });

  it("exports createLazyServeAgentFactory and prefetches harness", () => {
    expect(serveSrc).toContain("export function createLazyServeAgentFactory");
    expect(serveSrc).toContain("void loadHarnessFactory()");
    expect(serveSrc).toContain("createLazyServeAgentFactory(");
  });
});
