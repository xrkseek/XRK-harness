import { describe, expect, it } from "vitest";
import {
  desktopMediaPermissionCheckHandler,
  desktopMediaPermissionRequestHandler,
  isDesktopMediaPermission,
  shouldGrantDesktopMedia,
} from "../src/media-permissions.js";

describe("desktop media permissions", () => {
  it("recognises the Host ASR capture family", () => {
    expect(isDesktopMediaPermission("media")).toBe(true);
    expect(isDesktopMediaPermission("microphone")).toBe(true);
    expect(isDesktopMediaPermission("notifications")).toBe(false);
  });

  it("grants product shell and loopback Host origins only", () => {
    expect(shouldGrantDesktopMedia("media", "xrk-app://index.html")).toBe(true);
    expect(shouldGrantDesktopMedia("microphone", "http://127.0.0.1:8787/")).toBe(
      true,
    );
    expect(shouldGrantDesktopMedia("media", "https://example.com")).toBe(false);
    // Context-menu Paste uses xrkDesktop.clipboard — not Chromium clipboard-read.
    expect(shouldGrantDesktopMedia("clipboard-read", "xrk-app://")).toBe(false);
  });

  it("wires request and check handlers to the same grant policy", () => {
    let granted: boolean | undefined;
    desktopMediaPermissionRequestHandler(
      null,
      "media",
      (ok) => {
        granted = ok;
      },
      { requestingUrl: "xrk-app://shell" },
    );
    expect(granted).toBe(true);
    expect(
      desktopMediaPermissionCheckHandler(null, "media", "http://localhost:8787/"),
    ).toBe(true);
    expect(
      desktopMediaPermissionCheckHandler(null, "media", "https://evil.example/"),
    ).toBe(false);
  });
});
