/**
 * Pure subagent-lineage aggregation over the retained session-list mirror.
 * Ordinary forks terminate propagation so each visible session owns only its
 * uninterrupted subagent subtree.
 * @module @xrkseek/client-runtime/client/sessions/subagent-lineage
 */
import type { SessionId } from '@xrkseek/xrk-api-remotes/client'
import type { SessionListState, SessionSummary } from './service.ts'

/** Descendant counts projected for one possible parent session. */
export interface SubagentDescendantSummary {
  /** All descendants connected through uninterrupted subagent-origin lineage. */
  readonly count: number
  /** Descendants whose exact session summary is currently running. */
  readonly runningCount: number
}

/** Header-chip totals after catalog orphan shells are stripped. */
export interface SubagentHeaderCounts {
  /** Max(catalog direct children, summary descendants − orphans). */
  readonly descendantCount: number
  /** Summary running descendants minus orphan running directs. */
  readonly runningDisplayCount: number
}

const ZERO: SubagentDescendantSummary = { count: 0, runningCount: 0 }

/**
 * Index every subagent descendant under each ancestor it reaches through an
 * uninterrupted subagent-origin chain. Each subagent walks upward once; a
 * reused path set keeps allocations flat. Cycles fail soft; orphan owners
 * remain map keys until their summaries arrive. (Adjacency+memo is wrong on
 * cycles — a 2-cycle must still count 2 per node, matching the upward walk.)
 * @param summaries - retained session summaries keyed by id.
 * @returns descendant totals and running totals keyed by possible parent id.
 */
export function indexSubagentDescendants(
  summaries: Readonly<Record<SessionId, SessionSummary>>,
): ReadonlyMap<SessionId, SubagentDescendantSummary> {
  const indexed = new Map<SessionId, { count: number; runningCount: number }>()
  const path = new Set<SessionId>()
  for (const descendant of Object.values(summaries)) {
    if (descendant.origin !== 'subagent') continue
    path.clear()
    let current: SessionSummary | undefined = descendant
    while (
      current?.origin === 'subagent'
      && current.parentId !== undefined
      && !path.has(current.id)
    ) {
      path.add(current.id)
      const parentId = current.parentId
      const aggregate = indexed.get(parentId)
      if (aggregate === undefined) {
        indexed.set(parentId, {
          count: 1,
          runningCount: descendant.running ? 1 : 0,
        })
      } else {
        aggregate.count += 1
        if (descendant.running) aggregate.runningCount += 1
      }
      current = summaries[parentId]
    }
  }
  return indexed
}

/**
 * Direct summary children of `parentId` that a ready catalog no longer lists
 * (purged spawn shells). Ready+empty is the bootstrap window — treat as zero
 * orphans so the chip does not vanish before list RPC lands.
 */
export function countOrphanDirectSubagents(
  summaries: Readonly<Record<SessionId, SessionSummary>>,
  parentId: SessionId,
  catalog: Pick<SessionListState['subagentsByParent'][SessionId], 'state' | 'entries'> | undefined,
): SubagentDescendantSummary {
  if (catalog?.state !== 'ready' || catalog.entries.length === 0) return ZERO
  const listed = new Set<SessionId>()
  for (const entry of catalog.entries) {
    if (entry.kind === 'child') listed.add(entry.id)
  }
  let count = 0
  let runningCount = 0
  for (const row of Object.values(summaries)) {
    if (row.origin !== 'subagent' || row.parentId !== parentId) continue
    if (listed.has(row.id)) continue
    count += 1
    if (row.running) runningCount += 1
  }
  return { count, runningCount }
}

/**
 * Header-chip totals: never undercount catalog directs during bootstrap, and
 * never let purged summary shells inflate a ready catalog.
 */
export function projectSubagentHeaderCounts(
  summaries: Readonly<Record<SessionId, SessionSummary>>,
  parentId: SessionId,
  catalog: Pick<SessionListState['subagentsByParent'][SessionId], 'state' | 'entries'> | undefined,
  descendants: SubagentDescendantSummary = indexSubagentDescendants(summaries).get(parentId) ?? ZERO,
): SubagentHeaderCounts {
  let catalogDirect = 0
  if (catalog !== undefined) {
    for (const entry of catalog.entries) {
      if (entry.kind === 'child') catalogDirect += 1
    }
  }
  const orphans = countOrphanDirectSubagents(summaries, parentId, catalog)
  return {
    descendantCount: Math.max(catalogDirect, descendants.count - orphans.count),
    runningDisplayCount: Math.max(0, descendants.runningCount - orphans.runningCount),
  }
}

/**
 * Whether a parent catalog is safe to prefer over the session-list projection.
 * Only catalogs that still carry child rows win: `ready`+empty is the same
 * bootstrap window the header chip refuses to trust (Face list can land before
 * membership), and empty `loading`/`error` must not zero out live projection.
 */
function catalogHasChildRows(
  catalog: SessionListState['subagentsByParent'][SessionId] | undefined,
): catalog is NonNullable<SessionListState['subagentsByParent'][SessionId]> {
  if (catalog === undefined) return false
  for (const entry of catalog.entries) {
    if (entry.kind === 'child') return true
  }
  return false
}

/**
 * How many direct subagent children of `parentId` are currently running.
 * Prefers an authoritative live catalog (`subagentsByParent`); otherwise the
 * O(1) projection filled on each list rebuild.
 * @param list - session-list mirror slice.
 * @param parentId - parent session id.
 * @returns running direct-child count.
 */
export function runningDirectSubagentCount(
  list: Pick<SessionListState, 'subagentsByParent' | 'runningDirectSubagentCounts'>,
  parentId: SessionId,
): number {
  const catalog = list.subagentsByParent[parentId]
  if (catalogHasChildRows(catalog)) {
    let count = 0
    for (const entry of catalog.entries) {
      if (entry.kind === 'child' && entry.activity === 'running') count += 1
    }
    return count
  }
  return list.runningDirectSubagentCounts[parentId] ?? 0
}

/**
 * Whether `parentId` currently has at least one running direct subagent child.
 * Short-circuits on the first catalog running row.
 * @param list - session-list mirror slice.
 * @param parentId - parent session id.
 * @returns true when a running direct child is known.
 */
export function hasRunningDirectSubagent(
  list: Pick<SessionListState, 'subagentsByParent' | 'runningDirectSubagentCounts'>,
  parentId: SessionId,
): boolean {
  const catalog = list.subagentsByParent[parentId]
  if (catalogHasChildRows(catalog)) {
    for (const entry of catalog.entries) {
      if (entry.kind === 'child' && entry.activity === 'running') return true
    }
    return false
  }
  return (list.runningDirectSubagentCounts[parentId] ?? 0) > 0
}
