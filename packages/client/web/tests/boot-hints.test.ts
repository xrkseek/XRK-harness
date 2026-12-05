/**
 * Kernel boot-hint copy: progressive plugin counts + Host/Face phase labels (zh/en/ja).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BOOT_FAILURE_LIST_LIMIT,
  BOOT_HOST_TIP_INTERVAL_MS,
  BOOT_LANG_STAMP_KEY,
  bootConnectionHint,
  bootFailureRows,
  bootFailedTitle,
  bootHostPhaseHint,
  bootPluginHint,
  bootSessionsHint,
  rememberBootLang,
  resolveBootLang,
} from '../src/boot-hints.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('resolveBootLang', () => {
  it('prefers product Settings over Desktop and navigator', () => {
    expect(resolveBootLang({
      productLocaleId: 'zh',
      desktopLocaleId: 'en',
      navigatorLanguages: ['en-US'],
    })).toBe('zh')
    expect(resolveBootLang({
      productLocaleId: 'en',
      desktopLocaleId: 'zh-CN',
    })).toBe('en')
    expect(resolveBootLang({
      productLocaleId: 'ja',
      desktopLocaleId: 'en',
    })).toBe('ja')
  })

  it('falls back through Desktop, remembered stamp, then navigator', () => {
    expect(resolveBootLang({ desktopLocaleId: 'zh-CN' })).toBe('zh')
    expect(resolveBootLang({ desktopLocaleId: 'ja-JP' })).toBe('ja')
    expect(resolveBootLang({
      rememberedLocaleId: 'zh',
      navigatorLanguages: ['en-US'],
    })).toBe('zh')
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value) },
      removeItem: (key: string) => { store.delete(key) },
    })
    rememberBootLang('zh')
    expect(store.get(BOOT_LANG_STAMP_KEY)).toBe('zh')
    // Stamp beats Cursor/embedder navigator (often en-US) on hard refresh.
    expect(resolveBootLang({ navigatorLanguages: ['en-US'] })).toBe('zh')
    expect(resolveBootLang({ navigatorLanguages: ['ja-JP'] })).toBe('zh')
    // Explicit empty rememberedLocaleId skips localStorage and falls through.
    expect(resolveBootLang({
      rememberedLocaleId: '',
      navigatorLanguages: ['ja-JP'],
    })).toBe('ja')
    expect(resolveBootLang({
      rememberedLocaleId: '',
      navigatorLanguages: ['fr-FR'],
    })).toBe('en')
    expect(resolveBootLang({
      rememberedLocaleId: '',
      navigatorLanguages: ['zh-Hans-CN', 'en'],
    })).toBe('zh')
  })
})

describe('bootPluginHint', () => {
  it('starts with the bare plugin tier label', () => {
    expect(bootPluginHint({})).toBe('Summoning plugins…')
    expect(bootPluginHint({}, 'zh')).toBe('正在召唤插件…')
  })

  it('counts active and failed against the projected entry total', () => {
    expect(bootPluginHint({
      a: 'active',
      b: 'loading',
      c: 'failed',
      d: 'pending',
    })).toBe('Summoning plugins… 2/4')
    expect(bootPluginHint({
      a: 'active',
      b: 'loading',
    }, 'zh')).toBe('正在召唤插件… 1/2')
  })
})

describe('bootHostPhaseHint', () => {
  it('matches Desktop IPC wire phases only', () => {
    expect(bootHostPhaseHint(undefined)).toBe('Waking Host…')
    expect(bootHostPhaseHint('attaching')).toBe('Tucking Host into the shell…')
    expect(bootHostPhaseHint('ready')).toBe('Knocking on Face…')
    expect(bootHostPhaseHint('starting', 'zh')).toBe('正在唤醒 Host…')
    expect(bootHostPhaseHint('attaching', 'zh')).toBe('正在把 Host 塞进壳里…')
    expect(bootHostPhaseHint('ready', 'zh')).toBe('正在敲 Face 的门…')
  })

  it('rotates tips by elapsed time inside the same wire phase', () => {
    expect(bootHostPhaseHint('attaching', 'en', {
      elapsedMs: BOOT_HOST_TIP_INTERVAL_MS,
    })).toBe('Threading the IPC pipes…')
    expect(bootHostPhaseHint('attaching', 'en', {
      elapsedMs: BOOT_HOST_TIP_INTERVAL_MS * 2,
    })).toBe('Host is assembling the stack…')
    expect(bootHostPhaseHint('attaching', 'zh', {
      elapsedMs: BOOT_HOST_TIP_INTERVAL_MS,
    })).toBe('正在打通 IPC 管道…')
    expect(bootHostPhaseHint('attaching', 'zh', {
      elapsedMs: BOOT_HOST_TIP_INTERVAL_MS * 6,
    })).toBe('还在炖着，马上出锅…')
  })
})

describe('bootConnectionHint', () => {
  it('maps handshake phases to splash copy', () => {
    expect(bootConnectionHint(undefined)).toBe('Knocking on Face…')
    expect(bootConnectionHint('handshake:host')).toBe('Waking Host…')
    expect(bootConnectionHint('handshake:describe')).toBe('Asking Host who it is…')
    expect(bootConnectionHint('handshake:streams')).toBe('Opening the event firehose…')
    expect(bootConnectionHint('retry:backoff')).toBe('Taking a breath, then retry…')
    expect(bootConnectionHint('retry:halted')).toMatch(/Host stopped/)
  })

  it('mirrors Chinese connection phases', () => {
    expect(bootConnectionHint('handshake:describe', { lang: 'zh' })).toBe('正在问 Host 你是谁…')
    expect(bootConnectionHint('handshake:streams', { lang: 'zh' })).toBe('正在打开事件流…')
    expect(bootConnectionHint('retry:halted', { lang: 'zh' })).toMatch(/Host 已停/)
    expect(bootSessionsHint('zh')).toBe('正在排队你的会话…')
    expect(bootFailedTitle('zh')).toBe('插件加载失败')
  })

  it('mirrors Japanese connection phases', () => {
    expect(bootConnectionHint('handshake:describe', { lang: 'ja' })).toBe('Host に身元を確認しています…')
    expect(bootHostPhaseHint('starting', 'ja')).toBe('Host を起こしています…')
    expect(bootSessionsHint('ja')).toBe('セッションを並べています…')
    expect(bootFailedTitle('ja')).toBe('プラグインの読み込みに失敗しました')
  })

  it('never says Starting Host after Fetch is attached', () => {
    expect(bootConnectionHint('handshake:host', { hostAttached: true })).toBe('Knocking on Face…')
    expect(bootConnectionHint('handshake:host', { hostAttached: true, lang: 'zh' })).toBe('正在敲 Face 的门…')
  })
})

describe('bootFailureRows', () => {
  it('renders ids verbatim while under the cap', () => {
    expect(bootFailureRows([])).toEqual({ ids: [], overflow: undefined })
    expect(bootFailureRows(['@xrkseek/client-ui-layout', 'bad'])).toEqual({
      ids: ['@xrkseek/client-ui-layout', 'bad'],
      overflow: undefined,
    })
    // No cause, no advice — the splash names who and stops there.
    expect(bootFailureRows(['bad']).overflow).toBeUndefined()
  })

  it('caps the roster and folds the tail into one count line', () => {
    const ids = Array.from({ length: 14 }, (_, i) => `id-${String(i)}`)
    const en = bootFailureRows(ids)
    expect(en.ids).toHaveLength(BOOT_FAILURE_LIST_LIMIT)
    expect(en.ids[0]).toBe('id-0')
    expect(en.overflow).toBe('…and 2 more')
    expect(bootFailureRows(ids, 'zh').overflow).toBe('还有 2 个')
    expect(bootFailureRows(ids, 'ja').overflow).toBe('ほか 2 件')
  })
})
