// Host clipboard write shared by Web UI copy controls. Success feedback stays
// with each control; this helper only reports whether the host accepted a write.

/**
 * Same-origin mirror of the last text we successfully offered to the OS
 * clipboard. `navigator.clipboard.read*` is often refused in embedded browsers
 * (Cursor Simple Browser / missing clipboard-read), while Ctrl+V still works —
 * the context menu uses this mirror so Paste stays enabled after in-app Copy.
 */
let lastWrittenText = "";

/** Desktop preload `xrkDesktop.clipboard` (Electron module — no Chromium permission). */
type ShellClipboard = {
  readonly readText?: () => string;
  readonly writeText?: (text: string) => boolean;
};

function shellClipboard(): ShellClipboard | undefined {
  try {
    return (globalThis as { xrkDesktop?: { clipboard?: ShellClipboard } })
      .xrkDesktop?.clipboard;
  } catch {
    return undefined;
  }
}

/**
 * Sync OS text via the Desktop shell bridge when present.
 * Empty string when absent / refused — callers fall through to Clipboard API.
 */
export function readShellClipboardText(): string {
  try {
    const text = shellClipboard()?.readText?.();
    return typeof text === "string" ? text : "";
  } catch {
    return "";
  }
}

/** Sync OS write via the Desktop shell bridge; false when absent / refused. */
export function writeShellClipboardText(text: string): boolean {
  if (text === "") return false;
  try {
    return shellClipboard()?.writeText?.(text) === true;
  } catch {
    return false;
  }
}

/** Remember text we placed on the clipboard (empty clears the mirror). */
export function rememberClipboardWrite(text: string): void {
  lastWrittenText = text;
}

/** Last in-app clipboard write, or `""` when none / cleared. */
export function peekClipboardMirror(): string {
  return lastWrittenText;
}

/** Test-only: drop the mirror between cases. */
export function resetClipboardMirrorForTests(): void {
  lastWrittenText = "";
}

function tryExecCopy(text: string): boolean {
  // execCommand('copy') is the only clipboard fallback where the async API
  // is missing or silent; deprecated but deliberately retained.
  /* oxlint-disable typescript/no-deprecated */
  const exec = typeof document.execCommand === 'function'
    ? document.execCommand.bind(document)
    : undefined
  if (exec === undefined) return false
  const el = document.createElement('textarea')
  el.value = text
  el.setAttribute('readonly', '')
  el.style.position = 'fixed'
  el.style.left = '-9999px'
  document.body.appendChild(el)
  el.select()
  try {
    return exec('copy')
  } catch {
    return false
  } finally {
    el.remove()
  }
  /* oxlint-enable typescript/no-deprecated */
}

/**
 * Write text to the host clipboard, preferring the async Clipboard API and
 * falling back to `execCommand('copy')` on hosts (jsdom, insecure contexts)
 * that omit it. Empty / whitespace-only payloads are refused so callers never
 * show a false 「已复制」 for a blank write.
 * @param text - the exact text to place on the clipboard.
 * @returns true only when the host accepted a non-empty write.
 */
export async function writeClipboard(text: string): Promise<boolean> {
  if (text.trim() === '') return false

  // Desktop: Electron clipboard module does not need Chromium permission.
  if (writeShellClipboardText(text)) {
    rememberClipboardWrite(text)
    return true
  }

  let asyncOk = false
  // lib.dom types clipboard non-optional, but insecure contexts omit it —
  // that runtime gap is exactly what this guard detects.
  /* oxlint-disable-next-line typescript/no-unnecessary-condition */
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      asyncOk = true
    } catch {
      // Denied permissions / iframe policy — try the sync fallback below.
    }
  }

  // Some embedded hosts resolve writeText without updating the OS clipboard;
  // also run execCommand so at least one path lands when available.
  const execOk = tryExecCopy(text)
  const ok = asyncOk || execOk
  // Mirror even when only the OS path succeeded — menu paste may be unable to
  // re-read; also mirror after exec-only writes for the same reason.
  if (ok) rememberClipboardWrite(text)
  return ok
}
