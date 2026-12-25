/**
 * Face ↔ product-shell 接线层：信封、错误码、路径、/api/respond。
 */

export {
  errResponse,
  okResponse,
  parseFaceRpcRequest,
  serverRequestFrame,
} from "./envelope.js";
export {
  FACE_RPC_ERROR_CODES,
  mapFaceRpcError,
  type FaceRpcErrorCode,
} from "./rpc-error.js";
export {
  FACE_REMOTE_NAMESPACES,
  FACE_RESPOND_PATHS,
  FACE_WS_PATHS,
  faceMethodFromPath,
  isFaceHttpPath,
  isFaceRespondPath,
  isFaceWsPath,
} from "./paths.js";
export { isLoopbackAddress, timingSafeStringEqual } from "./loopback.js";
export { HttpBodyTooLargeError, readHttpBody, sendJson } from "./http-io.js";
export {
  parseClientResponse,
  settleFaceRespond,
  type ParsedClientResponse,
} from "./respond.js";
