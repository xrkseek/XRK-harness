/**
 * Workspace browser tree row components (figma Cell set 14:3080): pure presentational —
 * all data and callbacks arrive via props. Hover swaps (folder->chevron,
 * time->ellipsis, action buttons) are CSS-only. Row ... menus are visual-only
 * except workspace Rename/Delete and session Rename/Fork/Pin/Archive|Unarchive;
 * the session and workspace hover cards are suppressed while a menu is open.
 */
import { memo, useMemo, useState, type RefObject } from 'react'
import clsx from 'clsx'
import {
  HoverCard, IconArchiveOutlineRegular, IconBranchOutlineRegular, IconEditOutlineRegular,
  IconEllipsisOutlineRegular, IconFolderCloseRegular, IconFolderOpenRegular, IconPinOutlineRegular,
  IconPlusOutlineRegular, IconTrashOutlineRegular, IconTriangleRightFillRegular, Menu, StateDot,
  abbreviateHomePath, dropHalfFromClientY, hitTestReorderTarget, useLongPressReorder,
} from '@xrkseek/client-ui-primitives'
import type { MenuItem, StateDotState } from '@xrkseek/client-ui-primitives'
import type { WorkspaceBrowserProps } from '../contract/slots.ts'
import type { GroupNode, SearchResultNode, SessionNode } from '../tree.ts'
import { relativeTime } from '../tree.ts'
import { CompanionBall } from '../CompanionBall.tsx'
import { usePresenceModuleEnabled, useSeatTitles } from '../dressing-scope.ts'
import css from './Rows.module.css'

/** The standard locale seat, prop-passed from the browser root. */
type RowTranslate = WorkspaceBrowserProps['t']

/**
 * Menu glyphs as module constants. A row renders these on every pass; minting a
 * fresh element per row per render is pure reconciliation churn (and it would
 * defeat the menu `useMemo` below).
 */
const MENU_RENAME_ICON = <IconEditOutlineRegular />
const MENU_FORK_ICON = <IconBranchOutlineRegular />
const MENU_PIN_ICON = <IconPinOutlineRegular />
/** 20-native glyph in the menu's 16px icon slot (Menu.module.css .itemIcon). */
const MENU_ARCHIVE_ICON = <IconArchiveOutlineRegular size={16} />
const MENU_DELETE_ICON = <IconTrashOutlineRegular />

/** Row display title: blank rows show the localized New Session label. */
function displayTitle(node: SessionNode, t: RowTranslate): string {
  return node.blank ? t('session.new') : node.title
}

/** Localized compact relative time ("刚刚"/"5分钟" in zh, "now"/"5min" in en). */
function timeLabel(updatedAt: number, now: number, t: RowTranslate): string {
  const { unit, n } = relativeTime(updatedAt, now)
  return unit === 'now' ? t('time.now') : t(`time.${unit}`, { n })
}

/** Hover-card variant: distances wrap in the ago template; the now bucket stays bare (no "now ago"). */
function hoverTimeLabel(updatedAt: number, now: number, t: RowTranslate): string {
  const { unit, n } = relativeTime(updatedAt, now)
  return unit === 'now' ? t('time.now') : t('time.ago', { t: t(`time.${unit}`, { n }) })
}

/**
 * Absolute creation time through the dictionary's date template (the message
 * clock pattern): `toLocaleString` would follow the browser language, not the
 * app locale, and produce mixed-language text after a switch.
 */
function createdLabel(createdAt: number, t: RowTranslate): string {
  const d = new Date(createdAt)
  const pad2 = (v: number): string => String(v).padStart(2, '0')
  const date = t('date.ymd', { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() })
  return t('hover.created', { time: `${date} ${pad2(d.getHours())}:${pad2(d.getMinutes())}` })
}

/** Hover-card body: workspace title, full directory path, absolute creation time. */
function WorkspaceHoverContent({ label, cwd, createdAt, t }: {
  label: string
  cwd: string | undefined
  createdAt: number
  t: RowTranslate
}) {
  return (
    <div className={css.hoverContent}>
      <div className={css.hoverTitle}>{label}</div>
      <div className={css.hoverPath}>{cwd}</div>
      <div className={css.hoverTime}>{createdLabel(createdAt, t)}</div>
    </div>
  )
}

/**
 * Row drag wiring supplied by the tree owner. `drop` reports the half of the
 * row where the pointer released so the owner can resolve an insert anchor.
 */
export interface RowDragProps {
  /** Start dragging this row. */
  start: () => void
  /** A compatible row drag is in flight. */
  active: boolean
  /** Current marker on this row: insert line above, below, or none. */
  marker: 'before' | 'after' | null
  /**
   * Report the hovered half while a compatible drag passes over a row.
   * `overId` is the hit-tested target (needed for pointer-capture long-press
   * where move events stay on the source).
   */
  hover: (overId: string, half: 'before' | 'after') => void
  drop: (overId: string, half: 'before' | 'after') => void
  end: () => void
}

/** Drag lifecycle owned by a workspace row; its enclosing group owns hit testing. */
interface WorkspaceRowDragProps {
  start: () => void
  /** Report the hovered half while a long-press reorder passes over another row. */
  hover: (workspaceId: string, half: 'before' | 'after') => void
  end: () => void
}

/** Pointer-position half of a row (insert line above or below). */
function rowHalf(e: { clientY: number; currentTarget: HTMLElement }): 'before' | 'after' {
  return dropHalfFromClientY(e.clientY, e.currentTarget.getBoundingClientRect())
}

/** Props of one Workspace header row. */
interface ProjectRowItemProps {
  group: GroupNode
  onToggle: () => void
  onCreate: () => void
  /** Real-Workspace actions; absent for the ungrouped bucket (no menu shown). */
  actions?: {
    rename: () => void
    pinToggle: () => void
    delete: () => void
  } | undefined
  /** Present only for real Workspace rows in the grouped view. */
  drag?: WorkspaceRowDragProps | undefined
  /** Host account home; POSIX home-rooted hover paths display as `~`. */
  home?: string | undefined
  t: RowTranslate
}

/**
 * Group facts the header row actually paints. `sessions` is deliberately
 * excluded: the header never reads the rows, so a session-list change that
 * leaves the header alone must not re-render it.
 * @param a - previous group node.
 * @param b - next group node.
 * @returns whether both headers paint identically.
 */
function sameCompanionLook(
  a: GroupNode['companionLook'],
  b: GroupNode['companionLook'],
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.shape === b.shape && a.color === b.color
    && a.bodyColor === b.bodyColor && a.eyeColor === b.eyeColor
    && a.size === b.size
    && a.kit === b.kit && a.kitHat === b.kitHat && a.kitGlasses === b.kitGlasses
    && a.kitHeld === b.kitHeld && a.overlayHat === b.overlayHat
    && a.overlayGlasses === b.overlayGlasses && a.overlayHeld === b.overlayHeld
}

function sameChannelMeta(
  a: GroupNode['channel'],
  b: GroupNode['channel'],
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.bridgeState === b.bridgeState
    && a.hintKey === b.hintKey
    && a.toolSurface === b.toolSurface
    && a.seed === b.seed
    && a.bridges.length === b.bridges.length
    && a.bridges.every((id, i) => id === b.bridges[i])
}

function sameGroupHeader(a: GroupNode, b: GroupNode): boolean {
  return a.key === b.key && a.workspaceId === b.workspaceId && a.label === b.label
    && a.cwd === b.cwd && a.createdAt === b.createdAt && a.pinned === b.pinned
    && a.sessionCount === b.sessionCount && a.expanded === b.expanded
    && a.containsCurrent === b.containsCurrent
    && a.memberReady === b.memberReady
    && sameCompanionLook(a.companionLook, b.companionLook)
    && sameChannelMeta(a.channel, b.channel)
}

/** Product seed titles — wire may still say A2A / OpenCode until Host migrates. */
function channelSeedLabel(
  workspaceId: string | undefined,
  fallback: string,
  t: RowTranslate,
): string {
  switch (workspaceId) {
    case 'ws_a2a': return t('channel.seed.a2a')
    case 'ws_acp': return t('channel.seed.acp')
    case 'ws_opencode_compat': return t('channel.seed.lightTools')
    case 'ws_im': return t('channel.seed.im')
    default: return fallback
  }
}

function channelBridgeChip(
  channel: NonNullable<GroupNode['channel']>,
  t: RowTranslate,
): { label: string; local: boolean } {
  const bridges = channel.bridges
  const localOnly = bridges.length === 0 || bridges.every(b => b === 'none')
  if (localOnly) {
    return { label: t('channel.bridge.local'), local: true }
  }
  if (channel.bridgeState === 'wired') {
    return { label: t('channel.bridge.wired'), local: false }
  }
  if (channel.bridgeState === 'error') {
    return { label: t('channel.bridge.error'), local: false }
  }
  if (channel.bridgeState === 'unknown') {
    return { label: t('channel.bridge.unknown'), local: false }
  }
  return { label: t('channel.bridge.disconnected'), local: false }
}

/**
 * Row memo comparator. Callback identities are compared by construction: every
 * closure the browser hands a header (`onToggle` / `onCreate` / `actions` /
 * `drag`) is a thin wrapper over values this comparator already checks plus
 * identity-stable owner callbacks, so an equal verdict never keeps a stale verb.
 * @param prev - previous props.
 * @param next - next props.
 * @returns whether the row can keep its previous render.
 */
function projectRowPropsEqual(prev: ProjectRowItemProps, next: ProjectRowItemProps): boolean {
  if (prev.t !== next.t || prev.home !== next.home) return false
  if ((prev.actions === undefined) !== (next.actions === undefined)) return false
  if ((prev.drag === undefined) !== (next.drag === undefined)) return false
  return sameGroupHeader(prev.group, next.group)
}

/**
 * Project (workspace) header row: folder + title;
 * hover reveals the chevron and (for real Workspaces) create button; dwelling
 * on a real Workspace shows its hover card (the ungrouped bucket has neither).
 * `containsCurrent` arrives on the node (derivation fact, no renderer scan).
 * Memoized: a session-list change that leaves this header's facts alone must
 * not re-render the row (see {@link projectRowPropsEqual}).
 * @param props.group - derived group node.
 * @param props.onToggle - expand/collapse the group.
 * @param props.onCreate - start a frontend Session inside this Workspace (unused for ungrouped).
 * @param props.actions - real-Workspace verbs; absent for the ungrouped bucket.
 * @param props.drag - optional workspace-row drag wiring.
 * @param props.home - host account home for POSIX hover-path abbreviation.
 * @param props.t - the browser root's locale seat.
 * @returns the row element.
 */
export const ProjectRowItem = memo(function ProjectRowItem(
  { group, onToggle, onCreate, actions, drag, home, t }: ProjectRowItemProps,
) {
  const row = group
  const presenceOn = usePresenceModuleEnabled()
  const seatTitles = useSeatTitles()
  const notReadyHint = t('actions.newSession.notReady', { agent: seatTitles.agent })
  const companionLook = presenceOn ? row.companionLook : undefined
  // The ungrouped bucket has no workspace title: its label is dictionary copy.
  // Xiangyang wire title is English; zh UI remaps via locale.
  // Channel seeds remap acronyms (A2A / OpenCode) to product display names.
  const label = row.workspaceId === undefined
    ? t('group.ungrouped')
    : row.workspaceId === 'ws_default'
      ? t('workspace.xiangyang')
      : channelSeedLabel(row.workspaceId, row.label, t)
  const channelHint = row.channel
    ? t(`channel.seed.${row.channel.hintKey}.hint` as 'channel.seed.a2a.hint')
    : row.workspaceId === 'ws_a2a' || row.workspaceId === 'ws_acp'
      || row.workspaceId === 'ws_opencode_compat' || row.workspaceId === 'ws_im'
      ? t(`channel.seed.${
        row.workspaceId === 'ws_a2a' ? 'a2a'
          : row.workspaceId === 'ws_acp' ? 'acp'
            : row.workspaceId === 'ws_opencode_compat' ? 'lightTools'
              : 'im'
      }.hint` as 'channel.seed.a2a.hint')
      : undefined
  const bridgeChip = row.channel ? channelBridgeChip(row.channel, t) : undefined
  const surfaceChip = row.channel
    ? {
      label: t(`channel.surface.${row.channel.hintKey}` as 'channel.surface.a2a'),
      key: row.channel.hintKey,
    }
    : undefined
  const active = group.expanded && group.containsCurrent
  const [menuOpen, setMenuOpen] = useState(false)
  const reorder = useLongPressReorder(drag !== undefined, {
    onStart: () => { drag?.start() },
    onMove: (clientX, clientY) => {
      if (drag === undefined) return
      const hit = hitTestReorderTarget(clientX, clientY, 'workspace-id')
      if (hit === null) return
      drag.hover(hit.id, hit.half)
    },
    onEnd: () => { drag?.end() },
  })
  const isImWorkspace = row.workspaceId === 'ws_im'
  const isXiangyangWorkspace = row.workspaceId === 'ws_default'
  // 向阳空间: product home — no rename/delete. IM: deletable (recreated on connect).
  // Rebuilt only when a dictionary or pin fact can change a row: the glyphs are
  // module constants, so an unchanged menu costs no allocation.
  const workspaceMenuItems = useMemo<MenuItem[]>(() => [
    ...(!isXiangyangWorkspace ? [{ id: 'rename', label: t('rename'), icon: MENU_RENAME_ICON }] : []),
    {
      id: 'pin',
      label: t(row.pinned ? 'menu.unpinWorkspace' : 'menu.pinWorkspace'),
      icon: MENU_PIN_ICON,
    },
    ...(!isXiangyangWorkspace
      ? [{ id: 'delete', label: t('delete.workspace'), icon: MENU_DELETE_ICON, danger: true }]
      : []),
  ], [isXiangyangWorkspace, row.pinned, t])
  const channelSurfaceClass = row.channel
    ? row.channel.hintKey === 'a2a' ? css.channelSurfaceA2a
      : row.channel.hintKey === 'acp' ? css.channelSurfaceAcp
        : row.channel.hintKey === 'lightTools' ? css.channelSurfaceLight
          : row.channel.hintKey === 'im' ? css.channelSurfaceIm
            : css.channelSurfaceCustom
    : undefined
  const ownRow = (
    <div
      ref={reorder.rowRef as RefObject<HTMLDivElement | null>}
      className={clsx(
        css.projectRow,
        menuOpen && css.menuOpen,
        row.pinned && css.projectPinned,
        reorder.armed && css.projectLongPress,
        channelSurfaceClass,
      )}
      style={reorder.touchAction === undefined ? undefined : { touchAction: reorder.touchAction }}
      role="treeitem"
      aria-label={label}
      aria-expanded={row.expanded}
      onClick={(e) => {
        if (reorder.consumeClickSuppression()) {
          e.preventDefault()
          return
        }
        onToggle()
      }}
      draggable={reorder.draggable}
      onDragStart={reorder.onHtml5DragStart === undefined
        ? undefined
        : (e) => {
          try {
            e.dataTransfer.effectAllowed = 'move'
            e.dataTransfer.setData('text/plain', row.key)
          } catch {
            // jsdom DataTransferPolyfill: effectAllowed may be read-only.
          }
          reorder.onHtml5DragStart?.()
        }}
      onDragEnd={reorder.onHtml5DragEnd}
      onPointerDown={reorder.onPointerDown}
      onPointerMove={reorder.onPointerMove}
      onPointerUp={reorder.onPointerUp}
      onPointerCancel={reorder.onPointerCancel}
      onLostPointerCapture={reorder.onLostPointerCapture}
      onContextMenu={reorder.onContextMenu}
    >
      <span className={clsx(css.slot, css.folder, active && css.folderActive, companionLook && css.companionSlot)}>
        {companionLook
          ? (
            <CompanionBall
              compact
              shape={companionLook.shape}
              color={companionLook.color}
              {...(companionLook.bodyColor ? { bodyColor: companionLook.bodyColor } : {})}
              {...(companionLook.eyeColor ? { eyeColor: companionLook.eyeColor } : {})}
              {...(companionLook.size !== undefined ? { size: companionLook.size } : {})}
              {...(companionLook.kit ? { kit: companionLook.kit } : {})}
              {...(companionLook.kitHat ? { kitHat: companionLook.kitHat } : {})}
              {...(companionLook.kitGlasses ? { kitGlasses: companionLook.kitGlasses } : {})}
              {...(companionLook.kitHeld ? { kitHeld: companionLook.kitHeld } : {})}
              {...(companionLook.overlayHat ? { overlayHat: companionLook.overlayHat } : {})}
              {...(companionLook.overlayGlasses ? { overlayGlasses: companionLook.overlayGlasses } : {})}
              {...(companionLook.overlayHeld ? { overlayHeld: companionLook.overlayHeld } : {})}
            />
          )
          : row.expanded ? <IconFolderOpenRegular /> : <IconFolderCloseRegular />}
      </span>
      <span className={clsx(css.slot, css.chevron)}>
        <IconTriangleRightFillRegular className={clsx(css.arrow, row.expanded && css.arrowOpen)} />
      </span>
      <span className={css.projectText} title={channelHint}>
        <span className={css.title}>{label}</span>
        {isImWorkspace && !bridgeChip && (
          <span className={css.imBadge} aria-label="IM">IM</span>
        )}
        {isXiangyangWorkspace && (
          <span className={css.xiangyangBadge} aria-label={t('badge.qichuang')}>{t('badge.qichuang')}</span>
        )}
        {surfaceChip && (
          <span
            className={css.channelSurfaceBadge}
            aria-label={surfaceChip.label}
            title={channelHint ?? surfaceChip.label}
          >
            {surfaceChip.label}
          </span>
        )}
        {bridgeChip && (
          <span
            className={clsx(
              css.channelBridgeBadge,
              bridgeChip.local && css.channelBridgeLocal,
              !bridgeChip.local && bridgeChip.label === t('channel.bridge.disconnected')
                && css.channelBridgeDisconnected,
              !bridgeChip.local && bridgeChip.label === t('channel.bridge.wired')
                && css.channelBridgeWired,
            )}
            aria-label={bridgeChip.label}
            title={channelHint ?? bridgeChip.label}
          >
            {bridgeChip.label}
          </span>
        )}
        {row.pinned && (
          <span className={css.pinBadge} aria-hidden="true">
            <IconPinOutlineRegular />
          </span>
        )}
        {row.memberReady === false && (
          <span className={css.notReadyBadge} title={notReadyHint}>
            {t('agent.notReady')}
          </span>
        )}
      </span>
      <span className={css.rowActions}>
        {actions !== undefined && (
          <>
            <button
              type="button"
              className={clsx(css.iconButton, css.pinToggle, row.pinned && css.pinActive)}
              aria-label={t(row.pinned ? 'actions.unpinWorkspace.aria' : 'actions.pinWorkspace.aria', { name: label })}
              onClick={(e) => {
                e.stopPropagation()
                actions.pinToggle()
              }}
            >
              <IconPinOutlineRegular />
            </button>
            <Menu
              open={menuOpen}
              onClose={() => { setMenuOpen(false) }}
              items={workspaceMenuItems}
              onSelect={(id) => {
                setMenuOpen(false)
                // Unknown ids leave before the dispatch: a future menu row must
                // not inherit the destructive branch as an else fallback.
                /* v8 ignore next -- workspaceMenuItems carries exactly these three rows today. */
                if (id !== 'rename' && id !== 'pin' && id !== 'delete') return
                if (id === 'rename' && !isXiangyangWorkspace) actions.rename()
                else if (id === 'pin') actions.pinToggle()
                else if (id === 'delete' && !isXiangyangWorkspace) actions.delete()
              }}
              portal
              closeOnPointerLeave
              anchor={(
                <button
                  type="button"
                  className={css.iconButton}
                  aria-label={t('actions.workspace.aria', { name: label })}
                  onClick={(e) => { e.stopPropagation(); setMenuOpen(v => !v) }}
                >
                  <IconEllipsisOutlineRegular />
                </button>
              )}
            />
          </>
        )}
        {row.workspaceId !== undefined && (
          <button
            type="button"
            className={css.iconButton}
            aria-label={row.memberReady === false
              ? notReadyHint
              : t('actions.newSession.aria', { name: label })}
            title={row.memberReady === false ? notReadyHint : undefined}
            disabled={row.memberReady === false}
            onClick={(e) => {
              e.stopPropagation()
              if (row.memberReady === false) return
              onCreate()
            }}
          >
            <IconPlusOutlineRegular />
          </button>
        )}
      </span>
    </div>
  )
  // The ungrouped bucket has no backing Workspace: no card to show.
  if (row.createdAt === undefined) return ownRow
  return (
    <HoverCard
      anchor={ownRow}
      content={<WorkspaceHoverContent
        label={row.label}
        cwd={row.cwd === undefined ? undefined : abbreviateHomePath(row.cwd, home)}
        createdAt={row.createdAt}
        t={t}
      />}
      disabled={menuOpen}
      copyText={row.cwd !== undefined && row.cwd.trim() !== '' ? row.cwd : undefined}
      copyLabel={t('copy')}
      copiedLabel={t('hover.copied')}
    />
  )
}, projectRowPropsEqual)

/* v8 ignore next 3 -- closed-union backstop; only reached if the status is forged */
function assertNever(value: never): never {
  throw new Error(`unknown pending interaction: ${String(value)}`)
}

interface SessionStatus {
  state: StateDotState
  label: string
}

/**
 * Session status presentation; pending interaction is primary and live activity
 * outranks completion reminders.
 */
function sessionStatuses(
  node: Pick<SessionNode, 'pendingInteraction' | 'running' | 'runningSubagentCount' | 'completed'>,
  t: RowTranslate,
): readonly [SessionStatus, ...SessionStatus[]] {
  const subagents: SessionStatus | undefined = node.runningSubagentCount === 0
    ? undefined
    : {
      state: 'ongoing',
      label: t(
        node.runningSubagentCount === 1
          ? 'status.subagentsRunning.one'
          : 'status.subagentsRunning.other',
        { n: node.runningSubagentCount },
      ),
    }
  let pending: SessionStatus | undefined
  switch (node.pendingInteraction) {
    case 'approval':
      pending = { state: 'warning', label: t('status.waitingApproval') }
      break
    case 'plan-review':
      pending = { state: 'warning', label: t('status.planReview') }
      break
    case 'question':
      pending = { state: 'warning', label: t('status.waitingAnswer') }
      break
    case undefined: break
    /* v8 ignore next -- closed PendingInteractionStatus union */
    default: return assertNever(node.pendingInteraction)
  }
  if (pending !== undefined) return subagents === undefined ? [pending] : [pending, subagents]
  if (node.running) {
    const primary: SessionStatus = { state: 'ongoing', label: t('status.running') }
    return subagents === undefined ? [primary] : [primary, subagents]
  }
  if (subagents !== undefined) return [subagents]
  if (node.completed) return [{ state: 'done', label: t('status.completed') }]
  return [{ state: 'done', label: t('status.idle') }]
}

/** Primary status dot plus every status's screen-reader label, shared by the search and session rows. */
function SessionStatusDots({ statuses }: { statuses: readonly [SessionStatus, ...SessionStatus[]] }) {
  return (
    <>
      <StateDot state={statuses[0].state} />
      {statuses.map(status => (
        <span className={css.visuallyHidden} key={status.label}>{status.label}</span>
      ))}
    </>
  )
}

/** Hover-card body: title, optional 支线 / 主线, badge, time, live status. */
function SessionHoverContent({ node, now, t }: { node: SessionNode; now: number; t: RowTranslate }) {
  const statuses = sessionStatuses(node, t)
  return (
    <div className={css.hoverContent}>
      <div className={css.hoverTitle}>{displayTitle(node, t)}</div>
      {node.sideline ? (
        <div className={css.hoverSideline} title={t('hint.sideline')}>
          <span className={css.hoverSidelineMark} aria-hidden>{t('mark.sideline')}</span>
          {node.sideline.split(/\n+/).map((s) => s.trim()).filter(Boolean).join(' · ') || node.sideline}
        </div>
      ) : null}
      {node.mainline ? (
        <div className={css.hoverMeta} title={t('hint.mainline')}>{node.mainline}</div>
      ) : null}
      {!node.blank && node.agentPreset ? (
        <div className={css.hoverMeta}>{t('hover.agent', { id: node.agentPreset })}</div>
      ) : null}
      {/* Same placeholder rule as the row's trailing cell: no timestamp
          before the first prompt. */}
      {!node.blank && <div className={css.hoverTime}>{hoverTimeLabel(node.updatedAt, now, t)}</div>}
      {statuses.map(status => (
        <div className={css.hoverStatus} key={status.label}>
          <StateDot state={status.state} />
          <span>{status.label}</span>
        </div>
      ))}
    </div>
  )
}

/**
 * One flat search result: title, Workspace context, and optional content
 * excerpt. Search navigation opens the session only; it does not address an
 * event inside the conversation.
 * @param props.result - merged local/content search row.
 * @param props.currentId - selected session id.
 * @param props.onOpen - open the selected session.
 * @param props.t - Workspace-browser translation seat.
 * @returns the result button.
 */
export function SearchResultItem({ result, currentId, onOpen, t }: {
  result: SearchResultNode
  currentId: string | undefined
  onOpen: (id: SearchResultNode['id']) => void
  t: RowTranslate
}) {
  const selected = result.id === currentId
  const statuses = sessionStatuses(result, t)
  const primaryStatus = statuses[0]
  return (
    <button
      type="button"
      className={clsx(css.searchResultRow, selected && css.selected)}
      role="treeitem"
      aria-selected={selected}
      onClick={() => { onOpen(result.id) }}
    >
      <span className={css.searchResultHeading}>
        <span className={css.slot}>
          {(primaryStatus.state !== 'done' || result.completed) && (
            <SessionStatusDots statuses={statuses} />
          )}
        </span>
        <span className={css.searchResultTitle}>{result.title}</span>
      </span>
      <span className={css.searchResultMeta}>
        <span className={css.searchResultWorkspace}>{result.workspace}</span>
        {result.snippet !== undefined && (
          <span className={css.searchResultSnippet}>{result.snippet}</span>
        )}
      </span>
    </button>
  )
}

/** Props of one session row. */
interface SessionNodeItemProps {
  node: SessionNode
  currentId: string | undefined
  now: number
  onOpen: (id: SessionNode['id']) => void
  /** Open the browser-owned session rename dialog (row menu action). */
  onRename: (id: SessionNode['id'], currentTitle: string) => void
  /** Fork a session at its last completed turn (row menu action). */
  onFork: (id: SessionNode['id']) => void
  /** Archive this session (row menu action; commits without a dialog). */
  onArchive: (id: SessionNode['id']) => void
  /** Unarchive this session (row menu when the row is already archived). */
  onUnarchive: (id: SessionNode['id']) => void
  /** Pin or unpin this session (row menu action). */
  onPinToggle: (id: SessionNode['id'], pinned: boolean) => void
  /** Present only on draggable rows (workspace-group sessions outside search). */
  drag?: RowDragProps | undefined
  /** The row is rendered without a parent Workspace header. */
  flat?: boolean | undefined
  t: RowTranslate
}

/**
 * Compare two session-node snapshots field by field. The node is a flat
 * projection (no nested objects), so this is exhaustive, not a heuristic.
 * @param a - previous node.
 * @param b - next node.
 * @returns whether every painted field is unchanged.
 */
function sameSessionNode(a: SessionNode, b: SessionNode): boolean {
  return a.id === b.id && a.title === b.title && a.blank === b.blank
    && a.pendingInteraction === b.pendingInteraction && a.running === b.running
    && a.runningSubagentCount === b.runningSubagentCount && a.completed === b.completed
    && a.pinned === b.pinned && a.archived === b.archived && a.updatedAt === b.updatedAt
    && a.sideline === b.sideline && a.mainline === b.mainline && a.agentPreset === b.agentPreset
}

/**
 * Whether two clock reads format to the same relative-time label for one row.
 * Buckets are the whole of `now`'s influence on the row (and on its hover card),
 * so a fresh `Date.now()` that has not crossed a bucket changes nothing.
 * @param updatedAt - session's last activity (epoch ms).
 * @param aNow - previous clock read.
 * @param bNow - next clock read.
 * @returns whether the formatted label is identical.
 */
function sameTimeBucket(updatedAt: number, aNow: number, bNow: number): boolean {
  if (aNow === bNow) return true
  const a = relativeTime(updatedAt, aNow)
  const b = relativeTime(updatedAt, bNow)
  return a.unit === b.unit && a.n === b.n
}

/**
 * Row memo comparator. `currentId` and `now` are projections (selection
 * highlight / relative-time bucket), so an unrelated selection change or a new
 * clock read does not re-render every row. Drag handler identities are compared
 * by construction: the browser's row drag closures wrap this row's own id plus
 * identity-stable owner callbacks and read the live gesture from a ref.
 * @param prev - previous props.
 * @param next - next props.
 * @returns whether the row can keep its previous render.
 */
function sessionRowPropsEqual(prev: SessionNodeItemProps, next: SessionNodeItemProps): boolean {
  if (prev.t !== next.t || prev.flat !== next.flat) return false
  if (prev.onOpen !== next.onOpen || prev.onRename !== next.onRename || prev.onFork !== next.onFork
    || prev.onArchive !== next.onArchive || prev.onUnarchive !== next.onUnarchive
    || prev.onPinToggle !== next.onPinToggle) return false
  if (!sameSessionNode(prev.node, next.node)) return false
  // The only use of currentId is `node.id === currentId` (class + aria).
  if ((prev.node.id === prev.currentId) !== (next.node.id === next.currentId)) return false
  if (!sameTimeBucket(next.node.updatedAt, prev.now, next.now)) return false
  if ((prev.drag === undefined) !== (next.drag === undefined)) return false
  if (prev.drag !== undefined && next.drag !== undefined) {
    if (prev.drag.active !== next.drag.active || prev.drag.marker !== next.drag.marker) return false
  }
  return true
}

/**
 * One top-level 34px session row: status dot (pending user interaction outranks
 * own or descendant activity), title, relative time, and the row actions menu.
 * Memoized: a list update that leaves this row's facts unrepainted keeps the
 * previous render (see {@link sessionRowPropsEqual}).
 * @param props.node - derived session node.
 * @param props.currentId - selected session id (row highlight).
 * @param props.now - epoch ms for relative-time formatting.
 * @param props.onOpen - open a session by id.
 * @param props.onRename - open the session rename dialog (id + current title).
 * @param props.onFork - fork a session at its last completed turn.
 * @param props.onArchive - archive a live session by id.
 * @param props.onUnarchive - restore an archived session by id.
 * @param props.onPinToggle - pin or unpin this session.
 * @param props.drag - optional draggable-row wiring.
 * @param props.flat - omit the empty status slot in the hierarchy-free flat list.
 * @param props.t - the browser root's locale seat.
 * @returns the session row.
 */
export const SessionNodeItem = memo(function SessionNodeItem(
  { node, currentId, now, onOpen, onRename, onFork, onArchive, onUnarchive, onPinToggle, drag, flat = false, t }: SessionNodeItemProps,
) {
  const row = node
  const title = displayTitle(node, t)
  const selected = node.id === currentId
  const statuses = sessionStatuses(node, t)
  const primaryStatus = statuses[0]
  const showStatus = primaryStatus.state !== 'done' || row.completed
  const [menuOpen, setMenuOpen] = useState(false)
  const reorder = useLongPressReorder(drag !== undefined, {
    onStart: () => { drag?.start() },
    onMove: (clientX, clientY) => {
      if (drag === undefined) return
      const hit = hitTestReorderTarget(clientX, clientY, 'session-id')
      if (hit === null) return
      drag.hover(hit.id, hit.half)
    },
    onEnd: () => { drag?.end() },
  })
  // Archive / unarchive are lifecycle toggles (not destructive). Pin leads the
  // section; archive drops any pin. Archived rows swap the menu verb and badge.
  const sessionMenuItems = useMemo<MenuItem[]>(() => {
    const items: MenuItem[] = [
      { id: 'rename', label: t('rename'), icon: MENU_RENAME_ICON },
    ]
    if (!row.archived) {
      items.push({ id: 'fork', label: t('menu.fork'), icon: MENU_FORK_ICON })
      items.push({
        id: 'pin',
        label: t(row.pinned ? 'menu.unpinSession' : 'menu.pinSession'),
        icon: MENU_PIN_ICON,
      })
    }
    items.push({
      id: 'archive',
      label: t(row.archived ? 'menu.unarchiveSession' : 'menu.archiveSession'),
      icon: MENU_ARCHIVE_ICON,
    })
    return items
  }, [row.archived, row.pinned, t])
  // Figma session cell: pad 8, status slot 16, then a 4px title gap.
  const ownRow = (
    <div
      ref={reorder.rowRef as RefObject<HTMLDivElement | null>}
      className={clsx(
        css.sessionRow, selected && css.selected, menuOpen && css.menuOpen,
        reorder.armed && css.sessionLongPress,
        row.archived && css.sessionArchived,
        row.sideline && css.hasSideline,
        flat && !showStatus && css.flatSessionRowWithoutStatus,
        drag?.marker === 'before' && css.dropBefore, drag?.marker === 'after' && css.dropAfter,
      )}
      style={reorder.touchAction === undefined ? undefined : { touchAction: reorder.touchAction }}
      role="treeitem"
      aria-label={title}
      aria-selected={selected}
      data-session-id={node.id}
      onClick={() => {
        if (reorder.consumeClickSuppression()) return
        onOpen(node.id)
      }}
      draggable={reorder.draggable}
      onDragStart={reorder.onHtml5DragStart === undefined
        ? undefined
        : (e) => {
          try {
            e.dataTransfer.effectAllowed = 'move'
            e.dataTransfer.setData('text/plain', node.id)
          } catch {
            // jsdom DataTransferPolyfill: effectAllowed may be read-only.
          }
          reorder.onHtml5DragStart?.()
        }}
      onDragEnd={reorder.onHtml5DragEnd}
      onDragOver={drag === undefined
        ? undefined
        : (e) => {
          if (!drag.active) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
          drag.hover(node.id, rowHalf(e))
        }}
      onDrop={drag === undefined
        ? undefined
        : (e) => {
          if (!drag.active) return
          e.preventDefault()
          drag.drop(node.id, rowHalf(e))
        }}
      onPointerDown={reorder.onPointerDown}
      onPointerMove={reorder.onPointerMove}
      onPointerUp={reorder.onPointerUp}
      onPointerCancel={reorder.onPointerCancel}
      onLostPointerCapture={reorder.onLostPointerCapture}
      onContextMenu={reorder.onContextMenu}
    >
      {/* Pending interaction and own or descendant activity outrank the
          finished-but-unviewed reminder, which returns after activity stops
          and is cleared by opening the session. */}
      {(!flat || showStatus) && (
        <span className={css.slot}>
          {showStatus && <SessionStatusDots statuses={statuses} />}
        </span>
      )}
      <span className={css.titleStack}>
        <span className={css.titleLine}>
          <span
            className={css.title}
            title={row.mainline ? t('hint.mainline') : t('hint.sessionTitle')}
          >
            {title}
          </span>
          {row.archived ? (
            <span className={css.archivedBadge} aria-label={t('badge.archived')}>
              {t('badge.archived')}
            </span>
          ) : null}
        </span>
        {row.sideline ? (
          <span className={css.sideline} title={t('hint.sideline')}>
            <span className={css.sidelineMark} aria-hidden>
              {t('mark.sideline')}
            </span>
            {/* Face may join multiple in_progress with \\n; sidebar shows ·. */}
            {row.sideline.split(/\n+/).map((s) => s.trim()).filter(Boolean).join(' · ') || row.sideline}
          </span>
        ) : null}
      </span>
      {/* A blank New Session row is a provisional placeholder: nothing has
          happened in it yet, so a "now" timestamp and the row verbs
          (rename/fork/archive) would all act on content that does not
          exist — both trailing cells stay off until the first prompt.
          Time and pin/⋯ share one fixed slot so hover never grows the row. */}
      {!row.blank && (
        <span className={css.sessionTrailing}>
          <span className={css.time}>{timeLabel(row.updatedAt, now, t)}</span>
          <span className={css.rowActions}>
            {!row.archived ? (
              <button
                type="button"
                className={clsx(css.iconButton, css.pinToggle, row.pinned && css.pinActive)}
                aria-label={t(row.pinned ? 'actions.unpinSession.aria' : 'actions.pinSession.aria', { name: title })}
                onClick={(e) => {
                  e.stopPropagation()
                  onPinToggle(node.id, row.pinned)
                }}
              >
                <IconPinOutlineRegular />
              </button>
            ) : null}
            <Menu
              open={menuOpen}
              onClose={() => { setMenuOpen(false) }}
              items={sessionMenuItems}
              onSelect={(id) => {
                setMenuOpen(false)
                if (id === 'rename') onRename(node.id, row.title)
                if (id === 'fork') onFork(node.id)
                if (id === 'pin') onPinToggle(node.id, row.pinned)
                if (id === 'archive') {
                  if (row.archived) onUnarchive(node.id)
                  else onArchive(node.id)
                }
              }}
              portal
              closeOnPointerLeave
              anchor={(
                <button
                  type="button"
                  className={css.iconButton}
                  aria-label={t('actions.session.aria', { name: title })}
                  onClick={(e) => { e.stopPropagation(); setMenuOpen(v => !v) }}
                >
                  <IconEllipsisOutlineRegular />
                </button>
              )}
            />
          </span>
        </span>
      )}
    </div>
  )
  return (
    <HoverCard
      anchor={ownRow}
      content={<SessionHoverContent node={node} now={now} t={t} />}
      disabled={menuOpen || drag?.active === true}
      copyText={row.blank || row.title.trim() === '' ? undefined : row.title}
      copyLabel={t('copy')}
      copiedLabel={t('hover.copied')}
    />
  )
}, sessionRowPropsEqual)
