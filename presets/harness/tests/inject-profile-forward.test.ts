import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createReplayAdapter } from "@xrkseek/llm-replay";
import { createHarnessComposition } from "../preset.js";

const temps: string[] = [];
afterEach(() => {
  for (const d of temps.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

describe("harness forwards injectProfile", () => {
  it("sandbox-zero skips skill-catalog and agent-instructions", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "xrk-inj-fwd-"));
    temps.push(root);
    const home = mkdtempSync(path.join(tmpdir(), "xrk-inj-home-"));
    temps.push(home);
    writeFileSync(path.join(root, "AGENTS.md"), "# workspace agents\n");
    writeFileSync(path.join(home, "AGENTS.md"), "# product standing\n");
    const skills = path.join(home, "skills", "demo-skill");
    mkdirSync(skills, { recursive: true });
    writeFileSync(
      path.join(skills, "SKILL.md"),
      "---\nname: demo-skill\ndescription: Demo.\n---\n# Demo\n",
    );

    const composition = createHarnessComposition({
      workspaceRoot: root,
      llm: createReplayAdapter([{ content: "ok" }]),
      workspaceInject: {
        injectProfile: "sandbox-zero",
        productDir: home,
        homeDir: home,
      },
      webTools: false,
      bashTools: false,
      skillTools: false,
      lspTools: false,
      ptyTools: false,
    });

    const injected = await composition.workspace.inject();
    // Outsource desk still gets desk AGENTS / workspace standing — only company
    // home encyclopedia + skill-catalog stay off (sandbox-zero policy).
    expect(injected.skillCatalog).toBeUndefined();
    expect(injected.instructions).toBeDefined();
    expect(injected.instructions?.content).toContain("workspace agents");
  });

  it("skillTools false skips skill-catalog even on company inject", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "xrk-inj-pi-"));
    temps.push(root);
    const skills = path.join(root, ".agents", "skills", "demo-skill");
    mkdirSync(skills, { recursive: true });
    writeFileSync(
      path.join(skills, "SKILL.md"),
      "---\nname: demo-skill\ndescription: Demo.\n---\n# Demo\n",
    );
    writeFileSync(path.join(root, "AGENTS.md"), "# workspace agents\n");

    const composition = createHarnessComposition({
      workspaceRoot: root,
      llm: createReplayAdapter([{ content: "ok" }]),
      webTools: false,
      bashTools: false,
      skillTools: false,
      lspTools: false,
      ptyTools: false,
    });

    const injected = await composition.workspace.inject();
    expect(injected.skillCatalog).toBeUndefined();
    expect(injected.instructions).toBeDefined();
  });
});
