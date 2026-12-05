import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FaceWorkspaceRegistry } from "../src/workspace-registry.js";
import { XIANGYANG_WORKSPACE_ID } from "../src/xiangyang-workspace.js";

describe("FaceWorkspaceRegistry pin append order", () => {
  it("appends session pins below earlier pins instead of leaping to slot 0", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-ws-pin-sess-"));
    const reg = new FaceWorkspaceRegistry(root);
    const { workspace } = reg.create(path.join(root, "proj"));
    reg.attachSession("sess_a", workspace.workspaceId);
    reg.attachSession("sess_b", workspace.workspaceId);

    expect(reg.pinSession("sess_a").pinnedSessionIds).toEqual(["sess_a"]);
    expect(reg.pinSession("sess_b").pinnedSessionIds).toEqual(["sess_a", "sess_b"]);
    // Re-pin moves to the end (still append), does not invent a new lead.
    expect(reg.pinSession("sess_a").pinnedSessionIds).toEqual(["sess_b", "sess_a"]);
  });

  it("appends workspace pins so an earlier pin (向阳) keeps first", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-ws-pin-ws-"));
    const reg = new FaceWorkspaceRegistry(root);
    const { workspace } = reg.create(path.join(root, "proj"));

    expect(reg.pinWorkspace(XIANGYANG_WORKSPACE_ID)).toEqual([XIANGYANG_WORKSPACE_ID]);
    expect(reg.pinWorkspace(workspace.workspaceId)).toEqual([
      XIANGYANG_WORKSPACE_ID,
      workspace.workspaceId,
    ]);
    expect(reg.displayOrder()[0]).toBe(XIANGYANG_WORKSPACE_ID);
  });
});

describe("FaceWorkspaceRegistry forgetAbsent", () => {
  it("scrubs sessionOrder ghosts even when membership is already gone", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-ws-forget-"));
    const reg = new FaceWorkspaceRegistry(root);
    const { workspace } = reg.create(path.join(root, "proj"));
    const wsId = workspace.workspaceId;

    reg.attachSession("sess_live", wsId);
    reg.attachSession("sess_ghost", wsId);
    // Half-finished delete: membership cleared, order slot left behind.
    const doc = reg.exportState();
    const membership = { ...doc.membership };
    delete membership.sess_ghost;
    reg.importState(
      {
        ...doc,
        membership,
        sessionOrder: { ...doc.sessionOrder, [wsId]: ["sess_live", "sess_ghost"] },
      },
      root,
    );

    expect(reg.exportState().sessionOrder[wsId]).toContain("sess_ghost");

    const n = reg.forgetAbsent(new Set(["sess_live"]));
    expect(n).toBeGreaterThanOrEqual(1);
    expect(reg.exportState().sessionOrder[wsId]).toEqual(["sess_live"]);
    expect(reg.isArchived("sess_ghost")).toBe(false);
  });

  it("importState keeps membership+order for archived ids (unarchive slot)", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-ws-archive-hydrate-"));
    const reg = new FaceWorkspaceRegistry(root);
    const { workspace } = reg.create(path.join(root, "proj"));
    const wsId = workspace.workspaceId;
    reg.attachSession("sess_parked", wsId);
    reg.archiveSession("sess_parked");

    const doc = reg.exportState();
    expect(doc.membership.sess_parked).toBe(wsId);
    expect(doc.archivedSessionIds).toContain("sess_parked");

    const next = new FaceWorkspaceRegistry(root);
    next.importState(doc, root);
    expect(next.isArchived("sess_parked")).toBe(true);
    expect(next.workspaceIdOf("sess_parked")).toBe(wsId);
    expect(next.exportState().sessionOrder[wsId]).toContain("sess_parked");

    next.unarchiveSession("sess_parked");
    expect(next.isArchived("sess_parked")).toBe(false);
    expect(next.workspaceIdOf("sess_parked")).toBe(wsId);
  });
});
