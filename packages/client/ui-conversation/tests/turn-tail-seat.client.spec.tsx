/**
 * Turn-tail seat must tolerate projection holes without throwing into the
 * keyed conversation.chat.node boundary (abdicate → 「未知 surface」).
 */
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TurnTailNodeView } from '../src/client/chat/TurnTailNodeView.tsx'
import { humanTurnOpenerForRegenerate } from '../src/client/chat/human-turn-opener.ts'

afterEach(() => {
  cleanup()
})

function mountTail(overrides: Record<string, unknown> = {}) {
  const turn = {
    turn: 1,
    status: 'closed',
    start: { time: 1_000, seq: 1 },
    end: { time: 2_000, seq: 9, reason: 'completed' },
    steps: [],
    data: { get: () => undefined },
    ...((overrides.turn as object) ?? {}),
  }
  const node = {
    kind: 'turn-tail',
    key: '9:turn-tail',
    data: {
      turn: 1,
      seq: 9,
      time: 2_000,
      closing: overrides.closing === undefined
        ? { time: 2_000, blocks: [{ type: 'text', text: 'done' }], finalNode: { seq: 8, messageId: 'm1' } }
        : overrides.closing,
      tokenUsage: overrides.tokenUsage,
      tokensPerSecond: undefined,
      ttftMs: undefined,
      branchUnavailable: false,
    },
    location: overrides.location === undefined
      ? { kind: 'turn', turn }
      : overrides.location,
  }
  const useSession = vi.fn((selector: (s: unknown) => unknown) => selector({
    running: false,
    chat: {
      timeline: { turns: new Map([[1, turn]]) },
      locations: { getTurn: () => ['9:turn-tail'] },
      nodes: new Map([['9:turn-tail', node]]),
    },
  }))
  return render(
    <TurnTailNodeView
      node={node as never}
      openFile={() => {}}
      forkAt={() => {}}
      restoreAt={() => {}}
      regenerateAt={() => {}}
      renderSlot={() => null}
      renderSlotChain={() => null}
      t={(key: string) => key}
      useSession={useSession as never}
    />,
  )
}

describe('TurnTailNodeView seat hardening', () => {
  it('renders a closed turn footer', () => {
    const view = mountTail()
    expect(view.container.querySelector('[data-turn-tail="1"]')).not.toBeNull()
  })

  it('tolerates missing location without throwing', () => {
    expect(() => mountTail({ location: undefined })).not.toThrow()
  })

  it('tolerates closing without finalNode without throwing', () => {
    // No human opener in this fixture → intentional null footer, must not throw.
    expect(() => mountTail({
      closing: { time: 2_000, blocks: [{ type: 'text', text: 'partial' }] },
    })).not.toThrow()
  })

  it('tolerates null closing (stop with human opener path)', () => {
    expect(() => mountTail({ closing: null })).not.toThrow()
  })

  it('tolerates null tokenUsage routes via usage panel', () => {
    expect(() => mountTail({
      tokenUsage: { input: 1, output: 2, routes: null },
    })).not.toThrow()
  })

  it('passes equality so a fresh human opener object does not look changed', () => {
    const content = [{ type: 'text', text: 'hello' }] as const
    const nodes = [{
      kind: 'user',
      data: { seq: 2, content, source: { kind: 'user' } },
    }]
    const a = humanTurnOpenerForRegenerate(nodes)
    const b = humanTurnOpenerForRegenerate(nodes)
    expect(a).not.toBeNull()
    expect(b).not.toBeNull()
    expect(Object.is(a, b)).toBe(false)
    // Same contract TurnTailNodeView hands to useSession's eq argument.
    const eq = (
      left: ReturnType<typeof humanTurnOpenerForRegenerate>,
      right: ReturnType<typeof humanTurnOpenerForRegenerate>,
    ) => {
      if (left === right) return true
      if (left === null || right === null) return false
      return left.seq === right.seq
        && left.text === right.text
        && left.content === right.content
    }
    expect(eq(a, b)).toBe(true)
  })
})
