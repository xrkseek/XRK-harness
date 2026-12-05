/**
 * Quiet one-line 一言 under the hero slogan. Day-stable local pool first;
 * optional live hitokoto.cn refresh when online (falls back silently).
 */

import { useEffect, useState, type ReactNode } from 'react'
import type { ConversationSlotProps } from '../contract/slots.ts'
import css from './HeroHitokoto.module.css'

type HeroTranslate = ConversationSlotProps['t']

/** Local pool — day-of-year picks one; no network required. */
const LOCAL_ZH = [
  '把今天过成值得被记住的一页。',
  '先把一件小事做完，再谈远方。',
  '光在前面，脚步就有方向。',
  '留白也是一种完成。',
  '问清楚再动手，往往更快。',
  '耐心是隐藏的算力。',
  '少一点慌张，多一点顺序。',
  '今天也适合把难事先拆开。',
] as const

const LOCAL_EN = [
  'Make today a page worth keeping.',
  'Finish one small thing before the horizon.',
  'Light ahead is enough direction.',
  'Whitespace can be a kind of done.',
  'Ask clearly, then move.',
  'Patience is quiet compute.',
  'Less hurry, more order.',
  'Hard work unpacks better in pieces.',
] as const

const LOCAL_JA = [
  '今日を、残したくなる一頁に。',
  '遠い話の前に、小さな一件を終える。',
  '先に光があれば、歩ける。',
  '余白も、完成の一種。',
  '聞いてから動くほうが速い。',
  '忍耐は静かな計算力。',
  '焦りを減らし、順序を増やす。',
  '難しいことは、まず分けてみる。',
] as const

function poolForLang(lang: string): readonly string[] {
  if (lang.startsWith('ja')) return LOCAL_JA
  if (lang.startsWith('en')) return LOCAL_EN
  return LOCAL_ZH
}

function dayIndex(now: Date, size: number): number {
  const start = Date.UTC(now.getFullYear(), 0, 0)
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  const day = Math.floor((today - start) / 86_400_000)
  return ((day % size) + size) % size
}

function uiLang(): string {
  if (typeof document === 'undefined') return 'zh'
  return document.documentElement.lang?.trim() || 'zh'
}

export function HeroHitokoto({ t, now }: {
  t: HeroTranslate
  now?: Date
}): ReactNode {
  const stamp = now ?? new Date()
  const lang = uiLang()
  const pool = poolForLang(lang)
  const [line, setLine] = useState(() => pool[dayIndex(stamp, pool.length)]!)

  useEffect(() => {
    const local = poolForLang(uiLang())
    setLine(local[dayIndex(now ?? new Date(), local.length)]!)
    if (typeof fetch !== 'function') return
    let cancelled = false
    const ac = new AbortController()
    const timer = window.setTimeout(() => { ac.abort() }, 1800)
    void fetch('https://v1.hitokoto.cn/?c=i&c=k&c=d&encode=json', {
      signal: ac.signal,
      credentials: 'omit',
    })
      .then(async (res) => {
        if (!res.ok) return
        const body = await res.json() as { hitokoto?: unknown }
        const text = typeof body.hitokoto === 'string' ? body.hitokoto.trim() : ''
        if (!cancelled && text.length > 0 && text.length <= 48) setLine(text)
      })
      .catch(() => undefined)
      .finally(() => { window.clearTimeout(timer) })
    return () => {
      cancelled = true
      ac.abort()
      window.clearTimeout(timer)
    }
  }, [now])

  return (
    <p className={css.root} aria-label={t('hero.hitokoto.label')}>
      <span className={css.mark} aria-hidden="true">{t('hero.hitokoto.mark')}</span>
      <span className={css.line}>{line}</span>
    </p>
  )
}
