/**
 * XRK mark — geometry from `apps/web/public/logo-mark.svg` (incl. seasonal hat).
 * Keep `brand-mark-paths.tsx` in lockstep when swapping public brand assets.
 */
import type { IconProps } from './icons/props.ts'
import { BrandMarkPaths, BRAND_MARK_VIEW } from './brand-mark-paths.tsx'

/**
 * Render the XRK sunflower mark (in-app: sidebar, hero, chrome).
 * @param props.size - width/height in px (square; default 24).
 * @param props.className - extra class for layout placement.
 * @returns the mark svg (aria-hidden; pair with the wordmark for accessibility).
 */
export function BrandMark({ size = 24, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      className={className}
      viewBox={`0 0 ${BRAND_MARK_VIEW} ${BRAND_MARK_VIEW}`}
      fill="none"
      aria-hidden="true"
    >
      <BrandMarkPaths />
    </svg>
  )
}
