// Menu: minimal controlled dropdown (group-by pickers, project selectors).
// Default: pure CSS positioning relative to the anchor wrapper — no popper.
// Opt-in `portal` renders the list into document.body, fixed-positioned from
// the anchor rect, for anchors inside overflow-clipping containers (sidebar).
// The owner controls `open`; outside-click closing uses one document listener
// active only while open. Submenus open on hover/focus inside the same root.
// Entries also cover non-interactive `label` headings and `danger` rows.
// Lists keep 12px clearance to the viewport's top/bottom edges and scroll
// internally past that; submenu-bearing menus are exempt (see .scrollable).

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import {
  isTopEscapeLayer,
  popEscapeLayer,
  pushEscapeLayer,
} from './escape-layer.ts'
import { IconCheckOutlineRegular } from './icons/index.tsx'
import { usePointerGrace } from './pointer-grace.ts'
import { ANCHORED_MEASURE_STYLE } from './useAnchoredPosition.ts'
import css from './Menu.module.css'

/** Selectable row (optionally with a nested submenu). */
export interface MenuItem {
  id: string
  label: ReactNode
  /** Optional second line under the label (permission posture, etc.). */
  description?: ReactNode
  disabled?: boolean
  /** Leading icon (figma .Menu_cell gap 8). */
  icon?: ReactNode
  /** Destructive row: error-colored text/icon and danger hover fill. */
  danger?: boolean
  /** Nested card opened to the right on hover/focus. */
  submenu?: readonly MenuItem[]
}

/** Hairline between item groups (not selectable). */
export interface MenuSeparator {
  type: 'separator'
  id: string
}

/** Non-interactive heading row above a group of items. */
export interface MenuLabel {
  type: 'label'
  id: string
  text: string
}

/** One primary-menu entry: a row, a separator, or a heading label. */
export type MenuEntry = MenuItem | MenuSeparator | MenuLabel

function isSeparator(entry: MenuEntry): entry is MenuSeparator {
  return 'type' in entry && entry.type === 'separator'
}

function isLabel(entry: MenuEntry): entry is MenuLabel {
  return 'type' in entry && entry.type === 'label'
}

/**
 * Keep a roving-focused menuitem visible inside the list's own scrollport.
 * Walks ancestors inside `list` for the first scrollable box (the menu's
 * `.viewport`) and nudges only that box's `scrollTop`, so `focus({
 * preventScroll: true })` never yanks the page/dialog behind the menu.
 * @param list - the menu list element that owns the item.
 * @param item - the menuitem that just received focus.
 */
export function revealMenuItem(list: HTMLElement, item: HTMLElement): void {
  let node: HTMLElement | null = item.parentElement
  while (node !== null && node !== list) {
    if (node.scrollHeight > node.clientHeight + 1) {
      const box = node.getBoundingClientRect()
      const rect = item.getBoundingClientRect()
      if (rect.top < box.top) node.scrollTop -= box.top - rect.top
      else if (rect.bottom > box.bottom) node.scrollTop += rect.bottom - box.bottom
      return
    }
    node = node.parentElement
  }
}

/** Unplaced portal list: hidden but laid out at a fixed origin so offsetWidth/offsetHeight are real. */
const MEASURE_STYLE = ANCHORED_MEASURE_STYLE

/**
 * Render an anchored dropdown menu.
 * @param props.open - whether the list is showing (owner-controlled).
 * @param props.anchor - the trigger element (rendered in place).
 * @param props.items - selectable rows and optional separators.
 * @param props.selectedId - row shown as selected.
 * @param props.selectedIds - rows shown as selected when a menu contains independent option groups.
 * @param props.onSelect - row click callback (not called for disabled rows or submenu parents that only open children).
 * @param props.onClose - invoked on outside click or Escape.
 * @param props.align - list alignment against the anchor (default 'start').
 * @param props.side - open below (`bottom`, default) or above (`top`) the anchor.
 * @param props.portal - render the list into document.body, fixed-positioned
 * from the anchor rect (repositions on scroll/resize while open). Use when an
 * ancestor's overflow clipping would crop the in-place list; default false
 * keeps the pure-CSS in-place behavior.
 * @param props.closeOnPointerLeave - close the list once the pointer has left
 * both trigger and list for the pointer grace (default false keeps it open
 * until outside click/Escape/selection). The grace makes the 4px trigger->list
 * gap and a brief overshoot survivable; coming back cancels the close.
 * @param props.dense - reduce vertical row spacing without changing the standard typography or card width.
 * @param props.compact - use reduced menu typography and spacing.
 * @param props.listRef - adopt the list element so a host can walk its rows by keyboard.
 * @param props.getAnchorRect - portal mode only: supply the anchor rect
 * directly (e.g. from a host-owned trigger button) instead of measuring the
 * Menu's own wrapper span. Required when the wrapper isn't itself laid out at
 * the trigger (render-prop anchors, effect-positioned proxies — measuring the
 * wrapper there races the host's layout effects). Called on open and on every
 * scroll/resize; return null to skip placement for that frame.
 * @param props.outsideIgnoreRef - host-owned trigger (or wrapper) that must
 * not count as an outside click. Portal menus with `anchor={null}` need this
 * so a second click on the toggle can close instead of close-then-reopen.
 * @param props.footer - rows pinned below the scrolling items area, separated
 * by a hairline; they stay visible while the items above scroll.
 * @param props.header - optional sticky content above the scrolling items
 * (e.g. a filter field for long workspace lists).
 * @param props.listMaxHeight - override the scrollable card's max-height
 * (default viewport-fit). Use a shorter cap so tall lists don't cover the UI.
 * @returns anchor wrapper with the conditional list.
 */
export function Menu({ open, anchor, items, selectedId, selectedIds, onSelect, onClose, align = 'start', side = 'bottom', portal = false, closeOnPointerLeave = false, dense = false, compact = false, getAnchorRect, outsideIgnoreRef, listRef: listRefProp, footer, header, listMaxHeight, className, listClassName }: {
  open: boolean
  anchor: ReactNode
  items: readonly MenuEntry[]
  footer?: readonly MenuEntry[]
  header?: ReactNode
  listMaxHeight?: string | number
  selectedId?: string | undefined
  selectedIds?: readonly string[] | undefined
  onSelect: (id: string) => void
  onClose: () => void
  align?: 'start' | 'end'
  side?: 'bottom' | 'top' | 'right'
  portal?: boolean
  closeOnPointerLeave?: boolean
  dense?: boolean
  compact?: boolean
  listRef?: RefObject<HTMLDivElement>
  getAnchorRect?: () => DOMRect | null
  outsideIgnoreRef?: RefObject<HTMLElement | null>
  className?: string
  /** Extra class on the portaled/in-flow list card (ContextMenuHost density). */
  listClassName?: string
}) {
  const rootRef = useRef<HTMLSpanElement>(null)
  const ownListRef = useRef<HTMLDivElement>(null)
  const listRef = listRefProp ?? ownListRef
  const [openSubmenuId, setOpenSubmenuId] = useState<string | null>(null)
  /** Submenu opens to the end (right in LTR) by default; flip to start when clipped. */
  const [submenuPlacement, setSubmenuPlacement] = useState<'end' | 'start'>('end')
  const [fixedPos, setFixedPos] = useState<CSSProperties | null>(null)
  // Call sites almost always pass a fresh `onClose` closure; keep it out of
  // effect deps so identity churn cannot re-fire setState and tip React #185.
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const wasOpenRef = useRef(open)
  const { arm: armClose, cancel: cancelClose } = usePointerGrace(onClose)

  // Portal mode: fixed-position the list from the anchor rect before paint;
  // track the anchor while open (capture-phase scroll catches nested panes).
  // getAnchorRect trumps measuring the wrapper span: a child layout effect
  // runs before the parent's, so a wrapper the host positions in its own
  // effect measures stale here — the host callback owns the truth instead.
  useLayoutEffect(() => {
    if (!open || !portal) {
      setFixedPos((prev) => (prev === null ? prev : null))
      return
    }
    const place = () => {
      let r: DOMRect | null
      if (getAnchorRect !== undefined) {
        r = getAnchorRect()
      } else {
        /* v8 ignore next 3 -- the ref is attached before the layout effect runs and the listeners die with it. */
        // Prefer the trigger (first child) over the wrapper: a flex parent with
        // align-items:stretch can widen the span past the visible pill.
        const root = rootRef.current
        const trigger = root?.firstElementChild
        r = (trigger ?? root)?.getBoundingClientRect() ?? null
      }
      if (r === null) return
      const MARGIN = 12
      const vw = window.innerWidth
      const vh = window.innerHeight
      const listEl = listRef.current
      const lw = listEl?.offsetWidth ?? 0
      const lh = listEl?.offsetHeight ?? 0

      let x: number
      let y: number
      if (side === 'right') {
        x = r.right + 4
        y = r.top
      } else if (align === 'start') {
        x = r.left
        y = side === 'bottom' ? r.bottom + 4 : r.top - lh - 4
      } else {
        x = r.right - lw
        y = side === 'bottom' ? r.bottom + 4 : r.top - lh - 4
      }

      if (lw > 0) x = Math.min(Math.max(x, MARGIN), vw - lw - MARGIN)
      if (lh > 0) y = Math.min(Math.max(y, MARGIN), vh - lh - MARGIN)

      setFixedPos((prev) => (
        prev !== null
        && prev.left === x
        && prev.top === y
          ? prev
          : { left: x, top: y }
      ))
    }
    // First run measures the hidden pre-render (same commit as `open`), so
    // end/top alignment and clamping use real dimensions before anything
    // paints — no visible jump from a zero-size first guess.
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open, portal, align, side, getAnchorRect])

  useEffect(() => {
    const wasOpen = wasOpenRef.current
    wasOpenRef.current = open
    if (!open) {
      // Reset only on open→closed. A closed menu still re-renders when the
      // owner passes a new `onClose` each time; setState there was React #185.
      if (wasOpen) {
        setOpenSubmenuId(null)
        setSubmenuPlacement('end')
      }
      return
    }
    // Push after Settings / outer sheets so Escape closes the menu first
    // even when Settings' document listener was registered earlier.
    const escapeToken = pushEscapeLayer()
    const onPointerDown = (e: PointerEvent) => {
      if (!(e.target instanceof Node)) return
      // The portaled list is outside the anchor subtree; check both.
      if (rootRef.current?.contains(e.target) === true) return
      if (listRef.current?.contains(e.target) === true) return
      // Host-owned toggle (WorkspacePickFlow / hero chip): leave the click to
      // the owner's `setOpen(v => !v)` instead of close-then-reopen.
      if (outsideIgnoreRef?.current?.contains(e.target) === true) return
      onCloseRef.current()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      // A menu host that already roved focus for this keystroke (the
      // right-click ContextMenuHost runs in the capture phase and marks the
      // event defaultPrevented) must not be answered a second time here —
      // that stepped the focus twice per ArrowDown / ArrowUp.
      if (e.defaultPrevented) return
      if (e.key === 'Escape') {
        if (!isTopEscapeLayer(escapeToken)) return
        // Mark consumed so outer panels (SettingsRoot) that watch
        // `defaultPrevented` / escape-layer top do not close on this keystroke.
        e.preventDefault()
        onCloseRef.current()
        return
      }
      // WAI-ARIA menu keyboard model. The items are real <button>s, so
      // Enter/Space already work; only the roving focus keys were missing.
      const list = listRef.current
      if (list === null) return
      if (!(e.target instanceof Node)) return
      // Arrow keys work from the list itself and from the trigger (menu
      // button pattern: ArrowDown from the button lands on the first item,
      // ArrowUp on the last). Focus starts outside the list when the owner
      // only toggles `open` on click/Enter.
      const inList = list.contains(e.target)
      const onTrigger = rootRef.current?.contains(e.target) === true
      if (!inList && !onTrigger) return
      if (e.altKey || e.ctrlKey || e.metaKey) return
      const key = e.key
      if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') return
      const items = Array.from(
        list.querySelectorAll<HTMLElement>('[role="menuitem"]'),
      ).filter((item) => !(item as HTMLButtonElement).disabled)
      if (items.length === 0) return
      const current = items.indexOf(document.activeElement as HTMLElement)
      let next: number
      if (key === 'Home') next = 0
      else if (key === 'End') next = items.length - 1
      else if (key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length
      else next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length
      e.preventDefault()
      // preventScroll: roving focus must not yank the page under a dialog /
      // composer (same contract as ContextMenuHost's arrow walk).
      const target = items[next]
      target?.focus({ preventScroll: true })
      if (target !== undefined) revealMenuItem(list, target)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      popEscapeLayer(escapeToken)
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  // Keep nested cards inside the viewport: measure after open and flip to the
  // start side when the default end placement would overflow (file-tree menus
  // sit on the right edge — without this the "Open with" card goes off-screen).
  useLayoutEffect(() => {
    if (!open || openSubmenuId === null) {
      setSubmenuPlacement((prev) => (prev === 'end' ? prev : 'end'))
      return
    }
    const list = listRef.current
    if (list === null) return
    const wrap = Array.from(list.querySelectorAll<HTMLElement>('[data-submenu-parent]'))
      .find(el => el.getAttribute('data-submenu-parent') === openSubmenuId)
    const sub = wrap?.querySelector<HTMLElement>('[data-submenu]')
    if (wrap === undefined || sub === null || sub === undefined) return
    const MARGIN = 8
    const wrapRect = wrap.getBoundingClientRect()
    const subWidth = Math.max(sub.offsetWidth, 163)
    const spaceEnd = window.innerWidth - wrapRect.right - MARGIN
    const spaceStart = wrapRect.left - MARGIN
    const next = spaceEnd < subWidth && spaceStart > spaceEnd ? 'start' : 'end'
    setSubmenuPlacement((prev) => (prev === next ? prev : next))
  }, [open, openSubmenuId, compact])

  // A close from selection/Escape/outside click outruns a pending grace close;
  // left armed it would shut a list reopened inside the grace window. Its own
  // effect, not the listener effect above: that one re-runs on every `onClose`
  // identity change and would cancel the grace mid-transit.
  useEffect(() => {
    if (!open) cancelClose()
  }, [open, cancelClose])

  // The submenu card is absolutely positioned outside the list box; the
  // scroll clip would crop it, so only submenu-free menus get the height cap.
  const scrollable = !items.some(entry => !isSeparator(entry) && !isLabel(entry) && entry.submenu !== undefined && entry.submenu.length > 0)

  const renderEntry = (entry: MenuEntry) => {
    if (isSeparator(entry)) {
      return <div key={entry.id} className={css.separator} role="separator" />
    }
    if (isLabel(entry)) {
      return <div key={entry.id} className={css.label} role="presentation">{entry.text}</div>
    }
    const hasSub = entry.submenu !== undefined && entry.submenu.length > 0
    const subOpen = hasSub && openSubmenuId === entry.id
    const selected = entry.id === selectedId || selectedIds?.includes(entry.id) === true
    return (
      <div
        key={entry.id}
        className={css.itemWrap}
        data-submenu-parent={hasSub ? entry.id : undefined}
        onMouseEnter={() => { setOpenSubmenuId(hasSub ? entry.id : null) }}
        onMouseLeave={() => { setOpenSubmenuId(null) }}
      >
        <button
          type="button"
          role="menuitem"
          className={clsx(
            css.item,
            entry.description !== undefined && css.itemDescribed,
            selected && css.selected,
            entry.danger === true && css.danger,
          )}
          disabled={entry.disabled}
          aria-haspopup={hasSub ? 'menu' : undefined}
          aria-expanded={hasSub ? subOpen : undefined}
          onFocus={() => { setOpenSubmenuId(hasSub ? entry.id : null) }}
          onClick={() => {
            if (hasSub) {
              setOpenSubmenuId(entry.id)
              return
            }
            onSelect(entry.id)
          }}
        >
          {entry.icon !== undefined && <span className={css.itemIcon}>{entry.icon}</span>}
          {entry.description !== undefined
            ? (
              <span className={css.itemCopy}>
                <span className={css.itemLabel}>{entry.label}</span>
                <span className={css.itemDescription}>{entry.description}</span>
              </span>
            )
            : <span className={css.itemLabel}>{entry.label}</span>}
          {/* Selection marker is a trailing check (figma .Menu_cell), not a fill. */}
          {selected && <IconCheckOutlineRegular className={css.check} />}
        </button>
        {subOpen && entry.submenu !== undefined && (
          <div
            className={clsx(
              css.submenu,
              compact && css.compactList,
              submenuPlacement === 'start' && css.submenuStart,
            )}
            role="menu"
            data-submenu
          >
            {entry.submenu.map(sub => (
              <button
                key={sub.id}
                type="button"
                role="menuitem"
                className={css.item}
                disabled={sub.disabled}
                onClick={() => { onSelect(sub.id) }}
              >
                {sub.icon !== undefined && <span className={css.itemIcon}>{sub.icon}</span>}
                <span className={css.itemLabel}>{sub.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    )
  }

  // Portal lists render hidden until placed: the placement effect measures
  // this pre-render in the same commit, so the first painted frame is
  // already at the final position (with getAnchorRect returning null the
  // list simply stays hidden).
  const listStyle: CSSProperties | undefined = (() => {
    const base = portal ? (fixedPos ?? MEASURE_STYLE) : undefined
    if (listMaxHeight === undefined) return base
    const maxHeight = typeof listMaxHeight === 'number' ? `${listMaxHeight}px` : listMaxHeight
    return base === undefined ? { maxHeight } : { ...base, maxHeight }
  })()
  const list = open && (
    <div
      ref={listRef}
      className={clsx(css.list, dense && css.denseList, compact && css.compactList, scrollable && css.scrollable, portal && css.portal, side === 'top' && !portal && css.sideTop, align === 'end' && !portal && css.alignEnd, listClassName)}
      style={listStyle}
      role="menu"
      // DSH MenuSurface stamped `data-menu-material="translucent"` — glass /
      // wallpaper float rules key off it.
      data-menu-material="translucent"
      // React portals bubble synthetic events through the REACT tree: without
      // this stop, an item click re-fires the anchor row's own onClick
      // (open/toggle) after onSelect.
      onClick={(e) => { e.stopPropagation() }}
    >
      {header !== undefined && header !== null && (
        <div className={css.header} role="presentation" onClick={(e) => { e.stopPropagation() }}>
          {header}
        </div>
      )}
      <div className={css.viewport} role="presentation">
        {items.map(renderEntry)}
      </div>
      {footer !== undefined && footer.length > 0 && (
        <div className={css.footer} role="presentation">
          {footer.map(renderEntry)}
        </div>
      )}
    </div>
  )

  // Pointer-leave dismissal watches the WRAPPER, not the list: React's
  // enter/leave traversal runs over the React tree, so trigger and portaled
  // list are one region here. Aiming back at the trigger, or crossing the 4px
  // gap between them, therefore never counts as leaving.
  //
  // A portal Menu with no in-flow anchor (ContextMenuHost) must not leave an
  // empty inline-flex in the shell tree — that line box after AppFrame pops a
  // body scrollbar and squeezes the layout for the life of the menu.
  const detachedHost = portal && (anchor === null || anchor === undefined || anchor === false)
  return (
    <span
      ref={rootRef}
      className={clsx(css.root, detachedHost && css.detachedRoot, className)}
      onPointerEnter={closeOnPointerLeave ? cancelClose : undefined}
      onPointerLeave={closeOnPointerLeave ? () => { if (open) armClose() } : undefined}
    >
      {anchor}
      {portal ? (list !== false && createPortal(list, document.body)) : list}
    </span>
  )
}
