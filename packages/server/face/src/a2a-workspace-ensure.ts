/**
 * Ensure reserved `ws_a2a` exists before A2A Face admit attaches a session.
 * Not a product sidebar fixture — only materializes on admit (like IM).
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { FaceRuntime } from "./context.js";
import {
  A2A_WORKSPACE_ID,
  A2A_WORKSPACE_TITLE,
  channelSeedSpec,
} from "./channel-workspace.js";
import { ensureSeedDeploys } from "./channel-deploy-store.js";
import { persistWorkspaceDoc } from "./workspace-store.js";
import { resolveHarnessHome } from "./settings-document.js";

/** Ensure `ws_a2a` exists under product home; persist when newly created. */
export async function ensureA2aWorkspace(
  runtime: FaceRuntime,
): Promise<void> {
  const productHome = resolveHarnessHome(runtime);
  ensureSeedDeploys(productHome);
  const seed = channelSeedSpec(A2A_WORKSPACE_ID);
  const deskPath = path.join(
    productHome,
    seed?.dirName ?? "a2a-workspace",
  );
  mkdirSync(deskPath, { recursive: true });
  if (runtime.workspaces.get(A2A_WORKSPACE_ID)) {
    runtime.workspaces.ensureReserved(
      A2A_WORKSPACE_ID,
      deskPath,
      seed?.title ?? A2A_WORKSPACE_TITLE,
      { kind: "channel" },
    );
    return;
  }
  const ensured = runtime.workspaces.ensureReserved(
    A2A_WORKSPACE_ID,
    deskPath,
    seed?.title ?? A2A_WORKSPACE_TITLE,
    { kind: "channel" },
  );
  if (ensured.created) {
    await persistWorkspaceDoc(runtime, runtime.workspaces).catch(() => {
      // Fail closed: in-memory ws_a2a still usable without durable write.
    });
  }
}
