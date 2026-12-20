/**
 * Manager tool allow|deny picker — company (干员) vs general (外包) catalogs.
 * MCP rows are general + default-mount (not carved into allow-list diffs).
 */
import { useEffect, useMemo, useState } from 'react'
import type { SessionId } from '@xrkseek/client-runtime/client'
import type { WorkspaceBrowserProps } from './contract/slots.ts'
import css from './AssignableToolsPicker.module.css'

type Translate = WorkspaceBrowserProps['t']
type CatalogRow = {
  readonly name: string
  readonly description: string
  readonly surface: string
  readonly group: 'preset' | 'mcp'
  readonly assignLocale: 'company' | 'general'
}

export type AssignableToolsLocaleFilter = 'company' | 'outsource'

const SURFACE_ORDER = [
  'filesystem',
  'shell',
  'web',
  'browser',
  'media',
  'system',
  'ui',
  'agent',
  'workspace',
  'settings',
  'mcp',
  'other',
] as const

function isConfigMountName(name: string): boolean {
  const key = name.toLowerCase()
  if (key.startsWith('mcp__') || key.startsWith('a2a_') || key.startsWith('example_')) {
    return true
  }
  return [
    'tool_search',
    'image_generate',
    'video_generate',
    'video_analyze',
    'memory',
    'cronjob',
  ].includes(key)
}

function filterCatalog(
  rows: readonly CatalogRow[],
  locale: AssignableToolsLocaleFilter,
): { readonly carve: CatalogRow[]; readonly mounts: CatalogRow[] } {
  const want = locale === 'outsource'
    ? (r: CatalogRow) => r.assignLocale === 'general'
    : () => true
  const carve: CatalogRow[] = []
  const mounts: CatalogRow[] = []
  for (const row of rows) {
    if (!want(row)) continue
    if (row.group === 'mcp' || isConfigMountName(row.name)) {
      mounts.push(row)
    } else {
      carve.push(row)
    }
  }
  const bySurface = (a: CatalogRow, b: CatalogRow) => {
    const ia = SURFACE_ORDER.indexOf(a.surface as typeof SURFACE_ORDER[number])
    const ib = SURFACE_ORDER.indexOf(b.surface as typeof SURFACE_ORDER[number])
    const sa = ia === -1 ? 99 : ia
    const sb = ib === -1 ? 99 : ib
    if (sa !== sb) return sa - sb
    return a.name.localeCompare(b.name)
  }
  carve.sort(bySurface)
  mounts.sort(bySurface)
  return { carve, mounts }
}

export function AssignableToolsPicker({
  locale,
  sessionId,
  listSessionTools,
  selectedNames,
  onChange,
  disabled,
  t,
}: {
  locale: AssignableToolsLocaleFilter
  sessionId: SessionId | undefined
  listSessionTools?: WorkspaceBrowserProps['listSessionTools']
  selectedNames: readonly string[]
  onChange: (names: string[]) => void
  disabled?: boolean
  t: Translate
}) {
  const [catalog, setCatalog] = useState<readonly CatalogRow[]>([])
  const [loading, setLoading] = useState(false)
  const [query, setQuery] = useState('')
  const [surface, setSurface] = useState<string>('all')
  const [open, setOpen] = useState(true)

  useEffect(() => {
    if (!listSessionTools || sessionId === undefined) {
      setCatalog([])
      return
    }
    let cancelled = false
    setLoading(true)
    void listSessionTools(sessionId).then(
      (value) => {
        if (cancelled) return
        setCatalog(value.tools)
        setLoading(false)
      },
      () => {
        if (cancelled) return
        setCatalog([])
        setLoading(false)
      },
    )
    return () => { cancelled = true }
  }, [listSessionTools, sessionId])

  const { carve, mounts } = useMemo(
    () => filterCatalog(catalog, locale),
    [catalog, locale],
  )

  const selected = useMemo(
    () => new Set(selectedNames.map((n) => n.trim().toLowerCase()).filter(Boolean)),
    [selectedNames],
  )

  const surfaces = useMemo(() => {
    const set = new Set(carve.map((r) => r.surface))
    return SURFACE_ORDER.filter((s) => set.has(s))
  }, [carve])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return carve.filter((row) => {
      if (surface !== 'all' && row.surface !== surface) return false
      if (!q) return true
      return (
        row.name.toLowerCase().includes(q)
        || row.description.toLowerCase().includes(q)
      )
    })
  }, [carve, query, surface])

  const toggle = (name: string) => {
    const key = name.toLowerCase()
    const next = new Set(selected)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    onChange([...next].sort())
  }

  const selectVisible = () => {
    const next = new Set(selected)
    for (const row of visible) next.add(row.name.toLowerCase())
    onChange([...next].sort())
  }

  const clear = () => { onChange([]) }

  return (
    <div className={css.root}>
      <div className={css.head}>
        <button
          type="button"
          className={css.toggle}
          disabled={disabled}
          aria-expanded={open}
          onClick={() => { setOpen((v) => !v) }}
        >
          {open
            ? t('channel.panel.hideTools')
            : t('channel.panel.customizeTools')}
        </button>
        <span className={css.count}>
          {t('channel.panel.selected', { n: selected.size })}
        </span>
      </div>
      <p className={css.hint}>
        {locale === 'outsource'
          ? t('team.toolsLocale.outsource')
          : t('team.toolsLocale.company')}
      </p>
      {open ? (
        <div className={css.body}>
          {loading ? (
            <p className={css.hint}>{t('channel.panel.loading')}</p>
          ) : carve.length === 0 && mounts.length === 0 ? (
            <p className={css.hint}>{t('channel.panel.emptyCatalog')}</p>
          ) : (
            <>
              <div className={css.toolbar}>
                <input
                  className={css.search}
                  value={query}
                  placeholder={t('channel.panel.search')}
                  disabled={disabled}
                  onChange={(e) => { setQuery(e.target.value) }}
                  aria-label={t('channel.panel.search')}
                />
                <div className={css.actions}>
                  <button
                    type="button"
                    className={css.ghost}
                    disabled={disabled || visible.length === 0}
                    onClick={selectVisible}
                  >
                    {t('channel.panel.selectVisible')}
                  </button>
                  <button
                    type="button"
                    className={css.ghost}
                    disabled={disabled || selected.size === 0}
                    onClick={clear}
                  >
                    {t('channel.panel.clear')}
                  </button>
                </div>
              </div>
              {surfaces.length > 1 ? (
                <div className={css.surfaces} role="group" aria-label={t('channel.panel.surfaces')}>
                  <button
                    type="button"
                    className={surface === 'all' ? css.chipOn : css.chip}
                    disabled={disabled}
                    onClick={() => { setSurface('all') }}
                  >
                    {t('channel.panel.surfaceAll')}
                  </button>
                  {surfaces.map((id) => (
                    <button
                      key={id}
                      type="button"
                      className={surface === id ? css.chipOn : css.chip}
                      disabled={disabled}
                      onClick={() => { setSurface(id) }}
                    >
                      {id}
                    </button>
                  ))}
                </div>
              ) : null}
              <ul className={css.list} role="listbox" aria-label={t('channel.panel.tools')}>
                {visible.map((row) => {
                  const on = selected.has(row.name.toLowerCase())
                  return (
                    <li key={row.name}>
                      <label className={on ? css.rowOn : css.row}>
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={disabled}
                          onChange={() => { toggle(row.name) }}
                        />
                        <span className={css.name}>{row.name}</span>
                        <span className={css.surface}>{row.surface}</span>
                        {row.assignLocale === 'company' ? (
                          <span className={css.badge}>{t('team.toolsLocale.badgeCompany')}</span>
                        ) : null}
                      </label>
                    </li>
                  )
                })}
              </ul>
              {mounts.length > 0 ? (
                <div className={css.mounts}>
                  <p className={css.mountTitle}>{t('team.toolsLocale.mcpDefault')}</p>
                  <p className={css.hint}>{t('team.toolsLocale.mcpHint')}</p>
                  <ul className={css.mountList}>
                    {mounts.slice(0, 24).map((row) => (
                      <li key={row.name} className={css.mountRow}>
                        <span className={css.name}>{row.name}</span>
                        <span className={css.surface}>
                          {row.group === 'mcp' ? 'mcp' : row.surface}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className={css.hint}>{t('team.toolsLocale.mcpEmpty')}</p>
              )}
            </>
          )}
        </div>
      ) : null}
    </div>
  )
}
