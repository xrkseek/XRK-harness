/**
 * Quiet English one-line above the hero calendar. Day-stable local pool only.
 */

import { useMemo, type ReactNode } from 'react'
import type { ConversationSlotProps } from '../contract/slots.ts'
import { heroDayFromSearch } from './hero-calendar-model.ts'
import { hitokotoLineFor } from './hero-hitokoto-model.ts'
import css from './HeroHitokoto.module.css'

type HeroTranslate = ConversationSlotProps['t']

export {
  dayOfYearIndex,
  hitokotoLineFor,
  hitokotoPool,
} from './hero-hitokoto-model.ts'

function resolveStamp(now: Date | undefined): Date {
  return now ?? heroDayFromSearch() ?? new Date()
}

export function HeroHitokoto({ t, now }: {
  t: HeroTranslate
  now?: Date
}): ReactNode {
  const line = useMemo(() => hitokotoLineFor(resolveStamp(now)), [now])

  return (
    <p className={css.root} aria-label={t('hero.hitokoto.label')} lang="en">
      <span className={css.line}>{line}</span>
    </p>
  )
}
