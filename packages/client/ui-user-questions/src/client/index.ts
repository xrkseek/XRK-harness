/**
 * Web question plugin, browser half: QuestionComposer registered as a
 * selector-routed entry of the conversation-declared composer chain, plus the
 * `question` dictionaries. The selector narrows the owner's currency to the
 * question carrier (matched prop), and the whole behavior surface rides the
 * carrier (domain encoding in contract/slots.ts PendingQuestion); copy rides
 * the standard locale seat. Export discipline: packages/client/AGENTS.md.
 *
 * One entry, two shapes: the composer renders a request that declares a
 * presentation intent as that intent's own surface (`plan-review` → the plan
 * decision card) and every other request as the generic question flow. A
 * separate chain entry per shape would race the same carrier, so the shape
 * choice lives inside this entry — see QuestionComposer.
 */
import { createSnapshotStore, type ClientContext } from '@xrkseek/client-runtime/client'
import type { ComposerChainProps } from '@xrkseek/client-ui-conversation/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@xrkseek/client-locale/client'
// Type-only: the ctx.settingsScope Context merge (ASR preference).
import type {} from '@xrkseek/client-ui-settings/client'
// Type-only: the ctx.remote Context merge (voice.transcribe).
import type {} from '@xrkseek/xrk-api-remotes/client'
import type { QuestionComposerInjected, QuestionWait } from './contract/slots.ts'
import { QuestionComposer } from './QuestionComposer.tsx'
import { en, ja, zh, type QuestionKey } from './locales.ts'

export { PendingQuestion } from './contract/slots.ts'
export type {
  PlanReview, QuestionAnswer, QuestionComposerProps, QuestionWait,
} from './contract/slots.ts'
export type { QuestionKey } from './locales.ts'

declare module '@xrkseek/client-ui-slots' {
  interface LocaleNamespaceMap {
    /** The question composer's copy. */
    question: QuestionKey
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'question'

/** Required services: slots, locale, Host settings (ASR), remote voice. */
export const inject = ['slots', 'locale', 'settingsScope', 'remote']

/** Chain routing: claim the composer while a question wait is pending (pure — owner props only). */
function selectQuestion({ interactions }: ComposerChainProps): QuestionWait | null {
  return interactions.find((i): i is QuestionWait => i.kind === 'question') ?? null
}

/**
 * Client plugin body: register the `question` dictionaries and the question
 * composer into the composer chain. Dictation inject mirrors the InputBar seat
 * (Host `asr.enabled` + `voice.transcribe`).
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja }), 'ui-user-questions: dictionaries')

  const asrPreference = ctx.settingsScope.bind<{ enabled?: boolean }>({
    namespace: 'asr',
  })
  const readDictation = (): boolean =>
    asrPreference.getSnapshot().value?.enabled === true
  const dictation = createSnapshotStore(readDictation())
  asrPreference.subscribe(() => {
    const next = readDictation()
    if (dictation.getSnapshot() !== next) dictation.set(next)
  })

  ctx.slots.inject('conversation.composer', () => ctx.slots.register(
    {
      name: 'conversation.composer',
      select: selectQuestion,
      locale: NS,
      inject: (): QuestionComposerInjected => {
        const settingsNav = ctx.get('settingsNav') as
          | { openSection(id: string): void }
          | undefined
        return {
          hooks: { dictation },
          transcribeVoice: async (audio: string, mimeType: string) => {
            const gateway = ctx.get('remote') as object | undefined
            const voice = gateway === undefined
              ? undefined
              : Object.getOwnPropertyDescriptor(gateway, 'voice')?.value as
                | {
                  transcribe(req: { audio: string; mimeType: string }): Promise<{
                    ok: boolean
                    value?: { text: string }
                    error?: { message: string; code: string }
                  }>
                  access?: () => Promise<{
                    ok: boolean
                    value?: {
                      ready: boolean
                      code: string | null
                      message: string | null
                    }
                    error?: { message: string; code: string }
                  }>
                }
                | undefined
            if (voice === undefined) {
              throw Object.assign(
                new Error('this Host exposes no voice interface'),
                { code: 'voice-unavailable' },
              )
            }
            const result = await voice.transcribe({ audio, mimeType })
            if (!result.ok) {
              throw Object.assign(new Error(result.error.message), {
                code: result.error.code,
              })
            }
            return result.value.text
          },
          probeVoiceAccess: async () => {
            const gateway = ctx.get('remote') as object | undefined
            const voice = gateway === undefined
              ? undefined
              : Object.getOwnPropertyDescriptor(gateway, 'voice')?.value as
                | {
                  access?: () => Promise<{
                    ok: boolean
                    value?: {
                      ready: boolean
                      code: string | null
                      message: string | null
                    }
                    error?: { message: string; code: string }
                  }>
                }
                | undefined
            if (voice === undefined) {
              return {
                ready: false,
                code: 'voice-unavailable',
                message: 'this Host exposes no voice interface',
              }
            }
            if (typeof voice.access !== 'function') {
              return { ready: true, code: null, message: null }
            }
            const result = await voice.access()
            if (!result.ok) {
              return {
                ready: false,
                code: result.error.code,
                message: result.error.message,
              }
            }
            return {
              ready: result.value.ready,
              code: result.value.code,
              message: result.value.message,
            }
          },
          openVoiceSettings: settingsNav === undefined
            ? undefined
            : () => { settingsNav.openSection('plugins', 'asr') },
        }
      },
    },
    QuestionComposer,
  ))
}
