/**
 * The gestures behind right-click rows.
 *
 * Contenteditable surfaces (the Lexical composer) own editing through the same
 * DOM events the keyboard uses — `beforeinput` (`historyUndo` / `historyRedo`
 * / `deleteContentBackward`) and `cut` / `copy` / `paste` — so the menu must
 * not call `document.execCommand('undo'|'redo')` against the browser stack
 * while `@lexical/history` holds the real one. Native input / textarea still
 * use execCommand / setRangeText.
 *
 * Cut / Copy / Delete restore the selection bookmark captured at right-click
 * time: focusing the menu's first row otherwise clears a contenteditable
 * highlight.
 */
import {
  hasShellClipboard,
  pasteShellClipboard,
  peekClipboardMirror,
  prefersOsNativePaste,
  readShellClipboardText,
  rememberClipboardWrite,
  writeShellClipboardText,
} from "./clipboard.ts";
import {
  restoreContextMenuSelection,
} from "./context-menu.ts";
import type {
  ContextMenuActions,
  ContextMenuClipboardSnapshot,
  ContextMenuHit,
} from "./context-menu.ts";
import { translateSelectionText } from "./selection-translate.ts";

/** Newest translate wins; older in-flight work is aborted. */
let translateAbort: AbortController | null = null;

/** Text controls take `insertText`; editors own their own paste pipeline. */
function isNativeTextControl(el: HTMLElement): boolean {
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
}

/**
 * Put the caret / highlight back where the right-click happened before editing.
 * Always restores the bookmark after focus: the menu steals focus for its
 * keyboard walk, and a contenteditable selection does not survive that.
 */
function focusEditable(hit: ContextMenuHit): void {
  hit.editable?.focus({ preventScroll: true });
  restoreContextMenuSelection(hit);
}

/**
 * Fire a cancelable `beforeinput` the editor already listens for (Lexical maps
 * `historyUndo` / `historyRedo` / `deleteContentBackward` onto its commands).
 * @returns true when a listener called `preventDefault` (gesture handled).
 */
function dispatchEditorBeforeInput(el: HTMLElement, inputType: string): boolean {
  return !el.dispatchEvent(
    new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType,
    }),
  );
}

/**
 * Build a cancelable clipboard event with a live `DataTransfer`.
 *
 * Always a plain `Event` plus an own `clipboardData` property: jsdom's
 * `ClipboardEvent` init ignores / stubs `clipboardData`, and Lexical only
 * needs the event type + a transferable bag for `setData` / `getData`.
 */
function createClipboardEvent(
  type: "cut" | "copy" | "paste",
  data: DataTransfer,
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    configurable: true,
    value: data,
  });
  return event;
}

/**
 * Fire a cancelable clipboard event with a live `DataTransfer` so an editor
 * can `setData` the way a real Ctrl+X / Ctrl+C would.
 * @returns the event (callers read `defaultPrevented` and any `setData` payload).
 */
function dispatchEditorClipboard(
  el: HTMLElement,
  type: "cut" | "copy",
): Event {
  const data = typeof DataTransfer === "function" ? new DataTransfer() : null;
  /* v8 ignore next 4 -- ancient jsdom without DataTransfer; Electron always has it. */
  if (data === null) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    el.dispatchEvent(event);
    return event;
  }
  const event = createClipboardEvent(type, data);
  el.dispatchEvent(event);
  return event;
}

/** True when the live selection (after restore) covers any text. */
function hasLiveSelection(hit: ContextMenuHit): boolean {
  const el = hit.editable;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    return el.selectionStart !== el.selectionEnd;
  }
  const live = window.getSelection();
  if (live === null || live.rangeCount === 0) return false;
  return !live.isCollapsed && live.toString() !== "";
}

/**
 * Delete the restored selection.
 *
 * Contenteditable: prefer `beforeinput` (`deleteContentBackward`) so Lexical
 * records a history step; fall back to `execCommand`. Native controls use
 * `setRangeText` when the command is unavailable (jsdom).
 */
function deleteSelection(hit: ContextMenuHit): void {
  const el = hit.editable;
  if (el !== null && !isNativeTextControl(el)) {
    if (dispatchEditorBeforeInput(el, "deleteContentBackward")) return;
  }
  if (document.execCommand("delete")) return;
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
  const bookmark = hit.selection;
  if (bookmark?.kind !== "control" || bookmark.start === bookmark.end) return;
  el.setRangeText("", bookmark.start, bookmark.end, "end");
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/** True when a snapshot already carries something Paste can deliver. */
function snapshotHasPayload(snapshot: ContextMenuClipboardSnapshot | undefined): boolean {
  return snapshot !== undefined
    && (snapshot.text !== "" || snapshot.files.length > 0);
}

/**
 * Resolve paste payload: Desktop shell (fresh) → open-time snapshot → mirror.
 * On Desktop / phone thin shell, never prefer the in-app write mirror over OS
 * paste (stale vs WeChat). Chromium `navigator.clipboard.read*` is not
 * re-tried on click — that path already failed or was captured at open.
 */
function resolvePastePayload(
  snapshot: ContextMenuClipboardSnapshot | undefined,
): ContextMenuClipboardSnapshot {
  const shellText = readShellClipboardText();
  if (shellText !== "") return { text: shellText, files: [] };
  if (prefersOsNativePaste()) {
    if (snapshotHasPayload(snapshot)) return snapshot!;
    return { text: "", files: [], preferNativePaste: true };
  }
  if (snapshotHasPayload(snapshot)) return snapshot!;
  const mirror = peekClipboardMirror();
  return { text: mirror, files: [] };
}

/**
 * Deliver a paste to an editor.
 * Only `text/plain` rides along for the plain-text row, so a composer with
 * both file and text intake takes its plain-text branch.
 */
function dispatchPasteEvent(
  el: HTMLElement,
  content: ContextMenuClipboardSnapshot,
): void {
  /* v8 ignore next -- jsdom without DataTransfer cannot carry a paste payload. */
  if (typeof DataTransfer !== "function") return;
  const data = new DataTransfer();
  if (content.text !== "") data.setData("text/plain", content.text);
  for (const file of content.files) data.items.add(file);
  el.dispatchEvent(createClipboardEvent("paste", data));
}

/**
 * Same path as Ctrl+V for delayed OS formats (WeChat etc.).
 * Prefer Desktop `webContents.paste` — sandboxed `execCommand('paste')` is
 * often a no-op; fall back to execCommand for non-Electron hosts that allow it.
 */
function tryNativePaste(el: HTMLElement): boolean {
  el.focus({ preventScroll: true });
  if (pasteShellClipboard()) return true;
  try {
    return document.execCommand("paste");
  } catch {
    return false;
  }
}

/**
 * Paste at the right-click caret.
 * Synthetic paste never runs the browser default — native controls use
 * `insertText`; contenteditable gets a clipboard event Lexical already handles.
 * Desktop / phone with an empty sync read use OS native paste so WeChat /
 * delayed content matches Ctrl+V instead of the stale in-app mirror.
 */
function pasteAt(
  hit: ContextMenuHit,
  plainText: boolean,
  snapshot?: ContextMenuClipboardSnapshot,
): void {
  focusEditable(hit);
  const el = hit.editable;
  if (el === null) return;
  const content = resolvePastePayload(snapshot);
  const payload = plainText ? { text: content.text, files: [] as const } : content;
  if (payload.text === "" && payload.files.length === 0) {
    if (
      !plainText
      && (
        content.preferNativePaste === true
        || hasShellClipboard()
        || prefersOsNativePaste()
      )
    ) {
      if (tryNativePaste(el)) return;
      // Desktop shell: never resurrect the in-app mirror (WeChat-shaped bug).
      if (hasShellClipboard()) return;
      // Phone WebView: execCommand may refuse while in-app Copy still lives
      // only in the mirror — last resort so we do not strand that path.
      const mirror = peekClipboardMirror();
      if (mirror === "") return;
      if (isNativeTextControl(el)) {
        document.execCommand("insertText", false, mirror);
        return;
      }
      dispatchPasteEvent(el, { text: mirror, files: [] });
    }
    return;
  }
  if (isNativeTextControl(el)) {
    if (payload.text !== "") document.execCommand("insertText", false, payload.text);
    return;
  }
  dispatchPasteEvent(el, payload);
}

/**
 * Best-effort write to the OS clipboard.
 * Async translate finishes outside the user-gesture window, so
 * `navigator.clipboard.writeText` often rejects — fall back to execCommand.
 */
function writeClipboardText(text: string): void {
  if (text === "") return;
  rememberClipboardWrite(text);
  // Desktop shell first — does not need Chromium clipboard-sanitized-write.
  if (writeShellClipboardText(text)) return;
  const clipboard = navigator.clipboard;
  if (clipboard?.writeText) {
    void clipboard.writeText(text).catch(() => {
      fallbackCopyText(text);
    });
    return;
  }
  fallbackCopyText(text);
}

/** Synchronous copy path for when the async Clipboard API is blocked. */
function fallbackCopyText(text: string): void {
  const el = document.createElement("textarea");
  el.value = text;
  el.setAttribute("readonly", "");
  el.style.position = "fixed";
  el.style.left = "-9999px";
  document.body.appendChild(el);
  el.select();
  try {
    document.execCommand("copy");
  } catch {
    /* nothing more to offer */
  } finally {
    el.remove();
  }
}

/**
 * Flush whatever an editor wrote onto a synthetic clipboard event out to the
 * system clipboard (synthetic clipboard events do not update it on their own).
 */
function flushClipboardData(event: Event, fallbackText: string): void {
  const data = (event as { clipboardData?: DataTransfer | null }).clipboardData;
  const text = data?.getData("text/plain") ?? "";
  writeClipboardText(text !== "" ? text : fallbackText);
}

/** DOM-backed actions; every row mirrors the keyboard shortcut of the same name. */
export const domContextMenuActions: ContextMenuActions = {
  copy(hit) {
    // Prose / tool cards: opening the menu (or close()'s focus restore) often
    // clears the live range. `execCommand('copy')` can still return true with
    // an empty clipboard — the hit snapshot is the source of truth.
    if (hit.editable === null) {
      writeClipboardText(hit.selectionText);
      return;
    }
    focusEditable(hit);
    const el = hit.editable;
    if (!isNativeTextControl(el)) {
      // Real Ctrl+C path: Lexical's COPY_COMMAND fills clipboardData.
      const event = dispatchEditorClipboard(el, "copy");
      if (event.defaultPrevented) {
        flushClipboardData(event, hit.selectionText);
        return;
      }
    }
    // Never trust execCommand('copy') alone — it can report success with an
    // empty OS clipboard (same hole as prose). Always flush the hit text.
    document.execCommand("copy");
    if (hit.selectionText !== "") writeClipboardText(hit.selectionText);
  },
  cut(hit) {
    focusEditable(hit);
    const el = hit.editable;
    if (el !== null && !isNativeTextControl(el)) {
      const event = dispatchEditorClipboard(el, "cut");
      if (event.defaultPrevented) {
        flushClipboardData(event, hit.selectionText);
        // Some hosts preventDefault without deleting; mirror a native cut.
        if (hasLiveSelection(hit)) deleteSelection(hit);
        return;
      }
    }
    if (document.execCommand("cut")) {
      // Same empty-success hole as copy: ensure OS clipboard has the text.
      if (hit.selectionText !== "") writeClipboardText(hit.selectionText);
      return;
    }
    // Mirror a native cut when neither path ran: copy then delete.
    if (hit.selectionText !== "") writeClipboardText(hit.selectionText);
    if (hasLiveSelection(hit) || hit.selection !== null) deleteSelection(hit);
  },
  remove(hit) {
    focusEditable(hit);
    deleteSelection(hit);
  },
  selectAll(hit) {
    const el = hit.editable;
    if (el === null) return;
    el.focus({ preventScroll: true });
    // Prefer scoping to the editable: `execCommand('selectAll')` selects the
    // whole document in some engines and misses input/textarea entirely.
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      el.select();
      return;
    }
    const live = window.getSelection();
    if (live === null) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    live.removeAllRanges();
    live.addRange(range);
  },
  undo(hit) {
    focusEditable(hit);
    const el = hit.editable;
    // Lexical (and peers) map historyUndo → UNDO_COMMAND; the document
    // execCommand stack is a different history and must not win here.
    if (el !== null && !isNativeTextControl(el)) {
      if (dispatchEditorBeforeInput(el, "historyUndo")) return;
    }
    document.execCommand("undo");
  },
  redo(hit) {
    focusEditable(hit);
    const el = hit.editable;
    if (el !== null && !isNativeTextControl(el)) {
      if (dispatchEditorBeforeInput(el, "historyRedo")) return;
    }
    document.execCommand("redo");
  },
  copyText(text) {
    writeClipboardText(text);
  },
  paste(hit, plainText, snapshot) {
    pasteAt(hit, plainText, snapshot);
  },
  translate(hit) {
    const source = hit.selectionText.trim();
    if (!source) return;
    translateAbort?.abort();
    const ctrl = new AbortController();
    translateAbort = ctrl;
    // Silent on miss: never pollute the clipboard with error text.
    void translateSelectionText(source, { signal: ctrl.signal }).then((out) => {
      if (ctrl.signal.aborted || !out.ok) return;
      writeClipboardText(out.text);
    });
  },
};
