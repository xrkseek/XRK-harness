/**
 * Pure month / 节气 model for the blank-draft hero calendar.
 * UI lives in HeroCalendar.tsx — keep this file free of React / CSS.
 */

export type TermKey =
  | 'xiaohan' | 'dahan' | 'lichun' | 'yushui' | 'jingzhe' | 'chunfen'
  | 'qingming' | 'guyu' | 'lixia' | 'xiaoman' | 'mangzhong' | 'xiazhi'
  | 'xiaoshu' | 'dashu' | 'liqiu' | 'chushu' | 'bailu' | 'qiufen'
  | 'hanlu' | 'shuangjiang' | 'lidong' | 'xiaoxue' | 'daxue' | 'dongzhi'

/** Approximate Gregorian starts (month 1–12, day) for the 24 节气 — northern. */
export const SOLAR_TERMS: readonly { m: number; d: number; key: TermKey }[] = [
  { m: 1, d: 5, key: 'xiaohan' },
  { m: 1, d: 20, key: 'dahan' },
  { m: 2, d: 3, key: 'lichun' },
  { m: 2, d: 18, key: 'yushui' },
  { m: 3, d: 5, key: 'jingzhe' },
  { m: 3, d: 20, key: 'chunfen' },
  { m: 4, d: 4, key: 'qingming' },
  { m: 4, d: 19, key: 'guyu' },
  { m: 5, d: 5, key: 'lixia' },
  { m: 5, d: 20, key: 'xiaoman' },
  { m: 6, d: 5, key: 'mangzhong' },
  { m: 6, d: 21, key: 'xiazhi' },
  { m: 7, d: 6, key: 'xiaoshu' },
  { m: 7, d: 22, key: 'dashu' },
  { m: 8, d: 7, key: 'liqiu' },
  { m: 8, d: 22, key: 'chushu' },
  { m: 9, d: 7, key: 'bailu' },
  { m: 9, d: 22, key: 'qiufen' },
  { m: 10, d: 8, key: 'hanlu' },
  { m: 10, d: 23, key: 'shuangjiang' },
  { m: 11, d: 7, key: 'lidong' },
  { m: 11, d: 22, key: 'xiaoxue' },
  { m: 12, d: 6, key: 'daxue' },
  { m: 12, d: 21, key: 'dongzhi' },
]

export const WEEKDAY_KEYS = [
  'hero.calendar.weekday.mon',
  'hero.calendar.weekday.tue',
  'hero.calendar.weekday.wed',
  'hero.calendar.weekday.thu',
  'hero.calendar.weekday.fri',
  'hero.calendar.weekday.sat',
  'hero.calendar.weekday.sun',
] as const

export const MONTH_KEYS = [
  'hero.calendar.month.1',
  'hero.calendar.month.2',
  'hero.calendar.month.3',
  'hero.calendar.month.4',
  'hero.calendar.month.5',
  'hero.calendar.month.6',
  'hero.calendar.month.7',
  'hero.calendar.month.8',
  'hero.calendar.month.9',
  'hero.calendar.month.10',
  'hero.calendar.month.11',
  'hero.calendar.month.12',
] as const

export type MonthCell = {
  key: string
  day: number
  inMonth: boolean
  isToday: boolean
  title: string
}

/** Locale key for a 节气 — derived, not a parallel table. */
export function termLocaleKey(key: TermKey): `hero.term.${TermKey}` {
  return `hero.term.${key}`
}

/** Solar-term key whose start is on or before `date` (wraps year). */
export function solarTermKeyOf(date: Date): TermKey {
  const md = date.getMonth() * 100 + date.getDate()
  let current: TermKey = SOLAR_TERMS[SOLAR_TERMS.length - 1]!.key
  for (const term of SOLAR_TERMS) {
    const stamp = (term.m - 1) * 100 + term.d
    if (stamp <= md) current = term.key
  }
  return current
}

/** Keep only weeks that still carry an in-month day. */
export function trimTrailingEmptyWeeks(cells: readonly MonthCell[]): MonthCell[] {
  let last = cells.length
  while (last >= 7) {
    const week = cells.slice(last - 7, last)
    if (week.some((cell) => cell.inMonth)) break
    last -= 7
  }
  return cells.slice(0, last)
}

/** Monday-first month grid (up to 6×7), leading pads blank in UI, empty weeks trimmed. */
export function buildMonthGrid(now: Date): MonthCell[] {
  const year = now.getFullYear()
  const month = now.getMonth()
  const todayKey = `${year}-${month}-${now.getDate()}`
  const startPad = (new Date(year, month, 1).getDay() + 6) % 7
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const cells: MonthCell[] = []
  for (let i = 0; i < 42; i += 1) {
    const dayNum = i - startPad + 1
    const d = new Date(year, month, dayNum)
    const inMonth = dayNum >= 1 && dayNum <= daysInMonth
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
    cells.push({
      key: `${i}-${key}`,
      day: d.getDate(),
      inMonth,
      isToday: inMonth && key === todayKey,
      title: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
    })
  }
  return trimTrailingEmptyWeeks(cells)
}

const HERO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * Parse `YYYY-MM-DD` (e.g. `?xrkHeroDay=`) into a noon-local Date for preview.
 * @param raw - query value; empty / malformed → undefined.
 */
export function parseHeroDayParam(raw: string | null | undefined): Date | undefined {
  const text = raw?.trim()
  if (!text) return undefined
  const match = HERO_DAY_RE.exec(text)
  if (!match) return undefined
  const stamp = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0)
  return Number.isNaN(stamp.getTime()) ? undefined : stamp
}

/** Read `?xrkHeroDay=` from the current location (browser only). */
export function heroDayFromSearch(search = typeof window === 'undefined' ? '' : window.location.search): Date | undefined {
  if (!search) return undefined
  return parseHeroDayParam(new URLSearchParams(search).get('xrkHeroDay'))
}
