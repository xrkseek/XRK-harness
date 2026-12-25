/**
 * Best-effort plain text from CF_HTML / Electron `clipboard.readHTML()`.
 * Some apps (WeChat) expose HTML when sync CF_UNICODETEXT is empty / delayed.
 */
export function plainTextFromClipboardHtml(html: string): string {
  const frag = /<!--StartFragment-->([\s\S]*?)<!--EndFragment-->/iu.exec(html);
  const body = frag?.[1] ?? html;
  return body
    .replace(/<br\s*\/?>/giu, "\n")
    .replace(/<\/(?:p|div|li|h[1-6]|tr)>/giu, "\n")
    .replace(/<[^>]+>/gu, "")
    .replace(/&nbsp;/giu, " ")
    .replace(/&lt;/giu, "<")
    .replace(/&gt;/giu, ">")
    .replace(/&amp;/giu, "&")
    .replace(/&quot;/giu, '"')
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}
