/**
 * Four-tier seat titles for inject + Overview (boss · manager · agent · outsource).
 * Live in Settings `ui-presence` — independent of the presence-ball appearance
 * switch. Built-in presets are locale-aware (zh/en/ja); optional
 * `titleBoss` / `titleManager` / `titleAgent` / `titleOutsource` are free-form.
 */

export const SEAT_TITLE_SCHEMES = [
  "office",
  "corp",
  "crew",
  "guild",
] as const;

export type SeatTitleSchemeId = (typeof SEAT_TITLE_SCHEMES)[number];

export type SeatTitleLocale = "zh" | "en" | "ja";

export type SeatTitles = {
  readonly boss: string;
  readonly manager: string;
  readonly agent: string;
  readonly outsource: string;
};

export const DEFAULT_SEAT_TITLE_SCHEME: SeatTitleSchemeId = "office";
export const SEAT_TITLE_MAX = 24;

const SCHEME_TITLES: Readonly<
  Record<SeatTitleSchemeId, Readonly<Record<SeatTitleLocale, SeatTitles>>>
> = {
  office: {
    zh: { boss: "老板", manager: "经理", agent: "干员", outsource: "外包" },
    en: { boss: "Boss", manager: "Manager", agent: "Agent", outsource: "Outsource" },
    ja: { boss: "ボス", manager: "マネージャー", agent: "エージェント", outsource: "外包" },
  },
  corp: {
    zh: { boss: "总裁", manager: "主管", agent: "专员", outsource: "外协" },
    en: { boss: "CEO", manager: "Lead", agent: "Specialist", outsource: "Contractor" },
    ja: { boss: "社長", manager: "課長", agent: "担当", outsource: "外注" },
  },
  crew: {
    zh: { boss: "船长", manager: "大副", agent: "水手", outsource: "外雇" },
    en: { boss: "Captain", manager: "First mate", agent: "Crew", outsource: "Hireling" },
    ja: { boss: "船長", manager: "一等航海士", agent: "船員", outsource: "臨時" },
  },
  guild: {
    zh: { boss: "会长", manager: "干部", agent: "成员", outsource: "客卿" },
    en: { boss: "Guild master", manager: "Officer", agent: "Member", outsource: "Affiliate" },
    ja: { boss: "会長", manager: "幹部", agent: "メンバー", outsource: "客員" },
  },
};

export function isSeatTitleSchemeId(raw: unknown): raw is SeatTitleSchemeId {
  return (
    typeof raw === "string"
    && (SEAT_TITLE_SCHEMES as readonly string[]).includes(raw)
  );
}

/** Legacy `en` preset → office (English copy comes from locale, not scheme id). */
export function parseSeatTitleScheme(raw: unknown): SeatTitleSchemeId {
  if (raw === "en") return "office";
  return isSeatTitleSchemeId(raw) ? raw : DEFAULT_SEAT_TITLE_SCHEME;
}

export function parseSeatTitleLocale(raw: unknown): SeatTitleLocale {
  return raw === "en" || raw === "ja" ? raw : "zh";
}

export function seatTitlesForScheme(
  scheme: SeatTitleSchemeId,
  locale: SeatTitleLocale = "zh",
): SeatTitles {
  return SCHEME_TITLES[scheme][locale];
}

export function clipSeatTitle(raw: unknown, max = SEAT_TITLE_MAX): string {
  if (typeof raw !== "string") return "";
  return raw.trim().slice(0, max);
}

/**
 * Custom fields win (any language). Empty → built-in preset in the given locale.
 */
export function readSeatTitles(
  presenceUser: Record<string, unknown> | undefined,
  localeRaw?: unknown,
): SeatTitles {
  const locale = parseSeatTitleLocale(localeRaw);
  const defaults = seatTitlesForScheme(
    parseSeatTitleScheme(presenceUser?.titleScheme),
    locale,
  );
  return {
    boss: clipSeatTitle(presenceUser?.titleBoss) || defaults.boss,
    manager: clipSeatTitle(presenceUser?.titleManager) || defaults.manager,
    agent: clipSeatTitle(presenceUser?.titleAgent) || defaults.agent,
    outsource: clipSeatTitle(presenceUser?.titleOutsource) || defaults.outsource,
  };
}

/** Section / desk fallback: `{outsource}沙盒` (locale-aware suffix). */
export function outsourceSandboxLabel(
  titles: SeatTitles,
  locale: SeatTitleLocale = "zh",
): string {
  if (locale === "en") return `${titles.outsource} sandbox`;
  if (locale === "ja") return `${titles.outsource}サンドボックス`;
  return `${titles.outsource}沙盒`;
}

/** Preference from Settings `locale` namespace (`zh` | `en` | `ja` | `system`). */
export function readUiLocalePreference(
  localeUser: Record<string, unknown> | undefined,
): SeatTitleLocale {
  const raw = localeUser?.preference;
  if (raw === "system" || raw === undefined || raw === "") {
    // Match Face `detectHostLocale` without importing settings-credentials
    // (seat-titles stays leaf-ish for inject paths).
    const candidates = [
      process.env.XRK_LOCALE,
      process.env.LANG,
      process.env.LC_ALL,
      Intl.DateTimeFormat().resolvedOptions().locale,
    ];
    for (const tag of candidates) {
      if (typeof tag !== "string" || !tag.trim()) continue;
      const lower = tag.trim().toLowerCase().replace(/_/g, "-");
      if (lower.startsWith("zh")) return "zh";
      if (lower.startsWith("ja")) return "ja";
      if (lower.startsWith("en")) return "en";
    }
    return "zh";
  }
  return parseSeatTitleLocale(raw);
}

/**
 * Fingerprint of the four-tier title fields — Host remounts Agents when this
 * changes so `agentLabel` / zone chrome pick up the new words without a restart.
 * Mood / kit / color are intentionally excluded (those broadcast live).
 */
export function seatTitlesFingerprint(
  presenceUser: Record<string, unknown> | undefined,
): string {
  return [
    String(presenceUser?.titleScheme ?? ""),
    String(presenceUser?.titleBoss ?? ""),
    String(presenceUser?.titleManager ?? ""),
    String(presenceUser?.titleAgent ?? ""),
    String(presenceUser?.titleOutsource ?? ""),
  ].join("\0");
}

/** Every built-in scheme title (zh/en/ja) — strip stale captions after a hot switch. */
export function allBuiltInSeatTitles(): readonly string[] {
  const out = new Set<string>();
  for (const id of SEAT_TITLE_SCHEMES) {
    for (const locale of ["zh", "en", "ja"] as const) {
      const row = SCHEME_TITLES[id][locale];
      out.add(row.boss);
      out.add(row.manager);
      out.add(row.agent);
      out.add(row.outsource);
    }
  }
  return [...out];
}
