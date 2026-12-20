/**
 * @vitest-environment jsdom
 *
 * Shared section disclosure contract: plugin-card chrome header (icon tile +
 * title + description + chevron), whole-header toggle, aria-expanded +
 * aria-controls, body only mounted while open.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DisclosureSection } from '../src/DisclosureSection.tsx'

const here = dirname(fileURLToPath(import.meta.url))
const sectionCss = readFileSync(
  join(here, '../src/DisclosureSection.module.css'),
  'utf8',
)

let host: HTMLDivElement | null = null
let root: Root | null = null

function mount(props: {
  open: boolean
  onToggle?: () => void
  bodyId?: string
  description?: string
  icon?: boolean
}): HTMLDivElement {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const onToggle = props.onToggle ?? vi.fn()
  act(() => {
    root?.render(createElement(
      DisclosureSection,
      {
        title: '职责与委派',
        open: props.open,
        onToggle,
        ...(props.bodyId !== undefined ? { bodyId: props.bodyId } : {}),
        ...(props.description !== undefined ? { description: props.description } : {}),
        ...(props.icon ? {
          icon: createElement('span', { 'data-testid': 'tile-icon' }, 'I'),
        } : {}),
      },
      createElement('p', { 'data-testid': 'body' }, 'inner'),
    ))
  })
  return host
}

afterEach(() => {
  if (root !== null) {
    const current = root
    act(() => { current.unmount() })
  }
  host?.remove()
  root = null
  host = null
})

describe('DisclosureSection', () => {
  it('mounts the body only while open and keeps aria-expanded honest', () => {
    const closed = mount({ open: false, bodyId: 'sec-body' })
    const closedBtn = closed.querySelector('button')
    expect(closedBtn?.getAttribute('aria-expanded')).toBe('false')
    expect(closedBtn?.getAttribute('aria-controls')).toBe('sec-body')
    expect(closed.querySelector('#sec-body')).toBeNull()
    expect(closed.querySelector('section')?.getAttribute('data-open')).toBeNull()

    host?.remove()
    const open = mount({ open: true, bodyId: 'sec-body' })
    const openBtn = open.querySelector('button')
    expect(openBtn?.getAttribute('aria-expanded')).toBe('true')
    expect(open.querySelector('#sec-body [data-testid="body"]')).not.toBeNull()
    expect(open.querySelector('section')?.hasAttribute('data-open')).toBe(true)
  })

  it('the whole header button is the toggle', () => {
    const onToggle = vi.fn()
    const el = mount({ open: false, onToggle })
    act(() => { (el.querySelector('button') as HTMLButtonElement).click() })
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it('renders the plugin-card header pieces (icon tile, title, description)', () => {
    const el = mount({
      open: false,
      icon: true,
      description: '工具面、提示词档与工具白名单',
    })
    const header = el.querySelector('button')
    expect(header?.querySelector('[data-testid="tile-icon"]')).not.toBeNull()
    expect(header?.textContent).toContain('职责与委派')
    expect(header?.textContent).toContain('工具面、提示词档与工具白名单')
    expect(header?.querySelector('svg')).not.toBeNull()
  })

  it('uses the plugin-card chevron vocabulary and respects reduced motion', () => {
    expect(sectionCss).toMatch(/rotate\(180deg\)/)
    expect(sectionCss).toMatch(/border-radius:\s*12px/)
    expect(sectionCss).toMatch(/width:\s*36px/)
    expect(sectionCss).toMatch(/prefers-reduced-motion:\s*reduce/)
    expect(sectionCss).toMatch(/transition:\s*none/)
  })
})
