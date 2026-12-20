import { describe, expect, it } from "vitest";
import {
  classifyToolAssignLocale,
  isOutsourceAssignableToolName,
  sanitizeOutsourceToolNames,
  sanitizeOutsourceToolPolicy,
  stripCompanyLocaleTools,
} from "../src/tool-assign-locale.js";

describe("tool-assign-locale", () => {
  it("marks company office / roster / collab as company", () => {
    for (const name of [
      "team_list",
      "team_self",
      "presence_set",
      "thread_message",
      "session_inspect",
      "workspace_list",
      "canvas_open",
      "goal_upsert",
      "propose_skill",
      "settings_get",
    ]) {
      expect(classifyToolAssignLocale(name)).toBe("company");
      expect(isOutsourceAssignableToolName(name)).toBe(false);
    }
  });

  it("marks Host generics + MCP + desk_self + subagent as general", () => {
    for (const name of [
      "bash",
      "read_file",
      "grep",
      "web_search",
      "image_generate",
      "tool_search",
      "lsp",
      "todo_write",
      "ask_user",
      "desk_self",
      "subagent",
      "mcp__playwright__navigate",
    ]) {
      expect(classifyToolAssignLocale(name)).toBe("general");
      expect(isOutsourceAssignableToolName(name)).toBe(true);
    }
  });

  it("sanitizes outsource allow lists: drop company + config mounts", () => {
    expect(
      sanitizeOutsourceToolNames(
        ["bash", "team_list", "mcp__demo__x", "tool_search", "read_file"],
        "allow",
      ),
    ).toEqual(["bash", "read_file"]);
  });

  it("sanitizes outsource deny lists: keep mcp deny patterns, drop company", () => {
    expect(
      sanitizeOutsourceToolNames(
        ["team_self", "mcp__demo__*", "bash"],
        "deny",
      ),
    ).toEqual(["mcp__demo__*", "bash"]);
  });

  it("returns undefined when sanitize empties the policy", () => {
    expect(
      sanitizeOutsourceToolPolicy({
        mode: "allow",
        names: ["team_list", "mcp__x__y"],
      }),
    ).toBeUndefined();
  });

  it("strips company-localized preset tools from an outsource registry (keeps a2a_* / desk_self)", () => {
    const names = [
      "settings_get",
      "settings_mutate",
      "propose_skill",
      "team_list",
      "thread_message",
      "a2a_call",
      "desk_self",
      "subagent",
      "bash",
      "memory",
    ];
    const removed = stripCompanyLocaleTools({
      list: () => names.map((name) => ({ name })),
      unregister: (name: string) => {
        const at = names.indexOf(name);
        if (at < 0) return false;
        names.splice(at, 1);
        return true;
      },
    });
    expect(removed.sort()).toEqual(
      [
        "propose_skill",
        "settings_get",
        "settings_mutate",
        "team_list",
        "thread_message",
      ].sort(),
    );
    expect(names).toEqual(["a2a_call", "desk_self", "subagent", "bash", "memory"]);
  });
});
