/** The agent-loop card's staged form over the `agent-loop` settings namespace. */

import type { SettingsScope, SnapshotStore } from '@xrkseek/client-runtime/client'
import {
  CardForm,
  booleanField,
  numberField,
  type CardActions,
  type CardFieldSpec,
  type CardFieldState,
  type CardShell,
} from './card-form.ts'
import { formatToolOrder, parseToolOrder } from './tool-order-draft.ts'

export { TOOL_ORDER_REST, formatToolOrder, parseToolOrder } from './tool-order-draft.ts'

/**
 * Namespace of the agent loop's user-owned settings. Spelled here rather than
 * imported: a client package must not depend on a Host package.
 */
export const AGENT_LOOP_NS = 'agent-loop'

const COMPACTION_STRATEGIES = new Set([
  'prune-summary',
  'prune-only',
  'summary-only',
  'off',
])

const TOOL_SETTLE = new Set(['parallel', 'serial'])

function compactionStrategyField(): CardFieldSpec {
  return {
    field: 'compactionStrategy',
    format: (value) =>
      typeof value === 'string' && COMPACTION_STRATEGIES.has(value) ? value : '',
    parse: (text) => {
      const trimmed = text.trim()
      if (trimmed === '') return { kind: 'clear' }
      return COMPACTION_STRATEGIES.has(trimmed)
        ? { kind: 'set', value: trimmed }
        : undefined
    },
  }
}

function toolSettleField(): CardFieldSpec {
  return {
    field: 'toolSettle',
    format: (value) =>
      typeof value === 'string' && TOOL_SETTLE.has(value) ? value : '',
    parse: (text) => {
      const trimmed = text.trim()
      if (trimmed === '') return { kind: 'clear' }
      return TOOL_SETTLE.has(trimmed)
        ? { kind: 'set', value: trimmed }
        : undefined
    },
  }
}

/** DSH toolOrder: comma list with exactly one empty rest slot. */
function toolOrderField(): CardFieldSpec {
  return {
    field: 'toolOrder',
    format: (value) => formatToolOrder(value),
    parse: (text) => parseToolOrder(text),
  }
}

/** The agent-loop fields this card edits. */
export interface AgentLoopSettings {
  /** Upper bound on parallel-safe tool calls in flight per step. */
  maxParallelToolCalls?: number
  /** Max LLM steps (tool rounds) per user turn. */
  maxSteps?: number
  /** Resume automatically when a model stops at its output token cap. */
  autoContinueOnMaxTokens?: boolean
  /** Maximum automatic continuations per turn (independent of maxSteps). */
  autoContinueMaxRounds?: number
  /**
   * DSH tool wire order (name list + one `' '` rest marker). Empty / omit →
   * lexicographic. Editable via Plugins → Agent loop.
   */
  toolOrder?: readonly string[]
  /** `parallel` (default) or force `serial`. */
  toolSettle?: 'parallel' | 'serial'
  /** Max provider retries per step; `0` disables. */
  llmRetryMaxRetries?: number
  /**
   * Soft-budget strategy: `prune-summary` (default) · `prune-only` ·
   * `summary-only` · `off`. Soft ceiling is per-model in Settings → Models.
   */
  compactionStrategy?: 'prune-summary' | 'prune-only' | 'summary-only' | 'off'
  /** Soft-budget pre-trigger as percent of softMax (Codex ~90). */
  softBudgetTriggerPercent?: number
  /** Cap for post-compact `recent` tokens (Codex 20k user tail). */
  compactRecentMaxTokens?: number
  /** Extra keep-halving passes after the standard two soft-budget summaries. */
  softBudgetPeelAttempts?: number
  /** Spill plain-text tool results over this UTF-8 ceiling; `0` disables. */
  toolResultMaxInlineBytes?: number
  /** Soft count cap for retained request images (high-water). */
  maxRequestImages?: number
  /** Count low-water after a high-water image trip. */
  maxRequestImageLowWater?: number
  /**
   * Default max live sessions per provider/model (parent + subagent).
   * Per-model catalog `maxConcurrentSessions` overrides this.
   */
  maxConcurrentModelSessions?: number
}

/** What the agent-loop card renders. */
export interface AgentLoopCardState extends CardShell {
  /** Parallel tool-call cap. */
  maxParallelToolCalls: CardFieldState
  /** Steps-per-turn cap. */
  maxSteps: CardFieldState
  /** Auto-resume on max-tokens. */
  autoContinueOnMaxTokens: CardFieldState
  /** Automatic continuation cap per turn. */
  autoContinueMaxRounds: CardFieldState
  /** DSH toolOrder draft (comma list + one empty rest slot). */
  toolOrder: CardFieldState
  /** Settle mode. */
  toolSettle: CardFieldState
  /** Provider retry cap. */
  llmRetryMaxRetries: CardFieldState
  /** Soft-budget strategy family. */
  compactionStrategy: CardFieldState
  /** Soft-budget pre-trigger percent. */
  softBudgetTriggerPercent: CardFieldState
  /** Post-compact recent token cap. */
  compactRecentMaxTokens: CardFieldState
  /** Soft-budget peel attempts after the standard summaries. */
  softBudgetPeelAttempts: CardFieldState
  /** Tool-result spill ceiling. */
  toolResultMaxInlineBytes: CardFieldState
  /** Retained request-image high-water. */
  maxRequestImages: CardFieldState
  /** Count low-water after an image high-water trip. */
  maxRequestImageLowWater: CardFieldState
  /** Default max live sessions per provider/model. */
  maxConcurrentModelSessions: CardFieldState
}

/** The registration-side face the agent-loop card's slot entry injects. */
export interface AgentLoopCardFace extends CardActions {
  hooks: {
    /** Card snapshot bound by the renderer as useAgentLoopCard. */
    agentLoopCard: SnapshotStore<AgentLoopCardState>
  }
}

/** Bridges the `agent-loop` scope onto the card's staged form. */
export class AgentLoopCardController {
  private readonly form: CardForm<AgentLoopSettings>
  private readonly store: SnapshotStore<AgentLoopCardState>

  /** @param scope - the bound settings scope for the `agent-loop` namespace. */
  constructor(scope: SettingsScope<AgentLoopSettings>) {
    this.form = new CardForm(scope, [
      numberField('maxParallelToolCalls'),
      numberField('maxSteps'),
      // Schema default is on — absent must render On, not Off.
      booleanField('autoContinueOnMaxTokens', true),
      numberField('autoContinueMaxRounds'),
      toolOrderField(),
      toolSettleField(),
      numberField('llmRetryMaxRetries'),
      compactionStrategyField(),
      numberField('softBudgetTriggerPercent'),
      numberField('compactRecentMaxTokens'),
      numberField('softBudgetPeelAttempts'),
      numberField('toolResultMaxInlineBytes'),
      numberField('maxRequestImages'),
      numberField('maxRequestImageLowWater'),
      numberField('maxConcurrentModelSessions'),
    ])
    this.store = this.form.bind(() => this.projection())
  }

  private projection(): AgentLoopCardState {
    return {
      ...this.form.shell(),
      maxParallelToolCalls: this.form.field('maxParallelToolCalls'),
      maxSteps: this.form.field('maxSteps'),
      autoContinueOnMaxTokens: this.form.field('autoContinueOnMaxTokens'),
      autoContinueMaxRounds: this.form.field('autoContinueMaxRounds'),
      toolOrder: this.form.field('toolOrder'),
      toolSettle: this.form.field('toolSettle'),
      llmRetryMaxRetries: this.form.field('llmRetryMaxRetries'),
      compactionStrategy: this.form.field('compactionStrategy'),
      softBudgetTriggerPercent: this.form.field('softBudgetTriggerPercent'),
      compactRecentMaxTokens: this.form.field('compactRecentMaxTokens'),
      softBudgetPeelAttempts: this.form.field('softBudgetPeelAttempts'),
      toolResultMaxInlineBytes: this.form.field('toolResultMaxInlineBytes'),
      maxRequestImages: this.form.field('maxRequestImages'),
      maxRequestImageLowWater: this.form.field('maxRequestImageLowWater'),
      maxConcurrentModelSessions: this.form.field('maxConcurrentModelSessions'),
    }
  }

  /**
   * Build the face the card's slot registration injects.
   * @returns the card's snapshot and its form actions.
   */
  inject(): AgentLoopCardFace {
    return { hooks: { agentLoopCard: this.store }, ...this.form.actions() }
  }
}
