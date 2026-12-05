/**
 * Capacity slider scales: max spans, preset marks, and pure rail math.
 * No React; safe to unit-test without mounting the field.
 */

import { formatCapacity } from './capacity-format.ts'

/** Slider span: matches common gateway catalogs (up to 1M). */
export const CAPACITY_SLIDER_MAX = 1_000_000

/** Default presets under the context-window rail. */
export const CAPACITY_SLIDER_MARKS = [
  { value: 200_000, label: '200K' },
  { value: 400_000, label: '400K' },
  { value: 1_000_000, label: '1M' },
] as const

/**
 * Output-cap scale: covers long-output catalogs (DeepSeek defaults at 384K).
 * Prefer this over the 1M context ticks so the rail stays readable.
 */
export const CAPACITY_OUTPUT_MAX = 512_000
export const CAPACITY_OUTPUT_MARKS = [
  { value: 32_000, label: '32K' },
  { value: 128_000, label: '128K' },
  { value: 384_000, label: '384K' },
  { value: 512_000, label: '512K' },
] as const

/** Soft-budget keep/buffer: small absolute tokens, not context-window scale. */
export const CAPACITY_SOFT_SMALL_MAX = 64_000
export const CAPACITY_SOFT_SMALL_MARKS = [
  { value: 4_000, label: '4K' },
  { value: 16_000, label: '16K' },
  { value: 64_000, label: '64K' },
] as const

export type CapacityMark = {
  readonly value: number
  readonly label: string
}

/**
 * Marks that fit under `max` (always includes the rightmost end when useful).
 * @param max - rail end.
 * @param marks - candidate presets.
 */
export function marksForMax(
  max: number,
  marks: readonly CapacityMark[],
): readonly CapacityMark[] {
  if (!(max > 0) || !Number.isFinite(max)) {
    return []
  }
  const fitted = marks.filter((mark) => mark.value > 0 && mark.value <= max)
  if (fitted.length === 0) {
    return [{ value: max, label: formatCapacity(max) }]
  }
  const last = fitted[fitted.length - 1]
  if (last !== undefined && last.value < max && max >= last.value * 1.5) {
    return [...fitted, { value: max, label: formatCapacity(max) }]
  }
  return fitted
}

/**
 * Coarser steps on longer spans so dragging stays usable.
 * @param max - rail end.
 */
export function defaultCapacityStep(max: number): number {
  if (max <= 64_000) return 1_000
  if (max <= 256_000) return 2_000
  return 4_000
}

/**
 * Rail end: never shorter than a committed value (avoids thumb pinned at 100%
 * while the exact field shows a larger count).
 * @param requestedMax - caller scale (or default context span).
 * @param committed - parsed field count when set.
 */
export function resolveCapacityRailMax(
  requestedMax: number | undefined,
  committed: number | undefined,
): number {
  const base = requestedMax ?? CAPACITY_SLIDER_MAX
  const lift = typeof committed === 'number'
    && Number.isFinite(committed)
    && committed > 0
    ? committed
    : 0
  return Math.max(base, lift)
}

/** Output slider max/marks, lifted when a provider default exceeds the base span. */
export function capacityOutputScale(ceiling?: number): {
  readonly max: number
  readonly marks: readonly CapacityMark[]
} {
  const max = Math.max(
    CAPACITY_OUTPUT_MAX,
    typeof ceiling === 'number' && Number.isFinite(ceiling) ? ceiling : 0,
  )
  return { max, marks: marksForMax(max, CAPACITY_OUTPUT_MARKS) }
}
