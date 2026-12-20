/**
 * ui-workspace contracts. Two registrations share this package:
 *
 * - WorkspaceBrowser fills the sidebar shell's `sidebar.workspaces` hole —
 *   the whole browsing region (section header, search, grouped/flat session
 *   list, workspace dialogs). It registers this package's viewing store and
 *   consumes the shell's two-fact owner share (wide / expandSidebar).
 * - WorkspacePicker fills the conversation empty-state hole (menu + error
 *   dialog shared with the browser).
 *
 * Each registration also declares one **directory-flow hole** (`single`
 * kind): the slot a composed picker package's client half fills with its
 * picking interaction — a renderless native-chooser driver or an in-app
 * browsing dialog. ui-workspace owns the trigger (the "Add workspace…"
 * entry, present only while the hole is occupied) and the adoption
 * semantics (`createWorkspace({ path })`, the retryable error dialog,
 * Choose again); the occupant owns everything between `open` and the picked path,
 * including creating a new directory to hand back. That occupant-owned
 * creation is why adding a workspace has a single route: an unoccupied hole
 * leaves the surface with no add affordance at all.
 * Two holes exist because the two menu surfaces are independent slot entries
 * and a hole has exactly one declaring entry — they carry the same owner
 * contract and the same occupant.
 */
import type { HostDescription, HostDescriptionSource } from '@xrkseek/client-connection/client'
import type { HostObservable, PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore, SnapshotSelectorHook } from '@xrkseek/client-ui-slots'
// Type-only: pull the owner SlotMap merges into programs that resolve the
// runtime shares below.
import type {} from '@xrkseek/client-ui-sidebar/client'
import type {} from '@xrkseek/client-ui-conversation/client'
import type {
  SessionId, SessionSearchResultItem, WorkspaceId, WorkspaceView,
} from '@xrkseek/client-runtime/client'
import type { createWorkspaceViewStore } from '../stores.ts'

/**
 * Owner share of the directory-flow holes: the complete conversation between
 * the trigger surface and the picking interaction. The occupant reads `open`
 * to run/render its interaction and reports exactly one outcome per open.
 */
export interface DirectoryFlowOwnerProps {
  /** True while a picking interaction is requested; flipping back to false withdraws the request. */
  open: boolean
  /** True while the owner adopts a picked path (`createWorkspace` in flight); occupants disable their commit affordances. */
  busy: boolean
  /** The operator picked a directory (absolute host path); the owner adopts it. */
  onPicked: (path: string) => void
  /** The operator dismissed the interaction; the owner just closes the flow. */
  onCancel: () => void
  /** The interaction itself failed (chooser missing, listing denied); the owner shows its error surface. */
  onError: (message: string) => void
}

declare module '@xrkseek/client-ui-slots' {
  interface SlotMap {
    /** Directory-flow hole under the conversation empty-state picker (declared by the WorkspacePicker entry). */
    'conversation.hero.workspace.directoryFlow': { kind: 'single'; scope: 'root'; owner: DirectoryFlowOwnerProps }
    /** Directory-flow hole under the sidebar browsing region (declared by the WorkspaceBrowser entry). */
    'sidebar.workspaces.directoryFlow': { kind: 'single'; scope: 'root'; owner: DirectoryFlowOwnerProps }
  }
}

/** The two directory-flow holes; a flow package's client half registers its one component into both. */
export type DirectoryFlowSlotName =
  | 'conversation.hero.workspace.directoryFlow'
  | 'sidebar.workspaces.directoryFlow'

/**
 * Directory-picking share both trigger surfaces consume. Occupancy rides the
 * inject face's reserved `hooks` compartment: the renderer binds the source
 * into the `useDirectoryFlow` selector hook, so an empty hole hides the
 * "Add workspace…" entry reactively and the surface withdraws an open
 * flow whose occupant unloaded mid-interaction (nobody is left to cancel).
 */
export type DirectoryPickingInjected = {
  hooks: {
    /** True while this surface's directory-flow hole is occupied. */
    directoryFlow: HostObservable<boolean>
  }
}

/** Component-side view of the picking share: the bound occupancy selector hook. */
export type DirectoryPickingHooks = {
  /** Selector hook over this surface's directory-flow occupancy. */
  useDirectoryFlow: SnapshotSelectorHook<boolean>
}

/** Browser-only Host description hook (POSIX hover paths may display as `~`). */
export type WorkspaceHostHooks = {
  /** Selector hook over the generation-scoped Host description (`info => info?.home`). */
  useHostDescription: SnapshotSelectorHook<HostDescription | undefined>
}

/**
 * Browser-private injected share (arrives via the register inject factory).
 * Data reads use the global framework hooks; these are the Host actions the
 * browsing region drives.
 */
export type WorkspaceBrowserInjected = DirectoryPickingInjected & {
  hooks: DirectoryPickingInjected['hooks'] & {
    /**
     * Fixed Host facts via hook (not frozen inject values): select
     * `info => info?.home` for POSIX hover-path abbreviation.
     */
    hostDescription: HostDescriptionSource
  }
  /**
   * Start a New Session in a Workspace: reuse-or-create its blank session and
   * open it; without an explicit workspace, inherit the current Session
   * Workspace, then the recent Workspace, or clear into the New Session view.
   */
  startSession: (workspaceId?: WorkspaceId) => void
  /** Open a real Session. */
  open: (sessionId: SessionId) => void
  /**
   * Search current visible conversation messages. The Host fixes the result
   * bound; `hasMore` means the query needs narrowing.
   */
  searchSessions: (
    query: string,
    signal: AbortSignal,
  ) => Promise<{ items: readonly SessionSearchResultItem[]; hasMore: boolean }>
  /** Maximum number of merged rows rendered for one search. */
  searchResultLimit: number
  /** Rename a Session (explicit user title; resolves on host acceptance). */
  renameSession: (sessionId: SessionId, title: string) => Promise<void>
  /** Fork a Session at its last completed turn and open the child. */
  forkSession: (sessionId: SessionId) => void | Promise<void>
  /** Rename a Host Workspace (rejects on name conflict; resolves on durability). */
  renameWorkspace: (workspaceId: WorkspaceId, title: string) => Promise<void>
  /** Delete only a Host Workspace registration; directory and Session logs remain. */
  deleteWorkspace: (workspaceId: WorkspaceId) => Promise<void>
  /**
   * Reorder a Workspace in the durable registry display order.
   * Omitted anchor appends to the end.
   */
  insertWorkspaceBefore: (workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId) => Promise<void>
  /**
   * Archive a Session into the registry-global set: hidden from grouping
   * surfaces, log and accounting slot retained. Archiving the current
   * session clears the selection into the New Session view state.
   */
  archiveSession: (sessionId: SessionId, options?: { force?: boolean }) => Promise<void>
  /**
   * Restore a Session from the registry-global archive set (and hot DB when
   * the log was offloaded). Used by the sidebar when archive filter shows
   * archived rows.
   */
  unarchiveSession: (sessionId: SessionId) => Promise<void>
  /**
   * Pin a Session to the front of the registry-global pin order (newest
   * first). Unarchives when needed.
   */
  pinSession: (sessionId: SessionId) => Promise<void>
  /**
   * Drop a Session from the registry-global pin order.
   */
  unpinSession: (sessionId: SessionId) => Promise<void>
  /**
   * Pin a Workspace to the front of the registry-global workspace pin order
   * (newest first). Leads the sidebar group list.
   */
  pinWorkspace: (workspaceId: WorkspaceId) => Promise<void>
  /**
   * Drop a Workspace from the registry-global workspace pin order.
   */
  unpinWorkspace: (workspaceId: WorkspaceId) => Promise<void>
  /**
   * Reorder a session inside its Workspace account (DOM-insertBefore
   * semantics: omitted anchor appends to the end). The view refreshes from
   * the Host response/changed frame; failures leave the order unchanged.
   */
  insertSessionBefore: (workspaceId: WorkspaceId, sessionId: SessionId, beforeSessionId?: SessionId) => Promise<void>
  /** Adopt a picked host directory as a real Workspace before targeting a Session. */
  createWorkspace: (input: { path: string }) => Promise<WorkspaceView>
  /** Mint an outsource sandbox (`kind=channel`). Omit path → Host default desk. */
  createChannel: (input: {
    path?: string
    title?: string
    hang?: 'sunflower' | 'coding' | 'both'
    injectProfile?: 'company' | 'seat' | 'sandbox-thin' | 'sandbox-zero'
    toolSurface?: 'im-channel' | 'a2a-peer' | 'acp-editor' | 'opencode-compat' | 'custom'
    template?: 'chat' | 'research' | 'lightTools' | 'custom'
    bridges?: ReadonlyArray<'im-gateway' | 'a2a' | 'acp' | 'none' | 'custom'>
    members?: ReadonlyArray<string>
    tools?: { mode: 'allow' | 'deny'; names: ReadonlyArray<string> }
  }) => Promise<WorkspaceView>
  /**
   * Manager multi-dim edit for an outsource desk DeployManifest.
   * Optional — channel lead editor stays look-only when absent.
   */
  patchChannel?: (input: {
    workspaceId: WorkspaceId
    title?: string
    hang?: 'sunflower' | 'coding' | 'both'
    injectProfile?: 'company' | 'seat' | 'sandbox-thin' | 'sandbox-zero'
    toolSurface?: 'im-channel' | 'a2a-peer' | 'acp-editor' | 'opencode-compat' | 'custom'
    tools?: { mode: 'allow' | 'deny'; names: ReadonlyArray<string> } | null
    extraWritableRoots?: ReadonlyArray<string>
  }) => Promise<WorkspaceView>
  /**
   * Live tool catalog from a manager session — filtered by `assignLocale`
   * in 干员团队 (company+general) vs 外包沙盒 (general only; MCP default).
   */
  listSessionTools?: (sessionId: SessionId) => Promise<{
    readonly tools: ReadonlyArray<{
      readonly name: string
      readonly description: string
      readonly surface: string
      readonly group: 'preset' | 'mcp'
      readonly assignLocale: 'company' | 'general'
    }>
  }>
  /** List workspace 主线 catalog for the session's workspace. */
  listThreads?: (sessionId: SessionId) => Promise<{
    readonly threads: readonly WorkspaceThreadRow[]
    readonly bind: { readonly threadId: string; readonly sideline?: string } | null
  }>
  upsertThread?: (sessionId: SessionId, input: {
    readonly title: string
    readonly brief?: string
    readonly id?: string
    readonly switch?: boolean
  }) => Promise<void>
  switchThread?: (sessionId: SessionId, threadId: string) => Promise<void>
  listTeam?: (sessionId: SessionId) => Promise<readonly AgentTeamMemberRow[]>
  upsertTeamMember?: (sessionId: SessionId, input: {
    readonly nickname?: string | null
    readonly name: string
    readonly playbook: string
    readonly role?: string
    readonly id?: string
    readonly appearance?: {
      readonly shape?: string
      readonly color?: string
      readonly bodyColor?: string
      readonly eyeColor?: string
      readonly kit?: string
      readonly kitHat?: string
      readonly kitGlasses?: string
      readonly kitHeld?: string
      readonly face?: string
      readonly overlayHat?: string
      readonly overlayGlasses?: string
      readonly overlayHeld?: string
    }
    readonly scope?: 'global' | 'workspace'
    readonly brief?: string
    readonly inject?: 'subagent' | 'minimal'
    readonly tools?: { readonly mode: 'allow' | 'deny'; readonly names: readonly string[] } | null
    /** Coding sample badge (PI/shell/frugal/shallow/harness); null clears to default. */
    readonly basePreset?: string | null
    readonly kind?: 'thin' | 'advanced'
    readonly ready?: boolean
    /** Explicit 「添加干员工作区」 only — roster edits must not mint a home. */
    readonly mintHome?: boolean
  }) => Promise<AgentTeamMemberRow & { readonly homeWorkspaceId?: string }>
  removeTeamMember?: (sessionId: SessionId, memberId: string, scope?: 'global' | 'workspace') => Promise<void>
  captureTeamMember?: (sessionId: SessionId) => Promise<void>
  /** @deprecated Dispatch UI removed — spawn via tools / subagent. */
  dispatchTeam?: (sessionId: SessionId, memberId: string, task: string) => Promise<void>
  /** Thin → JSON; advanced → zip (Face materializes pack skills). */
  exportTeamMember?: (sessionId: SessionId, memberId: string) => Promise<{
    readonly format: 'json' | 'zip'
    readonly fileName: string
    readonly text?: string
    readonly base64?: string
    readonly packIncomplete?: boolean
    readonly hint?: string
  }>
  /** Store-method or Face-readable zip → advanced member (ready=false). */
  importTeamPack?: (sessionId: SessionId, input: {
    readonly scope: 'global' | 'workspace'
    /** Prefer [zipPath] for large packs (Host-local); else [zipBase64]. */
    readonly zipBase64?: string
    readonly zipPath?: string
  }) => Promise<{ readonly id: string }>
}

export type WorkspaceThreadRow = {
  readonly id: string
  readonly title: string
  readonly brief: string
  readonly updatedAt: number
}

export type AgentTeamMemberRow = {
  readonly id: string
  readonly name: string
  /** Optional short call-name; locked on 向日葵. */
  readonly nickname?: string
  readonly playbook: string
  readonly role: string
  readonly seed?: true
  /** Product catalog 干员 (`mem_seed_*`), independent of the unedited `seed` flag. */
  readonly catalog?: true
  readonly updatedAt: number
  readonly appearance?: {
    readonly shape: string
    readonly color: string
    readonly bodyColor?: string
    readonly eyeColor?: string
    /** Ball size trim 0.8–1.2; absent = 1. */
    readonly size?: number
    readonly kit?: string
    readonly kitHat?: string
    readonly kitGlasses?: string
    readonly kitHeld?: string
    readonly face?: string
    readonly overlayHat?: string
    readonly overlayGlasses?: string
    readonly overlayHeld?: string
  }
  readonly scope?: 'global' | 'workspace'
  /** Owning project workspace when `scope === 'workspace'`. */
  readonly workspaceId?: string
  readonly brief?: string
  readonly inject?: string
  readonly tools?: { readonly mode: string; readonly names: readonly string[] }
  /** Coding sample that seeds the member tool surface. */
  readonly basePreset?: string
  /** thin (default) or advanced pack-backed. */
  readonly kind?: 'thin' | 'advanced'
  /** Advanced packs start false until parent marks ready. */
  readonly ready?: boolean
  /** Present when advanced + not ready (from Face team.list). */
  readonly envPrep?: string
  readonly envHint?: string
  readonly packDir?: string
}

/** Full browser props: shell owner share + viewing store + injected actions + the locale seat. */
export type WorkspaceBrowserProps =
  PropsRuntime<'sidebar.workspaces'>
  & PropsRenderSlots<'sidebar.workspaces.directoryFlow'>
  & PropsStore<ReturnType<typeof createWorkspaceViewStore>>
  & Omit<WorkspaceBrowserInjected, 'hooks'>
  & DirectoryPickingHooks
  & WorkspaceHostHooks
  & PropsLocale<'workspace'>

/**
 * Picker-private injected share. Pick semantics remain in the owner's onPick
 * callback; this callback creates only the real Host Workspace. A type alias
 * supplies the implicit index signature required by the registry.
 */
export type WorkspacePickerInjected = DirectoryPickingInjected & {
  /** Adopt a picked host directory as a real Workspace before targeting a Session. */
  createWorkspace: (input: { path: string }) => Promise<WorkspaceView>
}

/**
 * Full picker props: the owner share plus the creation callback and the
 * locale seat. The two picker holes (blank-session hero / New-Session view)
 * share one owner currency, so one composed type serves both registrations.
 */
export type WorkspacePickerProps =
  PropsRuntime<'conversation.hero.workspace'>
  & PropsRenderSlots<'conversation.hero.workspace.directoryFlow'>
  & Omit<WorkspacePickerInjected, 'hooks'>
  & DirectoryPickingHooks
  & PropsLocale<'workspace'>
