import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  createWorkspaceInjector,
  resolveWorkspaceInject,
  standingSkillToolSourceOptions,
} from "../src/index.js";
import { listSkills } from "../src/skills.js";
import { resolveUserProductHome } from "../src/user-product-home.js";

const roots: string[] = [];
async function tmp(prefix: string) {
  const d = await mkdtemp(path.join(tmpdir(), prefix));
  roots.push(d);
  return d;
}
afterAll(async () => {
  for (const d of roots) await rm(d, { recursive: true, force: true });
});

describe("inject boundary regressions", () => {
  it("Product home anchor follows resolve homeDir", async () => {
    const root = await tmp("xrk-ph-");
    const fakeHome = await tmp("xrk-phh-");
    await mkdir(path.join(fakeHome, ".xrk"), { recursive: true });
    const fakeProduct = resolveUserProductHome(fakeHome);
    const resolved = await resolveWorkspaceInject({
      root,
      productDir: path.join(root, ".xrk"),
      homeDir: fakeHome,
    });
    const head = resolved.instructionBlocks[0] ?? "";
    expect(head).toContain("## Product home");
    expect(head).toContain(fakeProduct);
  });

  it(".agents/SOUL.md is not injected; .xrk/SOUL.md is", async () => {
    const root = await tmp("xrk-soul-");
    const home = await tmp("xrk-soulh-");
    await mkdir(path.join(root, ".agents"), { recursive: true });
    await writeFile(
      path.join(root, ".agents", "SOUL.md"),
      "AGENTS_SOUL_MARKER",
      "utf8",
    );
    await mkdir(path.join(root, ".xrk"), { recursive: true });
    await writeFile(
      path.join(root, ".xrk", "SOUL.md"),
      "XRK_SOUL_MARKER",
      "utf8",
    );
    const out = await createWorkspaceInjector({
      root,
      homeDir: home,
      includeUserHome: false,
    }).inject();
    const joined = out.instructionBlocks.join("\n");
    expect(joined).toContain("XRK_SOUL_MARKER");
    expect(joined).not.toContain("AGENTS_SOUL_MARKER");
  });

  it("minimal catalog = seed + briefcase; subagent keeps project skills", async () => {
    const root = await tmp("xrk-cat-");
    const home = await tmp("xrk-cath-");
    await mkdir(path.join(home, ".xrk", "skills", "seeded"), {
      recursive: true,
    });
    await writeFile(
      path.join(home, ".xrk", "skills", "seeded", "SKILL.md"),
      "---\ndescription: Seed\n---\n# S\n",
      "utf8",
    );
    await mkdir(path.join(root, ".agents", "skills", "proj"), {
      recursive: true,
    });
    await writeFile(
      path.join(root, ".agents", "skills", "proj", "SKILL.md"),
      "---\ndescription: Proj\n---\n# P\n",
      "utf8",
    );
    const brief = path.join(home, "briefcase");
    await mkdir(path.join(brief, "pack"), { recursive: true });
    await writeFile(
      path.join(brief, "pack", "SKILL.md"),
      "---\ndescription: Pack\n---\n# B\n",
      "utf8",
    );

    const min = await createWorkspaceInjector({
      root,
      homeDir: home,
      audience: "minimal",
      extraSkillDirs: [brief],
    }).inject();
    // seat profile (minimal/subagent): workspace + extra packs; no company ~/.xrk skills.
    expect(min.skillCatalog?.source.entries.map((e) => e.name).sort()).toEqual([
      "pack",
      "proj",
    ]);

    const toolRoots = await listSkills(
      standingSkillToolSourceOptions({
        workspaceRoot: root,
        homeDir: home,
        audience: "minimal",
        // seat profile gates — standingSkillToolSourceOptions does not map
        // audience alone; callers (Face) pass include* from injectProfilePolicy.
        includeUserHome: false,
        includeUserHomeSkills: false,
        extraSkillDirs: [brief],
      }),
    );
    expect(toolRoots.map((e) => e.name).sort()).toEqual([
      "pack",
      "proj",
    ]);

    const sub = await createWorkspaceInjector({
      root,
      homeDir: home,
      audience: "subagent",
    }).inject();
    expect(sub.skillCatalog?.source.entries.map((e) => e.name).sort()).toEqual([
      "proj",
    ]);
  });

  it("subagent seat skips company home standing and OS-home convention", async () => {
    const root = await tmp("xrk-conv-");
    const home = await tmp("xrk-convh-");
    await mkdir(path.join(home, ".claude"), { recursive: true });
    await writeFile(
      path.join(home, ".claude", "CLAUDE.md"),
      "HOME_CLAUDE",
      "utf8",
    );
    await mkdir(path.join(home, ".agents"), { recursive: true });
    await writeFile(
      path.join(home, ".agents", "AGENTS.md"),
      "HOME_AGENTS_CONV",
      "utf8",
    );
    await mkdir(path.join(home, ".xrk"), { recursive: true });
    await writeFile(
      path.join(home, ".xrk", "AGENTS.md"),
      "PRODUCT_STANDING",
      "utf8",
    );
    const sub = (
      await createWorkspaceInjector({
        root,
        homeDir: home,
        audience: "subagent",
      }).inject()
    ).instructionBlocks.join("\n");
    // seat injectProfile: no ~/.xrk encyclopedia, no ~/.agents / ~/.claude.
    expect(sub).not.toContain("PRODUCT_STANDING");
    expect(sub).not.toContain("HOME_AGENTS_CONV");
    expect(sub).not.toContain("HOME_CLAUDE");
  });
});

