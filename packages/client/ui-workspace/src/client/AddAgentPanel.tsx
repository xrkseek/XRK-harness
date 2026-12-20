/**
 * Pick a Team roster member and mint their agent-home into the 干员 pane.
 * Tool surface / inject / allowlist / look are edited in「干员团队」
 * (same split as 外包: Add = mint, Lead/Team = edit).
 */
import { useEffect, useMemo, useState } from 'react'
import { Button, Modal } from '@xrkseek/client-ui-primitives'
import type { SessionId, WorkspaceId } from '@xrkseek/client-runtime/client'
import type { AgentTeamMemberRow, WorkspaceBrowserProps } from './contract/slots.ts'
import {
  CompanionBall,
  companionPaint,
} from './CompanionBall.tsx'
import {
  useDressingStickers,
  usePresenceModuleEnabled,
  useSeatTitles,
} from './dressing-scope.ts'
import {
  memberAppearanceLook,
  type DressingSticker,
} from './dressing-library.ts'
import css from './AddAgentPanel.module.css'
import { catalogMemberName, isOfficeSeatMemberId } from './catalog-labels.ts'

type Translate = WorkspaceBrowserProps['t']

function appearanceOf(member: AgentTeamMemberRow, stickers: readonly DressingSticker[]) {
  return memberAppearanceLook(member.appearance, stickers)
}

function MemberTile({
  member,
  displayName,
  stickers,
  selected,
  disabled,
  alreadyAdded,
  alreadyLabel,
  notReady,
  notReadyLabel,
  originLabel,
  presenceOn,
  onSelect,
}: {
  member: AgentTeamMemberRow
  displayName: string
  stickers: readonly DressingSticker[]
  selected: boolean
  disabled: boolean
  alreadyAdded: boolean
  alreadyLabel: string
  notReady: boolean
  notReadyLabel: string
  originLabel: string
  presenceOn: boolean
  onSelect: () => void
}) {
  const look = appearanceOf(member, stickers)
  const blocked = alreadyAdded || notReady
  return (
    <button
      type="button"
      className={css.tile}
      data-selected={selected ? '' : undefined}
      data-added={alreadyAdded ? '' : undefined}
      data-not-ready={notReady ? '' : undefined}
      disabled={disabled || blocked}
      onClick={onSelect}
      aria-label={displayName}
      title={notReady
        ? `${displayName} · ${notReadyLabel}`
        : `${displayName} · ${originLabel}`}
    >
      {presenceOn
        ? (
          <CompanionBall
            shape={look.shape}
            color={look.color}
            bodyColor={look.bodyColor}
            eyeColor={look.eyeColor}
            size={look.size}
            kitHat={look.engineHat}
            kitGlasses={look.engineGlasses}
            kitHeld={look.engineHeld}
            {...(look.overlayHat ? { overlayHat: look.overlayHat } : {})}
            {...(look.overlayGlasses ? { overlayGlasses: look.overlayGlasses } : {})}
            {...(look.overlayHeld ? { overlayHeld: look.overlayHeld } : {})}
          />
        )
        : (
          <span
            className={css.initial}
            style={{ background: look.bodyColor || companionPaint(look.color, false).body }}
            aria-hidden
          >
            {displayName.trim().slice(0, 1) || '?'}
          </span>
        )}
      <span className={css.tileName}>{displayName}</span>
      <span className={css.tileOrigin}>{originLabel}</span>
      {alreadyAdded
        ? <span className={css.tileBadge}>{alreadyLabel}</span>
        : notReady
          ? <span className={css.tileBadgeWarn}>{notReadyLabel}</span>
          : null}
    </button>
  )
}

export function AddAgentPanel({
  open,
  onClose,
  sessionId,
  t,
  boundMemberIds,
  workspaceTitleById,
  listTeam,
  upsertTeamMember,
  startSession,
  onOpenTeam,
}: {
  open: boolean
  onClose: () => void
  sessionId: SessionId | undefined
  t: Translate
  boundMemberIds: ReadonlySet<string>
  /** Project (+ other) workspace titles for roster origin labels. */
  workspaceTitleById: ReadonlyMap<string, string>
  listTeam: NonNullable<WorkspaceBrowserProps['listTeam']>
  upsertTeamMember: NonNullable<WorkspaceBrowserProps['upsertTeamMember']>
  startSession: (workspaceId?: WorkspaceId) => void
  onOpenTeam: () => void
}) {
  const stickers = useDressingStickers()
  const presenceOn = usePresenceModuleEnabled()
  const seatTitles = useSeatTitles()
  const [members, setMembers] = useState<readonly AgentTeamMemberRow[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const originOf = (member: AgentTeamMemberRow): string => {
    if (member.scope === 'workspace' && member.workspaceId) {
      const title = workspaceTitleById.get(member.workspaceId)?.trim()
      return t('agent.fromWorkspace', { name: title || member.workspaceId })
    }
    return t('agent.scopeGlobal')
  }

  useEffect(() => {
    if (!open) return
    setError(null)
    setSelectedId(null)
    if (sessionId === undefined) {
      setMembers([])
      return
    }
    void listTeam(sessionId).then(
      (rows) => { setMembers(rows) },
      (err: unknown) => {
        setError(err instanceof Error ? err.message : String(err))
        setMembers([])
      },
    )
  }, [open, sessionId, listTeam])

  /** 经理 / 向日葵 are office seats — open from TeamRoster, not mint 干员家 here. */
  const homeCandidates = useMemo(
    () => members.filter(row => !isOfficeSeatMemberId(row.id)),
    [members],
  )
  const selectable = useMemo(
    () => homeCandidates.filter(row =>
      !boundMemberIds.has(row.id) && row.ready !== false),
    [homeCandidates, boundMemberIds],
  )
  const selected = selectedId
    ? homeCandidates.find(row => row.id === selectedId)
    : undefined
  const selectedNotReady = selected?.ready === false
  const canAdd = selected !== undefined
    && !boundMemberIds.has(selected.id)
    && !isOfficeSeatMemberId(selected.id)
    && !selectedNotReady
    && !busy

  const confirmAdd = () => {
    if (sessionId === undefined || selected === undefined || !canAdd) return
    if (selected.ready === false) {
      setError(t('agent.notReadyHint', { agent: seatTitles.agent }))
      return
    }
    setBusy(true)
    setError(null)
    void upsertTeamMember(sessionId, {
      id: selected.id,
      name: selected.name,
      playbook: selected.playbook,
      role: selected.role,
      scope: selected.scope === 'global' ? 'global' : 'workspace',
      mintHome: true,
      ...(selected.brief ? { brief: selected.brief } : {}),
      ...(selected.inject === 'subagent' || selected.inject === 'minimal'
        ? { inject: selected.inject }
        : {}),
      ...(selected.basePreset ? { basePreset: selected.basePreset } : {}),
      ...(selected.tools?.names?.length
        ? {
            tools: {
              mode: selected.tools.mode === 'deny' ? 'deny' as const : 'allow' as const,
              names: [...selected.tools.names],
            },
          }
        : {}),
      ...(selected.appearance ? { appearance: selected.appearance } : {}),
      ...(selected.kind === 'advanced' || selected.kind === 'thin'
        ? { kind: selected.kind }
        : {}),
      ...(typeof selected.ready === 'boolean' ? { ready: selected.ready } : {}),
    }).then((saved) => {
      setBusy(false)
      onClose()
      if (saved.homeWorkspaceId) startSession(saved.homeWorkspaceId as WorkspaceId)
    }, (err: unknown) => {
      setBusy(false)
      setError(err instanceof Error ? err.message : String(err))
    })
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      closeLabel={t('close')}
      title={t('agent.addWorkspace', { agent: seatTitles.agent })}
      className={css.dialog}
      footer={(
        <>
          <Button variant="outline" disabled={busy} onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" disabled={!canAdd} onClick={confirmAdd}>
            {t('agent.pickConfirm')}
          </Button>
        </>
      )}
    >
      {sessionId === undefined ? (
        <p className={css.hint}>{t('team.needSession')}</p>
      ) : (
        <div className={css.body}>
          <p className={css.hint}>
            {t('agent.pickHint', {
              agent: seatTitles.agent,
              manager: seatTitles.manager,
            })}
          </p>
          {homeCandidates.length === 0 ? (
            <div className={css.empty}>
              <p>{t('agent.pickEmpty', { agent: seatTitles.agent })}</p>
              <Button variant="outline" size="sm" onClick={() => { onClose(); onOpenTeam() }}>
                {t('team.title', { agent: seatTitles.agent })}
              </Button>
            </div>
          ) : (
            <div className={css.grid} role="listbox" aria-label={t('agent.addWorkspace', { agent: seatTitles.agent })}>
              {homeCandidates.map((member) => (
                <MemberTile
                  key={member.id}
                  member={member}
                  displayName={catalogMemberName(member.id, member.name, t, seatTitles)}
                  stickers={stickers}
                  selected={selectedId === member.id}
                  disabled={busy}
                  alreadyAdded={boundMemberIds.has(member.id)}
                  alreadyLabel={t('agent.alreadyAdded')}
                  notReady={member.ready === false}
                  notReadyLabel={t('agent.notReady')}
                  originLabel={originOf(member)}
                  presenceOn={presenceOn}
                  onSelect={() => {
                    setSelectedId(member.id)
                    if (member.ready === false) {
                      setError(t('agent.notReadyHint', { agent: seatTitles.agent }))
                    } else setError(null)
                  }}
                />
              ))}
            </div>
          )}
          {selectable.length === 0 && homeCandidates.length > 0 ? (
            <p className={css.hint}>
              {homeCandidates.some(row =>
                !boundMemberIds.has(row.id) && row.ready === false)
                ? t('agent.notReadyHint', { agent: seatTitles.agent })
                : t('agent.pickAllAdded', { agent: seatTitles.agent })}
            </p>
          ) : null}
          <p className={css.hint}>{t('agent.progressiveHint', { agent: seatTitles.agent })}</p>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => { onClose(); onOpenTeam() }}
          >
            {t('agent.openRosterEdit', { agent: seatTitles.agent })}
          </Button>
          {error !== null ? <div className={css.error} role="alert">{error}</div> : null}
        </div>
      )}
    </Modal>
  )
}
