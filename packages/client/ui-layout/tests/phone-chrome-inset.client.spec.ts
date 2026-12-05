// @vitest-environment node
/**
 * Phone chrome geometry is owned by AppFrame (`--xrk-phone-*` on
 * `.frame[data-phone]`). ConversationRoot titleRow must clear that band via
 * `--xrk-phone-title-inset` — not a second hard-coded 90px that drifts from
 * the floating menu|概况 chips.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const layoutCss = readFileSync(
  join(import.meta.dirname, '../src/client/AppFrame.module.css'),
  'utf8',
)
const conversationCss = readFileSync(
  join(
    import.meta.dirname,
    '../../ui-conversation/src/client/skeleton/ConversationRoot.module.css',
  ),
  'utf8',
)

describe('phone chrome title inset contract', () => {
  it('AppFrame defines shared chrome tokens on frame[data-phone]', () => {
    expect(layoutCss).toMatch(/\.frame\[data-phone\]\s*\{[^}]*--xrk-phone-chrome-btn:\s*36px/)
    expect(layoutCss).toMatch(/\.frame\[data-phone\]\s*\{[^}]*--xrk-phone-title-air:\s*2px/)
    expect(layoutCss).toMatch(/\.frame\[data-phone\]\s*\{[^}]*--xrk-phone-title-inset:\s*calc\(/)
    expect(layoutCss).toMatch(
      /html\[data-xrk-layout-status\]\)\s*\.frame\[data-phone\]\s*\{[^}]*--xrk-phone-title-inset:\s*calc\(/,
    )
  })

  it('phoneChrome chips read the shared tokens (no second 36/4 literals)', () => {
    expect(layoutCss).toMatch(/\.phoneChrome\s*\{[^}]*left:\s*var\(--xrk-phone-chrome-edge\)/)
    expect(layoutCss).toMatch(/\.phoneChrome\s*\{[^}]*gap:\s*var\(--xrk-phone-chrome-gap\)/)
    expect(layoutCss).toMatch(
      /\.phoneMenu,\s*\n\.phoneStatus\s*\{[^}]*width:\s*var\(--xrk-phone-chrome-btn\)/,
    )
  })

  it('ConversationRoot titleRow clears chrome via --xrk-phone-title-inset', () => {
    expect(conversationCss).toMatch(/\.titleRow\s*\{[^}]*padding-left:\s*var\(\s*--xrk-phone-title-inset/)
    // Old hard-coded 90/50 bands must not return — they drifted from chrome.
    expect(conversationCss).not.toMatch(/padding-left:\s*max\(\s*90px/)
    expect(conversationCss).not.toMatch(/padding-left:\s*max\(\s*50px/)
  })
})
