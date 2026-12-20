/**
 * Desk-level extra writable roots editor for outsource sandboxes.
 * Chip list + one-path compose — same interaction as Settings → Permission
 * extra writable roots (`ui-permission-presets/PermissionRow`), persisted
 * immediately through `workspace.patchChannel`.
 */
import { memo, useState, type FormEvent, type ReactNode } from 'react'
import { IconCloseFillRegular } from '@xrkseek/client-ui-primitives'
import type { WorkspaceBrowserProps } from './contract/slots.ts'
import css from './TeamRoster.module.css'

type Translate = WorkspaceBrowserProps['t']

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

/** Chip list + one-path compose; each add/remove saves immediately. */
export const ExtraWritableRootsInput = memo(function ExtraWritableRootsInput({
  value,
  disabled,
  t,
  save,
}: {
  value: readonly string[]
  disabled: boolean
  t: Translate
  save: (roots: string[]) => void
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
    const seen = new Set(value)
    const next = [...value, ...parsed.filter((entry) => !seen.has(entry))]
    setDraft('')
    if (next.length === value.length) return
    save(next)
  }
  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    addFromDraft()
  }
  return (
    <div className={css.rootsBlock} aria-busy={disabled || undefined}>
      {value.length > 0 ? (
        <ul className={css.roots} aria-label={t('team.channelLead.rootsLabel')}>
          {value.map((entry) => (
            <li key={entry} className={css.rootsChip}>
              <span className={css.rootsChipPath} title={entry}>{entry}</span>
              <button
                type="button"
                className={css.rootsChipRemove}
                aria-label={`${t('team.channelLead.rootsRemove')}: ${entry}`}
                disabled={disabled}
                onClick={() => { save(value.filter((item) => item !== entry)) }}
              >
                <IconCloseFillRegular size={12} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <form className={css.rootsCompose} onSubmit={onSubmit}>
        <input
          id="team-channel-extra-roots"
          className={css.rootsInput}
          type="text"
          value={draft}
          placeholder={t('team.channelLead.rootsPlaceholder')}
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="done"
          onChange={(event) => {
            setDraft(event.target.value)
            if (invalid) setInvalid(false)
          }}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? 'team-channel-extra-roots-err' : undefined}
        />
        <button
          type="submit"
          className={css.rootsAdd}
          disabled={disabled || draft.trim() === ''}
        >
          {t('team.channelLead.rootsAdd')}
        </button>
      </form>
      {invalid ? (
        <p id="team-channel-extra-roots-err" className={css.error} role="alert">
          {t('team.channelLead.rootsInvalid')}
        </p>
      ) : null}
    </div>
  )
})
