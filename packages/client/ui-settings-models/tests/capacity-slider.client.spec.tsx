import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CAPACITY_RAIL_UNITS,
  CapacitySlider,
  railUnitsToTokens,
  tokensToRailUnits,
} from '../src/client/CapacitySlider.tsx'
import { CAPACITY_OUTPUT_MARKS, CAPACITY_OUTPUT_MAX } from '../src/client/capacity-scale.ts'

afterEach(() => {
  cleanup()
})

describe('capacity rail units', () => {
  it('maps 1M on a 1M rail to the right end', () => {
    expect(tokensToRailUnits(1_000_000, 1_000_000)).toBe(CAPACITY_RAIL_UNITS)
  })

  it('maps 32K on a 512K rail near the left', () => {
    expect(tokensToRailUnits(32_000, 512_000)).toBe(
      Math.round((32_000 / 512_000) * CAPACITY_RAIL_UNITS),
    )
  })

  it('round-trips a mid-rail drag through the token step', () => {
    const tokens = railUnitsToTokens(750, 512_000, 4_000)
    expect(tokens).toBe(384_000)
    expect(tokensToRailUnits(tokens, 512_000)).toBe(750)
  })
})

describe('CapacitySlider', () => {
  it('keeps a 384K value on a 512K output rail (not pinned past a 128K end)', () => {
    const onTextChange = vi.fn()
    render(
      <CapacitySlider
        label="最大输出 token 数"
        ariaLabel="最大输出 token 数 1"
        text="384K"
        max={CAPACITY_OUTPUT_MAX}
        marks={CAPACITY_OUTPUT_MARKS}
        onTextChange={onTextChange}
      />,
    )
    const rail = screen.getByLabelText('最大输出 token 数 1 slider')
    expect(rail).toHaveProperty('max', String(CAPACITY_RAIL_UNITS))
    expect(rail).toHaveProperty(
      'value',
      String(tokensToRailUnits(384_000, CAPACITY_OUTPUT_MAX)),
    )
    expect(screen.getByLabelText('最大输出 token 数 1')).toHaveProperty('value', '384K')
    expect(
      screen.getByRole('button', { name: '最大输出 token 数 1 384K' }).getAttribute('aria-pressed'),
    ).toBe('true')
  })

  it('parks a 1M context value at the rail end (not at 0)', () => {
    render(
      <CapacitySlider
        label="上下文窗口"
        ariaLabel="上下文窗口 1"
        text="1M"
        onTextChange={() => {}}
      />,
    )
    const rail = screen.getByLabelText('上下文窗口 1 slider')
    expect(rail).toHaveProperty('max', String(CAPACITY_RAIL_UNITS))
    expect(rail).toHaveProperty('value', String(CAPACITY_RAIL_UNITS))
    const root = rail.closest('[data-has-value]')
    expect(root).toBeInstanceOf(HTMLElement)
    expect((root as HTMLElement).style.getPropertyValue('--capacity-pct')).toBe('100%')
  })

  it('expands the token span when the typed value exceeds the requested max', () => {
    render(
      <CapacitySlider
        label="最大输出"
        ariaLabel="最大输出 1"
        text="384K"
        max={128_000}
        marks={CAPACITY_OUTPUT_MARKS}
        onTextChange={() => {}}
      />,
    )
    const rail = screen.getByLabelText('最大输出 1 slider')
    // DOM rail stays unit-normalized; the expanded token max still maps to 100%.
    expect(rail).toHaveProperty('max', String(CAPACITY_RAIL_UNITS))
    expect(rail).toHaveProperty('value', String(CAPACITY_RAIL_UNITS))
  })

  it('commits a preset into the exact field', () => {
    const onTextChange = vi.fn()
    render(
      <CapacitySlider
        label="上下文窗口"
        ariaLabel="上下文窗口 1"
        text=""
        onTextChange={onTextChange}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '上下文窗口 1 400K' }))
    expect(onTextChange).toHaveBeenCalledWith('400K')
  })

  it('commits a dragged unit position as tokens', () => {
    const onTextChange = vi.fn()
    render(
      <CapacitySlider
        label="最大输出"
        ariaLabel="最大输出 1"
        text="32K"
        max={CAPACITY_OUTPUT_MAX}
        marks={CAPACITY_OUTPUT_MARKS}
        onTextChange={onTextChange}
      />,
    )
    const rail = screen.getByLabelText('最大输出 1 slider')
    fireEvent.change(rail, { target: { value: String(tokensToRailUnits(128_000, CAPACITY_OUTPUT_MAX)) } })
    expect(onTextChange).toHaveBeenCalledWith('128K')
  })
})
