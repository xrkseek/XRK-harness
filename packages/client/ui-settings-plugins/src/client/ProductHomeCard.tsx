/**
 * Desktop product-home relocate — Settings → General (own card).
 *
 * Pref lives in Electron userData (outside `{XRK_HOME}`). Restart required.
 * Hidden without `window.xrkDesktop.productHome` (Web / CLI / Mobile).
 */

import { useEffect, useState } from 'react'
import type { PropsLocale } from '@xrkseek/client-ui-slots'
import { PlainField } from './fields.tsx'
import { PluginCard } from './PluginCard.tsx'
import type { CardShell } from './card-form.ts'
import type { PluginsSettingsLocaleKey } from './locales.ts'
import type {} from './slot-contract.ts'
import css from './McpCard.module.css'

export type ProductHomeCardProps = PropsLocale<'settings.plugins'>

type ProductHomeError =
  | 'empty'
  | 'relative'
  | 'root'
  | 'user-data'
  | 'not-directory'
  | 'too-long'
  | 'invalid'
  | 'write-failed'
  | 'env-locked'

type ProductHomeBridge = {
  get(): Promise<{
    activePath: string
    prefPath: string
    source: 'env' | 'pref' | 'default'
    restartRequired: boolean
    error?: ProductHomeError
  }>
  set(path: string | null): Promise<{
    activePath: string
    prefPath: string
    source: 'env' | 'pref' | 'default'
    restartRequired: boolean
    error?: ProductHomeError
  }>
  relaunch?: () => Promise<void>
}

const READONLY_SHELL: CardShell = {
  available: true,
  writable: true,
  dirty: false,
  invalid: false,
  saving: false,
  failed: false,
}

function productHomeBridge(): ProductHomeBridge | undefined {
  return (globalThis as { xrkDesktop?: { productHome?: ProductHomeBridge } })
    .xrkDesktop?.productHome
}

function productHomeErrorKey(code: ProductHomeError): PluginsSettingsLocaleKey {
  switch (code) {
    case 'empty': return 'desktopProductHomeErrEmpty'
    case 'relative': return 'desktopProductHomeErrRelative'
    case 'root': return 'desktopProductHomeErrRoot'
    case 'user-data': return 'desktopProductHomeErrUserData'
    case 'not-directory': return 'desktopProductHomeErrNotDirectory'
    case 'too-long': return 'desktopProductHomeErrTooLong'
    case 'write-failed': return 'desktopProductHomeErrWrite'
    case 'env-locked': return 'desktopProductHomeEnvHint'
    case 'invalid':
    default: return 'desktopProductHomeErrInvalid'
  }
}

export function ProductHomeCard(props: ProductHomeCardProps) {
  const { t } = props
  const bridge = productHomeBridge()
  const [homeDraft, setHomeDraft] = useState('')
  const [homeActive, setHomeActive] = useState('')
  const [homePref, setHomePref] = useState('')
  const [homeSource, setHomeSource] = useState<'env' | 'pref' | 'default'>('default')
  const [homeRestart, setHomeRestart] = useState(false)
  const [homeBusy, setHomeBusy] = useState(false)
  const [homeError, setHomeError] = useState<ProductHomeError | undefined>()

  useEffect(() => {
    if (!bridge) return
    let cancelled = false
    void bridge.get().then((snap) => {
      if (cancelled) return
      setHomeActive(snap.activePath)
      setHomePref(snap.prefPath)
      setHomeDraft(snap.prefPath || snap.activePath)
      setHomeSource(snap.source)
      setHomeRestart(snap.restartRequired)
      setHomeError(undefined)
    }).catch(() => {
      /* older bridge */
    })
    return () => { cancelled = true }
  }, [bridge])

  if (!bridge) return null

  const homeEnvLocked = homeSource === 'env'
  const draftTrim = homeDraft.trim()
  const savedTarget = homePref || homeActive
  const draftMatchesSaved = draftTrim !== '' && draftTrim === savedTarget
  const canSave = !homeBusy && !homeEnvLocked
    && draftTrim !== '' && !draftMatchesSaved
  const canClear = !homeBusy && !homeEnvLocked && homePref !== ''
  const canRelaunch = !homeBusy && homeRestart && !homeEnvLocked
    && typeof bridge.relaunch === 'function'
  const badge = homeActive.trim() !== '' ? homeActive : undefined

  const applySnap = (snap: Awaited<ReturnType<ProductHomeBridge['set']>>): void => {
    setHomeActive(snap.activePath)
    setHomePref(snap.prefPath)
    setHomeDraft(snap.prefPath || snap.activePath)
    setHomeSource(snap.source)
    setHomeRestart(snap.restartRequired)
    setHomeError(snap.error)
  }

  return (
    <PluginCard
      t={t}
      titleKey="desktopProductHomeTitle"
      descriptionKey="desktopProductHomeDescription"
      state={READONLY_SHELL}
      readOnly
      badge={badge}
      focusId="product-home"
    >
      <PlainField
        id="settings-general-desktop-product-home"
        label={t('desktopProductHome')}
        hint={
          homeEnvLocked
            ? t('desktopProductHomeEnvHint')
            : homeRestart
              ? t('desktopProductHomeRestartHint')
              : t('desktopProductHomeHint')
        }
        value={homeDraft}
        disabled={homeBusy || homeEnvLocked}
        invalid={homeError !== undefined && homeError !== 'env-locked'}
        placeholder={t('desktopProductHomePlaceholder')}
        onChange={(value) => {
          setHomeDraft(value)
          setHomeError(undefined)
        }}
      />
      <p className={css.note} role="note">{t('desktopProductHomeMigrateNote')}</p>
      <p className={css.note} role="note">
        {t('desktopProductHomeActive')}: {homeActive || '—'}
      </p>
      {homeError !== undefined ? (
        <p className={css.alert} role="alert">{t(productHomeErrorKey(homeError))}</p>
      ) : null}
      <div className={css.connectedRow}>
        <button
          type="button"
          className={css.add}
          disabled={!canSave}
          onClick={() => {
            setHomeBusy(true)
            void bridge.set(draftTrim || null).then(applySnap).finally(() => {
              setHomeBusy(false)
            })
          }}
        >
          {t('desktopProductHomeSave')}
        </button>
        <button
          type="button"
          className={css.add}
          disabled={!canClear}
          onClick={() => {
            setHomeBusy(true)
            void bridge.set(null).then(applySnap).finally(() => {
              setHomeBusy(false)
            })
          }}
        >
          {t('desktopProductHomeClear')}
        </button>
        {canRelaunch ? (
          <button
            type="button"
            className={css.add}
            disabled={homeBusy}
            onClick={() => {
              const relaunch = bridge.relaunch
              if (!relaunch) return
              setHomeBusy(true)
              void relaunch().catch(() => { setHomeBusy(false) })
            }}
          >
            {t('desktopProductHomeRelaunch')}
          </button>
        ) : null}
      </div>
    </PluginCard>
  )
}
