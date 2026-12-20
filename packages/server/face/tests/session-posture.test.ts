import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createMemorySessionStore } from "@xrkseek/core-session";
import { createFaceRuntime } from "../src/runtime.js";
import { dispatchFaceMethod } from "../src/dispatch.js";
import {
  createSessionPostureFragmentProvider,
  formatSessionPosture,
} from "../src/session-posture.js";
import { mintAgentHomeForMember } from "../src/agent-home.js";
import { XIANGYANG_WORKSPACE_ID } from "../src/xiangyang-workspace.js";
import { ensureImWorkspace } from "../src/im-workspace-ensure.js";
import { IM_WORKSPACE_ID } from "../src/im-workspace.js";
import type { FaceDrain } from "../src/context.js";

function drain(): FaceDrain {
  return {
    wake() {},
    async cancel() {},
    isActive() {
      return false;
    },
  };
}

describe("session_posture", () => {
  it("injects IM / 奇创 / coding 经理席 role briefs", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "xrk-posture-"));
    try {
      const runtime = createFaceRuntime({
        store: createMemorySessionStore(),
        workspaceRoot: process.cwd(),
        productDir: home,
        drain: drain(),
        resolveAgent: async () => {
          throw new Error("unused");
        },
      });
      Object.assign(runtime.settingsNamespaces.ensure("locale").user, {
        preference: "zh",
      });

      const codingRoot = path.join(home, "code-proj");
      const { workspace: codingWs } = runtime.workspaces.create(codingRoot);
      const coding = await dispatchFaceMethod(runtime, "session.create", "c", {
        workspaceId: codingWs.workspaceId,
        agentPreset: "harness",
      });
      expect(coding.result.ok).toBe(true);
      if (!coding.result.ok) return;
      const codingId = (coding.result.value as { sessionId: string }).sessionId;
      const codingText = formatSessionPosture(runtime, codingId);
      expect(codingText).toMatch(/kind=coding_parent \(经理工作区\)/);
      expect(codingText).toMatch(/peer 经理|其它经理/);
      expect(codingText).toMatch(/subagent\(member_id\)/);
      expect(codingText).toMatch(/干员工作区/);
      expect(codingText).toMatch(/向阳|向日葵/);
      expect(codingText).not.toMatch(/Never agent-home/);

      const member = runtime.agentRoster.upsertAtScope(
        XIANGYANG_WORKSPACE_ID,
        "global",
        {
          name: "Office",
          playbook: "Sit in agent-home.",
          role: "worker",
        },
      );
      expect(member).toBeTruthy();
      const office = await mintAgentHomeForMember(
        runtime,
        member!,
        XIANGYANG_WORKSPACE_ID,
      );
      const homeSession = await dispatchFaceMethod(runtime, "session.create", "h", {
        workspaceId: office.workspaceId,
        memberId: member!.id,
        agentPreset: "harness",
      });
      expect(homeSession.result.ok).toBe(true);
      if (!homeSession.result.ok) return;
      const officeId = (homeSession.result.value as { sessionId: string }).sessionId;
      const officeText = formatSessionPosture(runtime, officeId);
      expect(officeText).toMatch(/干员工作区/);
      expect(officeText).toMatch(/向阳/);
      expect(officeText).toMatch(/not a 经理工作区|Never coding 经理工作区/);
      expect(officeText).not.toMatch(/kind=coding_parent \(经理工作区\) · path=open\nYou are a 经理/);

      const frugal = await dispatchFaceMethod(runtime, "session.create", "f", {
        workspaceId: codingWs.workspaceId,
        agentPreset: "frugal",
      });
      expect(frugal.result.ok).toBe(true);
      if (!frugal.result.ok) return;
      const frugalId = (frugal.result.value as { sessionId: string }).sessionId;
      // Frugal has no subagent — posture must stay empty (surface_brief + board).
      expect(formatSessionPosture(runtime, frugalId)).toBe("");

      const xy = await dispatchFaceMethod(runtime, "session.create", "xy", {
        workspaceId: XIANGYANG_WORKSPACE_ID,
      });
      expect(xy.result.ok).toBe(true);
      if (!xy.result.ok) return;
      const xyId = (xy.result.value as { sessionId: string }).sessionId;
      const xyText = formatSessionPosture(runtime, xyId);
      expect(xyText).toMatch(/向日葵|向阳|Xiangyang|Qichuang/);
      expect(xyText).toMatch(/orchestrat|Route/i);
      expect(xyText).toMatch(/path=open/);
      expect(xyText).toMatch(/shell_confine=off/);
      expect(xyText).toMatch(/xrk-demand-translate/);
      expect(xyText).toMatch(/don't ship|do not ship|Route/i);
      expect(xyText).toMatch(/team_home/);
      expect(xyText).toMatch(/peer 经理|其它经理/);
      expect(xyText).toMatch(/干员工作区/);
      expect(xyText).toMatch(/经理工作区/);
      expect(xyText).toMatch(/thread_/);

      await ensureImWorkspace(runtime);
      const im = await dispatchFaceMethod(runtime, "session.create", "im", {
        workspaceId: IM_WORKSPACE_ID,
      });
      expect(im.result.ok).toBe(true);
      if (!im.result.ok) return;
      const imId = (im.result.value as { sessionId: string }).sessionId;
      const imText = formatSessionPosture(runtime, imId);
      expect(imText).toMatch(/kind=channel_sandbox/);
      expect(imText).toMatch(/外包沙盒|independent desk/);
      expect(imText).toMatch(/NOT a .+工作区|not a .+工作区|never claim/i);
      expect(imText).toMatch(/im_send|bridge/);
      expect(imText).not.toMatch(/You are a 经理/);

      const frags = createSessionPostureFragmentProvider(runtime).produce({
        sessionId: imId,
      });
      expect(frags).toHaveLength(1);
      expect(frags[0]!.text).toContain("<session_posture>");
      expect(frags[0]!.priority).toBe(8.5);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
