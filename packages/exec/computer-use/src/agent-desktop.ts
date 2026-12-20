/**
 * ComputerUseService backed by Vercel Labs `agent-desktop` CLI v1.x
 * (AX tree with snapshot-qualified refs `@<snapshot_id>:eN`; JSON envelopes).
 *
 * Full CLI surface (session + cursor-overlay + observe/act/windows/wait).
 *
 * Contract notes (1.4.x):
 * - stdout is always JSON (`ok` / `data` / `error`); do **not** pass `--json`
 * - click/type/scroll refs must be qualified (`@s…:eN`), never bare `@eN`
 * - `list-windows` returns `data` as an array
 * - `screenshot` without a path returns `{ data: { data: <base64>, format, … } }`
 * - Actions are **headless by default** (no pointer move, no focus steal).
 * - Headless `press` requires `--app` or `--window-id` (1.4 POLICY_DENIED otherwise).
 * - `clipboard-set` / `clipboard-clear` replace the user clipboard → always pass
 *   `--headed` (CLI rejects `--app` on these commands; headless → POLICY_DENIED).
 * - coordinate / mouse-click require `--headed` and explicit `headed=true` from the tool.
 * - Session without `--cursor`; styled `cursor-overlay enable --label xrkh`
 *   only when AX can travel. Hollow trees skip the overlay entirely.
 *   On Windows the overlay travels only on headless semantic ref actions;
 *   `--headed` suppresses travel (focus_window / clipboard / coordinate mouse).
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isAgentDesktopWaitEvent } from "./actions.js";
import { buildCaptureResult } from "./format.js";
import { resolveAgentDesktopBin } from "./resolve-cli.js";
import {
  buildOverlayDisableArgs,
  buildOverlayEnableArgs,
  buildSessionEndArgs,
  buildSessionStartArgs,
  HOLLOW_AX_ELEMENT_MAX,
  isHollowAxTree,
  parseSessionId,
  resolveOverlayStyle,
  withSessionFlags,
  type SessionScopeOptions,
  type SessionScopeState,
} from "./session-scope.js";
import {
  ComputerUseError,
  type ComputerUseActResult,
  type ComputerUseElement,
  type ComputerUseFrame,
  type ComputerUseScreenshotGeometry,
  type ComputerUseService,
  type ComputerUseWindow,
} from "./types.js";

const execFileAsync = promisify(execFile);

export interface AgentDesktopProviderOptions extends SessionScopeOptions {
  readonly env?: NodeJS.ProcessEnv;
  /** Override binary path (tests / packaged Host). */
  readonly bin?: string;
  readonly timeoutMs?: number;
  /** Injected runner for tests. */
  readonly run?: (
    args: readonly string[],
  ) => Promise<{ stdout: string; stderr: string }>;
}

export interface AgentDesktopEnvelope {
  readonly ok?: boolean;
  readonly command?: string;
  readonly data?: unknown;
  readonly error?: {
    readonly code?: string;
    readonly message?: string;
    readonly disposition?: { readonly retry?: string } | string;
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function flattenTree(
  node: unknown,
  elements: ComputerUseElement[],
  max: number,
): void {
  if (elements.length >= max) return;
  const row = asRecord(node);
  if (!row) return;
  const ref =
    typeof row.ref_id === "string"
      ? row.ref_id
      : typeof row.ref === "string"
        ? row.ref
        : undefined;
  const role = typeof row.role === "string" ? row.role : "unknown";
  const name = typeof row.name === "string" ? row.name : "";
  if (ref) {
    const rawBounds = asRecord(row.bounds);
    const bounds =
      rawBounds !== undefined &&
      typeof rawBounds.x === "number" &&
      typeof rawBounds.y === "number" &&
      typeof rawBounds.width === "number" &&
      typeof rawBounds.height === "number"
        ? {
            x: rawBounds.x,
            y: rawBounds.y,
            width: rawBounds.width,
            height: rawBounds.height,
          }
        : undefined;
    elements.push({
      index: elements.length + 1,
      role,
      name,
      elementToken: ref,
      ...(bounds ? { bounds } : {}),
    });
  }
  const children = row.children;
  if (Array.isArray(children)) {
    for (const child of children) {
      flattenTree(child, elements, max);
      if (elements.length >= max) return;
    }
  }
}

/** Map common key names to agent-desktop press combos. */
function mapPressCombo(raw: string): string {
  const key = raw.trim();
  const lower = key.toLowerCase();
  if (lower === "enter" || lower === "return") return "return";
  if (lower === "esc" || lower === "escape") return "escape";
  if (lower === "tab") return "tab";
  if (lower === "backspace") return "backspace";
  if (lower === "delete" || lower === "del") return "delete";
  return key
    .replace(/\bControl\b/gi, "ctrl")
    .replace(/\bCtrl\b/gi, "ctrl")
    .replace(/\bCmd\b/gi, "cmd")
    .replace(/\bMeta\b/gi, "cmd")
    .replace(/\bAlt\b/gi, "alt")
    .replace(/\bShift\b/gi, "shift")
    .replace(/\s*\+\s*/g, "+")
    .toLowerCase();
}

function needsClipboardType(text: string): boolean {
  for (const ch of text) {
    if (ch.codePointAt(0)! > 0x7f) return true;
  }
  return false;
}

function headedDeniedMessage(): string {
  return (
    "coordinate / physical mouse-click moves the real cursor (--headed). " +
    "Pass headed=true only when the user accepts that. Prefer click by AX element index " +
    "(headless: no pointer move, no focus steal)."
  );
}

function formatCliError(envelope: AgentDesktopEnvelope): {
  message: string;
  code: "COMPUTER_USE_STALE_ELEMENT" | "COMPUTER_USE_BACKEND";
} {
  const err = envelope.error;
  const code = String(err?.code ?? "");
  const base = err?.message ?? "agent-desktop reported ok=false";
  const disposition =
    typeof err?.disposition === "string"
      ? err.disposition
      : err?.disposition && typeof err.disposition === "object"
        ? String(err.disposition.retry ?? "")
        : "";
  const ownership =
    /foreign principal|lock directory owner|token owner|token user/i.test(
      base,
    );
  const endedSession = /SESSION_ENDED/i.test(code);
  const policyDenied = /POLICY_DENIED/i.test(code);
  const cmd = String(envelope.command ?? "");
  const blob = `${base} ${cmd}`;
  const clipboardWrite =
    policyDenied &&
    /clipboard_write|clipboard-set|clipboard-clear|writes the user's clipboard/i.test(
      blob,
    );
  const focusSteal =
    policyDenied &&
    /takes key focus|raises a window|focus_steal|focus-window|launch --activate|foreground_effect/i.test(
      blob,
    );
  // Keep hints short and actionable — Host already injects --headed for
  // clipboard / focus_window / launch --activate.
  const hint = ownership
    ? " Pin AGENT_DESKTOP_HOME under the user profile; do not run elevated; delete C:\\ProgramData\\agent-desktop if the lease is stuck."
    : endedSession
      ? " [SESSION_ENDED]"
      : clipboardWrite
        ? " Clipboard write needs --headed (Host adds it)."
        : focusSteal
          ? " Raising a window needs --headed (Host adds it on focus_window / launch --activate)."
          : policyDenied
            ? " Press needs app= + foreground; mouse needs headed=true."
            : /was not found with exact process identity/i.test(base)
              ? " Use exact app= from list_windows (e.g. Weixin.exe)."
              : /not foreground|cannot deliver to a background/i.test(base)
                ? " focus_window first, then press/key."
                : /STALE_REF|AMBIGUOUS_TARGET/i.test(code)
                  ? " Capture again; use a fresh index."
                  : disposition
                    ? ` disposition.retry=${disposition}.`
                    : "";
  return {
    message: `${base}${hint}`,
    code: /STALE_REF/i.test(code)
      ? "COMPUTER_USE_STALE_ELEMENT"
      : "COMPUTER_USE_BACKEND",
  };
}

function parseEnvelope(stdout: string): AgentDesktopEnvelope {
  let envelope: AgentDesktopEnvelope;
  try {
    envelope = JSON.parse(stdout) as AgentDesktopEnvelope;
  } catch {
    throw new ComputerUseError(
      `agent-desktop returned non-JSON: ${stdout.slice(0, 200)}`,
      "COMPUTER_USE_BACKEND",
    );
  }
  if (envelope.ok === false) {
    const formatted = formatCliError(envelope);
    throw new ComputerUseError(formatted.message, formatted.code);
  }
  return envelope;
}

/**
 * Spawn agent-desktop and parse its JSON envelope (no session scoping).
 */
function isEndedSessionError(message: string): boolean {
  // Prefer code marker from formatCliError; keep English message as fallback.
  return (
    /\[SESSION_ENDED/i.test(message) ||
    /Session ['`][^'`]+['`] has ended/i.test(message)
  );
}

function isNotForegroundError(message: string): boolean {
  return /not foreground|cannot deliver to a background/i.test(message);
}

/** role:text selector for agent-desktop `--wait-for` (e.g. button:Send). */
function asWaitForSelector(raw: string | undefined): string | undefined {
  const s = raw?.trim();
  if (!s) return undefined;
  // CLI wait-for is role:text — reject bare words / event names.
  if (!/^[a-z][a-z0-9_-]*:.+/i.test(s)) return undefined;
  return s;
}

export async function runAgentDesktop(
  args: readonly string[],
  options: AgentDesktopProviderOptions = {},
): Promise<AgentDesktopEnvelope> {
  const env = options.env ?? process.env;
  const bin = options.bin ?? resolveAgentDesktopBin(env);
  const timeout = options.timeoutMs ?? 60_000;
  // Never inherit a foreign/ended CLI session from the Host process env —
  // Provider scopes via --session after ensureSession.
  const spawnEnv = { ...env };
  delete spawnEnv.AGENT_DESKTOP_SESSION;
  delete spawnEnv.AGENT_DESKTOP_AGENT_ID;
  let stdout: string;
  try {
    const result = options.run
      ? await options.run(args)
      : await execFileAsync(bin, [...args], {
          encoding: "utf8",
          maxBuffer: 32 * 1024 * 1024,
          timeout,
          env: spawnEnv,
          windowsHide: true,
        });
    stdout = result.stdout;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/ENOENT|not found|不是内部或外部命令/i.test(message)) {
      throw new ComputerUseError(
        "agent-desktop CLI not found. Run `xrkh prepare-tools` (installs into {XRK_HOME}/tools/), " +
          "or `npm i -g agent-desktop`, or set XRK_AGENT_DESKTOP. Desktop builds ship it under Host node_modules.",
        "COMPUTER_USE_UNAVAILABLE",
      );
    }
    const failed = err as { stdout?: string; stderr?: string };
    const body = String(failed.stdout ?? failed.stderr ?? message);
    try {
      const parsed = JSON.parse(body) as AgentDesktopEnvelope;
      if (parsed.ok === false) {
        const formatted = formatCliError(parsed);
        throw new ComputerUseError(formatted.message, formatted.code);
      }
    } catch (inner) {
      if (inner instanceof ComputerUseError) throw inner;
    }
    throw new ComputerUseError(
      `agent-desktop failed: ${body.slice(0, 500)}`,
      "COMPUTER_USE_BACKEND",
    );
  }
  return parseEnvelope(stdout);
}

interface DecodedScreenshot {
  readonly png: Uint8Array;
  readonly width?: number;
  readonly height?: number;
  readonly scaleFactor?: number;
}

function decodeScreenshot(envelope: AgentDesktopEnvelope): DecodedScreenshot | undefined {
  const data = asRecord(envelope.data);
  if (!data) return undefined;
  const b64 =
    typeof data.data === "string"
      ? data.data
      : typeof data.png_base64 === "string"
        ? data.png_base64
        : typeof data.base64 === "string"
          ? data.base64
          : undefined;
  if (!b64) return undefined;
  const width = typeof data.width === "number" ? data.width : undefined;
  const height = typeof data.height === "number" ? data.height : undefined;
  const scaleFactor =
    typeof data.scale_factor === "number"
      ? data.scale_factor
      : typeof data.scaleFactor === "number"
        ? data.scaleFactor
        : undefined;
  return {
    png: Uint8Array.from(Buffer.from(b64, "base64")),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(scaleFactor !== undefined ? { scaleFactor } : {}),
  };
}

/** Read a `{x,y,width,height}` group, or undefined when any field is missing. */
function readFrame(value: unknown): ComputerUseFrame | undefined {
  const raw = asRecord(value);
  if (!raw) return undefined;
  if (
    typeof raw.x !== "number" ||
    typeof raw.y !== "number" ||
    typeof raw.width !== "number" ||
    typeof raw.height !== "number"
  ) {
    return undefined;
  }
  return {
    x: raw.x,
    y: raw.y,
    width: raw.width,
    height: raw.height,
  };
}

function xyPair(pair: readonly [number, number]): string {
  return `${Math.round(pair[0])},${Math.round(pair[1])}`;
}

function requireRef(
  ref: string | undefined,
  action: string,
): asserts ref is string {
  if (!ref) {
    throw new ComputerUseError(
      `${action} needs element index from last capture/find`,
      "COMPUTER_USE_BAD_ARGS",
    );
  }
}

function headedArgs(headed: boolean, args: string[]): string[] {
  return headed ? ["--headed", ...args] : args;
}

/**
 * Create a ComputerUseService that shells out to `agent-desktop`.
 * Defaults: durable CLI session + presentation cursor overlay.
 */
export function createAgentDesktopProvider(
  options: AgentDesktopProviderOptions = {},
): ComputerUseService {
  let lastElements: ComputerUseElement[] = [];
  let lastApp = "";
  let lastSnapshotId = "";
  let lastScrollRef = "";
  /** Window frame from the last capture (logical screen px, agent-desktop DIP). */
  let lastFrame: ComputerUseFrame | undefined;
  /** Screenshot geometry + client inset from the last mode=vision|som capture. */
  let lastScreenshot: ComputerUseScreenshotGeometry | undefined;
  const scope: SessionScopeState = {
    sessionId: undefined,
    overlayEnabled: false,
  };
  const enableSession = options.enableSession !== false;
  let sessionPromise: Promise<void> | undefined;
  /** Hollow AX (e.g. WeChat): no semantic travel — keep presentation cursor off. */
  let hollowUi = false;

  function resetSession(): void {
    scope.sessionId = undefined;
    scope.overlayEnabled = false;
    sessionPromise = undefined;
    hollowUi = false;
  }

  const runScoped = async (
    args: readonly string[],
    flags?: { readonly skipSession?: boolean },
  ): Promise<AgentDesktopEnvelope> => {
    if (enableSession && !flags?.skipSession) {
      await ensureSession();
    }
    const finalArgs = flags?.skipSession
      ? [...args]
      : withSessionFlags(args, scope, options);
    try {
      return await runAgentDesktop(finalArgs, options);
    } catch (err) {
      // Ended/foreign session: drop scope and retry once with a fresh session.
      if (
        enableSession &&
        !flags?.skipSession &&
        err instanceof ComputerUseError &&
        isEndedSessionError(err.message)
      ) {
        resetSession();
        await ensureSession();
        return runAgentDesktop(
          withSessionFlags(args, scope, options),
          options,
        );
      }
      throw err;
    }
  };

  async function ensureSession(): Promise<void> {
    if (!enableSession) return;
    if (scope.sessionId) return;
    if (!sessionPromise) {
      sessionPromise = (async () => {
        const started = await runAgentDesktop(
          buildSessionStartArgs(options),
          options,
        );
        const id = parseSessionId(started);
        if (!id) {
          throw new ComputerUseError(
            "agent-desktop session start returned no session_id",
            "COMPUTER_USE_BACKEND",
          );
        }
        scope.sessionId = id;
        scope.overlayEnabled = false;
      })().catch((err) => {
        sessionPromise = undefined;
        throw err;
      });
    }
    await sessionPromise;
  }

  const wantOverlay = options.cursorOverlay !== false;

  /**
   * Single gate for the presentation cursor.
   * - on: first paint is always product style (`xrkh`); skipped while hollow
   *   unless `force` (explicit action=overlay)
   * - off: best-effort disable when we had it on (or session exists)
   * - heal: re-enable only if already visible (headed focus/clipboard)
   */
  async function setPresentationOverlay(
    mode: "on" | "off" | "heal",
    flags?: { readonly label?: string; readonly force?: boolean },
  ): Promise<void> {
    if (mode === "off") {
      if (!scope.overlayEnabled && !scope.sessionId) return;
      try {
        await runScoped(buildOverlayDisableArgs());
      } catch {
        /* best-effort */
      }
      scope.overlayEnabled = false;
      return;
    }
    if (!wantOverlay && !flags?.force) return;
    if (mode === "heal" && !scope.overlayEnabled) return;
    if (hollowUi && !flags?.force) return;
    await runScoped(
      buildOverlayEnableArgs(resolveOverlayStyle(options, flags?.label)),
    );
    scope.overlayEnabled = true;
  }

  /** After capture/find: hollow full trees hide the cursor; actionable refs show it. */
  async function syncOverlayToElements(
    elements: readonly ComputerUseElement[],
    source: "capture" | "find",
  ): Promise<string | undefined> {
    if (source === "capture") {
      hollowUi = isHollowAxTree(elements);
      if (hollowUi) {
        await setPresentationOverlay("off");
        return "hollow AX — keyboard first; presentation cursor off (no AX travel)";
      }
      if (elements.length > 0) {
        await setPresentationOverlay("on");
      }
      return undefined;
    }
    // find: never clear a hollow capture — sparse pane hits are not travel targets.
    if (elements.length > 0 && !hollowUi) {
      await setPresentationOverlay("on");
    }
    return undefined;
  }

  /**
   * Headless press needs the target app foreground. Host / other windows often
   * steal focus mid-turn — re-raise once then retry.
   */
  async function pressWithForegroundHeal(
    combo: string,
    appName: string,
    headedFlag: boolean,
  ): Promise<void> {
    const args = headedArgs(headedFlag, ["press", combo, "--app", appName]);
    try {
      await runScoped(args);
    } catch (err) {
      if (
        !(err instanceof ComputerUseError) ||
        !isNotForegroundError(err.message)
      ) {
        throw err;
      }
      await runScoped(headedArgs(true, ["focus-window", "--app", appName]));
      await runScoped(args);
    }
  }

  async function clipboardSet(text: string): Promise<void> {
    // 1.4: writing the OS clipboard is a headed effect (clipboard_write).
    // `--app` is NOT a clipboard-set flag (INVALID_ARGS) — only --headed.
    await runScoped(headedArgs(true, ["clipboard-set", text]));
    await setPresentationOverlay("heal");
  }

  async function typeViaClipboard(
    ref: string | undefined,
    text: string,
    appHint?: string,
  ): Promise<string> {
    const appName = String(appHint ?? lastApp ?? "").trim();
    if (!appName) {
      throw new ComputerUseError(
        "type/paste needs a focused app — call focus_window or pass app=… first " +
          "(headless press POLICY_DENIED without --app)",
        "COMPUTER_USE_BAD_ARGS",
      );
    }
    await clipboardSet(text);
    if (ref) {
      try {
        await runScoped(["focus", ref]);
      } catch {
        // focus may be unavailable on some roles; paste still targets last focused.
      }
    }
    // Heal foreground — clipboard --headed / other windows often steal focus.
    await pressWithForegroundHeal("ctrl+v", appName, false);
    return ref ? "typed-clipboard-paste" : "typed-focused-clipboard-paste";
  }

  /** Prefer process identity (Weixin.exe) over CJK / spaced window titles. */
  function looksLikeWindowTitle(value: string): boolean {
    return /[^\x20-\x7E]/.test(value) || /\s/.test(value);
  }

  /**
   * After a title-based focus, map back to process app so later press/type
   * keep a stable `--app` (CJK focus used to leave lastApp stale).
   */
  async function rememberFocusedApp(
    requestedApp: string | undefined,
    usedArgs: readonly string[],
  ): Promise<void> {
    if (requestedApp && !looksLikeWindowTitle(requestedApp)) {
      lastApp = requestedApp;
      return;
    }
    const titleAt = usedArgs.indexOf("--title");
    const focusedTitle =
      titleAt >= 0 ? String(usedArgs[titleAt + 1] ?? "").trim() : "";
    const appAt = usedArgs.indexOf("--app");
    const focusedAppArg =
      appAt >= 0 ? String(usedArgs[appAt + 1] ?? "").trim() : "";
    if (focusedAppArg && !looksLikeWindowTitle(focusedAppArg)) {
      lastApp = focusedAppArg;
      return;
    }
    if (!focusedTitle && !requestedApp) return;
    try {
      const windows = await listWindowsInternal();
      const needle = (focusedTitle || requestedApp || "").toLowerCase();
      const hit =
        windows.find(
          (w) =>
            w.app &&
            (w.title.toLowerCase() === needle ||
              w.title.toLowerCase().includes(needle)),
        ) ??
        windows.find(
          (w) =>
            w.app &&
            needle.length > 0 &&
            needle.includes(w.title.toLowerCase()),
        );
      if (hit?.app) {
        lastApp = hit.app;
        return;
      }
    } catch {
      /* keep prior lastApp */
    }
    if (requestedApp && !looksLikeWindowTitle(requestedApp)) {
      lastApp = requestedApp;
    }
  }

  async function listWindowsInternal(): Promise<ComputerUseWindow[]> {
    const envelope = await runScoped(["list-windows"]);
    const data = asRecord(envelope.data);
    const rows = Array.isArray(envelope.data)
      ? envelope.data
      : Array.isArray(data?.windows)
        ? data.windows
        : Array.isArray(data?.items)
          ? data.items
          : [];
    const windows: ComputerUseWindow[] = [];
    for (const row of rows) {
      const rec = asRecord(row);
      if (!rec) continue;
      const title =
        typeof rec.title === "string"
          ? rec.title
          : typeof rec.name === "string"
            ? rec.name
            : "";
      if (!title) continue;
      const appName =
        typeof rec.app_name === "string"
          ? rec.app_name
          : typeof rec.app === "string"
            ? rec.app
            : undefined;
      windows.push({
        title,
        ...(typeof rec.pid === "number" ? { pid: rec.pid } : {}),
        ...(appName ? { app: appName } : {}),
      });
    }
    return windows;
  }

  /**
   * Make sure a window frame is cached for coordinate conversion. A cold
   * provider (no capture yet) or a moved window would otherwise make every
   * coordinate click fail, so fetch the frame once and remember it.
   */
  async function ensureFrame(app?: string): Promise<ComputerUseFrame | undefined> {
    if (lastFrame) return lastFrame;
    const snapshotArgs = [
      "snapshot",
      "-i",
      "--compact",
      "--include-bounds",
      "--timeout-ms",
      "8000",
    ];
    const target = app?.trim();
    if (target) snapshotArgs.push("--app", target);
    try {
      const envelope = await runScoped(snapshotArgs);
      const data = asRecord(envelope.data) ?? {};
      const root = asRecord(data.tree) ?? data;
      const frame = readFrame(root.bounds);
      if (frame) lastFrame = frame;
      if (target) lastApp = target;
    } catch {
      /* resolveCoordinate reports the missing frame */
    }
    return lastFrame;
  }

  /**
   * Resolve a model-supplied coordinate into agent-desktop's logical screen
   * space (DIP). `window` means "pixels measured on the last capture
   * screenshot"; the provider adds the frame origin and the client inset so the
   * model never does DPI arithmetic.
   */
  async function resolveCoordinate(
    coordinate: readonly [number, number],
    space: "window" | "screen" | undefined,
    app?: string,
  ): Promise<readonly [number, number]> {
    if (space === "screen") {
      return [Math.round(coordinate[0]), Math.round(coordinate[1])];
    }
    const frame = await ensureFrame(app);
    if (!frame) {
      throw new ComputerUseError(
        "coordinateSpace=window could not resolve a window frame (no capture, " +
          "and the app did not answer a snapshot). Pass app=…, capture first, " +
          "or use coordinateSpace=screen with absolute desktop pixels.",
        "COMPUTER_USE_BAD_ARGS",
      );
    }
    const offsetX = lastScreenshot?.offsetX ?? 0;
    const offsetY = lastScreenshot?.offsetY ?? 0;
    return [
      Math.round(frame.x + offsetX + coordinate[0]),
      Math.round(frame.y + offsetY + coordinate[1]),
    ];
  }

  /**
   * Read the user's pointer so a headed coordinate click can hand it back.
   * PowerShell reads and writes the same DPI-virtualized space, so a
   * save/restore round-trip lands the pointer exactly where it started.
   */
  async function readCursorPosition(): Promise<
    readonly [number, number] | undefined
  > {
    if (process.platform !== "win32") return undefined;
    // Injected runners are tests/fixtures — never touch the real desktop.
    if (options.run) return undefined;
    try {
      const { stdout } = await execFileAsync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Add-Type -AssemblyName System.Windows.Forms; " +
            "$p=[System.Windows.Forms.Cursor]::Position; \"$($p.X),$($p.Y)\"",
        ],
        { timeout: 5000, windowsHide: true },
      );
      const match = /(-?\d+)\s*,\s*(-?\d+)/.exec(String(stdout));
      if (!match) return undefined;
      return [Number(match[1]), Number(match[2])];
    } catch {
      return undefined;
    }
  }

  async function restoreCursorPosition(
    position: readonly [number, number],
  ): Promise<boolean> {
    if (process.platform !== "win32") return false;
    if (options.run) return false;
    try {
      await execFileAsync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Add-Type -AssemblyName System.Windows.Forms; " +
            "Add-Type -AssemblyName System.Drawing; " +
            `[System.Windows.Forms.Cursor]::Position = ` +
            `New-Object System.Drawing.Point(${Math.round(position[0])},${Math.round(position[1])})`,
        ],
        { timeout: 5000, windowsHide: true },
      );
      return true;
    } catch {
      return false;
    }
  }

  function pickElement(index?: number): ComputerUseElement | undefined {
    if (index === undefined) return undefined;
    return lastElements.find((el) => el.index === index);
  }

  async function okAct(
    action: string,
    message: string,
  ): Promise<ComputerUseActResult> {
    return {
      ok: true,
      action,
      message,
      delivery: "agent-desktop",
    };
  }

  return {
    providerId: "agent-desktop",
    delivery: "agent-desktop",
    async close() {
      if (!scope.sessionId) return;
      // Always best-effort disable — flag may be stale after crash/orphan.
      try {
        await runScoped(buildOverlayDisableArgs());
      } catch {
        /* best-effort */
      }
      try {
        await runScoped(buildSessionEndArgs());
      } catch {
        /* best-effort */
      }
      scope.sessionId = undefined;
      scope.overlayEnabled = false;
      sessionPromise = undefined;
    },
    async capture(request = {}, signal) {
      if (signal?.aborted) {
        throw new ComputerUseError("aborted", "COMPUTER_USE_BACKEND");
      }
      const max = request.maxElements ?? 200;
      const args = [
        "snapshot",
        "-i",
        "--compact",
        "--include-bounds",
        "--timeout-ms",
        "8000",
      ];
      const app = request.app?.trim();
      if (app) args.push("--app", app);
      const envelope = await runScoped(args);
      const data = asRecord(envelope.data) ?? {};
      const elements: ComputerUseElement[] = [];
      flattenTree(data.tree ?? data, elements, max);
      lastElements = elements;
      lastSnapshotId =
        typeof data.snapshot_id === "string" ? data.snapshot_id : lastSnapshotId;
      if (elements[0]?.elementToken) lastScrollRef = elements[0].elementToken;
      if (app) lastApp = app;
      else if (typeof data.app === "string") lastApp = data.app;

      // Window frame (logical screen px) — the snapshot root node carries it.
      const treeRoot = asRecord(data.tree) ?? data;
      const frame = readFrame(treeRoot.bounds) ?? readFrame(data.bounds);
      if (frame) lastFrame = frame;

      let screenshotPng: Uint8Array | undefined;
      let shotGeometry: ComputerUseScreenshotGeometry | undefined;
      const mode = request.mode ?? "ax";
      if (mode === "vision" || mode === "som") {
        const shotArgs = ["screenshot"];
        if (app) shotArgs.push("--app", app);
        try {
          const shot = await runScoped(shotArgs);
          const decoded = decodeScreenshot(shot);
          if (decoded) {
            screenshotPng = decoded.png;
            if (decoded.width && decoded.height) {
              // The PNG is the client area; centre it horizontally inside the
              // frame and hang it from the top edge vertically.
              const offsetX = frame
                ? Math.max(0, Math.round((frame.width - decoded.width) / 2))
                : 0;
              const offsetY = frame
                ? Math.max(0, Math.round(frame.height - decoded.height))
                : 0;
              shotGeometry = {
                width: decoded.width,
                height: decoded.height,
                scaleFactor: decoded.scaleFactor ?? 1,
                offsetX,
                offsetY,
              };
            }
          }
        } catch {
          /* AX-only soft fallback */
        }
      }
      lastScreenshot = shotGeometry;

      // Frame / screenshot geometry already ride formatAxSnapshot — keep note lean.
      const notes: string[] = ["delivery=agent-desktop"];
      if (lastSnapshotId) notes.push(`snapshot_id=${lastSnapshotId}`);
      if (mode === "som") {
        notes.push("som=vision alias — read indices from AX, not pixels");
      }
      const overlayNote = await syncOverlayToElements(elements, "capture");
      if (overlayNote) notes.push(overlayNote);

      return buildCaptureResult({
        mode: mode === "som" ? "som" : mode === "vision" ? "vision" : "ax",
        app: lastApp || app || "desktop",
        windowTitle:
          typeof data.window_title === "string"
            ? data.window_title
            : lastApp || "desktop",
        elements,
        note: notes.join("; "),
        ...(frame ? { frame } : {}),
        ...(shotGeometry ? { screenshot: shotGeometry } : {}),
        ...(screenshotPng ? { screenshotPng } : {}),
      });
    },
    async find(request, signal) {
      if (signal?.aborted) {
        throw new ComputerUseError("aborted", "COMPUTER_USE_BACKEND");
      }
      const args = ["find"];
      const app = request.app?.trim();
      const role = request.role?.trim();
      const name = request.name?.trim();
      const text = request.text?.trim();
      if (app) args.push("--app", app);
      if (role) args.push("--role", role);
      if (name) args.push("--name", name);
      if (text) args.push("--text", text);
      if (request.exact === true) args.push("--exact");
      if (request.first === true) args.push("--first");
      if (typeof request.limit === "number" && Number.isFinite(request.limit)) {
        args.push("--limit", String(Math.floor(request.limit)));
      }
      const envelope = await runScoped(args);
      const data = asRecord(envelope.data) ?? {};
      const matches = Array.isArray(data.matches)
        ? data.matches
        : Array.isArray(data.elements)
          ? data.elements
          : Array.isArray(envelope.data)
            ? envelope.data
            : [];
      const elements: ComputerUseElement[] = [];
      for (const row of matches) {
        const rec = asRecord(row);
        if (!rec) continue;
        const ref =
          typeof rec.ref_id === "string"
            ? rec.ref_id
            : typeof rec.ref === "string"
              ? rec.ref
              : undefined;
        if (!ref) continue;
        elements.push({
          index: elements.length + 1,
          role: typeof rec.role === "string" ? rec.role : "unknown",
          name: typeof rec.name === "string" ? rec.name : "",
          elementToken: ref,
        });
      }
      lastElements = elements;
      lastSnapshotId =
        typeof data.snapshot_id === "string" ? data.snapshot_id : lastSnapshotId;
      if (elements[0]?.elementToken) lastScrollRef = elements[0].elementToken;
      if (app) lastApp = app;
      const notes: string[] = [
        "delivery=agent-desktop find (matches replace last capture indices)",
      ];
      if (lastSnapshotId) notes.push(`snapshot_id=${lastSnapshotId}`);
      if (elements.length === 0) {
        notes.push("no matches — broaden filters or keyboard-first on hollow AX");
      } else if (elements.length <= HOLLOW_AX_ELEMENT_MAX) {
        notes.push("few matches — prefer keyboard/clipboard over headed click");
      }
      await syncOverlayToElements(elements, "find");
      return buildCaptureResult({
        mode: "ax",
        app: lastApp || app || "desktop",
        windowTitle: lastApp || "find",
        elements,
        note: notes.join("; "),
      });
    },
    async act(request, signal) {
      if (signal?.aborted) {
        throw new ComputerUseError("aborted", "COMPUTER_USE_BACKEND");
      }
      const el = pickElement(request.element);
      const ref = el?.elementToken;
      const headed = request.headed === true;
      const app = request.app?.trim() || lastApp;

      // Optional intent label: only refresh an already-visible cursor.
      if (
        request.label?.trim() &&
        request.action !== "overlay" &&
        scope.overlayEnabled
      ) {
        await setPresentationOverlay("heal", { label: request.label.trim() });
      }
      // Semantic ref acts can travel — ensure product cursor is on first.
      if (
        ref &&
        !headed &&
        (request.action === "click" ||
          request.action === "set_value" ||
          request.action === "type" ||
          request.action === "scroll_to")
      ) {
        await setPresentationOverlay("on");
      }

      switch (request.action) {
        case "list_windows": {
          const windows = await this.listWindows(signal);
          return okAct(
            "list_windows",
            windows
              .map((w) => `${w.title}${w.app ? ` (${w.app})` : ""}`)
              .join("\n") || "(none)",
          );
        }
        case "list_apps": {
          const envelope = await runScoped(["list-apps"]);
          return okAct("list_apps", JSON.stringify(envelope.data ?? []));
        }
        case "list_displays": {
          const envelope = await runScoped(["list-displays"]);
          return okAct("list_displays", JSON.stringify(envelope.data ?? []));
        }
        case "list_surfaces": {
          const args = ["list-surfaces"];
          if (app) args.push("--app", app);
          const envelope = await runScoped(args);
          return okAct("list_surfaces", JSON.stringify(envelope.data ?? []));
        }
        case "list_notifications": {
          const args = ["list-notifications"];
          if (app) args.push("--app", app);
          if (request.text?.trim()) args.push("--text", request.text.trim());
          if (
            typeof request.amount === "number" &&
            Number.isFinite(request.amount)
          ) {
            args.push("--limit", String(Math.floor(request.amount)));
          }
          const envelope = await runScoped(args);
          return okAct(
            "list_notifications",
            JSON.stringify(envelope.data ?? []),
          );
        }
        case "status": {
          const envelope = await runScoped(["status"], { skipSession: true });
          return okAct("status", JSON.stringify(envelope.data ?? {}));
        }
        case "permissions": {
          const envelope = await runScoped(["permissions"], {
            skipSession: true,
          });
          return okAct("permissions", JSON.stringify(envelope.data ?? {}));
        }
        case "screenshot": {
          const args = ["screenshot"];
          if (app) args.push("--app", app);
          const envelope = await runScoped(args);
          const png = decodeScreenshot(envelope)?.png;
          return {
            ok: true,
            action: "screenshot",
            message: png
              ? `screenshot-png-bytes=${png.byteLength}`
              : JSON.stringify(envelope.data ?? {}),
            delivery: "agent-desktop",
            ...(png
              ? {
                  capture: buildCaptureResult({
                    mode: "vision",
                    app: app || "desktop",
                    windowTitle: app || "desktop",
                    elements: lastElements,
                    screenshotPng: png,
                    note: "action=screenshot",
                  }),
                }
              : {}),
          };
        }
        case "get": {
          requireRef(ref, "get");
          const prop = request.property?.trim() || "text";
          const envelope = await runScoped([
            "get",
            ref,
            "--property",
            prop,
          ]);
          return okAct("get", JSON.stringify(envelope.data ?? {}));
        }
        case "is": {
          requireRef(ref, "is");
          const prop = request.property?.trim() || "visible";
          const envelope = await runScoped([
            "is",
            ref,
            "--property",
            prop,
          ]);
          return okAct("is", JSON.stringify(envelope.data ?? {}));
        }
        case "clipboard_set": {
          await clipboardSet(request.text ?? "");
          return okAct(
            "clipboard_set",
            "clipboard-set (headed write → OS clipboard)",
          );
        }
        case "clipboard_get": {
          // Read is headless; no --app (flag is invalid on clipboard-*).
          const envelope = await runScoped(["clipboard-get"]);
          const data = asRecord(envelope.data);
          const text =
            typeof data?.text === "string"
              ? data.text
              : typeof envelope.data === "string"
                ? envelope.data
                : JSON.stringify(envelope.data ?? "");
          return okAct("clipboard_get", text);
        }
        case "clipboard_clear": {
          await runScoped(headedArgs(true, ["clipboard-clear"]));
          return okAct("clipboard_clear", "clipboard-clear");
        }
        case "overlay": {
          const label = (request.label ?? request.text ?? "").trim();
          if (!label || /^off|disable|false|0$/i.test(label)) {
            await runScoped(buildOverlayDisableArgs());
            scope.overlayEnabled = false;
            return okAct("overlay", "cursor-overlay disabled");
          }
          await setPresentationOverlay("on", { label, force: true });
          return okAct("overlay", `cursor-overlay label=${label}`);
        }
        case "wait": {
          const timeout =
            typeof request.timeoutMs === "number" &&
            Number.isFinite(request.timeoutMs)
              ? Math.floor(request.timeoutMs)
              : 5000;
          const args = ["wait", "--timeout", String(timeout)];
          const pred = request.predicate?.trim() ?? "";
          if (isAgentDesktopWaitEvent(pred)) {
            args.push("--event", pred.toLowerCase());
            if (app) args.push("--app", app);
            if (request.text?.trim()) args.push("--window", request.text.trim());
          } else if (ref) {
            args.push("--element", ref);
            if (pred) args.push("--predicate", pred);
            if (app) args.push("--app", app);
          } else if (request.text?.trim()) {
            args.push("--text", request.text.trim());
            if (app) args.push("--app", app);
          } else if (
            typeof request.amount === "number" &&
            Number.isFinite(request.amount)
          ) {
            // CLI takes positional milliseconds, not --time.
            args.splice(1, 0, String(Math.max(0, Math.floor(request.amount))));
          } else {
            args.splice(1, 0, String(timeout));
          }
          await runScoped(args);
          return okAct("wait", "wait ok");
        }
        case "launch": {
          const target = request.app?.trim() || request.text?.trim();
          if (!target) {
            throw new ComputerUseError(
              "launch needs app=… (application name or path)",
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          // --activate raises/focuses → agent-desktop POLICY_DENIED headless.
          const activate = request.predicate === "activate";
          const args = activate
            ? headedArgs(true, ["launch", target, "--activate"])
            : ["launch", target];
          await runScoped(args);
          lastApp = target;
          return okAct(
            "launch",
            activate ? `launched+activated:${target}` : `launched:${target}`,
          );
        }
        case "close_app": {
          const target = request.app?.trim() || request.text?.trim() || lastApp;
          if (!target) {
            throw new ComputerUseError(
              "close_app needs app=…",
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          const args = ["close-app", target];
          if (
            request.predicate === "force" ||
            request.property === "force"
          ) {
            args.push("--force");
          }
          await runScoped(args);
          return okAct("close_app", `closed:${target}`);
        }
        case "focus_window": {
          const appName = request.app?.trim() || lastApp;
          const title = request.text?.trim();
          if (!appName && !title) {
            throw new ComputerUseError(
              "focus_window needs app=… and/or text=… (window title)",
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          // `--app` matches a process identity ("Weixin.exe"); a CJK or spaced
          // label is a window title and must go through `--title`. Try the
          // likely reading first, then fall back — a single wrong guess used to
          // fail the focus and poison every later headed action.
          const looksLikeTitle = appName
            ? /[^\x20-\x7E]/.test(appName) || /\s/.test(appName)
            : false;
          const attempts: string[][] = [];
          if (title) {
            if (appName && !looksLikeTitle) {
              attempts.push([
                "focus-window",
                "--app",
                appName,
                "--title",
                title,
              ]);
            }
            attempts.push(["focus-window", "--title", title]);
            if (appName) attempts.push(["focus-window", "--app", appName]);
          } else if (appName) {
            if (looksLikeTitle) {
              attempts.push(["focus-window", "--title", appName]);
              attempts.push(["focus-window", "--app", appName]);
            } else {
              attempts.push(["focus-window", "--app", appName]);
              attempts.push(["focus-window", "--title", appName]);
            }
          } else {
            attempts.push(["focus-window"]);
          }
          // focus-window always raises → needs --headed (1.4 POLICY_DENIED otherwise).
          let focusError: unknown;
          let used: string[] | undefined;
          for (const args of attempts) {
            try {
              await runScoped(headedArgs(true, args));
              used = args;
              break;
            } catch (err) {
              focusError = err;
            }
          }
          if (!used) throw focusError;
          // Keep process identity for press/--app (CJK titles alone are not process names).
          await rememberFocusedApp(appName, used);
          // Headed focus can drop an already-visible layer — heal only, never wake.
          await setPresentationOverlay("heal", {
            ...(request.label?.trim() ? { label: request.label.trim() } : {}),
          });
          const titleAt = used.indexOf("--title");
          const appAt = used.indexOf("--app");
          const resolved =
            titleAt >= 0
              ? `title:${used[titleAt + 1] ?? ""}`
              : appAt >= 0
                ? `app:${used[appAt + 1] ?? ""}`
                : "window";
          return okAct(
            "focus_window",
            `focused:${resolved}${lastApp ? ` app=${lastApp}` : ""}`,
          );
        }
        case "resize_window": {
          const target = request.app?.trim() || lastApp;
          if (!target || !request.coordinate) {
            throw new ComputerUseError(
              "resize_window needs app=… and coordinate=[width,height]",
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          await runScoped([
            "resize-window",
            "--app",
            target,
            "--width",
            String(Math.round(request.coordinate[0])),
            "--height",
            String(Math.round(request.coordinate[1])),
          ]);
          return okAct("resize_window", "resize-window ok");
        }
        case "move_window": {
          const target = request.app?.trim() || lastApp;
          if (!target || !request.coordinate) {
            throw new ComputerUseError(
              "move_window needs app=… and coordinate=[x,y]",
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          await runScoped([
            "move-window",
            "--app",
            target,
            "--x",
            String(Math.round(request.coordinate[0])),
            "--y",
            String(Math.round(request.coordinate[1])),
          ]);
          return okAct("move_window", "move-window ok");
        }
        case "minimize":
        case "maximize":
        case "restore": {
          const target = request.app?.trim() || lastApp;
          if (!target) {
            throw new ComputerUseError(
              `${request.action} needs app=…`,
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          await runScoped([request.action, "--app", target]);
          return okAct(request.action, `${request.action} ok`);
        }
        case "open_system_surface": {
          const surface =
            request.predicate?.trim() ||
            request.text?.trim() ||
            "start-menu";
          await runScoped([
            "open-system-surface",
            "--surface",
            surface,
          ]);
          return okAct("open_system_surface", `opened:${surface}`);
        }
        case "click": {
          if (request.coordinate) {
            if (!headed) {
              throw new ComputerUseError(
                headedDeniedMessage(),
                "COMPUTER_USE_BAD_ARGS",
              );
            }
            const point = await resolveCoordinate(
              request.coordinate,
              request.coordinateSpace,
              app,
            );
            const preserve = request.preserveCursor !== false;
            const saved = preserve ? await readCursorPosition() : undefined;
            let restored = false;
            try {
              await runScoped(
                headedArgs(true, ["mouse-click", "--xy", xyPair(point)]),
              );
            } finally {
              if (saved) restored = await restoreCursorPosition(saved);
            }
            return okAct(
              "click",
              `clicked-coordinate:${xyPair(point)} (headed` +
                (request.coordinateSpace === "screen"
                  ? ", screen-space"
                  : ", from-screenshot→screen") +
                (restored ? ", cursor-restored" : "") +
                ")",
            );
          }
          requireRef(ref, "click");
          const clickArgs = headedArgs(headed, ["click", ref]);
          const waitFor = asWaitForSelector(request.predicate);
          if (waitFor) {
            clickArgs.push("--wait-for", waitFor);
            if (
              typeof request.timeoutMs === "number" &&
              Number.isFinite(request.timeoutMs)
            ) {
              clickArgs.push(
                "--wait-timeout",
                String(Math.floor(request.timeoutMs)),
              );
            }
          }
          await runScoped(clickArgs);
          return okAct(
            "click",
            waitFor ? `clicked:${ref} wait-for=${waitFor}` : `clicked:${ref}`,
          );
        }
        case "double_click": {
          requireRef(ref, "double_click");
          if (!headed) {
            throw new ComputerUseError(
              "double_click requires headed=true (physical double-click)",
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          await runScoped(headedArgs(true, ["double-click", ref]));
          return okAct("double_click", `double-clicked:${ref}`);
        }
        case "triple_click": {
          requireRef(ref, "triple_click");
          if (!headed) {
            throw new ComputerUseError(
              "triple_click requires headed=true",
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          await runScoped(headedArgs(true, ["triple-click", ref]));
          return okAct("triple_click", `triple-clicked:${ref}`);
        }
        case "right_click": {
          requireRef(ref, "right_click");
          await runScoped(headedArgs(headed, ["right-click", ref]));
          return okAct("right_click", `right-clicked:${ref}`);
        }
        case "hover": {
          if (!headed) {
            throw new ComputerUseError(
              "hover requires headed=true (moves the real cursor)",
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          if (request.coordinate) {
            const point = await resolveCoordinate(
              request.coordinate,
              request.coordinateSpace,
              app,
            );
            await runScoped(
              headedArgs(true, ["hover", "--xy", xyPair(point)]),
            );
            return okAct(
              "hover",
              `hovered-coordinate:${xyPair(point)}`,
            );
          }
          requireRef(ref, "hover");
          await runScoped(headedArgs(true, ["hover", ref]));
          return okAct("hover", `hovered:${ref}`);
        }
        case "mouse_move": {
          if (!headed) {
            throw new ComputerUseError(
              "mouse_move requires headed=true",
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          if (!request.coordinate) {
            throw new ComputerUseError(
              "mouse_move needs coordinate=[x,y]",
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          const point = await resolveCoordinate(
            request.coordinate,
            request.coordinateSpace,
            app,
          );
          await runScoped(
            headedArgs(true, ["mouse-move", "--xy", xyPair(point)]),
          );
          return okAct(
            "mouse_move",
            `moved:${xyPair(point)}`,
          );
        }
        case "mouse_wheel": {
          if (!headed) {
            throw new ComputerUseError(
              "mouse_wheel requires headed=true",
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          if (!request.coordinate) {
            throw new ComputerUseError(
              "mouse_wheel needs coordinate=[x,y] (wheel position)",
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          const dy =
            typeof request.amount === "number" && Number.isFinite(request.amount)
              ? Math.trunc(request.amount)
              : request.direction === "up"
                ? 3
                : -3;
          const point = await resolveCoordinate(
            request.coordinate,
            request.coordinateSpace,
            app,
          );
          await runScoped(
            headedArgs(true, [
              "mouse-wheel",
              "--x",
              String(point[0]),
              "--y",
              String(point[1]),
              "--dy",
              String(dy),
            ]),
          );
          return okAct("mouse_wheel", `wheel dy=${dy}`);
        }
        case "drag": {
          if (!headed) {
            throw new ComputerUseError(
              "drag requires headed=true",
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          const fromRef = ref;
          const toRef = pickElement(
            typeof request.amount === "number"
              ? Math.floor(request.amount)
              : undefined,
          )?.elementToken;
          if (fromRef && toRef) {
            await runScoped(
              headedArgs(true, [
                "drag",
                "--from",
                fromRef,
                "--to",
                toRef,
              ]),
            );
            return okAct("drag", `dragged:${fromRef}->${toRef}`);
          }
          if (request.coordinate && request.coordinate2) {
            const from = await resolveCoordinate(
              request.coordinate,
              request.coordinateSpace,
              app,
            );
            const to = await resolveCoordinate(
              request.coordinate2,
              request.coordinateSpace,
              app,
            );
            await runScoped(
              headedArgs(true, [
                "drag",
                "--from-xy",
                xyPair(from),
                "--to-xy",
                xyPair(to),
              ]),
            );
            return okAct(
              "drag",
              `dragged:${xyPair(request.coordinate)}->${xyPair(request.coordinate2)}`,
            );
          }
          throw new ComputerUseError(
            "drag needs element→amount(element index) or coordinate+coordinate2",
            "COMPUTER_USE_BAD_ARGS",
          );
        }
        case "dismiss_notification": {
          const index =
            typeof request.element === "number" &&
            Number.isFinite(request.element)
              ? Math.floor(request.element)
              : 0;
          if (index < 1) {
            throw new ComputerUseError(
              "dismiss_notification needs element=1-based index from list_notifications",
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          const args = ["dismiss-notification", String(index)];
          if (app) args.push("--expected-app", app);
          if (request.text?.trim()) {
            args.push("--expected-title", request.text.trim());
          }
          if (!app && !request.text?.trim()) {
            throw new ComputerUseError(
              "dismiss_notification needs app=… or text=… (expected identity)",
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          await runScoped(args);
          return okAct("dismiss_notification", `dismissed:#${index}`);
        }
        case "dismiss_all_notifications": {
          const args = ["dismiss-all-notifications"];
          if (app) args.push("--app", app);
          await runScoped(args);
          return okAct("dismiss_all_notifications", "dismissed-all");
        }
        case "notification_action": {
          const index =
            typeof request.element === "number" &&
            Number.isFinite(request.element)
              ? Math.floor(request.element)
              : 0;
          const actionName = request.text?.trim() || request.property?.trim();
          if (index < 1 || !actionName) {
            throw new ComputerUseError(
              "notification_action needs element=index and text=action name",
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          const args = [
            "notification-action",
            String(index),
            actionName,
          ];
          if (app) args.push("--expected-app", app);
          if (request.label?.trim()) {
            args.push("--expected-title", request.label.trim());
          }
          if (!app && !request.label?.trim()) {
            throw new ComputerUseError(
              "notification_action needs app=… or label=… (expected identity)",
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          await runScoped(args);
          return okAct(
            "notification_action",
            `notification:#${index} → ${actionName}`,
          );
        }
        case "type": {
          const text = request.text ?? "";
          // Hollow / no AX target: models still call type with only text= —
          // paste into the focused app instead of hard-failing.
          if (!ref) {
            return okAct(
              "type",
              await typeViaClipboard(undefined, text, app),
            );
          }
          if (needsClipboardType(text)) {
            return okAct("type", await typeViaClipboard(ref, text, app));
          }
          try {
            // Headless semantic write — also drives overlay travel on Windows.
            await runScoped(["set-value", ref, text]);
            return okAct("type", "set-value");
          } catch (err) {
            if (!(err instanceof ComputerUseError)) throw err;
            // Windows headless `type` is usually POLICY_DENIED; skip the doomed
            // round-trip unless the user already opted into headed delivery.
            if (process.platform === "win32" && !headed) {
              return okAct("type", await typeViaClipboard(ref, text, app));
            }
            try {
              await runScoped(headedArgs(headed, ["type", ref, text]));
              return okAct("type", "typed");
            } catch {
              return okAct("type", await typeViaClipboard(ref, text, app));
            }
          }
        }
        case "set_value": {
          requireRef(ref, "set_value");
          await runScoped(["set-value", ref, request.text ?? ""]);
          return okAct("set_value", "set-value");
        }
        case "clear": {
          requireRef(ref, "clear");
          await runScoped(["clear", ref]);
          return okAct("clear", "cleared");
        }
        case "focus": {
          requireRef(ref, "focus");
          // Element focus steals key focus → same POLICY as focus_window.
          await runScoped(headedArgs(true, ["focus", ref]));
          return okAct("focus", `focused:${ref}`);
        }
        case "select": {
          requireRef(ref, "select");
          const value = request.text?.trim();
          if (!value) {
            throw new ComputerUseError(
              "select needs text=… (option label/value)",
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          await runScoped(["select", ref, value]);
          return okAct("select", `selected:${value}`);
        }
        case "toggle":
        case "check":
        case "uncheck":
        case "expand":
        case "collapse": {
          requireRef(ref, request.action);
          await runScoped([request.action, ref]);
          return okAct(request.action, `${request.action}:${ref}`);
        }
        case "scroll": {
          const direction = request.direction ?? "down";
          const amount =
            typeof request.amount === "number" && Number.isFinite(request.amount)
              ? String(Math.max(1, Math.floor(request.amount)))
              : "3";
          const target = ref || lastScrollRef;
          if (!target) {
            throw new ComputerUseError(
              "scroll needs a capture first (no scrollable ref yet)",
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          await runScoped([
            "scroll",
            target,
            "--direction",
            direction,
            "--amount",
            amount,
          ]);
          return okAct("scroll", `scrolled:${direction}`);
        }
        case "scroll_to": {
          requireRef(ref, "scroll_to");
          await runScoped(["scroll-to", ref]);
          return okAct("scroll_to", `scrolled-to:${ref}`);
        }
        case "key": {
          const keys = request.keys?.trim() || request.text?.trim();
          if (!keys) {
            throw new ComputerUseError(
              "key needs keys=… (e.g. Enter, Ctrl+C)",
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          if (!app) {
            throw new ComputerUseError(
              "key/press needs app=… or a prior focus_window/capture " +
                "(agent-desktop POLICY_DENIED without --app)",
              "COMPUTER_USE_BAD_ARGS",
            );
          }
          const combo = mapPressCombo(keys);
          await pressWithForegroundHeal(combo, app, headed);
          return okAct("key", `pressed:${combo}`);
        }
        default:
          throw new ComputerUseError(
            `unsupported action ${String(request.action)}`,
            "COMPUTER_USE_BAD_ARGS",
          );
      }
    },
    async listWindows(signal) {
      if (signal?.aborted) {
        throw new ComputerUseError("aborted", "COMPUTER_USE_BACKEND");
      }
      return listWindowsInternal();
    },
  };
}
