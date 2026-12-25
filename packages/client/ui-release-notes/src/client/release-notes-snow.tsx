/**
 * Quiet yuletide dust for the release-notes dialog.
 * Soft dots only — no cartoon flakes, no sound, no full-screen takeover.
 * Honors prefers-reduced-motion; season window is Dec 1 … Jan 6 (local).
 *
 * Paint box is absolute over `.notesShell` (see `.snow` in
 * ReleaseNotesButton.module.css). Do not use sticky + near-viewport height —
 * that reserved the scrollport and clipped the pinned / newest rows.
 */
import type { ReactNode } from 'react'
import css from './ReleaseNotesButton.module.css'

/** Dec 1 through Jan 6 inclusive (local calendar). */
export function isYuletideSeason(now: Date = new Date()): boolean {
  const month = now.getMonth()
  const day = now.getDate()
  return month === 11 || (month === 0 && day <= 6)
}

/** Deterministic flake recipe — layout stays stable across opens. */
const FLAKES: readonly {
  readonly x: string
  readonly size: string
  readonly dur: string
  readonly delay: string
  readonly drift: string
  readonly opacity: string
  readonly blur: string
}[] = [
  { x: '8%', size: '3px', dur: '18s', delay: '0s', drift: '12px', opacity: '0.42', blur: '0.2px' },
  { x: '18%', size: '4px', dur: '22s', delay: '-4s', drift: '-18px', opacity: '0.34', blur: '0.35px' },
  { x: '29%', size: '3px', dur: '20s', delay: '-9s', drift: '8px', opacity: '0.48', blur: '0.15px' },
  { x: '41%', size: '5px', dur: '26s', delay: '-2s', drift: '-10px', opacity: '0.28', blur: '0.55px' },
  { x: '52%', size: '3px', dur: '19s', delay: '-12s', drift: '16px', opacity: '0.4', blur: '0.2px' },
  { x: '63%', size: '4px', dur: '24s', delay: '-6s', drift: '-14px', opacity: '0.32', blur: '0.4px' },
  { x: '74%', size: '3px', dur: '21s', delay: '-15s', drift: '6px', opacity: '0.45', blur: '0.15px' },
  { x: '84%', size: '4px', dur: '27s', delay: '-1s', drift: '-20px', opacity: '0.26', blur: '0.5px' },
  { x: '93%', size: '3px', dur: '17s', delay: '-8s', drift: '10px', opacity: '0.38', blur: '0.2px' },
  { x: '36%', size: '3px', dur: '23s', delay: '-11s', drift: '-8px', opacity: '0.34', blur: '0.25px' },
  { x: '57%', size: '3px', dur: '25s', delay: '-3s', drift: '14px', opacity: '0.3', blur: '0.3px' },
  { x: '12%', size: '5px', dur: '28s', delay: '-14s', drift: '-6px', opacity: '0.22', blur: '0.65px' },
]

/**
 * Atmospheric snow layer for the notes dialog body.
 * Returns null outside yuletide or when motion is reduced.
 */
export function ReleaseNotesSnow(): ReactNode {
  if (typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return null
  }
  if (!isYuletideSeason()) return null

  return (
    <div className={css.snow} aria-hidden>
      <div className={css.snowStage}>
        {FLAKES.map((flake, index) => (
          <span
            key={index}
            className={css.snowFlake}
            style={{
              ['--snow-x' as string]: flake.x,
              ['--snow-size' as string]: flake.size,
              ['--snow-dur' as string]: flake.dur,
              ['--snow-delay' as string]: flake.delay,
              ['--snow-drift' as string]: flake.drift,
              ['--snow-o' as string]: flake.opacity,
              ['--snow-blur' as string]: flake.blur,
            }}
          />
        ))}
      </div>
    </div>
  )
}
