import type { AssistantBlock } from '@xrkseek/client-runtime/client'

/**
 * Collect visible prose from one Assistant lifecycle.
 * @param blocks - Assistant content blocks.
 * @returns concatenated text blocks.
 */
export function assistantText(blocks: readonly AssistantBlock[]): string {
  // Wire/projection holes must not throw inside turn-tail (abdicate → unknown surface).
  if (!Array.isArray(blocks)) return ''
  return blocks.flatMap((block) => {
    if (block === null || typeof block !== 'object') return []
    return block.kind === 'text' && typeof block.text === 'string' ? [block.text] : []
  }).join('')
}
