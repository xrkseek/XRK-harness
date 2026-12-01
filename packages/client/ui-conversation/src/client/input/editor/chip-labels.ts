/**
 * Locale bridge for Lexical decorator chips. Decorate() has no React locale
 * context (portals mount outside the InputBar translate closure), so the
 * conversation apply path binds a live thunk once; decorate reads it per paint.
 */
import type { TranslateNS } from '@xrkseek/client-ui-slots'
import { zh } from '../../locales.ts'

type ChipTranslate = TranslateNS<'conversation'>

let chipT: ChipTranslate | undefined

/**
 * Bind the conversation-namespace translate used by chip aria labels.
 * Call from the conversation apply path (same `t` as InputHub).
 */
export function bindChipLabels(t: ChipTranslate): void {
  chipT = t
}

/** Active remove-control label (follows locale via the bound thunk). */
export function chipRemoveLabel(): string {
  return chipT?.('composer.chip.remove') ?? zh['composer.chip.remove']
}
