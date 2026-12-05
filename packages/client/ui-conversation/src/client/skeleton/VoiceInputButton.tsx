/**
 * Composer dictation seat — the button immediately left of send/stop.
 *
 * Press to record, press again to transcribe. The transcript goes in through
 * the shell's `paste`, the same path a clipboard paste takes, so reference
 * placeholders are sanitized and caret/undo behave exactly like typing.
 * Capture, decode and the 16 kHz mono WAV resample all happen in the browser
 * (`@xrkseek/exec-voice/capture`); the Host receives one clip and is the only
 * side that holds a Provider credential.
 *
 * The seat stays visible when dictation cannot run, because a device where
 * the user simply has not switched dictation on yet should show a way to fix
 * that rather than vanish. A refusal the user can act on (`voice-unavailable`
 * — mode off, no key, local engine not prepared) turns the seat into a
 * Settings entry: the first press opens the Voice card and clears the state,
 * the next press records again, so a fixed configuration takes effect without
 * a reload. Backend failures stay as a tooltip and retry in place.
 *
 * On mount the seat probes Face `voice.access` so a Host that lacks sherpa /
 * weights never looks ready. Coarse pointers never focus the composer on press
 * (that would open the soft keyboard instead of recording / setup).
 */
import { useEffect, useRef, useState, type MouseEvent } from "react";
import clsx from "clsx";
import { Tooltip } from "@xrkseek/client-ui-primitives";
import {
  dictationAvailable,
  isMicOccupiedMessage,
  startVoiceCapture,
  type VoiceCapture,
} from "@xrkseek/exec-voice/capture";
import type { ConversationKey } from "../locales.ts";
import css from "./InputBar.module.css";

/** Sub-200 ms taps are almost always a mis-click, not speech. */
const MIN_TAKE_MS = 200;

/** The Host's code for 「dictation is not configured at all」. */
const VOICE_UNAVAILABLE = "voice-unavailable";

type Phase = "idle" | "starting" | "recording" | "transcribing";

/** A refusal worth showing, and whether Settings is where it gets fixed. */
interface Refusal {
  /** The Host's own sentence: it names what to switch on. */
  readonly text: string
  /** True when pressing the seat should open Settings instead of recording. */
  readonly actionable: boolean
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The Host's structured refusal code, when the rejection carries one. */
function codeOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

/**
 * LocalHostShell already toasts native WavRecorder open failures; skip a second
 * WebView banner there. Desktop / plain browsers still toast from this seat.
 */
function shellOwnsCaptureToast(): boolean {
  return typeof window !== "undefined"
    && (window as Window & { __xrkNativeVoiceCapture?: boolean }).__xrkNativeVoiceCapture === true;
}

function coarsePointer(): boolean {
  return typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
}

export interface VoiceInputButtonProps {
  /** Session-removed lock (the bar's chrome disable state). */
  readonly locked: boolean
  /** Why the seat is locked — shown when hover cannot land on :disabled. */
  readonly lockedHint?: string
  /** Host dictation callback; absent with the session. */
  readonly transcribeVoice: ((audio: string, mimeType: string) => Promise<string>) | undefined
  /**
   * Cheap Host readiness probe (Face `voice.access`). Absent on older Hosts —
   * the seat then learns only after the first failed take.
   */
  readonly probeVoiceAccess?: () => Promise<{
    readonly ready: boolean
    readonly code?: string | null
    readonly message?: string | null
  }>
  /** Settings trip for an unconfigured Host; absent without the Settings shell. */
  readonly openVoiceSettings: (() => void) | undefined
  /** Insert the transcript at the caret (reference-placeholder-sanitized). */
  readonly paste: (text: string) => void
  /** Transient banner (mic busy / capture fail) — phone tooltips alone are invisible. */
  readonly showToast?: (text: string) => void
  /** The bar's own "keep the editor focused on mouse press" handler. */
  readonly keepFocus: (event: MouseEvent<HTMLButtonElement>) => void
  readonly t: (key: ConversationKey) => string
}

export function VoiceInputButton({
  locked, lockedHint, transcribeVoice, probeVoiceAccess, openVoiceSettings, paste, showToast, keepFocus, t,
}: VoiceInputButtonProps) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [refusal, setRefusal] = useState<Refusal | undefined>(undefined);
  const captureRef = useRef<VoiceCapture | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => () => {
    mountedRef.current = false;
    captureRef.current?.cancel();
    captureRef.current = null;
  }, []);

  // Learn Host readiness before the first press — sherpa / weights / key gaps
  // must paint as setup, not as a fake ready mic that opens the keyboard.
  // Re-probe when the tab becomes visible again (user may have fixed Settings).
  useEffect(() => {
    if (probeVoiceAccess === undefined || locked) return;
    let cancelled = false;
    const run = (): void => {
      void probeVoiceAccess().then((access) => {
        if (cancelled || !mountedRef.current) return;
        if (access.ready) {
          setRefusal(undefined);
          return;
        }
        const message = access.message?.trim() || t("input.voice.setup");
        const actionable =
          (access.code === VOICE_UNAVAILABLE || access.code === "voice-disabled" || access.code == null)
          && openVoiceSettings !== undefined;
        setRefusal({ text: message, actionable });
      }).catch(() => {
        // Older Host / transport blip: keep the seat; first take still reports.
      });
    };
    run();
    const onVis = (): void => {
      if (document.visibilityState === "visible") run();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [probeVoiceAccess, locked, openVoiceSettings, t]);

  const settle = (message: string | undefined, code?: string, toast?: boolean): void => {
    if (!mountedRef.current) return;
    // Only offer the Settings trip when there is a Settings shell to open;
    // otherwise the reason stays a tooltip rather than a dead button.
    const actionable = (code === VOICE_UNAVAILABLE || code === "voice-disabled")
      && openVoiceSettings !== undefined;
    setRefusal(message === undefined ? undefined : { text: message, actionable });
    setPhase("idle");
    if (toast === true && message !== undefined && message.trim() !== "") {
      showToast?.(message);
    }
  };

  const begin = async (): Promise<void> => {
    if (transcribeVoice === undefined) return;
    setRefusal(undefined);
    setPhase("starting");
    let capture: VoiceCapture;
    try {
      capture = await startVoiceCapture();
    } catch (error: unknown) {
      const raw = messageOf(error);
      const busy = isMicOccupiedMessage(raw);
      settle(
        busy ? t("input.voice.busy") : raw,
        codeOf(error),
        !shellOwnsCaptureToast(),
      );
      return;
    }
    if (!mountedRef.current) {
      capture.cancel();
      return;
    }
    captureRef.current = capture;
    setPhase("recording");
  };

  const finish = async (): Promise<void> => {
    const capture = captureRef.current;
    if (capture === null || transcribeVoice === undefined) return;
    captureRef.current = null;
    setPhase("transcribing");
    try {
      const clip = await capture.stop();
      if (clip.durationMs < MIN_TAKE_MS) {
        settle(t("input.voice.empty"));
        return;
      }
      const text = (await transcribeVoice(clip.audio, clip.mimeType)).trim();
      if (!mountedRef.current) return;
      if (text === "") {
        settle(t("input.voice.empty"));
        return;
      }
      paste(text);
      settle(undefined);
    } catch (error: unknown) {
      const raw = messageOf(error);
      const busy = isMicOccupiedMessage(raw);
      // Stop/transcribe failures are Host-side — shell does not toast them.
      settle(busy ? t("input.voice.busy") : raw, codeOf(error), true);
    }
  };

  const press = (): void => {
    if (phase === "recording") {
      void finish();
      return;
    }
    if (refusal?.actionable === true) {
      // One press opens Settings and clears the refusal; the next press
      // records, so a fixed configuration needs no reload to take effect.
      setRefusal(undefined);
      openVoiceSettings?.();
      return;
    }
    void begin();
  };

  const onPointerDown = (event: MouseEvent<HTMLButtonElement>): void => {
    // Setup trip / phone: never steal focus into the textarea (soft keyboard).
    if (refusal?.actionable === true || coarsePointer()) {
      event.preventDefault();
      return;
    }
    keepFocus(event);
  };

  const usable = transcribeVoice !== undefined && !locked;
  const busy = phase === "starting" || phase === "transcribing";
  const recording = phase === "recording";
  const needsSetup = refusal?.actionable === true;
  // Two gates. No session ⇒ no Host to transcribe with, so a bare skeleton
  // (tests, hostless previews) keeps its row free of a button that could never
  // do anything. And the device must be one where capture can actually work:
  // a phone on plain `http://<lan-ip>` has no `getUserMedia` at all, so the
  // seat is not drawn there rather than drawn and failing on press.
  if (transcribeVoice === undefined || !dictationAvailable()) return null;
  // The Host's own failure text is left untranslated on purpose: it names a
  // backend/mode the user fixes in Settings, and rewriting it hides that.
  const off = !usable || busy
  const label = locked && lockedHint
    ? lockedHint
    : refusal?.text
      ?? (recording
        ? t("input.voice.stop")
        : phase === "transcribing"
          ? t("input.voice.transcribing")
          : busy
            ? t("input.locked.busy")
            : t("input.voice"));
  const aria = needsSetup ? t("input.voice.setup") : label
  const icon = recording ? (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
      <rect x="3" y="3" width="10" height="10" rx="3" fill="currentColor" />
    </svg>
  ) : (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
      <rect x="5.6" y="1.6" width="4.8" height="8" rx="2.4" fill="currentColor" />
      <path
        d="M3.6 7.2a4.4 4.4 0 0 0 8.8 0M8 11.6V14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  )
  const button = (
    <button
      type="button"
      className={clsx(css.voice, recording && css.recording, needsSetup && css.needsSetup)}
      aria-label={off ? undefined : aria}
      aria-hidden={off || undefined}
      tabIndex={off ? -1 : undefined}
      aria-pressed={recording}
      aria-busy={busy}
      aria-haspopup={needsSetup ? "dialog" : undefined}
      disabled={off}
      onMouseDown={onPointerDown}
      onClick={press}
    >
      {icon}
    </button>
  )

  return (
    <Tooltip label={aria} side="top">
      {off
        ? (
          <span className={css.toolHit} tabIndex={0} role="group" aria-label={aria}>
            {button}
          </span>
        )
        : button}
    </Tooltip>
  );
}
