/**
 * Presence companion card on Plugins home (Host `ui-presence`).
 * Same expand/collapse + header-switch rhythm as other PluginCards.
 * Master switch + seat titles + tip presets live here. The look itself
 * (shape / preset color / custom colors / size / kit) is edited in 干员团队,
 * so it is deliberately not duplicated on this card.
 */
import { useState } from 'react'
import clsx from 'clsx'
import type { PropsLocale, PropsRuntime, PropsStore } from '@xrkseek/client-ui-slots'
import type {} from '@xrkseek/client-ui-settings/client'
import type {} from '@xrkseek/client-ui-settings-plugins/client'
import {
  IconChevronDownOutlineRegular,
  IconSparkleRegular,
  Switch,
} from '@xrkseek/client-ui-primitives'
import {
  PRESENCE_SEAT_TITLE_MAX,
  PRESENCE_TITLE_SCHEMES,
  resolveSeatTitles,
  seatTitlesForScheme,
  type PresenceSeatKey,
  type PresenceTitleSchemeId,
} from '../presence-settings.ts'
import type { createPresencePrefsRowStore } from './presence-settings-store.ts'
import { getPresenceUiLocale } from './PresenceBall.tsx'
import { type PlanKey } from './locales.ts'
import css from './PresenceShapeRow.module.css'

/** Injected write face — only what this card renders. The companion look
 *  (shape / preset color / custom colors / size / kit / stickers) is owned by
 *  干员团队, which writes the same Host `ui-presence` namespace directly. */
export interface PresenceShapeRowInjected {
  setEnabled: (enabled: boolean) => void
  addStatusPreset: (tip: string) => boolean
  removeStatusPreset: (tip: string) => void
  setTitleScheme: (scheme: PresenceTitleSchemeId) => void
  setSeatTitle: (seat: PresenceSeatKey, raw: string) => void
}

export type PresenceShapeRowComponentProps =
  PropsRuntime<'settings.plugin.item'>
  & PropsStore<ReturnType<typeof createPresencePrefsRowStore>>
  & PropsLocale<'plan'>
  & PresenceShapeRowInjected

/** Render the presence module card (switch · titles · tip presets). */
export function PresenceShapeRow({
  t,
  setEnabled,
  addStatusPreset,
  removeStatusPreset,
  setTitleScheme,
  setSeatTitle,
  useStore,
}: PresenceShapeRowComponentProps) {
  const enabled = useStore((s) => s.enabled)
  const statusPresets = useStore((s) => s.statusPresets)
  const titleScheme = useStore((s) => s.titleScheme)
  const titleBoss = useStore((s) => s.titleBoss)
  const titleManager = useStore((s) => s.titleManager)
  const titleAgent = useStore((s) => s.titleAgent)
  const titleOutsource = useStore((s) => s.titleOutsource)
  const uiLocale = getPresenceUiLocale()
  const liveTitles = resolveSeatTitles({
    titleScheme,
    titleBoss,
    titleManager,
    titleAgent,
    titleOutsource,
    locale: uiLocale,
  })
  const customBySeat: Record<PresenceSeatKey, string> = {
    boss: titleBoss,
    manager: titleManager,
    agent: titleAgent,
    outsource: titleOutsource,
  }
  const [presetDraft, setPresetDraft] = useState('')
  // Match PluginCard: start collapsed; header disclose owns expand.
  const [open, setOpen] = useState(false)
  const title = t('presenceEnabled.title')

  return (
    <li className={clsx(css.card, open && css.cardOpen)} data-presence-card>
      <div className={css.header}>
        <button
          type="button"
          className={css.headerMain}
          aria-expanded={open}
          aria-label={`${t(open ? 'preview.collapse' : 'preview.expand')}: ${title}`}
          onClick={() => { setOpen(!open) }}
        >
          <span className={css.icon} aria-hidden="true">
            <IconSparkleRegular size={16} />
          </span>
          <span className={css.headText}>
            <span className={css.name}>{title}</span>
            <span className={css.description}>{t('presenceEnabled.hint')}</span>
          </span>
          <IconChevronDownOutlineRegular
            className={clsx(css.chevron, open && css.chevronOpen)}
            size={16}
            aria-hidden="true"
          />
        </button>
        <Switch
          checked={enabled}
          aria-label={title}
          onCheckedChange={(next) => {
            setEnabled(next)
            // Same as PluginCard master: turning on opens the body so presets
            // are reachable without a second click.
            if (next) setOpen(true)
          }}
        />
      </div>

      {open ? (
        <div className={css.body}>
          {/* Seat titles are product prefs — not gated by the appearance switch.
              Settings already auto-save; skip a second “no Save button” banner. */}
          <p className={css.hint}>
            {t(
              enabled ? 'presenceDress.teamHint' : 'presenceDress.teamHint.off',
              { boss: liveTitles.boss, agent: liveTitles.agent },
            )}
          </p>
          <div className={css.subtitle}>{t('titleScheme.title')}</div>
          <div className={css.cubeRow} role="listbox" aria-label={t('titleScheme.title')}>
            {PRESENCE_TITLE_SCHEMES.map((id) => {
              const titles = seatTitlesForScheme(id, uiLocale)
              const selected = titleScheme === id
                && !titleBoss
                && !titleManager
                && !titleAgent
                && !titleOutsource
              return (
                <button
                  key={id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={clsx(css.shapeCube, selected && css.selected)}
                  onClick={() => { setTitleScheme(id) }}
                >
                  <span className={css.schemeName}>{t(`titleScheme.${id}` as PlanKey)}</span>
                  <span className={css.schemeTrio}>
                    {titles.boss} · {titles.manager} · {titles.agent} · {titles.outsource}
                  </span>
                </button>
              )
            })}
          </div>
          <p className={css.hint}>{t('titleScheme.customHint')}</p>
          <div className={css.titleFields}>
            {([
              ['boss', t('titleScheme.boss'), liveTitles.boss],
              ['manager', t('titleScheme.manager'), liveTitles.manager],
              ['agent', t('titleScheme.agent'), liveTitles.agent],
              ['outsource', t('titleScheme.outsource'), liveTitles.outsource],
            ] as const).map(([seat, label, fallback]) => (
              <label key={seat} className={css.titleField}>
                <span className={css.titleFieldLabel}>{label}</span>
                <input
                  className={css.titleFieldInput}
                  value={customBySeat[seat]}
                  maxLength={PRESENCE_SEAT_TITLE_MAX}
                  placeholder={fallback}
                  aria-label={label}
                  onChange={(e) => { setSeatTitle(seat, e.target.value) }}
                />
              </label>
            ))}
          </div>

          {enabled ? (
            <>
              <div className={css.subtitle}>{t('bossStatus.presetsTitle', { boss: liveTitles.boss })}</div>
              <p className={css.hint}>{t('bossStatus.presetsSettingsHint', { boss: liveTitles.boss })}</p>
              <div className={css.presetEditRow}>
                {statusPresets.map((tip) => (
                  <span key={tip} className={css.presetEditChip}>
                    <span>{tip}</span>
                    <button
                      type="button"
                      className={css.presetEditRemove}
                      aria-label={t('bossStatus.removePreset')}
                      onClick={() => { removeStatusPreset(tip) }}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
              <div className={css.presetAddRow}>
                <input
                  className={css.presetAddInput}
                  value={presetDraft}
                  maxLength={40}
                  placeholder={t('bossStatus.addPresetPlaceholder')}
                  aria-label={t('bossStatus.addPresetPlaceholder')}
                  onChange={(e) => { setPresetDraft(e.target.value) }}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return
                    e.preventDefault()
                    if (addStatusPreset(presetDraft)) setPresetDraft('')
                  }}
                />
                <button
                  type="button"
                  className={css.presetAddBtn}
                  onClick={() => {
                    if (addStatusPreset(presetDraft)) setPresetDraft('')
                  }}
                >
                  {t('bossStatus.addPreset')}
                </button>
              </div>
            </>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}
