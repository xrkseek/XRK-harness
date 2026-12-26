/**
 * @xrkseek/attachment — durable image + generic-file blob store (DSH-aligned).
 * Session events hold ImageAttachmentRef / FileAttachmentRef only; bytes live here.
 */

export type {
  FileAttachmentLimits,
  FileAttachmentRef,
  ImageAttachmentLimits,
  ImageAttachmentRef,
  ImageMediaType,
  ImageRequestPolicy,
  ImportImageFileInput,
  RequestImageAttachment,
  SaveFileAttachment,
  SaveImageAttachment,
  StoredFileAttachment,
  StoredImageAttachment,
} from "./types.js";
export {
  DEFAULT_FILE_LIMITS,
  DEFAULT_IMAGE_LIMITS,
  IMAGE_MEDIA_TYPES,
  sanitizeAttachmentFileName,
  sanitizeAttachmentSourcePath,
} from "./types.js";
export {
  AttachmentError,
  isAttachmentError,
  isImageAdmissionError,
  type AttachmentErrorCode,
} from "./error.js";
export {
  clampImageRegion,
  parseImageRegion,
  type ClampedImageRegion,
  type CroppedImageRegion,
  type ImageRegion,
} from "./image-region.js";
export type { AttachmentStore } from "./store.js";
export {
  createMemoryAttachmentStore,
  type CreateMemoryAttachmentStoreOptions,
} from "./memory.js";
export { sniffImageMediaType, readImageSize } from "./image-meta.js";
export { attachmentIdForBytes } from "./digest.js";
export {
  DEFAULT_MAX_REQUEST_IMAGE_BYTES,
  DEFAULT_MAX_REQUEST_IMAGES,
  IMAGE_OFFLOAD_COUNT_LOW_WATER,
  REQUEST_IMAGE_OFFLOAD_PLACEHOLDER,
  requestImageOffloadPlaceholder,
  offloadRequestImages,
  resolveImageOffloadDrainFloors,
} from "./request-image-bound.js";
export {
  longEdgeDimensions,
  requestImageDimensions,
  type ProjectedDimensions,
} from "./request-projection.js";
export {
  MAX_IMAGE_TOKENS,
  REQUEST_IMAGE_MAX_DIMENSION,
  estimateImageTokens,
  requestImageTokenDimensions,
} from "./image-tokens.js";
