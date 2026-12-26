import { describe, expect, it } from "vitest";
import {
  createMemorySessionStore,
  deriveMessages,
  ensureDurableImageOffloads,
  foldImageOffloadMarks,
  forkSession,
  planImageOffloadTargets,
  projectOffloadedImages,
} from "../src/index.js";

const big = {
  attachmentId: "big",
  mediaType: "image/png" as const,
  bytes: 16 * 1024 * 1024,
  width: 100,
  height: 100,
};

describe("image/offload", () => {
  it("projects marks onto derived messages without rewriting source events", () => {
    const store = createMemorySessionStore();
    const s = store.create("src");
    store.append(s.id, {
      type: "user/message",
      ts: 1,
      turnId: "t1",
      content: [
        { type: "image", attachment: big },
        { type: "text", text: "caption" },
      ],
    });
    store.append(s.id, {
      type: "image/offload",
      ts: 2,
      targets: [{ seq: 0, imageIndexes: [0] }],
    });

    const raw = store.get(s.id).events[0]!;
    expect(raw.type).toBe("user/message");
    if (raw.type === "user/message" && typeof raw.content !== "string") {
      expect(raw.content[0]).toEqual({ type: "image", attachment: big });
    }

    const derived = deriveMessages(store.get(s.id).events);
    expect(derived).toHaveLength(1);
    const content = derived[0]!.content;
    expect(typeof content).not.toBe("string");
    if (typeof content === "string") throw new Error("expected blocks");
    expect(content[0]).toEqual({
      type: "image",
      attachment: big,
      offloaded: true,
    });
    expect(content[1]).toEqual({ type: "text", text: "caption" });
  });

  it("keeps offload marks across fork of the seed prefix", () => {
    const store = createMemorySessionStore();
    const s = store.create("parent");
    store.append(s.id, {
      type: "user/message",
      ts: 1,
      turnId: "t1",
      content: [{ type: "image", attachment: big }],
    });
    store.append(s.id, {
      type: "image/offload",
      ts: 2,
      targets: [{ seq: 0, imageIndexes: [0] }],
    });
    store.append(s.id, {
      type: "user/message",
      ts: 3,
      turnId: "t2",
      content: "later",
    });

    const child = forkSession(store, s.id, 2, "child");
    expect(store.get(child.id).events.map((e) => e.type)).toEqual([
      "user/message",
      "image/offload",
      "session/end-seed",
    ]);
    const derived = deriveMessages(store.get(child.id).events);
    const content = derived[0]!.content;
    if (typeof content === "string") throw new Error("expected blocks");
    expect(content[0]).toMatchObject({ type: "image", offloaded: true });
  });

  it("plans oldest retained occurrences under a byte budget (DSH / model-visible newest)", () => {
    const store = createMemorySessionStore();
    const s = store.create("budget");
    const mid = {
      attachmentId: "mid",
      mediaType: "image/png" as const,
      bytes: 12 * 1024 * 1024,
      width: 100,
      height: 100,
    };
    store.append(s.id, {
      type: "user/message",
      ts: 1,
      turnId: "t1",
      content: [
        { type: "image", attachment: mid },
        { type: "image", attachment: { ...mid, attachmentId: "mid2" } },
      ],
    });
    // Two ~16MiB base64 payloads exceed 20MiB; offload the oldest so the
    // newest image (just attached / read) stays on the wire for the model.
    const targets = planImageOffloadTargets(store.get(s.id).events, 20 * 1024 * 1024);
    expect(targets).toEqual([{ seq: 0, imageIndexes: [0] }]);

    expect(
      ensureDurableImageOffloads(store, s.id, 20 * 1024 * 1024, () => 99),
    ).toBe(true);
    expect(foldImageOffloadMarks(store.get(s.id).events).get(0)).toEqual(
      new Set([0]),
    );
    // Second pass is a no-op once under budget.
    expect(ensureDurableImageOffloads(store, s.id, 20 * 1024 * 1024)).toBe(
      false,
    );
  });

  it("plans oldest-first when over the soft image count cap", () => {
    const store = createMemorySessionStore();
    const s = store.create("count-cap");
    const tiny = {
      attachmentId: "t0",
      mediaType: "image/png" as const,
      bytes: 64,
      width: 2,
      height: 2,
    };
    for (let i = 0; i < 4; i++) {
      store.append(s.id, {
        type: "user/message",
        ts: i + 1,
        turnId: `t${i}`,
        content: [
          {
            type: "image",
            attachment: { ...tiny, attachmentId: `t${i}` },
          },
        ],
      });
    }
    // Far under byte budget; cap 2 ≤ LOW_WATER → floor clamps to 2
    // (same barely-under stop as pre-hysteresis for small caps).
    const targets = planImageOffloadTargets(
      store.get(s.id).events,
      20 * 1024 * 1024,
      2,
    );
    expect(targets).toEqual([
      { seq: 0, imageIndexes: [0] },
      { seq: 1, imageIndexes: [0] },
    ]);
  });

  it("drains default-sized count trips to low-water 15", () => {
    const store = createMemorySessionStore();
    const s = store.create("count-low-water");
    const tiny = {
      attachmentId: "t0",
      mediaType: "image/png" as const,
      bytes: 64,
      width: 2,
      height: 2,
    };
    for (let i = 0; i < 20; i++) {
      store.append(s.id, {
        type: "user/message",
        ts: i + 1,
        turnId: `t${i}`,
        content: [
          {
            type: "image",
            attachment: { ...tiny, attachmentId: `t${i}` },
          },
        ],
      });
    }
    // Cap 18 → floor min(15,18)=15; twenty live → offload five oldest.
    const targets = planImageOffloadTargets(
      store.get(s.id).events,
      20 * 1024 * 1024,
      18,
    );
    expect(targets).toEqual(
      [0, 1, 2, 3, 4].map((seq) => ({ seq, imageIndexes: [0] })),
    );
    for (const t of targets) {
      store.append(s.id, {
        type: "image/offload",
        ts: 100 + t.seq,
        targets: [t],
      });
    }
    expect(
      planImageOffloadTargets(store.get(s.id).events, 20 * 1024 * 1024, 18),
    ).toEqual([]);
  });

  it("prefers offloading an earlier message over dropping a later one", () => {
    const store = createMemorySessionStore();
    const s = store.create("oldest-first");
    const mid = {
      attachmentId: "a",
      mediaType: "image/png" as const,
      bytes: 12 * 1024 * 1024,
      width: 100,
      height: 100,
    };
    store.append(s.id, {
      type: "user/message",
      ts: 1,
      turnId: "t1",
      content: [{ type: "image", attachment: mid }],
    });
    store.append(s.id, {
      type: "user/message",
      ts: 2,
      turnId: "t2",
      content: [
        {
          type: "image",
          attachment: { ...mid, attachmentId: "b" },
        },
      ],
    });
    const targets = planImageOffloadTargets(
      store.get(s.id).events,
      20 * 1024 * 1024,
    );
    expect(targets).toEqual([{ seq: 0, imageIndexes: [0] }]);
  });

  it("describes shadowed tool/result images and dedupes attachment ids", () => {
    const store = createMemorySessionStore();
    const s = store.create("shadow-tool");
    const shot = {
      attachmentId: "sha256:shot",
      mediaType: "image/png" as const,
      bytes: 8,
      width: 2,
      height: 2,
    };
    store.append(s.id, {
      type: "assistant/message",
      ts: 1,
      turnId: "t0",
      stepId: "s0",
      content: "",
      toolCalls: [{ id: "c1", name: "read_image", arguments: {} }],
    });
    store.append(s.id, {
      type: "tool/result",
      ts: 2,
      turnId: "t0",
      stepId: "s0",
      result: {
        toolCallId: "c1",
        name: "read_image",
        content: [
          { type: "text", text: "ok" },
          { type: "image", attachment: shot },
        ],
      },
    });
    store.append(s.id, {
      type: "user/message",
      ts: 3,
      turnId: "t0b",
      content: [
        { type: "image", attachment: shot },
        { type: "text", text: "same id again" },
      ],
    });
    store.append(s.id, {
      type: "context/compaction",
      ts: 4,
      reason: "auto",
      summary: "## Objective\n- prior",
      recent: "",
    });
    store.append(s.id, {
      type: "user/message",
      ts: 5,
      turnId: "t1",
      content: "recall",
    });
    const derived = deriveMessages(store.get(s.id).events);
    const pointer = derived.find(
      (m) =>
        typeof m.content === "string" && m.content.includes("sha256:shot"),
    );
    expect(pointer?.content).toContain("Prior images");
    expect(pointer?.content).toContain("read_image");
    // One line for the shared id (tool + user paste), not two.
    expect(String(pointer?.content).match(/sha256:shot/g)?.length).toBe(1);
  });

  it("plans only the post-compaction surface (ignores shadowed bytes)", () => {
    const store = createMemorySessionStore();
    const s = store.create("surface-scope");
    const heavy = {
      attachmentId: "shadowed",
      mediaType: "image/png" as const,
      bytes: 18 * 1024 * 1024,
      width: 100,
      height: 100,
    };
    const light = {
      attachmentId: "live",
      mediaType: "image/png" as const,
      bytes: 4 * 1024 * 1024,
      width: 80,
      height: 80,
    };
    store.append(s.id, {
      type: "user/message",
      ts: 1,
      turnId: "t0",
      content: [{ type: "image", attachment: heavy }],
    });
    store.append(s.id, {
      type: "context/compaction",
      ts: 2,
      reason: "auto",
      summary: "## Objective\n- prior",
      recent: "[User]: old",
    });
    store.append(s.id, {
      type: "user/message",
      ts: 3,
      turnId: "t1",
      content: [{ type: "image", attachment: light }],
    });
    // Shadowed ~24MiB base64 alone would force an offload if counted; the
    // live window image (~5.3MiB) fits under 20MiB and must stay.
    expect(
      planImageOffloadTargets(store.get(s.id).events, 20 * 1024 * 1024),
    ).toEqual([]);
  });

  it("projectOffloadedImages is idempotent on already marked blocks", () => {
    const content = [
      { type: "image" as const, attachment: big, offloaded: true as const },
    ];
    expect(projectOffloadedImages(content, [0])).toBe(content);
  });

  it("projects tool/result images via deriveMessages", () => {
    const store = createMemorySessionStore();
    const s = store.create("tool-img");
    store.append(s.id, {
      type: "assistant/message",
      ts: 1,
      turnId: "t1",
      stepId: "s1",
      content: "",
      toolCalls: [{ id: "c1", name: "read_image", arguments: {} }],
    });
    store.append(s.id, {
      type: "tool/result",
      ts: 2,
      turnId: "t1",
      stepId: "s1",
      result: {
        toolCallId: "c1",
        name: "read_image",
        content: [
          { type: "text", text: "shot" },
          { type: "image", attachment: big },
        ],
      },
    });
    store.append(s.id, {
      type: "image/offload",
      ts: 3,
      targets: [{ seq: 1, imageIndexes: [0] }],
    });
    const derived = deriveMessages(store.get(s.id).events);
    const tool = derived.find((m) => m.role === "tool");
    expect(tool).toBeDefined();
    if (!tool || typeof tool.content === "string") {
      throw new Error("expected tool blocks");
    }
    expect(tool.content[1]).toMatchObject({
      type: "image",
      offloaded: true,
    });
  });

  it("keeps absolute offload seq across compaction window", () => {
    const store = createMemorySessionStore();
    const s = store.create("compact-offload");
    store.append(s.id, {
      type: "user/message",
      ts: 1,
      turnId: "t0",
      content: "old",
    });
    store.append(s.id, {
      type: "context/compaction",
      ts: 2,
      reason: "auto",
      summary: "## Objective\n- prior",
      recent: "[User]: old",
    });
    // Absolute seq 2 after compact event at index 1.
    store.append(s.id, {
      type: "user/message",
      ts: 3,
      turnId: "t1",
      content: [
        { type: "image", attachment: big },
        { type: "text", text: "after-compact" },
      ],
    });
    store.append(s.id, {
      type: "image/offload",
      ts: 4,
      targets: [{ seq: 2, imageIndexes: [0] }],
    });

    const derived = deriveMessages(store.get(s.id).events);
    expect(derived[0]?.content).toContain("context compacted");
    const user = derived[1];
    expect(user?.role).toBe("user");
    if (!user || typeof user.content === "string") {
      throw new Error("expected image blocks after compact");
    }
    expect(user.content[0]).toMatchObject({
      type: "image",
      offloaded: true,
    });
    expect(user.content[1]).toEqual({
      type: "text",
      text: "after-compact",
    });
  });
});
