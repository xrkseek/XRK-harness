/**
 * Workspace plugin, browser half. Two registrations: WorkspaceBrowser fills
 * the sidebar shell's `sidebar.workspaces` hole (the whole browsing region),
 * and WorkspacePicker fills the conversation hero's picker hole
 * (`conversation.hero.workspace` — both hero forms). Both read real Host
 * Workspaces through the global useWorkspaces hook, and each declares its
 * own `single` directory-flow child hole for the composed picker package's
 * client half (see the contract module doc). Also contributes the archived-
 * session Settings page (unarchive + permanent delete). Export discipline:
 * packages/client/AGENTS.md.
 */
import type { ConnectionHandle } from '@xrkseek/client-connection/client'
import type { HostObservable } from '@xrkseek/client-ui-slots'
import type { ClientContext } from '@xrkseek/client-runtime/client'
import type {} from '@xrkseek/xrk-api-remotes/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@xrkseek/client-locale/client'
// Type-only: pulls the settings shell's SlotMap merge (`settings.section`).
import type {} from '@xrkseek/client-ui-settings/client'
import type {
  AgentTeamMemberRow, WorkspaceBrowserInjected, WorkspacePickerInjected,
} from './contract/slots.ts'
import { createWorkspaceViewStore } from './stores.ts'
import { WorkspaceBrowser } from './WorkspaceBrowser.tsx'
import { WorkspacePicker } from './WorkspacePicker.tsx'
import {
  ArchivedSessionsSection,
  type ArchivedSessionsSectionInjected,
} from './ArchivedSessionsSection.tsx'
import { archivedEn, archivedJa, archivedZh, type ArchivedSessionsLocaleKey } from './archived-locales.ts'
import { en, ja, zh, type WorkspaceKey } from './locales.ts'
import { bindDressingHost, bindSeatTitleLocale, PRESENCE_NS } from './dressing-scope.ts'

export type {
  DirectoryFlowOwnerProps, DirectoryFlowSlotName, DirectoryPickingHooks, DirectoryPickingInjected,
  WorkspaceBrowserInjected, WorkspaceBrowserProps, WorkspaceHostHooks, WorkspacePickerInjected,
  WorkspacePickerProps,
} from './contract/slots.ts'
export type { WorkspaceKey } from './locales.ts'
export type { ArchivedSessionsSectionInjected, ArchivedSessionsSectionProps } from './ArchivedSessionsSection.tsx'
export type { ArchivedSessionsLocaleKey } from './archived-locales.ts'

declare module '@xrkseek/client-ui-slots' {
  interface LocaleNamespaceMap {
    /** The workspace browsing region and pick/create flow copy. */
    workspace: WorkspaceKey
    /** Archived-session Settings page copy. */
    'settings.archivedSessions': ArchivedSessionsLocaleKey
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'workspace'
/** Archived-session Settings page dictionary namespace. */
const ARCHIVED_NS = 'settings.archivedSessions' as const

/**
 * Required services (cordis fiber inject). The target slots are declared by
 * the ui-sidebar / ui-conversation / ui-settings applies, whose activation
 * order relative to this one is NOT constrained: xrk.client.inject edges are
 * informational (loading/prefetch metadata, never apply sequencing) and
 * neither owner provides a waitable service. apply therefore depends on each
 * slot declaration through `slots.inject()` instead of assuming order.
 */
export const inject = ['slots', 'sessions', 'workspaces', 'locale', 'connection', 'remote', 'remote.threads', 'remote.team', 'settingsScope']

/**
 * Register the browser and picker once their slot declarations are on the
 * ledger. Inject factories return plain callbacks; data reads use the
 * framework's global hooks.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja }), 'ui-workspace: dictionaries')
  ctx.effect(
    () => ctx.locale.register(ARCHIVED_NS, { zh: archivedZh, en: archivedEn, ja: archivedJa }),
    'ui-workspace: archived-session dictionaries',
  )
  bindDressingHost(ctx.settingsScope.bind({ namespace: PRESENCE_NS }))
  const syncSeatTitleLocale = (): void => {
    const locale = ctx.locale.getSnapshot().active
    bindSeatTitleLocale(locale === 'en' || locale === 'ja' ? locale : 'zh')
  }
  syncSeatTitleLocale()
  ctx.locale.subscribe(syncSeatTitleLocale)
  const connection = ctx.get('connection') as ConnectionHandle

  const searchSessions: WorkspaceBrowserInjected['searchSessions'] = async (query, signal) => {
    const result = await ctx.sessions.search(query, signal)
    if (!result.ok) throw new Error(result.error.message)
    return result.value
  }

  // Stable per-surface occupancy sources (the renderer's hook cache keys by
  // source identity): true while the surface's directory-flow hole is filled.
  const flowSource = (hole: 'sidebar.workspaces.directoryFlow' | 'conversation.hero.workspace.directoryFlow'): HostObservable<boolean> => ({
    getSnapshot: () => ctx.slots.entries(hole).length > 0,
    subscribe: listener => ctx.slots.subscribe(hole, listener),
  })
  const browserFlowSource = flowSource('sidebar.workspaces.directoryFlow')
  const pickerFlowSource = flowSource('conversation.hero.workspace.directoryFlow')
  const browserInjected = (): WorkspaceBrowserInjected => ({
    // Explicit group actions keep their target; unscoped New Session inherits
    // the current Session Workspace before the recent-Workspace fallback.
    startSession: (workspaceId) => { ctx.workspaces.startSession(workspaceId) },
    open: (sessionId) => {
      // Archive-view rows stay clickable; opening one must restore first or the
      // cold log rejects the next prompt (`session is archived offload`).
      const archived = ctx.workspaces.list.getSnapshot().archivedSessionIds
      if (archived.includes(sessionId)) {
        void ctx.workspaces.unarchiveSession(sessionId).then(
          () => { ctx.sessions.open(sessionId) },
          () => { ctx.sessions.open(sessionId) },
        )
        return
      }
      ctx.sessions.open(sessionId)
    },
    searchSessions,
    searchResultLimit: ctx.sessions.searchResultLimit,
    renameSession: async (sessionId, title) => {
      // Row → session-face hop: rename is a per-session verb (ISession), not
      // a list-service verb; the binding resolves any listed session.
      const session = ctx.sessions.binding(sessionId)?.session
      if (session === undefined) throw new Error(`unknown session "${sessionId}"`)
      const result = await session.rename(title)
      if (!result.ok) throw new Error(result.error.message)
    },
    forkSession: async (sessionId) => {
      try {
        const childId = await ctx.sessions.fork({ sessionId, increaseTitle: true })
        ctx.sessions.open(childId)
      } catch {
        // Fork or child-rename failure keeps the current selection.
      }
    },
    renameWorkspace: async (workspaceId, title) => { await ctx.workspaces.rename(workspaceId, title) },
    deleteWorkspace: async (workspaceId) => { await ctx.workspaces.delete(workspaceId) },
    insertWorkspaceBefore: async (workspaceId, beforeWorkspaceId) => {
      await ctx.workspaces.insertBefore(workspaceId, beforeWorkspaceId)
    },
    archiveSession: async (sessionId, options) => {
      await ctx.workspaces.archiveSession(sessionId, options)
    },
    unarchiveSession: async (sessionId) => {
      await ctx.workspaces.unarchiveSession(sessionId)
    },
    pinSession: async (sessionId) => { await ctx.workspaces.pinSession(sessionId) },
    unpinSession: async (sessionId) => { await ctx.workspaces.unpinSession(sessionId) },
    pinWorkspace: async (workspaceId) => { await ctx.workspaces.pinWorkspace(workspaceId) },
    unpinWorkspace: async (workspaceId) => { await ctx.workspaces.unpinWorkspace(workspaceId) },
    insertSessionBefore: async (workspaceId, sessionId, beforeSessionId) => {
      await ctx.workspaces.insertSessionBefore(workspaceId, sessionId, beforeSessionId)
    },
    createWorkspace: input => ctx.workspaces.create(input),
    createChannel: input => ctx.workspaces.createChannel(input),
    patchChannel: input => ctx.workspaces.patchChannel(input),
    listSessionTools: async (sessionId) => {
      const response = await connection.api.sessions.tools({ sessionId })
      if (!response.result.ok) {
        throw new Error(response.result.error.message)
      }
      return {
        tools: response.result.value.tools.map((row) => ({
          name: row.name,
          description: row.description,
          surface: row.surface,
          group: row.group,
          assignLocale: row.assignLocale,
        })),
      }
    },
    listThreads: async (sessionId) => {
      const result = await ctx.remote.threads.list({ sessionId })
      if (!result.ok) throw new Error(result.error.message)
      return { threads: result.value.threads, bind: result.value.bind }
    },
    upsertThread: async (sessionId, input) => {
      const result = await ctx.remote.threads.upsert({ sessionId, ...input })
      if (!result.ok) throw new Error(result.error.message)
      await ctx.sessions.refresh()
    },
    switchThread: async (sessionId, id) => {
      const result = await ctx.remote.threads.switch({ sessionId, id })
      if (!result.ok) throw new Error(result.error.message)
      await ctx.sessions.refresh()
    },
    listTeam: async (sessionId) => {
      const result = await ctx.remote.team.list({ sessionId })
      if (!result.ok) throw new Error(result.error.message)
      return result.value.members
    },
    upsertTeamMember: async (sessionId, input) => {
      const { mintHome, ...rest } = input
      const result = await ctx.remote.team.upsert({
        sessionId,
        ...rest,
        ...(mintHome === true ? { mintHome: true } : {}),
      })
      if (!result.ok) throw new Error(result.error.message)
      const raw = result.value.member
      if (!raw || typeof raw !== 'object') {
        throw new Error('team.upsert missing member')
      }
      const row = raw as Record<string, unknown>
      const id = typeof row.id === 'string' ? row.id.trim() : ''
      if (!id) throw new Error('team.upsert missing member id')
      const homeWorkspaceId = typeof result.value.homeWorkspaceId === 'string'
        ? result.value.homeWorkspaceId
        : undefined
      // Only refresh workspace list when a home was minted / already bound —
      // nick/look edits otherwise churn the sidebar for no reason.
      if (homeWorkspaceId || mintHome === true) {
        await ctx.workspaces.refresh()
      }
      // Return the Face member row (incl. appearance) so 干员团队 seats can
      // hot-update; `{ id }` alone used to wipe look → cream white ball.
      return {
        ...(raw as AgentTeamMemberRow),
        id,
        ...(homeWorkspaceId ? { homeWorkspaceId } : {}),
      }
    },
    removeTeamMember: async (sessionId, id, scope) => {
      const result = await ctx.remote.team.remove({
        sessionId,
        id,
        ...(scope ? { scope } : {}),
      })
      if (!result.ok) throw new Error(result.error.message)
    },
    captureTeamMember: async (sessionId) => {
      const result = await ctx.remote.team.capture({ sessionId })
      if (!result.ok) throw new Error(result.error.message)
    },
    dispatchTeam: async (sessionId, memberId, task) => {
      const result = await ctx.remote.team.dispatch({ sessionId, memberId, task })
      if (!result.ok) throw new Error(result.error.message)
      await ctx.sessions.refresh()
      ctx.sessions.open(result.value.childSessionId as typeof sessionId)
    },
    exportTeamMember: async (sessionId, id) => {
      const result = await ctx.remote.team.export({ sessionId, id })
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    importTeamPack: async (sessionId, input) => {
      const result = await ctx.remote.team.importPack({
        sessionId,
        scope: input.scope,
        ...(input.zipPath
          ? { zipPath: input.zipPath }
          : { zipBase64: input.zipBase64 }),
      })
      if (!result.ok) throw new Error(result.error.message)
      const member = result.value.member
      const id = member && typeof member === 'object'
        ? String((member as { id?: unknown }).id ?? '')
        : ''
      if (!id) throw new Error('team.importPack missing member id')
      return { id }
    },
    hooks: {
      directoryFlow: browserFlowSource,
      hostDescription: connection.hostDescription,
    },
  })
  const pickerInjected = (): WorkspacePickerInjected => ({
    createWorkspace: input => ctx.workspaces.create(input),
    hooks: { directoryFlow: pickerFlowSource },
  })
  const archivedInjected = (): ArchivedSessionsSectionInjected => ({
    unarchive: sessionId => ctx.workspaces.unarchiveSession(sessionId),
    deleteSession: sessionId => ctx.sessions.delete(sessionId),
  })
  // Each registration declares its directory-flow child in the same call;
  // slot injection follows both the owner and declaration HMR lifetimes.
  ctx.slots.inject('sidebar.workspaces', () => ctx.slots.register(
    {
      name: 'sidebar.workspaces',
      children: { 'sidebar.workspaces.directoryFlow': { kind: 'single', scope: 'root' } },
      store: createWorkspaceViewStore(),
      inject: browserInjected,
      locale: NS,
    },
    WorkspaceBrowser,
  ))
  ctx.slots.inject('conversation.hero.workspace', () => ctx.slots.register(
    {
      name: 'conversation.hero.workspace',
      children: { 'conversation.hero.workspace.directoryFlow': { kind: 'single', scope: 'root' } },
      inject: pickerInjected,
      locale: NS,
    },
    WorkspacePicker,
  ))
  const archivedT = ctx.locale.bind(ARCHIVED_NS)
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'archived-sessions',
    order: 25,
    label: () => archivedT('nav'),
    locale: ARCHIVED_NS,
    inject: archivedInjected,
  }, ArchivedSessionsSection))
}
