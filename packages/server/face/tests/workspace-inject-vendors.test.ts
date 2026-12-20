import { describe, expect, it } from "vitest";
import {
  migrateWorkspaceInjectLegacyVendors,
  readWorkspaceInjectConvention,
} from "../src/workspace-inject-settings.js";
import { mergeLayers } from "../src/settings-layers.js";

describe("migrateWorkspaceInjectLegacyVendors", () => {
  it("rewrites homeConvention false into an empty homeVendors array", () => {
    const user: Record<string, unknown> = { homeConvention: false };
    expect(migrateWorkspaceInjectLegacyVendors(user)).toBe(true);
    expect(user).toEqual({ homeVendors: [] });
  });

  it("strips legacy booleans when arrays already exist", () => {
    const user: Record<string, unknown> = {
      homeVendors: ["agents"],
      homeConvention: true,
      workspaceConvention: false,
    };
    expect(migrateWorkspaceInjectLegacyVendors(user)).toBe(true);
    expect(user).toEqual({
      homeVendors: ["agents"],
      workspaceVendors: [],
    });
  });
});

describe("readWorkspaceInjectConvention", () => {
  it("ignores Face base defaults when user omitted vendors", () => {
    const base = {
      injectMaxChars: 32_000,
      homeVendors: ["agents", "claude", "codex"],
      workspaceVendors: ["agents", "claude", "codex", "cursor", "github"],
    };
    const user = {};
    const namespaces = {
      view() {
        return {
          value: mergeLayers(base, user),
          user,
        };
      },
    };
    expect(readWorkspaceInjectConvention(namespaces)).toEqual({
      homeVendors: ["agents", "claude", "codex"],
      workspaceVendors: ["agents", "claude", "codex", "cursor", "github"],
      extraStandingRoots: [],
      extraWorkspaceRoots: [],
      maxChars: 32_000,
    });
  });

  it("honors user empty arrays even when base is full", () => {
    const base = {
      homeVendors: ["agents", "claude", "codex"],
      workspaceVendors: ["agents", "claude", "codex", "cursor", "github"],
    };
    const user = { homeVendors: [], workspaceVendors: [] };
    const namespaces = {
      view() {
        return {
          value: mergeLayers(base, user),
          user,
        };
      },
    };
    expect(readWorkspaceInjectConvention(namespaces)).toEqual({
      homeVendors: [],
      workspaceVendors: [],
      extraStandingRoots: [],
      extraWorkspaceRoots: [],
    });
  });

  it("reads validated extraWorkspaceRoots from the user layer", () => {
    const base = { extraWorkspaceRoots: [] as string[] };
    const user = { extraWorkspaceRoots: [".xrkk", "../evil", ".xrk", ".xrkk"] };
    const namespaces = {
      view() {
        return {
          value: mergeLayers(base, user),
          user,
        };
      },
    };
    const convention = readWorkspaceInjectConvention(namespaces);
    expect(convention.extraWorkspaceRoots).toEqual([".xrkk"]);
    expect(convention.extraStandingRoots).toEqual([
      { scope: "workspace", path: ".xrkk" },
    ]);
  });

  it("reads tagged extraStandingRoots (home + workspace)", () => {
    const base = { extraStandingRoots: [] as unknown[] };
    const user = {
      extraStandingRoots: [
        { scope: "home", path: "Documents/team" },
        { scope: "workspace", path: ".xrkk" },
        { scope: "workspace", path: "../evil" },
        { scope: "nope", path: "x" },
      ],
    };
    const namespaces = {
      view() {
        return {
          value: mergeLayers(base, user),
          user,
        };
      },
    };
    const convention = readWorkspaceInjectConvention(namespaces);
    expect(convention.extraStandingRoots).toEqual([
      { scope: "home", path: "Documents/team" },
      { scope: "workspace", path: ".xrkk" },
    ]);
    expect(convention.extraWorkspaceRoots).toEqual([".xrkk"]);
  });

  it("migrates legacy extraWorkspaceRoots into tagged standing roots", () => {
    const user: Record<string, unknown> = {
      extraWorkspaceRoots: [".xrkk", ".xrkk"],
    };
    expect(migrateWorkspaceInjectLegacyVendors(user)).toBe(true);
    expect(user).toEqual({
      extraStandingRoots: [{ scope: "workspace", path: ".xrkk" }],
    });
  });

  it("does not let base full list mask unmigrated homeConvention false", () => {
    const base = {
      homeVendors: ["agents", "claude", "codex"],
    };
    const user = { homeConvention: false };
    const namespaces = {
      view() {
        return {
          value: mergeLayers(base, user),
          user,
        };
      },
    };
    expect(readWorkspaceInjectConvention(namespaces).homeVendors).toEqual([]);
  });
});
