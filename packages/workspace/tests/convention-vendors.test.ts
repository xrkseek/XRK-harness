import { describe, expect, it } from "vitest";
import {
  DEFAULT_HOME_VENDORS,
  DEFAULT_WORKSPACE_VENDORS,
  homeConventionProfileFromVendors,
  homeSkillRelsForVendors,
  resolveHomeVendors,
  resolveWorkspaceVendors,
  workspaceConventionProfileFromVendors,
  workspaceSkillRelsForVendors,
} from "../src/convention-vendors.js";

describe("resolveHomeVendors", () => {
  it("defaults to all vendors when omitted", () => {
    expect(resolveHomeVendors({})).toEqual([...DEFAULT_HOME_VENDORS]);
  });

  it("honors explicit empty array", () => {
    expect(resolveHomeVendors({ homeVendors: [] })).toEqual([]);
  });

  it("filters unknown ids", () => {
    expect(
      resolveHomeVendors({ homeVendors: ["agents", "nope", "codex"] }),
    ).toEqual(["agents", "codex"]);
  });

  it("canonicalizes allowlist order", () => {
    expect(resolveHomeVendors({ homeVendors: ["codex", "agents"] })).toEqual([
      "agents",
      "codex",
    ]);
  });

  it("maps legacy homeConvention false when array missing", () => {
    expect(resolveHomeVendors({ homeConvention: false })).toEqual([]);
  });

  it("prefers array over legacy boolean", () => {
    expect(
      resolveHomeVendors({
        homeVendors: ["claude"],
        homeConvention: false,
      }),
    ).toEqual(["claude"]);
  });
});

describe("resolveWorkspaceVendors", () => {
  it("defaults to all vendors when omitted", () => {
    expect(resolveWorkspaceVendors({})).toEqual([
      ...DEFAULT_WORKSPACE_VENDORS,
    ]);
  });

  it("honors explicit empty array", () => {
    expect(resolveWorkspaceVendors({ workspaceVendors: [] })).toEqual([]);
  });

  it("maps legacy workspaceConvention false when array missing", () => {
    expect(resolveWorkspaceVendors({ workspaceConvention: false })).toEqual(
      [],
    );
  });
});

describe("vendor masks", () => {
  it("masks home convention profile to selected vendors", () => {
    const profile = homeConventionProfileFromVendors(["claude"]);
    expect(profile.agents).toBe(false);
    expect(profile.claude).toBe(true);
    expect(profile.codexAgents).toBe(false);
  });

  it("masks workspace convention and keeps cursor AND option", () => {
    const on = workspaceConventionProfileFromVendors(["cursor", "github"], {
      cursorRules: true,
    });
    expect(on.cursorRules).toBe(true);
    expect(on.github).toBe(true);
    expect(on.agents).toBe(false);

    const off = workspaceConventionProfileFromVendors(["cursor"], {
      cursorRules: false,
    });
    expect(off.cursorRules).toBe(false);
  });

  it("maps skill rels", () => {
    expect(homeSkillRelsForVendors(["agents", "codex"])).toEqual([
      ".agents/skills",
      ".codex/skills",
    ]);
    expect(
      workspaceSkillRelsForVendors(["agents", "cursor", "github"]),
    ).toEqual([".agents/skills", ".cursor/skills"]);
  });
});
