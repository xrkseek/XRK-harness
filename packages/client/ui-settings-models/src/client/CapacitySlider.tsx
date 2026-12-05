/**
 * Token-capacity control: dense B2B field (rail + exact input + preset jumps).
 * Shared by context window, output cap, and soft-budget fields.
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
  const pct = max > 0 ? (sliderValue / max) * 100 : 0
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
            max={max > 0 ? max : CAPACITY_SLIDER_MAX}
            step={step}
            value={sliderValue}
            aria-label={`${props.ariaLabel} slider`}
            aria-valuetext={valuetext}
            disabled={props.disabled}
            onChange={(event) => { commit(Number(event.target.value)) }}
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
