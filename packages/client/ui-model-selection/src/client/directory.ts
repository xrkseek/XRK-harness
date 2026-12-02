/**
 * Per-session model directory: the ONE state both selection entries share.
 * The /model popup and the composer-seat selector load through the same
 * controller and submit through the same selectModel call, so the host stays
 * the single fact source and the store is one shared echo — a switch made in
 * either entry is what the other shows next.
 */
import type {
  IApiClient, ModelCatalogFailure, ModelProviderGroup, ModelSelection, SessionId, SessionModels,
} from '@xrkseek/xrk-api-remotes/client'
import type { SnapshotStore } from '@xrkseek/client-runtime/client'
import { createSnapshotStore } from '@xrkseek/client-runtime/client'

/**
 * Zod dumps for empty `current.provider` / `current.model` used to surface as
 * raw JSON. Map that (and similar wire noise) to a stable marker the UI
 * localizes as「去设置 → 模型」.
 */
export const NO_MODEL_CONFIGURED_MARKER = 'no-model-configured' as const

/**
 * Client-side deadline for `session.models`. A hung wire (or a coalesce onto
 * a hung prior load after `connection/reset`) must not leave the menu on
 *「正在刷新模型列表…」forever — surface error + Retry instead.
 */
export const MODELS_LOAD_TIMEOUT_MS = 12_000

/** Stable marker localized by ModelSelect / /model popup. */
export const MODELS_LOAD_TIMEOUT_MARKER = 'models-load-timeout' as const

function humanizeModelsError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (message === MODELS_LOAD_TIMEOUT_MARKER) return MODELS_LOAD_TIMEOUT_MARKER
  if (
    /\[\s*"current"\s*,\s*"(provider|model)"\s*\]/.test(message)
    || (message.includes('too_small') && message.includes('current'))
    || (message.includes('Invalid input') && message.includes('"provider"') && message.includes('"model"'))
  ) {
    return NO_MODEL_CONFIGURED_MARKER
  }
  return message
}

async function awaitModelsWithTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(MODELS_LOAD_TIMEOUT_MARKER))
        }, timeoutMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** Directory snapshot both entries render from. */
export interface ModelDirectoryState {
  /** Model selection the host reports for the next assembled step; null before the first load. */
  current: ModelSelection | null
  /**
   * Whether an adapter serves the current selection's provider, as the host reports
   * it — null before the first load, which is NOT the same as blocked. Read
   * this rather than "current matches no group": catalog membership is
   * advisory, so a route serving a model it stopped advertising is missing
   * from the groups yet perfectly usable.
   */
  routable: boolean | null
  /** Successfully loaded provider groups (last good load). */
  groups: readonly ModelProviderGroup[]
  /** Provider-local failures from the last load; usable groups stay usable. */
  failures: readonly ModelCatalogFailure[]
  /** Lifecycle of the in-flight operation. */
  status: 'idle' | 'loading' | 'ready' | 'selecting' | 'error'
  /** Whole-request or selection failure text; null when none. */
  error: string | null
}

/**
 * Public model-selection actions on the session standard kit (mirrors
 * `inputActions`): slot plugins switch / refresh the shared directory without
 * injecting `ctx.modelDirectories`.
 */
export interface ModelSelectionActions {
  /**
   * False for addressed subagent seats (directory stays readable; switch is
   * refused). Recomputed when the standard-kit provider resolves.
   */
  readonly available: boolean
  /**
   * Switch the session route through the same `selectModel` path the composer
   * seat uses. Returns false when unavailable or the Host rejects the pick.
   */
  select(selection: ModelSelection): Promise<boolean>
  /** Soft-refresh the advisory catalog (failures stay on the store). */
  reload(): void
}

/** One session's shared directory controller; disposed with the session scope. */
export class ModelDirectory {
  /** The shared snapshot both entries render from (uSES-safe store). */
  readonly store: SnapshotStore<ModelDirectoryState> = createSnapshotStore<ModelDirectoryState>({
    current: null, routable: null, groups: [], failures: [], status: 'idle', error: null,
  })

  /**
   * Stable standard-kit action face (mirrors `inputActions`): same identity for
   * the directory lifetime; `available` reads the live gate on each access.
   */
  readonly actions: ModelSelectionActions

  /** Latest operation wins; an older response never overwrites a newer one. */
  private generation = 0
  private disposed = false
  /** Coalesce overlapping loads so a fan-out cannot leave the spinner stuck. */
  private inflight: Promise<SessionModels> | undefined
  private trailing = false

  /**
   * @param sessions - the session wire face (captured from the plugin's root connection).
   * @param sessionId - the owning session.
   * @param available - whether this session may use Agent-bound model RPCs.
   * @param loadTimeoutMs - optional override for tests (default {@link MODELS_LOAD_TIMEOUT_MS}).
   */
  constructor(
    private readonly sessions: Pick<IApiClient['sessions'], 'models' | 'selectModel'>,
    private readonly sessionId: SessionId,
    private readonly available: () => boolean,
    private readonly loadTimeoutMs: number = MODELS_LOAD_TIMEOUT_MS,
  ) {
    const directory = this
    this.actions = {
      get available() {
        return directory.available()
      },
      select: (selection) => {
        if (!directory.available()) return Promise.resolve(false)
        return directory.select(selection).then(() => true, () => false)
      },
      reload: () => {
        void directory.load().catch(() => undefined)
      },
    }
  }
  /**
   * Refresh the advisory directory (both entries call this on open).
   * Failure preserves the last good groups and current selection.
   * When a paintable catalog is already on screen, status stays put so a
   * composer-seat reopen does not flash the loading strip (perceived lag).
   * @returns the fresh directory value.
   */
  async load(): Promise<SessionModels> {
    if (this.inflight !== undefined) {
      this.trailing = true
      return this.inflight
    }
    const run = this.loadOnce()
    this.inflight = run
    try {
      return await run
    } finally {
      // Only clear when we still own the slot — resetConnected may have
      // abandoned this run and started a fresher load already.
      if (this.inflight === run) this.inflight = undefined
      if (this.trailing && !this.disposed) {
        this.trailing = false
        void this.load().catch(() => undefined)
      }
    }
  }

  private async loadOnce(): Promise<SessionModels> {
    // Read is allowed on a locked child seat: the chip needs the pinned route.
    // Switching stays refused in select().
    const generation = ++this.generation
    this.store.update((s) => {
      // Soft-refresh: keep the last good paint while the Host round-trips.
      if (s.groups.length === 0) s.status = 'loading'
      s.error = null
    })
    let result: { ok: true; value: SessionModels } | { ok: false; error: { code: string; message: string } }
    try {
      ;({ result } = await awaitModelsWithTimeout(
        this.sessions.models({ sessionId: this.sessionId }),
        this.loadTimeoutMs,
      ))
    } catch (error) {
      if (this.disposed || generation !== this.generation) throw error
      const message = humanizeModelsError(error)
      this.store.update((s) => { s.status = 'error'; s.error = message })
      throw error instanceof Error ? error : new Error(message)
    }
    if (this.disposed || generation !== this.generation) {
      if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
      return result.value
    }
    if (!result.ok) {
      const message = humanizeModelsError(`${result.error.code}: ${result.error.message}`)
      this.store.update((s) => { s.status = 'error'; s.error = message })
      throw new Error(`session.models failed: ${result.error.code}: ${result.error.message}`)
    }
    const { current, routable, groups, failures } = result.value
    // Belt: older Hosts may still send ""/""; treat as unset.
    const normalized =
      current && current.provider.trim() && current.model.trim() ? current : null
    this.store.update((s) => {
      s.current = normalized
      s.routable = normalized ? routable : false
      s.groups = groups
      s.failures = failures
      s.status = 'ready'
      s.error = null
    })
    return { ...result.value, current: normalized, routable: normalized ? routable : false }
  }

  /**
   * Select the complete provider/model/reasoning selection (both entries submit through here). Success
   * updates the shared current; failure surfaces on the store and throws so
   * each entry's own retry surface engages.
   * Echoes the pending selection immediately so the seat checkmark moves on
   * the click rather than after the Host round-trip.
   * @param selection - provider, provider-owned model id, and optional adapter-owned effort.
   */
  async select(selection: ModelSelection): Promise<void> {
    this.assertAvailable()
    const generation = ++this.generation
    const prior = this.store.getSnapshot()
    const priorCurrent = prior.current
    const priorRoutable = prior.routable
    this.store.update((s) => {
      s.status = 'selecting'
      s.error = null
      s.current = selection
      // Optimistic: the user just picked a catalog route. Keep the composer
      // usable during the Host round-trip — a deleted prior model left
      // routable=false and would otherwise keep "select a model" blocking send.
      s.routable = true
    })
    const { result } = await this.sessions.selectModel({
      sessionId: this.sessionId,
      provider: selection.provider,
      model: selection.model,
      ...selection.reasoningEffort === undefined
        ? {}
        : { reasoningEffort: selection.reasoningEffort },
    })
    if (this.disposed || generation !== this.generation) {
      if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
      return
    }
    if (!result.ok) {
      this.store.update((s) => {
        s.current = priorCurrent
        s.routable = priorRoutable
        s.status = 'error'
        s.error = `${result.error.code}: ${result.error.message}`
      })
      throw new Error(`session.selectModel failed: ${result.error.code}: ${result.error.message}`)
    }
    // The Host validated the route before accepting it, so a selection that
    // landed is by construction one it can serve.
    this.store.update((s) => {
      s.current = result.value.selected
      s.routable = true
      s.status = 'ready'
      s.error = null
    })
  }

  /**
   * Drop the previous Host generation's projection and repull it. Clearing
   * first prevents an unconsumed process-local selection from being displayed
   * while the restarted Host has restored the last logged model selection.
   * Also drops any hung `inflight` coalesce so a dead prior `session.models`
   * cannot pin the menu on loading after reconnect.
   */
  resetConnected(): void {
    if (this.disposed) return
    ++this.generation
    this.inflight = undefined
    this.trailing = false
    this.store.update((s) => {
      s.current = null
      s.routable = null
      s.groups = []
      s.failures = []
      s.status = 'idle'
      s.error = null
    })
    void this.load().catch(() => { /* the next menu open remains the explicit retry surface */ })
  }

  /** Scope teardown: late settlements lose write access to the store. */
  dispose(): void {
    this.disposed = true
  }

  private assertAvailable(): void {
    if (!this.available()) {
      throw new Error('model selection is unavailable for addressed subagent sessions')
    }
  }
}
