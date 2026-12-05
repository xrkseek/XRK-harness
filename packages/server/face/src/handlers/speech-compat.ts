/**
 * Face `speech/*` — mobile Flutter composer bridge onto Host ASR (`voice.*`).
 *
 * The phone app records with native WavRecorder and posts a 16 kHz mono PCM WAV
 * through the legacy DSH-shaped Remote methods (`speech/catalog`,
 * `speech/transcribe`, `speech/prepare`, …). This Host does not ship the Cordis
 * speech-to-text bundle; these handlers adapt that wire onto Settings → ASR
 * (SenseVoice local / OpenAI HTTP) so the composer path stays one chain:
 * grant → capture → prepare (if needed) → transcribe.
 */
import {
  inspectSenseVoiceAssets,
  probeSenseVoiceEngine,
  senseVoiceDataRoot,
  senseVoicePreparer,
  type SenseVoicePrepareState,
} from "@xrkseek/exec-voice";
import { persistSettingsDocument } from "../settings-document.js";
import {
  voicePrepare,
  voicePrepareCancel,
  voiceTranscribe,
} from "./voice.js";
import { asRecord, remoteArgs, type FaceHandler } from "./types.js";

const PROVIDER_LOCAL = "sensevoice-local";
const PROVIDER_CLOUD = "openai-compatible";

/** Composer intake: ~2 MB WAV ≈ 60 s at 16 kHz mono PCM16. */
const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
const MAX_DURATION_SECONDS = 120;

function trimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asrView(runtime: Parameters<FaceHandler>[0]): Record<string, unknown> {
  return runtime.settingsNamespaces.view("asr").value as Record<string, unknown>;
}

/** Turn the composer's dictation seat on and persist (prepare / first mic). */
async function ensureAsrEnabled(
  runtime: Parameters<FaceHandler>[0],
): Promise<void> {
  const slot = runtime.settingsNamespaces.ensure("asr");
  const user = slot.user as Record<string, unknown>;
  const view = asrView(runtime);
  if (view.enabled === true) return;
  slot.user = {
    ...user,
    enabled: true,
    engine: trimmed(user.engine) || trimmed(view.engine) || "local",
  };
  await persistSettingsDocument(runtime, runtime.settingsNamespaces);
}

function mapPreparePhase(
  prepare: SenseVoicePrepareState,
  assetsReady: boolean,
  engineOk: boolean,
): {
  phase: string
  preparation: Record<string, unknown>
} {
  if (assetsReady && engineOk && (prepare.phase === "ready" || prepare.phase === "idle")) {
    return {
      phase: "ready",
      preparation: { phase: "ready" },
    };
  }
  if (prepare.phase === "preparing") {
    return {
      phase: "downloading",
      preparation: {
        phase: "downloading",
        step: "model",
        resource: prepare.current,
        completedBytes: prepare.bytesDone,
        totalBytes: prepare.bytesTotal,
      },
    };
  }
  if (prepare.phase === "failed") {
    const code = prepare.failure?.code ?? "unknown";
    const reason =
      code === "cancelled"
        ? "unknown"
        : code === "timeout"
          ? "timeout"
          : code === "integrity"
            ? "integrity"
            : code === "storage"
              ? "storage"
              : code === "proxy"
                ? "network"
                : "network";
    return {
      phase: code === "cancelled" ? "cancelled" : "failed",
      preparation: {
        phase: code === "cancelled" ? "cancelled" : "failed",
        message: prepare.failure?.message ?? null,
        download: {
          resource: prepare.current ?? "",
          source: prepare.origin ?? "",
          reason,
          code,
        },
      },
    };
  }
  return {
    phase: "unprepared",
    preparation: { phase: "unprepared" },
  };
}

function localProvider(
  runtime: Parameters<FaceHandler>[0],
  prepare: SenseVoicePrepareState,
): Record<string, unknown> {
  const assets = inspectSenseVoiceAssets({ env: process.env });
  const engine = probeSenseVoiceEngine(process.env);
  const engineOk = Boolean(engine.supported && engine.engine);
  const mapped = mapPreparePhase(prepare, assets.ready, engineOk);
  return {
    id: PROVIDER_LOCAL,
    name: "SenseVoice (local)",
    location: "host-local",
    languages: ["auto", "zh", "en", "ja", "ko", "yue"],
    phase: mapped.phase,
    preparation: mapped.preparation,
    downloadSources: [],
  };
}

function cloudProvider(
  runtime: Parameters<FaceHandler>[0],
): Record<string, unknown> {
  const key =
    runtime.credentials.peek("voice.openai")?.trim() ||
    process.env.XRK_VOICE_OPENAI_KEY?.trim() ||
    "";
  const ready = key !== "";
  return {
    id: PROVIDER_CLOUD,
    name: "OpenAI-compatible ASR",
    location: "cloud",
    languages: ["auto"],
    phase: ready ? "ready" : "unprepared",
    preparation: {
      phase: ready ? "ready" : "unprepared",
      message: ready ? null : "Missing credential voice.openai / XRK_VOICE_OPENAI_KEY",
    },
    downloadSources: [],
  };
}

/**
 * Face `speech/catalog` — recognizers the Flutter composer can record for.
 */
export const speechCatalog: FaceHandler = async (runtime) => {
  const prepare = senseVoicePreparer({
    dataRoot: senseVoiceDataRoot(process.env),
  }).snapshot();
  const ns = asrView(runtime);
  const engine = trimmed(ns.engine) || "local";
  const providers = [localProvider(runtime, prepare), cloudProvider(runtime)];
  const providerId =
    engine === "openai" ? PROVIDER_CLOUD : PROVIDER_LOCAL;
  return {
    ok: true,
    value: {
      providers,
      selection: {
        providerId,
        language: "auto",
      },
      maxAudioBytes: MAX_AUDIO_BYTES,
      maxDurationSeconds: MAX_DURATION_SECONDS,
    },
  };
};

/**
 * Face `speech/prepare` — enable ASR + start SenseVoice download (local).
 * Returns immediately; progress lives on the next `speech/catalog`.
 */
export const speechPrepare: FaceHandler = async (runtime, rpcId, payload) => {
  await ensureAsrEnabled(runtime);
  const args = remoteArgs(payload);
  const providerId = trimmed(args.providerId) || PROVIDER_LOCAL;
  if (providerId === PROVIDER_CLOUD) {
    // Cloud needs a key, not a download.
    return { ok: true, value: null };
  }
  const slot = runtime.settingsNamespaces.ensure("asr");
  const user = slot.user as Record<string, unknown>;
  if (trimmed(user.engine) !== "local" && trimmed(asrView(runtime).engine) !== "local") {
    slot.user = { ...user, engine: "local" };
    await persistSettingsDocument(runtime, runtime.settingsNamespaces);
  }
  return voicePrepare(runtime, rpcId, payload);
};

/** Face `speech/cancelPreparation`. */
export const speechCancelPreparation: FaceHandler = async (
  runtime,
  rpcId,
  payload,
) => voicePrepareCancel(runtime, rpcId, payload);

/**
 * Face `speech/configure` — remember default recognizer (maps onto asr.engine).
 */
export const speechConfigure: FaceHandler = async (runtime, _rpcId, payload) => {
  const args = remoteArgs(payload);
  const patch = asRecord(args.patch);
  const providerId = trimmed(patch.providerId);
  if (providerId === "") return { ok: true, value: null };
  const slot = runtime.settingsNamespaces.ensure("asr");
  const user = slot.user as Record<string, unknown>;
  const engine = providerId === PROVIDER_CLOUD ? "openai" : "local";
  slot.user = { ...user, enabled: true, engine };
  await persistSettingsDocument(runtime, runtime.settingsNamespaces);
  return { ok: true, value: null };
};

/**
 * Face `speech/transcribe` — `{ request: { audioBase64, … } }` → Host STT.
 */
export const speechTranscribe: FaceHandler = async (runtime, rpcId, payload) => {
  await ensureAsrEnabled(runtime);
  const args = remoteArgs(payload);
  const request = asRecord(args.request);
  const audioBase64 = trimmed(request.audioBase64 ?? args.audioBase64 ?? args.audio);
  if (audioBase64 === "") {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "request.audioBase64 required" },
    };
  }
  const language = trimmed(request.language ?? args.language);
  const adapted = {
    args: {
      audio: audioBase64,
      mimeType: "audio/wav",
      ...(language === "" ? {} : { language }),
    },
  };
  const result = await voiceTranscribe(runtime, rpcId, adapted);
  if (!result.ok) return result;
  const value = asRecord(result.value);
  const bytes = Buffer.from(audioBase64, "base64");
  const pcm = Math.max(0, bytes.length - 44);
  const audioSeconds = pcm / 32_000;
  return {
    ok: true,
    value: {
      text: trimmed(value.text),
      audioSeconds,
      inferenceSeconds: 0,
    },
  };
};
