// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelSelection } from '@xrkseek/xrk-api-remotes/client'
import { createSnapshotStore } from '@xrkseek/client-runtime/client'
import type { ComponentProps } from 'react'
import type { ModelDirectoryState } from '../src/client/directory.ts'
import { ModelSelect } from '../src/client/ModelSelect.tsx'
import { zh } from '../src/client/locales.ts'
import { zh as commonZh } from '@xrkseek/client-locale/src/locales/zh.ts'

// The seat's key domain is model ∪ common; the stub mirrors the real lookup
// chain: package dictionary, then common vocabulary, then the key.
const t: ComponentProps<typeof ModelSelect>['t'] = (key, params) => {
  const template = (zh as Record<string, string>)[key]
    ?? (commonZh as Record<string, string>)[key]
    ?? key
  return params === undefined
    ? template
    : template.replace(/\{(\w+)\}/g, (match, name: string) => name in params ? String(params[name]) : match)
}

const reasoning = {
  efforts: [
    { id: 'off', name: 'Off' },
    { id: 'high', name: 'High' },
    { id: 'max', name: 'Max', description: 'Largest budget' },
  ],
  defaultEffort: 'high',
}

function state(overrides: Partial<ModelDirectoryState> = {}): ModelDirectoryState {
  return {
    current: { provider: 'deepseek-official', model: 'deepseek-flash' },
    routable: true,
    groups: [{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [{ id: 'deepseek-flash', name: 'DeepSeek Chat', reasoning }],
    }],
    failures: [],
    status: 'ready',
    error: null,
    ...overrides,
  }
}

afterEach(cleanup)

describe('ModelSelect reasoning effort', () => {
  it('renders adapter metadata and submits the effort as part of the session selection', async () => {
    const directory = createSnapshotStore<ModelDirectoryState>(state())
    const select = vi.fn(async (selection: ModelSelection) => {
      directory.set(state({ current: selection }))
      return true
    })
    render(<ModelSelect
      locked={false}
      available
      directory={directory}
      load={vi.fn()}
      select={select}
      t={t}
    />)

    const trigger = screen.getByRole('button', {
      name: '选择模型，当前 DeepSeek Chat，思考强度 High',
    })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /思考强度/ }))
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent))
      .toEqual(['Off', 'High', 'MaxLargest budget'])

    fireEvent.click(screen.getByRole('menuitemradio', { name: /Max/ }))
    await waitFor(() => {
      expect(select).toHaveBeenCalledWith({
        provider: 'deepseek-official',
        model: 'deepseek-flash',
        reasoningEffort: 'max',
      })
      expect(trigger.getAttribute('aria-label')).toBe('选择模型，当前 DeepSeek Chat，思考强度 Max')
    })
  })

  it('offers provider default only when the adapter does not configure a model default', () => {
    const directory = createSnapshotStore(state({
      groups: [{
        id: 'provider',
        name: 'Provider',
        models: [{
          id: 'model',
          name: 'Model',
          reasoning: { efforts: [{ id: 'standard', name: 'Standard' }] },
        }],
      }],
      current: { provider: 'provider', model: 'model' },
    }))
    render(<ModelSelect
      locked={false}
      available
      directory={directory}
      load={vi.fn()}
      select={vi.fn().mockResolvedValue(true)}
      t={t}
    />)

    fireEvent.click(screen.getByRole('button', {
      name: '选择模型，当前 Model，思考强度 默认',
    }))
    fireEvent.click(screen.getByRole('menuitem', { name: /思考强度/ }))
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent))
      .toEqual(['默认', 'Standard'])
  })

  it('keeps an unadvertised current route on the trigger instead of prompting from scratch', () => {
    const directory = createSnapshotStore(state({
      current: { provider: 'deepseek-official', model: 'removed-model' },
    }))
    const select = vi.fn().mockResolvedValue(true)
    render(<ModelSelect
      locked={false}
      available
      directory={directory}
      load={vi.fn()}
      select={select}
      t={t}
    />)

    const trigger = screen.getByRole('button', { name: '选择模型，当前 removed-model' })
    expect(trigger.textContent).toContain('removed-model')
    fireEvent.click(trigger)
    expect(screen.queryByRole('menuitem', { name: /思考强度/ })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent)).toEqual(['DeepSeek Chat'])
    expect(screen.getByRole('menuitemradio', { name: 'DeepSeek Chat' })).toBeTruthy()
  })

  it('shows a preparing strip while selectModel is in flight and keeps the menu open', async () => {
    const groups = [{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [
        { id: 'deepseek-flash', name: 'DeepSeek Chat', reasoning },
        { id: 'deepseek-v4-pro', name: 'DeepSeek Reasoner' },
      ],
    }]
    const directory = createSnapshotStore<ModelDirectoryState>(state({ groups }))
    let resolveSelect!: (accepted: boolean) => void
    const select = vi.fn(() => new Promise<boolean>((resolve) => {
      // Mirror ModelDirectory's optimistic echo so the checkmark moves on click.
      directory.set(state({
        groups,
        status: 'selecting',
        current: { provider: 'deepseek-official', model: 'deepseek-v4-pro' },
      }))
      resolveSelect = resolve
    }))
    render(<ModelSelect
      locked={false}
      available
      directory={directory}
      load={vi.fn()}
      select={select}
      t={t}
    />)

    fireEvent.click(screen.getByRole('button', { name: /选择模型|当前/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /DeepSeek Reasoner/ }))
    expect((await screen.findByRole('status')).textContent).toBe(zh['status.selecting'])
    expect(screen.getByRole('menu').getAttribute('aria-busy')).toBe('true')
    expect(screen.getByRole('menuitemradio', { name: /DeepSeek Reasoner/ }).getAttribute('aria-checked')).toBe('true')
    // Outside click closes the menu while selecting; the in-flight RPC continues.
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()

    directory.set(state({
      groups,
      current: { provider: 'deepseek-official', model: 'deepseek-v4-pro' },
      status: 'ready',
    }))
    resolveSelect(true)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /DeepSeek Reasoner/ })).toBeTruthy()
    })
  })

  it('announces a rejected selection as a transient toast and keeps the in-menu strip for loads', async () => {
    const groups = [{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [
        { id: 'deepseek-flash', name: 'DeepSeek Chat', reasoning },
        { id: 'deepseek-v4-pro', name: 'DeepSeek Reasoner' },
      ],
    }]
    const directory = createSnapshotStore<ModelDirectoryState>(state({ groups }))
    const select = vi.fn(async () => {
      directory.set(state({ groups, status: 'error', error: 'model-unavailable: session already contains images' }))
      return false
    })
    render(<ModelSelect
      locked={false}
      available
      directory={directory}
      load={vi.fn()}
      select={select}
      t={t}
    />)

    fireEvent.click(screen.getByRole('button', { name: /选择模型|当前/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /DeepSeek Reasoner/ }))
    const toast = await screen.findByRole('alert')
    expect(toast.textContent).toContain('模型操作失败：model-unavailable: session already contains images')
    // The selection failure does not render the in-menu load strip (no Retry).
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  })

  it('filters models by search when the catalog is large', () => {
    const directory = createSnapshotStore(state({
      groups: [{
        id: 'openai',
        name: 'OpenAI',
        models: [
          { id: 'gpt-4o', name: 'GPT-4o' },
          { id: 'gpt-4o-mini', name: 'GPT-4o mini' },
          { id: 'o3', name: 'o3' },
          { id: 'o4-mini', name: 'o4 mini' },
          { id: 'gpt-4.1', name: 'GPT-4.1' },
          { id: 'gpt-4.1-mini', name: 'GPT-4.1 mini' },
        ],
      }],
      current: { provider: 'openai', model: 'gpt-4o' },
    }))
    render(<ModelSelect
      locked={false}
      available
      directory={directory}
      load={vi.fn()}
      select={vi.fn().mockResolvedValue(true)}
      t={t}
    />)

    fireEvent.click(screen.getByRole('button', { name: /选择模型|当前/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    const search = screen.getByRole('searchbox', { name: '筛选模型' })
    fireEvent.change(search, { target: { value: 'mini' } })
    expect(screen.getByRole('menuitemradio', { name: /GPT-4o mini/ })).toBeTruthy()
    expect(screen.getByRole('menuitemradio', { name: /o4 mini/ })).toBeTruthy()
    expect(screen.getByRole('menuitemradio', { name: /GPT-4.1 mini/ })).toBeTruthy()
    expect(screen.queryByRole('menuitemradio', { name: /^GPT-4o$/ })).toBeNull()
    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(screen.getByText('没有匹配的模型。')).toBeTruthy()
  })

  it('does not paint the first model as hovered on a cold open', () => {
    const directory = createSnapshotStore(state({
      groups: [{
        id: 'openai',
        name: 'OpenAI',
        models: [
          { id: 'gpt-4o', name: 'GPT-4o' },
          { id: 'gpt-4o-mini', name: 'GPT-4o mini' },
          { id: 'o3', name: 'o3' },
          { id: 'o4-mini', name: 'o4 mini' },
          { id: 'gpt-4.1', name: 'GPT-4.1' },
          { id: 'gpt-4.1-mini', name: 'GPT-4.1 mini' },
        ],
      }],
      current: { provider: 'openai', model: 'gpt-4o' },
    }))
    render(<ModelSelect
      locked={false}
      available
      directory={directory}
      load={vi.fn()}
      select={vi.fn().mockResolvedValue(true)}
      t={t}
    />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型|当前/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    for (const row of screen.getAllByRole('menuitemradio')) {
      expect(row.getAttribute('aria-selected')).toBe('false')
      expect(row.getAttribute('data-model-highlight')).toBeNull()
    }
  })

  it('keeps search focus while ↑↓ move a virtual highlight and Enter selects it', async () => {
    const select = vi.fn().mockResolvedValue(true)
    const directory = createSnapshotStore(state({
      groups: [{
        id: 'openai',
        name: 'OpenAI',
        models: [
          { id: 'gpt-4o', name: 'GPT-4o' },
          { id: 'gpt-4o-mini', name: 'GPT-4o mini' },
          { id: 'o3', name: 'o3' },
          { id: 'o4-mini', name: 'o4 mini' },
          { id: 'gpt-4.1', name: 'GPT-4.1' },
          { id: 'gpt-4.1-mini', name: 'GPT-4.1 mini' },
        ],
      }],
      current: { provider: 'openai', model: 'gpt-4o' },
    }))
    render(<ModelSelect
      locked={false}
      available
      directory={directory}
      load={vi.fn()}
      select={select}
      t={t}
    />)

    fireEvent.click(screen.getByRole('button', { name: /选择模型|当前/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    const search = screen.getByRole('searchbox', { name: '筛选模型' })
    expect(document.activeElement).toBe(search)
    fireEvent.change(search, { target: { value: 'mini' } })
    expect(search.parentElement?.querySelector('mark')?.textContent).toBe('mini')
    expect(document.activeElement).toBe(search)
    // Cold open: no row looks hovered. First ArrowDown lands on the first cell.
    expect(screen.getByRole('menuitemradio', { name: /GPT-4o mini/ }).getAttribute('aria-selected')).toBe('false')
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(search)
    expect(screen.getByRole('menuitemradio', { name: /GPT-4o mini/ }).getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(screen.getByRole('menuitemradio', { name: /o4 mini/ }).getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(search, { key: 'Enter' })
    await waitFor(() => {
      expect(select).toHaveBeenCalledWith({ provider: 'openai', model: 'o4-mini' })
    })
  })

  it('↑↓ walk the root cells, entering from outside at the end the step comes from', () => {
    render(<ModelSelect
      locked={false}
      available
      directory={createSnapshotStore(state())}
      load={vi.fn()}
      select={vi.fn().mockResolvedValue(true)}
      t={t}
    />)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    fireEvent.click(trigger)
    const [modelRow, effortRow] = screen.getAllByRole('menuitem')
    expect(document.activeElement).toBe(trigger)
    // Trigger still holds focus while the menu opens: ArrowDown enters at the first cell.
    expect(fireEvent.keyDown(trigger, { key: 'ArrowDown' })).toBe(false)
    expect(document.activeElement).toBe(modelRow)
    expect(fireEvent.keyDown(modelRow!, { key: 'ArrowUp' })).toBe(false)
    expect(document.activeElement).toBe(effortRow)
  })

  it('hands a drilled pane the checked row, and Escape restores the drilled cell', () => {
    render(<ModelSelect
      locked={false}
      available
      directory={createSnapshotStore(state())}
      load={vi.fn()}
      select={vi.fn().mockResolvedValue(true)}
      t={t}
    />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /思考强度/ }))
    const rows = screen.getAllByRole('menuitemradio')
    expect(rows[1]!.getAttribute('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(rows[1])
    fireEvent.keyDown(rows[1]!, { key: 'Escape' })
    const cells = screen.getAllByRole('menuitem')
    expect(document.activeElement).toBe(cells[1])
    expect(screen.getByRole('menu')).toBeTruthy()
  })

  it('shows a locked model chip for an addressed subagent session', () => {
    const load = vi.fn()
    render(<ModelSelect
      locked={false}
      available={false}
      directory={createSnapshotStore(state())}
      load={load}
      select={vi.fn().mockResolvedValue(false)}
      t={t}
    />)

    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText('DeepSeek Chat')).toBeTruthy()
    expect(load).toHaveBeenCalled()
  })

  it('portals the menu and clamps left when the trigger sits near the right edge', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 360 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 640 })
    const directory = createSnapshotStore(state())
    render(<ModelSelect
      locked={false}
      available
      directory={directory}
      load={vi.fn()}
      select={vi.fn().mockResolvedValue(true)}
      t={t}
    />)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
      x: 250, y: 500, top: 500, right: 330, bottom: 528, left: 250,
      width: 80, height: 28, toJSON() { return this },
    })
    fireEvent.click(trigger)
    const menu = screen.getByRole('menu')
    expect(menu.parentElement).toBe(document.body)
    // Prefer right-align to the trigger (330 − fallback 280 = 50); still ≥ 16px.
    expect(menu.style.left).toBe('50px')
    // Preferred left = right(280) − width(min(280,300−32)=268) = 12 → clamp to 16.
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 300 })
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
      x: 210, y: 500, top: 500, right: 280, bottom: 528, left: 210,
      width: 70, height: 28, toJSON() { return this },
    })
    fireEvent(window, new Event('resize'))
    expect(menu.style.left).toBe('16px')
  })

  it('locked chip paints adapter effort names, not raw ids', () => {
    const load = vi.fn()
    render(<ModelSelect
      locked={false}
      available={false}
      directory={createSnapshotStore(state({
        current: {
          provider: 'deepseek-official',
          model: 'deepseek-flash',
          reasoningEffort: 'xhigh',
        },
        groups: [{
          id: 'deepseek-official',
          name: 'DeepSeek',
          models: [{
            id: 'deepseek-flash',
            name: 'Qwen3.8-Flash',
            reasoning: {
              efforts: [
                { id: 'high', name: '高' },
                { id: 'xhigh', name: '极高' },
              ],
              defaultEffort: 'high',
            },
          }],
        }],
      }))}
      load={load}
      select={vi.fn().mockResolvedValue(false)}
      t={t}
    />)

    expect(screen.getByText('Qwen3.8-Flash')).toBeTruthy()
    expect(screen.getByText('极高')).toBeTruthy()
    expect(screen.queryByText('xhigh')).toBeNull()
    expect(screen.getByLabelText('子代理模型（已锁定）：Qwen3.8-Flash · 极高')).toBeTruthy()
  })

  it('offers Configure models and deep-links to Settings → Models', () => {
    const openSettings = vi.fn()
    ;(window as Window & { __xrkOpenSettings?: (id?: string) => void }).__xrkOpenSettings = openSettings
    try {
      render(<ModelSelect
        locked={false}
        available
        directory={createSnapshotStore(state())}
        load={vi.fn()}
        select={vi.fn().mockResolvedValue(true)}
        t={t}
      />)
      fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
      fireEvent.click(screen.getByRole('button', { name: '配置模型' }))
      expect(openSettings).toHaveBeenCalledWith('models')
      expect(screen.queryByRole('menu')).toBeNull()
    } finally {
      delete (window as Window & { __xrkOpenSettings?: (id?: string) => void }).__xrkOpenSettings
    }
  })

  it('toasts when Configure models has no Settings bridge', async () => {
    delete (window as Window & { __xrkOpenSettings?: (id?: string) => void }).__xrkOpenSettings
    render(<ModelSelect
      locked={false}
      available
      directory={createSnapshotStore(state())}
      load={vi.fn()}
      select={vi.fn().mockResolvedValue(true)}
      t={t}
    />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    fireEvent.click(screen.getByRole('button', { name: '配置模型' }))
    expect(await screen.findByText('无法打开设置。请从侧栏进入设置 → 模型。')).toBeTruthy()
  })
})
