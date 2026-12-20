import { describe, expect, it } from "vitest";
import {
  escalateOnlyRejectReason,
  isEscalateOnlyPresetChange,
} from "../src/preset-escalate.js";

describe("escalate-only preset", () => {
  it("allows PI → Shell → Harness", () => {
    expect(isEscalateOnlyPresetChange("minimal", "shell")).toBe(true);
    expect(isEscalateOnlyPresetChange("shell", "frugal")).toBe(true);
    expect(isEscalateOnlyPresetChange("frugal", "harness")).toBe(true);
    expect(isEscalateOnlyPresetChange("minimal", "harness")).toBe(true);
    expect(isEscalateOnlyPresetChange("shallow", "shallow")).toBe(true);
  });

  it("rejects downgrade", () => {
    expect(isEscalateOnlyPresetChange("harness", "minimal")).toBe(false);
    expect(escalateOnlyRejectReason("harness", "shell")).toMatch(/escalate-only/);
  });

  it("rejects workspace-locked badges", () => {
    expect(isEscalateOnlyPresetChange("minimal", "im")).toBe(false);
    expect(escalateOnlyRejectReason("im", "harness")).toMatch(/workspace-locked/);
  });
});
