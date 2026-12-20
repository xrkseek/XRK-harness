/** Workspace inject budget + per-vendor allowlists + extra standing roots. */

import { useState } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@xrkseek/client-ui-slots'
import {
  IconPlusOutlineRegular,
  IconTrashOutlineRegular,
} from '@xrkseek/client-ui-primitives'
import { ValueField } from './fields.tsx'
import fieldCss from './fields.module.css'
import { PluginCard } from './PluginCard.tsx'
import {
  HOME_VENDOR_OPTIONS,
  WORKSPACE_VENDOR_OPTIONS,
  extraStandingRootKey,
  formatExtraStandingRootLabel,
  formatExtraStandingRootPreview,
  normalizeExtraRootDraft,
  type ExtraRootAddError,
  type ExtraStandingRootScope,
  type HomeVendorId,
  type WorkspaceInjectCardFace,
  type WorkspaceVendorId,
} from './workspace-inject-card-controller.ts'
import type {} from './slot-contract.ts'
import css from './McpCard.module.css'

/** Props the renderer binds for the workspace-inject card. */
export type WorkspaceInjectCardProps =
  PropsRuntime<'settings.plugin.item'>
  & PropsLocale<'settings.plugins'>
  & InjectFace<WorkspaceInjectCardFace>

function VendorChecklist(props: {
  heading: string
  hint: string
  emptyNote: string
  overridden: boolean
  overriddenLabel: string
  resetLabel: string
  disabled: boolean
  checked: readonly string[]
  options: readonly { readonly id: string; readonly path: string }[]
  onToggle: (id: string) => void
  onReset: () => void
}) {
  return (
    <div className={fieldCss.field}>
      <div className={fieldCss.head}>
        <h3 className={css.heading}>{props.heading}</h3>
        {props.overridden
          ? (
            <span className={fieldCss.badges}>
              <span className={fieldCss.badge}>{props.overriddenLabel}</span>
              <button
                type="button"
                className={fieldCss.reset}
                disabled={props.disabled}
                onClick={props.onReset}
              >
                {props.resetLabel}
              </button>
            </span>
          )
          : null}
      </div>
      <p className={css.note} role="note">{props.hint}</p>
      <ul className={css.checkList}>
        {props.options.map((row) => {
          const checked = props.checked.includes(row.id)
          return (
            <li key={row.id} className={css.checkEntry}>
              <label className={css.allowRow}>
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={props.disabled}
                  aria-label={row.path}
                  onChange={() => { props.onToggle(row.id) }}
                />
                <span className={css.allowTitle}>{row.path}</span>
              </label>
            </li>
          )
        })}
      </ul>
      {props.checked.length === 0
        ? <p className={css.note} role="note">{props.emptyNote}</p>
        : null}
    </div>
  )
}

function extraRootErrorCopy(
  t: WorkspaceInjectCardProps['t'],
  error: ExtraRootAddError,
): string {
  switch (error) {
    case 'empty':
      return t('workspaceInjectExtraRootsEmptyDraft')
    case 'absolute':
      return t('workspaceInjectExtraRootsAbsolute')
    case 'outsideHome':
      return t('workspaceInjectExtraRootsOutsideHome')
    case 'reserved':
      return t('workspaceInjectExtraRootsReserved')
    case 'parent':
      return t('workspaceInjectExtraRootsParent')
    case 'duplicate':
      return t('workspaceInjectExtraRootsDuplicate')
    case 'scope':
      return t('workspaceInjectExtraRootsScopeError')
    default:
      return t('workspaceInjectExtraRootsEmptyDraft')
  }
}

/**
 * Render the workspace-inject card.
 * @param props - locale copy, the card snapshot, and its form actions.
 * @returns the card.
 */
export function WorkspaceInjectCard(props: WorkspaceInjectCardProps) {
  const { t } = props
  const state = props.useWorkspaceInjectCard(snapshot => snapshot)
  const disabled = !state.writable
  const [draftScope, setDraftScope] = useState<ExtraStandingRootScope>('workspace')
  const [draftPath, setDraftPath] = useState('')
  const [draftHint, setDraftHint] = useState<string | undefined>()

  const draftNorm = draftPath.trim()
    ? normalizeExtraRootDraft(draftPath, draftScope)
    : undefined
  const draftPreview = draftNorm?.ok
    ? formatExtraStandingRootPreview(draftScope, draftNorm.value)
    : undefined

  const commitDraft = () => {
    const result = props.addExtraRoot(draftPath, draftScope)
    if (result === 'ok') {
      setDraftPath('')
      setDraftHint(undefined)
      return
    }
    setDraftHint(extraRootErrorCopy(t, result))
  }

  const setScope = (scope: ExtraStandingRootScope) => {
    setDraftScope(scope)
    if (draftHint) setDraftHint(undefined)
  }

  return (
    <PluginCard
      t={t}
      titleKey="workspaceInjectTitle"
      descriptionKey="workspaceInjectDescription"
      state={state}
      onSave={props.save}
      onDiscard={props.discard}
    >
      <ValueField
        id="plugin-config-workspace-inject-max-chars"
        label={t('workspaceInjectMaxChars')}
        hint={t('workspaceInjectMaxCharsHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidNumber')}
        numeric
        disabled={disabled}
        {...state.injectMaxChars}
        onEdit={(text) => { props.edit('injectMaxChars', text) }}
        onReset={() => { props.resetField('injectMaxChars') }}
      />
      <VendorChecklist
        heading={t('workspaceInjectHomeVendors')}
        hint={t('workspaceInjectHomeVendorsHint')}
        emptyNote={t('workspaceInjectHomeVendorsEmpty')}
        overridden={state.homeVendorsOverridden}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        disabled={disabled}
        checked={state.homeVendors}
        options={HOME_VENDOR_OPTIONS}
        onToggle={(id) => { props.toggleHomeVendor(id as HomeVendorId) }}
        onReset={() => { props.resetHomeVendors() }}
      />
      <VendorChecklist
        heading={t('workspaceInjectWorkspaceVendors')}
        hint={t('workspaceInjectWorkspaceVendorsHint')}
        emptyNote={t('workspaceInjectWorkspaceVendorsEmpty')}
        overridden={state.workspaceVendorsOverridden}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        disabled={disabled}
        checked={state.workspaceVendors}
        options={WORKSPACE_VENDOR_OPTIONS}
        onToggle={(id) => { props.toggleWorkspaceVendor(id as WorkspaceVendorId) }}
        onReset={() => { props.resetWorkspaceVendors() }}
      />
      <div className={fieldCss.field}>
        <div className={fieldCss.head}>
          <h3 className={css.heading}>{t('workspaceInjectExtraRoots')}</h3>
          {state.extraRootsOverridden
            ? (
              <span className={fieldCss.badges}>
                <span className={fieldCss.badge}>{t('overridden')}</span>
                <button
                  type="button"
                  className={fieldCss.reset}
                  disabled={disabled}
                  onClick={() => { props.resetExtraRoots() }}
                >
                  {t('reset')}
                </button>
              </span>
            )
            : null}
        </div>
        <p className={css.note} role="note">{t('workspaceInjectExtraRootsHint')}</p>
        {state.extraStandingRoots.length === 0
          ? <p className={css.empty}>{t('workspaceInjectExtraRootsEmpty')}</p>
          : (
            <ul className={css.list} aria-label={t('workspaceInjectExtraRoots')}>
              {state.extraStandingRoots.map((root) => {
                const label = formatExtraStandingRootLabel(root)
                const scopeLabel = root.scope === 'home'
                  ? t('workspaceInjectExtraRootsScopeHome')
                  : t('workspaceInjectExtraRootsScopeWorkspace')
                return (
                  <li key={extraStandingRootKey(root)} className={css.entry}>
                    <div className={css.entryHead}>
                      <div className={css.extraRootMeta}>
                        <span className={fieldCss.badge}>{scopeLabel}</span>
                        <h4 className={css.entryTitle}>{label}</h4>
                      </div>
                      <button
                        type="button"
                        className={css.remove}
                        aria-label={`${t('workspaceInjectExtraRootsRemove')} ${label}`}
                        title={t('workspaceInjectExtraRootsRemove')}
                        disabled={disabled}
                        onClick={() => { props.removeExtraRoot(root) }}
                      >
                        <IconTrashOutlineRegular size={14} />
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}

        <div className={css.extraRootCompose}>
          <div
            className={css.scopeSeg}
            role="group"
            aria-label={t('workspaceInjectExtraRootsScope')}
          >
            <button
              type="button"
              className={css.scopeSegBtn}
              aria-pressed={draftScope === 'workspace'}
              disabled={disabled}
              onClick={() => { setScope('workspace') }}
            >
              {t('workspaceInjectExtraRootsScopeWorkspace')}
            </button>
            <button
              type="button"
              className={css.scopeSegBtn}
              aria-pressed={draftScope === 'home'}
              disabled={disabled}
              onClick={() => { setScope('home') }}
            >
              {t('workspaceInjectExtraRootsScopeHome')}
            </button>
          </div>
          <p className={css.note} role="note">
            {draftScope === 'home'
              ? t('workspaceInjectExtraRootsScopeHomeHint')
              : t('workspaceInjectExtraRootsScopeWorkspaceHint')}
          </p>
          <label
            className={css.pasteLabel}
            htmlFor="plugin-config-workspace-inject-extra-root"
          >
            {t('workspaceInjectExtraRootsPath')}
          </label>
          <div className={css.composeRow}>
            <input
              id="plugin-config-workspace-inject-extra-root"
              className={`${fieldCss.input} ${css.composeInput}`}
              type="text"
              disabled={disabled}
              value={draftPath}
              placeholder={
                draftScope === 'home'
                  ? t('workspaceInjectExtraRootsPlaceholderHome')
                  : t('workspaceInjectExtraRootsPlaceholder')
              }
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              enterKeyHint="done"
              aria-invalid={draftHint ? true : undefined}
              aria-describedby={
                draftPreview || draftHint
                  ? 'plugin-config-workspace-inject-extra-root-hint'
                  : undefined
              }
              onChange={(event) => {
                setDraftPath(event.target.value)
                if (draftHint) setDraftHint(undefined)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  commitDraft()
                }
              }}
            />
            <button
              type="button"
              className={`${css.add} ${css.addFlush}`}
              disabled={disabled || !draftPath.trim()}
              onClick={commitDraft}
            >
              <IconPlusOutlineRegular size={14} />
              {t('workspaceInjectExtraRootsAdd')}
            </button>
          </div>
          {draftPreview || draftHint
            ? (
              <p
                id="plugin-config-workspace-inject-extra-root-hint"
                className={draftHint ? css.invalid : css.composePreview}
                role="status"
              >
                {draftHint ?? `${t('workspaceInjectExtraRootsPreview')} ${draftPreview}`}
              </p>
            )
            : null}
        </div>
      </div>
    </PluginCard>
  )
}
