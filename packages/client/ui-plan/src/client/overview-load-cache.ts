/**
 * Per-Session Overview Face payload memory (stale-while-revalidate).
 *
 * Chrome tab/scroll stays in `overview-paint.ts`. This cache only keeps the last
 * successful `loadPreviewTabs` result so re-opening Overview paints immediately
 * instead of flashing「正在读取概况」and resetting summary numbers to empty.
 *
 * A successful Status that carries `companionBall` also warms
 * `presence-look-cache` so the composer-floor ball can re-enter without PENDING flash.
 *
 * Soft faces still must not call `session.getSnapshot()` inside getSnapshot
 * (see `xrk-overview-uses`); this map is write-on-fetch only, read for paint.
 */
import type { PreviewTabLoad } from './preview-load.ts'
import { rememberCompanionLook } from './presence-look-cache.ts'

const MAX_SESSIONS = 24
const bySession = new Map<string, PreviewTabLoad>()
/** Standing `todos` projection — last non-null array per Session (may be empty). */
const todosBySession = new Map<string, readonly { content: string; status: string }[]>()

/** Test-only: drop every remembered Status / todos payload. */
export function resetOverviewLoadCacheForTests(): void {
  bySession.clear()
  todosBySession.clear()
}

/** Last todos paint for one Session (undefined = never seen). */
export function readOverviewTodosCache(
  sessionId: string,
): readonly { content: string; status: string }[] | undefined {
  const row = todosBySession.get(sessionId)
  if (row === undefined) return undefined
  todosBySession.delete(sessionId)
  todosBySession.set(sessionId, row)
  return row
}

/** Remember a live todos projection (including empty lists). */
export function writeOverviewTodosCache(
  sessionId: string,
  todos: readonly { content: string; status: string }[],
): void {
  todosBySession.delete(sessionId)
  todosBySession.set(sessionId, todos)
  while (todosBySession.size > MAX_SESSIONS) {
    const oldest = todosBySession.keys().next().value
    if (oldest === undefined || oldest === sessionId) break
    todosBySession.delete(oldest)
  }
}

/** Last successful load for one Session (undefined = never fetched / evicted). */
export function readOverviewLoadCache(sessionId: string): PreviewTabLoad | undefined {
  const row = bySession.get(sessionId)
  if (row === undefined) return undefined
  // LRU touch
  bySession.delete(sessionId)
  bySession.set(sessionId, row)
  return row
}

/** Remember a successful Face load (skip empty status — keep prior paint). */
export function writeOverviewLoadCache(sessionId: string, load: PreviewTabLoad): void {
  if (load.status === null) return
  bySession.delete(sessionId)
  bySession.set(sessionId, load)
  rememberCompanionLook(sessionId, load.status.companionBall)
  while (bySession.size > MAX_SESSIONS) {
    const oldest = bySession.keys().next().value
    if (oldest === undefined || oldest === sessionId) break
    bySession.delete(oldest)
  }
}
