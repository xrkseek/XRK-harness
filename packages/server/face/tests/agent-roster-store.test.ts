import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FaceAgentRosterStore,
  GLOBAL_ROSTER_ID,
  applyRosterToolPolicy,
  memberIdProblem,
} from "../src/agent-roster-store.js";

describe("FaceAgentRosterStore", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function home(): string {
    const dir = mkdtempSync(path.join(tmpdir(), "xrk-roster-"));
    dirs.push(dir);
    return dir;
  }

  it("accepts a natural id by adding the mem_ prefix, and says so when it cannot", () => {
    const store = new FaceAgentRosterStore(home());
    const member = store.upsert("ws", {
      id: "xrk-releaseer",
      name: "发版员",
      playbook: "Ship the release chain.",
      role: "worker",
    });
    expect(member?.id).toBe("mem_xrk-releaseer");
    expect(memberIdProblem("xrk-releaseer")).toBeUndefined();
    expect(memberIdProblem(undefined)).toBeUndefined();
    // Never silently mint a different id behind a caller-supplied one.
    expect(store.upsert("ws", { id: "../../etc", name: "坏 id", playbook: "x" })).toBeUndefined();
    expect(store.upsert("ws", { name: "坏 id", playbook: "x" })?.id.startsWith("mem_")).toBe(true);
    expect(memberIdProblem("../../etc")).toContain("invalid id");
  });

  it("seeds global base roles, workspace starts empty", () => {
    const store = new FaceAgentRosterStore(home());
    const names = store.list(GLOBAL_ROSTER_ID).map((row) => row.name);
    expect(names).toEqual([
      "经理",
      "向日葵",
      "调研员",
      "施工员",
      "审稿员",
      "调度员",
      "探网员",
      "文书员",
      "排障员",
      "测员",
    ]);
    expect(store.list("ws")).toEqual([]);
    expect(store.listVisible("ws").map((row) => row.scope)).toEqual([
      "global",
      "global",
      "global",
      "global",
      "global",
      "global",
      "global",
      "global",
      "global",
      "global",
    ]);
  });

  it("upserts a workspace member without dropping global seeds", () => {
    const store = new FaceAgentRosterStore(home());
    const member = store.upsert("ws", {
      name: "夜间发版",
      playbook: "Follow the existing release chain.",
      role: "worker",
    });
    expect(member?.id.startsWith("mem_")).toBe(true);
    expect(store.get("ws", "mem_seed_worker")?.scope).toBe("global");
    expect(store.get("ws", member!.id)?.playbook).toContain("release");
    expect(store.listVisible("ws").some((row) => row.name === "夜间发版")).toBe(true);
  });

  it("refuses writes to built-in catalog ids", () => {
    const store = new FaceAgentRosterStore(home());
    expect(
      store.upsert("ws", {
        id: "mem_seed_worker",
        name: "施工·本仓",
        playbook: "Workspace overlay playbook.",
        role: "worker",
      }),
    ).toBeUndefined();
    expect(store.get("ws", "mem_seed_worker")?.scope).toBe("global");
    expect(store.get("ws", "mem_seed_worker")?.seed).toBe(true);
    expect(store.list("ws")).toEqual([]);
    expect(
      store.upsertAtScope("ws", "global", {
        id: "mem_seed_worker",
        name: "施工员",
        playbook: "Promoted playbook.",
        role: "worker",
      }),
    ).toBeUndefined();
    expect(store.remove(GLOBAL_ROSTER_ID, "mem_seed_worker")).toBe(false);
  });

  it("keeps an allow-list weaker than the parent role, case-insensitive", () => {
    const names = ["Bash", "read", "grep", "glob", "Write_File", "web_search"];
    const tools = {
      list: () => names.map((name) => ({ name })),
      unregister: (name: string) => {
        const at = names.indexOf(name);
        if (at < 0) return false;
        names.splice(at, 1);
        return true;
      },
    };
    applyRosterToolPolicy(tools, "worker", {
      mode: "allow",
      names: ["BASH", "READ", "grep", "glob"],
    });
    expect(names).toEqual(["Bash", "read", "grep", "glob"]);
  });

  it("keeps team_self / team_list under allow or deny policy (closed-loop)", () => {
    const names = [
      "bash",
      "read_file",
      "team_list",
      "team_self",
      "image_generate",
    ];
    const tools = {
      list: () => names.map((name) => ({ name })),
      unregister: (name: string) => {
        const at = names.indexOf(name);
        if (at < 0) return false;
        names.splice(at, 1);
        return true;
      },
    };
    applyRosterToolPolicy(tools, "worker", {
      mode: "allow",
      names: ["bash", "read_file"],
    });
    expect(names).toEqual([
      "bash",
      "read_file",
      "team_list",
      "team_self",
      "image_generate",
    ]);
    applyRosterToolPolicy(tools, "worker", {
      mode: "deny",
      names: ["image_generate", "team_self", "team_list"],
    });
    // deny can strip image_generate; self-loop names stay.
    expect(names).toEqual(["bash", "read_file", "team_list", "team_self"]);
  });

  it("keeps Playwright MCP tools on researcher unless member tools deny them", () => {
    const names = [
      "web_fetch",
      "web_search",
      "mcp__playwright__browser_navigate",
      "read_file",
      "bash",
    ];
    const tools = {
      list: () => names.map((name) => ({ name })),
      unregister: (name: string) => {
        const at = names.indexOf(name);
        if (at < 0) return false;
        names.splice(at, 1);
        return true;
      },
    };
    applyRosterToolPolicy(tools, "researcher");
    expect(names).toEqual([
      "web_fetch",
      "web_search",
      "mcp__playwright__browser_navigate",
      "read_file",
    ]);
  });

  it("merges missing global seed ids and refreshes seed:true rows", () => {
    const dir = home();
    mkdirSync(path.join(dir, "agent-rosters"));
    writeFileSync(
      path.join(dir, "agent-rosters", "global.json"),
      JSON.stringify({
        version: 1,
        members: [
          {
            id: "mem_seed_researcher",
            name: "调研员",
            role: "researcher",
            playbook: "stale seed playbook",
            seed: true,
            updatedAt: 1,
            inject: "minimal",
            brief: "old",
            appearance: { shape: "blob", color: "mist" },
          },
        ],
      }),
    );
    const store = new FaceAgentRosterStore(dir);
    const ids = store.list(GLOBAL_ROSTER_ID).map((row) => row.id);
    expect(ids).toContain("mem_seed_manager");
    expect(ids).toContain("mem_seed_xrkseek");
    expect(ids).toContain("mem_seed_researcher");
    expect(ids).toContain("mem_seed_worker");
    expect(ids).not.toContain("mem_seed_release");
    expect(store.get(GLOBAL_ROSTER_ID, "mem_seed_researcher")?.playbook).toContain(
      "Researcher:",
    );
    expect(store.get(GLOBAL_ROSTER_ID, "mem_seed_manager")?.name).toBe("经理");
    expect(store.get(GLOBAL_ROSTER_ID, "mem_seed_xrkseek")?.name).toBe("向日葵");
  });

  it("lists workspace members from every roster file for the Team panel", () => {
    const dir = home();
    const store = new FaceAgentRosterStore(dir);
    expect(
      store.upsert("ws_alpha", {
        name: "甲侧",
        playbook: "alpha only",
        role: "worker",
      })?.id,
    ).toBeTruthy();
    expect(
      store.upsert("ws_beta", {
        name: "乙侧",
        playbook: "beta only",
        role: "worker",
      })?.id,
    ).toBeTruthy();
    const panel = store.listForTeamPanel("ws_alpha");
    const workspaceRows = panel.filter((row) => row.scope === "workspace");
    expect(workspaceRows.map((row) => row.workspaceId).sort()).toEqual([
      "ws_alpha",
      "ws_beta",
    ]);
    expect(workspaceRows.find((row) => row.name === "甲侧")?.workspaceId).toBe("ws_alpha");
    expect(workspaceRows.find((row) => row.name === "乙侧")?.workspaceId).toBe("ws_beta");
    // Current canvas members stay tagged even via listVisible.
    expect(
      store.listVisible("ws_alpha").find((row) => row.name === "甲侧")?.workspaceId,
    ).toBe("ws_alpha");
  });

  it("keeps 经理 costume across catalog seed refresh", () => {
    const dir = home();
    const store = new FaceAgentRosterStore(dir);
    const patched = store.patchCatalogAppearance("mem_seed_manager", {
      shape: "heart",
      color: "coral",
      kitHat: "halo",
    });
    expect(patched?.appearance).toMatchObject({
      shape: "heart",
      color: "coral",
      kitHat: "halo",
    });
    // Force re-merge by constructing a second store on the same home.
    const again = new FaceAgentRosterStore(dir);
    expect(again.get(GLOBAL_ROSTER_ID, "mem_seed_manager")?.appearance).toMatchObject({
      shape: "heart",
      color: "coral",
      kitHat: "halo",
    });
    expect(again.get(GLOBAL_ROSTER_ID, "mem_seed_manager")?.playbook).toContain(
      "Project mid-tier",
    );
  });

  it("seed refresh forcing default held drops a leftover custom overlayHeld", () => {
    const png =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const dir = home();
    const store = new FaceAgentRosterStore(dir);
    store.patchCatalogAppearance("mem_seed_manager", {
      shape: "blob",
      color: "cream",
      kitHeld: "none",
      overlayHeld: png,
    });
    // Re-open triggers mergeGlobalSeedMembers → catalogAppearanceHeld.
    const again = new FaceAgentRosterStore(dir);
    const look = again.get(GLOBAL_ROSTER_ID, "mem_seed_manager")?.appearance;
    expect(look?.kitHeld).toBe("brand-xrk");
    expect(look?.overlayHeld).toBeUndefined();
  });

  it("keeps catalog nicknames across refresh; 向日葵 nickname stays locked", () => {
    const dir = home();
    const store = new FaceAgentRosterStore(dir);
    expect(
      store.patchCatalogMeta("mem_seed_manager", { nickname: "阿经" })?.nickname,
    ).toBe("阿经");
    expect(
      store.patchCatalogMeta("mem_seed_researcher", { nickname: "小研" })?.nickname,
    ).toBe("小研");
    expect(
      store.patchCatalogMeta("mem_seed_xrkseek", { nickname: "花" }),
    ).toBeUndefined();
    const again = new FaceAgentRosterStore(dir);
    expect(again.get(GLOBAL_ROSTER_ID, "mem_seed_manager")?.nickname).toBe("阿经");
    expect(again.get(GLOBAL_ROSTER_ID, "mem_seed_researcher")?.nickname).toBe(
      "小研",
    );
    expect(again.get(GLOBAL_ROSTER_ID, "mem_seed_xrkseek")?.nickname).toBeUndefined();
  });

  it("drops leftover seed rows no longer in the catalog", () => {
    const dir = home();
    mkdirSync(path.join(dir, "agent-rosters"));
    writeFileSync(
      path.join(dir, "agent-rosters", "global.json"),
      JSON.stringify({
        version: 1,
        members: [
          {
            id: "mem_seed_release",
            name: "发版干员",
            role: "worker",
            playbook: "Obsolete catalog seed.",
            seed: true,
            updatedAt: 1,
            inject: "minimal",
          },
          {
            id: "mem_custom",
            name: "夜班",
            role: "worker",
            playbook: "User-owned leftover.",
            updatedAt: 1,
            inject: "minimal",
          },
        ],
      }),
    );
    const store = new FaceAgentRosterStore(dir);
    const ids = store.list(GLOBAL_ROSTER_ID).map((row) => row.id);
    expect(ids).not.toContain("mem_seed_release");
    expect(ids).toContain("mem_custom");
    expect(ids).toContain("mem_seed_lead");
  });

  it("restores catalog body even if a leftover edit dropped seed", () => {
    const dir = home();
    const store = new FaceAgentRosterStore(dir);
    expect(
      store.upsert(GLOBAL_ROSTER_ID, {
        id: "mem_seed_researcher",
        name: "调研员",
        playbook: "Custom researcher playbook kept by the user.",
        role: "researcher",
      }),
    ).toBeUndefined();
    expect(store.get(GLOBAL_ROSTER_ID, "mem_seed_researcher")?.playbook).toContain(
      "Researcher:",
    );
    mkdirSync(path.join(dir, "agent-rosters"), { recursive: true });
    writeFileSync(
      path.join(dir, "agent-rosters", "global.json"),
      JSON.stringify({
        version: 1,
        members: [
          {
            id: "mem_seed_researcher",
            name: "调研员",
            role: "researcher",
            playbook: "Custom researcher playbook kept by the user.",
            updatedAt: 1,
            inject: "minimal",
          },
        ],
      }),
    );
    const again = new FaceAgentRosterStore(dir);
    expect(again.get(GLOBAL_ROSTER_ID, "mem_seed_researcher")?.playbook).toContain(
      "Researcher:",
    );
    expect(again.get(GLOBAL_ROSTER_ID, "mem_seed_researcher")?.seed).toBe(true);
    expect(
      again.listVisible("ws").find((row) => row.id === "mem_seed_researcher")?.catalog,
    ).toBe(true);
  });

  it("keeps extra body shapes and palettes on upsert", () => {
    const store = new FaceAgentRosterStore(home());
    const member = store.upsert(GLOBAL_ROSTER_ID, {
      name: "外形干员",
      playbook: "Uses a squircle loaf palette.",
      role: "worker",
      appearance: { shape: "squircle", color: "coral" },
    });
    expect(member?.appearance).toEqual({ shape: "squircle", color: "coral" });
    expect(store.get(GLOBAL_ROSTER_ID, member!.id)?.appearance).toEqual({
      shape: "squircle",
      color: "coral",
    });
    const kitted = store.upsert(GLOBAL_ROSTER_ID, {
      name: "装扮干员",
      playbook: "Wears a bow on a heart.",
      role: "worker",
      appearance: { shape: "heart", color: "honey", kit: "bow" },
    });
    expect(kitted?.appearance).toEqual({
      shape: "heart",
      color: "honey",
      kit: "bow",
      kitHat: "bow",
    });
    const png =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const dressed = store.upsert(GLOBAL_ROSTER_ID, {
      name: "三层贴图",
      playbook: "Hat, glasses, and a staff together.",
      role: "worker",
      appearance: {
        shape: "blob",
        color: "cream",
        overlayHat: png,
        overlayGlasses: png,
        overlayHeld: png,
      },
    });
    expect(dressed?.appearance.overlayHat).toBe(png);
    expect(dressed?.appearance.overlayGlasses).toBe(png);
    expect(dressed?.appearance.overlayHeld).toBe(png);
    expect(dressed?.appearance.face).toBe(png);
    const stickered = store.upsert(GLOBAL_ROSTER_ID, {
      name: "共享贴图槽",
      playbook: "Uses a library sticker on the hat.",
      role: "worker",
      appearance: {
        shape: "blob",
        color: "cream",
        kitHat: "sticker:stk_abcdef12",
        kitGlasses: "specs",
        kitHeld: "sticker:stk_helditem1",
      },
    });
    expect(stickered?.appearance.kitHat).toBe("sticker:stk_abcdef12");
    expect(stickered?.appearance.kitGlasses).toBe("specs");
    expect(stickered?.appearance.kitHeld).toBe("sticker:stk_helditem1");
    const held = store.upsert(GLOBAL_ROSTER_ID, {
      name: "手持干员",
      playbook: "Holds a flower.",
      role: "worker",
      appearance: { shape: "blob", color: "cream", kitHeld: "flower" },
    });
    expect(held?.appearance.kitHeld).toBe("flower");
    const custom = store.upsert(GLOBAL_ROSTER_ID, {
      id: dressed!.id,
      name: "三层贴图",
      playbook: "Hat, glasses, and a staff together.",
      role: "worker",
      appearance: {
        shape: "teardrop",
        color: "rose",
        bodyColor: "#ff88aa",
        eyeColor: "#112233",
        overlayHat: png,
        overlayGlasses: png,
        overlayHeld: png,
      },
    });
    expect(custom?.appearance.bodyColor).toBe("#ff88aa");
    expect(custom?.appearance.eyeColor).toBe("#112233");
    expect(custom?.appearance.overlayHat).toBe(png);
    // Explicit empty clears custom hex + sticker overlays (Team "follow palette"
    // / switch back to builtin kit). Omitting the key used to keep the prior look.
    const cleared = store.upsert(GLOBAL_ROSTER_ID, {
      id: custom!.id,
      name: "三层贴图",
      playbook: "Hat, glasses, and a staff together.",
      role: "worker",
      appearance: {
        shape: "teardrop",
        color: "rose",
        bodyColor: "",
        eyeColor: "",
        kitHat: "bow",
        kitGlasses: "none",
        kitHeld: "none",
        overlayHat: "",
        overlayGlasses: "",
        overlayHeld: "",
      },
    });
    expect(cleared?.appearance.bodyColor).toBeUndefined();
    expect(cleared?.appearance.eyeColor).toBeUndefined();
    expect(cleared?.appearance.overlayHat).toBeUndefined();
    expect(cleared?.appearance.overlayGlasses).toBeUndefined();
    expect(cleared?.appearance.overlayHeld).toBeUndefined();
    expect(cleared?.appearance.face).toBeUndefined();
    expect(cleared?.appearance.kitHat).toBe("bow");
    // Builtin held replaces a prior custom overlay even when the patch omits
    // overlayHeld:"" — leftover toilet PNG must not survive beside flower.
    const stickerThenBuiltin = store.upsert(GLOBAL_ROSTER_ID, {
      name: "贴纸换内置",
      playbook: "Custom held then a builtin flower.",
      role: "worker",
      appearance: {
        shape: "blob",
        color: "cream",
        kitHeld: "sticker:stk_toilet1",
        overlayHeld: png,
      },
    });
    expect(stickerThenBuiltin?.appearance.overlayHeld).toBe(png);
    const switched = store.upsert(GLOBAL_ROSTER_ID, {
      id: stickerThenBuiltin!.id,
      name: "贴纸换内置",
      playbook: "Custom held then a builtin flower.",
      role: "worker",
      appearance: {
        shape: "blob",
        color: "cream",
        kitHeld: "flower",
      },
    });
    expect(switched?.appearance.kitHeld).toBe("flower");
    expect(switched?.appearance.overlayHeld).toBeUndefined();
    // Face used to pre-parse (dropping "") then merge with prev — pin the
    // store path: empty overlay clears must win without spreading prev first.
    const preParsedClear = store.upsert(GLOBAL_ROSTER_ID, {
      id: stickerThenBuiltin!.id,
      name: "贴纸换内置",
      playbook: "Custom held then a builtin flower.",
      role: "worker",
      appearance: {
        shape: "blob",
        color: "cream",
        kitHeld: "tea",
        overlayHeld: "",
        bodyColor: "",
      },
    });
    expect(preParsedClear?.appearance.kitHeld).toBe("tea");
    expect(preParsedClear?.appearance.overlayHeld).toBeUndefined();
    expect(preParsedClear?.appearance.bodyColor).toBeUndefined();
  });

  it("promoting to global drops the same id from every workspace roster", () => {
    const store = new FaceAgentRosterStore(home());
    const member = store.upsert("ws_default", {
      name: "发版员",
      playbook: "Ship from the default canvas.",
      role: "worker",
    });
    expect(member?.id).toBeTruthy();
    // A later edit from another canvas must not leave the old overlay behind.
    const promoted = store.upsertAtScope("ws_9", "global", {
      id: member!.id,
      name: "发版员",
      playbook: "Now global.",
      role: "worker",
    });
    expect(promoted?.id).toBe(member!.id);
    expect(store.get(GLOBAL_ROSTER_ID, member!.id)?.scope).toBe("global");
    expect(store.list("ws_default")).toEqual([]);
    expect(store.list("ws_9")).toEqual([]);
    expect(store.listVisible("ws_default").find((row) => row.id === member!.id)?.scope).toBe(
      "global",
    );
  });

  it("demoting to workspace drops the global original (no dual-list copy)", () => {
    const store = new FaceAgentRosterStore(home());
    const member = store.upsertAtScope("ws_alpha", "global", {
      name: "咸经契",
      playbook: "Ship the product.",
      role: "worker",
    });
    expect(member?.id).toBeTruthy();
    expect(store.get(GLOBAL_ROSTER_ID, member!.id)?.scope).toBe("global");
    const moved = store.upsertAtScope("ws_alpha", "workspace", {
      id: member!.id,
      name: "咸经契",
      playbook: "Ship the product.",
      role: "worker",
    });
    expect(moved?.id).toBe(member!.id);
    expect(store.list(GLOBAL_ROSTER_ID).some((row) => row.id === member!.id)).toBe(false);
    expect(store.get("ws_alpha", member!.id)?.scope).toBe("workspace");
    const panel = store.listForTeamPanel("ws_alpha").filter((row) => row.id === member!.id);
    expect(panel).toHaveLength(1);
    expect(panel[0]?.scope).toBe("workspace");
  });

  it("findHome locates workspace-scoped members outside the current canvas", () => {
    const store = new FaceAgentRosterStore(home());
    const member = store.upsertAtScope("ws_alpha", "workspace", {
      name: "本地干员",
      playbook: "Only on alpha.",
      role: "worker",
    });
    expect(member?.id).toBeTruthy();
    expect(store.get("ws_beta", member!.id)).toBeUndefined();
    expect(store.findHome(member!.id)).toEqual({
      scope: "workspace",
      rosterWorkspaceId: "ws_alpha",
    });
    expect(store.findHome("mem_missing_nowhere")).toBeUndefined();
  });
});
