/**
 * Host transport for the settings-namespace scope contract. The contract types
 * live in `client-runtime` (the common dependency of every feature that
 * owns a preference); this file owns the wire behavior and the invalidation
 * subscription, both of which are Settings-surface concerns.
 */

import { Service } from '@xrkseek/cordis'
import type { Context } from '@xrkseek/cordis'
import type {
  ConnectionHandle, IApiClient, SettingsNamespaceView, SettingsPathOpView,
} from '@xrkseek/xrk-api-remotes/client'
import { rehydrateSchema, validateDraft } from '@xrkseek/client-schema-form'
import {
  createSnapshotStore, type SettingsScope, type SettingsScopePathOp,
  type SettingsScopeSnapshot, type SettingsScopeSpec, type SnapshotStore,
} from '@xrkseek/client-runtime/client'
// Type-only, and deliberately NOT `@xrkseek/xrk-api-remotes/client`: this
// package is reachable from the Host build graph through its feature-package
// callers, and api-remotes' Client face imports a Host-tsdown-generated
// `/remote` artifact, which would deadlock the Host tsc phase. The gateway's
// Client half declares `ctx.remote` with no generated import, and the
// allowlist's `types` subpath is a pure-type source file, so the pair supplies
// `$on` and its key face without dragging a build artifact in. The runtime
// `remote` injection belongs to whoever calls bindSettingsScope: the
// subscription is registered on the caller's own context.
import type {} from '@xrkseek/xrk-api-remotes/client'
import type {} from '@xrkseek/xrk-api-remotes/types'
// The forwarded event's own declaration: `$on`'s key face is
// `Extract<keyof Events, keyof Selection>`, so the allowlist alone resolves to
// never — the owning package's client-safe, type-only subpath supplies the
// cordis `Events` entry (and with it the branded `SettingsNamespace`).
import type {} from '@xrkseek/xrk-settings/types'
type SettingsFace = Pick<IApiClient, 'settings'>

/**
 * Serializes one namespace's Host reads and writes behind a snapshot store.
 * Reads never block plugin activation; writes carry the latest known
 * namespace revision and teardown waits for the operation already crossing
 * the wire.
 */
export class SettingsScopeController<T> implements SettingsScope<T> {
  private readonly store: SnapshotStore<SettingsScopeSnapshot<T>>
  private tail: Promise<void> = Promise.resolve()
  private readGeneration = 0
  private writeGeneration = 0
  private disposed = false

  /**
   * @param api - settings wire face.
   * @param spec - namespace identity and optional narrowing decoder.
   * @param persistence - remote browsers remain process-local because settings RPCs are loopback-only.
   */
  constructor(
    private readonly api: SettingsFace,
    private readonly spec: SettingsScopeSpec<T>,
    private readonly persistence: 'host' | 'memory' = 'host',
  ) {
    this.store = createSnapshotStore<SettingsScopeSnapshot<T>>({
      status: persistence === 'host' ? 'loading' : 'unavailable',
      value: undefined,
      base: undefined,
      user: undefined,
      revision: undefined,
      writable: false,
      mode: persistence,
    })
  }

  /** @returns the current sync snapshot (stable reference until the next change). */
  getSnapshot(): SettingsScopeSnapshot<T> {
    return this.store.getSnapshot()
  }

  /**
   * Observe snapshot replacements.
   * @param listener - invoked after each snapshot change.
   * @returns the disposer removing this listener.
   */
  subscribe(listener: () => void): () => void {
    return this.store.subscribe(listener)
  }

  /**
   * Queue a Host refresh; a newer read or user write suppresses stale publication.
   * @returns settlement after the queued read completes or is skipped.
   */
  load(): Promise<void> {
    const generation = ++this.readGeneration
    return this.enqueue(() => this.read(generation))
  }

  /**
   * Queue one field write; see {@link SettingsScope.set} for the ordering,
   * revision, and recovery contract.
   * @param field - scalar field inside the namespace section.
   * @param value - JSON-shaped value selected by the user.
   * @returns settlement after the write and any latest-write recovery read.
   */
  set(field: string, value: unknown): Promise<void> {
    return this.write([{ op: 'set', path: [field], value }])
  }

  /**
   * Queue one field clear; see {@link SettingsScope.unset} for the ordering,
   * revision, and recovery contract.
   * @param field - scalar field inside the namespace section.
   * @returns settlement after the clear and any latest-write recovery read.
   */
  unset(field: string): Promise<void> {
    return this.write([{ op: 'unset', path: [field] }])
  }

  /**
   * Queue several path ops in one Host mutate; see {@link SettingsScope.patch}.
   * @param ops - path edits applied atomically by the Host.
   * @returns settlement after the write and any latest-write recovery read.
   */
  patch(ops: readonly SettingsScopePathOp[]): Promise<void> {
    if (ops.length === 0) return Promise.resolve()
    return this.write(ops.map((op): SettingsPathOpView => (
      op.op === 'set'
        ? { op: 'set', path: [...op.path], value: op.value }
        : { op: 'unset', path: [...op.path] }
    )))
  }

  private write(ops: SettingsPathOpView[]): Promise<void> {
    this.readGeneration += 1
    const generation = ++this.writeGeneration
    // Publish the intended section immediately so dual consumers (e.g. Boss
    // 装扮 in ui-workspace + Overview PresenceBall in ui-plan) do not wait on
    // the Host round-trip. Revision fencing still uses the last confirmed Host
    // revision; accept()/read() reconcile with Host truth when the wire lands.
    this.publishOptimistic(ops)
    return this.enqueue(async () => {
      const mutateOnce = async (): Promise<'ok' | 'conflict' | 'fail'> => {
        const revision = this.getSnapshot().revision
        let response: Awaited<ReturnType<SettingsFace['settings']['mutate']>>
        try {
          response = await this.api.settings.mutate({
            ns: this.spec.namespace,
            ops,
            ...(revision === undefined ? {} : { expectedRevision: revision }),
          })
        } catch (_settingsWriteFailure) {
          return 'fail'
        }
        // Exhausted mocks / empty responses are transport failures, not conflicts.
        if (response === undefined || response.result === undefined) return 'fail'
        if (!response.result.ok) return 'conflict'
        this.accept(response.result.value, generation === this.writeGeneration)
        return 'ok'
      }

      const first = await mutateOnce()
      if (first === 'ok') return
      if (this.disposed || generation !== this.writeGeneration) return
      // Refresh revision after a conflict or transport failure so the next
      // writer (or our single retry) fences on Host truth — dual plugin binds
      // used to race expectedRevision and drop nick/status writes silently.
      await this.read(++this.readGeneration)
      // Transport/empty failures do not retry mutate — Host state is recovered
      // above, then reject so CardForm / live commits can toast instead of
      // treating the settled promise as a silent success.
      if (first === 'fail') {
        if (!this.disposed && generation === this.writeGeneration) {
          throw new Error('settings write failed')
        }
        return
      }
      if (this.disposed || generation !== this.writeGeneration) return
      const second = await mutateOnce()
      if (second === 'ok') return
      if (!this.disposed && generation === this.writeGeneration) {
        await this.read(++this.readGeneration)
        throw new Error('settings write failed')
      }
    })
  }

  /**
   * Merge path ops into the last ready section and notify subscribers without
   * touching Host revision. Skipped until the first accepted Host view exists.
   */
  private publishOptimistic(ops: SettingsPathOpView[]): void {
    if (this.persistence === 'memory' || this.disposed || ops.length === 0) return
    const current = this.getSnapshot()
    if (current.status !== 'ready' || current.value === undefined) return
    const next = applySettingsPathOps(current.value, ops)
    if (Object.is(next, current.value)) return
    this.store.update((draft) => {
      draft.value = next as T
    })
  }

  /**
   * Stop queued operations and wait for the current wire call to settle.
   * @returns settlement after the controller reaches quiescence.
   */
  async dispose(): Promise<void> {
    this.disposed = true
    this.readGeneration += 1
    this.writeGeneration += 1
    await this.tail
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    if (this.persistence === 'memory' || this.disposed) return Promise.resolve()
    const task = this.tail.then(async () => {
      if (this.disposed) return
      await operation()
    })
    // The returned task carries its own settlement to the caller; the queue
    // tail is kept fulfilled so one failed subscriber cannot strand later operations.
    this.tail = task.catch(() => {})
    return task
  }

  private async read(generation: number): Promise<void> {
    // Coalesce: a newer load/write already invalidated this generation — skip
    // the wire call so a storm of settings/document-updated (MCP overlay ticks)
    // does not serialize dozens of describes behind a stale connecting snapshot.
    if (generation !== this.readGeneration) return
    let response: Awaited<ReturnType<SettingsFace['settings']['describe']>>
    try {
      response = await this.api.settings.describe({})
    } catch (_settingsReadFailure) {
      return
    }
    if (!response.result.ok || this.disposed) return
    const { namespaces, writable } = response.result.value
    const view = namespaces.find(candidate => candidate.ns === this.spec.namespace)
    const publish = generation === this.readGeneration
    if (view === undefined) {
      if (publish) {
        this.store.update((draft) => {
          draft.status = 'unavailable'
          draft.writable = writable
        })
      }
      return
    }
    this.accept(view, publish, writable)
  }

  private accept(view: SettingsNamespaceView, publish: boolean, writable?: boolean): void {
    const decoded = publish ? this.decode(view) : undefined
    this.store.update((draft) => {
      // Always track Host revision/layers so the next write fences correctly,
      // even when a superseded read must not publish its section value.
      draft.revision = view.revision
      draft.base = view.base
      draft.user = view.user
      if (writable !== undefined) draft.writable = writable
      if (!publish) return
      if (decoded === undefined) {
        // Keep last-good value/status (and first-load `loading`) — a schema
        // mismatch must not wipe a working MCP/settings card to empty.
        console.warn(
          `[settings] namespace "${this.spec.namespace}" failed schema decode; keeping last published section`,
        )
        return
      }
      draft.status = 'ready'
      // Keep the prior section reference when Host confirms the same payload
      // (e.g. optimistic write already published). Avoids thrashing dual
      // consumers / EmotionBall for a no-op settlement.
      if (samePlainSection(draft.value, decoded)) return
      draft.value = decoded
    })
  }

  private decode(view: SettingsNamespaceView): T | undefined {
    if (this.spec.decode !== undefined) return this.spec.decode(view.value)
    // Sections are plain objects by construction; schemastery alone would
    // resolve null or an array through object defaults instead of refusing.
    if (typeof view.value !== 'object' || view.value === null || Array.isArray(view.value)) return undefined
    let failure: string | undefined
    try {
      failure = validateDraft(rehydrateSchema(view.schema), view.value)
    } catch (_malformedSchemaEnvelope) {
      // A schema envelope this client cannot rehydrate vouches for no section;
      // the value is treated exactly like a schema-invalid one.
      return undefined
    }
    return failure === undefined ? view.value as T : undefined
  }
}

/** Shallow section equality — keys + `Object.is` on each value. */
function samePlainSection(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || a === null || Array.isArray(a)) return false
  if (typeof b !== 'object' || b === null || Array.isArray(b)) return false
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  for (const key of leftKeys) {
    if (!Object.prototype.hasOwnProperty.call(right, key)) return false
    if (!Object.is(left[key], right[key])) return false
  }
  return true
}

/** Apply Face path ops onto a plain section object (shallow-clone along the path). */
function applySettingsPathOps(value: unknown, ops: readonly SettingsPathOpView[]): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value
  let root: Record<string, unknown> = { ...(value as Record<string, unknown>) }
  let changed = false
  for (const op of ops) {
    const path = op.path
    if (path.length === 0) continue
    if (path.length === 1) {
      const key = String(path[0])
      if (op.op === 'unset') {
        if (!(key in root)) continue
        const next = { ...root }
        delete next[key]
        root = next
        changed = true
        continue
      }
      if (Object.is(root[key], op.value)) continue
      root = { ...root, [key]: op.value }
      changed = true
      continue
    }
    // Nested path: clone each object level, then set/unset the leaf.
    const clone: Record<string, unknown> = { ...root }
    let cursor: Record<string, unknown> = clone
    let ok = true
    for (let i = 0; i < path.length - 1; i += 1) {
      const key = String(path[i])
      const child = cursor[key]
      if (typeof child !== 'object' || child === null || Array.isArray(child)) {
        if (op.op === 'unset') {
          ok = false
          break
        }
        const created: Record<string, unknown> = {}
        cursor[key] = created
        cursor = created
        continue
      }
      const nextChild = { ...(child as Record<string, unknown>) }
      cursor[key] = nextChild
      cursor = nextChild
    }
    if (!ok) continue
    const leaf = String(path[path.length - 1])
    if (op.op === 'unset') {
      if (!(leaf in cursor)) continue
      delete cursor[leaf]
    } else if (Object.is(cursor[leaf], op.value)) {
      continue
    } else {
      cursor[leaf] = op.value
    }
    root = clone
    changed = true
  }
  return changed ? root : value
}

declare module '@xrkseek/cordis' {
  interface Context {
    settingsScope: SettingsScopeBinder
  }
}

type SharedScopeEntry = {
  readonly controller: SettingsScopeController<unknown>
  refs: number
}

/**
 * The settings domain's base service. Features that own a preference reach the
 * settings transport through this service rather than a shared function: the
 * client bundle purity gate forbids cross-plugin value imports and directs
 * cross-plugin collaboration through cordis services
 * (`packages/client/tsdown.client.ts`).
 */
export class SettingsScopeBinder extends Service {
  /**
   * One controller per namespace across plugins. Dual binds (e.g. ui-plan +
   * ui-workspace both own `ui-presence`) must share revision fencing or
   * interleaved `expectedRevision` writes silently drop nick / mood / dress.
   */
  private readonly byNamespace = new Map<string, SharedScopeEntry>()

  /**
   * @param ctx - the providing plugin's context.
   */
  constructor(ctx: Context) {
    super(ctx, 'settingsScope')
  }

  /**
   * Bind one namespace scope to settings and connection invalidations on the
   * CALLER's plugin lifecycle — the service proxy binds `this.ctx` to the
   * caller at call time, so the scope's disposer belongs to the calling fiber.
   * Listeners exist before the initial background read starts, so activation
   * never blocks on the settings transport. The caller injects `connection`
   * for the transport and `remote` for the forwarded settings invalidation.
   * Re-binding the same namespace returns the shared controller (refcount);
   * the first bind's `decode` wins.
   * @param spec - domain-owned namespace contract.
   * @returns the bound scope consumed by the domain's services and rows.
   */
  bind<T>(spec: SettingsScopeSpec<T>): SettingsScope<T> {
    const ctx = this.ctx
    const connection = ctx.get('connection') as ConnectionHandle | undefined
    // Missing connection (early boot / bare test ctx / theme configForms probe):
    // stay process-local rather than throw — community themes acquire forms
    // before every inject settles.
    const persistence = connection?.isLoopback === true ? 'host' : 'memory'
    const api = (connection?.api ?? {
      settings: {
        describe: async () => ({ namespaces: [] }),
        mutate: async () => ({ ok: false }),
      },
    }) as SettingsFace
    let entry = this.byNamespace.get(spec.namespace)
    if (entry === undefined) {
      entry = {
        controller: new SettingsScopeController<unknown>(
          api,
          spec as SettingsScopeSpec<unknown>,
          persistence,
        ),
        refs: 0,
      }
      this.byNamespace.set(spec.namespace, entry)
    }
    entry.refs += 1
    const controller = entry.controller as SettingsScopeController<T>
    const owned = entry
    ctx.effect(() => {
      const refresh = (namespace?: string): void => {
        if (namespace !== undefined && namespace !== spec.namespace) return
        void controller.load()
      }
      const remote = ctx.get('remote') as Context['remote'] | undefined
      const disposers: Array<() => void> = [
        ctx.on('connection/reset', () => { refresh() }),
      ]
      if (remote !== undefined && typeof remote.$on === 'function') {
        disposers.push(remote.$on('settings/document-updated', refresh))
      }
      void controller.load()
      return async () => {
        for (const dispose of disposers) dispose()
        const current = this.byNamespace.get(spec.namespace)
        if (current !== owned) return
        current.refs -= 1
        if (current.refs > 0) return
        this.byNamespace.delete(spec.namespace)
        await controller.dispose()
      }
    }, `ui-settings: ${spec.namespace} settings scope`)
    return controller
  }
}
