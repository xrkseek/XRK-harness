/**
 * Re-export from `@xrkseek/server-config` so Host call sites / tests keep a
 * stable relative import while Face shares the same sanitizer.
 */

export {
  sanitizeExtraWritableRoot,
  sanitizeExtraWritableRoots,
} from "@xrkseek/server-config";
