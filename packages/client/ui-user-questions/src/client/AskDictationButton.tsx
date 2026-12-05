/**
 * Mic for the Ask custom answer field — same push-to-talk loop as the
 * composer seat, but pastes into the question draft instead of the editor.
 */
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import clsx from 'clsx'
import { Tooltip } from '@xrkseek/client-ui-primitives'
import {
  dictationAvailable,
  isMicOccupiedMessage,
  startVoiceCapture,
  type VoiceCapture,
} from '@xrkseek/exec-voice/capture'
import type { QuestionKey } from './locales.ts'
import css from './QuestionComposer.module.css'

const MIN_TAKE_MS = 200
const VOICE_UNAVAILABLE = 'voice-unavailable'

type Phase = 'idle' | 'starting' | 'recording' | 'transcribing'

interface Refusal {
  readonly text: string
  readonly actionable: boolean
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function codeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

function coarsePointer(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
}

export interface AskDictationButtonProps {
  readonly locked: boolean
  readonly dictationOn: boolean
  readonly transcribeVoice: ((audio: string, mimeType: string) => Promise<string>) | undefined
  readonly probeVoiceAccess?: () => Promise<{
    readonly ready: boolean
    readonly code?: string | null
    readonly message?: string | null
  }>
  readonly openVoiceSettings: (() => void) | undefined
  readonly paste: (text: string) => void
  readonly t: (key: QuestionKey) => string
}

/**
 * @param props - Host dictation face + paste into the Ask draft.
 * @returns mic control, or null when capture / Host ASR cannot run.
 */
export function AskDictationButton(props: AskDictationButtonProps): ReactNode {
  const {
    locked, dictationOn, transcribeVoice, probeVoiceAccess, openVoiceSettings, paste, t,
  } = props
  const [phase, setPhase] = useState<Phase>('idle')
  const [refusal, setRefusal] = useState<Refusal | undefined>(undefined)
  const captureRef = useRef<VoiceCapture | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => () => {
    mountedRef.current = false
    captureRef.current?.cancel()
    captureRef.current = null
  }, [])

  useEffect(() => {
    if (!dictationOn || probeVoiceAccess === undefined || locked) return
    let cancelled = false
    void probeVoiceAccess().then((access) => {
      if (cancelled || !mountedRef.current) return
      if (access.ready) {
        setRefusal(undefined)
        return
      }
      const message = access.message?.trim() || t('voice.setup')
      const actionable =
        (access.code === VOICE_UNAVAILABLE || access.code === 'voice-disabled' || access.code == null)
        && openVoiceSettings !== undefined
      setRefusal({ text: message, actionable })
    }).catch(() => {})
    return () => { cancelled = true }
  }, [dictationOn, probeVoiceAccess, locked, openVoiceSettings, t])

  if (!dictationOn || transcribeVoice === undefined || !dictationAvailable()) return null

  const settle = (message: string | undefined, code?: string): void => {
    if (!mountedRef.current) return
    const actionable = (code === VOICE_UNAVAILABLE || code === 'voice-disabled')
      && openVoiceSettings !== undefined
    setRefusal(message === undefined ? undefined : { text: message, actionable })
    setPhase('idle')
  }

  const begin = async (): Promise<void> => {
    setRefusal(undefined)
    setPhase('starting')
    let capture: VoiceCapture
    try {
      capture = await startVoiceCapture()
    } catch (error: unknown) {
      settle(messageOf(error), codeOf(error))
      settle(isMicOccupiedMessage(raw) ? t('voice.busy') : raw, codeOf(error))
    }
    if (!mountedRef.current) {
      capture.cancel()
      return
    }
    captureRef.current = capture
    setPhase('recording')
  }

  const finish = async (): Promise<void> => {
    const capture = captureRef.current
    if (capture === null) return
    captureRef.current = null
    setPhase('transcribing')
    try {
      const clip = await capture.stop()
      if (clip.durationMs < MIN_TAKE_MS) {
        settle(t('voice.empty'))
        return
      }
      const text = (await transcribeVoice(clip.audio, clip.mimeType)).trim()
      if (!mountedRef.current) return
      if (text === '') {
        settle(t('voice.empty'))
        return
      }
      paste(text)
      settle(undefined)
    } catch (error: unknown) {
      settle(messageOf(error), codeOf(error))
      const raw = messageOf(error)
      settle(isMicOccupiedMessage(raw) ? t('voice.busy') : raw, codeOf(error))
  }

  const press = (): void => {
    if (phase === 'recording') {
      void finish()
      return
    }
    if (refusal?.actionable === true) {
      setRefusal(undefined)
      openVoiceSettings?.()
      return
    }
    void begin()
  }

  const onMouseDown = (event: MouseEvent<HTMLButtonElement>): void => {
    if (refusal?.actionable === true || coarsePointer()) {
      event.preventDefault()
    }
  }

  const usable = !locked
  const busy = phase === 'starting' || phase === 'transcribing'
  const recording = phase === 'recording'
  const needsSetup = refusal?.actionable === true
  const off = !usable || busy
  const label = refusal?.text
    ?? (recording
      ? t('voice.stop')
      : phase === 'transcribing'
        ? t('voice.transcribing')
        : t('voice'))
  const aria = needsSetup ? t('voice.setup') : label
  const icon = recording ? (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
      <rect x="3" y="3" width="10" height="10" rx="3" fill="currentColor" />
    </svg>
  ) : (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
      <rect x="5.6" y="1.6" width="4.8" height="8" rx="2.4" fill="currentColor" />
      <path
        d="M3.6 7.2a4.4 4.4 0 0 0 8.8 0M8 11.6V14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  )
  const button = (
    <button
      type="button"
      className={clsx(css.voice, recording && css.voiceRecording, needsSetup && css.voiceNeedsSetup)}
      aria-label={off ? undefined : aria}
      aria-hidden={off || undefined}
      tabIndex={off ? -1 : undefined}
      aria-pressed={recording}
      aria-busy={busy}
      aria-haspopup={needsSetup ? 'dialog' : undefined}
      disabled={off}
      onMouseDown={onMouseDown}
      onClick={press}
    >
      {icon}
    </button>
  )

  return (
    <Tooltip label={aria} side="top">
      {off
        ? (
          <span className={css.voiceHit} tabIndex={0} role="group" aria-label={aria}>
            {button}
          </span>
        )
        : button}
    </Tooltip>
  )
}
