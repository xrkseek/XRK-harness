import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildOverlayEnableArgs,
  DEFAULT_CURSOR_OVERLAY_STYLE,
} from "../src/session-scope.js";
import { ensureAgentDesktopOverlayImage } from "../src/resolve-cli.js";

describe("buildOverlayEnableArgs", () => {
  it("applies modest product defaults including xrkh label", () => {
    const args = buildOverlayEnableArgs();
    expect(args.slice(0, 2)).toEqual(["cursor-overlay", "enable"]);
    expect(args).toContain("--size");
    expect(args).toContain(String(DEFAULT_CURSOR_OVERLAY_STYLE.size));
    expect(args).toContain("--accent");
    expect(args).toContain(DEFAULT_CURSOR_OVERLAY_STYLE.accent);
    expect(args).toContain("--travel-ms");
    expect(args).toContain(DEFAULT_CURSOR_OVERLAY_STYLE.travelMs);
    expect(args).toContain("--label");
    expect(args).toContain("xrkh");
  });

  it("accepts a bare label string", () => {
    const args = buildOverlayEnableArgs("open chat");
    expect(args).toContain("--label");
    expect(args).toContain("open chat");
    expect(args).toContain("--size");
  });

  it("clamps oversized multipliers", () => {
    const args = buildOverlayEnableArgs({ size: 9, label: "x" });
    const sizeIdx = args.indexOf("--size");
    expect(args[sizeIdx + 1]).toBe("4");
  });
});

describe("buildSessionStartArgs", () => {
  it("sanitizes session name and never passes --cursor", async () => {
    const { buildSessionStartArgs } = await import("../src/session-scope.js");
    const args = buildSessionStartArgs({
      sessionName: "chat/abc 1",
      agentId: "chat/abc 1",
      cursorOverlay: true,
    });
    expect(args).toEqual(["session", "start", "--name", "chat_abc_1"]);
    expect(args).not.toContain("--cursor");
    expect(args).not.toContain("--multi-agent");
  });

  it("adds --multi-agent only when explicitly requested", async () => {
    const { buildSessionStartArgs } = await import("../src/session-scope.js");
    const args = buildSessionStartArgs({
      sessionName: "shared",
      multiAgent: true,
      cursorOverlay: true,
    });
    expect(args).toContain("--multi-agent");
    expect(args).not.toContain("--cursor");
  });
});

describe("ensureAgentDesktopOverlayImage", () => {
  const temps: string[] = [];
  afterEach(() => {
    for (const dir of temps) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
    temps.length = 0;
  });

  it("materializes agent-desktop.exe from win32-suffixed image on Windows", () => {
    if (process.platform !== "win32") return;
    const dir = mkdtempSync(path.join(os.tmpdir(), "xrk-ad-bin-"));
    temps.push(dir);
    const src = path.join(dir, "agent-desktop-win32-x64.exe");
    writeFileSync(src, "fake-agent-desktop-bytes");
    const resolved = ensureAgentDesktopOverlayImage(src);
    expect(path.basename(resolved)).toBe("agent-desktop.exe");
    expect(resolved).toBe(path.join(dir, "agent-desktop.exe"));
    // Idempotent when already up to date
    copyFileSync(src, resolved);
    expect(ensureAgentDesktopOverlayImage(src)).toBe(resolved);
  });

  it("leaves a stem-correct path unchanged", () => {
    if (process.platform !== "win32") return;
    const dir = mkdtempSync(path.join(os.tmpdir(), "xrk-ad-bin-"));
    temps.push(dir);
    mkdirSync(dir, { recursive: true });
    const exe = path.join(dir, "agent-desktop.exe");
    writeFileSync(exe, "ok");
    expect(ensureAgentDesktopOverlayImage(exe)).toBe(exe);
  });
});
