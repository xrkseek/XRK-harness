/**
 * Cross-plugin entry into the Settings shell (DSH openSection pattern).
 * ui-settings-general binds the live opener via {@link SettingsNavBinder};
 * Plugins home / onboarding call {@link SettingsNavBinder.openSection}
 * through the cordis service (client bundle purity forbids value imports).
 */

import { Service } from '@xrkseek/cordis'
import type { Context } from '@xrkseek/cordis'

type OpenSection = (id: string) => void

let opener: OpenSection | null = null
/** Card id to expand after the next section open (e.g. `asr` under plugins). */
let pendingCardFocus: string | undefined

/** Bind the Settings shell's openSection for the lifetime of the mounted root. */
export function bindSettingsOpenSection(next: OpenSection): () => void {
  opener = next
  return () => {
    if (opener === next) opener = null
  }
}

/** Consume a one-shot card focus queued by {@link openSettingsSection}. */
export function takePendingSettingsCardFocus(): string | undefined {
  const card = pendingCardFocus
  pendingCardFocus = undefined
  return card
}

/**
 * Tell plugin cards to expand/scroll. Dispatched after Settings opens a section.
 * @param section - settings section id (`plugins`, …)
 * @param card - plugin card id (`asr`, …)
 */
export function dispatchSettingsCardFocus(section: string, card: string): void {
  const trimmedSection = section.trim()
  const trimmedCard = card.trim()
  if (!trimmedSection || !trimmedCard) return
  window.dispatchEvent(
    new CustomEvent('xrk-settings-focus', {
      detail: { section: trimmedSection, card: trimmedCard },
    }),
  )
}

/**
 * Open Settings to a nav section id (`plugins`, `models`, `general`, …).
 * Optional [card] expands that plugin card after open (plugins → `asr`).
 * No-op when the shell is not mounted.
 */
export function openSettingsSection(id: string, card?: string): void {
  const trimmed = id.trim()
  if (!trimmed) return
  const focus = card?.trim()
  const hasFocus = focus !== undefined && focus !== ''
  pendingCardFocus = hasFocus ? focus : undefined
  if (hasFocus && focus !== undefined) {
    window.__xrkPendingSettingsCard = focus
  } else {
    delete window.__xrkPendingSettingsCard
  }
  opener?.(trimmed)
  if (!hasFocus || focus === undefined) return
  // Cards may mount after the section paints — retry a few frames.
  const fire = (): void => { dispatchSettingsCardFocus(trimmed, focus) }
  window.setTimeout(fire, 60)
  window.setTimeout(fire, 200)
  window.setTimeout(fire, 450)
  window.setTimeout(() => {
    if (pendingCardFocus === focus) pendingCardFocus = undefined
    if (window.__xrkPendingSettingsCard === focus) {
      delete window.__xrkPendingSettingsCard
    }
  }, 2_500)
}

declare global {
  interface Window {
    /**
     * Thin-shell / WebView bridge: open Settings (default `general`).
     * Second arg focuses a plugin card (`asr`) when section is `plugins`.
     */
    __xrkOpenSettings?: (sectionId?: string, cardId?: string) => void
    /**
     * One-shot card id for plugin deep-links. Cards consume on mount so a
     * late-painted AsrCard still expands when the focus event already fired.
     */
    __xrkPendingSettingsCard?: string
  }
}

/** Install `window.__xrkOpenSettings` for the Flutter shell FAB / deep links. */
export function installSettingsWindowBridge(): () => void {
  const prev = window.__xrkOpenSettings
  window.__xrkOpenSettings = (sectionId, cardId) => {
    const id = typeof sectionId === 'string' && sectionId.trim() !== ''
      ? sectionId.trim()
      : 'general'
    const card = typeof cardId === 'string' && cardId.trim() !== ''
      ? cardId.trim()
      : undefined
    openSettingsSection(id, card)
  }
  return () => {
    if (window.__xrkOpenSettings !== undefined) {
      if (prev !== undefined) window.__xrkOpenSettings = prev
      else delete window.__xrkOpenSettings
    }
  }
}

declare module '@xrkseek/cordis' {
  interface Context {
    settingsNav: SettingsNavBinder
  }
}

/**
 * Cordis face for Settings openSection — the purity-safe path across plugins.
 */
export class SettingsNavBinder extends Service {
  /**
   * @param ctx - the providing plugin's context.
   */
  constructor(ctx: Context) {
    super(ctx, 'settingsNav')
  }

  /** Bind the shell opener; returns an unbind for effect cleanup. */
  bindOpenSection(next: OpenSection): () => void {
    return bindSettingsOpenSection(next)
  }

  /**
   * Open Settings to a section id (no-op if unbound).
   * @param id - section id
   * @param card - optional plugin card id to expand (`asr`)
   */
  openSection(id: string, card?: string): void {
    openSettingsSection(id, card)
  }
}
