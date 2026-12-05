import { describe, expect, it } from 'vitest'
import { formatCapacity, parseCapacity } from '../src/client/capacity-format.ts'
import {
  CAPACITY_OUTPUT_MARKS,
  CAPACITY_OUTPUT_MAX,
  CAPACITY_SLIDER_MARKS,
  capacityOutputScale,
  defaultCapacityStep,
  marksForMax,
  resolveCapacityRailMax,
} from '../src/client/capacity-scale.ts'

describe('capacity-format', () => {
  it('parses blank as inherit and rejects junk', () => {
    expect(parseCapacity('')).toBeUndefined()
    expect(parseCapacity('  ')).toBeUndefined()
    expect(parseCapacity('abc')).toBeNaN()
  })

  it('round-trips decimal K/M spellings', () => {
    expect(parseCapacity('384K')).toBe(384_000)
    expect(formatCapacity(384_000)).toBe('384K')
    expect(formatCapacity(parseCapacity('1M') as number)).toBe('1M')
  })
})

describe('capacity-scale', () => {
  it('lifts the output rail past the old 128K ceiling', () => {
    expect(CAPACITY_OUTPUT_MAX).toBeGreaterThanOrEqual(384_000)
    const scale = capacityOutputScale(384_000)
    expect(scale.max).toBe(CAPACITY_OUTPUT_MAX)
    expect(scale.marks.map((mark) => mark.value)).toContain(384_000)
    expect(scale.marks.map((mark) => mark.value)).toContain(CAPACITY_OUTPUT_MAX)
  })

  it('extends output marks when a provider ceiling exceeds the base span', () => {
    const scale = capacityOutputScale(1_000_000)
    expect(scale.max).toBe(1_000_000)
    expect(scale.marks.at(-1)).toEqual({ value: 1_000_000, label: '1M' })
  })

  it('clips presets to the rail and appends the end when far past the last tick', () => {
    // 40K is under 32K×1.5, so no synthetic end mark.
    expect(marksForMax(40_000, CAPACITY_OUTPUT_MARKS).map((mark) => mark.label))
      .toEqual(['32K'])
    expect(marksForMax(200_000, CAPACITY_OUTPUT_MARKS).map((mark) => mark.label))
      .toEqual(['32K', '128K', '200K'])
    expect(marksForMax(0, CAPACITY_SLIDER_MARKS)).toEqual([])
  })

  it('never lets a committed value sit past the rail end', () => {
    expect(resolveCapacityRailMax(128_000, 384_000)).toBe(384_000)
    expect(resolveCapacityRailMax(undefined, undefined)).toBe(1_000_000)
    expect(resolveCapacityRailMax(512_000, Number.NaN)).toBe(512_000)
  })

  it('uses coarser drag steps on longer spans', () => {
    expect(defaultCapacityStep(32_000)).toBe(1_000)
    expect(defaultCapacityStep(128_000)).toBe(2_000)
    expect(defaultCapacityStep(512_000)).toBe(4_000)
  })
})
