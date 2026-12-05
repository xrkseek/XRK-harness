// @vitest-environment node
/**
 * Phone scrollbar contract: hairline geometry via scrollbar.css tokens.
 * Desktop classic 8px bar stays the default on --dsh-scrollbar-width;
 * mobile.css rebinds the same token (and softens thumb paint) for narrow /
 * phone-chrome surfaces — Doubao-style cue, not a drag affordance.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const mobileCss = readFileSync(
  join(import.meta.dirname, '../src/styles/mobile.css'),
  'utf8',
)
const scrollbarCss = readFileSync(
  join(import.meta.dirname, '../src/styles/scrollbar.css'),
  'utf8',
)

describe('mobile.css phone scrollbar', () => {
  it('rebinds the shared geometry tokens on phone / narrow (no second px literal)', () => {
    expect(mobileCss).toMatch(/@media \(max-width:\s*767px\)[\s\S]*?--dsh-scrollbar-width:\s*2px/)
    expect(mobileCss).toMatch(/@media \(max-width:\s*767px\)[\s\S]*?--dsh-scrollbar-radius:\s*1px/)
    expect(mobileCss).toMatch(/html\[data-xrk-layout-phone\] body[\s\S]*?--dsh-scrollbar-width:\s*2px/)
    expect(mobileCss).toMatch(/html\[data-xrk-layout-phone\] body[\s\S]*?--dsh-scrollbar-radius:\s*1px/)
    // Width must come from the token — duplicating `width: 2px` on
    // ::-webkit-scrollbar would drift from --dsh-scrollbar-width again.
    expect(mobileCss).not.toMatch(/::-webkit-scrollbar\s*\{[^}]*width\s*:/)
  })

  it('softens thumb paint without restating track geometry', () => {
    expect(mobileCss).toMatch(
      /@media \(max-width:\s*767px\)[\s\S]*?::-webkit-scrollbar-thumb\s*\{[^}]*color-mix/,
    )
    expect(mobileCss).toMatch(
      /html\[data-xrk-layout-phone\] ::-webkit-scrollbar-thumb\s*\{[^}]*color-mix/,
    )
  })

  it('keeps WebKit track size wired to --dsh-scrollbar-width in scrollbar.css', () => {
    expect(scrollbarCss).toMatch(
      /::-webkit-scrollbar\s*\{[^}]*width:\s*var\(--dsh-scrollbar-width\)/,
    )
    expect(scrollbarCss).toMatch(
      /::-webkit-scrollbar\s*\{[^}]*height:\s*var\(--dsh-scrollbar-width\)/,
    )
    expect(scrollbarCss).toMatch(
      /::-webkit-scrollbar-thumb\s*\{[^}]*border-radius:\s*var\(--dsh-scrollbar-radius\)/,
    )
  })
})
