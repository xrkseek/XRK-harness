/**
 * Blank-draft hero calendar: quiet Monday-first month plate.
 * Out-of-month pads stay blank; today is a soft ring.
 */

import { useMemo, type ReactNode } from 'react'
import clsx from 'clsx'
import type { ConversationSlotProps } from '../contract/slots.ts'
import {
  MONTH_KEYS,
  WEEKDAY_KEYS,
  buildMonthGrid,
  solarTermKeyOf,
  termLocaleKey,
} from './hero-calendar-model.ts'
import { useHeroDay } from './use-hero-day.ts'
import css from './HeroCalendar.module.css'

type HeroTranslate = ConversationSlotProps['t']

export {
  buildMonthGrid,
  solarTermKeyOf,
  termLocaleKey,
  trimTrailingEmptyWeeks,
  parseHeroDayParam,
  type MonthCell,
  type TermKey,
} from './hero-calendar-model.ts'

export function HeroCalendar({ t, now }: {
  t: HeroTranslate
  /** Clock injection for tests; defaults to wall now / `?xrkHeroDay=`. */
  now?: Date
}): ReactNode {
  const tick = useHeroDay(now)
  const cells = useMemo(() => buildMonthGrid(tick), [tick])
  const termName = t(termLocaleKey(solarTermKeyOf(tick)))
  const monthTitle = t(MONTH_KEYS[tick.getMonth()]!)
  const year = tick.getFullYear()

  return (
    <section
      className={css.root}
      aria-label={t('hero.calendar.label')}
      data-hero-calendar=""
    >
      <header className={css.head}>
        <span className={css.month}>{monthTitle}</span>
        <span className={css.meta}>
          <span className={css.term}>{termName}</span>
          <span className={css.dot} aria-hidden="true">·</span>
          <span className={css.year}>{year}</span>
        </span>
      </header>

      <div className={css.weekdays} aria-hidden="true">
        {WEEKDAY_KEYS.map((key) => (
          <span key={key} className={css.weekday}>{t(key)}</span>
        ))}
      </div>

      <div className={css.grid} role="grid" aria-label={t('hero.calendar.label')}>
        {cells.map((cell) => (
          <span
            key={cell.key}
            role="gridcell"
            className={clsx(
              css.cell,
              cell.isToday ? css.cellToday : cell.inMonth ? css.cellMonth : css.cellMuted,
            )}
            title={cell.inMonth ? cell.title : undefined}
            aria-hidden={cell.inMonth ? undefined : true}
            aria-current={cell.isToday ? 'date' : undefined}
          >
            {cell.inMonth ? cell.day : ''}
          </span>
        ))}
      </div>
    </section>
  )
}
