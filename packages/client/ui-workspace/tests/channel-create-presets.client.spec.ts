import { describe, expect, it } from 'vitest'
import {
  CHANNEL_MINT_TEMPLATES,
  DEFAULT_CHANNEL_MINT_TEMPLATE,
  channelCreateFromSelection,
  seedToolNamesForMode,
} from '../src/client/channel-create-presets.ts'

describe('channel create modes', () => {
  it('defaults to light-chat mode (Doubao-style seed surfaces)', () => {
    expect(DEFAULT_CHANNEL_MINT_TEMPLATE.id).toBe('chat')
    expect(DEFAULT_CHANNEL_MINT_TEMPLATE.seedSurfaces).toEqual([
      'filesystem',
      'web',
      'media',
      'ui',
    ])
  })

  it('offers chat / research / lightTools / custom — not A2A or ACP desk templates', () => {
    expect(CHANNEL_MINT_TEMPLATES.map((m) => m.id)).toEqual([
      'chat',
      'research',
      'lightTools',
      'custom',
    ])
    const research = CHANNEL_MINT_TEMPLATES.find((m) => m.id === 'research')
    expect(research?.injectProfile).toBe('sandbox-zero')
    expect(research?.seedSurfaces).toEqual(['filesystem', 'web'])
  })

  it('seeds tool names from catalog surfaces', () => {
    const names = seedToolNamesForMode(DEFAULT_CHANNEL_MINT_TEMPLATE, [
      { name: 'read_file', surface: 'filesystem' },
      { name: 'bash', surface: 'shell' },
      { name: 'web_search', surface: 'web' },
    ])
    expect(names).toEqual(['read_file', 'web_search'])
  })

  it('builds a createChannel payload from the default (chat) template', () => {
    const payload = channelCreateFromSelection('/tmp/desk', {
      title: '轻聊',
      toolNames: ['read_file', 'web_search'],
    })
    expect(payload).toEqual({
      path: '/tmp/desk',
      title: '轻聊',
      template: 'chat',
      toolSurface: 'opencode-compat',
      injectProfile: 'sandbox-zero',
      bridges: ['none'],
      tools: { mode: 'allow', names: ['read_file', 'web_search'] },
    })
  })
})
