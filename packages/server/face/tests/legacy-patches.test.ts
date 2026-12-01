import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createPersistentSessionStore,
  newSession,
} from "@xrkseek/core-session";
import {
  createBareFaceRuntime,
  unusedAgentResolve,
} from "./helpers/bare-runtime.js";
import { patchTitleBackfillHot } from "../src/legacy-patches/title-backfill-hot.js";

describe("legacy-patches", () => {
  it("title backfill repairs hot residents and skips offloaded archive rows", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "xrk-face-legacy-title-"));
    try {
      const store = createPersistentSessionStore(dir, {
        maxResidentSessions: 4,
      });
      const runtime = createBareFaceRuntime({
        store,
        resolveAgent: unusedAgentResolve(),
      });

      const hot = newSession(store);
      store.append(hot.id, {
        type: "turn/start",
        ts: 1,
        turnId: "t-hot",
      });
      store.append(hot.id, {
        type: "user/message",
        ts: 2,
        turnId: "t-hot",
        content: "hot prose for title",
        source: { kind: "user" },
      });
      store.get(hot.id);

      const archived = newSession(store);
      store.append(archived.id, {
        type: "turn/start",
        ts: 3,
        turnId: "t-arch",
      });
      store.append(archived.id, {
        type: "user/message",
        ts: 4,
        turnId: "t-arch",
        content: "archived prose",
        source: { kind: "user" },
      });
      store.offloadToArchive?.(archived.id);
      store.get(archived.id);

      const archivedTitlesBefore = store
        .get(archived.id)
        .events.filter((e) => e.type === "session/title").length;

      patchTitleBackfillHot(runtime);

      expect(
        store.get(hot.id).events.some((e) => e.type === "session/title"),
      ).toBe(true);
      // Offloaded row must not gain another title append from the patch.
      expect(
        store
          .get(archived.id)
          .events.filter((e) => e.type === "session/title").length,
      ).toBe(archivedTitlesBefore);
      store.close();
    } finally {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* Windows WAL */
      }
    }
  });
});
