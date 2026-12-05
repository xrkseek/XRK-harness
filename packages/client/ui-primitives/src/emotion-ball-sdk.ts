/**
 * Shared EmotionBall script bootstrap for PresenceBall + CompanionBall.
 *
 * One REV, one entry (`presence-worker-host.js`). Offscreen Worker when available;
 * SVG stack via `EmotionBall.loadLegacySvg`. Never downgrade a newer page load.
 */

/** Bump when `apps/web/public/presence/emotion-ball/*.js` changes. */
export const EMOTION_BALL_SDK_REV = '49'

const SCRIPT_BASE = '/presence/emotion-ball'
/** Worker host owns `EmotionBall.create`; legacy SVG is lazy. */
const SCRIPT_ORDER = ['presence-worker-host.js'] as const

const DATASET_KEY = 'xrkPresenceRev'

type EmotionBallCreate = (
  el: HTMLElement,
  opts?: Record<string, unknown>,
) => { destroy: () => void }

type EmotionBallNs = {
  create: EmotionBallCreate
  canOffscreen?: () => boolean
  loadLegacySvg?: () => Promise<void>
}

declare global {
  interface Window {
    EmotionBall?: EmotionBallNs
  }
}

let scriptsPromise: Promise<void> | undefined

export function emotionBallSdkRev(): number {
  if (typeof document === 'undefined') return 0
  const raw = document.documentElement.dataset[DATASET_KEY]
  const n = raw ? Number(raw) : 0
  return Number.isFinite(n) ? n : 0
}

function loadScript(name: string, rev: string): Promise<void> {
  const src = `${SCRIPT_BASE}/${name}?v=${rev}`
  document.querySelector(`script[data-xrk-presence="${name}"]`)?.remove()
  return new Promise<void>((resolve, reject) => {
    const el = document.createElement('script')
    el.src = src
    el.async = false
    el.dataset.xrkPresence = name
    el.onload = () => { resolve() }
    el.onerror = () => { reject(new Error(`failed to load ${src}`)) }
    document.head.appendChild(el)
  })
}

/**
 * Ensure `window.EmotionBall.create` is ready at {@link EMOTION_BALL_SDK_REV}
 * (or newer already on the page).
 */
export function loadEmotionBallSdk(
  rev: string = EMOTION_BALL_SDK_REV,
): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve()
  const want = Number(rev)
  const wantN = Number.isFinite(want) ? want : 0
  if (window.EmotionBall?.create && emotionBallSdkRev() >= wantN) {
    return Promise.resolve()
  }
  if (scriptsPromise) return scriptsPromise
  scriptsPromise = (async () => {
    for (const name of SCRIPT_ORDER) {
      await loadScript(name, rev)
    }
    const sdk = window.EmotionBall
    if (!sdk?.create) {
      throw new Error('EmotionBall SDK missing after script load')
    }
    if (sdk.canOffscreen?.() !== true) {
      if (typeof sdk.loadLegacySvg !== 'function') {
        throw new Error('EmotionBall.loadLegacySvg missing')
      }
      await sdk.loadLegacySvg()
    }
    if (emotionBallSdkRev() <= wantN) {
      document.documentElement.dataset[DATASET_KEY] = rev
    }
  })().catch((err) => {
    scriptsPromise = undefined
    throw err
  })
  return scriptsPromise
}
