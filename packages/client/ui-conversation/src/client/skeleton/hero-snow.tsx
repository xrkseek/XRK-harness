/**
 * Quiet yuletide dust over the blank-draft hero (slogan → calendar → input).
 * Soft dots only; theme paints via `--dsw-alias-label-primary` so light and
 * dark both read as dust, not glare. Season: Dec 1 … Jan 6 (local).
 */
import type { ReactNode } from 'react'
import css from './ConversationRoot.module.css'

/** Dec 1 through Jan 6 inclusive (local). Keep in lockstep with release-notes-snow. */
export function isYuletideSeason(now: Date = new Date()): boolean {
  const month = now.getMonth()
  const day = now.getDate()
  return month === 11 || (month === 0 && day <= 6)
}

const FLAKES: readonly {
  readonly x: string
  readonly size: string
  readonly dur: string
  readonly delay: string
  readonly drift: string
  readonly opacity: string
  readonly blur: string
}[] = [
  { x: '6%', size: '3px', dur: '19s', delay: '0s', drift: '14px', opacity: '0.4', blur: '0.2px' },
  { x: '15%', size: '4px', dur: '23s', delay: '-5s', drift: '-16px', opacity: '0.3', blur: '0.35px' },
  { x: '24%', size: '3px', dur: '20s', delay: '-10s', drift: '9px', opacity: '0.44', blur: '0.15px' },
  { x: '34%', size: '5px', dur: '27s', delay: '-2s', drift: '-12px', opacity: '0.24', blur: '0.55px' },
  { x: '44%', size: '3px', dur: '18s', delay: '-13s', drift: '18px', opacity: '0.38', blur: '0.2px' },
  { x: '54%', size: '4px', dur: '25s', delay: '-7s', drift: '-10px', opacity: '0.28', blur: '0.4px' },
  { x: '63%', size: '3px', dur: '21s', delay: '-16s', drift: '7px', opacity: '0.42', blur: '0.15px' },
  { x: '72%', size: '4px', dur: '26s', delay: '-1s', drift: '-20px', opacity: '0.26', blur: '0.45px' },
  { x: '81%', size: '3px', dur: '17s', delay: '-9s', drift: '11px', opacity: '0.36', blur: '0.2px' },
  { x: '90%', size: '4px', dur: '24s', delay: '-4s', drift: '-8px', opacity: '0.3', blur: '0.3px' },
  { x: '28%', size: '3px', dur: '22s', delay: '-12s', drift: '-14px', opacity: '0.34', blur: '0.25px' },
  { x: '58%', size: '3px', dur: '28s', delay: '-3s', drift: '12px', opacity: '0.28', blur: '0.3px' },
  { x: '48%', size: '5px', dur: '30s', delay: '-15s', drift: '-6px', opacity: '0.2', blur: '0.6px' },
  { x: '12%', size: '3px', dur: '19s', delay: '-8s', drift: '8px', opacity: '0.32', blur: '0.2px' },
]

/**
 * Atmospheric snow over the hero composer stack.
 * Null outside yuletide or when motion is reduced.
 */
export function HeroSnow(): ReactNode {
  if (typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return null
  }
  if (!isYuletideSeason()) return null

  return (
    <div className={css.heroSnow} aria-hidden>
      {FLAKES.map((flake, index) => (
        <span
          key={index}
          className={css.heroSnowFlake}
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
  )
}
