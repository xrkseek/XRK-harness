/**
 * Token-capacity control: dense B2B field (rail + exact input + preset jumps).
 * Shared by context window, output cap, and soft-budget fields.
 *
 * The native `<input type="range">` uses a fixed 0…{@IL_UNITS span instead of
 * raw token counts. Large max values (1M) make some WebKit / Android WebView
 * builds park the thumb at 0 while the exact field still shows the true count.
 */

import type { CSSProperties, ReactNode } from 'react'
import { formatCapacity, parseCapacity } from './capacity-format.ts'
import {
  CAPACITY_SLIDER_MARKS,
  CAPACITY_SLIDER_MAX,
  defaultCapacityStep,
  marksForMax,
  resolveCapacityRailMax,
  type CapacityMark,
} from './capacity-scale.ts'
import styles from './ModelsSection.module.css'

export {
  CAPACITY_OUTPUT_MARKS,
  CAPACITY_OUTPUT_MAX,
  CAPACITY_SLIDER_MARKS,
  CAPACITY_SLIDER_MAX,
  CAPACITY_SOFT_SMALL_MARKS,
  CAPACITY_SOFT_SMALL_MAX,
  capacityOutputScale,
  defaultCapacityStep,
  marksForMax,
  resolveCapacityRailMax,
  type CapacityMark,
} from './capacity-scale.ts'

/** Fixed DOM range span — keeps thumb math out of the million-token domain. */
export const CAPACITY_RAIL_UNITS = 1000

export type CapacitySliderProps = {
  readonly label: string
  readonly ariaLabel: string
  /** Stored token count, or empty when inheriting the provider default. */
  readonly text: string
  readonly placeholder?: string
  readonly disabled?: boolean
  readonly max?: number
  /** Presets; defaults to {@link CAPACITY_SLIDER_MARKS} clipped to `max`. */
  readonly marks?: readonly CapacityMark[]
  /** Range step; defaults from max (coarser on larger spans). */
  readonly step?: number
  readonly onTextChange: (text: string) => void
  /** Settle the precise field (drop the mid-type buffer) after blur. */
  readonly onTextBlur?: () => void
}

/** Map a token count onto the fixed unit rail. */
export function tokensToRailUnits(tokens: number, maxTokens: number): number {
  if (!(maxTokens > 0) || !(tokens > 0)) return 0
  return Math.min(
    CAPACITY_RAIL_UNITS,
    Math.max(0, Math.round((tokens / maxTokens) * CAPACITY_RAIL_UNITS)),
  )
}

/** Map a unit-rail position back to tokens (snapped to `step`). */
export function railUnitsToTokens(
  units: number,
  maxTokens: number,
  step: number,
): number {
  if (!(maxTokens > 0) || !(units > 0)) return 0
  const raw = (units / CAPACITY_RAIL_UNITS) * maxTokens
  const stride = step > 0 ? step : 1
  return Math.min(maxTokens, Math.max(stride, Math.round(raw / stride) * stride))
}

/**
 * Dual control: drag for feel, type for exact values (incl. blank = inherit).
 */
export function CapacitySlider(props: CapacitySliderProps): ReactNode {
  const parsed = parseCapacity(props.text)
  const hasValue = typeof parsed === 'number' && Number.isFinite(parsed) && parsed > 0
  const committed = hasValue ? parsed : undefined
  const max = resolveCapacityRailMax(props.max, committed)
  const marks = marksForMax(max, props.marks ?? CAPACITY_SLIDER_MARKS)
  const step = props.step ?? defaultCapacityStep(max)
  const sliderValue = committed === undefined ? 0 : Math.min(max, Math.max(0, committed))
  const railMax = max > 0 ? max : CAPACITY_SLIDER_MAX
  const railValue = tokensToRailUnits(sliderValue, railMax)
  const pct = CAPACITY_RAIL_UNITS > 0 ? (railValue / CAPACITY_RAIL_UNITS) * 100 : 0
  const valuetext = committed === undefined ? 'unset' : formatCapacity(committed)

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
      data-has-value={hasValue ? '' : undefined}
    >
      <span className={styles['modelFieldLabel']}>{props.label}</span>
      <div className={styles['capacityRow']}>
        <div className={styles['capacityRail']}>
          <input
            className={styles['capacityRange']}
            type="range"
            min={0}
            max={CAPACITY_RAIL_UNITS}
            step={1}
            value={railValue}
            aria-label={`${props.ariaLabel} slider`}
            aria-valuetext={valuetext}
            disabled={props.disabled}
            onChange={(event) => {
              commit(railUnitsToTokens(Number(event.target.value), railMax, step))
            }}
          />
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
      <div
        className={styles['capacityPresets']}
        role="group"
        aria-label={`${props.ariaLabel} presets`}
      >
        {marks.map((mark) => {
          const active = committed !== undefined && sliderValue === mark.value
          return (
            <button
              key={mark.value}
              type="button"
              className={styles['capacityMark']}
              data-active={active ? '' : undefined}
              disabled={props.disabled}
              aria-label={`${props.ariaLabel} ${mark.label}`}
              aria-pressed={active}
              onClick={() => { commit(mark.value) }}
            >
              {mark.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}
