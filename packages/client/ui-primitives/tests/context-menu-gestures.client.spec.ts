// @vitest-environment jsdom
/**
 * DOM gesture contract: selection survives the menu stealing focus, and each
 * editing row still mutates the surface the right-click landed on — including
 * the Lexical-shaped beforeinput / clipboard events contenteditable hosts use.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  rememberClipboardWrite,
  resetClipboardMirrorForTests,
} from '../src/clipboard.ts'
import { readContextMenuHit } from '../src/context-menu.ts'
import { domContextMenuActions } from '../src/contextMenuGestures.ts'

afterEach(() => {
  document.body.replaceChildren()
  window.getSelection()?.removeAllRanges()
  Reflect.deleteProperty(navigator, 'clipboard')
  Reflect.deleteProperty(document, 'execCommand')
  delete (globalThis as { xrkDesktop?: unknown }).xrkDesktop
  delete (globalThis as { XrkShell?: unknown }).XrkShell
  resetClipboardMirrorForTests()
})

/** Build a hit against a live node the way the host does on contextmenu. */
function hitFor(target: HTMLElement): ReturnType<typeof readContextMenuHit> {
  const event = new MouseEvent('contextmenu', { clientX: 10, clientY: 10, bubbles: true })
  Object.defineProperty(event, 'target', { value: target })
  return readContextMenuHit(event)
}

/** Select every text node under an element. */
function selectAll(el: HTMLElement): void {
  const selection = window.getSelection()
  if (selection === null) throw new Error('jsdom has no Selection')
  const range = document.createRange()
  range.selectNodeContents(el)
  selection.removeAllRanges()
  selection.addRange(range)
}

describe('domContextMenuActions selection restore', () => {
  it('deletes a contenteditable highlight after the menu has cleared it', () => {
    const editor = document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    editor.textContent = 'hello world'
    document.body.append(editor)
    selectAll(editor)
    const hit = hitFor(editor)
    expect(hit.selectionText).toBe('hello world')

    // Menu focus steals the caret; the bookmark on the hit must still work.
    const thief = document.createElement('button')
    document.body.append(thief)
    thief.focus()
    expect(window.getSelection()?.toString() ?? '').toBe('')

    // No Lexical listener: beforeinput is not prevented, so execCommand runs.
    const exec = vi.fn((command: string) => {
      if (command !== 'delete') return false
      const live = window.getSelection()
      if (live === null || live.rangeCount === 0 || live.isCollapsed) return false
      live.getRangeAt(0).deleteContents()
      return true
    })
    Object.defineProperty(document, 'execCommand', { configurable: true, value: exec })

    domContextMenuActions.remove(hit)
    expect(exec).toHaveBeenCalledWith('delete')
    expect(editor.textContent).toBe('')
  })

  it('prefers beforeinput deleteContentBackward when the editor handles it', () => {
    const editor = document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    editor.textContent = 'keep'
    document.body.append(editor)
    selectAll(editor)
    const hit = hitFor(editor)
    const exec = vi.fn(() => false)
    Object.defineProperty(document, 'execCommand', { configurable: true, value: exec })
    const types: string[] = []
    editor.addEventListener('beforeinput', (event) => {
      types.push(event.inputType)
      event.preventDefault()
      editor.textContent = ''
    })
    domContextMenuActions.remove(hit)
    expect(types).toEqual(['deleteContentBackward'])
    expect(exec).not.toHaveBeenCalled()
    expect(editor.textContent).toBe('')
  })

  it('selectAll scopes to the editable, not the whole document', () => {
    const outside = document.createElement('p')
    outside.textContent = 'outside'
    const editor = document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    editor.textContent = 'inside'
    document.body.append(outside, editor)
    domContextMenuActions.selectAll(hitFor(editor))
    expect(window.getSelection()?.toString()).toBe('inside')
  })

  it('selectAll + remove clears a native textarea even when focus left it', () => {
    const area = document.createElement('textarea')
    area.value = 'draft body'
    document.body.append(area)
    area.focus()
    area.select()
    const hit = hitFor(area)
    const thief = document.createElement('button')
    document.body.append(thief)
    thief.focus()
    expect(document.activeElement).toBe(thief)

    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: vi.fn(() => false),
    })
    domContextMenuActions.remove(hit)
    expect(area.value).toBe('')
  })

  it('copy falls back to clipboard.writeText when execCommand cannot copy', async () => {
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: vi.fn(() => false),
    })
    const editor = document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    editor.textContent = 'copy me'
    document.body.append(editor)
    selectAll(editor)
    const hit = hitFor(editor)
    domContextMenuActions.copy(hit)
    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('copy me')
    })
    vi.unstubAllGlobals()
  })

  it('prose copy uses the hit snapshot when the live selection was cleared', async () => {
    // Menu autofocus / close restore often collapses the range; execCommand
    // can still return true with an empty clipboard — snapshot must win.
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    const exec = vi.fn(() => true)
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: exec,
    })
    const prose = document.createElement('p')
    prose.textContent = 'terminal cmd'
    document.body.append(prose)
    selectAll(prose)
    const hit = hitFor(prose)
    expect(hit.editable).toBeNull()
    expect(hit.selectionText).toBe('terminal cmd')
    window.getSelection()?.removeAllRanges()
    expect(window.getSelection()?.toString() ?? '').toBe('')
    domContextMenuActions.copy(hit)
    expect(exec).not.toHaveBeenCalled()
    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('terminal cmd')
    })
    vi.unstubAllGlobals()
  })

  it('undo/redo fire historyUndo/historyRedo beforeinput for contenteditable', () => {
    const editor = document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    editor.textContent = 'x'
    document.body.append(editor)
    const types: string[] = []
    editor.addEventListener('beforeinput', (event) => {
      types.push(event.inputType)
      event.preventDefault()
    })
    const exec = vi.fn(() => false)
    Object.defineProperty(document, 'execCommand', { configurable: true, value: exec })
    const hit = hitFor(editor)
    domContextMenuActions.undo(hit)
    domContextMenuActions.redo(hit)
    expect(types).toEqual(['historyUndo', 'historyRedo'])
    expect(exec).not.toHaveBeenCalled()
  })

  it('cut dispatches a cut event and flushes the hit text to the system clipboard', async () => {
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: vi.fn(() => false),
    })
    const editor = document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    editor.textContent = 'snip'
    document.body.append(editor)
    selectAll(editor)
    const hit = hitFor(editor)
    let sawCut = false
    editor.addEventListener('cut', (event) => {
      sawCut = true
      event.preventDefault()
      editor.textContent = ''
    })
    domContextMenuActions.cut(hit)
    expect(sawCut).toBe(true)
    expect(editor.textContent).toBe('')
    // jsdom's DataTransfer is incomplete; the hit still carries the text we cut.
    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('snip')
    })
    vi.unstubAllGlobals()
  })

  it('paste uses the open-time snapshot when Desktop shell clipboard is absent', () => {
    const area = document.createElement('textarea')
    area.value = 'before'
    document.body.append(area)
    area.focus()
    area.setSelectionRange(6, 6)
    const hit = hitFor(area)
    const inserted: string[] = []
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: (command: string, _show?: boolean, value?: string) => {
        if (command === 'insertText' && typeof value === 'string') {
          inserted.push(value)
          area.setRangeText(value, area.selectionStart ?? 0, area.selectionEnd ?? 0, 'end')
          return true
        }
        return false
      },
    })
    domContextMenuActions.paste(hit, false, { text: 'from-probe', files: [] })
    expect(inserted).toEqual(['from-probe'])
    expect(area.value).toBe('beforefrom-probe')
  })

  it('paste reads Desktop shell clipboard ahead of the open-time snapshot', () => {
    ;(globalThis as { xrkDesktop?: { clipboard: { readText: () => string } } }).xrkDesktop = {
      clipboard: { readText: () => 'from-shell' },
    }
    try {
      const area = document.createElement('textarea')
      area.value = ''
      document.body.append(area)
      area.focus()
      const hit = hitFor(area)
      Object.defineProperty(document, 'execCommand', {
        configurable: true,
        value: (command: string, _show?: boolean, value?: string) => {
          if (command === 'insertText' && typeof value === 'string') {
            area.value += value
            return true
          }
          return false
        },
      })
      // Stale snapshot must lose to a live shell read.
      domContextMenuActions.paste(hit, false, { text: 'stale', files: [] })
      expect(area.value).toBe('from-shell')
    } finally {
      delete (globalThis as { xrkDesktop?: unknown }).xrkDesktop
    }
  })

  it('paste prefers Desktop webContents.paste when shell read is empty (WeChat-shaped)', () => {
    rememberClipboardWrite('stale-mirror')
    const area = document.createElement('textarea')
    area.value = ''
    document.body.append(area)
    area.focus()
    const shellPaste = vi.fn(() => {
      area.value += 'from-os-wechat'
      return true
    })
    ;(globalThis as {
      xrkDesktop?: { clipboard: { readText: () => string; paste: () => boolean } }
    }).xrkDesktop = {
      clipboard: { readText: () => '', paste: shellPaste },
    }
    const commands: string[] = []
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: (command: string, _show?: boolean, value?: string) => {
        commands.push(command)
        if (command === 'insertText' && typeof value === 'string') {
          area.value += value
          return true
        }
        return false
      },
    })
    // Empty shell + preferNativePaste must not insert the stale mirror.
    domContextMenuActions.paste(hitFor(area), false, {
      text: '',
      files: [],
      preferNativePaste: true,
    })
    expect(shellPaste).toHaveBeenCalledTimes(1)
    expect(area.value).toBe('from-os-wechat')
    expect(commands).not.toContain('insertText')
    expect(commands).not.toContain('paste')
  })

  it('paste falls back to execCommand paste when shell paste bridge is absent', () => {
    ;(globalThis as { xrkDesktop?: { clipboard: { readText: () => string } } }).xrkDesktop = {
      clipboard: { readText: () => '' },
    }
    const area = document.createElement('textarea')
    area.value = ''
    document.body.append(area)
    area.focus()
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: (command: string) => {
        if (command === 'paste') {
          area.value += 'from-exec-paste'
          return true
        }
        return false
      },
    })
    domContextMenuActions.paste(hitFor(area), false, {
      text: '',
      files: [],
      preferNativePaste: true,
    })
    expect(area.value).toBe('from-exec-paste')
  })

  it('paste never inserts the stale mirror when Desktop shell is present', () => {
    rememberClipboardWrite('stale-mirror')
    ;(globalThis as { xrkDesktop?: { clipboard: { readText: () => string } } }).xrkDesktop = {
      clipboard: { readText: () => '' },
    }
    const area = document.createElement('textarea')
    area.value = 'keep'
    document.body.append(area)
    area.focus()
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: () => false,
    })
    domContextMenuActions.paste(hitFor(area), false, {
      text: '',
      files: [],
      preferNativePaste: true,
    })
    // Native miss + Desktop shell → leave the field alone (no stale mirror).
    expect(area.value).toBe('keep')
  })

  it('phone shell uses execCommand paste ahead of the stale mirror', () => {
    rememberClipboardWrite('stale-mirror')
    ;(globalThis as { XrkShell?: { postMessage: (raw: string) => void } }).XrkShell = {
      postMessage: () => {},
    }
    const area = document.createElement('textarea')
    area.value = ''
    document.body.append(area)
    area.focus()
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: (command: string) => {
        if (command === 'paste') {
          area.value += 'from-wechat'
          return true
        }
        return false
      },
    })
    domContextMenuActions.paste(hitFor(area), false, {
      text: '',
      files: [],
      preferNativePaste: true,
    })
    expect(area.value).toBe('from-wechat')
  })

  it('phone shell falls back to the mirror only when native paste refuses', () => {
    rememberClipboardWrite('from-in-app-copy')
    ;(globalThis as { XrkShell?: { postMessage: (raw: string) => void } }).XrkShell = {
      postMessage: () => {},
    }
    const area = document.createElement('textarea')
    area.value = ''
    document.body.append(area)
    area.focus()
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: (command: string, _show?: boolean, value?: string) => {
        if (command === 'paste') return false
        if (command === 'insertText' && typeof value === 'string') {
          area.value += value
          return true
        }
        return false
      },
    })
    domContextMenuActions.paste(hitFor(area), false, {
      text: '',
      files: [],
      preferNativePaste: true,
    })
    expect(area.value).toBe('from-in-app-copy')
  })

  it('ordinary browser paste still delivers the open-time mirror snapshot', () => {
    // No Desktop / phone shell — Web Host tab.
    const area = document.createElement('textarea')
    area.value = ''
    document.body.append(area)
    area.focus()
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: (command: string, _show?: boolean, value?: string) => {
        if (command === 'insertText' && typeof value === 'string') {
          area.value += value
          return true
        }
        return false
      },
    })
    domContextMenuActions.paste(hitFor(area), false, {
      text: 'from-browser-probe',
      files: [],
    })
    expect(area.value).toBe('from-browser-probe')
  })

  it('copy still writes hit text when execCommand copy reports success emptily', async () => {
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: vi.fn(() => true), // "success" without filling the OS clipboard
    })
    const editor = document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    editor.textContent = 'keep me'
    document.body.append(editor)
    selectAll(editor)
    const hit = hitFor(editor)
    domContextMenuActions.copy(hit)
    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('keep me')
    })
    vi.unstubAllGlobals()
  })
})
