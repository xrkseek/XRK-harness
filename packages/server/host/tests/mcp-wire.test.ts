import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import type { McpClient } from "@xrkseek/mcp";
import { MCP_RESOURCES_PLUGIN_ID } from "@xrkseek/mcp";
import { createPolicyEngine } from "@xrkseek/policy";
import {
  parseMcpServersEnv,
  filterPluginsForWorkspaceMcp,
  loadMcpToolPlugins,
  mcpDraftsToSpecs,
  mcpFingerprint,
  mergeMcpSpecsForWorkspace,
  mergeWorkspaceMcpOverlays,
  readMcpAllowFromHostSettings,
  readMcpServersFromHostSettings,
  readWorkspaceMcpJson,
  reconcileMcpToolPlugins,
  resetLastGoodHostMcpWireCaches,
  type McpRegisteredPlugin,
  type McpServerSpec,
} from "../src/mcp-wire.js";
import type { RegisteredPlugin } from "@xrkseek/server-loader";

afterEach(() => {
  resetLastGoodHostMcpWireCaches();
});

function stubMcpClient(serverName: string): McpClient {
  return {
    serverName,
    async connect() {},
    async listTools() {
      return [];
    },
    async listResources() {
      return { items: [] };
    },
    async listResourceTemplates() {
      return { items: [] };
    },
    async readResource() {
      return { contents: [] };
    },
    async callTool() {
      return { content: "" };
    },
    onToolsListChanged() {
      return () => {};
    },
    onConnectionState() {
      return () => {};
    },
    async dispose() {},
  };
}

describe("host mcp-wire", () => {
  it("parses Cursor mcpServers object JSON", () => {
    const specs = parseMcpServersEnv(
      JSON.stringify({
        mcpServers: {
          demo: { command: "npx", args: ["-y", "demo-mcp"] },
        },
      }),
    );
    expect(specs).toEqual([
      { serverName: "demo", command: "npx", args: ["-y", "demo-mcp"] },
    ]);
  });

  it("skips denied servers without unwinding siblings", async () => {
    // Per-server isolation: policy deny / connect failure returns survivors
    // (here: none) instead of disposing the whole batch.
    const plugins = await loadMcpToolPlugins({
      specs: [{ serverName: "demo", command: "false" }],
      policy: createPolicyEngine(),
    });
    expect(plugins).toEqual([]);
  });

  it("reads Face host-settings.json mcp.servers and ignores env maps", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "xrk-mcp-wire-"));
    const file = path.join(dir, "host-settings.json");
    await writeFile(
      file,
      `${JSON.stringify({
        mcp: {
          servers: [
            { serverName: "fs", command: "npx", args: ["-y", "x"] },
            { serverName: "remote", url: "https://example.com/mcp" },
            { serverName: "skip-me" },
            {
              serverName: "with-env",
              command: "npx",
              env: { TOKEN: "secret" },
            },
          ],
        },
      })}\n`,
      "utf8",
    );
    const specs = readMcpServersFromHostSettings(file);
    expect(specs).toEqual([
      { serverName: "fs", command: "npx", args: ["-y", "x"] },
      { serverName: "remote", url: "https://example.com/mcp" },
      { serverName: "with-env", command: "npx" },
    ]);
    expect(JSON.stringify(specs)).not.toContain("secret");
    expect(readMcpServersFromHostSettings(path.join(dir, "missing.json"))).toEqual(
      [],
    );

    // Corrupt the same file after a good read — keep last good, do not wipe.
    await writeFile(file, "{ not-json\n", "utf8");
    expect(readMcpServersFromHostSettings(file)).toEqual([
      { serverName: "fs", command: "npx", args: ["-y", "x"] },
      { serverName: "remote", url: "https://example.com/mcp" },
      { serverName: "with-env", command: "npx" },
    ]);
  });

  it("tolerates UTF-8 BOM in host-settings.json (PowerShell Set-Content)", async () => {
    resetLastGoodHostMcpWireCaches();
    const dir = await mkdtemp(path.join(tmpdir(), "xrk-mcp-bom-"));
    const file = path.join(dir, "host-settings.json");
    const body = JSON.stringify({
      mcp: {
        servers: [{ serverName: "bom", command: "npx" }],
        allowConnect: true,
      },
    });
    await writeFile(file, `\uFEFF${body}\n`, "utf8");
    expect(readMcpServersFromHostSettings(file)).toEqual([
      { serverName: "bom", command: "npx" },
    ]);
    expect(readMcpAllowFromHostSettings(file)).toBe(true);
  });

  it("keeps last-good servers when mcp.servers is omitted (truncated write)", async () => {
    resetLastGoodHostMcpWireCaches();
    const dir = await mkdtemp(path.join(tmpdir(), "xrk-mcp-trunc-"));
    const file = path.join(dir, "host-settings.json");
    await writeFile(
      file,
      `${JSON.stringify({
        mcp: {
          servers: [{ serverName: "keep", command: "npx" }],
          allowConnect: true,
        },
      })}\n`,
      "utf8",
    );
    expect(readMcpServersFromHostSettings(file)).toEqual([
      { serverName: "keep", command: "npx" },
    ]);
    expect(readMcpAllowFromHostSettings(file)).toBe(true);

    await writeFile(
      file,
      `${JSON.stringify({ mcp: { allowConnect: true } })}\n`,
      "utf8",
    );
    expect(readMcpServersFromHostSettings(file)).toEqual([
      { serverName: "keep", command: "npx" },
    ]);
    expect(readMcpAllowFromHostSettings(file)).toBe(true);

    await writeFile(file, "{ broken", "utf8");
    expect(readMcpAllowFromHostSettings(file)).toBe(true);
  });

  it("fingerprints and drafts skip incomplete rows", () => {
    const stdio: McpServerSpec = {
      serverName: "fs",
      command: "npx",
      args: ["-y", "x"],
      cwd: "/tmp",
    };
    expect(mcpFingerprint(stdio)).toBe(
      JSON.stringify({
        n: "fs",
        c: "npx",
        a: ["-y", "x"],
        d: "/tmp",
        w: false,
        e: [],
      }),
    );
    expect(mcpFingerprint({ serverName: "r", url: "https://x" })).toBe(
      JSON.stringify({ n: "r", u: "https://x" }),
    );
    expect(
      mcpDraftsToSpecs([
        { serverName: "ok", command: "npx" },
        { serverName: "skip" },
        { serverName: "http", url: "https://example.com" },
        { serverName: "parked", command: "npx", enabled: false },
      ]),
    ).toEqual([
      { serverName: "ok", command: "npx" },
      { serverName: "http", url: "https://example.com" },
    ]);
  });

  it("reconcile keeps matching fingerprints and removes stale plugins", async () => {
    const spec: McpServerSpec = { serverName: "keep", command: "npx" };
    const keep: McpRegisteredPlugin = {
      id: "mcp:keep",
      kind: "tools",
      tools: [],
      mcpHealth: "connected",
      mcpFingerprint: mcpFingerprint(spec),
      mcpClient: stubMcpClient("keep"),
      async dispose() {},
    };
    const stale: McpRegisteredPlugin = {
      id: "mcp:stale",
      kind: "tools",
      tools: [],
      mcpHealth: "connected",
      mcpFingerprint: mcpFingerprint({ serverName: "stale", command: "old" }),
      mcpClient: stubMcpClient("stale"),
      async dispose() {},
    };
    const plugins: RegisteredPlugin[] = [keep, stale];
    const result = await reconcileMcpToolPlugins({
      desired: [spec],
      list: () => plugins,
      register: (plugin) => {
        plugins.push(plugin);
      },
      unregister: async (id) => {
        const i = plugins.findIndex((p) => p.id === id);
        if (i < 0) return;
        await plugins[i]?.dispose?.();
        plugins.splice(i, 1);
      },
      allowConnect: true,
    });
    expect(result.kept).toEqual(["mcp:keep"]);
    expect(result.removed).toEqual(["mcp:stale"]);
    expect(result.added).toEqual([]);
    expect(result.failures).toEqual([]);
    expect(result.parked).toEqual([]);
    expect(plugins.map((p) => p.id).sort()).toEqual(
      ["mcp:keep", MCP_RESOURCES_PLUGIN_ID].sort(),
    );
    const resources = plugins.find((p) => p.id === MCP_RESOURCES_PLUGIN_ID);
    expect(resources?.kind).toBe("tools");
    expect(resources && "tools" in resources ? resources.tools.length : 0).toBe(
      3,
    );
  });

  it("reconcile replaces gave-up plugins with the same fingerprint", async () => {
    const spec: McpServerSpec = {
      serverName: "dead",
      command: "xrk-mcp-missing-binary-xyz",
    };
    const dead: McpRegisteredPlugin = {
      id: "mcp:dead",
      kind: "tools",
      tools: [],
      mcpHealth: "gave-up",
      mcpFingerprint: mcpFingerprint(spec),
      mcpClient: stubMcpClient("dead"),
      async dispose() {},
    };
    const plugins: RegisteredPlugin[] = [dead];
    const result = await reconcileMcpToolPlugins({
      desired: [spec],
      list: () => plugins,
      register: (plugin) => {
        plugins.push(plugin);
      },
      unregister: async (id) => {
        const i = plugins.findIndex((p) => p.id === id);
        if (i < 0) return;
        await plugins[i]?.dispose?.();
        plugins.splice(i, 1);
      },
      allowConnect: true,
    });
    expect(result.kept).toEqual([]);
    expect(result.removed).toEqual(["mcp:dead"]);
    // Replace attempted; missing binary fails closed and is collected.
    expect(result.failures[0]?.serverName).toBe("dead");
    expect(plugins.map((p) => p.id)).not.toContain("mcp:dead");
    expect(plugins.map((p) => p.id)).not.toContain(MCP_RESOURCES_PLUGIN_ID);
  });

  it("reconcile drops mcp-resources when allowConnect is off", async () => {
    const plugins: RegisteredPlugin[] = [
      {
        id: "mcp:demo",
        kind: "tools",
        tools: [],
        mcpHealth: "connected",
        mcpFingerprint: mcpFingerprint({
          serverName: "demo",
          command: "npx",
        }),
        mcpClient: stubMcpClient("demo"),
        async dispose() {},
      } satisfies McpRegisteredPlugin,
      {
        id: MCP_RESOURCES_PLUGIN_ID,
        kind: "tools",
        tools: [],
      },
    ];
    const result = await reconcileMcpToolPlugins({
      desired: [{ serverName: "demo", command: "npx" }],
      list: () => plugins,
      register: (plugin) => {
        plugins.push(plugin);
      },
      unregister: async (id) => {
        const i = plugins.findIndex((p) => p.id === id);
        if (i < 0) return;
        await plugins[i]?.dispose?.();
        plugins.splice(i, 1);
      },
      allowConnect: false,
    });
    expect(result.parked).toEqual(["demo"]);
    expect(plugins).toEqual([]);
  });

  it("reconcile collects connect failures without aborting the batch", async () => {
    const plugins: RegisteredPlugin[] = [];
    const result = await reconcileMcpToolPlugins({
      desired: [{ serverName: "nope", command: "xrk-mcp-missing-binary-xyz" }],
      list: () => plugins,
      register: (plugin) => {
        plugins.push(plugin);
      },
      unregister: async () => {},
      allowConnect: true,
    });
    expect(result.added).toEqual([]);
    expect(result.parked).toEqual([]);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.serverName).toBe("nope");
    expect(plugins).toEqual([]);
  });

  it("reconcile parks desired servers when mcp.connect is denied", async () => {
    const plugins: RegisteredPlugin[] = [];
    const result = await reconcileMcpToolPlugins({
      desired: [{ serverName: "playwright", command: "npx" }],
      list: () => plugins,
      register: (plugin) => {
        plugins.push(plugin);
      },
      unregister: async () => {},
      // Default policy denies mcp.connect; no allowConnect.
    });
    expect(result.added).toEqual([]);
    expect(result.failures).toEqual([]);
    expect(result.parked).toEqual(["playwright"]);
    expect(plugins).toEqual([]);
  });

  it("reconcile reports connect progress (bounded parallel)", async () => {
    const plugins: RegisteredPlugin[] = [];
    const phases: string[] = [];
    const result = await reconcileMcpToolPlugins({
      desired: [
        {
          serverName: "ok",
          command: process.execPath,
          args: ["-e", "process.exit(0)"],
        },
        { serverName: "nope", command: "xrk-mcp-missing-binary-xyz" },
      ],
      list: () => plugins,
      register: (plugin) => {
        plugins.push(plugin);
      },
      unregister: async () => {},
      allowConnect: true,
      onConnectProgress: ({ phase, serverName }) => {
        phases.push(`${phase}:${serverName}`);
      },
    });
    // Parallel connect may interleave servers; each still gets connecting → terminal.
    for (const name of ["ok", "nope"] as const) {
      const connectingAt = phases.indexOf(`connecting:${name}`);
      const failedAt = phases.indexOf(`failed:${name}`);
      expect(connectingAt).toBeGreaterThanOrEqual(0);
      expect(failedAt).toBeGreaterThan(connectingAt);
    }
    expect(result.added).toEqual([]);
    expect(result.failures.map((f) => f.serverName).sort()).toEqual([
      "nope",
      "ok",
    ]);
  });

  it("reads workspace .xrk/mcp.json servers + denyGlobal", async () => {
    const { mkdir } = await import("node:fs/promises");
    const dir = await mkdtemp(path.join(tmpdir(), "xrk-ws-mcp-"));
    await mkdir(path.join(dir, ".xrk"), { recursive: true });
    await writeFile(
      path.join(dir, ".xrk", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          docs: { command: "npx", args: ["-y", "docs-mcp"] },
        },
        denyGlobal: ["playwright", "playwright", "  "],
      }),
      "utf8",
    );
    const overlay = readWorkspaceMcpJson(dir);
    expect(overlay.denyGlobal).toEqual(["playwright"]);
    expect(overlay.servers).toEqual([
      { serverName: "docs", command: "npx", args: ["-y", "docs-mcp"] },
    ]);
    expect(overlay.fingerprint.length).toBeGreaterThan(0);
    expect(readWorkspaceMcpJson(path.join(dir, "missing")).servers).toEqual([]);
  });

  it("mergeWorkspaceMcpOverlays: session wins same name; denyGlobal unions", () => {
    const session = {
      servers: [
        { serverName: "docs", command: "session-docs" },
        { serverName: "only-session", command: "s" },
      ] as const,
      denyGlobal: ["playwright"] as const,
      fingerprint: "sess",
    };
    const home = {
      servers: [
        { serverName: "docs", command: "home-docs" },
        { serverName: "only-home", command: "h" },
      ] as const,
      denyGlobal: ["browser"] as const,
      fingerprint: "home",
    };
    const merged = mergeWorkspaceMcpOverlays(session, home);
    expect(merged.servers.map((s) => s.serverName).sort()).toEqual([
      "docs",
      "only-home",
      "only-session",
    ]);
    expect(merged.servers.find((s) => s.serverName === "docs")).toEqual({
      serverName: "docs",
      command: "session-docs",
    });
    expect(merged.denyGlobal).toEqual(["browser", "playwright"]);
  });

  it("merges workspace overlay over global + filters plugins", () => {
    const global: McpServerSpec[] = [
      { serverName: "playwright", command: "npx", args: ["-y", "@playwright/mcp"] },
      { serverName: "docs", command: "global-docs" },
      { serverName: "keep", command: "keep-bin" },
    ];
    const overlay = {
      servers: [
        { serverName: "docs", command: "ws-docs" },
        { serverName: "extra", command: "extra-bin" },
      ] as const,
      denyGlobal: ["playwright"] as const,
      fingerprint: "t",
    };
    const merged = mergeMcpSpecsForWorkspace(global, overlay);
    expect(merged.map((s) => s.serverName).sort()).toEqual([
      "docs",
      "extra",
      "keep",
    ]);
    expect(merged.find((s) => s.serverName === "docs")).toEqual({
      serverName: "docs",
      command: "ws-docs",
    });
    const plugins: RegisteredPlugin[] = [
      { id: "mcp:playwright", kind: "tools", tools: [] },
      { id: "mcp:docs", kind: "tools", tools: [] },
      { id: "mcp:keep", kind: "tools", tools: [] },
      { id: "other", kind: "tools", tools: [] },
    ];
    const filtered = filterPluginsForWorkspaceMcp(plugins, overlay);
    expect(filtered.map((p) => p.id).sort()).toEqual(["mcp:keep", "other"]);
  });

  it("pluginsWithoutMcpTools strips every Host mcp:* for channel isolation", async () => {
    const { pluginsWithoutMcpTools } = await import("../src/mcp-wire.js");
    const plugins: RegisteredPlugin[] = [
      { id: "mcp:company", kind: "tools", tools: [] },
      { id: "mcp-resources", kind: "tools", tools: [] },
      { id: "example-tools", kind: "tools", tools: [] },
    ];
    expect(pluginsWithoutMcpTools(plugins).map((p) => p.id).sort()).toEqual([
      "example-tools",
    ]);
  });
});
