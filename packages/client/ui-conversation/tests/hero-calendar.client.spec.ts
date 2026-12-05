// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  buildMonthGrid,
  parseHeroDayParam,
  solarTermKeyOf,
  termLocaleKey,
  trimTrailingEmptyWeeks,
} from '../src/client/skeleton/hero-calendar-model.ts'

describe('solarTermKeyOf', () => {
  it('resolves 小雪 before 大雪 in early December', () => {
    expect(solarTermKeyOf(new Date(2026, 11, 4))).toBe('xiaoxue')
  })

  it('flips to 大雪 on/after the approximate start', () => {
    expect(solarTermKeyOf(new Date(2026, 11, 6))).toBe('daxue')
  })

  it('wraps to 冬至 late December then 小寒 in January', () => {
    expect(solarTermKeyOf(new Date(2026, 11, 22))).toBe('dongzhi')
    expect(solarTermKeyOf(new Date(2027, 0, 6))).toBe('xiaohan')
  })
})

describe('termLocaleKey', () => {
  it('maps a term key to the locale path', () => {
    expect(termLocaleKey('xiaoxue')).toBe('hero.term.xiaoxue')
  })
})

describe('parseHeroDayParam', () => {
  it('accepts YYYY-MM-DD and rejects junk', () => {
    const day = parseHeroDayParam('2026-12-05')
    expect(day?.getFullYear()).toBe(2026)
    expect(day?.getMonth()).toBe(11)
    expect(day?.getDate()).toBe(5)
    expect(parseHeroDayParam('')).toBeUndefined()
    expect(parseHeroDayParam('12/05/2026')).toBeUndefined()
  })
})

describe('buildMonthGrid', () => {
  it('builds a Monday-first plate with today marked and empty weeks trimmed', () => {
    // 2026-12-04 Friday → Dec 1 is Tuesday → one leading Mon pad.
    // Dec 31 is Thursday → week 6 is all January pads → trimmed away.
    const now = new Date(2026, 11, 4, 12, 0, 0)
    const cells = buildMonthGrid(now)
    expect(cells).toHaveLength(35)
    expect(cells[0]?.day).toBe(30) // Mon Nov 30 pad
    expect(cells[0]?.inMonth).toBe(false)
    expect(cells[1]?.day).toBe(1)
    expect(cells[1]?.inMonth).toBe(true)
    const today = cells.find((cell) => cell.isToday)
    expect(today?.day).toBe(4)
    expect(today?.inMonth).toBe(true)
    expect(cells.some((cell) => cell.inMonth && cell.day === 31)).toBe(true)
  })
})

describe('trimTrailingEmptyWeeks', () => {
  it('keeps a full sheet when every week has an in-month day', () => {
    const full = Array.from({ length: 42 }, (_, i) => ({
      key: String(i),
      day: (i % 28) + 1,
      inMonth: true,
      isToday: false,
      title: '',
    }))
    expect(trimTrailingEmptyWeeks(full)).toHaveLength(42)
  })

  it('drops a trailing all-pad week', () => {
    const cells = Array.from({ length: 42 }, (_, i) => ({
      key: String(i),
      day: 1,
      inMonth: i < 35,
      isToday: false,
      title: '',
    }))
    expect(trimTrailingEmptyWeeks(cells)).toHaveLength(35)
  })
})
