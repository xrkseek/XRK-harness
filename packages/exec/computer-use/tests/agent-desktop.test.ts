import { describe, expect, it } from "vitest";
import {
  createAgentDesktopProvider,
  runAgentDesktop,
} from "../src/agent-desktop.js";

/** Unit tests mock CLI argv; disable durable session so mocks need not handle `session start`. */
const testOpts = { enableSession: false as const, cursorOverlay: false as const };

describe("createAgentDesktopProvider", () => {
  it("parses list-windows array data (v1.x)", async () => {
    const svc = createAgentDesktopProvider({
      ...testOpts,
      async run(args) {
        if (args[0] === "list-windows") {
          return {
            stdout: JSON.stringify({
              version: "2.6",
              ok: true,
              command: "list-windows",
              data: [
                {
                  title: "Notepad",
                  pid: 42,
                  app_name: "notepad.exe",
                },
              ],
            }),
            stderr: "",
          };
        }
        throw new Error(`unexpected ${args.join(" ")}`);
      },
    });
    const windows = await svc.listWindows();
    expect(windows).toEqual([
      { title: "Notepad", pid: 42, app: "notepad.exe" },
    ]);
  });

  it("keeps snapshot-qualified refs and clicks them", async () => {
    const calls: string[][] = [];
    const svc = createAgentDesktopProvider({
      ...testOpts,
      async run(args) {
        calls.push([...args]);
        if (args[0] === "snapshot") {
          return {
            stdout: JSON.stringify({
              ok: true,
              command: "snapshot",
              data: {
                app: "Demo",
                snapshot_id: "s1",
                tree: {
                  children: [
                    {
                      role: "button",
                      name: "OK",
                      ref_id: "@s1:e1",
                      bounds: { x: 1, y: 2, width: 3, height: 4 },
                    },
                  ],
                },
              },
            }),
            stderr: "",
          };
        }
        if (args[0] === "click") {
          return {
            stdout: JSON.stringify({ ok: true, command: "click", data: {} }),
            stderr: "",
          };
        }
        throw new Error(`unexpected ${args.join(" ")}`);
      },
    });
    const snap = await svc.capture({ mode: "ax" });
    expect(snap.elements[0]?.elementToken).toBe("@s1:e1");
    expect(snap.elements[0]?.bounds).toEqual({
      x: 1,
      y: 2,
      width: 3,
      height: 4,
    });
    await svc.act({ action: "click", element: 1 });
    expect(calls.some((c) => c[0] === "click" && c[1] === "@s1:e1")).toBe(
      true,
    );
  });

  it("decodes screenshot data.data base64 for vision", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const svc = createAgentDesktopProvider({
      ...testOpts,
      async run(args) {
        if (args[0] === "snapshot") {
          return {
            stdout: JSON.stringify({
              ok: true,
              data: { app: "Demo", snapshot_id: "s1", tree: { children: [] } },
            }),
            stderr: "",
          };
        }
        if (args[0] === "screenshot") {
          return {
            stdout: JSON.stringify({
              ok: true,
              data: {
                data: png.toString("base64"),
                format: "png",
                width: 1,
                height: 1,
              },
            }),
            stderr: "",
          };
        }
        throw new Error(`unexpected ${args.join(" ")}`);
      },
    });
    const snap = await svc.capture({ mode: "vision" });
    expect(snap.screenshotPng).toEqual(Uint8Array.from(png));
  });
});

describe("runAgentDesktop", () => {
  it("surfaces ok=false envelopes with STALE_REF hint", async () => {
    await expect(
      runAgentDesktop(["click", "@s1:e1"], {
        async run() {
          return {
            stdout: JSON.stringify({
              ok: false,
              error: { code: "STALE_REF", message: "ref gone" },
            }),
            stderr: "",
          };
        },
      }),
    ).rejects.toMatchObject({
      message: /ref gone.*Capture again/i,
      code: "COMPUTER_USE_STALE_ELEMENT",
    });
  });

  it("surfaces POLICY_DENIED focus-steal with headed hint", async () => {
    await expect(
      runAgentDesktop(["focus-window", "--app", "Weixin.exe"], {
        async run() {
          return {
            stdout: JSON.stringify({
              ok: false,
              command: "focus-window",
              error: {
                code: "POLICY_DENIED",
                message:
                  "focus-window takes key focus or raises a window, which the interaction policy does not allow",
              },
            }),
            stderr: "",
          };
        },
      }),
    ).rejects.toMatchObject({
      message: /headed delivery|focus_window/i,
      code: "COMPUTER_USE_BACKEND",
    });
  });

  it("hints exact app= when process identity missing", async () => {
    await expect(
      runAgentDesktop(["snapshot", "--app", "微信"], {
        async run() {
          return {
            stdout: JSON.stringify({
              ok: false,
              error: {
                code: "TARGET_NOT_FOUND",
                message: "Application '微信' was not found with exact process identity",
              },
            }),
            stderr: "",
          };
        },
      }),
    ).rejects.toMatchObject({
      message: /Weixin\.exe|exact app=/i,
      code: "COMPUTER_USE_BACKEND",
    });
  });

  it("surfaces SESSION_ENDED marker for Host retry", async () => {
    await expect(
      runAgentDesktop(["list-windows"], {
        async run() {
          return {
            stdout: JSON.stringify({
              ok: false,
              error: {
                code: "SESSION_ENDED",
                message: "session token invalid",
              },
            }),
            stderr: "",
          };
        },
      }),
    ).rejects.toMatchObject({
      message: /SESSION_ENDED/i,
      code: "COMPUTER_USE_BACKEND",
    });
  });
});

describe("agent-desktop headed + clipboard", () => {
  it("rejects coordinate click without headed=true", async () => {
    const svc = createAgentDesktopProvider({
      ...testOpts,
      async run() {
        throw new Error("should not run CLI");
      },
    });
    await expect(
      svc.act({ action: "click", coordinate: [10, 20] }),
    ).rejects.toMatchObject({ code: "COMPUTER_USE_BAD_ARGS" });
  });

  it("uses clipboard-set + ctrl+v for CJK type", async () => {
    const calls: string[][] = [];
    const svc = createAgentDesktopProvider({
      ...testOpts,
      async run(args) {
        calls.push([...args]);
        if (args[0] === "snapshot") {
          return {
            stdout: JSON.stringify({
              ok: true,
              data: {
                app: "Demo",
                snapshot_id: "s1",
                tree: {
                  children: [
                    { role: "textbox", name: "In", ref_id: "@s1:e1" },
                  ],
                },
              },
            }),
            stderr: "",
          };
        }
        return {
          stdout: JSON.stringify({ ok: true, command: args[0], data: {} }),
          stderr: "",
        };
      },
    });
    await svc.capture({ mode: "ax" });
    const result = await svc.act({ action: "type", element: 1, text: "测试" });
    expect(result.message).toContain("clipboard");
    const clipCall = calls.find((c) => c.includes("clipboard-set"));
    expect(clipCall).toContain("--headed");
    expect(clipCall).toContain("测试");
    expect(clipCall).not.toContain("--app");
    const paste = calls.find(
      (c) => c.includes("press") && c.includes("ctrl+v"),
    );
    expect(paste).toBeTruthy();
    expect(paste).toContain("--app");
  });

  it("type without element pastes into focused app (hollow path)", async () => {
    const calls: string[][] = [];
    const svc = createAgentDesktopProvider({
      ...testOpts,
      async run(args) {
        calls.push([...args]);
        if (args[0] === "focus-window" || args.includes("focus-window")) {
          return {
            stdout: JSON.stringify({ ok: true, data: {} }),
            stderr: "",
          };
        }
        if (args[0] === "list-windows") {
          return {
            stdout: JSON.stringify({
              ok: true,
              data: [{ title: "微信", app: "Weixin.exe", pid: 1 }],
            }),
            stderr: "",
          };
        }
        return {
          stdout: JSON.stringify({ ok: true, command: args[0], data: {} }),
          stderr: "",
        };
      },
    });
    await svc.act({ action: "focus_window", app: "Weixin.exe" });
    const typed = await svc.act({
      action: "type",
      text: "【XRK测试】无需回复",
    });
    expect(typed.ok).toBe(true);
    expect(typed.message).toMatch(/focused-clipboard|clipboard/i);
    const clip = calls.find((c) => c.includes("clipboard-set"));
    expect(clip).toContain("--headed");
    expect(clip).toContain("【XRK测试】无需回复");
    const paste = calls.find(
      (c) => c.includes("press") && c.includes("ctrl+v"),
    );
    expect(paste).toBeTruthy();
    expect(paste).toContain("Weixin.exe");
  });

  it("CJK title focus remembers process app for later paste", async () => {
    const calls: string[][] = [];
    const svc = createAgentDesktopProvider({
      ...testOpts,
      async run(args) {
        calls.push([...args]);
        if (args.includes("focus-window") && args.includes("--title")) {
          return {
            stdout: JSON.stringify({ ok: true, data: {} }),
            stderr: "",
          };
        }
        if (args[0] === "list-windows") {
          return {
            stdout: JSON.stringify({
              ok: true,
              data: [{ title: "微信", app: "Weixin.exe", pid: 9 }],
            }),
            stderr: "",
          };
        }
        return {
          stdout: JSON.stringify({ ok: true, command: args[0], data: {} }),
          stderr: "",
        };
      },
    });
    const focused = await svc.act({ action: "focus_window", app: "微信" });
    expect(focused.message).toMatch(/Weixin\.exe/);
    await svc.act({ action: "type", text: "hi" });
    const paste = calls.find(
      (c) => c.includes("press") && c.includes("ctrl+v"),
    );
    expect(paste).toContain("Weixin.exe");
  });

  it("notes hollow AX trees and does not enable presentation cursor", async () => {
    const calls: string[][] = [];
    const svc = createAgentDesktopProvider({
      enableSession: true,
      cursorOverlay: true,
      async run(args) {
        calls.push([...args]);
        if (args[0] === "session" && args[1] === "start") {
          return {
            stdout: JSON.stringify({
              ok: true,
              data: { session_id: "sess-hollow" },
            }),
            stderr: "",
          };
        }
        if (args.includes("cursor-overlay")) {
          return {
            stdout: JSON.stringify({ ok: true, data: { rendered: true } }),
            stderr: "",
          };
        }
        if (args.includes("snapshot")) {
          return {
            stdout: JSON.stringify({
              ok: true,
              data: {
                app: "Weixin",
                snapshot_id: "s1",
                tree: {
                  children: [
                    { role: "pane", name: "Weixin", ref_id: "@s1:e1" },
                    { role: "pane", name: "Sub", ref_id: "@s1:e2" },
                  ],
                },
              },
            }),
            stderr: "",
          };
        }
        throw new Error(`unexpected ${args.join(" ")}`);
      },
    });
    const snap = await svc.capture({ mode: "ax" });
    expect(snap.note).toMatch(/hollow/i);
    expect(snap.note).toMatch(/keyboard first/i);
    expect(snap.note).toMatch(/presentation cursor off/i);
    expect(
      calls.some((c) => c.includes("cursor-overlay") && c.includes("enable")),
    ).toBe(false);
  });

  it("clipboard_set uses --headed (not --app); key still needs app", async () => {
    const calls: string[][] = [];
    const svc = createAgentDesktopProvider({
      ...testOpts,
      async run(args) {
        calls.push([...args]);
        return {
          stdout: JSON.stringify({ ok: true, command: args[0], data: {} }),
          stderr: "",
        };
      },
    });
    const set = await svc.act({ action: "clipboard_set", text: "hi" });
    expect(set.ok).toBe(true);
    const clipCall = calls.find((c) => c.includes("clipboard-set"));
    expect(clipCall).toBeTruthy();
    expect(clipCall).toContain("--headed");
    expect(clipCall).not.toContain("--app");
    expect(clipCall).toContain("hi");
    await expect(
      svc.act({ action: "key", keys: "Enter" }),
    ).rejects.toMatchObject({ code: "COMPUTER_USE_BAD_ARGS" });
  });

  it("find maps matches into act indices", async () => {
    const calls: string[][] = [];
    const svc = createAgentDesktopProvider({
      ...testOpts,
      async run(args) {
        calls.push([...args]);
        if (args[0] === "find") {
          return {
            stdout: JSON.stringify({
              ok: true,
              data: {
                snapshot_id: "sx",
                total_matches: 2,
                truncated: false,
                matches: [
                  {
                    role: "button",
                    name: "Send",
                    ref_id: "@sx:e9",
                  },
                  {
                    role: "button",
                    name: "Cancel",
                    ref_id: "@sx:e10",
                  },
                ],
              },
            }),
            stderr: "",
          };
        }
        if (args[0] === "click") {
          return {
            stdout: JSON.stringify({ ok: true, data: {} }),
            stderr: "",
          };
        }
        throw new Error(`unexpected ${args.join(" ")}`);
      },
    });
    const snap = await svc.find!({ role: "button", name: "Send", limit: 5 });
    expect(snap.elements).toHaveLength(2);
    expect(snap.elements[0]?.index).toBe(1);
    expect(snap.elements[0]?.elementToken).toBe("@sx:e9");
    expect(snap.note).toMatch(/find/i);
    expect(calls[0]?.[0]).toBe("find");
    expect(calls[0]).toContain("--role");
    expect(calls[0]).toContain("button");
    const clicked = await svc.act({ action: "click", element: 1 });
    expect(clicked.ok).toBe(true);
    expect(calls.some((c) => c[0] === "click" && c[1] === "@sx:e9")).toBe(true);
  });

  it("starts a CLI session without --cursor; paints xrkh only after rich AX", async () => {
    const calls: string[][] = [];
    const svc = createAgentDesktopProvider({
      enableSession: true,
      cursorOverlay: true,
      async run(args) {
        calls.push([...args]);
        if (args[0] === "session" && args[1] === "start") {
          expect(args).not.toContain("--cursor");
          return {
            stdout: JSON.stringify({
              ok: true,
              data: { session_id: "sess-test-1" },
            }),
            stderr: "",
          };
        }
        if (args.includes("cursor-overlay") && args.includes("enable")) {
          return {
            stdout: JSON.stringify({
              ok: true,
              data: { rendered: true },
            }),
            stderr: "",
          };
        }
        if (args.includes("list-windows") || args[0] === "list-windows") {
          return {
            stdout: JSON.stringify({ ok: true, data: [] }),
            stderr: "",
          };
        }
        if (args.includes("snapshot")) {
          return {
            stdout: JSON.stringify({
              ok: true,
              data: {
                app: "Notepad",
                snapshot_id: "sn",
                tree: {
                  children: [
                    { role: "textfield", name: "Edit", ref_id: "@sn:e1" },
                    { role: "menuitem", name: "File", ref_id: "@sn:e2" },
                    { role: "button", name: "Help", ref_id: "@sn:e3" },
                  ],
                },
              },
            }),
            stderr: "",
          };
        }
        if (args.includes("focus-window") || args[0] === "focus-window") {
          return {
            stdout: JSON.stringify({ ok: true, data: {} }),
            stderr: "",
          };
        }
        throw new Error(`unexpected ${args.join(" ")}`);
      },
    });
    await svc.listWindows();
    expect(calls[0]?.[0]).toBe("session");
    expect(calls[0]).not.toContain("--cursor");
    expect(
      calls.some((c) => c.includes("cursor-overlay") && c.includes("enable")),
    ).toBe(false);

    await svc.capture({ mode: "ax" });
    const overlayCall = calls.find(
      (c) => c.includes("cursor-overlay") && c.includes("enable"),
    );
    expect(overlayCall).toBeTruthy();
    expect(overlayCall).toContain("--size");
    expect(overlayCall).toContain("1.15");
    expect(overlayCall).toContain("--label");
    expect(overlayCall).toContain("xrkh");
    expect(overlayCall?.join(" ")).not.toMatch(/Hey, let's play/i);
    expect(overlayCall).toContain("--session");
    expect(overlayCall).toContain("sess-test-1");

    await svc.act({ action: "focus_window", app: "Notepad" });
    const focusCall = calls.find((c) => c.includes("focus-window"));
    expect(focusCall).toContain("--session");
    expect(focusCall).toContain("--headed");
    expect(focusCall).toContain("Notepad");
    // heal after focus (already on)
    expect(
      calls.filter((c) => c.includes("cursor-overlay") && c.includes("enable"))
        .length,
    ).toBeGreaterThanOrEqual(2);
  });

  it("recovers when a prior CLI session has ended", async () => {
    const calls: string[][] = [];
    let starts = 0;
    const svc = createAgentDesktopProvider({
      enableSession: true,
      cursorOverlay: true,
      async run(args) {
        calls.push([...args]);
        if (args[0] === "session" && args[1] === "start") {
          starts += 1;
          return {
            stdout: JSON.stringify({
              ok: true,
              data: { session_id: `sess-fresh-${starts}` },
            }),
            stderr: "",
          };
        }
        if (args.includes("cursor-overlay") && args.includes("enable")) {
          return {
            stdout: JSON.stringify({ ok: true, data: { rendered: true } }),
            stderr: "",
          };
        }
        if (args.includes("list-windows") || args[0] === "list-windows") {
          if (args.includes("sess-fresh-1") && starts === 1) {
            return {
              stdout: JSON.stringify({
                ok: false,
                error: {
                  code: "SESSION_ENDED",
                  message: "Session 'sess-fresh-1' has ended",
                  disposition: { retry: "safe" },
                },
              }),
              stderr: "",
            };
          }
          return {
            stdout: JSON.stringify({
              ok: true,
              data: [{ title: "Weixin", app_name: "Weixin", id: "w-1" }],
            }),
            stderr: "",
          };
        }
        throw new Error(`unexpected ${args.join(" ")}`);
      },
    });
    const windows = await svc.listWindows();
    expect(starts).toBe(2);
    expect(windows).toHaveLength(1);
    expect(windows[0]?.title).toBe("Weixin");
    expect(
      calls.some(
        (c) => c.includes("list-windows") && c.includes("sess-fresh-2"),
      ),
    ).toBe(true);
  });

  it("recovers SESSION_ENDED by code even when message omits has ended", async () => {
    let starts = 0;
    const svc = createAgentDesktopProvider({
      enableSession: true,
      cursorOverlay: false,
      async run(args) {
        if (args[0] === "session" && args[1] === "start") {
          starts += 1;
          return {
            stdout: JSON.stringify({
              ok: true,
              data: { session_id: `sess-code-${starts}` },
            }),
            stderr: "",
          };
        }
        if (args[0] === "list-windows" || args.includes("list-windows")) {
          if (starts === 1) {
            return {
              stdout: JSON.stringify({
                ok: false,
                error: {
                  code: "SESSION_ENDED",
                  message: "session token invalid",
                },
              }),
              stderr: "",
            };
          }
          return {
            stdout: JSON.stringify({
              ok: true,
              data: [{ title: "Ok", app_name: "Ok", id: "w-2" }],
            }),
            stderr: "",
          };
        }
        throw new Error(`unexpected ${args.join(" ")}`);
      },
    });
    const windows = await svc.listWindows();
    expect(starts).toBe(2);
    expect(windows[0]?.title).toBe("Ok");
  });

  it("close disables cursor-overlay then ends the CLI session", async () => {
    const calls: string[][] = [];
    const svc = createAgentDesktopProvider({
      enableSession: true,
      cursorOverlay: true,
      async run(args) {
        calls.push([...args]);
        if (args[0] === "session" && args[1] === "start") {
          return {
            stdout: JSON.stringify({
              ok: true,
              data: { session_id: "sess-close-1" },
            }),
            stderr: "",
          };
        }
        if (args.includes("list-windows") || args[0] === "list-windows") {
          return {
            stdout: JSON.stringify({ ok: true, data: [] }),
            stderr: "",
          };
        }
        if (args.includes("cursor-overlay") || args[0] === "cursor-overlay") {
          return {
            stdout: JSON.stringify({ ok: true, data: {} }),
            stderr: "",
          };
        }
        if (args.includes("session") && args.includes("end")) {
          return {
            stdout: JSON.stringify({
              ok: true,
              data: { session_id: "sess-close-1" },
            }),
            stderr: "",
          };
        }
        throw new Error(`unexpected ${args.join(" ")}`);
      },
    });
    await svc.listWindows();
    calls.length = 0;
    await svc.close!();
    expect(
      calls.some(
        (c) =>
          c.includes("cursor-overlay") &&
          c.includes("disable") &&
          c.includes("--session") &&
          c.includes("sess-close-1"),
      ),
    ).toBe(true);
    expect(
      calls.some(
        (c) =>
          c.includes("session") &&
          c.includes("end") &&
          c.includes("--session") &&
          c.includes("sess-close-1"),
      ),
    ).toBe(true);
    // Idempotent — no second teardown without a new session.
    calls.length = 0;
    await svc.close!();
    expect(calls).toEqual([]);
  });

  it("maps launch / wait / overlay onto CLI argv", async () => {
    const calls: string[][] = [];
    const svc = createAgentDesktopProvider({
      ...testOpts,
      async run(args) {
        calls.push([...args]);
        return {
          stdout: JSON.stringify({ ok: true, data: {} }),
          stderr: "",
        };
      },
    });
    await svc.act({ action: "launch", app: "notepad.exe", predicate: "activate" });
    expect(
      calls.some(
        (c) =>
          c.includes("launch") &&
          c.includes("--activate") &&
          c.includes("--headed"),
      ),
    ).toBe(true);
    await svc.act({ action: "wait", amount: 200 });
    const waitCall = calls.find((c) => c[0] === "wait");
    expect(waitCall).toBeTruthy();
    expect(waitCall?.[1]).toBe("200");
    expect(waitCall).not.toContain("--time");
    await svc.act({ action: "overlay", label: "sending" });
    expect(
      calls.some(
        (c) =>
          c[0] === "cursor-overlay" &&
          c[1] === "enable" &&
          c.includes("sending"),
      ),
    ).toBe(true);
  });

  it("passes role:text predicate as click --wait-for", async () => {
    const calls: string[][] = [];
    const svc = createAgentDesktopProvider({
      ...testOpts,
      async run(args) {
        calls.push([...args]);
        if (args[0] === "snapshot") {
          return {
            stdout: JSON.stringify({
              ok: true,
              data: {
                app: "Demo",
                snapshot_id: "s1",
                tree: {
                  children: [
                    { role: "button", name: "Send", ref_id: "@s1:e1" },
                  ],
                },
              },
            }),
            stderr: "",
          };
        }
        return {
          stdout: JSON.stringify({ ok: true, data: {} }),
          stderr: "",
        };
      },
    });
    await svc.capture({ mode: "ax" });
    await svc.act({
      action: "click",
      element: 1,
      predicate: "button:Send",
      timeoutMs: 4000,
    });
    const clickCall = calls.find((c) => c[0] === "click");
    expect(clickCall).toEqual([
      "click",
      "@s1:e1",
      "--wait-for",
      "button:Send",
      "--wait-timeout",
      "4000",
    ]);
  });

  it("uses --property for get/is and correct window/drag flags", async () => {
    const calls: string[][] = [];
    const svc = createAgentDesktopProvider({
      ...testOpts,
      async run(args) {
        calls.push([...args]);
        if (args[0] === "snapshot") {
          return {
            stdout: JSON.stringify({
              ok: true,
              data: {
                app: "Demo",
                snapshot_id: "s1",
                tree: {
                  children: [
                    { role: "button", name: "A", ref_id: "@s1:e1" },
                    { role: "button", name: "B", ref_id: "@s1:e2" },
                  ],
                },
              },
            }),
            stderr: "",
          };
        }
        return {
          stdout: JSON.stringify({ ok: true, data: { ok: true } }),
          stderr: "",
        };
      },
    });
    await svc.capture({ mode: "ax" });
    await svc.act({ action: "get", element: 1, property: "bounds" });
    expect(
      calls.some(
        (c) =>
          c[0] === "get" &&
          c.includes("@s1:e1") &&
          c.includes("--property") &&
          c.includes("bounds"),
      ),
    ).toBe(true);
    await svc.act({ action: "is", element: 1, property: "enabled" });
    expect(
      calls.some(
        (c) =>
          c[0] === "is" &&
          c.includes("--property") &&
          c.includes("enabled"),
      ),
    ).toBe(true);
    await svc.act({
      action: "resize_window",
      app: "Demo",
      coordinate: [800, 600],
    });
    expect(
      calls.some(
        (c) =>
          c[0] === "resize-window" &&
          c.includes("--width") &&
          c.includes("800") &&
          c.includes("--height") &&
          c.includes("600"),
      ),
    ).toBe(true);
    await svc.act({
      action: "move_window",
      app: "Demo",
      coordinate: [10, 20],
    });
    expect(
      calls.some(
        (c) =>
          c[0] === "move-window" &&
          c.includes("--x") &&
          c.includes("10") &&
          c.includes("--y") &&
          c.includes("20"),
      ),
    ).toBe(true);
    await svc.act({
      action: "drag",
      element: 1,
      amount: 2,
      headed: true,
    });
    expect(
      calls.some(
        (c) =>
          c.includes("drag") &&
          c.includes("--from") &&
          c.includes("@s1:e1") &&
          c.includes("--to") &&
          c.includes("@s1:e2") &&
          c.includes("--headed"),
      ),
    ).toBe(true);
    await svc.act({
      action: "mouse_wheel",
      coordinate: [100, 200],
      // Absolute pixels: this fixture has no capture, so name the space.
      coordinateSpace: "screen",
      amount: -5,
      headed: true,
    });
    expect(
      calls.some(
        (c) =>
          c.includes("mouse-wheel") &&
          c.includes("--dy") &&
          c.includes("-5") &&
          c.includes("--headed"),
      ),
    ).toBe(true);
    await svc.act({ action: "open_system_surface", text: "start-menu" });
    expect(
      calls.some(
        (c) =>
          c[0] === "open-system-surface" &&
          c.includes("--surface") &&
          c.includes("start-menu"),
      ),
    ).toBe(true);
  });
});
