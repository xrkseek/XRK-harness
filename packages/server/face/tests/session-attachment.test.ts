import { describe, expect, it } from "vitest";
import type { MessageContent, SessionEvent } from "@xrkseek/protocol";
import {
  attachmentIdsFromToolArgs,
  normalizeSessionAttachmentId,
  referencedAttachmentIds,
} from "../src/session-attachment.js";

function toolResult(content: MessageContent): SessionEvent {
  return {
    type: "tool/result",
    ts: 1,
    turnId: "t1",
    stepId: "s1",
    result: {
      toolCallId: "c1",
      name: "image_generate",
      content,
    },
  };
}

function toolCall(arguments_: unknown): SessionEvent {
  return {
    type: "tool/call",
    ts: 1,
    turnId: "t1",
    stepId: "s1",
    call: {
      id: "c1",
      name: "image_generate",
      arguments: arguments_,
    },
  };
}

describe("normalizeSessionAttachmentId", () => {
  it("accepts sha256 and attachment: prefixes", () => {
    expect(normalizeSessionAttachmentId("sha256:abc")).toBe("sha256:abc");
    expect(normalizeSessionAttachmentId("attachment:sha256:abc")).toBe(
      "sha256:abc",
    );
  });

  it("rejects https and workspace paths", () => {
    expect(normalizeSessionAttachmentId("https://x/a.png")).toBeUndefined();
    expect(normalizeSessionAttachmentId("C:\\pics\\a.jpg")).toBeUndefined();
  });
});

describe("attachmentIdsFromToolArgs", () => {
  it("collects reference_attachment_ids and image_url attachment addresses", () => {
    expect(
      attachmentIdsFromToolArgs({
        prompt: "edit",
        reference_attachment_ids: [
          "sha256:aaa",
          "attachment:sha256:bbb",
          "https://cdn.example/x.png",
        ],
        image_url: "attachment:sha256:ccc",
      }),
    ).toEqual(["sha256:aaa", "sha256:bbb", "sha256:ccc"]);
  });

  it("ignores unrelated string fields (bash hash dumps)", () => {
    expect(
      attachmentIdsFromToolArgs({
        command: "echo sha256:deadbeef",
        note: "sha256:deadbeef",
      }),
    ).toEqual([]);
  });
});

describe("referencedAttachmentIds", () => {
  it("includes image blocks from tool/result", () => {
    const ids = referencedAttachmentIds([
      toolResult([
        { type: "text", text: "ok" },
        {
          type: "image",
          attachment: {
            attachmentId: "sha256:aaa",
            mediaType: "image/png",
            bytes: 12,
            width: 1,
            height: 1,
          },
        },
      ]),
    ]);
    expect([...ids]).toEqual(["sha256:aaa"]);
  });

  it("includes attachmentId= lines from text-only tool/result", () => {
    const ids = referencedAttachmentIds([
      toolResult(
        "provider=memory images=1\nattachmentId=sha256:bbb\nuse=Shown in chat.",
      ),
    ]);
    expect([...ids]).toEqual(["sha256:bbb"]);
  });

  it("still collects user/message image refs", () => {
    const ids = referencedAttachmentIds([
      {
        type: "user/message",
        ts: 1,
        turnId: "t1",
        content: [
          {
            type: "image",
            attachment: {
              attachmentId: "sha256:ccc",
              mediaType: "image/png",
              bytes: 4,
              width: 2,
              height: 2,
            },
          },
        ],
      },
    ]);
    expect([...ids]).toEqual(["sha256:ccc"]);
  });

  it("includes i2i reference ids from tool/call args", () => {
    const ids = referencedAttachmentIds([
      toolCall({
        n: 2,
        prompt: "night street",
        reference_attachment_ids: [
          "sha256:b4a211778b0ea5c139c556a9e4d1f8d410449cc63626acb4ef31d9dd9bd5ed8a",
          "sha256:9b4f42ae78ffcd97f981411d1f77fab27f0e4b90fabaa2b27acc0208f2cfd0dc",
        ],
      }),
      toolResult([
        { type: "text", text: "attachmentId=sha256:resultdeadbeef" },
        {
          type: "image",
          attachment: {
            attachmentId: "sha256:resultdeadbeef",
            mediaType: "image/png",
            bytes: 8,
            width: 2,
            height: 2,
          },
        },
      ]),
    ]);
    expect([...ids].sort()).toEqual(
      [
        "sha256:b4a211778b0ea5c139c556a9e4d1f8d410449cc63626acb4ef31d9dd9bd5ed8a",
        "sha256:9b4f42ae78ffcd97f981411d1f77fab27f0e4b90fabaa2b27acc0208f2cfd0dc",
        "sha256:resultdeadbeef",
      ].sort(),
    );
  });

  it("does not authorize hashes that only appear in bash tool args", () => {
    const ids = referencedAttachmentIds([
      {
        type: "tool/call",
        ts: 1,
        turnId: "t1",
        stepId: "s1",
        call: {
          id: "c1",
          name: "bash",
          arguments: {
            command:
              "Get-FileHash a.jpg; # sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
          },
        },
      },
    ]);
    expect([...ids]).toEqual([]);
  });
});
