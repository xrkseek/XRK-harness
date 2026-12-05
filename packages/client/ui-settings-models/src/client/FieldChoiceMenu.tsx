/**
 * Portaled settings choice control — same closed chrome as plugin ChoiceField
 * and the Default model card. Prefer this over a native OS dropdown so option
 * lists inherit theme density (13px body) instead of the system popup font.
 */

import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import {
  IconChevronDownOutlineRegular,
  Menu,
} from '@xrkseek/client-ui-primitives'
import styles from './ModelsSection.module.css'

export type FieldChoiceOption = {
  readonly value: string
  readonly label: string
}

export type FieldChoiceMenuProps = {
  readonly ariaLabel: string
  readonly value: string
  readonly options: readonly FieldChoiceOption[]
  readonly disabled?: boolean
  readonly onChange: (value: string) => void
  /** Extra classes on the trigger (e.g. `defaultModelSelect`). */
  readonly className?: string
  readonly listMaxHeight?: number
  /** Optional id so a field label can use `htmlFor`. */
  readonly id?: string
}

/**
 * Closed field + portaled option list.
 * @param props - labelled value, options, and change handler.
 * @returns the choice control.
 */
export function FieldChoiceMenu(props: FieldChoiceMenuProps): ReactNode {
  const [open, setOpen] = useState(false)
  const selected = useMemo(
    () => props.options.find((option) => option.value === props.value),
    [props.options, props.value],
  )
  const items = useMemo(
    () => props.options.map((option) => ({ id: option.value, label: option.label })),
    [props.options],
  )
  const display = selected?.label ?? (props.value.length > 0 ? props.value : '—')
  const triggerClass = [
    styles['input'],
    styles['selectTrigger'],
    props.className,
  ].filter(Boolean).join(' ')

  return (
    <Menu
      open={open && props.disabled !== true}
      onClose={() => { setOpen(false) }}
      items={items}
      selectedId={props.value}
      portal
      compact
      align="start"
      listClassName={styles['choiceMenuList']}
      listMaxHeight={props.listMaxHeight ?? 280}
      onSelect={(id) => {
        setOpen(false)
        if (id !== props.value) props.onChange(id)
      }}
      anchor={(
        <button
          type="button"
          id={props.id}
          className={triggerClass}
          disabled={props.disabled === true}
          aria-haspopup="menu"
          aria-expanded={open && props.disabled !== true}
          aria-label={props.ariaLabel}
          onClick={() => {
            if (props.disabled !== true) setOpen((next) => !next)
          }}
        >
          <span className={styles['selectValue']}>{display}</span>
          <IconChevronDownOutlineRegular
            className={styles['selectChevron']}
            size={12}
            aria-hidden="true"
          />
        </button>
      )}
    />
  )
}
