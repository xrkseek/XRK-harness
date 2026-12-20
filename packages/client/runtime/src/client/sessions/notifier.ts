// Notifier: subscription + batched notification primitive shared by Session and
// SessionManager. Semantics: N markDirty calls collapse into one microtask flush, while
// N markFrameDirty calls collapse into one animation-frame flush;
// the flush rebuilds the snapshot cache BEFORE notifying (useSyncExternalStore requires a stable
// getSnapshot reference). With no listeners the rebuild is skipped and only the dirty bit is set
// (keeps frame storms cheap); the next getSnapshot rebuilds lazily.
//
// Freshness and notification are SEPARATE bits: a pull (ensureFresh) between
// markDirty and the scheduled flush rebuilds the snapshot but must not
// swallow the notification — push subscribers (object-layer watchers) would
// otherwise starve whenever any reader pulls first.
//
// Batching contract is DSH's, deliberately and completely:
// - `markDirty` → one microtask flush (structural).
// - `markFrameDirty` → one paint per animation frame. A delta storm can never
//   paint more than once per frame, and never less.
// - `notifyNow` → synchronous (controlled-input contract).
//
// What is deliberately NOT here: a minimum paint gap, an adaptive paint budget,
// `isInputPending` yielding, and `scheduler.postTask` priority. Those were
// XRK-only inventions meant to survive an expensive Markdown paint. Measured
// against DSH they only moved the cost from "one heavy frame" to "every click
// waits for the next 48–160ms paint": `host/session-status` rides a microtask
// and therefore flipped the header ball and the send button to idle while the
// body was still draining queued deltas, and Stop / queue / steer clicks queued
// behind the paint budget. The frame clock already bounds a storm at one paint
// per frame; a paint that is genuinely too expensive has to be made cheaper, not
// spaced out.
//
// The one guard that stays is a recovery, not a throttle: a frame publication
// whose callback never lands (Chromium suspends rAF for a hidden or occluded
// window, and Desktop keeps the Electron default backgroundThrottling) is
// re-armed by the next stream change ({@link FRAME_STALL_MS}), and a wake edge
// drains whatever a suspended clock left pending. Without it the re-entrancy
// guard swallows every later markFrameDirty and a streaming reply stops painting
// until reload. It adds no latency to the normal path.
// Structural events already flush on a microtask (and drain coalesced tokens),
// so a same-window timer watchdog would only duplicate that path.

/**
 * A frame callback older than this is treated as LOST rather than late (window
 * hidden: rAF is suspended, not merely delayed) and re-armed by the next stream
 * change. A frame is ~16ms; the slack absorbs a slow frame without ever
 * re-scheduling per chunk.
 */
const FRAME_STALL_MS = 250

/** Frame publications whose callback has not landed yet (wake-edge recovery targets). */
const strandedFramePublications = new Set<() => void>()
let frameWakeBound = false

/** Structural host surface for the wake edge (browser build has a DOM; node tests do not). */
interface FrameWakeHost {
  readonly document?: {
    readonly visibilityState?: string
    addEventListener?(type: 'visibilitychange', listener: () => void): void
  }
  addEventListener?(type: 'pageshow', listener: () => void): void
}

/**
 * Bind the one wake listener per document that drains publications stranded by a
 * suspended frame clock. Idempotent; a no-op outside the browser.
 */
function bindFrameWake(): void {
  if (frameWakeBound) return
  const host = globalThis as unknown as FrameWakeHost
  const doc = host.document
  if (doc === undefined || doc.addEventListener === undefined) return
  frameWakeBound = true
  const wake = (): void => {
    if (doc.visibilityState === 'hidden') return
    // Copy: every straggler removes itself from the set as it fires.
    for (const publish of [...strandedFramePublications]) publish()
  }
  doc.addEventListener('visibilitychange', wake)
  host.addEventListener?.('pageshow', wake)
}

/** Subscription + batched notification primitive (shared by Session and SessionManager). */
export class Notifier {
  private listeners = new Set<() => void>()
  private dirty = false
  private notifyPending = false
  private scheduled: 'none' | 'microtask' | 'frame' = 'none'
  private scheduleGeneration = 0
  /** Outstanding frame publication while its callback has not landed (wake-edge handle). */
  private strandedFrame: (() => void) | null = null
  /** When the outstanding frame publication was armed (stall detection). */
  private frameArmedAt = 0
  /**
   * True while {@link rebuild} runs. Nested markDirty/markFrameDirty must not
   * flip `dirty` mid-rebuild — React uSES calls getSnapshot twice and a new
   * identity each call → Maximum update depth / Chat abdicate (0.8.22).
   */
  private rebuilding = false
  /** Coalesced dirties observed during rebuild; applied after the stack unwinds. */
  private deferredDuringRebuild: 'none' | 'microtask' | 'frame' = 'none'
  /**
   * Flush-path rebuild failures already scheduled for one deferred retry.
   * External markDirty / markFrameDirty / notifyNow reset this so a later
   * host event gets a fresh recovery budget; sticky holes must not spin.
   */
  private recoveryAttempts = 0

  /** @param rebuild - snapshot rebuild function injected by the owner (writes the owner's snapshotCache). */
  constructor(private readonly rebuild: () => void) {}

  /**
   * uSES subscription entry.
   * @param listener - change callback.
   * @returns the unsubscribe function.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** State-change entry: mark dirty and schedule the batched flush. */
  markDirty(): void {
    if (this.rebuilding) {
      this.deferredDuringRebuild = 'microtask'
      return
    }
    this.recoveryAttempts = 0
    this.dirty = true
    this.notifyPending = true
    if (this.scheduled === 'microtask') return
    this.schedule('microtask')
  }

  /**
   * Stream-change entry: mark dirty and publish the cumulative state at most
   * once per animation frame. Coalescing a token storm into one paint per frame
   * is the whole throttle — there is no artificial gap on top of it.
   */
  markFrameDirty(): void {
    if (this.rebuilding) {
      if (this.deferredDuringRebuild === 'none') this.deferredDuringRebuild = 'frame'
      return
    }
    this.recoveryAttempts = 0
    this.dirty = true
    this.notifyPending = true
    if (this.scheduled === 'microtask') return
    // Never let one lost frame swallow every later stream change: past the stall
    // window the outstanding callback is presumed dead and a fresh one is armed
    // (the generation bump retires the straggler).
    if (this.scheduled === 'frame' && Date.now() - this.frameArmedAt < FRAME_STALL_MS) return
    this.schedule(typeof globalThis.requestAnimationFrame === 'function' ? 'frame' : 'microtask')
  }

  /**
   * Synchronous flush: controlled-input writes must notify in the same tick as
   * onChange, or React rolls the DOM back to the stale value and the caret jumps to the end.
   */
  notifyNow(): void {
    this.recoveryAttempts = 0
    this.dirty = true
    this.notifyPending = true
    this.invalidateSchedule()
    this.flush()
  }

  /**
   * Pre-getSnapshot check: rebuild synchronously when dirty (read path
   * before first subscribe / while unobserved). Notification stays pending.
   */
  ensureFresh(): void {
    if (!this.dirty) return
    this.dirty = false
    this.runRebuild()
  }

  /**
   * Run owner rebuild under the re-entrancy gate. Nested dirties are deferred
   * onto a microtask so consecutive getSnapshot() calls stay referentially stable.
   */
  private runRebuild(): void {
    this.rebuilding = true
    try {
      this.rebuild()
      this.recoveryAttempts = 0
    } catch (error) {
      // Clearing dirty before rebuild made every assembler/projection throw
      // sticky until remount (refresh): ensureFresh saw a clean bit and never
      // retried, while Chat stayed on the pre-throw snapshotCache. Restore so
      // the next pull / markDirty can rebuild once the hole is fixed.
      this.dirty = true
      throw error
    } finally {
      this.rebuilding = false
      this.scheduleDeferredDuringRebuild()
    }
  }

  /** Apply dirties that landed inside rebuild after the current call stack. */
  private scheduleDeferredDuringRebuild(): void {
    const deferred = this.deferredDuringRebuild
    this.deferredDuringRebuild = 'none'
    if (deferred === 'none') return
    queueMicrotask(() => {
      if (deferred === 'microtask') this.markDirty()
      else this.markFrameDirty()
    })
  }

  private schedule(kind: 'microtask' | 'frame'): void {
    const generation = ++this.scheduleGeneration
    this.scheduled = kind
    // A re-arm supersedes the previous publication: retire its wake-edge seat,
    // or a stalled clock would accumulate one handle per retry.
    if (this.strandedFrame !== null) {
      strandedFramePublications.delete(this.strandedFrame)
      this.strandedFrame = null
    }
    const publish = () => {
      if (generation !== this.scheduleGeneration) return
      this.scheduled = 'none'
      this.flush()
    }
    if (kind === 'frame') {
      bindFrameWake()
      this.frameArmedAt = Date.now()
      let fired = false
      const armed = (): void => {
        if (fired) return
        fired = true
        strandedFramePublications.delete(armed)
        if (this.strandedFrame === armed) this.strandedFrame = null
        publish()
      }
      this.strandedFrame = armed
      strandedFramePublications.add(armed)
      globalThis.requestAnimationFrame(armed)
      return
    }
    queueMicrotask(publish)
  }

  private invalidateSchedule(): void {
    this.scheduleGeneration++
    this.scheduled = 'none'
    if (this.strandedFrame !== null) strandedFramePublications.delete(this.strandedFrame)
    this.strandedFrame = null
  }

  private flush(): void {
    if (!this.notifyPending) return
    if (this.listeners.size === 0) return // lazy: dirty (if still set) rebuilds on next getSnapshot
    this.notifyPending = false
    // Always rebuild when notifying. ensureFresh may clear `dirty` while leaving
    // notifyPending for a coalesced stream frame (soft submission echo); a
    // dirty-gated rebuild would then notify-only and never drain deferred chunks.
    this.dirty = false
    try {
      this.runRebuild()
    } catch (error) {
      // Same sticky class as ensureFresh: turn-tail buildLocationData /
      // withdrew-materialized / incomplete message.source used to throw here
      // after dirty was already cleared, so Chat never recovered without refresh.
      this.dirty = true
      this.notifyPending = true
      console.error('[client-runtime] session snapshot rebuild threw:', error)
      // Terminal host events can throw once with no further markDirty. Schedule
      // exactly one deferred flush retry; a second failure drops notifyPending
      // (dirty stays) so a sticky hole cannot spin microtasks forever.
      if (this.recoveryAttempts < 1) {
        this.recoveryAttempts += 1
        queueMicrotask(() => {
          if (!this.notifyPending || this.listeners.size === 0) return
          if (this.scheduled !== 'none') return
          this.flush()
        })
      } else {
        this.notifyPending = false
      }
      return
    }
    // Listener isolation: a subscriber throwing must not rob the rest of the
    // round. Unisolated, one bad listener truncated the iteration and left
    // every later view stale for that flush — which the next markDirty would
    // have "fixed" by redelivering, except the thrower was already gone by then
    // and the ring looked identical to the suspended-frame symptom.
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch (error) {
        console.error('[client-runtime] session snapshot listener threw:', error)
      }
    }
  }
}
