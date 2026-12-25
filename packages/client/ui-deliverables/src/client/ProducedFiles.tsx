// ProducedFiles: the produced-file row a finished turn ends with. The paths
// come pre-matched by the turn-tail chain from the mutation tools'
// follow-along locations, never from the closing prose. Chip click previews
// through openFile (sidebar plugins may intercept). Native default-app open
// and file-manager reveal reuse host.openPath (reveal flag), bypassing any
// openPath wrap so OS actions stay available.
//
// Chips wrap onto following lines — no "+ N files" fold.

import { useState } from 'react'
import type { HostDescriptionSource } from '@xrkseek/client-connection/client'
import { allowNativeWorkspaceOpen } from '@xrkseek/client-runtime/client'
import { Menu } from '@xrkseek/client-ui-primitives'
import type { InjectFace, PropsLocale } from '@xrkseek/client-ui-slots'
import type { TurnTailOwnerProps } from '@xrkseek/client-ui-conversation/client'
import { basename } from './turn-deliverables.ts'
import type { NS } from './locales.ts'
import css from './ProducedFiles.module.css'

/** Native open / reveal through Face `host.openPath` (not workspaces.openPath wrap). */
export type OpenNativePath = (
  path: string,
  options?: { readonly reveal?: boolean },
) => Promise<void>

/** Registration-side Host capability facts. */
export interface ProducedFilesInjected {
  /** Whether the browser itself is connected over loopback. */
  isLoopback: boolean
  /** Default-app open and file-manager reveal (Host `host.openPath`). */
  openNativePath: OpenNativePath
  /**
   * Workspace-root "Show in folder": Host Explorer by default; when
   * `xrkh-better-sidebar` wraps `workspaces.openPath`, highlights the
   * explorer folder once instead. Absent → `openNativePath('.', { reveal })`.
   */
  showInFolder?: () => Promise<void>
  hooks: {
    /** Current generation's Host description, bound by the slot renderer. */
    hostDescription: HostDescriptionSource
  }
}

/** Matched paths plus the opener, locale, and injected Host capability. */
export type ProducedFilesProps = Pick<TurnTailOwnerProps, 'openFile'> & {
  matched: readonly string[]
  /** Row label (defaults to produced.label). */
  label?: string
  /** data-* marker for tests / e2e (defaults to produced-files-row). */
  rowTestId?: string
  /**
   * When false, omit the row's folder action (Deliverables owns a single
   * stack-level button). Defaults to true for standalone ProducedFiles use.
   */
  showFolderAction?: boolean
} & PropsLocale<typeof NS> & InjectFace<ProducedFilesInjected>

function ProducedFileChip({
  path, openFile, canOpenPath, openNativePath, t,
}: {
  path: string
  openFile: (path: string) => void
  canOpenPath: boolean
  openNativePath: OpenNativePath
  t: ProducedFilesProps['t']
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  return (
    <span className={css.chip}>
      <button
        type="button"
        className={css.file}
        title={path}
        aria-label={t('produced.preview', { name: path })}
        onClick={() => { openFile(path) }}
      >
        {basename(path)}
      </button>
      {canOpenPath && (
        <Menu
          {...(css.menu !== undefined ? { className: css.menu } : {})}
          open={menuOpen}
          portal
          align="end"
          dense
          onClose={() => { setMenuOpen(false) }}
          anchor={(
            <button
              type="button"
              className={css.actions}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label={t('produced.actions', { name: path })}
              onClick={() => { setMenuOpen(value => !value) }}
            >
              ▾
            </button>
          )}
          items={[
            { id: 'open', label: t('produced.defaultApp') },
            { id: 'reveal', label: t('produced.reveal') },
          ]}
          onSelect={(id) => {
            setMenuOpen(false)
            void openNativePath(path, id === 'reveal' ? { reveal: true } : {})
          }}
        />
      )}
    </span>
  )
}

/**
 * Render one turn's produced files as openable chips (wrap, never fold).
 * @param props - selector-matched paths, the chat view's file opener, and the locale seat.
 * @returns The produced-files row.
 */
export function ProducedFiles({
  matched: paths, openFile, isLoopback, openNativePath, useHostDescription, t,
  label, rowTestId = 'produced-files-row',
  showFolderAction = true,
  showInFolder,
}: ProducedFilesProps) {
  const hostCanOpenPath = useHostDescription?.(description => description?.canOpenPath === true) === true
  const canOpenPath = allowNativeWorkspaceOpen(isLoopback, hostCanOpenPath)
  const rowLabel = label ?? t('produced.label')
  const revealFolder = showInFolder
    ?? (async () => { await openNativePath('.', { reveal: true }) })

  if (paths.length === 0) return null

  return (
    <div className={css.root}>
      <span className={css.label}>{rowLabel}</span>
      <div className={css.row} data-produced-files-row data-file-lane={rowTestId}>
        {paths.map(path => (
          <ProducedFileChip
            key={path}
            path={path}
            openFile={openFile}
            canOpenPath={canOpenPath}
            openNativePath={openNativePath}
            t={t}
          />
        ))}
      </div>
      {showFolderAction && canOpenPath && (
        <button
          type="button"
          className={css.showFolder}
          onClick={() => { void revealFolder() }}
        >
          {t('produced.showInFolder')}
        </button>
      )}
    </div>
  )
}
