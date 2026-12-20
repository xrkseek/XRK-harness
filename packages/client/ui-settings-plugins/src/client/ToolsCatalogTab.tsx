/** Session header Runtime tab: live tool catalog with search, surface chips, groups. */

import { useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import type {
  SessionId,
  SessionToolEntry,
  SessionToolSurface,
  SessionToolsValue,
} from '@xrkseek/client-connection/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@xrkseek/client-ui-slots'
import type { PluginsSettingsLocaleKey } from './locales.ts'
import {
  paintToolsCatalog,
  readChrome,
  rememberToolsCatalog,
  toolsChromeBySession,
  writeChrome,
} from './catalog-session-cache.ts'
import css from './CatalogListTab.module.css'

function surfaceLabel(
  t: (key: PluginsSettingsLocaleKey, params?: Record<string, string>) => string,
  surface: SessionToolSurface,
): string {
  switch (surface) {
    case 'filesystem': return t('toolsSurface_filesystem')
    case 'shell': return t('toolsSurface_shell')
    case 'browser': return t('toolsSurface_browser')
    case 'web': return t('toolsSurface_web')
    case 'mcp': return t('toolsSurface_mcp')
    case 'agent': return t('toolsSurface_agent')
    case 'media': return t('toolsSurface_media')
    case 'settings': return t('toolsSurface_settings')
    case 'ui': return t('toolsSurface_ui')
    case 'system': return t('toolsSurface_system')
    case 'workspace': return t('toolsSurface_workspace')
    default: return t('toolsSurface_other')
  }
}

/** Injected face for the tools catalog tab. */
export interface ToolsCatalogTabInjected {
  currentSessionId: () => string | undefined
  listTools: (
    sessionId: SessionId,
    signal?: AbortSignal,
  ) => Promise<SessionToolsValue>
}

export type ToolsCatalogTabProps =
  PropsLocale<'settings.plugins'>
  & InjectFace<ToolsCatalogTabInjected>
  & Partial<PropsRuntime<'settings.plugins.tab'>>

type ViewState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message?: string }
  | { readonly status: 'ready'; readonly value: SessionToolsValue }

/** Surface chips plus progressive-disclosure filters (on-model / deferred). */
type ToolFilter = 'all' | 'on-model' | 'deferred-pending' | SessionToolSurface

type ToolGroup = {
  readonly key: string
  readonly surface: SessionToolSurface | 'wire'
  readonly label: string
  readonly tools: readonly SessionToolEntry[]
  /** Sum of schemaChars in this group (on-model or parked potential). */
  readonly schemaChars: number
}

const SURFACE_ORDER: readonly SessionToolSurface[] = [
  'filesystem', 'shell', 'browser', 'web', 'agent', 'workspace',
  'media', 'settings', 'ui', 'system', 'mcp', 'other',
]

function toolOnModel(tool: SessionToolEntry): boolean {
  return tool.onModel === true || tool.exposure === 'direct'
}

function schemaCharsOf(tool: SessionToolEntry): number {
  return typeof tool.schemaChars === 'number' ? tool.schemaChars : 0
}

function matchesQuery(tool: SessionToolEntry, query: string): boolean {
  if (!query) return true
  const q = query.toLowerCase()
  return tool.name.toLowerCase().includes(q)
    || tool.description.toLowerCase().includes(q)
    || tool.surface.toLowerCase().includes(q)
    || (tool.mcpServer?.toLowerCase().includes(q) ?? false)
}

function matchesFilter(tool: SessionToolEntry, filter: ToolFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'on-model') return toolOnModel(tool)
  if (filter === 'deferred-pending') {
    return tool.exposure === 'deferred' && !toolOnModel(tool)
  }
  return tool.surface === filter
}

function surfaceRank(s: SessionToolSurface): number {
  const i = SURFACE_ORDER.indexOf(s)
  return i < 0 ? SURFACE_ORDER.length : i
}

function sortToolsInGroup(tools: SessionToolEntry[]): SessionToolEntry[] {
  return tools.toSorted((a, b) => {
    const bySurface = surfaceRank(a.surface) - surfaceRank(b.surface)
    if (bySurface !== 0) return bySurface
    return a.name.localeCompare(b.name)
  })
}

/**
 * Default view groups by progressive-disclosure wire state (on-model vs parked).
 * Surface / MCP filters keep surface buckets.
 */
function groupTools(
  tools: readonly SessionToolEntry[],
  filter: ToolFilter,
  query: string,
  labelSurface: (surface: SessionToolSurface) => string,
  labelMcpServer: (server: string) => string,
  labelMcpOther: string,
  labelOnModel: string,
  labelParked: string,
): readonly ToolGroup[] {
  const filtered = tools.filter((tool) => {
    if (!matchesFilter(tool, filter)) return false
    return matchesQuery(tool, query)
  })

  if (filter === 'all') {
    const onModel: SessionToolEntry[] = []
    const parked: SessionToolEntry[] = []
    for (const tool of filtered) {
      if (toolOnModel(tool)) onModel.push(tool)
      else parked.push(tool)
    }
    const out: ToolGroup[] = []
    if (onModel.length > 0) {
      const sorted = sortToolsInGroup(onModel)
      out.push({
        key: 'wire:on-model',
        surface: 'wire',
        label: labelOnModel,
        tools: sorted,
        schemaChars: sorted.reduce((n, t) => n + schemaCharsOf(t), 0),
      })
    }
    if (parked.length > 0) {
      const sorted = sortToolsInGroup(parked)
      out.push({
        key: 'wire:parked',
        surface: 'wire',
        label: labelParked,
        tools: sorted,
        schemaChars: sorted.reduce((n, t) => n + schemaCharsOf(t), 0),
      })
    }
    return out
  }

  const byKey = new Map<string, {
    surface: SessionToolSurface
    label: string
    tools: SessionToolEntry[]
  }>()
  for (const tool of filtered) {
    const key = tool.surface === 'mcp'
      ? `mcp:${tool.mcpServer?.trim() || '_'}`
      : `surface:${tool.surface}`
    const label = tool.surface === 'mcp'
      ? (tool.mcpServer?.trim()
        ? labelMcpServer(tool.mcpServer.trim())
        : labelMcpOther)
      : labelSurface(tool.surface)
    const bucket = byKey.get(key) ?? { surface: tool.surface, label, tools: [] }
    bucket.tools.push(tool)
    byKey.set(key, bucket)
  }
  return [...byKey.entries()]
    .map(([key, row]) => {
      const sorted = sortToolsInGroup(row.tools)
      return {
        key,
        surface: row.surface,
        label: row.label,
        tools: sorted,
        schemaChars: sorted.reduce((n, t) => n + schemaCharsOf(t), 0),
      }
    })
    .toSorted((a, b) => {
      const bySurface = surfaceRank(a.surface) - surfaceRank(b.surface)
      if (bySurface !== 0) return bySurface
      return a.label.localeCompare(b.label)
    })
}

/** One session's runtime catalog. Remounted per sessionId so chrome cannot bleed. */
function ToolsCatalogSession({
  t,
  sessionId,
  listTools,
}: ToolsCatalogTabProps & { sessionId: string }): ReactNode {
  const searchId = useId()
  const chrome0 = readChrome(toolsChromeBySession, sessionId)
  const painted = paintToolsCatalog(sessionId)
  const cached = painted?.value as SessionToolsValue | undefined
  const [tick, setTick] = useState(0)
  const [query, setQuery] = useState(chrome0.query)
  const [filter, setFilter] = useState<ToolFilter>(chrome0.filter as ToolFilter)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() =>
    new Set(chrome0.expanded.length > 0 ? chrome0.expanded : ['wire:on-model']),
  )
  const [openTool, setOpenTool] = useState<string | null>(chrome0.open)
  const [refreshing, setRefreshing] = useState(painted !== undefined && !painted.owned)
  const [state, setState] = useState<ViewState>(
    cached ? { status: 'ready', value: cached } : { status: 'loading' },
  )

  useEffect(() => {
    writeChrome(toolsChromeBySession, sessionId, {
      query,
      filter,
      expanded: [...expanded],
      open: openTool,
    })
  }, [sessionId, query, filter, expanded, openTool])

  useEffect(() => {
    let current = true
    const abort = new AbortController()
    const had = paintToolsCatalog(sessionId)
    if (had === undefined) setState({ status: 'loading' })
    else setRefreshing(true)
    void listTools(sessionId as SessionId, abort.signal).then(
      (value) => {
        if (!current) return
        rememberToolsCatalog(sessionId, value)
        setState({ status: 'ready', value })
        setRefreshing(false)
      },
      (error: unknown) => {
        if (!current) return
        const cancelled = error instanceof DOMException && error.name === 'AbortError'
        if (cancelled) return
        setRefreshing(false)
        if (paintToolsCatalog(sessionId) !== undefined) return
        setState({
          status: 'error',
          ...(error instanceof Error && error.message
            ? { message: error.message }
            : {}),
        })
      },
    )
    return () => {
      current = false
      abort.abort()
    }
  }, [sessionId, tick, listTools])

  const groups = useMemo(() => {
    if (state.status !== 'ready') return []
    return groupTools(
      state.value.tools,
      filter,
      query.trim(),
      (surface) => surfaceLabel(t, surface),
      (server) => t('toolsGroupMcpServer', { server }),
      t('toolsGroupMcpOther'),
      t('toolsWireOnModel'),
      t('toolsWireParked'),
    )
  }, [state, filter, query, t])

  const surfaceCounts = useMemo(() => {
    const counts = new Map<SessionToolSurface, number>()
    if (state.status !== 'ready') return counts
    for (const tool of state.value.tools) {
      counts.set(tool.surface, (counts.get(tool.surface) ?? 0) + 1)
    }
    return counts
  }, [state])

  const toggleGroup = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  if (state.status === 'loading' || state.status === 'idle') {
    return (
      <div className={css.root}>
        <p className={css.lead}>{t('toolsCatalogLead')}</p>
        <p className={css.status}>{t('catalogLoading')}</p>
      </div>
    )
  }
  if (state.status === 'error') {
    return (
      <div className={css.root}>
        <p className={css.lead}>{t('toolsCatalogLead')}</p>
        <p className={css.status} role="alert">{t('catalogError')}</p>
        {state.message ? <p className={css.errorDetail}>{state.message}</p> : null}
        <button type="button" className={css.retry} onClick={() => setTick((n) => n + 1)}>
          {t('catalogRetry')}
        </button>
      </div>
    )
  }

  const disclosure = state.value.disclosure ?? {
    direct: state.value.tools.filter((tool) => tool.exposure === 'direct').length,
    deferred: state.value.tools.filter((tool) => tool.exposure === 'deferred').length,
    expanded: state.value.tools.filter(
      (tool) => tool.exposure === 'deferred' && toolOnModel(tool),
    ).length,
  }
  const fallbackOnModelChars = state.value.tools
    .filter((tool) => toolOnModel(tool))
    .reduce((n, tool) => n + schemaCharsOf(tool), 0)
  const fallbackParkedChars = state.value.tools
    .filter((tool) => tool.exposure === 'deferred' && !toolOnModel(tool))
    .reduce((n, tool) => n + schemaCharsOf(tool), 0)
  const cost = state.value.contextCost ?? {
    onModelChars: fallbackOnModelChars,
    onModelTokens: Math.ceil(fallbackOnModelChars / 4),
    deferredOffModelChars: fallbackParkedChars,
    deferredOffModelTokens: Math.ceil(fallbackParkedChars / 4),
    deferredNameIndexChars: 0,
    listedChars: state.value.tools.reduce((n, tool) => n + schemaCharsOf(tool), 0),
    onModelBySurface: {},
  }
  const onModelTokens = cost.onModelTokens ?? Math.ceil(cost.onModelChars / 4)
  const parkedTokens = cost.deferredOffModelTokens
    ?? Math.ceil(cost.deferredOffModelChars / 4)
  const onModelCount = disclosure.direct + disclosure.expanded
  const deferredPendingCount = Math.max(0, disclosure.deferred - disclosure.expanded)

  const filters: { id: ToolFilter; label: string; count: number }[] = [
    { id: 'all', label: t('catalogFilterAll'), count: state.value.tools.length },
    { id: 'on-model', label: t('toolsFilterOnModel'), count: onModelCount },
    {
      id: 'deferred-pending',
      label: t('toolsFilterDeferredPending'),
      count: deferredPendingCount,
    },
    ...SURFACE_ORDER
      .filter((surface) => (surfaceCounts.get(surface) ?? 0) > 0)
      .map((surface) => ({
        id: surface as ToolFilter,
        label: surfaceLabel(t, surface),
        count: surfaceCounts.get(surface) ?? 0,
      })),
  ]

  return (
    <div className={clsx(css.root, refreshing && css.rootRefreshing)} aria-busy={refreshing}>
      <p className={css.lead}>{t('toolsCatalogLead')}</p>
      <p className={css.workspace} title={state.value.cwd}>
        {t('catalogWorkspace', { label: state.value.workspaceLabel })}
        <span className={css.workspacePath}>{state.value.cwd}</span>
      </p>

      <ul className={css.costStrip} aria-label={t('toolsTab')}>
        <li className={css.costCell} data-emphasis="live">
          <p className={css.costLabel}>{t('toolsCostOnModel')}</p>
          <p className={css.costValue}>
            {t('toolsCostTok', { n: onModelTokens.toLocaleString() })}
          </p>
          <p className={css.costHint}>
            {t('toolsCostOnModelHint', { chars: cost.onModelChars.toLocaleString() })}
          </p>
        </li>
        <li className={css.costCell}>
          <p className={css.costLabel}>{t('toolsCostParked')}</p>
          <p className={css.costValue}>
            {t('toolsCostParkedValue', { tok: parkedTokens.toLocaleString() })}
          </p>
          <p className={css.costHint}>
            {t('toolsCostParkedHint', {
              chars: cost.deferredOffModelChars.toLocaleString(),
            })}
          </p>
        </li>
        <li className={css.costCell}>
          <p className={css.costLabel}>{t('toolsCostNameIndex')}</p>
          <p className={css.costValue}>
            {t('toolsCostChars', { n: cost.deferredNameIndexChars.toLocaleString() })}
          </p>
          <p className={css.costHint}>{t('toolsCostNameIndexHint')}</p>
        </li>
        <li className={css.costCell}>
          <p className={css.costLabel}>{t('toolsCostExpanded')}</p>
          <p className={css.costValue}>{disclosure.expanded.toLocaleString()}</p>
          <p className={css.costHint}>{t('toolsCostExpandedHint')}</p>
        </li>
      </ul>

      <div className={css.toolbar}>
        <p className={css.meta}>
          {t('toolsCatalogMeta', {
            preset: state.value.agentPreset,
            count: String(state.value.tools.length),
          })}
        </p>
        <button
          type="button"
          className={css.refresh}
          onClick={() => setTick((n) => n + 1)}
          aria-label={t('catalogRefresh')}
        >
          {t('catalogRefresh')}
        </button>
      </div>

      <label className={css.search} htmlFor={searchId}>
        <span className={css.visuallyHidden}>{t('catalogSearch')}</span>
        <input
          id={searchId}
          type="search"
          value={query}
          placeholder={t('catalogSearch')}
          aria-label={t('catalogSearch')}
          onChange={(event) => { setQuery(event.currentTarget.value) }}
        />
      </label>

      <div className={css.filterRow} role="toolbar" aria-label={t('toolsTab')}>
        {filters.map((item) => (
          <button
            key={item.id}
            type="button"
            className={css.filterChip}
            data-active={filter === item.id ? 'true' : undefined}
            aria-pressed={filter === item.id}
            onClick={() => { setFilter(item.id) }}
          >
            {item.label}
            <span className={css.filterCount}>{item.count}</span>
          </button>
        ))}
      </div>

      {groups.length === 0 ? (
        <p className={css.status}>
          {state.value.tools.length === 0 ? t('toolsCatalogEmpty') : t('catalogNoMatch')}
        </p>
      ) : (
        groups.map((group) => {
          const open = expanded.has(group.key)
          return (
            <section
              key={group.key}
              className={css.group}
              data-surface={group.surface}
              data-wire={group.key === 'wire:parked' ? 'parked' : group.key === 'wire:on-model' ? 'on' : undefined}
            >
              <button
                type="button"
                className={css.groupHeader}
                aria-expanded={open}
                onClick={() => { toggleGroup(group.key) }}
              >
                <span className={css.groupChevron} data-open={open ? 'true' : undefined} aria-hidden="true" />
                <span className={css.groupTitleBlock}>
                  <span className={css.groupTitle}>{group.label}</span>
                  <span className={css.groupPath}>
                    {group.key === 'wire:parked' || filter === 'deferred-pending'
                      ? t('toolsSchemaParked', { chars: String(group.schemaChars) })
                      : t('toolsSchemaChars', { chars: String(group.schemaChars) })}
                  </span>
                </span>
                <span className={css.groupCount}>{group.tools.length}</span>
              </button>
              {open ? (
                <ul className={css.list}>
                  {group.tools.map((tool) => {
                    const detailOpen = openTool === tool.name
                    const onWire = toolOnModel(tool)
                    const chars = schemaCharsOf(tool)
                    return (
                      <li
                        key={tool.name}
                        className={css.row}
                        data-open={detailOpen ? 'true' : undefined}
                      >
                        <button
                          type="button"
                          className={css.rowButton}
                          aria-expanded={detailOpen}
                          onClick={() => {
                            setOpenTool((prev) => (prev === tool.name ? null : tool.name))
                          }}
                        >
                          <div className={css.rowHead}>
                            <p className={css.name}>{tool.name}</p>
                            <span className={css.badgeMuted}>{surfaceLabel(t, tool.surface)}</span>
                            {tool.exposure === 'deferred' ? (
                              <span className={css.badge}>
                                {onWire
                                  ? t('toolsExposureExpanded')
                                  : t('toolsExposureDeferred')}
                              </span>
                            ) : null}
                            <span className={css.badgeMuted}>
                              {onWire
                                ? t('toolsSchemaChars', { chars: String(chars) })
                                : t('toolsSchemaParked', { chars: String(chars) })}
                            </span>
                          </div>
                          {tool.description && !detailOpen ? (
                            <p className={css.desc}>{tool.description}</p>
                          ) : null}
                        </button>
                        {detailOpen ? (
                          <pre className={css.body}>{tool.description || t('catalogNoBody')}</pre>
                        ) : null}
                      </li>
                    )
                  })}
                </ul>
              ) : null}
            </section>
          )
        })
      )}
    </div>
  )
}

/** Runtime catalog for the conversation-view session. Each session remounts. */
export function ToolsCatalogTab({
  currentSessionId,
  ...rest
}: ToolsCatalogTabProps): ReactNode {
  const sessionId = currentSessionId()
  if (!sessionId) {
    return (
      <div className={css.root}>
        <p className={css.lead}>{rest.t('toolsCatalogLead')}</p>
        <p className={css.status}>{rest.t('catalogNoSession')}</p>
      </div>
    )
  }
  return (
    <ToolsCatalogSession
      key={sessionId}
      {...rest}
      currentSessionId={currentSessionId}
      sessionId={sessionId}
    />
  )
}
