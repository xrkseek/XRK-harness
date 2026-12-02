/**
 * Turn-scoped produced-file + workspace-changes Definition and readers.
 * Client-only and model-free: mutation `locations` / diffs for file lanes;
 * embedded `workspace/changes` summary for the changed-files card.
 */
import type {
  ConversationNodeDefinition, ToolResultNode,
} from '@xrkseek/client-runtime/client'
import { isAppendSurfaceEvent } from '@xrkseek/client-runtime/client'
import type { MarkdownFileMentions } from '@xrkseek/client-ui-primitives'
import { harvestWorkspaceChangesTurns } from '@xrkseek/client-ui-primitives'
import type { TurnTailOwnerProps } from '@xrkseek/client-ui-conversation/client'
import {
  fileLanesForClosing, mutationsFromToolView, type FileLaneOp, type FileLanes,
} from './file-lanes.ts'

export type { FileLaneOp, FileLanes } from './file-lanes.ts'
export {
  fileLanesForClosing, foldFileLanes, lanesFromChangesFiles, mutationsFromToolView, opFromFileDiff,
} from './file-lanes.ts'

interface ProducedPath {
  readonly seq: number
  readonly path: string
  /** Present on new folds; omitted on legacy turn data. */
  readonly op?: FileLaneOp
}

/** One changed-file row carried on the turn card (from the SessionEvent summary). */
export interface ChangesFileRow {
  readonly path: string
  readonly display: string
  readonly added: number
  readonly deleted: number
  readonly binary?: true
  readonly oversized?: true
}

/** Latest `workspace/changes` announcement for one Turn (Face seq for fileDiff). */
export interface ChangesTurnData {
  readonly seq: number
  readonly turnId: string
  readonly cwd: string
  readonly files: readonly ChangesFileRow[]
  readonly total: number
  readonly added: number
  readonly deleted: number
}

/** Immutable produced-file + changes facts published against one Turn. */
export interface DeliverablesTurnData {
  readonly produced: readonly ProducedPath[]
  readonly changes?: ChangesTurnData
}

declare module '@xrkseek/client-runtime/client' {
  interface ConversationTurnDataMap {
    /** Successful mutation paths and turn-end workspace changes for this Turn. */
    deliverables: DeliverablesTurnData
  }
}

interface DeliverablesState extends DeliverablesTurnData {
  readonly turn: number
  readonly calls: ReadonlyMap<string, ToolResultNode['callView']>
  /** Set on `turn/end` — location data stays unpublished until the Turn closes. */
  readonly closed?: true
}

function isChangesWireData(data: unknown): data is {
  readonly turn: number
  readonly turnId: string
  readonly summary: {
    readonly turnId: string
    readonly cwd: string
    readonly files: readonly ChangesFileRow[]
    readonly total: number
    readonly added: number
    readonly deleted: number
  }
} {
  if (!data || typeof data !== 'object') return false
  const row = data as Record<string, unknown>
  if (typeof row.turn !== 'number' || !Number.isSafeInteger(row.turn)) return false
  if (typeof row.turnId !== 'string') return false
  const summary = row.summary
  if (!summary || typeof summary !== 'object') return false
  const s = summary as Record<string, unknown>
  return typeof s.cwd === 'string'
    && Array.isArray(s.files)
    && typeof s.total === 'number'
    && typeof s.added === 'number'
    && typeof s.deleted === 'number'
}

function isPresentedWireData(data: unknown): data is {
  readonly turn: number
  readonly turnId: string
  readonly callId: string
  readonly files: readonly { readonly path: string; readonly description?: string }[]
} {
  if (!data || typeof data !== 'object') return false
  const row = data as Record<string, unknown>
  if (typeof row.turn !== 'number' || !Number.isSafeInteger(row.turn)) return false
  if (typeof row.turnId !== 'string') return false
  if (typeof row.callId !== 'string') return false
  return Array.isArray(row.files)
}

/**
 * Surviving created files before the closing seq (later deletes excluded).
 * Prefer {@link fileLanesForClosing} when all three lanes are needed.
 */
export function producedForClosing(
  data: Readonly<DeliverablesTurnData> | undefined,
  seq = Number.POSITIVE_INFINITY,
): readonly string[] {
  return fileLanesForClosing(data, seq).created
}

/** Turn-end changes announcement at or before the closing seq. */
export function changesForClosing(
  data: Readonly<DeliverablesTurnData> | undefined,
  seq = Number.POSITIVE_INFINITY,
): ChangesTurnData | null {
  if (data?.changes === undefined || data.changes.seq > seq) return null
  if (data.changes.files.length === 0) return null
  return data.changes
}

/**
 * Harvest every turn's embedded `workspace/changes` card from the conversation
 * timeline — Overview fallback when Face `workspaceChanges` projection is empty.
 * Canonical harvest lives in ui-primitives (shared with ui-plan).
 */
export function collectChangesTurnsFromTimeline(timeline: {
  readonly turnOrder: readonly number[]
  readonly turns: ReadonlyMap<
    number,
    { readonly data: { get(key: 'deliverables'): DeliverablesTurnData | undefined } }
  >
}): readonly ChangesTurnData[] {
  return harvestWorkspaceChangesTurns(timeline).filter(
    (row): row is ChangesTurnData => typeof row.cwd === 'string',
  )
}

/** Match for the combined turn-tail deliverables entry. */
export interface DeliverablesMatch {
  readonly changes: ChangesTurnData | null
  /** @deprecated Prefer {@link DeliverablesMatch.lanes}.created */
  readonly produced: readonly string[]
  readonly lanes: FileLanes
}

/**
 * Settlement boundary for a turn's deliverables card.
 *
 * `workspace/changes` is appended before `turn/end` but **after** the closing
 * Assistant whenever the turn ends on a tool call, and a coalesced second
 * announcement lands later still. Filtering on the closing Assistant's seq (the
 * tail's anchor) therefore dropped a card that had just painted — the
 * "flash, then gone" at the end of a fix turn. A tail always speaks for its
 * whole turn (`turn-tail` is one node per turn), so the boundary is `turn/end`;
 * only a window that lost the end event falls back to the tail anchor.
 */
function settlementSeq(owner: TurnTailOwnerProps): number {
  return owner.turn.end?.seq ?? owner.seq
}

/**
 * Claim the turn-tail chain when the closing turn announced changes or file lanes.
 * Open Turns (mid-step / steered next-step) never claim — ending UI is turn/end only.
 */
export function selectDeliverables(owner: TurnTailOwnerProps): DeliverablesMatch | null {
  if (owner.turn.status !== 'closed') return null
  // Projection holes / plain-object turns must decline, not throw into the
  // assistant mentions path or the turnTail chain selector.
  const store = owner.turn.data
  if (store === null || typeof store !== 'object' || typeof store.get !== 'function') {
    return null
  }
  const data = store.get('deliverables')
  const boundary = settlementSeq(owner)
  const changes = changesForClosing(data, boundary)
  const lanes = fileLanesForClosing(data, boundary)
  const produced = lanes.created
  const emptyLanes = lanes.created.length === 0
    && lanes.modified.length === 0
    && lanes.deleted.length === 0
  return changes === null && emptyLanes
    ? null
    : { changes, produced, lanes }
}

/** @deprecated Prefer {@link selectDeliverables}; kept for produced-only tests. */
export function selectProducedFiles(owner: TurnTailOwnerProps): readonly string[] | null {
  const paths = producedForClosing(owner.turn.data.get('deliverables'), settlementSeq(owner))
  return paths.length === 0 ? null : paths
}

/** Turn-local successful mutation + workspace/changes accumulator. */
export const deliverablesDefinition: ConversationNodeDefinition<DeliverablesState> = {
  kind: 'deliverables',
  match: (event) => {
    if (event.type === 'turn/start') return { id: String(event.data.turn), role: 'start' }
    if (event.type === 'turn/end') return { id: String(event.data.turn), role: 'update' }
    if (event.type === 'tool/call') return { id: String(event.data.turn), role: 'update' }
    if (event.type === 'workspace/changes' && isChangesWireData(event.data)) {
      return { id: String(event.data.turn), role: 'update' }
    }
    if (event.type === 'deliverables/presented' && isPresentedWireData(event.data)) {
      return { id: String(event.data.turn), role: 'update' }
    }
    if (event.type === 'tool/result' && isAppendSurfaceEvent(event)) {
      return { id: String(event.data.turn), role: 'update' }
    }
    return null
  },
  start: (_context, match) => {
    if (match.event.type !== 'turn/start') throw new Error('deliverables start requires turn/start')
    return { turn: match.event.data.turn, calls: new Map(), produced: [] }
  },
  update: (context, match) => {
    if (match.event.type === 'turn/end') {
      return context.state.closed === true ? context.state : { ...context.state, closed: true }
    }
    if (match.event.type === 'workspace/changes' && isChangesWireData(match.event.data)) {
      const { summary } = match.event.data
      return {
        ...context.state,
        changes: {
          seq: match.event.seq,
          turnId: match.event.data.turnId,
          cwd: summary.cwd,
          files: summary.files,
          total: summary.total,
          added: summary.added,
          deleted: summary.deleted,
        },
      }
    }
    if (match.event.type === 'deliverables/presented' && isPresentedWireData(match.event.data)) {
      const next = [...context.state.produced]
      const seen = new Set(next.map((row) => row.path))
      for (const file of match.event.data.files) {
        const path = typeof file.path === 'string' ? file.path.trim().replace(/\\/g, '/') : ''
        if (!path || seen.has(path)) continue
        seen.add(path)
        next.push({ seq: match.event.seq, path, op: 'create' })
      }
      return { ...context.state, produced: next }
    }
    if (match.event.type === 'tool/call') {
      const calls = new Map(context.state.calls)
      calls.set(
        String(match.event.data.callId),
        match.view?.for === 'call' ? match.view.view : null,
      )
      return { ...context.state, calls }
    }
    if (match.event.type !== 'tool/result') return context.state
    const result = match.event.data.message.content[0]
    if (result.isError === true) return context.state
    const callId = String(match.event.data.message.source.callId)
    const resultView = match.view?.for === 'result' ? match.view.view : null
    const callView = context.state.calls.get(callId) ?? null
    const additions = [
      ...mutationsFromToolView(resultView, match.event.seq),
      ...(resultView?.card === 'diff' ? [] : mutationsFromToolView(callView, match.event.seq)),
    ]
    return additions.length === 0
      ? context.state
      : { ...context.state, produced: [...context.state.produced, ...additions] }
  },
  // Mid-turn workspace/changes still feed Face Overview; chat location data
  // waits for turn/end so step boundaries never look like an ending card.
  publication: match => match.event.type === 'turn/end' ? 'immediate' : 'none',
  buildLocationData: (context, scope) => scope !== 'turn'
    || context.state === undefined
    || context.state.closed !== true
    ? null
    : {
      kind: 'turn',
      turn: context.state.turn,
      key: 'deliverables',
      value: {
        produced: context.state.produced,
        ...(context.state.changes !== undefined ? { changes: context.state.changes } : {}),
      },
    },
}

export function basename(path: string): string {
  const at = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return at === -1 ? path : path.slice(at + 1)
}

export function producedFileMentions(
  paths: readonly string[],
  openFile: (path: string) => void,
  label: (path: string) => string,
): MarkdownFileMentions {
  return {
    resolve(value: string) {
      const path = paths.includes(value) ? value : onlyPathWithBasename(paths, value)
      if (path === undefined) return undefined
      return { open: () => { openFile(path) }, label: label(path), title: path }
    },
  }
}

function onlyPathWithBasename(paths: readonly string[], value: string): string | undefined {
  const matches = paths.filter(path => basename(path) === value)
  return matches.length === 1 ? matches[0] : undefined
}
