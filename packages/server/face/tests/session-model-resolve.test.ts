import { describe, expect, it } from "vitest";
import { createBareFaceRuntime } from "./helpers/bare-runtime.js";
import {
  pinInheritedSessionModel,
  resolveSessionModelSelection,
  stripUnsupportedEffort,
} from "../src/model-catalog.js";
import { selectSessionModel } from "../src/select-session-model.js";
import {
  predictChildModelSelection,
  stripRedundantProviderModelPrefix,
} from "../src/subagent-tools.js";

describe("resolveSessionModelSelection", () => {
  it("prefers the last request/header over Settings default and catalog", () => {
    const runtime = createBareFaceRuntime();
    const created = runtime.store.create();
    runtime.store.append(created.id, {
      type: "request/header",
      ts: 1,
      turnId: "t1",
      reason: "initial",
      header: {
        config: {
          provider: "deepseek",
          model: "deepseek-chat",
          reasoningEffort: "high",
        },
      },
    });
    runtime.settingsNamespaces.ensure("agent-default-model").user = {
      provider: "xiaomi",
      model: "mimo-v2.6-flash-free",
    };

    expect(resolveSessionModelSelection(runtime, created.id)).toEqual({
      provider: "deepseek",
      model: "deepseek-chat",
      reasoningEffort: "high",
    });
  });

  it("keeps an explicit selectModel pin over the log route", () => {
    const runtime = createBareFaceRuntime();
    const created = runtime.store.create();
    runtime.store.append(created.id, {
      type: "request/header",
      ts: 1,
      turnId: "t1",
      reason: "initial",
      header: { config: { provider: "deepseek", model: "deepseek-chat" } },
    });
    runtime.sessionModels.set(created.id, {
      provider: "openrouter",
      model: "anthropic/claude-sonnet-5",
    });

    expect(resolveSessionModelSelection(runtime, created.id)).toEqual({
      provider: "openrouter",
      model: "anthropic/claude-sonnet-5",
    });
  });
});

describe("selectSessionModel remount", () => {
  it("invalidates the session Agent when the route changes", async () => {
    const { mkdtemp, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const dir = await mkdtemp(path.join(tmpdir(), "xrk-model-remount-"));
    await writeFile(
      path.join(dir, "settings.yaml"),
      [
        "llm-pi-ai:",
        "  providers:",
        "    empty-gw:",
        "      baseURL: http://127.0.0.1:9/v1",
        "      api: openai-completions",
        "",
      ].join("\n"),
      "utf8",
    );
    const invalidated: string[] = [];
    const runtime = createBareFaceRuntime({
      productDir: dir,
      workspaceRoot: dir,
      invalidateAgent: async (sessionId) => {
        invalidated.push(sessionId);
      },
    });
    const sessionId = runtime.ensureSession("remount");
    runtime.sessionModels.set(sessionId, {
      provider: "empty-gw",
      model: "old",
    });

    const result = await selectSessionModel(runtime, {
      sessionId,
      provider: "empty-gw",
      model: "new",
    });

    expect(result.ok).toBe(true);
    expect(invalidated).toEqual([sessionId]);
  });
});

describe("selectSessionModel reasoning effort", () => {
  it("rejects an undeclared effort without pinning or persisting it", async () => {
    const runtime = createBareFaceRuntime();
    const created = runtime.store.create();

    const result = await selectSessionModel(runtime, {
      sessionId: created.id,
      provider: "deepseek",
      model: "deepseek-flash",
      reasoningEffort: "ultra",
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("effort-unsupported");
    expect(result.error.message).toBe(
      'effort "ultra" is not supported by deepseek/deepseek-flash',
    );
    expect(result.error.details).toEqual({
      provider: "deepseek",
      model: "deepseek-flash",
      effort: "ultra",
      legal: ["off", "low", "high", "max"],
    });
    expect(runtime.sessionModels.has(created.id)).toBe(false);
  });

  it("lets a declared effort through the gate (later failures are not effort errors)", async () => {
    const runtime = createBareFaceRuntime();
    const created = runtime.store.create();

    const result = await selectSessionModel(runtime, {
      sessionId: created.id,
      provider: "deepseek",
      model: "deepseek-flash",
      reasoningEffort: "max",
    });

    if (!result.ok) {
      expect(result.error.code).not.toBe("effort-unsupported");
    }
  });
});

describe("stripUnsupportedEffort / inherit", () => {
  it("drops an effort the model does not advertise", () => {
    const runtime = createBareFaceRuntime();
    expect(
      stripUnsupportedEffort(runtime, {
        provider: "deepseek",
        model: "deepseek-flash",
        reasoningEffort: "ultra",
      }),
    ).toEqual({ provider: "deepseek", model: "deepseek-flash" });
  });

  it("keeps a declared effort on models that advertise it", () => {
    const runtime = createBareFaceRuntime();
    expect(
      stripUnsupportedEffort(runtime, {
        provider: "deepseek",
        model: "deepseek-flash",
        reasoningEffort: "max",
      }),
    ).toEqual({
      provider: "deepseek",
      model: "deepseek-flash",
      reasoningEffort: "max",
    });
  });

  it("pinInheritedSessionModel strips unsupported parent effort", () => {
    const runtime = createBareFaceRuntime();
    const parent = runtime.store.create().id;
    const child = runtime.store.create().id;
    runtime.sessionModels.set(parent, {
      provider: "deepseek",
      model: "deepseek-flash",
      reasoningEffort: "ultra",
    });
    pinInheritedSessionModel(runtime, parent, child);
    expect(runtime.sessionModels.get(child)).toEqual({
      provider: "deepseek",
      model: "deepseek-flash",
    });
  });

  it("predictChildModelSelection strips inherited unsupported effort", () => {
    const runtime = createBareFaceRuntime();
    const parent = runtime.ensureSession("parent-effort");
    runtime.sessionModels.set(parent, {
      provider: "deepseek",
      model: "deepseek-flash",
      reasoningEffort: "ultra",
    });
    const predicted = predictChildModelSelection(runtime, parent, {});
    expect(predicted).toEqual({
      provider: "deepseek",
      model: "deepseek-flash",
    });
  });

  it("predictChildModelSelection keeps an explicit unsupported effort for the hard gate", () => {
    const runtime = createBareFaceRuntime();
    const parent = runtime.ensureSession("parent-effort-explicit");
    runtime.sessionModels.set(parent, {
      provider: "deepseek",
      model: "deepseek-flash",
    });
    const predicted = predictChildModelSelection(runtime, parent, {
      reasoningEffort: "ultra",
    });
    expect(predicted.reasoningEffort).toBe("ultra");
  });
});

describe("stripRedundantProviderModelPrefix", () => {
  it("strips provider/ when the model field repeats the resolved provider", () => {
    // Live miss: model="commandcode/stealth/glyph-cluster:free" under provider commandcode.
    expect(
      stripRedundantProviderModelPrefix(
        "commandcode",
        "commandcode/stealth/glyph-cluster:free",
      ),
    ).toBe("stealth/glyph-cluster:free");
  });

  it("keeps slashful model ids that are not a provider prefix", () => {
    expect(
      stripRedundantProviderModelPrefix(
        "commandcode",
        "deepseek/deepseek-v4.1-flash",
      ),
    ).toBe("deepseek/deepseek-v4.1-flash");
  });

  it("predictChildModelSelection applies the strip against the parent provider", () => {
    const runtime = createBareFaceRuntime();
    const parent = runtime.ensureSession("parent-slash-model");
    runtime.sessionModels.set(parent, {
      provider: "commandcode",
      model: "deepseek/deepseek-v4.1-flash",
    });
    const predicted = predictChildModelSelection(runtime, parent, {
      model: "commandcode/stealth/glyph-cluster:free",
    });
    expect(predicted).toEqual({
      provider: "commandcode",
      model: "stealth/glyph-cluster:free",
    });
  });
});
