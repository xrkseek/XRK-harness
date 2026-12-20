/**
 * AdapterPort — connector honesty for channel sandboxes (0.9).
 * Bridges report wired | disconnected | error; never fake-green.
 */

export type ChannelBridgeState = "wired" | "disconnected" | "error" | "unknown";

export type ChannelBridgeId =
  | "im-gateway"
  | "a2a"
  | "acp"
  | "none"
  | "custom";

export interface ChannelBridgeStatus {
  readonly id: ChannelBridgeId;
  readonly state: ChannelBridgeState;
  readonly detail?: string;
  readonly checkedAt: number;
}

export interface ChannelAdapterPort {
  /** Snapshot of known bridges for a workspace / host. */
  status(workspaceId?: string): readonly ChannelBridgeStatus[];
  /** Register or refresh one bridge observation. */
  report(status: ChannelBridgeStatus): void;
}

/** In-memory honesty matrix — Host / Face feed real probes. */
export function createChannelAdapterPort(): ChannelAdapterPort {
  const byId = new Map<string, ChannelBridgeStatus>();
  // Seeds start disconnected until a real probe wires them.
  for (const id of ["im-gateway", "a2a", "acp"] as const) {
    byId.set(id, {
      id,
      state: "disconnected",
      detail: "no probe yet",
      checkedAt: 0,
    });
  }
  byId.set("none", {
    id: "none",
    state: "wired",
    detail: "local-only sandbox (no external bridge required)",
    checkedAt: Date.now(),
  });

  return {
    status(workspaceId) {
      void workspaceId;
      return [...byId.values()];
    },
    report(status) {
      byId.set(status.id, status);
    },
  };
}

/** UI / doctor: never treat missing probe as connected. */
export function bridgeLooksLive(state: ChannelBridgeState): boolean {
  return state === "wired";
}
