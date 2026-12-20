/**
 * Outsource inject profiles must not list company `{XRK_HOME}/skills`
 * or expose skills://catalog when policy.skillCatalog is false.
 */

import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { listStandingCatalogSkills } from "@xrkseek/workspace";
import {
  listInjectDocuments,
  SKILL_CATALOG_PATH,
} from "../src/skill-documents.js";
import { standingCatalogOptionsForInjectProfile } from "../src/skill-standing-options.js";

async function writeSkill(
  root: string,
  name: string,
  body = `# ${name}`,
): Promise<void> {
  const dir = path.join(root, name);
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "SKILL.md"),
    `---
name: ${name}
description: ${name} skill
---
${body}
`,
    "utf8",
  );
}

describe("sandbox skill catalog isolation", () => {
  it("standingCatalogOptionsForInjectProfile skips company home skills but keeps ~/.agents", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "xrk-sb-sk-"));
    const desk = path.join(base, "desk");
    const fakeHome = path.join(base, "home");
    await writeSkill(path.join(desk, ".xrk", "skills"), "desk-only");
    await writeSkill(path.join(fakeHome, ".xrk", "skills"), "company-leak");
    await writeSkill(path.join(fakeHome, ".agents", "skills"), "home-agents");

    const sandboxOpts = standingCatalogOptionsForInjectProfile(
      desk,
      "sandbox-zero",
      { homeDir: fakeHome },
    );
    expect(sandboxOpts.includeUserHome).toBe(false);
    // zero = no home convention → no ~/.agents skills either.
    expect(sandboxOpts.includeUserHomeSkills).toBe(false);
    expect(sandboxOpts.skillCatalogEnabled).toBe(false);
    const { skillCatalogEnabled: _z, ...sandboxList } = sandboxOpts;
    const sandboxSkills = await listStandingCatalogSkills(sandboxList);
    expect(sandboxSkills.map((s) => s.name).sort()).toEqual(["desk-only"]);

    const thinOpts = standingCatalogOptionsForInjectProfile(
      desk,
      "sandbox-thin",
      { homeDir: fakeHome },
    );
    expect(thinOpts.includeUserHome).toBe(false);
    expect(thinOpts.includeUserHomeSkills).toBe(true);
    expect(thinOpts.skillCatalogEnabled).toBe(true);
    const { skillCatalogEnabled: _t, ...thinList } = thinOpts;
    const thinSkills = await listStandingCatalogSkills(thinList);
    expect(thinSkills.map((s) => s.name).sort()).toEqual(
      ["desk-only", "home-agents"].sort(),
    );

    const companyOpts = standingCatalogOptionsForInjectProfile(
      desk,
      "company",
      { homeDir: fakeHome },
    );
    expect(companyOpts.includeUserHome).toBe(true);
    expect(companyOpts.includeUserHomeSkills).toBe(true);
    const { skillCatalogEnabled: _c, ...companyList } = companyOpts;
    const companySkills = await listStandingCatalogSkills(companyList);
    expect(companySkills.map((s) => s.name).sort()).toEqual(
      ["company-leak", "desk-only", "home-agents"].sort(),
    );
  });

  it("listInjectDocuments omits skills://catalog on sandbox-zero", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "xrk-sb-doc-"));
    const desk = path.join(base, "desk");
    const fakeHome = path.join(base, "home");
    await writeSkill(path.join(desk, ".xrk", "skills"), "desk-only");
    await writeSkill(path.join(fakeHome, ".xrk", "skills"), "company-leak");

    const zeroDocs = await listInjectDocuments(desk, {
      injectProfile: "sandbox-zero",
      homeDir: fakeHome,
    });
    expect(zeroDocs.some((d) => d.path === SKILL_CATALOG_PATH)).toBe(false);

    const thinDocs = await listInjectDocuments(desk, {
      injectProfile: "sandbox-thin",
      homeDir: fakeHome,
    });
    expect(thinDocs.some((d) => d.path === SKILL_CATALOG_PATH)).toBe(true);
  });
});
