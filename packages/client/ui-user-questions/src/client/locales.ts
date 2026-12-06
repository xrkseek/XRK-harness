/** `question` namespace dictionaries. */

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'error.incomplete': '请先完成这道问题。',
  'error.unanswered': '请选择一个选项或填写自定义答案。',
  'nav.prev': '上一题',
  'nav.next': '下一题',
  'nav.minimize': '收起问题卡片',
  'nav.maximize': '展开问题卡片',
  'nav.cancel': '放弃整组问题',
  'option.recommended': '推荐',
  'custom.placeholder': '输入你的答案',
  'voice': '语音输入',
  'voice.stop': '停止录音并转写',
  'voice.transcribing': '正在转写…',
  'voice.empty': '没听到内容，请再说一次',
  'voice.busy': '麦克风正被其他应用占用，请关掉后再试',
  'voice.setup': '语音未就绪 —— 打开「插件 → 语音输入」',
  'action.skip': '跳过本题',
  'action.next': '下一题',
  'plan.header': '计划待审',
  'plan.approve': '确认执行',
  'plan.decline': '拒绝',
  'plan.discuss': '去聊天里说',
  'timed.remaining': '剩余 {s} 秒',
  'timed.expired': '已超时，答案仍可提交',
} satisfies Record<string, string>

/** The question namespace key union. */
export type QuestionKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'error.incomplete': 'Please complete this question first.',
  'error.unanswered': 'Please select an option or enter a custom answer.',
  'nav.prev': 'Previous question',
  'nav.next': 'Next question',
  'nav.minimize': 'Collapse the question card',
  'nav.maximize': 'Expand the question card',
  'nav.cancel': 'Dismiss all questions',
  'option.recommended': 'Recommended',
  'custom.placeholder': 'Type your answer',
  'voice': 'Dictate',
  'voice.stop': 'Stop recording and transcribe',
  'voice.transcribing': 'Transcribing…',
  'voice.empty': 'Heard nothing — try again',
  'voice.busy': 'Microphone is in use by another app — free it and try again',
  'voice.setup': 'Dictation is not ready — open Settings',
  'action.skip': 'Skip this question',
  'action.next': 'Next',
  'plan.header': 'Plan review',
  'plan.approve': 'Approve',
  'plan.decline': 'Refuse',
  'plan.discuss': 'Chat about it',
  'timed.remaining': '{s}s left',
  'timed.expired': 'Timed out — you can still answer',
} satisfies Record<QuestionKey, string>

/** Japanese dictionary, checked complete against the zh key set. */
export const ja = {
  'error.incomplete': '先にこの質問を完了してください。',
  'error.unanswered': '選択肢を選ぶか、自由回答を入力してください。',
  'nav.prev': '前の質問',
  'nav.next': '次の質問',
  'nav.minimize': '質問カードを折りたたむ',
  'nav.maximize': '質問カードを展開',
  'nav.cancel': 'すべての質問を閉じる',
  'option.recommended': '推奨',
  'custom.placeholder': '回答を入力',
  'voice': '音声入力',
  'voice.stop': '録音を停止して文字起こし',
  'voice.transcribing': '文字起こし中…',
  'voice.empty': '聞き取れませんでした。もう一度どうぞ',
  'voice.busy': 'マイクが他のアプリで使用中です。終了してから再試行してください',
  'voice.setup': '音声入力が未設定 — 設定を開く',
  'action.skip': 'この質問をスキップ',
  'action.next': '次へ',
  'plan.header': 'プランレビュー',
  'plan.approve': '承認',
  'plan.decline': '拒否',
  'plan.discuss': 'これについて話す',
  'timed.remaining': '残り {s}秒',
  'timed.expired': 'タイムアウトしました — まだ回答できます',
} as const satisfies Record<QuestionKey, string>


