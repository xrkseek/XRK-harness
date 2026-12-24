import { describe, expect, it } from "vitest";
import {
  createMemorySessionStore,
  newSession,
} from "@xrkseek/core-session";
import {
  createFaceProjectionRegistry,
  createSessionListMetadataUnit,
  createTitleProjectionUnit,
  FaceTitleController,
  installDefaultFaceProjections,
  sessionHistoryTailProjectionKeys,
} from "../src/projections/index.js";
import { createFaceRuntime } from "../src/runtime.js";

describe("FaceProjectionRegistry", () => {
  it("drives units and notifies onChanged with higher-seq values", () => {
    const store = createMemorySessionStore();
    const session = newSession(store);
    const registry = createFaceProjectionRegistry({
      getEvents: (id) => store.get(id).events,
    });
    installDefaultFaceProjections(registry);

    const changes: { key: string; value: unknown; seq: number }[] = [];
    registry.onChanged((_id, key, value, seq) => {
      changes.push({ key, value, seq });
    });

    const e1 = store.append(session.id, {
      type: "user/message",
      ts: 10,
      turnId: "t1",
      content: "hello title world",
    });
    registry.drive(session.id, e1, 1);
    expect(
      changes.some((c) => c.key === "sessionListMetadata"),
    ).toBe(true);

    const e2 = store.append(session.id, {
      type: "session/title",
      ts: 11,
      title: "hello title",
      source: { kind: "fallback" },
      messageSeqs: [1],
    });
    registry.drive(session.id, e2, 2);
    expect(registry.snapshot(session.id).values.title).toBe("hello title");
    expect(registry.snapshot(session.id).asOfSeq).toBe(2);
  });

  it("title unit pins on user rename", () => {
    const store = createMemorySessionStore();
    const session = newSession(store);
    const registry = createFaceProjectionRegistry({
      getEvents: (id) => store.get(id).events,
    });
    registry.register(createTitleProjectionUnit());

    const user = store.append(session.id, {
      type: "session/title",
      ts: 1,
      title: "Pinned",
      source: { kind: "user" },
    });
    registry.drive(session.id, user, 1);

    const fallback = store.append(session.id, {
      type: "session/title",
      ts: 2,
      title: "Should not win",
      source: { kind: "fallback" },
    });
    registry.drive(session.id, fallback, 2);
    expect(registry.snapshot(session.id).values.title).toBe("Pinned");
    expect(registry.stateOf(session.id, "title")).toEqual({
      title: "Pinned",
      pinned: true,
    });
  });

  it("sessionListMetadata flips blank on turn/start", () => {
    const store = createMemorySessionStore();
    const session = newSession(store);
    const registry = createFaceProjectionRegistry({
      getEvents: (id) => store.get(id).events,
    });
    registry.register(createSessionListMetadataUnit());

    const start = store.append(session.id, {
      type: "turn/start",
      ts: 1,
      turnId: "t1",
    });
    registry.drive(session.id, start, 1);
    expect(registry.snapshot(session.id).values.sessionListMetadata).toEqual({
      blank: false,
      lastPromptAt: null,
    });
  });

  it("sessionListMetadata flips blank on command/run", () => {
    const store = createMemorySessionStore();
    const session = newSession(store);
    const registry = createFaceProjectionRegistry({
      getEvents: (id) => store.get(id).events,
    });
    registry.register(createSessionListMetadataUnit());

    const run = store.append(session.id, {
      type: "command/run",
      ts: 1,
      commandId: "c1",
      name: "mcp",
      source: { kind: "user" },
    });
    registry.drive(session.id, run, 1);
    expect(registry.snapshot(session.id).values.sessionListMetadata).toEqual({
      blank: false,
      lastPromptAt: null,
    });
  });
});

describe("FaceTitleController", () => {
  it("rename + fallback via append path", () => {
    const store = createMemorySessionStore();
    const session = newSession(store);
    const registry = createFaceProjectionRegistry({
      getEvents: (id) => store.get(id).events,
    });
    installDefaultFaceProjections(registry);

    const titles = new FaceTitleController({
      append: (id, ev) => {
        const frozen = store.append(id, ev);
        const seq = store.get(id).events.length;
        registry.drive(id, frozen, seq);
        return frozen;
      },
      getEvents: (id) => store.get(id).events,
      projections: registry,
    });

    store.append(session.id, {
      type: "user/message",
      ts: 1,
      turnId: "t",
      content: "alpha beta gamma delta",
    });
    registry.drive(session.id, store.get(session.id).events[0]!, 1);
    titles.maybeFallbackFromUserMessage(
      session.id,
      1,
      "alpha beta gamma delta",
    );
    expect(registry.snapshot(session.id).values.title).toMatch(/alpha/);

    titles.rename(session.id, "  My Session  ");
    expect(registry.snapshot(session.id).values.title).toBe("My Session");
  });

  it("skips attachment handle captions when choosing a fallback title", () => {
    const store = createMemorySessionStore();
    const session = newSession(store);
    const registry = createFaceProjectionRegistry({
      getEvents: (id) => store.get(id).events,
    });
    installDefaultFaceProjections(registry);

    const titles = new FaceTitleController({
      append: (id, ev) => {
        const frozen = store.append(id, ev);
        const seq = store.get(id).events.length;
        registry.drive(id, frozen, seq);
        return frozen;
      },
      getEvents: (id) => store.get(id).events,
      projections: registry,
    });

    store.append(session.id, {
      type: "user/message",
      ts: 1,
      turnId: "t",
      content: [
        {
          type: "text",
          modelOnly: true,
          text: "[图1 sha256:abcdef0123456789（10×10 image/png）。视觉模型直接看块]",
        },
      ],
      source: { kind: "user" },
    });
    store.append(session.id, {
      type: "user/message",
      ts: 2,
      turnId: "t",
      content: [
        { type: "text", text: "请描述这张图" },
      ],
      source: { kind: "user" },
    });
    registry.drive(session.id, store.get(session.id).events[0]!, 1);
    registry.drive(session.id, store.get(session.id).events[1]!, 2);

    titles.ensureFallbackFromLog(session.id);
    expect(registry.snapshot(session.id).values.title).toMatch(/请描述这张图/);
    expect(String(registry.snapshot(session.id).values.title)).not.toMatch(/sha256/);
  });

  it("prefers reader prose over a leaked handle caption without modelOnly", () => {
    const store = createMemorySessionStore();
    const session = newSession(store);
    const registry = createFaceProjectionRegistry({
      getEvents: (id) => store.get(id).events,
    });
    installDefaultFaceProjections(registry);
    const titles = new FaceTitleController({
      append: (id, ev) => {
        const frozen = store.append(id, ev);
        registry.drive(id, frozen, store.get(id).events.length);
        return frozen;
      },
      getEvents: (id) => store.get(id).events,
      projections: registry,
    });

    store.append(session.id, {
      type: "user/message",
      ts: 1,
      turnId: "t",
      content: [
        {
          type: "text",
          text: "[图1 sha256:abcdef0123456789（10×10 image/png）。视觉模型直接看块]",
        },
        {
          type: "image",
          attachment: {
            attachmentId: "sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
            mediaType: "image/png",
            bytes: 78,
            width: 10,
            height: 10,
            name: "sample.png",
          },
        },
        { type: "text", text: "IMAGE_TEST2: say one word: seen" },
      ],
      source: { kind: "user" },
    });
    registry.drive(session.id, store.get(session.id).events[0]!, 1);
    titles.ensureFallbackFromLog(session.id);
    expect(registry.snapshot(session.id).values.title).toMatch(/IMAGE_TEST2/);
    expect(String(registry.snapshot(session.id).values.title)).not.toMatch(/sha256/);
  });

  it("repairs a leaked caption fallback and soft-titles pure media", () => {
    const store = createMemorySessionStore();
    const session = newSession(store);
    const registry = createFaceProjectionRegistry({
      getEvents: (id) => store.get(id).events,
    });
    installDefaultFaceProjections(registry);
    const titles = new FaceTitleController({
      append: (id, ev) => {
        const frozen = store.append(id, ev);
        registry.drive(id, frozen, store.get(id).events.length);
        return frozen;
      },
      getEvents: (id) => store.get(id).events,
      projections: registry,
    });

    const image = {
      attachmentId: "sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
      mediaType: "image/png" as const,
      bytes: 78,
      width: 10,
      height: 10,
      name: "vacation.png",
    };
    store.append(session.id, {
      type: "user/message",
      ts: 1,
      turnId: "t",
      content: [
        {
          type: "text",
          text: "[图1 sha256:abcdef0123456789（10×10 image/png）。视觉模型直接看块]",
        },
        { type: "image", attachment: image },
      ],
      source: { kind: "user" },
    });
    // Simulate an older Host that titled from flattenText.
    store.append(session.id, {
      type: "session/title",
      ts: 2,
      title: "[图1 sha256:abcdef0123456789（10×10 image/png）。视觉模型直接",
      source: { kind: "fallback" },
      messageSeqs: [1],
    });
    for (const [i, ev] of store.get(session.id).events.entries()) {
      registry.drive(session.id, ev, i + 1);
    }
    expect(String(registry.snapshot(session.id).values.title)).toMatch(/sha256/);

    titles.ensureFallbackFromLog(session.id);
    expect(registry.snapshot(session.id).values.title).toBe("vacation.png");
  });

  it("does not title from [subagent spawn] chrome; uses Task body or repairs leak", () => {
    const store = createMemorySessionStore();
    const session = newSession(store);
    const registry = createFaceProjectionRegistry({
      getEvents: (id) => store.get(id).events,
    });
    installDefaultFaceProjections(registry);
    const titles = new FaceTitleController({
      append: (id, ev) => {
        const frozen = store.append(id, ev);
        registry.drive(id, frozen, store.get(id).events.length);
        return frozen;
      },
      getEvents: (id) => store.get(id).events,
      projections: registry,
    });

    const preamble =
      "[subagent spawn]\n- mode: continuable (followup_task / send_message)\n" +
      "- inherit_context: no — do not invent parent state\n" +
      "Delivery: FINAL assistant text only → parent. Finish in-scope; spawn only if tasked.\n\n" +
      "Task:\n审计干员工作区 agent-home 设计漏洞";
    store.append(session.id, {
      type: "user/message",
      ts: 1,
      turnId: "t",
      content: preamble,
      source: {
        kind: "seat",
        form: "speech",
        channel: "parent",
        fromSessionId: "sess_parent",
      },
    });
    for (const [i, ev] of store.get(session.id).events.entries()) {
      registry.drive(session.id, ev, i + 1);
    }

    titles.ensureFallbackFromLog(session.id);
    expect(String(registry.snapshot(session.id).values.title)).toMatch(/审计干员/);
    expect(String(registry.snapshot(session.id).values.title)).not.toMatch(
      /\[subagent spawn\]/,
    );

    // Role reminder + inner TASK: (live child prompts) must title from the ask,
    // not `ROLE: worker. Precise edits…` (sess_mxu4veir week audit).
    const roleNested = newSession(store);
    const rolePreamble =
      "[subagent spawn]\n- mode: continuable (followup_task / send_message)\n\n" +
      "Task:\n" +
      "ROLE: worker. Precise edits + evidence; ask only when blocked. Stay in scope.\n\n" +
      "Scope task + this playbook are mandatory.\n\n" +
      "TASK:\n" +
      "你是 XRK-harness 仓库的只读安全审计员。本轮只诊断，不改代码。";
    store.append(roleNested.id, {
      type: "user/message",
      ts: 1,
      turnId: "t",
      content: rolePreamble,
      source: {
        kind: "seat",
        form: "speech",
        channel: "parent",
        fromSessionId: "sess_parent",
      },
    });
    for (const [i, ev] of store.get(roleNested.id).events.entries()) {
      registry.drive(roleNested.id, ev, i + 1);
    }
    titles.ensureFallbackFromLog(roleNested.id);
    const roleTitle = String(registry.snapshot(roleNested.id).values.title);
    expect(roleTitle).toMatch(/安全审计|只读|XRK-harness/);
    expect(roleTitle).not.toMatch(/^ROLE:/i);
    expect(roleTitle).not.toMatch(/\[subagent spawn\]/);

    // Leaked chrome title from an older Host: repair to Task prose.
    const leaked = newSession(store);
    store.append(leaked.id, {
      type: "user/message",
      ts: 1,
      turnId: "t",
      content: preamble,
      source: {
        kind: "seat",
        form: "speech",
        channel: "parent",
        fromSessionId: "sess_parent",
      },
    });
    store.append(leaked.id, {
      type: "session/title",
      ts: 2,
      title: "[subagent spawn] - mode: continuable (followup_task / send_message)",
      source: { kind: "fallback" },
      messageSeqs: [1],
    });
    for (const [i, ev] of store.get(leaked.id).events.entries()) {
      registry.drive(leaked.id, ev, i + 1);
    }
    expect(String(registry.snapshot(leaked.id).values.title)).toMatch(
      /\[subagent spawn\]/,
    );
    titles.ensureFallbackFromLog(leaked.id);
    expect(String(registry.snapshot(leaked.id).values.title)).toMatch(/审计干员/);
    expect(String(registry.snapshot(leaked.id).values.title)).not.toMatch(
      /\[subagent spawn\]/,
    );

    const labeled = newSession(store);
    const labeledTitles = new FaceTitleController({
      append: (id, ev) => {
        const frozen = store.append(id, ev);
        registry.drive(id, frozen, store.get(id).events.length);
        return frozen;
      },
      getEvents: (id) => store.get(id).events,
      projections: registry,
    });
    expect(labeledTitles.seedFallbackTitle(labeled.id, "状态机底层漏洞审计")).toBe(
      true,
    );
    expect(registry.snapshot(labeled.id).values.title).toMatch(/状态机/);

    // Quoted path + Chinese suffix must not stick; label seed repairs it.
    const pathLeaked = newSession(store);
    const pathTitles = new FaceTitleController({
      append: (id, ev) => {
        const frozen = store.append(id, ev);
        registry.drive(id, frozen, store.get(id).events.length);
        return frozen;
      },
      getEvents: (id) => store.get(id).events,
      projections: registry,
    });
    store.append(pathLeaked.id, {
      type: "session/title",
      ts: 1,
      title:
        '"C:\\Users\\xrkseek\\Documents\\xwechat_files\\msg\\file.zip"这是',
      source: { kind: "fallback" },
      messageSeqs: [],
    });
    for (const [i, ev] of store.get(pathLeaked.id).events.entries()) {
      registry.drive(pathLeaked.id, ev, i + 1);
    }
    expect(
      pathTitles.seedFallbackTitle(pathLeaked.id, "农病资料合并精编"),
    ).toBe(true);
    expect(String(registry.snapshot(pathLeaked.id).values.title)).toMatch(
      /农病资料/,
    );

    // Weak "你好" fallback is refused; a real label can still seed.
    const weak = newSession(store);
    expect(pathTitles.seedFallbackTitle(weak.id, "你好")).toBe(false);
    expect(pathTitles.seedFallbackTitle(weak.id, "上下文工程审计")).toBe(true);
  });

  it("ensureFallbackFromLog backfills when hydrate skipped live title", () => {
    const store = createMemorySessionStore();
    const session = newSession(store);
    const registry = createFaceProjectionRegistry({
      getEvents: (id) => store.get(id).events,
    });
    installDefaultFaceProjections(registry);

    const titles = new FaceTitleController({
      append: (id, ev) => {
        const frozen = store.append(id, ev);
        const seq = store.get(id).events.length;
        registry.drive(id, frozen, seq);
        return frozen;
      },
      getEvents: (id) => store.get(id).events,
      projections: registry,
    });

    // Log has a human opener but no session/title (replay path skipped fallback).
    const msg = store.append(session.id, {
      type: "user/message",
      ts: 1,
      turnId: "t",
      content: "第一轮开场还在日志里",
      source: { kind: "user" },
    });
    registry.drive(session.id, msg, 1);
    expect(registry.snapshot(session.id).values.title).toBeNull();

    titles.ensureFallbackFromLog(session.id);
    expect(registry.snapshot(session.id).values.title).toMatch(/第一轮开场/);
    // Idempotent — second call does not append another title.
    const before = store.get(session.id).events.length;
    titles.ensureFallbackFromLog(session.id);
    expect(store.get(session.id).events.length).toBe(before);
  });
});

describe("createFaceRuntime projection wire", () => {
  it("append user/message triggers fallback title + mux projection", async () => {
    const store = createMemorySessionStore();
    const session = newSession(store);
    const mux: { type: string; key?: string; value?: unknown }[] = [];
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
    runtime.bus.subscribeMux((_id, f) => mux.push(f as typeof mux[number]));

    store.append(session.id, {
      type: "user/message",
      ts: 1,
      turnId: "t1",
      content: "wire me a title please",
    });

    expect(runtime.projections.snapshot(session.id).values.title).toMatch(
      /wire me/,
    );
    expect(
      mux.some(
        (f) => f.type === "session/projection" && f.key === "title",
      ),
    ).toBe(true);
  });

  it("delegated subagent skips automatic title fallback", () => {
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
      mode: "one-shot",
      label: "worker",
      role: "worker",
    });
    store.append(child.id, {
      type: "user/message",
      ts: 1,
      turnId: "t1",
      content: "please implement the delegated task carefully",
    });
    expect(runtime.projections.snapshot(child.id).values.title).toBeFalsy();

    store.append(parent.id, {
      type: "user/message",
      ts: 2,
      turnId: "t2",
      content: "parent prompt should still title",
    });
    expect(runtime.projections.snapshot(parent.id).values.title).toMatch(
      /parent prompt/,
    );
  });

  it("todos standing plan: todo/write persists across turn/start", () => {
    const store = createMemorySessionStore();
    const session = newSession(store);
    const registry = createFaceProjectionRegistry({
      getEvents: (id) => store.get(id).events,
    });
    installDefaultFaceProjections(registry);

    const changes: { key: string; value: unknown }[] = [];
    registry.onChanged((_id, key, value) => {
      changes.push({ key, value });
    });

    const list = [
      { content: "ship todos projection", status: "in_progress" as const },
      { content: "docs", status: "pending" as const },
    ];
    const w = store.append(session.id, {
      type: "todo/write",
      ts: 1,
      todos: list,
    });
    registry.drive(session.id, w, 1);
    expect(registry.snapshot(session.id).values.todos).toEqual(list);
    expect(changes.some((c) => c.key === "todos")).toBe(true);

    const start = store.append(session.id, {
      type: "turn/start",
      ts: 2,
      turnId: "t2",
    });
    registry.drive(session.id, start, 2);
    expect(registry.snapshot(session.id).values.todos).toEqual(list);

    const next = store.append(session.id, {
      type: "todo/write",
      ts: 3,
      todos: [{ content: "only remaining", status: "pending" }],
    });
    registry.drive(session.id, next, 3);
    expect(registry.snapshot(session.id).values.todos).toEqual([
      { content: "only remaining", status: "pending" },
    ]);
  });

  it("workspaceChanges: workspace/changes upserts by turnId", () => {
    const store = createMemorySessionStore();
    const session = newSession(store);
    const registry = createFaceProjectionRegistry({
      getEvents: (id) => store.get(id).events,
    });
    installDefaultFaceProjections(registry);

    const summary1 = {
      turnId: "t1",
      cwd: "/w",
      files: [{ path: "a.ts", display: "a.ts", added: 1, deleted: 0 }],
      total: 1,
      added: 1,
      deleted: 0,
    };
    const first = store.append(session.id, {
      type: "workspace/changes",
      ts: 1,
      turnId: "t1",
      summary: summary1,
    });
    registry.drive(session.id, first, 1);
    expect(registry.snapshot(session.id).values.workspaceChanges).toEqual([
      { ...summary1, seq: 1 },
    ]);

    const summary1b = {
      ...summary1,
      files: [
        { path: "a.ts", display: "a.ts", added: 2, deleted: 1 },
        { path: "b.ts", display: "b.ts", added: 1, deleted: 0 },
      ],
      total: 2,
      added: 3,
      deleted: 1,
    };
    const replace = store.append(session.id, {
      type: "workspace/changes",
      ts: 2,
      turnId: "t1",
      summary: summary1b,
    });
    registry.drive(session.id, replace, 2);
    expect(registry.snapshot(session.id).values.workspaceChanges).toEqual([
      { ...summary1b, seq: 2 },
    ]);

    const summary2 = {
      turnId: "t2",
      cwd: "/w",
      files: [{ path: "c.ts", display: "c.ts", added: 0, deleted: 1 }],
      total: 1,
      added: 0,
      deleted: 1,
    };
    const second = store.append(session.id, {
      type: "workspace/changes",
      ts: 3,
      turnId: "t2",
      summary: summary2,
    });
    registry.drive(session.id, second, 3);
    expect(registry.snapshot(session.id).values.workspaceChanges).toEqual([
      { ...summary1b, seq: 2 },
      { ...summary2, seq: 3 },
    ]);
  });

  it("workspaceChanges: cold snapshot folds without prior drive (history reopen)", () => {
    const store = createMemorySessionStore();
    const session = newSession(store);
    const summary = {
      turnId: "t1",
      cwd: "/w",
      files: [{ path: "a.ts", display: "a.ts", added: 1, deleted: 0 }],
      total: 1,
      added: 1,
      deleted: 0,
    };
    store.append(session.id, {
      type: "workspace/changes",
      ts: 1,
      turnId: "t1",
      summary,
    });
    // Fresh registry — Host restart / LRU evict: no cells, no drive.
    const registry = createFaceProjectionRegistry({
      getEvents: (id) => store.get(id).events,
    });
    installDefaultFaceProjections(registry);
    const snap = registry.snapshot(session.id, {
      keys: [...sessionHistoryTailProjectionKeys()],
    });
    expect(snap.values.workspaceChanges).toEqual([{ ...summary, seq: 1 }]);
  });

  it("Face patched append publishes session/projection todos and keeps them across turn/start", () => {
    const store = createMemorySessionStore();
    const mux: { type?: string; key?: string; value?: unknown }[] = [];
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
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
    runtime.bus.subscribeMux((_id, f) => mux.push(f as (typeof mux)[number]));

    const created = store.create();
    expect(runtime.projections.snapshot(created.id).values.todos).toBeNull();

    store.append(created.id, {
      type: "todo/write",
      ts: 1,
      todos: [{ content: "dock", status: "pending" }],
    });
    expect(runtime.projections.snapshot(created.id).values.todos).toEqual([
      { content: "dock", status: "pending" },
    ]);
    expect(
      mux.some(
        (f) =>
          f.type === "session/projection" &&
          f.key === "todos" &&
          Array.isArray(f.value),
      ),
    ).toBe(true);

    store.append(created.id, {
      type: "turn/start",
      ts: 2,
      turnId: "t1",
    });
    expect(runtime.projections.snapshot(created.id).values.todos).toEqual([
      { content: "dock", status: "pending" },
    ]);
  });

  it("Face patched append publishes session/projection turnOutline; draft stays quiet until turn/end", () => {
    const store = createMemorySessionStore();
    const mux: { type?: string; key?: string; value?: unknown; seq?: number }[] = [];
    const runtime = createFaceRuntime({
      store,
      workspaceRoot: process.cwd(),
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
    runtime.bus.subscribeMux((_id, f) => mux.push(f as (typeof mux)[number]));

    const created = store.create();
    expect(runtime.projections.snapshot(created.id).values.turnOutline).toEqual(
      [],
    );

    store.append(created.id, {
      type: "turn/start",
      ts: 1,
      turnId: "t1",
    });
    expect(runtime.projections.snapshot(created.id).values.turnOutline).toEqual(
      [],
    );

    const outlineBeforePrompt = mux.filter(
      (f) => f.type === "session/projection" && f.key === "turnOutline",
    ).length;
    store.append(created.id, {
      type: "user/message",
      ts: 2,
      turnId: "t1",
      content: "ask rail",
    });
    expect(runtime.projections.snapshot(created.id).values.turnOutline).toEqual([
      { turn: 1, seq: 1, round: 1, prompt: "ask rail", response: "" },
    ]);
    expect(
      mux.filter(
        (f) => f.type === "session/projection" && f.key === "turnOutline",
      ).length,
    ).toBeGreaterThan(outlineBeforePrompt);

    const outlineBeforeDraft = mux.filter(
      (f) => f.type === "session/projection" && f.key === "turnOutline",
    ).length;
    store.append(created.id, {
      type: "assistant/message",
      ts: 3,
      turnId: "t1",
      stepId: "s1",
      content: "draft body",
    });
    expect(
      mux.filter(
        (f) => f.type === "session/projection" && f.key === "turnOutline",
      ).length,
    ).toBe(outlineBeforeDraft);
    expect(runtime.projections.snapshot(created.id).values.turnOutline).toEqual([
      { turn: 1, seq: 1, round: 1, prompt: "ask rail", response: "" },
    ]);

    store.append(created.id, {
      type: "turn/end",
      ts: 4,
      turnId: "t1",
      reason: { kind: "completed" },
    });
    expect(runtime.projections.snapshot(created.id).values.turnOutline).toEqual([
      { turn: 1, seq: 1, round: 1, prompt: "ask rail", response: "draft body" },
    ]);
    expect(
      mux.some(
        (f) =>
          f.type === "session/projection" &&
          f.key === "turnOutline" &&
          Array.isArray(f.value) &&
          (f.value as { response: string }[])[0]?.response === "draft body",
      ),
    ).toBe(true);
  });

  it("todos standing plan survives context/compaction (DSH: plan ⊥ window)", () => {
    const store = createMemorySessionStore();
    const session = newSession(store);
    const registry = createFaceProjectionRegistry({
      getEvents: (id) => store.get(id).events,
    });
    installDefaultFaceProjections(registry);

    const plan = [
      { content: "keep me", status: "in_progress" as const },
      { content: "also keep", status: "pending" as const },
    ];
    const w = store.append(session.id, {
      type: "todo/write",
      ts: 1,
      todos: plan,
    });
    registry.drive(session.id, w, 1);
    expect(registry.snapshot(session.id).values.todos).toEqual(plan);

    const compact = store.append(session.id, {
      type: "context/compaction",
      ts: 2,
      reason: "manual",
      summary: "## Objective\n- window swap",
      recent: "",
      shadowedTokenCount: 10,
    });
    registry.drive(session.id, compact, 2);
    expect(registry.snapshot(session.id).values.todos).toEqual(plan);
  });
});
