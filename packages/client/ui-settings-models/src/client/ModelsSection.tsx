/**
 * Models settings section: the provider rows joined from the configurable
 * directory, settings namespaces, and credential states, with one editor
 * card at a time. Rows expose only confirmed API-key state through accessible
 * solid configured or missing dots. A whole-section provider without a
 * configured key renders as its open setup card instead of a row, but only in
 * the first-run posture — no provider on the page can serve requests yet — and
 * only until the user closes that card; the add flow is a card carrying the
 * dormant-provider select. Each card kind owns its own open state, so closing
 * one never discards a draft in another. Every mutation writes through the
 * wire, while a provider removal first requires confirmation; the page
 * re-renders from pushed invalidations or the post-apply reload.
 */

import { memo, useCallback, useState } from 'react'
import type { ReactNode } from 'react'
import type { IApiClient } from '@xrkseek/xrk-api-remotes/client'
import {
  Button,
  IconPlusOutlineRegular,
  Modal,
} from '@xrkseek/client-ui-primitives'
import { FieldChoiceMenu } from './FieldChoiceMenu.tsx'
import type { SnapshotSelectorHook } from '@xrkseek/client-web-react'
import { CustomProviderCard } from './CustomProviderCard.tsx'
import {
  ProviderReorderRow,
  providerReorderAnchor,
  type ProviderDropHalf,
} from './ProviderReorderRow.tsx'
import {
  beginAddingProviderForm,
  beginDeclaringProviderForm,
  clearProviderFormSession,
  patchAddingProviderForm,
  patchDeclaringProviderForm,
  snapshotProviderFormSession,
  type AddingDraftPersist,
  type AddingFormTarget,
  type DeclaringDraftPersist,
  type ProviderFormSession,
} from './provider-form-session.ts'
import {
  defaultModelRoute,
  deriveKeyRef,
  messageOf,
  parseDefaultModelRoute,
  protocolChoices,
  providerUsable,
} from './store.ts'
import type { ModelsSettingsState, ModelsSettingsStore, ProviderRow } from './store.ts'
import { ProviderEditor, type ProviderEditorProps } from './ProviderEditor.tsx'
import type { en } from './locales.ts'
import styles from './ModelsSection.module.css'

function editorTargetFromSession(target: AddingFormTarget): EditorTarget {
  return {
    provider: target.provider,
    displayName: target.displayName,
    settingsNs: target.settingsNs,
    settingsPath: target.settingsPath,
    ...(target.credentialRef !== undefined
      ? { credentialRef: target.credentialRef }
      : {}),
    ...(target.declared === true ? { declared: true } : {}),
  }
}

function sessionTargetFromEditor(target: EditorTarget): AddingFormTarget {
  return {
    provider: target.provider,
    displayName: target.displayName,
    settingsNs: target.settingsNs,
    settingsPath: target.settingsPath,
    ...(target.credentialRef !== undefined
      ? { credentialRef: target.credentialRef }
      : {}),
    ...(target.declared === true ? { declared: true } : {}),
  }
}

/** One-shot Models mount seed from the durable form session. */
type FormBoot = {
  readonly resume: ProviderFormSession
  readonly editing: EditorTarget | undefined
  readonly adding: boolean
  readonly declaring: boolean
}

/**
 * Freeze the durable form at Models mount. Backdrop remount resumes from this
 * clone; any in-page open / cancel / edit bumps `formEpoch` so the frozen
 * seed is not reapplied over a fresh card.
 */
function readFormBoot(): FormBoot {
  const resume = snapshotProviderFormSession()
  if (resume.kind === 'adding') {
    return {
      resume,
      editing: editorTargetFromSession(resume.target),
      adding: true,
      declaring: false,
    }
  }
  if (resume.kind === 'declaring') {
    return {
      resume,
      editing: undefined,
      adding: false,
      declaring: true,
    }
  }
  return {
    resume,
    editing: undefined,
    adding: false,
    declaring: false,
  }
}

/** Injected dependencies of {@link ModelsSection} (slot `inject`). */
export interface ModelsSectionInjected {
  /** The page store (loaded on mount, refreshed on pushed invalidations). */
  controller: ModelsSettingsStore
  /** uSES subscription hook bound to the store. */
  useSnapshot: SnapshotSelectorHook<ModelsSettingsState>
  /** Wire faces the editor writes through. */
  api: Pick<IApiClient, 'settings' | 'credentials' | 'llm'>
  /** Section copy. */
  t: (key: keyof typeof en) => string
}

/**
 * Props delivered by the slot outlet: the inject face spread flat (the
 * renderer erases the share boundary at the render call).
 */
export type ModelsSectionProps = Partial<ModelsSectionInjected>

/** Provider identity shared by row actions and confirmation copy. */
export interface ProviderIdentity {
  /** Stable provider route id. */
  provider: string
  /** Human-facing provider name. */
  displayName: string
}

/** One existing row or dormant directory entry addressed by an editor action. */
interface EditorTarget extends ProviderIdentity {
  settingsNs: string
  settingsPath: readonly string[]
  /** Writable credential identified under this page's conventional reference. */
  credentialRef?: string
  /** The adapter reports this route as one it does not ship (see {@link ProviderEditorProps.declared}). */
  declared?: boolean
}

/** Values that vary around the shared provider-editor rendering. */
interface ProviderEditorRenderProps extends Pick<
  ProviderEditorProps,
  'namespace' | 'api' | 't' | 'readOnly' | 'onClose'
> {
  target: EditorTarget
}

/** Render an editor for either the setup posture or an expanded provider row. */
function renderProviderEditor({ target, ...props }: ProviderEditorRenderProps): ReactNode {
  return (
    <ProviderEditor
      provider={target.provider}
      displayName={target.displayName}
      settingsPath={target.settingsPath}
      {...target.declared === true ? { declared: true } : {}}
      {...props}
    />
  )
}

/**
 * Remove one user-added provider and its page-managed credential. Credential
 * removal comes first so a second-step failure leaves the provider row visible
 * and the whole operation safely retryable; both unsets are idempotent.
 * The settings removal names the profile rather than rebuilding its whole
 * namespace from a partial view.
 * @param api - settings and credential wire faces.
 * @param controller - the page store to refresh.
 * @param target - the provider's settings address and optional managed credential.
 * @returns the failure message, or undefined once the write and reload landed.
 */
export async function removeProviderProfile(
  api: Pick<IApiClient, 'settings' | 'credentials'>,
  controller: ModelsSettingsStore,
  target: { settingsNs: string; settingsPath: readonly string[]; credentialRef?: string },
): Promise<string | undefined> {
  try {
    if (target.credentialRef !== undefined) {
      const credential = await api.credentials.unset({ ref: target.credentialRef })
      if (!credential.result.ok) return credential.result.error.message
    }
    const response = await api.settings.mutate({
      ns: target.settingsNs,
      ops: [{ op: 'unset', path: [...target.settingsPath] }],
    })
    if (!response.result.ok) return response.result.error.message
  } catch (error) {
    // The transport rejected rather than answering; the caller must be able
    // to retry the idempotent operation instead of the row silently staying.
    return messageOf(error)
  }
  // Soft refresh off the critical path — a hard awaited load flips status to
  // loading and holds the delete dialog open for llm.providers + describe.
  void controller.load({ soft: true })
  return undefined
}

/**
 * Whether a whole-section provider still needs its first key: an unconfigured
 * credential opens the setup card instead of showing a row. This is the
 * first-run posture alone — a user who can already reach some provider gets an
 * ordinary row with the missing-key dot, since nothing here is blocking them.
 * @param row - the joined provider row.
 * @param anyUsable - whether any joined row can already serve requests.
 * @returns whether to render the setup card.
 */
export function needsSetup(row: ProviderRow, anyUsable: boolean): boolean {
  if (anyUsable) return false
  if (row.entry.settingsPath.length > 0) return false
  // Keyless brands (e.g. sunflower-free egress) have no credential setup card.
  if (row.apiKeyEnv === undefined) return false
  return row.credential?.configured !== true
}

function targetOf(row: ProviderRow): EditorTarget {
  const managedRef = deriveKeyRef(row.entry.provider)
  const credentialRef = row.apiKeyEnv === managedRef
    && row.credential?.configured === true
    && row.credential.writable
    ? managedRef
    : undefined
  return {
    provider: row.entry.provider,
    displayName: row.entry.displayName,
    settingsNs: row.entry.settingsNs,
    settingsPath: row.entry.settingsPath,
    ...credentialRef === undefined ? {} : { credentialRef },
    // Absent is not "shipped": an adapter that answers nothing leaves the
    // route-level fields only a declared route owns off the card, exactly as
    // it leaves the custom tag off the row.
    ...row.entry.declared === true ? { declared: true } : {},
  }
}

/** Stable visible and accessible identity for one provider target. */
export function providerTargetLabel(target: ProviderIdentity): string {
  return target.provider === target.displayName
    ? target.provider
    : `${target.displayName} (${target.provider})`
}

/** Replace the one provider placeholder in localized destructive-action copy. */
export function providerCopy(template: string, target: ProviderIdentity): string {
  return template.replace('{provider}', () => providerTargetLabel(target))
}

/**
 * Render the Models section content column.
 * @param props - slot-delivered injected dependencies.
 * @returns the section, or null while the shell has not injected yet.
 */
export function ModelsSection(props: ModelsSectionProps): ReactNode {
  const { controller, useSnapshot, api, t } = props
  if (controller === undefined || useSnapshot === undefined || api === undefined || t === undefined) return null
  return <Loaded injected={{ controller, useSnapshot, api, t }} />
}

/**
 * Default-model card with its own uSES selectors + memo so provider-row
 * reorder / long-press drag in the parent does not rebuild the Menu
 * trigger (that flash is what users read as the card "jittering").
 * Portaled Menu matches General / plugin ChoiceField — not a native
 * OS select list that ignores theme chrome.
 */
const DefaultModelCard = memo(function DefaultModelCard({
  controller,
  useSnapshot,
  t,
}: {
  controller: ModelsSettingsStore
  useSnapshot: SnapshotSelectorHook<ModelsSettingsState>
  t: (key: keyof typeof en) => string
}): ReactNode {
  const status = useSnapshot((s) => s.status)
  const writable = useSnapshot((s) => s.writable)
  const defaultModel = useSnapshot((s) => s.defaultModel)
  const defaultModelOverridden = useSnapshot((s) => s.defaultModelOverridden)
  const defaultModelOptions = useSnapshot((s) => s.defaultModelOptions)
  const catalogGroups = useSnapshot((s) => s.catalogGroups)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  // Keep the card while a soft background refresh is in flight; only hide
  // when there is nothing to select (hard load / empty catalog).
  if (defaultModelOptions.length === 0) return null
  if (status !== 'ready' && status !== 'loading') return null

  const selectedValue = defaultModel === null
    ? ''
    : defaultModelRoute(defaultModel.provider, defaultModel.model)
  const disabled = !writable || busy || defaultModelOptions.length === 0
  const catalogModel = defaultModel === null
    ? undefined
    : catalogGroups
      .find((group) => group.id === defaultModel.provider)
      ?.models.find((model) => model.id === defaultModel.model)
  const effortLevels = catalogModel?.reasoning?.efforts ?? []

  const applyRoute = (value: string, effort?: string): void => {
    const next = parseDefaultModelRoute(value)
    if (next === undefined) return
    // Fleet override only — never copy the model's own defaultEffort here.
    // `effort` passed → honor it ('' clears). Omitted on model change → unset
    // so the new route uses the model-row default; same route keeps the override.
    const reasoningEffort = effort !== undefined
      ? (effort.trim() || undefined)
      : (next.provider === defaultModel?.provider && next.model === defaultModel?.model
        ? defaultModel?.reasoningEffort
        : undefined)
    setBusy(true)
    setError(undefined)
    void controller.setDefaultModel({
      ...next,
      ...(reasoningEffort ? { reasoningEffort } : {}),
    })
      .then((failure) => {
        if (failure !== undefined) setError(failure)
      })
      .finally(() => { setBusy(false) })
  }

  return (
    <div className={styles['defaultModel']}>
      <div className={styles['defaultModelHead']}>
        <label className={styles['defaultModelLabel']} htmlFor="models-default-model">
          {t('defaultModel')}
        </label>
        {defaultModelOverridden && writable
          ? (
            <button
              type="button"
              className={styles['linkButton']}
              disabled={busy}
              onClick={() => {
                setBusy(true)
                setError(undefined)
                void controller.resetDefaultModel()
                  .then((failure) => {
                    if (failure !== undefined) setError(failure)
                  })
                  .finally(() => { setBusy(false) })
              }}
            >
              {t('resetDefaultModel')}
            </button>
          )
          : null}
      </div>
      <FieldChoiceMenu
        id="models-default-model"
        ariaLabel={t('defaultModel')}
        className={styles['defaultModelSelect']}
        value={selectedValue}
        disabled={disabled}
        listMaxHeight={320}
        options={defaultModelOptions.map((option) => ({
          value: option.value,
          label: option.label,
        }))}
        onChange={(value) => { applyRoute(value) }}
      />
      {effortLevels.length > 0 && selectedValue !== ''
        ? (
          <div className={styles['field']}>
            <span className={styles['fieldLabel']}>{t('defaultEffort')}</span>
            <FieldChoiceMenu
              ariaLabel={t('defaultEffort')}
              className={styles['defaultModelSelect']}
              value={defaultModel?.reasoningEffort ?? ''}
              disabled={disabled}
              options={[
                { value: '', label: t('defaultEffortUnset') },
                ...effortLevels.map((level) => ({
                  value: level.id,
                  label: level.name,
                })),
              ]}
              onChange={(value) => { applyRoute(selectedValue, value) }}
            />
            <p className={styles['defaultModelHint']}>{t('defaultEffortHint')}</p>
          </div>
        )
        : null}
      <p className={styles['defaultModelHint']}>{t('defaultModelHint')}</p>
      {error === undefined
        ? null
        : (
          <p role="alert" className={styles['error']}>
            {`${t('defaultModelSaveFailed')}: ${error}`}
          </p>
        )}
    </div>
  )
})

function Loaded({ injected }: { injected: ModelsSectionInjected }): ReactNode {
  const { controller, api, t } = injected
  const state = injected.useSnapshot(snapshot => snapshot)
  const [boot] = useState(readFormBoot)
  const { resume } = boot
  // 0 = still eligible to seed child cards from `resume`. Any local open /
  // cancel / edit increments so a frozen remount seed cannot override a new card.
  const [formEpoch, setFormEpoch] = useState(0)
  const discardResume = useCallback((): void => {
    setFormEpoch((epoch) => (epoch === 0 ? 1 : epoch))
  }, [])

  const [editing, setEditing] = useState<EditorTarget | undefined>(boot.editing)
  const [adding, setAdding] = useState(boot.adding)
  const [deleteTarget, setDeleteTarget] = useState<EditorTarget | undefined>(undefined)
  const [deleting, setDeleting] = useState(false)
  const [deleteFailure, setDeleteFailure] = useState<string | undefined>(undefined)
  const [savedTarget, setSavedTarget] = useState<ProviderIdentity | undefined>(undefined)
  const [declaring, setDeclaring] = useState(boot.declaring)
  const [dismissedSetup, setDismissedSetup] = useState<ReadonlySet<string>>(() => new Set())
  const [providerDrag, setProviderDrag] = useState<{
    providerId: string
    over: { id: string; half: ProviderDropHalf } | null
  } | null>(null)

  const announceSaved = (target: ProviderIdentity): void => {
    // Announced only once the refreshed directory is in the snapshot the
    // notice reads its name from: an apply can rename the route, and the
    // target captured when the card opened still carries the old name.
    // Soft: a hard load after save remounted the default-model select and
    // made every provider apply feel frozen.
    void controller.load({ soft: true }).then(() => { setSavedTarget(target) })
  }

  const closeEditor = (changed: boolean, target: ProviderIdentity): void => {
    setEditing(undefined)
    setAdding(false)
    setDeclaring(false)
    discardResume()
    clearProviderFormSession()
    if (changed) announceSaved(target)
  }

  const persistAddingDraft = useCallback((next: AddingDraftPersist) => {
    patchAddingProviderForm(next)
  }, [])

  const persistDeclaringDraft = useCallback((next: DeclaringDraftPersist) => {
    patchDeclaringProviderForm(next)
  }, [])

  const openAdding = (target: EditorTarget): void => {
    setSavedTarget(undefined)
    setDeclaring(false)
    setAdding(true)
    setEditing(target)
    discardResume()
    beginAddingProviderForm(sessionTargetFromEditor(target))
  }

  const openDeclaring = (): void => {
    setSavedTarget(undefined)
    setAdding(false)
    setEditing(undefined)
    setDeclaring(true)
    discardResume()
    beginDeclaringProviderForm()
  }

  /**
   * Close a setup card, which owns none of the state above: the row-editor,
   * add, and declare cards each own one of those, so clearing them here would
   * discard a draft the user opened beside this card. Dismissal is this card's
   * own — the provider falls back to an ordinary row for the rest of the
   * session, and reopens through Edit.
   */
  const closeSetup = (changed: boolean, target: ProviderIdentity): void => {
    setDismissedSetup(previous => new Set([...previous, target.provider]))
    if (changed) announceSaved(target)
  }

  const closeDelete = (): void => {
    // Always dismissible — a hung Host RPC must not trap the modal.
    setDeleteTarget(undefined)
    setDeleteFailure(undefined)
    setDeleting(false)
  }

  const confirmDelete = (): void => {
    /* v8 ignore next -- the action only renders with a target and is disabled while a deletion is pending */
    if (deleteTarget === undefined || deleting) return
    setDeleting(true)
    setDeleteFailure(undefined)
    void removeProviderProfile(api, controller, deleteTarget)
      .then((failure) => {
        if (failure !== undefined) {
          setDeleteFailure(failure)
          return
        }
        setDeleteTarget(undefined)
      })
      .finally(() => { setDeleting(false) })
  }

  if (state.status === 'idle') void controller.load()
  if (state.status === 'error') {
    /* v8 ignore next -- an error status always carries text; the fallback satisfies the nullable type */
    const errorText = state.error ?? ''
    return (
      <div className={styles['section']}>
        <p className={styles['error']}>{`${t('loadFailed')}: ${errorText}`}</p>
        <Button variant="outline" onClick={() => { void controller.load() }}>
          {t('retry')}
        </Button>
      </div>
    )
  }

  // The saved provider as the directory currently names it. The route id is
  // what the apply cannot change, so it is what the notice is keyed by; a row
  // the same apply removed keeps the captured identity, since nothing newer
  // exists to name it with.
  const savedRow = savedTarget === undefined
    ? undefined
    : state.rows.find(row => row.entry.provider === savedTarget.provider)
  const savedIdentity = savedRow === undefined
    ? savedTarget
    : { provider: savedRow.entry.provider, displayName: savedRow.entry.displayName }

  // One fact decides both first-run postures on this page and the onboarding
  // step: whether the user already has a provider to talk to.
  const anyUsable = state.rows.some(providerUsable)
  const configured = state.rows.filter(row => row.configured)
  const configuredIds = configured.map(row => row.entry.provider)
  const addable = state.rows.filter(row => !row.configured && row.entry.settingsNs !== '')
  const addTarget = adding ? editing : undefined
  const addNamespace = addTarget === undefined ? undefined : state.namespaces.get(addTarget.settingsNs)
  // Hand-declared routes live in the pi-ai namespace, which is also the only
  // one whose schema names the protocols one may speak; without it mounted
  // there is nothing to declare and the entry point stays disabled.
  const protocols = protocolChoices(state.namespaces.get('llm-pi-ai'))
  const canResume = formEpoch === 0
  const addingRestore =
    canResume
      && resume.kind === 'adding'
      && addTarget !== undefined
      && addTarget.provider === resume.target.provider
      ? { draft: resume.draft, keyDraft: resume.keyDraft }
      : undefined
  const declaringRestore =
    canResume && resume.kind === 'declaring'
      ? {
          route: resume.route,
          displayName: resume.displayName,
          baseURL: resume.baseURL,
          proxy: resume.proxy,
          protocol: resume.protocol,
          keyDraft: resume.keyDraft,
          models: resume.models,
        }
      : undefined

  const commitProviderDrag = (): void => {
    const active = providerDrag
    setProviderDrag(null)
    if (active === null || active.over === null || !state.writable) return
    const beforeId = providerReorderAnchor(
      configuredIds,
      active.providerId,
      active.over.id,
      active.over.half,
    )
    if (beforeId === null) return
    void controller.reorderProviders(active.providerId, beforeId)
  }

  return (
    <div className={styles['section']}>
      <h2 className={styles['title']}>{t('title')}</h2>
      <p className={styles['intro']}>{t('intro')}</p>
      {state.writable && configured.length > 1
        ? <p className={styles['intro']}>{t('reorderHint')}</p>
        : null}
      {!state.writable && state.status === 'ready' ? <p className={styles['notice']}>{t('readOnly')}</p> : null}
      {savedIdentity === undefined
        ? null
        : (
          <p className={styles['savedNotice']} role="status" aria-live="polite">
            {providerCopy(t('savedProvider'), savedIdentity)}
          </p>
        )}
      <DefaultModelCard
        controller={controller}
        useSnapshot={injected.useSnapshot}
        t={t}
      />
      <ul className={styles['rows']}>
        {configured.map((row) => {
          const target = targetOf(row)
          const namespace = state.namespaces.get(target.settingsNs)
          /* v8 ignore next -- the join marks a row configured only when its namespace resolved */
          if (namespace === undefined) return null
          const error = row.entry.error === undefined
            ? null
            : <p role="alert" className={styles['error']}>{row.entry.error}</p>
          if (needsSetup(row, anyUsable) && !dismissedSetup.has(row.entry.provider)) {
            // First-run posture: the provider exists but has no key — the
            // setup card IS its presence on the page, until the user closes it.
            return (
              <li key={row.entry.provider} className={styles['setupCard']}>
                {error}
                {renderProviderEditor({
                  target,
                  namespace,
                  api,
                  t,
                  readOnly: !state.writable,
                  onClose: (changed) => { closeSetup(changed, target) },
                })}
              </li>
            )
          }
          const open = !adding && editing?.provider === row.entry.provider
          const credentialConfigured = row.credential?.configured === true
          const credentialMissing = !credentialConfigured
            && row.apiKeyEnv !== undefined
            && row.credential?.configured === false
          const canReorder = state.writable && !open && configured.length > 1
          const dropHalf = providerDrag !== null
            && providerDrag.providerId !== row.entry.provider
            && providerDrag.over?.id === row.entry.provider
            ? providerDrag.over.half
            : null
          return (
            <ProviderReorderRow
              key={row.entry.provider}
              providerId={row.entry.provider}
              dragging={providerDrag?.providerId === row.entry.provider}
              dropHalf={dropHalf}
              {...(canReorder
                ? {
                  drag: {
                    start: () => {
                      setProviderDrag({ providerId: row.entry.provider, over: null })
                    },
                    hover: (overId, half) => {
                      setProviderDrag(prev => (
                        prev === null
                          ? prev
                          : { ...prev, over: { id: overId, half } }
                      ))
                    },
                    end: commitProviderDrag,
                  },
                }
                : {})}
            >
              <div className={styles['rowHead']}>
                <span className={styles['rowIdentity']}>
                  <span className={styles['rowName']}>{row.entry.displayName}</span>
                  {/* Only the adapter can tell a hand-declared route from a
                      shipped one it also has a stored profile for, so the tag
                      follows its answer and stays off when it gives none. */}
                  {row.entry.declared === true
                    ? <span className={styles['rowTag']}>{t('customTag')}</span>
                    : null}
                  {credentialConfigured
                    ? (
                      <span
                        className={`${styles['credentialDot']} ${styles['credentialDotConfigured']}`}
                        role="img"
                        aria-label={t('credentialConfigured')}
                        title={t('credentialConfigured')}
                      />
                    )
                    : credentialMissing
                      ? (
                        <span
                          className={`${styles['credentialDot']} ${styles['credentialDotMissing']}`}
                          role="img"
                          aria-label={t('credentialMissing')}
                          title={t('credentialMissing')}
                        />
                      )
                      : null}
                </span>
                <span className={styles['rowActions']}>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={providerCopy(t('editProvider'), target)}
                    onClick={() => {
                      setSavedTarget(undefined)
                      // One card at a time: leaving `declaring` set would show
                      // the create card beside this editor, and closing either
                      // one discards the other's draft.
                      setDeclaring(false)
                      setAdding(false)
                      discardResume()
                      clearProviderFormSession()
                      setEditing(open ? undefined : target)
                    }}
                  >
                    {t('edit')}
                  </Button>
                  {row.removable
                    ? (
                      <Button
                        variant="outline"
                        size="sm"
                        className={styles['dangerButton']}
                        aria-label={providerCopy(t('removeProvider'), target)}
                        disabled={!state.writable}
                        onClick={() => {
                          setSavedTarget(undefined)
                          setDeleteFailure(undefined)
                          setDeleteTarget(target)
                        }}
                      >
                        {t('remove')}
                      </Button>
                    )
                    : null}
                </span>
              </div>
              {error}
              {open
                ? renderProviderEditor({
                  target,
                  namespace,
                  api,
                  t,
                  readOnly: !state.writable,
                  onClose: (changed) => { closeEditor(changed, target) },
                })
                : null}
            </ProviderReorderRow>
          )
        })}
      </ul>
      <div className={styles['addBlock']}>
        {addTarget !== undefined && addNamespace !== undefined
          ? (
            <div className={styles['addCard']}>
              <div className={styles['field']}>
                <span className={styles['fieldLabel']}>{t('provider')}</span>
                <FieldChoiceMenu
                  ariaLabel={t('provider')}
                  value={addTarget.provider}
                  options={addable.map((row) => ({
                    value: row.entry.provider,
                    label: row.entry.displayName,
                  }))}
                  onChange={(provider) => {
                    const row = addable.find(candidate => candidate.entry.provider === provider)
                    /* v8 ignore next -- the menu only lists addable rows */
                    if (row === undefined) return
                    const next = targetOf(row)
                    setEditing(next)
                    discardResume()
                    beginAddingProviderForm(sessionTargetFromEditor(next))
                  }}
                />
              </div>
              <ProviderEditor
                key={addTarget.provider}
                provider={addTarget.provider}
                displayName={addTarget.displayName}
                hideTitle
                namespace={addNamespace}
                settingsPath={addTarget.settingsPath}
                api={api}
                t={t}
                readOnly={!state.writable}
                {...(addingRestore !== undefined
                  ? { restoreDraft: addingRestore }
                  : {})}
                onPersistDraft={persistAddingDraft}
                onClose={(changed) => { closeEditor(changed, addTarget) }}
              />
            </div>
          )
          : declaring
            ? (
              <div className={styles['addCard']}>
                <CustomProviderCard
                  taken={state.rows.map(row => row.entry.provider)}
                  protocols={protocols}
                  /* v8 ignore next -- the card only opens from a button disabled without this namespace */
                  revision={state.namespaces.get('llm-pi-ai')?.revision ?? 0}
                  api={api}
                  t={t}
                  readOnly={!state.writable}
                  {...(declaringRestore !== undefined
                    ? { restoreDraft: declaringRestore }
                    : {})}
                  onPersistDraft={persistDeclaringDraft}
                  onClose={(changed) => {
                    setDeclaring(false)
                    discardResume()
                    clearProviderFormSession()
                    if (changed) void controller.load({ soft: true })
                  }}
                />
              </div>
            )
            : (
              // One row for the two ways to gain a provider: adopt one the
              // adapter already knows, or declare one it does not. Side by side
              // and equal-width so they read as siblings and line up with the
              // rows above, rather than two pills of different lengths.
              <div className={styles['addActions']}>
                <Button
                  variant="outline"
                  className={styles['addButton']}
                  icon={<IconPlusOutlineRegular size={14} />}
                  disabled={addable.length === 0 || !state.writable}
                  onClick={() => {
                    const first = addable[0]
                    /* v8 ignore next -- the button is disabled while nothing is addable */
                    if (first === undefined) return
                    openAdding(targetOf(first))
                  }}
                >
                  {t('add')}
                </Button>
                <Button
                  variant="outline"
                  className={styles['addButton']}
                  icon={<IconPlusOutlineRegular size={14} />}
                  disabled={protocols.length === 0 || !state.writable}
                  onClick={() => { openDeclaring() }}
                >
                  {t('customAdd')}
                </Button>
              </div>
            )}
      </div>
      <Modal
        open={deleteTarget !== undefined}
        onClose={closeDelete}
        title={deleteTarget === undefined ? '' : providerCopy(t('deleteTitle'), deleteTarget)}
        closeLabel={t('close')}
        description={deleteTarget === undefined
          ? ''
          : providerCopy(
            deleteTarget.credentialRef === undefined
              ? t('deleteDescription')
              : t('deleteDescriptionWithCredential'),
            deleteTarget,
          )}
        layout="inset"
        className={styles['deleteDialog'] as string}
        footer={(
          <>
            <Button variant="outline" autoFocus onClick={closeDelete}>
              {t('cancel')}
            </Button>
            <Button
              variant="outline"
              className={styles['deleteConfirm']}
              disabled={deleting}
              onClick={confirmDelete}
            >
              {deleteTarget === undefined
                ? ''
                : providerCopy(deleting ? t('deleting') : t('deleteConfirm'), deleteTarget)}
            </Button>
          </>
        )}
      >
        {deleteFailure === undefined ? null : <p className={styles['error']}>{deleteFailure}</p>}
      </Modal>
    </div>
  )
}
