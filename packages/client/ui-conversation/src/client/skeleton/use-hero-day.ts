/**
 * Shared hero clock: optional injected `now`, else `?xrkHeroDay=`, else wall clock
 * refreshed every minute (calendar / midnight edge).
 */

import { useEffect, useState } from 'react'
import { heroDayFromSearch } from './hero-calendar-model.ts'

const TICK_MS = 60_000

function initialHeroDay(now: Date | undefined): Date {
  return now ?? heroDayFromSearch() ?? new Date()
}

/**
 * @param now - test / preview override; when set, skips search + interval.
 */
export function useHeroDay(now?: Date): Date {
  const [tick, setTick] = useState(() => initialHeroDay(now))

  useEffect(() => {
    if (now !== undefined) {
      setTick(now)
      return
    }
    const preview = heroDayFromSearch()
    if (preview !== undefined) {
      setTick(preview)
      return
    }
    // Initial tick already from useState; interval only for midnight / day roll.
    const id = window.setInterval(() => { setTick(new Date()) }, TICK_MS)
    return () => { window.clearInterval(id) }
  }, [now])

  return tick
}
