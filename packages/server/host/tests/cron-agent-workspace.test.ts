/**
 * Cron agent runs must attachSession into the stamped workspace before
 * thread bind — otherwise the sidebar parks them under 未分组.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
const hostSrc = readFileSync(path.join(ROOT, "index.ts"), "utf8");

describe("cron agent workspace membership", () => {
  it("attaches the new session into the job workspace before 定时任务 bind", () => {
    const runAgent = hostSrc.slice(
      hostSrc.indexOf("runAgent: async"),
      hostSrc.indexOf("// Face admit as 老板"),
    );
    expect(runAgent).toMatch(/workspaces\.attachSession\(/);
    expect(runAgent).toMatch(/th_cron_scheduled/);
    expect(runAgent).toMatch(/sessionThreads\.switchTo\(/);
    expect(runAgent).toMatch(/publishSessionAdded\(/);
    expect(runAgent).toMatch(/publishWorkspaceChanged\(/);
    expect(runAgent).toMatch(/persistWorkspaceDoc\(/);
    // 干员家 cron must bind seat identity (else Presence paints 经理).
    expect(runAgent).toMatch(/sessionIdentities\.bind\(/);
    expect(runAgent).toMatch(/boundMemberId/);
    expect(runAgent).toMatch(/agent-home/);
    // Membership must precede thread bind so UI order is consistent.
    expect(runAgent.indexOf("attachSession")).toBeLessThan(
      runAgent.indexOf("sessionThreads.switchTo"),
    );
    // Ghost workspaceId must fail the run, not prompt unbound.
    expect(runAgent).toMatch(/cron workspace not found/);
    expect(runAgent).toMatch(/if \(!workspace\)/);
  });

  it("stamps workspaceId from membership even when model route is incomplete", () => {
    const route = hostSrc.slice(
      hostSrc.indexOf("cronAgentRoute: () =>"),
      hostSrc.indexOf("cronAgentRoute: () =>") + 2400,
    );
    expect(route).toMatch(/workspaceIdOf\(sessionId\)/);
    // Identity seats without membership still recover the agent-home id.
    expect(route).toMatch(/sessionSeatMemberId/);
    expect(route).toMatch(/findAgentHomeByMember/);
    // Must not early-return solely because provider/model are missing.
    expect(route).not.toMatch(
      /if \(!sel\.provider \|\| !sel\.model\) return undefined/,
    );
    expect(route).toMatch(/!\s*workspaceId\s*&&\s*!provider\s*&&\s*!model/);
  });
});
