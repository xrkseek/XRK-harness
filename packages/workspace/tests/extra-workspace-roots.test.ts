import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  coalesceExtraStandingRoots,
  collectEcosystemInstructions,
  computeInjectFingerprint,
  createInjectBudget,
  normalizeExtraStandingRoot,
  normalizeExtraWorkspaceRoot,
  resolveExtraStandingRoots,
  resolveExtraWorkspaceRoots,
  standingCatalogSkillDirCandidates,
} from "../src/index.js";

describe("normalizeExtraWorkspaceRoot", () => {
  it("accepts relative roots like .xrkk", () => {
    expect(normalizeExtraWorkspaceRoot(".xrkk")).toBe(".xrkk");
    expect(normalizeExtraWorkspaceRoot("./.xrkk/")).toBe(".xrkk");
    expect(normalizeExtraWorkspaceRoot("team\\overlay")).toBe("team/overlay");
  });

  it("rejects absolute, reserved, and parent paths", () => {
    expect(normalizeExtraWorkspaceRoot(".xrk")).toBeUndefined();
    expect(normalizeExtraWorkspaceRoot("..")).toBeUndefined();
    expect(normalizeExtraWorkspaceRoot("../x")).toBeUndefined();
    expect(normalizeExtraWorkspaceRoot("/abs")).toBeUndefined();
    expect(normalizeExtraWorkspaceRoot("C:\\abs")).toBeUndefined();
    expect(normalizeExtraWorkspaceRoot("~/.xrk")).toBeUndefined();
  });

  it("dedupes resolveExtraWorkspaceRoots", () => {
    expect(
      resolveExtraWorkspaceRoots([".xrkk", "../x", ".XRKK", ".xrk", "ok"]),
    ).toEqual([".xrkk", "ok"]);
  });
});

describe("extraStandingRoots (tagged home + workspace)", () => {
  it("normalizes tagged roots and legacy strings", () => {
    expect(normalizeExtraStandingRoot(".xrkk")).toEqual({
      scope: "workspace",
      path: ".xrkk",
    });
    expect(
      normalizeExtraStandingRoot({ scope: "home", path: "Documents/team" }),
    ).toEqual({ scope: "home", path: "Documents/team" });
    expect(
      normalizeExtraStandingRoot({ scope: "home", path: "../x" }),
    ).toBeUndefined();
    expect(
      resolveExtraStandingRoots([
        { scope: "home", path: "a" },
        { scope: "workspace", path: ".xrkk" },
        { scope: "home", path: "A" },
        ".legacy",
      ]),
    ).toEqual([
      { scope: "home", path: "a" },
      { scope: "workspace", path: ".xrkk" },
      { scope: "workspace", path: ".legacy" },
    ]);
  });

  it("coalesces legacy workspace strings after tagged roots", () => {
    expect(
      coalesceExtraStandingRoots({
        extraStandingRoots: [{ scope: "home", path: "Documents/team" }],
        extraWorkspaceRoots: [".xrkk", "Documents/team"],
      }),
    ).toEqual([
      { scope: "home", path: "Documents/team" },
      { scope: "workspace", path: ".xrkk" },
      { scope: "workspace", path: "Documents/team" },
    ]);
  });

  it("relativizes Desktop absolute paths under home", async () => {
    const { relativizeUnderHome, normalizeExtraStandingRoot } = await import(
      "../src/index.js"
    );
    const home = path.join(os.tmpdir(), "xrk-home-rel");
    const desktop = path.join(home, "Desktop", "team");
    expect(relativizeUnderHome(desktop, home)).toBe("Desktop/team");
    expect(relativizeUnderHome("Desktop/team", home)).toBe("Desktop/team");
    expect(relativizeUnderHome("~/Desktop/team", home)).toBe("Desktop/team");
    expect(
      normalizeExtraStandingRoot(
        { scope: "home", path: desktop },
        { homeDir: home },
      ),
    ).toEqual({ scope: "home", path: "Desktop/team" });
    expect(relativizeUnderHome(path.join(os.tmpdir(), "elsewhere"), home)).toBeUndefined();
  });
});

describe("extraWorkspaceRoots inject + skills", () => {
  let tmp: string | undefined;

  afterEach(async () => {
    if (tmp) await fs.rm(tmp, { recursive: true, force: true });
    tmp = undefined;
  });

  it("injects AGENTS from an extra root after .xrk", async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "xrk-extra-root-"));
    const product = path.join(tmp, ".xrk");
    const extra = path.join(tmp, ".xrkk");
    await fs.mkdir(product, { recursive: true });
    await fs.mkdir(extra, { recursive: true });
    await fs.writeFile(path.join(product, "AGENTS.md"), "from-xrk\n", "utf8");
    await fs.writeFile(path.join(extra, "AGENTS.md"), "from-xrkk\n", "utf8");

    const sections = await collectEcosystemInstructions({
      root: tmp,
      productDir: product,
      budget: createInjectBudget(32_000),
      homeVendors: [],
      workspaceVendors: [],
      extraWorkspaceRoots: [".xrkk"],
      audience: "user",
      injectProfile: "company",
      includeUserHome: false,
    });
    const bodies = sections.map((s) => s.body);
    const paths = sections.map((s) => s.path);
    expect(paths.some((p) => p.includes(".xrkk"))).toBe(true);
    expect(bodies.join("\n")).toContain("from-xrkk");
    const xrkIdx = paths.findIndex((p) => p.includes(".xrk/") && p.endsWith("AGENTS.md"));
    const xrkkIdx = paths.findIndex((p) => p.includes(".xrkk/") && p.endsWith("AGENTS.md"));
    expect(xrkIdx).toBeGreaterThanOrEqual(0);
    expect(xrkkIdx).toBeGreaterThan(xrkIdx);
  });

  it("lists skills under extra roots", () => {
    const dirs = standingCatalogSkillDirCandidates({
      workspaceRoot: "/ws",
      productDir: "/ws/.xrk",
      homeVendors: [],
      workspaceVendors: [],
      includeUserHome: false,
      extraWorkspaceRoots: [".xrkk"],
    });
    expect(dirs.some((d) => d.replace(/\\/g, "/").endsWith("/.xrkk/skills"))).toBe(
      true,
    );
  });

  it("injects home-scoped extraStandingRoots under OS home", async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "xrk-extra-home-"));
    const fakeHome = path.join(tmp, "home");
    const product = path.join(tmp, "ws", ".xrk");
    const homeExtra = path.join(fakeHome, "Documents", "team");
    await fs.mkdir(product, { recursive: true });
    await fs.mkdir(homeExtra, { recursive: true });
    await fs.writeFile(
      path.join(homeExtra, "AGENTS.md"),
      "from-home-extra\n",
      "utf8",
    );

    const sections = await collectEcosystemInstructions({
      root: path.join(tmp, "ws"),
      productDir: product,
      homeDir: fakeHome,
      budget: createInjectBudget(32_000),
      homeVendors: [],
      workspaceVendors: [],
      extraStandingRoots: [{ scope: "home", path: "Documents/team" }],
      audience: "user",
      injectProfile: "company",
      includeUserHome: true,
    });
    expect(sections.map((s) => s.body).join("\n")).toContain("from-home-extra");
    expect(
      sections.some((s) => s.path.includes("Documents/team")),
    ).toBe(true);

    const dirs = standingCatalogSkillDirCandidates({
      workspaceRoot: path.join(tmp, "ws"),
      productDir: product,
      homeDir: fakeHome,
      homeVendors: [],
      workspaceVendors: [],
      includeUserHome: true,
      extraStandingRoots: [{ scope: "home", path: "Documents/team" }],
    });
    expect(
      dirs.some((d) =>
        d.replace(/\\/g, "/").endsWith("/Documents/team/skills"),
      ),
    ).toBe(true);
  });

  it("changes inject fingerprint when an extra root file changes", async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "xrk-extra-fp-"));
    const product = path.join(tmp, ".xrk");
    const extra = path.join(tmp, ".xrkk");
    await fs.mkdir(product, { recursive: true });
    await fs.mkdir(extra, { recursive: true });
    await fs.writeFile(path.join(extra, "AGENTS.md"), "v1\n", "utf8");
    const before = await computeInjectFingerprint({
      root: tmp,
      productDir: product,
      homeVendors: [],
      workspaceVendors: [],
      includeUserHome: false,
      skillCatalog: false,
      extraWorkspaceRoots: [".xrkk"],
    });
    await fs.writeFile(path.join(extra, "AGENTS.md"), "v2\n", "utf8");
    const after = await computeInjectFingerprint({
      root: tmp,
      productDir: product,
      homeVendors: [],
      workspaceVendors: [],
      includeUserHome: false,
      skillCatalog: false,
      extraWorkspaceRoots: [".xrkk"],
    });
    expect(after).not.toBe(before);
  });
});
