/**
 * Shell root: boot loading page → (boot settled) → real UI in one switch.
 * Pure kernel component with zero plugin dependencies — before settled it may
 * only rely on itself (the fail-loud presentation must not depend on the
 * system whose failure it reports; the status/signal stores are kernel-own,
 * shell self-sufficiency rule); the real UI is produced by the
 * app-shell entry once every entry is active. A failed boot keeps the
 * loading page and names the inactive entry ids (one row each, capped) plus
 * any one-line Host/connection report — fail loud, no partial UI.
 *
 * Product readiness (Host Fetch + connection + session list) is folded into
 * `settled` by the boot kernel — this page stays up so the empty shell never
 * flashes. Desktop window chrome rides the splash (BootWindowChrome) so the
 * frameless shell stays operable before AppFrame mounts.
 *
 * On settle: keep the splash over `renderApp()` for one paint (double rAF)
 * so AppFrame / slot tree can commit before the gate lifts — otherwise the
 * body floor shows for a frame (white flash between "Summoning plugins…" and
 * the product shell).
 */
import { useLayoutEffect, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import {
  bootFailureRows,
  bootFailedTitle,
  bootHostFailedTitle,
  bootPluginHint,
  bootRetryLabel,
  resolveBootLang,
  type BootLang,
} from './boot-hints.ts'
import { BootDinoRunner } from './BootDinoRunner.tsx'
import { BootWindowChrome } from './BootWindowChrome.tsx'
import { clearBooting, stampBooting } from './boot-stamp.ts'
import type { KernelSignal, LoaderStatus } from './loader-status.ts'
import css from './AppRoot.module.css'

/** Stable empty id list: the optional failures signal must not allocate per read. */
const NO_FAILURES: readonly string[] = []

/** AppRoot props: settled signal, fiber-state projection feed, boot failure report, deferred real-UI factory. */
export interface AppRootProps {
  /** True once plugins + Host/session list are ready; the boot closure flips it. */
  settled: KernelSignal<boolean>
  /** Per-entry fiber-state projection store (drives loading/failed rendering). */
  status: KernelSignal<LoaderStatus>
  /** Boot failure report (the settle rejection message); undefined while loading or after success. */
  error: KernelSignal<string | undefined>
  /**
   * Entry ids that never reached ACTIVE (activation sweep). Rendered as the
   * failure roster; the one-line {@link AppRootProps.error} has no room for it.
   */
  failures?: KernelSignal<readonly string[]>
  /**
   * Progressive boot hint under the spinner. Defaults to a lang-aware
   * "Loading plugins…" (locale plugins may still be activating).
   */
  hint?: KernelSignal<string>
  /** Splash language (zh/en); defaults to navigator / Desktop resolution. */
  lang?: KernelSignal<BootLang>
  /**
   * Desktop Host gate recovery: when set, failure chrome shows a retry
   * control that asks the shell to rebring Host.
   */
  onRetryHost?: KernelSignal<(() => void) | undefined>
  /** Builds the real UI; called only after settled. */
  renderApp: () => ReactNode
}

/** Boot gate: loading page until the boot settles; failures stay here. */
export function AppRoot(props: AppRootProps) {
  const settled = useSyncExternalStore(props.settled.subscribe, props.settled.getSnapshot)
  const status = useSyncExternalStore(props.status.subscribe, props.status.getSnapshot)
  const error = useSyncExternalStore(props.error.subscribe, props.error.getSnapshot)
  const failures = useSyncExternalStore(
    props.failures?.subscribe ?? (() => () => {}),
    () => props.failures?.getSnapshot() ?? NO_FAILURES,
  )
  const lang = useSyncExternalStore(
    props.lang?.subscribe ?? (() => () => {}),
    () => props.lang?.getSnapshot() ?? resolveBootLang(),
  )
  const hint = useSyncExternalStore(
    props.hint?.subscribe ?? (() => () => {}),
    () => props.hint?.getSnapshot() ?? bootPluginHint({}, lang),
  )
  const retryHost = useSyncExternalStore(
    props.onRetryHost?.subscribe ?? (() => () => {}),
    () => props.onRetryHost?.getSnapshot(),
  )
  const failed = Object.entries(status).filter(([, s]) => s === 'failed').map(([id]) => id)
  // Ids only, deduped: a boot failure names who, it does not retell the cause.
  const report = bootFailureRows([...new Set([...failed, ...failures])], lang)
  const loud = error !== undefined || report.ids.length > 0
  const hostRetryable = retryHost !== undefined
  /** Splash stays until product UI has painted under it. */
  const [revealed, setRevealed] = useState(false)

  // Stamp before paint while gated. Do NOT clearBooting in this cleanup —
  // React runs it when settled flips, which would uncover body/skeleton for
  // one frame before the reveal effect schedules (the white flash).
  useLayoutEffect(() => {
    if (settled) return
    setRevealed(false)
    stampBooting(lang)
  }, [settled, lang])

  // After settle: keep splash over the first product paint, then lift.
  // Prefer double rAF (one commit under the gate). Background / embedded
  // tabs often starve rAF — fall back to a short timer so the gate cannot
  // stay forever over a live shell (pointer-events trap).
  useLayoutEffect(() => {
    if (!settled) return
    let done = false
    let inner = 0
    let fallback = 0
    const reveal = (): void => {
      if (done) return
      done = true
      cancelAnimationFrame(outer)
      cancelAnimationFrame(inner)
      window.clearTimeout(fallback)
      setRevealed(true)
      clearBooting()
    }
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(reveal)
    })
    fallback = window.setTimeout(reveal, 120)
    return () => {
      done = true
      cancelAnimationFrame(outer)
      cancelAnimationFrame(inner)
      window.clearTimeout(fallback)
    }
  }, [settled])

  // Unmount / dispose: always drop the stamp (boot.tsx dispose also clears).
  useLayoutEffect(() => () => { clearBooting() }, [])

  const showSplash = !settled || !revealed

  return (
    <>
      {settled ? props.renderApp() : null}
      {showSplash
        ? (
          <div
            className={css.boot}
            role="status"
            aria-live="polite"
            aria-busy={!loud || undefined}
            // DSH boot handoff looks for `[data-dsh-boot]` / spinner.
            data-dsh-boot=""
          >
            <BootWindowChrome lang={lang} />
            <div className={css.ambient} aria-hidden />
            <div className={css.card}>
              {!loud
                ? (
                  <>
                    <div className={css.spinnerWrap} aria-hidden data-dsh-boot-spinner="">
                      <div className={css.spinnerRing} />
                      <div className={css.spinnerCore} />
                    </div>
                    <div key={hint} className={css.hint}>{hint}</div>
                    <BootDinoRunner />
                  </>
                )
                : (
                  <div className={css.failed}>
                    <div className={css.failedTitle}>
                      {hostRetryable ? bootHostFailedTitle(lang) : bootFailedTitle(lang)}
                    </div>
                    {report.ids.map((id) => <div key={id} className={css.failedItem}>{id}</div>)}
                    {report.overflow !== undefined && (
                      <div className={css.failedItem}>{report.overflow}</div>
                    )}
                    {error !== undefined && <div className={css.failedItem}>{error}</div>}
                    {hostRetryable
                      ? (
                        <button
                          type="button"
                          className={css.retry}
                          onClick={() => { retryHost() }}
                        >
                          {bootRetryLabel(lang)}
                        </button>
                      )
                      : null}
                  </div>
                )}
            </div>
          </div>
        )
        : null}
    </>
  )
}
