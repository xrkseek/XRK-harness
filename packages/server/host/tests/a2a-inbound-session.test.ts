/** A2A inbound session id + product/env enable resolve. */
import { describe, expect, it } from "vitest";
import {
  a2aInboundSessionId,
  a2aInboundSlug,
  resolveA2aInboundEnabled,
} from "../src/a2a-inbound-public.js";

describe("a2aInboundSlug", () => {
  it("sanitizes path-unsafe characters", () => {
    expect(a2aInboundSlug("ctx/one")).toBe("ctx-one");
    expect(a2aInboundSlug("  hello world  ")).toBe("hello-world");
  });
});

describe("a2aInboundSessionId", () => {
  it("isolates peers: a2a-<peer>-<context>", () => {
    expect(a2aInboundSessionId("ctx/one", {}, undefined, "alice")).toBe(
      "a2a-alice-ctx-one",
    );
    expect(a2aInboundSessionId("ctx/one", {}, undefined, "bob")).toBe(
      "a2a-bob-ctx-one",
    );
  });

  it("defaults peer segment when omitted", () => {
    expect(a2aInboundSessionId("hello world")).toBe("a2a-peer-hello-world");
  });

  it("honors XRK_A2A_INBOUND_SESSION pin over product (shared desk)", () => {
    expect(
      a2aInboundSessionId(
        "ctx/one",
        { XRK_A2A_INBOUND_SESSION: "sess-pinned" },
        { sessionId: "from-settings" },
        "alice",
      ),
    ).toBe("sess-pinned");
  });

  it("honors product sessionId when env pin unset", () => {
    expect(
      a2aInboundSessionId("ctx/one", {}, { sessionId: "from-settings" }, "alice"),
    ).toBe("from-settings");
  });
});

describe("resolveA2aInboundEnabled", () => {
  it("defaults off without env or product", () => {
    expect(resolveA2aInboundEnabled({})).toBe(false);
  });

  it("reads product enabled when env empty", () => {
    expect(resolveA2aInboundEnabled({}, { enabled: true })).toBe(true);
    expect(resolveA2aInboundEnabled({}, { enabled: false })).toBe(false);
  });

  it("env CI bypass wins over product", () => {
    expect(
      resolveA2aInboundEnabled({ XRK_A2A_INBOUND: "0" }, { enabled: true }),
    ).toBe(false);
    expect(
      resolveA2aInboundEnabled({ XRK_A2A_INBOUND: "1" }, { enabled: false }),
    ).toBe(true);
  });
});
