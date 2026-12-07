/**
 * Context window ↔ soft budget (Codex + platform default fill).
 *
 * Codex (`openai_models.rs` `auto_compact_token_limit`):
 *   effective = min(userSoft ?? window×90%, window×90%)
 *   — user may only compact earlier than 90%, never later.
 *
 * Platform default fill (XRK):
 *   blank / Fetch → min(window×90%, 350k)
 *   Hand-tuned soft may exceed 350k; 350k is not a hard user clamp.
 *   Runtime still Codex-clamps to window×90%.
 *
 * One-way UI: change window → soft follows Codex earlier-only (or platform
 * fill when soft was blank); change soft → window stays put.
 */

/** Same ratio as core-session / Codex `(context_window * 9) / 10`. */
export const AUTO_COMPACT_WINDOW_RATIO = 0.9

/** Same floor as core-session `AUTO_COMPACT_MIN_CONTEXT_WINDOW`. */
export const AUTO_COMPACT_MIN_CONTEXT_WINDOW = 8_000

/** Platform default-fill cap (not a hand-tune ceiling). */
export const PLATFORM_SOFT_BUDGET_DEFAULT_CAP_TOKENS = 350_000

/** Codex uncapped 90% line (runtime earlier-only clamp). */
export function deriveAutoCompactMaxTokens(
  contextWindow: number | undefined,
): number | undefined {
  if (
    typeof contextWindow !== 'number'
    || !Number.isFinite(contextWindow)
    || contextWindow < AUTO_COMPACT_MIN_CONTEXT_WINDOW
  ) {
    return undefined
  }
  const n = Math.floor(contextWindow * AUTO_COMPACT_WINDOW_RATIO)
  return n >= 1 ? n : undefined
}

/**
 * Platform default soft: `min(window×90%, 350k)`.
 * 1M probe → 350k fill; user may later raise soft above 350k.
 */
export function derivePlatformSoftBudgetMaxTokens(
  contextWindow: number | undefined,
): number | undefined {
  const nineties = deriveAutoCompactMaxTokens(contextWindow)
  if (nineties === undefined) return undefined
  return Math.min(nineties, PLATFORM_SOFT_BUDGET_DEFAULT_CAP_TOKENS)
}

/**
 * Soft after context window changes.
 * - Soft blank → platform default fill.
 * - Soft set → Codex earlier-only `min(previousSoft, window×90%)` (never
 *   loosens a stricter hand-tune when the window grows).
 */
export function softBudgetAfterContextWindowChange(input: {
  readonly previousWindow?: number | undefined
  readonly nextWindow: number | undefined
  readonly softBudgetMaxTokens?: number | undefined
}): number | undefined {
  const previous = input.softBudgetMaxTokens
  if (
    typeof previous === 'number'
    && Number.isFinite(previous)
    && previous >= 1
  ) {
    const force = deriveAutoCompactMaxTokens(input.nextWindow)
    if (force === undefined) return Math.floor(previous)
    return Math.min(Math.floor(previous), force)
  }
  return derivePlatformSoftBudgetMaxTokens(input.nextWindow)
}
