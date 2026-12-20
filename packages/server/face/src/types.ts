export type RpcId = string;

export interface FaceRpcRequest<P = unknown> {
  readonly rpcId: RpcId;
  readonly payload: P;
}

/** Handler-side fail. Wire always gets `details` via `errResponse`. */
export type FaceRpcFail = {
  readonly code: string;
  readonly message: string;
  readonly details?: Record<string, unknown>;
};

/** 产品壳 Zod 要求：线上错误必须有 `details`。 */
export type FaceRpcError = {
  readonly code: string;
  readonly message: string;
  readonly details: Record<string, unknown>;
};

export type FaceRpcResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: FaceRpcFail };

/** Unary response — Face `type: server-response`. */
export interface FaceRpcResponse<T = unknown> {
  readonly type: "server-response";
  readonly rpcId: RpcId;
  readonly result:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly error: FaceRpcError };
}

/** DSH `POST /api/respond` 回执。 */
export type FaceRpcReceipt =
  | { readonly accepted: true }
  | {
      readonly accepted: false;
      readonly reason: "not-pending" | "bad-response";
    };

export type MuxFrame =
  | {
      readonly type: "session/event";
      readonly sessionId: string;
      readonly event: unknown;
      readonly seq: number;
      /** Host-computed, non-persisted tool card (optional). */
      readonly view?: unknown;
    }
  | {
      readonly type: "session/projection";
      readonly sessionId: string;
      readonly key: string;
      readonly value: unknown;
      readonly seq: number;
    }
  | {
      readonly type: "session/subscribed";
      readonly sessionId: string;
      readonly lastSeq: number;
    }
  | {
      readonly type: "session/queue";
      readonly sessionId: string;
      readonly items: readonly unknown[];
    }
  /** DSH `session/jobs` — whole-set snapshot; omit baseline when empty. */
  | {
      readonly type: "session/jobs";
      readonly sessionId: string;
      readonly jobs: readonly unknown[];
    }
  /**
   * Claude Code mods AbovePrompt band — one drawn generation. `tree: null`
   * means no mod drew (still pushed so the client clears a prior band).
   */
  | {
      readonly type: "session/band";
      readonly sessionId: string;
      readonly generation: number;
      readonly tree: readonly unknown[] | null;
    }
  /** 产品壳可应答审批（稳定 rpcId 在 server-request 信封上）。 */
  | {
      readonly type: "approval/requested";
      readonly sessionId: string;
      readonly approvalId: string;
      readonly toolName: string;
      readonly callId?: string;
      /** English audit reason (session log mirror). */
      readonly reason?: string;
      /**
       * Localized UI prompt (en required; zh optional). Product shell resolves
       * by active locale; omit → fall back to {@link reason}.
       */
      readonly displayReason?: {
        readonly en: string;
        readonly [locale: string]: string;
      };
      /** tool · network · escalation · path-overreach (Codex-style UX split). */
      readonly category?: "tool" | "network" | "escalation" | "path-overreach";
      readonly networkHost?: string;
      readonly networkProtocol?: string;
    }
  | {
      readonly type: "approval/resolved";
      readonly sessionId: string;
      readonly approvalId: string;
      readonly outcome:
        | "allowed-once"
        | "whitelisted"
        | "rejected"
        | "cancelled"
        | "unavailable";
    }
  /** Face `question/requested` — answerable server-request (rpcId on envelope). */
  | {
      readonly type: "question/requested";
      readonly sessionId: string;
      readonly questions: readonly FaceQuestionItem[];
      /** Omit / `"legacy"` = blocking ask (default). `"timed"` = Host deadline. */
      readonly mode?: "legacy" | "timed";
      /** Absolute deadline ms when `mode` is `"timed"`. */
      readonly deadlineAt?: number;
      /** Host-computed remaining ms (`max(0, deadlineAt - now)`). */
      readonly remainingMs?: number;
    }
  | {
      readonly type: "question/resolved";
      readonly sessionId: string;
      readonly questionRpcId: string;
      readonly outcome: "answered" | "cancelled";
    };

/** Face `AskUserQuestionItem` (product-shell Zod). */
export interface FaceQuestionItem {
  readonly id: string;
  readonly question: string;
  readonly header?: string;
  readonly detail?: string;
  readonly options?: readonly {
    readonly label: string;
    readonly description?: string;
  }[];
  readonly multiSelect?: boolean;
  readonly intent?: { readonly kind: "plan-review"; readonly approve: string };
}

/** Face `AskUserQuestionAnswer`. */
export interface FaceQuestionAnswer {
  readonly answers: readonly FaceQuestionAnswerItem[];
}

export interface FaceQuestionAnswerItem {
  readonly id: string;
  readonly selected: readonly string[];
  readonly custom?: string;
}

export type HostFrame =
  | {
      readonly type: "host/session-added";
      readonly sessionId: string;
      readonly blank: boolean;
      readonly agentPreset?: string;
      readonly cwd?: string;
      readonly parentSessionId?: string;
      readonly origin?: "subagent" | "fork";
    }
  | {
      readonly type: "host/session-removed";
      readonly sessionId: string;
      /**
       * True when the durable log was wiped (unstarted spawn discard / hard
       * delete). Clients must drop the row from catalogs and summary lineage
       * instead of treating the frame as a soft Activation detach.
       */
      readonly purged?: boolean;
    }
  | {
      readonly type: "host/session-status";
      readonly sessionId: string;
      readonly running: boolean;
    }
  | {
      /**
       * Soft-detach wait dock mirror. Independent of `host/session-status`
       * running so Stop's optimistic `running:false` cannot clear the wait bit.
       * `active` null = no wait body attached (hide 「停止等待」).
       */
      readonly type: "host/session-wait-yield";
      readonly sessionId: string;
      readonly active:
        | {
            readonly kind: "wait_agent" | "peer_wait" | "subagent_foreground";
            readonly label?: string;
            /** Non-aborted attaches stacked for this session (≥1). */
            readonly count: number;
          }
        | null;
    }
  | {
      /** Live 主线 / 支线 chrome after thread_* / sideline mutations. */
      readonly type: "host/session-thread";
      readonly sessionId: string;
      /** False clears mainline fields (session unbound or 主线 deleted). */
      readonly bound: boolean;
      readonly mainline?: string;
      readonly mainlineId?: string;
      readonly sideline?: string;
    }
  | {
      readonly type: "host/agent-error";
      readonly sessionId: string;
      readonly message: string;
    }
  | {
      readonly type: "host/workspace-changed";
      readonly workspace: {
        readonly workspaceId: string;
        readonly path: string;
        readonly title: string;
        readonly sessionIds: readonly string[];
        readonly createdAt: string;
        readonly updatedAt: string;
        readonly kind?: "project" | "agent-home" | "channel";
        readonly boundMemberId?: string;
        readonly boundMemberAppearance?: {
          readonly shape: string;
          readonly color: string;
          readonly kit?: string;
          readonly kitHat?: string;
          readonly kitGlasses?: string;
          readonly kitHeld?: string;
          readonly overlayHat?: string;
          readonly overlayGlasses?: string;
          readonly overlayHeld?: string;
        };
        readonly channel?: {
          readonly toolSurface: string;
          readonly bridges: readonly string[];
          readonly bridgeState: "wired" | "disconnected" | "error" | "unknown";
          readonly seed?: boolean;
          readonly hintKey: "a2a" | "acp" | "lightTools" | "im" | "custom";
          readonly hang: "sunflower" | "coding" | "both";
          readonly injectProfile: string;
          readonly tools?: {
            readonly mode: "allow" | "deny";
            readonly names: readonly string[];
          };
          readonly extraWritableRoots?: readonly string[];
        };
      };
    }
  | {
      readonly type: "host/workspace-removed";
      readonly workspaceId: string;
    }
  | {
      readonly type: "host/workspace-order-changed";
      readonly workspaceIds: readonly string[];
    }
  | {
      readonly type: "host/archived-sessions-changed";
      readonly archivedSessionIds: readonly string[];
    }
  | {
      readonly type: "host/pinned-sessions-changed";
      readonly pinnedSessionIds: readonly string[];
    }
  | {
      readonly type: "host/pinned-workspaces-changed";
      readonly pinnedWorkspaceIds: readonly string[];
    }
  | {
      /** DSH `host/remote-event` — allowlisted Host events for `ctx.remote.$dispatch`. */
      readonly type: "host/remote-event";
      readonly event: string;
      readonly args: readonly unknown[];
    };
