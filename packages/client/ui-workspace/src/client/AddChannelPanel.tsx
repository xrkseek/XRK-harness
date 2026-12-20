/**
 * Mint an outsource sandbox: pick a surface template ball (same shape as
 * 「添加干员工作区」) → optional title → create. Host allocates
 * `{XRK_HOME}/channel-sandboxes/` (no folder pick). Prompt / tools / look
 * stay editable later in「外包沙盒」.
 *
 * Occupancy mirrors AddAgentPanel: already-minted templates show「已添加」and
 * cannot be re-picked;「自定义」is only via TeamRoster「新建」, not this sheet.
 */
import { useEffect, useMemo, useState } from 'react'
import { Button, Modal } from '@xrkseek/client-ui-primitives'
import type { SessionId } from '@xrkseek/client-runtime/client'
import type { WorkspaceBrowserProps } from './contract/slots.ts'
import { CompanionBall } from './CompanionBall.tsx'
import { usePresenceModuleEnabled, useSeatTitles } from './dressing-scope.ts'
import {
  CHANNEL_PRESET_RAIL,
  DEFAULT_CHANNEL_MINT_TEMPLATE,
  seedToolNamesForMode,
  type ChannelMintTemplate,
  type ChannelMintTemplateId,
} from './channel-create-presets.ts'
import type { WorkspaceKey } from './locales.ts'
import css from './AddChannelPanel.module.css'

type Translate = WorkspaceBrowserProps['t']

/** Draft handed to WorkspaceBrowser / TeamRoster mint. */
export type ChannelCreateDraft = {
  readonly title: string
  readonly templateId: ChannelMintTemplateId
  readonly toolSurface?: ChannelMintTemplate['toolSurface']
  readonly injectProfile?: ChannelMintTemplate['injectProfile']
  /** Explicit tools allowlist drafted in「新建」(undefined = template seed). */
  readonly tools?: {
    readonly mode: 'allow' | 'deny'
    readonly names: readonly string[]
  }
  /** Optional nick applied after mint (local dressing). */
  readonly nickname?: string
  /** Look applied after mint — same fields as 外包已添加 editor. */
  readonly look?: {
    readonly shape: string
    readonly color: string
    readonly bodyColor?: string
    readonly eyeColor?: string
    readonly size?: number
    readonly kitHat?: string
    readonly kitGlasses?: string
    readonly kitHeld?: string
  }
}

function TemplateTile({
  template,
  label,
  description,
  selected,
  alreadyAdded,
  alreadyLabel,
  presenceOn,
  disabled,
  onSelect,
}: {
  template: ChannelMintTemplate
  label: string
  description: string
  selected: boolean
  alreadyAdded: boolean
  alreadyLabel: string
  presenceOn: boolean
  disabled: boolean
  onSelect: () => void
}) {
  const blocked = alreadyAdded
  return (
    <button
      type="button"
      className={css.tile}
      data-selected={selected && !blocked ? '' : undefined}
      data-added={alreadyAdded ? '' : undefined}
      disabled={disabled || blocked}
      onClick={onSelect}
      aria-pressed={selected && !blocked}
      aria-label={label}
      title={alreadyAdded ? `${label} · ${alreadyLabel}` : description}
    >
      {presenceOn ? (
        <CompanionBall
          shape={template.look.shape}
          color={template.look.color}
          size={0.85}
          kitHat={template.look.kitHat ?? 'none'}
          kitGlasses={template.look.kitGlasses ?? 'none'}
          kitHeld={template.look.kitHeld ?? 'none'}
        />
      ) : (
        <span className={css.initial} aria-hidden>
          {label.trim().slice(0, 1) || '?'}
        </span>
      )}
      <span className={css.tileName}>{label}</span>
      <span className={css.tileDesc}>{description}</span>
      {alreadyAdded
        ? <span className={css.tileBadge}>{alreadyLabel}</span>
        : null}
    </button>
  )
}

export function AddChannelPanel({
  open,
  onClose,
  sessionId,
  t,
  occupiedTemplateIds,
  listSessionTools,
  onContinue,
  onOpenTeam,
}: {
  open: boolean
  onClose: () => void
  sessionId: SessionId | undefined
  t: Translate
  /** Mint templates that already have a desk (product seeds + user mints). */
  occupiedTemplateIds: ReadonlySet<string>
  listSessionTools?: WorkspaceBrowserProps['listSessionTools']
  onContinue: (draft: ChannelCreateDraft) => void | Promise<void>
  /** Jump to「外包沙盒」editor after / instead of mint. */
  onOpenTeam?: () => void
}) {
  const seatTitles = useSeatTitles()
  const presenceOn = usePresenceModuleEnabled()
  const outsource = { outsource: seatTitles.outsource }
  const [title, setTitle] = useState('')
  const [templateId, setTemplateId] = useState<ChannelMintTemplateId | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [catalog, setCatalog] = useState<readonly {
    readonly name: string
    readonly surface: string
    readonly assignLocale?: 'company' | 'general'
    readonly group?: 'preset' | 'mcp'
  }[]>([])

  const selectable = useMemo(
    () => CHANNEL_PRESET_RAIL.filter((row) => !occupiedTemplateIds.has(row.id)),
    [occupiedTemplateIds],
  )

  useEffect(() => {
    if (!open) return
    setTitle('')
    setError(null)
    setBusy(false)
    // Prefer first free preset; null when all occupied (Add disabled).
    setTemplateId(selectable[0]?.id ?? null)
  }, [open, selectable])

  useEffect(() => {
    if (!open || !listSessionTools || sessionId === undefined) {
      setCatalog([])
      return
    }
    let cancelled = false
    void listSessionTools(sessionId).then(
      (value) => {
        if (cancelled) return
        setCatalog(value.tools)
      },
      () => {
        if (!cancelled) setCatalog([])
      },
    )
    return () => { cancelled = true }
  }, [open, listSessionTools, sessionId])

  const selectedTemplate = templateId !== null
    ? (CHANNEL_PRESET_RAIL.find((row) => row.id === templateId)
      ?? DEFAULT_CHANNEL_MINT_TEMPLATE)
    : undefined
  const previewNames = selectedTemplate
    ? seedToolNamesForMode(selectedTemplate, catalog)
    : []

  const canContinue = sessionId !== undefined
    && !busy
    && templateId !== null
    && !occupiedTemplateIds.has(templateId)

  const confirm = async () => {
    if (sessionId === undefined || busy || templateId === null) return
    if (occupiedTemplateIds.has(templateId)) return
    const template = CHANNEL_PRESET_RAIL.find((row) => row.id === templateId)
      ?? DEFAULT_CHANNEL_MINT_TEMPLATE
    const draftTitle = title.trim() || t(template.labelKey as WorkspaceKey)
    setBusy(true)
    setError(null)
    try {
      await onContinue({
        templateId,
        title: draftTitle,
      })
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => { if (!busy) onClose() }}
      closeLabel={t('close')}
      title={t('channel.add', outsource)}
      className={css.dialog}
      footer={(
        <>
          <Button variant="outline" disabled={busy} onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" disabled={!canContinue} onClick={() => { void confirm() }}>
            {t('channel.panel.confirm')}
          </Button>
        </>
      )}
    >
      {sessionId === undefined ? (
        <p className={css.hint}>{t('team.needSession')}</p>
      ) : (
        <div className={css.body}>
          <p className={css.hint}>
            {t('channel.panel.hint', {
              outsource: seatTitles.outsource,
              agent: seatTitles.agent,
            })}
          </p>
          <div
            className={css.grid}
            role="listbox"
            aria-label={t('channel.preset.pick', outsource)}
          >
            {CHANNEL_PRESET_RAIL.map((template) => (
              <TemplateTile
                key={template.id}
                template={template}
                label={t(template.labelKey as WorkspaceKey)}
                description={t(template.descriptionKey as WorkspaceKey)}
                selected={templateId === template.id}
                alreadyAdded={occupiedTemplateIds.has(template.id)}
                alreadyLabel={t('channel.alreadyAdded')}
                presenceOn={presenceOn}
                disabled={busy}
                onSelect={() => {
                  if (occupiedTemplateIds.has(template.id)) return
                  setTemplateId(template.id)
                  setError(null)
                }}
              />
            ))}
          </div>
          {selectable.length === 0 ? (
            <p className={css.hint}>
              {t('channel.pickAllAdded', outsource)}
            </p>
          ) : null}
          {previewNames.length > 0 && selectedTemplate ? (
            <details className={css.toolsFold}>
              <summary className={css.toolsFoldSummary}>
                {t('channel.presetTools', { n: previewNames.length })}
              </summary>
              <p className={css.toolsFoldNames}>{previewNames.join(' · ')}</p>
            </details>
          ) : null}
          {selectable.length > 0 ? (
            <div className={css.titleField}>
              <label className={css.titleLabel} htmlFor="channel-create-title">
                {t('channel.panel.title')}
              </label>
              <input
                id="channel-create-title"
                className={css.titleInput}
                value={title}
                placeholder={t('channel.panel.titlePlaceholder')}
                disabled={busy}
                onChange={(e) => { setTitle(e.target.value) }}
              />
            </div>
          ) : null}
          <p className={css.hint}>{t('channel.panel.editLater', outsource)}</p>
          {onOpenTeam ? (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => { onClose(); onOpenTeam() }}
            >
              {t('channel.panel.openLeadEdit', outsource)}
            </Button>
          ) : null}
          {error !== null ? (
            <p className={css.hint} role="alert">{error}</p>
          ) : null}
        </div>
      )}
    </Modal>
  )
}
