/**
 * Face `/auto-review` slash + projection live stats → dsh-compat HTTP store.
 * No-ops when `@xrkseek/dsh-compat` is not installed.
 */
import { getDshCompat } from "./dsh-compat-optional.js";

export function createAutoReviewBridgeFromHost(xrkHome: string): {
  readonly autoReviewSlashPersist: (args: string) => void;
  // Face injects this; concrete shape is AutoReviewLiveStats in server-face.
  readonly readAutoReviewLiveStats: () =>
    | {
        readonly allows: number;
        readonly denies: number;
        readonly verdictsUsed: number;
        readonly failuresUsed: number;
        readonly fallbacks: number;
        readonly neverRejects: number;
        readonly avgDurationMs: number;
        readonly recentDenies: ReadonlyArray<{
          readonly reviewId: string;
          readonly toolName: string;
        }>;
      }
    | undefined;
} {
  return {
    autoReviewSlashPersist: (args) => {
      getDshCompat()?.syncAutoReviewSlashCommand({ xrkHome }, args);
    },
    readAutoReviewLiveStats: () =>
      getDshCompat()?.readAutoReviewStats({ xrkHome }),
  };
}
