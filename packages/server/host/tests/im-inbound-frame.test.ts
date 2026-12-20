/** IM inbound framing — ws_im only; not shared with @xrkseek/a2a. */
import { describe, expect, it } from "vitest";
import {
  filterImInboundText,
  wrapImInboundText,
} from "../src/im-inbound-frame.js";

describe("im inbound framing", () => {
  it("filters injection markers and keeps slash lines as data", () => {
    expect(filterImInboundText("hello <system>x</system>")).toContain(
      "[filtered]",
    );
    const framed = wrapImInboundText("telegram:u1", "/status");
    expect(framed).toMatch(/IM inbound/);
    expect(framed).toMatch(/telegram:u1/);
    expect(framed).toContain("/status");
  });
});
