// Modal: controlled full-viewport dialog (create-workspace and similar).
// The overlay portals to this document's body so ancestor stacking contexts
// cannot leave sticky page controls above the mask (and so Settings can mark
// `#root` inert without inerting the dialog). This is still an in-page
// WebUI dialog; it never creates or targets another browser/native window.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import {
  isTopEscapeLayer,
  popEscapeLayer,
  pushEscapeLayer,
} from './escape-layer.ts'
import { IconCloseOutlineRegular } from './icons/index.tsx'
import { useShellFrameOverlay } from './shell-frame.ts'
import css from './Modal.module.css'

/**
 * Everything a keyboard can land on. `tabindex="-1"` is excluded on purpose:
 * it marks a programmatically-focusable stop, not one the user tabs through.
 * `[hidden]` and `aria-hidden` subtrees are unreachable by definition, and a
 * trap that counts them will happily pull focus into something invisible.
 */
const FOCUSABLE = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  'summary',
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex^="-"])',
].join(',')

/** The controls worth landing on first: typing into a dialog should not start at the close button. */
const TEXT_ENTRY = /^(input|select|textarea)$/i

/**
 * Exit window for the mask/card fade. Must match `modal-dialog-out` /
 * `modal-mask-out` in `Modal.module.css` — the node stays mounted exactly this
 * long so the animation can play, then unmounts.
 */
const EXIT_MS = 120

/** Instant teardown when the user asked for less motion. */
function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function tabbable(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.hasAttribute('hidden') && el.getAttribute('aria-hidden') !== 'true',
  )
}

/**
 * Render a centered modal over a blurred page mask.
 * @param props.open - whether the dialog is showing.
 * @param props.onClose - Escape or mask click.
 * @param props.title - dialog heading (aria-label in every mode).
 * @param props.closeLabel - accessible close-button label.
 * @param props.description - optional supporting sentence under the title.
 * @param props.children - body (inputs, etc.).
 * @param props.footer - action row (Cancel / Create).
 * @param props.contentClassName - optional class on the header+body shell
 * (`.content`). Height / flex only — never `overflow` or padding that fights
 * `.body`. The sole scrollport is `[data-modal-body]`.
 * @param props.headless - render children directly in the card (no default
 * header/close/body chrome) for dialogs whose figma frame owns its own
 * header structure; mask, card, Escape, and aria-label remain.
 * @param props.closeLabel - close-button aria label; the owner passes
 * localized copy (this package is cordis-free, so copy arrives via props).
 * @returns null when closed; otherwise the overlay tree.
 */
export function Modal({
  open, onClose, title, closeLabel = 'Close', description, children, footer, className, contentClassName, headless = false,
  layout = 'default',
  shortcutModal,
}: {
  open: boolean
  onClose: () => void
  title: string
  closeLabel?: string
  description?: string
  children?: ReactNode
  footer?: ReactNode
  className?: string
  /** Shell class on `.content` — not the scrollport. Do not set overflow here. */
  contentClassName?: string
  headless?: boolean
  /**
   * Phone layout contract (single source of truth — callers must not force
   * `height: 100%` / bottom sheets on top of this):
   * - `default`: form / browse / list cards, centered, keyboard-lifted.
   * - `inset`: short confirms (delete / error / retry / progress).
   * Settings · Plugins · announcements may still go tall via className; they
   * stay centered cards, never system `prompt`/`confirm` or bottom-glued sheets.
   *
   * Soft keyboard: browser uses root padding-bottom + `--xrk-keyboard-inset`
   * once (do not also subtract the inset from dialog max-height). Flutter APP
   * pins `#root` and zeroes the CSS inset — this overlay mirrors `#root`'s box.
   *
   * Scroll: `.body` (`data-modal-body`) is the only overflow-y scroller in both
   * layouts. Cap height on `.dialog` / `className`, never on `contentClassName`
   * with a second overflow.
   */
  layout?: 'default' | 'inset'
  /**
   * DSH dialog name for community CSS (`[data-shortcut-modal='settings']` /
   * `shortcuts`). Optional — only stamp when the caller owns a known gate.
   */
  shortcutModal?: string
}) {
  // Captured in the effect body, not read from the ref in the cleanup: by the
  // time cleanup runs the dialog is already unmounted and the ref is null.
  const dialogRef = useRef<HTMLDivElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  // Callers pass `onClose={() => {}}` inline, so it is a fresh function on every
  // render. Depending on it would tear the focus contract down and rebuild it
  // each time the dialog re-renders — which parks focus on the first field
  // halfway through whatever the user was doing. The effect keys on `open`
  // alone and reads the handler through a ref, so opening is the only trigger.
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  // `closed` → nothing rendered, `open` → visible, `closing` → still mounted so
  // the exit animation can finish. Without the middle state the dialog vanished
  // on the same frame `open` flipped, which is why every modal in the app used
  // to cut instead of transition.
  const [phase, setPhase] = useState<'open' | 'closing' | 'closed'>(open ? 'open' : 'closed')

  useEffect(() => {
    if (open) {
      setPhase('open')
      return
    }
    setPhase((prev) => (prev === 'open' ? 'closing' : prev))
  }, [open])

  useEffect(() => {
    if (phase !== 'closing') return
    const timer = setTimeout(() => setPhase('closed'), prefersReducedMotion() ? 0 : EXIT_MS)
    return () => clearTimeout(timer)
  }, [phase])

  // APP shell: keep the body-portaled overlay inside the pinned `#root` band.
  useShellFrameOverlay(overlayRef, phase !== 'closed')

  // Open must show the top of the body — never inherit a mid-list scrollTop
  // from a previous visit while the closing animation kept the node mounted.
  useLayoutEffect(() => {
    if (!open) return
    const body = dialogRef.current?.querySelector<HTMLElement>('[data-modal-body]')
    if (body) body.scrollTop = 0
  }, [open])

  useEffect(() => {
    if (!open) return
    const dialog = dialogRef.current
    // Whoever opened the dialog is where focus belongs when it closes again.
    const restoreTo = document.activeElement as HTMLElement | null
    // Innermost open Modal owns Escape — not registration order.
    const escapeToken = pushEscapeLayer()

    // Move focus in before anything else, so a screen reader announces the
    // dialog rather than leaving the user on the page behind it. A dialog with
    // no focusable content still needs the container itself as a stop, which
    // is why it carries tabIndex={-1}.
    const stops = dialog ? tabbable(dialog) : []
    // Prefer an explicit autoFocus control (footer Cancel, etc.) over the
    // chrome close button, which is otherwise the first tabbable stop.
    // Button sets data-autofocus when autoFocus is true; React alone may leave
    // neither the HTML attribute nor a reliable IDL property in jsdom.
    const autoFocused = stops.find((el) => (
      el.hasAttribute('data-autofocus')
      || el.hasAttribute('autofocus')
      || (el as HTMLButtonElement | HTMLInputElement).autofocus === true
    ))
    const firstField = stops.find((el) => TEXT_ENTRY.test(el.tagName))
    ;(autoFocused ?? firstField ?? stops[0] ?? dialog)?.focus()

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Nested Modal: outer listener is registered first; skip unless top.
        if (!isTopEscapeLayer(escapeToken)) return
        // stopImmediatePropagation: sibling document keydown listeners
        // (SettingsPanel, …) must not also close on this same Escape (B-4).
        e.preventDefault()
        e.stopImmediatePropagation()
        onCloseRef.current()
        return
      }
      if (e.key !== 'Tab' || !dialog) return
      // Focus trap. Without it, Tab walks straight out of the dialog into the
      // page behind, which `aria-modal="true"` promises cannot happen.
      const items = tabbable(dialog)
      if (items.length === 0) { e.preventDefault(); dialog.focus(); return }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (!e.shiftKey && (active === last || !dialog.contains(active))) {
        e.preventDefault(); first?.focus()
      } else if (e.shiftKey && (active === first || !dialog.contains(active))) {
        e.preventDefault(); last?.focus()
      }
    }

    // Phone soft keyboard: keep the focused field inside the scrollable body
    // once VV / shell insets have settled (composer already owns the seat).
    const onFocusIn = (e: FocusEvent): void => {
      const target = e.target
      if (!(target instanceof HTMLElement) || dialog === null) return
      if (!TEXT_ENTRY.test(target.tagName)) return
      if (!dialog.contains(target) || typeof target.scrollIntoView !== 'function') return
      window.requestAnimationFrame(() => {
        target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      })
    }

    document.addEventListener('keydown', onKeyDown)
    dialog?.addEventListener('focusin', onFocusIn)
    return () => {
      popEscapeLayer(escapeToken)
      document.removeEventListener('keydown', onKeyDown)
      dialog?.removeEventListener('focusin', onFocusIn)
      // Only restore if the trigger still exists: a dialog can be torn down by
      // the very action that closed it (delete-a-row, submit-and-navigate),
      // and focusing a detached node silently drops focus to <body>.
      if (restoreTo && document.contains(restoreTo)) restoreTo.focus()
    }
  }, [open])

  // Narrow CSS *or* Flutter `data-xrk-layout-phone` (WebView often >767px).
  // One attribute drives phone chrome — do not duplicate the CSS under both gates.
  const readPhoneChrome = (): boolean => {
    if (typeof document === 'undefined') return false
    if (document.documentElement.hasAttribute('data-xrk-layout-phone')) return true
    return typeof window.matchMedia === 'function'
      && window.matchMedia('(max-width: 767px)').matches
  }
  const [phoneChrome, setPhoneChrome] = useState(readPhoneChrome)
  useEffect(() => {
    if (phase === 'closed') return
    const sync = (): void => {
      setPhoneChrome(readPhoneChrome())
    }
    sync()
    const mq = typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 767px)')
      : null
    mq?.addEventListener('change', sync)
    window.addEventListener('resize', sync)
    return () => {
      mq?.removeEventListener('change', sync)
      window.removeEventListener('resize', sync)
    }
  }, [phase])

  if (phase === 'closed') return null

  return createPortal((
    <div
      ref={overlayRef}
      className={css.root}
      role="presentation"
      data-state={phase}
      data-layout={layout === 'inset' ? 'inset' : undefined}
      data-phone={phoneChrome ? '' : undefined}
    >
      <div className={css.mask} aria-hidden="true" onClick={onClose} />
      <div
        ref={dialogRef}
        className={clsx(css.dialog, className)}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-shortcut-modal={shortcutModal}
        /* Programmatic-only stop: reachable by the trap, absent from Tab order
           until the dialog holds nothing else focusable. */
        tabIndex={-1}
      >
        {headless
          ? children
          : (
            <>
              <div className={clsx(css.content, contentClassName)}>
                <div className={css.header}>
                  <h2 className={css.title}>{title}</h2>
                  <button type="button" className={css.close} aria-label={closeLabel} onClick={onClose}>
                    <IconCloseOutlineRegular size={14} />
                  </button>
                </div>
                {description !== undefined && description !== '' && (
                  <p className={css.description}>{description}</p>
                )}
                {children !== undefined && (
                  <div className={css.body} data-modal-body>
                    {children}
                  </div>
                )}
              </div>
              {footer !== undefined && <div className={css.footer}>{footer}</div>}
            </>
          )}
      </div>
    </div>
  ), document.body)
}
