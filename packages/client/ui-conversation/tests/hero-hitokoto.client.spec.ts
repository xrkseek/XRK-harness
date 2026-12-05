// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  dayOfYearIndex,
  hitokotoLineFor,
  hitokotoPool,
} from '../src/client/skeleton/hero-hitokoto-model.ts'

describe('hitokotoPool', () => {
  it('is a multi-line English-only day pool', () => {
    const pool = hitokotoPool()
    expect(pool.length).toBeGreaterThan(8)
    expect(new Set(pool).size).toBe(pool.length)
    for (const line of pool) {
      expect(line).toMatch(/[A-Za-z]/)
      expect(line).not.toMatch(/[\u4e00-\u9fff\u3040-\u30ff]/)
    }
  })
})

describe('dayOfYearIndex', () => {
  it('is stable for the same civil day and wraps the pool', () => {
    const size = hitokotoPool().length
    const a = dayOfYearIndex(new Date(2026, 11, 5, 9, 0, 0), size)
    const b = dayOfYearIndex(new Date(2026, 11, 5, 21, 0, 0), size)
    expect(a).toBe(b)
    expect(a).toBeGreaterThanOrEqual(0)
    expect(a).toBeLessThan(size)
  })

  it('spreads consecutive days across different slots', () => {
    const size = hitokotoPool().length
    const idxs = [0, 1, 2, 3, 4].map((offset) =>
      dayOfYearIndex(new Date(2026, 11, 5 + offset), size))
    expect(new Set(idxs).size).toBeGreaterThan(1)
  })
})

describe('hitokotoLineFor', () => {
  it('returns a non-empty English line for the day', () => {
    const day = new Date(2026, 11, 5)
    const line = hitokotoLineFor(day)
    expect(line.length).toBeGreaterThan(0)
    expect(line).toMatch(/[A-Za-z]/)
    expect(hitokotoLineFor(day)).toBe(line)
  })
})
