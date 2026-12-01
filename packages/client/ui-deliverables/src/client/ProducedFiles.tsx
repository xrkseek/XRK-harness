// ProducedFiles: the produced-file row a finished turn ends with. The paths
// come pre-matched by the turn-tail chain from the mutation tools'
// follow-along locations, never from the closing prose. Chip click previews
// through openFile (sidebar plugins may intercept). Native default-app open
// and file-manager reveal reuse host.openPath (reveal flag), bypassing any
// openPath wrap so OS actions stay available.

import { useLayoutEffect, useRef, useState } from 'react'
import type { HostDescriptionSource } from '@xrkseek/client-connection/client'
import { allowNativeWorkspaceOpen } from '@xrkseek/client-runtime/client'
import { Menu } from '@xrkseek/client-ui-primitives'
import type { InjectFace, PropsLocale } from '@xrkseek/client-ui-slots'
import type { TurnTailOwnerProps } from '@xrkseek/client-ui-conversation/client'
import { basename } from './turn-deliverables.ts'
import type { NS } from './locales.ts'
import css from './ProducedFiles.module.css'

/** At most six chips compete for the one-line summary; every other path stays counted. */
const SHOWN_LIMIT = 6

/**
 * Select the largest prefix whose measured chips and exact remainder fit.
 * @param available - usable width of the one-line file lane.
 * @param gap - computed flex gap between adjacent visible items.
 * @param chipWidths - measured widths for the candidate file chips.
 * @param moreWidthsByShown - exact localized remainder width for each shown count.
 * @returns Number of leading chips to render.
 */
export function fitProducedFiles(
  available: number,
  gap: number,
  chipWidths: readonly number[],
  moreWidthsByShown: readonly (number | undefined)[],
): number {
  if (available <= 0) return chipWidths.length
  const prefix = [0]
  let prefixWidth = 0
  for (const width of chipWidths) {
    prefixWidth += width
    prefix.push(prefixWidth)
  }
  let largestFit = 0
  for (const [shown, width] of prefix.entries()) {
    const more = moreWidthsByShown[shown]
    const items = shown + (more === undefined ? 0 : 1)
    const needed = width + (more ?? 0) + Math.max(0, items - 1) * gap
    if (needed <= available) largestFit = shown
  }
  return largestFit
}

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

function moreLabel(t: ProducedFilesProps['t'], count: number): string {
  return count === 1 ? t('produced.moreOne') : t('produced.more', { count: String(count) })
}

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
 * Render one turn's produced files as openable chips.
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
  const limit = Math.min(paths.length, SHOWN_LIMIT)
  const [shownCount, setShownCount] = useState(limit)
  const rowRef = useRef<HTMLDivElement>(null)
  const chipProbes = useRef<Array<HTMLButtonElement | null>>([])
  const moreProbe = useRef<HTMLSpanElement>(null)
  const rowLabel = label ?? t('produced.label')
  const revealFolder = showInFolder
    ?? (async () => { await openNativePath('.', { reveal: true }) })

  useLayoutEffect(() => {
    const row = rowRef.current
    const remainderProbe = moreProbe.current
    /* v8 ignore next -- React attaches both refs before the layout effect runs. */
    if (row === null || remainderProbe === null) return
    const measure = (): void => {
      const styles = getComputedStyle(row)
      const gap = Number.parseFloat(styles.columnGap || styles.gap) || 0
      // React attaches every still-mounted callback ref before layout effects run.
      const activeChipProbes = chipProbes.current.slice(0, limit) as HTMLButtonElement[]
      const chips = activeChipProbes.map(probe => probe.getBoundingClientRect().width)
      const more = Array.from({ length: limit + 1 }, (_, candidate) => {
        if (paths.length === candidate) return undefined
        remainderProbe.textContent = moreLabel(t, paths.length - candidate)
        return remainderProbe.getBoundingClientRect().width
      })
      setShownCount(fitProducedFiles(row.clientWidth, gap, chips, more))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(row)
    for (const probe of [...chipProbes.current, moreProbe.current]) {
      if (probe !== null) observer.observe(probe)
    }
    return () => { observer.disconnect() }
  }, [limit, paths, t])

  if (paths.length === 0) return null

  const visibleCount = Math.min(shownCount, limit)
  const shown = paths.slice(0, visibleCount)
  const hidden = paths.length - shown.length
  return (
    <div className={css.root}>
      <span className={css.label}>{rowLabel}</span>
      <div ref={rowRef} className={css.row} data-produced-files-row data-file-lane={rowTestId}>
        {shown.map(path => (
          <ProducedFileChip
            key={path}
            path={path}
            openFile={openFile}
            canOpenPath={canOpenPath}
            openNativePath={openNativePath}
            t={t}
          />
        ))}
        {hidden > 0 && <span className={css.more}>{moreLabel(t, hidden)}</span>}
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
      <div className={css.measure} aria-hidden="true">
        {paths.slice(0, limit).map((path, index) => (
          <button
            key={path}
            ref={(node) => { chipProbes.current[index] = node }}
            type="button"
            tabIndex={-1}
            className={`${css.file} ${css.probe}`}
          >
            {basename(path)}
          </button>
        ))}
        <span ref={moreProbe} className={`${css.more} ${css.probe}`} />
      </div>
    </div>
  )
}
