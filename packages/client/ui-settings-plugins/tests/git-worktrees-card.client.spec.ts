import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  GIT_WORKTREES_ENTRY_ID,
  GitWorktreesCardController,
} from '../src/client/git-worktrees-card-controller.ts'

describe('GitWorktreesCardController', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('injects hooks.gitWorktreesCard (not a raw useSnapshot)', async () => {
    const list = vi.fn(async () => ({
      ok: true as const,
      value: {
        entries: [{ entryId: GIT_WORKTREES_ENTRY_ID, enabled: false }],
      },
    }))
    const setEnabled = vi.fn(async () => ({ ok: true as const }))
    const ctrl = new GitWorktreesCardController({ list, setEnabled })
    const face = ctrl.inject()
    expect(face.hooks.gitWorktreesCard).toBeDefined()
    expect(typeof face.hooks.gitWorktreesCard.getSnapshot).toBe('function')
    expect(typeof face.hooks.gitWorktreesCard.subscribe).toBe('function')
    expect(typeof face.setEnabled).toBe('function')
    await vi.waitFor(() => {
      expect(face.hooks.gitWorktreesCard.getSnapshot().available).toBe(true)
    })
    expect(face.hooks.gitWorktreesCard.getSnapshot().enabled).toBe(false)
    expect(face.hooks.gitWorktreesCard.getSnapshot().failed).toBe(false)
    ctrl.dispose()
  })

  it('stays writable when inventory omits the row (Plugins config card)', async () => {
    const list = vi.fn(async () => ({
      ok: true as const,
      value: { entries: [] },
    }))
    const setEnabled = vi.fn(async () => ({ ok: true as const }))
    const ctrl = new GitWorktreesCardController({ list, setEnabled })
    const face = ctrl.inject()
    expect(face.hooks.gitWorktreesCard.getSnapshot().available).toBe(true)
    await vi.waitFor(() => {
      expect(face.hooks.gitWorktreesCard.getSnapshot().failed).toBe(true)
    })
    expect(face.hooks.gitWorktreesCard.getSnapshot().available).toBe(true)
    ctrl.dispose()
  })

  it('keeps the switch writable when list fails and retries', async () => {
    vi.useFakeTimers()
    const list = vi.fn()
      .mockResolvedValueOnce({ ok: false as const })
      .mockResolvedValueOnce({
        ok: true as const,
        value: {
          entries: [{ entryId: GIT_WORKTREES_ENTRY_ID, enabled: true }],
        },
      })
    const setEnabled = vi.fn(async () => ({ ok: true as const }))
    const ctrl = new GitWorktreesCardController({ list, setEnabled })
    const face = ctrl.inject()
    await vi.waitFor(() => {
      expect(face.hooks.gitWorktreesCard.getSnapshot().failed).toBe(true)
    })
    expect(face.hooks.gitWorktreesCard.getSnapshot().available).toBe(true)
    await vi.advanceTimersByTimeAsync(1_300)
    await vi.waitFor(() => {
      expect(face.hooks.gitWorktreesCard.getSnapshot().enabled).toBe(true)
      expect(face.hooks.gitWorktreesCard.getSnapshot().failed).toBe(false)
    })
    ctrl.dispose()
  })

  it('toggles via setEnabled with a real boolean', async () => {
    const list = vi.fn(async () => ({
      ok: true as const,
      value: {
        entries: [{ entryId: GIT_WORKTREES_ENTRY_ID, enabled: false }],
      },
    }))
    const setEnabled = vi.fn(async () => ({ ok: true as const }))
    const ctrl = new GitWorktreesCardController({ list, setEnabled })
    const face = ctrl.inject()
    await vi.waitFor(() => {
      expect(face.hooks.gitWorktreesCard.getSnapshot().failed).toBe(false)
    })
    face.setEnabled(true)
    await vi.waitFor(() => {
      expect(setEnabled).toHaveBeenCalledWith(GIT_WORKTREES_ENTRY_ID, true)
    })
    face.setEnabled(false)
    await vi.waitFor(() => {
      expect(setEnabled).toHaveBeenCalledWith(GIT_WORKTREES_ENTRY_ID, false)
    })
    ctrl.dispose()
  })
})
