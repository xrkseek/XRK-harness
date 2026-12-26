import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_REQUEST_IMAGE_BYTES,
  offloadRequestImages,
  requestImageOffloadPlaceholder,
} from "../src/request-image-bound.js";

function tinyImage(id: string) {
  return {
    attachmentId: id,
    mediaType: "image/png" as const,
    bytes: 64,
    width: 2,
    height: 2,
  };
}

describe("offloadRequestImages", () => {
  it("leaves messages unchanged when under bound", () => {
    const messages = [
      {
        role: "user" as const,
        content: [
          {
            type: "image" as const,
            attachment: {
              attachmentId: "a1",
              mediaType: "image/png" as const,
              bytes: 1000,
              width: 10,
              height: 10,
            },
          },
        ],
      },
    ];
    expect(offloadRequestImages(messages, DEFAULT_MAX_REQUEST_IMAGE_BYTES)).toBe(
      messages,
    );
  });

  it("replaces oldest images first when over bound", () => {
    // ~16MiB base64 each; two exceed 20MiB, one remains under — so only the
    // oldest occurrence is replaced and the newest stays on the wire.
    const mid = {
      attachmentId: "oldest",
      mediaType: "image/png" as const,
      bytes: 12 * 1024 * 1024,
      width: 100,
      height: 100,
    };
    const newest = { ...mid, attachmentId: "newest" };
    const messages = [
      {
        role: "user" as const,
        content: [
          { type: "image" as const, attachment: mid },
          { type: "text" as const, text: "keep" },
        ],
      },
      {
        role: "user" as const,
        content: [{ type: "image" as const, attachment: newest }],
      },
    ];
    const out = offloadRequestImages(messages, 20 * 1024 * 1024);
    const first = out[0]!.content;
    expect(typeof first).not.toBe("string");
    if (typeof first === "string") throw new Error("expected blocks");
    expect(first[0]).toEqual({
      type: "text",
      text: requestImageOffloadPlaceholder(mid),
    });
    expect(first[1]).toEqual({ type: "text", text: "keep" });
    const second = out[1]!.content;
    expect(typeof second).not.toBe("string");
    if (typeof second === "string") throw new Error("expected blocks");
    expect(second[0]).toMatchObject({
      type: "image",
      attachment: { attachmentId: "newest" },
    });
  });

  it("projects durable offloaded marks to placeholder text before size trim", () => {
    const attachment = {
      attachmentId: "a1",
      mediaType: "image/png" as const,
      bytes: 1000,
      width: 10,
      height: 10,
    };
    const messages = [
      {
        role: "user" as const,
        content: [
          {
            type: "image" as const,
            attachment,
            offloaded: true as const,
          },
          { type: "text" as const, text: "keep" },
        ],
      },
    ];
    const out = offloadRequestImages(messages, DEFAULT_MAX_REQUEST_IMAGE_BYTES);
    const content = out[0]!.content;
    expect(typeof content).not.toBe("string");
    if (typeof content === "string") throw new Error("expected blocks");
    expect(content[0]).toEqual({
      type: "text",
      text: requestImageOffloadPlaceholder(attachment),
    });
    expect(content[1]).toEqual({ type: "text", text: "keep" });
  });

  it("replaces oldest images when over the soft count cap", () => {
    const messages = [0, 1, 2].map((i) => ({
      role: "user" as const,
      content: [{ type: "image" as const, attachment: tinyImage(`n${i}`) }],
    }));
    const out = offloadRequestImages(
      messages,
      DEFAULT_MAX_REQUEST_IMAGE_BYTES,
      2,
    );
    // Cap 2 ≤ LOW_WATER → floor clamps to 2; only the oldest is replaced.
    const first = out[0]!.content;
    expect(typeof first).not.toBe("string");
    if (typeof first === "string") throw new Error("expected blocks");
    expect(first[0]).toEqual({
      type: "text",
      text: requestImageOffloadPlaceholder(tinyImage("n0")),
    });
    const second = out[1]!.content;
    expect(typeof second).not.toBe("string");
    if (typeof second === "string") throw new Error("expected blocks");
    expect(second[0]).toMatchObject({
      type: "image",
      attachment: { attachmentId: "n1" },
    });
  });
});
