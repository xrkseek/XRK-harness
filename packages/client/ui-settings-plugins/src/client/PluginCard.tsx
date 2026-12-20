/**
 * One plugin's card: a header naming the plugin and what its settings govern,
 * disclosing that plugin's controls in place, with the save that writes them.
 *
 * Optional `masterSwitch` uses the shared `Switch` atom — aria-label is the
 * card title unless overridden; callers do not ship per-switch locales.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import { IconChevronDownOutlineRegular, Switch } from '@xrkseek/client-ui-primitives'
import type { CardShell } from './card-form.ts'
import type { PluginsSettingsLocaleKey } from './locales.ts'
import { pluginArtwork } from './plugin-artwork.tsx'
import css from './PluginCard.module.css'

/** Header master switch (on/off) for pluggable Host modules. */
export interface PluginCardMasterSwitch {
  /** Whether the module is currently on (draft or live). */
  readonly checked: boolean
  /** When false, the switch is inert (read-only scope). */
  readonly disabled?: boolean
  /** Stage the next on/off value (caller owns edit + save). */
  readonly onChange: (next: boolean) => void
  /** Override aria-label; defaults to the card title. */
  readonly label?: string
}

/** Card chrome shared by every plugin section. */
export interface PluginCardProps {
  /** Locale reader for this section's copy. */
  t: (key: PluginsSettingsLocaleKey, params?: Record<string, string>) => string
  /** Locale key of the plugin's name. */
  titleKey: PluginsSettingsLocaleKey
  /** Locale key of the line describing what this plugin's settings govern. */
  descriptionKey: PluginsSettingsLocaleKey
  /** Optional interpolate params for {@link descriptionKey} (e.g. live seat titles). */
  descriptionParams?: Record<string, string>
  /** The card's form state: availability, writability, and what a save would do. */
  state: CardShell
  /** Write every staged edit. Omitted by a read-only card. */
  onSave?: () => void
  /** Drop every staged edit. Omitted by a read-only card. */
  onDiscard?: () => void
  /** The plugin's controls. */
  children: ReactNode
  /** Informational card: no Save/Discard footer (HostInfo / ProcessChannels). Still expands. */
  readOnly?: boolean
  /**
   * Header switch only — no expand body (Git co-author). Switch stays enabled
   * when the document is writable; distinct from {@link readOnly}.
   */
  switchOnly?: boolean
  /**
   * Optional status chip on the collapsed header (e.g. current mode).
   * Distinct from the unsaved pill — a live fact, not a draft warning.
   */
  badge?: string | undefined
  /**
   * Optional header switch. When set, the header splits into a disclose
   * button and a separate switch so toggling does not expand the card.
   */
  masterSwitch?: PluginCardMasterSwitch
  /**
   * When true, omit the outer card border (parent list supplies fused chrome).
   * Used by Plugins → Advanced.
   */
  embedded?: boolean
  /**
   * Deep-link id (e.g. `asr`). When Settings opens with this card pending,
   * expand + scroll into view.
   */
  focusId?: string
}

/**
 * Render one plugin card.
 * @param props - the plugin's copy keys, its form state, and its controls.
 * @returns the card, or nothing when the namespace is unavailable.
 */
export function PluginCard(props: PluginCardProps) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLLIElement | null>(null)
  const { state } = props
  const focusId = props.focusId?.trim()
  useEffect(() => {
    if (!state.available) return
    if (focusId === undefined || focusId === '') return
    const applyFocus = (): void => {
      setOpen(true)
      window.requestAnimationFrame(() => {
        rootRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      })
    }
    // Late mount: consume the one-shot pending id set by openSettingsSection.
    if (window.__xrkPendingSettingsCard === focusId) {
      delete window.__xrkPendingSettingsCard
      applyFocus()
    }
    const onFocus = (event: Event): void => {
      const detail = (event as CustomEvent<{ section?: string; card?: string }>).detail
      if (detail?.card !== focusId) return
      if (window.__xrkPendingSettingsCard === focusId) {
        delete window.__xrkPendingSettingsCard
      }
      applyFocus()
    }
    window.addEventListener('xrk-settings-focus', onFocus)
    return () => { window.removeEventListener('xrk-settings-focus', onFocus) }
  }, [focusId, state.available])
  if (!state.available) return null
  const title = props.t(props.titleKey)
  const blocked = !state.dirty || state.invalid || state.saving
  const switchOnly = props.switchOnly === true
  const infoOnly = props.readOnly === true
  const documentLocked = !state.writable
  const master = props.masterSwitch
  // Info-only cards keep a working disclose; switch-only keeps a working switch.
  const switchDisabled =
    documentLocked || master?.disabled === true || state.saving

  const head = (
    <>
      <span className={css.icon} aria-hidden="true">
        {pluginArtwork(props.titleKey)}
      </span>
      <span className={css.headText}>
        <span className={css.titleRow}>
          <span className={css.name}>{title}</span>
          {props.badge !== undefined && props.badge.length > 0
            ? <span className={css.badge}>{props.badge}</span>
            : null}
          {documentLocked && !switchOnly
            ? <span className={css.badgeMuted}>{props.t('readOnly')}</span>
            : null}
        </span>
        <span className={css.description}>
          {props.t(props.descriptionKey, props.descriptionParams)}
        </span>
      </span>
      {state.dirty ? <span className={css.pending}>{props.t('unsaved')}</span> : null}
      {switchOnly
        ? null
        : (
          <IconChevronDownOutlineRegular
            className={clsx(css.chevron, open && css.chevronOpen)}
          />
        )}
    </>
  )

  return (
    <li
      ref={rootRef}
      data-plugin-card={focusId || undefined}
      className={clsx(css.card, props.embedded && css.embedded, open && css.cardOpen)}
    >
      {master
        ? (
          <div className={css.headerRow}>
            <button
              type="button"
              className={css.headerMain}
              aria-expanded={switchOnly ? undefined : open}
              aria-label={
                switchOnly
                  ? title
                  : `${props.t(open ? 'collapse' : 'expand')}: ${title}`
              }
              onClick={() => {
                if (!switchOnly) setOpen(!open)
              }}
              disabled={switchOnly}
            >
              {head}
            </button>
            <Switch
              checked={master.checked}
              aria-label={master.label ?? title}
              disabled={switchDisabled}
              title={
                switchDisabled
                  ? (documentLocked || master.disabled === true
                    ? props.t('readOnly')
                    : state.saving
                      ? props.t('saving')
                      : undefined)
                  : undefined
              }
              onCheckedChange={(next) => {
                // Header switch is visible while the card is collapsed; Save is
                // not. Staging alone would leave the Host off until the user
                // expands and hits Save — apply the master field immediately.
                master.onChange(next)
                props.onSave?.()
                if (next && !switchOnly && !infoOnly) setOpen(true)
              }}
            />
          </div>
        )
        : (
          <button
            type="button"
            className={css.header}
            aria-expanded={open}
            aria-label={`${props.t(open ? 'collapse' : 'expand')}: ${title}`}
            onClick={() => { setOpen(!open) }}
          >
            {head}
          </button>
        )}
      {open && !switchOnly
        ? (
          <div className={css.body}>
            {documentLocked && !infoOnly
              ? <p className={css.readOnly} role="status">{props.t('readOnly')}</p>
              : null}
            <div className={css.fields}>{props.children}</div>
            {infoOnly || documentLocked
              ? null
              // Idle expand: no dead Save/Discard. Show only when there is
              // something to commit, discard, or a failed/in-flight write.
              : (state.dirty || state.failed || state.saving)
                ? (
                  <div className={css.footer} data-plugin-card-footer="">
                    {state.failed
                      ? <p className={css.failed} role="status">{props.t('saveFailed')}</p>
                      : <span className={css.footerSpacer} aria-hidden="true" />}
                    <button
                      type="button"
                      className={css.discard}
                      disabled={!state.dirty || state.saving}
                      onClick={() => { props.onDiscard?.() }}
                    >
                      {props.t('discard')}
                    </button>
                    <button
                      type="button"
                      className={css.save}
                      disabled={blocked}
                      onClick={() => { props.onSave?.() }}
                    >
                      {props.t(state.saving ? 'saving' : 'save')}
                    </button>
                  </div>
                )
                : null}
          </div>
        )
        : null}
    </li>
  )
}
