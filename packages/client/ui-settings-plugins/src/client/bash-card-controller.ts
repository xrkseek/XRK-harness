/** The shell card's staged form over the `bash` settings namespace. */

import type { SettingsScope, SnapshotStore } from '@xrkseek/client-runtime/client'
import {
  CardForm,
  numberField,
  type CardActions,
  type CardFieldSpec,
  type CardFieldState,
  type CardShell,
  type FieldWrite,
} from './card-form.ts'

/**
 * Namespace of the bash/terminal capability. Must match Face
 * `FACE_PRODUCT_SETTINGS_NAMESPACES` (`bash`) or the Plugins tab never
 * dispatches this card (Host serves `bash`, not `shell`).
 */
export const SHELL_NS = 'bash'

/** Interpreters the card may stage. */
export type BashBackend = 'auto' | 'bash' | 'cmd' | 'pwsh'

const BACKENDS: readonly BashBackend[] = ['auto', 'bash', 'cmd', 'pwsh']

/** The shell fields this card edits — a subset of the served schema by design. */
export interface BashSettings {
  /** Shell interpreter (`auto` follows Host OS). */
  backend?: BashBackend | string
  /** Foreground command timeout in milliseconds. */
  timeoutMs?: number
  /** Per-stream in-memory output cap in bytes. */
  maxOutputBytes?: number
  /** Foreground bash yield before returning job id (Codex 250–30_000 ms). */
  foregroundYieldMs?: number
}

/** What the shell card renders. */
export interface BashCardState extends CardShell {
  /** Shell interpreter. */
  backend: CardFieldState
  /** Command timeout in milliseconds. */
  timeoutMs: CardFieldState
  /** Per-stream output cap in bytes. */
  maxOutputBytes: CardFieldState
  /** Foreground yield cap in milliseconds. */
  foregroundYieldMs: CardFieldState
}

/** The registration-side face the shell card's slot entry injects. */
export interface BashCardFace extends CardActions {
  hooks: {
    /** Card snapshot bound by the renderer as useBashCard. */
    bashCard: SnapshotStore<BashCardState>
  }
}

function backendField(): CardFieldSpec {
  return {
    field: 'backend',
    format: (value) => (typeof value === 'string' && value ? value : 'auto'),
    parse: (text): FieldWrite | undefined => {
      const trimmed = text.trim() || 'auto'
      if (!(BACKENDS as readonly string[]).includes(trimmed)) return undefined
      return { kind: 'set', value: trimmed }
    },
  }
}

/** Bridges the `bash` scope onto the shell card's staged form. */
export class BashCardController {
  private readonly form: CardForm<BashSettings>
  private readonly store: SnapshotStore<BashCardState>

  /** @param scope - the bound settings scope for the `bash` namespace. */
  constructor(scope: SettingsScope<BashSettings>) {
    this.form = new CardForm(scope, [
      backendField(),
      numberField('timeoutMs'),
      numberField('maxOutputBytes'),
      numberField('foregroundYieldMs'),
    ])
    this.store = this.form.bind(() => this.projection())
  }

  private projection(): BashCardState {
    return {
      ...this.form.shell(),
      backend: this.form.field('backend'),
      timeoutMs: this.form.field('timeoutMs'),
      maxOutputBytes: this.form.field('maxOutputBytes'),
      foregroundYieldMs: this.form.field('foregroundYieldMs'),
    }
  }

  /**
   * Build the face the card's slot registration injects.
   * @returns the card's snapshot and its form actions.
   */
  inject(): BashCardFace {
    return { hooks: { bashCard: this.store }, ...this.form.actions() }
  }
}
