/**
 * XRK wordmark: logo-mark.svg geometry + XRK lettering (no capsule badge).
 */
import type { IconProps } from './icons/props.ts'
import { BrandMarkPaths, BRAND_MARK_VIEW } from './brand-mark-paths.tsx'

/** Mark column + gap + lettering. */
const WORD_W = 78
const WORD_H = 28

/**
 * Render the full brand wordmark.
 * @param props.size - height in px (default 24; width keeps the wordmark ratio).
 * @param props.className - extra class for layout placement.
 * @returns the wordmark svg (aria-hidden decorative brand art).
 */
export function BrandWordmark({ size = 24, className }: IconProps) {
  return (
    <svg
      width={(size * WORD_W) / WORD_H}
      height={size}
      className={className}
      viewBox={`0 0 ${WORD_W} ${WORD_H}`}
      fill="none"
      aria-hidden="true"
    >
      <g transform={`translate(0 ${(WORD_H - 24) / 2}) scale(${24 / BRAND_MARK_VIEW})`}>
        <BrandMarkPaths />
      </g>
      <text
        x="30"
        y="19.5"
        fill="currentColor"
        fontFamily="ui-sans-serif, system-ui, sans-serif"
        fontSize="14"
        fontWeight="700"
        letterSpacing="0.06em"
      >
        XRK
      </text>
    </svg>
  )
}
