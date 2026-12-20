import { describe, expect, it } from "vitest";
import {
  applyMinimalStandingDeferredExposure,
  createToolRegistry,
  listForModel,
  MINIMAL_STANDING_DIRECT_TOOL_NAMES,
  TOOL_SEARCH_NAME,
  type ToolDefinition,
} from "../src/index.js";

function stub(name: string, exposure?: "direct" | "deferred"): ToolDefinition {
  return {
    name,
    description: name,
    parameters: { type: "object", properties: {} },
    ...(exposure ? { exposure } : {}),
    async execute() {
      return { content: "ok" };
    },
  };
}

describe("applyMinimalStandingDeferredExposure", () => {
  it("keeps PI whitelist Direct and defers a2a/voice/settings/team fat tools", () => {
    const tools = createToolRegistry();
    for (const name of [
      TOOL_SEARCH_NAME,
      "read_file",
      "write_file",
      "apply_edit",
      "a2a_send",
      "voice_speak",
      "settings_get",
      "team_list",
      "session_search",
      "web_search",
      "memory_search",
    ]) {
      tools.register(stub(name));
    }

    applyMinimalStandingDeferredExposure(tools);

    expect(tools.get("read_file")?.exposure).toBeUndefined();
    expect(tools.get(TOOL_SEARCH_NAME)?.exposure).toBeUndefined();
    expect(tools.get("a2a_send")?.exposure).toBe("deferred");
    expect(tools.get("voice_speak")?.exposure).toBe("deferred");
    expect(tools.get("settings_get")?.exposure).toBe("deferred");
    expect(tools.get("team_list")?.exposure).toBe("deferred");
    expect(tools.get("session_search")?.exposure).toBe("deferred");
    expect(tools.get("web_search")?.exposure).toBe("deferred");

    const wire = listForModel(tools.list(), { expandedNames: new Set() });
    const names = new Set(wire.map((t) => t.name));
    expect(names.has(TOOL_SEARCH_NAME)).toBe(true);
    expect(names.has("read_file")).toBe(true);
    expect(names.has("a2a_send")).toBe(false);
    expect(names.has("team_list")).toBe(false);
    expect(MINIMAL_STANDING_DIRECT_TOOL_NAMES.has("read_file")).toBe(true);
  });

  it("re-applies after replace resets exposure (community sync hole)", () => {
    const tools = createToolRegistry();
    tools.register(stub(TOOL_SEARCH_NAME));
    tools.register(stub("read_file"));
    tools.register(stub("sticker_send"));
    applyMinimalStandingDeferredExposure(tools);
    expect(tools.get("sticker_send")?.exposure).toBe("deferred");

    // Community host sync `replace`s the live definition without exposure.
    tools.replace(stub("sticker_send"));
    expect(tools.get("sticker_send")?.exposure).toBeUndefined();

    applyMinimalStandingDeferredExposure(tools);
    expect(tools.get("sticker_send")?.exposure).toBe("deferred");
    const wire = listForModel(tools.list(), { expandedNames: new Set() });
    expect(wire.map((t) => t.name)).not.toContain("sticker_send");
  });
});
