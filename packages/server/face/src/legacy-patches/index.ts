/**
 * Boot-time compatibility patches for older on-disk homes.
 *
 * Keep the Face hot path (list / history / prompt) on the clean contract;
 * one-shot repairs for legacy data live only under this folder. New installs
 * still run the functions — each patch no-ops when there is nothing to fix.
 */

import type { FaceRuntime } from "../context.js";
import { runXiangyangCodingSessionMigrate } from "../xiangyang-session-migrate.js";
import { patchStaleCollabBoardThreadUpsert } from "./collab-board-thread-upsert.js";
import { patchTitleBackfillHot } from "./title-backfill-hot.js";

export { patchTitleBackfillHot } from "./title-backfill-hot.js";
export { patchStaleCollabBoardThreadUpsert } from "./collab-board-thread-upsert.js";

export type LegacyBootPatchOptions = {
  readonly launchRoot: string;
};

/**
 * Ordered legacy repairs after workspace hydrate (and after store offload
 * repair when Host enables `bootStoreRepair`).
 */
export async function runLegacyPatchesOnBoot(
  runtime: FaceRuntime,
  options: LegacyBootPatchOptions,
): Promise<{
  xiangyangMoved: number;
  titlesTouched: number;
  collabBoardsTouched: number;
}> {
  const xiangyangMoved = await runXiangyangCodingSessionMigrate(
    runtime,
    options.launchRoot,
  );
  const titlesTouched = patchTitleBackfillHot(runtime);
  const collabBoardsTouched = patchStaleCollabBoardThreadUpsert(runtime);
  return { xiangyangMoved, titlesTouched, collabBoardsTouched };
}
