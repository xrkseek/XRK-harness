import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { XIANGYANG_WORKSPACE_ID } from "../src/xiangyang-workspace.js";
import {
  DEFAULT_AGENT_HOME_MEMBER_ID,
  DEFAULT_CODING_WORKSPACE_ID,
  DEFAULT_CODING_WORKSPACE_TITLE,
  PRODUCT_OUTSOURCE_SEEDS,
  ensureProductWorkspaceSeeds,
} from "../src/product-workspace-seeds.js";
import { ensureChannelSeeds } from "../src/channel-workspace-ensure.js";
import { readChannelDeploy } from "../src/channel-deploy-store.js";
import { createBareFaceRuntime } from "./helpers/bare-runtime.js";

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

describe("product workspace seeds", () => {
  it("mints coding default + 施工员家 + three outsource desks", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "xrk-product-seeds-"));
    dirs.push(root);
    const runtime = createBareFaceRuntime({
      productDir: root,
      workspaceRoot: root,
    });
    // Face boot already fire-and-forgets the same ensure — await settles the race.
    await ensureProductWorkspaceSeeds(runtime);

    expect(runtime.workspaces.get(XIANGYANG_WORKSPACE_ID)).toBeDefined();
    const coding = runtime.workspaces.get(DEFAULT_CODING_WORKSPACE_ID);
    expect(coding?.kind ?? "project").toBe("project");
    expect(coding?.title).toBe(DEFAULT_CODING_WORKSPACE_TITLE);

    const workerHome = runtime.workspaces.findAgentHomeByMember(
      DEFAULT_AGENT_HOME_MEMBER_ID,
    );
    expect(workerHome?.kind).toBe("agent-home");
    expect(workerHome?.title).toBe("施工员");

    for (const seed of PRODUCT_OUTSOURCE_SEEDS) {
      const row = runtime.workspaces.get(seed.workspaceId);
      expect(row?.kind).toBe("channel");
      expect(row?.title).toBe(seed.title);
      const deploy = readChannelDeploy(root, seed.workspaceId);
      expect(deploy?.template).toBe(seed.template);
      expect(deploy?.seed).toBe(true);
      expect(deploy?.toolSurface).toBe("opencode-compat");
    }

    // Idempotent — second pass creates nothing.
    const second = await ensureProductWorkspaceSeeds(runtime);
    expect(second.created).toBe(false);
  });

  it("ensureChannelSeeds still skips protocol reserves but mints product desks", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "xrk-ch-product-"));
    dirs.push(root);
    const runtime = createBareFaceRuntime({
      productDir: root,
      workspaceRoot: root,
    });
    await ensureChannelSeeds(runtime);
    expect(runtime.workspaces.get("ws_a2a")).toBeUndefined();
    expect(runtime.workspaces.get("ws_acp")).toBeUndefined();
    expect(runtime.workspaces.get("ws_opencode_compat")).toBeUndefined();
    expect(runtime.workspaces.get("ws_outsource_chat")).toBeDefined();
    expect(runtime.workspaces.get(DEFAULT_CODING_WORKSPACE_ID)).toBeDefined();
  });

  it("recreates product desks after delete", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "xrk-product-reseed-"));
    dirs.push(root);
    const runtime = createBareFaceRuntime({
      productDir: root,
      workspaceRoot: root,
    });
    await ensureProductWorkspaceSeeds(runtime);
    runtime.workspaces.delete(PRODUCT_OUTSOURCE_SEEDS[0]!.workspaceId);
    runtime.workspaces.delete(DEFAULT_CODING_WORKSPACE_ID);
    const again = await ensureProductWorkspaceSeeds(runtime);
    expect(again.created).toBe(true);
    expect(
      runtime.workspaces.get(PRODUCT_OUTSOURCE_SEEDS[0]!.workspaceId),
    ).toBeDefined();
    expect(runtime.workspaces.get(DEFAULT_CODING_WORKSPACE_ID)).toBeDefined();
  });
});
