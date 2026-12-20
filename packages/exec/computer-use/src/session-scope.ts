/**
 * agent-desktop session + presentation cursor-overlay argv builders.
 *
 * Policy (Host Provider owns when to call these):
 * - Never `session start --cursor` (CLI paints a non-product slogan first).
 * - Enable only with {@link buildOverlayEnableArgs} so the first pixel is `xrkh`.
 * - Travel needs headless semantic refs; headed focus/clipboard skip travel.
 */

/** Full-window trees at or below this count are treated as hollow (no AX travel). */
export const HOLLOW_AX_ELEMENT_MAX = 2;

/**
 * Roles that can carry headless click / set_value travel. Bare `pane` /
 * `window` chrome on hollow apps (WeChat, etc.) must not count as rich AX.
 */
const ACTIONABLE_AX_ROLE =
  /^(button|link|text(field|box)?|edit(able)?|document|searchbox|combo(box)?|list(item)?|menu(item)?|tab(item)?|check(box)?|radio|switch|slider|spinbutton|tree(item)?|cell|gridcell|row|toolbar|splitbutton)$/i;

/**
 * Hollow = no AX travel target. Empty trees and chrome-only panes (≤
 * {@link HOLLOW_AX_ELEMENT_MAX} nodes with no actionable role) stay keyboard-first.
 * A single real textfield / button is not hollow even when the count is low.
 */
export function isHollowAxTree(
  elements: readonly { readonly role?: string }[],
): boolean {
  if (elements.length === 0) return true;
  if (elements.length > HOLLOW_AX_ELEMENT_MAX) return false;
  return !elements.some((el) => ACTIONABLE_AX_ROLE.test(String(el.role ?? "")));
}

export interface SessionScopeState {
  sessionId: string | undefined;
  overlayEnabled: boolean;
}

/** Minimal CLI envelope slice used when parsing `session start`. */
export interface SessionStartEnvelope {
  readonly data?: unknown;
}

/** Style knobs for `cursor-overlay enable` (presentation-only; no input). */
export interface OverlayStyleOptions {
  readonly label?: string;
  readonly size?: number;
  readonly accent?: string;
  readonly fill?: string;
  readonly rim?: string;
  /** Travel time range as `min,max` milliseconds. */
  readonly travelMs?: string;
  readonly dwellMs?: number;
}

/**
 * Modest defaults — visible to the user without drowning the desktop
 * (earlier demos used ~3.5×; product stays near Cursor computer_use).
 * Label is product copy so the AI cursor reads as xrkh, not the OS pointer.
 */
export const DEFAULT_CURSOR_OVERLAY_STYLE: Required<
  Pick<
    OverlayStyleOptions,
    "label" | "size" | "accent" | "fill" | "rim" | "travelMs" | "dwellMs"
  >
> = {
  /** Product copy — never the CLI demo slogan. */
  label: "xrkh",
  // Modest; oversized overlays read as a bug and cover the desktop.
  size: 1.15,
  accent: "#4299FF",
  fill: "#FFFFFF",
  rim: "#111318",
  // Visible travel (CLI caps travel_max + dwell ≤ 700ms).
  travelMs: "160,420",
  dwellMs: 80,
};

export interface SessionScopeOptions {
  readonly enableSession?: boolean;
  readonly sessionName?: string;
  readonly cursorOverlay?: boolean;
  readonly overlayLabel?: string;
  /** Overlay size multiplier (0.5–4). Default {@link DEFAULT_CURSOR_OVERLAY_STYLE.size}. */
  readonly overlaySize?: number;
  readonly overlayAccent?: string;
  /**
   * Harness subagent id within the CLI session (`--agent-id`).
   * With {@link multiAgent}, each id gets its own presentation cursor.
   */
  readonly agentId?: string;
  /**
   * `session start --multi-agent` for several cursors in one CLI session.
   * Default **off** — on Windows, multi-agent sessions often stay
   * `rendered:false` (overlay never paints). Prefer a separate
   * `sessionName` per Host chat for isolation instead.
   */
  readonly multiAgent?: boolean;
}

/**
 * Sanitize a Host session id into agent-desktop `--name` / `--agent-id`
 * (1–64 letters/digits/-/_).
 */
export function sanitizeAgentDesktopScopeId(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return cleaned || "xrk-harness";
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function parseSessionId(envelope: SessionStartEnvelope): string | undefined {
  const data = asRecord(envelope.data);
  if (!data) return undefined;
  if (typeof data.session_id === "string" && data.session_id.length > 0) {
    return data.session_id;
  }
  const activation = asRecord(data.activation);
  if (typeof activation?.value === "string" && activation.value.length > 0) {
    return activation.value;
  }
  return undefined;
}

/**
 * Prefix global CLI flags for an active session (and optional agent-id).
 * `session start` itself must not pass a prior --session.
 */
export function withSessionFlags(
  args: readonly string[],
  state: SessionScopeState,
  options: SessionScopeOptions,
): string[] {
  const out = [...args];
  if (state.sessionId) {
    out.unshift("--session", state.sessionId);
  }
  const agentId = options.agentId?.trim();
  if (agentId) {
    out.unshift("--agent-id", agentId);
  }
  return out;
}

export function buildSessionStartArgs(
  options: SessionScopeOptions,
): string[] {
  const args = ["session", "start"];
  const name =
    sanitizeAgentDesktopScopeId(options.sessionName?.trim() || "xrk-harness");
  args.push("--name", name);
  if (options.multiAgent === true) {
    args.push("--multi-agent");
  }
  return args;
}

/** Merge product defaults with optional Provider / act overrides. */
export function resolveOverlayStyle(
  options: SessionScopeOptions = {},
  label?: string,
): Required<
  Pick<
    OverlayStyleOptions,
    "label" | "size" | "accent" | "fill" | "rim" | "travelMs" | "dwellMs"
  >
> {
  const size =
    typeof options.overlaySize === "number" &&
    Number.isFinite(options.overlaySize)
      ? Math.min(4, Math.max(0.5, options.overlaySize))
      : DEFAULT_CURSOR_OVERLAY_STYLE.size;
  return {
    label:
      label?.trim() ||
      options.overlayLabel?.trim() ||
      DEFAULT_CURSOR_OVERLAY_STYLE.label,
    size,
    accent:
      options.overlayAccent?.trim() || DEFAULT_CURSOR_OVERLAY_STYLE.accent,
    fill: DEFAULT_CURSOR_OVERLAY_STYLE.fill,
    rim: DEFAULT_CURSOR_OVERLAY_STYLE.rim,
    travelMs: DEFAULT_CURSOR_OVERLAY_STYLE.travelMs,
    dwellMs: DEFAULT_CURSOR_OVERLAY_STYLE.dwellMs,
  };
}

/**
 * Build `cursor-overlay enable` argv with product-default style.
 * Accepts a bare label string (legacy) or a full style object.
 * Default label is {@link DEFAULT_CURSOR_OVERLAY_STYLE.label} (`xrkh`).
 */
export function buildOverlayEnableArgs(
  labelOrOptions?: string | OverlayStyleOptions,
): string[] {
  const opts: OverlayStyleOptions =
    typeof labelOrOptions === "string"
      ? { label: labelOrOptions }
      : (labelOrOptions ?? {});
  const size =
    typeof opts.size === "number" && Number.isFinite(opts.size)
      ? Math.min(4, Math.max(0.5, opts.size))
      : DEFAULT_CURSOR_OVERLAY_STYLE.size;
  const accent = opts.accent?.trim() || DEFAULT_CURSOR_OVERLAY_STYLE.accent;
  const fill = opts.fill?.trim() || DEFAULT_CURSOR_OVERLAY_STYLE.fill;
  const rim = opts.rim?.trim() || DEFAULT_CURSOR_OVERLAY_STYLE.rim;
  const travelMs =
    opts.travelMs?.trim() || DEFAULT_CURSOR_OVERLAY_STYLE.travelMs;
  const dwellMs =
    typeof opts.dwellMs === "number" && Number.isFinite(opts.dwellMs)
      ? Math.min(300, Math.max(0, Math.floor(opts.dwellMs)))
      : DEFAULT_CURSOR_OVERLAY_STYLE.dwellMs;
  const text = opts.label?.trim() || DEFAULT_CURSOR_OVERLAY_STYLE.label;

  const args = [
    "cursor-overlay",
    "enable",
    "--size",
    String(size),
    "--accent",
    accent,
    "--fill",
    fill,
    "--rim",
    rim,
    "--travel-ms",
    travelMs,
    "--label",
    text,
  ];
  if (dwellMs > 0) {
    args.push("--dwell-ms", String(dwellMs));
  }
  return args;
}

export function buildOverlayDisableArgs(): string[] {
  return ["cursor-overlay", "disable"];
}

export function buildSessionEndArgs(): string[] {
  return ["session", "end"];
}
