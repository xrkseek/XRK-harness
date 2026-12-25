/**
 * @vitest-environment jsdom
 *
 * Right-click host integration: the composer / prose / link surfaces a
 * right-click lands on, and the keyboard walk a native menu used to give for
 * free. Rows are driven through injected `actions` doubles, so nothing here
 * depends on what the engine's `execCommand` happens to do under jsdom — only
 * on which rows the host offers, what it enables, and that clicking one runs
 * its gesture.
 *
 * Row copy goes through the product locale seat (`t`), not a labels object:
 * a missing key, an empty string, or a value that merely echoes the key all
 * count as a miss and land on the built-in English copy. Both halves of that
 * rule are pinned below, because it is the one thing a translator cannot see
 * break.
 *
 * Two jsdom facts shape these specs: the clipboard probe resolves through a
 * promise (so opening is always awaited), and there is no `navigator.clipboard`
 * unless a spec puts one there (so paste greys out unless a spec opts in).
 */
import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  rememberClipboardWrite,
  resetClipboardMirrorForTests,
} from "../src/clipboard.ts";
import { ContextMenuHost } from "../src/ContextMenu.tsx";
import type { ContextMenuActions } from "../src/context-menu.ts";

/** Locale table keyed exactly like the host's `LABEL_KEYS`. */
const EN: Record<string, string> = {
  undo: "Undo",
  redo: "Redo",
  cut: "Cut",
  copy: "Copy",
  paste: "Paste",
  pastePlainText: "Paste as Plain Text",
  delete: "Delete",
  selectAll: "Select All",
  copyLink: "Copy Link Address",
  translate: "Translate",
};

/** Stable identity: the host keys its document listener on `t`. */
const T = (key: string): string => EN[key] ?? "";

/** A composer surface the host must treat as editable. */
function composer(testId = "composer"): ReactNode {
  return (
    <div contentEditable suppressContentEditableWarning data-testid={testId}>
      hello
    </div>
  );
}

/** Gesture doubles: a row must run *something*, not the browser's idea of it. */
function fakeActions(): ContextMenuActions {
  return {
    copy: vi.fn(),
    cut: vi.fn(),
    remove: vi.fn(),
    selectAll: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    copyText: vi.fn(),
    paste: vi.fn(),
  };
}

/** jsdom keeps one document selection; a stale range would read as prose text. */
afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  Reflect.deleteProperty(navigator, "clipboard");
  delete (globalThis as { xrkDesktop?: unknown }).xrkDesktop;
  delete (globalThis as { XrkShell?: unknown }).XrkShell;
  resetClipboardMirrorForTests();
  vi.unstubAllGlobals();
});

/** Right-click a surface and wait out the clipboard probe round-trip. */
async function rightClick(target: Element): Promise<void> {
  fireEvent.contextMenu(target, { clientX: 40, clientY: 60 });
  await waitFor(() => {
    expect(screen.queryByRole("menu")).not.toBeNull();
  });
}

/** Select an element's whole text the way a drag would. */
function selectContents(el: HTMLElement): void {
  const selection = window.getSelection();
  if (selection === null) throw new Error("jsdom has no Selection");
  const range = document.createRange();
  range.selectNodeContents(el);
  selection.removeAllRanges();
  selection.addRange(range);
  expect(selection.toString()).not.toBe("");
}

/** The host plus a right-click target, in one tree. */
function renderHost(
  target: ReactNode,
  actions: ContextMenuActions = fakeActions(),
): void {
  render(
    <>
      <ContextMenuHost t={T} actions={actions} />
      {target}
    </>,
  );
}

describe("ContextMenuHost", () => {
  it("opens the editing rows on a contenteditable right-click", async () => {
    renderHost(composer());
    await rightClick(screen.getByTestId("composer"));
    for (const name of [
      "Undo",
      "Redo",
      "Cut",
      "Copy",
      "Paste",
      "Delete",
      "Select All",
    ]) {
      expect(screen.getByRole("menuitem", { name })).toBeDefined();
    }
  });

  it("stays quiet on a blank right-click (no selection, no link, not editable)", async () => {
    renderHost(<div data-testid="panel">panel</div>);
    fireEvent.contextMenu(screen.getByTestId("panel"), { clientX: 5, clientY: 5 });
    // The probe round-trips through a promise even when it rejects the click,
    // so flush microtasks before calling "nothing appeared" a fact.
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("offers copy alone over selected prose", async () => {
    renderHost(<p data-testid="prose">some selected words</p>);
    const prose = screen.getByTestId("prose");
    selectContents(prose);
    await rightClick(prose);
    expect(screen.getAllByRole("menuitem")).toHaveLength(1);
    const copy = screen.getByRole("menuitem", { name: "Copy" }) as HTMLButtonElement;
    expect(copy.disabled).toBe(false);
    expect(screen.queryByRole("menuitem", { name: "Paste" })).toBeNull();
  });

  it("opens selected prose without waiting on the clipboard probe", async () => {
    // No navigator.clipboard — editable opens still probe; prose must not.
    renderHost(<p data-testid="prose">instant open</p>);
    const prose = screen.getByTestId("prose");
    selectContents(prose);
    fireEvent.contextMenu(prose, { clientX: 40, clientY: 60 });
    expect(screen.getByRole("menu")).toBeDefined();
  });

  it("stays open on programmatic scroll (stick-to-bottom must not dismiss)", async () => {
    renderHost(<p data-testid="prose">scroll dismiss</p>);
    const prose = screen.getByTestId("prose");
    selectContents(prose);
    await rightClick(prose);
    expect(screen.getByRole("menu")).toBeDefined();
    fireEvent.scroll(window);
    expect(screen.getByRole("menu")).toBeDefined();
  });

  it("closes when the reader scrolls (wheel then scroll)", async () => {
    renderHost(<p data-testid="prose">reader scroll dismiss</p>);
    const prose = screen.getByTestId("prose");
    selectContents(prose);
    await rightClick(prose);
    expect(screen.getByRole("menu")).toBeDefined();
    fireEvent.wheel(window, { deltaY: 40 });
    fireEvent.scroll(window);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("does not keep a wheel latch that a later stick-to-bottom scroll can trip", async () => {
    renderHost(<p data-testid="prose">stale wheel latch</p>);
    const prose = screen.getByTestId("prose");
    selectContents(prose);
    await rightClick(prose);
    expect(screen.getByRole("menu")).toBeDefined();
    vi.useFakeTimers();
    try {
      // Wheel with no follow-up scroll (overscroll / absorbed delta).
      fireEvent.wheel(window, { deltaY: 40 });
      await act(async () => {
        vi.advanceTimersByTime(100);
      });
      // Later programmatic floor re-pin must not inherit the expired arm.
      fireEvent.scroll(window);
      expect(screen.getByRole("menu")).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs the row gesture and closes when a row is clicked", async () => {
    const copy = vi.fn();
    renderHost(composer(), { ...fakeActions(), copy });
    const el = screen.getByTestId("composer");
    selectContents(el);
    await rightClick(el);
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy" }));
    expect(copy).toHaveBeenCalledTimes(1);
    // The menu unmounts before the gesture runs, so a paste can never land
    // behind a menu that is still holding the caret.
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("Escape closes and hands the caret back to the pre-menu element", async () => {
    render(
      <>
        <ContextMenuHost t={T} actions={fakeActions()} />
        <div
          contentEditable
          suppressContentEditableWarning
          tabIndex={-1}
          data-testid="composer"
        >
          hello
        </div>
      </>,
    );
    const el = screen.getByTestId("composer");
    el.focus();
    await rightClick(el);
    expect(screen.getByRole("menu")).toBeDefined();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(el);
  });

  it("ArrowDown / End walk the enabled rows the way a native menu does", async () => {
    renderHost(composer());
    const el = screen.getByTestId("composer");
    selectContents(el);
    await rightClick(el);
    // Contenteditable keeps undo/redo enabled (Lexical history). With no
    // clipboard payload, Paste is greyed and paste-plain is absent.
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Undo");
    });
    fireEvent.keyDown(document, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("Redo");
    fireEvent.keyDown(document, { key: "End" });
    expect(document.activeElement?.textContent).toBe("Select All");
  });

  it("one ArrowDown dispatched from a focused row advances exactly one row", async () => {
    renderHost(composer());
    const el = screen.getByTestId("composer");
    selectContents(el);
    await rightClick(el);
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Undo");
    });
    // Real browsers target the focused menuitem, not document: ContextMenuHost's
    // capture walk and Menu's bubble walk must not both answer the same key.
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("Redo");
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowUp" });
    expect(document.activeElement?.textContent).toBe("Undo");
  });

  it("a clipboard holding text enables both paste rows, plain text included", async () => {
    const paste = vi.fn();
    Object.defineProperty(navigator, "clipboard", {
      value: {
        read: async () => [{ types: ["text/plain"] }],
        readText: async () => "pasted",
      },
      configurable: true,
    });
    renderHost(composer(), { ...fakeActions(), paste });
    await rightClick(screen.getByTestId("composer"));
    const pasteRow = screen.getByRole("menuitem", {
      name: "Paste",
    }) as HTMLButtonElement;
    expect(pasteRow.disabled).toBe(false);
    fireEvent.click(screen.getByRole("menuitem", { name: "Paste as Plain Text" }));
    expect(paste).toHaveBeenCalledTimes(1);
    expect(paste.mock.calls[0]?.[1]).toBe(true);
  });

  it("Desktop empty shell enables Paste via preferNativePaste, not the stale mirror", async () => {
    const paste = vi.fn();
    rememberClipboardWrite("stale-in-app-copy");
    (globalThis as {
      xrkDesktop?: { clipboard: { readText: () => string } };
    }).xrkDesktop = {
      clipboard: { readText: () => "" },
    };
    renderHost(composer(), { ...fakeActions(), paste });
    await rightClick(screen.getByTestId("composer"));
    const pasteRow = screen.getByRole("menuitem", {
      name: "Paste",
    }) as HTMLButtonElement;
    expect(pasteRow.disabled).toBe(false);
    expect(
      screen.queryByRole("menuitem", { name: "Paste as Plain Text" }),
    ).toBeNull();
    fireEvent.click(pasteRow);
    expect(paste).toHaveBeenCalledTimes(1);
    expect(paste.mock.calls[0]?.[1]).toBe(false);
    expect(paste.mock.calls[0]?.[2]).toEqual({
      text: "",
      files: [],
      preferNativePaste: true,
    });
  });

  it("phone thin shell enables Paste via preferNativePaste like Desktop", async () => {
    const paste = vi.fn();
    rememberClipboardWrite("stale-in-app-copy");
    (globalThis as { XrkShell?: { postMessage: (raw: string) => void } }).XrkShell =
      {
        postMessage: () => {},
      };
    renderHost(composer(), { ...fakeActions(), paste });
    await rightClick(screen.getByTestId("composer"));
    const pasteRow = screen.getByRole("menuitem", {
      name: "Paste",
    }) as HTMLButtonElement;
    expect(pasteRow.disabled).toBe(false);
    fireEvent.click(pasteRow);
    expect(paste.mock.calls[0]?.[2]).toEqual({
      text: "",
      files: [],
      preferNativePaste: true,
    });
  });

  it("ordinary browser greys Paste when clipboard-read fails and mirror is empty", async () => {
    // Web Host tab: no xrkDesktop / XrkShell — stay honest, do not fake-enable.
    renderHost(composer());
    await rightClick(screen.getByTestId("composer"));
    const pasteRow = screen.getByRole("menuitem", {
      name: "Paste",
    }) as HTMLButtonElement;
    expect(pasteRow.disabled).toBe(true);
  });

  it("a right-click already answered upstream keeps its own handler", async () => {
    const copy = vi.fn();
    render(
      <>
        <ContextMenuHost t={T} actions={{ ...fakeActions(), copy }} />
        <div
          data-testid="tree"
          onContextMenu={(event) => {
            event.preventDefault();
          }}
        >
          row
        </div>
      </>,
    );
    fireEvent.contextMenu(screen.getByTestId("tree"), { clientX: 5, clientY: 5 });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(copy).not.toHaveBeenCalled();
  });
});

describe("ContextMenuHost row copy", () => {
  it("falls back to built-in English when no locale seat is wired", async () => {
    render(
      <>
        <ContextMenuHost actions={fakeActions()} />
        {composer()}
      </>,
    );
    await rightClick(screen.getByTestId("composer"));
    expect(screen.getByRole("menuitem", { name: "Copy" })).toBeDefined();
    expect(screen.getByRole("menuitem", { name: "Select All" })).toBeDefined();
  });

  it("treats an echoing or empty t answer as a miss and keeps English", async () => {
    // A half-wired namespace is the common case: some keys answer, some echo
    // their own key. Neither may blank a row.
    render(
      <>
        <ContextMenuHost t={(key) => key} actions={fakeActions()} />
        {composer()}
      </>,
    );
    await rightClick(screen.getByTestId("composer"));
    expect(screen.getByRole("menuitem", { name: "Copy" })).toBeDefined();

    cleanup();
    window.getSelection()?.removeAllRanges();
    render(
      <>
        <ContextMenuHost t={() => ""} actions={fakeActions()} />
        {composer()}
      </>,
    );
    await rightClick(screen.getByTestId("composer"));
    expect(screen.getByRole("menuitem", { name: "Copy" })).toBeDefined();
  });

  it("uses locale copy whenever t resolves the key", async () => {
    const ZH: Record<string, string> = {
      undo: "撤销",
      redo: "重做",
      cut: "剪切",
      copy: "复制",
      paste: "粘贴",
      pastePlainText: "粘贴为纯文本",
      delete: "删除",
      selectAll: "全选",
      copyLink: "复制链接地址",
      translate: "翻译",
    };
    render(
      <>
        <ContextMenuHost t={(key) => ZH[key] ?? key} actions={fakeActions()} />
        {composer()}
      </>,
    );
    await rightClick(screen.getByTestId("composer"));
    for (const name of ["撤销", "重做", "剪切", "复制", "粘贴", "删除", "全选"]) {
      expect(screen.getByRole("menuitem", { name })).toBeDefined();
    }
  });

  it("leaves native textarea / modal dialogs to the browser menu", async () => {
    renderHost(
      <div role="dialog" aria-modal="true">
        <textarea data-testid="paste-editor" defaultValue="body" />
      </div>,
    );
    fireEvent.contextMenu(screen.getByTestId("paste-editor"), {
      clientX: 20,
      clientY: 20,
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens the product menu on textarea when Electron has no native edit menu", async () => {
    // Desktop preload injects xrkDesktop; Chromium's edit menu is absent there.
    (globalThis as { xrkDesktop?: unknown }).xrkDesktop = {};
    try {
      renderHost(<textarea data-testid="settings-field" defaultValue="body" />);
      await rightClick(screen.getByTestId("settings-field"));
      expect(screen.getByRole("menuitem", { name: "Select All" })).toBeDefined();
    } finally {
      delete (globalThis as { xrkDesktop?: unknown }).xrkDesktop;
    }
  });

  it("opens the product menu on textarea inside the Flutter thin shell", async () => {
    (globalThis as { XrkShell?: { postMessage: (raw: string) => void } }).XrkShell = {
      postMessage: () => {},
    };
    try {
      renderHost(<textarea data-testid="apk-field" defaultValue="body" />);
      await rightClick(screen.getByTestId("apk-field"));
      expect(screen.getByRole("menuitem", { name: "Paste" })).toBeDefined();
    } finally {
      delete (globalThis as { XrkShell?: unknown }).XrkShell;
    }
  });

  it("leaves Lexical composer to the native menu on coarse pointers only", async () => {
    // Phone: custom menuitem.focus() blurs contenteditable → soft keyboard drops.
    // Desktop (fine): product menu + selection bookmark still win.
    const matchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: query.includes("pointer: coarse"),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
    try {
      renderHost(
        <div
          contentEditable
          suppressContentEditableWarning
          data-composer-input
          data-testid="lexical-composer"
        >
          draft
        </div>,
      );
      fireEvent.contextMenu(screen.getByTestId("lexical-composer"), {
        clientX: 20,
        clientY: 20,
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.queryByRole("menu")).toBeNull();
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        value: matchMedia,
      });
    }
  });

  it("defers the product menu on coarse until pointerup (long-press select)", async () => {
    // Phone: opening mid-gesture parks the card under handles and lets the
    // highlight climb into Copy/Translate. Wait for every pointer to lift.
    const matchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: query.includes("pointer: coarse"),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
    try {
      renderHost(<p data-testid="prose">long press select</p>);
      const prose = screen.getByTestId("prose");
      selectContents(prose);
      fireEvent.pointerDown(prose, { pointerId: 7, pointerType: "touch", clientX: 24, clientY: 24 });
      fireEvent.contextMenu(prose, { clientX: 24, clientY: 24 });
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.queryByRole("menu")).toBeNull();
      // Fallback timer must not open while the finger is still down.
      await act(async () => {
        await new Promise((r) => setTimeout(r, 520));
      });
      expect(screen.queryByRole("menu")).toBeNull();
      fireEvent.pointerUp(prose, { pointerId: 7, pointerType: "touch", clientX: 24, clientY: 40 });
      await waitFor(() => {
        expect(screen.getByRole("menuitem", { name: "Copy" })).toBeDefined();
      });
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        value: matchMedia,
      });
    }
  });

  it("does not open coarse menu synchronously when contextmenu has no tracked pointer", async () => {
    // Some WebViews fire contextmenu with an empty active-pointer set; opening
    // then used to clear the highlight before the user lifted.
    const matchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: query.includes("pointer: coarse"),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
    try {
      renderHost(<p data-testid="prose2">orphan contextmenu</p>);
      const prose = screen.getByTestId("prose2");
      selectContents(prose);
      fireEvent.contextMenu(prose, { clientX: 24, clientY: 24 });
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.queryByRole("menu")).toBeNull();
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        value: matchMedia,
      });
    }
  });

  it("opens the product menu on Lexical composer under a fine pointer", async () => {
    const matchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: query.includes("pointer: fine")
          ? true
          : query.includes("pointer: coarse")
            ? false
            : false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
    try {
      renderHost(
        <div
          contentEditable
          suppressContentEditableWarning
          data-composer-input
          data-testid="lexical-composer"
        >
          draft
        </div>,
      );
      await rightClick(screen.getByTestId("lexical-composer"));
      expect(screen.getByRole("menuitem", { name: "Copy" })).toBeDefined();
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        value: matchMedia,
      });
    }
  });
});
