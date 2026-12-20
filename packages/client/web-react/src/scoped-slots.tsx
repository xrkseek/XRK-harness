/**
 * React renderer for declarative slots. Per-entry bindings enforce child
 * authorization, and entry boundaries contain registrant failures.
 */
import {
  Component, Fragment, isValidElement, useMemo, useState, useSyncExternalStore,
  type FC, type ReactNode,
} from 'react'
import {
  SlotOwnershipError, StaleAuthorizationError,
  type ChainRenderOpts, type HostObservable, type LocaleFace, type RenderOpts,
  type SessionMaybeProvideInfo, type SessionProvideInfo, type SlotRenderer, type SlotRendererHost,
  type SlotScope, type StoredEntry, type Translate,
} from '@xrkseek/client-ui-slots'
import {
  HostContext, SessionMaybeProvider, SessionProvider, SlotAssemblyError, maybeObservableHook,
  observableHook, projectionHook, useHost, useSessionMaybeProvideInfo,
} from './session-provider.tsx'
import { shortError, slotDiag } from './diag.ts'

type InjectedProps = Record<string, unknown>

type SlotHookFactory = (standard: InjectedProps, hookContext: unknown) => unknown
type SlotHookFactories = Readonly<Record<string, SlotHookFactory>>

interface BoundSlotInject {
  readonly props: InjectedProps
  readonly slotHookFactories?: SlotHookFactories | undefined
}

type RenderSlotBinding = (key: string, owner: object, opts?: RenderOpts) => ReactNode

type RenderSlotChainBinding = (key: string, owner: object, opts?: ChainRenderOpts) => ReactNode

/** True when a slot body paints nothing (null / empty Fragment / empty array). */
function isBlankReactNode(node: ReactNode): boolean {
  if (node === null || node === false || node === undefined || node === true) return true
  if (typeof node === 'string' || typeof node === 'number' || typeof node === 'bigint') {
    return typeof node === 'string' && node.trim() === ''
  }
  if (Array.isArray(node)) return node.every(isBlankReactNode)
  if (isValidElement(node) && node.type === Fragment) {
    return isBlankReactNode((node.props as { children?: ReactNode }).children)
  }
  return false
}

/**
 * Per-entry renderSlot bindings. The binding is identity-stable per entry
 * (memoized components must not resubscribe on unrelated re-renders) and dies
 * with the entry: a retained closure calling after the entry's disposal hits
 * the in-ledger check and throws.
 */
const renderSlotCache = new WeakMap<StoredEntry, RenderSlotBinding>()
/** Last crash line for an entry, kept so a dry-cell outlet face can keep the same copy. */
const entryCrashSummary = new WeakMap<StoredEntry, string>()

function boundRenderSlot(host: SlotRendererHost, entry: StoredEntry): RenderSlotBinding {
  let binding = renderSlotCache.get(entry)
  if (!binding) {
    binding = (key, owner, opts) => {
      if (!host.isLive(entry)) {
        throw new StaleAuthorizationError(`renderSlot('${key}') from a disposed registration`)
      }
      // Plain-JS backstop; typed callers are narrowed to the declared keys.
      const declared = entry.children?.[key]
      if (declared === undefined) {
        throw new SlotOwnershipError(`slot '${key}' is not declared by this entry's children`)
      }
      if (declared.kind === 'chain') {
        throw new SlotOwnershipError(`slot '${key}' is declared 'chain' — use renderSlotChain`)
      }
      return <SlotOutlet slotKey={key} ownerProps={owner} opts={opts} />
    }
    renderSlotCache.set(entry, binding)
  }
  return binding
}

/**
 * Per-entry renderSlotChain bindings: identity-stable per entry (same cache
 * axis as renderSlot — a per-frame dispatch must not rebuild the binding) and
 * dead with the entry. The chain-kind check is the plain-JS backstop twin of
 * the declaration check; typed callers are narrowed to chain keys.
 */
const renderSlotChainCache = new WeakMap<StoredEntry, RenderSlotChainBinding>()

function boundRenderSlotChain(host: SlotRendererHost, entry: StoredEntry): RenderSlotChainBinding {
  let binding = renderSlotChainCache.get(entry)
  if (!binding) {
    binding = (key, owner, opts) => {
      if (!host.isLive(entry)) {
        throw new StaleAuthorizationError(`renderSlotChain('${key}') from a disposed registration`)
      }
      const declared = entry.children?.[key]
      if (declared === undefined) {
        throw new SlotOwnershipError(`slot '${key}' is not declared by this entry's children`)
      }
      if (declared.kind !== 'chain') {
        throw new SlotOwnershipError(`slot '${key}' is declared '${declared.kind}', not 'chain' — use renderSlot`)
      }
      return <SlotOutlet slotKey={key} ownerProps={owner} opts={opts} />
    }
    renderSlotChainCache.set(entry, binding)
  }
  return binding
}

/**
 * Inject results cache: root entries per entry, session entries per
 * (entry x provide bundle). WeakMap keys are entry/info objects (both
 * identity-stable per registration/session scope), so cache lifetime rides
 * the same axes as the values it memoizes.
 */
const rootInjectCache = new WeakMap<StoredEntry, InjectedProps>()
const sessionInjectCache = new WeakMap<StoredEntry, WeakMap<SessionProvideInfo, InjectedProps>>()
const sessionMaybeInjectCache = new WeakMap<StoredEntry, WeakMap<SessionMaybeProvideInfo, InjectedProps>>()

const EMPTY_INJECTED_PROPS: InjectedProps = {}

function runInject(entry: StoredEntry, info: SessionMaybeProvideInfo | undefined, actions: object | undefined): InjectedProps {
  const inject = entry.inject
  if (!inject) return EMPTY_INJECTED_PROPS
  // Declaration-derived positional arguments: sessionId for session scope,
  // baked actions when a store is declared.
  const args: unknown[] = []
  if (info !== undefined) args.push(info.sessionId)
  if (actions !== undefined) args.push(actions)
  return bindInjectHooks((inject as (...args: unknown[]) => InjectedProps)(...args))
}

/**
 * Normalize one entry-owned inject face on its existing cache axis. Its hooks
 * compartment remains the original Observable-only contract.
 */
function bindInjectHooks(face: InjectedProps): InjectedProps {
  const sources = face['hooks']
  if (sources === undefined) return face
  const { hooks: _hooks, ...rest } = face
  const bound: InjectedProps = rest
  for (const [name, source] of Object.entries(sources as Record<string, HostObservable<unknown> | undefined>)) {
    const hookName = `use${name[0]?.toUpperCase() ?? ''}${name.slice(1)}`
    bound[hookName] = maybeObservableHook(source)
  }
  return bound
}

const slotInjectCache = new WeakMap<object, BoundSlotInject>()
const EMPTY_SLOT_INJECT: BoundSlotInject = { props: EMPTY_INJECTED_PROPS }

/** Normalize one dispatcher-owned inject face by its stable object identity. */
function cachedSlotInject(face: object | undefined): BoundSlotInject {
  if (face === undefined) return EMPTY_SLOT_INJECT
  let bound = slotInjectCache.get(face)
  if (bound !== undefined) return bound
  const definitions = (face as InjectedProps)['hooks']
  if (definitions === undefined) {
    bound = { props: face as InjectedProps }
    slotInjectCache.set(face, bound)
    return bound
  }
  const { hooks: _hooks, ...rest } = face as InjectedProps
  const props: InjectedProps = rest
  let factories: Record<string, SlotHookFactory> | undefined
  for (const [name, definition] of Object.entries(definitions as Record<string, unknown>)) {
    const hookName = `use${name[0]?.toUpperCase() ?? ''}${name.slice(1)}`
    if (typeof definition === 'function') {
      factories ??= {}
      factories[name] = definition as SlotHookFactory
    } else {
      props[hookName] = maybeObservableHook(definition as HostObservable<unknown> | undefined)
    }
  }
  bound = factories === undefined
    ? { props }
    : { props, slotHookFactories: factories }
  slotInjectCache.set(face, bound)
  return bound
}

/** Bind deferred slot-level factories for one stable renderSlot occurrence. */
function bindSlotHookFactories(
  factories: SlotHookFactories,
  standard: InjectedProps,
  hookContext: unknown,
): InjectedProps {
  const hooks: InjectedProps = {}
  for (const [name, factory] of Object.entries(factories)) {
    const hookName = `use${name[0]?.toUpperCase() ?? ''}${name.slice(1)}`
    hooks[hookName] = factory(standard, hookContext)
  }
  return hooks
}

function cachedRootInject(entry: StoredEntry, actions: object | undefined): InjectedProps {
  let props = rootInjectCache.get(entry)
  if (!props) {
    props = runInject(entry, undefined, actions)
    rootInjectCache.set(entry, props)
  }
  return props
}

function cachedSessionInject(entry: StoredEntry, info: SessionProvideInfo, actions: object | undefined): InjectedProps {
  let perInfo = sessionInjectCache.get(entry)
  if (!perInfo) {
    perInfo = new WeakMap()
    sessionInjectCache.set(entry, perInfo)
  }
  let props = perInfo.get(info)
  if (!props) {
    props = runInject(entry, info, actions)
    perInfo.set(info, props)
  }
  return props
}

function cachedSessionMaybeInject(
  entry: StoredEntry,
  info: SessionMaybeProvideInfo,
  actions: object | undefined,
): InjectedProps {
  let perInfo = sessionMaybeInjectCache.get(entry)
  if (!perInfo) {
    perInfo = new WeakMap()
    sessionMaybeInjectCache.set(entry, perInfo)
  }
  let props = perInfo.get(info)
  if (!props) {
    props = runInject(entry, info, actions)
    perInfo.set(info, props)
  }
  return props
}

/**
 * Locale `t` seat bindings, cached per (face, namespace, revision). The
 * revision is part of the cache key ON PURPOSE: a locale switch mints a NEW
 * function reference per namespace, so `React.memo` components taking `t`
 * re-render through ordinary shallow comparison — freshness rides identity,
 * no extra invalidation channel. Within one revision the reference is stable
 * (memoized children do not churn on unrelated re-renders).
 */
const localeSeatCache = new WeakMap<LocaleFace, Map<string, { revision: number; t: Translate }>>()

function localeSeat(face: LocaleFace, ns: string): Translate {
  let perNs = localeSeatCache.get(face)
  if (!perNs) {
    perNs = new Map()
    localeSeatCache.set(face, perNs)
  }
  const revision = face.getSnapshot().revision
  const cached = perNs.get(ns)
  if (cached && cached.revision === revision) return cached.t
  const bound = face.bind(ns)
  // Fresh wrapper per revision: bind() itself may return a stable reference.
  const t: Translate = (key, params) => bound(key, params)
  perNs.set(ns, { revision, t })
  return t
}

const noopSubscribe = (): (() => void) => () => {}
const zeroRevision = (): number => 0

/**
 * Per-face subscribe/getSnapshot closure pair. Cached by face identity: the
 * face is one global source shared by every outlet, and uSES resubscribes
 * whenever the subscribe reference changes — fresh closures per render would
 * churn one unsubscribe/resubscribe pair per outlet per render.
 */
const localeSubscriptionCache = new WeakMap<LocaleFace, {
  subscribe: (fn: () => void) => () => void
  getRevision: () => number
}>()

function localeSubscription(face: LocaleFace): { subscribe: (fn: () => void) => () => void; getRevision: () => number } {
  let cached = localeSubscriptionCache.get(face)
  if (!cached) {
    cached = {
      subscribe: fn => face.subscribe(fn),
      getRevision: () => face.getSnapshot().revision,
    }
    localeSubscriptionCache.set(face, cached)
  }
  return cached
}

/**
 * Subscribe an outlet to the installed locale face's revision (0 while none
 * is installed — exactly one uSES call either way, keeping hook order
 * stable). Every outlet re-renders on a locale switch; entry bodies then
 * re-derive their `t` seat at the new revision. The face must be installed
 * before the first render that needs it — a face appearing later has no
 * notification channel to already-mounted outlets.
 */
function useLocaleRevision(face: LocaleFace | undefined): number {
  const subscription = face !== undefined ? localeSubscription(face) : undefined
  return useSyncExternalStore(
    subscription?.subscribe ?? noopSubscribe,
    subscription?.getRevision ?? zeroRevision,
  )
}

/**
 * Entry-identity React keys for entry boundaries. An outlet renders one
 * winner per position (single/keyed/list cell head, chain election) through
 * an error boundary; without a key, a boundary that failed on entry A would
 * survive a winner change (re-election, shadowing fallback after an
 * abdication, HMR re-registration) and keep a healthy entry B blacked out.
 * Keying by entry identity remounts the boundary fresh whenever the winner
 * changes (entries are identity-stable per registration, so the key is
 * stable while the same entry stays the winner).
 */
let nextEntryKey = 0
const entryKeys = new WeakMap<StoredEntry, number>()

function entryKeyOf(entry: StoredEntry): number {
  let key = entryKeys.get(entry)
  if (key === undefined) {
    key = nextEntryKey++
    entryKeys.set(entry, key)
  }
  return key
}

/** Built-in failure-face copy — web-react stays locale-plugin free. */
function slotFailureCopy(lang: string): {
  title: (slot: string, who: string) => string
  hint: string
  retry: string
} {
  const tag = lang.toLowerCase()
  if (tag.startsWith('zh')) {
    return {
      title: (slot, who) => `槽位 ${slot} 渲染失败${who ? `（${who}）` : ''}。面板仍打开。`,
      hint: '详情见控制台 / window.__XRK_DIAG__.recent（URL 加 ?xrkLog=debug 可看堆栈）。',
      retry: '重试',
    }
  }
  if (tag.startsWith('ja')) {
    return {
      title: (slot, who) => `スロット ${slot} の描画に失敗しました${who ? `（${who}）` : ''}。パネルは開いたままです。`,
      hint: '詳細はコンソール / window.__XRK_DIAG__.recent（?xrkLog=debug でスタック）。',
      retry: '再試行',
    }
  }
  return {
    title: (slot, who) => `Slot ${slot} failed to render${who ? ` (${who})` : ''}. Panel stays open.`,
    hint: 'Console / window.__XRK_DIAG__.recent (set ?xrkLog=debug for stacks).',
    retry: 'Retry',
  }
}

/** Fail-loud face when a slot cell is dry or an entry boundary caught a crash. */
function SlotFailureFace({
  slotKey,
  entryId,
  registrant,
  summary,
  onRetry,
}: {
  slotKey: string
  entryId?: string | undefined
  registrant?: string | undefined
  summary?: string | undefined
  /** Remount the entry (boundary reset or revive after abdication). */
  onRetry?: (() => void) | undefined
}) {
  const who = [registrant, entryId].filter(Boolean).join(' · ')
  const lang = typeof document !== 'undefined' ? document.documentElement.lang || 'en' : 'en'
  const copy = slotFailureCopy(lang)
  return (
    <div
      data-slot-error={slotKey}
      {...(entryId !== undefined ? { 'data-slot-entry': entryId } : {})}
      {...(registrant !== undefined ? { 'data-slot-registrant': registrant } : {})}
      role="alert"
      style={{
        padding: '16px 20px',
        color: 'var(--dsw-alias-text-secondary, #9aa0a6)',
        fontSize: '13px',
        lineHeight: '1.45',
      }}
    >
      <div>{copy.title(slotKey, who)}</div>
      {summary ? (
        <div style={{ marginTop: 6, color: 'var(--dsw-alias-text-tertiary, #7a8088)' }}>
          {summary}
        </div>
      ) : null}
      <div style={{ marginTop: 6, fontSize: 12 }}>{copy.hint}</div>
      {onRetry === undefined ? null : (
        <div style={{ marginTop: 10 }}>
          <button
            type="button"
            data-slot-retry=""
            onClick={onRetry}
            style={{
              padding: '6px 12px',
              borderRadius: 8,
              border: '1px solid var(--dsw-alias-border-primary, #3c4043)',
              background: 'var(--dsw-alias-interactive-bg-secondary, transparent)',
              color: 'var(--dsw-alias-label-primary, inherit)',
              fontSize: 13,
              cursor: 'pointer',
            }}
          >
            {copy.retry}
          </button>
        </div>
      )}
    </div>
  )
}

/**
 * Per-entry isolation: one registrant crashing (component render or inject
 * factory) must not take down siblings. Assembly errors (missing providers)
 * rethrow — a miswired shell must fail loud, not degrade into fallbacks.
 * Every catch reports through `onEntryError` (the ledger's supervision
 * seam); for shadowing kinds the report abdicates the entry, the outlet
 * re-renders onto the cell's next survivor, and this boundary's crash face
 * only shows until that re-render lands (permanently once the cell is dry —
 * the outlet then owns the crash face).
 */
class SlotErrorBoundary extends Component<
  {
    slotKey: string
    entryId?: string | undefined
    registrant?: string | undefined
    onEntryError: (error: unknown) => void
    /** Optional revive after abdication — dry cells pass this; chain uses state reset. */
    onRetry?: (() => void) | undefined
    children: ReactNode
  },
  { failed: boolean; summary: string }
> {
  override state = { failed: false, summary: '' }
  static getDerivedStateFromError(error: unknown): { failed: boolean; summary: string } {
    if (error instanceof SlotAssemblyError) throw error
    return { failed: true, summary: shortError(error) }
  }
  override componentDidCatch(error: unknown): void {
    const { slotKey, entryId, registrant } = this.props
    slotDiag.error('entry crashed', {
      slotKey,
      ...(entryId !== undefined ? { entryId } : {}),
      ...(registrant !== undefined ? { registrant } : {}),
      error,
    })
    this.props.onEntryError(error)
  }
  private retry = (): void => {
    // Chain (non-abdicate) remounts in place. Shadowing kinds also revive via
    // onRetry when the outlet has already swapped to a dry-cell face.
    this.setState({ failed: false, summary: '' })
    this.props.onRetry?.()
  }
  override render(): ReactNode {
    if (this.state.failed) {
      return (
        <SlotFailureFace
          slotKey={this.props.slotKey}
          entryId={this.props.entryId}
          registrant={this.props.registrant}
          summary={this.state.summary}
          onRetry={this.retry}
        />
      )
    }
    return this.props.children
  }
}

interface StandardPropsCache {
  readonly root: InjectedProps
  readonly session: WeakMap<SessionMaybeProvideInfo, InjectedProps>
  readonly sessionMaybe: WeakMap<SessionMaybeProvideInfo, InjectedProps>
}

const standardPropsCache = new WeakMap<SlotRendererHost, StandardPropsCache>()

/** Stable official-props object used by contextual Hook factories. */
function standardProps(
  host: SlotRendererHost,
  scope: SlotScope,
  info: SessionMaybeProvideInfo | undefined,
): InjectedProps {
  let cache = standardPropsCache.get(host)
  if (cache === undefined) {
    cache = {
      root: {
        useSessions: observableHook(host.sessions.list),
        useWorkspaces: observableHook(host.workspaces.list),
        useConnectionState: observableHook(host.connection.state),
        useConnectionPhase: observableHook(host.connection.phase),
      },
      session: new WeakMap(),
      sessionMaybe: new WeakMap(),
    }
    standardPropsCache.set(host, cache)
  }
  if (scope === 'root') return cache.root
  if (info === undefined) throw new SlotAssemblyError(`scope '${scope}' rendered without session provide info`)
  const byInfo = scope === 'session' ? cache.session : cache.sessionMaybe
  let standard = byInfo.get(info)
  if (standard !== undefined) return standard
  standard = { ...cache.root }
  for (const [name, source] of Object.entries(info.hooks)) {
    const hookName = `use${name[0]?.toUpperCase() ?? ''}${name.slice(1)}`
    if (scope === 'session-maybe') {
      standard[hookName] = maybeObservableHook(source)
    } else {
      if (source === undefined) throw new SlotAssemblyError(`strict session hook '${name}' has no source`)
      standard[hookName] = observableHook(source)
    }
  }
  Object.assign(standard, info.props)
  standard['sessionId'] = info.sessionId
  standard['useProjection'] = projectionHook(info)
  byInfo.set(info, standard)
  return standard
}

/**
 * Standard-kit synthesis shared by both scope branches: the global
 * useSessions/useWorkspaces hooks, the per-session provide bundle (every
 * `hooks` source becomes a `use<Name>` selector hook — useSession is the
 * runtime's own 'session' contribution, no special case — and `props` spread
 * verbatim), the store pair when declared, the renderSlot binding when
 * children are declared, and the SessionProvider seat when the children
 * declare a session-scope slot. Hosts hand out BARE observable sources
 * (hooks never cross the host contract); every hook is bound HERE, cached
 * per source (observableHook), so spreading a fresh kit object per render
 * never churns child subscriptions.
 */
function standardKit(
  host: SlotRendererHost,
  entry: StoredEntry,
  scope: SlotScope,
  info: SessionMaybeProvideInfo | undefined,
): {
  kit: InjectedProps
  standard: InjectedProps
  actions: object | undefined
} {
  const standard = standardProps(host, scope, info)
  const kit: InjectedProps = { ...standard }
  if (entry.locale !== undefined) {
    const face = host.locale
    // Loud assembly failure: locale is immediately-tier infrastructure; a
    // declared namespace with no installed face is a miswired composition.
    if (face === undefined) {
      throw new SlotAssemblyError(
        `entry declares locale namespace '${entry.locale}' but no locale face is installed (locale plugin missing from the composition?)`)
    }
    kit['t'] = localeSeat(face, entry.locale)
  }
  const store = scope === 'session-maybe' && info?.sessionId === undefined
    ? undefined
    : host.storeOf(entry, info?.sessionId)
  if (store !== undefined) {
    // The instance IS an observable snapshot source (contract getSnapshot/
    // subscribe); the useStore hook binds here, cached per instance.
    kit['useStore'] = observableHook(store)
    kit['actions'] = store.actions
  }
  if (entry.children !== undefined) {
    kit['renderSlot'] = boundRenderSlot(host, entry)
    // renderSlotChain rides the same declaration source: only entries whose
    // children include a chain-kind slot receive the chain dispatch seat.
    if (Object.values(entry.children).some(spec => spec.kind === 'chain')) {
      kit['renderSlotChain'] = boundRenderSlotChain(host, entry)
    }
    // SessionProvider standard seat: entries declaring a session-scope child
    // render the session area, so the framework hands them the self-wired
    // provider (module-level component = stable reference; no value import).
    if (Object.values(entry.children).some(spec => spec.scope === 'session')) {
      kit['SessionProvider'] = SessionProvider
    }
  }
  return { kit, standard, actions: store?.actions }
}

/**
 * One rendered entry: standard kit + cached entry inject + common slot inject
 * + owner props (owner wins). The shares are erased at this render boundary;
 * the registration and renderSlot seams already proved their contracts.
 */
function ContextualEntry({
  slotKey, Comp, kit, standard, injected, slotInjected, ownerProps, hookContext, hasHookContext,
}: {
  slotKey: string
  Comp: FC<InjectedProps>
  kit: InjectedProps
  standard: InjectedProps
  injected: InjectedProps
  slotInjected: BoundSlotInject & { readonly slotHookFactories: SlotHookFactories }
  ownerProps: object
  hookContext: unknown
  hasHookContext: boolean
}) {
  const contextual = useMemo(
    () => {
      if (!hasHookContext) {
        throw new SlotAssemblyError(`slot '${slotKey}' has contextual injected Hooks but no hookContext`)
      }
      return bindSlotHookFactories(slotInjected.slotHookFactories, standard, hookContext)
    },
    [hasHookContext, hookContext, slotInjected.slotHookFactories, slotKey, standard],
  )
  return <Comp {...kit} {...injected} {...slotInjected.props} {...contextual} {...ownerProps} />
}

function renderEntry(
  slotKey: string,
  Comp: FC<InjectedProps>,
  kit: InjectedProps,
  standard: InjectedProps,
  injected: InjectedProps,
  slotInjected: BoundSlotInject,
  ownerProps: object,
  hookContext: unknown,
  hasHookContext: boolean,
): ReactNode {
  if (slotInjected.slotHookFactories === undefined) {
    return <Comp {...kit} {...injected} {...slotInjected.props} {...ownerProps} />
  }
  return (
    <ContextualEntry
      slotKey={slotKey}
      Comp={Comp}
      kit={kit}
      standard={standard}
      injected={injected}
      slotInjected={slotInjected as BoundSlotInject & { readonly slotHookFactories: SlotHookFactories }}
      ownerProps={ownerProps}
      hookContext={hookContext}
      hasHookContext={hasHookContext}
    />
  )
}

function SessionEntry({ entry, ownerProps, info, slotKey, slotInjected, hookContext, hasHookContext }: {
  entry: StoredEntry
  ownerProps: object
  info: SessionProvideInfo
  slotKey: string
  slotInjected: BoundSlotInject
  hookContext: unknown
  hasHookContext: boolean
}) {
  const host = useHost()
  const Comp = entry.component as FC<InjectedProps>
  const { kit, standard, actions } = standardKit(host, entry, 'session', info)
  const injected = cachedSessionInject(entry, info, actions)
  return renderEntry(slotKey, Comp, kit, standard, injected, slotInjected, ownerProps, hookContext, hasHookContext)
}

function SessionMaybeEntryBody({ entry, ownerProps, info, slotKey, slotInjected, hookContext, hasHookContext }: {
  entry: StoredEntry
  ownerProps: object
  info: SessionMaybeProvideInfo
  slotKey: string
  slotInjected: BoundSlotInject
  hookContext: unknown
  hasHookContext: boolean
}) {
  const host = useHost()
  const Comp = entry.component as FC<InjectedProps>
  const { kit, standard, actions } = standardKit(host, entry, 'session-maybe', info)
  const injected = cachedSessionMaybeInject(entry, info, actions)
  return renderEntry(slotKey, Comp, kit, standard, injected, slotInjected, ownerProps, hookContext, hasHookContext)
}

/**
 * Session-maybe identity: adoption — the ONLY behavior (there is no
 * hold-identity-forever mode). An incarnation born session-less ADOPTS the
 * first session that arrives: identity holds across that one transition
 * (undefined → first id), so a blank shell's DOM survives the moment a
 * session appears. From then on the entry behaves exactly like a strict
 * session entry: switching to a DIFFERENT session remounts (component-local
 * state must not leak between sessions), and dropping back to no-session
 * remounts into a fresh blank incarnation, which will adopt again.
 * Component-local per-session state therefore clears by construction; state
 * that must SURVIVE a switch belongs in session-bound sources (machine,
 * store, hooks) — the existing layering rule, now load-bearing.
 */
function SessionMaybeEntry({ entry, ownerProps, slotKey, slotInjected, hookContext, hasHookContext }: {
  entry: StoredEntry
  ownerProps: object
  slotKey: string
  slotInjected: BoundSlotInject
  hookContext: unknown
  hasHookContext: boolean
}) {
  const info = useSessionMaybeProvideInfo()
  // The child key is an incarnation counter, NOT the session id: adoption
  // must keep the key constant across undefined → first id. Bookkeeping
  // lives in this stable (unkeyed) wrapper via the render-phase setState
  // form (React's sanctioned derived-state pattern: setState during render
  // of the same component re-renders once before children mount, and the
  // guard conditions make it convergent — StrictMode-safe).
  const [state, setState] = useState<MaybeIncarnation>(FIRST_INCARNATION)
  let { adopted, epoch } = state
  if (info.sessionId !== undefined && adopted === undefined) {
    // Adoption: same epoch — no remount.
    adopted = info.sessionId
    setState({ adopted, epoch })
  } else if (adopted !== undefined && info.sessionId !== undefined && info.sessionId !== adopted) {
    // Post-adoption session switch: next incarnation, born already adopted.
    adopted = info.sessionId
    epoch += 1
    setState({ adopted, epoch })
  } else if (adopted !== undefined && info.sessionId === undefined) {
    // Back to no-session: next incarnation, born blank (adopts anew later).
    adopted = undefined
    epoch += 1
    setState({ adopted, epoch })
  }
  return (
    <SessionMaybeEntryBody
      key={epoch}
      entry={entry}
      ownerProps={ownerProps}
      info={info}
      slotKey={slotKey}
      slotInjected={slotInjected}
      hookContext={hookContext}
      hasHookContext={hasHookContext}
    />
  )
}

/** Adoption bookkeeping of one session-maybe outlet (see SessionMaybeEntry). */
interface MaybeIncarnation {
  /** Session this incarnation adopted; undefined while born blank and unadopted. */
  readonly adopted: string | undefined
  /** Incarnation counter — the child key; bumps exactly when an incarnation dies. */
  readonly epoch: number
}

const FIRST_INCARNATION: MaybeIncarnation = { adopted: undefined, epoch: 0 }

function RootEntry({ entry, ownerProps, slotKey, slotInjected, hookContext, hasHookContext }: {
  entry: StoredEntry
  ownerProps: object
  slotKey: string
  slotInjected: BoundSlotInject
  hookContext: unknown
  hasHookContext: boolean
}) {
  const host = useHost()
  const Comp = entry.component as FC<InjectedProps>
  const { kit, standard, actions } = standardKit(host, entry, 'root', undefined)
  const injected = cachedRootInject(entry, actions)
  return renderEntry(slotKey, Comp, kit, standard, injected, slotInjected, ownerProps, hookContext, hasHookContext)
}

function entryDiagAttrs(entry: StoredEntry): {
  entryId?: string | undefined
  registrant?: string | undefined
} {
  // Keyed cells (conversation.chat.node) register with `key`, not `id` —
  // surface that discriminant so SlotFailureFace / __XRK_DIAG__ name the kind.
  const entryId = entry.options.id ?? entry.options.key
  return {
    ...(entryId !== undefined ? { entryId } : {}),
    ...(entry.registrant !== undefined ? { registrant: entry.registrant } : {}),
  }
}

function StrictSessionEntry({ slotKey, entry, ownerProps, slotInjected, hookContext, hasHookContext, onEntryError, onRetry }: {
  slotKey: string
  entry: StoredEntry
  ownerProps: object
  slotInjected: BoundSlotInject
  hookContext: unknown
  hasHookContext: boolean
  onEntryError: (error: unknown) => void
  onRetry?: (() => void) | undefined
}) {
  const info = useSessionMaybeProvideInfo()
  if (info.sessionId === undefined) return null
  // Per-session remount rides this key; per-entry remount rides the outer
  // element's entry-identity key (the outlet's guarded() call).
  return (
    <SlotErrorBoundary
      slotKey={slotKey}
      key={info.sessionId}
      onEntryError={onEntryError}
      onRetry={onRetry}
      {...entryDiagAttrs(entry)}
    >
      <SessionEntry
        entry={entry}
        ownerProps={ownerProps}
        info={info as SessionProvideInfo}
        slotKey={slotKey}
        slotInjected={slotInjected}
        hookContext={hookContext}
        hasHookContext={hasHookContext}
      />
    </SlotErrorBoundary>
  )
}

/**
 * Slot outlet layout. Most seats stay `contents` (layout-neutral address).
 * Flex seats get a real box so host CSS can constrain occupants via
 * `[data-slot-layout="row"|"column"]` without hard-coding every slot key.
 * Inline style — beats module sheets that tried to restyle a contents box.
 */
type SlotAnchorLayout = 'contents' | 'row' | 'column' | 'dock'

const ANCHOR_STYLE: Record<SlotAnchorLayout, {
  readonly display: string
  readonly alignItems?: string
  readonly justifyContent?: string
  readonly flexDirection?: 'column'
  readonly flexWrap?: 'nowrap' | 'wrap'
  readonly gap?: number
  readonly minWidth?: number | string
  readonly maxWidth?: number | string
  readonly flex?: string
  readonly width?: string
  readonly boxSizing?: string
  readonly margin?: string
}> = {
  contents: { display: 'contents' },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
    flex: '1 1 auto',
  },
  column: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    width: '100%',
    minWidth: 0,
  },
  // Under-composer band: stats + ambient readouts share one centered row.
  dock: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexWrap: 'nowrap',
    gap: 10,
    width: '100%',
    maxWidth: 'min(var(--dsh-composer-card-max-width), 100%)',
    minWidth: 0,
    boxSizing: 'border-box',
    margin: '0 auto',
  },
}

/** Slots that need a real layout box (extend here — not in every host CSS). */
const SLOT_ANCHOR_LAYOUT: Readonly<Record<string, Exclude<SlotAnchorLayout, 'contents'>>> = {
  'conversation.session.header.actions': 'row',
  'conversation.session.header.utilities': 'row',
  'conversation.input.left': 'row',
  'conversation.input.right': 'row',
  // Model seat must be a real flex item: `display:contents` made InputBar's
  // mid-band max-width / shrink rules no-ops, so long Flash names forced a
  // two-row toolbar while the card still had room for one ellipsized row.
  'conversation.input.model': 'row',
  // Stats + preset share one centered row under the composer card.
  'conversation.composer.dock': 'dock',
  'settings.general.item': 'column',
}

function slotAnchorLayout(slotKey: string): SlotAnchorLayout {
  return SLOT_ANCHOR_LAYOUT[slotKey] ?? 'contents'
}

function SlotOutlet({ slotKey, ownerProps, opts }: {
  slotKey: string
  ownerProps: object
  opts?: (RenderOpts & ChainRenderOpts) | undefined
}) {
  const host = useHost()
  // Version tick drives entries() re-read; the host batches per microtask.
  useSyncExternalStore(
    fn => host.subscribe(slotKey, fn),
    () => host.getVersion(slotKey),
  )
  // Locale revision tick: a locale switch re-renders every outlet, and entry
  // bodies re-derive their `t` seat at the new revision (fresh identity).
  useLocaleRevision(host.locale)
  const sessionInfo = useSessionMaybeProvideInfo()
  const layout = slotAnchorLayout(slotKey)
  const content = renderOutletContent(host, slotKey, ownerProps, opts, sessionInfo)
  // Composer input.left/right ride a real row box so plugins can share a flex
  // line — but an empty box with `flex: 1 1 auto` still ate free space and
  // invents a gap in the trailing tool row (meter glued to model, send
  // stranded). List empties return `<>{null}</>` (Fragment), not bare null —
  // blank detection must unwrap. Hug content; hide when nothing to show.
  // Model seat: same hug + shrink (never `flex: 1 1 auto` grow).
  // Header actions/utilities: same hug — grow made phone meta chips look
  // deliberately centered in the second title row.
  const composerSide =
    slotKey === 'conversation.input.left'
    || slotKey === 'conversation.input.right'
    || slotKey === 'conversation.input.model'
  const headerChrome =
    slotKey === 'conversation.session.header.actions'
    || slotKey === 'conversation.session.header.utilities'
  const composerDock = slotKey === 'conversation.composer.dock'
  const empty = isBlankReactNode(content)
  const style = layout === 'row' && (composerSide || headerChrome)
    ? (empty
      ? { display: 'none' as const }
      : {
          ...ANCHOR_STYLE.row,
          flex: '0 1 auto',
          // Header keeps gap between Jobs / Status; composer sides own
          // spacing on their children.
          ...(composerSide ? { gap: 0 } : { gap: 8 }),
        })
    : layout === 'dock' && composerDock && empty
      ? { display: 'none' as const }
      : ANCHOR_STYLE[layout]
  // Anchor contract: every slot render site exposes a stable
  // `[data-slot="<key>"]` wrapper (+ `data-slot-layout`). Fallback / crash-face
  // / empty still ride inside so the anchor never flickers with registration.
  return (
    <div
      data-slot={slotKey}
      data-slot-layout={layout}
      style={style}
    >
      {content}
    </div>
  )
}

function dryCellSummary(entries: readonly StoredEntry[], id: string | undefined): string | undefined {
  const hit = entries.find(e => e.options.id === id)
  return hit === undefined ? undefined : entryCrashSummary.get(hit)
}

/** Last crash line for a keyed cell (any abdicated registrant sharing the key). */
function keyedCrashSummary(
  entries: readonly StoredEntry[],
  entryKey: string | undefined,
): string | undefined {
  if (entryKey === undefined) return undefined
  for (const entry of entries) {
    if (entry.options.key !== entryKey) continue
    const summary = entryCrashSummary.get(entry)
    if (summary !== undefined) return summary
  }
  return undefined
}

/** Kind dispatch behind the outlet anchor (single/keyed/list/chain, fallbacks, crash faces). */
function renderOutletContent(
  host: SlotRendererHost,
  slotKey: string,
  ownerProps: object,
  opts: (RenderOpts & ChainRenderOpts) | undefined,
  sessionInfo: SessionMaybeProvideInfo,
): ReactNode {
  const spec = host.specOf(slotKey)
  // Undeclared (or no-longer-declared) keys render empty: a declaring entry's
  // unload returns the slot to the undeclared state while retained elements
  // may still be mounted — natural empty, not an ownership failure.
  if (!spec) return null
  const strictSessionAbsent = spec.scope === 'session' && sessionInfo.sessionId === undefined
  if (strictSessionAbsent && (spec.kind !== 'chain' || !opts?.overlay)) {
    return <>{opts?.fallback ?? null}</>
  }
  // An absent strict overlay chain follows its ordinary empty-election path,
  // preserving the Fragment/fallback-wrapper shape across session arrival.
  const entries = strictSessionAbsent ? [] : host.entriesOf(slotKey)
  const slotInjected = cachedSlotInject(spec.inject)

  // The boundary must wrap the Entry ELEMENT, not live inside it: inject
  // factories and kit synthesis run in the Entry body and must land in the
  // per-entry fallback rather than escaping to the tree above.
  const guarded = (entry: StoredEntry, key?: string | number, owner: object = ownerProps) => {
    const hasHookContext = opts !== undefined && Object.hasOwn(opts, 'hookContext')
    const hookContext = opts?.hookContext
    // Shadowing kinds abdicate on crash (the cell falls to its next
    // survivor); chain reports without abdicating — election alternatives
    // resolve at select time, and retiring a crashed elected entry would
    // change the static crash face.
    const onEntryError = (error: unknown) => {
      entryCrashSummary.set(entry, shortError(error))
      host.reportEntryError(slotKey, entry, error, { abdicate: spec.kind !== 'chain' })
    }
    const onRetry = (): void => {
      host.reviveEntry(slotKey, entry)
    }
    return spec.scope === 'session'
      ? (
        <StrictSessionEntry
          slotKey={slotKey}
          entry={entry}
          ownerProps={owner}
          slotInjected={slotInjected}
          hookContext={hookContext}
          hasHookContext={hasHookContext}
          onEntryError={onEntryError}
          onRetry={onRetry}
          key={key}
        />
      )
      : (
        <SlotErrorBoundary
          slotKey={slotKey}
          key={key}
          onEntryError={onEntryError}
          onRetry={onRetry}
          {...entryDiagAttrs(entry)}
        >
          {spec.scope === 'session-maybe'
            ? (
              <SessionMaybeEntry
                entry={entry}
                ownerProps={owner}
                slotKey={slotKey}
                slotInjected={slotInjected}
                hookContext={hookContext}
                hasHookContext={hasHookContext}
              />
            )
            : (
              <RootEntry
                entry={entry}
                ownerProps={owner}
                slotKey={slotKey}
                slotInjected={slotInjected}
                hookContext={hookContext}
                hasHookContext={hasHookContext}
              />
            )}
        </SlotErrorBoundary>
      )
  }
  // A cell whose every registration abdicated is a failure state. Prefer the
  // owner's fallback when provided (chat JsonBlock) so product surfaces do not
  // strand readers on a __XRK_DIAG__ face; otherwise keep the crash face with
  // whatever summary the boundary recorded. Retry revives abdicated entries
  // for this cell so the next outlet pass remounts them.
  const reviveCell = (cellId?: string | undefined): void => {
    const kind = spec.kind
    for (const entry of host.entriesOf(slotKey)) {
      if (cellId !== undefined) {
        const cell = kind === 'keyed' ? entry.options.key : kind === 'list' ? entry.options.id : undefined
        if (cell !== cellId) continue
      }
      host.reviveEntry(slotKey, entry)
    }
  }
  const deadCell = (entryKey?: string | undefined, summary?: string | undefined) => (
    <SlotFailureFace
      slotKey={slotKey}
      {...(entryKey !== undefined ? { entryId: entryKey } : {})}
      {...(summary !== undefined ? { summary } : {})}
      onRetry={() => { reviveCell(entryKey) }}
    />
  )

  if (spec.kind === 'single') {
    const entry = host.entriesOfSlot(slotKey)[0]
    if (!entry) {
      if (entries.length === 0) return <>{opts?.fallback ?? null}</>
      if (opts?.fallback != null) return <>{opts.fallback}</>
      return deadCell()
    }
    return guarded(entry, entryKeyOf(entry))
  }
  if (spec.kind === 'keyed') {
    const entry = host.entriesOfSlot(slotKey).find(e => e.options.key === opts?.entryKey)
    if (!entry) {
      const occupied = entries.some(e => e.options.key === opts?.entryKey)
      if (!occupied) return <>{opts?.fallback ?? null}</>
      // Abdicated keyed cell: product owners (conversation.chat.node) pass a
      // JsonBlock fallback — use it. Crash detail stays in __XRK_DIAG__.recent.
      if (opts?.fallback != null) return <>{opts.fallback}</>
      return deadCell(opts?.entryKey, keyedCrashSummary(entries, opts?.entryKey))
    }
    return guarded(entry, entryKeyOf(entry))
  }
  if (spec.kind === 'chain') {
    // Entries arrive priority-sorted from the ledger (the core orders at
    // register, ties keep registration sequence). Selectors are pure
    // functions of the owner props (register-face contract), so the routing
    // pass runs per render with zero mount side effects: the first non-null
    // election renders, decliners never mount.
    let elected: ReactNode = null
    for (const entry of entries) {
      let matched: unknown
      try {
        // Chain entries always carry select (SlotCore register validation).
        matched = (entry.select as (owner: object) => unknown)(ownerProps)
      } catch (error) {
        // A throwing selector is a registrant contract breach (select MUST be
        // pure and total), but it runs before the entry's SlotErrorBoundary
        // exists — uncontained it would black out the whole owner region. So
        // it degrades to a decline: the chain and the fallback stay intact,
        // and the breach is reported like a crashed entry.
        slotDiag.error('chain selector crashed (treating as declined)', {
          slotKey,
          ...entryDiagAttrs(entry),
          error,
        })
        continue
      }
      // Decline both `null` and `undefined`: a selector that returns
      // `undefined` used to elect with `matched: undefined`, and chain
      // components that read `matched.lanes` / `matched.modified` crashed
      // the entry (xrkh-better-sidebar turnTail: reading 'modified').
      if (matched != null) {
        elected = guarded(entry, entryKeyOf(entry), { ...ownerProps, matched })
        break
      }
    }
    if (opts?.overlay) {
      // Overlay chain (ChainRenderOpts.overlay): the fallback stays mounted
      // through elections — hidden via inline display:none (decisive over any
      // author CSS), shown via display:contents so the wrapper never affects
      // the owner's layout. The wrapper's tree position is constant, so React
      // reconciles instead of remounting and fallback state survives takeover.
      return (
        <>
          <div
            data-chain-overlay-fallback={slotKey}
            style={{ display: elected === null ? 'contents' : 'none' }}
          >
            {opts.fallback ?? null}
          </div>
          {elected}
        </>
      )
    }
    return elected ?? <>{opts?.fallback ?? null}</>
  }
  // list: one row per id cell — the cell's shadowing winner, or the crash
  // face once every entry of the cell abdicated (a dry cell must not
  // silently drop its row). Row sequence: registration order refined by
  // explicit order, optional id filter, as before shadowing existed.
  const winners = host.entriesOfSlot(slotKey)
  const rows: { entry: StoredEntry | undefined; id: string | undefined; order: number }[] = winners.map(entry => ({
    entry,
    id: entry.options.id,
    order: entry.options.order ?? 0,
  }))
  const rowIds = new Set(rows.map(row => row.id))
  for (const entry of entries) {
    if (rowIds.has(entry.options.id)) continue
    rowIds.add(entry.options.id)
    // Dry cells anchor their row at the cell head's declared order.
    rows.push({ entry: undefined, id: entry.options.id, order: entry.options.order ?? 0 })
  }
  let list = [...rows].sort((a, b) => a.order - b.order)
  if (opts?.only !== undefined) list = list.filter(item => item.id === opts.only)
  if (opts?.except !== undefined && opts.except.length > 0) {
    const drop = new Set(opts.except)
    list = list.filter(item => item.id === undefined || !drop.has(item.id))
  }
  if (list.length === 0) return <>{opts?.fallback ?? null}</>
  // Winner rows key by entry identity (see entryKeyOf); dry-cell rows key by
  // id — the disjoint prefixes keep the two namespaces from colliding.
  return (
    <>
      {list.map((item, i) => item.entry !== undefined
        ? guarded(item.entry, `e${entryKeyOf(item.entry)}`)
        : (
          <SlotFailureFace
            slotKey={slotKey}
            key={`x${item.id ?? i}`}
            {...(item.id !== undefined ? { entryId: item.id } : {})}
            summary={dryCellSummary(entries, item.id)}
            onRetry={() => { reviveCell(item.id) }}
          />
        ))}
    </>
  )
}

/** Root outlet: the shell's single ctx-level render entry — an unregistered 'root' is a boot-order failure, never a silent blank. */
function RootOutlet({ ownerProps }: { ownerProps: object }) {
  const host = useHost()
  useSyncExternalStore(
    fn => host.subscribe('root', fn),
    () => host.getVersion('root'),
  )
  useLocaleRevision(host.locale)
  const entry = host.entriesOfSlot('root')[0]
  if (!entry) {
    // Registrations exist but every one abdicated: the shadowing collapse ran
    // dry, so the crash face replaces the tree (registered-but-broken is a
    // crash, not the boot-order assembly failure below).
    if (host.entriesOf('root').length > 0) {
      return (
        <SlotFailureFace
          slotKey="root"
          onRetry={() => {
            for (const candidate of host.entriesOf('root')) host.reviveEntry('root', candidate)
          }}
        />
      )
    }
    throw new SlotAssemblyError("renderSlot('root') before any 'root' registration (boot order)")
  }
  // Same anchor contract as SlotOutlet: 'root' is a slot like any other, and
  // display:contents keeps the wrapper out of the shell's layout.
  return (
    <div data-slot="root" data-slot-layout="contents" style={ANCHOR_STYLE.contents}>
      <SlotErrorBoundary
        slotKey="root"
        key={entryKeyOf(entry)}
        onEntryError={(error) => { host.reportEntryError('root', entry, error, { abdicate: true }) }}
        onRetry={() => { host.reviveEntry('root', entry) }}
        {...entryDiagAttrs(entry)}
      >
        <RootEntry
          entry={entry}
          ownerProps={ownerProps}
          slotKey="root"
          slotInjected={EMPTY_SLOT_INJECT}
          hookContext={undefined}
          hasHookContext={false}
        />
      </SlotErrorBoundary>
    </div>
  )
}

/**
 * Build the renderer the shell installs into the runtime SlotRegistry
 * (ctx.slots.install(createSlotRenderer()) at boot; the service owns the
 * install/renderSlot contract and the double-install/not-installed throws).
 * @returns the renderer.
 */
export function createSlotRenderer(): SlotRenderer {
  return {
    renderRoot(host, ownerProps) {
      return (
        <HostContext.Provider value={host}>
          <SessionMaybeProvider>
            <RootOutlet ownerProps={ownerProps} />
          </SessionMaybeProvider>
        </HostContext.Provider>
      )
    },
  }
}
