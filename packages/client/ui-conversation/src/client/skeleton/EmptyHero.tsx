// Hero chrome for the blank-draft phase of ConversationRoot: brand headline,
// glow backdrop, and the workspace row. Pure presentation — the resident
// composer is NOT rendered here (it keeps its own stable tree position in
// ConversationRoot so the textarea survives the hero → composer flip); CSS
// positions it over this shell's glow area during the hero phase.

import { useEffect, useId, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import {
  BrandMark, IconChevronDownOutlineRegular, IconFolderCloseRegular, IconFolderOpenRegular,
} from '@xrkseek/client-ui-primitives'
import { workspaceTitleOf } from '@xrkseek/client-runtime/client'
import type { ConversationSlotProps } from '../contract/slots.ts'
import { armBrandCursorEgg } from './brand-cursor-egg.ts'
import { HeroCalendar } from './HeroCalendar.tsx'
import { HeroHitokoto } from './HeroHitokoto.tsx'
import css from './HeroShell.module.css'

/**
 * Brand hover → spin once + arm global petal cursor for 60s (re-hover resets).
 * Unmount does not clear the egg — the timer is process-global for the shell.
 */
function useBrandCursorEgg(hitboxRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = hitboxRef.current
    if (el === null) return
    const onEnter = (): void => {
      armBrandCursorEgg()
      el.classList.remove(css.brandEggSpin)
      // Force reflow so a second hover restarts the spin animation.
      void el.offsetWidth
      el.classList.add(css.brandEggSpin)
    }
    const onAnimEnd = (): void => {
      el.classList.remove(css.brandEggSpin)
    }
    el.addEventListener('pointerenter', onEnter)
    el.addEventListener('animationend', onAnimEnd)
    return () => {
      el.removeEventListener('pointerenter', onEnter)
      el.removeEventListener('animationend', onAnimEnd)
    }
  }, [hitboxRef])
}

/** The owner's locale seat type, passed to hero chrome as a plain prop. */
type HeroTranslate = ConversationSlotProps['t']

/**
 * Basename label for the workspace chip (the shared derivation);
 * separator-only paths echo the raw cwd.
 * @param cwd - workspace directory path (non-empty).
 * @returns chip label.
 */
export function workspaceLabel(cwd: string): string {
  const base = workspaceTitleOf(cwd)
  return base !== '' ? base : cwd
}

/**
 * The workspace chip (folder + label + chevron), always interactive: before
 * the first message the workspace stays switchable — picking another one
 * moves the New Session flow to that workspace's blank session. Without a
 * label the chip renders its placeholder state: closed folder + the
 * "Choose workspace" call to action.
 * @param props.label - chip label (see {@link workspaceLabel}); omitted → placeholder.
 * @param props.menuOpen - menu expansion echo.
 * @param props.onClick - menu toggle.
 * @returns the chip button element.
 */
export function WorkspaceChip({ buttonRef, label, menuOpen = false, onClick, t }: {
  buttonRef?: RefObject<HTMLButtonElement>
  label?: string | undefined
  menuOpen?: boolean
  onClick?: () => void
  t: HeroTranslate
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className={css.workspace}
      aria-label={t('hero.chooseWorkspace')}
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      // Same race as InputBar's workspace card: Menu listens on document
      // pointerdown. Stop here so outside-close cannot beat the toggle click
      // even when an older Menu build ignores outsideIgnoreRef.
      onPointerDown={(e) => { e.stopPropagation() }}
      onClick={onClick}
    >
      {label === undefined
        ? <IconFolderCloseRegular className={css.folder} size={16} />
        : <IconFolderOpenRegular className={css.folder} size={16} />}
      <span className={css.workspaceLabel}>{label ?? t('hero.chooseWorkspace')}</span>
      <IconChevronDownOutlineRegular className={css.chevron} size={12} />
    </button>
  )
}

/**
 * The soft blue backdrop ellipse (figma 313:14109). Rendered by the hero
 * owner (ConversationRoot), not HeroShell, so it can center on the input
 * card; the owner's className supplies all positioning.
 * @param props.className - positioning class from the owner.
 * @returns the blurred-ellipse svg element.
 */
export function HeroGlow({ className }: { className?: string | undefined }) {
  // Stable filter id so multiple hero mounts do not collide in the DOM.
  const glowFilterId = `empty-glow-${useId().replace(/:/g, '')}`
  return (
    <svg className={className} viewBox="0 0 1051 468" fill="none" aria-hidden="true">
      <defs>
        <filter
          id={glowFilterId}
          x="0"
          y="0"
          width="1051"
          height="468"
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation="52" result="effect1_foregroundBlur" />
        </filter>
      </defs>
      <g filter={`url(#${glowFilterId})`} className={css.glowPaint}>
        {/* Baseline; HeroShell .glowPaint sets theme opacities (dark 0.08 / light 0.055). */}
        <ellipse cx="525.5" cy="234" rx="425" ry="134" fill="currentColor" fillOpacity="0.08" />
      </g>
    </svg>
  )
}

/** Hero chrome props. Workspace chip sits under the slogan, above 一言 + calendar. */
export interface HeroShellProps {
  /** The owner's locale seat, passed down as a plain prop. */
  t: HeroTranslate
  /** Authorized renderer for the hero brand-mark slot. */
  renderSlot: ConversationSlotProps['renderSlot']
  /** Workspace chip + access hint (owned by ConversationRoot for picker state). */
  workspace?: ReactNode
  /** Overlay content after the stack (modals). */
  children?: ReactNode
}

/**
 * Hero stack: logo+slogan → workspace → 一言 → month calendar. Glow stays on the owner.
 * @param props - see {@link HeroShellProps}.
 * @returns the centered hero element tree.
 */
export function HeroShell({ t, renderSlot, workspace, children }: HeroShellProps) {
  const brandHitboxRef = useRef<HTMLSpanElement>(null)
  useBrandCursorEgg(brandHitboxRef)
  return (
    <div className={css.root}>
      <div className={css.stack}>
        <div className={css.headline}>
          <span ref={brandHitboxRef} className={css.brandHitbox}>
            {renderSlot('conversation.hero.brand.mark', { size: 26, className: css.brandMark }, {
              fallback: <BrandMark size={26} className={css.brandMark} />,
            })}
          </span>
          <h1 className={css.headlineText}>{t('hero.headline')}</h1>
        </div>
        {workspace}
        <HeroHitokoto t={t} />
        <HeroCalendar t={t} />
      </div>
      {children}
    </div>
  )
}
