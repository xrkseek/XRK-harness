/**
 * The workspace browser's viewing store: the session-list grouping mode,
 * persisted across reloads. Module level exports the factory only (a
 * module-level handle would pin the store identity across plugin reloads);
 * register() receives the factory and the browser derives its PropsStore
 * share from the return type.
 */
import { defineStore, type EngineStoreHandle } from '@xrkseek/client-runtime/client'
import type { ArchiveViewMode, SessionOrderBy } from './tree.ts'

/** Browser-local order account for the hierarchy-free flat Session list. */
export const FLAT_SESSION_ORDER_KEY = '__flat_session_order__'

/** Session-list grouping mode: workspace sections or one flat recency list. */
export type SessionGroupBy = 'workspace' | 'flat'
export type { SessionOrderBy, ArchiveViewMode }

/**
 * Default upper-pane (经理工作区) fraction of the column.
 * Paired with {@link DEFAULT_LOWER_SPLIT_RATIO} so 经理 / 干员 / 外包 each get ~⅓.
 */
export const DEFAULT_SIDEBAR_SPLIT_RATIO = 1 / 3

/**
 * Default 干员 band fraction inside the lower pane (rest is 外包沙盒).
 * With upper = ⅓, lower = ⅔ → agents = ½ of lower = ⅓ of the column.
 */
export const DEFAULT_LOWER_SPLIT_RATIO = 1 / 2

/** Workspace browser viewing state persisted across surface remounts and reloads. */
type WorkspaceViewState = {
  groupBy: SessionGroupBy
  orderBy: SessionOrderBy
  /** Sidebar archive filter (hide / all / archived-only). */
  archiveMode: ArchiveViewMode
  /** Explicit zero-or-five-session state keyed by Workspace group identity. */
  groupExpansion: Record<string, boolean>
  /** Shared editable order per Workspace group plus the browser-local flat-list account. */
  sessionOrderByAccount: Record<string, string[]>
  /** Last observed update timestamps per order account for one-time promotion events. */
  sessionUpdatedAtByAccount: Record<string, Record<string, number>>
  /**
   * Upper (project workspaces) pane height as a fraction of the split column
   * (0–1). Lower pane is 干员 + 外包. Wide layout only.
   */
  splitRatio: number
  /**
   * 干员 band height as a fraction of the lower pane (0–1). Channel / 外包
   * takes the remainder. Wide layout only.
   */
  lowerSplitRatio: number
  /**
   * True after the user moves the 干员↔外包 split (kept for persistence /
   * telemetry). Bands always use a fixed flex basis so the three panes can
   * default to equal height.
   */
  lowerSplitManual: boolean
}

/**
 * Annotation twin of the actions literal below (the export needs a declared
 * return type); drift fails assignability at the defineStore call.
 */
type WorkspaceViewActions = {
  setGroupBy: (draft: WorkspaceViewState, mode: SessionGroupBy) => void
  setOrderBy: (draft: WorkspaceViewState, mode: SessionOrderBy) => void
  setArchiveMode: (draft: WorkspaceViewState, mode: ArchiveViewMode) => void
  setGroupExpanded: (draft: WorkspaceViewState, key: string, expanded: boolean) => void
  retainAccountKeys: (draft: WorkspaceViewState, workspaceKeys: readonly string[]) => void
  syncSessionOrderAccount: (
    draft: WorkspaceViewState,
    accountKey: string,
    order: string[],
    updatedAt: Record<string, number>,
  ) => void
  setSessionOrder: (draft: WorkspaceViewState, accountKey: string, order: string[]) => void
  setSplitRatio: (draft: WorkspaceViewState, ratio: number) => void
  setLowerSplitRatio: (draft: WorkspaceViewState, ratio: number) => void
}

/**
 * Create the workspace browser viewing store handle.
 * @returns the store handle (spec + type + identity + factory in one).
 */
export function createWorkspaceViewStore(): EngineStoreHandle<WorkspaceViewState, WorkspaceViewActions> {
  return defineStore({
    init: (): WorkspaceViewState => ({
      groupBy: 'workspace',
      orderBy: 'updated',
      archiveMode: 'hidden',
      groupExpansion: {},
      sessionOrderByAccount: {},
      sessionUpdatedAtByAccount: {},
      splitRatio: DEFAULT_SIDEBAR_SPLIT_RATIO,
      lowerSplitRatio: DEFAULT_LOWER_SPLIT_RATIO,
      lowerSplitManual: false,
    }),
    // v9: equal-third defaults (经理 / 干员 / 外包); drop v8 uneven ratios.
    persist: 'xrk.workspace.view.v9',
    actions: {
      setGroupBy: (d, mode: SessionGroupBy) => { d.groupBy = mode },
      setOrderBy: (d, mode: SessionOrderBy) => { d.orderBy = mode },
      setArchiveMode: (d, mode: ArchiveViewMode) => { d.archiveMode = mode },
      setGroupExpanded: (d, key: string, expanded: boolean) => { d.groupExpansion[key] = expanded },
      retainAccountKeys: (d, workspaceKeys: readonly string[]) => {
        const retained = new Set(workspaceKeys)
        d.groupExpansion = Object.fromEntries(
          Object.entries(d.groupExpansion).filter(([key]) => retained.has(key)),
        )
        d.sessionOrderByAccount = Object.fromEntries(
          Object.entries(d.sessionOrderByAccount).filter(([key]) => retained.has(key)),
        )
        d.sessionUpdatedAtByAccount = Object.fromEntries(
          Object.entries(d.sessionUpdatedAtByAccount).filter(([key]) => retained.has(key)),
        )
      },
      syncSessionOrderAccount: (d, accountKey: string, order: string[], updatedAt: Record<string, number>) => {
        d.sessionOrderByAccount[accountKey] = order
        d.sessionUpdatedAtByAccount[accountKey] = updatedAt
      },
      setSessionOrder: (d, accountKey: string, order: string[]) => {
        d.sessionOrderByAccount[accountKey] = order
      },
      setSplitRatio: (d, ratio: number) => {
        d.splitRatio = Math.min(0.85, Math.max(0.15, ratio))
      },
      setLowerSplitRatio: (d, ratio: number) => {
        d.lowerSplitRatio = Math.min(0.85, Math.max(0.15, ratio))
        d.lowerSplitManual = true
      },
    },
  })
}
