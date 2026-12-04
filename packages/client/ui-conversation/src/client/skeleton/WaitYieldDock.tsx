/**
 * Soft-detach wait_agent / peer / foreground subagent — one 「停止等待」 control.
 * Ends the wait only (job.background posture); children / peers keep running.
 * Hard Stop / session.cancel aborts the turn — this dock must never imply that.
 *
 * Visibility follows `host/session-wait-yield` (ConversationSnapshot.waitYield),
 * not tool-name heuristics — Stop's optimistic running:false must not clear it.
 *
 * Three outcomes after click: detached (cleared), already-idle (cleared + toast),
 * or RPC/binding failure (visible error — never silent).
 */
import { useCallback, useRef, useState } from 'react'
import type { PropsLocale, PropsRuntime } from '@xrkseek/client-ui-slots'
import type { ClientContext, SessionId } from '@xrkseek/client-runtime/client'
import {
  IconClockOutlineRegular,
  IconInfoOutlineRegular,
  Toast,
} from '@xrkseek/client-ui-primitives'
import { NS } from '../locales.ts'
import css from './WaitYieldDock.module.css'

export type WaitYieldDockInjected = {
  yieldWait(): Promise<{ ok: true; detached: boolean } | { ok: false; message: string }>
}

export type WaitYieldDockProps =
  PropsRuntime<'conversation.input.dock'>
  & WaitYieldDockInjected
  & PropsLocale<'conversation'>

export function WaitYieldDock({ useSession, yieldWait, t }: WaitYieldDockProps) {
  const wait = useSession((s) => s.waitYield)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<{ seq: number; text: string } | null>(null)
  const toastSeq = useRef(0)
  const dockRef = useRef<HTMLElement | null>(null)
  const showToast = useCallback((text: string) => {
    toastSeq.current += 1
    setToast({ seq: toastSeq.current, text })
  }, [])
  const toastAnchor = (): HTMLElement | null =>
    dockRef.current?.closest<HTMLElement>('[data-composer-card]')
    ?? document.querySelector<HTMLElement>('[data-composer-card]')

  if (wait === null) {
    return toast !== null
      ? (
        <Toast
          key={toast.seq}
          text={toast.text}
          icon={<IconInfoOutlineRegular size={16} />}
          anchor={toastAnchor()}
          onDone={() => { setToast(null) }}
        />
      )
      : null
  }

  const peer = wait.kind === 'peer_wait'
  const stacked = wait.count > 1
  const kindLabel = wait.kind === 'wait_agent'
    ? t('wait.dock.kind.wait_agent')
    : peer
      ? t('wait.dock.kind.peer_wait')
      : t('wait.dock.kind.subagent_foreground')
  const subject = wait.label?.trim() || ''
  const title = subject || kindLabel
  // Peer waits are not "children" — caption/hint must not say 子任务 / children.
  // Stacked waits: one dock, one button — yield aborts every live attachment.
  const hint = stacked
    ? t(peer ? 'wait.dock.hintMulti.peer' : 'wait.dock.hintMulti', { count: wait.count })
    : subject
      ? t(peer ? 'wait.dock.hintLabeled.peer' : 'wait.dock.hintLabeled', { label: subject })
      : t(peer ? 'wait.dock.hint.peer' : 'wait.dock.hint')
  const caption = stacked
    ? t(peer ? 'wait.dock.captionMulti.peer' : 'wait.dock.captionMulti', { count: wait.count })
    : t(peer ? 'wait.dock.caption.peer' : 'wait.dock.caption')
  const aria = stacked
    ? `${t('wait.dock.detach')} · ${kindLabel} · ${wait.count}`
    : `${t('wait.dock.detach')} · ${kindLabel}`

  return (
    <>
      <section
        ref={dockRef}
        className={css.root}
        data-testid="wait-yield-dock"
        data-kind={wait.kind}
        data-count={wait.count}
        data-busy={busy || undefined}
        aria-label={aria}
      >
        <div className={css.body}>
          <div className={css.row}>
            <span className={css.lead} aria-hidden="true">
              <span className={css.pulse} data-busy={busy || undefined}>
                <IconClockOutlineRegular className={css.pulseIcon} size={14} />
              </span>
            </span>
            <div className={css.copy}>
              {subject || stacked ? (
                <span className={css.eyebrow}>
                  {stacked ? t('wait.dock.multiEyebrow', { kind: kindLabel, count: wait.count }) : kindLabel}
                </span>
              ) : null}
              <span className={css.title} title={title}>{title}</span>
              <span className={css.hint}>{caption}</span>
            </div>
            <button
              type="button"
              className={css.detach}
              disabled={busy}
              title={hint}
              aria-label={hint}
              aria-busy={busy || undefined}
              onClick={() => {
                if (busy) return
                setBusy(true)
                setError(null)
                void yieldWait().then((outcome) => {
                  if (!outcome.ok) {
                    setError(
                      outcome.message === 'wait.dock.unavailable'
                        ? t('wait.dock.unavailable')
                        : outcome.message || t('wait.dock.failed'),
                    )
                    return
                  }
                  // Host cleared (or already idle). Dock unmounts via waitYield=null;
                  // already-idle needs an explicit toast so the click is not silent.
                  if (!outcome.detached) showToast(t('wait.dock.none'))
                }).finally(() => setBusy(false))
              }}
            >
              {busy ? t('wait.dock.detaching') : t('wait.dock.detach')}
            </button>
          </div>
          {error !== null ? (
            <div className={css.error} role="alert">{error}</div>
          ) : null}
        </div>
      </section>
      {toast !== null ? (
        <Toast
          key={toast.seq}
          text={toast.text}
          icon={<IconInfoOutlineRegular size={16} />}
          anchor={toastAnchor()}
          onDone={() => { setToast(null) }}
        />
      ) : null}
    </>
  )
}

export const waitYieldDockEntry = {
  name: 'conversation-wait-yield-dock',
  inject: ['slots', 'sessions'],
  apply(ctx: ClientContext): void {
    const sessions = ctx.sessions
    ctx.slots.inject('conversation.input.dock', () =>
      ctx.slots.register(
        {
          name: 'conversation.input.dock',
          id: 'wait-yield',
          // After Todo (0) and Job dock (5): soft-detach sits nearer the
          // composer than plan chrome, beside live jobs (kill ≠ 停止等待).
          order: 6,
          locale: NS,
          inject: (sessionId: SessionId): WaitYieldDockInjected => ({
            async yieldWait() {
              const session = sessions.binding(sessionId)?.session
              if (!session) {
                return { ok: false as const, message: 'wait.dock.unavailable' }
              }
              const result = await session.yieldWait()
              if (!result.ok) {
                return {
                  ok: false as const,
                  message: result.error.message || result.error.code,
                }
              }
              return { ok: true as const, detached: result.value.detached }
            },
          }),
        },
        WaitYieldDock,
      ))
  },
}
