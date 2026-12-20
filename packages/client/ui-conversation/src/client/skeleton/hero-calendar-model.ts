/**
 * Pure month / 节气 model for the blank-draft hero calendar.
 * UI lives in HeroCalendar.tsx — keep this file free of React / CSS.
 *
 * 节气 starts are derived from apparent solar longitude (Meeus-style),
 * not a fixed month/day table — Gregorian dates shift ±1 day by year.
 * Civil boundaries use Asia/Shanghai (UTC+8, no DST), matching the
 * Chinese solar calendar used for display names.
 */

export type TermKey =
  | 'xiaohan' | 'dahan' | 'lichun' | 'yushui' | 'jingzhe' | 'chunfen'
  | 'qingming' | 'guyu' | 'lixia' | 'xiaoman' | 'mangzhong' | 'xiazhi'
  | 'xiaoshu' | 'dashu' | 'liqiu' | 'chushu' | 'bailu' | 'qiufen'
  | 'hanlu' | 'shuangjiang' | 'lidong' | 'xiaoxue' | 'daxue' | 'dongzhi'

/** 24 节气 in solar order from 小寒 (longitude 285°) through 冬至 (270°). */
export const TERM_KEYS = [
  'xiaohan', 'dahan', 'lichun', 'yushui', 'jingzhe', 'chunfen',
  'qingming', 'guyu', 'lixia', 'xiaoman', 'mangzhong', 'xiazhi',
  'xiaoshu', 'dashu', 'liqiu', 'chushu', 'bailu', 'qiufen',
  'hanlu', 'shuangjiang', 'lidong', 'xiaoxue', 'daxue', 'dongzhi',
] as const satisfies readonly TermKey[]

/** Rough Gregorian seeds (month 1–12, day) — search windows only, not truth. */
const TERM_SEED: readonly { readonly m: number; readonly d: number }[] = [
  { m: 1, d: 5 },
  { m: 1, d: 20 },
  { m: 2, d: 4 },
  { m: 2, d: 19 },
  { m: 3, d: 6 },
  { m: 3, d: 21 },
  { m: 4, d: 5 },
  { m: 4, d: 20 },
  { m: 5, d: 6 },
  { m: 5, d: 21 },
  { m: 6, d: 6 },
  { m: 6, d: 21 },
  { m: 7, d: 7 },
  { m: 7, d: 23 },
  { m: 8, d: 8 },
  { m: 8, d: 23 },
  { m: 9, d: 8 },
  { m: 9, d: 23 },
  { m: 10, d: 8 },
  { m: 10, d: 23 },
  { m: 11, d: 7 },
  { m: 11, d: 22 },
  { m: 12, d: 7 },
  { m: 12, d: 22 },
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

function deg2rad(deg: number): number {
  return (deg * Math.PI) / 180
}

/** Unix ms → Julian Day (UTC). */
function msToJulianDay(ms: number): number {
  return ms / 86_400_000 + 2_440_587.5
}

/**
 * Apparent geocentric solar longitude (degrees, 0–360).
 * Meeus-style low-order series — day-level accurate across 1900–2100.
 */
function sunLongitudeDeg(jd: number): number {
  const T = (jd - 2_451_545.0) / 36_525
  const L0 = 280.46646 + 36_000.76983 * T + 0.0003032 * T * T
  const M = 357.52911 + 35_999.05029 * T - 0.0001537 * T * T
  const Mr = deg2rad(M)
  const C =
    (1.914602 - 0.004817 * T - 0.000014 * T * T) * Math.sin(Mr)
    + (0.019993 - 0.000101 * T) * Math.sin(2 * Mr)
    + 0.000289 * Math.sin(3 * Mr)
  const omega = 125.04 - 1934.136 * T
  const lambda = L0 + C - 0.00569 - 0.00478 * Math.sin(deg2rad(omega))
  return ((lambda % 360) + 360) % 360
}

/** Signed degrees from `b` to `a` in (-180, 180]. */
function angleDiffDeg(a: number, b: number): number {
  return ((a - b + 540) % 360) - 180
}

/** YYYYMMDD stamp in a fixed calendar (monthIndex 0–11). */
export function civilDayStamp(year: number, monthIndex: number, day: number): number {
  return year * 10_000 + (monthIndex + 1) * 100 + day
}

/** Asia/Shanghai civil day for an instant (UTC+8 year-round). */
function shanghaiDayStamp(ms: number): number {
  const shifted = new Date(ms + 8 * 3_600_000)
  return civilDayStamp(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
  )
}

/**
 * UTC instant when apparent solar longitude hits the 节气 (index 0=小寒).
 * Binary-searches a ±3 day window around the month/day seed.
 */
export function solarTermStartMs(year: number, termIndex: number): number {
  if (termIndex < 0 || termIndex > 23) {
    throw new RangeError(`termIndex out of range: ${termIndex}`)
  }
  const targetLon = (285 + termIndex * 15) % 360
  const seed = TERM_SEED[termIndex]!
  let lo = Date.UTC(year, seed.m - 1, seed.d - 3)
  let hi = Date.UTC(year, seed.m - 1, seed.d + 3)
  for (let i = 0; i < 48; i += 1) {
    const mid = (lo + hi) / 2
    const lon = sunLongitudeDeg(msToJulianDay(mid))
    if (angleDiffDeg(lon, targetLon) < 0) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

/** Shanghai civil YYYYMMDD when 节气 `termIndex` begins in `year`. */
export function solarTermStartDayStamp(year: number, termIndex: number): number {
  return shanghaiDayStamp(solarTermStartMs(year, termIndex))
}

const termStampCache = new Map<number, readonly number[]>()

function termStampsForYear(year: number): readonly number[] {
  const hit = termStampCache.get(year)
  if (hit) return hit
  const stamps = TERM_KEYS.map((_, i) => solarTermStartDayStamp(year, i))
  termStampCache.set(year, stamps)
  return stamps
}

/**
 * Solar-term key whose Shanghai start is on or before the civil day of `date`.
 * Uses `date`'s Y/M/D fields (hero clock / `?xrkHeroDay=`), not wall-clock TZ.
 */
export function solarTermKeyOf(date: Date): TermKey {
  const year = date.getFullYear()
  const stamp = civilDayStamp(year, date.getMonth(), date.getDate())
  const stamps = termStampsForYear(year)
  // Jan 1 … day before 小寒 → still 冬至 of the previous solar cycle.
  if (stamp < stamps[0]!) return 'dongzhi'
  let current: TermKey = TERM_KEYS[0]!
  for (let i = 0; i < 24; i += 1) {
    if (stamps[i]! <= stamp) current = TERM_KEYS[i]!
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
