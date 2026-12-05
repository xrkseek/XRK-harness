// HoverCard: delayed hover-preview card portaled to document.body.
// Same portal mechanics as Menu: the wrapper span supplies the anchor rect.
// Prefer the right of the anchor; if that overflows the viewport, flip left
// or drop below so the card does not hang into the main pane. Phone / coarse
// pointers never open — hover previews are a fine-pointer affordance.
// The card is reachable: it takes pointer events, and leaving the anchor only
// arms a grace-delayed close. The portaled card is a React child of the
// wrapper, so one pair of wrapper handlers covers anchor and card alike.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { writeClipboard } from './clipboard.ts'
import { usePointerGrace } from './pointer-grace.ts'
import css from './HoverCard.module.css'

/**
 * Render an anchor with a hover-triggered preview card.
 * @param props.anchor - the hover target (rendered in place inside a wrapper span).
 * @param props.content - card content; the pointer may rest on it, so it is
 * readable and selectable, but it carries no dismissal affordance of its own.
 * @param props.openDelayMs - hover dwell before the card shows (default 500).
 * @param props.disabled - suppress opening; turning true closes an open card.
 * @param props.copyText - optional primary value copied by activation and
 * included in the card's accessible name.
 * @param props.copyLabel - accessible activation-label prefix (default "复制").
 * @param props.copiedLabel - visible success label (default "复制成功").
 * @returns anchor wrapper with the conditional portaled card.
 */
export function HoverCard({
  anchor, content, openDelayMs = 500, disabled = false,
  copyText, copyLabel = '复制', copiedLabel = '复制成功',
}: {
  anchor: ReactNode
  content: ReactNode
  openDelayMs?: number
  disabled?: boolean
  copyText?: string | undefined
  copyLabel?: string | undefined
  copiedLabel?: string | undefined
}) {
  const rootRef = useRef<HTMLSpanElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const copyHeightRef = useRef<number | null>(null)
  const copyEpochRef = useRef(0)
  const copyingRef = useRef(false)
  const mountedRef = useRef(true)
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const [copied, setCopied] = useState(false)

  /** Fine-pointer hover only — phone / touch never get the floating preview. */
  const hoverCapable = (): boolean => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return false
    if (document.documentElement.hasAttribute('data-xrk-layout-phone')) return false
    if (typeof window.matchMedia !== 'function') return true
    return window.matchMedia('(hover: hover) and (pointer: fine)').matches
  }

  const clearCopied = useCallback(() => {
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = null
    }
    copyHeightRef.current = null
    setCopied(false)
  }, [])

  const close = useCallback(() => {
    copyEpochRef.current += 1
    clearCopied()
    setOpen(false)
  }, [clearCopied])

  const { arm: armClose, cancel: cancelClose } = usePointerGrace(close)

  const clearTimer = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }

  // Owner disabling mid-hover (menu opened, drag started) closes immediately.
  useEffect(() => {
    if (!disabled) return
    clearTimer()
    cancelClose()
    close()
  }, [disabled, cancelClose, close])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      copyEpochRef.current += 1
      clearTimer()
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current)
        copyTimerRef.current = null
      }
    }
  }, [])

  // Fixed-position from the anchor rect before paint; track the anchor while
  // open (capture-phase scroll catches nested panes), as in Menu portal mode.
  useLayoutEffect(() => {
    if (!open) { setPos(null); return }
    const place = () => {
      const wrapper = rootRef.current
      /* v8 ignore next -- the ref is attached before the layout effect runs and the listeners die with it. */
      if (wrapper === null) return
      const r = wrapper.getBoundingClientRect()
      const gap = 8
      const margin = 8
      const cardW = cardRef.current?.offsetWidth
        ?? Math.min(244, window.innerWidth - 24)
      const h = cardRef.current?.offsetHeight ?? 0
      const spaceRight = window.innerWidth - margin - (r.right + gap)
      const spaceLeft = r.left - gap - margin
      let left: number
      let top: number
      if (spaceRight >= cardW) {
        left = r.right + gap
        top = r.top
      } else if (spaceLeft >= cardW) {
        left = r.left - cardW - gap
        top = r.top
      } else {
        // Not enough side room (narrow sidebar / phone drawer): sit under the row.
        left = Math.min(
          Math.max(margin, r.left),
          window.innerWidth - cardW - margin,
        )
        top = r.bottom + gap
      }
      if (h > 0 && top + h > window.innerHeight - margin) {
        top = Math.max(margin, window.innerHeight - h - margin)
      }
      if (left < margin) left = margin
      setPos({ left, top })
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open])

  // The first placement ran before the card mounted (height/width read 0):
  // once measurable, re-run the same placer so side-flip / bottom clamp settle.
  useLayoutEffect(() => {
    if (!open || pos === null) return
    /* v8 ignore next -- the card is mounted whenever pos is set, so the ref is attached here. */
    const card = cardRef.current
    if (card === null) return
    const h = card.offsetHeight
    const w = card.offsetWidth
    if (h <= 0 && w <= 0) return
    const wrapper = rootRef.current
    if (wrapper === null) return
    const r = wrapper.getBoundingClientRect()
    const gap = 8
    const margin = 8
    const cardW = w > 0 ? w : Math.min(244, window.innerWidth - 24)
    const spaceRight = window.innerWidth - margin - (r.right + gap)
    const spaceLeft = r.left - gap - margin
    let left: number
    let top: number
    if (spaceRight >= cardW) {
      left = r.right + gap
      top = r.top
    } else if (spaceLeft >= cardW) {
      left = r.left - cardW - gap
      top = r.top
    } else {
      left = Math.min(Math.max(margin, r.left), window.innerWidth - cardW - margin)
      top = r.bottom + gap
    }
    if (h > 0 && top + h > window.innerHeight - margin) {
      top = Math.max(margin, window.innerHeight - h - margin)
    }
    if (left < margin) left = margin
    if (left !== pos.left || top !== pos.top) setPos({ left, top })
  }, [open, pos])

  const copy = async (text: string): Promise<void> => {
    if (copied || copyingRef.current) return
    const payload = text.trim() === '' ? '' : text
    if (payload.trim() === '') return
    copyingRef.current = true
    const copyEpoch = copyEpochRef.current
    const accepted = await writeClipboard(payload)
    copyingRef.current = false
    const card = cardRef.current
    if (!accepted || !mountedRef.current || copyEpoch !== copyEpochRef.current || card === null) return
    const height = card.offsetHeight
    copyHeightRef.current = height > 0 ? height : null
    setCopied(true)
    copyTimerRef.current = setTimeout(clearCopied, 1000)
  }

  const copyable = typeof copyText === 'string' && copyText.trim() !== ''
  const card = open && pos !== null && (
    <div
      ref={cardRef}
      className={`${css.card}${copyable ? ` ${css.copyable}` : ''}${copied ? ` ${css.feedback}` : ''}`}
      style={{ ...pos, minHeight: copied && copyHeightRef.current !== null ? copyHeightRef.current : undefined }}
      role={copyable ? 'button' : undefined}
      tabIndex={copyable ? 0 : undefined}
      aria-label={copyable ? `${copyLabel}: ${copyText}` : undefined}
      onClick={copyable
        ? (e) => {
          const selection = window.getSelection()
          if (selection !== null && !selection.isCollapsed) {
            for (let i = 0; i < selection.rangeCount; i += 1) {
              if (selection.getRangeAt(i).intersectsNode(e.currentTarget)) return
            }
          }
          void copy(copyText)
        }
        : undefined}
      onKeyDown={copyable
        ? (e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return
          e.preventDefault()
          void copy(copyText)
        }
        : undefined}
    >
      {copied ? <span className={css.copied} aria-hidden="true">{copiedLabel}</span> : content}
    </div>
  )

  return (
    <span
      ref={rootRef}
      className={css.root}
      onPointerEnter={() => {
        if (disabled || !hoverCapable()) return
        // Coming back inside during the grace (the gap, or the card itself)
        // keeps the current card rather than restarting the dwell.
        cancelClose()
        if (open) return
        clearTimer()
        timerRef.current = setTimeout(() => { setOpen(true) }, openDelayMs)
      }}
      onPointerLeave={() => {
        clearTimer()
        // Leaving a closed card schedules a no-op close; only arm while
        // open, matching Menu's shape.
        if (open) armClose()
      }}
      // A press inside the anchor (row click, menu trigger) dismisses the
      // card immediately, without waiting for the owner to flip `disabled`.
      // Capture presses reach this handler from the card too — it is a React
      // child of the wrapper — but a press there starts a selection, so the
      // card must stay mounted under it (and the browser's click with it).
      onPointerDownCapture={(e) => {
        if (cardRef.current?.contains(e.target as Node)) return
        clearTimer()
        cancelClose()
        close()
      }}
    >
      {anchor}
      {open && copyable && <span className={css.status} role="status">{copied ? copiedLabel : ''}</span>}
      {card !== false && createPortal(card, document.body)}
    </span>
  )
}
