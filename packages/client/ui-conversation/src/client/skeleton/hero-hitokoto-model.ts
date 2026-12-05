/**
 * Day-stable English one-liners for the blank-draft hero.
 * No network — phone / offline stay consistent. Always English by product choice.
 * One line per civil day; pool is large; day→index uses a mix so growing the
 * pool remaps days (plain `day % n` kept the same line when n grew 8→24).
 */

const LOCAL_EN = [
  'Make today a page worth keeping.',
  'Finish one small thing before the horizon.',
  'Light ahead is enough direction.',
  'Ask clearly, then move.',
  'Patience is quiet compute.',
  'Less hurry, more order.',
  'Hard work unpacks better in pieces.',
  'Ship the draft; polish follows.',
  'A short note beats a perfect plan.',
  'Leave room for the next idea.',
  'Clarity is a kindness to future you.',
  'Start where the friction is smallest.',
  'Quiet progress still counts.',
  'Name the problem before the tools.',
  'One honest sentence is enough.',
  'Stay with the work that compounds.',
  'Curiosity is a reliable compass.',
  'Cut once more than feels comfortable.',
  'The useful path is rarely the loudest.',
  'Return to the simplest true thing.',
  'Good defaults free attention.',
  'Measure once, then decide.',
  'Keep the promise of the next hour.',
  'Whitespace can be a kind of done.',
] as const

/** English line pool (product surface is English-only). */
export function hitokotoPool(): readonly string[] {
  return LOCAL_EN
}

/** Civil day-of-year (1…366) from local date parts. */
function civilDayOfYear(now: Date): number {
  const start = Date.UTC(now.getFullYear(), 0, 0)
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.floor((today - start) / 86_400_000)
}

/**
 * Day-of-year index into a pool.
 * Mixes year + day so remapping is stable per calendar day but not a raw `% n`
 * that freezes the same slot when the pool length grows.
 */
export function dayOfYearIndex(now: Date, size: number): number {
  if (size <= 0) return 0
  const day = civilDayOfYear(now)
  const year = now.getFullYear()
  // Knuth multiplicative hash — stable, spreads consecutive days.
  const mixed = Math.imul(day ^ (year * 0x9e3779b9), 0x85ebca6b) >>> 0
  return mixed % size
}

/** Pick today's English line. */
export function hitokotoLineFor(now: Date): string {
  const pool = hitokotoPool()
  return pool[dayOfYearIndex(now, pool.length)]!
}
