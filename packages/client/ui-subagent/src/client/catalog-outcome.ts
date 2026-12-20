/**
 * Pure idle-row outcome → locale key for the header catalog.
 * `none` is intentionally omitted: it means "no turn/end yet" and must not
 * paint 「尚未结束」on an already-idle child after Stop.
 */

/** Locale keys under the `subagent` namespace for terminal verdicts. */
export type SubagentIdleOutcomeKey =
  | 'outcome.completed'
  | 'outcome.abortedByParent'
  | 'outcome.abortedByUser'
  | 'outcome.abortedOther'
  | 'outcome.error'
  | 'outcome.interrupted'
  | 'outcome.maxTokens'
  | 'outcome.blocked'

/** Minimal outcome shape from Face / catalog wire. */
export interface CatalogOutcomeLike {
  readonly kind?: string
  readonly cause?: string
}

/**
 * Map a catalog outcome to an idle-row locale key, or undefined when the
 * row should fall back to `activity.inactive`.
 */
export function subagentIdleOutcomeKey(
  outcome: CatalogOutcomeLike | undefined,
): SubagentIdleOutcomeKey | undefined {
  const kind = outcome?.kind
  if (kind === 'completed') return 'outcome.completed'
  if (kind === 'aborted') {
    if (outcome?.cause === 'parent') return 'outcome.abortedByParent'
    if (outcome?.cause === 'user') return 'outcome.abortedByUser'
    return 'outcome.abortedOther'
  }
  if (kind === 'error') return 'outcome.error'
  if (kind === 'interrupted') return 'outcome.interrupted'
  if (kind === 'max-tokens') return 'outcome.maxTokens'
  if (kind === 'blocked') return 'outcome.blocked'
  return undefined
}
