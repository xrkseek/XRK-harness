import { describe, expect, it } from 'vitest'
import {
  PLATFORM_SOFT_BUDGET_DEFAULT_CAP_TOKENS,
  deriveAutoCompactMaxTokens,
  derivePlatformSoftBudgetMaxTokens,
  softBudgetAfterContextWindowChange,
} from '../src/client/soft-budget-window-link.ts'

describe('deriveAutoCompactMaxTokens', () => {
  it('returns uncapped floor(window × 0.9) — Codex runtime line', () => {
    expect(deriveAutoCompactMaxTokens(256_000)).toBe(230_400)
    expect(deriveAutoCompactMaxTokens(200_000)).toBe(180_000)
    expect(deriveAutoCompactMaxTokens(1_000_000)).toBe(900_000)
  })

  it('returns undefined below the Codex floor', () => {
    expect(deriveAutoCompactMaxTokens(7_999)).toBeUndefined()
    expect(deriveAutoCompactMaxTokens(undefined)).toBeUndefined()
  })
})

describe('derivePlatformSoftBudgetMaxTokens', () => {
  it('uses 90% when under the 350k default cap', () => {
    expect(derivePlatformSoftBudgetMaxTokens(256_000)).toBe(230_400)
    expect(derivePlatformSoftBudgetMaxTokens(200_000)).toBe(180_000)
  })

  it('caps a 1M window default fill at 350k (not 900k)', () => {
    expect(derivePlatformSoftBudgetMaxTokens(1_000_000)).toBe(
      PLATFORM_SOFT_BUDGET_DEFAULT_CAP_TOKENS,
    )
    expect(derivePlatformSoftBudgetMaxTokens(1_000_000)).toBe(350_000)
  })
})

describe('softBudgetAfterContextWindowChange', () => {
  it('fills blank soft with the platform default', () => {
    expect(
      softBudgetAfterContextWindowChange({
        nextWindow: 1_000_000,
        softBudgetMaxTokens: undefined,
      }),
    ).toBe(350_000)
    expect(
      softBudgetAfterContextWindowChange({
        nextWindow: 256_000,
        softBudgetMaxTokens: undefined,
      }),
    ).toBe(230_400)
  })

  it('keeps a stricter hand-tune when the window grows (Codex earlier-only)', () => {
    expect(
      softBudgetAfterContextWindowChange({
        nextWindow: 1_000_000,
        softBudgetMaxTokens: 100_000,
      }),
    ).toBe(100_000)
  })

  it('clamps a loose soft down when the window shrinks', () => {
    expect(
      softBudgetAfterContextWindowChange({
        nextWindow: 128_000,
        softBudgetMaxTokens: 500_000,
      }),
    ).toBe(115_200)
  })
})
