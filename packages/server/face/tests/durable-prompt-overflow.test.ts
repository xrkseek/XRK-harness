import { describe, expect, it } from "vitest";
import { createMemoryAttachmentStore } from "@xrkseek/attachment";
import { durablePromptContent } from "../src/durable-prompt.js";

/** Tiny 1×1 PNG (valid magic + dimensions for memory store). */
const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

function pngPart(name: string) {
  return {
    type: "image" as const,
    mediaType: "image/png" as const,
    data: Buffer.from(PNG).toString("base64"),
    name,
  };
}

describe("durablePromptContent overflow (upload all, vision prefix)", () => {
  it("on loopback admits every image and only inlines a FIFO vision prefix", async () => {
    const attachments = createMemoryAttachmentStore({
      imageLimits: {
        maxImagesPerMessage: 2,
        maxMessageImageBytes: 20 * 1024 * 1024,
      },
    });
    const result = await durablePromptContent(
      [
        pngPart("a.png"),
        pngPart("b.png"),
        pngPart("c.png"),
        { type: "text", text: "look" },
      ],
      attachments,
      { exposure: "loopback" },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const blocks = result.content as readonly {
      type?: string;
      modelOnly?: boolean;
      text?: string;
      attachment?: { attachmentId?: string };
    }[];
    const images = blocks.filter((b) => b.type === "image");
    const handles = blocks.filter(
      (b) => b.type === "text" && b.modelOnly === true && b.text?.startsWith("[图"),
    );
    expect(images).toHaveLength(2);
    expect(handles).toHaveLength(3);
    for (const handle of handles) {
      expect(handle.text).toMatch(/read_image/);
      expect(handle.text).toMatch(/sha256:/);
    }
  });

  it("on wan rejects batches over the strict admit ceiling", async () => {
    const attachments = createMemoryAttachmentStore();
    const parts = Array.from({ length: 21 }, (_, i) => pngPart(`n${i}.png`));
    const result = await durablePromptContent(
      [...parts, { type: "text", text: "batch" }],
      attachments,
      { exposure: "wan" },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("too-many-images");
  });

  it("chunks save when the loopback batch exceeds per-message save caps", async () => {
    const attachments = createMemoryAttachmentStore({
      imageLimits: {
        maxImagesPerMessage: 2,
        maxMessageImageBytes: 20 * 1024 * 1024,
      },
    });
    const parts = Array.from({ length: 5 }, (_, i) => pngPart(`n${i}.png`));
    const result = await durablePromptContent(
      [...parts, { type: "text", text: "batch" }],
      attachments,
      { exposure: "loopback" },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const blocks = result.content as readonly { type?: string }[];
    expect(blocks.filter((b) => b.type === "image")).toHaveLength(2);
  });
});
