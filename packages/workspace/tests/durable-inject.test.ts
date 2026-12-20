import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { SessionEvent } from "@xrkseek/protocol";
import {
  appendWorkspaceInjectsIfChanged,
  buildSkillCatalogPayload,
  createWorkspaceInjector,
  foldLatestWorkspaceInjectDigests,
  planWorkspaceInjectAppends,
} from "../src/index.js";

function memoryStore() {
  const events: SessionEvent[] = [];
  return {
    get() {
      return { events };
    },
    append(_id: string, event: SessionEvent) {
      events.push(event);
      return event;
    },
    events,
  };
}

describe("durable workspace inject", () => {
  it("builds skill-catalog + agent-instructions payloads", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-ws-d-"));
    const product = path.join(root, ".xrk");
    await mkdir(path.join(product, "skills", "skill-a"), { recursive: true });
    await writeFile(path.join(product, "assistant.md"), "Hello assistant", "utf8");
    await writeFile(
      path.join(product, "skills", "skill-a", "SKILL.md"),
      "---\ndescription: Alpha skill\n---\n# Body\n",
      "utf8",
    );

    const out = await createWorkspaceInjector({
      root,
      productDir: product,
      includeUserHome: false,
      includeUserHomeSkills: false,
    }).inject();
    expect(out.instructions?.source.kind).toBe("agent-instructions");
    expect(out.instructions?.content).toContain("## .xrk/assistant.md");
    expect(out.skillCatalog?.source.kind).toBe("skill-catalog");
    expect(out.skillCatalog?.source.entries).toEqual([
      { name: "skill-a", description: "Alpha skill" },
    ]);
    expect(out.skillCatalog?.content).toContain("<available_skills>");
    expect(out.instructionBlocks.some((b) => b.startsWith("## Skills"))).toBe(
      false,
    );
  });

  it("planWorkspaceInjectAppends is idempotent on same digest", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-ws-d2-"));
    const product = path.join(root, ".xrk");
    await mkdir(product, { recursive: true });
    await writeFile(path.join(product, "assistant.md"), "A", "utf8");
    const durable = await createWorkspaceInjector({
      root,
      productDir: product,
      includeUserHome: false,
      includeUserHomeSkills: false,
    }).inject();
    const first = planWorkspaceInjectAppends({
      durable,
      previous: {},
    });
    expect(first.length).toBeGreaterThan(0);
    const previous = {
      ...(durable.instructions?.digest
        ? { instructions: durable.instructions.digest }
        : {}),
      ...(durable.skillCatalog?.digest
        ? { skillCatalog: durable.skillCatalog.digest }
        : {}),
    };
    expect(
      planWorkspaceInjectAppends({ durable, previous }).length,
    ).toBe(0);
  });

  it("appendWorkspaceInjectsIfChanged writes once then skips", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-ws-d3-"));
    const product = path.join(root, ".xrk");
    await mkdir(path.join(product, "skills", "ping"), { recursive: true });
    await writeFile(path.join(product, "assistant.md"), "Assist", "utf8");
    await writeFile(
      path.join(product, "skills", "ping", "SKILL.md"),
      "---\ndescription: Ping\n---\n# P\n",
      "utf8",
    );

    const store = memoryStore();
    const injectOptions = { root, productDir: product };
    const injector = createWorkspaceInjector({
      root,
      productDir: product,
      includeUserHome: false,
      includeUserHomeSkills: false,
    });

    const a1 = await appendWorkspaceInjectsIfChanged({
      store,
      sessionId: "s1",
      turnId: "t1",
      now: () => 1,
      injectOptions,
      injector,
    });
    expect(a1.some((x) => x.source.kind === "skill-catalog")).toBe(true);
    expect(a1.some((x) => x.source.kind === "agent-instructions")).toBe(true);

    const a2 = await appendWorkspaceInjectsIfChanged({
      store,
      sessionId: "s1",
      turnId: "t2",
      now: () => 2,
      injectOptions,
      injector,
    });
    expect(a2).toEqual([]);

    expect(await injector.isDiskUnchanged()).toBe(true);

    const digests = foldLatestWorkspaceInjectDigests(store.events);
    expect(digests.skillCatalog).toBeTruthy();
    expect(digests.instructions).toBeTruthy();
  });

  it("clips durable skill catalog to inject budget (DSH progressive disclosure)", () => {
    const skills = Array.from({ length: 40 }, (_, i) => ({
      name: `skill-${i}`,
      description: `Description for skill number ${i}`,
      modelInvocable: true,
      userInvocable: true,
      dirName: `skill-${i}`,
      directory: `/tmp/skill-${i}`,
    }));
    const budget = { left: 400, events: [] as import("../src/index.js").WorkspaceBudgetEvent[] };
    const payload = buildSkillCatalogPayload(skills, budget);
    expect(payload).toBeDefined();
    const truncAt = payload!.content.indexOf("[skill catalog truncated]");
    expect(truncAt).toBeGreaterThan(0);
    expect(payload!.content.slice(0, truncAt).trimEnd().length).toBeLessThanOrEqual(400);
    expect(payload!.content).toContain("[skill catalog truncated]");
    // a truncated catalog must still tell the model how to find the missing skills
    expect(payload!.content).toContain("skill_search");
    expect(payload!.source.entries.length).toBeLessThan(skills.length);
  });

  it("keeps 公文包 first, then this workspace's skills; product seeds sort with globals", () => {
    const ws = path.join(tmpdir(), "xrk-cat-prio-ws");
    const pack = path.join(tmpdir(), "xrk-cat-prio-pack");
    const skills = [
      {
        name: "zzz-noise",
        description: "Home install noise that sorts last alphabetically",
        modelInvocable: true,
        userInvocable: true,
        dirName: "zzz-noise",
        directory: path.join(tmpdir(), ".xrk", "skills", "zzz-noise"),
      },
      {
        name: "xrk-delegate",
        description: "Product seed",
        modelInvocable: true,
        userInvocable: true,
        dirName: "xrk-delegate",
        directory: path.join(tmpdir(), ".xrk", "skills", "xrk-delegate"),
      },
      {
        name: "aaa-home",
        description: "Early alphabet home install",
        modelInvocable: true,
        userInvocable: true,
        dirName: "aaa-home",
        directory: path.join(tmpdir(), ".xrk", "skills", "aaa-home"),
      },
      {
        name: "ws-overlay",
        description: "Workspace overlay",
        modelInvocable: true,
        userInvocable: true,
        dirName: "ws-overlay",
        directory: path.join(ws, ".agents", "skills", "ws-overlay"),
      },
      {
        name: "pack-skill",
        description: "干员 公文包",
        modelInvocable: true,
        userInvocable: true,
        dirName: "pack-skill",
        directory: path.join(pack, "pack-skill"),
      },
    ];
    const budget = {
      left: 900,
      events: [] as import("../src/index.js").WorkspaceBudgetEvent[],
    };
    const payload = buildSkillCatalogPayload(skills, budget, {
      workspaceRoot: ws,
      preferredSkillDirs: [pack],
    });
    expect(payload).toBeDefined();
    const names = payload!.source.entries.map((e) => e.name);
    expect(names[0]).toBe("pack-skill");
    expect(names.indexOf("ws-overlay")).toBeLessThan(names.indexOf("aaa-home"));
    // A product seed is not more urgent than the workspace it is read in.
    // Head placement survives truncation, so it must track provenance — the
    // workspace's own skills — not a name prefix. Seeds sort with globals.
    expect(names.indexOf("ws-overlay")).toBeLessThan(names.indexOf("xrk-delegate"));
    expect(names.indexOf("xrk-delegate")).toBeGreaterThan(names.indexOf("aaa-home") - 1);
  });

  it("memoizes inject across turns when injector is reused", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-ws-memo-"));
    const product = path.join(root, ".xrk");
    await mkdir(path.join(product, "skills", "ping"), { recursive: true });
    await writeFile(path.join(product, "assistant.md"), "Assist", "utf8");
    await writeFile(
      path.join(product, "skills", "ping", "SKILL.md"),
      "---\ndescription: Ping\n---\n# P\n",
      "utf8",
    );
    const injector = createWorkspaceInjector({
      root,
      productDir: product,
      includeUserHome: false,
      includeUserHomeSkills: false,
    });
    const first = await injector.inject();
    const second = await injector.inject();
    expect(second).toBe(first);
  });

  it("skips when disk unchanged even if only skill-catalog was standing (C.2)", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-ws-cat-only-"));
    const product = path.join(root, ".xrk");
    await mkdir(path.join(product, "skills", "solo"), { recursive: true });
    await writeFile(
      path.join(product, "skills", "solo", "SKILL.md"),
      "---\ndescription: Solo\n---\n# S\n",
      "utf8",
    );
    // No assistant.md → instructions may be empty; catalog still stands.
    const store = memoryStore();
    const injector = createWorkspaceInjector({
      root,
      productDir: product,
      includeUserHome: false,
      includeUserHomeSkills: false,
    });
    const a1 = await appendWorkspaceInjectsIfChanged({
      store,
      sessionId: "s1",
      turnId: "t1",
      now: () => 1,
      injectOptions: { root, productDir: product },
      injector,
    });
    expect(a1.some((x) => x.source.kind === "skill-catalog")).toBe(true);
    expect(await injector.isDiskUnchanged()).toBe(true);

    const a2 = await appendWorkspaceInjectsIfChanged({
      store,
      sessionId: "s1",
      turnId: "t2",
      now: () => 2,
      injectOptions: { root, productDir: product },
      injector,
    });
    expect(a2).toEqual([]);
  });

  it("includes product-home + industry home skills (~/.agents/skills) by default", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-ws-no-home-cat-"));
    const home = await mkdtemp(path.join(tmpdir(), "xrk-home-skills-"));
    const product = path.join(root, ".xrk");
    const homeProduct = path.join(home, ".xrk");
    await mkdir(path.join(product, "skills", "proj"), { recursive: true });
    await mkdir(path.join(homeProduct, "skills", "user-installed"), {
      recursive: true,
    });
    await mkdir(path.join(home, ".agents", "skills", "home-only"), {
      recursive: true,
    });
    await writeFile(
      path.join(product, "skills", "proj", "SKILL.md"),
      "---\ndescription: Project\n---\n# P\n",
      "utf8",
    );
    await writeFile(
      path.join(homeProduct, "skills", "user-installed", "SKILL.md"),
      "---\ndescription: UserInstalled\n---\n# U\n",
      "utf8",
    );
    await writeFile(
      path.join(home, ".agents", "skills", "home-only", "SKILL.md"),
      "---\ndescription: HomeOnly\n---\n# H\n",
      "utf8",
    );

    const defaultInj = createWorkspaceInjector({
      root,
      productDir: product,
      homeDir: home,
      includeUserHome: true,
    });
    const def = await defaultInj.inject();
    expect(def.skillCatalog?.source.entries.map((e) => e.name).sort()).toEqual([
      "home-only",
      "proj",
      "user-installed",
    ]);

    const hermetic = createWorkspaceInjector({
      root,
      productDir: product,
      homeDir: home,
      includeUserHome: true,
      includeUserHomeSkills: false,
    });
    const optedOut = await hermetic.inject();
    expect(
      optedOut.skillCatalog?.source.entries.map((e) => e.name).sort(),
    ).toEqual(["proj", "user-installed"]);

    const minimal = createWorkspaceInjector({
      root,
      productDir: product,
      homeDir: home,
      audience: "minimal",
      extraSkillDirs: [path.join(home, "briefcase-skills")],
    });
    await mkdir(path.join(home, "briefcase-skills", "pack-skill"), {
      recursive: true,
    });
    await writeFile(
      path.join(home, "briefcase-skills", "pack-skill", "SKILL.md"),
      "---\ndescription: Pack\n---\n# B\n",
      "utf8",
    );
    const thin = await minimal.inject();
    // seat/minimal: no home convention skills — workspace + 公文包 only.
    expect(thin.skillCatalog?.source.entries.map((e) => e.name).sort()).toEqual([
      "pack-skill",
      "proj",
    ]);
  });
});
