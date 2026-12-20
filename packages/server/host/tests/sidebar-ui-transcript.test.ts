/**
 * UI-tab PTY slots keep a BoundedTextBuffer so remount / panel reopen can
 * replay scrollback (same ring as agent terminals).
 */
import { describe, expect, it } from "vitest";
import { BoundedTextBuffer } from "@xrkseek/exec-pty";

describe("UI sidebar terminal transcript ring", () => {
  it("appends and snapshots for reconnect replay", () => {
    const transcript = new BoundedTextBuffer(1 << 20);
    transcript.append("hello\r\n");
    transcript.append("$ ls\r\n");
    transcript.append("a.ts\r\n");
    expect(transcript.snapshot().text).toContain("hello");
    expect(transcript.snapshot().text).toContain("a.ts");
  });

  it("bounds growth so remount replay stays finite", () => {
    const transcript = new BoundedTextBuffer(64);
    transcript.append("A".repeat(40));
    transcript.append("B".repeat(40));
    const text = transcript.snapshot().text;
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(64);
    expect(text.includes("B")).toBe(true);
  });
});
