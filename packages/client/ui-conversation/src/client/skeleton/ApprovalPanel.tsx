// ApprovalPanel: the composer-takeover approval prompt (designer draft
// approval.png), registered as a selector-routed entry of the
// conversation-declared composer chain. While an approval question is
// pending, this panel occupies the composer slot in place of the InputBar:
// an amber "Waiting for approval" strip on the card top, the model's
// justification as the headline, the paired command in muted code text, and
// a right-aligned refuse/allow action row. Justification and command are
// unbounded model text, so they scroll inside the card at the shared composer
// cap (`data-approval-scroll`) and the action row stays outside it — the
// buttons must be reachable no matter how long the command is.
// One-shot: the buttons disable
// after a click and the panel leaves (the InputBar returns) on the broadcast
// resolved frame.

import { useMemo, useState } from 'react'
import { Button } from '@xrkseek/client-ui-primitives'
import type { RunningToolCall } from '@xrkseek/client-runtime/client'
import { PendingApproval, type ApprovalComposerProps } from '../contract/slots.ts'
import { rootToolCall } from '../chat/tool-node-reader.ts'
import css from './ApprovalPanel.module.css'

/** Extract the shell command from an approval's paired running call (bash-family args carry `command`); undefined hides the line. */
export function commandOf(call: RunningToolCall | undefined): string | undefined {
  if (call === undefined) return undefined
  try {
    const args = JSON.parse(call.argsRaw) as Record<string, unknown>
    return typeof args.command === 'string' ? args.command : undefined
  } catch {
    // Unparseable model args: the panel still renders, just without the command line.
    return undefined
  }
}

/**
 * Composer takeover boundary: mints the domain face on the carrier's stable
 * identity and remounts the flow per request key, so the one-shot answered
 * latch never leaks to the next pending approval.
 * @param props - the selector-matched pending approval carrier plus the framework standard kit.
 * @returns The approval prompt for this request.
 */
export function ApprovalPanel(props: ApprovalComposerProps) {
  const approval = useMemo(() => new PendingApproval(props.matched), [props.matched])
  const command = props.useSession((snapshot) => {
    if (approval.callId === undefined) return undefined
    const root = rootToolCall(snapshot, approval.callId)
    if (root === undefined) return undefined
    return root.callId === approval.callId && !('kind' in root) ? commandOf(root) : undefined
  })
  const localized =
    approval.displayReason === undefined
      ? undefined
      : props.resolveReason(approval.displayReason)
  return (
    <ApprovalFlow
      key={approval.key}
      pending={approval}
      t={props.t}
      {...command === undefined ? {} : { command }}
      {...localized === undefined ? {} : { localized }}
    />
  )
}

function ApprovalFlow({ pending, command, localized, t }: {
  pending: PendingApproval
  command?: string
  /** Resolved displayReason for the active locale (wins over English reason). */
  localized?: string
  t: ApprovalComposerProps['t']
}) {
  // Local one-shot latch: the panel leaves only when the resolved frame
  // lands; until then the buttons must not re-fire. An answer failure
  // (rejected receipt / transport) re-arms them for retry and surfaces why.
  const [answered, setAnswered] = useState(false)
  const [answerError, setAnswerError] = useState<string | null>(null)
  const answer = (outcome: 'allowed-once' | 'whitelisted' | 'rejected'): void => {
    setAnswered(true)
    setAnswerError(null)
    void pending.answer(outcome).catch((reason: unknown) => {
      setAnswered(false)
      const detail = reason instanceof Error ? reason.message : String(reason)
      setAnswerError(t('approval.answerFailed', {
        reason: detail.trim() === '' ? t('band.pressFailed.fallback') : detail,
      }))
    })
  }
  const category = pending.category
  const pathOverreach = category === 'path-overreach'
  const headline = localized
    ?? pending.reason
    ?? (category === 'network'
      ? t('approval.network', {
        host: pending.networkHost ?? pending.toolName,
        protocol: pending.networkProtocol ?? 'https',
      })
      : pathOverreach
        ? t('approval.pathOverreach', { toolName: pending.toolName })
        : category === 'escalation'
          ? t('approval.escalationDetail', { toolName: pending.toolName })
          : t('approval.escalation', { toolName: pending.toolName }))
  const badge =
    category === 'network'
      ? t('approval.badge.network')
      : pathOverreach
        ? t('approval.badge.pathOverreach')
        : category === 'escalation'
          ? t('approval.badge.escalation')
          : t('approval.badge.tool')
  return (
    <div className={css.root} data-approval-key={pending.key} data-approval-category={category ?? 'tool'}>
      <div className={css.card}>
        <div className={css.strip}>
          <span className={css.dot} />
          {pathOverreach ? t('approval.waitingPath') : t('approval.waiting')}
          <span className={css.badge}>{badge}</span>
        </div>
        {/* Tab stop: the region scrolls once the command passes the cap and
            holds nothing focusable of its own, so without one a keyboard-only
            user cannot reach the command's tail before answering. */}
        <div className={css.body} data-approval-scroll="" tabIndex={0} role="group" aria-label={t('approval.detail.aria')}>
          <div className={css.headline}>{headline}</div>
          {category === 'network' && pending.networkHost !== undefined && (
            <div className={css.command}>
              {pending.networkProtocol ?? 'https'}://{pending.networkHost}
            </div>
          )}
          {command !== undefined && <div className={css.command}>{command}</div>}
        </div>
        <div className={css.actionRow} aria-busy={answered || undefined}>
          <Button
            variant="outline"
            className={css.reject}
            disabled={answered}
            data-cordis-decline=""
            onClick={() => { answer('rejected') }}
          >
            {answered ? t('approval.submitting') : t('approval.reject')}
          </Button>
          {pathOverreach && (
            <Button variant="outline" disabled={answered} onClick={() => { answer('whitelisted') }}>
              {answered ? t('approval.submitting') : t('approval.whitelist')}
            </Button>
          )}
          <Button
            variant="primary"
            disabled={answered}
            data-cordis-approve=""
            onClick={() => { answer('allowed-once') }}
          >
            {answered ? t('approval.submitting') : t('approval.allowOnce')}
          </Button>
        </div>
        {answerError === null ? null : (
          <p className={css.error} role="alert">{answerError}</p>
        )}
      </div>
    </div>
  )
}
