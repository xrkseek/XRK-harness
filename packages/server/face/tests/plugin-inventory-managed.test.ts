import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  listFacePluginInventory,
  reconcileManagedClientBoot,
  resolveManagedPluginDir,
  resolveManagedPluginUpdateSpec,
  resolveManagedPluginsDir,
  setFacePluginInventoryEnabled,
  writeDisabledPluginIds,
} from "../src/plugin-inventory.js";

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function runtimeAt(
  productDir: string,
  extra: {
    plugins?: readonly { id: string; kind: string }[];
    webPlugins?: readonly { id: string; moduleName?: string }[];
    hostPublic?: { pluginsDir?: string };
  } = {},
) {
  return {
    productDir,
    plugins: extra.plugins ?? [],
    webPlugins: extra.webPlugins ?? [],
    ...(extra.hostPublic ? { hostPublic: extra.hostPublic } : {}),
  } as never;
}

describe("managed plugin inventory paths", () => {
  it("resolves client halves under web/plugins", () => {
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-inv-"));
    temps.push(productDir);
    const staged = path.join(
      productDir,
      "plugins",
      "web",
      "plugins",
      "xrkh-better-sidebar",
    );
    mkdirSync(staged, { recursive: true });
    writeFileSync(path.join(staged, "client.js"), "export {}\n");
    expect(
      resolveManagedPluginDir(
        runtimeAt(productDir),
        "xrkh-better-sidebar",
        "xrkh-better-sidebar",
      ),
    ).toBe(staged);
  });

  it("drops soft-disabled client packages from web/boot.json", () => {
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-boot-"));
    temps.push(productDir);
    const plugins = path.join(productDir, "plugins");
    mkdirSync(path.join(plugins, "web", "plugins", "keep-me"), {
      recursive: true,
    });
    writeFileSync(
      path.join(plugins, ".xrk-plugins.json"),
      JSON.stringify({
        rev: 1,
        packages: {
          "keep-me": {
            name: "keep-me",
            version: "1.0.0",
            kind: "client",
            source: "keep-me@1.0.0",
            installedAt: new Date().toISOString(),
            clientInject: [],
          },
          "drop-me": {
            name: "drop-me",
            version: "1.0.0",
            kind: "client",
            source: "drop-me@1.0.0",
            installedAt: new Date().toISOString(),
            clientInject: [],
          },
        },
      }),
    );
    writeDisabledPluginIds(runtimeAt(productDir), new Set(["drop-me"]));
    reconcileManagedClientBoot(runtimeAt(productDir));
    const boot = JSON.parse(
      readFileSync(path.join(plugins, "web", "boot.json"), "utf8"),
    ) as { entries: { id: string }[] };
    expect(boot.entries.map((e) => e.id)).toEqual(["keep-me"]);
  });

  it("omits Cordis runner / HMR / native picker / dsh-pocket from web/boot.json", () => {
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-boot-omit-"));
    temps.push(productDir);
    const plugins = path.join(productDir, "plugins");
    const packages: Record<string, unknown> = {
      "keep-me": {
        name: "keep-me",
        version: "1.0.0",
        kind: "client",
        source: "keep-me@1.0.0",
        installedAt: new Date().toISOString(),
        clientInject: [],
      },
      "@xrkseek/client-ui-cordis": {
        name: "@xrkseek/client-ui-cordis",
        version: "1.0.0",
        kind: "client",
        source: "@xrkseek/client-ui-cordis@1.0.0",
        installedAt: new Date().toISOString(),
        clientInject: [],
      },
      "@xrkseek/xrk-cordis-client-runner": {
        name: "@xrkseek/xrk-cordis-client-runner",
        version: "1.0.0",
        kind: "client",
        source: "@xrkseek/xrk-cordis-client-runner@1.0.0",
        installedAt: new Date().toISOString(),
        clientInject: [],
      },
      "@xrkseek/client-hmr": {
        name: "@xrkseek/client-hmr",
        version: "1.0.0",
        kind: "client",
        source: "@xrkseek/client-hmr@1.0.0",
        installedAt: new Date().toISOString(),
        clientInject: [],
      },
      "@xrkseek/client-ui-directory-picker-native": {
        name: "@xrkseek/client-ui-directory-picker-native",
        version: "1.0.0",
        kind: "client",
        source: "@xrkseek/client-ui-directory-picker-native@1.0.0",
        installedAt: new Date().toISOString(),
        clientInject: [],
      },
      "dsh-pocket": {
        name: "dsh-pocket",
        version: "1.0.0",
        kind: "client",
        source: "dsh-pocket@1.0.0",
        installedAt: new Date().toISOString(),
        clientInject: [],
      },
    };
    mkdirSync(path.join(plugins, "web", "plugins", "keep-me"), {
      recursive: true,
    });
    writeFileSync(
      path.join(plugins, ".xrk-plugins.json"),
      JSON.stringify({ rev: 1, packages }),
    );
    reconcileManagedClientBoot(runtimeAt(productDir));
    const boot = JSON.parse(
      readFileSync(path.join(plugins, "web", "boot.json"), "utf8"),
    ) as { entries: { id: string }[] };
    expect(boot.entries.map((e) => e.id)).toEqual(["keep-me"]);
  });

  it("lists soft-disabled client packages from inventory when absent from webPlugins", () => {
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-list-"));
    temps.push(productDir);
    const plugins = path.join(productDir, "plugins");
    mkdirSync(plugins, { recursive: true });
    writeFileSync(
      path.join(plugins, ".xrk-plugins.json"),
      JSON.stringify({
        rev: 1,
        packages: {
          "xrkh-better-sidebar": {
            name: "xrkh-better-sidebar",
            version: "0.18.2",
            kind: "client",
            source: "xrkh-better-sidebar@0.18.2",
            installedAt: new Date().toISOString(),
            clientInject: [],
          },
        },
      }),
    );
    writeDisabledPluginIds(
      runtimeAt(productDir),
      new Set(["xrkh-better-sidebar"]),
    );
    // Host boot filtered the overlay — Settings only sees live webPlugins + inventory.
    const listed = listFacePluginInventory(
      runtimeAt(productDir, {
        webPlugins: [{ id: "@xrkseek/client-runtime" }],
      }),
    );
    const row = listed.find((e) => e.entryId === "xrkh-better-sidebar");
    expect(row).toMatchObject({
      entryId: "xrkh-better-sidebar",
      moduleName: "xrkh-better-sidebar",
      enabled: false,
      fiberPhase: null,
      managed: true,
      version: "0.18.2",
      kind: "client",
    });
    expect(row?.needsRestart).toBeUndefined();
  });

  it("soft-disabled managed cordis keeps fiberPhase null (no failed ghost)", () => {
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-soft-cordis-"));
    temps.push(productDir);
    const plugins = path.join(productDir, "plugins");
    mkdirSync(path.join(plugins, "web", "plugins", "community-cordis"), {
      recursive: true,
    });
    writeFileSync(
      path.join(plugins, "web", "plugins", "community-cordis", "client.js"),
      "export {}\n",
    );
    writeFileSync(
      path.join(plugins, ".xrk-plugins.json"),
      JSON.stringify({
        rev: 1,
        packages: {
          "community-cordis": {
            name: "community-cordis",
            version: "1.0.0",
            kind: "client",
            source: "community-cordis@1.0.0",
            installedAt: new Date().toISOString(),
          },
        },
      }),
    );
    writeDisabledPluginIds(runtimeAt(productDir), new Set(["community-cordis"]));
    const listed = listFacePluginInventory(
      runtimeAt(productDir, {
        plugins: [{ id: "community-cordis", kind: "cordis" }],
        hostPublic: { pluginsDir: plugins },
      }),
    );
    const row = listed.find((e) => e.entryId === "community-cordis");
    expect(row).toMatchObject({
      enabled: false,
      fiberPhase: null,
      managed: true,
      kind: "client",
    });
  });

  it("marks needsRestart when enabled inventory row is not live in Host", () => {
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-restart-"));
    temps.push(productDir);
    const plugins = path.join(productDir, "plugins");
    mkdirSync(plugins, { recursive: true });
    writeFileSync(
      path.join(plugins, ".xrk-plugins.json"),
      JSON.stringify({
        rev: 1,
        packages: {
          "fresh-side": {
            name: "fresh-side",
            version: "2.0.0",
            kind: "client",
            source: "fresh-side@2.0.0",
            installedAt: new Date().toISOString(),
          },
        },
      }),
    );
    const listed = listFacePluginInventory(
      runtimeAt(productDir, { webPlugins: [] }),
    );
    expect(listed.find((e) => e.entryId === "fresh-side")).toMatchObject({
      enabled: true,
      managed: true,
      version: "2.0.0",
      kind: "client",
      source: "fresh-side@2.0.0",
      needsRestart: true,
    });
  });

  it("does not sticky-needsRestart when live fiber is dsh-compat-host for @xrkseek/dsh-compat", () => {
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-dsh-live-"));
    temps.push(productDir);
    const plugins = path.join(productDir, "plugins");
    mkdirSync(plugins, { recursive: true });
    writeFileSync(
      path.join(plugins, ".xrk-plugins.json"),
      JSON.stringify({
        rev: 1,
        packages: {
          "@xrkseek/dsh-compat": {
            name: "@xrkseek/dsh-compat",
            version: "0.9.0",
            kind: "process",
            source: "@xrkseek/dsh-compat",
            installedAt: new Date().toISOString(),
          },
        },
      }),
    );
    const listed = listFacePluginInventory(
      runtimeAt(productDir, {
        plugins: [{ id: "dsh-compat-host", kind: "host" }],
        hostPublic: { pluginsDir: plugins },
      }),
    );
    const row = listed.find((e) => e.entryId === "@xrkseek/dsh-compat");
    expect(row).toMatchObject({
      enabled: true,
      managed: true,
      version: "0.9.0",
      kind: "process",
      source: "@xrkseek/dsh-compat",
      fiberPhase: "active",
    });
    expect(row?.needsRestart).toBeUndefined();
    expect(listed.some((e) => e.entryId === "dsh-compat-host")).toBe(false);
  });

  it("re-enable restores web/boot.json so the next Host start can load the client", () => {
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-reenable-"));
    temps.push(productDir);
    const plugins = path.join(productDir, "plugins");
    mkdirSync(path.join(plugins, "web", "plugins", "xrkh-better-sidebar"), {
      recursive: true,
    });
    writeFileSync(
      path.join(plugins, ".xrk-plugins.json"),
      JSON.stringify({
        rev: 1,
        packages: {
          "xrkh-better-sidebar": {
            name: "xrkh-better-sidebar",
            version: "0.18.2",
            kind: "client",
            source: "xrkh-better-sidebar@0.18.2",
            installedAt: new Date().toISOString(),
            clientInject: ["@xrkseek/client-runtime"],
          },
        },
      }),
    );
    const runtime = runtimeAt(productDir, { webPlugins: [] });
    writeDisabledPluginIds(runtime, new Set(["xrkh-better-sidebar"]));
    reconcileManagedClientBoot(runtime);
    expect(existsSync(path.join(plugins, "web", "boot.json"))).toBe(false);

    const result = setFacePluginInventoryEnabled(
      runtime,
      "xrkh-better-sidebar",
      true,
    );
    expect(result).toEqual({ ok: true });
    const boot = JSON.parse(
      readFileSync(path.join(plugins, "web", "boot.json"), "utf8"),
    ) as { entries: { id: string }[] };
    expect(boot.entries.map((e) => e.id)).toEqual(["xrkh-better-sidebar"]);
    expect(
      listFacePluginInventory(runtime).find(
        (e) => e.entryId === "xrkh-better-sidebar",
      )?.enabled,
    ).toBe(true);
  });

  it("prefers hostPublic.pluginsDir over {productDir}/plugins", () => {
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-home-"));
    const altRoot = mkdtempSync(path.join(tmpdir(), "xrk-alt-plugins-"));
    temps.push(productDir, altRoot);
    // Wrong place (would be used if Face ignored Host pluginsDir).
    mkdirSync(path.join(productDir, "plugins"), { recursive: true });
    writeFileSync(
      path.join(productDir, "plugins", ".xrk-plugins.json"),
      JSON.stringify({
        rev: 1,
        packages: {
          decoy: {
            name: "decoy",
            version: "0.0.1",
            kind: "client",
            source: "decoy@0.0.1",
            installedAt: new Date().toISOString(),
          },
        },
      }),
    );
    writeFileSync(
      path.join(altRoot, ".xrk-plugins.json"),
      JSON.stringify({
        rev: 1,
        packages: {
          "real-plugin": {
            name: "real-plugin",
            version: "1.0.0",
            kind: "client",
            source: "real-plugin@1.0.0",
            installedAt: new Date().toISOString(),
            clientInject: [],
          },
        },
      }),
    );
    const runtime = runtimeAt(productDir, {
      hostPublic: { pluginsDir: altRoot },
    });
    expect(resolveManagedPluginsDir(runtime)).toBe(path.resolve(altRoot));
    // Managed packages sort ahead of runtime product optionals (git-worktrees).
    expect(
      listFacePluginInventory(runtime).map((e) => e.entryId),
    ).toEqual(["real-plugin", "git-worktrees"]);
    setFacePluginInventoryEnabled(runtime, "real-plugin", false);
    expect(existsSync(path.join(altRoot, "web", "boot.json"))).toBe(false);
    expect(
      existsSync(path.join(productDir, "plugins", "web", "boot.json")),
    ).toBe(false);
  });

  it("resolveManagedPluginUpdateSpec drops cwd-sensitive local sources", () => {
    expect(resolveManagedPluginUpdateSpec("side", "side@1.2.3")).toBe(
      "side@latest",
    );
    expect(resolveManagedPluginUpdateSpec("side", "@acme/side@1.2.3")).toBe(
      "@acme/side@latest",
    );
    expect(resolveManagedPluginUpdateSpec("side", "github:acme/side")).toBe(
      "github:acme/side",
    );
    expect(resolveManagedPluginUpdateSpec("side", "file:./side")).toBe(
      "side@latest",
    );
    expect(resolveManagedPluginUpdateSpec("side", "./extensions/side")).toBe(
      "side@latest",
    );
    expect(resolveManagedPluginUpdateSpec("side", undefined)).toBe(
      "side@latest",
    );
  });

  it("does not mark product-shell cordis as managed without staged client", () => {
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-cordis-m-"));
    temps.push(productDir);
    mkdirSync(path.join(productDir, "plugins"), { recursive: true });
    const listed = listFacePluginInventory(
      runtimeAt(productDir, {
        plugins: [{ id: "@xrkseek/cordis-plugin-hmr", kind: "cordis" }],
        webPlugins: [],
        hostPublic: { pluginsDir: path.join(productDir, "plugins") },
      }),
    );
    expect(
      listed.find((e) => e.entryId === "@xrkseek/cordis-plugin-hmr"),
    ).toMatchObject({
      managed: false,
      kind: "cordis",
    });
  });

  it("prunes orphan soft-disable ids when reconciling boot", () => {
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-orphan-dis-"));
    temps.push(productDir);
    const plugins = path.join(productDir, "plugins");
    mkdirSync(plugins, { recursive: true });
    writeFileSync(
      path.join(plugins, ".xrk-plugins.json"),
      JSON.stringify({
        rev: 1,
        packages: {
          keep: {
            name: "keep",
            version: "1.0.0",
            kind: "client",
            source: "keep@1.0.0",
            installedAt: new Date().toISOString(),
            clientInject: [],
          },
        },
      }),
    );
    writeDisabledPluginIds(
      runtimeAt(productDir),
      new Set(["keep", "ghost-removed"]),
    );
    reconcileManagedClientBoot(runtimeAt(productDir));
    const disabledRaw = readFileSync(
      path.join(plugins, ".xrk-plugins-disabled.json"),
      "utf8",
    );
    expect(JSON.parse(disabledRaw).ids).toEqual(["keep"]);
    expect(existsSync(path.join(plugins, "web", "boot.json"))).toBe(false);
  });

  it("reconciles boot using inventory key when name field is missing", () => {
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-key-name-"));
    temps.push(productDir);
    const plugins = path.join(productDir, "plugins");
    mkdirSync(plugins, { recursive: true });
    writeFileSync(
      path.join(plugins, ".xrk-plugins.json"),
      JSON.stringify({
        rev: 1,
        packages: {
          "key-only-side": {
            version: "3.0.0",
            kind: "client",
            clientInject: [],
          },
        },
      }),
    );
    reconcileManagedClientBoot(runtimeAt(productDir));
    const boot = JSON.parse(
      readFileSync(path.join(plugins, "web", "boot.json"), "utf8"),
    ) as { entries: { id: string }[] };
    expect(boot.entries.map((e) => e.id)).toEqual(["key-only-side"]);
  });

  it("canonicalizes soft-disable to inventory package name and clears aliases on enable", () => {
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-canon-dis-"));
    temps.push(productDir);
    const plugins = path.join(productDir, "plugins");
    mkdirSync(plugins, { recursive: true });
    writeFileSync(
      path.join(plugins, ".xrk-plugins.json"),
      JSON.stringify({
        rev: 1,
        packages: {
          "xrkh-better-sidebar": {
            name: "xrkh-better-sidebar",
            version: "0.18.2",
            kind: "client",
            source: "xrkh-better-sidebar@0.18.2",
            installedAt: new Date().toISOString(),
            clientInject: [],
          },
        },
      }),
    );
    const runtime = runtimeAt(productDir, {
      webPlugins: [
        {
          id: "xrkh-better-sidebar",
          moduleName: "xrkh-better-sidebar",
        },
      ],
      hostPublic: { pluginsDir: plugins },
    });
    writeDisabledPluginIds(runtime, new Set(["alias-stale"]));
    expect(
      setFacePluginInventoryEnabled(runtime, "xrkh-better-sidebar", false),
    ).toEqual({ ok: true });
    // Disable replaces the whole set with the canonical inventory id (drops stale aliases).
    expect(
      JSON.parse(
        readFileSync(path.join(plugins, ".xrk-plugins-disabled.json"), "utf8"),
      ).ids,
    ).toEqual(["xrkh-better-sidebar"]);

    expect(
      setFacePluginInventoryEnabled(runtime, "xrkh-better-sidebar", true),
    ).toEqual({ ok: true });
    expect(existsSync(path.join(plugins, ".xrk-plugins-disabled.json"))).toBe(
      false,
    );
  });

  it("lists git-worktrees as runtime (no list toggle) but Settings card can enable", () => {
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-git-wt-"));
    temps.push(productDir);
    const plugins = path.join(productDir, "plugins");
    mkdirSync(plugins, { recursive: true });
    const runtime = runtimeAt(productDir, {
      plugins: [],
      webPlugins: [],
      hostPublic: { pluginsDir: plugins },
    });
    const row = listFacePluginInventory(runtime).find(
      (e) => e.entryId === "git-worktrees",
    );
    expect(row).toMatchObject({
      entryId: "git-worktrees",
      // Runtime / Built-in list seat — Plugins config card owns the switch.
      managed: false,
      enabled: false,
      kind: "process",
    });
    expect(row?.needsRestart).toBeUndefined();
    expect(setFacePluginInventoryEnabled(runtime, "git-worktrees", true)).toEqual(
      { ok: true },
    );
    const enabled = listFacePluginInventory(runtime).find(
      (e) => e.entryId === "git-worktrees",
    );
    expect(enabled).toMatchObject({
      managed: false,
      enabled: true,
    });
    // Host-gated optional: enable without a live process half must not sticky-flag.
    expect(enabled?.needsRestart).toBeUndefined();
  });

  it("does not mark needsRestart for desired MCP rows that are not live yet", () => {
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-mcp-nr-"));
    temps.push(productDir);
    const plugins = path.join(productDir, "plugins");
    mkdirSync(plugins, { recursive: true });
    const namespaces = {
      ensure: (_ns: string) => ({
        base: { servers: [], allowConnect: true },
        user: {
          allowConnect: true,
          servers: [
            { serverName: "everything", command: "npx" },
            { serverName: "memory", command: "npx", enabled: false },
          ],
        },
      }),
    };
    const listed = listFacePluginInventory({
      productDir,
      plugins: [],
      webPlugins: [],
      hostPublic: { pluginsDir: plugins },
      settingsNamespaces: namespaces,
    } as never);
    const everything = listed.find((e) => e.entryId === "mcp:everything");
    const memory = listed.find((e) => e.entryId === "mcp:memory");
    expect(everything).toMatchObject({
      kind: "mcp",
      managed: true,
      enabled: true,
      fiberPhase: "loading",
    });
    expect(everything?.needsRestart).toBeUndefined();
    expect(memory).toMatchObject({
      kind: "mcp",
      managed: true,
      enabled: false,
      fiberPhase: null,
    });
    expect(memory?.needsRestart).toBeUndefined();
  });

  it("does not mark needsRestart for desired MCP rows that are not live yet", () => {
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-mcp-nr-"));
    temps.push(productDir);
    const plugins = path.join(productDir, "plugins");
    mkdirSync(plugins, { recursive: true });
    const namespaces = {
      ensure: (_ns: string) => ({
        base: { servers: [], allowConnect: true },
        user: {
          allowConnect: true,
          servers: [
            { serverName: "everything", command: "npx" },
            { serverName: "memory", command: "npx", enabled: false },
          ],
        },
      }),
    };
    const listed = listFacePluginInventory({
      productDir,
      plugins: [],
      webPlugins: [],
      hostPublic: { pluginsDir: plugins },
      settingsNamespaces: namespaces,
    } as never);
    const everything = listed.find((e) => e.entryId === "mcp:everything");
    const memory = listed.find((e) => e.entryId === "mcp:memory");
    expect(everything).toMatchObject({
      kind: "mcp",
      managed: true,
      enabled: true,
      fiberPhase: "loading",
    });
    expect(everything?.needsRestart).toBeUndefined();
    expect(memory).toMatchObject({
      kind: "mcp",
      managed: true,
      enabled: false,
      fiberPhase: null,
    });
    expect(memory?.needsRestart).toBeUndefined();
  });

  it("does not mark needsRestart for desired MCP rows that are not live yet", () => {
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-mcp-nr-"));
    temps.push(productDir);
    const plugins = path.join(productDir, "plugins");
    mkdirSync(plugins, { recursive: true });
    const namespaces = {
      ensure: (_ns: string) => ({
        base: { servers: [], allowConnect: true },
        user: {
          allowConnect: true,
          servers: [
            { serverName: "everything", command: "npx" },
            { serverName: "memory", command: "npx", enabled: false },
          ],
        },
      }),
    };
    const listed = listFacePluginInventory({
      productDir,
      plugins: [],
      webPlugins: [],
      hostPublic: { pluginsDir: plugins },
      settingsNamespaces: namespaces,
    } as never);
    const everything = listed.find((e) => e.entryId === "mcp:everything");
    const memory = listed.find((e) => e.entryId === "mcp:memory");
    expect(everything).toMatchObject({
      kind: "mcp",
      managed: true,
      enabled: true,
      fiberPhase: "loading",
    });
    expect(everything?.needsRestart).toBeUndefined();
    expect(memory).toMatchObject({
      kind: "mcp",
      managed: true,
      enabled: false,
      fiberPhase: null,
    });
    expect(memory?.needsRestart).toBeUndefined();
  });

  it("marks needsRestart when soft-disabled optional is still live in Host", () => {
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-git-wt-live-"));
    temps.push(productDir);
    const plugins = path.join(productDir, "plugins");
    mkdirSync(plugins, { recursive: true });
    writeDisabledPluginIds(runtimeAt(productDir), new Set(["git-worktrees"]));
    const listed = listFacePluginInventory(
      runtimeAt(productDir, {
        plugins: [{ id: "git-worktrees", kind: "tools" }],
        webPlugins: [],
        hostPublic: { pluginsDir: plugins },
      }),
    );
    expect(listed.find((e) => e.entryId === "git-worktrees")).toMatchObject({
      enabled: false,
      needsRestart: true,
    });
  });

  it("marks phone-guest engine packages as non-managed", () => {
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-phone-guest-"));
    temps.push(productDir);
    const plugins = path.join(productDir, "plugins");
    mkdirSync(plugins, { recursive: true });
    writeFileSync(
      path.join(plugins, ".xrk-plugins.json"),
      JSON.stringify({
        rev: 1,
        packages: {
          "xrk-mobile": {
            name: "xrk-mobile",
            version: "1",
            kind: "tools",
            source: "phone-guest",
            installedAt: new Date().toISOString(),
          },
          "xrk-mobile-prompt": {
            name: "xrk-mobile-prompt",
            version: "1",
            kind: "prompt",
            source: "phone-guest",
            installedAt: new Date().toISOString(),
          },
          "xrkh-better-sidebar": {
            name: "xrkh-better-sidebar",
            version: "0.18.2",
            kind: "client",
            source: "xrkh-better-sidebar@0.18.2",
            installedAt: new Date().toISOString(),
            clientInject: [],
          },
        },
      }),
    );
    const listed = listFacePluginInventory(
      runtimeAt(productDir, {
        plugins: [
          { id: "xrk-mobile", kind: "tools" },
          { id: "xrk-mobile-prompt", kind: "prompt" },
        ],
        webPlugins: [{ id: "xrkh-better-sidebar" }],
        hostPublic: { pluginsDir: plugins },
      }),
    );
    expect(listed.find((e) => e.entryId === "xrk-mobile")).toMatchObject({
      managed: false,
      source: "phone-guest",
      kind: "tools",
    });
    expect(listed.find((e) => e.entryId === "xrk-mobile-prompt")).toMatchObject({
      managed: false,
      source: "phone-guest",
    });
    expect(listed.find((e) => e.entryId === "xrkh-better-sidebar")).toMatchObject({
      managed: true,
      source: "xrkh-better-sidebar@0.18.2",
    });
  });
});
