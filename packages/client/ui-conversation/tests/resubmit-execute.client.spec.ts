// @vitest-environment jsdom

// Edit-resubmit execution: ISessions.truncate is Promise<void> (throws on
// failure). A failed cut must stop before the re-prompt and surface in the
// composer strip — never read `.ok` on the void return.

import { describe, expect, it, vi } from 'vitest'
import type { ISessions } from '@xrkseek/client-runtime/client'
import {
  echoFromPromptParts,
  executeResubmitAfterChoice,
} from '../src/client/chat/resubmit-execute.ts'

const SID = 's1'

describe('echoFromPromptParts', () => {
  it('skips modelOnly overflow captions so regenerate echo stays clean', () => {
    const echo = echoFromPromptParts([
      { type: 'text', text: '看看这些图' },
      {
        type: 'text',
        text: '[溢出附件未直传；请用 read_file / read_image 按路径读取：@C:/a.png]',
        modelOnly: true,
      },
    ])
    expect(echo.text).toBe('看看这些图')
    expect(echo.text).not.toContain('溢出')
  })
})

function makeSessions(opts: {
  readonly truncateOk?: boolean
  readonly live?: boolean
  /** `/rollback` outcome: restored, no such command on this face, or failed. */
  readonly rollback?: 'ok' | 'unmatched' | 'failed' | 'outcome-error'
} = { truncateOk: true }) {
  const prompt = vi.fn(async () => ({ ok: true as const, value: { accepted: true as const } }))
  const reportError = vi.fn()
  const command = vi.fn(async () =>
    opts.rollback === 'failed'
      ? {
        ok: false as const,
        error: { code: 'rollback-failed' as const, message: 'checkpoint missing' },
      }
      : opts.rollback === 'outcome-error'
        ? {
          ok: true as const,
          value: {
            matched: true,
            outcome: { kind: 'error' as const, text: 'Unknown checkpoint seq:7. Try /rollback to list.' },
          },
        }
      : { ok: true as const, value: { matched: opts.rollback !== 'unmatched' } },
  )
  const cancel = vi.fn(async () => ({ ok: true as const, value: { accepted: true as const } }))
  const truncate = vi.fn(async () => {
    if (opts.truncateOk === false) {
      throw new Error('session truncate failed: truncate-failed: cut failed')
    }
  })
  const beginSubmission = vi.fn((input: {
    readonly onRetire?: (retirement: { readonly reason: 'observed' | 'failed' }) => void
  }) => ({
    requestId: 'req-resubmit',
    abandon: vi.fn(() => {
      input.onRetire?.({ reason: 'failed' })
    }),
  }))
  const session = {
    prompt,
    reportError,
    command,
    cancel,
    beginSubmission,
    exclusiveBeforeSeqForWireSeq: (seq: number) => Math.max(0, Math.floor(seq) - 1),
    getSnapshot: () => ({
      running: opts.live === true,
      runningCalls: [],
      partial: null,
    }),
  }
  const sessions = {
    binding: () => ({ session }),
    truncate,
  }
  return {
    sessions: sessions as unknown as ISessions,
    prompt,
    reportError,
    command,
    cancel,
    truncate,
  }
}

describe('executeResubmitAfterChoice', () => {
  it('stops before the re-prompt when the cut fails, and reports it', async () => {
    const s = makeSessions({ truncateOk: false })

    await executeResubmitAfterChoice(s.sessions, SID, {
      seq: 5,
      choice: 'keep-files',
      text: 'edited',
    })

    expect(s.truncate).toHaveBeenCalledWith({ sessionId: SID, beforeSeq: 4 })
    expect(s.prompt).not.toHaveBeenCalled()
    expect(s.reportError).toHaveBeenCalledWith(
      'resubmit',
      expect.objectContaining({
        code: 'internal',
        message: expect.stringContaining('cut failed'),
      }),
    )
  })

  it('does not crash when truncate resolves void (no .ok)', async () => {
    const s = makeSessions()
    await expect(
      executeResubmitAfterChoice(s.sessions, SID, {
        seq: 5,
        choice: 'keep-files',
        text: 'edited',
      }),
    ).resolves.toBeUndefined()
    expect(s.prompt).toHaveBeenCalledTimes(1)
  })

  it('re-prompts after a successful cut', async () => {
    const s = makeSessions()

    await executeResubmitAfterChoice(s.sessions, SID, {
      seq: 5,
      choice: 'keep-files',
      text: 'edited',
    })

    expect(s.truncate).toHaveBeenCalledWith({ sessionId: SID, beforeSeq: 4 })
    expect(s.prompt).toHaveBeenCalledTimes(1)
    expect(s.reportError).not.toHaveBeenCalled()
  })

  it('does not re-prompt on the delete path', async () => {
    const s = makeSessions()

    await executeResubmitAfterChoice(s.sessions, SID, { seq: 5, choice: 'keep-files' })

    expect(s.truncate).toHaveBeenCalledTimes(1)
    expect(s.prompt).not.toHaveBeenCalled()
  })

  it('rolls the workspace back before cutting, and lets the cut stop the live turn', async () => {
    const s = makeSessions({ live: true })

    await executeResubmitAfterChoice(s.sessions, SID, {
      seq: 7,
      choice: 'revert-files',
      text: 'edited',
    })

    expect(s.command).toHaveBeenCalledWith('/rollback seq:6')
    // Face `session.truncate` cancels an active drain itself (it drops the open
    // turn whose `turn/start` sits before the cut), so a separate cancel RPC
    // would only add a round trip the re-prompt then races.
    expect(s.cancel).not.toHaveBeenCalled()
    expect(s.prompt).toHaveBeenCalledTimes(1)
    // rollback → truncate ordering matters: the rollback needs the
    // pre-cut seq to address its checkpoint.
    const order = [
      s.command.mock.invocationCallOrder[0]!,
      s.truncate.mock.invocationCallOrder[0]!,
    ]
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  // "Revert the files" that silently reverts nothing is worse than refusing:
  // the conversation would be cut while the workspace stayed behind, and the
  // user would be told neither half. Stop before the cut and name the reason.
  it('keeps the conversation when the workspace cannot roll back', async () => {
    const s = makeSessions({ live: true, rollback: 'failed' })

    await executeResubmitAfterChoice(s.sessions, SID, {
      seq: 7,
      choice: 'revert-files',
      text: 'edited',
    })

    expect(s.command).toHaveBeenCalledWith('/rollback seq:6')
    expect(s.truncate).not.toHaveBeenCalled()
    expect(s.prompt).not.toHaveBeenCalled()
    expect(s.reportError).toHaveBeenCalledWith(
      'resubmit',
      expect.objectContaining({
        message: expect.stringContaining('checkpoint missing'),
      }),
    )
  })

  it('treats a face without /rollback as a failed revert', async () => {
    const s = makeSessions({ rollback: 'unmatched' })

    await executeResubmitAfterChoice(s.sessions, SID, {
      seq: 3,
      choice: 'revert-files',
    })

    expect(s.truncate).not.toHaveBeenCalled()
    expect(s.reportError).toHaveBeenCalledTimes(1)
  })

  // `/rollback` may match the command yet fail inside the outcome (unknown
  // checkpoint / no checkpoint at-or-before seq). That is still a failed
  // revert — never cut the conversation on it.
  it('treats a matched /rollback with an error outcome as a failed revert', async () => {
    const s = makeSessions({ live: true, rollback: 'outcome-error' })

    await executeResubmitAfterChoice(s.sessions, SID, {
      seq: 7,
      choice: 'revert-files',
      text: 'edited',
    })

    expect(s.command).toHaveBeenCalledWith('/rollback seq:6')
    expect(s.truncate).not.toHaveBeenCalled()
    expect(s.prompt).not.toHaveBeenCalled()
    expect(s.reportError).toHaveBeenCalledWith(
      'resubmit',
      expect.objectContaining({
        message: expect.stringContaining('Unknown checkpoint'),
      }),
    )
  })
})
