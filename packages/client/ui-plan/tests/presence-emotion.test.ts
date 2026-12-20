import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_PRESENCE_COLOR,
  PRESENCE_COLOR_PALETTES,
  PRESENCE_KITS,
  PRESENCE_SHAPES,
  parsePresenceOverlay,
  resolvePresencePaint,
} from '../src/presence-settings.ts'
import {
  PRESENCE_TOOL_TTL_MS,
  composerFloorBubbleFingerprint,
  composerFloorBubbleText,
  composerFloorBubbleTone,
  composerFloorBubbleVisible,
  reconcileFloorBubbleArm,
  derivePresenceEmotion,
  playPresenceAccent,
  resolvePresenceTipLine,
  sessionBallPersona,
} from '../src/client/presence-emotion.ts'

describe('derivePresenceEmotion', () => {
  it('prefers fresh sticky tool presence', () => {
    expect(derivePresenceEmotion({
      presence: { emotionId: '10', tips: 'yay', source: 'tool', updatedAt: 1_000 },
      turnActive: true,
      runningJobs: 2,
      runningSubs: 1,
      fleetHealth: 'critical',
      nowMs: 1_000 + 1_000,
    })).toEqual({
      emotionId: '10',
      tips: 'yay',
      source: 'tool',
    })
  })

  it('keeps tipful sticky mood past TTL (支线 companion)', () => {
    expect(derivePresenceEmotion({
      presence: { emotionId: '10', tips: 'yay', source: 'tool', updatedAt: 1_000 },
      turnActive: false,
      runningJobs: 0,
      runningSubs: 0,
      fleetHealth: 'ok',
      nowMs: 1_000 + PRESENCE_TOOL_TTL_MS + 1,
      phase: 0,
    })).toEqual({
      emotionId: '10',
      tips: 'yay',
      source: 'tool',
    })
  })

  it('expires tipsless sticky mood after TTL', () => {
    expect(derivePresenceEmotion({
      presence: { emotionId: '10', source: 'tool', updatedAt: 1_000 },
      turnActive: false,
      runningJobs: 0,
      runningSubs: 0,
      fleetHealth: 'ok',
      nowMs: 1_000 + PRESENCE_TOOL_TTL_MS + 1,
      phase: 0,
    })).toMatchObject({ emotionId: '02', tipKey: 'ambient', source: 'auto' })
  })

  it('keeps pinned Boss mood past TTL and through idle/busy', () => {
    expect(derivePresenceEmotion({
      presence: {
        emotionId: '16',
        tips: '开会中',
        source: 'tool',
        pinned: true,
        updatedAt: 1_000,
      },
      turnActive: true,
      runningJobs: 0,
      runningSubs: 2,
      fleetHealth: 'critical',
      idleMs: 60 * 60_000,
      nowMs: 1_000 + PRESENCE_TOOL_TTL_MS + 60_000,
      phase: 3,
    })).toEqual({
      emotionId: '16',
      tips: '开会中',
      source: 'tool',
    })
  })

  it('ignores sleep sticky while the session is busy', () => {
    expect(derivePresenceEmotion({
      presence: { emotionId: '00', tips: 'napping', source: 'tool', updatedAt: 5_000 },
      turnActive: true,
      runningJobs: 0,
      runningSubs: 0,
      fleetHealth: 'ok',
      nowMs: 5_000,
      phase: 0,
    })).toMatchObject({ emotionId: '30', tipKey: 'turn', source: 'auto' })
  })

  it('lets local click pulse win over tool and activity', () => {
    expect(derivePresenceEmotion({
      presence: { emotionId: '32', tips: 'busy', source: 'tool', updatedAt: 5_000 },
      turnActive: true,
      runningJobs: 0,
      runningSubs: 0,
      fleetHealth: 'ok',
      nowMs: 5_000,
      local: { emotionId: '10' },
    })).toMatchObject({ emotionId: '10', tipKey: 'local', source: 'local' })
  })

  it('maps activity to auto tip keys and rotates work moods', () => {
    expect(derivePresenceEmotion({
      turnActive: false,
      runningJobs: 0,
      runningSubs: 0,
      fleetHealth: 'ok',
      phase: 0,
    }).emotionId).toBe('02')

    expect(derivePresenceEmotion({
      turnActive: true,
      runningJobs: 0,
      runningSubs: 0,
      fleetHealth: 'ok',
      phase: 0,
    })).toMatchObject({ emotionId: '30', tipKey: 'turn', source: 'auto' })

    expect(derivePresenceEmotion({
      turnActive: true,
      runningJobs: 0,
      runningSubs: 0,
      fleetHealth: 'ok',
      phase: 1,
    })).toMatchObject({ emotionId: '32', tipKey: 'turn', source: 'auto' })

    expect(derivePresenceEmotion({
      turnActive: false,
      runningJobs: 1,
      runningSubs: 0,
      fleetHealth: 'ok',
    })).toMatchObject({ emotionId: '40', tipKey: 'jobs' })

    expect(derivePresenceEmotion({
      turnActive: false,
      runningJobs: 0,
      runningSubs: 1,
      fleetHealth: 'ok',
    })).toMatchObject({ emotionId: '03', tipKey: 'subs' })

    // Parent still holding wait_agent / drain latch, but a child is the live
    // work — tip must say「子代理活跃」, not「回合进行中」.
    expect(derivePresenceEmotion({
      turnActive: true,
      runningJobs: 0,
      runningSubs: 1,
      fleetHealth: 'ok',
      phase: 0,
    })).toMatchObject({ emotionId: '03', tipKey: 'subs' })

    expect(derivePresenceEmotion({
      turnActive: false,
      runningJobs: 0,
      runningSubs: 0,
      fleetHealth: 'warn',
    })).toMatchObject({ emotionId: '13', tipKey: 'warn' })

    expect(derivePresenceEmotion({
      turnActive: false,
      runningJobs: 0,
      runningSubs: 0,
      fleetHealth: 'critical',
    })).toMatchObject({ emotionId: '34', tipKey: 'critical' })
  })

  it('listens when queue/steer is waiting without an active turn', () => {
    expect(derivePresenceEmotion({
      turnActive: false,
      runningJobs: 0,
      runningSubs: 0,
      fleetHealth: 'ok',
      queued: 1,
    })).toMatchObject({ emotionId: '35', tipKey: 'listen', source: 'auto' })

    expect(derivePresenceEmotion({
      turnActive: false,
      runningJobs: 0,
      runningSubs: 0,
      fleetHealth: 'ok',
      steering: 2,
    })).toMatchObject({ emotionId: '35', tipKey: 'listen' })

    // Active turn still wins over inbox.
    expect(derivePresenceEmotion({
      turnActive: true,
      runningJobs: 0,
      runningSubs: 0,
      fleetHealth: 'ok',
      queued: 3,
      phase: 0,
    })).toMatchObject({ tipKey: 'turn' })
  })

  it('shows compact mood when compaction is busy and nothing else is', () => {
    expect(derivePresenceEmotion({
      turnActive: false,
      runningJobs: 0,
      runningSubs: 0,
      fleetHealth: 'ok',
      compactionBusy: true,
    })).toMatchObject({ emotionId: '36', tipKey: 'compact', source: 'auto' })
  })

  it('surfaces recent tool errors above ambient / idle', () => {
    expect(derivePresenceEmotion({
      turnActive: false,
      runningJobs: 0,
      runningSubs: 0,
      fleetHealth: 'ok',
      toolError: { name: 'bash' },
      idleMs: 200_000,
    })).toMatchObject({ emotionId: '34', tipKey: 'toolError', source: 'auto', tips: 'bash' })
  })

  it('enters standby then sleep on long quiet idle', () => {
    expect(derivePresenceEmotion({
      turnActive: false,
      runningJobs: 0,
      runningSubs: 0,
      fleetHealth: 'ok',
      idleMs: 45_000,
    })).toMatchObject({ emotionId: '06', tipKey: 'standby', source: 'auto' })

    expect(derivePresenceEmotion({
      turnActive: false,
      runningJobs: 0,
      runningSubs: 0,
      fleetHealth: 'ok',
      idleMs: 120_000,
    })).toMatchObject({ emotionId: '00', tipKey: 'sleep', source: 'auto' })
  })
})

describe('sessionBallPersona', () => {
  it('is stable for a session id and differs across sessions (seed only; shape/color are Settings)', () => {
    const a = sessionBallPersona('session-alpha')
    const b = sessionBallPersona('session-beta')
    expect(sessionBallPersona('session-alpha')).toEqual(a)
    expect(a.seed).not.toEqual(b.seed)
    expect(a.seed).toBeGreaterThanOrEqual(0)
    expect(a.seed).toBeLessThan(100)
  })
})

describe('PRESENCE_SHAPES', () => {
  /* The picker ships 40 silhouettes: the 14 originals plus 26 added so a seat
   * can look distinct without a sticker. The engine and the rail both draw
   * from this one list, so a silent add/remove here is a rendering regression. */
  it('ships the 40-silhouette catalog', () => {
    expect(PRESENCE_SHAPES).toEqual([
      'blob',
      'wedge',
      'gem',
      'squircle',
      'drop',
      'pill',
      'petal',
      'loaf',
      'heart',
      'star',
      'hex',
      'egg',
      'cloud',
      'shield',
      'capsule',
      'oval',
      'tri',
      'diamond',
      'octagon',
      'pentagon',
      'cross',
      'cushion',
      'bean',
      'peanut',
      'leaf',
      'arrow',
      'bolt',
      'cup',
      'shield-tall',
      'hex-soft',
      'gear',
      'star4',
      'star6',
      'heart-soft',
      'cloud-puff',
      'teardrop',
      'quatrefoil',
      'flower5',
      'crescent',
      'bowtie',
    ])
    expect(new Set(PRESENCE_SHAPES).size).toBe(PRESENCE_SHAPES.length)
  })
})

describe('PRESENCE_KITS', () => {
  it('covers hats and several glasses styles', () => {
    expect(PRESENCE_KITS).toEqual([
      'none',
      'bow',
      'cap',
      'beanie',
      'visor',
      'specs',
      'specs-rect',
      'specs-cat',
      'specs-sun',
      'halo',
    ])
  })
})

describe('parsePresenceOverlay', () => {
  it('accepts base64 SVG stickers alongside PNG', () => {
    const svg = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4='
    const png = 'data:image/png;base64,iVBORw0KGgo='
    expect(parsePresenceOverlay(svg)).toBe(svg)
    expect(parsePresenceOverlay(png)).toBe(png)
  })

  it('normalizes FileReader SVG charset and url-encoded forms to canonical base64', () => {
    const canonical = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4='
    const withCharset = 'data:image/svg+xml;charset=utf-8;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4='
    const encoded = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"/>')
    expect(parsePresenceOverlay(withCharset)).toBe(canonical)
    expect(parsePresenceOverlay(encoded)).toBe(canonical)
    expect(parsePresenceOverlay('data:image/svg+xml,not-svg')).toBeUndefined()
  })
})

describe('resolvePresencePaint', () => {
  it('defaults cream to warm body + dark eyes (not pure white)', () => {
    const paint = resolvePresencePaint(DEFAULT_PRESENCE_COLOR, false)
    expect(paint.body.toUpperCase()).toBe('#F3F0EA')
    expect(paint.eyes.toUpperCase()).toBe('#1A1A1A')
    expect(paint.body.toUpperCase()).not.toBe('#FFFFFF')
  })

  it('picks the dark-mode companion tint', () => {
    const light = resolvePresencePaint('mist', false)
    const dark = resolvePresencePaint('mist', true)
    expect(light).toEqual(PRESENCE_COLOR_PALETTES.mist.light)
    expect(dark).toEqual(PRESENCE_COLOR_PALETTES.mist.dark)
    expect(dark.body).not.toEqual(light.body)
  })

  it('uses light eyes on slate dark so pupils stay visible', () => {
    const paint = resolvePresencePaint('slate', true)
    expect(paint.eyes.toUpperCase()).toBe('#F0EEE8')
  })

  it('keeps extra palettes including cocoa dark eyes', () => {
    expect(resolvePresencePaint('coral', false).body.toUpperCase()).toBe('#F0C8BC')
    expect(resolvePresencePaint('cocoa', true).eyes.toUpperCase()).toBe('#F0EEE8')
    expect(resolvePresencePaint('honey', false).body.toUpperCase()).toBe('#E8C46A')
    /* Deep balls keep light eyes in **both** chrome schemes — `midnight` is the
     * palette that replaced the retired `ink`, and a dark-on-dark eye here is
     * invisible, not stylish. */
    expect(resolvePresencePaint('midnight', false).eyes.toUpperCase()).toBe('#F0EEE8')
    expect(resolvePresencePaint('midnight', true).eyes.toUpperCase()).toBe('#F0EEE8')
  })
})

describe('playPresenceAccent', () => {
  function fakeBall() {
    return {
      setEmotion: vi.fn(),
      setGaze: vi.fn(),
      handleAIMessage: vi.fn(),
      setActive: vi.fn(),
      destroy: vi.fn(),
      bounce: vi.fn(),
      spin: vi.fn(),
      burst: vi.fn(),
    }
  }

  it('bounces on session tipKey edges, not quiet phase rotation', () => {
    const ball = fakeBall()
    expect(playPresenceAccent(
      ball,
      { emotionId: '30', tipKey: 'turn', source: 'auto' },
      { emotionId: '02', tipKey: 'ambient', source: 'auto' },
    )).toEqual({ heavy: false, bounced: true })
    expect(ball.bounce).toHaveBeenCalledOnce()

    ball.bounce.mockClear()
    expect(playPresenceAccent(
      ball,
      { emotionId: '32', tipKey: 'turn', source: 'auto' },
      { emotionId: '30', tipKey: 'turn', source: 'auto' },
    )).toEqual({ heavy: false, bounced: false })
    expect(ball.bounce).not.toHaveBeenCalled()
  })

  it('celebrates when work settles back to ambient', () => {
    const ball = fakeBall()
    expect(playPresenceAccent(
      ball,
      { emotionId: '02', tipKey: 'ambient', source: 'auto' },
      { emotionId: '30', tipKey: 'turn', source: 'auto' },
    )).toEqual({ heavy: true, bounced: true })
    expect(ball.burst).toHaveBeenCalled()
    expect(ball.bounce).toHaveBeenCalled()
  })

  it('bursts on celebrate sticky ids', () => {
    const ball = fakeBall()
    expect(playPresenceAccent(
      ball,
      { emotionId: '33', source: 'tool' },
      null,
    )).toEqual({ heavy: true, bounced: true })
    expect(ball.burst).toHaveBeenCalled()
    expect(ball.bounce).toHaveBeenCalled()
  })

  it('skipBounce keeps spin but skips a second floor-tap bounce', () => {
    const ball = fakeBall()
    expect(playPresenceAccent(
      ball,
      { emotionId: '08', tipKey: 'local', source: 'local' },
      null,
      { skipBounce: true },
    )).toEqual({ heavy: true, bounced: false })
    expect(ball.bounce).not.toHaveBeenCalled()
    expect(ball.spin).toHaveBeenCalledOnce()
  })
})

describe('resolvePresenceTipLine', () => {
  it('prefers sideline on first paint and most idle phases; flashes status 1/4', () => {
    expect(resolvePresenceTipLine({
      tip: '待机中',
      tipKey: 'standby',
      captionHint: '写发行说明',
      phase: 0,
    })).toBe('写发行说明')
    expect(resolvePresenceTipLine({
      tip: '待机中',
      tipKey: 'ambient',
      captionHint: '写发行说明',
      phase: 1,
    })).toBe('写发行说明')
    expect(resolvePresenceTipLine({
      tip: '待机中',
      tipKey: 'ambient',
      captionHint: '写发行说明',
      phase: 3,
    })).toBe('待机中')
  })

  it('keeps busy status tips over sideline', () => {
    expect(resolvePresenceTipLine({
      tip: '回合进行中',
      tipKey: 'turn',
      captionHint: '写发行说明',
      phase: 1,
    })).toBe('回合进行中')
  })

  it('falls back when only one side is set', () => {
    expect(resolvePresenceTipLine({
      captionHint: '写发行说明',
      phase: 0,
    })).toBe('写发行说明')
    expect(resolvePresenceTipLine({
      tip: '待机中',
      tipKey: 'standby',
      phase: 0,
    })).toBe('待机中')
  })

  it('rotates multiline 支线 (multiple in_progress) by phase', () => {
    expect(resolvePresenceTipLine({
      captionHint: '步甲\n步乙',
      phase: 0,
    })).toBe('步甲')
    expect(resolvePresenceTipLine({
      captionHint: '步甲\n步乙',
      phase: 1,
    })).toBe('步乙')
    expect(resolvePresenceTipLine({
      tip: '待机中',
      tipKey: 'ambient',
      captionHint: '步甲\n步乙',
      phase: 2,
    })).toBe('步甲')
  })
})

describe('composerFloorBubbleVisible / tone', () => {
  it('hides idle ambient and empty lines', () => {
    expect(composerFloorBubbleVisible('sleep', '休眠')).toBe(false)
    expect(composerFloorBubbleVisible('standby', '待机中')).toBe(false)
    expect(composerFloorBubbleVisible('ambient', '在线')).toBe(false)
    expect(composerFloorBubbleVisible('toolError', '')).toBe(false)
  })

  it('does not pin a forever bubble for durable 支线 while idle', () => {
    // 支线 stays in tip-line rotation / sidebar — floor bubble is episodic only.
    expect(composerFloorBubbleVisible('ambient', '写发行说明', '写发行说明')).toBe(false)
    expect(composerFloorBubbleVisible('sleep', '写发行说明', '写发行说明')).toBe(false)
    expect(composerFloorBubbleTone('ambient', '写发行说明', '写发行说明')).toBeUndefined()
    expect(composerFloorBubbleVisible('ambient', '待机巡演', '写发行说明')).toBe(false)
  })

  it('shows hot status, click pulse, and live presence_set tips', () => {
    expect(composerFloorBubbleVisible('toolError', 'bash failed')).toBe(true)
    expect(composerFloorBubbleTone('toolError')).toBe('danger')
    expect(composerFloorBubbleTone('critical')).toBe('danger')
    expect(composerFloorBubbleTone('warn')).toBe('warn')
    expect(composerFloorBubbleTone('turn', '回合中')).toBe('info')
    expect(composerFloorBubbleTone('sleep')).toBeUndefined()
    expect(composerFloorBubbleVisible('local', '你点了它')).toBe(true)
    // Fresh tipful plaque — episodic, not forever.
    expect(composerFloorBubbleVisible(undefined, '开会中')).toBe(true)
    expect(composerFloorBubbleTone(undefined, '开会中')).toBe('info')
    expect(composerFloorBubbleVisible(undefined, '开会中', undefined, 2_999)).toBe(true)
    expect(composerFloorBubbleVisible(undefined, '开会中', undefined, 3_001)).toBe(false)
    expect(composerFloorBubbleVisible(undefined, '开会中', undefined, 20_000)).toBe(false)
    expect(composerFloorBubbleVisible(undefined, '')).toBe(false)
  })

  it('puts emotion name and tip on two lines for the floor bubble', () => {
    expect(composerFloorBubbleText('得意', '你点了它')).toBe('得意\n你点了它')
    expect(composerFloorBubbleText('等待输入', '陪伴老板深潜 debug · 随时待命'))
      .toBe('等待输入\n陪伴老板深潜 debug · 随时待命')
    expect(composerFloorBubbleText('得意', '得意')).toBe('得意')
    expect(composerFloorBubbleText('得意', '得意 · 你点了它')).toBe('得意\n你点了它')
  })

  it('reconciles arm state only when the tip fingerprint changes', () => {
    const fp = composerFloorBubbleFingerprint('local', '10', 'local', '你点了它')
    const armed = reconcileFloorBubbleArm(
      { fp: '', at: 0 },
      fp,
      'local',
      '你点了它',
      undefined,
      1_000,
    )
    expect(armed).toEqual({ fp, at: 1_000 })
    expect(reconcileFloorBubbleArm(armed!, fp, 'local', '你点了它', undefined, 2_000)).toBeNull()

    const idle = reconcileFloorBubbleArm(
      armed!,
      composerFloorBubbleFingerprint('auto', '35', 'ambient', '在线'),
      'ambient',
      '在线',
      undefined,
      3_000,
    )
    expect(idle).toEqual({
      fp: composerFloorBubbleFingerprint('auto', '35', 'ambient', '在线'),
      at: 0,
    })
  })
})
