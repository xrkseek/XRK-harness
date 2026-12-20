/**
 * Shared disclosure card — plugin-settings card chrome (36px icon tile ·
 * 14px title · 12px description · trailing chevron) for collapsible blocks
 * inside settings sheets and side panels.
 *
 * Whole header is the toggle; aria-expanded / aria-controls wire the body,
 * which mounts only while open. Chevron reads › collapsed → ∨ open.
 */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import { IconChevronDownOutlineRegular } from './icons/index.tsx'
import css from './DisclosureSection.module.css'

export interface DisclosureSectionProps {
  /** Card headline (short noun phrase). */
  title: ReactNode
  /** Controlled open state. */
  open: boolean
  onToggle: () => void
  /** Expanded content — only mounted while open. */
  children: ReactNode
  /** One-line body copy under the title (clamped to two lines). */
  description?: ReactNode
  /** 36px leading tile glyph (plugin-card artwork slot). */
  icon?: ReactNode
  disabled?: boolean
  /** id wired to both `aria-controls` and the body element. */
  bodyId?: string | undefined
  className?: string | undefined
  bodyClassName?: string | undefined
}

/**
 * Render one collapsible card.
 * @param props - Controlled state, copy, and the card's body.
 * @returns the header toggle and, while open, the body.
 */
export function DisclosureSection({
  title,
  open,
  onToggle,
  children,
  description,
  icon,
  disabled = false,
  bodyId,
  className,
  bodyClassName,
}: DisclosureSectionProps) {
  return (
    <section className={clsx(css.root, className)} data-open={open || undefined}>
      <button
        type="button"
        className={css.header}
        aria-expanded={open}
        aria-controls={bodyId}
        disabled={disabled}
        onClick={onToggle}
      >
        {icon ? <span className={css.icon} aria-hidden="true">{icon}</span> : null}
        <span className={css.headText}>
          <span className={css.titleRow}>
            <span className={css.title}>{title}</span>
          </span>
          {description ? <span className={css.description}>{description}</span> : null}
        </span>
        <IconChevronDownOutlineRegular className={css.chevron} size={16} aria-hidden="true" />
      </button>
      {open ? (
        <div className={clsx(css.body, bodyClassName)} id={bodyId}>
          {children}
        </div>
      ) : null}
    </section>
  )
}
