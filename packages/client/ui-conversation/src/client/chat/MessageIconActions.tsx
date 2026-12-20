// Shared IconActions chrome for user and assistant messages: copy
// live, optional branch wiring, and an optional date-aware clock.

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  IconBranchOutlineRegular, IconCheckOutlineRegular, IconCloseOutlineRegular, IconCopyOutlineRegular, IconEditOutlineRegular,
  IconFolderOpenOutlineRegular, IconRefreshOutlineRegular, IconTrashOutlineRegular, Tooltip, writeClipboard,
} from '@xrkseek/client-ui-primitives'
import type { ChatViewSlotProps } from '../contract/slots.ts'
import { formatMessageClock } from './message-chrome.ts'
import { useCalendarDay } from './use-calendar-day.ts'
import css from './MessageIconActions.module.css'

export interface MessageIconActionsProps {
  /** Plain text the copy action writes. */
  text: string
  /** Unix epoch ms for the clock label; omitted for transient messages. */
  time?: number | undefined
  /** Clock before icons (user) or after (assistant). */
  clock: 'start' | 'end'
  /** Fork the session at this message; omission hides the branch action. */
  onBranch?: (() => void) | undefined
  /**
   * Restore workspace files from the nearest checkpoint at this message seq;
   * omission hides the restore action. Pair with {@link onBranch} on turn tails.
   */
  onRestore?: (() => void) | undefined
  /** Load this user message into the composer for edit-resubmit. */
  onEdit?: (() => void) | undefined
  /** Re-run from the turn-opening user prompt (not mid-turn 插话). */
  onRegenerate?: (() => void) | undefined
  /** Truncate this session in place before this message (delete this + later). */
  onDelete?: (() => void) | undefined
  /** Withdraw a still-pending mid-turn steer (Host inbox remove). */
  onWithdraw?: (() => void) | undefined
  /**
   * Keep edit/delete in the row while this bubble is still a local echo.
   * The buttons stay unavailable until the durable seq exists, so the
   * icon row does not grow when the log write lands.
   */
  reserveEditDelete?: boolean | undefined
  /**
   * This turn cannot be cut at all (still streaming, aborted mid-turn), so the
   * branch control stays visible but unavailable.
   */
  branchUnavailable?: boolean | undefined
  /**
   * Regenerate / restore stay unavailable while later same-turn chat nodes
   * exist (tip of a settled turn). Restore is files-only; regenerate cuts the
   * log. Branch does not need the tip: Host anchors a turn-cut fork on the
   * first `turn/end` at or after the seq. Defaults to `branchUnavailable` so
   * callers that gate everything at once keep their previous behaviour.
   */
  tipUnavailable?: boolean | undefined
  /** Parent layout class composed onto the actions row. */
  className?: string | undefined
  /**
   * Slot-rendered actions owned by independent plugins, placed between the
   * built-in copy and branch controls.
   */
  extraActions?: ReactNode
  /**
   * Icon-row Turn-stat triggers (TurnTimePanel / TurnUsagePanel), seated after
   * the branch control at the end of the icon cluster.
   */
  usageAction?: ReactNode
  /** The owning view's locale seat, passed down as a plain prop. */
  t: ChatViewSlotProps['t']
}

/**
 * Copy / branch / restore (/ clock) IconActions row shared by user and assistant chrome.
 * @param props - Copy text, event time, clock side, branch callback, className.
 * @returns The actions row element.
 */
export function MessageIconActions({
  text, time, clock, onBranch, onRestore, onEdit, onRegenerate, onDelete, onWithdraw, reserveEditDelete = false, branchUnavailable = false, tipUnavailable, className,
  extraActions, usageAction, t,
}: MessageIconActionsProps) {
  const tipGated = tipUnavailable ?? branchUnavailable
  const day = useCalendarDay()
  const reasonId = useId()
  // Same success chrome as CodeBlock: a short check swap after the write,
  // gated so re-clicks during the window neither re-copy nor stack timers.
  const [copied, setCopied] = useState(false)
  const copyPending = useRef(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const copyEpoch = useRef(0)
  useEffect(() => () => {
    copyEpoch.current += 1
    copyPending.current = false
    if (copyTimer.current !== null) clearTimeout(copyTimer.current)
  }, [])
  const onCopy = useCallback(() => {
    if (copied || copyPending.current) return
    const epoch = copyEpoch.current
    copyPending.current = true
    void writeClipboard(text).then((ok) => {
      if (epoch !== copyEpoch.current) return
      copyPending.current = false
      if (!ok) return
      setCopied(true)
      copyTimer.current = window.setTimeout(() => {
        copyTimer.current = null
        setCopied(false)
      }, 1000)
    })
  }, [copied, text])
  const clockEl = time === undefined ? null : (
    <span className={clock === 'start' ? css.timeStart : css.timeEnd}>
      {formatMessageClock(time, t, day)}
    </span>
  )
  return (
    <div
      className={className === undefined ? css.actions : `${css.actions} ${className}`}
      data-clock={clock}
    >
      {clock === 'start' ? clockEl : null}
      {text.trim() !== '' && (
        <Tooltip label={copied ? t('copied') : t('copy')} side="bottom">
          <button type="button" className={css.action} aria-label={copied ? t('copied') : t('copy')} onClick={onCopy}>
            {copied ? <IconCheckOutlineRegular /> : <IconCopyOutlineRegular />}
          </button>
        </Tooltip>
      )}
      {extraActions}
      {(onEdit !== undefined || reserveEditDelete) && (
        <Tooltip
          label={onEdit === undefined ? t('message.editUnavailable') : t('message.edit')}
          side="bottom"
        >
          <button
            type="button"
            className={css.action}
            aria-label={t('message.edit')}
            aria-disabled={onEdit === undefined || undefined}
            data-unavailable={onEdit === undefined || undefined}
            onClick={onEdit === undefined ? undefined : onEdit}
          >
            <IconEditOutlineRegular />
          </button>
        </Tooltip>
      )}
      {onRegenerate !== undefined && (
        <Tooltip label={tipGated ? t('message.regenerateUnavailable') : t('message.regenerate')} side="bottom">
          <button
            type="button"
            className={css.action}
            aria-label={t('message.regenerate')}
            aria-disabled={tipGated || undefined}
            data-unavailable={tipGated || undefined}
            onClick={tipGated ? undefined : onRegenerate}
          >
            <IconRefreshOutlineRegular />
          </button>
        </Tooltip>
      )}
      {onWithdraw !== undefined && (
        <Tooltip label={t('message.withdrawSteer')} side="bottom">
          <button type="button" className={css.action} aria-label={t('message.withdrawSteer')} onClick={onWithdraw}>
            {/* Close — not trash: withdraw ≠ delete-turn; same icon as delete was confusing. */}
            <IconCloseOutlineRegular />
          </button>
        </Tooltip>
      )}
      {(onDelete !== undefined || reserveEditDelete) && (
        <Tooltip
          label={onDelete === undefined ? t('message.deleteUnavailable') : t('message.delete')}
          side="bottom"
        >
          <button
            type="button"
            className={css.action}
            aria-label={t('message.delete')}
            aria-disabled={onDelete === undefined || undefined}
            data-unavailable={onDelete === undefined || undefined}
            onClick={onDelete === undefined ? undefined : onDelete}
          >
            <IconTrashOutlineRegular />
          </button>
        </Tooltip>
      )}
      {onRestore !== undefined && (
        <Tooltip label={tipGated ? t('message.restoreUnavailable') : t('message.restore')} side="bottom">
          <button
            type="button"
            className={css.action}
            aria-label={t('message.restore')}
            aria-disabled={tipGated || undefined}
            data-unavailable={tipGated || undefined}
            onClick={tipGated ? undefined : onRestore}
          >
            <IconFolderOpenOutlineRegular />
          </button>
        </Tooltip>
      )}
      {onBranch !== undefined && (
        <Tooltip label={branchUnavailable ? t('message.branchUnavailable') : t('message.branch')} side="bottom">
          {/* Native disabled buttons do not deliver the hover/focus events Tooltip needs. */}
          <button
            type="button"
            className={css.action}
            aria-label={t('message.branch')}
            aria-disabled={branchUnavailable || undefined}
            aria-describedby={branchUnavailable ? reasonId : undefined}
            data-unavailable={branchUnavailable || undefined}
            onClick={branchUnavailable ? undefined : onBranch}
          >
            <IconBranchOutlineRegular />
          </button>
        </Tooltip>
      )}
      {onBranch !== undefined && branchUnavailable && (
        <span id={reasonId} className={css.visuallyHidden}>{t('message.branchUnavailable')}</span>
      )}
      {clock === 'end'
        ? <span className={css.endInfo}>{usageAction}{clockEl}</span>
        : usageAction}
    </div>
  )
}
