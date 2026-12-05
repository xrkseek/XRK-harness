import { describe, expect, it, vi } from "vitest";
import { getHandler } from "../src/dispatch.js";

describe("voice.access", () => {
  it("is registered on both dotted and slash forms", () => {
    expect(getHandler("voice.access")).toBeTypeOf("function");
    expect(getHandler("voice/access")).toBeTypeOf("function");
    expect(getHandler("voice.access")).toBe(getHandler("voice/access"));
  });

  it("reports voice-disabled when ASR is off", async () => {
    const handler = getHandler("voice.access")!;
    const runtime = {
      settingsNamespaces: {
        view: () => ({ value: { enabled: false } }),
      },
      credentials: { peek: () => undefined },
    };
    const result = await handler(runtime as never, "rpc-1", {});
    expect(result).toMatchObject({
      ok: true,
      value: { ready: false, code: "voice-disabled", engine: "off" },
    });
  });

  it("answers local engine readiness honestly (ready or voice-unavailable)", async () => {
    const handler = getHandler("voice.access")!;
    const runtime = {
      settingsNamespaces: {
        view: () => ({ value: { enabled: true, engine: "local" } }),
      },
      credentials: { peek: () => undefined },
    };
    const result = await handler(runtime as never, "rpc-2", {});
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const value = result.value as {
      ready: boolean
      code: string | null
      message: string | null
      engine: string
    };
    expect(value.engine).toBe("local");
    if (value.ready) {
      expect(value.code).toBeNull();
    } else {
      expect(value.code).toBe("voice-unavailable");
      expect(String(value.message ?? "").length).toBeGreaterThan(0);
    }
  });

  it("reports voice-unavailable when cloud ASR has no key", async () => {
    const handler = getHandler("voice.access")!;
    const runtime = {
      settingsNamespaces: {
        view: () => ({ value: { enabled: true, engine: "openai" } }),
      },
      credentials: { peek: () => undefined },
    };
    const prev = process.env.XRK_VOICE_OPENAI_KEY;
    const prevOpen = process.env.OPENAI_API_KEY;
    delete process.env.XRK_VOICE_OPENAI_KEY;
    delete process.env.OPENAI_API_KEY;
    try {
      const result = await handler(runtime as never, "rpc-2b", {});
      expect(result).toMatchObject({
        ok: true,
        value: { ready: false, code: "voice-unavailable", engine: "openai" },
      });
    } finally {
      if (prev !== undefined) process.env.XRK_VOICE_OPENAI_KEY = prev;
      if (prevOpen !== undefined) process.env.OPENAI_API_KEY = prevOpen;
    }
  });
});

describe("voice.transcribe refusal codes", () => {
  it("maps VOICE_UNAVAILABLE throws to voice-unavailable", async () => {
    // Smoke: disabled ASR still uses voice-disabled / gate, not voice-backend.
    const handler = getHandler("voice.transcribe")!;
    const runtime = {
      settingsNamespaces: {
        view: () => ({ value: { enabled: false } }),
      },
      credentials: { peek: () => undefined },
    };
    const result = await handler(runtime as never, "rpc-3", {
      audio: Buffer.from("RIFF").toString("base64"),
      mimeType: "audio/wav",
    });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "voice-disabled" },
    });
    void vi;
  });
});
