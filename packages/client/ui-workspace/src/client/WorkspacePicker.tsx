/**
 * Workspace pick/add flow. WorkspacePickFlow is the reusable core (menu +
 * path error dialog) consumed directly by WorkspaceBrowser (same package) and
 * wrapped by WorkspacePicker for the conversation empty-state slot
 * registration. Project add opens the directory-flow occupant; agent-home add
 * opens the roster 「添加干员工作区」 panel (never a folder chooser).
 */
import type { ReactNode, RefObject } from 'react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Button, IconFolderCloseRegular, IconPlusOutlineRegular, Menu, Modal, type MenuEntry,
} from '@xrkseek/client-ui-primitives'
import type {
  WorkspaceId, WorkspaceListState, WorkspaceView,
} from '@xrkseek/client-runtime/client'
import type { SnapshotSelectorHook } from '@xrkseek/client-ui-slots'
import type { DirectoryFlowOwnerProps, WorkspacePickerProps } from './contract/slots.ts'
import { openAddAgentHome } from './add-agent-home.ts'
import { useSeatTitles } from './dressing-scope.ts'
import css from './WorkspacePicker.module.css'

const ADD_WORKSPACE = '::add-workspace'

/** Last non-empty workspace list, so a pending baseline does not blank the menu. */
let lastWorkspaceItems: readonly WorkspaceView[] = []

/** agent-home rows live in the 干员 pane; channel = 驻外沙盒; else project tree. */
function isAgentHome(workspace: WorkspaceView): boolean {
  return workspace.kind === 'agent-home'
}

function isChannel(workspace: WorkspaceView): boolean {
  return workspace.kind === 'channel'
}

/** Filter the Host list to one sidebar pane's currency. */
function filterWorkspaceList(
  items: readonly WorkspaceView[],
  kind: 'project' | 'agent-home' | 'channel',
): readonly WorkspaceView[] {
  if (kind === 'agent-home') return items.filter(isAgentHome)
  if (kind === 'channel') return items.filter(isChannel)
  // Coding / 向阳 only — channel sandboxes are a separate upper-pane group.
  return items.filter((row) => !isAgentHome(row) && !isChannel(row))
}

/** Test-only: drop the last-good workspace list paint. */
export function resetWorkspacePickerPaintForTests(): void {
  lastWorkspaceItems = []
}

/** Core flow props: the owner supplies popover control and pick semantics. */
export interface WorkspacePickFlowProps {
  /** The standard locale seat, forwarded by whichever slot entry hosts the flow. */
  t: WorkspacePickerProps['t']
  /** Popover visibility (anchor button toggle state, owner-local). */
  open: boolean
  /** The anchor button element — the popover's placement anchor. */
  anchorRef?: RefObject<HTMLElement | null> | undefined
  /** Selector hook over the workspace list (framework standard hook). */
  useWorkspaces: <S>(selector: (state: WorkspaceListState) => S) => S
  /** Adopt a picked host directory as a real Workspace. */
  createWorkspace: (input: { path: string }) => Promise<WorkspaceView>
  /** Bound occupancy selector hook for this surface's directory-flow hole (empty leaves the surface with no add action). */
  useDirectoryFlow: SnapshotSelectorHook<boolean>
  /** Render this surface's directory-flow hole with the owner conversation (the entry's narrowed renderSlot). */
  renderDirectoryFlow: (owner: DirectoryFlowOwnerProps) => ReactNode
  /** A real Workspace was picked or created. */
  onPick: (workspaceId: WorkspaceId) => void
  /** Close the popover (outside click / Escape / post-pick). */
  onClose: () => void
  /** Only offer the add action, hide existing workspaces. */
  addOnly?: boolean
  /** Menu opening direction relative to the anchor. */
  side?: 'bottom' | 'top' | 'right'
  /** Currently active workspace (trailing check in the picker list). */
  selectedId?: WorkspaceId | undefined
  /**
   * Which pane's rows to list. `project` hides agent-home/channel; `agent-home`
   * / `channel` list that kind only. `auto` follows the selected row's kind.
   */
  listKind?: 'project' | 'agent-home' | 'channel' | 'auto'
  /** Live Settings seat title for `{agent}` in add-row copy (default 干员). */
  seatAgent?: string
  /**
   * Open the roster pick panel for a new agent-home. Defaults to the shared
   * {@link openAddAgentHome} binder (sidebar). When neither works, the
   * agent-home add row is omitted — never route into the directory chooser.
   */
  onAddAgentHome?: () => void
}

/**
 * Render the pick menu plus the adoption error dialog.
 * @param props - owner-controlled flow props.
 * @returns menu + dialog elements.
 */
export function WorkspacePickFlow({
  t,
  open,
  anchorRef,
  useWorkspaces,
  createWorkspace,
  useDirectoryFlow,
  renderDirectoryFlow,
  onPick,
  onClose,
  addOnly = false,
  side = 'bottom',
  selectedId,
  listKind = 'auto',
  seatAgent = '干员',
  onAddAgentHome,
}: WorkspacePickFlowProps) {
  const workspaceSnapshot = useWorkspaces(state => state)
  const workspaces = workspaceSnapshot.items
  const getAnchorRect = useCallback(
    () => anchorRef?.current?.getBoundingClientRect() ?? null,
    [anchorRef],
  )
  const [errorOpen, setErrorOpen] = useState(false)
  const [modalError, setModalError] = useState<string | null>(null)
  const [flowOpen, setFlowOpen] = useState(false)
  const [pickingFolder, setPickingFolder] = useState(false)
  const [query, setQuery] = useState('')
  useEffect(() => {
    if (!open) setQuery('')
  }, [open])
  // One picking interaction at a time: while the flow is open (native chooser
  // pending, browse dialog up) or its pick is being adopted, every other
  // menu action stays disabled — a late outcome must not race a concurrent
  // selection or adoption.
  const flowBusy = flowOpen || pickingFolder

  // The occupied hole gates the project picking affordance: with no composed
  // flow the entry simply is not there (the seam's documented no-flow default).
  const flowAvailable = useDirectoryFlow(occupied => occupied)
  // An occupant that unloads mid-interaction leaves nobody to cancel: an
  // open flow over an empty hole withdraws so the menu actions come back.
  useEffect(() => {
    if (flowOpen && !flowAvailable) setFlowOpen(false)
  }, [flowOpen, flowAvailable])

  const resolvedKind = useMemo((): 'project' | 'agent-home' | 'channel' => {
    if (listKind === 'project' || listKind === 'agent-home' || listKind === 'channel') {
      return listKind
    }
    const selected = workspaces.find((row) => row.workspaceId === selectedId)
    if (selected !== undefined && isAgentHome(selected)) return 'agent-home'
    if (selected !== undefined && isChannel(selected)) return 'channel'
    return 'project'
  }, [listKind, selectedId, workspaces])

  const requestAddAgentHome = useCallback((): boolean => {
    if (onAddAgentHome) {
      onAddAgentHome()
      return true
    }
    return openAddAgentHome()
  }, [onAddAgentHome])

  // Project add needs the directory-flow occupant. Agent-home add always
  // offers the roster CTA (binder may attach a tick later) — never a folder
  // chooser (that was the 选择位置 bug).
  const addEntries: MenuEntry[] = (
    resolvedKind === 'agent-home' ? true : flowAvailable
  )
    ? [{
      id: ADD_WORKSPACE,
      label: resolvedKind === 'agent-home'
        ? t('agent.addWorkspace', { agent: seatAgent })
        : t('menu.addWorkspace'),
      icon: <IconPlusOutlineRegular size={16} />,
      disabled: flowBusy,
    }]
    : []
  // With workspaces listed, the add action pins below the scroll region
  // (divider + always visible); otherwise it IS the menu.
  const scopedAll = filterWorkspaceList(workspaces, resolvedKind)
  if (scopedAll.length > 0) lastWorkspaceItems = scopedAll
  const listed = scopedAll.length > 0 || workspaceSnapshot.phase !== 'pending'
    ? scopedAll
    : filterWorkspaceList(lastWorkspaceItems, resolvedKind)
  const pinAdd = !addOnly && listed.length > 0
  const needle = query.trim().toLowerCase()
  const visibleWorkspaces = useMemo(() => {
    if (!pinAdd || needle.length === 0) return listed
    return listed.filter((workspace) => {
      const title = workspace.workspaceId === 'ws_default'
        ? t('workspace.xiangyang')
        : workspace.title
      return title.toLowerCase().includes(needle)
        || workspace.path.toLowerCase().includes(needle)
        || workspace.workspaceId.toLowerCase().includes(needle)
    })
  }, [pinAdd, needle, listed, t])
  const items: MenuEntry[] = pinAdd
    ? (visibleWorkspaces.length > 0
      ? visibleWorkspaces.map(workspace => ({
        id: workspace.workspaceId,
        label: workspace.workspaceId === 'ws_default' ? t('workspace.xiangyang') : workspace.title,
        description: workspace.path,
        icon: <IconFolderCloseRegular size={16} />,
        disabled: flowBusy,
      }))
      : [{
        id: '::no-match',
        type: 'label' as const,
        text: t('picker.noMatches'),
      }])
    : addEntries
  // Nothing listed and nothing to add with (a composition that mounts this
  // package without any directory-picker): an empty popover would claim a
  // choice that does not exist, so the anchor gesture shows nothing at all.
  const menuIsEmpty = items.length === 0

  const closeModal = (): void => {
    setErrorOpen(false)
    setModalError(null)
  }

  /** Adopt a picked directory; failures land in the folder-error dialog (Choose again reopens the flow). */
  const adoptDirectory = (path: string): Promise<void> =>
    createWorkspace({ path }).then((workspace) => {
      setFlowOpen(false)
      onPick(workspace.workspaceId)
    }).catch((reason: unknown) => {
      setModalError(reason instanceof Error ? reason.message : String(reason))
      setFlowOpen(false)
      setErrorOpen(true)
    })

  const openDirectoryFlow = useCallback((): void => {
    onClose()
    setErrorOpen(false)
    setModalError(null)
    setFlowOpen(true)
  }, [onClose])

  // A menu exists to disambiguate between targets. With no workspaces listed
  // and the add action the only entry left, the anchor gesture IS that action:
  // a one-row popover would cost a click and offer nothing to choose between.
  // Project → directory flow; agent-home → roster panel (never 选择位置).
  const listSettled = addOnly || workspaceSnapshot.phase === 'ready'
  const addIsTheOnlyEntry = !pinAdd && listSettled && addEntries.length === 1
  useEffect(() => {
    if (!open || !addIsTheOnlyEntry || flowBusy) return
    if (resolvedKind === 'agent-home') {
      onClose()
      // Defer so WorkspaceBrowser's bind effect can land in the same tick.
      queueMicrotask(() => { requestAddAgentHome() })
      return
    }
    openDirectoryFlow()
  }, [
    open, addIsTheOnlyEntry, flowBusy, resolvedKind,
    onClose, requestAddAgentHome, openDirectoryFlow,
  ])

  /** Owner side of the flow conversation: adopt keeps the flow open (busy) until the Host answers. */
  const flowOwner: DirectoryFlowOwnerProps = {
    open: flowOpen,
    busy: pickingFolder,
    onPicked: (path) => {
      setPickingFolder(true)
      void adoptDirectory(path).finally(() => { setPickingFolder(false) })
    },
    onCancel: () => { setFlowOpen(false) },
    onError: (message) => {
      setFlowOpen(false)
      setModalError(message)
      setErrorOpen(true)
    },
  }

  const handleSelect = (id: string): void => {
    if (id === ADD_WORKSPACE) {
      if (resolvedKind === 'agent-home') {
        onClose()
        requestAddAgentHome()
        return
      }
      openDirectoryFlow()
      return
    }
    onPick(id as WorkspaceId)
  }

  return (
    <>
      <Menu
        open={open && !addIsTheOnlyEntry && !menuIsEmpty}
        anchor={null}
        items={items}
        {...pinAdd ? {
          footer: addEntries,
          // Phone Menu CSS lifts the viewport cap; keep a taller desktop budget.
          listMaxHeight: 480,
          header: (
            <input
              className={css.pickerSearch}
              type="search"
              value={query}
              placeholder={resolvedKind === 'agent-home'
                ? t('search.agents.placeholder', { agent: seatAgent })
                : t('picker.search')}
              aria-label={resolvedKind === 'agent-home'
                ? t('search.agents.aria', { agent: seatAgent })
                : t('picker.searchAria')}
              autoFocus
              onChange={(event) => { setQuery(event.target.value) }}
              onKeyDown={(event) => { event.stopPropagation() }}
            />
          ),
        } : {}}
        selectedId={selectedId}
        onSelect={handleSelect}
        onClose={onClose}
        side={side}
        portal
        getAnchorRect={getAnchorRect}
        outsideIgnoreRef={anchorRef}
      />
      {open && !addIsTheOnlyEntry && !menuIsEmpty && listed.length === 0 && workspaceSnapshot.phase === 'pending' && (
        <div className={css.menuStatus} role="status">{t('picker.loading')}</div>
      )}
      {renderDirectoryFlow(flowOwner)}
      <Modal
        open={errorOpen}
        onClose={closeModal}
        closeLabel={t('close')}
        title={t('folderError.title')}
        layout="inset"
        footer={(
          <>
            <Button variant="outline" className={css.modalAction} onClick={closeModal}>{t('cancel')}</Button>
            {/* Retrying needs an occupant to serve the flow; without one the
              * button would open a flow nobody can answer or cancel. */}
            <Button variant="primary" className={css.modalAction} disabled={!flowAvailable} onClick={openDirectoryFlow}>{t('folderError.retry')}</Button>
          </>
        )}
      >
        <div className={css.modalError} role="alert">{modalError}</div>
      </Modal>
    </>
  )
}

/**
 * The conversation empty-state registration: adapts the owner share to the
 * core flow (all state and semantics live in the flow / the owner).
 * @param props - empty-state slot props (owner share + injected creation callback).
 * @returns the flow element.
 */
export function WorkspacePicker({
  open,
  anchorRef,
  useWorkspaces,
  selectedId,
  onPick,
  onClose,
  createWorkspace,
  useDirectoryFlow,
  renderSlot,
  t,
}: WorkspacePickerProps) {
  const seatTitles = useSeatTitles()
  return (
    <WorkspacePickFlow
      t={t}
      open={open}
      anchorRef={anchorRef}
      useWorkspaces={useWorkspaces}
      createWorkspace={createWorkspace}
      useDirectoryFlow={useDirectoryFlow}
      renderDirectoryFlow={owner => renderSlot('conversation.hero.workspace.directoryFlow', owner)}
      selectedId={selectedId}
      // Hero / blank session: follow the active row — project trees never list
      // agent homes, and an agent-home session only offers other agent homes.
      listKind="auto"
      seatAgent={seatTitles.agent}
      onPick={onPick}
      onClose={onClose}
    />
  )
}
