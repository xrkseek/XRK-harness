import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CHANNEL_SEED_SPECS,
  IM_WORKSPACE_ID,
  buildDeployManifest,
  isBuiltInChannelId,
  isChannelWorkspaceId,
} from "../src/channel-workspace.js";
import { toolSurfaceProfile } from "../src/tool-surface-profile.js";
import { EXTERNAL_AGENT_SEAT_RESERVES } from "../src/external-agent-seat.js";
import { createHonestChannelBridgeMatrix } from "../src/channel-bridge-honesty.js";
import { bridgeLooksLive } from "../src/channel-adapter-port.js";
import {
  resolveChannelBridgeState,
  resetChannelAdapterPortForTests,
} from "../src/channel-workspace-view.js";
import { FaceWorkspaceRegistry } from "../src/workspace-registry.js";
import { isChannelWorkspace } from "../src/channel-predicates.js";
import {
  CHANNEL_HANG_DEFAULTS,
  ensureChannelSeeds,
  isProductVisibleChannelRow,
} from "../src/channel-workspace-ensure.js";

describe("channel sandbox seeds", () => {
  it("keeps protocol reserves in specs but they are not product fixtures", () => {
    expect(isBuiltInChannelId(IM_WORKSPACE_ID)).toBe(true);
    expect(CHANNEL_SEED_SPECS.some((s) => s.workspaceId === "ws_a2a")).toBe(true);
    expect(CHANNEL_SEED_SPECS.some((s) => s.workspaceId === "ws_acp")).toBe(true);
    expect(
      CHANNEL_SEED_SPECS.some((s) => s.workspaceId === "ws_opencode_compat"),
    ).toBe(true);
  });

  it("treats kind=channel as sandbox even without seed id", () => {
    expect(isChannelWorkspaceId("ws_custom", "channel")).toBe(true);
    expect(isChannelWorkspaceId("ws_code", "project")).toBe(false);
  });

  it("builds DeployManifest with thin inject by default for IM", () => {
    const seed = CHANNEL_SEED_SPECS.find((s) => s.workspaceId === IM_WORKSPACE_ID)!;
    const m = buildDeployManifest(seed);
    expect(m.injectProfile).toBe("sandbox-thin");
    expect(m.toolSurface).toBe("im-channel");
    expect(m.bridges).toContain("im-gateway");
  });

  it("exposes OpenCode-like tool surface profile under 轻工具面 product title", () => {
    const p = toolSurfaceProfile("opencode-compat");
    expect(p.tools.bash).toBe(true);
    expect(p.preferPreset).toBe("frugal");
    const light = CHANNEL_SEED_SPECS.find(
      (s) => s.workspaceId === "ws_opencode_compat",
    )!;
    expect(light.title).toBe("轻工具面");
    expect(light.title).not.toBe("OpenCode");
  });

  it("keeps human titles for A2A / ACP protocol reserves", () => {
    expect(
      CHANNEL_SEED_SPECS.find((s) => s.workspaceId === "ws_a2a")!.title,
    ).toBe("A2A 互联");
    expect(
      CHANNEL_SEED_SPECS.find((s) => s.workspaceId === "ws_acp")!.title,
    ).toBe("ACP 协作");
  });

  it("reserves external seats as non-Working", () => {
    expect(EXTERNAL_AGENT_SEAT_RESERVES.every((r) => r.status === "reserved")).toBe(
      true,
    );
  });

  it("nine-lane matrix starts disconnected (no fake green)", () => {
    resetChannelAdapterPortForTests();
    const matrix = createHonestChannelBridgeMatrix();
    expect(matrix.vendors().every((v) => v.state === "disconnected")).toBe(true);
    expect(
      matrix.port.status().every(
        (s) => s.id === "none" || !bridgeLooksLive(s.state),
      ),
    ).toBe(true);
  });

  it("resolves none-only bridges as wired and a2a as disconnected until probed", () => {
    resetChannelAdapterPortForTests();
    expect(resolveChannelBridgeState(["none"])).toBe("wired");
    expect(resolveChannelBridgeState(["a2a"])).toBe("disconnected");
    expect(resolveChannelBridgeState(["acp"])).toBe("disconnected");
  });

  it("hang defaults expose IM+A2A on sunflower and ACP+OpenCode on coding", () => {
    expect(CHANNEL_HANG_DEFAULTS.sunflower).toContain(IM_WORKSPACE_ID);
    expect(CHANNEL_HANG_DEFAULTS.sunflower).toContain("ws_a2a");
    expect(CHANNEL_HANG_DEFAULTS.coding).toContain("ws_acp");
    expect(CHANNEL_HANG_DEFAULTS.coding).toContain("ws_opencode_compat");
  });

  it("never lists A2A/ACP/light as product desks; shows user desks + live IM", () => {
    expect(
      isProductVisibleChannelRow({
        workspaceId: "ws_a2a",
        sessionIds: ["s1"],
        gateway: "bridge",
      }),
    ).toBe(false);
    expect(
      isProductVisibleChannelRow({
        workspaceId: "ws_acp",
        sessionIds: ["s1"],
        gateway: "bridge",
      }),
    ).toBe(false);
    expect(
      isProductVisibleChannelRow({
        workspaceId: "ws_opencode_compat",
        sessionIds: [],
        gateway: "bridge",
      }),
    ).toBe(false);
    expect(
      isProductVisibleChannelRow({
        workspaceId: "ws_im",
        sessionIds: ["s1"],
        gateway: "bridge",
      }),
    ).toBe(true);
    expect(
      isProductVisibleChannelRow({
        workspaceId: "ws_user_desk",
        sessionIds: [],
        gateway: "bridge",
      }),
    ).toBe(true);
  });

  it("ensureChannelSeeds does not boot-mint A2A/ACP/light desks", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "xrk-ch-seed-"));
    try {
      const { createBareFaceRuntime } = await import("./helpers/bare-runtime.js");
      const runtime = createBareFaceRuntime({ productDir: root });
      await ensureChannelSeeds(runtime);
      expect(runtime.workspaces.get("ws_a2a")).toBeUndefined();
      expect(runtime.workspaces.get("ws_acp")).toBeUndefined();
      expect(runtime.workspaces.get("ws_opencode_compat")).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

});

describe("createChannel registry", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  it("mints kind=channel user sandbox (not agent-home)", () => {
    const root = mkdtempSync(path.join(tmpdir(), "xrk-ch-"));
    dirs.push(root);
    const sandbox = mkdtempSync(path.join(tmpdir(), "xrk-sb-"));
    dirs.push(sandbox);
    const reg = new FaceWorkspaceRegistry(root);
    const { workspace, created } = reg.createChannel({
      absPath: sandbox,
      title: "Custom outsource",
    });
    expect(created).toBe(true);
    expect(workspace.kind).toBe("channel");
    expect(workspace.boundMemberId).toBeUndefined();
    expect(isChannelWorkspaceId(workspace.workspaceId, workspace.kind)).toBe(
      true,
    );
    expect(
      isChannelWorkspace(
        { workspaces: reg } as never,
        workspace.workspaceId,
      ),
    ).toBe(true);
  });
});

describe("createChannel default desk (no path)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  it("omits path → mints under {XRK_HOME}/channel-sandboxes/", async () => {
    const { createBareFaceRuntime } = await import("./helpers/bare-runtime.js");
    const { workspaceCreateChannelFace } = await import("../src/workspace-face.js");
    const { channelSandboxesRoot } = await import("../src/channel-sandbox-home.js");
    const { resolveHarnessHome } = await import("../src/settings-document.js");

    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-ch-def-"));
    dirs.push(productDir);
    const runtime = createBareFaceRuntime({
      productDir,
      workspaceRoot: productDir,
      defaultAgentPreset: "harness",
    });
    const created = await workspaceCreateChannelFace(runtime, {
      title: "轻聊桌",
      toolSurface: "opencode-compat",
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const ws = (created.value as { workspace: { path: string; kind: string } })
      .workspace;
    expect(ws.kind).toBe("channel");
    const root = channelSandboxesRoot(resolveHarnessHome(runtime));
    expect(ws.path.startsWith(root)).toBe(true);
  });
});

describe("createChannel tools allowlist", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  it("persists tools policy on DeployManifest and trims at bind", async () => {
    const { createBareFaceRuntime } = await import("./helpers/bare-runtime.js");
    const { workspaceCreateChannelFace } = await import("../src/workspace-face.js");
    const { readChannelDeploy } = await import("../src/channel-deploy-store.js");
    const { resolveHarnessHome } = await import("../src/settings-document.js");
    const { createToolRegistry } = await import("@xrkseek/core-tools");
    const { applyRosterToolPolicy } = await import("../src/agent-roster-store.js");

    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-ch-tools-"));
    dirs.push(productDir);
    const runtime = createBareFaceRuntime({
      productDir,
      workspaceRoot: productDir,
      defaultAgentPreset: "harness",
    });
    const created = await workspaceCreateChannelFace(runtime, {
      title: "轻聊",
      toolSurface: "custom",
      tools: { mode: "allow", names: ["read_file", "web_search"] },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const wsId = (created.value as { workspace: { workspaceId: string } })
      .workspace.workspaceId;
    const deploy = readChannelDeploy(resolveHarnessHome(runtime), wsId);
    expect(deploy?.tools).toEqual({
      mode: "allow",
      names: ["read_file", "web_search"],
    });
    const tools = createToolRegistry();
    tools.register({
      name: "read_file",
      description: "r",
      parameters: { type: "object", properties: {} },
      execute: async () => ({ content: [] }),
    } as never);
    tools.register({
      name: "bash",
      description: "b",
      parameters: { type: "object", properties: {} },
      execute: async () => ({ content: [] }),
    } as never);
    tools.register({
      name: "web_search",
      description: "w",
      parameters: { type: "object", properties: {} },
      execute: async () => ({ content: [] }),
    } as never);
    applyRosterToolPolicy(tools, undefined, deploy!.tools);
    expect(tools.get("read_file")).toBeDefined();
    expect(tools.get("web_search")).toBeDefined();
    expect(tools.get("bash")).toBeUndefined();
  });
});

describe("workspace.patchChannel", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  it("revises title · hang · inject · tools on a custom desk", async () => {
    const { createBareFaceRuntime } = await import("./helpers/bare-runtime.js");
    const {
      workspaceCreateChannelFace,
      workspacePatchChannelFace,
    } = await import("../src/workspace-face.js");
    const { readChannelDeploy } = await import("../src/channel-deploy-store.js");
    const { resolveHarnessHome } = await import("../src/settings-document.js");

    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-ch-patch-"));
    dirs.push(productDir);
    const runtime = createBareFaceRuntime({
      productDir,
      workspaceRoot: productDir,
      defaultAgentPreset: "harness",
    });
    const created = await workspaceCreateChannelFace(runtime, {
      title: "草稿",
      toolSurface: "custom",
      tools: { mode: "allow", names: ["read_file"] },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const wsId = (created.value as { workspace: { workspaceId: string } })
      .workspace.workspaceId;
    const patched = await workspacePatchChannelFace(runtime, {
      workspaceId: wsId,
      title: "外包修订",
      hang: "sunflower",
      injectProfile: "sandbox-zero",
      tools: { mode: "allow", names: ["read_file", "bash"] },
    });
    expect(patched.ok).toBe(true);
    if (!patched.ok) return;
    const deploy = readChannelDeploy(resolveHarnessHome(runtime), wsId);
    expect(deploy?.title).toBe("外包修订");
    expect(deploy?.hang).toBe("sunflower");
    expect(deploy?.injectProfile).toBe("sandbox-zero");
    expect(deploy?.tools).toEqual({
      mode: "allow",
      names: ["read_file", "bash"],
    });
    const row = runtime.workspaces.get(wsId);
    expect(row?.title).toBe("外包修订");
  });
});


describe("channel inject profile narrowing", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  it("rejects company/seat inject profiles on create and patch", async () => {
    const { createBareFaceRuntime } = await import("./helpers/bare-runtime.js");
    const {
      workspaceCreateChannelFace,
      workspacePatchChannelFace,
    } = await import("../src/workspace-face.js");
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-ch-inject-"));
    dirs.push(productDir);
    const runtime = createBareFaceRuntime({
      productDir,
      workspaceRoot: productDir,
      defaultAgentPreset: "harness",
    });
    for (const seed of ["company", "seat"]) {
      const rejected = await workspaceCreateChannelFace(runtime, {
        title: "串味",
        toolSurface: "custom",
        injectProfile: seed,
      });
      expect(rejected.ok).toBe(false);
      if (rejected.ok) continue;
      expect(rejected.error.code).toBe("invalid-payload");
    }
    const created = await workspaceCreateChannelFace(runtime, {
      title: "正牌沙盒",
      toolSurface: "custom",
      injectProfile: "sandbox-zero",
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const wsId = (created.value as { workspace: { workspaceId: string } })
      .workspace.workspaceId;
    for (const seed of ["company", "seat"]) {
      const rejected = await workspacePatchChannelFace(runtime, {
        workspaceId: wsId,
        injectProfile: seed,
      });
      expect(rejected.ok).toBe(false);
      if (rejected.ok) continue;
      expect(rejected.error.code).toBe("invalid-payload");
    }
  }, 30000);
});

describe("createChannel desk-dir guard", () => {
  it("rejects a caller-picked path — desk dir is minted under channel-sandboxes", async () => {
    const { createBareFaceRuntime } = await import("./helpers/bare-runtime.js");
    const { workspaceCreateChannelFace } = await import("../src/workspace-face.js");
    const productDir = mkdtempSync(path.join(tmpdir(), "xrk-ch-path-"));
    const runtime = createBareFaceRuntime({
      productDir,
      workspaceRoot: productDir,
      defaultAgentPreset: "harness",
    });
    try {
      const res = await workspaceCreateChannelFace(runtime, {
        path: path.join(productDir, "somewhere"),
        title: "偷跑",
      });
      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.error.code).toBe("invalid-payload");
    } finally {
      rmSync(productDir, { recursive: true, force: true });
    }
  });

  it("refuses to re-kindle an existing non-channel workspace at the same path", () => {
    const reg = new FaceWorkspaceRegistry(
      mkdtempSync(path.join(tmpdir(), "xrk-ch-reg-")),
    );
    const proj = reg.create(path.join(tmpdir(), "xrk-ch-reg-proj"));
    expect(proj.created).toBe(true);
    expect(() =>
      reg.createChannel({ absPath: proj.workspace.path, title: "t" }),
    ).toThrow(/already belongs to a project workspace/);
    expect(reg.get(proj.workspace.workspaceId)?.kind).toBe("project");
  });
});
