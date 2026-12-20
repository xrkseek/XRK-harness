import { describe, expect, it } from "vitest";
import { defaultChannelLeadDressing } from "../src/channel-lead-dressing.js";

describe("defaultChannelLeadDressing", () => {
  it("gives product outsource desks distinct template looks", () => {
    expect(defaultChannelLeadDressing("ws_outsource_chat")).toMatchObject({
      shape: "cloud",
      color: "sky",
      kitHat: "headphones",
      kitHeld: "spark",
    });
    expect(defaultChannelLeadDressing("ws_outsource_research")).toMatchObject({
      shape: "gem",
      color: "lilac",
      kitHat: "visor",
      kitHeld: "pencil",
    });
    expect(defaultChannelLeadDressing("ws_outsource_light")).toMatchObject({
      shape: "squircle",
      color: "mint",
      kitHat: "cap",
      kitHeld: "lamp",
    });
  });

  it("does not treat ws_outsource_light as protocol gear desk", () => {
    const product = defaultChannelLeadDressing("ws_outsource_light");
    const protocol = defaultChannelLeadDressing("ws_opencode_compat");
    expect(product.shape).toBe("squircle");
    expect(protocol.shape).toBe("gear");
  });
});
