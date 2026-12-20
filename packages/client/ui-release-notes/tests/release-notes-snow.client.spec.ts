// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { isYuletideSeason } from '../src/client/release-notes-snow.tsx'

describe('isYuletideSeason', () => {
  it('includes December and early January only', () => {
    expect(isYuletideSeason(new Date(2026, 11, 1))).toBe(true)
    expect(isYuletideSeason(new Date(2026, 11, 25))).toBe(true)
    expect(isYuletideSeason(new Date(2027, 0, 6))).toBe(true)
    expect(isYuletideSeason(new Date(2027, 0, 7))).toBe(false)
    expect(isYuletideSeason(new Date(2026, 10, 30))).toBe(false)
    expect(isYuletideSeason(new Date(2026, 1, 14))).toBe(false)
  })
})
