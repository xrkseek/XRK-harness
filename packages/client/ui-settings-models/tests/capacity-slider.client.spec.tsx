import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CapacitySlider } from '../src/client/CapacitySlider.tsx'
import { CAPACITY_OUTPUT_MARKS, CAPACITY_OUTPUT_MAX } from '../src/client/capacity-scale.ts'

afterEach(() => {
  cleanup()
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
    expect(rail).toHaveProperty('max', String(CAPACITY_OUTPUT_MAX))
    expect(rail).toHaveProperty('value', '384000')
    expect(screen.getByLabelText('最大输出 token 数 1')).toHaveProperty('value', '384K')
    expect(
      screen.getByRole('button', { name: '最大输出 token 数 1 384K' }).getAttribute('aria-pressed'),
    ).toBe('true')
  })

  it('expands the rail when the typed value exceeds the requested max', () => {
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
    expect(rail).toHaveProperty('max', '384000')
    expect(rail).toHaveProperty('value', '384000')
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
})
