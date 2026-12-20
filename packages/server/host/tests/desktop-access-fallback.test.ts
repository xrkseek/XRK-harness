import { describe, expect, it } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  DESKTOP_SHELL_MARK_HEADER,
  createDesktopFailClosedGateChecker,
  createDesktopFailClosedGateHandler,
  isDesktopFailClosedExemptPath,
  isDesktopLocalWithoutDsh,
  isTrustedLocalPeer,
} from "../src/desktop-access-fallback.js";

function mockReq(init: {
  remoteAddress?: string;
  host?: string;
  url?: string;
  accept?: string;
  shellMark?: string;
}): IncomingMessage {
  const headers: Record<string, string> = {};
  if (init.host !== undefined) headers.host = init.host;
  if (init.accept !== undefined) headers.accept = init.accept;
  if (init.shellMark !== undefined) {
    headers[DESKTOP_SHELL_MARK_HEADER] = init.shellMark;
  }
  return {
    headers,
    method: "GET",
    url: init.url ?? "/",
    socket: { remoteAddress: init.remoteAddress },
  } as IncomingMessage;
}

describe("desktop-access-fallback", () => {
  it("exports the same shell-mark header literal as server-http", async () => {
    const { DESKTOP_SHELL_MARK_HEADER: fromHttp } = await import(
      "@xrkseek/server-http"
    );
    expect(DESKTOP_SHELL_MARK_HEADER).toBe(fromHttp);
    expect(DESKTOP_SHELL_MARK_HEADER).toBe("x-xrk-desktop-shell");
  });

  it("classifies trusted local peers", () => {
    expect(isTrustedLocalPeer("127.0.0.1")).toBe(true);
    expect(isTrustedLocalPeer("10.0.0.2")).toBe(true);
    expect(isTrustedLocalPeer("192.168.1.5")).toBe(true);
    expect(isTrustedLocalPeer("203.0.113.9")).toBe(false);
  });

  it("allows loopback peer, loopback shell mark, and own LAN from private peer", () => {
    const own = ["192.168.1.10"];
    expect(
      isDesktopLocalWithoutDsh(
        mockReq({ remoteAddress: "127.0.0.1", host: "example.com" }),
        own,
      ),
    ).toBe(true);
    expect(
      isDesktopLocalWithoutDsh(
        mockReq({
          remoteAddress: "127.0.0.1",
          host: "wan.example",
          shellMark: "1",
        }),
        own,
      ),
    ).toBe(true);
    expect(
      isDesktopLocalWithoutDsh(
        mockReq({ remoteAddress: "10.0.0.2", host: "192.168.1.10:17890" }),
        own,
      ),
    ).toBe(true);
  });

  it("rejects forged shell mark and own-LAN Host from WAN peer", () => {
    const own = ["192.168.1.10"];
    expect(
      isDesktopLocalWithoutDsh(
        mockReq({
          remoteAddress: "203.0.113.9",
          host: "wan.example",
          shellMark: "1",
        }),
        own,
      ),
    ).toBe(false);
    expect(
      isDesktopLocalWithoutDsh(
        mockReq({ remoteAddress: "203.0.113.9", host: "192.168.1.10" }),
        own,
      ),
    ).toBe(false);
    expect(
      isDesktopLocalWithoutDsh(
        mockReq({ remoteAddress: "203.0.113.9", host: "127.0.0.1" }),
        [],
      ),
    ).toBe(false);
  });

  it("denies remote WAN without shell mark", () => {
    expect(
      isDesktopLocalWithoutDsh(
        mockReq({ remoteAddress: "203.0.113.9", host: "share.example" }),
        [],
      ),
    ).toBe(false);
  });

  it("gate checker mirrors local allow", () => {
    const gate = createDesktopFailClosedGateChecker([]);
    expect(gate(mockReq({ remoteAddress: "127.0.0.1" }))).toBe(true);
    expect(
      gate(mockReq({ remoteAddress: "203.0.113.9", host: "evil.example" })),
    ).toBe(false);
  });

  it("handler exempts /health and finishes 403 for remote HTML", async () => {
    expect(isDesktopFailClosedExemptPath("/health")).toBe(true);
    expect(isDesktopFailClosedExemptPath("/mobile-access/wan-pin")).toBe(true);

    const handler = createDesktopFailClosedGateHandler([]);
    expect(
      await handler(mockReq({ remoteAddress: "127.0.0.1", url: "/health" }), {
        writeHead() {},
        end() {},
      } as unknown as ServerResponse),
    ).toBe(false);

    let status = 0;
    let body = "";
    const handled = await handler(
      mockReq({
        remoteAddress: "203.0.113.9",
        host: "share.example",
        accept: "text/html",
        url: "/",
      }),
      {
        writeHead(code: number) {
          status = code;
        },
        end(chunk?: string) {
          body = String(chunk ?? "");
        },
      } as unknown as ServerResponse,
    );
    expect(handled).toBe(true);
    expect(status).toBe(403);
    expect(body).toContain("dsh-compat");
    expect(body).toContain("API key");
  });
});
