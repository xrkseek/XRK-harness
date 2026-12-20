/** session.tools + skill.list source classification. */

import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createMemorySessionStore } from "@xrkseek/core-session";
import { createToolRegistry } from "@xrkseek/core-tools";
import { createProviderRegistry } from "@xrkseek/llm-registry";
import { dispatchFaceMethod } from "../src/dispatch.js";
import { classifySkillSource } from "../src/skill-source.js";
import {
  classifySessionToolName,
  classifySessionToolSurface,
} from "../src/session-tools.js";
import { createBareFaceRuntime } from "./helpers/bare-runtime.js";

describe("classifySkillSource", () => {
  it("tags workspace .xrk/skills vs home .claude/skills", () => {
    const ws = path.join(os.tmpdir(), "xrk-skill-src-ws");
    const homeSkill = path.join(
      os.tmpdir(),
      "xrk-skill-src-home",
      ".claude",
      "skills",
      "ping",
    );
    const wsSkill = path.join(ws, ".xrk", "skills", "office");
    expect(classifySkillSource(wsSkill, ws)).toMatchObject({
      layer: "workspace",
      vendor: "xrk",
      root: ".xrk/skills",
    });
    expect(classifySkillSource(homeSkill, ws)).toMatchObject({
      layer: "home",
      vendor: "claude",
      root: "~/.claude/skills",
    });
  });

  it("tags product-home skills as home/xrk even under a test homeDir", () => {
    const ws = path.join(os.tmpdir(), "xrk-skill-src-ws2");
    const home = path.join(os.tmpdir(), "xrk-skill-src-product-home");
    const productSkill = path.join(home, ".xrk", "skills", "user-installed");
    expect(classifySkillSource(productSkill, ws, home)).toMatchObject({
      layer: "home",
      vendor: "xrk",
      root: "~/.xrk/skills",
    });
  });
});

describe("classifySessionToolSurface", () => {
  it("keeps builtin collab and file tools out of other", () => {
    expect(classifySessionToolSurface("glob")).toBe("filesystem");
    expect(classifySessionToolSurface("list_agents")).toBe("agent");
    expect(classifySessionToolSurface("session_search")).toBe("agent");
    expect(classifySessionToolSurface("session_read")).toBe("agent");
    expect(classifySessionToolSurface("thread_message")).toBe("agent");
    expect(classifySessionToolSurface("thread_delete")).toBe("agent");
    expect(classifySessionToolSurface("presence_set")).toBe("agent");
    expect(classifySessionToolSurface("workspace_session_prompt")).toBe("agent");
    // Route repair + catalog live with the delegation tools, not "other".
    expect(classifySessionToolSurface("set_agent_model")).toBe("agent");
    expect(classifySessionToolSurface("list_models")).toBe("agent");
    expect(classifySessionToolSurface("workspace_list")).toBe("workspace");
    expect(classifySessionToolSurface("propose_skill")).toBe("system");
    expect(classifySessionToolSurface("present")).toBe("system");
    expect(classifySessionToolSurface("canvas_read")).toBe("ui");
  });
});

describe("classifySessionToolName", () => {
  it("splits mcp__* from preset tools", () => {
    expect(classifySessionToolName("read_file")).toBe("preset");
    expect(classifySessionToolName("mcp__demo__search")).toBe("mcp");
  });
});

describe("session.tools Face RPC", () => {
  it("lists bound agent tools with groups", async () => {
    const tools = createToolRegistry();
    tools.register({
      name: "read_file",
      description: "Read a file",
      parameters: { type: "object", properties: {} },
      async execute() {
        return { content: [{ type: "text", text: "ok" }] };
      },
    });
    tools.register({
      name: "mcp__demo__search",
      description: "MCP search",
      parameters: { type: "object", properties: {} },
      exposure: "deferred",
      async execute() {
        return { content: [{ type: "text", text: "ok" }] };
      },
    });
    tools.register({
      name: "hidden_internal",
      description: "hidden",
      parameters: { type: "object", properties: {} },
      exposure: "hidden",
      async execute() {
        return { content: [{ type: "text", text: "ok" }] };
      },
    });

    const store = createMemorySessionStore();
    const runtime = createBareFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      registry: createProviderRegistry(),
      resolveAgent: async () =>
        ({
          tools,
          continueTurn: async () => ({ ok: true }),
          run: async () => ({ ok: true }),
          admit: () => ({ admitId: "a" }),
          pendingAdmits: () => [],
          abort: () => {},
          isBusy: () => false,
          setApprovalHandler: () => {},
        }) as never,
    });

    const created = await dispatchFaceMethod(runtime, "session.create", "c", { cwd: runtime.workspaceRoot });
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) throw new Error("create failed");
    const sessionId = (created.result.value as { sessionId: string }).sessionId;

    const res = await dispatchFaceMethod(runtime, "session.tools", "t1", {
      sessionId,
    });
    expect(res.result.ok).toBe(true);
    if (!res.result.ok) throw new Error("tools failed");
    const value = res.result.value as {
      agentPreset: string;
      cwd: string;
      workspaceLabel: string;
      disclosure: { direct: number; deferred: number; expanded: number };
      tools: readonly {
        name: string;
        group: string;
        surface: string;
        mcpServer?: string;
        exposure: string;
        onModel: boolean;
      }[];
    };
    expect(value.agentPreset).toBeTruthy();
    expect(value.cwd).toBeTruthy();
    expect(value.workspaceLabel).toBeTruthy();
    expect(value.disclosure.deferred).toBeGreaterThanOrEqual(1);
    expect(value.disclosure.expanded).toBe(0);
    expect(value.disclosure.direct).toBeGreaterThanOrEqual(1);
    const names = value.tools.map((t) => t.name);
    // Face bindSessionAgent also mounts presence / canvas / team / … — assert ours.
    expect(names).toContain("read_file");
    expect(names).toContain("mcp__demo__search");
    expect(names).not.toContain("hidden_internal");
    expect(value.tools.find((t) => t.name === "mcp__demo__search")).toMatchObject({
      group: "mcp",
      surface: "mcp",
      mcpServer: "demo",
      exposure: "deferred",
      onModel: false,
    });
    expect(value.tools.find((t) => t.name === "read_file")).toMatchObject({
      group: "preset",
      surface: "filesystem",
      exposure: "direct",
      onModel: true,
    });
    // On-model (direct) rows sort before parked deferred (progressive disclosure).
    expect(names.indexOf("read_file")).toBeLessThan(names.indexOf("mcp__demo__search"));
    const cost = (res.result.value as { contextCost: {
      onModelChars: number;
      onModelTokens: number;
      deferredOffModelChars: number;
      deferredOffModelTokens: number;
      deferredNameIndexChars: number;
    } }).contextCost;
    expect(cost.onModelChars).toBeGreaterThan(0);
    expect(cost.onModelTokens).toBeGreaterThan(0);
    expect(cost.deferredOffModelChars).toBeGreaterThan(0);
    expect(cost.deferredOffModelTokens).toBeGreaterThan(0);
    expect(cost.deferredNameIndexChars).toBeGreaterThan(0);
    expect(value.tools.find((t) => t.name === "read_file")).toMatchObject({
      schemaChars: expect.any(Number),
    });
  });
});

describe("skill.list source field", () => {
  it("returns source on each skill row", async () => {
    const ws = path.join(os.tmpdir(), `xrk-ws-src-${Date.now()}`);
    const skillDir = path.join(ws, ".xrk", "skills", "src-ping");
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      path.join(skillDir, "SKILL.md"),
      `---
name: src-ping
description: Source field test
---
# ping
`,
      "utf8",
    );

    const runtime = createBareFaceRuntime({
      store: createMemorySessionStore(),
      workspaceRoot: ws,
      registry: createProviderRegistry(),
    });
    const created = await dispatchFaceMethod(runtime, "session.create", "c1", { cwd: runtime.workspaceRoot });
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) throw new Error("create failed");
    const sessionId = (created.result.value as { sessionId: string }).sessionId;
    const res = await dispatchFaceMethod(runtime, "skill.list", "s1", {
      sessionId,
    });
    expect(res.result.ok).toBe(true);
    if (!res.result.ok) throw new Error("list failed");
    const value = res.result.value as {
      skills: readonly {
        name: string;
        source: { layer: string; vendor: string; root: string };
      }[];
      workspace: { cwd: string; label: string };
      documents: readonly { path: string; layer: string; bytes: number }[];
    };
    const hit = value.skills.find((s) => s.name === "src-ping");
    expect(hit?.source).toMatchObject({
      layer: "workspace",
      vendor: "xrk",
      root: ".xrk/skills",
    });
    expect(value.workspace.cwd).toBeTruthy();
    expect(value.workspace.label).toBeTruthy();
    expect(Array.isArray(value.documents)).toBe(true);

    const read = await dispatchFaceMethod(runtime, "skill.read", "r1", {
      sessionId,
      name: "src-ping",
    });
    expect(read.result.ok).toBe(true);
    if (!read.result.ok) throw new Error("read failed");
    expect(read.result.value).toMatchObject({
      kind: "skill",
      name: "src-ping",
    });
    expect(String((read.result.value as { content: string }).content)).toContain("ping");
  });
});
