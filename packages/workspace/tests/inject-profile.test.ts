import { describe, expect, it } from "vitest";
import {
  injectProfilePolicy,
  parseInjectProfileId,
  resolveInjectProfile,
} from "../src/inject-profile.js";

describe("InjectProfile", () => {
  it("maps legacy audience to seat", () => {
    expect(resolveInjectProfile({ audience: "subagent" })).toBe("seat");
    expect(resolveInjectProfile({ audience: "minimal" })).toBe("seat");
    expect(resolveInjectProfile({})).toBe("company");
  });

  it("explicit profile wins over audience", () => {
    expect(
      resolveInjectProfile({
        injectProfile: "sandbox-zero",
        audience: "user",
      }),
    ).toBe("sandbox-zero");
  });

  it("sandbox profiles are independent companies; zero skips home convention", () => {
    for (const id of ["sandbox-thin", "sandbox-zero"] as const) {
      const p = injectProfilePolicy(id);
      expect(p.homeProductStanding).toBe(false);
      expect(p.managerLedger).toBe(false);
      expect(p.workspaceConvention).toBe(true);
      expect(p.cursorRules).toBe(true);
      expect(p.workspaceProductStanding).toBe(true);
      expect(p.rootAgents).toBe(true);
    }
    expect(injectProfilePolicy("sandbox-thin").homeConvention).toBe(true);
    expect(injectProfilePolicy("sandbox-thin").skillCatalog).toBe(true);
    expect(injectProfilePolicy("sandbox-zero").homeConvention).toBe(false);
    expect(injectProfilePolicy("sandbox-zero").skillCatalog).toBe(false);
  });

  it("seat drops company encyclopedia but keeps workspace handbook", () => {
    const p = injectProfilePolicy("seat");
    expect(p.homeProductStanding).toBe(false);
    expect(p.homeConvention).toBe(false);
    expect(p.cursorRules).toBe(false);
    expect(p.workspaceProductStanding).toBe(true);
    expect(p.skillCatalog).toBe(true);
  });

  it("parse falls back", () => {
    expect(parseInjectProfileId("nope")).toBe("company");
    expect(parseInjectProfileId("sandbox-thin")).toBe("sandbox-thin");
  });
});
