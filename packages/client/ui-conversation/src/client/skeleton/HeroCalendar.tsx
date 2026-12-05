/**
 * Blank-draft hero calendar: classic Monday-first month grid.
 * Composer tucks the last week with a light fade.
 */

import { useMemo, useState, useEffect, type ReactNode } from 'react'
import type { ConversationSlotProps } from '../contract/slots.ts'
import css from './HeroCalendar.module.css'

type HeroTranslate = ConversationSlotProps['t']
type TermKey =
  | 'xiaohan' | 'dahan' | 'lichun' | 'yushui' | 'jingzhe' | 'chunfen'
  | 'qingming' | 'guyu' | 'lixia' | 'xiaoman' | 'mangzhong' | 'xiazhi'
  | 'xiaoshu' | 'dashu' | 'liqiu' | 'chushu' | 'bailu' | 'qiufen'
  | 'hanlu' | 'shuangjiang' | 'lidong' | 'xiaoxue' | 'daxue' | 'dongzhi'

/** Approximate Gregorian starts (month 1–12, day) for the 24 节气 — northern. */
const SOLAR_TERMS: readonly { m: number; d: number; key: TermKey }[] = [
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

const TERM_LOCALE: Record<TermKey, `hero.term.${TermKey}`> = {
  xiaohan: 'hero.term.xiaohan',
  dahan: 'hero.term.dahan',
  lichun: 'hero.term.lichun',
  yushui: 'hero.term.yushui',
  jingzhe: 'hero.term.jingzhe',
  chunfen: 'hero.term.chunfen',
  qingming: 'hero.term.qingming',
  guyu: 'hero.term.guyu',
  lixia: 'hero.term.lixia',
  xiaoman: 'hero.term.xiaoman',
  mangzhong: 'hero.term.mangzhong',
  xiazhi: 'hero.term.xiazhi',
  xiaoshu: 'hero.term.xiaoshu',
  dashu: 'hero.term.dashu',
  liqiu: 'hero.term.liqiu',
  chushu: 'hero.term.chushu',
  bailu: 'hero.term.bailu',
  qiufen: 'hero.term.qiufen',
  hanlu: 'hero.term.hanlu',
  shuangjiang: 'hero.term.shuangjiang',
  lidong: 'hero.term.lidong',
  xiaoxue: 'hero.term.xiaoxue',
  daxue: 'hero.term.daxue',
  dongzhi: 'hero.term.dongzhi',
}

const WEEKDAY_KEYS = [
  'hero.calendar.weekday.mon',
  'hero.calendar.weekday.tue',
  'hero.calendar.weekday.wed',
  'hero.calendar.weekday.thu',
  'hero.calendar.weekday.fri',
  'hero.calendar.weekday.sat',
  'hero.calendar.weekday.sun',
] as const

const MONTH_KEYS = [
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

export type MonthCell = {
  key: string
  day: number
  inMonth: boolean
  isToday: boolean
  title: string
}

/** Monday-first month grid (6×7), including leading/trailing out-of-month days. */
export function buildMonthGrid(now: Date): MonthCell[] {
  const year = now.getFullYear()
  const month = now.getMonth()
  const todayKey = `${year}-${month}-${now.getDate()}`
  const first = new Date(year, month, 1)
  const startPad = (first.getDay() + 6) % 7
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
  return cells
}

/** Optional `?xrkHeroDay=YYYY-MM-DD` overrides the hero clock (design preview). */
function heroDayFromSearch(): Date | undefined {
  if (typeof window === 'undefined') return undefined
  const raw = new URLSearchParams(window.location.search).get('xrkHeroDay')?.trim()
  if (!raw) return undefined
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw)
  if (!match) return undefined
  const stamp = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0)
  return Number.isNaN(stamp.getTime()) ? undefined : stamp
}

export function HeroCalendar({ t, now }: {
  t: HeroTranslate
  /** Clock injection for tests; defaults to wall now. */
  now?: Date
}): ReactNode {
  const [tick, setTick] = useState(() => now ?? heroDayFromSearch() ?? new Date())
  useEffect(() => {
    if (now !== undefined) {
      setTick(now)
      return
    }
    const preview = heroDayFromSearch()
    if (preview !== undefined) {
      setTick(preview)
      return
    }
    const refresh = (): void => { setTick(new Date()) }
    refresh()
    const id = window.setInterval(refresh, 60_000)
    return () => { window.clearInterval(id) }
  }, [now])

  const termName = t(TERM_LOCALE[solarTermKeyOf(tick)])
  const monthTitle = t(MONTH_KEYS[tick.getMonth()]!)
  const year = tick.getFullYear()
  const cells = useMemo(() => buildMonthGrid(tick), [tick])

  return (
    <section
      className={css.root}
      aria-label={t('hero.calendar.label')}
      data-hero-calendar=""
    >
      <header className={css.head}>
        <span className={css.month}>{monthTitle}</span>
        <span className={css.meta}>
          <span className={css.year}>{year}</span>
          <span className={css.dot} aria-hidden="true">·</span>
          <span className={css.term}>{termName}</span>
        </span>
      </header>

      <div className={css.weekdays} aria-hidden="true">
        {WEEKDAY_KEYS.map((key) => (
          <span key={key} className={css.weekday}>{t(key)}</span>
        ))}
      </div>

      <div className={css.grid} role="grid" aria-label={t('hero.calendar.label')}>
        {cells.map((cell, index) => {
          const fromEnd = cells.length - index
          const fade = fromEnd <= 7
            ? css.cellLastRow
            : fromEnd <= 14
              ? css.cellNearEnd
              : ''
          const tone = cell.isToday
            ? css.cellToday
            : cell.inMonth
              ? css.cellMonth
              : css.cellMuted
          return (
            <span
              key={cell.key}
              role="gridcell"
              className={`${css.cell} ${tone}${fade ? ` ${fade}` : ''}`}
              title={cell.title}
              aria-current={cell.isToday ? 'date' : undefined}
            >
              {cell.day}
            </span>
          )
        })}
      </div>
    </section>
  )
}
