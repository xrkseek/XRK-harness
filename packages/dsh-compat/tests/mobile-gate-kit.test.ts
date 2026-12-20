/**
 * Unit tests for DSH mobile-access Host gate primitives (network class + PIN).
 */
import { describe, expect, it } from "vitest";
import {
  classifyRequestHost,
  effectiveRequestHost,
  evaluateMobileGate,
  hostOnly,
  isLoopbackPeer,
  isMobileGateExemptPath,
  isTrustedLocalPeer,
} from "../src/underlying/mobile-gate-kit.js";

describe("mobile-gate-kit", () => {
  it("classifies loopback / lan / wan hosts", () => {
    expect(classifyRequestHost("127.0.0.1")).toBe("loopback");
    expect(classifyRequestHost("localhost")).toBe("loopback");
    expect(classifyRequestHost("10.79.1.2")).toBe("lan");
    expect(classifyRequestHost("192.168.0.8")).toBe("lan");
    expect(classifyRequestHost("172.16.5.1")).toBe("lan");
    expect(classifyRequestHost("7e61f4ed.r6.cpolar.cn")).toBe("wan");
    expect(classifyRequestHost("example.com")).toBe("wan");
  });

  it("trusts only private / loopback TCP peers", () => {
    expect(isLoopbackPeer("127.0.0.1")).toBe(true);
    expect(isLoopbackPeer("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackPeer("10.0.0.1")).toBe(false);
    expect(isTrustedLocalPeer("127.0.0.1")).toBe(true);
    expect(isTrustedLocalPeer("10.79.1.2")).toBe(true);
    expect(isTrustedLocalPeer("192.168.1.8")).toBe(true);
    expect(isTrustedLocalPeer("172.16.5.1")).toBe(true);
    expect(isTrustedLocalPeer("203.0.113.9")).toBe(false);
    expect(isTrustedLocalPeer(undefined)).toBe(false);
  });

  it("parses host header with port", () => {
    expect(hostOnly("10.0.0.1:8099")).toBe("10.0.0.1");
    expect(hostOnly("[::1]:8099")).toBe("::1");
  });

  it("ignores X-Forwarded-Host unless trustProxy; never lets XFH downgrade to loopback", () => {
    const lanWithForgedLoopback = {
      headers: {
        host: "10.79.1.2:8787",
        "x-forwarded-host": "127.0.0.1",
      },
    } as import("node:http").IncomingMessage;
    expect(effectiveRequestHost(lanWithForgedLoopback)).toBe("10.79.1.2");
    // Forged loopback XFH must not skip the PIN plane on a LAN/public Host.
    expect(effectiveRequestHost(lanWithForgedLoopback, true)).toBe("10.79.1.2");

    const wanWithForgedLoopback = {
      headers: {
        host: "demo.r6.cpolar.cn",
        "x-forwarded-host": "127.0.0.1",
      },
    } as import("node:http").IncomingMessage;
    expect(effectiveRequestHost(wanWithForgedLoopback, true)).toBe(
      "demo.r6.cpolar.cn",
    );

    // Reverse-proxy WAN: loopback listen + public XFH → classify as WAN (need PIN).
    const proxyWan = {
      headers: {
        host: "127.0.0.1:8787",
        "x-forwarded-host": "demo.r6.cpolar.cn",
      },
    } as import("node:http").IncomingMessage;
    expect(effectiveRequestHost(proxyWan, true)).toBe("demo.r6.cpolar.cn");

    // Desktop LAN share proxy: Host rewritten to loopback + LAN XFH → raise to LAN.
    const proxyLan = {
      headers: {
        host: "127.0.0.1:49677",
        "x-forwarded-host": "10.205.40.186:8787",
      },
    } as import("node:http").IncomingMessage;
    expect(effectiveRequestHost(proxyLan, true)).toBe("10.205.40.186");
    expect(effectiveRequestHost(proxyLan, false)).toBe("127.0.0.1");

    // Remote TCP peer + spoofed Host:127 must not unlock the loopback free pass.
    const remoteSpoofedLoopback = {
      headers: { host: "127.0.0.1:8787" },
      socket: { remoteAddress: "203.0.113.9" },
    } as import("node:http").IncomingMessage;
    expect(effectiveRequestHost(remoteSpoofedLoopback)).toBe("0.0.0.0");
    expect(classifyRequestHost(effectiveRequestHost(remoteSpoofedLoopback))).toBe(
      "wan",
    );
  });

  it("exempts health and mobile-access surfaces", () => {
    expect(isMobileGateExemptPath("/health")).toBe(true);
    expect(isMobileGateExemptPath("/mobile-access/wan-pin")).toBe(true);
    expect(isMobileGateExemptPath("/")).toBe(false);
    expect(isMobileGateExemptPath("/plugins/x/client.js")).toBe(false);
  });

  it("requires wan pin on public hosts when mobile access is running", () => {
    const snap = {
      running: true,
      lanAuthEnabled: true,
      lanToken: "11111111",
      wanToken: "22222222",
      instanceId: "abc",
    };
    const denied = evaluateMobileGate("/", "7e61f4ed.r6.cpolar.cn", snap, {
      hasDeviceSession: false,
      hasLanPin: false,
      hasWanPin: false,
    });
    expect(denied).toEqual({
      mode: "wan",
      allowed: false,
      pinPath: "/mobile-access/wan-pin",
    });

    const ok = evaluateMobileGate("/", "7e61f4ed.r6.cpolar.cn", snap, {
      hasDeviceSession: false,
      hasLanPin: false,
      hasWanPin: true,
    });
    expect(ok.allowed).toBe(true);
    expect(ok.mode).toBe("wan");
  });

  it("leaves bind LAN (ownLanHosts) free only with trusted peer", () => {
    const snap = {
      running: true,
      lanAuthEnabled: true,
      lanToken: "11111111",
      wanToken: "22222222",
      instanceId: "abc",
      ownLanHosts: ["10.79.1.2"],
      peerTrustedLocal: true,
    };
    expect(
      evaluateMobileGate("/", "10.79.1.2", snap, {
        hasDeviceSession: false,
        hasLanPin: false,
        hasWanPin: false,
      }),
    ).toEqual({ mode: "none", allowed: true });
    // Spoofed Host=ownLan from a WAN TCP peer must still need PIN.
    expect(
      evaluateMobileGate("/", "10.79.1.2", {
        ...snap,
        peerTrustedLocal: false,
      }, {
        hasDeviceSession: false,
        hasLanPin: false,
        hasWanPin: false,
      }).allowed,
    ).toBe(false);
  });

  it("requires wan pin for non-own private LAN Host", () => {
    const snap = {
      running: true,
      lanAuthEnabled: true,
      lanToken: "11111111",
      wanToken: "22222222",
      instanceId: "abc",
      ownLanHosts: ["10.79.1.2"],
      peerTrustedLocal: true,
    };
    const denied = evaluateMobileGate("/plugins/a.js", "10.0.0.1", snap, {
      hasDeviceSession: false,
      hasLanPin: true,
      hasWanPin: false,
    });
    expect(denied.mode).toBe("wan");
    expect(denied.allowed).toBe(false);

    const ok = evaluateMobileGate("/", "10.0.0.1", snap, {
      hasDeviceSession: false,
      hasLanPin: false,
      hasWanPin: true,
    });
    expect(ok.allowed).toBe(true);

    const openLan = evaluateMobileGate("/", "10.0.0.1", {
      ...snap,
      lanAuthEnabled: false,
    }, {
      hasDeviceSession: false,
      hasLanPin: false,
      hasWanPin: false,
    });
    expect(openLan).toEqual({ mode: "none", allowed: true });

    // lanAuthEnabled false from WAN peer still needs PIN.
    expect(
      evaluateMobileGate("/", "10.0.0.1", {
        ...snap,
        lanAuthEnabled: false,
        peerTrustedLocal: false,
      }, {
        hasDeviceSession: false,
        hasLanPin: false,
        hasWanPin: false,
      }).allowed,
    ).toBe(false);
  });

  it("leaves loopback free; stopped access fail-closed for WAN peers", () => {
    const snap = {
      running: true,
      lanAuthEnabled: true,
      lanToken: "1",
      wanToken: "2",
      instanceId: "x",
    };
    const creds = {
      hasDeviceSession: false,
      hasLanPin: false,
      hasWanPin: false,
    };
    expect(evaluateMobileGate("/", "127.0.0.1", snap, creds).allowed).toBe(
      true,
    );
    expect(
      evaluateMobileGate("/", "example.com", { ...snap, running: false }, creds),
    ).toEqual({ mode: "none", allowed: false, closed: true });
    expect(
      evaluateMobileGate("/", "10.0.0.1", {
        ...snap,
        running: false,
        peerTrustedLocal: true,
      }, creds).allowed,
    ).toBe(true);
  });

  it("Desktop share gate: off closes remote; on PIN even for 127 unless shell mark", () => {
    const creds = {
      hasDeviceSession: false,
      hasLanPin: false,
      hasWanPin: false,
    };
    const off = {
      running: false,
      lanAuthEnabled: true,
      lanToken: "1",
      wanToken: "2",
      instanceId: "x",
      desktopShareGate: true as const,
    };
    expect(evaluateMobileGate("/", "192.168.1.8", off, creds)).toEqual({
      mode: "none",
      allowed: false,
      closed: true,
    });
    expect(evaluateMobileGate("/", "demo.cpolar.cn", off, creds).closed).toBe(
      true,
    );
    expect(evaluateMobileGate("/", "127.0.0.1", off, creds).allowed).toBe(true);

    const on = { ...off, running: true, ownLanHosts: ["192.168.1.8"] };
    expect(evaluateMobileGate("/", "192.168.1.8", on, creds).allowed).toBe(
      false,
    );
    // Tunnel / share hop with Host=127 still needs PIN (no shell mark).
    expect(evaluateMobileGate("/", "127.0.0.1", on, creds).allowed).toBe(false);
    expect(
      evaluateMobileGate("/", "127.0.0.1", {
        ...on,
        desktopShellTrusted: true,
      }, creds).allowed,
    ).toBe(true);
    expect(
      evaluateMobileGate("/", "demo.cpolar.cn", on, {
        ...creds,
        hasWanPin: true,
      }).allowed,
    ).toBe(true);
  });
});
