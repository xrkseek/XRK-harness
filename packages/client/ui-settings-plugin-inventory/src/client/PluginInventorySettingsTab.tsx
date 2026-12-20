import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { PluginEntryId, PluginInventorySnapshot } from '@xrkseek/xrk-api-remotes/client'
import {
  Button,
  IconBrowseOutlineRegular,
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  IconEllipsisOutlineRegular,
  IconEnhanceOutlineRegular,
  IconSearchOutlineRegular,
  IconSettingsOutlineRegular,
  Menu,
  Modal,
  StateDot,
  Switch,
  TerminalBlock,
  Toast,
} from '@xrkseek/client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@xrkseek/client-ui-slots'
import type { PluginInventoryLocaleKey } from './locales.ts'
import {
  clearPluginInstallSettledUi,
  formatPluginAddCommand,
  getPluginInstallUiSnapshot,
  markPluginClientRefreshHint,
  runPluginCliMutateUi,
  runPluginInstallUi,
  setPluginInstallUiError,
  subscribePluginInstallUi,
  type PluginInstallLog,
} from './plugin-install-ui-session.ts'
import {
  canOfferPluginUpdate,
  classifyPluginSource,
  isPhoneGuestEngineEntry,
  shouldShowPluginUpdateBadge,
  type PluginSourceClass,
} from './plugin-source.ts'
import css from './PluginInventorySettingsTab.module.css'

export type { PluginInstallLog } from './plugin-install-ui-session.ts'

/** npm registry preset for the Manager install row (persisted in localStorage). */
export type InstallRegistryChoice = 'default' | 'npm' | 'npmmirror' | 'custom'

const REGISTRY_STORAGE_KEY = 'xrk.pluginInstall.registry'
const REGISTRY_CUSTOM_STORAGE_KEY = 'xrk.pluginInstall.registryCustom'
const PROXY_STORAGE_KEY = 'xrk.pluginInstall.proxy'

const REGISTRY_URLS = {
  npm: 'https://registry.npmjs.org/',
  npmmirror: 'https://registry.npmmirror.com/',
} as const

/** One-click install chips under the Manager install row. */
const RECOMMENDED_PLUGINS: readonly {
  readonly spec: string
  readonly hintKey: PluginInventoryLocaleKey
}[] = [
  { spec: 'xrkh-better-sidebar', hintKey: 'installRecommendedHint' },
  { spec: 'xrkh-better-sidebar-plugin-office', hintKey: 'installRecommendedOfficeHint' },
  { spec: '@xrkseek/dsh-compat', hintKey: 'installRecommendedCompatHint' },
]

/** One row from `pluginInventory.checkUpdates`. */
export type PluginUpdateProbeRow = {
  readonly entryId: PluginEntryId | string
  readonly installed?: string
  readonly latest?: string
  readonly updateAvailable: boolean
  readonly checkFailed?: boolean
  readonly sourceClass: 'engine' | 'local' | 'registry' | 'vcs'
}

/** Host probe snapshot for Settings badges. */
export type PluginUpdateProbeSnapshot = {
  readonly status: 'idle' | 'checking' | 'ready' | 'error'
  readonly updates: readonly PluginUpdateProbeRow[]
  readonly checkedAt?: number
  readonly error?: string
}

/** Registration-side Remote face used by the section. */
export interface PluginInventorySettingsTabInjected {
  /** Read a current Host inventory snapshot. */
  list: () => Promise<PluginInventorySnapshot>
  /** Soft-disable / re-enable a managed plugin. */
  setEnabled: (entryId: PluginEntryId, enabled: boolean) => Promise<void>
  /** Remove a managed plugin from the CLI inventory. */
  remove: (entryId: PluginEntryId) => Promise<void>
  /** Reinstall / bump a managed plugin from its install source. */
  update: (
    entryId: PluginEntryId,
    requestId?: string,
    registry?: string,
    proxy?: string,
  ) => Promise<PluginInstallLog | undefined>
  /** Remount a managed process plugin from disk without reinstalling. */
  reload: (entryId: PluginEntryId) => Promise<void>
  /** Open the managed plugin install folder in the OS. */
  open: (entryId: PluginEntryId) => Promise<void>
  /**
   * Install by CLI-compatible spec (`name`, `name@version`, path, `github:…`).
   * Optional `registry` → `xrkh plugin add --registry`.
   * Optional `requestId` correlates live `plugin-inventory/install-log` chunks.
   * Optional `proxy` → `xrkh plugin add --proxy` (this pack only).
   */
  install: (
    spec: string,
    registry?: string,
    requestId?: string,
    proxy?: string,
  ) => Promise<PluginInstallLog>
  /**
   * Subscribe to live install stdout/stderr for one requestId.
   * Absent in tests that only exercise settled logs.
   */
  subscribeInstallLog?: (
    requestId: string,
    onText: (text: string) => void,
  ) => () => void
  /**
   * Host `plugin-inventory/updates-changed` — warm / force / post-mutate probe
   * settled. Pull warm cache (no second npm view). Absent in unit stubs.
   */
  subscribeUpdatesChanged?: (onChanged: () => void) => () => void
  /**
   * Host refreshed live overlay boot — refresh inventory list.
   * Soft remount runs at plugin apply() lifetime (not here).
   * Absent in unit stubs.
   */
  subscribeBootChanged?: (onChanged: () => void) => () => void
  /**
   * Host update probe (warm cache after listen). `force` re-runs npm view.
   * Pass the same Settings install-row `registry` / `proxy` as `plugin add`
   * so Desktop / Web / Mobile hit one mirror.
   * Absent in unit tests that stub inventory only.
   */
  checkUpdates?: (
    entryIds?: readonly PluginEntryId[],
    force?: boolean,
    registry?: string,
    proxy?: string,
  ) => Promise<PluginUpdateProbeSnapshot>
}

function readStoredRegistry(): {
  choice: InstallRegistryChoice
  custom: string
} {
  try {
    const raw = globalThis.localStorage?.getItem(REGISTRY_STORAGE_KEY)
    const custom = globalThis.localStorage?.getItem(REGISTRY_CUSTOM_STORAGE_KEY) ?? ''
    if (raw === 'npm' || raw === 'npmmirror' || raw === 'custom' || raw === 'default') {
      return { choice: raw, custom }
    }
    return { choice: 'default', custom }
  } catch {
    return { choice: 'default', custom: '' }
  }
}

function persistRegistry(choice: InstallRegistryChoice, custom: string): void {
  try {
    globalThis.localStorage?.setItem(REGISTRY_STORAGE_KEY, choice)
    globalThis.localStorage?.setItem(REGISTRY_CUSTOM_STORAGE_KEY, custom)
  } catch {
    /* private mode / no storage */
  }
}

function readStoredProxy(): string {
  try {
    return globalThis.localStorage?.getItem(PROXY_STORAGE_KEY) ?? ''
  } catch {
    return ''
  }
}

function persistProxy(proxy: string): void {
  try {
    const trimmed = proxy.trim()
    if (trimmed.length === 0) globalThis.localStorage?.removeItem(PROXY_STORAGE_KEY)
    else globalThis.localStorage?.setItem(PROXY_STORAGE_KEY, trimmed)
  } catch {
    /* private mode / no storage */
  }
}

/** Resolve the URL passed to Face install, or undefined for npm's configured default. */
function resolveInstallRegistry(
  choice: InstallRegistryChoice,
  custom: string,
): string | undefined {
  if (choice === 'npm') return REGISTRY_URLS.npm
  if (choice === 'npmmirror') return REGISTRY_URLS.npmmirror
  if (choice === 'custom') {
    const url = custom.trim()
    return url.length > 0 ? url : undefined
  }
  return undefined
}

function kindArtwork(
  kind: PluginInventorySnapshot['entries'][number]['kind'] | undefined,
): { readonly Icon: typeof IconBrowseOutlineRegular; readonly labelKey: PluginInventoryLocaleKey } {
  if (kind === 'client') return { Icon: IconBrowseOutlineRegular, labelKey: 'artworkClient' }
  if (kind === 'process') return { Icon: IconSettingsOutlineRegular, labelKey: 'artworkProcess' }
  if (kind === 'both') return { Icon: IconEnhanceOutlineRegular, labelKey: 'artworkBoth' }
  return { Icon: IconEnhanceOutlineRegular, labelKey: 'artworkDefault' }
}

/** Reload the product shell so client halves remount (Desktop chrome or location). */
function refreshClientHalf(): void {
  const bridge = (globalThis as {
    xrkDesktop?: { window?: { reload?: () => Promise<void> } }
  }).xrkDesktop?.window
  if (bridge?.reload !== undefined) {
    void bridge.reload()
    return
  }
  globalThis.location?.reload()
}

type PluginInventoryEntry = PluginInventorySnapshot['entries'][number]
type AgentPresetGroup = NonNullable<PluginInventorySnapshot['agentPresets']>[number]
type AgentPresetRow = AgentPresetGroup['rows'][number]
type PluginFiberPhase = PluginInventoryEntry['fiberPhase']
type CatalogFilter = 'all' | 'custom' | 'disabled'

/** Full component props assembled by the Settings slot renderer. */
export type PluginInventorySettingsTabProps =
  PropsRuntime<'settings.plugins.tab'>
  & PropsLocale<'settings.pluginInventory'>
  & InjectFace<PluginInventorySettingsTabInjected>

type ViewState =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | { readonly status: 'ready'; readonly snapshot: PluginInventorySnapshot }

const INVENTORY_CACHE_KEY = 'xrk.plugin-inventory.v1'
let inventoryMemory: PluginInventorySnapshot | undefined

/** Clear the in-memory / session inventory cache between client tests. */
export function resetPluginInventoryCacheForTests(): void {
  inventoryMemory = undefined
  try {
    sessionStorage.removeItem(INVENTORY_CACHE_KEY)
  } catch {
    /* jsdom / private mode */
  }
}

function readInventoryCache(): PluginInventorySnapshot | undefined {
  if (inventoryMemory !== undefined) return inventoryMemory
  try {
    const raw = sessionStorage.getItem(INVENTORY_CACHE_KEY)
    if (raw === null) return undefined
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || !('entries' in parsed)) return undefined
    if (!Array.isArray((parsed as PluginInventorySnapshot).entries)) return undefined
    inventoryMemory = parsed as PluginInventorySnapshot
    return inventoryMemory
  } catch {
    return undefined
  }
}

function writeInventoryCache(snapshot: PluginInventorySnapshot): void {
  inventoryMemory = snapshot
  try { sessionStorage.setItem(INVENTORY_CACHE_KEY, JSON.stringify(snapshot)) } catch { /* quota / private */ }
}

const PHASE_KEYS = {
  pending: 'pending',
  loading: 'loadingPhase',
  active: 'active',
  failed: 'failed',
  unloading: 'unloading',
} satisfies Record<Exclude<PluginFiberPhase, null>, PluginInventoryLocaleKey>

/** Localized accessible label for one root Fiber phase. */
function phaseLabel(
  phase: PluginFiberPhase,
  t: PluginInventorySettingsTabProps['t'],
): string {
  return phase === null ? t('unobserved') : t(PHASE_KEYS[phase])
}

/** MCP rows reuse fiberPhase slots with connection-oriented copy. */
function mcpPhaseLabel(
  phase: PluginFiberPhase,
  t: PluginInventorySettingsTabProps['t'],
): string {
  if (phase === 'loading') return t('mcpConnecting')
  if (phase === 'active') return t('mcpConnected')
  if (phase === 'failed') return t('mcpGaveUp')
  return t('mcpParked')
}

/** Compact a module specifier without guessing whether its Loader id was generated. */
function moduleShortName(moduleName: string): string {
  const unscoped = moduleName.startsWith('@') ? moduleName.slice(moduleName.indexOf('/') + 1) : moduleName
  return unscoped
    .replace(/^mcp:/, '')
    .replace(/^cordis:/, '')
    .replace(/^cordis-plugin-/, '')
    .replace(/^dsh-(?:host-|client-)?/, '')
    .replace(/^client-/, '')
    .replace(/^xrk-/, '')
    .replace(/^xrkh-/, '')
}

/** Whether an inventory row matches the local catalog query. */
function matches(entry: PluginInventoryEntry, normalizedQuery: string): boolean {
  if (normalizedQuery.length === 0) return true
  // Include the Settings card title (`moduleShortName`) so users can search the
  // label they see, not only the raw npm/module specifier.
  return [
    entry.moduleName,
    moduleShortName(entry.moduleName),
    entry.entryId,
    entry.version,
    entry.kind,
    entry.source,
  ]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .some(value => value.toLocaleLowerCase().includes(normalizedQuery))
}

function matchesFilter(entry: PluginInventoryEntry, filter: CatalogFilter): boolean {
  if (filter === 'custom') return entry.managed === true
  if (filter === 'disabled') return entry.enabled === false
  return true
}

/** Roster row when the preset switcher has no explicit choice. */
function fallbackPreset(presets: readonly AgentPresetGroup[]): AgentPresetGroup | undefined {
  return presets.find(preset => preset.isDefault) ?? presets[0]
}

/** Switcher label for one agent-preset group. */
function presetLabel(
  preset: AgentPresetGroup,
  t: PluginInventorySettingsTabProps['t'],
): string {
  const name = preset.name ?? preset.id
  if (preset.broken !== undefined) return t('presetOptionBroken', { name })
  if (preset.isDefault) return t('presetOptionDefault', { name })
  return name
}

/** Display title for a composition:* capability row. */
function compositionTitle(moduleName: string): string {
  return moduleName.replace(/^composition:/, '')
}

/** Whether a composition row matches the catalog search. */
function matchesPresetRow(row: AgentPresetRow, normalizedQuery: string): boolean {
  if (normalizedQuery.length === 0) return true
  return [row.moduleName, compositionTitle(row.moduleName), row.condition]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .some(value => value.toLocaleLowerCase().includes(normalizedQuery))
}

/** Configuration tag for a composition row (boolean or conditional). */
function presetEnabledLabel(
  enabled: AgentPresetRow['enabled'],
  t: PluginInventorySettingsTabProps['t'],
): string {
  if (enabled === 'conditional') return t('conditionalTag')
  return t(enabled ? 'enabledTag' : 'disabledTag')
}

const PHONE_RUNTIME_CARD_ID = '__xrk-phone-runtime__' as PluginEntryId

/** Render the Host plugin inventory (managed plugins pin first on the server). */
export function PluginInventorySettingsTab({
  list,
  setEnabled,
  remove,
  update,
  reload,
  open: openFolder,
  install,
  subscribeInstallLog,
  subscribeUpdatesChanged,
  subscribeBootChanged,
  checkUpdates,
  t,
}: PluginInventorySettingsTabProps): ReactNode {
  const catalogId = useId()
  const rootRef = useRef<HTMLDivElement | null>(null)
  const toastSeq = useRef(0)
  const [request, setRequest] = useState(0)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<CatalogFilter>('all')
  const [chosenPreset, setChosenPreset] = useState<string | null>(null)
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [presetOpen, setPresetOpen] = useState(true)
  const [globalOpen, setGlobalOpen] = useState(true)
  const [expanded, setExpanded] = useState<PluginInventoryEntry['entryId'] | null>(null)
  const [state, setState] = useState<ViewState>(() => {
    const cached = readInventoryCache()
    return cached === undefined ? { status: 'loading' } : { status: 'ready', snapshot: cached }
  })
  const [refreshing, setRefreshing] = useState(false)
  const [busyId, setBusyId] = useState<PluginInventoryEntry['entryId'] | null>(null)
  const [removeTarget, setRemoveTarget] = useState<PluginInventoryEntry | null>(null)
  const [menuEntryId, setMenuEntryId] = useState<PluginInventoryEntry['entryId'] | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [toast, setToast] = useState<{ seq: number; text: string } | null>(null)
  const [updateProbe, setUpdateProbe] = useState<PluginUpdateProbeSnapshot | null>(null)
  const [updateCheckBusy, setUpdateCheckBusy] = useState(false)
  const [installSpec, setInstallSpec] = useState('')
  const [installGuideOpen, setInstallGuideOpen] = useState(false)
  const installUi = useSyncExternalStore(
    subscribePluginInstallUi,
    getPluginInstallUiSnapshot,
    getPluginInstallUiSnapshot,
  )
  const {
    busy: installBusy,
    error: installError,
    success: installSuccess,
    clientRefreshHint,
    clientRefreshKind,
    log: installLog,
    activeSpec,
    okSpec,
    kind: mutateKind,
  } = installUi
  const storedRegistry = useMemo(() => readStoredRegistry(), [])
  const [registryChoice, setRegistryChoice] = useState<InstallRegistryChoice>(storedRegistry.choice)
  const [registryCustom, setRegistryCustom] = useState(storedRegistry.custom)
  const [registryMenuOpen, setRegistryMenuOpen] = useState(false)
  const [installProxy, setInstallProxy] = useState(() => readStoredProxy())

  const installExamples = [
    {
      title: t('installGuidePackageTitle'),
      example: t('installGuidePackageExample'),
      hint: t('installGuidePackageHint'),
    },
    {
      title: t('installGuideGitTitle'),
      example: t('installGuideGitExample'),
      hint: t('installGuideGitHint'),
    },
    {
      title: t('installGuidePathTitle'),
      example: t('installGuidePathExample'),
      hint: t('installGuidePathHint'),
    },
  ] as const

  useEffect(() => {
    let current = true
    const had = readInventoryCache()
    if (had === undefined) setState({ status: 'loading' })
    else setRefreshing(true)
    void Promise.resolve().then(() => list()).then(
      (snapshot) => {
        if (!current) return
        writeInventoryCache(snapshot)
        setState({ status: 'ready', snapshot })
        setRefreshing(false)
      },
      () => {
        if (!current) return
        setRefreshing(false)
        if (readInventoryCache() !== undefined) return
        setState({ status: 'error' })
      },
    )
    return () => { current = false }
  }, [list, request])

  const installNet = useMemo(() => {
    const registry = resolveInstallRegistry(registryChoice, registryCustom)
    const proxy = installProxy.trim()
    return {
      ...(registry !== undefined ? { registry } : {}),
      ...(proxy.length > 0 ? { proxy } : {}),
    }
  }, [registryChoice, registryCustom, installProxy])

  // Pull Host warm probe (or start one). Poll while status is checking so
  // opening Settings mid-probe shows a spinner, then badges when ready.
  // Re-pull when Settings mirror changes so badges match install/update.
  // `plugin-inventory/updates-changed` also pulls warm cache (post-mutate /
  // warm settle on Desktop host SSE / Web host WS — no second force view).
  useEffect(() => {
    if (!checkUpdates || state.status !== 'ready') return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const pull = async (force: boolean): Promise<void> => {
      try {
        const snap = await checkUpdates(
          undefined,
          force,
          installNet.registry,
          installNet.proxy,
        )
        if (cancelled) return
        setUpdateProbe(snap)
        if (snap.status === 'checking' || snap.status === 'idle') {
          timer = setTimeout(() => { void pull(false) }, 900)
        }
      } catch {
        if (cancelled) return
        setUpdateProbe({ status: 'error', updates: [] })
      }
    }
    void pull(false)
    const unsub = subscribeUpdatesChanged?.(() => {
      void pull(false)
    })
    return () => {
      cancelled = true
      if (timer !== undefined) clearTimeout(timer)
      unsub?.()
    }
  }, [
    checkUpdates,
    subscribeUpdatesChanged,
    state,
    installNet.registry,
    installNet.proxy,
  ])

  // Soft remount runs at apply() lifetime; tab only refreshes the list.
  useEffect(() => {
    const unsub = subscribeBootChanged?.(() => {
      setRequest((value) => value + 1)
    })
    return () => {
      unsub?.()
    }
  }, [subscribeBootChanged])

  const updateById = useMemo(() => {
    const map = new Map<string, PluginUpdateProbeRow>()
    for (const row of updateProbe?.updates ?? []) map.set(String(row.entryId), row)
    return map
  }, [updateProbe])

  const probeChecking = updateProbe?.status === 'checking'
    || updateProbe?.status === 'idle'
    || (updateProbe === null && checkUpdates !== undefined)

  const normalizedQuery = query.trim().toLocaleLowerCase()
  const presets = state.status === 'ready' ? (state.snapshot.agentPresets ?? []) : []
  const selectedPreset = presets.find(preset => preset.id === chosenPreset) ?? fallbackPreset(presets)
  const selectedPresetRows = useMemo(
    () => (selectedPreset?.rows ?? []).filter(row => matchesPresetRow(row, normalizedQuery)),
    [normalizedQuery, selectedPreset],
  )
  const otherPresetMatches = useMemo(
    () => presets.filter(preset =>
      preset.id !== selectedPreset?.id
      && preset.rows.some(row => matchesPresetRow(row, normalizedQuery)),
    ),
    [normalizedQuery, presets, selectedPreset],
  )
  const filteredEntries = useMemo(
    () => state.status === 'ready'
      ? state.snapshot.entries.filter(
        entry => matchesFilter(entry, filter) && matches(entry, normalizedQuery),
      )
      : [],
    [filter, normalizedQuery, state],
  )

  useEffect(() => {
    if (expanded === null) return
    if (expanded === PHONE_RUNTIME_CARD_ID) {
      if (!filteredEntries.some((entry) => isPhoneGuestEngineEntry(entry))) {
        setExpanded(null)
      }
      return
    }
    if (!filteredEntries.some((entry) => entry.entryId === expanded)) {
      setExpanded(null)
    }
  }, [expanded, filteredEntries])

  useEffect(() => {
    if (state.status !== 'ready') return
    if (state.snapshot.entries.some(entry => entry.needsRestart === true)) {
      markPluginClientRefreshHint()
    }
  }, [state])

  const retry = (): void => {
    setActionError(null)
    setRequest(value => value + 1)
  }

  const showToast = (text: string): void => {
    toastSeq.current += 1
    setToast({ seq: toastSeq.current, text })
  }

  const runCheckUpdates = async (
    entryId?: PluginInventoryEntry['entryId'],
  ): Promise<void> => {
    if (!checkUpdates || updateCheckBusy) return
    setUpdateCheckBusy(true)
    setActionError(null)
    try {
      persistRegistry(registryChoice, registryCustom)
      persistProxy(installProxy)
      const snap = await checkUpdates(
        entryId !== undefined ? [entryId] : undefined,
        true,
        installNet.registry,
        installNet.proxy,
      )
      setUpdateProbe(snap)
      if (snap.status === 'error') {
        setActionError(snap.error?.trim() || t('checkUpdatesFailed'))
      } else {
        showToast(t('checkUpdatesDone'))
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t('checkUpdatesFailed'))
    } finally {
      setUpdateCheckBusy(false)
    }
  }

  // Toast + inventory refresh on busy→ok while this mount is alive (including
  // remount mid-install / mid-update). Settled-while-closed still shows
  // TerminalBlock / refresh hint from the durable session without replaying toast.
  // Badge refresh prefers Host `plugin-inventory/updates-changed` (post-mutate
  // re-probe). Warm pull here covers shells that miss the event mid-unmount.
  const wasInstallBusy = useRef(installBusy)
  useEffect(() => {
    const finishedOk = wasInstallBusy.current && !installBusy && installSuccess
    wasInstallBusy.current = installBusy
    if (!finishedOk) return
    if (mutateKind === 'update') {
      if (okSpec.length > 0) showToast(t('toastUpdated', { name: okSpec }))
    } else {
      setInstallSpec('')
      if (okSpec.length > 0) showToast(t('toastInstalled', { name: okSpec }))
    }
    setRequest(value => value + 1)
    if (checkUpdates) {
      void checkUpdates(undefined, false, installNet.registry, installNet.proxy)
        .then((snap) => { setUpdateProbe(snap) })
        .catch(() => { /* badge refresh is best-effort */ })
    }
  }, [
    installBusy,
    installSuccess,
    mutateKind,
    okSpec,
    t,
    checkUpdates,
    installNet.registry,
    installNet.proxy,
  ])

  // Bring the live TerminalBlock into view when a CLI mutate starts.
  useEffect(() => {
    if (!installBusy) return
    const logEl = rootRef.current?.querySelector('[data-install-log]')
    logEl?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [installBusy])

  /** Paint managed enable flips before Host RTT — Switch is controlled by list. */
  const patchEntryEnabled = (entryId: PluginInventoryEntry['entryId'], enabled: boolean): void => {
    setState((prev) => {
      if (prev.status !== 'ready') return prev
      const entries = prev.snapshot.entries
      const index = entries.findIndex((row) => row.entryId === entryId)
      if (index < 0 || entries[index]!.enabled === enabled) return prev
      const nextEntries = entries.slice()
      nextEntries[index] = { ...entries[index]!, enabled }
      const snapshot = { ...prev.snapshot, entries: nextEntries }
      writeInventoryCache(snapshot)
      return { status: 'ready', snapshot }
    })
  }

  const runManaged = async (
    entryId: PluginInventoryEntry['entryId'],
    action: () => Promise<void>,
    options: { refresh?: boolean; notice?: string; clientRefresh?: boolean } = {},
  ): Promise<void> => {
    setBusyId(entryId)
    setActionError(null)
    try {
      await action()
      setRemoveTarget(null)
      setMenuEntryId(null)
      if (options.notice !== undefined) showToast(options.notice)
      if (options.clientRefresh === true) markPluginClientRefreshHint()
      if (options.refresh !== false) {
        setRequest(value => value + 1)
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t('actionFailed'))
    } finally {
      setBusyId(null)
    }
  }

  const runSetEnabled = async (
    entry: PluginInventoryEntry,
    next: boolean,
  ): Promise<void> => {
    const prior = entry.enabled
    const name = moduleShortName(entry.moduleName)
    patchEntryEnabled(entry.entryId, next)
    setBusyId(entry.entryId)
    setActionError(null)
    try {
      await setEnabled(entry.entryId, next)
      setRemoveTarget(null)
      setMenuEntryId(null)
      showToast(t(next ? 'toastEnabled' : 'toastDisabled', { name }))
      setRequest(value => value + 1)
    } catch (error) {
      patchEntryEnabled(entry.entryId, prior)
      setActionError(error instanceof Error ? error.message : t('actionFailed'))
    } finally {
      setBusyId(null)
    }
  }

  const closeRemove = (): void => {
    if (busyId !== null && removeTarget !== null && busyId === removeTarget.entryId) return
    setRemoveTarget(null)
  }

  const confirmRemove = (): void => {
    if (removeTarget === null) return
    const name = moduleShortName(removeTarget.moduleName)
    void runManaged(
      removeTarget.entryId,
      () => remove(removeTarget.entryId),
      // Soft unload via boot-changed; hint only if unload fails.
      { notice: t('toastRemoved', { name }) },
    )
  }

  const runInstall = async (): Promise<void> => {
    const spec = installSpec.trim()
    if (!spec || installBusy) return
    if (registryChoice === 'custom' && registryCustom.trim().length === 0) {
      setPluginInstallUiError(t('registryCustomRequired'))
      return
    }
    const registry = resolveInstallRegistry(registryChoice, registryCustom)
    const proxy = installProxy.trim()
    persistRegistry(registryChoice, registryCustom)
    persistProxy(proxy)
    await runPluginInstallUi({
      spec,
      ...(registry !== undefined ? { registry } : {}),
      ...(proxy.length > 0 ? { proxy } : {}),
      install,
      ...(subscribeInstallLog !== undefined ? { subscribeInstallLog } : {}),
      fallbackError: t('actionFailed'),
    })
  }

  const runRecommendedInstall = async (spec: string): Promise<void> => {
    if (installBusy || busyId !== null) return
    setInstallSpec(spec)
    clearPluginInstallSettledUi()
    const registry = resolveInstallRegistry(registryChoice, registryCustom)
    const proxy = installProxy.trim()
    persistRegistry(registryChoice, registryCustom)
    persistProxy(proxy)
    await runPluginInstallUi({
      spec,
      ...(registry !== undefined ? { registry } : {}),
      ...(proxy.length > 0 ? { proxy } : {}),
      install,
      ...(subscribeInstallLog !== undefined ? { subscribeInstallLog } : {}),
      fallbackError: t('actionFailed'),
    })
  }

  const isRecommendedInstalled = (spec: string): boolean =>
    state.status === 'ready'
    && state.snapshot.entries.some((entry) => {
      const id = String(entry.entryId)
      if (
        entry.moduleName === spec
        || entry.source?.includes(spec) === true
        || id.includes(spec)
      ) {
        return true
      }
      // Staged Host adapter id after `plugin add @xrkseek/dsh-compat`.
      if (spec === '@xrkseek/dsh-compat') {
        return id === 'dsh-compat-host' || id.includes('dsh-compat')
      }
      return false
    })

  const pendingRecommended = RECOMMENDED_PLUGINS.filter((item) => !isRecommendedInstalled(item.spec))
  /** First-run density: keep live install log + refresh near the proxy when the sidebar package is still missing. */
  const sidebarMissing = !isRecommendedInstalled('xrkh-better-sidebar')

  const filters: { readonly id: CatalogFilter; readonly label: string }[] = [
    { id: 'all', label: t('filterAll') },
    { id: 'custom', label: t('filterCustom') },
    { id: 'disabled', label: t('filterDisabled') },
  ]

  const installFeedback = (
    <>
      {installError !== null
        ? (
          <div className={css.installError} role="alert">
            <p>{installError}</p>
            <p className={css.installErrorHint}>{t('installErrorHint')}</p>
          </div>
        )
        : null}
      {installSuccess || clientRefreshHint
        ? (
          <div
            className={css.installSuccessRow}
            role="status"
            data-client-refresh-hint
            data-client-refresh-kind={
              installSuccess
                ? 'install-success'
                : (clientRefreshKind ?? 'generic')
            }
          >
            <p className={css.installSuccess}>
              {installSuccess
                ? t('installSuccessHint')
                : clientRefreshKind === 'unload'
                  ? t('clientUnloadFailedHint')
                  : clientRefreshKind === 'remount'
                    ? t('clientRemountFailedHint')
                    : t('clientRefreshHint')}
            </p>
            <button type="button" className={css.refreshPage} onClick={refreshClientHalf}>
              {t('refreshPage')}
            </button>
          </div>
        )
        : null}
      {installLog !== null || installBusy
        ? (
          <div className={css.installLog} data-install-log>
            <TerminalBlock
              command={
                installLog?.command
                ?? formatPluginAddCommand({
                  spec: activeSpec || installSpec.trim(),
                  ...(resolveInstallRegistry(registryChoice, registryCustom) !== undefined
                    ? { registry: resolveInstallRegistry(registryChoice, registryCustom) }
                    : {}),
                  ...(installProxy.trim().length > 0
                    ? { proxy: installProxy.trim() }
                    : {}),
                })
              }
              output={installLog?.output ?? ''}
              exitCode={installBusy ? undefined : installLog?.exitCode}
              running={installBusy}
              labels={{
                running: t('installLogRunning'),
                copy: t('installLogCopy'),
                copied: t('installLogCopied'),
                collapse: t('installLogCollapse'),
                expand: (hidden) => t('installLogExpand', { count: String(hidden) }),
              }}
            />
          </div>
        )
        : null}
    </>
  )

  const registryLabelOf = (choice: InstallRegistryChoice): string => {
    switch (choice) {
      case 'npm':
        return t('registryNpm')
      case 'npmmirror':
        return t('registryNpmmirror')
      case 'custom':
        return t('registryCustom')
      default:
        return t('registryDefault')
    }
  }

  /** Sits between Installed / custom and Built-in / runtime (not under builtins). */
  const installPanel = (
    <div className={css.installSlot} data-plugin-install>
      <form
        className={css.installRow}
        onSubmit={(event) => {
          event.preventDefault()
          void runInstall()
        }}
      >
        <label className={css.installField}>
          <span className={css.visuallyHidden}>{t('installPlaceholder')}</span>
          <input
            type="text"
            value={installSpec}
            placeholder={t('installPlaceholder')}
            aria-label={t('installPlaceholder')}
            disabled={installBusy}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setInstallSpec(event.currentTarget.value)
              clearPluginInstallSettledUi()
            }}
          />
        </label>
        <button
          type="submit"
          className={css.installButton}
          disabled={installBusy || installSpec.trim().length === 0}
        >
          {installBusy ? t('actionBusy') : t('install')}
        </button>
      </form>
      <div className={css.registryRow}>
        <div className={css.registryField}>
          <span className={css.registryLabel}>{t('registryLabel')}</span>
          <Menu
            open={registryMenuOpen && !installBusy}
            onClose={() => { setRegistryMenuOpen(false) }}
            items={[
              { id: 'default', label: t('registryDefault') },
              { id: 'npm', label: t('registryNpm') },
              { id: 'npmmirror', label: t('registryNpmmirror') },
              { id: 'custom', label: t('registryCustom') },
            ]}
            selectedId={registryChoice}
            portal
            align="start"
            onSelect={(id) => {
              const next = id as InstallRegistryChoice
              setRegistryMenuOpen(false)
              setRegistryChoice(next)
              persistRegistry(next, registryCustom)
            }}
            anchor={(
              <button
                type="button"
                className={css.registrySelect}
                disabled={installBusy}
                aria-haspopup="listbox"
                aria-expanded={registryMenuOpen && !installBusy}
                aria-label={t('registryLabel')}
                onClick={() => {
                  if (!installBusy) setRegistryMenuOpen((open) => !open)
                }}
              >
                <span>{registryLabelOf(registryChoice)}</span>
                <IconChevronDownOutlineRegular size={12} aria-hidden="true" />
              </button>
            )}
          />
        </div>
        {registryChoice === 'custom'
          ? (
            <label className={css.registryCustomField}>
              <span className={css.visuallyHidden}>{t('registryCustomPlaceholder')}</span>
              <input
                type="url"
                value={registryCustom}
                placeholder={t('registryCustomPlaceholder')}
                aria-label={t('registryCustomPlaceholder')}
                disabled={installBusy}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                  const next = event.currentTarget.value
                  setRegistryCustom(next)
                  persistRegistry('custom', next)
                }}
              />
            </label>
          )
          : null}
      </div>
      <div className={css.registryRow}>
        <label className={css.registryField}>
          <span className={css.registryLabel}>{t('installProxyLabel')}</span>
          <input
            className={css.proxyInput}
            type="url"
            value={installProxy}
            placeholder={t('installProxyPlaceholder')}
            aria-label={t('installProxyLabel')}
            disabled={installBusy}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              const next = event.currentTarget.value
              setInstallProxy(next)
              persistProxy(next)
            }}
          />
        </label>
      </div>
      <p className={css.installHint}>{t('installProxyHint')}</p>
      <p className={css.installHint}>{t('installHint')}</p>
      {sidebarMissing ? installFeedback : null}
      {pendingRecommended.map((item) => (
        <div
          key={item.spec}
          className={css.recommendRow}
          data-plugin-recommend={item.spec}
        >
          <div className={css.recommendCopy}>
            <strong>{t('installRecommended', { name: item.spec })}</strong>
            <span>{t(item.hintKey)}</span>
          </div>
          <button
            type="button"
            className={css.recommendButton}
            disabled={installBusy || busyId !== null}
            aria-label={t('installRecommendedAria', { name: item.spec })}
            onClick={() => { void runRecommendedInstall(item.spec) }}
          >
            {installBusy && activeSpec === item.spec
              ? t('actionBusy')
              : t('install')}
          </button>
        </div>
      ))}
      <button
        type="button"
        className={css.guideToggle}
        aria-expanded={installGuideOpen}
        onClick={() => { setInstallGuideOpen((open) => !open) }}
      >
        <IconChevronDownOutlineRegular
          className={installGuideOpen ? css.guideChevronOpen : css.guideChevron}
        />
        {t(installGuideOpen ? 'installGuideHide' : 'installGuideShow')}
      </button>
      {installGuideOpen
        ? (
          <div className={css.installGuide}>
            <ol className={css.guideList}>
              {installExamples.map((item) => (
                <li key={item.example} className={css.guideItem}>
                  <div className={css.guideCopy}>
                    <strong>{item.title}</strong>
                    <code className={css.guideExample}>{item.example}</code>
                    <span className={css.guideHint}>{item.hint}</span>
                  </div>
                  <button
                    type="button"
                    className={css.guideFill}
                    aria-label={t('installGuideFillAria', { example: item.example })}
                    onClick={() => {
                      setInstallSpec(item.example)
                      clearPluginInstallSettledUi()
                    }}
                  >
                    {t('installGuideFill')}
                  </button>
                </li>
              ))}
            </ol>
            <p className={css.guideSafety} role="note">{t('installGuideSafety')}</p>
          </div>
        )
        : null}
      {!sidebarMissing ? installFeedback : null}
    </div>
  )

  return (
    <div ref={rootRef} className={css.section} aria-busy={state.status === 'loading' || refreshing}>
      {state.status === 'loading' ? <p className={css.status}>{t('loading')}</p> : null}
      {state.status === 'error' ? (
        <div className={css.failure}>
          <p role="alert">{t('error')}</p>
          <button type="button" onClick={retry}>{t('retry')}</button>
        </div>
      ) : null}
      {state.status === 'ready' ? (
        <div className={css.catalog}>
          <label className={css.search}>
            <IconSearchOutlineRegular aria-hidden="true" />
            <span className={css.visuallyHidden}>{t('search')}</span>
            <input
              type="search"
              value={query}
              placeholder={t('search')}
              aria-label={t('search')}
              onChange={(event) => { setQuery(event.currentTarget.value) }}
            />
          </label>
          <div className={css.filterRow} role="toolbar" aria-label={t('catalog')}>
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
              </button>
            ))}
          </div>
          {(() => {
            const failedNames = state.snapshot.entries
              .filter((entry) => entry.enabled && entry.fiberPhase === 'failed')
              .map((entry) => moduleShortName(entry.moduleName))
            return failedNames.length > 0
              ? (
                <div className={css.clientSync} role="status" data-client-sync="failed">
                  <div className={css.clientSyncRow}>
                    <StateDot state="error" />
                    <span>{t('clientSyncFailed', { names: failedNames.join(', ') })}</span>
                  </div>
                  <div className={css.clientSyncActions}>
                    <button type="button" className={css.clientSyncRetry} onClick={retry}>
                      {t('clientSyncRetry')}
                    </button>
                    <button type="button" className={css.clientSyncRetry} onClick={refreshClientHalf}>
                      {t('refreshPage')}
                    </button>
                  </div>
                </div>
              )
              : null
          })()}
          {actionError !== null ? <p className={css.actionError} role="alert">{actionError}</p> : null}

          <section className={css.scopeGroup} data-plugin-scope="global">
            <div className={css.scopeTitleRow}>
              <button
                type="button"
                className={css.scopeToggle}
                aria-expanded={globalOpen}
                aria-controls={`${catalogId}-global`}
                onClick={() => { setGlobalOpen(value => !value) }}
              >
                <IconChevronDownOutlineRegular className={css.scopeChevron} aria-hidden="true" />
                <span className={css.scopeTitle}>{t('globalTitle')}</span>
              </button>
              <span className={css.scopeCount} data-plugin-count={filteredEntries.length}>
                {filteredEntries.length}
              </span>
            </div>
            <p className={css.scopeSub}>{t('globalSubtitle')}</p>
            <p className={css.scopeSub} data-plugin-trust-hint="process">
              {t('processTrustHint')}
            </p>
            {globalOpen ? (
              <div id={`${catalogId}-global`} className={css.scopeBody}>
          {state.snapshot.entries.length === 0 ? <p className={css.status}>{t('empty')}</p> : null}
          {state.snapshot.entries.length > 0 && filteredEntries.length === 0
            ? <p className={css.status}>{t('emptySearch')}</p>
            : null}
          {(() => {
            const listEntries = filteredEntries
            const engineRows = listEntries.filter((entry) => isPhoneGuestEngineEntry(entry))
            const managedRows = listEntries.filter(
              (entry) => entry.managed === true && !isPhoneGuestEngineEntry(entry),
            )
            const builtinRows = listEntries.filter(
              (entry) => entry.managed !== true && !isPhoneGuestEngineEntry(entry),
            )
            const showGroups = filter === 'all'
              && managedRows.length > 0
              && (builtinRows.length > 0 || engineRows.length > 0)

            type RenderRow =
              | { readonly kind: 'entry'; readonly entry: PluginInventoryEntry }
              | { readonly kind: 'phone-runtime'; readonly parts: typeof engineRows }

            const toRows = (entries: typeof listEntries): RenderRow[] =>
              entries.map((entry) => ({ kind: 'entry' as const, entry }))

            // Install sits between Installed / custom and Built-in / runtime
            // (not under the builtin list). Empty search still keeps the form.
            const managedSection: {
              readonly label: string | null
              readonly hint: string | null
              readonly rows: RenderRow[]
            } | null = managedRows.length > 0
              ? {
                label: showGroups ? t('groupInstalled') : null,
                hint: t('groupInstalledHint'),
                rows: toRows(managedRows),
              }
              : null
            const builtinSection: {
              readonly label: string | null
              readonly hint: string | null
              readonly rows: RenderRow[]
            } | null = (builtinRows.length > 0 || engineRows.length > 0)
              ? {
                label: showGroups || managedRows.length > 0 ? t('groupBuiltin') : null,
                hint: null,
                rows: [
                  ...(engineRows.length > 0
                    ? [{ kind: 'phone-runtime' as const, parts: engineRows }]
                    : []),
                  ...toRows(builtinRows),
                ],
              }
              : null

            void 0

            const renderEntryCard = (entry: PluginInventoryEntry) => {
                const isMcp = entry.kind === 'mcp' || entry.entryId.startsWith('mcp:')
                const status = isMcp
                  ? mcpPhaseLabel(entry.fiberPhase, t)
                  : phaseLabel(entry.fiberPhase, t)
                const title = moduleShortName(entry.moduleName)
                const configuration = t(entry.enabled ? 'enabledTag' : 'disabledTag')
                const managed = entry.managed === true
                const needsRestart = entry.needsRestart === true
                const sourceClass: PluginSourceClass = classifyPluginSource(entry)
                const probe = updateById.get(entry.entryId)
                const open = expanded === entry.entryId
                const detailId = `${catalogId}-details-${encodeURIComponent(entry.entryId)}`
                const busy = busyId === entry.entryId
                const art = kindArtwork(entry.kind)
                const ArtworkIcon = art.Icon
                const showLocal = !isMcp && sourceClass === 'local'
                // Re-compare against live inventory version so a stale Host probe
                // cannot keep →0.1.2 when the card already shows 0.1.2.
                const showUpdateAvail = !isMcp && shouldShowPluginUpdateBadge({
                  updateAvailable: probe?.updateAvailable,
                  latest: probe?.latest,
                  installed: entry.version ?? probe?.installed,
                })
                const showCheckFailed = !isMcp && probe?.checkFailed === true
                const showChecking = managed
                  && !isMcp
                  && (sourceClass === 'registry' || sourceClass === 'local')
                  && !showUpdateAvail
                  && !showCheckFailed
                  && (probeChecking || updateCheckBusy)
                // Local file installs still get 「更新」once the Host advisory
                // probe finds a newer registry version (installs id@latest).
                const offerUpdate = managed && !isMcp && (
                  canOfferPluginUpdate(sourceClass)
                  || (sourceClass === 'local' && showUpdateAvail)
                )
                const ariaBits = [
                  title,
                  isMcp ? t('mcpTag') : managed ? t('managedTag') : null,
                  showLocal ? t('localTag') : null,
                  showUpdateAvail && probe?.latest
                    ? t('updateAvailableTag', { version: probe.latest })
                    : null,
                  configuration,
                  needsRestart ? t('needsRestartTag') : null,
                  entry.version ?? null,
                ].filter(Boolean).join(', ')
                // MCP rows: enable/disable only (edit lives on Plugins → MCP card).
                const menuItems = isMcp
                  ? [
                    {
                      id: entry.enabled ? 'disable' : 'enable',
                      label: entry.enabled ? t('disable') : t('enable'),
                      disabled: busy || installBusy,
                    },
                  ]
                  : [
                    { id: 'edit', label: t('edit'), disabled: busy || installBusy },
                    { id: 'reload', label: t('reload'), disabled: busy || installBusy },
                    ...(checkUpdates
                      ? [{
                        id: 'check-updates',
                        label: updateCheckBusy ? t('checkUpdatesBusy') : t('checkUpdates'),
                        disabled: busy || installBusy || updateCheckBusy,
                      }]
                      : []),
                    ...(offerUpdate
                      ? [{ id: 'update', label: t('update'), disabled: busy || installBusy }]
                      : []),
                    {
                      id: entry.enabled ? 'disable' : 'enable',
                      label: entry.enabled ? t('disable') : t('enable'),
                      disabled: busy || installBusy,
                    },
                    { type: 'separator' as const, id: 'remove-sep' },
                    { id: 'remove', label: t('remove'), danger: true, disabled: busy || installBusy },
                  ]
                return (
                  <li
                    className={css.card}
                    key={entry.entryId}
                    data-plugin-entry={entry.entryId}
                    data-managed={managed ? 'true' : undefined}
                    data-source-class={sourceClass}
                    data-needs-restart={needsRestart ? 'true' : undefined}
                    data-update={
                      showUpdateAvail
                        ? 'available'
                        : showCheckFailed
                          ? 'failed'
                          : showChecking
                            ? 'checking'
                            : undefined
                    }
                    data-open={open ? 'true' : undefined}
                    data-busy={busy ? 'true' : undefined}
                    aria-busy={busy || undefined}
                    data-kind={entry.kind ?? 'unknown'}
                  >
                    <div className={css.cardHead}>
                      <button
                        className={css.cardContent}
                        type="button"
                        aria-expanded={open}
                        aria-controls={detailId}
                        aria-label={ariaBits}
                        onClick={() => {
                          setRemoveTarget(null)
                          setMenuEntryId(null)
                          setExpanded(current => current === entry.entryId ? null : entry.entryId)
                        }}
                      >
                        <span
                          className={css.artwork}
                          data-kind={entry.kind ?? 'unknown'}
                          aria-hidden
                          title={t(art.labelKey)}
                        >
                          <ArtworkIcon size={18} />
                        </span>
                        <span className={css.cardTitleBlock}>
                          <span className={css.cardTitleRow}>
                            <strong className={css.cardTitle} title={entry.moduleName}>{title}</strong>
                            {entry.version ? (
                              <span className={css.versionTag} title={t('version')}>{entry.version}</span>
                            ) : null}
                          </span>
                          {managed || isMcp || needsRestart || showLocal || showUpdateAvail || showCheckFailed || showChecking ? (
                            <span className={css.cardMetaRow}>
                              {/* Probe badges first — scannable on phone before origin tags. */}
                              {showUpdateAvail && probe.latest ? (
                                <span
                                  className={css.updateAvailableTag}
                                  title={t('updateAvailableHint', { version: probe.latest })}
                                >
                                  {t('updateAvailableTag', { version: probe.latest })}
                                </span>
                              ) : null}
                              {showCheckFailed ? (
                                <span className={css.updateCheckFailedTag}>{t('updateCheckFailedTag')}</span>
                              ) : null}
                              {showChecking ? (
                                <span className={css.updateCheckingTag} role="status">
                                  <StateDot state="ongoing" size={10} />
                                  {t('updateCheckingTag')}
                                </span>
                              ) : null}
                              {isMcp ? (
                                <span className={css.managedTag}>{t('mcpTag')}</span>
                              ) : managed ? (
                                <span className={css.managedTag}>{t('managedTag')}</span>
                              ) : null}
                              {showLocal ? (
                                <span className={css.localTag}>{t('localTag')}</span>
                              ) : null}
                              {needsRestart ? (
                                <span className={css.restartTag}>{t('needsRestartTag')}</span>
                              ) : null}
                            </span>
                          ) : null}
                        </span>
                        <span className={css.cardTrailing}>
                          {busy
                            ? (
                              <span
                                className={css.busyIndicator}
                                role="status"
                                aria-label={t('actionBusy')}
                                title={t('actionBusy')}
                              >
                                <StateDot state="ongoing" size={12} />
                              </span>
                            )
                            : entry.enabled
                              ? (
                                <span
                                  className={css.statusDot}
                                  data-phase={entry.fiberPhase ?? 'unobserved'}
                                  role="img"
                                  aria-label={status}
                                  title={status}
                                />
                              )
                              : null}
                          {!managed
                            ? (
                              <span className={css.configTag} data-enabled={entry.enabled ? 'true' : 'false'}>
                                {configuration}
                              </span>
                            )
                            : null}
                          <IconChevronDownOutlineRegular className={css.chevron} size={12} aria-hidden="true" />
                        </span>
                      </button>
                      {managed ? (
                        <div className={css.switchSlot}>
                          <Switch
                            checked={entry.enabled}
                            aria-label={t(entry.enabled ? 'switchDisable' : 'switchEnable', { name: title })}
                            disabled={busy || installBusy}
                            onCheckedChange={(next) => {
                              void runSetEnabled(entry, next)
                            }}
                          />
                        </div>
                      ) : null}
                      {managed ? (
                        <div className={css.moreSlot}>
                          <Menu
                            open={menuEntryId === entry.entryId}
                            portal
                            dense
                            compact
                            align="end"
                            onClose={() => { setMenuEntryId(null) }}
                            anchor={(
                              <button
                                type="button"
                                className={css.moreTrigger}
                                aria-haspopup="menu"
                                aria-expanded={menuEntryId === entry.entryId}
                                aria-label={t('moreActions', { name: title })}
                                disabled={busy || installBusy}
                                onClick={(event) => {
                                  event.stopPropagation()
                                  setRemoveTarget(null)
                                  setMenuEntryId(current => (
                                    current === entry.entryId ? null : entry.entryId
                                  ))
                                }}
                              >
                                <IconEllipsisOutlineRegular size={14} />
                              </button>
                            )}
                            items={menuItems}
                            onSelect={(id) => {
                              setMenuEntryId(null)
                              const name = title
                              if (id === 'edit') {
                                void runManaged(entry.entryId, () => openFolder(entry.entryId), { refresh: false })
                                return
                              }
                              if (id === 'reload') {
                                void runManaged(
                                  entry.entryId,
                                  () => reload(entry.entryId),
                                  // Soft remount via boot-changed; hint only on failure.
                                  { notice: t('toastReloaded', { name }) },
                                )
                                return
                              }
                              if (id === 'enable' || id === 'disable') {
                                void runSetEnabled(entry, id === 'enable')
                                return
                              }
                              if (id === 'check-updates') {
                                void runCheckUpdates(entry.entryId)
                                return
                              }
                              if (id === 'update') {
                                void (async () => {
                                  if (installBusy || busyId !== null) return
                                  setMenuEntryId(null)
                                  setBusyId(entry.entryId)
                                  setActionError(null)
                                  try {
                                    persistRegistry(registryChoice, registryCustom)
                                    persistProxy(installProxy)
                                    const commandParts = ['xrkh plugin add']
                                    if (installNet.registry) {
                                      commandParts.push('--registry', installNet.registry)
                                    }
                                    if (installNet.proxy) {
                                      commandParts.push('--proxy', installNet.proxy)
                                    }
                                    commandParts.push(`${entry.entryId}@latest`)
                                    await runPluginCliMutateUi({
                                      kind: 'update',
                                      spec: title,
                                      command: commandParts.join(' '),
                                      run: async (requestId) => {
                                        const log = await update(
                                          entry.entryId,
                                          requestId,
                                          installNet.registry,
                                          installNet.proxy,
                                        )
                                        if (log === undefined) {
                                          throw new Error(t('actionFailed'))
                                        }
                                        return log
                                      },
                                      ...(subscribeInstallLog !== undefined
                                        ? { subscribeInstallLog }
                                        : {}),
                                      fallbackError: t('actionFailed'),
                                    })
                                  } catch (error) {
                                    setActionError(error instanceof Error ? error.message : t('actionFailed'))
                                  } finally {
                                    setBusyId(null)
                                  }
                                })()
                                return
                              }
                              if (id === 'remove') setRemoveTarget(entry)
                            }}
                          />
                        </div>
                      ) : null}
                    </div>
                    {open ? (
                      <div className={css.cardDetails} id={detailId}>
                        <code className={css.entryValue} data-loader-entry>{entry.entryId}</code>
                        <dl className={css.details}>
                          <div>
                            <dt>{t('configuration')}</dt>
                            <dd>{configuration}</dd>
                          </div>
                          {entry.kind ? (
                            <div>
                              <dt>{t('kind')}</dt>
                              <dd>{entry.kind}</dd>
                            </div>
                          ) : null}
                          {entry.version ? (
                            <div>
                              <dt>{t('version')}</dt>
                              <dd>{entry.version}</dd>
                            </div>
                          ) : null}
                          {entry.source ? (
                            <div>
                              <dt>{t('source')}</dt>
                              <dd className={css.sourceValue}>{entry.source}</dd>
                            </div>
                          ) : null}
                          {showUpdateAvail && probe.latest ? (
                            <div>
                              <dt>{t('update')}</dt>
                              <dd>{t('updateAvailableHint', { version: probe.latest })}</dd>
                            </div>
                          ) : null}
                          {entry.enabled ? (
                            <div>
                              <dt>{isMcp ? t('mcpStatus') : t('cordis')}</dt>
                              <dd>{status}</dd>
                            </div>
                          ) : null}
                          {needsRestart ? (
                            <div>
                              <dt>{t('needsRestartTag')}</dt>
                              <dd>
                                <span>{t('restartHint')}</span>
                                {' '}
                                <button
                                  type="button"
                                  className={css.refreshPage}
                                  onClick={refreshClientHalf}
                                >
                                  {t('refreshPage')}
                                </button>
                              </dd>
                            </div>
                          ) : null}
                        </dl>
                        {isMcp
                          ? <p className={css.builtinHint}>{t('mcpRowHint')}</p>
                          : managed
                            ? null
                            : <p className={css.builtinHint}>{t('builtinHint')}</p>}
                      </div>
                    ) : null}
                  </li>
                )
            }

            const renderPhoneRuntime = (parts: typeof engineRows) => {
              const open = expanded === PHONE_RUNTIME_CARD_ID
              const detailId = `${catalogId}-details-phone-runtime`
              const anyOn = parts.some((p) => p.enabled)
              return (
                <li
                  className={css.card}
                  key={PHONE_RUNTIME_CARD_ID}
                  data-plugin-entry="phone-runtime"
                  data-source-class="engine"
                  data-open={open ? 'true' : undefined}
                  data-kind="runtime"
                >
                  <div className={css.cardHead}>
                    <button
                      className={css.cardContent}
                      type="button"
                      aria-expanded={open}
                      aria-controls={detailId}
                      aria-label={t('phoneRuntimeTitle')}
                      onClick={() => {
                        setRemoveTarget(null)
                        setMenuEntryId(null)
                        setExpanded((current) => (
                          current === PHONE_RUNTIME_CARD_ID ? null : PHONE_RUNTIME_CARD_ID
                        ))
                      }}
                    >
                      <span className={css.artwork} data-kind="both" aria-hidden>
                        <IconEnhanceOutlineRegular size={18} />
                      </span>
                      <span className={css.cardTitleBlock}>
                        <span className={css.cardTitleRow}>
                          <strong className={css.cardTitle}>{t('phoneRuntimeTitle')}</strong>
                          <span className={css.versionTag}>
                            {t('phoneRuntimeParts', { count: String(parts.length) })}
                          </span>
                        </span>
                        <span className={css.cardMetaRow}>
                          <span className={css.localTag}>phone-guest</span>
                        </span>
                      </span>
                      <span className={css.cardTrailing}>
                        <span
                          className={css.configTag}
                          data-enabled={anyOn ? 'true' : 'false'}
                        >
                          {t(anyOn ? 'enabledTag' : 'disabledTag')}
                        </span>
                        <IconChevronDownOutlineRegular className={css.chevron} size={12} aria-hidden="true" />
                      </span>
                    </button>
                  </div>
                  {open ? (
                    <div className={css.cardDetails} id={detailId}>
                      <p className={css.builtinHint}>{t('phoneRuntimeHint')}</p>
                      <ul className={css.phoneRuntimeParts}>
                        {parts.map((part) => (
                          <li key={part.entryId} className={css.phoneRuntimePart}>
                            <code>{part.entryId}</code>
                            <span>{part.kind ?? '—'}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </li>
              )
            }

            const renderSectionList = (
              section: NonNullable<typeof managedSection>,
              keyPrefix: string,
            ): ReactNode => (
              <ul key={keyPrefix} className={css.cards}>
                {section.label !== null
                  ? (
                    <li key={`section:${section.label}`} className={css.groupHeading} role="presentation">
                      <span className={css.groupHeadingLabel}>{section.label}</span>
                      {section.hint !== null
                        ? <p className={css.groupHeadingHint}>{section.hint}</p>
                        : null}
                    </li>
                  )
                  : section.hint !== null
                    ? (
                      <li key={`${keyPrefix}:hint`} className={css.groupHeading} role="presentation">
                        <p className={css.groupHeadingHint}>{section.hint}</p>
                      </li>
                    )
                    : null}
                {section.rows.map((row) => (
                  row.kind === 'phone-runtime'
                    ? renderPhoneRuntime(row.parts)
                    : renderEntryCard(row.entry)
                ))}
              </ul>
            )

            return (
              <>
                {managedSection !== null ? renderSectionList(managedSection, 'managed') : null}
                {installPanel}
                {builtinSection !== null ? renderSectionList(builtinSection, 'builtin') : null}
              </>
            )
          })()}
              </div>
            ) : null}
          </section>

          {selectedPreset !== undefined ? (
            <section className={css.scopeGroup} data-plugin-scope="preset" data-preset-id={selectedPreset.id}>
              <div className={css.scopeTitleRow}>
                <button
                  type="button"
                  className={css.scopeToggle}
                  aria-expanded={presetOpen}
                  aria-controls={`${catalogId}-preset`}
                  onClick={() => { setPresetOpen(value => !value) }}
                >
                  <IconChevronDownOutlineRegular className={css.scopeChevron} aria-hidden="true" />
                  <span className={css.scopeTitle}>{t('presetTitle')}</span>
                </button>
                <Menu
                  open={switcherOpen}
                  onClose={() => { setSwitcherOpen(false) }}
                  items={presets.map(preset => ({
                    id: preset.id,
                    label: presetLabel(preset, t),
                  }))}
                  selectedId={selectedPreset.id}
                  onSelect={(id) => {
                    setSwitcherOpen(false)
                    setChosenPreset(id)
                  }}
                  align="end"
                  portal
                  anchor={(
                    <button
                      type="button"
                      className={css.presetSwitcher}
                      aria-haspopup="menu"
                      aria-expanded={switcherOpen}
                      aria-label={t('switcherLabel')}
                      onClick={() => { setSwitcherOpen(value => !value) }}
                    >
                      <span>{presetLabel(selectedPreset, t)}</span>
                      <IconChevronDownOutlineRegular aria-hidden="true" />
                    </button>
                  )}
                />
              </div>
              <p className={css.scopeSub}>
                {t('presetSubtitle')}
                <span data-preset-plugin-count={selectedPresetRows.length}>
                  {` · ${String(selectedPresetRows.length)} ${t('countUnit')}`}
                </span>
              </p>
              {presetOpen ? (
                <div id={`${catalogId}-preset`} className={css.scopeBody}>
                  {selectedPreset.broken !== undefined
                    ? <p className={css.brokenNote} role="alert">{selectedPreset.broken}</p>
                    : null}
                  {selectedPresetRows.length > 0 ? (
                    <ul className={css.cards} data-preset-rows>
                      {selectedPresetRows.map((row) => {
                        const title = compositionTitle(row.moduleName)
                        const configuration = presetEnabledLabel(row.enabled, t)
                        return (
                          <li
                            className={css.card}
                            key={`${selectedPreset.id}:${row.moduleName}`}
                            data-composition={row.moduleName}
                            data-enabled={String(row.enabled)}
                          >
                            <div className={css.cardContent} data-static="true">
                              <span className={css.artwork} data-kind="composition" aria-hidden="true">
                                <IconEnhanceOutlineRegular size={16} />
                              </span>
                              <span className={css.cardTitleBlock}>
                                <span className={css.cardTitleRow}>
                                  <strong className={css.cardTitle}>{title}</strong>
                                  {row.condition !== undefined
                                    ? <span className={css.versionTag}>{row.condition}</span>
                                    : null}
                                </span>
                              </span>
                              <span className={css.cardTrailing}>
                                <StateDot
                                  state={row.enabled === false ? 'error' : row.enabled === 'conditional' ? 'warning' : 'done'}
                                />
                                <span className={css.configTag} data-enabled={row.enabled === false ? 'false' : 'true'}>
                                  {configuration}
                                </span>
                              </span>
                            </div>
                          </li>
                        )
                      })}
                    </ul>
                  ) : null}
                  {normalizedQuery.length > 0 && otherPresetMatches.length > 0 ? (
                    <p className={css.hint}>
                      {t('matchesInOtherPresets', { count: String(otherPresetMatches.length) })}
                      {otherPresetMatches.map(preset => (
                        <button
                          key={preset.id}
                          type="button"
                          className={css.jumpLink}
                          onClick={() => { setChosenPreset(preset.id) }}
                        >
                          {preset.name ?? preset.id}
                        </button>
                      ))}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}

        </div>
      ) : null}
      <Modal
        open={removeTarget !== null}
        onClose={closeRemove}
        title={removeTarget === null
          ? ''
          : t('removeTitle', { name: moduleShortName(removeTarget.moduleName) })}
        closeLabel={t('close')}
        description={removeTarget === null ? '' : t('removeDescription')}
        layout="inset"
        className={css.removeDialog}
        footer={(
          <>
            <Button variant="outline" autoFocus disabled={busyId !== null} onClick={closeRemove}>
              {t('cancel')}
            </Button>
            <Button
              variant="outline"
              className={css.removeConfirm}
              disabled={busyId !== null}
              onClick={confirmRemove}
            >
              {busyId !== null && removeTarget !== null && busyId === removeTarget.entryId
                ? t('actionBusy')
                : t('removeConfirm')}
            </Button>
          </>
        )}
      />
      {toast !== null
        ? (
          <Toast
            key={toast.seq}
            text={toast.text}
            icon={<IconCheckOutlineRegular size={14} />}
            anchor={rootRef.current}
            onDone={() => { setToast(null) }}
          />
        )
        : null}
    </div>
  )
}
