/**
 * Four-tier seat titles (same presets as ui-plan / Face).
 * Agent Team catalog labels follow Settings `ui-presence` title fields.
 */

export const SEAT_TITLE_SCHEMES = [
  'office',
  'corp',
  'crew',
  'guild',
] as const

export type SeatTitleSchemeId = (typeof SEAT_TITLE_SCHEMES)[number]
export type SeatTitleLocale = 'zh' | 'en' | 'ja'

export type SeatTitles = {
  readonly boss: string
  readonly manager: string
  readonly agent: string
  readonly outsource: string
}

export const DEFAULT_SEAT_TITLE_SCHEME: SeatTitleSchemeId = 'office'
export const SEAT_TITLE_MAX = 24

const SCHEME_TITLES: Readonly<
  Record<SeatTitleSchemeId, Readonly<Record<SeatTitleLocale, SeatTitles>>>
> = {
  office: {
    zh: { boss: '老板', manager: '经理', agent: '干员', outsource: '外包' },
    en: { boss: 'Boss', manager: 'Manager', agent: 'Agent', outsource: 'Outsource' },
    ja: { boss: 'ボス', manager: 'マネージャー', agent: 'エージェント', outsource: '外包' },
  },
  corp: {
    zh: { boss: '总裁', manager: '主管', agent: '专员', outsource: '外协' },
    en: { boss: 'CEO', manager: 'Lead', agent: 'Specialist', outsource: 'Contractor' },
    ja: { boss: '社長', manager: '課長', agent: '担当', outsource: '外注' },
  },
  crew: {
    zh: { boss: '船长', manager: '大副', agent: '水手', outsource: '外雇' },
    en: { boss: 'Captain', manager: 'First mate', agent: 'Crew', outsource: 'Hireling' },
    ja: { boss: '船長', manager: '一等航海士', agent: '船員', outsource: '臨時' },
  },
  guild: {
    zh: { boss: '会长', manager: '干部', agent: '成员', outsource: '客卿' },
    en: { boss: 'Guild master', manager: 'Officer', agent: 'Member', outsource: 'Affiliate' },
    ja: { boss: '会長', manager: '幹部', agent: 'メンバー', outsource: '客員' },
  },
}

export function parseSeatTitleScheme(raw: unknown): SeatTitleSchemeId {
  if (raw === 'en') return 'office'
  return typeof raw === 'string'
      && (SEAT_TITLE_SCHEMES as readonly string[]).includes(raw)
    ? raw as SeatTitleSchemeId
    : DEFAULT_SEAT_TITLE_SCHEME
}

export function parseSeatTitleLocale(raw: unknown): SeatTitleLocale {
  return raw === 'en' || raw === 'ja' ? raw : 'zh'
}

export function clipSeatTitle(raw: unknown, max = SEAT_TITLE_MAX): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().slice(0, max)
}

export function seatTitlesForScheme(
  scheme: SeatTitleSchemeId,
  locale: SeatTitleLocale = 'zh',
): SeatTitles {
  return SCHEME_TITLES[scheme][locale]
}

/** Custom fields win; empty → built-in preset × UI locale. */
export function resolveSeatTitles(input: {
  readonly titleScheme?: unknown
  readonly titleBoss?: unknown
  readonly titleManager?: unknown
  readonly titleAgent?: unknown
  readonly titleOutsource?: unknown
  readonly locale?: unknown
}): SeatTitles {
  const defaults = seatTitlesForScheme(
    parseSeatTitleScheme(input.titleScheme),
    parseSeatTitleLocale(input.locale),
  )
  return {
    boss: clipSeatTitle(input.titleBoss) || defaults.boss,
    manager: clipSeatTitle(input.titleManager) || defaults.manager,
    agent: clipSeatTitle(input.titleAgent) || defaults.agent,
    outsource: clipSeatTitle(input.titleOutsource) || defaults.outsource,
  }
}
