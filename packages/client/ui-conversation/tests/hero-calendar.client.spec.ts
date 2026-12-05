// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { buildMonthGrid, solarTermKeyOf } from '../src/client/skeleton/HeroCalendar.tsx'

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

describe('buildMonthGrid', () => {
  it('builds a Monday-first 6×7 sheet with today marked', () => {
    // 2026-12-04 Friday → Dec 1 is Tuesday → one leading Mon pad.
    const now = new Date(2026, 11, 4, 12, 0, 0)
    const cells = buildMonthGrid(now)
    expect(cells).toHaveLength(42)
    expect(cells[0]?.day).toBe(30) // Mon Nov 30 pad
    expect(cells[0]?.inMonth).toBe(false)
    expect(cells[1]?.day).toBe(1)
    expect(cells[1]?.inMonth).toBe(true)
    const today = cells.find((cell) => cell.isToday)
    expect(today?.day).toBe(4)
    expect(today?.inMonth).toBe(true)
  })
})
