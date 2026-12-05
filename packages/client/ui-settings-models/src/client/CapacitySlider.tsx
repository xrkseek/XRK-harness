/**
 * Token-capacity control — filled track + live K/M readout + precise text
 * field (Qoder-like “滑动变阻器”). Shared by context window, output cap, and
 * soft-budget fields. Drag for feel; type for exact values; click a tick to jump.
 */

import type { CSSProperties, ReactNode } from 'react'
import { formatCapacity, parseCapacity } from './DeepSeekModelsEditor.tsx'
import styles from './ModelsSection.module.css'

/** Slider span — matches common gateway catalogs (up to 1M). */
export const CAPACITY_SLIDER_MAX = 1_000_000

/** Default tick marks under the track (Qoder-style 200K / 400K / 1M). */
export const CAPACITY_SLIDER_MARKS = [
  { value: 200_000, label: '200K' },
  { value: 400_000, label: '400K' },
  { value: 1_000_000, label: '1M' },
] as const

/** Output-cap scale — 1M ticks are noise for a 32K–128K field. */
export const CAPACITY_OUTPUT_MAX = 128_000
export const CAPACITY_OUTPUT_MARKS = [
  { value: 8_000, label: '8K' },
  { value: 32_000, label: '32K' },
  { value: 128_000, label: '128K' },
] as const

/** Soft-budget keep/buffer — small absolute tokens, not context-window scale. */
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

export type CapacitySliderProps = {
  readonly label: string
  readonly ariaLabel: string
  /** Stored token count, or empty when inheriting the provider default. */
  readonly text: string
  readonly placeholder?: string
  readonly disabled?: boolean
  readonly max?: number
  /** Tick marks; defaults to {@link CAPACITY_SLIDER_MARKS} clipped to `max`. */
  readonly marks?: readonly CapacityMark[]
  /** Range step; defaults from max (coarser on larger spans). */
  readonly step?: number
  readonly onTextChange: (text: string) => void
  /** Settle the precise field (drop the mid-type buffer) after blur. */
  readonly onTextBlur?: () => void
}

/** Marks that fit under `max` (always includes the rightmost end when useful). */
function marksForMax(
  max: number,
  marks: readonly CapacityMark[],
): readonly CapacityMark[] {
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

function defaultStep(max: number): number {
  if (max <= 64_000) return 1_000
  if (max <= 256_000) return 2_000
  return 4_000
}

/**
 * Dual control: drag for feel, type for exact values (incl. blank = inherit).
 */
export function CapacitySlider(props: CapacitySliderProps): ReactNode {
  const max = props.max ?? CAPACITY_SLIDER_MAX
  const marks = marksForMax(max, props.marks ?? CAPACITY_SLIDER_MARKS)
  const step = props.step ?? defaultStep(max)
  const parsed = parseCapacity(props.text)
  const hasValue = typeof parsed === 'number' && Number.isFinite(parsed) && parsed > 0
  const sliderValue = hasValue ? Math.min(max, Math.max(0, parsed)) : 0
  const pct = max > 0 ? (sliderValue / max) * 100 : 0
  // Empty head shows an em dash — never the field placeholder (that looked
  // like a committed value when the accent readout echoed "256K").
  const readout = hasValue ? formatCapacity(parsed) : '—'

  const commit = (next: number): void => {
    if (!Number.isFinite(next) || next <= 0) {
      props.onTextChange('')
      return
    }
    props.onTextChange(formatCapacity(Math.round(Math.min(max, next))))
  }

  return (
    <div
      className={styles['capacitySlider']}
      style={{ '--capacity-pct': `${pct}%` } as CSSProperties}
    >
      <div className={styles['capacitySliderHead']}>
        <span className={styles['modelFieldLabel']}>{props.label}</span>
        <span
          className={styles['capacitySliderValue']}
          data-empty={!hasValue ? '' : undefined}
        >
          {readout}
        </span>
      </div>
      <input
        className={styles['capacityRange']}
        type="range"
        min={0}
        max={max}
        step={step}
        value={sliderValue}
        aria-label={`${props.ariaLabel} slider`}
        aria-valuetext={hasValue ? readout : 'unset'}
        disabled={props.disabled}
        onChange={(event) => { commit(Number(event.target.value)) }}
      />
      <div className={styles['capacityMarks']} aria-hidden={props.disabled ? true : undefined}>
        {marks.map((mark) => {
          const left = `${(mark.value / max) * 100}%`
          const active = hasValue && sliderValue >= mark.value
          return (
            <button
              key={mark.value}
              type="button"
              className={styles['capacityMark']}
              style={{ left }}
              data-active={active ? '' : undefined}
              disabled={props.disabled}
              tabIndex={props.disabled ? -1 : 0}
              aria-label={`${props.ariaLabel} ${mark.label}`}
              onClick={() => { commit(mark.value) }}
            >
              {mark.label}
            </button>
          )
        })}
      </div>
      <input
        className={`${styles['input']} ${styles['capacityExact']}`}
        type="text"
        inputMode="numeric"
        value={props.text}
        placeholder={props.placeholder}
        aria-label={props.ariaLabel}
        disabled={props.disabled}
        onChange={(event) => { props.onTextChange(event.target.value) }}
        onBlur={() => { props.onTextBlur?.() }}
      />
    </div>
  )
}
