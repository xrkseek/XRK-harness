import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { standingCatalogSkillDirCandidates } from "../src/standing-skill-dirs.js";

describe("standingCatalogSkillDirCandidates", () => {
  const workspaceRoot = path.join(os.tmpdir(), "xrk-standing-ws");
  const productDir = path.join(workspaceRoot, ".xrk");
  const homeDir = path.join(os.tmpdir(), "xrk-standing-home");

  it("includes industry home + workspace convention by default", () => {
    const dirs = standingCatalogSkillDirCandidates({
      workspaceRoot,
      productDir,
      homeDir,
    });
    expect(dirs).toContain(path.join(homeDir, ".agents", "skills"));
    expect(dirs).toContain(path.join(workspaceRoot, ".agents", "skills"));
    expect(dirs).toContain(path.join(workspaceRoot, ".xrk", "skills"));
  });

  it("skips industry home when includeUserHomeSkills is false", () => {
    const dirs = standingCatalogSkillDirCandidates({
      workspaceRoot,
      productDir,
      homeDir,
      includeUserHomeSkills: false,
    });
    expect(dirs).not.toContain(path.join(homeDir, ".agents", "skills"));
    expect(dirs).toContain(path.join(workspaceRoot, ".agents", "skills"));
  });

  it("skips workspace convention vendors but keeps .xrk/skills", () => {
    const dirs = standingCatalogSkillDirCandidates({
      workspaceRoot,
      productDir,
      homeDir,
      includeWorkspaceConvention: false,
    });
    expect(dirs).not.toContain(path.join(workspaceRoot, ".agents", "skills"));
    expect(dirs).not.toContain(path.join(workspaceRoot, ".claude", "skills"));
    expect(dirs).toContain(path.join(workspaceRoot, ".xrk", "skills"));
    expect(dirs).toContain(path.join(productDir, "skills"));
  });
});
