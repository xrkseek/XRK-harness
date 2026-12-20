/**
 * Per-channel-desk 外包负责人 look + nick from Settings `ui-presence.channelLeads`.
 * Defaults stay in lockstep with client `dressing-scope.defaultChannelLeadDressing`.
 */

import {
  appearanceLookWire,
  type AppearanceLookWire,
  type MemberAppearance,
} from "./agent-roster-store.js";
import {
  dressingFromPresence,
  type PresenceSticker,
} from "./presence-dressing.js";
import { formatNamedSeat, clipNickname } from "./seat-identity.js";

export type ChannelLeadDressing = {
  readonly shape: string;
  readonly color: string;
  readonly bodyColor?: string;
  readonly eyeColor?: string;
  readonly size?: number;
  readonly kitHat: string;
  readonly kitGlasses: string;
  readonly kitHeld: string;
  readonly nickname: string;
};

const DEFAULT_CHANNEL_LEAD: ChannelLeadDressing = {
  shape: "blob",
  color: "mint",
  kitHat: "none",
  kitGlasses: "none",
  kitHeld: "spark",
  nickname: "",
};

/**
 * Seed desks get a distinct factory look so Overview / dock are not cream 经理 ghosts.
 * Product `ws_outsource_*` match client CHANNEL_MINT_TEMPLATES looks.
 * Keep in sync with packages/client/ui-workspace/.../dressing-scope.ts.
 */
export function defaultChannelLeadDressing(
  workspaceId: string,
): ChannelLeadDressing {
  const id = workspaceId.trim().toLowerCase();
  // Product first-launch desks (exact ids — never includes("light")).
  if (id === "ws_outsource_chat") {
    return {
      ...DEFAULT_CHANNEL_LEAD,
      shape: "cloud",
      color: "sky",
      kitHat: "headphones",
      kitGlasses: "none",
      kitHeld: "spark",
    };
  }
  if (id === "ws_outsource_research") {
    return {
      ...DEFAULT_CHANNEL_LEAD,
      shape: "gem",
      color: "lilac",
      kitHat: "visor",
      kitGlasses: "none",
      kitHeld: "pencil",
    };
  }
  if (id === "ws_outsource_light") {
    return {
      ...DEFAULT_CHANNEL_LEAD,
      shape: "squircle",
      color: "mint",
      kitHat: "cap",
      kitGlasses: "none",
      kitHeld: "lamp",
    };
  }
  if (id === "ws_a2a" || id.includes("a2a")) {
    return {
      ...DEFAULT_CHANNEL_LEAD,
      shape: "bolt",
      color: "sky",
      kitHat: "antenna",
      kitHeld: "spark",
    };
  }
  if (id === "ws_acp" || id.includes("acp")) {
    return {
      ...DEFAULT_CHANNEL_LEAD,
      shape: "gem",
      color: "lilac",
      kitHat: "visor",
      kitHeld: "pencil",
    };
  }
  // Protocol light-tools anchor only — never match ws_outsource_light.
  if (id === "ws_opencode_compat" || id.includes("opencode")) {
    return {
      ...DEFAULT_CHANNEL_LEAD,
      shape: "gear",
      color: "butter",
      kitHat: "cap",
      kitHeld: "lamp",
    };
  }
  if (id === "ws_im" || id.endsWith("_im") || id.includes("im-")) {
    return {
      ...DEFAULT_CHANNEL_LEAD,
      shape: "cloud-puff",
      color: "coral",
      kitHat: "headphones",
      kitHeld: "brand-wechat",
    };
  }
  return { ...DEFAULT_CHANNEL_LEAD };
}

function parseChannelLeadEntry(
  raw: unknown,
  fallback: ChannelLeadDressing,
): ChannelLeadDressing {
  if (!raw || typeof raw !== "object") return fallback;
  const row = raw as Record<string, unknown>;
  const shape =
    typeof row.shape === "string" && row.shape.trim()
      ? row.shape.trim()
      : fallback.shape;
  const color =
    typeof row.color === "string" && row.color.trim()
      ? row.color.trim()
      : fallback.color;
  const bodyColor =
    typeof row.bodyColor === "string" ? row.bodyColor.trim() : "";
  const eyeColor =
    typeof row.eyeColor === "string" ? row.eyeColor.trim() : "";
  const size = typeof row.size === "number" && Number.isFinite(row.size)
    ? row.size
    : fallback.size;
  const kitHat =
    typeof row.kitHat === "string" && row.kitHat.trim()
      ? row.kitHat.trim()
      : fallback.kitHat;
  const kitGlasses =
    typeof row.kitGlasses === "string" && row.kitGlasses.trim()
      ? row.kitGlasses.trim()
      : fallback.kitGlasses;
  const kitHeld =
    typeof row.kitHeld === "string" && row.kitHeld.trim()
      ? row.kitHeld.trim()
      : fallback.kitHeld;
  return {
    shape,
    color,
    ...(bodyColor ? { bodyColor } : {}),
    ...(eyeColor ? { eyeColor } : {}),
    ...(size !== undefined ? { size } : {}),
    kitHat,
    kitGlasses,
    kitHeld,
    nickname: clipNickname(row.nickname) ?? "",
  };
}

/** Soft-poll Status rebuilds often — memo by raw JSON string. */
let channelLeadMapCache:
  | { readonly raw: string; readonly map: Readonly<Record<string, unknown>> }
  | undefined;

function readChannelLeadMap(
  presenceUser: Record<string, unknown>,
): Readonly<Record<string, unknown>> {
  const raw = presenceUser.channelLeads;
  if (typeof raw !== "string" || !raw.trim()) {
    channelLeadMapCache = undefined;
    return {};
  }
  if (channelLeadMapCache && Object.is(channelLeadMapCache.raw, raw)) {
    return channelLeadMapCache.map;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      channelLeadMapCache = { raw, map: {} };
      return channelLeadMapCache.map;
    }
    const map = parsed as Record<string, unknown>;
    channelLeadMapCache = { raw, map };
    return map;
  } catch {
    channelLeadMapCache = { raw, map: {} };
    return channelLeadMapCache.map;
  }
}

export function readChannelLeadDressing(
  presenceUser: Record<string, unknown>,
  workspaceId: string,
): ChannelLeadDressing {
  const id = workspaceId.trim();
  const fallback = defaultChannelLeadDressing(id);
  if (!id) return fallback;
  const map = readChannelLeadMap(presenceUser);
  return parseChannelLeadEntry(map[id], fallback);
}

/** Face wire look for one 外包负责人 desk. */
export function channelLeadBallFromPresence(
  presenceUser: Record<string, unknown>,
  workspaceId: string,
  stickers?: readonly PresenceSticker[],
): AppearanceLookWire {
  const dressing = readChannelLeadDressing(presenceUser, workspaceId);
  const stickerLib =
    stickers ?? dressingFromPresence(presenceUser).stickers;
  const appearance: MemberAppearance = {
    shape: dressing.shape as never,
    color: dressing.color as never,
    ...(dressing.bodyColor ? { bodyColor: dressing.bodyColor } : {}),
    ...(dressing.eyeColor ? { eyeColor: dressing.eyeColor } : {}),
    ...(dressing.size !== undefined ? { size: dressing.size } : {}),
    kitHat: dressing.kitHat,
    kitGlasses: dressing.kitGlasses,
    kitHeld: dressing.kitHeld,
  };
  return appearanceLookWire(appearance, stickerLib);
}

/** Display label: desk title（nick） for Overview / seat caption. */
export function channelLeadDisplayLabel(
  deskTitle: string,
  presenceUser: Record<string, unknown>,
  workspaceId: string,
  fallbackDesk = "",
): string {
  const dressing = readChannelLeadDressing(presenceUser, workspaceId);
  // Caller should pass {@link outsourceSandboxLabel}; empty → nick-only / untitled.
  const formal = deskTitle.trim() || fallbackDesk.trim();
  return formatNamedSeat(formal || "untitled", dressing.nickname || undefined);
}

/** Nick only — reuses memoized {@link readChannelLeadDressing} (no second JSON.parse). */
export function channelLeadNickname(
  presenceUser: Record<string, unknown>,
  workspaceId: string,
): string | undefined {
  const nick = readChannelLeadDressing(presenceUser, workspaceId).nickname.trim();
  return nick || undefined;
}
