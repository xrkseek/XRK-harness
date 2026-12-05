/** @vitest-environment jsdom */
import { describe, expect, it, vi } from 'vitest'
import {
  bindBounceToFloorBubbleLift,
  buildFloorBubbleLiftKeyframes,
  createFloorBubbleLiftHandle,
  FLOOR_BUBBLE_FIRST_PEAK_MS,
  FLOOR_BUBBLE_PENDING_PULSE_MS,
} from '../src/client/presence-floor-bubble-lift.ts'
import { EB_VIEW_H, FLOOR_BUBBLE_BOUNCE_SEGS } from '../src/client/presence-floor-align.ts'

describe('buildFloorBubbleLiftKeyframes', () => {
  it('emits peak/land pairs for every BOUNCE_SEGS entry', () => {
    const frames = buildFloorBubbleLiftKeyframes(72)
    expect(frames.length).toBe(1 + FLOOR_BUBBLE_BOUNCE_SEGS.length * 2)
    expect(FLOOR_BUBBLE_FIRST_PEAK_MS).toBe(250)
  })
})

describe('createFloorBubbleLiftHandle', () => {
  function mountPlaque(): HTMLParagraphElement {
    const el = document.createElement('p')
    const root = document.createElement('div')
    root.setAttribute('data-overview-presence', '')
    const stage = document.createElement('button')
    Object.defineProperty(stage, 'getBoundingClientRect', {
      value: () => ({
        height: 72, width: 72, top: 0, left: 0, bottom: 72, right: 72, x: 0, y: 0, toJSON() {},
      }),
    })
    root.append(stage, el)
    document.body.append(root)
    return el
  }

  it('rage-click while climbing seeks to first peak instead of restarting at 0', () => {
    vi.useFakeTimers()
    const el = mountPlaque()
    let currentTime = 0
    const cancel = vi.fn()
    const addEventListener = vi.fn()
    const animate = vi.fn(() => {
      currentTime = 0
      return {
        cancel,
        addEventListener,
        playState: 'running' as AnimationPlayState,
        get currentTime() {
          return currentTime
        },
        set currentTime(v: number) {
          currentTime = v
        },
      }
    })
    el.animate = animate as unknown as typeof el.animate

    const lift = createFloorBubbleLiftHandle(1329, 250)
    lift.attach(el)
    vi.advanceTimersByTime(220)

    lift.pulse()
    expect(animate).toHaveBeenCalledTimes(1)
    currentTime = 80

    lift.pulse()
    // Seek — must NOT cancel+restart
    expect(cancel).not.toHaveBeenCalled()
    expect(animate).toHaveBeenCalledTimes(1)
    expect(currentTime).toBe(250)

    currentTime = 400
    lift.pulse()
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(animate).toHaveBeenCalledTimes(2)

    lift.dispose()
    document.body.replaceChildren()
    vi.useRealTimers()
  })

  it('pulses the plaque on every bounce() call via bind', () => {
    const raw = vi.fn()
    const ball = { bounce: raw }
    const pulse = vi.fn()
    bindBounceToFloorBubbleLift(ball, {
      pulse,
      attach: () => {},
      dispose: () => {},
    })
    ball.bounce?.()
    ball.bounce?.()
    expect(raw).toHaveBeenCalledTimes(2)
    expect(pulse).toHaveBeenCalledTimes(2)
  })

  it('flushes a bounce that happened before the plaque mounted (first click)', () => {
    const el = mountPlaque()
    const animate = vi.fn(() => ({
      cancel: vi.fn(),
      addEventListener: vi.fn(),
      playState: 'running' as AnimationPlayState,
      currentTime: 0,
    }))
    el.animate = animate as unknown as typeof el.animate

    const lift = createFloorBubbleLiftHandle(1329, 250)
    // Click path: bounce → pulse while React has not painted the plaque yet.
    lift.pulse()
    expect(animate).not.toHaveBeenCalled()

    lift.attach(el)
    expect(animate).toHaveBeenCalledTimes(1)
    expect(el.getAttribute('data-lift')).toBe('bounce')
    expect(el.hasAttribute('data-enter')).toBe(false)

    lift.dispose()
    document.body.replaceChildren()
  })

  it('re-pulses after React tears the plaque down mid-lift (ref null → remount)', () => {
    const el = mountPlaque()
    const el2 = mountPlaque()
    const animate = vi.fn(() => ({
      cancel: vi.fn(),
      addEventListener: vi.fn(),
      playState: 'running' as AnimationPlayState,
      currentTime: 0,
    }))
    el.animate = animate as unknown as typeof el.animate
    el2.animate = animate as unknown as typeof el2.animate

    const lift = createFloorBubbleLiftHandle(1329, 250)
    lift.pulse()
    lift.attach(el)
    expect(animate).toHaveBeenCalledTimes(1)

    lift.attach(null)
    lift.attach(el2)
    expect(animate).toHaveBeenCalledTimes(2)
    expect(el2.getAttribute('data-lift')).toBe('bounce')

    lift.dispose()
    document.body.replaceChildren()
  })

  it('drops a stale pending pulse after TTL so later plaques do not inherit a bounce', () => {
    vi.useFakeTimers()
    const el = mountPlaque()
    const animate = vi.fn(() => ({
      cancel: vi.fn(),
      addEventListener: vi.fn(),
      playState: 'running' as AnimationPlayState,
      currentTime: 0,
    }))
    el.animate = animate as unknown as typeof el.animate

    const lift = createFloorBubbleLiftHandle(1329, 250, FLOOR_BUBBLE_PENDING_PULSE_MS)
    lift.pulse()
    vi.advanceTimersByTime(FLOOR_BUBBLE_PENDING_PULSE_MS + 50)
    lift.attach(el)
    expect(animate).not.toHaveBeenCalled()
    expect(el.getAttribute('data-enter')).toBe('')

    lift.dispose()
    document.body.replaceChildren()
    vi.useRealTimers()
  })
})
