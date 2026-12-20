/**
 * Notifier: microtask/frame batching, rebuild-before-notify ordering,
 * no-listener laziness, synchronous notifyNow, and unsubscribe.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Notifier } from '../src/client/sessions/notifier.ts'

const microtask = (): Promise<void> => new Promise((resolve) => { queueMicrotask(resolve) })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Notifier', () => {
  it('collapses N markDirty calls into one flush, rebuilding before notifying', async () => {
    const order: string[] = []
    const notifier = new Notifier(() => order.push('rebuild'))
    notifier.subscribe(() => order.push('notify'))
    notifier.markDirty()
    notifier.markDirty()
    notifier.markDirty()
    expect(order).toEqual([]) // nothing until the microtask boundary
    await microtask()
    expect(order).toEqual(['rebuild', 'notify'])
  })

  it('skips rebuild with zero listeners and ensureFresh rebuilds lazily exactly once', async () => {
    let rebuilds = 0
    const notifier = new Notifier(() => { rebuilds++ })
    notifier.markDirty()
    await microtask()
    expect(rebuilds).toBe(0) // lazy: kept dirty
    notifier.ensureFresh()
    expect(rebuilds).toBe(1)
    notifier.ensureFresh()
    expect(rebuilds).toBe(1) // clean: no second rebuild
  })

  it('defers markDirty during rebuild so consecutive ensureFresh stay stable', async () => {
    // Regression (Chat abdicate): rebuild → markFrameDirty flipped dirty mid-pass,
    // so React uSES saw a new snapshot identity on every getSnapshot.
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback)
      return frames.length
    })
    let rebuilds = 0
    let cache = { n: 0 }
    const notifier = new Notifier(() => {
      rebuilds++
      notifier.markFrameDirty()
      cache = { n: rebuilds }
    })
    notifier.subscribe(() => undefined)
    notifier.notifyNow()
    expect(rebuilds).toBe(1)
    const first = cache
    notifier.ensureFresh()
    notifier.ensureFresh()
    expect(cache).toBe(first)
    expect(rebuilds).toBe(1)
    await microtask()
    expect(frames).toHaveLength(1)
    frames.shift()!(0)
    expect(rebuilds).toBe(2)
  })

  it('notifyNow runs listeners synchronously (controlled-input contract)', () => {
    const order: string[] = []
    const notifier = new Notifier(() => order.push('rebuild'))
    notifier.subscribe(() => order.push('notify'))
    notifier.notifyNow()
    expect(order).toEqual(['rebuild', 'notify']) // before returning, no microtask needed
  })

  it('notifyNow with zero listeners stays lazy like markDirty', () => {
    let rebuilds = 0
    const notifier = new Notifier(() => { rebuilds++ })
    notifier.notifyNow()
    expect(rebuilds).toBe(0)
    notifier.ensureFresh()
    expect(rebuilds).toBe(1)
  })

  it('a scheduled flush after notifyNow already flushed is a no-op', async () => {
    let rebuilds = 0
    const notifier = new Notifier(() => { rebuilds++ })
    notifier.subscribe(() => undefined)
    notifier.markDirty() // schedules the microtask flush
    notifier.notifyNow() // flushes synchronously, clears dirty
    await microtask() // the scheduled flush finds dirty=false
    expect(rebuilds).toBe(1)
  })

  it('collapses frame-dirty changes into one cumulative frame publication', () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback)
      return frames.length
    })
    const order: string[] = []
    const notifier = new Notifier(() => order.push('rebuild'))
    notifier.subscribe(() => order.push('notify'))

    notifier.markFrameDirty()
    notifier.markFrameDirty()
    notifier.markFrameDirty()

    expect(order).toEqual([])
    expect(frames).toHaveLength(1)
    frames.shift()!(0)
    expect(order).toEqual(['rebuild', 'notify'])
  })

  it('paints the next stream change on the next frame, with no artificial gap', () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback)
      return frames.length
    })
    let notifications = 0
    const notifier = new Notifier(() => undefined)
    notifier.subscribe(() => { notifications++ })

    notifier.markFrameDirty()
    expect(frames).toHaveLength(1)
    frames.shift()!(0)
    expect(notifications).toBe(1)

    // The previous flush just landed on this frame. The next stream change arms
    // immediately: the old 48–160ms paint budget is what made Stop / queue /
    // steer clicks wait behind the transcript.
    notifier.markFrameDirty()
    expect(frames).toHaveLength(1)
    frames.shift()!(0)
    expect(notifications).toBe(2)
  })

  it('coalesces every delta inside one frame into a single paint', () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback)
      return frames.length
    })
    let notifications = 0
    const notifier = new Notifier(() => undefined)
    notifier.subscribe(() => { notifications++ })

    for (let i = 0; i < 50; i++) notifier.markFrameDirty()
    expect(frames).toHaveLength(1)
    frames.shift()!(0)
    expect(notifications).toBe(1)
  })

  it('keeps a token storm bounded by the frame clock, not by the delta rate', () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback)
      return frames.length
    })
    let paints = 0
    const notifier = new Notifier(() => { paints += 1 })
    notifier.subscribe(() => undefined)

    // 400 deltas arriving before the frame boundary: one arm, one paint. A delta
    // storm cannot outrun the frame clock, and it does not pay a gap either.
    for (let i = 0; i < 400; i++) notifier.markFrameDirty()
    expect(frames).toHaveLength(1)
    frames.shift()!(0)
    expect(paints).toBe(1)
  })
  it('lets a structural microtask publication supersede a pending frame', async () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback)
      return frames.length
    })
    let notifications = 0
    const notifier = new Notifier(() => undefined)
    notifier.subscribe(() => { notifications++ })

    notifier.markFrameDirty()
    notifier.markDirty()
    await microtask()
    expect(notifications).toBe(1)

    frames.shift()!(0)
    expect(notifications).toBe(1)
  })

  it('falls back to microtask batching when animation frames are unavailable', async () => {
    vi.stubGlobal('requestAnimationFrame', undefined)
    let notifications = 0
    const notifier = new Notifier(() => undefined)
    notifier.subscribe(() => { notifications++ })

    notifier.markFrameDirty()
    notifier.markFrameDirty()
    expect(notifications).toBe(0)
    await microtask()
    expect(notifications).toBe(1)
  })

  it('unsubscribed listeners stop receiving notifications', async () => {
    let calls = 0
    const notifier = new Notifier(() => undefined)
    const unsubscribe = notifier.subscribe(() => { calls++ })
    notifier.notifyNow()
    expect(calls).toBe(1)
    unsubscribe()
    notifier.markDirty()
    await microtask()
    notifier.notifyNow()
    expect(calls).toBe(1)
  })

  it('one throwing listener does not rob the rest of the round', () => {
    const order: string[] = []
    const notifier = new Notifier(() => order.push('rebuild'))
    notifier.subscribe(() => { order.push('before'); throw new Error('bad subscriber') })
    notifier.subscribe(() => { order.push('after') })
    const errors: unknown[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args[0])
    })
    notifier.notifyNow()
    expect(order).toEqual(['rebuild', 'before', 'after'])
    expect(errors).toHaveLength(1)
    spy.mockRestore()
  })

  it('ensureFresh restores dirty when rebuild throws so the next pull retries', () => {
    let attempts = 0
    const notifier = new Notifier(() => {
      attempts += 1
      if (attempts === 1) throw new Error('projection hole')
    })
    notifier.markDirty()
    expect(() => notifier.ensureFresh()).toThrow('projection hole')
    expect(attempts).toBe(1)
    // Without dirty restore this second pull would no-op and leave Chat stuck
    // on the pre-throw snapshot until remount (refresh).
    expect(() => notifier.ensureFresh()).not.toThrow()
    expect(attempts).toBe(2)
  })

  it('flush recovers a one-shot rebuild throw without a second markDirty', async () => {
    let attempts = 0
    const notifier = new Notifier(() => {
      attempts += 1
      if (attempts === 1) throw new Error('turn-tail location data')
    })
    let notifications = 0
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    notifier.subscribe(() => { notifications++ })
    notifier.markDirty()
    // Drain the scheduled flush and its deferred recovery (recovery is queued
    // inside the first flush, so one await can settle both before the test
    // continuation — assert the settled pair).
    await microtask()
    await microtask()
    expect(attempts).toBe(2)
    expect(notifications).toBe(1)
    spy.mockRestore()
  })

  it('stops after one recovery when rebuild stays broken (no infinite microtask spin)', async () => {
    let attempts = 0
    const notifier = new Notifier(() => {
      attempts += 1
      throw new Error('sticky projection')
    })
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    notifier.subscribe(() => undefined)
    notifier.markDirty()
    await microtask()
    await microtask()
    expect(attempts).toBe(2)
    await microtask()
    await microtask()
    expect(attempts).toBe(2)
    // A later host dirty gets a fresh one-shot recovery budget.
    notifier.markDirty()
    await microtask()
    await microtask()
    expect(attempts).toBe(4)
    await microtask()
    await microtask()
    expect(attempts).toBe(4)
    spy.mockRestore()
  })

  it('re-arms a frame publication the suspended animation clock never delivered', () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback)
      return frames.length
    })
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    let notifications = 0
    const notifier = new Notifier(() => undefined)
    notifier.subscribe(() => { notifications++ })

    notifier.markFrameDirty()
    expect(frames).toHaveLength(1)
    now.mockReturnValue(1_100)
    notifier.markFrameDirty()
    expect(frames).toHaveLength(1) // inside the frame window: still one batch
    now.mockReturnValue(1_400)
    notifier.markFrameDirty()
    expect(frames).toHaveLength(2) // stalled: re-armed instead of swallowed

    frames[1]!(0)
    expect(notifications).toBe(1)
    frames[0]!(0) // superseded: retired by the generation bump
    expect(notifications).toBe(1)
    now.mockRestore()
  })

  it('drains a publication stranded by a hidden window on the wake edge', async () => {
    // The wake listener binds once per document, so this case needs a fresh
    // module instance — the lane's own jsdom document is already bound by
    // whichever frame case ran first.
    vi.resetModules()
    const listeners = new Map<string, () => void>()
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      addEventListener: (type: string, listener: () => void) => { listeners.set(type, listener) },
    })
    vi.stubGlobal('requestAnimationFrame', () => 1) // armed, never delivered
    const { Notifier: FreshNotifier } = await import('../src/client/sessions/notifier.ts')
    let notifications = 0
    const notifier = new FreshNotifier(() => undefined)
    notifier.subscribe(() => { notifications++ })

    notifier.markFrameDirty()
    expect(notifications).toBe(0)
    listeners.get('visibilitychange')!()
    expect(notifications).toBe(1)
  })
})
