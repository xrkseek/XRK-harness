import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  expandProductHomeInput,
  productHomePrefPath,
  readProductHomePref,
  validateProductHomePath,
  writeProductHomePref,
} from "../src/product-home-pref.js";

describe("product-home-pref", () => {
  it("round-trips an absolute path under Electron userData", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "xrk-product-home-"));
    try {
      const pref = productHomePrefPath(tmp);
      const home = path.join(tmp, "my-xrk-home");
      writeProductHomePref(pref, home);
      expect(readProductHomePref(pref)).toBe(path.resolve(home));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("clears by deleting the pref file", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "xrk-product-home-"));
    try {
      const pref = productHomePrefPath(tmp);
      writeProductHomePref(pref, path.join(tmp, "home"));
      writeProductHomePref(pref, null);
      expect(readProductHomePref(pref)).toBeUndefined();
      expect(fs.existsSync(pref)).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("ignores relative paths left in a corrupt pref file", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "xrk-product-home-"));
    try {
      const pref = productHomePrefPath(tmp);
      fs.mkdirSync(path.dirname(pref), { recursive: true });
      fs.writeFileSync(pref, `${JSON.stringify({ path: "relative-home" }, null, 2)}\n`);
      expect(readProductHomePref(pref)).toBeUndefined();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("validateProductHomePath", () => {
  it("accepts an absolute dedicated directory", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "xrk-product-home-"));
    const userData = path.join(tmp, "electron-user-data");
    const home = path.join(tmp, "homes", "alpha");
    try {
      const checked = validateProductHomePath(home, userData);
      expect(checked).toEqual({ ok: true, path: path.resolve(home) });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("expands ~/ under the OS home", () => {
    const userData = path.join(os.tmpdir(), "xrk-electron-ud-unused");
    const checked = validateProductHomePath("~/xrk-validate-home-probe", userData);
    expect(checked.ok).toBe(true);
    if (checked.ok) {
      expect(checked.path).toBe(path.join(os.homedir(), "xrk-validate-home-probe"));
    }
  });

  it("rejects relative, root, empty, null bytes, and userData nesting", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "xrk-product-home-"));
    const userData = path.join(tmp, "electron-user-data");
    try {
      expect(validateProductHomePath("", userData)).toEqual({
        ok: false,
        error: "empty",
      });
      expect(validateProductHomePath("relative", userData)).toEqual({
        ok: false,
        error: "relative",
      });
      const root = path.parse(tmp).root;
      expect(validateProductHomePath(root, userData)).toEqual({
        ok: false,
        error: "root",
      });
      expect(
        validateProductHomePath(`${path.join(tmp, "home")}\0x`, userData),
      ).toEqual({
        ok: false,
        error: "invalid",
      });
      expect(validateProductHomePath(userData, userData)).toEqual({
        ok: false,
        error: "user-data",
      });
      expect(
        validateProductHomePath(path.join(userData, "nested-home"), userData),
      ).toEqual({
        ok: false,
        error: "user-data",
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects an existing non-directory path", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "xrk-product-home-"));
    const userData = path.join(tmp, "electron-user-data");
    const filePath = path.join(tmp, "not-a-dir");
    try {
      fs.writeFileSync(filePath, "x");
      expect(validateProductHomePath(filePath, userData)).toEqual({
        ok: false,
        error: "not-directory",
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("expandProductHomeInput", () => {
  it("expands ~ and ~/…", () => {
    expect(expandProductHomeInput("~")).toBe(os.homedir());
    expect(expandProductHomeInput("~/a/b")).toBe(path.join(os.homedir(), "a", "b"));
  });
});
