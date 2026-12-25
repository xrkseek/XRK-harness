/**
 * Send-time packing (optimistic upload).
 *
 * Client sends the whole rail. Face splits two layers:
 * 1. **Upload** — exposure-tiered admit (loopback wide, wan strict).
 * 2. **Request wire** — store vision/file budget; overflow = handles only.
 *
 * Do not strand pathless drafts (mobile / web / CLI have no OS @path).
 */

import type { FileAttachmentLimits, ImageAttachmentLimits } from '@xrkseek/xrk-attachment'
import type { ComposerAttachment } from './contract/slots.ts'

/**
 * Legacy: pathless overflow used to block send. Kept so older call sites /
 * toasts still typecheck; packing no longer produces stranded drafts.
 */
export class AttachmentOverflowStrandedError extends Error {
  readonly code = 'ATTACHMENT_OVERFLOW_STRANDED' as const
  readonly count: number

  constructor(count: number) {
    super(`ATTACHMENT_OVERFLOW_STRANDED:${count}`)
    this.name = 'AttachmentOverflowStrandedError'
    this.count = count
  }
}

/** Defaults aligned with `@xrkseek/attachment` / Face projections (vision budget). */
export const DEFAULT_WIRE_IMAGE_LIMITS: Pick<
  ImageAttachmentLimits,
  'maxImagesPerMessage' | 'maxMessageImageBytes'
> = {
  maxImagesPerMessage: 20,
  maxMessageImageBytes: 20 * 1024 * 1024,
}

/** Defaults aligned with `@xrkseek/attachment` / Face projections. */
export const DEFAULT_WIRE_FILE_LIMITS: Pick<
  FileAttachmentLimits,
  'maxFilesPerMessage' | 'maxMessageFileBytes'
> = {
  maxFilesPerMessage: 20,
  maxMessageFileBytes: 40 * 1024 * 1024,
}

/** @deprecated Desktop @path overflow captions — uploads carry sourcePath instead. */
export interface PackedPathRef {
  readonly attachment: ComposerAttachment
  readonly path: string
  readonly mention: string
}

/** Result of packing composer drafts for `session.prompt`. */
export interface PackedComposerWire {
  /**
   * Every rail draft uploaded as image/file parts.
   * Face keeps only a FIFO vision/file prefix inline; the rest are handles.
   */
  readonly inline: readonly ComposerAttachment[]
  /** Always empty — path overflow no longer skips upload. */
  readonly pathRefs: readonly PackedPathRef[]
  /** Always empty — pathless overflow uploads instead of blocking. */
  readonly stranded: readonly ComposerAttachment[]
}

/**
 * Pack ordered composer drafts for upload. Client is optimistic (whole rail);
 * Face enforces upload ceilings + vision wire budget.
 */
export function packComposerAttachmentsForWire(
  attachments: readonly ComposerAttachment[],
  _imageLimits: Pick<ImageAttachmentLimits, 'maxImagesPerMessage' | 'maxMessageImageBytes'>
    = DEFAULT_WIRE_IMAGE_LIMITS,
  _fileLimits: Pick<FileAttachmentLimits, 'maxFilesPerMessage' | 'maxMessageFileBytes'>
    = DEFAULT_WIRE_FILE_LIMITS,
): PackedComposerWire {
  void _imageLimits
  void _fileLimits
  return { inline: attachments, pathRefs: [], stranded: [] }
}

/**
 * Legacy model-only caption for Desktop @path overflow (old durable logs).
 * New sends upload overflow bytes; Face emits per-attachment handles instead.
 */
export function overflowPathModelOnlyText(
  pathRefs: readonly PackedPathRef[],
): string | undefined {
  if (pathRefs.length === 0) return undefined
  const mentions = pathRefs.map(r => r.mention).join(' ')
  return `[溢出附件未直传；请用 read_file / read_image 按路径读取：${mentions}]`
}

/**
 * Whether a draft file still needs background encode before send.
 * All rail files upload (Face may keep only a prefix as file blocks).
 */
export function fileNeedsEncodeForWire(
  attachment: ComposerAttachment,
  _packed?: PackedComposerWire,
): boolean {
  void _packed
  return attachment.kind === 'file'
}
