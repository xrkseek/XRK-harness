/**
 * Permission preference row: the default preset for subsequently created
 * sessions. Current-session switches remain on the composer `/permission`
 * control.
 */

import { memo, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import type { SnapshotStore } from '@xrkseek/client-runtime/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@xrkseek/client-ui-slots'
import {
  IconChevronDownOutlineRegular, IconCloseFillRegular, Menu, RiskConfirmation,
} from '@xrkseek/client-ui-primitives'
import type { PermissionSettingsState } from './settings-store.ts'
import type { PermissionSettingsKey } from './locales.ts'
import {
  AUTO_REVIEW_PRESET, FULL_ACCESS_PRESET, displayPermissionPreset,
} from './presentation.ts'
import css from './PermissionRow.module.css'

/** Registration-side business face for the host-backed preference. */
export interface PermissionRowInjected {
  hooks: {
    /** Permission settings snapshot bound by the renderer as usePermission. */
    permission: SnapshotStore<PermissionSettingsState>
  }
  /** Load the descriptor when the row first renders. */
  load: () => Promise<void>
  /** Persist one advertised preset. */
  select: (preset: string) => Promise<void>
  /** Persist the explicit extra file-write allowlist (empty clears it). */
  saveRoots: (roots: readonly string[]) => Promise<boolean>
}

/** Full component props. */
export type PermissionRowProps =
  PropsRuntime<'settings.general.item'>
  & PropsLocale<'settings.permission'>
  & InjectFace<PermissionRowInjected>

/**
 * True when the token is an absolute root (or `~/…`) the Host jail can keep.
 * Relative tokens and drive/FS roots are dropped — Host also sanitizes, but
 * the compose field should not persist junk that widens nothing.
 */
export function looksAbsoluteWritableRoot(entry: string): boolean {
  if (entry === '' || entry.includes('\0')) return false
  if (entry === '~' || entry.startsWith('~/') || entry.startsWith('~\\')) {
    return true
  }
  // Drive / FS root alone would unlock the volume — never accept.
  if (entry === '/' || entry === '\\' || /^[A-Za-z]:[\\/]?$/u.test(entry)) {
    return false
  }
  if (entry.startsWith('/') || entry.startsWith('\\\\') || entry.startsWith('//')) {
    return true
  }
  return /^[A-Za-z]:[\\/]/u.test(entry)
}

/** Split a compose field into unique absolute-looking path tokens. */
export function parseRootPaths(raw: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of raw.split(/[,;\n]/u)) {
    const path = entry.trim()
    if (!looksAbsoluteWritableRoot(path) || seen.has(path)) continue
    seen.add(path)
    out.push(path)
  }
  return out
}

function mergeRoots(current: readonly string[], incoming: readonly string[]): string[] {
  const seen = new Set(current)
  const next = [...current]
  for (const path of incoming) {
    if (seen.has(path)) continue
    seen.add(path)
    next.push(path)
  }
  return next
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

/** Chip list + one-path compose; each add/remove persists immediately. */
const ExtraWritableRootsInput = memo(function ExtraWritableRootsInput({
  value,
  disabled,
  t,
  save,
}: {
  value: readonly string[]
  disabled: boolean
  t: PermissionRowProps['t']
  save: (roots: readonly string[]) => Promise<boolean>
}): ReactNode {
  const [draft, setDraft] = useState('')
  const [invalid, setInvalid] = useState(false)
  const addFromDraft = (): void => {
    const trimmed = draft.trim()
    if (trimmed === '') {
      setInvalid(false)
      return
    }
    const parsed = parseRootPaths(draft)
    if (parsed.length === 0) {
      // Relative / drive-root — tell the user instead of a silent no-op.
      setInvalid(true)
      return
    }
    setInvalid(false)
    const next = mergeRoots(value, parsed)
    if (next.length === value.length) {
      setDraft('')
      return
    }
    const pending = draft
    setDraft('')
    void save(next).then((ok) => {
      if (!ok) setDraft(pending)
    })
  }
  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    addFromDraft()
  }
  return (
    <div className={css.roots} aria-busy={disabled || undefined}>
      <label className={css.rootsTitle} htmlFor="xrk-permission-extra-roots">
        {t('roots.label')}
      </label>
      {value.length > 0
        ? (
          <ul className={css.chips} aria-label={t('roots.label')}>
            {value.map((root) => (
              <li key={root} className={css.chip}>
                <span className={css.chipPath} title={root}>{root}</span>
                <button
                  type="button"
                  className={css.chipRemove}
                  aria-label={`${t('roots.remove')}: ${root}`}
                  disabled={disabled}
                  onClick={() => { void save(value.filter((entry) => entry !== root)) }}
                >
                  <IconCloseFillRegular size={12} />
                </button>
              </li>
            ))}
          </ul>
        )
        : null}
      <form className={css.compose} onSubmit={onSubmit}>
        <input
          id="xrk-permission-extra-roots"
          className={css.rootsInput}
          type="text"
          value={draft}
          placeholder={t('roots.placeholder')}
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="done"
          onChange={(event) => {
            setDraft(event.target.value)
            if (invalid) setInvalid(false)
          }}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? 'xrk-permission-extra-roots-err' : undefined}
        />
        <button
          type="submit"
          className={css.rootsAdd}
          disabled={disabled || draft.trim() === ''}
        >
          {t('roots.add')}
        </button>
      </form>
      {invalid
        ? (
          <p
            id="xrk-permission-extra-roots-err"
            className={css.rootsError}
            role="alert"
          >
            {t('roots.invalid')}
          </p>
        )
        : null}
      <p className={css.rootsHint}>{t('roots.hint')}</p>
    </div>
  )
})

/**
 * Render the new-session Permission default selector.
 * @param props - composed slot props.
 * @returns the row, or null when the host does not expose permission settings.
 */
export function PermissionRow({ load, select, usePermission, t }: PermissionRowProps) {
  const status = usePermission(snapshot => snapshot.status)
  const writable = usePermission(snapshot => snapshot.writable)
  const error = usePermission(snapshot => snapshot.error)
  const currentValue = usePermission(snapshot => snapshot.currentValue)
  const options = usePermission(snapshot => snapshot.options)
  const [open, setOpen] = useState(false)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (writable && status !== 'unavailable') return
    setOpen(false)
    setAcknowledged(false)
    setConfirming(null)
  }, [status, writable])

  if (status === 'unavailable') return null
  const selected = options.find(option => option.id === currentValue)
  const busy = status === 'loading' || status === 'saving' || confirming !== null
  const label = selected === undefined
    ? (busy ? t('loading') : t('unavailable'))
    : displayPermissionPreset(selected.id, selected.label, t)
  const description: string = error ?? t('description')
  const confirmingAuto = confirming === AUTO_REVIEW_PRESET

  // Boundary detail lives in RiskConfirmation on enable — not a wall under the cell.
  const boundaryHint = (
    currentValue === FULL_ACCESS_PRESET || currentValue === AUTO_REVIEW_PRESET
  )
    ? t('boundary')
    : undefined

  return (
    <>
      <div className={css.row} aria-busy={busy || undefined}>
        <div className={css.rowText}>
          <div className={css.title}>{t('title')}</div>
          <div
            className={css.desc}
            title={boundaryHint}
            role={error === null ? undefined : 'alert'}
          >
            {description}
          </div>
        </div>
        <Menu
          open={open}
          onClose={() => { setOpen(false) }}
          items={options.map(option => ({
            id: option.id,
            label: displayPermissionPreset(option.id, option.label, t),
          }))}
          selectedId={currentValue}
          onSelect={(id) => {
            setOpen(false)
            if (id === currentValue) return
            if (id === FULL_ACCESS_PRESET || id === AUTO_REVIEW_PRESET) {
              setAcknowledged(false)
              setConfirming(id)
              return
            }
            void select(id)
          }}
          align="end"
          portal
          anchor={(
            <button
              type="button"
              className={css.selector}
              title={boundaryHint}
              aria-haspopup="menu"
              aria-expanded={open}
              disabled={busy || !writable || options.length === 0}
              onClick={() => { setOpen(value => !value) }}
            >
              {label}
              <IconChevronDownOutlineRegular className={css.chevron} />
            </button>
          )}
        />
      </div>
      <RiskConfirmation
        open={confirming !== null}
        title={confirmingAuto ? t('auto.confirm.title') : t('confirm.title')}
        description={confirmingAuto ? t('auto.confirm.description') : t('confirm.description')}
        acknowledgeLabel={confirmingAuto ? t('auto.confirm.acknowledge') : t('confirm.acknowledge')}
        cancelLabel={t('confirm.cancel')}
        confirmLabel={confirmingAuto ? t('auto.confirm.enable') : t('confirm.enable')}
        acknowledged={acknowledged}
        disabled={!writable || status === 'saving'}
        onAcknowledgedChange={setAcknowledged}
        onCancel={() => {
          setAcknowledged(false)
          setConfirming(null)
        }}
        onConfirm={() => {
          const next = confirming
          setAcknowledged(false)
          setConfirming(null)
          if (next !== null) void select(next)
        }}
      />
    </>
  )
}

/**
 * Power-user allowlist — registered as its own General item so it sorts
 * under language / appearance / font size instead of crowding the permission
 * row most people never touch.
 */
export function ExtraWritableRootsRow({
  load, saveRoots, usePermission, t,
}: PermissionRowProps) {
  const status = usePermission(snapshot => snapshot.status)
  const writable = usePermission(snapshot => snapshot.writable)
  const error = usePermission(snapshot => snapshot.error)
  const extraWritableRoots = usePermission(
    snapshot => snapshot.extraWritableRoots,
    sameStringList,
  )

  useEffect(() => {
    void load()
  }, [load])

  if (status === 'unavailable') return null
  const busy = status === 'loading' || status === 'saving'
  return (
    <div className={css.rootsBlock}>
      <ExtraWritableRootsInput
        value={extraWritableRoots}
        disabled={busy || !writable}
        t={t}
        save={saveRoots}
      />
      {error === null
        ? null
        : <p role="alert" className={css.rootsError}>{error}</p>}
    </div>
  )
}

declare module '@xrkseek/client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Permission row copy. */
    'settings.permission': PermissionSettingsKey
  }
}
