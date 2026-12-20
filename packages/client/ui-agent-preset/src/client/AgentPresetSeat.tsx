/**
 * The agent-preset chip on the new-session screen, beside the workspace
 * picker.
 *
 * It lives here rather than in the composer because the choice is only
 * available before a conversation starts: once a turn has run, the session's
 * history was produced under that preset's tools and the host refuses to swap
 * them. A control that spends most of its life disabled belongs on the screen
 * where it still works.
 *
 * The menu opens on the staged choice, which starts as the deployment default.
 * Picking stages; the choice reaches a session when one becomes current.
 */

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { SnapshotStore } from '@xrkseek/client-runtime/client'
import {
  speechSeatTitlesSnapshot,
  subscribeSpeechSeatTitles,
} from '@xrkseek/client-runtime/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@xrkseek/client-ui-slots'
import { IconAgentPresetOutlineRegular, IconChevronDownOutlineRegular, Menu } from '@xrkseek/client-ui-primitives'
// Type-only: pulls the ui-conversation SlotMap merge (the hero seat).
import type {} from '@xrkseek/client-ui-conversation/client'
import type { AgentPresetSeatLock, AgentPresetSeatState } from './seat-store.ts'
import { presetDisplayText, resolvePresetDisplayText } from './locales.ts'
import type { AgentPresetSettingsKey } from './locales.ts'
import css from './AgentPresetSeat.module.css'

function lockedSeatTitle(
  lock: AgentPresetSeatLock | undefined,
  current: string,
  t: (key: AgentPresetSettingsKey, params?: Record<string, string>) => string,
  agent: string,
): string {
  const kind = lock
    ?? (current === 'qichuang' ? 'qichuang' : current === 'im' ? 'im' : 'agent-home')
  if (kind === 'qichuang') return t('seatLockedQichuang')
  if (kind === 'im') return t('seatLockedIm')
  return t('seatLockedAgentHome', { agent })
}

/** Registration-side business face for the hero chip. */
export interface AgentPresetSeatInjected {
  hooks: {
    /** Seat snapshot bound by the renderer as useAgentPresetSeat. */
    agentPresetSeat: SnapshotStore<AgentPresetSeatState>
  }
  /** Read the roster when the chip first renders. */
  load: () => Promise<void>
  /** Stage one preset for the next session. */
  select: (id: string) => Promise<void>
  /** Clear the one-shot introduce cue once the chip has played it. */
  introduced: () => void
}

/* Introduce timeline: the icon eases in first (the CSS animation shares this
   duration); the name's characters start fading up the moment it lands, each
   taking the fade duration to settle. The cue clears after the last one. The
   stagger is capped twice: per tick for short CJK names, and by one shared
   reveal window so a long Latin name finishes in the same time as its CJK
   counterpart instead of dragging the run out per character. */
const INTRO_TEXT_DELAY_MS = 150
const INTRO_CHAR_STAGGER_MS = 40
const INTRO_TEXT_REVEAL_MS = 200
const INTRO_CHAR_FADE_MS = 400

/**
 * Per-character start offset for the introduce reveal.
 * @param count - character count of the shown preset name.
 * @returns milliseconds between successive character starts.
 */
function introStaggerMs(count: number): number {
  if (count <= 1) return 0
  return Math.min(INTRO_CHAR_STAGGER_MS, INTRO_TEXT_REVEAL_MS / (count - 1))
}

/** Full component props. */
export type AgentPresetSeatProps =
  PropsRuntime<'conversation.hero.agentPreset'>
  & PropsLocale<'settings.agentPreset'>
  & InjectFace<AgentPresetSeatInjected>

/**
 * Render the new-session agent-preset chip.
 * @param props - composed slot props.
 * @returns the chip, or null when the deployment composes no presets.
 */
export function AgentPresetSeat({ load, select, introduced, useAgentPresetSeat, t }: AgentPresetSeatProps) {
  const state = useAgentPresetSeat(snapshot => snapshot)
  const seatTitles = useSyncExternalStore(
    subscribeSpeechSeatTitles,
    speechSeatTitlesSnapshot,
    speechSeatTitlesSnapshot,
  )
  const agent = seatTitles?.agent.trim() || '干员'
  const [open, setOpen] = useState(false)

  useEffect(() => {
    void load()
  }, [load])

  // IM / 奇创 / agent-home are locked — chip is informative only.
  // IM / 奇创 are filtered from options; agent-home still shows the roster badge name.
  const lockedSurface = state.lock !== undefined
    || state.current === 'im'
    || state.current === 'qichuang'
  const chosen = state.options.find(option => option.id === state.current)
  const chosenText = resolvePresetDisplayText(state.current, chosen, t)
  const label = chosenText.name
  const ready = state.current !== '' && (state.options.length > 0 || lockedSurface)

  // The introduce cue: the pick was staged from another screen (the settings
  // creator entry), so the chip announces it — the icon eases in and each
  // character of the name fades up on a stagger (CSS owns the motion; this
  // effect only arms it and acknowledges the cue once the run is over).
  const [introducing, setIntroducing] = useState(false)
  useEffect(() => {
    if (!state.introduce || !ready) return
    const characters = Array.from(label)
    if (characters.length === 0 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      introduced()
      return
    }
    setIntroducing(true)
    const done = window.setTimeout(() => {
      setIntroducing(false)
      introduced()
    }, INTRO_TEXT_DELAY_MS + (characters.length - 1) * introStaggerMs(characters.length) + INTRO_CHAR_FADE_MS)
    return () => { window.clearTimeout(done) }
  }, [state.introduce, ready, label, introduced])

  // Nothing to choose between: the deployment composes no presets and every
  // session shares the host composition.
  if (!ready) return null

  // One wrapper span: the chip is a flex row with a gap, so loose character
  // spans would each pick up the gap between them.
  const characters = Array.from(label)
  const stagger = introStaggerMs(characters.length)
  const shownLabel = introducing
    ? (
      <span className={css.introText}>
        {characters.map((character, index) => (
          <span
            key={index}
            className={css.introChar}
            style={{ animationDelay: `${INTRO_TEXT_DELAY_MS + index * stagger}ms` }}
          >
            {character}
          </span>
        ))}
      </span>
    )
    : label

  const seatButton = (
    <button
      type="button"
      className={css.seat}
      aria-haspopup={lockedSurface ? undefined : 'menu'}
      aria-expanded={lockedSurface ? undefined : open}
      title={
        lockedSurface
          ? lockedSeatTitle(state.lock, state.current, t, agent)
          : (state.error ?? t('seatHint'))
      }
      disabled={state.busy || lockedSurface}
      onClick={lockedSurface ? undefined : () => { setOpen(value => !value) }}
    >
      <IconAgentPresetOutlineRegular className={introducing ? `${css.seatIcon} ${css.introIcon}` : css.seatIcon} />
      {shownLabel}
      {!lockedSurface && <IconChevronDownOutlineRegular className={css.chevron} />}
    </button>
  )

  if (lockedSurface) return seatButton

  return (
    <Menu
      open={open}
      onClose={() => { setOpen(false) }}
      items={state.options.map((option) => {
        const text = presetDisplayText(option, t)
        return {
          id: option.id,
          // Name and description together: the id alone never says what a
          // preset does, which is why the roster carries display copy.
          label: (
            <span className={css.item}>
              <span className={css.itemName}>{text.name}</span>
              <span className={css.itemDesc}>{text.description ?? t('noDescription')}</span>
            </span>
          ),
        }
      })}
      selectedId={state.current}
      onSelect={(id) => {
        setOpen(false)
        void select(id)
      }}
      align="start"
      portal
      anchor={seatButton}
    />
  )
}
