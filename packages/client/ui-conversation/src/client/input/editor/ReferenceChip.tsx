/**
 * Visual body of one inline reference chip: the DecoratorNode's React
 * face. Pure display — identity, invalidation, and lifecycle live on the
 * ReferenceChipNode; this component renders whatever the node carries.
 * Remove is optional so history twins stay read-only while the composer
 * chip can be dismissed on touch without selecting the whole draft.
 */
import clsx from 'clsx'
import type { ReactNode } from 'react'
import { IconCloseFillRegular } from '@xrkseek/client-ui-primitives'
import { ReferenceIcon, type ReferenceIconKind } from '../../reference/ReferenceIcon.tsx'
import css from './ReferenceChip.module.css'
import referenceCss from './composer-editor.module.css'

/** Display inputs of one chip (the node's cached owner projections). */
export interface ReferenceChipProps {
  readonly label: string
  /** Domain glyph; absent renders the trigger marker instead of an icon. */
  readonly appearance?: ReferenceIconKind | undefined
  /** Owner-resolution failure styling bit. */
  readonly invalid: boolean
  /** Accessible name for the remove control when `onRemove` is set. */
  readonly removeLabel?: string | undefined
  /** Drop this chip from the draft; absent keeps the chip non-dismissible. */
  readonly onRemove?: (() => void) | undefined
}

/**
 * Render one inline reference chip.
 * @param props - label, optional domain glyph, invalid bit, and optional remove.
 * @returns the chip body (icon + truncating label [+ remove]).
 */
export function ReferenceChip({
  label, appearance, invalid, removeLabel, onRemove,
}: ReferenceChipProps): ReactNode {
  return (
    <span
      className={clsx(
        referenceCss.reference,
        css.chip,
        appearance === 'file' && !invalid && referenceCss.openable,
        invalid && css.invalid,
        onRemove !== undefined && css.dismissible,
      )}
      title={label}
    >
      {appearance === undefined
        ? <span className={css.marker} aria-hidden>@</span>
        : <ReferenceIcon kind={appearance} size={14} className={css.icon} />}
      <span className={css.label}>{label}</span>
      {onRemove !== undefined && (
        <button
          type="button"
          className={css.remove}
          aria-label={removeLabel ?? 'Remove mention'}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            onRemove()
          }}
          onMouseDown={(event) => {
            // Keep Lexical selection from grabbing the chip on press.
            event.preventDefault()
            event.stopPropagation()
          }}
        >
          <IconCloseFillRegular size={10} />
        </button>
      )}
    </span>
  )
}
