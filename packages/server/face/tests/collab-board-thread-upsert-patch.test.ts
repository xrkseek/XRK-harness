import { describe, expect, it } from "vitest";
import { createMemorySessionStore, newSession } from "@xrkseek/core-session";
import { createFaceRuntime } from "../src/runtime.js";
import { patchStaleCollabBoardThreadUpsert } from "../src/legacy-patches/collab-board-thread-upsert.js";
import { readSessionEvents } from "@xrkseek/core-session";

describe("patchStaleCollabBoardThreadUpsert", () => {
  it("appends a todo_write collab_board when the latest fragment still teaches thread_upsert", () => {
    const store = createMemorySessionStore();
    const parent = newSession(store);
    const child = newSession(store);
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
      version: "test",
      drain: {
        wake() {},
        async cancel() {},
        isActive() {
          return false;
        },
      },
      resolveAgent: async () => {
        throw new Error("unused");
      },
    });
    runtime.subagents.attach({
      parentSessionId: parent.id,
      childSessionId: child.id,
      mode: "continuable",
      label: "状态机底层漏洞审计",
    });

    store.append(child.id, {
      type: "user/message",
      ts: 1,
      turnId: "t0",
      content:
        "<external_collab_board>squad · parent=" +
        parent.id +
        " · *=you · siblings→thread_message · mint own 主线 (thread_upsert) · " +
        "parent↔you=send_message/followup_task · FINAL→parent\nTeammates: none</external_collab_board>",
      source: {
        kind: "context-fragment",
        form: "fragment",
        fragmentId: "additional_context.collab_board",
        fragmentKind: "additional_context",
        digest: "stalelegacy0001",
      },
    });

    const touched = patchStaleCollabBoardThreadUpsert(runtime);
    expect(touched).toBeGreaterThanOrEqual(1);

    const events = readSessionEvents(store, child.id);
    const boards = events.filter(
      (e) =>
        e.type === "user/message" &&
        e.source?.kind === "context-fragment" &&
        e.source.fragmentId === "additional_context.collab_board",
    );
    expect(boards.length).toBeGreaterThanOrEqual(2);
    const latest = boards[boards.length - 1]!;
    const text =
      typeof latest.content === "string"
        ? latest.content
        : JSON.stringify(latest.content);
    expect(text).toContain("todo_write title");
    expect(text).not.toContain("thread_upsert");
  });
});
