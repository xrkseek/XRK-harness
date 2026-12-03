// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@xrkseek/client-test-runtime'
import type { SessionId } from '@xrkseek/client-runtime/client'
import {
  WaitYieldDock,
  type WaitYieldDockProps,
} from '../src/client/skeleton/WaitYieldDock.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const t: WaitYieldDockProps['t'] = makeTranslate(zh)

type Wait = NonNullable<Parameters<WaitYieldDockProps['useSession']>[0] extends
  (s: infer S) => unknown ? S extends { waitYield: infer W } ? W : never : never>

function props(
  wait: Wait,
  yieldWait: WaitYieldDockProps['yieldWait'] = vi.fn(),
): WaitYieldDockProps {
  return {
    sessionId: 's' as SessionId,
    useSession: <T,>(sel: (s: { waitYield: Wait }) => T) => sel({ waitYield: wait }),
    yieldWait,
    t,
  } as unknown as WaitYieldDockProps
}

function clickDetach(): void {
  const dock = screen.getByTestId('wait-yield-dock')
  const button = dock.querySelector('button')
  expect(button).toBeTruthy()
  fireEvent.click(button!)
}

describe('WaitYieldDock', () => {
  it('hides when no waitYield is active', () => {
    const { container } = render(<WaitYieldDock {...props(null)} />)
    expect(container.innerHTML).toBe('')
  })

  it('shows kind and label from waitYield', () => {
    render(<WaitYieldDock {...props({ kind: 'wait_agent', label: 'researcher', count: 1 })} />)
    expect(screen.getByTestId('wait-yield-dock')).toBeTruthy()
    expect(screen.getByText(zh['wait.dock.kind.wait_agent'])).toBeTruthy()
    expect(screen.getByText('researcher')).toBeTruthy()
  })

  it('uses peer caption (not 子任务) for peer_wait', () => {
    render(<WaitYieldDock {...props({ kind: 'peer_wait', label: 'peer-a', count: 1 })} />)
    expect(screen.getByText(zh['wait.dock.caption.peer'])).toBeTruthy()
    expect(screen.queryByText(zh['wait.dock.caption'])).toBeNull()
  })

  it('surfaces stacked count — stop ends every live wait', () => {
    render(<WaitYieldDock {...props({ kind: 'wait_agent', label: 'a', count: 2 })} />)
    const dock = screen.getByTestId('wait-yield-dock')
    expect(dock.getAttribute('data-count')).toBe('2')
    expect(screen.getByText(zh['wait.dock.captionMulti'].replace('{count}', '2'))).toBeTruthy()
  })

  it('calls yieldWait and shows error on failure', async () => {
    const yieldWait = vi.fn().mockResolvedValue({
      ok: false as const,
      message: 'wait.dock.unavailable',
    })
    render(<WaitYieldDock {...props({ kind: 'peer_wait', count: 1 }, yieldWait)} />)
    clickDetach()
    expect(yieldWait).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(zh['wait.dock.unavailable'])
    })
  })

  it('announces already-idle with a toast', async () => {
    const yieldWait = vi.fn().mockResolvedValue({ ok: true as const, detached: false })
    render(<WaitYieldDock {...props({ kind: 'subagent_foreground', label: 'child', count: 1 }, yieldWait)} />)
    clickDetach()
    await waitFor(() => {
      expect(screen.getByText(zh['wait.dock.none'])).toBeTruthy()
    })
  })
})
