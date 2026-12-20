/**
 * PresenceBall must not mark the stage ready before EmotionBall paints —
 * otherwise Overview 老板 shows an empty bordered seat while the spinner is gone.
 * Cancelled creates (Settings look hydrate remount) must not promote a dead canvas.
 */
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMOTION_BALL_SDK_REV } from '@xrkseek/client-ui-primitives'
import { PresenceBall, bindPresenceSettingsRuntime } from '../src/client/PresenceBall.tsx'
import { PresenceSettingsRuntime } from '../src/client/presence-settings-runtime.ts'
import {
  DEFAULT_PRESENCE_ENABLED,
  type PresenceSettings,
} from '../src/presence-settings.ts'
import type { SettingsScope, SettingsScopeSnapshot } from '@xrkseek/client-runtime/client'

function presenceScope(
  initial?: Partial<PresenceSettings>,
): SettingsScope<PresenceSettings> {
  let snapshot: SettingsScopeSnapshot<PresenceSettings> = {
    status: 'ready',
    value: {
      enabled: DEFAULT_PRESENCE_ENABLED,
      shape: 'blob',
      color: 'cream',
      kit: 'none',
      kitHat: 'none',
      kitGlasses: 'none',
      kitHeld: 'none',
      overlayHat: '',
      overlayGlasses: '',
      overlayHeld: '',
      stickers: '[]',
      ...initial,
    },
    revision: 0,
    writable: true,
  }
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    set: async () => undefined,
    unset: async () => undefined,
    patch: async () => undefined,
  }
}

type BallHandle = {
  destroy: ReturnType<typeof vi.fn>
  on: (evt: string, cb: () => void) => BallHandle
  setEmotion: ReturnType<typeof vi.fn>
  setGaze: ReturnType<typeof vi.fn>
  handleAIMessage: ReturnType<typeof vi.fn>
  setActive: ReturnType<typeof vi.fn>
  _emit: (evt: string) => void
}

function makeHandle(): BallHandle {
  const listeners = new Map<string, Array<() => void>>()
  const handle: BallHandle = {
    destroy: vi.fn(),
    setEmotion: vi.fn(),
    setGaze: vi.fn(),
    handleAIMessage: vi.fn(),
    setActive: vi.fn(),
    on(evt, cb) {
      const list = listeners.get(evt) ?? []
      list.push(cb)
      listeners.set(evt, list)
      return handle
    },
    _emit(evt) {
      for (const cb of listeners.get(evt) ?? []) cb()
    },
  }
  return handle
}

function stubWorkerEmotionBall(create: () => BallHandle): void {
  document.documentElement.dataset.xrkPresenceRev = EMOTION_BALL_SDK_REV
  vi.stubGlobal('EmotionBall', {
    create,
    canOffscreen: () => true,
    renderBackend: 'worker',
  })
}

describe('PresenceBall ready gate', () => {
  beforeEach(() => {
    bindPresenceSettingsRuntime(new PresenceSettingsRuntime(presenceScope()))
  })

  afterEach(() => {
    cleanup()
    delete document.documentElement.dataset.xrkPresenceRev
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('keeps the spinner until EmotionBall emits ready (worker path)', async () => {
    const handle = makeHandle()
    const create = vi.fn(() => handle)
    stubWorkerEmotionBall(create)

    const { container, unmount } = render(
      <PresenceBall
        sessionId="s-boss"
        turnActive={false}
        runningJobs={0}
        runningSubs={0}
        fleetHealth="ok"
        engineActive
        t={(k) => k}
        loadingLabel="loading"
        errorLabel="error"
      />,
    )

    await waitFor(() => { expect(create).toHaveBeenCalled() })
    expect(container.querySelector('button[aria-busy="true"]')).toBeTruthy()
    expect(container.querySelector('[data-ready]')).toBeNull()

    act(() => { handle._emit('ready') })
    await waitFor(() => {
      expect(container.querySelector('button[aria-busy="true"]')).toBeNull()
      expect(container.querySelector('[data-ready]')).toBeTruthy()
    })
    unmount()
  })

  it('destroys a cancelled create instead of promoting a blank seat', async () => {
    const handle = makeHandle()
    const create = vi.fn(() => handle)
    stubWorkerEmotionBall(create)

    const props = {
      sessionId: 's-boss',
      turnActive: false,
      runningJobs: 0,
      runningSubs: 0,
      fleetHealth: 'ok' as const,
      t: (k: string) => k,
      loadingLabel: 'loading',
      errorLabel: 'error',
    }
    const { rerender, container } = render(
      <PresenceBall {...props} engineActive />,
    )
    await waitFor(() => { expect(create).toHaveBeenCalled() })

    // Tear down before ready (Overview remount / Settings look hydrate).
    act(() => { rerender(<PresenceBall {...props} engineActive={false} />) })
    await waitFor(() => { expect(handle.destroy).toHaveBeenCalled() })

    act(() => { handle._emit('ready') })
    expect(container.querySelector('[data-ready]')).toBeNull()
  })
})
