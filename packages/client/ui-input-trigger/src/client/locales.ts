/**
 * `slash.menu` namespace dictionaries: group titles keyed by source name
 * (the lookup chain returns the key itself, so an unknown source shows its
 * raw name), the pending row, and the listbox and header aria labels.
 */

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'command': '命令',
  'skill': '技能',
  'subagent': '子智能体',
  'loading': '正在加载…',
  'empty': '无匹配项 — 改关键字或按 Esc 关闭',
  'drill.aria': '进入目录',
  'drill.hint': '进入目录',
  'drill.key': 'Tab',
  'crumbs.aria': '目录导航',
  'suggestions.aria': '触发候选建议',
} satisfies Record<string, string>

/** The slash.menu namespace key union. */
export type MenuKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'command': 'Commands',
  'skill': 'Skills',
  'subagent': 'Subagents',
  'loading': 'Loading…',
  'empty': 'No matches — edit the query or press Esc',
  'drill.aria': 'Browse folder',
  'drill.hint': 'Browse folder',
  'drill.key': 'Tab',
  'crumbs.aria': 'Folder navigation',
  'suggestions.aria': 'Trigger suggestions',
} satisfies Record<MenuKey, string>

/** Japanese dictionary, checked complete against the zh key set. */
export const ja = {
  command: 'コマンド',
  skill: 'スキル',
  subagent: 'サブエージェント',
  loading: '読み込み中…',
  empty: '一致なし — キーワードを変えるか Esc で閉じる',
  'drill.aria': 'フォルダを参照',
  'drill.hint': 'フォルダを参照',
  'drill.key': 'タブ',
  'crumbs.aria': 'フォルダナビ',
  'suggestions.aria': 'トリガー候補',
} as const satisfies Record<MenuKey, string>


