/**
 * Background-job plugin, browser half: contributes one session-header action
 * that renders this session's `ctx.jobs` records. The data arrives entirely
 * through the `jobsBySession` list mirror, so the plugin issues no RPC and
 * holds no state of its own beyond popover visibility.
 */
import type { ClientContext, SessionId } from '@xrkseek/client-runtime/client'
import { JobListAction, type JobListInjected } from './JobListAction.tsx'
import { JobInputDock } from './JobInputDock.tsx'
import type {} from '@xrkseek/client-locale/client'
import { en, ja, NS, zh, type JobKey } from './locales.ts'

declare module '@xrkseek/client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Background-job list copy. */
    'job': JobKey
  }
}

export type { JobListActionProps, JobListInjected } from './JobListAction.tsx'

/** Required services for locale registration and header-slot contribution. */
export const inject = ['sessions', 'slots', 'locale']

/**
 * Client plugin body: register the dictionaries and the header action.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja }), 'ui-job: dictionaries')
  const sessions = ctx.sessions
  const jobActions = (ownerSessionId: SessionId): JobListInjected => ({
    async killJob(jobId) {
      const session = sessions.binding(ownerSessionId)?.session
      if (!session) throw new Error('session unavailable')
      const result = await session.killJob(jobId)
      if (!result.ok) throw new Error(result.error.message)
    },
    async backgroundJob(jobId) {
      const session = sessions.binding(ownerSessionId)?.session
      if (!session) throw new Error('session unavailable')
      const result = await session.backgroundJob(jobId)
      if (!result.ok) throw new Error(result.error.message)
    },
  })
  ctx.slots.inject(
    'conversation.session.header.actions',
    () => ctx.slots.register({
      name: 'conversation.session.header.actions',
      id: 'job-list',
      // After the subagent catalog: session lineage reads before process work.
      order: 20,
      locale: NS,
      inject: jobActions,
    }, JobListAction),
  )
  ctx.slots.inject(
    'conversation.input.dock',
    () => ctx.slots.register({
      name: 'conversation.input.dock',
      id: 'job-dock',
      // After Todo (0), before wait-yield (6) / Goal (10): live jobs next to
      // soft-detach — kill/background ≠ 「停止等待」.
      order: 5,
      locale: NS,
      inject: jobActions,
    }, JobInputDock),
  )
}
