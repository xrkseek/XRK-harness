// @vitest-environment jsdom
/**
 * DecoratorPortals: folded-paste / chip faces must remount after root
 * detach/reattach without a keystroke. A stuck blank portal left Send lit
 * with an empty-looking composer — Stop and Ctrl+Enter then looked dead.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { DraftEditorRuntime } from '../src/client/input/editor/runtime.ts'
import { DecoratorPortals } from '../src/client/input/editor/DecoratorPortals.tsx'
import { FOLD_THRESHOLD_LINES } from '../src/client/input/editor/pasted-fold.ts'

afterEach(() => {
  cleanup()
})

function multiLinePaste(): string {
  return Array.from({ length: FOLD_THRESHOLD_LINES }, (_, i) => `行 ${i} 内容`).join('\n')
}

describe('DecoratorPortals', () => {
  it('remounts a folded-paste face after root reattach without a keystroke', async () => {
    const rt = new DraftEditorRuntime({
      onUpdate: () => {},
      openReference: () => false,
      activeClaimToken: () => null,
      lexicon: () => new Map(),
      resolveLexicon: () => undefined,
    })
    rt.register()

    const host = document.createElement('div')
    host.contentEditable = 'true'
    document.body.appendChild(host)
    rt.editor.setRootElement(host)
    rt.paste(multiLinePaste())
    expect(Object.keys(rt.editor.getDecorators()).length).toBeGreaterThan(0)

    render(<DecoratorPortals editor={rt.editor} />)
    expect(document.querySelector('[data-composer-pasted-summary]')).toBeTruthy()

    // Detach: Lexical drops host spans; decorator map can stay unchanged.
    await act(async () => {
      rt.editor.setRootElement(null)
    })
    expect(document.querySelector('[data-composer-pasted-summary]')).toBeNull()

    const next = document.createElement('div')
    next.contentEditable = 'true'
    document.body.appendChild(next)
    await act(async () => {
      rt.editor.setRootElement(next)
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => { resolve() })
      })
    })

    expect(document.querySelector('[data-composer-pasted-summary]')).toBeTruthy()
    rt.editor.setRootElement(null)
    host.remove()
    next.remove()
  })
})
