/**
 * Default model rows for a new hand-declared (custom) OpenAI-compatible
 * provider. Gateways like OpenRouter / Command Code / NewAPI expect route ids
 * of this shape; an empty catalog leaves users thinking the API key alone is
 * enough, then the composer picker has nothing usable.
 */

import type { ModelDraft } from './model-list-sync.ts'

/** Screenshot-proven starter catalog for custom gateways. */
export const DEFAULT_CUSTOM_PROVIDER_MODELS: readonly ModelDraft[] = [
  { id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' },
  { id: 'z-ai/glm-5.3-flash', name: 'GLM-5.3 Flash' },
  { id: 'minimax/minimax-m3.1-flash', name: 'MiniMax M3.1 Flash' },
  { id: 'Qwen/Qwen4-Max', name: 'Qwen 4 Max' },
  { id: 'recursive/flint-v1.0:free', name: 'Flint' },
  { id: 'stealth/glyph-cluster:free', name: 'Glyph Cluster' },
]

/** Clone the starter rows so the create card can mutate freely. */
export function cloneDefaultCustomProviderModels(): ModelDraft[] {
  return DEFAULT_CUSTOM_PROVIDER_MODELS.map((row) => ({ ...row }))
}
