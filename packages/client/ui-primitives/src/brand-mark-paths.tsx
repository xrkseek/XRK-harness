/**
 * In-app XRK mark — lockstep with `apps/web/public/logo-mark.svg`.
 *
 * Canonical geometry: Plan A (strictly symmetric Bezier petals) + seasonal hat
 * from the refined brand pack. Do not mix with vectorizer / alternate hat plates.
 */
import type { ReactNode } from 'react'

/** viewBox edge of logo-mark.svg (square). */
export const BRAND_MARK_VIEW = 348

const PETAL = [
  'M 170.31 196.42 C 143.77 155.79, 121.17 109.52, 86.44 85.2 C 66.08 70.94, 38.54 75.16, 24.91 94.61 C 11.29 114.06, 16.75 141.39, 37.11 155.64 C 71.84 179.96, 123.05 185.37, 170.31 196.42 Z',
  'M 177.69 196.42 C 224.95 185.37, 276.16 179.96, 310.89 155.64 C 331.25 141.39, 336.71 114.06, 323.09 94.61 C 309.46 75.16, 281.92 70.94, 261.56 85.2 C 226.83 109.52, 204.23 155.79, 177.69 196.42 Z',
  'M 170.6 201.95 C 128.92 215.93, 83.03 225.08, 54.17 250.16 C 36.25 265.74, 33.47 291.89, 47.96 308.56 C 62.46 325.23, 88.73 326.12, 106.66 310.54 C 135.52 285.45, 150.96 241.29, 170.6 201.95 Z',
  'M 177.4 201.95 C 197.04 241.29, 212.48 285.45, 241.34 310.54 C 259.27 326.12, 285.54 325.23, 300.04 308.56 C 314.53 291.89, 311.75 265.74, 293.83 250.16 C 264.97 225.08, 219.08 215.93, 177.4 201.95 Z',
] as const

const ACCENT =
  'M 174 172 C 188.49 133.92, 208.5 95.84, 208.5 60 C 208.5 40.67, 193.05 25, 174 25 C 154.95 25, 139.5 40.67, 139.5 60 C 139.5 95.84, 159.51 133.92, 174 172 Z'

/** Shared mark paths for BrandMark / BrandWordmark (petals = currentColor). */
export function BrandMarkPaths(): ReactNode {
  return (
    <>
      {PETAL.map((d) => (
        <path key={d.slice(0, 24)} fill="currentColor" d={d} />
      ))}
      <path fill="#eab039" d={ACCENT} />
      {/* Velvet Santa hat — same group as logo-mark.svg */}
      <g transform="translate(175, 46) rotate(18)">
        <path
          fill="currentColor"
          opacity={0.14}
          d="M -31 7 C -12 3, 12 3, 31 7 C 33 7.5, 32 10.5, 28 10.5 C 10 6.5, -10 6.5, -28 10.5 C -32 10.5, -33 7.5, -31 7 Z"
        />
        <path
          fill="#d43c33"
          d="M -33 -2 C -31 -25, -12 -41, 11 -39 C 34 -37, 50 -21, 58 -1 C 52 1, 46 1, 41 0 C 35 -12, 26 -18, 14 -18 C 20 -12, 25 -6, 30 -1 Z"
        />
        <path
          fill="#a8261f"
          d="M 14 -18 C 26 -18, 35 -12, 41 0 L 30 -1 C 25 -6, 20 -12, 14 -18 Z"
        />
        <path
          fill="#e6554b"
          opacity={0.52}
          d="M -23 -9 C -20 -24, -6 -33, 11 -33 C 19 -33, 26 -30, 32 -25 C 24 -28, 16 -29, 9 -28 C -7 -26, -16 -18, -20 -7 Z"
        />
        <path
          fill="#faf8f2"
          stroke="rgba(30, 33, 28, 0.15)"
          strokeWidth={1.4}
          strokeLinejoin="round"
          d="M -38 -2.5 C -43 -1.5, -45.5 2.5, -43.5 6.8 C -41.5 10.8, -36.5 11.5, -31 9.8 C -23 8.2, -13 6.8, 0 6.8 C 13 6.8, 23 8.2, 31 9.8 C 36.5 11.5, 41.5 10.8, 43.5 6.8 C 45.5 2.5, 43 -1.5, 38 -2.5 C 25 -5.8, 13 -7.2, 0 -7.2 C -13 -7.2, -25 -5.8, -38 -2.5 Z"
        />
        <path
          fill="#e3ded1"
          d="M -41.5 6.2 C -38 9.2, -33.5 9.2, -29 8.0 C -21 6.2, -11 5.0, 0 5.0 C 11 5.0, 21 6.2, 29 8.0 C 33.5 9.2, 38 9.2, 41.5 6.2 C 40.5 9.8, 36.2 10.8, 31 9.4 C 23 7.8, 13 6.4, 0 6.4 C -13 6.4, -23 7.8, -31 9.4 C -36.2 10.8, -40.5 9.8, -41.5 6.2 Z"
        />
        <circle
          cx={57}
          cy={3.5}
          r={12}
          fill="#faf8f2"
          stroke="rgba(30, 33, 28, 0.15)"
          strokeWidth={1.4}
        />
        <path
          fill="#e3ded1"
          d="M 47.5 8 A 11 11 0 0 0 66.5 7 A 12 12 0 0 1 47.5 8 Z"
        />
      </g>
    </>
  )
}
