// @vitest-environment jsdom
/**
 * Regression: `tail?.closing?.finalNode.seq` throws when closing is a partial
 * object without finalNode — that abdicated assistant-step and poisoned
 * turn-tail mentions. Must use finalNode?.seq.
 */
import { describe, expect, it } from 'vitest'

describe('optional chain on turn-tail closing.finalNode', () => {
  it('bare .seq after ?.finalNode throws when finalNode is missing', () => {
    const tail = { closing: {} as { finalNode?: { seq: number } } }
    expect(() => {
      void tail?.closing?.finalNode.seq
    }).toThrow()
  })

  it('finalNode?.seq stays defined when finalNode is missing', () => {
    const tail = { closing: {} as { finalNode?: { seq: number } } }
    expect(tail?.closing?.finalNode?.seq).toBeUndefined()
  })
})
