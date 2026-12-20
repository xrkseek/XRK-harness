/**
 * Nine-vendor IM honesty matrix → ChannelAdapterPort (0.9).
 * Never report wired without a real probe / sidecar reachability.
 */
import {
  type ChannelAdapterPort,
  type ChannelBridgeId,
  type ChannelBridgeState,
} from "./channel-adapter-port.js";
import { channelAdapterPort } from "./channel-workspace-view.js";

/** Host / admit paths flip bridge honesty (never fake-green). */
export function reportChannelBridge(
  id: ChannelBridgeId,
  state: ChannelBridgeState,
  detail?: string,
): void {
  channelAdapterPort().report({
    id,
    state,
    ...(detail ? { detail } : {}),
    checkedAt: Date.now(),
  });
}

/** Nine IM lanes (dsh-compat / ADR-0006) — honest grey until probed. */
export const IM_NINE_VENDOR_IDS = [
  "dingtalk",
  "feishu",
  "wecom",
  "qq",
  "telegram",
  "discord",
  "whatsapp",
  "slack",
  "weixin",
] as const;

export type ImNineVendorId = (typeof IM_NINE_VENDOR_IDS)[number];

export interface ImVendorBridgeRow {
  readonly vendor: ImNineVendorId;
  readonly state: ChannelBridgeState;
  readonly detail?: string;
}

/**
 * Build AdapterPort + per-vendor matrix. Sidecar / gateway probes feed
 * `reportImVendor` / `reportGateway`.
 */
export function createHonestChannelBridgeMatrix(): {
  readonly port: ChannelAdapterPort;
  readonly vendors: () => readonly ImVendorBridgeRow[];
  readonly reportImVendor: (
    vendor: ImNineVendorId,
    state: ChannelBridgeState,
    detail?: string,
  ) => void;
  readonly reportGateway: (
    state: ChannelBridgeState,
    detail?: string,
  ) => void;
} {
  const port = channelAdapterPort();
  const vendorState = new Map<ImNineVendorId, ImVendorBridgeRow>();
  for (const vendor of IM_NINE_VENDOR_IDS) {
    vendorState.set(vendor, {
      vendor,
      state: "disconnected",
      detail: "no probe yet",
    });
  }
  return {
    port,
    vendors: () => [...vendorState.values()],
    reportImVendor(vendor, state, detail) {
      vendorState.set(vendor, {
        vendor,
        state,
        ...(detail ? { detail } : {}),
      });
      // Aggregate: any vendor wired ⇒ im-gateway wired; else keep disconnected/error.
      const anyWired = [...vendorState.values()].some((r) => r.state === "wired");
      const anyError = [...vendorState.values()].some((r) => r.state === "error");
      port.report({
        id: "im-gateway",
        state: anyWired ? "wired" : anyError ? "error" : "disconnected",
        detail: anyWired
          ? "at least one vendor probe wired"
          : "nine-lane matrix; no vendor wired",
        checkedAt: Date.now(),
      });
    },
    reportGateway(state, detail) {
      port.report({
        id: "im-gateway",
        state,
        ...(detail ? { detail } : {}),
        checkedAt: Date.now(),
      });
    },
  };
}
