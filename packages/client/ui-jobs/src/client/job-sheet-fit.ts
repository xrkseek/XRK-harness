/**
 * Geometry for the header job menu / composer job dock when a row expands
 * into a TerminalBlock. Keeps list + terminal inside the sheet budget so
 * short phone viewports never clip the open card past the collapse chip.
 */

export const JOB_SHEET_GAP_PX = 5
export const JOB_SHEET_PAD_PX = 24
/** Minimum usable terminal pane (command + a few result lines). */
export const JOB_SHEET_TERMINAL_FLOOR_PX = 120
/** Minimum list strip when the sheet must share height with a terminal. */
export const JOB_SHEET_LIST_FLOOR_PX = 72

export const JOB_SHEET_LIST_MAX = {
  desktop: 148,
  phone: 128,
} as const

export const JOB_SHEET_TERMINAL_MAX = {
  desktop: 268,
  phone: 220,
} as const

export const JOB_SHEET_MENU_CAP = {
  desktop: { idle: 360, open: 420 },
  phone: { idle: 280, open: 340 },
} as const

export const JOB_SHEET_VIEWPORT_RATIO = {
  desktop: { idle: 0.42, open: 0.48 },
  phone: { idle: 0.36, open: 0.42 },
} as const

export interface JobSheetFitInput {
  viewportHeight: number
  /** `getBoundingClientRect().bottom` of the header trigger (menu only). */
  triggerBottom: number
  outputOpen: boolean
  phone: boolean
  margin?: number
  gap?: number
  /**
   * When true (composer dock), budget is a fraction of the viewport only —
   * there is no header chip to keep clear below.
   */
  dock?: boolean
}

export interface JobSheetFit {
  menuMaxHeight: number
  listMaxHeight: number
  terminalHeight: number
}

function finitePositive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback
}

/**
 * Cap the sheet and split height between the job list and the terminal slot.
 * Prefer keeping both panes visible; if the budget is tiny, shrink the list
 * first so the open TerminalBlock still has a usable floor.
 */
export function fitJobSheet(input: JobSheetFitInput): JobSheetFit {
  const phone = input.phone === true
  const outputOpen = input.outputOpen === true
  const margin = finitePositive(input.margin ?? (phone ? 16 : 12), phone ? 16 : 12)
  const gap = finitePositive(input.gap ?? JOB_SHEET_GAP_PX, JOB_SHEET_GAP_PX)
  const vh = finitePositive(input.viewportHeight, 640)
  const profile = phone ? 'phone' : 'desktop'
  const ratio = outputOpen
    ? JOB_SHEET_VIEWPORT_RATIO[profile].open
    : JOB_SHEET_VIEWPORT_RATIO[profile].idle
  const designCap = Math.min(
    outputOpen ? JOB_SHEET_MENU_CAP[profile].open : JOB_SHEET_MENU_CAP[profile].idle,
    vh * ratio,
  )

  let menuMaxHeight: number
  if (input.dock === true) {
    menuMaxHeight = Math.max(140, Math.min(designCap, vh * (phone ? 0.5 : 0.56)))
  } else {
    const below = vh - finitePositive(input.triggerBottom, 0) - gap - margin
    menuMaxHeight = Math.max(140, Math.min(designCap, below))
  }

  const listWant = JOB_SHEET_LIST_MAX[profile]
  const termWant = JOB_SHEET_TERMINAL_MAX[profile]

  if (!outputOpen) {
    return {
      menuMaxHeight,
      listMaxHeight: listWant,
      terminalHeight: 0,
    }
  }

  const pad = JOB_SHEET_PAD_PX
  const budget = Math.max(0, menuMaxHeight - pad)
  let listMaxHeight = Math.min(listWant, budget)
  let terminalHeight = Math.min(termWant, Math.max(0, budget - listMaxHeight))

  if (terminalHeight < JOB_SHEET_TERMINAL_FLOOR_PX && budget >= JOB_SHEET_TERMINAL_FLOOR_PX) {
    // Steal from the list so the open card still shows a terminal.
    listMaxHeight = Math.max(
      0,
      Math.min(listWant, budget - JOB_SHEET_TERMINAL_FLOOR_PX),
    )
    if (listMaxHeight < JOB_SHEET_LIST_FLOOR_PX && budget > JOB_SHEET_LIST_FLOOR_PX) {
      listMaxHeight = Math.min(listWant, JOB_SHEET_LIST_FLOOR_PX)
    }
    terminalHeight = Math.min(termWant, Math.max(0, budget - listMaxHeight))
  }

  // Hard guarantee: panes never exceed the sheet (floors yield on tiny phones).
  if (listMaxHeight + terminalHeight > budget) {
    const scale = budget / Math.max(1, listMaxHeight + terminalHeight)
    listMaxHeight = Math.max(0, Math.floor(listMaxHeight * scale))
    terminalHeight = Math.max(0, budget - listMaxHeight)
  }

  return { menuMaxHeight, listMaxHeight, terminalHeight }
}
