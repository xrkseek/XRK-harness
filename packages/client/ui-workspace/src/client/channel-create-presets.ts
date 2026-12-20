/**
 * Outsource sandbox presets — same progressive shape as 干员目录种:
 * balls in「外包沙盒」are seeds (no workspace yet);「添加」mints under
 * `{XRK_HOME}/channel-sandboxes/`. Protocol faces (ACP / A2A) are Host seeds,
 * not TeamRoster mint balls.
 */

export type ChannelToolSurfaceId =
  | 'im-channel'
  | 'a2a-peer'
  | 'acp-editor'
  | 'opencode-compat'
  | 'custom'

export type ChannelBridgeKind =
  | 'im-gateway'
  | 'a2a'
  | 'acp'
  | 'none'
  | 'custom'

export type ChannelInjectProfileId =
  | 'company'
  | 'seat'
  | 'sandbox-thin'
  | 'sandbox-zero'

/** Payload fragment passed into Host `workspace.createChannel`. */
export type ChannelCreateInput = {
  /** Omit → Host mints under `{XRK_HOME}/channel-sandboxes/<slug>/`. */
  readonly path?: string
  readonly title?: string
  /** Mint template id — recorded on the DeployManifest (template desks get no desk_self). */
  readonly template?: ChannelMintTemplateId
  readonly toolSurface?: ChannelToolSurfaceId
  readonly injectProfile?: ChannelInjectProfileId
  readonly bridges?: readonly ChannelBridgeKind[]
  readonly tools?: {
    readonly mode: 'allow' | 'deny'
    readonly names: readonly string[]
  }
}

/** Catalog-like preset id — not a workspace until mint. */
export type ChannelMintTemplateId =
  | 'chat'
  | 'research'
  | 'lightTools'
  | 'custom'

export type ChannelMintTemplate = {
  readonly id: ChannelMintTemplateId
  readonly labelKey:
    | 'channel.preset.chat'
    | 'channel.preset.research'
    | 'channel.preset.lightTools'
    | 'channel.preset.custom'
  readonly descriptionKey:
    | 'channel.preset.chat.desc'
    | 'channel.preset.research.desc'
    | 'channel.preset.lightTools.desc'
    | 'channel.preset.custom.desc'
  readonly toolSurface: ChannelToolSurfaceId
  readonly injectProfile: ChannelInjectProfileId
  readonly bridges: readonly ChannelBridgeKind[]
  /**
   * When set, pre-select catalog rows whose `surface` is in this set after
   * mint (allow-list seed). `null` = inherit full general catalog (edit later).
   */
  readonly seedSurfaces: readonly string[] | null
  /**
   * CompanionBall look seed for the rail / picker / post-mint channelLeads.
   * Must stay in lockstep with Face `defaultChannelLeadDressing` for
   * `ws_outsource_*` product desks.
   */
  readonly look: {
    readonly shape: 'blob' | 'squircle' | 'gem' | 'hex' | 'cloud'
    readonly color: 'cream' | 'sky' | 'mint' | 'coral' | 'lilac' | 'honey'
    readonly kitHat?: string
    readonly kitGlasses?: string
    readonly kitHeld?: string
  }
}

/**
 * Ordered preset balls on「外包沙盒」rail — no ACP / A2A (protocol reserves).
 * Same idea as 干员 catalog seeds: visible before any desk is minted.
 */
/**
 * Full mint catalog incl. blank「自定义」— TeamRoster「新建」only.
 * Sidebar「添加外包沙盒」uses {@link CHANNEL_PRESET_RAIL} (no custom).
 */
export const CHANNEL_MINT_TEMPLATES: readonly ChannelMintTemplate[] = [
  {
    id: 'chat',
    labelKey: 'channel.preset.chat',
    descriptionKey: 'channel.preset.chat.desc',
    toolSurface: 'opencode-compat',
    // chat seeds no `system` surface (no skill tools) → zero profile: a
    // skill catalog with no skill tool is the "howto → missing tools" clash.
    injectProfile: 'sandbox-zero',
    bridges: ['none'],
    seedSurfaces: ['filesystem', 'web', 'media', 'ui'],
    // Chat desk — soft cloud + headphones (listen), spark in hand.
    look: {
      shape: 'cloud',
      color: 'sky',
      kitHat: 'headphones',
      kitHeld: 'spark',
    },
  },
  {
    id: 'research',
    labelKey: 'channel.preset.research',
    descriptionKey: 'channel.preset.research.desc',
    toolSurface: 'opencode-compat',
    injectProfile: 'sandbox-zero',
    bridges: ['none'],
    seedSurfaces: ['filesystem', 'web'],
    // Research desk — gem + visor + pencil (read / cite).
    look: {
      shape: 'gem',
      color: 'lilac',
      kitHat: 'visor',
      kitHeld: 'pencil',
    },
  },
  {
    id: 'lightTools',
    labelKey: 'channel.preset.lightTools',
    descriptionKey: 'channel.preset.lightTools.desc',
    toolSurface: 'opencode-compat',
    injectProfile: 'sandbox-zero',
    bridges: ['none'],
    seedSurfaces: ['filesystem', 'shell', 'system'],
    // Light coding — squircle + cap + lamp (bash / skills desk).
    look: {
      shape: 'squircle',
      color: 'mint',
      kitHat: 'cap',
      kitHeld: 'lamp',
    },
  },
  {
    id: 'custom',
    labelKey: 'channel.preset.custom',
    descriptionKey: 'channel.preset.custom.desc',
    toolSurface: 'custom',
    injectProfile: 'sandbox-thin',
    bridges: ['none'],
    seedSurfaces: null,
    look: { shape: 'blob', color: 'honey', kitHeld: 'spark' },
  },
]

export const DEFAULT_CHANNEL_MINT_TEMPLATE: ChannelMintTemplate =
  CHANNEL_MINT_TEMPLATES[0]!

const PRESET_PREFIX = 'channel-preset:'

export function channelPresetId(templateId: ChannelMintTemplateId): string {
  return `${PRESET_PREFIX}${templateId}`
}

export function parseChannelPresetId(
  id: string | null,
): ChannelMintTemplateId | undefined {
  if (id === null || !id.startsWith(PRESET_PREFIX)) return undefined
  const raw = id.slice(PRESET_PREFIX.length)
  return CHANNEL_MINT_TEMPLATES.some((row) => row.id === raw)
    ? (raw as ChannelMintTemplateId)
    : undefined
}

export function channelPresetTemplate(
  templateId: ChannelMintTemplateId,
): ChannelMintTemplate {
  return CHANNEL_MINT_TEMPLATES.find((row) => row.id === templateId)
    ?? DEFAULT_CHANNEL_MINT_TEMPLATE
}

/** Pick tools for a template from a live general catalog. */
export function seedToolNamesForMode(
  mode: Pick<ChannelMintTemplate, 'seedSurfaces'>,
  catalog: ReadonlyArray<{
    readonly name: string
    readonly surface: string
    readonly assignLocale?: 'company' | 'general'
    readonly group?: 'preset' | 'mcp'
  }>,
): string[] {
  if (mode.seedSurfaces === null) return []
  const want = new Set(mode.seedSurfaces.map((s) => s.toLowerCase()))
  return catalog
    .filter((row) => {
      if (row.assignLocale === 'company') return false
      if (row.group === 'mcp') return false
      if (row.name.toLowerCase().startsWith('mcp__')) return false
      return want.has(row.surface.toLowerCase())
    })
    .map((row) => row.name)
    .slice(0, 128)
}

/** Build Host createChannel payload from mint template (+ optional path/title/tools). */
export function channelCreateFromSelection(
  path: string | undefined,
  options: {
    readonly title?: string
    readonly template?: ChannelMintTemplate
    readonly toolSurface?: ChannelToolSurfaceId
    readonly injectProfile?: ChannelInjectProfileId
    readonly toolNames?: readonly string[]
    readonly toolsMode?: 'allow' | 'deny'
  },
): ChannelCreateInput {
  const template = options.template ?? DEFAULT_CHANNEL_MINT_TEMPLATE
  const names = (options.toolNames ?? [])
    .map((n) => n.trim())
    .filter(Boolean)
    .slice(0, 128)
  const abs = path?.trim()
  const title = options.title?.trim()
  return {
    ...(abs ? { path: abs } : {}),
    ...(title ? { title } : {}),
    template: template.id,
    toolSurface: options.toolSurface ?? template.toolSurface,
    injectProfile: options.injectProfile ?? template.injectProfile,
    bridges: template.bridges,
    // Omit hang — Face defaults; sidebar placement ignores hang today.
    ...(names.length > 0
      ? {
          tools: {
            mode: options.toolsMode === 'deny' ? ('deny' as const) : ('allow' as const),
            names,
          },
        }
      : {}),
  }
}

/** Mint without a folder pick — Host allocates `{XRK_HOME}/channel-sandboxes/`. */
export function channelCreateFromMintDraft(options: {
  readonly title?: string
  readonly template?: ChannelMintTemplate
  readonly toolSurface?: ChannelToolSurfaceId
  readonly injectProfile?: ChannelInjectProfileId
  readonly toolNames?: readonly string[]
  readonly toolsMode?: 'allow' | 'deny'
}): ChannelCreateInput {
  return channelCreateFromSelection(undefined, options)
}

/** Preset balls on the rail — blank「自定义」is「新建」, not a seed. */
export const CHANNEL_PRESET_RAIL: readonly ChannelMintTemplate[] =
  CHANNEL_MINT_TEMPLATES.filter((row) => row.id !== 'custom')
