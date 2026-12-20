import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveDesktopHarnessHome } from "../src/paths.js";
import {
  productHomePrefPath,
  validateProductHomePath,
  writeProductHomePref,
} from "../src/product-home-pref.js";

/**
 * End-to-end pointer relocate without Electron: validate → write pref →
 * resolveDesktopHarnessHome must pick the new path (env unset).
 */
describe("product-home relocate resolve", () => {
  it("pref wins over development default when env is unset", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "xrk-ph-resolve-"));
    const desktopAppRoot = path.join(tmp, "apps", "desktop");
    const userData = path.join(tmp, "electron-user-data");
    const nextHome = path.join(tmp, "relocated-home");
    try {
      fs.mkdirSync(desktopAppRoot, { recursive: true });
      const checked = validateProductHomePath(nextHome, userData);
      expect(checked.ok).toBe(true);
      if (!checked.ok) return;
      fs.mkdirSync(checked.path, { recursive: true });
      const pref = productHomePrefPath(userData);
      writeProductHomePref(pref, checked.path);

      const resolved = resolveDesktopHarnessHome({
        isPackaged: false,
        desktopAppRoot,
        env: {},
        productHomePref: checked.path,
      });
      expect(resolved).toBe(checked.path);

      // Clearing pref falls back to isolated development home.
      writeProductHomePref(pref, null);
      const fallback = resolveDesktopHarnessHome({
        isPackaged: false,
        desktopAppRoot,
        env: {},
      });
      expect(fallback).toBe(
        path.join(desktopAppRoot, ".desktop-build", "development", "home"),
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("env XRK_HOME still beats a saved pref", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "xrk-ph-env-"));
    const desktopAppRoot = path.join(tmp, "apps", "desktop");
    const envHome = path.join(tmp, "env-home");
    const prefHome = path.join(tmp, "pref-home");
    try {
      fs.mkdirSync(desktopAppRoot, { recursive: true });
      const resolved = resolveDesktopHarnessHome({
        isPackaged: true,
        desktopAppRoot,
        env: { XRK_HOME: envHome },
        productHomePref: prefHome,
      });
      expect(resolved).toBe(path.resolve(envHome));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
