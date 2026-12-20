/**
 * Turn-start `<seat_identity>` — who you are, who is speaking, who you report to.
 * Keeps standing / playbook free of long identity theater.
 */

import type { FaceRuntime } from "./context.js";
import {
  MANAGER_MEMBER_ID,
  MEMBER_NICKNAME_MAX,
  SUNFLOWER_MEMBER_ID,
} from "./agent-roster-store.js";
import { resolvePaintSeatMemberId } from "./agent-home-boundary.js";
import {
  catalogSeedDisplayLabel,
  sunflowerFormalName,
} from "./catalog-seed-labels.js";
import {
  outsourceSandboxLabel,
  readSeatTitles,
  readUiLocalePreference,
  type SeatTitleLocale,
  type SeatTitles,
} from "./seat-titles.js";
import { readSessionOpener } from "./session-opener.js";
import { channelLeadNickname } from "./channel-lead-dressing.js";
import { isChannelWorkspaceId } from "./channel-workspace.js";
import { XIANGYANG_WORKSPACE_ID } from "./xiangyang-workspace.js";

const BOSS_NICKNAME_MAX = 24;

/** Formal name with optional nickname: `经理（阿葵）`. */
export function formatNamedSeat(
  formal: string,
  nickname: string | undefined,
): string {
  const name = formal.trim() || "?";
  const nick = nickname?.trim();
  if (!nick) return name;
  return `${name}（${nick}）`;
}

export function clipNickname(
  raw: unknown,
  max = MEMBER_NICKNAME_MAX,
): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().slice(0, max);
  return trimmed || undefined;
}

function readBossNickname(
  presenceUser: Record<string, unknown> | undefined,
): string | undefined {
  return clipNickname(presenceUser?.bossNickname, BOSS_NICKNAME_MAX);
}

function bossSeatLabel(
  titles: SeatTitles,
  nickname: string | undefined,
): string {
  return formatNamedSeat(titles.boss, nickname);
}

/** Boss formal（nickname） from live Settings — used by seat-channel prefixes. */
export function bossSeatLabelFromRuntime(
  runtime: FaceRuntime,
  titles?: SeatTitles,
): string {
  const presenceUser = runtime.settingsNamespaces.view("ui-presence")
    .value as Record<string, unknown>;
  const localeUser = runtime.settingsNamespaces.view("locale")
    .value as Record<string, unknown>;
  const seatTitles =
    titles
    ?? readSeatTitles(presenceUser, readUiLocalePreference(localeUser));
  return bossSeatLabel(seatTitles, readBossNickname(presenceUser));
}

function resolveRosterMember(
  runtime: FaceRuntime,
  memberId: string,
) {
  const id = memberId.trim();
  if (!id) return undefined;
  const home = runtime.agentRoster.findHome(id);
  return home ? runtime.agentRoster.get(home.rosterWorkspaceId, id) : undefined;
}

function resolveMemberSeat(
  runtime: FaceRuntime,
  memberId: string,
  titles: SeatTitles,
  locale: SeatTitleLocale = "zh",
): { readonly id: string; readonly label: string } {
  const member = resolveRosterMember(runtime, memberId);
  const nick = clipNickname(member?.nickname);
  const fromCatalog = catalogSeedDisplayLabel(memberId, locale, {
    seatTitles: titles,
    ...(nick ? { nickname: nick } : {}),
  });
  if (fromCatalog) return { id: memberId, label: fromCatalog };
  return {
    id: memberId,
    label: formatNamedSeat(member?.name?.trim() || memberId, nick),
  };
}

function managerSeat(
  runtime: FaceRuntime,
  titles: SeatTitles,
  locale: SeatTitleLocale,
): string {
  return resolveMemberSeat(runtime, MANAGER_MEMBER_ID, titles, locale).label;
}

/**
 * Immediate parent seat of a tool-delegated child.
 * Project coding parent → manager; Xiangyang → 向日葵; channel → outsource;
 * nested → mid parent; agent-home → that member. Never the human boss.
 */
export function resolveChildParentSeat(
  runtime: FaceRuntime,
  parentSessionId: string,
  titles: SeatTitles,
  locale: SeatTitleLocale = "zh",
): {
  readonly label: string;
  readonly memberId?: string;
  readonly surface:
    | "nested"
    | "identity"
    | "xiangyang"
    | "channel"
    | "manager";
} {
  const parentLink = runtime.subagents.getByChild(parentSessionId);
  if (parentLink && parentLink.mode !== "fork") {
    let memberId =
      typeof parentLink.memberId === "string" ? parentLink.memberId.trim() : "";
    // Anonymous mid-parent: walk to the dispatcher seat (identity / home /
    // manager) so nested Overview does not lose the owning 干员.
    if (!memberId) {
      memberId = resolvePaintSeatMemberId(runtime, parentSessionId)?.trim() ?? "";
    }
    const label = memberId
      ? resolveMemberSeat(runtime, memberId, titles, locale).label
      : parentLink.label.trim() || titles.agent;
    return {
      label,
      ...(memberId ? { memberId } : {}),
      surface: "nested",
    };
  }
  const parentIdentity = runtime.sessionIdentities.get(parentSessionId);
  if (parentIdentity) {
    const seat = resolveMemberSeat(
      runtime,
      parentIdentity.memberId,
      titles,
      locale,
    );
    return {
      label: seat.label,
      memberId: seat.id,
      surface: "identity",
    };
  }
  const parentWs = runtime.workspaces.workspaceIdOf(parentSessionId);
  if (parentWs === XIANGYANG_WORKSPACE_ID) {
    const seat = resolveMemberSeat(
      runtime,
      SUNFLOWER_MEMBER_ID,
      titles,
      locale,
    );
    return {
      label: seat.label,
      memberId: SUNFLOWER_MEMBER_ID,
      surface: "xiangyang",
    };
  }
  const parentKind = parentWs
    ? runtime.workspaces.get(parentWs)?.kind
    : undefined;
  if (isChannelWorkspaceId(parentWs, parentKind)) {
    const row = parentWs ? runtime.workspaces.get(parentWs) : undefined;
    const desk = row?.title?.trim()
      || outsourceSandboxLabel(titles, locale);
    // Match office paint (`channelLeadDisplayLabel`): desk + Settings nick (memoized).
    const presenceUser = runtime.settingsNamespaces.view("ui-presence")
      .value as Record<string, unknown>;
    const nick = channelLeadNickname(presenceUser, parentWs ?? "");
    return { label: formatNamedSeat(desk, nick), surface: "channel" };
  }
  // 干员家 without sessionIdentities (cron / UI fork): follow paint walk —
  // never invent the project 经理 as the parent seat.
  if (parentKind === "agent-home") {
    const bound =
      resolvePaintSeatMemberId(runtime, parentSessionId)?.trim() ?? "";
    if (bound) {
      const seat = resolveMemberSeat(runtime, bound, titles, locale);
      return {
        label: seat.label,
        memberId: seat.id,
        surface: "identity",
      };
    }
    return {
      label: titles.agent,
      surface: "identity",
    };
  }
  return {
    label: managerSeat(runtime, titles, locale),
    memberId: MANAGER_MEMBER_ID,
    surface: "manager",
  };
}

/**
 * Compact seat card for the current session. Empty when the session is unknown.
 */
export function formatSeatIdentity(
  runtime: FaceRuntime,
  sessionId: string,
): string {
  if (!runtime.store.has(sessionId)) return "";
  const presenceUser = runtime.settingsNamespaces.view("ui-presence")
    .value as Record<string, unknown>;
  const localeUser = runtime.settingsNamespaces.view("locale")
    .value as Record<string, unknown>;
  const locale = readUiLocalePreference(localeUser);
  const titles = readSeatTitles(presenceUser, locale);
  const bossNick = readBossNickname(presenceUser);
  const boss = bossSeatLabel(titles, bossNick);
  const titlesLine =
    `titles: ${titles.boss} / ${titles.manager} / ${titles.agent} / ${titles.outsource}`;
  const outsourceDesk = outsourceSandboxLabel(titles, locale);
  const childLink = runtime.subagents.getByChild(sessionId);

  if (childLink && childLink.mode !== "fork") {
    const wornChannelId = childLink.channelWorkspaceId?.trim() ?? "";
    const parentSeat = resolveChildParentSeat(
      runtime,
      childLink.parentSessionId,
      titles,
      locale,
    );
    const humanFace = runtime.subagents.humanFacingSessionId(sessionId);
    if (wornChannelId) {
      const deskRow = runtime.workspaces.get(wornChannelId);
      const desk =
        deskRow?.title?.trim() || childLink.label.trim() || outsourceDesk;
      return [
        `you: ${desk} (${outsourceDesk} · worn on caller site · not ${titles.manager}工作区)`,
        `report: ${parentSeat.label}（委派方） · ui: ${boss} (${humanFace})`,
        `lane: wear ${outsourceDesk} · cwd = caller`,
        titlesLine,
      ].join("\n");
    }
    const linked =
      typeof childLink.memberId === "string" ? childLink.memberId.trim() : "";
    const walked = linked
      ? linked
      : resolvePaintSeatMemberId(runtime, sessionId)?.trim() ?? "";
    const you = walked
      ? resolveMemberSeat(runtime, walked, titles, locale).label
      : childLink.label.trim() || titles.agent;
    // manager/xiangyang spawn → parent project cwd, not agent-home.
    // identity spawn → under that member's agent workspace.
    const lane =
      parentSeat.surface === "identity"
        ? `lane: ${titles.agent}工作区 spawn`
        : parentSeat.surface === "nested"
          ? `lane: nested under ${parentSeat.label}`
          : parentSeat.surface === "channel"
            ? `lane: ${outsourceDesk} spawn · not ${titles.manager}工作区`
            : `lane: ${titles.manager}工作区 spawn · not ${titles.agent}工作区`;
    return [
      `you: ${you} (subagent · parent_surface=${parentSeat.surface})`,
      `report: ${parentSeat.label}（委派方） · ui: ${boss} (${humanFace})`,
      lane,
      titlesLine,
    ].join("\n");
  }

  const identity = runtime.sessionIdentities.get(sessionId);
  if (identity) {
    const you = resolveMemberSeat(
      runtime,
      identity.memberId,
      titles,
      locale,
    ).label;
    const opener = readSessionOpener(runtime, sessionId);
    if (opener) {
      const openerSeat = resolveMemberSeat(
        runtime,
        opener.memberId,
        titles,
        locale,
      );
      return [
        `you: ${you} (${titles.agent}工作区)`,
        `opener: ${openerSeat.label} (${opener.sourceSessionId}) · ui: ${boss}（直接对话）`,
        titlesLine,
      ].join("\n");
    }
    return [
      `you: ${you} (${titles.agent}工作区)`,
      `ui: ${boss}（直接对话）`,
      titlesLine,
    ].join("\n");
  }

  const ws = runtime.workspaces.workspaceIdOf(sessionId);
  const wsKind = ws ? runtime.workspaces.get(ws)?.kind : undefined;
  if (isChannelWorkspaceId(ws, wsKind)) {
    const row = ws ? runtime.workspaces.get(ws) : undefined;
    const desk = row?.title?.trim() || outsourceDesk;
    return [
      `you: ${desk} (${outsourceDesk} · XRK-Harness field desk · not ${titles.manager}工作区)`,
      `ui: ${boss}（对接方） · never claim ${titles.manager}`,
      titlesLine,
    ].join("\n");
  }
  if (ws === XIANGYANG_WORKSPACE_ID) {
    const you = resolveMemberSeat(
      runtime,
      SUNFLOWER_MEMBER_ID,
      titles,
      locale,
    ).label;
    return [
      `you: ${you} (${titles.manager}工作区 · 向阳)`,
      `ui: ${boss} · peer: 其它${titles.manager}工作区 · nickname: locked`,
      titlesLine,
    ].join("\n");
  }

  // Cron / unbound agent-home / UI-fork walk — never claim 经理 when paint seat
  // resolves to a 干员 (sessionIdentities may still be missing).
  const paintId = resolvePaintSeatMemberId(runtime, sessionId)?.trim() ?? "";
  if (paintId && paintId !== MANAGER_MEMBER_ID) {
    const you = resolveMemberSeat(runtime, paintId, titles, locale).label;
    const opener = readSessionOpener(runtime, sessionId);
    if (opener) {
      const openerSeat = resolveMemberSeat(
        runtime,
        opener.memberId,
        titles,
        locale,
      );
      return [
        `you: ${you} (${titles.agent}工作区)`,
        `opener: ${openerSeat.label} (${opener.sourceSessionId}) · ui: ${boss}（直接对话）`,
        titlesLine,
      ].join("\n");
    }
    return [
      `you: ${you} (${titles.agent}工作区)`,
      `ui: ${boss}（直接对话）`,
      titlesLine,
    ].join("\n");
  }
  if (wsKind === "agent-home") {
    return [
      `you: ${titles.agent} (${titles.agent}工作区)`,
      `ui: ${boss}（直接对话）`,
      titlesLine,
    ].join("\n");
  }

  const opener = readSessionOpener(runtime, sessionId);
  if (opener) {
    const openerSeat = resolveMemberSeat(
      runtime,
      opener.memberId,
      titles,
      locale,
    );
    return [
      `you: ${managerSeat(runtime, titles, locale)} (${titles.manager}工作区)`,
      `opener: ${openerSeat.label} (${opener.sourceSessionId}) · ui: ${boss}`,
      `peer: 其它${titles.manager}（含${sunflowerFormalName(locale)}）`,
      titlesLine,
    ].join("\n");
  }
  return [
    `you: ${managerSeat(runtime, titles, locale)} (${titles.manager}工作区)`,
    `ui: ${boss} · peer: 其它${titles.manager}（含${sunflowerFormalName(locale)}）`,
    titlesLine,
  ].join("\n");
}

export function createSeatIdentityFragmentProvider(runtime: FaceRuntime): {
  readonly id: "seat-identity";
  readonly phases: readonly ["turn-start"];
  produce(ctx: { readonly sessionId: string }): readonly {
    readonly id: string;
    readonly kind: "additional_context";
    readonly text: string;
    readonly phase: "turn-start";
    readonly priority: number;
  }[];
} {
  return {
    id: "seat-identity",
    phases: ["turn-start"],
    produce({ sessionId }) {
      const value = formatSeatIdentity(runtime, sessionId);
      if (!value) return [];
      return [
        {
          id: "additional_context.seat_identity",
          kind: "additional_context",
          text: `<seat_identity>\n${value}\n</seat_identity>`,
          phase: "turn-start",
          // After boss-status (8.2), ahead of collab board (8).
          priority: 8.1,
        },
      ];
    },
  };
}
