import { describe, expect, it } from 'vitest'
import {
  JOB_SHEET_LIST_FLOOR_PX,
  JOB_SHEET_TERMINAL_FLOOR_PX,
  fitJobSheet,
} from '../src/client/job-sheet-fit.ts'

describe('fitJobSheet', () => {
  it('keeps idle phone menus under a short viewport budget', () => {
    const fit = fitJobSheet({
      viewportHeight: 640,
      triggerBottom: 56,
      outputOpen: false,
      phone: true,
    })
    expect(fit.menuMaxHeight).toBeLessThanOrEqual(280)
    expect(fit.terminalHeight).toBe(0)
    expect(fit.listMaxHeight + fit.terminalHeight).toBeLessThanOrEqual(fit.menuMaxHeight)
  })

  it('splits list + terminal so expand never exceeds the sheet on a short phone', () => {
    const fit = fitJobSheet({
      viewportHeight: 640,
      triggerBottom: 56,
      outputOpen: true,
      phone: true,
    })
    expect(fit.terminalHeight).toBeGreaterThanOrEqual(JOB_SHEET_TERMINAL_FLOOR_PX)
    expect(fit.listMaxHeight).toBeGreaterThanOrEqual(JOB_SHEET_LIST_FLOOR_PX)
    expect(fit.listMaxHeight + fit.terminalHeight + 24).toBeLessThanOrEqual(fit.menuMaxHeight)
  })

  it('never lets panes overflow even when the budget is below soft floors', () => {
    const fit = fitJobSheet({
      viewportHeight: 400,
      triggerBottom: 200,
      outputOpen: true,
      phone: true,
      margin: 16,
    })
    expect(fit.menuMaxHeight).toBeGreaterThanOrEqual(140)
    expect(fit.listMaxHeight + fit.terminalHeight + 24).toBeLessThanOrEqual(fit.menuMaxHeight)
    expect(fit.terminalHeight).toBeGreaterThan(0)
  })

  it('dock mode budgets against the viewport (composer strip)', () => {
    const fit = fitJobSheet({
      viewportHeight: 700,
      triggerBottom: 0,
      outputOpen: true,
      phone: true,
      dock: true,
    })
    expect(fit.menuMaxHeight).toBeLessThanOrEqual(700 * 0.5)
    expect(fit.listMaxHeight + fit.terminalHeight + 24).toBeLessThanOrEqual(fit.menuMaxHeight)
  })
})
