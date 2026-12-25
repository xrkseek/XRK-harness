// @vitest-environment jsdom
/**
 * The right-click model's own edges: what a hit resolves to, and which rows a
 * given hit yields. The host's behaviour (open, close, run, keyboard) is
 * specified in context-menu.client.spec.tsx; this file pins the branches that
 * a contenteditable-only host test cannot reach — a text control's selection,
 * a link under the pointer, an empty clipboard.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  buildContextMenuEntries,
  contextMenuHistoryEnabled,
  hasContextMenuSelection,
  probeContextMenuClipboard,
  readContextMenuHit,
} from '../src/context-menu.ts'
import type { ContextMenuActions, ContextMenuHit, ContextMenuLabels } from '../src/context-menu.ts'

const labels: ContextMenuLabels = {
  undo: 'Undo',
  redo: 'Redo',
  cut: 'Cut',
  copy: 'Copy',
  paste: 'Paste',
  pastePlainText: 'Paste as Plain Text',
  delete: 'Delete',
  selectAll: 'Select All',
  copyLink: 'Copy Link Address',
  translate: 'Translate',
}

const actions: ContextMenuActions = {
  copy: vi.fn(),
  cut: vi.fn(),
  remove: vi.fn(),
  selectAll: vi.fn(),
  undo: vi.fn(),
  redo: vi.fn(),
  copyText: vi.fn(),
  paste: vi.fn(),
}

/** Build a hit for an element, defaulting the fields each test does not care about. */
function hitOn(target: HTMLElement, overrides: Partial<ContextMenuHit> = {}): ContextMenuHit {
  const event = new MouseEvent('contextmenu', { clientX: 40, clientY: 60, bubbles: true })
  Object.defineProperty(event, 'target', { value: target })
  return { ...readContextMenuHit(event), ...overrides }
}

/** A textarea in the document with a set selection range. */
function textareaWithSelection(start: number, end: number): HTMLTextAreaElement {
  const el = document.createElement('textarea')
  el.value = 'draft text'
  document.body.append(el)
  el.setSelectionRange(start, end)
  return el
}

const EMPTY_CLIPBOARD = { text: '', files: [] as const }

function rowsOf(
  hit: ContextMenuHit,
  clipboard: { text: string; files: readonly File[] } = EMPTY_CLIPBOARD,
): string[] {
  return buildContextMenuEntries({ hit, labels, clipboard, actions })
    .filter(entry => entry.kind === 'row')
    .map(entry => (entry.kind === 'row' ? entry.id : ''))
}

describe('context menu hit', () => {
  it('reads a text control selection, which is not a document selection', () => {
    const selected = textareaWithSelection(0, 5)
    const selectedHit = hitOn(selected)
    expect(hasContextMenuSelection(selectedHit)).toBe(true)
    expect(selectedHit.selectionText).toBe('draft')
    expect(selectedHit.selection).toEqual({ kind: 'control', start: 0, end: 5 })
    const caretOnly = textareaWithSelection(3, 3)
    expect(hasContextMenuSelection(hitOn(caretOnly))).toBe(false)
  })

  it('walks up to the editable ancestor and ignores read-only controls', () => {
    const editor = document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    const inner = document.createElement('span')
    editor.append(inner)
    document.body.append(editor)
    expect(hitOn(inner).isEditable).toBe(true)

    const locked = document.createElement('textarea')
    locked.readOnly = true
    document.body.append(locked)
    expect(hitOn(locked).isEditable).toBe(false)
  })

  it('takes the anchor under the pointer and drops in-page hashes', () => {
    const anchor = document.createElement('a')
    anchor.href = 'https://example.com/adr'
    const inner = document.createElement('span')
    anchor.append(inner)
    document.body.append(anchor)
    expect(hitOn(inner).linkUrl).toBe('https://example.com/adr')

    const hash = document.createElement('a')
    hash.href = '#section'
    document.body.append(hash)
    expect(hitOn(hash).linkUrl).toBe('')
  })
})

describe('context menu rows', () => {
  it('greys paste on an empty clipboard and offers no plain-text row', () => {
    const editor = document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    document.body.append(editor)
    const entries = buildContextMenuEntries({
      hit: hitOn(editor), labels, clipboard: EMPTY_CLIPBOARD, actions,
    })
    expect(rowsOf(hitOn(editor))).toEqual(['undo', 'redo', 'cut', 'copy', 'paste', 'delete', 'select-all'])
    const paste = entries.find(entry => entry.kind === 'row' && entry.id === 'paste')
    expect(paste?.kind === 'row' && paste.disabled).toBe(true)
  })

  it('keeps undo/redo enabled on contenteditable (Lexical owns that stack)', () => {
    const editor = document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    document.body.append(editor)
    const hit = hitOn(editor)
    // queryCommandEnabled would often say false; the composer still needs the rows.
    expect(contextMenuHistoryEnabled(hit, 'undo')).toBe(true)
    expect(contextMenuHistoryEnabled(hit, 'redo')).toBe(true)
    const entries = buildContextMenuEntries({
      hit, labels, clipboard: EMPTY_CLIPBOARD, actions,
    })
    for (const id of ['undo', 'redo']) {
      const row = entries.find(entry => entry.kind === 'row' && entry.id === id)
      expect(row?.kind === 'row' && row.disabled).toBe(false)
    }
  })

  it('enables paste when only an image is on the clipboard', () => {
    const editor = document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    document.body.append(editor)
    expect(rowsOf(hitOn(editor), {
      text: '',
      files: [new File([new Uint8Array([1])], 'clip.png', { type: 'image/png' })],
    })).toContain('paste-plain')
  })

  it('coarse pointer + editable selection: Copy only (no Delete / edit block)', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('pointer: coarse'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
      onchange: null,
    }))
    const selected = textareaWithSelection(0, 5)
    expect(rowsOf(hitOn(selected), { text: 'x', files: [] })).toEqual(['copy'])
    vi.unstubAllGlobals()
  })

  it('offers copy alone on selected prose, and copy-link beside a link', () => {
    const paragraph = document.createElement('p')
    const anchor = document.createElement('a')
    anchor.href = 'https://example.com/adr'
    paragraph.append('ADR-0008', anchor)
    document.body.append(paragraph)
    const hit = hitOn(anchor, { selectionText: 'ADR-0008', linkUrl: 'https://example.com/adr' })
    expect(rowsOf(hit)).toEqual(['copy', 'copy-link'])
  })

  it('offers translate when the host provides a translate gesture', () => {
    const paragraph = document.createElement('p')
    paragraph.textContent = 'hello world'
    document.body.append(paragraph)
    const hit = hitOn(paragraph, { selectionText: 'hello world' })
    const translate = vi.fn()
    const entries = buildContextMenuEntries({
      hit,
      labels,
      clipboard: EMPTY_CLIPBOARD,
      actions: { ...actions, translate },
    })
    // Short selection toolbar: Copy + Translate with no hairline between them.
    expect(entries.map(e => (e.kind === 'row' ? e.id : e.kind))).toEqual([
      'copy',
      'translate',
    ])
    const row = entries.find(e => e.kind === 'row' && e.id === 'translate')
    expect(row?.kind === 'row').toBe(true)
    if (row?.kind === 'row') row.run()
    expect(translate).toHaveBeenCalledWith(hit)
  })

  it('does not repeat a link row when the selection already is the URL', () => {
    const anchor = document.createElement('a')
    anchor.href = 'https://example.com/adr'
    document.body.append(anchor)
    const hit = hitOn(anchor, { selectionText: 'https://example.com/adr' })
    expect(rowsOf(hit)).not.toContain('copy-link')
  })

  it('says nothing at all where there is nothing to do', () => {
    const blank = document.createElement('div')
    document.body.append(blank)
    expect(rowsOf(hitOn(blank))).toEqual([])
  })
})

describe('context menu clipboard probe', () => {
  it('greys Paste when nothing readable is held', async () => {
    // No shell, no Clipboard API, no mirror — do not fake-enable the row.
    expect(await probeContextMenuClipboard()).toEqual({
      text: '',
      files: [],
    })
  })

  it('captures text for Paste while probing enablement', async () => {
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: {
        read: async () => [{
          types: ['text/plain'],
          getType: async () => new Blob(['copied'], { type: 'text/plain' }),
        }],
        readText: async () => 'copied',
      },
    })
    expect(await probeContextMenuClipboard()).toEqual({
      text: 'copied',
      files: [],
    })
    vi.unstubAllGlobals()
  })

  it('does not fake-enable Paste when the clipboard read is refused', async () => {
    // Ctrl+V still works; a grey menu row is honest. Desktop uses shell clipboard.
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: { read: async () => { throw new Error('denied') } },
    })
    expect(await probeContextMenuClipboard()).toEqual({
      text: '',
      files: [],
    })
    vi.unstubAllGlobals()
  })

  it('uses the same-origin write mirror when present', async () => {
    const { rememberClipboardWrite, resetClipboardMirrorForTests } = await import(
      '../src/clipboard.ts'
    )
    resetClipboardMirrorForTests()
    rememberClipboardWrite('from-copy')
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: { read: async () => { throw new Error('denied') } },
    })
    expect(await probeContextMenuClipboard()).toEqual({
      text: 'from-copy',
      files: [],
    })
    vi.unstubAllGlobals()
    resetClipboardMirrorForTests()
  })

  it('prefers the Desktop shell clipboard over Chromium clipboard-read', async () => {
    ;(globalThis as { xrkDesktop?: { clipboard: { readText: () => string } } }).xrkDesktop = {
      clipboard: { readText: () => 'from-electron' },
    }
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: {
        read: async () => {
          throw new Error('denied')
        },
      },
    })
    try {
      expect(await probeContextMenuClipboard()).toEqual({
        text: 'from-electron',
        files: [],
      })
    } finally {
      delete (globalThis as { xrkDesktop?: unknown }).xrkDesktop
      vi.unstubAllGlobals()
    }
  })

  it('does not use the in-app mirror when Desktop shell read is empty', async () => {
    // WeChat-shaped: OS has pasteable content Ctrl+V can deliver, sync shell
    // read returns "", mirror still holds an older in-app Copy — must not paste
    // that stale mirror from the menu.
    const { rememberClipboardWrite, resetClipboardMirrorForTests } = await import(
      '../src/clipboard.ts'
    )
    resetClipboardMirrorForTests()
    rememberClipboardWrite('stale-in-app-copy')
    ;(globalThis as { xrkDesktop?: { clipboard: { readText: () => string } } }).xrkDesktop = {
      clipboard: { readText: () => '' },
    }
    try {
      expect(await probeContextMenuClipboard()).toEqual({
        text: '',
        files: [],
        preferNativePaste: true,
      })
    } finally {
      delete (globalThis as { xrkDesktop?: unknown }).xrkDesktop
      resetClipboardMirrorForTests()
    }
  })

  it('phone thin shell prefers OS native paste over a stale mirror', async () => {
    const { rememberClipboardWrite, resetClipboardMirrorForTests } = await import(
      '../src/clipboard.ts'
    )
    resetClipboardMirrorForTests()
    rememberClipboardWrite('stale-in-app-copy')
    ;(globalThis as { XrkShell?: { postMessage: (raw: string) => void } }).XrkShell = {
      postMessage: () => {},
    }
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: { read: async () => { throw new Error('denied') } },
    })
    try {
      expect(await probeContextMenuClipboard()).toEqual({
        text: '',
        files: [],
        preferNativePaste: true,
      })
    } finally {
      delete (globalThis as { XrkShell?: unknown }).XrkShell
      vi.unstubAllGlobals()
      resetClipboardMirrorForTests()
    }
  })

  it('ordinary browser keeps the mirror and never sets preferNativePaste', async () => {
    const { rememberClipboardWrite, resetClipboardMirrorForTests } = await import(
      '../src/clipboard.ts'
    )
    resetClipboardMirrorForTests()
    rememberClipboardWrite('from-copy')
    // No xrkDesktop / XrkShell — Web Host in a normal browser tab.
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: { read: async () => { throw new Error('denied') } },
    })
    try {
      expect(await probeContextMenuClipboard()).toEqual({
        text: 'from-copy',
        files: [],
      })
    } finally {
      vi.unstubAllGlobals()
      resetClipboardMirrorForTests()
    }
  })

  it('enables Paste via preferNativePaste without a plain-text row', () => {
    const editor = document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    document.body.append(editor)
    const hit = hitOn(editor)
    const entries = buildContextMenuEntries({
      hit,
      labels,
      clipboard: { text: '', files: [], preferNativePaste: true },
      actions,
    })
    const ids = entries
      .filter((entry): entry is Extract<typeof entry, { kind: 'row' }> => entry.kind === 'row')
      .map((entry) => entry.id)
    expect(ids).toContain('paste')
    expect(ids).not.toContain('paste-plain')
    const paste = entries.find((entry) => entry.kind === 'row' && entry.id === 'paste')
    expect(paste?.kind === 'row' && paste.disabled).toBe(false)
  })
})