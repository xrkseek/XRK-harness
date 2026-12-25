// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { DraftAttachmentId } from '../src/client/input/contract.ts'
import type { ComposerAttachment } from '../src/client/contract/slots.ts'
import {
  fileNeedsEncodeForWire,
  overflowPathModelOnlyText,
  packComposerAttachmentsForWire,
} from '../src/client/attachment-wire-pack.ts'

function image(name: string, bytes: number, id: string): ComposerAttachment {
  return {
    kind: 'image',
    id: id as DraftAttachmentId,
    file: new File([new ArrayBuffer(bytes)], name, { type: 'image/png' }),
    previewUrl: `blob:${id}`,
  }
}

function file(name: string, bytes: number, id: string): ComposerAttachment {
  return {
    kind: 'file',
    id: id as DraftAttachmentId,
    file: new File([new ArrayBuffer(bytes)], name, { type: 'application/octet-stream' }),
  }
}

describe('packComposerAttachmentsForWire', () => {
  it('uploads the whole rail (Face owns vision/file prefix budget)', () => {
    const a = image('a.png', 8, 'a')
    const b = image('b.png', 8, 'b')
    const c = image('c.png', 8, 'c')
    const packed = packComposerAttachmentsForWire(
      [a, b, c],
      { maxImagesPerMessage: 2, maxMessageImageBytes: 1024 * 1024 },
      { maxFilesPerMessage: 20, maxMessageFileBytes: 40 * 1024 * 1024 },
    )
    expect(packed.inline.map(x => x.id)).toEqual(['a', 'b', 'c'])
    expect(packed.pathRefs).toEqual([])
    expect(packed.stranded).toEqual([])
  })

  it('does not strand pathless overflow (mobile / web / CLI)', () => {
    const packed = packComposerAttachmentsForWire(
      [image('a.png', 8, 'a'), image('b.png', 8, 'b'), image('c.png', 8, 'c')],
      { maxImagesPerMessage: 2, maxMessageImageBytes: 1024 * 1024 },
    )
    expect(packed.inline.map(x => x.id)).toEqual(['a', 'b', 'c'])
    expect(packed.stranded).toEqual([])
  })

  it('uploads files past the Face file-count budget too', () => {
    const img = image('a.png', 8, 'img')
    const f1 = file('1.bin', 8, 'f1')
    const f2 = file('2.bin', 8, 'f2')
    const f3 = file('3.bin', 8, 'f3')
    const packed = packComposerAttachmentsForWire(
      [img, f1, f2, f3],
      { maxImagesPerMessage: 20, maxMessageImageBytes: 20 * 1024 * 1024 },
      { maxFilesPerMessage: 2, maxMessageFileBytes: 40 * 1024 * 1024 },
    )
    expect(packed.inline.map(x => x.id)).toEqual(['img', 'f1', 'f2', 'f3'])
    expect(fileNeedsEncodeForWire(f3, packed)).toBe(true)
    expect(fileNeedsEncodeForWire(img, packed)).toBe(false)
  })

  it('keeps legacy overflow path caption helper for old durable logs', () => {
    expect(overflowPathModelOnlyText([])).toBeUndefined()
    expect(
      overflowPathModelOnlyText([
        {
          attachment: image('a.png', 8, 'a'),
          path: String.raw`C:\pics\a.png`,
          mention: '@C:/pics/a.png',
        },
      ]),
    ).toMatch(/^\[溢出附件未直传/)
  })
})
