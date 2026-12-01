import { describe, expect, it } from "vitest";
import type { SessionEvent } from "@xrkseek/protocol";
import { peerAssistantReplyAfterAdmit } from "../src/peer-session-wait.js";

function ev(partial: SessionEvent): SessionEvent {
  return partial;
}

describe("peerAssistantReplyAfterAdmit", () => {
  it("ignores assistant text that lands before our promote", () => {
    const events: SessionEvent[] = [
      ev({ type: "assistant/message", ts: 1, turnId: "t0", content: "old turn" } as never),
      ev({ type: "prompt/promoted", ts: 2, admitId: "admit_me" } as never),
      ev({
        type: "user/message",
        ts: 3,
        turnId: "t1",
        content: "hi",
        rpcId: "rpc_me",
      } as never),
      ev({ type: "assistant/message", ts: 4, turnId: "t1", content: "new turn" } as never),
    ];
    // seqAtSend=0 includes old turn; admit filter must skip it.
    expect(peerAssistantReplyAfterAdmit(events, 0, "admit_me")).toBe("new turn");
    expect(peerAssistantReplyAfterAdmit(events, 0, undefined, "rpc_me")).toBe("new turn");
  });

  it("returns empty until the admit is promoted", () => {
    const events: SessionEvent[] = [
      ev({ type: "assistant/message", ts: 1, turnId: "t0", content: "old turn" } as never),
      ev({ type: "prompt/admitted", ts: 2, admitId: "admit_me", content: "x" } as never),
    ];
    expect(peerAssistantReplyAfterAdmit(events, 0, "admit_me")).toBe("");
  });

  it("falls back to lastAssistantBodyText when no admit/rpc is given", () => {
    const events: SessionEvent[] = [
      ev({ type: "assistant/message", ts: 1, turnId: "t0", content: "only" } as never),
    ];
    expect(peerAssistantReplyAfterAdmit(events, 0)).toBe("only");
  });
});
