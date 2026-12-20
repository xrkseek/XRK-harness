/**
 * Sidebar Agent Team: 干员 balls (shape / color / face).
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Button, DisclosureSection, IconChevronDownOutlineRegular,
  IconSlidersTwoOutlineRegular, Menu, Modal,
} from '@xrkseek/client-ui-primitives'
import {
  clearTeamRosterLive,
  normalizeTeamRosterLiveLook,
  patchTeamRosterLive,
  type SessionId,
  type WorkspaceId,
  type WorkspaceView,
} from '@xrkseek/client-runtime/client'
import type {
  AgentTeamMemberRow, DirectoryFlowOwnerProps, WorkspaceBrowserProps,
} from './contract/slots.ts'
import type { WorkspaceKey } from './locales.ts'
import {
  CompanionBall,
  CompanionKitMark,
  CompanionShapeGlyph,
  COMPANION_COLORS,
  COMPANION_SHAPES,
  companionPaint,
} from './CompanionBall.tsx'
import {
  addDressingSticker,
  BALL_SIZE_MAX,
  BALL_SIZE_MIN,
  BALL_SIZE_STEP,
  BOSS_NICKNAME_MAX,
  removeDressingSticker,
  setBossLookField,
  setBossNickname,
  setBossSize,
  setChannelLeadLookField,
  setChannelLeadNickname,
  setChannelLeadSize,
  useBossLook,
  useBossNickname,
  useChannelLeadDressing,
  useDressingStickers,
  usePresenceModuleEnabled,
  useSeatTitles,
} from './dressing-scope.ts'
import {
  FACE_MAX,
  GLASSES_BUILTINS,
  HAT_BUILTINS,
  HELD_BUILTINS,
  memberAppearanceLook,
  resolveEnginePick,
  resolveStickerOverlay,
  splitLegacyKit,
  stickerRef,
  stickersForSlot,
  type DressingSticker,
} from './dressing-library.ts'
import css from './TeamRoster.module.css'
import {
  bytesToBase64,
  downloadExportedMember,
  downloadMemberCardJson,
  parseMemberImportBytes,
  type SpawnRole,
} from './member-pack.ts'
import {
  catalogMemberBrief,
  catalogMemberName,
  isOfficeSeatMemberId,
} from './catalog-labels.ts'
import { AssignableToolsPicker } from './AssignableToolsPicker.tsx'
import { ExtraWritableRootsInput } from './ExtraWritableRootsInput.tsx'
import type { ChannelCreateDraft } from './AddChannelPanel.tsx'
import { ToolInheritList } from './ToolInheritList.tsx'
import {
  CHANNEL_MINT_TEMPLATES,
  CHANNEL_PRESET_RAIL,
  channelCreateFromMintDraft,
  channelPresetId,
  channelPresetTemplate,
  DEFAULT_CHANNEL_MINT_TEMPLATE,
  parseChannelPresetId,
  seedToolNamesForMode,
  type ChannelMintTemplate,
  type ChannelMintTemplateId,
} from './channel-create-presets.ts'

type Translate = WorkspaceBrowserProps['t']
type ToolMode = 'inherit' | 'allow' | 'deny'

/**
 * Product seed desk ids → mint template (list may omit `channel.template`
 * until deploy meta is hydrated — still hide matching 预置 balls).
 */
const PRODUCT_OUTSOURCE_TEMPLATE: Readonly<Record<string, ChannelMintTemplateId>> = {
  ws_outsource_chat: 'chat',
  ws_outsource_research: 'research',
  ws_outsource_light: 'lightTools',
}

const ROLES: readonly SpawnRole[] = ['default', 'worker', 'researcher', 'reviewer', 'lead']
const FILE_TOOLS = ['bash', 'read', 'grep', 'glob'] as const

function appearanceOf(member: AgentTeamMemberRow, stickers: readonly DressingSticker[]) {
  return memberAppearanceLook(member.appearance, stickers)
}

/**
 * Body / eye hex overrides for one companion. Empty string = follow the preset
 * palette entirely; the swatch then previews that preset colour.
 */
function CustomColorRow({
  bodyColor,
  eyeColor,
  fallbackBody,
  fallbackEyes,
  disabled,
  bodyLabel,
  eyeLabel,
  resetLabel,
  size,
  sizeLabel,
  onBody,
  onEyes,
  onSize,
  onReset,
}: {
  readonly bodyColor: string
  readonly eyeColor: string
  readonly fallbackBody: string
  readonly fallbackEyes: string
  readonly disabled?: boolean
  readonly bodyLabel: string
  readonly eyeLabel: string
  readonly resetLabel: string
  /** Ball size trim 0.8–1.2. */
  readonly size: number
  readonly sizeLabel: string
  readonly onBody: (hex: string) => void
  readonly onEyes: (hex: string) => void
  readonly onSize: (size: number) => void
  readonly onReset: () => void
}) {
  const overridden = Boolean(bodyColor || eyeColor)
  return (
    <div className={css.customRow} role="group" aria-label={resetLabel}>
      <label className={css.customField}>
        <span className={css.customLabel}>{bodyLabel}</span>
        <input
          className={css.customSwatch}
          type="color"
          value={bodyColor || fallbackBody}
          disabled={disabled}
          aria-label={bodyLabel}
          onChange={(e) => { onBody(e.target.value) }}
        />
      </label>
      <label className={css.customField}>
        <span className={css.customLabel}>{eyeLabel}</span>
        <input
          className={css.customSwatch}
          type="color"
          value={eyeColor || fallbackEyes}
          disabled={disabled}
          aria-label={eyeLabel}
          onChange={(e) => { onEyes(e.target.value) }}
        />
      </label>
      <button
        type="button"
        className={css.followPreset}
        disabled={disabled || !overridden}
        onClick={onReset}
      >
        {resetLabel}
      </button>
      {/* 表情球大小：舞台盒子固定，只缩里面的球（见 CompanionBall）。 */}
      <label className={css.sizeRow}>
        <span className={css.customLabel}>{sizeLabel}</span>
        <input
          type="range"
          className={css.sizeRange}
          min={BALL_SIZE_MIN}
          max={BALL_SIZE_MAX}
          step={BALL_SIZE_STEP}
          value={size}
          disabled={disabled}
          aria-label={sizeLabel}
          onChange={(e) => { onSize(Number(e.target.value)) }}
        />
        <span className={css.sizeValue}>{Math.round(size * 100)}%</span>
      </label>
    </div>
  )
}

function normalizeToolNames(names: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of names) {
    const name = raw.trim().toLowerCase()
    if (!name || seen.has(name)) continue
    seen.add(name)
    out.push(name)
  }
  return out
}

function MemberGlyph({
  presenceOn,
  look,
}: {
  presenceOn: boolean
  look: ReturnType<typeof appearanceOf>
}) {
  if (!presenceOn) {
    return (
      <span
        className={css.listSwatch}
        style={{ background: look.bodyColor || companionPaint(look.color, false).body }}
        aria-hidden
      />
    )
  }
  return (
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
}

function MemberBall({
  member,
  displayName,
  displayBrief,
  stickers,
  selected,
  disabled,
  seedLabel,
  advancedLabel,
  notReadyLabel,
  roleLabel,
  presenceOn,
  onSelect,
}: {
  member: AgentTeamMemberRow
  displayName: string
  displayBrief?: string
  stickers: readonly DressingSticker[]
  selected: boolean
  disabled: boolean
  seedLabel: string
  advancedLabel: string
  notReadyLabel: string
  roleLabel: string
  presenceOn: boolean
  onSelect: () => void
}) {
  const look = appearanceOf(member, stickers)
  const title = displayBrief ? `${displayName} — ${displayBrief}` : displayName
  if (!presenceOn) {
    const meta = [roleLabel, displayBrief?.trim()].filter(Boolean).join(' · ')
    return (
      <button
        type="button"
        className={selected ? css.listRowOn : css.listRow}
        disabled={disabled}
        onClick={onSelect}
        aria-pressed={selected}
        aria-label={title}
        title={title}
      >
        <MemberGlyph presenceOn={false} look={look} />
        <span className={css.listBody}>
          <span className={css.listNameRow}>
            <span className={css.listName}>{displayName}</span>
            {member.kind === 'advanced'
              ? <span className={css.listTag}>{advancedLabel}</span>
              : null}
            {(member.catalog === true || member.seed === true) && seedLabel
              ? <span className={css.listTag}>{seedLabel}</span>
              : null}
            {member.ready === false
              ? <span className={css.listTagWarn}>{notReadyLabel}</span>
              : null}
          </span>
          {meta ? <span className={css.listMeta}>{meta}</span> : null}
        </span>
      </button>
    )
  }
  return (
    <button
      type="button"
      className={selected ? css.ballCardOn : css.ballCard}
      disabled={disabled}
      onClick={onSelect}
      aria-pressed={selected}
      aria-label={title}
      title={title}
    >
      <span className={css.ballGlyphWrap}>
        <MemberGlyph presenceOn={presenceOn} look={look} />
        {member.kind === 'advanced'
          ? <span className={css.advancedMark} title={advancedLabel}>{advancedLabel}</span>
          : null}
      </span>
      <span className={css.ballCaption}>
        <span className={css.ballName}>{displayName}</span>
        {(member.catalog === true || member.seed === true) && seedLabel
          ? <span className={css.seed}>{seedLabel}</span>
          : null}
        {member.ready === false
          ? <span className={css.notReady}>{notReadyLabel}</span>
          : null}
      </span>
    </button>
  )
}

function isDraftMemberId(id: string | null): id is 'new-global' | 'new-workspace' {
  return id === 'new-global' || id === 'new-workspace'
}

function isNewChannelDraft(id: string | null): id is 'new-channel' {
  return id === 'new-channel'
}

function isChannelPresetDraft(id: string | null): boolean {
  return parseChannelPresetId(id) !== undefined
}

function isBossSeatId(id: string | null): id is 'boss' {
  return id === 'boss'
}

/** Sidebar section that opened the roster — filters seats vs 干员 vs 外包沙盒. */
export type TeamRosterLane = 'manager' | 'agents' | 'channel'

const CHANNEL_LEAD_PREFIX = 'channel-lead:'

function channelLeadId(workspaceId: string): string {
  return `${CHANNEL_LEAD_PREFIX}${workspaceId}`
}

function parseChannelLeadId(id: string | null): string | undefined {
  if (id === null || !id.startsWith(CHANNEL_LEAD_PREFIX)) return undefined
  const workspaceId = id.slice(CHANNEL_LEAD_PREFIX.length)
  return workspaceId === '' ? undefined : workspaceId
}

/** Fixed 老板 seat ball — look comes from Host `ui-presence`, not roster. */
function BossSeatBall({
  selected,
  disabled,
  displayName,
  look,
  presenceOn,
  seedLabel,
  onSelect,
}: {
  selected: boolean
  disabled: boolean
  displayName: string
  look: {
    shape: string
    color: string
    bodyColor?: string
    eyeColor?: string
    size?: number
    engineHat: string
    engineGlasses: string
    engineHeld: string
    overlayHat?: string
    overlayGlasses?: string
    overlayHeld?: string
  }
  presenceOn: boolean
  seedLabel: string
  onSelect: () => void
}) {
  if (!presenceOn) {
    return (
      <button
        type="button"
        className={selected ? css.listRowOn : css.listRow}
        disabled={disabled}
        onClick={onSelect}
        aria-pressed={selected}
        aria-label={displayName}
        title={displayName}
      >
        <MemberGlyph presenceOn={false} look={{
          shape: look.shape,
          color: look.color,
          bodyColor: look.bodyColor ?? '',
          eyeColor: look.eyeColor ?? '',
          size: look.size ?? 1,
          kitHat: look.engineHat,
          kitGlasses: look.engineGlasses,
          kitHeld: look.engineHeld,
          engineHat: look.engineHat,
          engineGlasses: look.engineGlasses,
          engineHeld: look.engineHeld,
          ...(look.overlayHat ? { overlayHat: look.overlayHat } : {}),
          ...(look.overlayGlasses ? { overlayGlasses: look.overlayGlasses } : {}),
          ...(look.overlayHeld ? { overlayHeld: look.overlayHeld } : {}),
        }}
        />
        <span className={css.listBody}>
          <span className={css.listNameRow}>
            <span className={css.listName}>{displayName}</span>
            <span className={css.listTag}>{seedLabel}</span>
          </span>
        </span>
      </button>
    )
  }
  return (
    <button
      type="button"
      className={selected ? css.ballCardOn : css.ballCard}
      disabled={disabled}
      onClick={onSelect}
      aria-pressed={selected}
      aria-label={displayName}
      title={displayName}
    >
      <span className={css.ballGlyphWrap}>
        <CompanionBall
          shape={look.shape}
          color={look.color}
          /* Custom hex overrides must reach the engine too — the rail paint was
           * already fixed, but this branch still fell back to the preset. */
          bodyColor={look.bodyColor ?? ''}
          eyeColor={look.eyeColor ?? ''}
          size={look.size ?? 1}
          kitHat={look.engineHat}
          kitGlasses={look.engineGlasses}
          kitHeld={look.engineHeld}
          {...(look.overlayHat ? { overlayHat: look.overlayHat } : {})}
          {...(look.overlayGlasses ? { overlayGlasses: look.overlayGlasses } : {})}
          {...(look.overlayHeld ? { overlayHeld: look.overlayHeld } : {})}
        />
      </span>
      <span className={css.ballCaption}>
        <span className={css.ballName}>{displayName}</span>
        <span className={css.seed}>{seedLabel}</span>
      </span>
    </button>
  )
}

function NewMemberBall({
  selected,
  disabled,
  caption,
  label,
  presenceOn,
  onSelect,
}: {
  selected: boolean
  disabled: boolean
  caption: string
  label: string
  presenceOn: boolean
  onSelect: () => void
}) {
  const pick = (e: { currentTarget: HTMLElement }) => {
    onSelect()
    e.currentTarget.blur()
  }
  if (!presenceOn) {
    return (
      <button
        type="button"
        className={selected ? css.listRowOn : css.listRow}
        disabled={disabled}
        onClick={pick}
        aria-pressed={selected}
        aria-label={label}
      >
        <span className={`${css.listSwatch} ${css.listSwatchEmpty}`} aria-hidden>+</span>
        <span className={css.listBody}>
          <span className={css.listName}>{caption}</span>
        </span>
      </button>
    )
  }
  return (
    <button
      type="button"
      className={selected ? css.ballCardOn : css.ballCard}
      disabled={disabled}
      onClick={pick}
      aria-pressed={selected}
      aria-label={label}
    >
      <CompanionBall shape="blob" color="cream" empty />
      <span className={css.ballName}>{caption}</span>
    </button>
  )
}

/** One 外包沙盒 rail ball — look comes from Host `ui-presence.channelLeads`. */
function ChannelLeadRailBall({
  workspaceId,
  title,
  brief,
  selected,
  disabled,
  roleLabel,
  presenceOn,
  onSelect,
}: {
  workspaceId: string
  title: string
  brief: string
  selected: boolean
  disabled: boolean
  roleLabel: string
  presenceOn: boolean
  onSelect: () => void
}) {
  const dressing = useChannelLeadDressing(workspaceId)
  const stickers = useDressingStickers()
  const displayName = dressing.nickname.trim() || title
  const member: AgentTeamMemberRow = {
    id: channelLeadId(workspaceId),
    name: displayName,
    playbook: '',
    role: 'lead',
    updatedAt: 0,
    brief,
    appearance: {
      shape: dressing.shape,
      color: dressing.color,
      bodyColor: dressing.bodyColor || undefined,
      eyeColor: dressing.eyeColor || undefined,
      size: dressing.size,
      kitHat: dressing.kitHat,
      kitGlasses: dressing.kitGlasses,
      kitHeld: dressing.kitHeld,
    },
  }
  return (
    <MemberBall
      member={member}
      displayName={displayName}
      displayBrief={brief}
      stickers={stickers}
      selected={selected}
      disabled={disabled}
      seedLabel=""
      advancedLabel=""
      notReadyLabel=""
      roleLabel={roleLabel}
      presenceOn={presenceOn}
      onSelect={onSelect}
    />
  )
}

/**
 * Catalog-like preset ball — no workspace until「添加」mints a desk
 * (same progressive shape as 干员目录种).
 */
function ChannelPresetRailBall({
  template,
  label,
  brief,
  selected,
  disabled,
  seedLabel,
  presenceOn,
  onSelect,
}: {
  template: ChannelMintTemplate
  label: string
  brief: string
  selected: boolean
  disabled: boolean
  seedLabel: string
  presenceOn: boolean
  onSelect: () => void
}) {
  const pick = (e: { currentTarget: HTMLElement }) => {
    onSelect()
    e.currentTarget.blur()
  }
  if (!presenceOn) {
    return (
      <button
        type="button"
        className={selected ? css.listRowOn : css.listRow}
        disabled={disabled}
        onClick={pick}
        aria-pressed={selected}
        aria-label={label}
        title={brief}
      >
        <span className={css.listSwatch} aria-hidden>
          {label.trim().slice(0, 1) || '?'}
        </span>
        <span className={css.listBody}>
          <span className={css.listNameRow}>
            <span className={css.listName}>{label}</span>
            <span className={css.listTag}>{seedLabel}</span>
          </span>
        </span>
      </button>
    )
  }
  return (
    <button
      type="button"
      className={selected ? css.ballCardOn : css.ballCard}
      disabled={disabled}
      onClick={pick}
      aria-pressed={selected}
      aria-label={label}
      title={brief}
    >
      <span className={css.ballGlyphWrap}>
        <CompanionBall
          shape={template.look.shape}
          color={template.look.color}
          size={0.85}
          kitHat={template.look.kitHat ?? 'none'}
          kitGlasses={template.look.kitGlasses ?? 'none'}
          kitHeld={template.look.kitHeld ?? 'none'}
        />
      </span>
      <span className={css.ballCaption}>
        <span className={css.ballName}>{label}</span>
        <span className={css.seed}>{seedLabel}</span>
      </span>
    </button>
  )
}

const CHANNEL_INJECTS = ['sandbox-thin', 'sandbox-zero'] as const
type ChannelInjectId = (typeof CHANNEL_INJECTS)[number]
/** User-mint / edit surfaces — ACP / A2A stay Host protocol anchors, not roster picks. */
const CHANNEL_SURFACES = [
  'opencode-compat',
  'custom',
] as const
type ChannelSurfaceId = (typeof CHANNEL_SURFACES)[number]

function isKnownChannelInject(value: string | undefined): value is ChannelInjectId {
  return value === 'sandbox-thin' || value === 'sandbox-zero'
}
function isKnownChannelSurface(value: string | undefined): value is ChannelSurfaceId {
  return value === 'opencode-compat' || value === 'custom'
}

function ChannelLeadEditor({
  workspaceId,
  title,
  channel,
  busy,
  presenceOn,
  t,
  onOpen,
  patchChannel,
  sessionId,
  listSessionTools,
}: {
  workspaceId: string
  title: string
  channel?: WorkspaceView['channel']
  busy: boolean
  presenceOn: boolean
  t: Translate
  onOpen: () => void
  patchChannel?: NonNullable<WorkspaceBrowserProps['patchChannel']>
  sessionId?: SessionId
  listSessionTools?: WorkspaceBrowserProps['listSessionTools']
}) {
  const dressing = useChannelLeadDressing(workspaceId)
  const stickers = useDressingStickers()
  const seatTitles = useSeatTitles()
  const outsource = { outsource: seatTitles.outsource }
  const [nickDraft, setNickDraft] = useState(dressing.nickname)
  /** Always show deploy (surface / inject / tools) — same openness as 干员 editor. */
  const [titleDraft, setTitleDraft] = useState(title)
  const [titleDirty, setTitleDirty] = useState(false)
  const [injectProfile, setInjectProfile] = useState<string>(
    () => channel?.injectProfile ?? 'sandbox-thin',
  )
  const [toolSurface, setToolSurface] = useState<string>(
    () => channel?.toolSurface ?? 'opencode-compat',
  )
  const [toolMode, setToolMode] = useState<'allow' | 'deny'>(
    () => (channel?.tools?.mode === 'deny' ? 'deny' : 'allow'),
  )
  const [toolNames, setToolNames] = useState<string[]>(
    () => [...(channel?.tools?.names ?? [])],
  )
  const [extraRoots, setExtraRoots] = useState<string[]>(
    () => [...(channel?.extraWritableRoots ?? [])],
  )
  const [deployError, setDeployError] = useState<string | null>(null)
  const [deployBusy, setDeployBusy] = useState(false)
  const [surfaceMenuOpen, setSurfaceMenuOpen] = useState(false)
  const [injectMenuOpen, setInjectMenuOpen] = useState(false)
  const [toolsModeMenuOpen, setToolsModeMenuOpen] = useState(false)
  const deployBusyRef = useRef(false)
  const isIm = workspaceId === 'ws_im' || channel?.hintKey === 'im'
  const canPatchDeploy = Boolean(patchChannel) && !isIm

  const serverSnapRef = useRef({
    workspaceId,
    title,
    injectProfile: channel?.injectProfile as string | undefined,
    toolSurface: channel?.toolSurface as string | undefined,
    toolsKey: JSON.stringify(channel?.tools ?? null),
    extraRootsKey: JSON.stringify(channel?.extraWritableRoots ?? []),
  })

  useEffect(() => {
    setNickDraft((prev) => (prev === dressing.nickname ? prev : dressing.nickname))
  }, [dressing.nickname])

  useEffect(() => {
    const nextToolsKey = JSON.stringify(channel?.tools ?? null)
    const nextExtraRootsKey = JSON.stringify(channel?.extraWritableRoots ?? [])
    const prev = serverSnapRef.current
    const wsChanged = workspaceId !== prev.workspaceId
    if (wsChanged) {
      setTitleDraft(title)
      setTitleDirty(false)
      setInjectProfile(channel?.injectProfile ?? 'sandbox-thin')
      setToolSurface(channel?.toolSurface ?? 'opencode-compat')
      setToolMode(channel?.tools?.mode === 'deny' ? 'deny' : 'allow')
      setToolNames([...(channel?.tools?.names ?? [])])
      setExtraRoots([...(channel?.extraWritableRoots ?? [])])
      setDeployError(null)
    } else {
      if (!titleDirty && title !== prev.title) setTitleDraft(title)
      if (channel?.injectProfile !== prev.injectProfile) {
        setInjectProfile(channel?.injectProfile ?? 'sandbox-thin')
      }
      if (channel?.toolSurface !== prev.toolSurface) {
        setToolSurface(channel?.toolSurface ?? 'opencode-compat')
      }
      if (nextToolsKey !== prev.toolsKey) {
        setToolMode(channel?.tools?.mode === 'deny' ? 'deny' : 'allow')
        setToolNames([...(channel?.tools?.names ?? [])])
      }
      if (nextExtraRootsKey !== prev.extraRootsKey) {
        setExtraRoots([...(channel?.extraWritableRoots ?? [])])
      }
    }
    serverSnapRef.current = {
      workspaceId,
      title,
      injectProfile: channel?.injectProfile as string | undefined,
      toolSurface: channel?.toolSurface as string | undefined,
      toolsKey: nextToolsKey,
      extraRootsKey: nextExtraRootsKey,
    }
  }, [workspaceId, title, channel?.injectProfile, channel?.toolSurface, channel?.tools, channel?.extraWritableRoots, titleDirty])

  const saveDeploy = (
    patch: {
      title?: string
      injectProfile?: 'sandbox-thin' | 'sandbox-zero'
      toolSurface?: ChannelSurfaceId
      tools?: { mode: 'allow' | 'deny'; names: string[] } | null
      extraWritableRoots?: string[]
    },
    rollback: () => void,
  ) => {
    if (!patchChannel || deployBusyRef.current) return
    if (
      isIm
      && (patch.injectProfile !== undefined
        || patch.toolSurface !== undefined
        || patch.tools !== undefined
        || patch.extraWritableRoots !== undefined)
    ) {
      return
    }
    deployBusyRef.current = true
    setDeployBusy(true)
    setDeployError(null)
    void patchChannel({
      workspaceId: workspaceId as WorkspaceId,
      ...patch,
    }).then(() => {
      deployBusyRef.current = false
      setDeployBusy(false)
      if (patch.title !== undefined) {
        setTitleDirty(false)
      }
    }, (err: unknown) => {
      deployBusyRef.current = false
      setDeployBusy(false)
      setDeployError(err instanceof Error ? err.message : String(err))
      rollback()
    })
  }

  const unknownInject = !isKnownChannelInject(injectProfile)
  const unknownSurface = !isKnownChannelSurface(toolSurface)

  return (
    <div className={css.editor}>
      <p className={css.fieldHint}>
        {t(
          presenceOn ? 'team.channelLead.brief' : 'team.channelLead.brief.off',
          outsource,
        )}
      </p>
      <div className={css.field}>
        <span className={css.label}>{t('team.channelLeads', outsource)}</span>
        <p className={css.workspaceTitle}>{title}</p>
      </div>
      <div className={css.field}>
        <label className={css.label} htmlFor="team-channel-lead-nickname">
          {t('team.bossNickname')}
        </label>
        <input
          id="team-channel-lead-nickname"
          className={css.input}
          value={nickDraft}
          maxLength={BOSS_NICKNAME_MAX}
          placeholder={t('team.bossNicknamePlaceholder')}
          disabled={busy}
          onChange={(e) => { setNickDraft(e.target.value) }}
          onBlur={() => { setChannelLeadNickname(workspaceId, nickDraft) }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return
            e.preventDefault()
            setChannelLeadNickname(workspaceId, nickDraft)
            ;(e.target as HTMLInputElement).blur()
          }}
        />
        <p className={css.fieldHint}>{t('team.channelLead.live')}</p>
      </div>
      {/* Always expose look for 外包沙盒 — rail balls already paint when
       * presence is on; when off the editor is still the only dress surface. */}
      {(
        <div className={`${css.field} ${css.lookBlock}`}>
          <span className={css.label}>{t('team.channelLead.look', outsource)}</span>
          <div className={css.lookPreview} aria-label={t('team.lookPreview')}>
            <CompanionBall
              preview
              shape={dressing.shape}
              color={dressing.color}
              bodyColor={dressing.bodyColor}
              eyeColor={dressing.eyeColor}
              size={dressing.size}
              kitHat={resolveEnginePick(dressing.kitHat, HAT_BUILTINS)}
              kitGlasses={resolveEnginePick(dressing.kitGlasses, GLASSES_BUILTINS)}
              kitHeld={resolveEnginePick(dressing.kitHeld, HELD_BUILTINS)}
              overlayHat={resolveStickerOverlay(dressing.kitHat, stickers)}
              overlayGlasses={resolveStickerOverlay(dressing.kitGlasses, stickers)}
              overlayHeld={resolveStickerOverlay(dressing.kitHeld, stickers)}
            />
            <div className={css.lookPreviewMeta}>
              <p className={css.lookPreviewLabel}>{t('team.lookPreview')}</p>
              <p className={css.lookPreviewName}>
                {nickDraft.trim() || title}
              </p>
            </div>
          </div>
          <div className={css.picks} role="group" aria-label={t('team.shape')}>
            {COMPANION_SHAPES.map((id) => (
              <button
                key={id}
                type="button"
                className={dressing.shape === id ? css.pickOn : css.pick}
                aria-label={t(`team.shape.${id}` as WorkspaceKey)}
                aria-pressed={dressing.shape === id}
                disabled={busy}
                onClick={() => { setChannelLeadLookField(workspaceId, 'shape', id) }}
              >
                <CompanionShapeGlyph shape={id} />
              </button>
            ))}
          </div>
          <div className={css.picks} role="group" aria-label={t('team.color')}>
            {COMPANION_COLORS.map((id) => (
              <button
                key={id}
                type="button"
                className={dressing.color === id ? css.swatchOn : css.swatch}
                style={{ background: companionPaint(id, false).body }}
                aria-label={t(`team.color.${id}` as WorkspaceKey)}
                aria-pressed={dressing.color === id}
                disabled={busy}
                onClick={() => { setChannelLeadLookField(workspaceId, 'color', id) }}
              />
            ))}
          </div>
          <CustomColorRow
            bodyColor={dressing.bodyColor}
            eyeColor={dressing.eyeColor}
            fallbackBody={companionPaint(dressing.color, false).body}
            fallbackEyes={companionPaint(dressing.color, false).eyes}
            disabled={busy}
            bodyLabel={t('presenceCustom.body' as WorkspaceKey)}
            eyeLabel={t('presenceCustom.eyes' as WorkspaceKey)}
            resetLabel={t('presenceCustom.followPreset' as WorkspaceKey)}
            onBody={(hex) => { setChannelLeadLookField(workspaceId, 'bodyColor', hex) }}
            onEyes={(hex) => { setChannelLeadLookField(workspaceId, 'eyeColor', hex) }}
            size={dressing.size}
            sizeLabel={t('presenceCustom.size' as WorkspaceKey)}
            onSize={(next) => { setChannelLeadSize(workspaceId, next) }}
            onReset={() => {
              setChannelLeadLookField(workspaceId, 'bodyColor', '')
              setChannelLeadLookField(workspaceId, 'eyeColor', '')
            }}
          />
          <p className={css.faceHint}>{t('team.overlayHint')}</p>
          {([
            ['hat', dressing.kitHat, 'kitHat', HAT_BUILTINS],
            ['glasses', dressing.kitGlasses, 'kitGlasses', GLASSES_BUILTINS],
            ['held', dressing.kitHeld, 'kitHeld', HELD_BUILTINS],
          ] as const).map(([slot, pick, field, builtins]) => (
            <div
              key={slot}
              className={css.picks}
              role="group"
              aria-label={t(`team.overlay.${slot}` as WorkspaceKey)}
            >
              {builtins.map((id) => (
                <button
                  key={id}
                  type="button"
                  className={pick === id ? css.pickOn : css.pick}
                  aria-label={t(`team.kit.${id}` as WorkspaceKey)}
                  aria-pressed={pick === id}
                  disabled={busy}
                  onClick={() => { setChannelLeadLookField(workspaceId, field, id) }}
                >
                  <CompanionKitMark
                    kit={id}
                    {...(css.kitGlyph ? { className: css.kitGlyph } : {})}
                  />
                </button>
              ))}
              {stickersForSlot(stickers, slot).map((row) => {
                const ref = stickerRef(row.id)
                return (
                  <div
                    key={row.id}
                    className={pick === ref ? css.overlayCubeOn : css.overlayCube}
                  >
                    <button
                      type="button"
                      className={css.pick}
                      disabled={busy}
                      aria-pressed={pick === ref}
                      onClick={() => { setChannelLeadLookField(workspaceId, field, ref) }}
                    >
                      <span
                        className={css.overlayThumb}
                        style={{ backgroundImage: `url(${row.image})` }}
                      />
                    </button>
                  </div>
                )
              })}
            </div>
          ))}
        </div>
      )}
      {patchChannel ? (
        <div className={css.field}>
          <p className={css.fieldHint}>{t('team.channelLead.deployHint')}</p>
          {isIm ? (
            <p className={css.fieldHint}>{t('team.channelLead.imLocked')}</p>
          ) : null}
          <label className={css.label} htmlFor="team-channel-title">
            {t('team.channelLead.title')}
          </label>
          <input
            id="team-channel-title"
            className={css.input}
            value={titleDraft}
            disabled={busy || deployBusy}
            onChange={(e) => {
              setTitleDraft(e.target.value)
              setTitleDirty(true)
            }}
            onBlur={() => {
              const next = titleDraft.trim()
              if (!next || next === title) {
                setTitleDraft(title)
                setTitleDirty(false)
                return
              }
              saveDeploy({ title: next }, () => {
                setTitleDraft(title)
                setTitleDirty(false)
              })
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              e.preventDefault()
              ;(e.target as HTMLInputElement).blur()
            }}
          />
          {canPatchDeploy ? (
            <>
              <label className={css.label} htmlFor="team-channel-surface">
                {t('team.channelLead.surfaceLabel')}
              </label>
              <p className={css.fieldHint}>{t('team.channelLead.surfaceHint')}</p>
              <Menu
                open={surfaceMenuOpen}
                portal
                items={[
                  ...(unknownSurface ? [{ id: toolSurface, label: toolSurface }] : []),
                  ...CHANNEL_SURFACES.map((id) => ({
                    id,
                    label: t(`team.channelLead.surface.${id}` as WorkspaceKey),
                  })),
                ]}
                selectedId={toolSurface}
                onSelect={(id) => {
                  setSurfaceMenuOpen(false)
                  if (!isKnownChannelSurface(id) || id === toolSurface) return
                  const prev = toolSurface
                  setToolSurface(id)
                  saveDeploy({ toolSurface: id }, () => { setToolSurface(prev) })
                }}
                onClose={() => { setSurfaceMenuOpen(false) }}
                anchor={(
                  <button
                    type="button"
                    id="team-channel-surface"
                    className={`${css.select} ${css.menuTrigger}`}
                    aria-haspopup="menu"
                    aria-expanded={surfaceMenuOpen}
                    disabled={busy || deployBusy}
                    onClick={() => { setSurfaceMenuOpen((v) => !v) }}
                  >
                    <span className={css.menuTriggerLabel}>
                      {unknownSurface
                        ? toolSurface
                        : t(`team.channelLead.surface.${toolSurface}` as WorkspaceKey)}
                    </span>
                    <IconChevronDownOutlineRegular className={css.menuChevron} size={14} aria-hidden="true" />
                  </button>
                )}
              />
              <label className={css.label} htmlFor="team-channel-inject">
                {t('team.channelLead.inject')}
              </label>
              <p className={css.fieldHint}>{t('team.channelLead.injectHint')}</p>
              <Menu
                open={injectMenuOpen}
                portal
                items={[
                  ...(unknownInject ? [{ id: injectProfile, label: injectProfile }] : []),
                  ...CHANNEL_INJECTS.map((id) => ({
                    id,
                    label: t(`team.channelLead.inject.${id}` as WorkspaceKey),
                  })),
                ]}
                selectedId={injectProfile}
                onSelect={(id) => {
                  setInjectMenuOpen(false)
                  if (!isKnownChannelInject(id) || id === injectProfile) return
                  const prev = injectProfile
                  setInjectProfile(id)
                  saveDeploy({ injectProfile: id }, () => { setInjectProfile(prev) })
                }}
                onClose={() => { setInjectMenuOpen(false) }}
                anchor={(
                  <button
                    type="button"
                    id="team-channel-inject"
                    className={`${css.select} ${css.menuTrigger}`}
                    aria-haspopup="menu"
                    aria-expanded={injectMenuOpen}
                    disabled={busy || deployBusy}
                    onClick={() => { setInjectMenuOpen((v) => !v) }}
                  >
                    <span className={css.menuTriggerLabel}>
                      {unknownInject
                        ? injectProfile
                        : t(`team.channelLead.inject.${injectProfile}` as WorkspaceKey)}
                    </span>
                    <IconChevronDownOutlineRegular className={css.menuChevron} size={14} aria-hidden="true" />
                  </button>
                )}
              />
              <label className={css.label} htmlFor="team-channel-extra-roots">
                {t('team.channelLead.rootsLabel')}
              </label>
              <p className={css.fieldHint}>{t('team.channelLead.rootsHint')}</p>
              <ExtraWritableRootsInput
                value={extraRoots}
                disabled={busy || deployBusy}
                t={t}
                save={(next) => {
                  const prev = [...extraRoots]
                  setExtraRoots(next)
                  saveDeploy({ extraWritableRoots: next }, () => { setExtraRoots(prev) })
                }}
              />
              <label className={css.label} htmlFor="team-channel-tools-mode">
                {t('channel.panel.modes')}
              </label>
              <Menu
                open={toolsModeMenuOpen}
                portal
                items={(['allow', 'deny'] as const).map((id) => ({
                  id,
                  label: t(`team.tools.${id}` as WorkspaceKey),
                }))}
                selectedId={toolMode}
                onSelect={(id) => {
                  setToolsModeMenuOpen(false)
                  const next = id === 'deny' ? 'deny' : 'allow'
                  if (next === toolMode) return
                  const prev = toolMode
                  setToolMode(next)
                  if (toolNames.length > 0) {
                    saveDeploy({ tools: { mode: next, names: toolNames } }, () => { setToolMode(prev) })
                  }
                }}
                onClose={() => { setToolsModeMenuOpen(false) }}
                anchor={(
                  <button
                    type="button"
                    id="team-channel-tools-mode"
                    className={`${css.select} ${css.menuTrigger}`}
                    aria-haspopup="menu"
                    aria-expanded={toolsModeMenuOpen}
                    disabled={busy || deployBusy || toolNames.length === 0}
                    title={
                      toolNames.length === 0
                        ? t('team.channelLead.toolsModeEmpty')
                        : undefined
                    }
                    onClick={() => { setToolsModeMenuOpen((v) => !v) }}
                  >
                    <span className={css.menuTriggerLabel}>
                      {t(toolMode === 'deny' ? 'team.tools.deny' : 'team.tools.allow')}
                    </span>
                    <IconChevronDownOutlineRegular className={css.menuChevron} size={14} aria-hidden="true" />
                  </button>
                )}
              />
              <span className={css.label}>
                {toolMode === 'deny' ? t('team.tools.deny') : t('team.tools.allow')}
              </span>
              <AssignableToolsPicker
                locale="outsource"
                sessionId={sessionId}
                listSessionTools={listSessionTools}
                selectedNames={toolNames}
                disabled={busy || deployBusy}
                t={t}
                onChange={(names) => {
                  const prev = [...toolNames]
                  setToolNames(names)
                  if (names.length === 0) {
                    if (channel?.tools) {
                      saveDeploy({ tools: null }, () => { setToolNames(prev) })
                    }
                    return
                  }
                  saveDeploy({ tools: { mode: toolMode, names } }, () => { setToolNames(prev) })
                }}
              />
              <p className={css.fieldHint}>{t('team.channelLead.selfUpdate')}</p>
            </>
          ) : null}
          {deployError !== null ? (
            <div className={css.error} role="alert">{deployError}</div>
          ) : null}
        </div>
      ) : null}
      <div className={css.row}>
        <Button variant="primary" size="sm" disabled={busy} onClick={onOpen}>
          {t('team.channelOpen')}
        </Button>
      </div>
    </div>
  )
}

/**
 * Preset seed = thin Add (like 干员目录种 clone).
 * 「新建」= full right pane like 干员 new-global (title · nick · look · surface · inject),
 * then Add mints and stays on the new ball for further edit (tools / kit polish).
 */
function ChannelMintDraftEditor({
  busy,
  presenceOn,
  t,
  lockedTemplate,
  onCreate,
  sessionId,
  listSessionTools,
}: {
  busy: boolean
  presenceOn: boolean
  t: Translate
  /** When set, catalog-like preset seed — no full customizer. */
  lockedTemplate?: ChannelMintTemplate
  onCreate: (draft: ChannelCreateDraft) => void
  sessionId?: SessionId
  listSessionTools?: WorkspaceBrowserProps['listSessionTools']
}) {
  const seatTitles = useSeatTitles()
  const stickers = useDressingStickers()
  const outsource = { outsource: seatTitles.outsource }
  const isNew = lockedTemplate === undefined
  const template = lockedTemplate ?? channelPresetTemplate('custom')
  const templateId: ChannelMintTemplateId = template.id
  const label = t(template.labelKey as WorkspaceKey)
  const description = t(template.descriptionKey as WorkspaceKey)
  const untitled = t('team.channelUntitled', outsource)
  const [title, setTitle] = useState('')
  const [nickname, setNickname] = useState('')
  const [shape, setShape] = useState(template.look.shape)
  const [color, setColor] = useState(template.look.color)
  const [bodyColor, setBodyColor] = useState('')
  const [eyeColor, setEyeColor] = useState('')
  const [size, setSize] = useState(1)
  const [kitHat, setKitHat] = useState('none')
  const [kitGlasses, setKitGlasses] = useState('none')
  const [kitHeld, setKitHeld] = useState('none')
  const [toolSurface, setToolSurface] = useState<
    'opencode-compat' | 'custom'
  >(
    template.toolSurface === 'custom' ? 'custom' : 'opencode-compat',
  )
  const [injectProfile, setInjectProfile] = useState<
    'sandbox-thin' | 'sandbox-zero'
  >(
    template.injectProfile === 'sandbox-zero' ? 'sandbox-zero' : 'sandbox-thin',
  )
  const [toolsMode, setToolsMode] = useState<ToolMode>('inherit')
  const [toolNames, setToolNames] = useState<string[]>([])
  const [advancedOpen, setAdvancedOpen] = useState(false)

  useEffect(() => {
    setTitle('')
    setNickname('')
    setShape(template.look.shape)
    setColor(template.look.color)
    setBodyColor('')
    setEyeColor('')
    setSize(1)
    setKitHat('none')
    setKitGlasses('none')
    setKitHeld('none')
    setToolSurface(
      template.toolSurface === 'custom' ? 'custom' : 'opencode-compat',
    )
    setInjectProfile(
      template.injectProfile === 'sandbox-zero' ? 'sandbox-zero' : 'sandbox-thin',
    )
    setToolsMode('inherit')
    setToolNames([])
  }, [lockedTemplate?.id, template.look.shape, template.look.color, template.toolSurface, template.injectProfile])

  const canCreate = !busy
  const previewName = title.trim()
    || (isNew ? untitled : label)
  const submit = () => {
    // Never mint with empty / bare "sandbox" — 新建 uses untitled default;
    // presets keep the catalog label.
    const draftTitle = title.trim() || (isNew ? untitled : label)
    // Preset mint must stamp the template look into channelLeads — otherwise
    // the「已添加」ball falls back to a mismatched factory dressing.
    const look = isNew
      ? {
          shape,
          color,
          ...(bodyColor ? { bodyColor } : {}),
          ...(eyeColor ? { eyeColor } : {}),
          size,
          kitHat,
          kitGlasses,
          kitHeld,
        }
      : {
          shape: template.look.shape,
          color: template.look.color,
          kitHat: template.look.kitHat ?? 'none',
          kitGlasses: template.look.kitGlasses ?? 'none',
          kitHeld: template.look.kitHeld ?? 'none',
        }
    onCreate({
      templateId,
      title: draftTitle,
      look,
      ...(isNew
        ? {
            toolSurface,
            injectProfile,
            ...(nickname.trim() ? { nickname: nickname.trim() } : {}),
            ...(toolsMode === 'inherit' || toolNames.length === 0
              ? {}
              : { tools: { mode: toolsMode, names: toolNames } }),
          }
        : {}),
    })
  }

  return (
    <div className={css.editor}>
      <p className={css.fieldHint}>
        {isNew
          ? t('team.channelDraftHint', outsource)
          : t('team.channelPresetHint', outsource)}
      </p>
      {!isNew ? (
        <>
          <div className={css.field}>
            <span className={css.label}>{t('team.seed')}</span>
            <div className={css.mintGrid} role="group" aria-label={label}>
              <div className={css.mintTile} data-selected="">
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
                  <span className={css.mintInitial} aria-hidden>
                    {label.trim().slice(0, 1) || '?'}
                  </span>
                )}
                <span className={css.mintTileName}>{label}</span>
                <span className={css.mintTileDesc}>{description}</span>
              </div>
            </div>
          </div>
          <div className={css.field}>
            <label className={css.label} htmlFor="team-channel-mint-title">
              {t('channel.panel.title')}
            </label>
            <input
              id="team-channel-mint-title"
              className={css.input}
              value={title}
              placeholder={label}
              disabled={busy}
              onChange={(e) => { setTitle(e.target.value) }}
            />
          </div>
        </>
      ) : (
        <>
          <div className={css.field}>
            <label className={css.label} htmlFor="team-channel-mint-title">
              {t('team.channelLead.title')}
            </label>
            <input
              id="team-channel-mint-title"
              className={css.input}
              value={title}
              placeholder={untitled}
              disabled={busy}
              onChange={(e) => { setTitle(e.target.value) }}
            />
          </div>
          <div className={css.field}>
            <label className={css.label} htmlFor="team-channel-mint-nick">
              {t('team.bossNickname')}
            </label>
            <input
              id="team-channel-mint-nick"
              className={css.input}
              value={nickname}
              maxLength={BOSS_NICKNAME_MAX}
              placeholder={t('team.bossNicknamePlaceholder')}
              disabled={busy}
              onChange={(e) => { setNickname(e.target.value) }}
            />
          </div>
          {presenceOn ? (
          <fieldset className={css.editorLock} disabled={busy}>
          <div className={`${css.field} ${css.lookBlock}`}>
            <span className={css.label}>{t('team.channelLead.look', outsource)}</span>
            <div className={css.lookPreview} aria-label={t('team.lookPreview')}>
              {presenceOn ? (
                <CompanionBall
                  preview
                  shape={shape}
                  color={color}
                  bodyColor={bodyColor}
                  eyeColor={eyeColor}
                  size={size}
                  kitHat={resolveEnginePick(kitHat, HAT_BUILTINS)}
                  kitGlasses={resolveEnginePick(kitGlasses, GLASSES_BUILTINS)}
                  kitHeld={resolveEnginePick(kitHeld, HELD_BUILTINS)}
                  overlayHat={resolveStickerOverlay(kitHat, stickers)}
                  overlayGlasses={resolveStickerOverlay(kitGlasses, stickers)}
                  overlayHeld={resolveStickerOverlay(kitHeld, stickers)}
                />
              ) : (
                <span className={css.mintInitial} aria-hidden>
                  {previewName.slice(0, 1)}
                </span>
              )}
              <div className={css.lookPreviewMeta}>
                <p className={css.lookPreviewLabel}>{t('team.lookPreview')}</p>
                <p className={css.lookPreviewName}>
                  {nickname.trim()
                    ? `${previewName}（${nickname.trim()}）`
                    : previewName}
                </p>
              </div>
            </div>
            <div className={css.picks} role="group" aria-label={t('team.shape')}>
              {COMPANION_SHAPES.map((id) => (
                <button
                  key={id}
                  type="button"
                  className={shape === id ? css.pickOn : css.pick}
                  aria-label={t(`team.shape.${id}` as WorkspaceKey)}
                  aria-pressed={shape === id}
                  disabled={busy}
                  onClick={() => { setShape(id) }}
                >
                  <CompanionShapeGlyph shape={id} />
                </button>
              ))}
            </div>
            <div className={css.picks} role="group" aria-label={t('team.color')}>
              {COMPANION_COLORS.map((id) => (
                <button
                  key={id}
                  type="button"
                  className={color === id ? css.swatchOn : css.swatch}
                  style={{ background: companionPaint(id, false).body }}
                  aria-label={t(`team.color.${id}` as WorkspaceKey)}
                  aria-pressed={color === id}
                  disabled={busy}
                  onClick={() => { setColor(id) }}
                />
              ))}
            </div>
            <CustomColorRow
              bodyColor={bodyColor}
              eyeColor={eyeColor}
              fallbackBody={companionPaint(color, false).body}
              fallbackEyes={companionPaint(color, false).eyes}
              disabled={busy}
              bodyLabel={t('presenceCustom.body' as WorkspaceKey)}
              eyeLabel={t('presenceCustom.eyes' as WorkspaceKey)}
              resetLabel={t('presenceCustom.followPreset' as WorkspaceKey)}
              onBody={(hex) => { setBodyColor(hex) }}
              onEyes={(hex) => { setEyeColor(hex) }}
              size={size}
              sizeLabel={t('presenceCustom.size' as WorkspaceKey)}
              onSize={(next) => { setSize(next) }}
              onReset={() => {
                setBodyColor('')
                setEyeColor('')
              }}
            />
            <p className={css.faceHint}>{t('team.overlayHint')}</p>
            {([
              ['hat', kitHat, setKitHat, HAT_BUILTINS] as const,
              ['glasses', kitGlasses, setKitGlasses, GLASSES_BUILTINS] as const,
              ['held', kitHeld, setKitHeld, HELD_BUILTINS] as const,
            ]).map(([slot, pick, setPick, builtins]) => (
              <div
                key={slot}
                className={css.picks}
                role="group"
                aria-label={t(`team.overlay.${slot}` as WorkspaceKey)}
              >
                {builtins.map((id) => (
                  <button
                    key={id}
                    type="button"
                    className={pick === id ? css.pickOn : css.pick}
                    aria-label={t(`team.kit.${id}` as WorkspaceKey)}
                    aria-pressed={pick === id}
                    disabled={busy}
                    onClick={() => { setPick(id) }}
                  >
                    <CompanionKitMark
                      kit={id}
                      {...(css.kitGlyph ? { className: css.kitGlyph } : {})}
                    />
                  </button>
                ))}
                {stickersForSlot(stickers, slot).map((row) => {
                  const ref = stickerRef(row.id)
                  return (
                    <div
                      key={row.id}
                      className={pick === ref ? css.overlayCubeOn : css.overlayCube}
                    >
                      <button
                        type="button"
                        className={css.pick}
                        disabled={busy}
                        aria-pressed={pick === ref}
                        onClick={() => { setPick(ref) }}
                      >
                        <span
                          className={css.overlayThumb}
                          style={{ backgroundImage: `url(${row.image})` }}
                        />
                      </button>
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
          </fieldset>
          ) : null}
          <DisclosureSection
            title={t('team.advancedSection')}
            description={t('team.advancedSectionDesc')}
            icon={<IconSlidersTwoOutlineRegular />}
            open={advancedOpen}
            onToggle={() => { setAdvancedOpen((v) => !v) }}
            bodyId="team-channel-mint-advanced"
            className={css.advancedBlock}
          >
          <fieldset className={css.editorLock} disabled={busy}>
          <div className={css.pair}>
            <div className={css.field}>
              <span className={css.label} id="team-channel-mint-surface-label">
                {t('team.channelLead.surfaceLabel')}
              </span>
              <p className={css.fieldHint}>{t('team.channelLead.surfaceHint')}</p>
              <div className={css.seg} role="group" aria-labelledby="team-channel-mint-surface-label">
                {CHANNEL_SURFACES.map((id) => (
                  <button
                    key={id}
                    type="button"
                    className={toolSurface === id ? css.segOn : css.segOff}
                    aria-pressed={toolSurface === id}
                    disabled={busy}
                    onClick={() => { setToolSurface(id) }}
                  >
                    {t(`team.channelLead.surface.${id}` as WorkspaceKey)}
                  </button>
                ))}
              </div>
            </div>
            <div className={css.field}>
              <span className={css.label} id="team-channel-mint-inject-label">
                {t('team.channelLead.inject')}
              </span>
              <p className={css.fieldHint}>{t('team.channelLead.injectHint')}</p>
              <div className={css.seg} role="group" aria-labelledby="team-channel-mint-inject-label">
                {CHANNEL_INJECTS.map((id) => (
                  <button
                    key={id}
                    type="button"
                    className={injectProfile === id ? css.segOn : css.segOff}
                    aria-pressed={injectProfile === id}
                    disabled={busy}
                    onClick={() => { setInjectProfile(id) }}
                  >
                    {t(`team.channelLead.inject.${id}` as WorkspaceKey)}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className={css.field}>
            <span className={css.label} id="team-channel-mint-tools-label">
              {t('team.tools')}
            </span>
            <p className={css.fieldHint}>{t('team.toolsHint')}</p>
            <div className={css.seg} role="group" aria-labelledby="team-channel-mint-tools-label">
              {(['inherit', 'allow', 'deny'] as const).map((id) => (
                <button
                  key={id}
                  type="button"
                  className={toolsMode === id ? css.segOn : css.segOff}
                  aria-pressed={toolsMode === id}
                  disabled={busy}
                  onClick={() => { setToolsMode(id) }}
                >
                  {t(`team.tools.${id}` as WorkspaceKey)}
                </button>
              ))}
            </div>
            {toolsMode !== 'inherit' ? (
              <>
                <AssignableToolsPicker
                  locale="outsource"
                  sessionId={sessionId}
                  listSessionTools={listSessionTools}
                  selectedNames={toolNames}
                  disabled={busy}
                  t={t}
                  onChange={(names) => { setToolNames(names) }}
                />
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setToolsMode('allow')
                    setToolNames([...FILE_TOOLS])
                  }}
                >
                  {t('team.toolsFileSet')}
                </Button>
              </>
            ) : null}
          </div>
          </fieldset>
          </DisclosureSection>
        </>
      )}
      <div className={css.row}>
        <Button variant="primary" disabled={!canCreate} onClick={submit}>
          {t('team.channelCreate', outsource)}
        </Button>
      </div>
    </div>
  )
}

export function TeamRoster({
  open,
  onClose,
  sessionId,
  lane = 'agents',
  t,
  useWorkspaces,
  createWorkspace: _createWorkspace,
  useDirectoryFlow: _useDirectoryFlow,
  renderDirectoryFlow: _renderDirectoryFlow,
  startSession,
  listTeam,
  upsertTeamMember,
  removeTeamMember,
  exportTeamMember,
  importTeamPack,
  patchChannel,
  listSessionTools,
  createChannel,
}: {
  open: boolean
  onClose: () => void
  sessionId: SessionId | undefined
  /** Which sidebar section opened this sheet. */
  lane?: TeamRosterLane
  t: Translate
  useWorkspaces: WorkspaceBrowserProps['useWorkspaces']
  createWorkspace: WorkspaceBrowserProps['createWorkspace']
  useDirectoryFlow: WorkspaceBrowserProps['useDirectoryFlow']
  renderDirectoryFlow: (owner: DirectoryFlowOwnerProps) => ReactNode
  startSession: (workspaceId?: WorkspaceId) => void
  listTeam: NonNullable<WorkspaceBrowserProps['listTeam']>
  upsertTeamMember: NonNullable<WorkspaceBrowserProps['upsertTeamMember']>
  removeTeamMember?: WorkspaceBrowserProps['removeTeamMember']
  exportTeamMember?: WorkspaceBrowserProps['exportTeamMember']
  importTeamPack?: WorkspaceBrowserProps['importTeamPack']
  patchChannel?: WorkspaceBrowserProps['patchChannel']
  listSessionTools?: WorkspaceBrowserProps['listSessionTools']
  /**
   * In-sheet「新建」→ createChannel (default desk path) → stay open on the new ball.
   * Same progressive shape as 干员 persistMember.
   */
  createChannel?: WorkspaceBrowserProps['createChannel']
}) {
  const stickers = useDressingStickers()
  const presenceOn = usePresenceModuleEnabled()
  const seatTitles = useSeatTitles()
  const bossLook = useBossLook()
  const bossNickname = useBossNickname()
  const [bossNickDraft, setBossNickDraft] = useState(bossNickname)
  const workspaces = useWorkspaces(state => state.items)
  const [members, setMembers] = useState<readonly AgentTeamMemberRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [selectedId, setSelectedId] = useState<
    string | 'boss' | 'new-global' | 'new-workspace' | 'new-channel' | null
  >(null)
  const channelLeadWorkspaceId = parseChannelLeadId(selectedId)
  const channelPresetTemplateId = parseChannelPresetId(selectedId)
  const [name, setName] = useState('')
  const [nickname, setNickname] = useState('')
  const [playbook, setPlaybook] = useState('')
  const [role, setRole] = useState<SpawnRole>('worker')
  const [shape, setShape] = useState<string>('blob')
  const [color, setColor] = useState<string>('cream')
  const [bodyColor, setBodyColor] = useState('')
  const [eyeColor, setEyeColor] = useState('')
  const [size, setSize] = useState(1)
  const [kitHat, setKitHat] = useState('none')
  const [kitGlasses, setKitGlasses] = useState('none')
  const [kitHeld, setKitHeld] = useState('none')
  const [scope, setScope] = useState<'global' | 'workspace'>('workspace')
  const [inject, setInject] = useState<'minimal' | 'subagent'>('minimal')
  const [brief, setBrief] = useState('')
  const [basePreset, setBasePreset] = useState('harness')
  const [roleMenuOpen, setRoleMenuOpen] = useState(false)
  const [basePresetMenuOpen, setBasePresetMenuOpen] = useState(false)
  const [toolsMode, setToolsMode] = useState<ToolMode>('inherit')
  const [toolsNames, setToolsNames] = useState<string[]>([])
  const [memberAdvancedOpen, setMemberAdvancedOpen] = useState(false)
  const [exportHint, setExportHint] = useState<string | null>(null)
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null)
  const importRef = useRef<HTMLInputElement>(null)

  const bossSelected = isBossSeatId(selectedId)
  const selected = selectedId
    && !isDraftMemberId(selectedId)
    && !isNewChannelDraft(selectedId)
    && !isChannelPresetDraft(selectedId)
    && !bossSelected
    ? members.find(row => row.id === selectedId)
    : undefined
  const managerMember = members.find(row => row.id === 'mem_seed_manager')
  /**
   * Manager-lane seats: 老板 + 经理 only (向日葵 stays on 向阳, not this sheet).
   * Agents / channel lanes never show office seats.
   */
  const seatMembers = lane === 'manager'
    ? [managerMember].filter((row): row is AgentTeamMemberRow => row != null)
    : []
  /**
   * User-minted / live IM desks only — protocol anchors (ws_a2a / ws_acp /
   * ws_opencode_compat) are Host seeds, not「已添加」balls.
   */
  const channelDesks = useMemo(
    () => workspaces.filter((row) => {
      if (row.kind !== 'channel') return false
      const id = String(row.workspaceId)
      if (
        id === 'ws_a2a'
        || id === 'ws_acp'
        || id === 'ws_opencode_compat'
      ) {
        return false
      }
      return true
    }),
    [workspaces],
  )
  /** Hide preset balls whose template already has a minted desk. */
  const channelPresetRail = useMemo(() => {
    const occupied = new Set<string>()
    for (const desk of channelDesks) {
      const byId = PRODUCT_OUTSOURCE_TEMPLATE[String(desk.workspaceId)]
      if (byId) occupied.add(byId)
      // Wire list may omit `template`; product seeds + hintKey still hide 预置.
      const hint = desk.channel?.hintKey
      if (hint === 'lightTools') occupied.add('lightTools')
      const meta = desk.channel as { template?: string } | undefined
      const tpl = meta?.template
      if (tpl === 'chat' || tpl === 'research' || tpl === 'lightTools') {
        occupied.add(tpl)
      }
    }
    return CHANNEL_PRESET_RAIL.filter((row) => !occupied.has(row.id))
  }, [channelDesks])
  const selectedChannelDesk = channelLeadWorkspaceId === undefined
    ? undefined
    : channelDesks.find(row => row.workspaceId === channelLeadWorkspaceId)

  /** Agent homes in the 干员 pane — parallel to channel「已添加」desks. */
  const agentHomes = useMemo(
    () => workspaces.filter(
      (row) => row.kind === 'agent-home' && Boolean(row.boundMemberId),
    ),
    [workspaces],
  )
  const boundHomeMemberIds = useMemo(() => {
    const ids = new Set<string>()
    for (const row of agentHomes) {
      if (row.boundMemberId) ids.add(row.boundMemberId)
    }
    return ids
  }, [agentHomes])
  /**
   * 预置 = roster people who can still mint a home (catalog + custom).
   * Office seats never get 干员 homes. Already-homed rows live under 已添加.
   */
  const agentPresetMembers = useMemo(
    () => members.filter(
      (row) => !isOfficeSeatMemberId(row.id)
        && !boundHomeMemberIds.has(row.id),
    ),
    [members, boundHomeMemberIds],
  )
  /** 已添加 = agent-home rows joined to roster look (fallback title-only). */
  const agentAddedRows = useMemo(() => {
    return agentHomes.map((home) => {
      const member = members.find((row) => row.id === home.boundMemberId)
      return { home, member }
    })
  }, [agentHomes, members])
  const selectedAgentHome = useMemo(() => {
    if (!selected) return undefined
    return agentHomes.find((row) => row.boundMemberId === selected.id)
  }, [selected, agentHomes])
  const selectedHasAgentHome = selectedAgentHome !== undefined

  useEffect(() => {
    if (!bossSelected) return
    setBossNickDraft((prev) => (prev === bossNickname ? prev : bossNickname))
  }, [bossSelected, bossNickname])
  const bossRailLook = useMemo(() => {
    const look = memberAppearanceLook({
      shape: bossLook.shape,
      color: bossLook.color,
      bodyColor: bossLook.bodyColor,
      eyeColor: bossLook.eyeColor,
      size: bossLook.size,
      kitHat: bossLook.kitHat,
      kitGlasses: bossLook.kitGlasses,
      kitHeld: bossLook.kitHeld,
    }, stickers)
    return {
      shape: look.shape,
      color: look.color,
      size: look.size,
      bodyColor: look.bodyColor,
      eyeColor: look.eyeColor,
      engineHat: look.engineHat,
      engineGlasses: look.engineGlasses,
      engineHeld: look.engineHeld,
      ...(look.overlayHat ? { overlayHat: look.overlayHat } : {}),
      ...(look.overlayGlasses ? { overlayGlasses: look.overlayGlasses } : {}),
      ...(look.overlayHeld ? { overlayHeld: look.overlayHeld } : {}),
    }
  }, [bossLook, stickers])
  const catalogSeed = selected?.catalog === true
    && selected.scope === 'global'
  const managerSelected = selected?.id === 'mem_seed_manager'
  const sunflowerSelected = selected?.id === 'mem_seed_xrkseek'
  /**
   * Catalog playbook / name locked. Look stays editable (same as 外包已添加桌) —
   * only office 向日葵 nick stays locked.
   */
  const fieldsLocked = Boolean(catalogSeed)
  const appearanceLocked = false
  const nicknameLocked = sunflowerSelected
  const canDelete = selected !== undefined
    && removeTeamMember !== undefined
    && !catalogSeed
  const canExport = selected !== undefined
    && !isDraftMemberId(selectedId)
    && !catalogSeed
  const reload = async () => {
    if (sessionId === undefined) return
    setMembers(await listTeam(sessionId))
  }

  const loadMember = (member: AgentTeamMemberRow | undefined) => {
    const look = member
      ? appearanceOf(member, stickers)
      : {
          shape: 'blob',
          color: 'cream',
          bodyColor: '',
          eyeColor: '',
          kitHat: 'none',
          kitGlasses: 'none',
          kitHeld: 'none',
        }
    // Catalog seeds keep Chinese Host names; the editor shows locale labels.
    setName(member ? catalogMemberName(member.id, member.name, t, seatTitles) : '')
    setNickname(member?.nickname ?? '')
    setPlaybook(member?.playbook ?? '')
    setRole((ROLES.includes(member?.role as SpawnRole) ? member?.role : 'worker') as SpawnRole)
    setShape(look.shape)
    setColor(look.color)
    setBodyColor(look.bodyColor)
    setEyeColor(look.eyeColor)
    setSize(look.size)
    setKitHat(look.kitHat)
    setKitGlasses(look.kitGlasses)
    setKitHeld(look.kitHeld)
    setScope(member?.scope === 'global' ? 'global' : 'workspace')
    setInject(member?.inject === 'subagent' ? 'subagent' : 'minimal')
    setBasePreset(
      member?.basePreset?.trim()
      || 'harness',
    )
    setBrief(member
      ? (catalogMemberBrief(member.id, member.brief, t, seatTitles) ?? '')
      : '')
    if (member?.tools?.names?.length) {
      setToolsMode(member.tools.mode === 'deny' ? 'deny' : 'allow')
      setToolsNames(normalizeToolNames(member.tools.names))
    } else {
      setToolsMode('inherit')
      setToolsNames([])
    }
  }

  useEffect(() => {
    if (!open) return
    setError(null)
    if (lane === 'channel') {
      setMembers([])
      // Prefer a minted desk; else first preset seed (no workspace yet);
      // else「新建」— same progressive shape as 干员 catalog + new-global.
      const firstDesk = workspaces.find(row => row.kind === 'channel')
      const firstPreset = CHANNEL_PRESET_RAIL[0]
      setSelectedId(
        firstDesk
          ? channelLeadId(firstDesk.workspaceId)
          : firstPreset
            ? channelPresetId(firstPreset.id)
            : (createChannel ? 'new-channel' : null),
      )
      return
    }
    setSelectedId(null)
    if (sessionId === undefined) {
      setMembers([])
      return
    }
    void reload().catch((err: unknown) => {
      setError(err instanceof Error ? err.message : String(err))
    })
    // Snapshot desks on open/lane change only — don't re-pick when workspaces churn.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional open-time snapshot
  }, [open, sessionId, lane])

  /**
   * Agents lane: after roster loads, prefer an已添加 home; else first 预置 ball;
   * else「新建」— mirrors channel open pick.
   */
  useEffect(() => {
    if (!open || lane !== 'agents' || selectedId !== null) return
    // Wait for listTeam — homes alone must not jump to「新建」before roster arrives.
    if (members.length === 0) return
    const firstHome = agentHomes[0]
    if (firstHome?.boundMemberId) {
      const bound = members.find((row) => row.id === firstHome.boundMemberId)
      if (bound) {
        setSelectedId(bound.id)
        loadMember(bound)
        return
      }
    }
    const firstPreset = agentPresetMembers[0]
    if (firstPreset) {
      setSelectedId(firstPreset.id)
      loadMember(firstPreset)
      return
    }
    setSelectedId('new-global')
    loadMember(undefined)
    setScope('global')
    // eslint-disable-next-line react-hooks/exhaustive-deps -- open-time pick only
  }, [open, lane, members, agentHomes, agentPresetMembers, selectedId])

  // Soft-poll while open: AGENTS.md / pack playbook writes hot-sync on Face,
  // but the panel only reloaded on open / local save — keep the playbook field
  // live unless the operator has an unsaved draft in the textarea.
  const membersRef = useRef(members)
  membersRef.current = members
  const selectedIdRef = useRef(selectedId)
  selectedIdRef.current = selectedId
  const softPollFpRef = useRef('')
  useEffect(() => {
    if (!open || sessionId === undefined || lane === 'channel') return
    let cancelled = false
    let inFlight = false
    softPollFpRef.current = ''
    const tick = async () => {
      if (inFlight) return
      inFlight = true
      try {
        const next = await listTeam(sessionId)
        if (cancelled) return
        // Include brief / tools / scope / ready — Host hot-sync can change
        // those without bumping a field the old fingerprint watched.
        const fp = next.map((row) => [
          row.id,
          row.updatedAt,
          row.name,
          row.nickname ?? '',
          row.playbook ?? '',
          row.role,
          row.scope ?? '',
          row.workspaceId ?? '',
          row.brief ?? '',
          row.inject ?? '',
          row.basePreset ?? '',
          row.kind ?? '',
          row.ready === false ? '0' : '1',
          row.envPrep ?? '',
          JSON.stringify(row.tools ?? null),
          JSON.stringify(row.appearance ?? null),
        ].join('\x1f')).join('\n')
        const prev = membersRef.current
        const selected = selectedIdRef.current
        const selectedPrev = selected
          ? prev.find((row) => row.id === selected)
          : undefined
        const selectedNext = selected
          ? next.find((row) => row.id === selected)
          : undefined
        if (fp !== softPollFpRef.current) {
          softPollFpRef.current = fp
          setMembers(next)
        }
        if (
          selectedPrev
          && selectedNext
          && selectedPrev.playbook !== selectedNext.playbook
        ) {
          const prevBook = selectedPrev.playbook ?? ''
          const nextBook = selectedNext.playbook ?? ''
          setPlaybook((draft) => (draft === prevBook ? nextBook : draft))
        }
      } catch {
        // Quiet: the next tick or a local save will retry.
      } finally {
        inFlight = false
      }
    }
    const timer = window.setInterval(() => { void tick() }, 2500)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [open, sessionId, listTeam, lane])

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      await reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  // Mobile shell: oversized zip/json picks are staged into guest inbox and
  // announced here — same Face `team.importPack` as the file-picker path.
  useEffect(() => {
    if (!open || sessionId === undefined || importTeamPack === undefined) return
    const onStaged = (ev: Event): void => {
      const detail = (ev as CustomEvent<{
        packs?: ReadonlyArray<{ zipPath?: string }>
      }>).detail
      const packs = detail?.packs ?? []
      const paths = packs
        .map(p => (typeof p.zipPath === 'string' ? p.zipPath.trim() : ''))
        .filter(Boolean)
      if (paths.length === 0) return
      const packScope = scope
      void run(async () => {
        let lastId = ''
        for (const zipPath of paths) {
          const saved = await importTeamPack(sessionId, { scope: packScope, zipPath })
          lastId = saved.id
        }
        if (lastId) setSelectedId(lastId)
        setExportHint(t('team.importPackOk'))
      })
    }
    window.addEventListener('xrk-staged-pack', onStaged)
    return () => window.removeEventListener('xrk-staged-pack', onStaged)
  }, [open, sessionId, importTeamPack, scope, t])

  const importMemberFromFile = (file: File) => {
    if (sessionId === undefined) return
    void file.arrayBuffer().then((buf) => {
      const bytes = new Uint8Array(buf)
      const lower = file.name.toLowerCase()
      const looksZip =
        lower.endsWith('.zip')
        || (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b)
      const parsed = parseMemberImportBytes(bytes, file.name)
      if (!parsed.ok) {
        // Browser store-only unzip rejects deflated product/export zips
        // (WeChat re-saves, Explorer, etc.). Host reads store + deflate —
        // fall through instead of the misleading「非产品 zip」dead end.
        if (
          looksZip
          && (parsed.reason === 'deflate' || parsed.reason === 'bad')
          && importTeamPack !== undefined
        ) {
          const packScope = scope
          void run(async () => {
            const saved = await importTeamPack(sessionId, {
              scope: packScope,
              zipBase64: bytesToBase64(bytes),
            })
            setSelectedId(saved.id)
            setExportHint(t('team.importPackOk'))
          })
          return
        }
        setError(
          parsed.reason === 'deflate'
            ? t('team.importDeflate')
            : parsed.reason === 'kind'
              ? t('team.importKind')
              : t('team.importBad'),
        )
        return
      }
      const card = parsed.card
      if (parsed.source === 'pack') {
        const importPack = importTeamPack
        if (importPack === undefined) {
          setError(t('team.importPackNeedHost'))
          return
        }
        // Destination = left-rail New (global/workspace) or editor Where control.
        const packScope = scope
        void run(async () => {
          const saved = await importPack(sessionId, {
            scope: packScope,
            zipBase64: bytesToBase64(bytes),
          })
          setSelectedId(saved.id)
          setExportHint(t('team.importPackOk'))
        })
        return
      }
      void run(async () => {
        const saved = await upsertTeamMember(sessionId, {
          name: card.name,
          playbook: card.playbook,
          role: card.role,
          scope,
          kind: 'thin',
          ready: true,
          ...(card.brief ? { brief: card.brief } : {}),
          ...(card.inject ? { inject: card.inject } : {}),
          ...(card.tools ? { tools: card.tools } : {}),
        })
        setSelectedId(saved.id)
        setExportHint(t('team.importOk'))
      })
    })
  }

  const liveTimer = useRef<number | undefined>(undefined)
  const clearLiveTimer = () => {
    if (liveTimer.current === undefined) return
    window.clearTimeout(liveTimer.current)
    liveTimer.current = undefined
  }
  useEffect(() => () => { clearLiveTimer() }, [])
  // Switching session/canvas must not flush a pending look write into the
  // newly bound workspace (that painted a duplicate 干员 under 工作区).
  useEffect(() => {
    clearLiveTimer()
  }, [sessionId])

  type LiveLookPatch = {
    readonly shape?: string
    readonly color?: string
    readonly bodyColor?: string
    readonly eyeColor?: string
    readonly size?: number
    readonly kitHat?: string
    readonly kitGlasses?: string
    readonly kitHeld?: string
    readonly nickname?: string
    /** Field overrides so seg clicks persist the new value (not stale state). */
    readonly scope?: 'global' | 'workspace'
    readonly inject?: 'minimal' | 'subagent'
    readonly toolsMode?: ToolMode
    readonly toolsNames?: readonly string[]
    readonly basePreset?: string
  }

  /**
   * One place that turns picker state + a pending patch into the wire
   * appearance. The resolved sticker overlays must travel **with** the pick:
   * the Host only keeps the previous image when a key is absent, so dropping
   * them here made a builtin hat wear the sticker picked before it again after
   * the next refresh (the optimistic paint looked right, the save did not).
   */
  const buildAppearance = (patch: LiveLookPatch) => {
    const nextHat = patch.kitHat ?? kitHat
    const nextGlasses = patch.kitGlasses ?? kitGlasses
    const nextHeld = patch.kitHeld ?? kitHeld
    const hatOverlay = resolveStickerOverlay(nextHat, stickers) ?? ''
    const glassesOverlay = resolveStickerOverlay(nextGlasses, stickers) ?? ''
    const heldOverlay = resolveStickerOverlay(nextHeld, stickers) ?? ''
    const engineHat = resolveEnginePick(nextHat, HAT_BUILTINS)
    const engineGlasses = resolveEnginePick(nextGlasses, GLASSES_BUILTINS)
    return {
      shape: patch.shape ?? shape,
      color: patch.color ?? color,
      bodyColor: patch.bodyColor ?? bodyColor,
      eyeColor: patch.eyeColor ?? eyeColor,
      size: patch.size ?? size,
      kit: engineHat !== 'none' ? engineHat : engineGlasses,
      kitHat: nextHat,
      kitGlasses: nextGlasses,
      kitHeld: nextHeld,
      // '' clears prior stickers on Host; face mirrors hat (legacy alias).
      overlayHat: hatOverlay,
      overlayGlasses: glassesOverlay,
      overlayHeld: heldOverlay,
      face: hatOverlay,
    }
  }

  /** Quiet upsert — no busy spinner / full reload (matches 老板席 hot path). */
  const flushLivePersist = async (patch: LiveLookPatch = {}) => {
    if (sessionId === undefined || selectedId === null || bossSelected) return
    if (isDraftMemberId(selectedId)) return
    if (catalogSeed && !managerSelected && !selected) return
    const nextNick = patch.nickname ?? nickname
    const nextScope = patch.scope ?? scope
    const nextInject = patch.inject ?? inject
    const nextToolsMode = patch.toolsMode ?? toolsMode
    const nextBasePreset = (patch.basePreset ?? basePreset).trim() || 'harness'
    const names = normalizeToolNames(patch.toolsNames ?? toolsNames)
    const tools =
      nextToolsMode === 'inherit'
        ? (selected?.tools ? null : undefined)
        : names.length > 0
          ? { mode: nextToolsMode, names }
          : null
    const appearance = buildAppearance(patch)
    try {
      setError(null)
      let saved: AgentTeamMemberRow
      if (catalogSeed && selected) {
        saved = await upsertTeamMember(sessionId, {
          id: selected.id,
          name: selected.name,
          playbook: selected.playbook,
          role: selected.role,
          scope: 'global',
          appearance,
          ...(!sunflowerSelected
            ? { nickname: nextNick.trim() || null }
            : {}),
        })
      } else {
        if (name.trim() === '' || playbook.trim() === '') return
        const priorScope = selected?.scope === 'global' ? 'global' : 'workspace'
        saved = await upsertTeamMember(sessionId, {
          name: name.trim(),
          playbook: playbook.trim(),
          role,
          scope: nextScope,
          inject: nextInject,
          brief: brief.trim(),
          nickname: nextNick.trim() || null,
          basePreset: nextBasePreset,
          ...(tools !== undefined ? { tools } : {}),
          ...(selected ? { id: selected.id } : {}),
          appearance,
        })
        // Scope promote/demote moves the rail row — refresh both lists.
        if (priorScope !== nextScope) {
          await reload()
          setSelectedId(saved.id)
          return
        }
      }
      setMembers((prev) => {
        const index = prev.findIndex((row) => row.id === saved.id)
        const prior = index < 0 ? undefined : prev[index]
        // Merge: wire must keep appearance; never replace a full seat with a
        // stub `{ id }` (that painted the cream white ball after a live save).
        const merged: AgentTeamMemberRow = {
          ...(prior ?? {
            id: saved.id,
            name: '',
            playbook: '',
            role: 'default',
            updatedAt: Date.now(),
          }),
          ...saved,
          appearance: saved.appearance ?? prior?.appearance,
          nickname: saved.nickname !== undefined ? saved.nickname : prior?.nickname,
        }
        if (index < 0) return [...prev, merged]
        const next = prev.slice()
        next[index] = merged
        return next
      })
      if (selectedId !== saved.id) setSelectedId(saved.id)
      // Re-stamp the optimistic paint under the id the Host actually returned.
      // The click-time patch uses `selectedId`; when a save mints or normalises
      // an id, the Overview keeps reading the old key and falls back to the next
      // 5 s Status poll — which is exactly 「经理的手持等了一会才变」 while the
      // Boss seat (client settings, same memory) updates instantly.
      patchTeamRosterLive(saved.id, {
        name: saved.name ?? null,
        ...(saved.nickname !== undefined ? { nickname: saved.nickname } : {}),
        ...(saved.appearance !== undefined
          ? { appearance: normalizeTeamRosterLiveLook(saved.appearance) }
          : {}),
      })
      if (selectedId !== saved.id) clearTeamRosterLive(selectedId)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const scheduleLivePersist = (patch: LiveLookPatch = {}) => {
    if (selectedId === null || bossSelected || isDraftMemberId(selectedId)) return
    const id = selectedId
    const lookTouched = patch.shape !== undefined
      || patch.color !== undefined
      || patch.bodyColor !== undefined
      || patch.eyeColor !== undefined
      || patch.size !== undefined
      || patch.kitHat !== undefined
      || patch.kitGlasses !== undefined
      || patch.kitHeld !== undefined
    const nextAppearance = buildAppearance(patch)
    const nextNick = patch.nickname !== undefined ? patch.nickname : nickname
    // Optimistic seat paint before the upsert round-trip returns.
    // Do not keep prior kit/face — that locked the left rail on the old
    // custom sticker while the right preview (local kit state) moved on.
    if (lookTouched || patch.nickname !== undefined) {
      setMembers((prev) => prev.map((row) => {
        if (row.id !== id) return row
        return {
          ...row,
          appearance: nextAppearance,
          ...(patch.nickname !== undefined
            ? { nickname: patch.nickname.trim() || undefined }
            : {}),
        }
      }))
    }
    // Nick only when this persist touched it — look-only must not push
    // nickname:null (that cleared Face formal（nick） on Overview).
    patchTeamRosterLive(id, {
      name: name.trim() || null,
      ...(patch.nickname !== undefined
        ? { nickname: nextNick.trim() || null }
        : {}),
      ...(lookTouched ? { appearance: nextAppearance } : {}),
    })
    clearLiveTimer()
    liveTimer.current = window.setTimeout(() => {
      liveTimer.current = undefined
      void flushLivePersist(patch)
    }, 280)
  }

  /** Draft create / Ctrl+Enter — still explicit. */
  const persistMember = () => {
    if (sessionId === undefined || busy || selectedId === null) return
    if (isDraftMemberId(selectedId) && (name.trim() === '' || playbook.trim() === '')) return
    if (catalogSeed && !managerSelected && !selected) return
    if (!isDraftMemberId(selectedId)) {
      void flushLivePersist()
      return
    }
    void run(async () => {
      const names = normalizeToolNames(toolsNames)
      const tools =
        toolsMode === 'inherit'
          ? undefined
          : names.length > 0
            ? { mode: toolsMode, names }
            : null
      const appearance = buildAppearance({})
      if (name.trim() === '' || playbook.trim() === '') return
      // Agents lane「新建」mints a home like channel「新建」opens a desk.
      const saved = await upsertTeamMember(sessionId, {
        name: name.trim(),
        playbook: playbook.trim(),
        role,
        scope: lane === 'agents' ? 'global' : scope,
        inject,
        brief: brief.trim(),
        nickname: nickname.trim() || null,
        basePreset: basePreset.trim() || 'harness',
        ...(tools !== undefined ? { tools } : {}),
        appearance,
        ...(lane === 'agents' ? { mintHome: true } : {}),
      })
      setSelectedId(saved.id)
    })
  }

  /** 预置 ball → mint agent-home (parallel to channel preset「添加」). */
  const mintSelectedHome = () => {
    if (sessionId === undefined || !selected || selectedHasAgentHome || busy) return
    if (selected.ready === false) {
      setError(t('agent.notReadyHint', { agent: seatTitles.agent }))
      return
    }
    void run(async () => {
      // Stamp editor look / nick into the mint — not the stale roster row.
      const appearance = buildAppearance({})
      const saved = await upsertTeamMember(sessionId, {
        id: selected.id,
        name: selected.name,
        playbook: selected.playbook,
        role: selected.role,
        scope: selected.scope === 'global' ? 'global' : 'workspace',
        mintHome: true,
        appearance,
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
        ...(selected.kind === 'advanced' || selected.kind === 'thin'
          ? { kind: selected.kind }
          : {}),
        ...(typeof selected.ready === 'boolean' ? { ready: selected.ready } : {}),
        ...(!sunflowerSelected
          ? { nickname: nickname.trim() || null }
          : {}),
      })
      setSelectedId(saved.id)
      setExportHint(t('team.agentMintOk', { agent: seatTitles.agent }))
    })
  }

  const draftCreateLabel = selected?.scope === 'global' && scope === 'workspace'
    ? t('team.saveOverride')
    : selected?.scope === 'workspace' && scope === 'global'
      ? t('team.savePromote')
      : t('team.memberCreate', { agent: seatTitles.agent })
  const canCreateDraft = !busy && isDraftMemberId(selectedId)
    && name.trim() !== '' && playbook.trim() !== ''
  const modalTitle = lane === 'manager'
    ? t('team.title.manager', { boss: seatTitles.boss, manager: seatTitles.manager })
    : lane === 'channel'
      ? t('team.title.channel', { outsource: seatTitles.outsource })
      : t('team.title', { agent: seatTitles.agent })
  const needsSession = lane !== 'channel' && sessionId === undefined

  return (
    <Modal
      open={open}
      onClose={onClose}
      closeLabel={t('close')}
      title={modalTitle}
      className={css.dialogWide}
      contentClassName={css.sheet}
    >
      {needsSession ? (
        <p className={css.hint}>{t('team.needSession')}</p>
      ) : (
        <div
          className={css.body}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault()
              persistMember()
            }
          }}
        >
          <div className={css.layout}>
            <aside className={css.rail}>
              {!presenceOn && lane !== 'channel'
                ? (
                  <p className={css.presenceOffBanner} role="status">
                    {t('team.presenceOff')}
                  </p>
                )
                : null}
              {lane === 'manager' ? (
                <section className={css.section}>
                  <h3 className={css.heading}>{t('team.members')}</h3>
                  <p className={css.subhead}>{t('team.seats')}</p>
                  <div className={presenceOn ? css.ballFieldSeats : css.ballFieldList}>
                    <BossSeatBall
                      selected={bossSelected}
                      disabled={busy}
                      displayName={
                        bossNickname.trim()
                          || t('team.boss', { boss: seatTitles.boss })
                      }
                      look={bossRailLook}
                      presenceOn={presenceOn}
                      seedLabel={t('team.seed')}
                      onSelect={() => {
                        setSelectedId('boss')
                        setError(null)
                        setExportHint(null)
                      }}
                    />
                    {seatMembers.map((member) => (
                      <MemberBall
                        key={member.id}
                        member={member}
                        displayName={catalogMemberName(
                          member.id, member.name, t, seatTitles,
                        )}
                        displayBrief={catalogMemberBrief(
                          member.id, member.brief, t, seatTitles,
                        )}
                        stickers={stickers}
                        selected={selectedId === member.id}
                        disabled={busy}
                        seedLabel={t('team.seed')}
                        advancedLabel={t('team.advanced')}
                        notReadyLabel={t('team.notReady')}
                        roleLabel={t(`team.role.${member.role ?? 'default'}` as WorkspaceKey)}
                        presenceOn={presenceOn}
                        onSelect={() => {
                          setSelectedId(member.id)
                          loadMember(member)
                        }}
                      />
                    ))}
                  </div>
                </section>
              ) : null}
              {lane === 'agents' ? (
                <section className={css.section}>
                  <h3 className={css.heading}>
                    {t('team.title', { agent: seatTitles.agent })}
                  </h3>
                  {agentPresetMembers.length > 0 ? (
                    <>
                      <p className={css.subhead}>{t('team.channelPresets')}</p>
                      <div className={presenceOn ? css.ballField : css.ballFieldList}>
                        {agentPresetMembers.map((member) => (
                          <MemberBall
                            key={member.id}
                            member={member}
                            displayName={catalogMemberName(
                              member.id, member.name, t, seatTitles,
                            )}
                            displayBrief={catalogMemberBrief(
                              member.id, member.brief, t, seatTitles,
                            )}
                            stickers={stickers}
                            selected={selectedId === member.id}
                            disabled={busy}
                            seedLabel={t('team.seed')}
                            advancedLabel={t('team.advanced')}
                            notReadyLabel={t('team.notReady')}
                            roleLabel={t(
                              `team.role.${member.role ?? 'default'}` as WorkspaceKey,
                            )}
                            presenceOn={presenceOn}
                            onSelect={() => {
                              setSelectedId(member.id)
                              loadMember(member)
                              setError(null)
                              setExportHint(null)
                            }}
                          />
                        ))}
                      </div>
                    </>
                  ) : null}
                  <p className={css.subhead}>{t('team.channelAdded')}</p>
                  {agentAddedRows.length === 0 ? (
                    <p className={css.empty}>
                      {t('team.agentEmpty', { agent: seatTitles.agent })}
                    </p>
                  ) : null}
                  <div className={presenceOn ? css.ballField : css.ballFieldList}>
                    {agentAddedRows.map(({ home, member }) => (
                      member ? (
                        <MemberBall
                          key={home.workspaceId}
                          member={member}
                          displayName={catalogMemberName(
                            member.id, member.name, t, seatTitles,
                          )}
                          displayBrief={catalogMemberBrief(
                            member.id, member.brief, t, seatTitles,
                          )}
                          stickers={stickers}
                          selected={selectedId === member.id}
                          disabled={busy}
                          // 已添加 = instance; do not re-badge「预置」(channel desks don't).
                          seedLabel=""
                          advancedLabel={t('team.advanced')}
                          notReadyLabel={t('team.notReady')}
                          roleLabel={t(
                            `team.role.${member.role ?? 'default'}` as WorkspaceKey,
                          )}
                          presenceOn={presenceOn}
                          onSelect={() => {
                            setSelectedId(member.id)
                            loadMember(member)
                            setError(null)
                            setExportHint(null)
                          }}
                        />
                      ) : (
                        <NewMemberBall
                          key={home.workspaceId}
                          selected={false}
                          disabled={busy}
                          caption={home.title}
                          label={home.title}
                          presenceOn={presenceOn}
                          onSelect={() => {
                            startSession(home.workspaceId)
                            onClose()
                          }}
                        />
                      )
                    ))}
                    <NewMemberBall
                      selected={selectedId === 'new-global'}
                      disabled={busy}
                      caption={t('team.memberNew')}
                      label={t('team.agentNew', { agent: seatTitles.agent })}
                      presenceOn={presenceOn}
                      onSelect={() => {
                        setSelectedId('new-global')
                        loadMember(undefined)
                        setScope('global')
                        setError(null)
                        setExportHint(null)
                      }}
                    />
                  </div>
                </section>
              ) : null}
              {lane === 'channel' ? (
                <section className={css.section}>
                  <h3 className={css.heading}>
                    {t('team.channelLeads', { outsource: seatTitles.outsource })}
                  </h3>
                  {channelPresetRail.length > 0 ? (
                    <>
                      <p className={css.subhead}>{t('team.channelPresets')}</p>
                      <div className={presenceOn ? css.ballField : css.ballFieldList}>
                        {channelPresetRail.map((template) => {
                          const presetKey = channelPresetId(template.id)
                          return (
                            <ChannelPresetRailBall
                              key={presetKey}
                              template={template}
                              label={t(template.labelKey as WorkspaceKey)}
                              brief={t(template.descriptionKey as WorkspaceKey)}
                              selected={selectedId === presetKey}
                              disabled={busy}
                              seedLabel={t('team.seed')}
                              presenceOn={presenceOn}
                              onSelect={() => {
                                setSelectedId(presetKey)
                                setError(null)
                                setExportHint(null)
                              }}
                            />
                          )
                        })}
                      </div>
                    </>
                  ) : null}
                  <p className={css.subhead}>
                    {t('team.channelAdded', { outsource: seatTitles.outsource })}
                  </p>
                  {channelDesks.length === 0 ? (
                    <p className={css.empty}>
                      {t('team.channelEmpty', { outsource: seatTitles.outsource })}
                    </p>
                  ) : null}
                  <div className={presenceOn ? css.ballField : css.ballFieldList}>
                    {channelDesks.map((desk) => (
                      <ChannelLeadRailBall
                        key={desk.workspaceId}
                        workspaceId={desk.workspaceId}
                        title={desk.title}
                        brief={t('team.channelLead.brief', {
                          outsource: seatTitles.outsource,
                        })}
                        selected={selectedId === channelLeadId(desk.workspaceId)}
                        disabled={busy}
                        roleLabel={t('team.channelLeads', {
                          outsource: seatTitles.outsource,
                        })}
                        presenceOn={presenceOn}
                        onSelect={() => {
                          setSelectedId(channelLeadId(desk.workspaceId))
                          setError(null)
                          setExportHint(null)
                        }}
                      />
                    ))}
                    {createChannel ? (
                      <NewMemberBall
                        selected={selectedId === 'new-channel'}
                        disabled={busy}
                        caption={t('team.memberNew')}
                        label={t('team.channelNew', { outsource: seatTitles.outsource })}
                        presenceOn={presenceOn}
                        onSelect={() => {
                          setSelectedId('new-channel')
                          setError(null)
                          setExportHint(null)
                        }}
                      />
                    ) : null}
                  </div>
                </section>
              ) : null}
            </aside>

            <div className={css.pane}>
              <input
                ref={importRef}
                type="file"
                accept="application/json,.json,application/zip,.zip"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  if (file) importMemberFromFile(file)
                }}
              />
              {selectedId === null ? (
                <div className={css.editorEmpty}>
                  <p>
                    {lane === 'manager'
                      ? t('team.editorEmpty.manager', {
                          boss: seatTitles.boss,
                          manager: seatTitles.manager,
                        })
                      : lane === 'channel'
                        ? t('team.editorEmpty.channel', {
                            outsource: seatTitles.outsource,
                          })
                        : t('team.editorEmpty.agent', {
                            agent: seatTitles.agent,
                          })}
                  </p>
                  {lane === 'agents' ? (
                    <ol className={css.howTo}>
                      <li>{t('team.howTo.agent.pick', { agent: seatTitles.agent })}</li>
                      <li>{t('team.howTo.agent.edit')}</li>
                      <li>{t('team.howTo.agent.add', { agent: seatTitles.agent })}</li>
                    </ol>
                  ) : null}
                  {lane === 'channel' ? (
                    <ol className={css.howTo}>
                      <li>{t('team.howTo.channel.pick')}</li>
                      <li>{t('team.howTo.channel.edit')}</li>
                      <li>{t('team.howTo.channel.add', { outsource: seatTitles.outsource })}</li>
                    </ol>
                  ) : null}
                </div>
              ) : (
                channelPresetTemplateId !== undefined
                || isNewChannelDraft(selectedId)
              ) && createChannel ? (
                <ChannelMintDraftEditor
                  key={
                    channelPresetTemplateId !== undefined
                      ? channelPresetId(channelPresetTemplateId)
                      : 'new-channel'
                  }
                  busy={busy}
                  presenceOn={presenceOn}
                  t={t}
                  {...(sessionId !== undefined ? { sessionId } : {})}
                  {...(listSessionTools ? { listSessionTools } : {})}
                  {...(channelPresetTemplateId !== undefined
                    ? {
                        lockedTemplate: channelPresetTemplate(
                          channelPresetTemplateId,
                        ),
                      }
                    : {})}
                  onCreate={(draft) => {
                    const create = createChannel
                    // Same as 干员 persistMember: create then select — do not
                    // close the sheet / do not open a second dialog.
                    setBusy(true)
                    setError(null)
                    const template = CHANNEL_MINT_TEMPLATES.find(
                      (row) => row.id === draft.templateId,
                    ) ?? DEFAULT_CHANNEL_MINT_TEMPLATE
                    void (async () => {
                      // 「新建」picked the allowlist itself → use it as-is;
                      // preset balls keep the template surface seed.
                      let toolNames: string[] = draft.tools
                        ? [...draft.tools.names]
                        : []
                      if (draft.tools === undefined && listSessionTools && sessionId) {
                        try {
                          const { tools: catalog } = await listSessionTools(sessionId)
                          toolNames = seedToolNamesForMode(template, catalog)
                        } catch {
                          toolNames = []
                        }
                      }
                      return create(channelCreateFromMintDraft({
                        template,
                        title: draft.title,
                        ...(draft.toolSurface
                          ? { toolSurface: draft.toolSurface }
                          : {}),
                        ...(draft.injectProfile
                          ? { injectProfile: draft.injectProfile }
                          : {}),
                        ...(draft.tools ? { toolsMode: draft.tools.mode } : {}),
                        ...(toolNames.length > 0 ? { toolNames } : {}),
                      }))
                    })().then((workspace) => {
                      const wid = workspace.workspaceId
                      if (draft.nickname) {
                        setChannelLeadNickname(wid, draft.nickname)
                      }
                      if (draft.look) {
                        setChannelLeadLookField(wid, 'shape', draft.look.shape)
                        setChannelLeadLookField(wid, 'color', draft.look.color)
                        if (draft.look.bodyColor) {
                          setChannelLeadLookField(wid, 'bodyColor', draft.look.bodyColor)
                        }
                        if (draft.look.eyeColor) {
                          setChannelLeadLookField(wid, 'eyeColor', draft.look.eyeColor)
                        }
                        if (draft.look.kitHat) {
                          setChannelLeadLookField(wid, 'kitHat', draft.look.kitHat)
                        }
                        if (draft.look.kitGlasses) {
                          setChannelLeadLookField(wid, 'kitGlasses', draft.look.kitGlasses)
                        }
                        if (draft.look.kitHeld) {
                          setChannelLeadLookField(wid, 'kitHeld', draft.look.kitHeld)
                        }
                        if (draft.look.size !== undefined) {
                          setChannelLeadSize(wid, draft.look.size)
                        }
                      }
                      setBusy(false)
                      setSelectedId(channelLeadId(wid))
                    }, (err: unknown) => {
                      setBusy(false)
                      setError(err instanceof Error ? err.message : String(err))
                    })
                  }}
                />
              ) : channelLeadWorkspaceId !== undefined && selectedChannelDesk !== undefined ? (
                <ChannelLeadEditor
                  workspaceId={selectedChannelDesk.workspaceId}
                  title={selectedChannelDesk.title}
                  {...(selectedChannelDesk.channel
                    ? { channel: selectedChannelDesk.channel }
                    : {})}
                  busy={busy}
                  presenceOn={presenceOn}
                  t={t}
                  onOpen={() => {
                    startSession(selectedChannelDesk.workspaceId)
                    onClose()
                  }}
                  {...(patchChannel ? { patchChannel } : {})}
                  {...(sessionId !== undefined ? { sessionId } : {})}
                  {...(listSessionTools ? { listSessionTools } : {})}
                />
              ) : channelLeadWorkspaceId !== undefined ? (
                <div className={css.editorEmpty}>
                  <p>
                    {t('team.editorEmpty.channel', {
                      outsource: seatTitles.outsource,
                    })}
                  </p>
                </div>
              ) : bossSelected ? (
                <div className={css.editor}>
                  <p className={css.fieldHint}>
                    {t(
                      presenceOn ? 'team.bossHint' : 'team.bossHint.off',
                      { boss: seatTitles.boss },
                    )}
                  </p>
                  <div className={css.field}>
                    <label className={css.label} htmlFor="team-boss-nickname">
                      {t('team.bossNickname')}
                    </label>
                    <input
                      id="team-boss-nickname"
                      className={css.input}
                      value={bossNickDraft}
                      maxLength={BOSS_NICKNAME_MAX}
                      placeholder={t('team.bossNicknamePlaceholder')}
                      disabled={busy}
                      onChange={(e) => { setBossNickDraft(e.target.value) }}
                      onBlur={() => { setBossNickname(bossNickDraft) }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          setBossNickname(bossNickDraft)
                          ;(e.target as HTMLInputElement).blur()
                        }
                      }}
                    />
                    <p className={css.fieldHint}>{t('team.bossLive')}</p>
                  </div>
                  {presenceOn ? (
                  <div className={`${css.field} ${css.lookBlock}`}>
                    <span className={css.label}>{t('team.bossLook', { boss: seatTitles.boss })}</span>
                        <div className={css.lookPreview} aria-label={t('team.lookPreview')}>
                          <CompanionBall
                            preview
                            shape={bossLook.shape}
                            color={bossLook.color}
                            bodyColor={bossLook.bodyColor}
                            eyeColor={bossLook.eyeColor}
                            size={bossLook.size}
                            kitHat={resolveEnginePick(bossLook.kitHat, HAT_BUILTINS)}
                            kitGlasses={resolveEnginePick(bossLook.kitGlasses, GLASSES_BUILTINS)}
                            kitHeld={resolveEnginePick(bossLook.kitHeld, HELD_BUILTINS)}
                            overlayHat={resolveStickerOverlay(bossLook.kitHat, stickers)}
                            overlayGlasses={resolveStickerOverlay(bossLook.kitGlasses, stickers)}
                            overlayHeld={resolveStickerOverlay(bossLook.kitHeld, stickers)}
                          />
                          <div className={css.lookPreviewMeta}>
                            <p className={css.lookPreviewLabel}>{t('team.lookPreview')}</p>
                            <p className={css.lookPreviewName}>
                              {bossNickDraft.trim() || seatTitles.boss}
                            </p>
                          </div>
                        </div>
                        <div className={css.picks} role="group" aria-label={t('team.shape')}>
                          {COMPANION_SHAPES.map((id) => (
                            <button
                              key={id}
                              type="button"
                              className={bossLook.shape === id ? css.pickOn : css.pick}
                              aria-label={t(`team.shape.${id}` as WorkspaceKey)}
                              aria-pressed={bossLook.shape === id}
                              disabled={busy}
                              onClick={() => { setBossLookField('shape', id) }}
                            >
                              <CompanionShapeGlyph shape={id} />
                            </button>
                          ))}
                        </div>
                        <div className={css.picks} role="group" aria-label={t('team.color')}>
                          {COMPANION_COLORS.map((id) => (
                            <button
                              key={id}
                              type="button"
                              className={bossLook.color === id ? css.swatchOn : css.swatch}
                              style={{ background: companionPaint(id, false).body }}
                              aria-label={t(`team.color.${id}` as WorkspaceKey)}
                              aria-pressed={bossLook.color === id}
                              disabled={busy}
                              onClick={() => { setBossLookField('color', id) }}
                            />
                          ))}
                        </div>
                        <CustomColorRow
                          bodyColor={bossLook.bodyColor}
                          eyeColor={bossLook.eyeColor}
                          fallbackBody={companionPaint(bossLook.color, false).body}
                          fallbackEyes={companionPaint(bossLook.color, false).eyes}
                          disabled={busy}
                          bodyLabel={t('presenceCustom.body' as WorkspaceKey)}
                          eyeLabel={t('presenceCustom.eyes' as WorkspaceKey)}
                          resetLabel={t('presenceCustom.followPreset' as WorkspaceKey)}
                          onBody={(hex) => { setBossLookField('bodyColor', hex) }}
                          onEyes={(hex) => { setBossLookField('eyeColor', hex) }}
                          size={bossLook.size}
                          sizeLabel={t('presenceCustom.size' as WorkspaceKey)}
                          onSize={(next) => { setBossSize(next) }}
                          onReset={() => {
                            setBossLookField('bodyColor', '')
                            setBossLookField('eyeColor', '')
                          }}
                        />
                        <p className={css.faceHint}>{t('team.overlayHint')}</p>
                        {([
                          ['hat', bossLook.kitHat, 'kitHat', HAT_BUILTINS],
                          ['glasses', bossLook.kitGlasses, 'kitGlasses', GLASSES_BUILTINS],
                          ['held', bossLook.kitHeld, 'kitHeld', HELD_BUILTINS],
                        ] as const).map(([slot, pick, field, builtins]) => (
                          <div
                            key={slot}
                            className={css.picks}
                            role="group"
                            aria-label={t(`team.overlay.${slot}` as WorkspaceKey)}
                          >
                            {builtins.map((id) => (
                              <button
                                key={id}
                                type="button"
                                className={pick === id ? css.pickOn : css.pick}
                                aria-label={t(`team.kit.${id}` as WorkspaceKey)}
                                aria-pressed={pick === id}
                                disabled={busy}
                                onClick={() => { setBossLookField(field, id) }}
                              >
                                <CompanionKitMark
                                  kit={id}
                                  {...(css.kitGlyph ? { className: css.kitGlyph } : {})}
                                />
                              </button>
                            ))}
                            {stickersForSlot(stickers, slot).map((row) => {
                              const ref = stickerRef(row.id)
                              return (
                                <div
                                  key={row.id}
                                  className={pick === ref ? css.overlayCubeOn : css.overlayCube}
                                >
                                  <button
                                    type="button"
                                    className={css.pick}
                                    disabled={busy}
                                    aria-pressed={pick === ref}
                                    onClick={() => { setBossLookField(field, ref) }}
                                  >
                                    <span
                                      className={css.overlayThumb}
                                      style={{ backgroundImage: `url(${row.image})` }}
                                    />
                                  </button>
                                  <button
                                    type="button"
                                    className={css.overlayClear}
                                    disabled={busy}
                                    aria-label={t('team.faceClear')}
                                    onClick={() => {
                                      removeDressingSticker(row.id)
                                      if (pick === ref) setBossLookField(field, 'none')
                                    }}
                                  >
                                    ×
                                  </button>
                                </div>
                              )
                            })}
                            <div className={css.overlayAdd}>
                              <span className={css.overlayEmpty}>+</span>
                              <input
                                className={css.overlayFile}
                                type="file"
                                accept="image/svg+xml,image/png,image/jpeg,image/webp,image/gif"
                                disabled={busy}
                                aria-label={t(`team.overlay.${slot}` as WorkspaceKey)}
                                onChange={(e) => {
                                  const file = e.target.files?.[0]
                                  e.target.value = ''
                                  if (!file) return
                                  const reader = new FileReader()
                                  reader.onload = () => {
                                    const next = String(reader.result ?? '')
                                    if (next.length > FACE_MAX) {
                                      setError(t('team.faceTooBig'))
                                      return
                                    }
                                    const id = addDressingSticker(next, slot)
                                    if (!id) {
                                      setError(t('team.faceTooBig'))
                                      return
                                    }
                                    setBossLookField(field, stickerRef(id))
                                  }
                                  reader.readAsDataURL(file)
                                }}
                              />
                            </div>
                          </div>
                        ))}
                  </div>
                  ) : null}
                </div>
              ) : (
                <div className={css.editor}>
                  {managerSelected ? (
                    <p className={css.fieldHint}>
                      {t(
                        presenceOn ? 'team.managerHint' : 'team.managerHint.off',
                        {
                          manager: seatTitles.manager,
                          boss: seatTitles.boss,
                          agent: seatTitles.agent,
                        },
                      )}
                    </p>
                  ) : sunflowerSelected ? (
                    <p className={css.fieldHint}>
                      {t('team.sunflowerHint', {
                        agent: seatTitles.agent,
                        manager: seatTitles.manager,
                      })}
                    </p>
                  ) : catalogSeed ? (
                    <p className={css.fieldHint}>
                      {t(
                        selectedHasAgentHome
                          ? 'team.catalogHint.added'
                          : 'team.catalogHint.mint',
                        { agent: seatTitles.agent },
                      )}
                    </p>
                  ) : null}
                  {isDraftMemberId(selectedId)
                    || managerSelected
                    || sunflowerSelected
                    || (catalogSeed && !selectedHasAgentHome)
                    ? null
                    : (
                      <p className={css.fieldHint}>
                        {t(
                          presenceOn ? 'team.editorHint' : 'team.editorHint.off',
                          { agent: seatTitles.agent },
                        )}
                      </p>
                    )}
                  <fieldset className={css.editorLock} disabled={busy || fieldsLocked}>
                  <div className={css.field}>
                    <label className={css.label} htmlFor="team-member-name">{t('team.memberName')}</label>
                    <input
                      id="team-member-name"
                      className={css.input}
                      value={name}
                      placeholder={t('team.memberName')}
                      disabled={busy}
                      onChange={(e) => { setName(e.target.value) }}
                      onBlur={() => { scheduleLivePersist() }}
                    />
                  </div>
                  </fieldset>
                  <div className={css.field}>
                    <label className={css.label} htmlFor="team-member-nickname">{t('team.memberNickname')}</label>
                    <input
                      id="team-member-nickname"
                      className={css.input}
                      value={nickname}
                      maxLength={24}
                      placeholder={t('team.nicknamePlaceholder')}
                      disabled={busy || nicknameLocked}
                      onChange={(e) => { setNickname(e.target.value) }}
                      onBlur={() => {
                        if (nicknameLocked) return
                        scheduleLivePersist({ nickname })
                      }}
                    />
                    {sunflowerSelected
                      ? <p className={css.fieldHint}>{t('team.nicknameLocked')}</p>
                      : (
                        <p className={css.fieldHint}>
                          {t(
                            presenceOn ? 'team.nicknameHint' : 'team.nicknameHint.off',
                            {
                              agent: seatTitles.agent,
                              manager: seatTitles.manager,
                            },
                          )}
                        </p>
                      )}
                  </div>
                  {presenceOn ? (
                  <fieldset className={css.editorLock} disabled={busy || appearanceLocked}>
                  <div className={`${css.field} ${css.lookBlock}`}>
                    <span className={css.label}>{t('team.look')}</span>
                    <div className={css.lookPreview} aria-label={t('team.lookPreview')}>
                      <CompanionBall
                        preview
                        shape={shape}
                        color={color}
                        bodyColor={bodyColor}
                        eyeColor={eyeColor}
                        size={size}
                        kitHat={resolveEnginePick(kitHat, HAT_BUILTINS)}
                        kitGlasses={resolveEnginePick(kitGlasses, GLASSES_BUILTINS)}
                        kitHeld={resolveEnginePick(kitHeld, HELD_BUILTINS)}
                        overlayHat={resolveStickerOverlay(kitHat, stickers)}
                        overlayGlasses={resolveStickerOverlay(kitGlasses, stickers)}
                        overlayHeld={resolveStickerOverlay(kitHeld, stickers)}
                      />
                      <div className={css.lookPreviewMeta}>
                        <p className={css.lookPreviewLabel}>{t('team.lookPreview')}</p>
                        <p className={css.lookPreviewName}>
                          {nickname.trim()
                            ? `${name.trim() || t('team.memberName')}（${nickname.trim()}）`
                            : (name.trim() || t('team.memberName'))}
                        </p>
                      </div>
                    </div>
                    <div className={css.picks} role="group" aria-label={t('team.shape')}>
                      {COMPANION_SHAPES.map((id) => (
                        <button
                          key={id}
                          type="button"
                          className={shape === id ? css.pickOn : css.pick}
                          aria-label={t(`team.shape.${id}` as WorkspaceKey)}
                          aria-pressed={shape === id}
                          disabled={busy}
                          onClick={() => {
                            setShape(id)
                            scheduleLivePersist({ shape: id })
                          }}
                        >
                          <CompanionShapeGlyph shape={id} />
                        </button>
                      ))}
                    </div>
                    <div className={css.picks} role="group" aria-label={t('team.color')}>
                      {COMPANION_COLORS.map((id) => (
                        <button
                          key={id}
                          type="button"
                          className={color === id ? css.swatchOn : css.swatch}
                          style={{ background: companionPaint(id, false).body }}
                          aria-label={t(`team.color.${id}` as WorkspaceKey)}
                          aria-pressed={color === id}
                          disabled={busy}
                          onClick={() => {
                            setColor(id)
                            scheduleLivePersist({ color: id })
                          }}
                        />
                      ))}
                    </div>
                    <CustomColorRow
                      bodyColor={bodyColor}
                      eyeColor={eyeColor}
                      fallbackBody={companionPaint(color, false).body}
                      fallbackEyes={companionPaint(color, false).eyes}
                      disabled={busy}
                      bodyLabel={t('presenceCustom.body' as WorkspaceKey)}
                      eyeLabel={t('presenceCustom.eyes' as WorkspaceKey)}
                      resetLabel={t('presenceCustom.followPreset' as WorkspaceKey)}
                      onBody={(hex) => {
                        setBodyColor(hex)
                        scheduleLivePersist({ bodyColor: hex })
                      }}
                      onEyes={(hex) => {
                        setEyeColor(hex)
                        scheduleLivePersist({ eyeColor: hex })
                      }}
                      size={size}
                      sizeLabel={t('presenceCustom.size' as WorkspaceKey)}
                      onSize={(next) => {
                        setSize(next)
                        scheduleLivePersist({ size: next })
                      }}
                      onReset={() => {
                        setBodyColor('')
                        setEyeColor('')
                        scheduleLivePersist({ bodyColor: '', eyeColor: '' })
                      }}
                    />
                    <p className={css.faceHint}>{t('team.overlayHint')}</p>
                    {([
                      ['hat', kitHat, setKitHat, HAT_BUILTINS, 'kitHat'] as const,
                      ['glasses', kitGlasses, setKitGlasses, GLASSES_BUILTINS, 'kitGlasses'] as const,
                      ['held', kitHeld, setKitHeld, HELD_BUILTINS, 'kitHeld'] as const,
                    ]).map(([slot, pick, setPick, builtins, patchKey]) => {
                      const applyKit = (next: string) => {
                        setPick(next)
                        scheduleLivePersist({ [patchKey]: next })
                      }
                      return (
                      <div key={slot} className={css.picks} role="group" aria-label={t(`team.overlay.${slot}` as WorkspaceKey)}>
                        {builtins.map((id) => (
                          <button
                            key={id}
                            type="button"
                            className={pick === id ? css.pickOn : css.pick}
                            aria-label={t(`team.kit.${id}` as WorkspaceKey)}
                            aria-pressed={pick === id}
                            disabled={busy}
                            onClick={() => { applyKit(id) }}
                          >
                            <CompanionKitMark kit={id} {...(css.kitGlyph ? { className: css.kitGlyph } : {})} />
                          </button>
                        ))}
                        {stickersForSlot(stickers, slot).map((row) => {
                          const ref = stickerRef(row.id)
                          return (
                            <div key={row.id} className={pick === ref ? css.overlayCubeOn : css.overlayCube}>
                              <button
                                type="button"
                                className={css.pick}
                                disabled={busy}
                                aria-pressed={pick === ref}
                                onClick={() => { applyKit(ref) }}
                              >
                                <span className={css.overlayThumb} style={{ backgroundImage: `url(${row.image})` }} />
                              </button>
                              <button
                                type="button"
                                className={css.overlayClear}
                                disabled={busy}
                                aria-label={t('team.faceClear')}
                                onClick={() => {
                                  removeDressingSticker(row.id)
                                  if (pick === ref) applyKit('none')
                                }}
                              >
                                ×
                              </button>
                            </div>
                          )
                        })}
                        <div className={css.overlayAdd}>
                          <span className={css.overlayEmpty}>+</span>
                          <input
                            className={css.overlayFile}
                            type="file"
                            accept="image/svg+xml,image/png,image/jpeg,image/webp,image/gif"
                            disabled={busy}
                            aria-label={t(`team.overlay.${slot}` as WorkspaceKey)}
                            onChange={(e) => {
                              const file = e.target.files?.[0]
                              e.target.value = ''
                              if (!file) return
                              const reader = new FileReader()
                              reader.onload = () => {
                                const next = String(reader.result ?? '')
                                if (next.length > FACE_MAX) {
                                  setError(t('team.faceTooBig'))
                                  return
                                }
                                const id = addDressingSticker(next, slot)
                                if (!id) {
                                  setError(t('team.faceTooBig'))
                                  return
                                }
                                applyKit(stickerRef(id))
                              }
                              reader.readAsDataURL(file)
                            }}
                          />
                        </div>
                      </div>
                      )
                    })}
                  </div>
                  </fieldset>
                  ) : null}
                  <DisclosureSection
                    title={t('team.advancedSection')}
                    description={t('team.advancedSectionDesc')}
                    icon={<IconSlidersTwoOutlineRegular />}
                    open={memberAdvancedOpen}
                    onToggle={() => { setMemberAdvancedOpen((v) => !v) }}
                    bodyId="team-member-advanced"
                    className={css.advancedBlock}
                  >
                  <fieldset className={css.editorLock} disabled={busy || fieldsLocked}>
                  <div className={css.field}>
                    <label className={css.label} htmlFor="team-member-brief">{t('team.memberBrief')}</label>
                    <input
                      id="team-member-brief"
                      className={css.input}
                      value={brief}
                      placeholder={t('team.briefPlaceholder')}
                      disabled={busy}
                      onChange={(e) => { setBrief(e.target.value) }}
                      onBlur={() => { scheduleLivePersist() }}
                    />
                  </div>
                  <div className={css.pair}>
                    <div className={css.field}>
                      <span className={css.label} id="team-role-label">{t('team.role')}</span>
                      <p className={css.fieldHint}>{t('team.roleHint')}</p>
                      <Menu
                        open={roleMenuOpen}
                        portal
                        items={ROLES.map((id) => ({
                          id,
                          label: t(`team.role.${id}` as WorkspaceKey),
                        }))}
                        selectedId={role}
                        onSelect={(id) => {
                          setRoleMenuOpen(false)
                          setRole(id as SpawnRole)
                          scheduleLivePersist()
                        }}
                        onClose={() => { setRoleMenuOpen(false) }}
                        anchor={(
                          <button
                            type="button"
                            className={`${css.select} ${css.menuTrigger}`}
                            aria-haspopup="menu"
                            aria-expanded={roleMenuOpen}
                            aria-labelledby="team-role-label"
                            disabled={busy}
                            onClick={() => { setRoleMenuOpen((v) => !v) }}
                          >
                            <span className={css.menuTriggerLabel}>
                              {t(`team.role.${role}` as WorkspaceKey)}
                            </span>
                            <IconChevronDownOutlineRegular className={css.menuChevron} size={14} aria-hidden="true" />
                          </button>
                        )}
                      />
                    </div>
                    <div className={css.field}>
                      <span className={css.label} id="team-scope-label">{t('team.scope')}</span>
                      {selected !== undefined
                        && ((selected.scope === 'global' && scope === 'workspace')
                          || (selected.scope === 'workspace' && scope === 'global'))
                        ? (
                            <p className={css.fieldHint}>
                              {scope === 'workspace'
                                ? t('team.scopeHint', { agent: seatTitles.agent })
                                : t('team.scopeHintPromote')}
                            </p>
                          )
                        : null}
                      <div className={css.seg} role="group" aria-labelledby="team-scope-label">
                        <button
                          type="button"
                          className={scope === 'global' ? css.segOn : css.segOff}
                          aria-pressed={scope === 'global'}
                          disabled={busy}
                          onClick={() => {
                            setScope('global')
                            scheduleLivePersist({ scope: 'global' })
                          }}
                        >
                          {t('team.global')}
                        </button>
                        <button
                          type="button"
                          className={scope === 'workspace' ? css.segOn : css.segOff}
                          aria-pressed={scope === 'workspace'}
                          disabled={busy}
                          onClick={() => {
                            setScope('workspace')
                            scheduleLivePersist({ scope: 'workspace' })
                          }}
                        >
                          {t('team.workspace')}
                        </button>
                      </div>
                    </div>
                  </div>
                  <div className={css.field}>
                    <span className={css.label} id="team-inject-label">{t('team.inject')}</span>
                    <p className={css.fieldHint}>{t('team.injectHint')}</p>
                    <div className={css.seg} role="group" aria-labelledby="team-inject-label">
                      <button
                        type="button"
                        className={inject === 'minimal' ? css.segOn : css.segOff}
                        aria-pressed={inject === 'minimal'}
                        disabled={busy}
                        onClick={() => {
                          setInject('minimal')
                          scheduleLivePersist({ inject: 'minimal' })
                        }}
                      >
                        {t('team.injectMinimal')}
                      </button>
                      <button
                        type="button"
                        className={inject === 'subagent' ? css.segOn : css.segOff}
                        aria-pressed={inject === 'subagent'}
                        disabled={busy}
                        onClick={() => {
                          setInject('subagent')
                          scheduleLivePersist({ inject: 'subagent' })
                        }}
                      >
                        {t('team.injectSubagent')}
                      </button>
                    </div>
                  </div>
                  <div className={css.field}>
                    <label className={css.label} htmlFor="team-base-preset">{t('team.basePreset')}</label>
                    <p className={css.fieldHint}>{t('team.basePresetHint')}</p>
                    <Menu
                      open={basePresetMenuOpen}
                      portal
                      items={(['minimal', 'shell', 'frugal', 'shallow', 'harness'] as const).map((id) => ({
                        id,
                        label: t(`team.basePreset.${id}` as WorkspaceKey),
                      }))}
                      selectedId={basePreset}
                      onSelect={(id) => {
                        setBasePresetMenuOpen(false)
                        setBasePreset(id)
                        scheduleLivePersist({ basePreset: id })
                      }}
                      onClose={() => { setBasePresetMenuOpen(false) }}
                      anchor={(
                        <button
                          type="button"
                          id="team-base-preset"
                          className={`${css.select} ${css.menuTrigger}`}
                          aria-haspopup="menu"
                          aria-expanded={basePresetMenuOpen}
                          disabled={busy || Boolean(catalogSeed)}
                          onClick={() => { setBasePresetMenuOpen((v) => !v) }}
                        >
                          <span className={css.menuTriggerLabel}>
                            {t(`team.basePreset.${basePreset}` as WorkspaceKey)}
                          </span>
                          <IconChevronDownOutlineRegular className={css.menuChevron} size={14} aria-hidden="true" />
                        </button>
                      )}
                    />
                  </div>
                  <div className={css.field}>
                    <span className={css.label} id="team-tools-label">{t('team.tools')}</span>
                    <p className={css.fieldHint}>{t('team.toolsHint')}</p>
                    <div className={css.seg} role="group" aria-labelledby="team-tools-label">
                      {(['inherit', 'allow', 'deny'] as const).map((id) => (
                        <button
                          key={id}
                          type="button"
                          className={toolsMode === id ? css.segOn : css.segOff}
                          aria-pressed={toolsMode === id}
                          disabled={busy}
                          onClick={() => {
                            setToolsMode(id)
                            scheduleLivePersist({ toolsMode: id })
                          }}
                        >
                          {t(`team.tools.${id}` as WorkspaceKey)}
                        </button>
                      ))}
                    </div>
                    {toolsMode !== 'inherit' ? (
                      <>
                        <AssignableToolsPicker
                          locale="company"
                          sessionId={sessionId}
                          listSessionTools={listSessionTools}
                          selectedNames={toolsNames}
                          disabled={busy}
                          t={t}
                          onChange={(names) => {
                            setToolsNames(names)
                            scheduleLivePersist({ toolsMode, toolsNames: names })
                          }}
                        />
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          onClick={() => {
                            const names = [...FILE_TOOLS]
                            setToolsMode('allow')
                            setToolsNames(names)
                            scheduleLivePersist({ toolsMode: 'allow', toolsNames: names })
                          }}
                        >
                          {t('team.toolsFileSet')}
                        </Button>
                      </>
                    ) : null}
                    {toolsMode === 'inherit' ? (
                      <ToolInheritList
                        sessionId={sessionId}
                        {...(listSessionTools ? { listSessionTools } : {})}
                        t={t}
                      />
                    ) : null}
                  </div>
                  <div className={css.field}>
                    <label className={css.label} htmlFor="team-playbook">{t('team.memberPlaybook')}</label>
                    <textarea
                      id="team-playbook"
                      className={css.textarea}
                      value={playbook}
                      placeholder={t('team.playbookPlaceholder')}
                      disabled={busy}
                      rows={5}
                      onChange={(e) => { setPlaybook(e.target.value) }}
                      onBlur={() => { scheduleLivePersist() }}
                    />
                  </div>
                  </fieldset>
                  </DisclosureSection>
                  {selected !== undefined && !isDraftMemberId(selectedId) && selected.ready === false ? (
                    <div className={css.readyGate} role="note">
                      <div className={css.readyGateHead}>
                        <span className={css.notReadyBadge}>{t('team.notReady')}</span>
                      </div>
                      {selected.envPrep ? (
                        <>
                          <div className={css.readyGateLabel}>{t('team.envPrepLabel')}</div>
                          <pre className={css.envPrep}>{selected.envPrep}</pre>
                        </>
                      ) : (
                        <p className={css.fieldHint}>
                          {selected.envHint ?? t('team.readyHint')}
                        </p>
                      )}
                      <div className={css.readyGateActions}>
                        <Button
                          variant="primary"
                          disabled={busy}
                          onClick={() => {
                            void run(async () => {
                              const saved = await upsertTeamMember(sessionId!, {
                                name: selected.name,
                                playbook: selected.playbook,
                                role: selected.role,
                                id: selected.id,
                                scope: selected.scope === 'global' ? 'global' : 'workspace',
                                kind: 'advanced',
                                ready: true,
                                ...(selected.brief ? { brief: selected.brief } : {}),
                                ...(selected.inject === 'subagent' || selected.inject === 'minimal'
                                  ? { inject: selected.inject }
                                  : {}),
                                ...(selected.tools
                                  ? {
                                      tools: {
                                        mode: selected.tools.mode === 'deny' ? 'deny' : 'allow',
                                        names: selected.tools.names,
                                      },
                                    }
                                  : {}),
                              })
                              setSelectedId(saved.id)
                              setExportHint(t('team.readyOk'))
                            })
                          }}
                        >
                          {t('team.markReady')}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                  <div className={css.row}>
                    {lane === 'agents'
                      && selected
                      && !selectedHasAgentHome
                      && !managerSelected
                      && !sunflowerSelected
                      && !isDraftMemberId(selectedId) ? (
                      <Button
                        variant="primary"
                        disabled={busy || selected.ready === false}
                        onClick={() => { mintSelectedHome() }}
                      >
                        {t('agent.pickConfirm')}
                      </Button>
                    ) : isDraftMemberId(selectedId) ? (
                      <Button
                        variant="primary"
                        disabled={!canCreateDraft}
                        onClick={() => { persistMember() }}
                      >
                        {lane === 'agents'
                          ? t('agent.pickConfirm')
                          : draftCreateLabel}
                      </Button>
                    ) : (
                      <p className={css.fieldHint}>
                        {t(presenceOn ? 'team.memberLive' : 'team.memberLive.off')}
                      </p>
                    )}
                    {selectedAgentHome ? (
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          startSession(selectedAgentHome.workspaceId)
                          onClose()
                        }}
                      >
                        {t('team.agentOpen', { agent: seatTitles.agent })}
                      </Button>
                    ) : null}
                    {isDraftMemberId(selectedId) ? (
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => { importRef.current?.click() }}
                      >
                        {t('team.import')}
                      </Button>
                    ) : null}
                    {canExport ? (
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          const doExport = exportTeamMember
                          if (doExport !== undefined && sessionId !== undefined) {
                            void run(async () => {
                              const payload = await doExport(sessionId, selected.id)
                              downloadExportedMember(payload)
                              setExportHint(
                                payload.packIncomplete
                                  ? t('team.exportZipIncomplete')
                                  : payload.format === 'zip'
                                    ? t('team.exportZipOk')
                                    : t('team.exportJsonOk'),
                              )
                            })
                            return
                          }
                          try {
                            downloadMemberCardJson({
                              name: selected.name,
                              playbook: selected.playbook,
                              role: selected.role as SpawnRole,
                              ...(selected.brief ? { brief: selected.brief } : {}),
                              ...(selected.inject === 'subagent' || selected.inject === 'minimal'
                                ? { inject: selected.inject }
                                : {}),
                              ...(selected.tools
                                ? {
                                    tools: {
                                      mode: selected.tools.mode === 'deny' ? 'deny' : 'allow',
                                      names: selected.tools.names,
                                    },
                                  }
                                : {}),
                            })
                            setExportHint(t('team.exportJsonOk'))
                          } catch (err) {
                            setError(err instanceof Error ? err.message : t('team.exportFail'))
                          }
                        }}
                      >
                        {selected.kind === 'advanced' ? t('team.exportZip') : t('team.exportJson')}
                      </Button>
                    ) : null}
                    {canDelete && (
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => { setDeleteConfirmId(selected.id) }}
                      >
                        {t('team.memberDelete')}
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
          {exportHint !== null && (
            <div className={css.fieldHint} role="status">{exportHint}</div>
          )}
          {error !== null && <div className={css.error} role="alert">{error}</div>}
        </div>
      )}
      <Modal
        open={deleteConfirmId !== null}
        onClose={() => { if (!busy) setDeleteConfirmId(null) }}
        closeLabel={t('close')}
        title={t('team.memberDeleteTitle', { agent: seatTitles.agent })}
        layout="inset"
        {...(selected !== undefined && deleteConfirmId === selected.id
          ? {
              description: t('team.memberDeleteDesc', {
                name: selected.nickname?.trim() || selected.name,
              }),
            }
          : {})}
        footer={(
          <>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => { setDeleteConfirmId(null) }}
            >
              {t('cancel')}
            </Button>
            <Button
              variant="outline"
              disabled={busy || deleteConfirmId === null || selected === undefined}
              onClick={() => {
                const remove = removeTeamMember
                const id = deleteConfirmId
                if (remove === undefined || id === null || selected === undefined || sessionId === undefined) return
                void run(async () => {
                  await remove(sessionId, id, selected.scope === 'global' ? 'global' : 'workspace')
                  setDeleteConfirmId(null)
                  setSelectedId(null)
                })
              }}
            >
              {t('team.memberDeleteConfirm', { agent: seatTitles.agent })}
            </Button>
          </>
        )}
      />
    </Modal>
  )
}
