/** The agent loop's card: how many tool calls one step may run at once. */

import type { InjectFace, PropsLocale, PropsRuntime } from '@xrkseek/client-ui-slots'
import { ChoiceField, ValueField } from './fields.tsx'
import { PluginCard } from './PluginCard.tsx'
import type { AgentLoopCardFace } from './agent-loop-card-controller.ts'
import type {} from './slot-contract.ts'

/** Props the renderer binds for the agent-loop card. */
export type AgentLoopCardProps =
  PropsRuntime<'settings.plugin.item'>
  & PropsLocale<'settings.plugins'>
  & InjectFace<AgentLoopCardFace>

/**
 * Render the agent-loop card.
 * @param props - locale copy, the card snapshot, and its form actions.
 * @returns the card.
 */
export function AgentLoopCard(props: AgentLoopCardProps) {
  const { t } = props
  const state = props.useAgentLoopCard(snapshot => snapshot)
  return (
    <PluginCard
      t={t}
      titleKey="agentLoopTitle"
      descriptionKey="agentLoopDescription"
      state={state}
      onSave={props.save}
      onDiscard={props.discard}
    >
      <ValueField
        id="plugin-config-agent-loop-parallel"
        label={t('agentLoopMaxParallel')}
        hint={t('agentLoopMaxParallelHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidNumber')}
        numeric
        disabled={!state.writable}
        {...state.maxParallelToolCalls}
        onEdit={(text) => { props.edit('maxParallelToolCalls', text) }}
        onReset={() => { props.resetField('maxParallelToolCalls') }}
      />
      <ValueField
        id="plugin-config-agent-loop-max-steps"
        label={t('agentLoopMaxSteps')}
        hint={t('agentLoopMaxStepsHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidNumber')}
        numeric
        disabled={!state.writable}
        {...state.maxSteps}
        onEdit={(text) => { props.edit('maxSteps', text) }}
        onReset={() => { props.resetField('maxSteps') }}
      />
      <ChoiceField
        id="plugin-config-agent-loop-auto-continue"
        label={t('agentLoopAutoContinue')}
        hint={t('agentLoopAutoContinueHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidNumber')}
        disabled={!state.writable}
        options={[
          { value: 'true', label: t('agentLoopAutoContinueOn') },
          { value: 'false', label: t('agentLoopAutoContinueOff') },
        ]}
        {...state.autoContinueOnMaxTokens}
        onEdit={(text) => { props.edit('autoContinueOnMaxTokens', text) }}
        onReset={() => { props.resetField('autoContinueOnMaxTokens') }}
      />
      <ValueField
        id="plugin-config-agent-loop-auto-continue-rounds"
        label={t('agentLoopAutoContinueMaxRounds')}
        hint={t('agentLoopAutoContinueMaxRoundsHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidNumber')}
        numeric
        disabled={!state.writable}
        {...state.autoContinueMaxRounds}
        onEdit={(text) => { props.edit('autoContinueMaxRounds', text) }}
        onReset={() => { props.resetField('autoContinueMaxRounds') }}
      />
      <ValueField
        id="plugin-config-agent-loop-tool-order"
        label={t('agentLoopToolOrder')}
        hint={t('agentLoopToolOrderHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('agentLoopToolOrderInvalid')}
        disabled={!state.writable}
        placeholder={t('agentLoopToolOrderPlaceholder')}
        {...state.toolOrder}
        onEdit={(text) => { props.edit('toolOrder', text) }}
        onReset={() => { props.resetField('toolOrder') }}
      />
      <ChoiceField
        id="plugin-config-agent-loop-tool-settle"
        label={t('agentLoopToolSettle')}
        hint={t('agentLoopToolSettleHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('agentLoopToolSettleInvalid')}
        disabled={!state.writable}
        options={[
          { value: 'parallel', label: t('agentLoopToolSettleParallel') },
          { value: 'serial', label: t('agentLoopToolSettleSerial') },
        ]}
        {...state.toolSettle}
        onEdit={(text) => { props.edit('toolSettle', text) }}
        onReset={() => { props.resetField('toolSettle') }}
      />
      <ValueField
        id="plugin-config-agent-loop-llm-retry"
        label={t('agentLoopLlmRetry')}
        hint={t('agentLoopLlmRetryHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidNumber')}
        numeric
        disabled={!state.writable}
        {...state.llmRetryMaxRetries}
        onEdit={(text) => { props.edit('llmRetryMaxRetries', text) }}
        onReset={() => { props.resetField('llmRetryMaxRetries') }}
      />
      <ChoiceField
        id="plugin-config-agent-loop-compaction-strategy"
        label={t('agentLoopCompactionStrategy')}
        hint={t('agentLoopCompactionStrategyHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('agentLoopCompactionStrategyInvalid')}
        disabled={!state.writable}
        options={[
          { value: 'prune-summary', label: t('agentLoopCompactionPruneSummary') },
          { value: 'prune-only', label: t('agentLoopCompactionPruneOnly') },
          { value: 'summary-only', label: t('agentLoopCompactionSummaryOnly') },
          { value: 'off', label: t('agentLoopCompactionOff') },
        ]}
        {...state.compactionStrategy}
        onEdit={(text) => { props.edit('compactionStrategy', text) }}
        onReset={() => { props.resetField('compactionStrategy') }}
      />
      <ValueField
        id="plugin-config-agent-loop-soft-budget-trigger"
        label={t('agentLoopSoftBudgetTrigger')}
        hint={t('agentLoopSoftBudgetTriggerHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidNumber')}
        numeric
        placeholder="90"
        disabled={!state.writable}
        {...state.softBudgetTriggerPercent}
        onEdit={(text) => { props.edit('softBudgetTriggerPercent', text) }}
        onReset={() => { props.resetField('softBudgetTriggerPercent') }}
      />
      <ValueField
        id="plugin-config-agent-loop-compact-recent-max"
        label={t('agentLoopCompactRecentMax')}
        hint={t('agentLoopCompactRecentMaxHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidNumber')}
        numeric
        placeholder="20000"
        disabled={!state.writable}
        {...state.compactRecentMaxTokens}
        onEdit={(text) => { props.edit('compactRecentMaxTokens', text) }}
        onReset={() => { props.resetField('compactRecentMaxTokens') }}
      />
      <ValueField
        id="plugin-config-agent-loop-soft-budget-peel"
        label={t('agentLoopSoftBudgetPeel')}
        hint={t('agentLoopSoftBudgetPeelHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidNumber')}
        numeric
        placeholder="3"
        disabled={!state.writable}
        {...state.softBudgetPeelAttempts}
        onEdit={(text) => { props.edit('softBudgetPeelAttempts', text) }}
        onReset={() => { props.resetField('softBudgetPeelAttempts') }}
      />
      <ValueField
        id="plugin-config-agent-loop-tool-result-inline"
        label={t('agentLoopToolResultMaxInline')}
        hint={t('agentLoopToolResultMaxInlineHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidNumber')}
        numeric
        disabled={!state.writable}
        {...state.toolResultMaxInlineBytes}
        onEdit={(text) => { props.edit('toolResultMaxInlineBytes', text) }}
        onReset={() => { props.resetField('toolResultMaxInlineBytes') }}
      />
      <ValueField
        id="plugin-config-agent-loop-max-request-images"
        label={t('agentLoopMaxRequestImages')}
        hint={t('agentLoopMaxRequestImagesHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidNumber')}
        numeric
        placeholder="50"
        disabled={!state.writable}
        {...state.maxRequestImages}
        onEdit={(text) => { props.edit('maxRequestImages', text) }}
        onReset={() => { props.resetField('maxRequestImages') }}
      />
      <ValueField
        id="plugin-config-agent-loop-max-request-image-low-water"
        label={t('agentLoopMaxRequestImageLowWater')}
        hint={t('agentLoopMaxRequestImageLowWaterHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidNumber')}
        numeric
        placeholder="15"
        disabled={!state.writable}
        {...state.maxRequestImageLowWater}
        onEdit={(text) => { props.edit('maxRequestImageLowWater', text) }}
        onReset={() => { props.resetField('maxRequestImageLowWater') }}
      />
      <ValueField
        id="plugin-config-agent-loop-max-concurrent-model-sessions"
        label={t('agentLoopMaxConcurrentModelSessions')}
        hint={t('agentLoopMaxConcurrentModelSessionsHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidNumber')}
        numeric
        disabled={!state.writable}
        {...state.maxConcurrentModelSessions}
        onEdit={(text) => { props.edit('maxConcurrentModelSessions', text) }}
        onReset={() => { props.resetField('maxConcurrentModelSessions') }}
      />
    </PluginCard>
  )
}
