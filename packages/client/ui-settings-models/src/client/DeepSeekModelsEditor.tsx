/**
 * Curated editor for the direct DeepSeek adapter's advisory model catalog.
 * The settings layer replaces `models` as one array, so the parent supplies
 * the effective inherited rows until the first edit materializes a user
 * override; reset removes that override instead of copying defaults into it.
 */

import { useState } from 'react'
import type { ReactNode } from 'react'
import {
  IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconPlusOutlineRegular, IconTrashOutlineRegular,
} from '@xrkseek/client-ui-primitives'
import {
  CAPACITY_SOFT_SMALL_MARKS,
  CAPACITY_SOFT_SMALL_MAX,
  CapacitySlider,
  capacityOutputScale,
} from './CapacitySlider.tsx'
import { formatCapacity, parseCapacity } from './capacity-format.ts'
import {
  derivePlatformSoftBudgetMaxTokens,
  softBudgetAfterContextWindowChange,
} from './soft-budget-window-link.ts'
import type { en } from './locales.ts'
import styles from './ModelsSection.module.css'

/** One catalog entry kept structurally open so hidden or future fields survive an edit. */
export type DeepSeekModelDraft = Record<string, unknown>

/** The catalog fields this editor writes. */
type CatalogField =
  | 'id'
  | 'name'
  | 'contextWindow'
  | 'maxTokens'
  | 'softBudgetMaxTokens'
  | 'softBudgetKeepTokens'
  | 'softBudgetBufferTokens'
  | 'maxConcurrentSessions'
  | 'inputModalities'
  | 'proxy'

/** Token counts edited as K/M-suffixed text behind a row's disclosure. */
type CapacityField =
  | 'contextWindow'
  | 'maxTokens'
  | 'softBudgetMaxTokens'
  | 'softBudgetKeepTokens'
  | 'softBudgetBufferTokens'

/** Row index encoded in an editing-buffer key. */
function rowOf(key: string): number {
  return Number(key.slice(0, key.indexOf(':')))
}

export { formatCapacity, parseCapacity }

/** A localized validation failure for one user-owned model array. */
export interface DeepSeekModelsValidationFailure {
  /** Zero-based model position. */
  index: number
  /** Message key owned by the Models settings section. */
  key: 'modelIdRequired' | 'modelIdDuplicate' | 'modelNameInvalid' | 'modelContextInvalid'
  | 'modelMaxTokensInvalid' | 'modelSoftBudgetInvalid'
}

/** Convert a schema-validated catalog value into records without dropping hidden fields. */
export function modelDrafts(value: unknown): DeepSeekModelDraft[] {
  if (!Array.isArray(value)) return []
  return value.map(entry =>
    typeof entry === 'object' && entry !== null && !Array.isArray(entry)
      ? entry as DeepSeekModelDraft
      : {})
}

/**
 * Validate adapter constraints that the serialized schema cannot express.
 * @param value - user-owned `models` value, or undefined while inherited.
 * @returns the first invalid row, or undefined when the adapter will accept it.
 */
export function validateDeepSeekModels(value: unknown): DeepSeekModelsValidationFailure | undefined {
  if (value === undefined) return undefined
  const models = modelDrafts(value)
  const seen = new Set<string>()
  for (const [index, model] of models.entries()) {
    // Compared trimmed: surrounding whitespace is a paste artifact the adapter
    // would never match, and an untrimmed compare lets `model ` slip past the
    // duplicate check against its own twin.
    const id = model['id']
    const trimmed = typeof id === 'string' ? id.trim() : undefined
    if (trimmed === undefined || trimmed.length === 0) return { index, key: 'modelIdRequired' }
    if (seen.has(trimmed)) return { index, key: 'modelIdDuplicate' }
    seen.add(trimmed)
    const name = model['name']
    if (name !== undefined && (typeof name !== 'string' || name.length === 0)) {
      return { index, key: 'modelNameInvalid' }
    }
    const contextWindow = model['contextWindow']
    if (contextWindow !== undefined
      && (typeof contextWindow !== 'number' || !Number.isInteger(contextWindow) || contextWindow <= 0)) {
      return { index, key: 'modelContextInvalid' }
    }
    const maxTokens = model['maxTokens']
    if (maxTokens !== undefined
      && (typeof maxTokens !== 'number' || !Number.isInteger(maxTokens) || maxTokens <= 0)) {
      return { index, key: 'modelMaxTokensInvalid' }
    }
    const softBudgetMaxTokens = model['softBudgetMaxTokens']
    if (softBudgetMaxTokens !== undefined
      && (typeof softBudgetMaxTokens !== 'number'
        || !Number.isInteger(softBudgetMaxTokens)
        || softBudgetMaxTokens < 8_000)) {
      return { index, key: 'modelSoftBudgetInvalid' }
    }
    const softBudgetKeepTokens = model['softBudgetKeepTokens']
    if (softBudgetKeepTokens !== undefined
      && (typeof softBudgetKeepTokens !== 'number'
        || !Number.isInteger(softBudgetKeepTokens)
        || softBudgetKeepTokens < 2_000)) {
      return { index, key: 'modelSoftBudgetKeepInvalid' }
    }
    const softBudgetBufferTokens = model['softBudgetBufferTokens']
    if (softBudgetBufferTokens !== undefined
      && (typeof softBudgetBufferTokens !== 'number'
        || !Number.isInteger(softBudgetBufferTokens)
        || softBudgetBufferTokens < 0)) {
      return { index, key: 'modelSoftBudgetBufferInvalid' }
    }
    const maxConcurrentSessions = model['maxConcurrentSessions']
    if (maxConcurrentSessions !== undefined
      && (typeof maxConcurrentSessions !== 'number'
        || !Number.isInteger(maxConcurrentSessions)
        || maxConcurrentSessions < 1
        || maxConcurrentSessions > 64)) {
      return { index, key: 'modelMaxConcurrentInvalid' }
    }
  }
  return undefined
}

/** Props of {@link DeepSeekModelsEditor}. */
export interface DeepSeekModelsEditorProps {
  /** Effective rows: inherited until the parent materializes an override. */
  models: readonly DeepSeekModelDraft[]
  /** Whether the user layer currently owns the whole array. */
  overridden: boolean
  /** Fallback context capacity used when a row omits its exact value. */
  defaultContextWindow: number | undefined
  /** Fallback output cap used when a row omits its exact value. */
  defaultMaxTokens: number | undefined
  /** Section copy. */
  t: (key: keyof typeof en) => string
  /** Disable every mutation. */
  disabled: boolean
  /** Replace the user-owned array after one visible edit. */
  onChange: (models: DeepSeekModelDraft[]) => void
  /** Remove the user-owned array and return to inheritance. */
  onReset: () => void
}

/**
 * Render the direct DeepSeek adapter's model catalog: id and display name on
 * each row, capacities behind the row's own disclosure.
 * @param props - effective rows plus the array-level override actions.
 * @returns the catalog editor.
 */
export function DeepSeekModelsEditor(props: DeepSeekModelsEditorProps): ReactNode {
  // Capacities are edited as text, so a field's keystrokes are held here
  // rather than re-derived from the parsed count on every change, which would
  // rewrite `1000` to `1K` mid-word. Unreadable text is kept past blur so the
  // save-time rejection names a row the user can still see — which is why
  // this is one entry PER FIELD: a single active buffer would be displaced by
  // editing any other field, and the abandoned one would fall back to
  // rendering its stored NaN as the literal `NaN`.
  //
  // Keys carry the row index, so the two operations that move indexes maintain
  // them: `remove` re-keys around the dropped row, and reset clears them all
  // because the rows they annotated are gone.
  const [editing, setEditing] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set())

  const update = (index: number, key: CatalogField, value: unknown): void => {
    const next = props.models.map((model, at) => {
      const copy = { ...model }
      if (at !== index) return copy
      if (key === 'contextWindow') {
        const previousWindow = typeof model.contextWindow === 'number'
          ? model.contextWindow
          : undefined
        const previousSoft = typeof model.softBudgetMaxTokens === 'number'
          ? model.softBudgetMaxTokens
          : undefined
        const nextWindow = typeof value === 'number' && Number.isFinite(value)
          ? value
          : undefined
        if (value === undefined) Reflect.deleteProperty(copy, 'contextWindow')
        else copy.contextWindow = value as number
        const nextSoft = softBudgetAfterContextWindowChange({
          previousWindow,
          nextWindow,
          softBudgetMaxTokens: previousSoft,
        })
        if (nextSoft === undefined) Reflect.deleteProperty(copy, 'softBudgetMaxTokens')
        else copy.softBudgetMaxTokens = nextSoft
        return copy
      }
      if (value === undefined) Reflect.deleteProperty(copy, key)
      else copy[key] = value
      return copy
    })
    props.onChange(next)
  }

  const remove = (index: number): void => {
    setEditing((current) => {
      const next = new Map<string, string>()
      for (const [key, text] of current) {
        const at = rowOf(key)
        if (at === index) continue
        // Only the row number moves; the field half of the key is untouched.
        next.set(at > index ? key.replace(/^\d+/, String(at - 1)) : key, text)
      }
      return next
    })
    setExpanded((current) => {
      const next = new Set<number>()
      for (const at of current) {
        if (at === index) continue
        next.add(at > index ? at - 1 : at)
      }
      return next
    })
    props.onChange(props.models.filter((_model, at) => at !== index).map(model => ({ ...model })))
  }

  const reset = (): void => {
    setEditing(new Map())
    setExpanded(new Set())
    props.onReset()
  }

  const toggle = (index: number): void => {
    setExpanded((current) => {
      const next = new Set(current)
      if (!next.delete(index)) next.add(index)
      return next
    })
  }

  /** The field's text: its live keystrokes, else the stored count spelled short. */
  const capacityText = (model: DeepSeekModelDraft, index: number, field: CapacityField): string => {
    const typed = editing.get(`${String(index)}:${field}`)
    if (typed !== undefined) return typed
    const value = model[field]
    return typeof value === 'number' ? formatCapacity(value) : ''
  }

  const settleCapacity = (index: number, field: CapacityField): void => {
    const key = `${String(index)}:${field}`
    const typed = editing.get(key)
    if (typed === undefined) return
    // Unreadable text stays on screen: the save-time rejection names a row the
    // user can still see and correct.
    const parsed = parseCapacity(typed)
    if (parsed !== undefined && Number.isNaN(parsed)) return
    setEditing((current) => {
      const next = new Map(current)
      next.delete(key)
      return next
    })
  }

  /** One capacity field of one row, rendered inside the row's disclosure. */
  const capacityLabel = (field: CapacityField): keyof typeof en => {
    switch (field) {
      case 'contextWindow':
        return 'contextWindow'
      case 'maxTokens':
        return 'maxTokens'
      case 'softBudgetMaxTokens':
        return 'softBudgetMaxTokens'
      case 'softBudgetKeepTokens':
        return 'softBudgetKeepTokens'
      case 'softBudgetBufferTokens':
        return 'softBudgetBufferTokens'
    }
  }

  const capacityPlaceholder = (field: CapacityField): keyof typeof en => {
    switch (field) {
      case 'contextWindow':
        return 'contextWindowPlaceholder'
      case 'maxTokens':
        return 'maxTokensPlaceholder'
      case 'softBudgetMaxTokens':
        return 'softBudgetMaxTokensPlaceholder'
      case 'softBudgetKeepTokens':
        return 'softBudgetKeepTokensPlaceholder'
      case 'softBudgetBufferTokens':
        return 'softBudgetBufferTokensPlaceholder'
    }
  }

  const capacityField = (
    model: DeepSeekModelDraft,
    index: number,
    field: CapacityField,
    fallback: number | undefined,
  ): ReactNode => {
    const label = props.t(capacityLabel(field))
    const ariaLabel = `${label} ${String(index + 1)}`
    const text = capacityText(model, index, field)
    const softDerived = field === 'softBudgetMaxTokens'
      ? derivePlatformSoftBudgetMaxTokens(
        typeof model.contextWindow === 'number' ? model.contextWindow : fallback,
      )
      : undefined
    const placeholder = softDerived !== undefined
      ? formatCapacity(softDerived)
      : fallback === undefined
        ? props.t(capacityPlaceholder(field))
        : formatCapacity(fallback)
    const scale = field === 'maxTokens'
      ? capacityOutputScale(fallback)
      : field === 'softBudgetKeepTokens' || field === 'softBudgetBufferTokens'
        ? { max: CAPACITY_SOFT_SMALL_MAX, marks: CAPACITY_SOFT_SMALL_MARKS }
        : {}
    return (
      <CapacitySlider
        label={label}
        ariaLabel={ariaLabel}
        text={text}
        placeholder={placeholder}
        disabled={props.disabled}
        {...scale}
        onTextChange={(next) => {
          // Keep keystrokes verbatim until blur (typing `1000` must not
          // snap to `1K` mid-word). Slider ticks already send finished spellings.
          const parsed = parseCapacity(next)
          setEditing((current) => {
            const map = new Map(current).set(`${String(index)}:${field}`, next)
            if (field !== 'contextWindow') return map
            const previousSoft = typeof model.softBudgetMaxTokens === 'number'
              ? model.softBudgetMaxTokens
              : undefined
            const nextSoft = softBudgetAfterContextWindowChange({
              previousWindow: typeof model.contextWindow === 'number'
                ? model.contextWindow
                : undefined,
              nextWindow: typeof parsed === 'number' && !Number.isNaN(parsed)
                ? parsed
                : undefined,
              softBudgetMaxTokens: previousSoft,
            })
            const softKey = `${String(index)}:softBudgetMaxTokens`
            if (nextSoft === previousSoft) return map
            if (nextSoft === undefined) map.delete(softKey)
            else map.set(softKey, formatCapacity(nextSoft))
            return map
          })
          update(index, field, parsed)
        }}
        onTextBlur={() => { settleCapacity(index, field) }}
      />
    )
  }

  return (
    <section className={styles['modelCatalog']} aria-label={props.t('models')}>
      <div className={styles['modelListHead']}>
        <div className={styles['modelCatalogHeading']}>
          <span className={styles['modelCatalogTitle']}>{props.t('models')}</span>
          <span className={styles['modelCatalogMeta']}>
            {props.overridden ? props.t('modelsCustomized') : props.t('modelsInherited')}
          </span>
        </div>
        {props.overridden
          ? (
            <button
              type="button"
              className={styles['linkButton']}
              disabled={props.disabled}
              onClick={reset}
            >
              {props.t('resetModels')}
            </button>
          )
          : null}
      </div>
      {props.models.length === 0
        ? <p className={styles['modelEmpty']}>{props.t('modelsEmpty')}</p>
        : (
          <div className={styles['modelList']}>
            {props.models.map((model, index) => (
              <div className={styles['modelEntry']} key={index}>
                <div className={styles['modelRow']}>
                  <input
                    className={styles['input']}
                    type="text"
                    value={typeof model['id'] === 'string' ? model['id'] : ''}
                    placeholder={props.t('modelId')}
                    aria-label={`${props.t('modelId')} ${String(index + 1)}`}
                    disabled={props.disabled}
                    onChange={(event) => { update(index, 'id', event.target.value) }}
                    onBlur={(event) => {
                      // Settle a pasted id rather than trimming per keystroke,
                      // which would stop the user typing an interior space.
                      const trimmed = event.target.value.trim()
                      if (trimmed !== event.target.value) update(index, 'id', trimmed)
                    }}
                  />
                  <input
                    className={styles['input']}
                    type="text"
                    value={typeof model['name'] === 'string' ? model['name'] : ''}
                    placeholder={props.t('modelName')}
                    aria-label={`${props.t('modelName')} ${String(index + 1)}`}
                    disabled={props.disabled}
                    onChange={(event) => {
                      update(index, 'name', event.target.value === '' ? undefined : event.target.value)
                    }}
                  />
                  <button
                    type="button"
                    className={styles['iconButton']}
                    aria-label={`${props.t('modelAdvanced')} ${String(index + 1)}`}
                    aria-expanded={expanded.has(index)}
                    title={props.t('modelAdvanced')}
                    onClick={() => { toggle(index) }}
                  >
                    {expanded.has(index) ? <IconChevronDownOutlineRegular /> : <IconChevronRightOutlineRegular />}
                  </button>
                  <button
                    type="button"
                    className={`${styles['iconButton']} ${styles['iconButtonDanger']}`}
                    aria-label={`${props.t('removeModel')} ${String(index + 1)}`}
                    title={props.t('removeModel')}
                    disabled={props.disabled}
                    onClick={() => { remove(index) }}
                  >
                    <IconTrashOutlineRegular size={14} />
                  </button>
                </div>
                {expanded.has(index)
                  ? (
                    <div className={styles['modelAdvanced']}>
                      {capacityField(model, index, 'contextWindow', props.defaultContextWindow)}
                      {capacityField(model, index, 'maxTokens', props.defaultMaxTokens)}
                      <details className={styles['capacitySoftGroup']}>
                        <summary className={styles['capacitySoftSummary']}>
                          {props.t('softBudgetGroup')}
                        </summary>
                        <p className={styles['advancedHint']}>{props.t('softBudgetGroupHint')}</p>
                        {capacityField(model, index, 'softBudgetMaxTokens', undefined)}
                        {capacityField(model, index, 'softBudgetKeepTokens', undefined)}
                        {capacityField(model, index, 'softBudgetBufferTokens', undefined)}
                      </details>
                      <label className={styles['modelField']}>
                        <span className={styles['modelFieldLabel']}>{props.t('modelProxy')}</span>
                        <input
                          className={styles['input']}
                          type="text"
                          value={typeof model['proxy'] === 'string' ? model['proxy'] : ''}
                          placeholder={props.t('modelProxyPlaceholder')}
                          aria-label={`${props.t('modelProxy')} ${String(index + 1)}`}
                          disabled={props.disabled}
                          onChange={(event) => {
                            const text = event.target.value.trim()
                            update(index, 'proxy', text.length === 0 ? undefined : event.target.value)
                          }}
                        />
                      </label>
                      <label className={styles['modelField']}>
                        <span className={styles['modelFieldLabel']}>{props.t('maxConcurrentSessions')}</span>
                        <input
                          className={styles['input']}
                          type="text"
                          inputMode="numeric"
                          value={typeof model['maxConcurrentSessions'] === 'number'
                            ? String(model['maxConcurrentSessions'])
                            : ''}
                          placeholder={props.t('maxConcurrentSessionsPlaceholder')}
                          aria-label={`${props.t('maxConcurrentSessions')} ${index + 1}`}
                          disabled={props.disabled}
                          onChange={(event) => {
                            const text = event.target.value.trim()
                            if (text.length === 0) {
                              update(index, 'maxConcurrentSessions', undefined)
                              return
                            }
                            const parsed = Number(text)
                            update(index, 'maxConcurrentSessions', Number.isInteger(parsed) ? parsed : Number.NaN)
                          }}
                        />
                      </label>
                      <div className={styles['modelField']}>
                        <span className={styles['modelFieldLabel']}>{props.t('inputModalities')}</span>
                        <div className={styles['modalityRow']}>
                          <label className={styles['modalityCheck']}>
                            <input
                              type="checkbox"
                              checked={Array.isArray(model['inputModalities'])
                                ? (model['inputModalities'] as unknown[]).includes('text')
                                : true}
                              disabled={props.disabled}
                              onChange={(event) => {
                                const cur = Array.isArray(model['inputModalities'])
                                  ? [...(model['inputModalities'] as ("text" | "image")[])]
                                  : (['text'] as ("text" | "image")[])
                                const next = event.target.checked
                                  ? (cur.includes('text') ? cur : [...cur, 'text' as const])
                                  : cur.filter(m => m !== 'text')
                                update(index, 'inputModalities', next.length > 0 ? next : ['text'])
                              }}
                            />
                            {props.t('modalityText')}
                          </label>
                          <label className={styles['modalityCheck']}>
                            <input
                              type="checkbox"
                              checked={Array.isArray(model['inputModalities'])
                                ? (model['inputModalities'] as unknown[]).includes('image')
                                : false}
                              disabled={props.disabled}
                              onChange={(event) => {
                                const cur = Array.isArray(model['inputModalities'])
                                  ? [...(model['inputModalities'] as ("text" | "image")[])]
                                  : (['text'] as ("text" | "image")[])
                                const next = event.target.checked
                                  ? (cur.includes('image') ? cur : [...cur, 'image' as const])
                                  : cur.filter(m => m !== 'image')
                                update(index, 'inputModalities', next.length > 0 ? next : ['text'])
                              }}
                            />
                            {props.t('modalityImage')}
                          </label>
                        </div>
                      </div>
                    </div>
                  )
                  : null}
              </div>
            ))}
          </div>
        )}
      <button
        type="button"
        className={styles['addModelButton']}
        disabled={props.disabled}
        onClick={() => { props.onChange([...props.models.map(model => ({ ...model })), { id: '' }]) }}
      >
        <IconPlusOutlineRegular size={14} />
        {props.t('addModel')}
      </button>
    </section>
  )
}
