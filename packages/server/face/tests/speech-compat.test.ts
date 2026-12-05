import { describe, expect, it } from "vitest";
import { getHandler } from "../src/dispatch.js";

describe("speech/* mobile bridge", () => {
  it("registers catalog / prepare / transcribe", () => {
    expect(getHandler("speech/catalog")).toBeTypeOf("function");
    expect(getHandler("speech/prepare")).toBeTypeOf("function");
    expect(getHandler("speech/transcribe")).toBeTypeOf("function");
    expect(getHandler("speech/cancelPreparation")).toBeTypeOf("function");
    expect(getHandler("speech/configure")).toBeTypeOf("function");
  });

  it("catalog lists a host-local SenseVoice provider", async () => {
    const handler = getHandler("speech/catalog")!;
    const runtime = {
      settingsNamespaces: {
        view: () => ({ value: { enabled: false, engine: "local" } }),
        ensure: () => ({ user: {} }),
      },
      credentials: { peek: () => undefined },
    };
    const result = await handler(runtime as never, "rpc-1", {});
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const value = result.value as {
      providers: Array<{ id: string; location: string }>
      selection: { providerId: string }
    };
    expect(value.selection.providerId).toBe("sensevoice-local");
    expect(value.providers.some((p) => p.id === "sensevoice-local" && p.location === "host-local")).toBe(
      true,
    );
  });

  it("transcribe refuses empty audioBase64", async () => {
    const handler = getHandler("speech/transcribe")!;
    const runtime = {
      settingsNamespaces: {
        view: () => ({ value: { enabled: true, engine: "local" } }),
        ensure: () => ({ user: { enabled: true, engine: "local" } }),
      },
      credentials: { peek: () => undefined },
    };
    const result = await handler(runtime as never, "rpc-2", {
      args: { request: { audioBase64: "" } },
    });
    expect(result.ok).toBe(false);
  });
});
