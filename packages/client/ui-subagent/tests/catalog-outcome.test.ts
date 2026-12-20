import { describe, expect, it } from 'vitest'
import { subagentIdleOutcomeKey } from '../src/client/catalog-outcome.ts'

describe('subagentIdleOutcomeKey', () => {
  it('maps terminal verdicts and ignores none', () => {
    expect(subagentIdleOutcomeKey({ kind: 'completed' })).toBe('outcome.completed')
    expect(subagentIdleOutcomeKey({ kind: 'aborted', cause: 'user' })).toBe('outcome.abortedByUser')
    expect(subagentIdleOutcomeKey({ kind: 'aborted', cause: 'parent' })).toBe('outcome.abortedByParent')
    expect(subagentIdleOutcomeKey({ kind: 'aborted' })).toBe('outcome.abortedOther')
    expect(subagentIdleOutcomeKey({ kind: 'error' })).toBe('outcome.error')
    expect(subagentIdleOutcomeKey({ kind: 'none' })).toBeUndefined()
    expect(subagentIdleOutcomeKey(undefined)).toBeUndefined()
  })
})
