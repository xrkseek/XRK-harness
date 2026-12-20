/** The workspace-inject card's staged form over the `workspace-inject` namespace. */

import type { SettingsScope, SnapshotStore } from '@xrkseek/client-runtime/client'
import {
  CardForm,
  numberField,
  type CardActions,
  type CardFieldState,
  type CardShell,
} from './card-form.ts'

/**
 * Namespace of the durable rules/skills inject budget. Must match Face
 * `FACE_PRODUCT_SETTINGS_NAMESPACES` (`workspace-inject`).
 */
export const WORKSPACE_INJECT_NS = 'workspace-inject'

/** Industry OS-home vendor ids (Settings `homeVendors`). */
export const HOME_VENDOR_OPTIONS = [
  { id: 'agents', path: '~/.agents' },
  { id: 'claude', path: '~/.claude' },
  { id: 'codex', path: '~/.codex' },
] as const

/** Workspace convention vendor ids (Settings `workspaceVendors`). */
export const WORKSPACE_VENDOR_OPTIONS = [
  { id: 'agents', path: '.agents' },
  { id: 'claude', path: '.claude' },
  { id: 'codex', path: '.codex' },
  { id: 'cursor', path: '.cursor/rules' },
  { id: 'github', path: '.github' },
] as const

export type HomeVendorId = (typeof HOME_VENDOR_OPTIONS)[number]['id']
export type WorkspaceVendorId = (typeof WORKSPACE_VENDOR_OPTIONS)[number]['id']

/** Base for an extra standing root — mirrors kernel `ExtraStandingRootScope`. */
export type ExtraStandingRootScope = 'home' | 'workspace'

/** One Settings `extraStandingRoots` entry (client mirror of kernel type). */
export interface ExtraStandingRoot {
  readonly scope: ExtraStandingRootScope
  readonly path: string
}

/** Why addExtraRoot rejected a draft path (locale keys map these). */
export type ExtraRootAddError =
  | 'empty'
  | 'absolute'
  | 'outsideHome'
  | 'reserved'
  | 'parent'
  | 'duplicate'
  | 'scope'

const DEFAULT_HOME = HOME_VENDOR_OPTIONS.map((o) => o.id)
const DEFAULT_WORKSPACE = WORKSPACE_VENDOR_OPTIONS.map((o) => o.id)
const RESERVED_EXTRA = new Set(['', '.', '.xrk'])

/** The inject fields this card edits. */
export interface WorkspaceInjectSettings {
  /** Character budget for rules + skills catalog inject (per turn). */
  injectMaxChars?: number
  homeVendors?: readonly string[]
  workspaceVendors?: readonly string[]
  /** Tagged standing overlays (home = OS home, workspace = project). */
  extraStandingRoots?: readonly ExtraStandingRoot[]
  /**
   * @deprecated Prefer {@link extraStandingRoots}; still read until migrate.
   */
  extraWorkspaceRoots?: readonly string[]
  /** Legacy — still read for display until Face hydrate migrates. */
  homeConvention?: boolean
  workspaceConvention?: boolean
}

/** What the workspace-inject card renders. */
export interface WorkspaceInjectCardState extends CardShell {
  /** Character budget for inject. */
  injectMaxChars: CardFieldState
  /** Selected industry home vendors (canonical order). */
  homeVendors: readonly HomeVendorId[]
  /** Selected workspace vendors (canonical order). */
  workspaceVendors: readonly WorkspaceVendorId[]
  /** Extra standing roots (input order). */
  extraStandingRoots: readonly ExtraStandingRoot[]
  /**
   * @deprecated Prefer {@link extraStandingRoots}; workspace paths only for
   * older tests / paint.
   */
  extraWorkspaceRoots: readonly string[]
  /** True when the user layer carries `homeVendors` (or a staged edit does). */
  homeVendorsOverridden: boolean
  /** True when the user layer carries `workspaceVendors` (or a staged edit does). */
  workspaceVendorsOverridden: boolean
  /** True when the user layer carries extra standing roots (or a staged edit). */
  extraRootsOverridden: boolean
  /** True when vendor / extra-root lists differ from Host snapshot. */
  vendorsDirty: boolean
}

/** The registration-side face the card's slot entry injects. */
export interface WorkspaceInjectCardFace extends CardActions {
  hooks: {
    /** Card snapshot bound by the renderer as useWorkspaceInjectCard. */
    workspaceInjectCard: SnapshotStore<WorkspaceInjectCardState>
  }
  toggleHomeVendor: (id: HomeVendorId) => void
  toggleWorkspaceVendor: (id: WorkspaceVendorId) => void
  resetHomeVendors: () => void
  resetWorkspaceVendors: () => void
  /** Add a normalized root under `scope`; returns an error code or `ok`. */
  addExtraRoot: (raw: string, scope?: ExtraStandingRootScope) => ExtraRootAddError | 'ok'
  removeExtraRoot: (root: ExtraStandingRoot | string) => void
  resetExtraRoots: () => void
}

/** Stable UI / dedupe key. */
export function extraStandingRootKey(root: ExtraStandingRoot): string {
  return `${root.scope}:${root.path.toLowerCase()}`
}

/** Display label: `~/path` for home, bare path for workspace. */
export function formatExtraStandingRootLabel(root: ExtraStandingRoot): string {
  return root.scope === 'home' ? `~/${root.path}` : root.path
}

/** Live compose preview while drafting (same shapes as list labels). */
export function formatExtraStandingRootPreview(
  scope: ExtraStandingRootScope,
  pathRel: string,
): string {
  return formatExtraStandingRootLabel({ scope, path: pathRel })
}

/**
 * Browser-side home absolute → relative rewrite (no `os.homedir`).
 * Strips `~/`, `/Users/…/`, `C:/Users/…/`, `/home/…/` prefixes.
 */
function relativizeHomeDraft(raw: string): {
  readonly ok: true
  readonly value: string
} | {
  readonly ok: false
  readonly error: ExtraRootAddError
} {
  let s = raw.trim().replace(/\\/g, '/')
  while (s.startsWith('./')) s = s.slice(2)
  if (s === '~') return { ok: false, error: 'empty' }
  if (s.startsWith('~/')) s = s.slice(2)

  const absolute = s.startsWith('/') || /^[a-zA-Z]:\//.test(s)
  if (absolute) {
    const patterns = [
      /^[a-zA-Z]:\/[Uu]sers\/[^/]+\/(.+)$/,
      /^\/[Uu]sers\/[^/]+\/(.+)$/,
      /^\/home\/[^/]+\/(.+)$/,
    ]
    let stripped: string | undefined
    for (const re of patterns) {
      const m = s.match(re)
      if (m?.[1]) {
        stripped = m[1]
        break
      }
    }
    if (stripped === undefined) return { ok: false, error: 'outsideHome' }
    s = stripped
  }

  s = s.replace(/\/+/g, '/').replace(/\/$/, '')
  if (!s) return { ok: false, error: 'empty' }
  if (RESERVED_EXTRA.has(s.toLowerCase())) return { ok: false, error: 'reserved' }
  if (s.startsWith('/') || s.startsWith('~') || /^[a-zA-Z]:/.test(s)) {
    return { ok: false, error: 'outsideHome' }
  }
  const parts = s.split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..')) {
    return { ok: false, error: 'parent' }
  }
  return { ok: true, value: s }
}

/**
 * Normalize a draft path for Settings compose.
 * Home scope accepts Desktop folders via relative, `~/…`, or absolute-under-home paste.
 * Workspace scope stays project-relative only.
 */
export function normalizeExtraRootDraft(
  raw: string,
  scope: ExtraStandingRootScope = 'workspace',
): {
  readonly ok: true
  readonly value: string
} | {
  readonly ok: false
  readonly error: ExtraRootAddError
} {
  if (scope === 'home') return relativizeHomeDraft(raw)

  let s = raw.trim().replace(/\\/g, '/')
  while (s.startsWith('./')) s = s.slice(2)
  if (s.startsWith('~/')) return { ok: false, error: 'absolute' }
  s = s.replace(/\/+/g, '/').replace(/\/$/, '')
  if (!s) return { ok: false, error: 'empty' }
  if (RESERVED_EXTRA.has(s.toLowerCase())) return { ok: false, error: 'reserved' }
  if (s.startsWith('/') || s.startsWith('~') || /^[a-zA-Z]:/.test(s)) {
    return { ok: false, error: 'absolute' }
  }
  const parts = s.split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..')) {
    return { ok: false, error: 'parent' }
  }
  return { ok: true, value: s }
}

function canonicalizeHome(ids: readonly HomeVendorId[]): HomeVendorId[] {
  const set = new Set(ids)
  return DEFAULT_HOME.filter((id) => set.has(id))
}

function canonicalizeWorkspace(ids: readonly WorkspaceVendorId[]): WorkspaceVendorId[] {
  const set = new Set(ids)
  return DEFAULT_WORKSPACE.filter((id) => set.has(id))
}

function asHomeVendors(value: unknown, legacy?: boolean): HomeVendorId[] {
  if (Array.isArray(value)) {
    const allowed = new Set<string>(DEFAULT_HOME)
    return canonicalizeHome(
      value
        .filter((x): x is string => typeof x === 'string')
        .filter((x): x is HomeVendorId => allowed.has(x)),
    )
  }
  if (legacy === false) return []
  return [...DEFAULT_HOME]
}

function asWorkspaceVendors(value: unknown, legacy?: boolean): WorkspaceVendorId[] {
  if (Array.isArray(value)) {
    const allowed = new Set<string>(DEFAULT_WORKSPACE)
    return canonicalizeWorkspace(
      value
        .filter((x): x is string => typeof x === 'string')
        .filter((x): x is WorkspaceVendorId => allowed.has(x)),
    )
  }
  if (legacy === false) return []
  return [...DEFAULT_WORKSPACE]
}

function asExtraStandingRoots(
  standing: unknown,
  legacyWorkspace?: unknown,
): ExtraStandingRoot[] {
  const out: ExtraStandingRoot[] = []
  const seen = new Set<string>()
  const push = (root: ExtraStandingRoot) => {
    const key = extraStandingRootKey(root)
    if (seen.has(key)) return
    seen.add(key)
    out.push(root)
  }
  if (Array.isArray(standing)) {
    for (const item of standing) {
      if (typeof item === 'string') {
        const n = normalizeExtraRootDraft(item, 'workspace')
        if (n.ok) push({ scope: 'workspace', path: n.value })
        continue
      }
      if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
      const rec = item as Record<string, unknown>
      const scope = rec.scope === 'home' || rec.scope === 'workspace' ? rec.scope : undefined
      if (scope === undefined || typeof rec.path !== 'string') continue
      const n = normalizeExtraRootDraft(rec.path, scope)
      if (!n.ok) continue
      push({ scope, path: n.value })
    }
  }
  if (Array.isArray(legacyWorkspace)) {
    for (const item of legacyWorkspace) {
      if (typeof item !== 'string') continue
      const n = normalizeExtraRootDraft(item, 'workspace')
      if (n.ok) push({ scope: 'workspace', path: n.value })
    }
  }
  return out
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function sameExtraRoots(
  a: readonly ExtraStandingRoot[],
  b: readonly ExtraStandingRoot[],
): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]!.scope !== b[i]!.scope || a[i]!.path !== b[i]!.path) return false
  }
  return true
}

function userHas(scope: SettingsScope<WorkspaceInjectSettings>, field: string): boolean {
  const user = scope.getSnapshot().user
  return user !== undefined
    && typeof user === 'object'
    && !Array.isArray(user)
    && Object.hasOwn(user as object, field)
}

/** Bridges the `workspace-inject` scope onto the card's staged form. */
export class WorkspaceInjectCardController {
  private readonly form: CardForm<WorkspaceInjectSettings>
  private readonly store: SnapshotStore<WorkspaceInjectCardState>
  private readonly scope: SettingsScope<WorkspaceInjectSettings>
  private stagedHome: HomeVendorId[] | undefined
  private stagedWorkspace: WorkspaceVendorId[] | undefined
  private stagedExtra: ExtraStandingRoot[] | undefined
  /** Staged clear of the user-layer allowlist (inherit Face base / defaults). */
  private clearHome = false
  private clearWorkspace = false
  private clearExtra = false

  /** @param scope - the bound settings scope for the `workspace-inject` namespace. */
  constructor(scope: SettingsScope<WorkspaceInjectSettings>) {
    this.scope = scope
    this.form = new CardForm(scope, [numberField('injectMaxChars')])
    this.store = this.form.bind(() => this.projection())
  }

  private hostHome(): HomeVendorId[] {
    const value = this.scope.getSnapshot().value ?? {}
    return asHomeVendors(value.homeVendors, value.homeConvention)
  }

  private hostWorkspace(): WorkspaceVendorId[] {
    const value = this.scope.getSnapshot().value ?? {}
    return asWorkspaceVendors(value.workspaceVendors, value.workspaceConvention)
  }

  private hostExtra(): ExtraStandingRoot[] {
    const value = this.scope.getSnapshot().value ?? {}
    return asExtraStandingRoots(value.extraStandingRoots, value.extraWorkspaceRoots)
  }

  private effectiveHome(): HomeVendorId[] {
    if (this.clearHome) {
      const base = this.scope.getSnapshot().base
      const raw = base && typeof base === 'object' && !Array.isArray(base)
        ? (base as WorkspaceInjectSettings).homeVendors
        : undefined
      return asHomeVendors(raw)
    }
    return this.stagedHome ?? this.hostHome()
  }

  private effectiveWorkspace(): WorkspaceVendorId[] {
    if (this.clearWorkspace) {
      const base = this.scope.getSnapshot().base
      const raw = base && typeof base === 'object' && !Array.isArray(base)
        ? (base as WorkspaceInjectSettings).workspaceVendors
        : undefined
      return asWorkspaceVendors(raw)
    }
    return this.stagedWorkspace ?? this.hostWorkspace()
  }

  private effectiveExtra(): ExtraStandingRoot[] {
    if (this.clearExtra) return []
    return this.stagedExtra ?? this.hostExtra()
  }

  private projection(): WorkspaceInjectCardState {
    const homeVendors = this.effectiveHome()
    const workspaceVendors = this.effectiveWorkspace()
    const extraStandingRoots = this.effectiveExtra()
    const extraWorkspaceRoots = extraStandingRoots
      .filter((r) => r.scope === 'workspace')
      .map((r) => r.path)
    const homeDirty = this.clearHome
      || (this.stagedHome !== undefined && !sameIds(homeVendors, this.hostHome()))
    const workspaceDirty = this.clearWorkspace
      || (this.stagedWorkspace !== undefined && !sameIds(workspaceVendors, this.hostWorkspace()))
    const extraDirty = this.clearExtra
      || (this.stagedExtra !== undefined && !sameExtraRoots(extraStandingRoots, this.hostExtra()))
    const vendorsDirty = homeDirty || workspaceDirty || extraDirty
    const shell = this.form.shell()
    return {
      ...shell,
      dirty: shell.dirty || vendorsDirty,
      injectMaxChars: this.form.field('injectMaxChars'),
      homeVendors,
      workspaceVendors,
      extraStandingRoots,
      extraWorkspaceRoots,
      homeVendorsOverridden: this.clearHome
        ? false
        : this.stagedHome !== undefined || userHas(this.scope, 'homeVendors'),
      workspaceVendorsOverridden: this.clearWorkspace
        ? false
        : this.stagedWorkspace !== undefined || userHas(this.scope, 'workspaceVendors'),
      extraRootsOverridden: this.clearExtra
        ? false
        : this.stagedExtra !== undefined
          || userHas(this.scope, 'extraStandingRoots')
          || userHas(this.scope, 'extraWorkspaceRoots'),
      vendorsDirty,
    }
  }

  private toggleHomeVendor(id: HomeVendorId): void {
    this.clearHome = false
    const current = this.effectiveHome()
    this.stagedHome = canonicalizeHome(
      current.includes(id)
        ? current.filter((x) => x !== id)
        : [...current, id],
    )
    this.store.set(this.projection())
  }

  private toggleWorkspaceVendor(id: WorkspaceVendorId): void {
    this.clearWorkspace = false
    const current = this.effectiveWorkspace()
    this.stagedWorkspace = canonicalizeWorkspace(
      current.includes(id)
        ? current.filter((x) => x !== id)
        : [...current, id],
    )
    this.store.set(this.projection())
  }

  private resetHomeVendors(): void {
    this.stagedHome = undefined
    this.clearHome = userHas(this.scope, 'homeVendors')
    this.store.set(this.projection())
  }

  private resetWorkspaceVendors(): void {
    this.stagedWorkspace = undefined
    this.clearWorkspace = userHas(this.scope, 'workspaceVendors')
    this.store.set(this.projection())
  }

  private addExtraRoot(
    raw: string,
    scope: ExtraStandingRootScope = 'workspace',
  ): ExtraRootAddError | 'ok' {
    if (scope !== 'home' && scope !== 'workspace') return 'scope'
    const n = normalizeExtraRootDraft(raw, scope)
    if (!n.ok) return n.error
    const next: ExtraStandingRoot = { scope, path: n.value }
    const current = this.effectiveExtra()
    if (current.some((r) => extraStandingRootKey(r) === extraStandingRootKey(next))) {
      return 'duplicate'
    }
    this.clearExtra = false
    this.stagedExtra = [...current, next]
    this.store.set(this.projection())
    return 'ok'
  }

  private removeExtraRoot(root: ExtraStandingRoot | string): void {
    this.clearExtra = false
    if (typeof root === 'string') {
      // Legacy: string means workspace path (or a full `scope:path` key).
      const key = root.includes(':') ? root.toLowerCase() : `workspace:${root.toLowerCase()}`
      this.stagedExtra = this.effectiveExtra().filter((r) => extraStandingRootKey(r) !== key)
    } else {
      const key = extraStandingRootKey(root)
      this.stagedExtra = this.effectiveExtra().filter((r) => extraStandingRootKey(r) !== key)
    }
    this.store.set(this.projection())
  }

  private resetExtraRoots(): void {
    this.stagedExtra = undefined
    this.clearExtra = userHas(this.scope, 'extraStandingRoots')
      || userHas(this.scope, 'extraWorkspaceRoots')
    this.store.set(this.projection())
  }

  /**
   * Build the face the card's slot registration injects.
   * @returns the card's snapshot and its form actions.
   */
  inject(): WorkspaceInjectCardFace {
    const actions = this.form.actions()
    return {
      hooks: { workspaceInjectCard: this.store },
      ...actions,
      toggleHomeVendor: (id) => { this.toggleHomeVendor(id) },
      toggleWorkspaceVendor: (id) => { this.toggleWorkspaceVendor(id) },
      resetHomeVendors: () => { this.resetHomeVendors() },
      resetWorkspaceVendors: () => { this.resetWorkspaceVendors() },
      addExtraRoot: (raw, scope) => this.addExtraRoot(raw, scope),
      removeExtraRoot: (root) => { this.removeExtraRoot(root) },
      resetExtraRoots: () => { this.resetExtraRoots() },
      discard: () => {
        this.stagedHome = undefined
        this.stagedWorkspace = undefined
        this.stagedExtra = undefined
        this.clearHome = false
        this.clearWorkspace = false
        this.clearExtra = false
        actions.discard()
        this.store.set(this.projection())
      },
      save: () => {
        void (async () => {
          const ops: Array<
            | { readonly op: 'set'; readonly path: readonly string[]; readonly value: unknown }
            | { readonly op: 'unset'; readonly path: readonly string[] }
          > = []
          if (this.clearHome) {
            ops.push({ op: 'unset', path: ['homeVendors'] })
          } else if (
            this.stagedHome !== undefined
            && !sameIds(this.stagedHome, this.hostHome())
          ) {
            ops.push({ op: 'set', path: ['homeVendors'], value: [...this.stagedHome] })
          }
          if (this.clearWorkspace) {
            ops.push({ op: 'unset', path: ['workspaceVendors'] })
          } else if (
            this.stagedWorkspace !== undefined
            && !sameIds(this.stagedWorkspace, this.hostWorkspace())
          ) {
            ops.push({
              op: 'set',
              path: ['workspaceVendors'],
              value: [...this.stagedWorkspace],
            })
          }
          if (this.clearExtra) {
            ops.push({ op: 'unset', path: ['extraStandingRoots'] })
            ops.push({ op: 'unset', path: ['extraWorkspaceRoots'] })
          } else if (
            this.stagedExtra !== undefined
            && !sameExtraRoots(this.stagedExtra, this.hostExtra())
          ) {
            ops.push({
              op: 'set',
              path: ['extraStandingRoots'],
              value: this.stagedExtra.map((r) => ({ scope: r.scope, path: r.path })),
            })
            // Drop legacy string list so Face migrate / merge stay single-source.
            if (userHas(this.scope, 'extraWorkspaceRoots')) {
              ops.push({ op: 'unset', path: ['extraWorkspaceRoots'] })
            }
          }
          try {
            if (ops.length > 0) await this.scope.patch(ops)
            this.stagedHome = undefined
            this.stagedWorkspace = undefined
            this.stagedExtra = undefined
            this.clearHome = false
            this.clearWorkspace = false
            this.clearExtra = false
            await this.form.save()
          } finally {
            this.store.set(this.projection())
          }
        })()
      },
    }
  }
}
