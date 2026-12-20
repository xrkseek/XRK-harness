import { describe, expect, it } from "vitest";
import type { SessionId } from "@xrkseek/xrk-api-remotes/client";
import {
  hasRunningDirectSubagent,
  indexSubagentDescendants,
  projectSubagentHeaderCounts,
  runningDirectSubagentCount,
} from "../src/client/sessions/subagent-lineage.ts";
import type { SessionListState, SessionSummary } from "../src/client/sessions/service.ts";

const sid = (n: string) => n as SessionId;

function summary(
  id: string,
  patch: Partial<SessionSummary> = {},
): SessionSummary {
  return {
    id: sid(id),
    displayTitle: id,
    running: false,
    blank: false,
    updatedAt: 0,
    ...patch,
  };
}

describe("runningDirectSubagentCount", () => {
  it("prefers catalog activity over list projection", () => {
    const list = {
      subagentsByParent: {
        [sid("parent")]: {
          state: "ready",
          entries: [
            { kind: "child", id: sid("c1"), activity: "running" },
            { kind: "child", id: sid("c2"), activity: "idle" },
          ],
        },
      },
      runningDirectSubagentCounts: { [sid("parent")]: 99 },
    } as Pick<SessionListState, "subagentsByParent" | "runningDirectSubagentCounts">;
    expect(runningDirectSubagentCount(list, sid("parent"))).toBe(1);
    expect(hasRunningDirectSubagent(list, sid("parent"))).toBe(true);
  });

  it("falls back to projected counts when catalog is absent", () => {
    const list = {
      subagentsByParent: {},
      runningDirectSubagentCounts: { [sid("parent")]: 2 },
    } as Pick<SessionListState, "subagentsByParent" | "runningDirectSubagentCounts">;
    expect(runningDirectSubagentCount(list, sid("parent"))).toBe(2);
    expect(runningDirectSubagentCount(list, sid("other"))).toBe(0);
    expect(hasRunningDirectSubagent(list, sid("other"))).toBe(false);
  });

  it("does not let an empty loading catalog zero out the projection", () => {
    const list = {
      subagentsByParent: {
        [sid("parent")]: {
          state: "loading",
          entries: [],
          parentAvailable: true,
          error: null,
        },
      },
      runningDirectSubagentCounts: { [sid("parent")]: 2 },
    } as Pick<SessionListState, "subagentsByParent" | "runningDirectSubagentCounts">;
    expect(runningDirectSubagentCount(list, sid("parent"))).toBe(2);
    expect(hasRunningDirectSubagent(list, sid("parent"))).toBe(true);
  });

  it("still trusts a loading catalog that retained child rows", () => {
    const list = {
      subagentsByParent: {
        [sid("parent")]: {
          state: "loading",
          entries: [
            { kind: "child", id: sid("c1"), activity: "running" },
            { kind: "child", id: sid("c2"), activity: "inactive" },
          ],
          parentAvailable: true,
          error: null,
        },
      },
      runningDirectSubagentCounts: { [sid("parent")]: 99 },
    } as Pick<SessionListState, "subagentsByParent" | "runningDirectSubagentCounts">;
    expect(runningDirectSubagentCount(list, sid("parent"))).toBe(1);
  });

  it("falls back to projection when ready catalog is empty (bootstrap race)", () => {
    const list = {
      subagentsByParent: {
        [sid("parent")]: {
          state: "ready",
          entries: [],
          parentAvailable: true,
          error: null,
        },
      },
      runningDirectSubagentCounts: { [sid("parent")]: 2 },
    } as Pick<SessionListState, "subagentsByParent" | "runningDirectSubagentCounts">;
    expect(runningDirectSubagentCount(list, sid("parent"))).toBe(2);
    expect(hasRunningDirectSubagent(list, sid("parent"))).toBe(true);
  });
});

describe("indexSubagentDescendants", () => {
  it("counts running through unbroken subagent chains", () => {
    const summaries: Record<SessionId, SessionSummary> = {
      [sid("root")]: summary("root"),
      [sid("a")]: summary("a", {
        origin: "subagent",
        parentId: sid("root"),
        running: true,
      }),
      [sid("b")]: summary("b", {
        origin: "subagent",
        parentId: sid("a"),
        running: false,
      }),
    };
    const indexed = indexSubagentDescendants(summaries);
    expect(indexed.get(sid("root"))).toEqual({ count: 2, runningCount: 1 });
    expect(indexed.get(sid("a"))).toEqual({ count: 1, runningCount: 0 });
  });

  it("stops at forks and fails soft on cycles", () => {
    const summaries: Record<SessionId, SessionSummary> = {
      [sid("root")]: summary("root"),
      [sid("child")]: summary("child", {
        origin: "subagent",
        parentId: sid("root"),
        running: true,
      }),
      [sid("fork")]: summary("fork", { parentId: sid("child") }),
      [sid("fork-child")]: summary("fork-child", {
        origin: "subagent",
        parentId: sid("fork"),
        running: true,
      }),
      [sid("cycle-a")]: summary("cycle-a", {
        origin: "subagent",
        parentId: sid("cycle-b"),
      }),
      [sid("cycle-b")]: summary("cycle-b", {
        origin: "subagent",
        parentId: sid("cycle-a"),
      }),
    };
    const indexed = indexSubagentDescendants(summaries);
    expect(indexed.get(sid("root"))).toEqual({ count: 1, runningCount: 1 });
    expect(indexed.get(sid("fork"))).toEqual({ count: 1, runningCount: 1 });
    expect(indexed.get(sid("cycle-a"))).toEqual({ count: 2, runningCount: 0 });
    expect(indexed.get(sid("cycle-b"))).toEqual({ count: 2, runningCount: 0 });
  });
});

describe("projectSubagentHeaderCounts", () => {
  it("strips purged direct shells from ready catalogs without undercounting bootstrap", () => {
    const parent = sid("parent");
    const child = sid("child");
    const ghost = sid("ghost");
    const summaries: Record<SessionId, SessionSummary> = {
      [parent]: summary("parent"),
      [child]: summary("child", {
        origin: "subagent",
        parentId: parent,
        running: true,
      }),
      [ghost]: summary("ghost", {
        origin: "subagent",
        parentId: parent,
        running: true,
      }),
    };
    const descendants = indexSubagentDescendants(summaries);
    expect(projectSubagentHeaderCounts(summaries, parent, {
      state: "ready",
      entries: [{
        kind: "child",
        id: child,
        mode: "continuable",
        activity: "running",
        hasChildren: false,
      }],
    }, descendants.get(parent))).toEqual({
      descendantCount: 1,
      runningDisplayCount: 1,
    });
    expect(projectSubagentHeaderCounts(summaries, parent, {
      state: "ready",
      entries: [],
    }, descendants.get(parent))).toEqual({
      descendantCount: 2,
      runningDisplayCount: 2,
    });
  });
});
