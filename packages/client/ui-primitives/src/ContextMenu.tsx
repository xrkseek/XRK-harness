/**
 * Right-click host: one document listener, one portaled `Menu`.
 *
 * Drawn from the product's own menu primitive so a right-click looks like the
 * rest of the product instead of a foreign OS card, and so keyboard users get
 * the same rows a native menu would have offered (arrows, Home/End, Escape,
 * outside click, focus returned to the caret).
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Menu, revealMenuItem } from "./Menu.tsx";
import type { MenuEntry } from "./Menu.tsx";
import menuCss from "./Menu.module.css";
import { Toast } from "./Toast.tsx";
import { domContextMenuActions } from "./contextMenuGestures.ts";
import {
  buildContextMenuEntries,
  probeContextMenuClipboard,
  readContextMenuHit,
  refreshContextMenuHitSelection,
} from "./context-menu.ts";
import type {
  ContextMenuActions,
  ContextMenuEntry,
  ContextMenuHit,
  ContextMenuLabels,
} from "./context-menu.ts";
import { isCoarsePointer, resolveContextMenuPlacement } from "./contextMenuPlacement.ts";
import { isSelectionScrollGestureActive } from "./selection-scroll-latch.ts";
import { translateSelectionText } from "./selection-translate.ts";

/**
 * English row copy, used when the product locale is not wired yet (or a
 * namespace has not registered these keys). Resolution happens per
 * right-click, never per render, so a language switch is picked up the next
 * time the user asks for a menu.
 */
const FALLBACK_LABELS: ContextMenuLabels = {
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

/** Locale keys per row (the common namespace). */
const LABEL_KEYS = {
  undo: "undo",
  redo: "redo",
  cut: "cut",
  copy: "copy",
  paste: "paste",
  pastePlainText: "pastePlainText",
  delete: "delete",
  selectAll: "selectAll",
  copyLink: "copyLink",
  translate: "translate",
} as const satisfies Record<keyof ContextMenuLabels, string>;

/** Host props: the product's translate seat plus optional gestures. */
export interface ContextMenuHostProps {
  /** `t` from the product locale; absent or missing keys fall back to English. */
  readonly t?: ((key: string) => string) | undefined;
  /** Defaults to the DOM gestures; tests and hosts override. */
  readonly actions?: ContextMenuActions;
}

/** Resolve row copy for one right-click. */
function resolveLabels(t: ContextMenuHostProps["t"]): ContextMenuLabels {
  if (t === undefined) return FALLBACK_LABELS;
  const resolved = { ...FALLBACK_LABELS };
  for (const [row, key] of Object.entries(LABEL_KEYS) as [
    keyof ContextMenuLabels,
    string,
  ][]) {
    const value = t(key);
    if (typeof value === "string" && value !== "" && value !== key)
      resolved[row] = value;
  }
  return resolved;
}

/**
 * Whether this surface still gets Chromium's built-in edit context menu.
 *
 * Ordinary browsers do. Electron (`window.xrkDesktop`) and the Flutter phone
 * thin shell (`XrkShell.postMessage`) do not — yielding to "native" there
 * leaves a dead right-click while Ctrl+C / Ctrl+V keep working.
 */
export function prefersBrowserNativeContextMenu(): boolean {
  const g = globalThis as {
    xrkDesktop?: unknown;
    XrkShell?: { postMessage?: unknown };
  };
  if (g.xrkDesktop !== undefined) return false;
  try {
    if (typeof g.XrkShell?.postMessage === "function") return false;
  } catch {
    // Bridge access can throw in locked-down embeds; treat as no native menu.
    return false;
  }
  return true;
}

/** Native text fields + modal dialogs that keep the browser menu when present. */
const NATIVE_CONTEXT_MENU_SELECTOR =
  'textarea, input:not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="hidden"]), [role="dialog"][aria-modal="true"]';

/** An open menu: where it was asked for, and what it offers. */
interface OpenRequest {
  readonly hit: ContextMenuHit;
  readonly entries: readonly ContextMenuEntry[];
  readonly side: "top" | "bottom";
  readonly anchor: DOMRect;
}

/** Map the model onto the shared Menu primitive's entry shape. */
function toMenuEntries(entries: readonly ContextMenuEntry[]): MenuEntry[] {
  return entries.map((entry) =>
    entry.kind === "separator"
      ? { type: "separator", id: entry.id }
      : { id: entry.id, label: entry.label, disabled: entry.disabled },
  );
}

/** Selectable rows, in order — separators and headings carry other roles. */
function menuRows(list: HTMLDivElement | null): HTMLButtonElement[] {
  return Array.from(
    list?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [],
  ).filter((row) => !row.disabled);
}

/**
 * Render the product-wide right-click menu.
 * @param props - row copy and (optionally) the gestures behind each row.
 * @returns the portaled menu while open, nothing otherwise.
 */
export function ContextMenuHost({
  t,
  actions = domContextMenuActions,
}: ContextMenuHostProps): ReactNode {
  const [request, setRequest] = useState<OpenRequest | null>(null);
  const [toast, setToast] = useState<{ seq: number; text: string } | null>(null);
  const toastSeq = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  /** Who owned the caret before the menu opened; gets it back on close. */
  const restoreRef = useRef<HTMLElement | null>(null);
  /**
   * True when we autofocused a menuitem on open. Coarse selection menus skip
   * autofocus (IME / highlight); restoring focus on close would steal it back
   * and collapse the selection the user still needs for a second gesture.
   */
  const didAutofocusRef = useRef(false);
  /** Monotonic ticket so a slow clipboard probe cannot open a stale menu. */
  const probeRef = useRef(0);
  /** Abort the previous translate when a newer one starts (or the host unmounts). */
  const translateAbortRef = useRef<AbortController | null>(null);
  /**
   * Coarse long-press: stash until every pointer is up. Opening the card mid
   * select parks Copy/Translate under the handles and lets the highlight climb
   * into the menu; desktop right-click still opens immediately.
   */
  const pendingCoarseRef = useRef<{
    hit: ContextMenuHit;
    labels: ContextMenuLabels;
    ticket: number;
  } | null>(null);
  /** Active pointer ids — touch contextmenu often reports `buttons === 0`. */
  const activePointersRef = useRef<Set<number>>(new Set());

  const showToast = useCallback((text: string): void => {
    toastSeq.current += 1;
    setToast({ seq: toastSeq.current, text });
  }, []);

  const dismissToast = useCallback((): void => {
    setToast(null);
  }, []);

  useEffect(() => {
    return () => {
      translateAbortRef.current?.abort();
      translateAbortRef.current = null;
    };
  }, []);

  /**
   * Default translate is async: toast + clipboard only on success.
   * Provider / network / language misses stay silent (no error toast).
   * Keep injected test doubles intact.
   */
  const wiredActions = useMemo((): ContextMenuActions => {
    if (actions.translate !== domContextMenuActions.translate) return actions;
    return {
      ...actions,
      translate(hit) {
        const source = hit.selectionText.trim();
        if (!source) return;
        translateAbortRef.current?.abort();
        const ctrl = new AbortController();
        translateAbortRef.current = ctrl;
        void translateSelectionText(source, { signal: ctrl.signal }).then((out) => {
          if (ctrl.signal.aborted || !out.ok) return;
          // Reuse the clipboard path (with execCommand fallback) from gestures.
          actions.copyText(out.text);
          const preview =
            out.text.length > 160 ? `${out.text.slice(0, 157)}…` : out.text;
          showToast(preview);
        });
      },
    };
  }, [actions, showToast]);

  useEffect(() => {
    const openHit = (
      hit: ContextMenuHit,
      labels: ContextMenuLabels,
      ticket: number,
      clipboard: Awaited<ReturnType<typeof probeContextMenuClipboard>>,
    ): void => {
      if (ticket !== probeRef.current) return;
      const placement = resolveContextMenuPlacement(hit);
      setRequest({
        hit,
        entries: buildContextMenuEntries({
          hit,
          labels,
          clipboard,
          actions: wiredActions,
        }),
        side: placement.side,
        anchor: placement.rect,
      });
    };

    /** Coarse long-press fallback when the engine omits pointerup after contextmenu. */
    let coarseFallbackTimer = 0;

    const clearCoarseFallback = (): void => {
      if (coarseFallbackTimer !== 0) {
        window.clearTimeout(coarseFallbackTimer);
        coarseFallbackTimer = 0;
      }
    };

    const flushPendingCoarse = (): void => {
      const pending = pendingCoarseRef.current;
      if (pending === null) return;
      // Finger still down — never open mid long-press (selection + handles).
      if (activePointersRef.current.size > 0) return;
      clearCoarseFallback();
      pendingCoarseRef.current = null;
      if (pending.ticket !== probeRef.current) return;
      const hit = refreshContextMenuHitSelection(pending.hit);
      if (!hit.isEditable && hit.selectionText === "" && hit.linkUrl === "") return;
      restoreRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (!hit.isEditable) {
        openHit(hit, pending.labels, pending.ticket, { text: "", files: [] });
        return;
      }
      void probeContextMenuClipboard().then((clipboard) => {
        openHit(hit, pending.labels, pending.ticket, clipboard);
      });
    };

    const onContextMenu = (event: MouseEvent): void => {
      // Something that already answered this gesture keeps it (JsonTree's copy
      // button, a nested menu, a plugin).
      if (event.defaultPrevented) return;
      const target =
        event.target instanceof Element ? event.target : null;
      // Native text fields + modal dialogs keep the browser menu when the
      // engine actually paints one. A portaled Menu steals focus (and can
      // scroll the page behind a dialog), which broke Ctrl+A / Select All on
      // textarea edit surfaces such as the pasted-text modal. Electron and
      // the Flutter thin shell ship no Chromium edit menu — keep the product
      // card there or the gesture is a no-op. (Shell squeeze from an in-flow
      // portal host is handled separately by Menu's `.detachedRoot`.)
      if (
        target !== null
        && prefersBrowserNativeContextMenu()
        && target.closest(NATIVE_CONTEXT_MENU_SELECTOR)
      ) {
        return;
      }
      // Lexical composer: phone long-press must keep the soft keyboard — a
      // portaled menuitem.focus() blurs contenteditable and drops the IME.
      // Desktop (fine pointer) still gets the product menu (bookmark restores
      // the highlight for Cut/Copy).
      if (
        target !== null
        && isCoarsePointer()
        && target.closest("[data-composer-input]") !== null
      ) {
        return;
      }
      const hit = readContextMenuHit(event);
      // Nothing to offer: leave the event alone so blank panels stay quiet.
      if (!hit.isEditable && hit.selectionText === "" && hit.linkUrl === "") return;
      event.preventDefault();
      // Phone long-press: kill the browser callout, but wait for pointerup so
      // handle-drag is not blocked by the card (and selection cannot climb in).
      // Never flush here — some WebViews fire contextmenu with an empty
      // pointer set and opening mid-press collapses the highlight.
      if (isCoarsePointer()) {
        clearCoarseFallback();
        const ticket = ++probeRef.current;
        pendingCoarseRef.current = {
          hit,
          labels: resolveLabels(t),
          ticket,
        };
        // Engines that omit pointerup after long-press contextmenu: open only
        // after a beat, and only if no finger is tracked as still down.
        coarseFallbackTimer = window.setTimeout(() => {
          coarseFallbackTimer = 0;
          flushPendingCoarse();
        }, 480);
        return;
      }
      restoreRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      // Snapshot placement at the gesture — not after an async clipboard probe
      // (scroll / selection drift would park the card far from the handles).
      const labels = resolveLabels(t);
      const ticket = ++probeRef.current;
      // Paste enablement only matters on editables; selection-only cards
      // (Copy + Translate) must not wait on a clipboard round-trip.
      if (!hit.isEditable) {
        openHit(hit, labels, ticket, { text: "", files: [] });
        return;
      }
      // Placement was snapshotted above — do NOT cancel the open on scroll.
      // Stick-to-bottom / keyboard re-pin fire scroll during the clipboard
      // probe and used to swallow the whole menu (shortcuts still worked).
      void probeContextMenuClipboard().then((clipboard) => {
        openHit(hit, labels, ticket, clipboard);
      });
    };

    const onPointerDown = (event: PointerEvent): void => {
      activePointersRef.current.add(event.pointerId);
      // New press cancels a stale deferred open from a prior long-press.
      clearCoarseFallback();
    };
    const onPointerEnd = (event: PointerEvent): void => {
      activePointersRef.current.delete(event.pointerId);
      flushPendingCoarse();
    };
    const onBlur = (): void => {
      activePointersRef.current.clear();
      pendingCoarseRef.current = null;
      clearCoarseFallback();
    };

    document.addEventListener("contextmenu", onContextMenu);
    document.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
    document.addEventListener("pointerup", onPointerEnd, { capture: true, passive: true });
    document.addEventListener("pointercancel", onPointerEnd, { capture: true, passive: true });
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("contextmenu", onContextMenu);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerEnd, true);
      document.removeEventListener("pointercancel", onPointerEnd, true);
      window.removeEventListener("blur", onBlur);
      pendingCoarseRef.current = null;
      activePointersRef.current.clear();
      clearCoarseFallback();
    };
  }, [wiredActions, t]);

  const close = useCallback((): void => {
    probeRef.current++;
    setRequest(null);
    const restore = restoreRef.current;
    restoreRef.current = null;
    const shouldRestore = didAutofocusRef.current;
    didAutofocusRef.current = false;
    if (shouldRestore && restore !== null && restore.isConnected) {
      restore.focus({ preventScroll: true });
    }
  }, []);

  // While open: transcript cannot start a new selection into Copy/Translate.
  useEffect(() => {
    if (request === null) return;
    document.documentElement.setAttribute("data-xrk-context-menu-open", "");
    return () => {
      document.documentElement.removeAttribute("data-xrk-context-menu-open");
    };
  }, [request]);

  // Dismiss on *reader* scroll only. Stick-to-bottom / edge-scroll /
  // keyboard re-pin also fire `scroll` — closing on those yanked the menu
  // while Copy/Translate was still on screen. Arm from wheel/touchmove, but
  // only for a short window: a wheel that never scrolls must not leave a
  // latch that a later floor re-pin can trip.
  // Coarse + selection: skip scroll-dismiss entirely — phone handle-drag and
  // keyboard inset reflows fire scroll/touchmove; outside tap / Escape / row
  // still close via Menu.
  useEffect(() => {
    if (request === null) return;
    if (isCoarsePointer() && request.hit.selectionText !== "") return;
    let readerArmed = false;
    let armTimer = 0;
    const disarm = (): void => {
      readerArmed = false;
      if (armTimer !== 0) {
        window.clearTimeout(armTimer);
        armTimer = 0;
      }
    };
    const fromMenu = (event: Event): boolean => {
      const list = listRef.current;
      const target = event.target;
      return list !== null && target instanceof Node && list.contains(target);
    };
    const armReader = (event: Event): void => {
      if (fromMenu(event)) return;
      readerArmed = true;
      if (armTimer !== 0) window.clearTimeout(armTimer);
      armTimer = window.setTimeout(disarm, 80);
    };
    const onScroll = (): void => {
      if (!readerArmed) return;
      // Selection handle-drag edge-scrolls the transcript; that is not a
      // reader flick — closing here collapsed Copy mid bottom-up gesture.
      if (isSelectionScrollGestureActive()) return;
      disarm();
      close();
    };
    window.addEventListener("wheel", armReader, { capture: true, passive: true });
    window.addEventListener("touchmove", armReader, { capture: true, passive: true });
    window.addEventListener("scroll", onScroll, true);
    return () => {
      disarm();
      window.removeEventListener("wheel", armReader, true);
      window.removeEventListener("touchmove", armReader, true);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [request, close]);

  // Arrow keys walk the rows the way a native menu does; Menu itself only
  // owns Escape and outside-click dismissal.
  useEffect(() => {
    if (request === null) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      const { key } = event;
      if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Home" && key !== "End")
        return;
      const rows = menuRows(listRef.current);
      if (rows.length === 0) return;
      event.preventDefault();
      const current = rows.indexOf(document.activeElement as HTMLButtonElement);
      const next =
        key === "Home"
          ? 0
          : key === "End"
            ? rows.length - 1
            : key === "ArrowDown"
              ? current < 0 ? 0 : (current + 1) % rows.length
              : current < 0 ? rows.length - 1 : (current - 1 + rows.length) % rows.length;
      const target = rows[next];
      target?.focus({ preventScroll: true });
      if (target !== undefined && listRef.current !== null) {
        revealMenuItem(listRef.current, target);
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [request]);

  // The portaled list paints hidden until Menu places it, so focus follows the
  // placement frame rather than the commit. Coarse (phone) selection menus
  // skip autofocus: focusing a menuitem blurs the selection host and can
  // collapse the highlight / soft the soft keyboard before Copy runs.
  useLayoutEffect(() => {
    if (request === null) return;
    if (isCoarsePointer() && request.hit.selectionText !== "") {
      didAutofocusRef.current = false;
      return;
    }
    const frame = requestAnimationFrame(() => {
      // preventScroll: focusing a menuitem must not scroll the page under a
      // dialog / composer (that reflow reads as the shell "squeezing").
      const first = menuRows(listRef.current)[0];
      if (first === undefined) {
        didAutofocusRef.current = false;
        return;
      }
      first.focus({ preventScroll: true });
      didAutofocusRef.current = true;
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [request]);

  const getAnchorRect = useCallback((): DOMRect | null => {
    return request === null ? null : request.anchor;
  }, [request]);

  const onSelect = (id: string): void => {
    const entry = request?.entries.find(
      (candidate) => candidate.kind === "row" && candidate.id === id,
    );
    // Close (and hand the caret back) BEFORE the gesture runs: pasting types
    // at the caret, which the menu would otherwise still be holding.
    close();
    if (entry?.kind === "row") entry.run();
  };

  return (
    <>
      {request === null ? null : (
        <Menu
          open
          anchor={null}
          items={toMenuEntries(request.entries)}
          portal
          side={request.side}
          listClassName={menuCss.contextMenu}
          listRef={listRef}
          getAnchorRect={getAnchorRect}
          onSelect={onSelect}
          onClose={close}
        />
      )}
      {toast !== null ? (
        <Toast
          key={toast.seq}
          text={toast.text}
          onDone={dismissToast}
        />
      ) : null}
    </>
  );
}
