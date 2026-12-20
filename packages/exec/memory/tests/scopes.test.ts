import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  curatedMemoryDirFor,
  createLayeredCuratedMemoryStore,
  createScopedCuratedMemoryTools,
} from "../src/index.js";

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("curated memory scopes", () => {
  it("places workspace / session / agent under memories/", () => {
    const home = mkdtempSync(path.join(tmpdir(), "xrk-mem-home-"));
    temps.push(home);
    const env = { XRK_HOME: home };
    expect(curatedMemoryDirFor("global", { env })).toBe(
      path.join(home, "memories"),
    );
    expect(curatedMemoryDirFor("workspace", { env, workspaceId: "ws_a" })).toBe(
      path.join(home, "memories", "workspaces", "ws_a"),
    );
    expect(curatedMemoryDirFor("session", { env, sessionId: "s1" })).toBe(
      path.join(home, "memories", "sessions", "s1"),
    );
    expect(curatedMemoryDirFor("agent", { env, agentId: "mem_seed_x" })).toBe(
      path.join(home, "memories", "agents", "mem_seed_x"),
    );
  });

  it("layers freeze independently and tool scope routes writes", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "xrk-mem-layer-"));
    temps.push(home);
    const env = { XRK_HOME: home };
    const layered = createLayeredCuratedMemoryStore({
      env,
      sessionId: "sess-1",
      workspaceId: "ws_code",
      agentId: "worker_a",
      defaultScope: "session",
    });
    expect(layered.layers.map((l) => l.scope).sort()).toEqual([
      "agent",
      "global",
      "session",
      "workspace",
    ]);

    const [tool] = createScopedCuratedMemoryTools(layered);
    const out = await tool!.execute({
      target: "memory",
      action: "add",
      content: "session-only fact",
      scope: "session",
    });
    expect(out.isError).toBeFalsy();
    const sessionFile = path.join(
      home,
      "memories",
      "sessions",
      "sess-1",
      "MEMORY.md",
    );
    expect(
      (await import("node:fs")).readFileSync(sessionFile, "utf8"),
    ).toContain("session-only fact");

    mkdirSync(path.join(home, "memories", "agents", "worker_a"), {
      recursive: true,
    });
    writeFileSync(
      path.join(home, "memories", "agents", "worker_a", "MEMORY.md"),
      "agent private note",
      "utf8",
    );
    const agentLayer = createLayeredCuratedMemoryStore({
      env,
      sessionId: "sess-1",
      workspaceId: "ws_code",
      agentId: "worker_a",
    });
    const frozen = agentLayer.frozenSystemBlock();
    expect(frozen).toMatch(/AGENT curated memory/);
    expect(frozen).toContain("agent private note");
  });

  it("excludeScopes drops company global / agent for channel desks", () => {
    const home = mkdtempSync(path.join(tmpdir(), "xrk-mem-channel-"));
    temps.push(home);
    const env = { XRK_HOME: home };
    mkdirSync(path.join(home, "memories"), { recursive: true });
    writeFileSync(
      path.join(home, "memories", "MEMORY.md"),
      "company secret preference",
      "utf8",
    );
    const layered = createLayeredCuratedMemoryStore({
      env,
      sessionId: "ch-sess",
      workspaceId: "ws_acp",
      agentId: "should_not_open",
      excludeScopes: ["global", "agent"],
      defaultScope: "session",
    });
    expect(layered.layers.map((l) => l.scope).sort()).toEqual([
      "session",
      "workspace",
    ]);
    const frozen = layered.frozenSystemBlock();
    expect(frozen).not.toContain("company secret preference");
    expect(frozen).not.toMatch(/GLOBAL curated memory/);
    expect(frozen).not.toMatch(/AGENT curated memory/);
  });

  it("memoryRoot parks channel workspace zone on the desk", () => {
    const home = mkdtempSync(path.join(tmpdir(), "xrk-mem-home-"));
    const desk = mkdtempSync(path.join(tmpdir(), "xrk-mem-desk-"));
    temps.push(home, desk);
    const env = { XRK_HOME: home };
    const memoryRoot = path.join(desk, ".xrk", "memories");
    expect(
      curatedMemoryDirFor("workspace", {
        env,
        workspaceId: "ws_acp",
        memoryRoot,
      }),
    ).toBe(path.resolve(memoryRoot));
    expect(
      curatedMemoryDirFor("session", {
        env,
        sessionId: "ch-sess",
        memoryRoot,
      }),
    ).toBe(path.join(path.resolve(memoryRoot), "sessions", "ch-sess"));
    mkdirSync(path.join(home, "memories"), { recursive: true });
    writeFileSync(
      path.join(home, "memories", "MEMORY.md"),
      "company secret",
      "utf8",
    );
    mkdirSync(memoryRoot, { recursive: true });
    writeFileSync(path.join(memoryRoot, "MEMORY.md"), "desk only", "utf8");
    const layered = createLayeredCuratedMemoryStore({
      env,
      sessionId: "ch-sess",
      workspaceId: "ws_acp",
      memoryRoot,
      excludeScopes: ["global", "agent"],
      defaultScope: "workspace",
    });
    const frozen = layered.frozenSystemBlock();
    expect(frozen).toContain("desk only");
    expect(frozen).not.toContain("company secret");
  });

  it("labels every zone with the configured seat title", () => {
    const home = mkdtempSync(path.join(tmpdir(), "xrk-mem-label-"));
    temps.push(home);
    const env = { XRK_HOME: home };
    mkdirSync(path.join(home, "memories", "agents", "worker_a"), {
      recursive: true,
    });
    writeFileSync(path.join(home, "memories", "MEMORY.md"), "global note", "utf8");
    writeFileSync(
      path.join(home, "memories", "agents", "worker_a", "MEMORY.md"),
      "agent private note",
      "utf8",
    );
    const layered = createLayeredCuratedMemoryStore({
      env,
      sessionId: "sess-1",
      agentId: "worker_a",
      defaultScope: "agent",
      agentLabel: "水手",
    });
    const frozen = layered.frozenSystemBlock();
    expect(frozen).toContain("### GLOBAL curated memory (home-wide)");
    expect(frozen).toContain(
      "### AGENT curated memory (this 水手 / roster member)",
    );
    expect(frozen).toContain("global note");
    expect(frozen).toContain("agent private note");
  });
});
