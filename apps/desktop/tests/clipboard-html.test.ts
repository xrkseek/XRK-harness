import { describe, expect, it } from "vitest";
import { plainTextFromClipboardHtml } from "../src/clipboard-html.js";

describe("plainTextFromClipboardHtml", () => {
  it("unwraps a CF_HTML StartFragment block", () => {
    const html = [
      "Version:0.9",
      "StartHTML:00000000",
      "<!--StartFragment--><p>hello&nbsp;微信</p><!--EndFragment-->",
    ].join("\n");
    expect(plainTextFromClipboardHtml(html)).toBe("hello 微信");
  });

  it("turns br / block closes into newlines", () => {
    expect(plainTextFromClipboardHtml("a<br>b</p>c</div>")).toBe("a\nb\nc");
  });

  it("decodes common entities and collapses blank runs", () => {
    expect(
      plainTextFromClipboardHtml("<p>&lt;tag&gt; &amp; &quot;q&quot;</p>\n\n\n"),
    ).toBe('<tag> & "q"');
  });

  it("returns empty for markup-only noise", () => {
    expect(plainTextFromClipboardHtml("<div></div>")).toBe("");
  });
});
