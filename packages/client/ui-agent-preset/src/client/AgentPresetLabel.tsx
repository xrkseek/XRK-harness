/**
 * Ambient agent-preset readout under the composer (right of session stats).
 *
 * Read-only by construction: a session's composition is fixed once its
 * conversation starts. Offering a control here would promise a switch the host
 * refuses; naming what the session runs is the honest affordance, and the
 * choice itself lives on the new-session screen ({@link AgentPresetSeat}).
 */

import { useEffect } from 'react'
import type { SnapshotStore } from '@xrkseek/client-runtime/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@xrkseek/client-ui-slots'
import { IconAgentPresetOutlineRegular } from '@xrkseek/client-ui-primitives'
// Type-only: pulls the ui-conversation SlotMap merge (composer.dock).
import type {} from '@xrkseek/client-ui-conversation/client'
import type { AgentPresetSettingsState } from './settings-store.ts'
import {
  resolveChannelSurfaceText,
  resolvePresetDisplayText,
} from './locales.ts'
import css from './AgentPresetLabel.module.css'

/** Registration-side business face for the composer-dock label. */
export interface AgentPresetLabelInjected {
  hooks: {
    /** Roster snapshot bound by the renderer as useAgentPresets. */
    agentPresets: SnapshotStore<AgentPresetSettingsState>
  }
  /** Read the roster, so the label can show a name rather than an id. */
  load: () => Promise<void>
}

/** Full component props. */
export type AgentPresetLabelProps =
  PropsRuntime<'conversation.composer.dock'>
  & PropsLocale<'settings.agentPreset'>
  & InjectFace<AgentPresetLabelInjected>

/**
 * Render this session's agent-preset name beside the composer stats line.
 * @param props - composed slot props.
 * @returns the label, or null when the session records no preset.
 */
export function AgentPresetLabel({
  sessionId, useSessions, useAgentPresets, load, t,
}: AgentPresetLabelProps) {
  const preset = useSessions(state => state.byId[sessionId]?.agentPreset)
  const channelSurface = useSessions(state => state.byId[sessionId]?.channelSurface)
  const options = useAgentPresets(state => state.options)

  useEffect(() => {
    // Deployments that compose no presets never label anything, so the roster
    // is only worth a request once a coding session reports one.
    if (preset !== undefined && channelSurface === undefined) void load()
  }, [preset, channelSurface, load])

  // Inject profile is session-fixed but not actionable here — omit a second
  // chip so only the runtime / desk label remains next to stats.
  if (preset === undefined && channelSurface === undefined) return null

  const option = preset === undefined ? undefined : options.find(entry => entry.id === preset)
  const text = preset === undefined ? undefined : resolvePresetDisplayText(preset, option, t)
  return (
    <span className={css.group} data-composer-preset>
      {channelSurface !== undefined ? (
        <span className={css.label} title={t('channelDeskHint')}>
          <IconAgentPresetOutlineRegular size={14} className={css.icon} />
          <span className={css.name}>{resolveChannelSurfaceText(channelSurface, t)}</span>
        </span>
      ) : text !== undefined && (
        <span
          className={css.label}
          title={text.description ?? t('headerHint')}
        >
          <IconAgentPresetOutlineRegular size={14} className={css.icon} />
          <span className={css.name}>{text.name}</span>
        </span>
      )}
    </span>
  )
}
