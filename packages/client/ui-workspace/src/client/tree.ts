/**
 * Derives the workspace browser tree from Host Workspace order and membership.
 * Unassigned Sessions trail under Ungrouped; only the selected blank Session
 * remains visible.
 */
import {
  indexSubagentDescendants, type PendingInteractionStatus, type SessionId, type SessionListState,
  type SessionSearchResultItem, type SessionSummary, type SubagentDescendantSummary,
  type WorkspaceId, type WorkspaceView,
} from '@xrkseek/client-runtime/client'

/** Group key for Sessions outside every Workspace (display + project order account). */
export const UNGROUPED_KEY = ''

/**
 * Order-account key for 干员「未分组」. Distinct from {@link UNGROUPED_KEY} so
 * the project and agent SessionTrees do not fight over one order map.
 */
export const AGENT_UNGROUPED_ORDER_KEY = 'agent-ungrouped'

/**
 * The list facts every derivation in this module reads. Deliberately narrower
 * than {@link SessionListState}: `jobsBySession` / `subagentsByParent` /
 * `currentAddress` change at chat frequency and must not invalidate the tree
 * derivation (or every row memo behind it).
 */
export type SessionListFacts = Pick<SessionListState, 'ids' | 'byId' | 'current'>

/** Display label for the ungrouped bucket row. */
export const UNGROUPED_LABEL = 'Ungrouped'

/** One top-level session row in a group or the flat list. */
export interface SessionNode {
  id: SessionId
  /** Stored display title; the renderer substitutes the localized New Session label for blank rows. */
  title: string
  /** The provisional blank session (renderer shows the localized New Session title). */
  blank: boolean
  /** The runtime Session list reports an interaction awaiting this user. */
  pendingInteraction?: PendingInteractionStatus
  running: boolean
  /** Running descendants connected through uninterrupted subagent-origin lineage. */
  runningSubagentCount: number
  /** Finished running while not selected and not yet opened (the green "done" reminder dot). */
  completed: boolean
  /** In the registry-global pin set (leads its section). */
  pinned: boolean
  /** In the registry-global archive set (visible only when archive filter allows). */
  archived: boolean
  updatedAt: number
  /** Per-session 支线 caption (current work); independent of Overview ball chrome. */
  sideline?: string
  /** True when {@link title} comes from a bound workspace 主线. */
  mainline?: boolean
  /** Host agent preset id (harness / qichuang / im / …) for at-a-glance scan. */
  agentPreset?: string
}

/** Session order selected by the Workspace browser. */
export type SessionOrderBy = 'manual' | 'updated'

/**
 * Sidebar archive filter (client-local). Face still strips archived ids from
 * `workspace.sessionIds`; `all` / `archived-only` reattach via cwd→path.
 * Pin order is Face-persisted (`pinnedSessionIds`).
 */
export type ArchiveViewMode = 'hidden' | 'all' | 'archived-only'

/** Live Team look for an agent-home workspace header (sidebar CompanionBall). */
export type GroupCompanionLook = NonNullable<WorkspaceView['boundMemberAppearance']>

/** One workspace group section: header row facts + visible top-level session rows. */
export interface GroupNode {
  /** Group key: the workspace id or {@link UNGROUPED_KEY}. */
  key: string
  /** Backing Workspace id; absent only for the ungrouped bucket. */
  workspaceId: WorkspaceId | undefined
  cwd: string | undefined
  /** Workspace creation time (epoch ms); absent only for the ungrouped bucket. */
  createdAt: number | undefined
  label: string
  /** In the registry-global workspace pin set (leads the group list). */
  pinned: boolean
  /** Total visible sessions in the group. */
  sessionCount: number
  expanded: boolean
  /** The group contains the selected session (active folder tint; supplied here so the renderer never scans). */
  containsCurrent: boolean
  /** Visible session rows (empty while the group is folded). */
  sessions: readonly SessionNode[]
  /** agent-home rows carry the bound 干员 look; project groups omit this. */
  companionLook?: GroupCompanionLook
  /**
   * agent-home only: false when the bound roster member is not ready
   * (advanced pack awaiting env prep). Undefined for project / unknown.
   */
  memberReady?: boolean
  /** kind=channel DeployManifest + bridge honesty (sidebar chip). */
  channel?: NonNullable<WorkspaceView['channel']>
}

/** One flat search row combining list metadata with an optional content match. */
export interface SearchResultNode {
  id: SessionId
  title: string
  workspace: string
  /** The runtime Session list reports an interaction awaiting this user. */
  pendingInteraction?: PendingInteractionStatus
  running: boolean
  /** Running descendants connected through uninterrupted subagent-origin lineage. */
  runningSubagentCount: number
  /** Finished running while not selected and not yet opened (the green "done" reminder dot). */
  completed: boolean
  snippet?: string
}

/** Bounded merged search projection plus the refine-query hint bit. */
export interface SearchResultSet {
  items: readonly SearchResultNode[]
  hasMore: boolean
}

/** Viewing state consumed by the derivation. */
export interface TreeView {
  expandedGroups: readonly string[]
  /** Browser-local order for Sessions without a backing Workspace account. */
  ungroupedOrder?: readonly string[]
  /**
   * Sessions owned by the other sidebar pane (e.g. project ids when deriving
   * the 干员 tree). Kept out of Ungrouped so a session never appears twice.
   */
  excludeFromUngrouped?: ReadonlySet<SessionId>
}

interface Group {
  key: string
  workspaceId: WorkspaceId | undefined
  cwd: string | undefined
  createdAt: number | undefined
  label: string
  sessions: SessionSummary[]
}

/**
 * Directory display label: basename of the path (both separators accepted).
 * Ungrouped-bucket fallback for surfaces without a workspace title.
 * @param cwd - directory path, or undefined for the ungrouped bucket.
 * @returns basename, the raw cwd when it has no basename, or the ungrouped label.
 */
export function workspaceLabel(cwd: string | undefined): string {
  if (cwd === undefined || cwd === '') return UNGROUPED_LABEL
  const trimmed = cwd.replace(/[/\\]+$/, '')
  // Drive root: keep complete root spelling (`C:\`), not bare `C:`.
  if (/^[A-Za-z]:$/i.test(trimmed)) {
    const sep = cwd.includes('/') && !cwd.includes('\\') ? '/' : '\\'
    return `${trimmed}${sep}`
  }
  const base = trimmed.split(/[/\\]/).pop()
  return base !== undefined && base !== '' ? base : cwd
}

/** Recency comparator: newest first, id as the deterministic tiebreak (ids are unique per group). */
function byRecency(a: SessionSummary, b: SessionSummary): number {
  if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
  return a.id < b.id ? -1 : 1
}

/**
 * Ordinary sessions are visible; among blank sessions, only the current one
 * is visible. Subagent children use their parent header catalog. Archive
 * visibility follows {@link ArchiveViewMode} (default hide).
 */
function sessionVisible(
  session: SessionSummary,
  current: SessionId | undefined,
  archived: ReadonlySet<SessionId>,
  mode: ArchiveViewMode = 'hidden',
): boolean {
  if (session.origin === 'subagent') return false
  // Blank sessions are the workspace's provisional New Session row: only the
  // current one shows — unless it still holds an unsent draft, in which case
  // the row stays so the user can navigate back and finish it.
  if (session.blank && session.id !== current && !session.hasDraft) return false
  const isArchived = archived.has(session.id)
  if (mode === 'hidden') return !isArchived
  if (mode === 'archived-only') return isArchived
  return true
}

/** Archived summaries that belong to a workspace by cwd===path (Face list strips them). */
function archivedSummariesForWorkspace(
  list: SessionListFacts,
  workspace: WorkspaceView,
  archived: ReadonlySet<SessionId>,
  accounted: ReadonlySet<SessionId>,
): SessionSummary[] {
  const out: SessionSummary[] = []
  for (const id of archived) {
    if (accounted.has(id)) continue
    const summary = list.byId[id]
    if (summary === undefined) continue
    if (summary.cwd === workspace.path) out.push(summary)
  }
  return out
}

/**
 * A blank session is the selected Workspace's provisional New Session row;
 * its canonical title never enters search (blank rows are query-excluded)
 * and the renderer localizes its display label.
 */
function sessionTitle(session: SessionSummary): string {
  return session.blank ? 'New Session' : session.displayTitle
}

/** Build one group without projecting session lineage into presentation. */
function buildGroup(
  key: string,
  workspaceId: WorkspaceId | undefined,
  cwd: string | undefined,
  createdAt: number | undefined,
  label: string,
  members: readonly SessionSummary[],
  order: 'account' | 'recency',
): Group {
  const sessions = [...members]
  // Real Workspace order comes from sessionIds. Ungrouped falls back to
  // recency until the browser supplies its persisted local order.
  if (order === 'recency') sessions.sort(byRecency)
  return { key, workspaceId, cwd, createdAt, label, sessions }
}

/** Apply a stored Ungrouped order and append newly loose Sessions by recency. */
function orderedUngrouped(members: readonly SessionSummary[], stored: readonly string[]): SessionSummary[] {
  const byId = new Map(members.map(session => [session.id as string, session]))
  const included = new Set<string>()
  const ordered: SessionSummary[] = []
  for (const key of stored) {
    const session = byId.get(key)
    if (session === undefined || included.has(key)) continue
    ordered.push(session)
    included.add(key)
  }
  for (const session of [...members].sort(byRecency)) {
    if (included.has(session.id)) continue
    ordered.push(session)
  }
  return ordered
}

/**
 * Group Sessions by Host Workspace: one group per entity in stable Host
 * order, with members resolved from sessionIds in their stored order. Sessions
 * outside every Workspace trail in the browser-local Ungrouped order, which
 * falls back to recency before that order is initialized.
 */
function groupByWorkspace(
  list: SessionListFacts,
  workspaces: readonly WorkspaceView[],
  archived: ReadonlySet<SessionId>,
  ungroupedOrder: readonly string[] | undefined,
  archiveMode: ArchiveViewMode,
  excludeFromUngrouped?: ReadonlySet<SessionId>,
): Group[] {
  const groups: Group[] = []
  const accounted = new Set<SessionId>()
  const assignedArchived = new Set<SessionId>()
  if (excludeFromUngrouped) {
    for (const id of excludeFromUngrouped) accounted.add(id)
  }
  for (const workspace of workspaces) {
    const members: SessionSummary[] = []
    for (const id of workspace.sessionIds) {
      const summary = list.byId[id]
      if (summary === undefined) continue // account may lead the list pull; the row appears when the summary lands
      accounted.add(id)
      if (!sessionVisible(summary, list.current, archived, archiveMode)) continue
      members.push(summary)
    }
    if (archiveMode !== 'hidden') {
      for (const summary of archivedSummariesForWorkspace(
        list, workspace, archived, accounted,
      )) {
        if (!sessionVisible(summary, list.current, archived, archiveMode)) continue
        members.push(summary)
        assignedArchived.add(summary.id)
        accounted.add(summary.id)
      }
    }
    groups.push(buildGroup(
      workspace.workspaceId, workspace.workspaceId, workspace.path,
      Date.parse(workspace.createdAt), workspace.title, members, 'account',
    ))
  }
  const stray = list.ids
    .map(id => list.byId[id])
    .filter((s): s is SessionSummary =>
      s !== undefined && !accounted.has(s.id) && sessionVisible(s, list.current, archived, archiveMode))
  if (archiveMode !== 'hidden') {
    for (const id of archived) {
      if (accounted.has(id) || assignedArchived.has(id)) continue
      const summary = list.byId[id]
      if (summary === undefined) continue
      if (!sessionVisible(summary, list.current, archived, archiveMode)) continue
      if (stray.some(s => s.id === id)) continue
      stray.push(summary)
    }
  }
  if (stray.length > 0) {
    groups.push(buildGroup(
      UNGROUPED_KEY,
      undefined,
      undefined,
      undefined,
      UNGROUPED_LABEL,
      ungroupedOrder === undefined ? stray : orderedUngrouped(stray, ungroupedOrder),
      ungroupedOrder === undefined ? 'recency' : 'account',
    ))
  }
  return groups
}

/**
 * Keep the visible New Session placeholder first, then pin-ordered rows,
 * then the remaining members (DSH sectionMembers parity).
 */
function sectionMembers(
  members: readonly SessionSummary[],
  pinnedOrder: readonly SessionId[],
  archived: ReadonlySet<SessionId>,
): SessionSummary[] {
  const pinned = new Set(pinnedOrder)
  const byId = new Map(members.map(session => [session.id, session]))
  const placeholders: SessionSummary[] = []
  for (const member of members) {
    if (member.blank) placeholders.push(member)
  }
  const leading: SessionSummary[] = []
  for (const id of pinnedOrder) {
    const member = byId.get(id)
    if (member === undefined || member.blank || archived.has(id)) continue
    leading.push(member)
  }
  const rest: SessionSummary[] = []
  for (const member of members) {
    if (member.blank || pinned.has(member.id)) continue
    rest.push(member)
  }
  return [...placeholders, ...leading, ...rest]
}

function sessionNode(
  s: SessionSummary,
  descendants: ReadonlyMap<SessionId, SubagentDescendantSummary>,
  pinned: ReadonlySet<SessionId>,
  archived: ReadonlySet<SessionId>,
): SessionNode {
  return {
    id: s.id,
    title: sessionTitle(s),
    blank: s.blank,
    running: s.running,
    runningSubagentCount: descendants.get(s.id)?.runningCount ?? 0,
    completed: s.completed === true,
    pinned: !archived.has(s.id) && pinned.has(s.id),
    archived: archived.has(s.id),
    updatedAt: s.updatedAt,
    ...(s.sideline ? { sideline: s.sideline } : {}),
    ...(s.mainline ? { mainline: true } : {}),
    ...(s.agentPreset ? { agentPreset: s.agentPreset } : {}),
    ...(s.pendingInteraction === undefined ? {} : { pendingInteraction: s.pendingInteraction }),
  }
}

/**
 * Derive the workspace browser groups with every session as a top-level row.
 *
 * Every group shows; sessions populate under expanded groups in the selected
 * local order. Blank sessions are excluded except for the selected
 * provisional New Session row; archive visibility follows
 * {@link ArchiveViewMode} (default hide). Content search lives outside this
 * derivation (see {@link deriveSearchResults}).
 * @param list - sessions list snapshot (`current` feeds containsCurrent).
 * @param workspaces - real workspaces in stable Host order.
 * @param archivedSessionIds - registry-global archive set.
 * @param view - local expansion arrays.
 * @param archiveMode - sidebar archive filter (default `hidden`).
 * @param pinnedSessionIds - registry-global pin order (earlier pins first; new pins append).
 * @param pinnedWorkspaceIds - registry-global workspace pin order (earlier pins first; new pins append).
 * @returns group sections in render order.
 */
export function deriveGroups(
  list: SessionListFacts,
  workspaces: readonly WorkspaceView[],
  archivedSessionIds: readonly SessionId[],
  view: TreeView,
  archiveMode: ArchiveViewMode = 'hidden',
  pinnedSessionIds: readonly SessionId[] = [],
  pinnedWorkspaceIds: readonly WorkspaceId[] = [],
  /** Optional roster ready map keyed by member id (agent-home badge / gate). */
  memberReadyById?: ReadonlyMap<string, boolean>,
): GroupNode[] {
  const archived = new Set(archivedSessionIds)
  const pinned = new Set(pinnedSessionIds)
  const pinnedWorkspaces = new Set(pinnedWorkspaceIds)
  const expandedGroups = new Set(view.expandedGroups)
  const descendants = indexSubagentDescendants(list.byId)
  const currentGroup = list.current === undefined
    ? undefined
    : (workspaces.find(w => w.sessionIds.includes(list.current as SessionId))?.workspaceId as string | undefined)
        ?? UNGROUPED_KEY
  const groups: GroupNode[] = []
  const lookByWorkspace = new Map<string, GroupCompanionLook>()
  const memberByWorkspace = new Map<string, string>()
  const channelByWorkspace = new Map<string, NonNullable<WorkspaceView['channel']>>()
  for (const workspace of workspaces) {
    if (workspace.boundMemberAppearance) {
      lookByWorkspace.set(workspace.workspaceId, workspace.boundMemberAppearance)
    }
    if (typeof workspace.boundMemberId === 'string' && workspace.boundMemberId.trim()) {
      memberByWorkspace.set(workspace.workspaceId, workspace.boundMemberId.trim())
    }
    if (workspace.channel) {
      channelByWorkspace.set(workspace.workspaceId, workspace.channel)
    }
  }
  for (const g of groupByWorkspace(
    list,
    workspaces,
    archived,
    view.ungroupedOrder,
    archiveMode,
    view.excludeFromUngrouped,
  )) {
    const expanded = expandedGroups.has(g.key)
    const ordered = sectionMembers(g.sessions, pinnedSessionIds, archived)
    const companionLook = g.workspaceId !== undefined
      ? lookByWorkspace.get(g.workspaceId)
      : undefined
    const memberId = g.workspaceId !== undefined
      ? memberByWorkspace.get(g.workspaceId)
      : undefined
    const memberReady = memberId !== undefined && memberReadyById !== undefined
      ? memberReadyById.get(memberId)
      : undefined
    const channel = g.workspaceId !== undefined
      ? channelByWorkspace.get(g.workspaceId)
      : undefined
    groups.push({
      key: g.key,
      workspaceId: g.workspaceId,
      cwd: g.cwd,
      createdAt: g.createdAt,
      label: g.label,
      pinned: g.workspaceId !== undefined && pinnedWorkspaces.has(g.workspaceId),
      sessionCount: g.sessions.length,
      expanded,
      containsCurrent: g.key === currentGroup,
      sessions: expanded
        ? ordered.map(session => sessionNode(session, descendants, pinned, archived))
        : [],
      ...(companionLook ? { companionLook } : {}),
      ...(memberReady !== undefined ? { memberReady } : {}),
      ...(channel ? { channel } : {}),
    })
  }
  return groups
}

/**
 * Derive the flat session list ("In one list" mode): every session — fork
 * children included — as a top-level row, strictly newest-first. No grouping,
 * no parent/child adjacency. Content search lives outside this derivation
 * (see {@link deriveSearchResults}).
 * @param list - sessions list snapshot.
 * @param archivedSessionIds - registry-global archive set.
 * @param archiveMode - sidebar archive filter (default `hidden`).
 * @param pinnedSessionIds - registry-global pin order (newest first).
 * @returns flat rows in render order.
 */
export function deriveFlat(
  list: SessionListFacts,
  archivedSessionIds: readonly SessionId[],
  archiveMode: ArchiveViewMode = 'hidden',
  pinnedSessionIds: readonly SessionId[] = [],
): SessionNode[] {
  const archived = new Set(archivedSessionIds)
  const pinned = new Set(pinnedSessionIds)
  const descendants = indexSubagentDescendants(list.byId)
  const seen = new Set<SessionId>()
  const rows: SessionSummary[] = []
  for (const id of list.ids) {
    const s = list.byId[id]
    if (s === undefined || !sessionVisible(s, list.current, archived, archiveMode)) continue
    rows.push(s)
    seen.add(s.id)
  }
  if (archiveMode !== 'hidden') {
    for (const id of archivedSessionIds) {
      if (seen.has(id)) continue
      const s = list.byId[id]
      if (s === undefined || !sessionVisible(s, list.current, archived, archiveMode)) continue
      rows.push(s)
    }
  }
  rows.sort(byRecency)
  return sectionMembers(rows, pinnedSessionIds, archived)
    .map(session => sessionNode(session, descendants, pinned, archived))
}

/** Relative-time bucket of a session row's trailing label. */
export type RelativeTimeUnit = 'now' | 'minutes' | 'hours' | 'days' | 'months' | 'years'

/** Structured relative time: the bucket plus its magnitude (0 for 'now'). */
export interface RelativeTime {
  unit: RelativeTimeUnit
  n: number
}

/**
 * Merge immediate title/Workspace substring matches with ranked Host content
 * matches. Local rows lead newest-first, content-only rows retain backend
 * order, and duplicate sessions receive the backend snippet in place.
 * @param list - session metadata authority.
 * @param workspaces - Workspace membership and display labels.
 * @param query - caller text; surrounding whitespace is ignored.
 * @param archivedSessionIds - registry-global archive set.
 * @param content - ranked Host content-search page.
 * @param limit - protocol-owned maximum merged row count.
 * @param archiveMode - sidebar archive filter (default `hidden`).
 * @returns bounded deduplicated flat rows and a refine-query hint bit.
 */
/**
 * Whitespace-split search tokens (lowercased). Empty / blank query → [].
 * @param query - raw search box text.
 */
export function searchTokens(query: string): string[] {
  const trimmed = query.trim().toLowerCase()
  if (trimmed === '') return []
  return trimmed.split(/\s+/).filter(token => token.length > 0)
}

/**
 * Rank a local metadata hit. Higher is better; `null` means no match.
 * Every token must appear in title, workspace label, or sideline (AND).
 * Prefers title prefix / title-only hits over workspace or sideline-only.
 */
export function localSearchRank(
  title: string,
  workspace: string,
  sideline: string | undefined,
  tokens: readonly string[],
): number | null {
  if (tokens.length === 0) return null
  const titleL = title.toLowerCase()
  const workspaceL = workspace.toLowerCase()
  const sidelineL = (sideline ?? '').toLowerCase()
  for (const token of tokens) {
    if (
      !titleL.includes(token)
      && !workspaceL.includes(token)
      && !sidelineL.includes(token)
    ) {
      return null
    }
  }
  const joined = tokens.join(' ')
  let rank = 0
  if (titleL === joined) rank += 500
  else if (titleL.startsWith(joined)) rank += 400
  else if (tokens.every(token => titleL.includes(token))) rank += 300
  else if (tokens.every(token => workspaceL.includes(token))) rank += 200
  else rank += 100
  return rank
}

/**
 * Optional search scope: when set, only sessions in the set (or mapped into
 * the provided workspaces, including archive reattach) may appear.
 */
export type DeriveSearchResultsOptions = {
  scopeSessionIds?: ReadonlySet<SessionId>
}

export function deriveSearchResults(
  list: SessionListFacts,
  workspaces: readonly WorkspaceView[],
  query: string,
  archivedSessionIds: readonly SessionId[],
  content: { items: readonly SessionSearchResultItem[]; hasMore: boolean },
  limit: number,
  archiveMode: ArchiveViewMode = 'hidden',
  options?: DeriveSearchResultsOptions,
): SearchResultSet {
  const tokens = searchTokens(query)
  if (tokens.length === 0) return { items: [], hasMore: false }
  const scope = options?.scopeSessionIds
  const archived = new Set(archivedSessionIds)
  const descendants = indexSubagentDescendants(list.byId)

  const workspaceBySession = new Map<SessionId, string>()
  for (const workspace of workspaces) {
    for (const sessionId of workspace.sessionIds) {
      if (!workspaceBySession.has(sessionId)) workspaceBySession.set(sessionId, workspace.title)
    }
  }
  if (archiveMode !== 'hidden') {
    for (const workspace of workspaces) {
      for (const summary of archivedSummariesForWorkspace(
        list, workspace, archived, new Set(workspaceBySession.keys()),
      )) {
        if (!workspaceBySession.has(summary.id)) {
          workspaceBySession.set(summary.id, workspace.title)
        }
      }
    }
  }
  const inScope = (id: SessionId): boolean => {
    if (scope === undefined) return true
    return scope.has(id) || workspaceBySession.has(id)
  }
  const labelOf = (summary: SessionSummary): string =>
    workspaceBySession.get(summary.id) ?? workspaceLabel(summary.cwd)
  const contentBySession = new Map<SessionId, SessionSearchResultItem>()
  for (const item of content.items) {
    if (!inScope(item.sessionId)) continue
    if (!contentBySession.has(item.sessionId)) contentBySession.set(item.sessionId, item)
  }

  const local: { summary: SessionSummary; rank: number }[] = []
  const seenLocal = new Set<SessionId>()
  const consider = (summary: SessionSummary): void => {
    // Blank placeholders never match a query (their canonical title displays
    // localized, so matching it would tie search to one language).
    if (summary.blank || !sessionVisible(summary, list.current, archived, archiveMode)) return
    if (!inScope(summary.id)) return
    const rank = localSearchRank(
      sessionTitle(summary),
      labelOf(summary),
      summary.sideline,
      tokens,
    )
    if (rank === null) return
    local.push({ summary, rank })
    seenLocal.add(summary.id)
  }
  for (const id of list.ids) {
    const summary = list.byId[id]
    if (summary === undefined) continue
    consider(summary)
  }
  if (archiveMode !== 'hidden') {
    for (const id of archivedSessionIds) {
      if (seenLocal.has(id)) continue
      const summary = list.byId[id]
      if (summary === undefined) continue
      consider(summary)
    }
  }
  local.sort((a, b) => b.rank - a.rank || byRecency(a.summary, b.summary))

  const ordered: SessionSummary[] = []
  const included = new Set<SessionId>()
  const include = (summary: SessionSummary): void => {
    if (included.has(summary.id)) return
    included.add(summary.id)
    ordered.push(summary)
  }
  for (const row of local) include(row.summary)
  for (const item of content.items) {
    if (!inScope(item.sessionId)) continue
    const summary = list.byId[item.sessionId]
    if (summary !== undefined && !summary.blank && sessionVisible(summary, list.current, archived, archiveMode)) {
      include(summary)
    }
  }

  return {
    items: ordered.slice(0, limit).map((summary) => {
      const match = contentBySession.get(summary.id)
      return {
        id: summary.id,
        title: sessionTitle(summary),
        workspace: labelOf(summary),
        running: summary.running,
        runningSubagentCount: descendants.get(summary.id)?.runningCount ?? 0,
        ...(summary.pendingInteraction === undefined
          ? {}
          : { pendingInteraction: summary.pendingInteraction }),
        completed: summary.completed === true,
        ...match === undefined ? {} : { snippet: match.snippet },
      }
    }),
    hasMore: content.hasMore || ordered.length > limit,
  }
}

/**
 * Compact relative time for session rows, as a structured bucket the
 * renderer localizes ("now"/"5min"/"3h"/"2d"/"4mo"/"1y" in en).
 * @param updatedAt - epoch ms of the session's last activity.
 * @param now - current epoch ms (injected for pure rendering).
 * @returns the row's trailing time bucket and magnitude.
 */
export function relativeTime(updatedAt: number, now: number): RelativeTime {
  const MIN = 60_000
  const HOUR = 3_600_000
  const DAY = 86_400_000
  const diff = Math.max(0, now - updatedAt)
  if (diff < MIN) return { unit: 'now', n: 0 }
  if (diff < HOUR) return { unit: 'minutes', n: Math.floor(diff / MIN) }
  if (diff < DAY) return { unit: 'hours', n: Math.floor(diff / HOUR) }
  if (diff < 30 * DAY) return { unit: 'days', n: Math.floor(diff / DAY) }
  if (diff < 365 * DAY) return { unit: 'months', n: Math.floor(diff / (30 * DAY)) }
  return { unit: 'years', n: Math.floor(diff / (365 * DAY)) }
}
