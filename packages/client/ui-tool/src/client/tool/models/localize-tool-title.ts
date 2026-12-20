/**
 * Localize tool-row titles through the conversation dictionary.
 * Wire names and VARIANT_TITLES stay English for tests / fallbacks; render
 * sites that hold `t` prefer these keys.
 * Seat words (老板 / 经理 / 干员 / 外包) come from live Settings titles.
 */
import { speechSeatTitlesSnapshot } from '@xrkseek/client-runtime/client'
import type { ToolRowVariant } from './tool-call-model.ts'

type Translate = (key: string, params?: Record<string, string | number>) => string

const FALLBACK_SEAT_PARAMS = {
  boss: '老板',
  manager: '经理',
  agent: '干员',
  outsource: '外包',
} as const

const VARIANT_KEYS: Record<ToolRowVariant, string> = {
  search: 'tool.variant.search',
  read: 'tool.variant.read',
  bash: 'tool.variant.bash',
  write: 'tool.variant.write',
  edit: 'tool.variant.edit',
  code: 'tool.variant.code',
  others: 'tool.variant.others',
}

/** Per-tool overrides that refine a variant title (locale keys under tool.name.*). */
const TOOL_NAME_KEYS: Record<string, string> = {
  grep: 'tool.name.grep',
  glob: 'tool.name.glob',
  web_fetch: 'tool.name.webFetch',
  web_search: 'tool.name.webSearch',
  pwsh: 'tool.name.pwsh',
  read_image: 'tool.name.readImage',
  image_generate: 'tool.name.imageGenerate',
  video_generate: 'tool.name.videoGenerate',
  text_to_speech: 'tool.name.textToSpeech',
  present: 'tool.name.present',
  propose_skill: 'tool.name.proposeSkill',
  cordis_package_inspect: 'tool.name.cordisInspect',
  cordis_runtime_inspect: 'tool.name.cordisInspect',
  cordis_run: 'tool.name.cordisRun',
  cordis_stop: 'tool.name.cordisStop',
  cordis_undefine: 'tool.name.cordisUndefine',
  job_list: 'tool.name.jobList',
  job_output: 'tool.name.jobOutput',
  job_kill: 'tool.name.jobKill',
  browser_open: 'tool.name.browserOpen',
  browser_snapshot: 'tool.name.browserSnapshot',
  browser_act: 'tool.name.browserAct',
  browser_wait: 'tool.name.browserWait',
  browser_tabs: 'tool.name.browserTabs',
  browser_get: 'tool.name.browserGet',
  browser_find: 'tool.name.browserFind',
  browser_reload: 'tool.name.browserReload',
  cronjob: 'tool.name.cronjob',
  memory: 'tool.name.memory',
  presence_set: 'tool.name.presenceSet',
  canvas_list: 'tool.name.canvasList',
  canvas_read: 'tool.name.canvasRead',
  canvas_upsert: 'tool.name.canvasUpsert',
  canvas_patch: 'tool.name.canvasPatch',
  canvas_delete: 'tool.name.canvasDelete',
  thread_message: 'tool.name.threadMessage',
  thread_list: 'tool.name.threadList',
  thread_upsert: 'tool.name.threadUpsert',
  thread_switch: 'tool.name.threadSwitch',
  thread_delete: 'tool.name.threadDelete',
  workspace_list: 'tool.name.workspaceList',
  workspace_create: 'tool.name.workspaceCreate',
  workspace_session_prompt: 'tool.name.workspaceSessionPrompt',
  team_list: 'tool.name.teamList',
  team_self: 'tool.name.teamSelf',
  team_save: 'tool.name.teamSave',
  team_import: 'tool.name.teamImport',
  team_ready: 'tool.name.teamReady',
  team_home: 'tool.name.teamHome',
  team_export: 'tool.name.teamExport',
  team_remove: 'tool.name.teamRemove',
  team_graph: 'tool.name.teamGraph',
  subagent: 'tool.name.subagent',
  list_agents: 'tool.name.listAgents',
  send_message: 'tool.name.sendMessage',
  followup_task: 'tool.name.followupTask',
  set_agent_model: 'tool.name.setAgentModel',
  list_models: 'tool.name.listModels',
  wait_agent: 'tool.name.waitAgent',
  interrupt_agent: 'tool.name.interruptAgent',
  close_agent: 'tool.name.closeAgent',
  get_goal: 'tool.name.getGoal',
  update_goal: 'tool.name.updateGoal',
}

/**
 * Prefer a tool-specific locale title, else the variant title, else the
 * English model fallback (VARIANT_TITLES / TOOL_TITLES).
 */
export function localizeToolTitle(
  toolName: string,
  variant: ToolRowVariant,
  fallback: string,
  t: Translate,
): string {
  const live = speechSeatTitlesSnapshot()
  const seatParams = live
    ? {
        boss: live.boss,
        manager: live.manager,
        agent: live.agent,
        outsource: live.outsource,
      }
    : FALLBACK_SEAT_PARAMS
  const toolKey = TOOL_NAME_KEYS[toolName]
  if (toolKey !== undefined) {
    const labeled = t(toolKey, seatParams)
    if (labeled !== toolKey) return labeled
  }
  const variantKey = VARIANT_KEYS[variant]
  const labeled = t(variantKey, seatParams)
  if (labeled !== variantKey) return labeled
  return fallback
}
