import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { describe, expect, it } from "vitest";
import {
  attachmentLimitsForExposure,
  classifyAttachmentExposure,
  maxFaceUnaryBodyBytes,
} from "../src/mobile-access/attachment-exposure.js";

function req(
  remote: string,
  host: string,
  forwardedHost?: string,
): IncomingMessage {
  const socket = new Socket();
  Object.defineProperty(socket, "remoteAddress", {
    value: remote,
    configurable: true,
  });
  const message = new IncomingMessage(socket);
  message.headers.host = host;
  if (forwardedHost !== undefined) {
    message.headers["x-forwarded-host"] = forwardedHost;
  }
  return message;
}

describe("classifyAttachmentExposure", () => {
  it("treats phone guest → 127.0.0.1 as loopback", () => {
    expect(classifyAttachmentExposure(req("127.0.0.1", "127.0.0.1:17890"))).toBe(
      "loopback",
    );
    expect(attachmentLimitsForExposure("loopback").maxAdmitImages).toBe(100);
  });

  it("raises share visitors via X-Forwarded-Host (never lowers)", () => {
    expect(
      classifyAttachmentExposure(
        req("127.0.0.1", "127.0.0.1:43129", "192.168.1.20:8787"),
      ),
    ).toBe("lan");
    expect(
      classifyAttachmentExposure(
        req("127.0.0.1", "127.0.0.1:43129", "example.com"),
      ),
    ).toBe("wan");
  });

  it("never unlocks loopback from a remote TCP peer (spoofed Host)", () => {
    expect(classifyAttachmentExposure(req("8.8.8.8", "127.0.0.1:17890"))).toBe(
      "wan",
    );
    expect(
      classifyAttachmentExposure(
        req("8.8.8.8", "example.com", "127.0.0.1"),
      ),
    ).toBe("wan");
  });

  it("classifies private peers as lan when Host is LAN", () => {
    expect(
      classifyAttachmentExposure(req("192.168.1.50", "192.168.1.10:17890")),
    ).toBe("lan");
    expect(attachmentLimitsForExposure("lan").maxAdmitImages).toBe(40);
    expect(attachmentLimitsForExposure("wan").maxAdmitImages).toBe(20);
  });

  it("sizes Face unary body caps with exposure (wan << loopback)", () => {
    const wan = maxFaceUnaryBodyBytes("wan");
    const loopback = maxFaceUnaryBodyBytes("loopback");
    expect(wan).toBeLessThan(loopback);
    expect(wan).toBeGreaterThan(20 * 1024 * 1024);
    expect(loopback).toBeLessThanOrEqual(384 * 1024 * 1024);
  });
});
