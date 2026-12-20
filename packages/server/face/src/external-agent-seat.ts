/**
 * Reserved external / A2A roster seat types (0.9).
 * Documented for Binding targets — **not** marked Working; no live spawn path yet.
 */

/** Roster member provenance for future inbound A2A / external peers. */
export type ExternalAgentSeatKind = "external" | "a2a-peer";

export interface ExternalAgentSeatReserve {
  readonly kind: ExternalAgentSeatKind;
  /** Product status — never claim runnable in 0.9. */
  readonly status: "reserved";
  readonly note: string;
}

export const EXTERNAL_AGENT_SEAT_RESERVES: readonly ExternalAgentSeatReserve[] = [
  {
    kind: "external",
    status: "reserved",
    note:
      "External agent Binding target (foreign roster id). 0.9: schema reserve only — do not mark Working.",
  },
  {
    kind: "a2a-peer",
    status: "reserved",
    note:
      "A2A peer seat for channel sandbox ws_a2a. 0.9: Binding may record peer handle; no Face spawn.",
  },
];

export function isExternalAgentSeatKind(raw: unknown): raw is ExternalAgentSeatKind {
  return raw === "external" || raw === "a2a-peer";
}
