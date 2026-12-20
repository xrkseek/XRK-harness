import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemorySessionStore } from "@xrkseek/core-session";
import {
  createMemorySecretStore,
  loadSlotFromSecretStore,
} from "@xrkseek/secrets";
import { createFaceRuntime } from "../src/runtime.js";
import { dispatchFaceMethod } from "../src/dispatch.js";
import {
  effectiveHostApiKey,
  hydrateCredentialsFromSecretStore,
  listCredentialSlots,
} from "../src/settings-credentials.js";
import type { FaceDrain } from "../src/context.js";

function drain(): FaceDrain {
  return {
    wake() {},
    async cancel() {},
    isActive() {
      return false;
    },
  };
}

function runtime(opts?: {
  bootstrapApiKey?: string;
  hostPublic?: boolean;
  productDir?: string;
  settingsDocumentPath?: string;
  openNativePath?: (target: string) => Promise<void>;
  plugins?: Parameters<typeof createFaceRuntime>[0]["plugins"];
  syncMcpServers?: Parameters<typeof createFaceRuntime>[0]["syncMcpServers"];
  secretStore?: Parameters<typeof createFaceRuntime>[0]["secretStore"];
}) {
  const store = createMemorySessionStore();
  const root = opts?.productDir ?? path.join(tmpdir(), `xrk-face-test-${Date.now()}-${Math.random()}`);
  return createFaceRuntime({
    store,
    workspaceRoot: root,
    productDir: root,
    drain: drain(),
    resolveAgent: async () => {
      throw new Error("unused");
    },
    ...(opts?.productDir !== undefined ? { productDir: opts.productDir } : {}),
    ...(opts?.syncMcpServers !== undefined
      ? { syncMcpServers: opts.syncMcpServers }
      : {}),
    ...(opts?.settingsDocumentPath !== undefined
      ? { settingsDocumentPath: opts.settingsDocumentPath }
      : {}),
    ...(opts?.openNativePath !== undefined
      ? { openNativePath: opts.openNativePath }
      : {}),
    ...(opts?.bootstrapApiKey !== undefined
      ? { bootstrapApiKey: opts.bootstrapApiKey }
      : {}),
    ...(opts?.plugins !== undefined ? { plugins: opts.plugins } : {}),
    ...(opts?.secretStore !== undefined ? { secretStore: opts.secretStore } : {}),
    ...(opts?.settingsDocumentPath !== undefined
      ? { settingsDocumentPath: opts.settingsDocumentPath }
      : {}),
    ...(opts?.hostPublic
      ? {
          hostPublic: {
            host: "127.0.0.1",
            port: 8787,
            workspaceRoot: process.cwd(),
            preset: "minimal",
            corsOrigin: "*",
            rateLimitPerMinute: 120,
            webDistConfigured: false,
          },
        }
      : {}),
  });
}

describe("Face settings U2", () => {
  it("agent-presets default persists to settings.yaml and list reflects it", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "xrk-agent-preset-"));
    const rt = runtime({ productDir: dir, hostPublic: true });
    const listBefore = await dispatchFaceMethod(rt, "agentPreset.list", "l0", {});
    expect(listBefore.result.ok).toBe(true);
    if (!listBefore.result.ok) return;
    expect(
      (listBefore.result.value as { presets: { id: string; isDefault: boolean }[] })
        .presets.find((p) => p.id === "harness")?.isDefault,
    ).toBe(true);

    const upd = await dispatchFaceMethod(rt, "settings.update", "u0", {
      ns: "agent-presets",
      patch: { default: "minimal" },
    });
    expect(upd.result.ok).toBe(true);

    const yaml = await readFile(path.join(dir, "settings.yaml"), "utf8");
    expect(yaml).toContain("default: minimal");

    const listAfter = await dispatchFaceMethod(rt, "agentPreset.list", "l1", {});
    expect(listAfter.result.ok).toBe(true);
    if (!listAfter.result.ok) return;
    const presets = (listAfter.result.value as {
      presets: { id: string; isDefault: boolean }[];
    }).presets;
    expect(presets.map((p) => p.id)).toEqual([
      "minimal",
      "shell",
      "frugal",
      "shallow",
      "harness",
      "im",
      "qichuang",
    ]);
    expect(presets.find((p) => p.id === "im")).toMatchObject({
      workspaceLocked: true,
    });
    expect(presets.find((p) => p.id === "qichuang")).toMatchObject({
      workspaceLocked: true,
    });
    expect(presets.find((p) => p.id === "minimal")?.isDefault).toBe(true);
    expect(presets.find((p) => p.id === "harness")?.isDefault).toBe(false);

    const frugal = await dispatchFaceMethod(rt, "settings.update", "u1", {
      ns: "agent-presets",
      patch: { default: "frugal" },
    });
    expect(frugal.result.ok).toBe(true);
    const listFrugal = await dispatchFaceMethod(rt, "agentPreset.list", "l2", {});
    expect(listFrugal.result.ok).toBe(true);
    if (!listFrugal.result.ok) return;
    expect(
      (listFrugal.result.value as { presets: { id: string; isDefault: boolean }[] })
        .presets.find((p) => p.id === "frugal")?.isDefault,
    ).toBe(true);
  });

  it("get returns ui · host · llm scopes; set ui only", async () => {
    const rt = runtime({ hostPublic: true });
    const all = await dispatchFaceMethod(rt, "settings.get", "g1", {});
    expect(all.result.ok).toBe(true);
    if (all.result.ok) {
      const v = all.result.value as {
        scopes: { id: string; writable: boolean }[];
        values: {
          ui: { theme: string; locale: string };
          host: { port: number } | null;
        };
      };
      expect(v.scopes.map((s) => s.id).sort()).toEqual(["host", "llm", "ui"]);
      expect(v.scopes.find((s) => s.id === "ui")?.writable).toBe(true);
      expect(v.scopes.find((s) => s.id === "host")?.writable).toBe(false);
      expect(v.values.ui.theme).toBe("system");
      expect(v.values.host?.port).toBe(8787);
    }

    const setUi = await dispatchFaceMethod(rt, "settings.set", "s1", {
      scope: "ui",
      patch: { theme: "dark", locale: "zh-CN" },
    });
    expect(setUi.result.ok).toBe(true);
    if (setUi.result.ok) {
      expect(setUi.result.value).toMatchObject({
        scope: "ui",
        values: { theme: "dark", locale: "zh" },
      });
    }

    const scoped = await dispatchFaceMethod(rt, "settings.get", "g2", {
      scope: "ui",
    });
    expect(scoped.result.ok).toBe(true);
    if (scoped.result.ok) {
      const v = scoped.result.value as {
        values: { ui: { theme: string; locale: string } };
      };
      expect(v.values.ui).toEqual({ theme: "dark", locale: "zh" });
    }

    const described = await dispatchFaceMethod(rt, "settings.describe", "d0", {});
    expect(described.result.ok).toBe(true);
    if (described.result.ok) {
      const themeNs = (
        described.result.value as {
          namespaces: { ns: string; value: Record<string, unknown> }[];
        }
      ).namespaces.find((n) => n.ns === "ui-theme");
      const localeNs = (
        described.result.value as {
          namespaces: { ns: string; value: Record<string, unknown> }[];
        }
      ).namespaces.find((n) => n.ns === "locale");
      expect(themeNs?.value).toMatchObject({ preference: "dark" });
      expect(localeNs?.value).toMatchObject({ preference: "zh" });
    }

    const badTheme = await dispatchFaceMethod(rt, "settings.set", "s2", {
      scope: "ui",
      patch: { theme: "neon" },
    });
    expect(badTheme.result.ok).toBe(false);
    if (!badTheme.result.ok) {
      expect(badTheme.result.error.code).toBe("settings-rejected");
    }

    const readonlyHost = await dispatchFaceMethod(rt, "settings.set", "s3", {
      scope: "host",
      patch: { port: 1 },
    });
    expect(readonlyHost.result.ok).toBe(false);
    if (!readonlyHost.result.ok) {
      expect(readonlyHost.result.error.code).toBe("settings-rejected");
    }
  });

  it("DSH describe/mutate supports ui-onboarding welcome ack", async () => {
    const rt = runtime({ hostPublic: true });
    const desc = await dispatchFaceMethod(rt, "settings.describe", "d1", {});
    expect(desc.result.ok).toBe(true);
    if (!desc.result.ok) return;
    const v = desc.result.value as {
      writable: boolean;
      namespaces: { ns: string; value: unknown }[];
    };
    expect(v.writable).toBe(true);
    expect(
      (desc.result.value as { hasDocument: boolean }).hasDocument,
    ).toBe(true);
    expect(v.namespaces.some((n) => n.ns === "ui-onboarding")).toBe(true);
    expect(v.namespaces.some((n) => n.ns === "locale")).toBe(true);
    expect(v.namespaces.some((n) => n.ns === "ui-theme")).toBe(true);
    // product namespaces are emitted exactly once (no duplicate rows)
    const seen = new Set<string>();
    for (const n of v.namespaces) {
      expect(seen.has(n.ns)).toBe(false);
      seen.add(n.ns);
    }
    const themeNs = v.namespaces.find((n) => n.ns === "ui-theme") as {
      ns: string;
      value: { preference: string; fontSize: number };
      schema: { uid: number; refs: Record<string, { type: string; dict?: Record<string, number> }> };
    };
    expect(themeNs.value).toEqual({ preference: "system", fontSize: 14 });
    expect(themeNs.schema.refs["5"]?.dict).toMatchObject({
      preference: 4,
      fontSize: 6,
    });
    expect(v.namespaces.some((n) => n.ns === "permission")).toBe(true);
    expect(v.namespaces.some((n) => n.ns === "llm-deepseek")).toBe(true);
    expect(v.namespaces.some((n) => n.ns === "agent-presets")).toBe(true);
    expect(v.namespaces.some((n) => n.ns === "mcp")).toBe(true);
    expect(v.namespaces.some((n) => n.ns === "session-telemetry")).toBe(true);
    const tel = v.namespaces.find((n) => n.ns === "session-telemetry") as {
      ns: string;
      value: { mode: string };
      applies: string;
    };
    expect(tel.value.mode).toBe("off");
    expect(tel.applies).toBe("restart");
    expect(v.namespaces.some((n) => n.ns === "sandbox")).toBe(true);
    const sandbox = v.namespaces.find((n) => n.ns === "sandbox") as {
      ns: string;
      value: { backend: string; dockerNetwork: string; windowsMode: string };
      applies: string;
    };
    expect(sandbox.value.backend).toBe("workspace");
    expect(sandbox.value.dockerNetwork).toBe("none");
    expect(sandbox.value.windowsMode).toBe("workspace-write");
    expect(sandbox.applies).toBe("live");
    expect(v.namespaces.some((n) => n.ns === "computer-use")).toBe(true);
    const computerUse = v.namespaces.find((n) => n.ns === "computer-use") as {
      ns: string;
      value: { mode: string };
      applies: string;
    };
    // Product default is agent-desktop (ready out of the box); turn off from
    // the Plugins / Computer use card when a headless Host should stay quiet.
    expect(computerUse.value.mode).toBe("agent-desktop");
    expect(computerUse.applies).toBe("live");
    expect(v.namespaces.some((n) => n.ns === "cron")).toBe(true);
    const cron = v.namespaces.find((n) => n.ns === "cron") as {
      ns: string;
      value: { enabled: boolean };
      applies: string;
    };
    expect(cron.value.enabled).toBe(true);
    expect(cron.applies).toBe("live");
    expect(v.namespaces.some((n) => n.ns === "browser")).toBe(true);
    const browser = v.namespaces.find((n) => n.ns === "browser") as {
      ns: string;
      value: { mode: string; cdpUrl: string };
      applies: string;
    };
    expect(browser.value.mode).toBe("agent-browser");
    expect(browser.value.cdpUrl).toBe("");
    // Headed is on by default: watching the page is the usable Desktop path.
    expect(browser.value.headed).toBe(true);
    expect(browser.value.executablePath).toBe("");
    expect(browser.applies).toBe("live");
    expect(v.namespaces.some((n) => n.ns === "voice")).toBe(false);
    const asr = v.namespaces.find((n) => n.ns === "asr") as {
      ns: string;
      value: { enabled: boolean; engine: string };
      applies: string;
    };
    expect(asr.value.enabled).toBe(false);
    expect(asr.value.engine).toBe("local");
    expect(asr.applies).toBe("live");
    const tts = v.namespaces.find((n) => n.ns === "tts") as {
      ns: string;
      value: { enabled: boolean; engine: string };
      applies: string;
    };
    expect(tts.value.enabled).toBe(false);
    expect(tts.value.engine).toBe("edge");
    expect(tts.applies).toBe("live");
    expect(v.namespaces.some((n) => n.ns === "image-gen")).toBe(true);
    const imageGen = v.namespaces.find((n) => n.ns === "image-gen") as {
      ns: string;
      value: { mode: string };
      applies: string;
    };
    expect(imageGen.value.mode).toBe("off");
    expect(imageGen.applies).toBe("live");
    expect(v.namespaces.some((n) => n.ns === "video-gen")).toBe(true);
    const videoGen = v.namespaces.find((n) => n.ns === "video-gen") as {
      ns: string;
      value: { mode: string };
      applies: string;
    };
    expect(videoGen.value.mode).toBe("off");
    expect(videoGen.applies).toBe("live");
    expect(v.namespaces.some((n) => n.ns === "video-analyze")).toBe(true);
    const videoAnalyze = v.namespaces.find((n) => n.ns === "video-analyze") as {
      ns: string;
      value: { mode: string };
      applies: string;
    };
    expect(videoAnalyze.value.mode).toBe("off");
    expect(videoAnalyze.applies).toBe("live");
    expect(v.namespaces.some((n) => n.ns === "curated-memory")).toBe(true);
    const curatedMemory = v.namespaces.find((n) => n.ns === "curated-memory") as {
      ns: string;
      value: {
        enabled: boolean;
        phase2Llm: boolean;
        memoryLimit: number;
        userLimit: number;
      };
      applies: string;
    };
    expect(curatedMemory.value.enabled).toBe(true);
    expect(curatedMemory.value.phase2Llm).toBe(false);
    expect(curatedMemory.value.memoryLimit).toBe(2200);
    // 1375 must stay schema-valid (step 25); step 100 hid the Plugins card.
    expect(curatedMemory.value.userLimit).toBe(1375);
    expect(curatedMemory.applies).toBe("live");
    expect(v.namespaces.some((n) => n.ns === "a2a-inbound")).toBe(true);
    const a2aInbound = v.namespaces.find((n) => n.ns === "a2a-inbound") as {
      ns: string;
      value: { enabled: boolean; sessionId: string; timeoutMs: number };
      applies: string;
    };
    expect(a2aInbound.value.enabled).toBe(false);
    expect(a2aInbound.value.sessionId).toBe("");
    expect(a2aInbound.value.timeoutMs).toBe(0);
    expect(a2aInbound.applies).toBe("live");
    expect(v.namespaces.some((n) => n.ns === "auto-review")).toBe(true);
    const autoReview = v.namespaces.find((n) => n.ns === "auto-review") as {
      ns: string;
      value: { classifierUrl: string };
      applies: string;
    };
    expect(autoReview.value.classifierUrl).toBe("");
    expect(autoReview.applies).toBe("live");
    expect(v.namespaces.some((n) => n.ns === "memory-embed")).toBe(true);
    const memoryEmbed = v.namespaces.find((n) => n.ns === "memory-embed") as {
      ns: string;
      value: {
        url: string;
        collection: string;
        embeddingsUrl: string;
        embeddingsModel: string;
      };
      applies: string;
    };
    expect(memoryEmbed.value).toEqual({
      url: "",
      collection: "",
      embeddingsUrl: "",
      embeddingsModel: "",
    });
    expect(memoryEmbed.applies).toBe("live");
    expect(v.namespaces.some((n) => n.ns === "external-agent")).toBe(true);
    const externalAgent = v.namespaces.find((n) => n.ns === "external-agent") as {
      ns: string;
      value: { acpAgent: string; codexAppServer: string; claudeCode: string };
      applies: string;
    };
    expect(externalAgent.value).toEqual({
      acpAgent: "",
      codexAppServer: "",
      claudeCode: "",
    });
    expect(externalAgent.applies).toBe("live");
    expect(v.namespaces.some((n) => n.ns === "ssh-remote")).toBe(false);
    expect(v.namespaces.some((n) => n.ns === "git-attribution")).toBe(true);
    const gitAttribution = v.namespaces.find((n) => n.ns === "git-attribution") as {
      ns: string;
      value: { enabled: boolean };
      applies: string;
    };
    expect(gitAttribution.value.enabled).toBe(true);
    expect(gitAttribution.applies).toBe("live");

    const permission = v.namespaces.find((n) => n.ns === "permission") as {
      ns: string;
      value: { defaultPreset: string };
      schema: { uid: number; refs: Record<string, { type: string }> };
    };
    expect(permission.value.defaultPreset).toBe("workspace-write");
    expect(Array.isArray((permission.value as { extraWritableRoots?: unknown }).extraWritableRoots)).toBe(true);
    expect(
      ((permission.value as { extraWritableRoots: string[] }).extraWritableRoots).length,
    ).toBeGreaterThan(0);
    expect(permission.schema.uid).toBe(8);
    expect(permission.schema.refs["8"]?.type).toBe("object");

    const locale = (
      desc.result.value as {
        namespaces: { ns: string; schema: { uid: number } }[];
      }
    ).namespaces.find((n) => n.ns === "locale");
    expect(locale?.schema.uid).toBe(4);

    const mut = await dispatchFaceMethod(rt, "settings.mutate", "d2", {
      ns: "ui-onboarding",
      ops: [
        {
          op: "set",
          path: ["welcomeNoticeVersion"],
          value: "2026-08-17.xrk1",
        },
      ],
    });
    expect(mut.result.ok).toBe(true);
    if (!mut.result.ok) return;
    expect(mut.result.value).toMatchObject({
      ns: "ui-onboarding",
      value: { welcomeNoticeVersion: "2026-08-17.xrk1" },
    });

    const again = await dispatchFaceMethod(rt, "settings.describe", "d3", {});
    expect(again.result.ok).toBe(true);
    if (!again.result.ok) return;
    const ns = (
      again.result.value as {
        namespaces: { ns: string; value: Record<string, unknown> }[];
      }
    ).namespaces.find((n) => n.ns === "ui-onboarding");
    expect(ns?.value.welcomeNoticeVersion).toBe("2026-08-17.xrk1");
  });

  it("ui-theme describe includes default fontSize; mutate persists it", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "xrk-font-size-"));
    const rt = runtime({ productDir: dir, hostPublic: true });
    const desc = await dispatchFaceMethod(rt, "settings.describe", "fs0", {});
    expect(desc.result.ok).toBe(true);
    if (!desc.result.ok) return;
    const theme0 = (
      desc.result.value as {
        namespaces: { ns: string; value: Record<string, unknown> }[];
      }
    ).namespaces.find((n) => n.ns === "ui-theme");
    expect(theme0?.value).toMatchObject({ preference: "system", fontSize: 14 });

    const mut = await dispatchFaceMethod(rt, "settings.mutate", "fs1", {
      ns: "ui-theme",
      ops: [{ op: "set", path: ["fontSize"], value: 16 }],
    });
    expect(mut.result.ok).toBe(true);
    if (!mut.result.ok) return;
    expect(mut.result.value).toMatchObject({
      ns: "ui-theme",
      value: { preference: "system", fontSize: 16 },
    });

    const again = await dispatchFaceMethod(rt, "settings.describe", "fs2", {});
    expect(again.result.ok).toBe(true);
    if (!again.result.ok) return;
    const theme1 = (
      again.result.value as {
        namespaces: { ns: string; value: Record<string, unknown> }[];
      }
    ).namespaces.find((n) => n.ns === "ui-theme");
    expect(theme1?.value).toMatchObject({ preference: "system", fontSize: 16 });

    const bad = await dispatchFaceMethod(rt, "settings.mutate", "fs3", {
      ns: "ui-theme",
      ops: [{ op: "set", path: ["fontSize"], value: 99 }],
    });
    expect(bad.result.ok).toBe(false);
  });

  it("ui-theme preference light applies live to runtime.uiSettings", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "xrk-theme-live-"));
    const rt = runtime({ productDir: dir, hostPublic: true });
    await dispatchFaceMethod(rt, "settings.describe", "tl0", {});
    expect(rt.uiSettings.theme).toBe("system");

    const mut = await dispatchFaceMethod(rt, "settings.mutate", "tl1", {
      ns: "ui-theme",
      ops: [{ op: "set", path: ["preference"], value: "light" }],
    });
    expect(mut.result.ok).toBe(true);
    if (!mut.result.ok) return;
    expect(mut.result.value).toMatchObject({
      ns: "ui-theme",
      applies: "live",
      value: { preference: "light" },
    });
    expect(rt.uiSettings.theme).toBe("light");
  });

  it("ui-presence mutate accepts extra body shapes", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "xrk-presence-shape-"));
    const rt = runtime({ productDir: dir, hostPublic: true });
    await dispatchFaceMethod(rt, "settings.describe", "ps0", {});
    const mut = await dispatchFaceMethod(rt, "settings.mutate", "ps1", {
      ns: "ui-presence",
      ops: [{ op: "set", path: ["shape"], value: "squircle" }],
    });
    expect(mut.result.ok).toBe(true);
    if (!mut.result.ok) return;
    expect(mut.result.value).toMatchObject({
      ns: "ui-presence",
      value: { shape: "squircle", color: "cream", kit: "none" },
    });
  });

  it("ui-conversation mutate accepts transcriptView and rewrites compact", async () => {
    const rt = runtime();
    await dispatchFaceMethod(rt, "settings.describe", "ucd", {});
    const mut = await dispatchFaceMethod(rt, "settings.mutate", "ucm", {
      ns: "ui-conversation",
      ops: [{ op: "set", path: ["transcriptView"], value: "verbose" }],
    });
    expect(mut.result.ok).toBe(true);
    if (!mut.result.ok) return;
    expect(mut.result.value).toMatchObject({
      ns: "ui-conversation",
      value: { transcriptView: "verbose" },
    });

    const compact = await dispatchFaceMethod(rt, "settings.mutate", "ucc", {
      ns: "ui-conversation",
      ops: [{ op: "set", path: ["transcriptView"], value: "compact" }],
    });
    expect(compact.result.ok).toBe(true);
    if (!compact.result.ok) return;
    expect(compact.result.value).toMatchObject({
      ns: "ui-conversation",
      value: { transcriptView: "standard" },
    });
  });

  it("workspace-inject mutate drops invalid extraStandingRoots", async () => {
    const rt = runtime();
    await dispatchFaceMethod(rt, "settings.describe", "wid", {});
    const mut = await dispatchFaceMethod(rt, "settings.mutate", "wim", {
      ns: "workspace-inject",
      ops: [
        {
          op: "set",
          path: ["extraStandingRoots"],
          value: [
            { scope: "workspace", path: ".xrkk" },
            { scope: "workspace", path: "../evil" },
            { scope: "home", path: "Documents/team" },
            { scope: "workspace", path: "C:\\\\Windows" },
          ],
        },
      ],
    });
    expect(mut.result.ok).toBe(true);
    if (!mut.result.ok) return;
    expect(mut.result.value).toMatchObject({
      ns: "workspace-inject",
      value: {
        extraStandingRoots: [
          { scope: "workspace", path: ".xrkk" },
          { scope: "home", path: "Documents/team" },
        ],
      },
    });
  });

  it("permission mutate keeps schemastery envelope; rejects unknown preset", async () => {
    const rt = runtime();
    await dispatchFaceMethod(rt, "settings.describe", "pd", {});
    const mut = await dispatchFaceMethod(rt, "settings.mutate", "pm", {
      ns: "permission",
      ops: [
        {
          op: "set",
          path: ["defaultPreset"],
          value: "workspace-write",
        },
      ],
    });
    expect(mut.result.ok).toBe(true);
    if (!mut.result.ok) return;
    expect(mut.result.value).toMatchObject({
      ns: "permission",
      value: { defaultPreset: "workspace-write" },
      schema: { uid: 8 },
    });
    // Mutating only defaultPreset must keep schema-base extraWritableRoots
    // (product home) — old settings.yaml without that key still backfills.
    const roots = (mut.result.value as { value: { extraWritableRoots?: string[] } })
      .value.extraWritableRoots;
    expect(Array.isArray(roots)).toBe(true);
    expect(roots!.length).toBeGreaterThan(0);

    const bad = await dispatchFaceMethod(rt, "settings.mutate", "pb", {
      ns: "permission",
      ops: [{ op: "set", path: ["defaultPreset"], value: "yolo" }],
    });
    expect(bad.result.ok).toBe(false);
    if (!bad.result.ok) {
      expect(bad.result.error.code).toBe("settings-rejected");
    }

    // Auto is a valid Settings default (Host keeps registerAuto live).
    const autoAsDefault = await dispatchFaceMethod(rt, "settings.mutate", "pa", {
      ns: "permission",
      ops: [{ op: "set", path: ["defaultPreset"], value: "auto" }],
    });
    expect(autoAsDefault.result.ok).toBe(true);
    if (autoAsDefault.result.ok) {
      expect(autoAsDefault.result.value).toMatchObject({
        ns: "permission",
        value: { defaultPreset: "auto" },
      });
    }
  });

  it("old settings.yaml with only defaultPreset still backfills extraWritableRoots", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "xrk-perm-roots-"));
    await writeFile(
      path.join(dir, "settings.yaml"),
      ["permission:", "  defaultPreset: read-only", ""].join("\n"),
      "utf8",
    );
    const rt = runtime({ productDir: dir });
    const desc = await dispatchFaceMethod(rt, "settings.describe", "pr0", {});
    expect(desc.result.ok).toBe(true);
    if (!desc.result.ok) return;
    const permission = (
      desc.result.value as {
        namespaces: {
          ns: string;
          value: { defaultPreset: string; extraWritableRoots?: string[] };
        }[];
      }
    ).namespaces.find((n) => n.ns === "permission");
    expect(permission?.value.defaultPreset).toBe("read-only");
    expect(Array.isArray(permission?.value.extraWritableRoots)).toBe(true);
    expect(permission!.value.extraWritableRoots!.length).toBeGreaterThan(0);
  });

  it("permission Settings schema enumerates configured presets including auto", async () => {
    const rt = runtime();
    // Settings always advertises Auto; Session Access / `/permission` still
    // gates the live Auto option on Guardian `registerAuto`.
    rt.permissionAuto.registerAuto(() => {});
    const desc = await dispatchFaceMethod(rt, "settings.describe", "ps", {});
    expect(desc.result.ok).toBe(true);
    if (!desc.result.ok) return;
    const permission = (
      desc.result.value as {
        namespaces: {
          ns: string;
          value: { defaultPreset: string };
          schema: {
            uid: number;
            refs: Record<string, { type?: string; value?: string; list?: number[] }>;
          };
        }[];
      }
    ).namespaces.find((n) => n.ns === "permission");
    expect(permission).toBeDefined();
    if (!permission) return;
    expect(permission.value.defaultPreset).toBe("workspace-write");
    const refs = permission.schema.refs;
    const union = refs["5"];
    expect(union?.type).toBe("union");
    const constValues = (union?.list ?? [])
      .map((id) => refs[String(id)]?.value)
      .filter((v): v is string => typeof v === "string");
    expect(constValues).toEqual([
      "read-only",
      "workspace-write",
      "danger-full-access",
      "auto",
    ]);
  });

  it("describe lists MCP connected overlay; mutate persists desired servers", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "xrk-mcp-settings-"));
    const rt = runtime({
      productDir: dir,
      plugins: [
        {
          id: "mcp:demo",
          kind: "tools",
          tools: [],
        },
        { id: "example-tools", kind: "tools" },
      ],
    });
    const desc = await dispatchFaceMethod(rt, "settings.describe", "md", {});
    expect(desc.result.ok).toBe(true);
    if (!desc.result.ok) return;
    const mcp = (
      desc.result.value as {
        namespaces: {
          ns: string;
          applies: string;
          value: {
            servers: unknown[];
            connected: { id: string; serverName: string; toolCount: number }[];
            note: string;
          };
        }[];
      }
    ).namespaces.find((n) => n.ns === "mcp");
    expect(mcp?.applies).toBe("restart");
    expect(mcp?.value.servers).toEqual([]);
    expect(mcp?.value.connected).toEqual([
      {
        id: "mcp:demo",
        serverName: "demo",
        kind: "tools",
        toolCount: 0,
        status: "connected",
      },
    ]);
    expect(mcp?.value.note).toContain("host-settings.json");

    const draft = [
      { serverName: "fs", command: "npx", args: ["-y", "mcp-server"] },
    ];
    const mut = await dispatchFaceMethod(rt, "settings.mutate", "mm", {
      ns: "mcp",
      ops: [{ op: "set", path: ["servers"], value: draft }],
    });
    expect(mut.result.ok).toBe(true);
    if (!mut.result.ok) return;
    expect(mut.result.value).toMatchObject({
      ns: "mcp",
      applies: "restart",
      value: { servers: draft },
    });
    expect(
      (mut.result.value as { value: { connected: { id: string }[] } }).value
        .connected,
    ).toEqual([
      {
        id: "mcp:demo",
        serverName: "demo",
        kind: "tools",
        toolCount: 0,
        status: "connected",
      },
    ]);

    const dumped = JSON.parse(
      await readFile(path.join(dir, "host-settings.json"), "utf8"),
    ) as { mcp: { servers: unknown } };
    expect(dumped.mcp.servers).toEqual(draft);
    expect(JSON.stringify(dumped)).not.toContain('"env"');

    const reloaded = runtime({ productDir: dir });
    const again = await dispatchFaceMethod(reloaded, "settings.describe", "md2", {});
    expect(again.result.ok).toBe(true);
    if (!again.result.ok) return;
    const hydrated = (
      again.result.value as {
        namespaces: { ns: string; value: { servers: unknown[] } }[];
      }
    ).namespaces.find((n) => n.ns === "mcp");
    expect(hydrated?.value.servers).toEqual(draft);

    const withEnv = await dispatchFaceMethod(rt, "settings.mutate", "me", {
      ns: "mcp",
      ops: [
        {
          op: "set",
          path: ["servers"],
          value: [{ serverName: "x", command: "npx", env: { TOKEN: "secret" } }],
        },
      ],
    });
    expect(withEnv.result.ok).toBe(false);
    if (!withEnv.result.ok) {
      expect(withEnv.result.error.message).toMatch(/not allowed|Credentials/i);
    }

    const withProxy = await dispatchFaceMethod(rt, "settings.mutate", "mpx", {
      ns: "mcp",
      ops: [
        {
          op: "set",
          path: ["servers"],
          value: [
            {
              serverName: "proxied",
              command: "npx",
              env: { HTTPS_PROXY: "http://127.0.0.1:7897" },
            },
          ],
        },
      ],
    });
    expect(withProxy.result.ok).toBe(true);
    if (withProxy.result.ok) {
      const servers = (
        withProxy.result.value as {
          value: { servers: { serverName: string; env?: Record<string, string> }[] };
        }
      ).value.servers;
      expect(servers).toEqual([
        {
          serverName: "proxied",
          command: "npx",
          env: { HTTPS_PROXY: "http://127.0.0.1:7897" },
        },
      ]);
    }

    const overlay = await dispatchFaceMethod(rt, "settings.mutate", "mc", {
      ns: "mcp",
      ops: [{ op: "set", path: ["connected"], value: [] }],
    });
    expect(overlay.result.ok).toBe(false);
    if (!overlay.result.ok) {
      expect(overlay.result.error.code).toBe("settings-rejected");
    }

    const invalid = await dispatchFaceMethod(rt, "settings.mutate", "mi", {
      ns: "mcp",
      ops: [
        {
          op: "set",
          path: ["servers"],
          value: [{ serverName: "x" }],
        },
      ],
    });
    expect(invalid.result.ok).toBe(false);
    if (!invalid.result.ok) {
      expect(invalid.result.error.code).toBe("settings-rejected");
    }
  });

  it("mcp mutate normalizes Cursor-style server maps to arrays", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "xrk-mcp-map-"));
    const rt = runtime({ productDir: dir });
    const mut = await dispatchFaceMethod(rt, "settings.mutate", "mm-map", {
      ns: "mcp",
      ops: [
        {
          op: "set",
          path: ["servers"],
          value: {
            arxiv: { command: "npx", args: ["-y", "@modelcontextprotocol/server-everything"] },
          },
        },
      ],
    });
    expect(mut.result.ok).toBe(true);
    if (!mut.result.ok) return;
    expect(mut.result.value).toMatchObject({
      ns: "mcp",
      value: {
        servers: [
          {
            serverName: "arxiv",
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-everything"],
          },
        ],
      },
    });
    const dumped = JSON.parse(
      await readFile(path.join(dir, "host-settings.json"), "utf8"),
    ) as { mcp: { servers: unknown } };
    expect(dumped.mcp.servers).toEqual([
      {
        serverName: "arxiv",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-everything"],
      },
    ]);
  });

  it("mcp mutate applies live when Host syncMcpServers is wired", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "xrk-mcp-live-"));
    const facePlugins: {
      id: string;
      kind: string;
      tools: unknown[];
      mcpHealth?: string;
    }[] = [{ id: "mcp:demo", kind: "tools", tools: [] }];
    const synced: unknown[] = [];
    const rt = runtime({
      productDir: dir,
      plugins: facePlugins as Parameters<typeof createFaceRuntime>[0]["plugins"],
      syncMcpServers: async (servers) => {
        synced.push(...servers);
        facePlugins.splice(
          0,
          facePlugins.length,
          ...servers.map((s) => ({
            id: `mcp:${s.serverName}`,
            kind: "tools",
            tools: [],
            mcpHealth: "connected",
          })),
        );
        return { failures: [] };
      },
    });
    const desc = await dispatchFaceMethod(rt, "settings.describe", "md-live", {});
    expect(desc.result.ok).toBe(true);
    if (!desc.result.ok) return;
    const mcp = (
      desc.result.value as {
        namespaces: { ns: string; applies: string; value: { note: string } }[];
      }
    ).namespaces.find((n) => n.ns === "mcp");
    expect(mcp?.applies).toBe("live");
    // Live Hosts: Settings MCP card owns remount copy — Face note stays empty.
    expect(mcp?.value.note ?? "").toBe("");
    expect(mcp?.value).toMatchObject({ allowConnect: true });

    const draft = [
      { serverName: "fs", command: "npx", args: ["-y", "mcp-server"] },
    ];
    const mut = await dispatchFaceMethod(rt, "settings.mutate", "mm-live", {
      ns: "mcp",
      ops: [{ op: "set", path: ["servers"], value: draft }],
    });
    expect(mut.result.ok).toBe(true);
    if (!mut.result.ok) return;
    expect(synced).toEqual(draft);
    expect(mut.result.value).toMatchObject({
      ns: "mcp",
      applies: "live",
      value: {
        servers: draft,
        connected: [
          {
            id: "mcp:fs",
            serverName: "fs",
            kind: "tools",
            toolCount: 0,
            status: "connected",
          },
        ],
      },
    });
  });

  it("mcp mutate surfaces connectFailures from Host sync", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "xrk-mcp-fail-"));
    const rt = runtime({
      productDir: dir,
      plugins: [],
      syncMcpServers: async () => ({
        failures: [{ serverName: "gone", message: "spawn failed" }],
        parked: [],
      }),
    });
    const mut = await dispatchFaceMethod(rt, "settings.mutate", "mm-fail", {
      ns: "mcp",
      ops: [
        {
          op: "set",
          path: ["servers"],
          value: [{ serverName: "gone", command: "npx" }],
        },
      ],
    });
    expect(mut.result.ok).toBe(true);
    if (!mut.result.ok) return;
    expect(mut.result.value).toMatchObject({
      ns: "mcp",
      applies: "live",
      value: {
        connectFailures: [{ serverName: "gone", message: "spawn failed" }],
        parked: [],
      },
    });

    // describe must keep failures (not reclassify as parked).
    const desc = await dispatchFaceMethod(rt, "settings.describe", "md-fail", {});
    expect(desc.result.ok).toBe(true);
    if (!desc.result.ok) return;
    const mcp = (
      desc.result.value as {
        namespaces: {
          ns: string;
          value: {
            connectFailures?: { serverName: string; message: string }[];
            parked: string[];
          };
        }[];
      }
    ).namespaces.find((n) => n.ns === "mcp");
    expect(mcp?.value.connectFailures).toEqual([
      { serverName: "gone", message: "spawn failed" },
    ]);
    expect(mcp?.value.parked).toEqual([]);
  });

  it("mcp describe kicks idle remount and does not synthesize parked", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "xrk-mcp-idle-"));
    const syncMcpServers = vi.fn(async () => ({ failures: [], parked: [] }));
    const rt = runtime({
      productDir: dir,
      plugins: [],
      syncMcpServers,
    });
    // Seed desired servers + allow without Host overlay (deferred / mid-connect).
    rt.settingsNamespaces.ensure("mcp").user = {
      servers: [{ serverName: "deferred", command: "npx" }],
      allowConnect: true,
    };
    rt.mcpSyncOverlay = { connectFailures: [], parked: [], connecting: [] };

    const desc = await dispatchFaceMethod(rt, "settings.describe", "md-idle", {});
    expect(desc.result.ok).toBe(true);
    if (!desc.result.ok) return;
    const mcp = (
      desc.result.value as {
        namespaces: {
          ns: string;
          value: {
            allowConnect: boolean;
            parked: string[];
            connecting: string[];
            connected: unknown[];
          };
        }[];
      }
    ).namespaces.find((n) => n.ns === "mcp");
    expect(mcp?.value.allowConnect).toBe(true);
    expect(mcp?.value.parked).toEqual([]);
    // Host onConnectProgress owns connecting — Face only kicks remount.
    expect(mcp?.value.connecting).toEqual([]);
    expect(mcp?.value.connected).toEqual([]);
    expect(syncMcpServers).toHaveBeenCalledOnce();
  });

  it("mcp describe surfaces Host connecting overlay", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "xrk-mcp-conn-"));
    const rt = runtime({
      productDir: dir,
      plugins: [],
      syncMcpServers: async () => ({ failures: [], parked: [] }),
    });
    rt.settingsNamespaces.ensure("mcp").user = {
      servers: [{ serverName: "boot", command: "npx" }],
      allowConnect: true,
    };
    rt.mcpSyncOverlay = {
      connectFailures: [],
      parked: [],
      connecting: ["boot"],
    };

    const desc = await dispatchFaceMethod(rt, "settings.describe", "md-conn", {});
    expect(desc.result.ok).toBe(true);
    if (!desc.result.ok) return;
    const mcp = (
      desc.result.value as {
        namespaces: { ns: string; value: { connecting: string[]; parked: string[] } }[];
      }
    ).namespaces.find((n) => n.ns === "mcp");
    expect(mcp?.value.connecting).toEqual(["boot"]);
    expect(mcp?.value.parked).toEqual([]);
  });

  it("settings.replace replaces whole ns section", async () => {
    const rt = runtime({ hostPublic: true });
    const rep = await dispatchFaceMethod(rt, "settings.replace", "r1", {
      ns: "ui-onboarding",
      section: { welcomeNoticeVersion: "replaced.v1", extra: true },
    });
    expect(rep.result.ok).toBe(true);
    if (!rep.result.ok) return;
    expect(rep.result.value).toMatchObject({
      ns: "ui-onboarding",
      value: { welcomeNoticeVersion: "replaced.v1", extra: true },
    });
  });

  describe("settings.openDocument", () => {
    let prevNativeOpen: string | undefined;
    beforeEach(() => {
      // Injected openNativePath still needs the platform gate open (CI Linux).
      prevNativeOpen = process.env.XRK_NATIVE_OPEN;
      process.env.XRK_NATIVE_OPEN = "1";
    });
    afterEach(() => {
      if (prevNativeOpen === undefined) delete process.env.XRK_NATIVE_OPEN;
      else process.env.XRK_NATIVE_OPEN = prevNativeOpen;
    });

    it("ignores client paths and uses Host dump", async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "xrk-settings-"));
      const opened: string[] = [];
      const rt = runtime({
        hostPublic: true,
        productDir: dir,
        openNativePath: async (target) => {
          opened.push(target);
        },
      });
      const openDoc = await dispatchFaceMethod(
        rt,
        "settings.openDocument",
        "od1",
        { path: "C:\\Windows\\System32\\drivers\\etc\\hosts" },
      );
      expect(openDoc.result.ok).toBe(true);
      if (openDoc.result.ok) {
        expect(openDoc.result.value).toEqual({ opened: true });
      }
      expect(opened).toHaveLength(1);
      expect(opened[0]).toBe(path.join(dir, "settings.yaml"));
      expect(opened[0]!.toLowerCase()).not.toContain("system32");
    });

    it("prefers an existing policy file", async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "xrk-policy-"));
      const policy = path.join(dir, "policy.json");
      await writeFile(policy, "{}\n", "utf8");
      const opened: string[] = [];
      const rt = runtime({
        settingsDocumentPath: policy,
        productDir: dir,
        openNativePath: async (target) => {
          opened.push(target);
        },
      });
      const openDoc = await dispatchFaceMethod(rt, "settings.openDocument", "od2", {});
      expect(openDoc.result.ok).toBe(true);
      expect(opened).toEqual([policy]);
    });
  });
});

describe("Face credentials U2", () => {
  it("list never leaks values; set/clear vault only", async () => {
    const rt = runtime({ bootstrapApiKey: "" });
    const listed = await dispatchFaceMethod(rt, "credentials.list", "c1", {});
    expect(listed.result.ok).toBe(true);
    if (listed.result.ok) {
      const v = listed.result.value as {
        slots: { id: string; configured: boolean; source: string }[];
        note: string;
      };
      expect(v.note).toMatch(/never returns secret/i);
      expect(JSON.stringify(v)).not.toContain("sk-");
      expect(v.slots.some((s) => s.id === "host.apiKey")).toBe(true);
      expect(v.slots.find((s) => s.id === "host.apiKey")?.configured).toBe(
        false,
      );
    }

    const set = await dispatchFaceMethod(rt, "credentials.set", "c2", {
      slotId: "host.apiKey",
      value: "secret-test-key",
    });
    expect(set.result.ok).toBe(true);
    if (set.result.ok) {
      const v = set.result.value as {
        configured: boolean;
        source: string;
      };
      expect(v.configured).toBe(true);
      expect(v.source).toBe("vault");
      expect(JSON.stringify(v)).not.toContain("secret-test-key");
    }

    expect(effectiveHostApiKey(rt)).toBe("secret-test-key");
    expect(rt.store.list()).toEqual([]);

    const clear = await dispatchFaceMethod(rt, "credentials.set", "c3", {
      slotId: "host.apiKey",
      clear: true,
    });
    expect(clear.result.ok).toBe(true);
    expect(effectiveHostApiKey(rt)).toBe("");

    const unknown = await dispatchFaceMethod(rt, "credentials.set", "c4", {
      slotId: "nope.key",
      value: "x",
    });
    expect(unknown.result.ok).toBe(false);
    if (!unknown.result.ok) {
      expect(unknown.result.error.code).toBe("credential-rejected");
    }
  });

  it("bootstrap key marks host slot configured", () => {
    const rt = runtime({ bootstrapApiKey: "from-config" });
    expect(effectiveHostApiKey(rt)).toBe("from-config");
    const host = listCredentialSlots(rt, {}).find((s) => s.id === "host.apiKey");
    expect(host?.configured).toBe(true);
    expect(host?.source).toBe("env");
  });

  it("dual-writes credentials.set into SecretStore and hydrates empty vault", async () => {
    const secretStore = createMemorySecretStore();
    const rt = runtime({ bootstrapApiKey: "", secretStore });
    const set = await dispatchFaceMethod(rt, "credentials.set", "ss1", {
      slotId: "host.apiKey",
      value: "sk-from-keyring-test",
    });
    expect(set.result.ok).toBe(true);
    // Keyring sync is fire-and-forget on the Face path — poll until dual-write lands.
    await vi.waitFor(async () => {
      expect(await loadSlotFromSecretStore(secretStore, "host.apiKey")).toBe(
        "sk-from-keyring-test",
      );
    });

    const empty = runtime({ bootstrapApiKey: "", secretStore });
    expect(effectiveHostApiKey(empty)).toBe("");
    await hydrateCredentialsFromSecretStore(empty);
    expect(effectiveHostApiKey(empty)).toBe("sk-from-keyring-test");
  });

  it("credentials.unset persists vault removal (not memory-only)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "xrk-cred-unset-"));
    const rt = runtime({ bootstrapApiKey: "", productDir: dir });
    const set = await dispatchFaceMethod(rt, "credentials.set", "cu1", {
      ref: "XRK_API_KEY",
      value: "sk-must-leave-disk",
    });
    expect(set.result.ok).toBe(true);
    const before = await readFile(path.join(dir, ".credentials.yaml"), "utf8");
    expect(before).toContain("sk-must-leave-disk");

    const unset = await dispatchFaceMethod(rt, "credentials.unset", "cu2", {
      ref: "XRK_API_KEY",
    });
    expect(unset.result.ok).toBe(true);
    const after = await readFile(path.join(dir, ".credentials.yaml"), "utf8");
    expect(after).not.toContain("sk-must-leave-disk");
    expect(effectiveHostApiKey(rt)).toBe("");
  });

  it("DSH credentials.describe + set by ref/env", async () => {
    const rt = runtime({ bootstrapApiKey: "" });
    const desc = await dispatchFaceMethod(rt, "credentials.describe", "cd1", {
      refs: ["host.apiKey", "XRK_API_KEY", "unknown.ref"],
    });
    expect(desc.result.ok).toBe(true);
    if (!desc.result.ok) return;
    const v = desc.result.value as {
      credentials: Record<
        string,
        { configured: boolean; writable: boolean; source?: string }
      >;
    };
    expect(v.credentials["host.apiKey"]?.configured).toBe(false);
    expect(v.credentials["host.apiKey"]?.writable).toBe(true);
    expect(v.credentials["XRK_API_KEY"]?.configured).toBe(false);
    expect(v.credentials["unknown.ref"]).toEqual({
      configured: false,
      writable: true,
    });
    expect(JSON.stringify(v)).not.toMatch(/sk-|secret/i);

    const setByEnv = await dispatchFaceMethod(rt, "credentials.set", "cd2", {
      ref: "XRK_API_KEY",
      value: "via-env-ref",
    });
    expect(setByEnv.result.ok).toBe(true);
    expect(effectiveHostApiKey(rt)).toBe("via-env-ref");

    const again = await dispatchFaceMethod(rt, "credentials.describe", "cd3", {
      refs: ["XRK_API_KEY"],
    });
    expect(again.result.ok).toBe(true);
    if (!again.result.ok) return;
    const creds = (
      again.result.value as {
        credentials: Record<string, { configured: boolean; source?: string }>;
      }
    ).credentials;
    expect(creds["XRK_API_KEY"]?.configured).toBe(true);
    expect(creds["XRK_API_KEY"]?.source).toBe("vault");

    const unset = await dispatchFaceMethod(rt, "credentials.unset", "cd4", {
      ref: "XRK_API_KEY",
    });
    expect(unset.result.ok).toBe(true);
    if (unset.result.ok) {
      expect(unset.result.value).toEqual({});
    }
    expect(effectiveHostApiKey(rt)).toBe("");
  });

  it("session.models reads llm-deepseek models[] and selectModel persists session-models sidecar only", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "xrk-model-cat-"));
    await writeFile(
      path.join(dir, "settings.yaml"),
      [
        "locale:",
        "  preference: zh",
        "llm-deepseek:",
        "  models:",
        "    - id: deepseek-v4-flash",
        "      name: DeepSeek Flash",
        "    - id: deepseek-chat",
        "      name: DeepSeek Chat",
        "agent-default-model:",
        "  provider: deepseek",
        "  model: deepseek-v4-flash",
        "",
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      path.join(dir, ".credentials.yaml"),
      "DEEPSEEK_API_KEY: sk-test-select-model\n",
      "utf8",
    );
    const rt = runtime({ productDir: dir });
    const created = await dispatchFaceMethod(rt, "session.create", "mc0", {});
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    const sessionId = (created.result.value as { sessionId: string }).sessionId;

    const models = await dispatchFaceMethod(rt, "session.models", "mc1", {
      sessionId,
    });
    expect(models.result.ok).toBe(true);
    if (!models.result.ok) return;
    const catalog = models.result.value as {
      current: { provider: string; model: string };
      groups: { id: string; models: { id: string; name: string }[] }[];
    };
    const deepseek = catalog.groups.find((g) => g.id === "deepseek");
    expect(deepseek?.models.map((m) => m.id)).toEqual([
      "deepseek-v4-flash",
      "deepseek-chat",
    ]);
    expect(deepseek?.models.some((m) => m.id === "default")).toBe(false);
    expect(deepseek?.models.some((m) => m.id === "deepseek-flash")).toBe(false);
    expect(catalog.current.model).toBe("deepseek-v4-flash");

    const desc = await dispatchFaceMethod(rt, "settings.describe", "mc2", {});
    expect(desc.result.ok).toBe(true);
    if (!desc.result.ok) return;
    const locale = (
      desc.result.value as {
        namespaces: { ns: string; value: { preference?: string } }[];
      }
    ).namespaces.find((n) => n.ns === "locale");
    expect(locale?.value.preference).toBe("zh");

    const sel = await dispatchFaceMethod(rt, "session.selectModel", "mc3", {
      sessionId,
      provider: "deepseek",
      model: "deepseek-chat",
    });
    expect(sel.result.ok).toBe(true);
    // Global Settings default must stay untouched (other sessions must not remount).
    const yaml = await readFile(path.join(dir, "settings.yaml"), "utf8");
    expect(yaml).toContain("model: deepseek-v4-flash");
    expect(yaml).not.toMatch(/agent-default-model:[\s\S]*model: deepseek-chat/);
    const sidecar = await readFile(
      path.join(dir, "session-models.json"),
      "utf8",
    );
    expect(sidecar).toContain(sessionId);
    expect(sidecar).toContain("deepseek-chat");

    const modelsAfter = await dispatchFaceMethod(rt, "session.models", "mc4", {
      sessionId,
    });
    expect(modelsAfter.result.ok).toBe(true);
    if (!modelsAfter.result.ok) return;
    expect(
      (modelsAfter.result.value as { routable: boolean; current: { model: string } })
        .routable,
    ).toBe(true);
    expect(
      (modelsAfter.result.value as { current: { model: string } }).current.model,
    ).toBe("deepseek-chat");
  });

  it("defaults deepseek catalog and agent model to deepseek-flash when unset", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "xrk-model-flash-"));
    await writeFile(
      path.join(dir, "settings.yaml"),
      ["locale:", "  preference: zh", ""].join("\n"),
      "utf8",
    );
    await writeFile(
      path.join(dir, ".credentials.yaml"),
      "DEEPSEEK_API_KEY: sk-test-flash-default\n",
      "utf8",
    );
    const rt = runtime({ productDir: dir });
    const created = await dispatchFaceMethod(rt, "session.create", "mf0", {});
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    const sessionId = (created.result.value as { sessionId: string }).sessionId;
    const models = await dispatchFaceMethod(rt, "session.models", "mf1", {
      sessionId,
    });
    expect(models.result.ok).toBe(true);
    if (!models.result.ok) return;
    const catalog = models.result.value as {
      current: { provider: string; model: string };
      groups: { id: string; models: { id: string }[] }[];
    };
    const deepseek = catalog.groups.find((g) => g.id === "deepseek");
    expect(deepseek?.models.map((m) => m.id)[0]).toBe("deepseek-flash");
    expect(deepseek?.models.map((m) => m.id)).toEqual([
      "deepseek-flash",
      "deepseek-v4-pro",
    ]);
    expect(deepseek?.models.map((m) => m.id)).not.toContain("deepseek-v4-flash");
    expect(deepseek?.models.map((m) => m.id)).not.toContain(
      "deepseek-v4-flash-vision-exp",
    );
    expect(catalog.current).toEqual({
      provider: "deepseek",
      model: "deepseek-flash",
    });
  });

  it("settings-declared pi-ai apiKeyEnv becomes a credential slot", async () => {
    const rt = runtime({ bootstrapApiKey: "" });
    const mutate = await dispatchFaceMethod(rt, "settings.mutate", "p0", {
      ns: "llm-pi-ai",
      ops: [
        {
          op: "set",
          path: ["providers", "acme"],
          value: {
            apiKeyEnv: "ACME_API_KEY",
            api: "openai-completions",
            baseURL: "https://example.test/v1",
            models: [{ id: "m1" }],
          },
        },
      ],
    });
    expect(mutate.result.ok).toBe(true);
    const set = await dispatchFaceMethod(rt, "credentials.set", "p1", {
      ref: "ACME_API_KEY",
      value: "sk-test",
    });
    expect(set.result.ok).toBe(true);
    expect(rt.credentials.peek("llm.acme")).toBe("sk-test");
  });

  it("llm.providers lists settings-declared custom routes", async () => {
    const rt = runtime({ bootstrapApiKey: "" });
    const mutate = await dispatchFaceMethod(rt, "settings.mutate", "c0", {
      ns: "llm-pi-ai",
      ops: [
        {
          op: "set",
          path: ["providers", "my-gateway"],
          value: {
            apiKeyEnv: "MY_GATEWAY_API_KEY",
            api: "openai-chat",
            baseURL: "https://gateway.example/v1",
            displayName: "My Gateway",
            models: [{ id: "g1", name: "G1" }],
          },
        },
      ],
    });
    expect(mutate.result.ok).toBe(true);
    if (!mutate.result.ok) {
      expect.fail(mutate.result.error.message);
    }
    const listed = await dispatchFaceMethod(rt, "llm.providers", "c1", {});
    expect(listed.result.ok).toBe(true);
    if (!listed.result.ok) return;
    const row = (
      listed.result.value as {
        providers: {
          provider: string;
          declared: boolean;
          settingsPath: string[];
          active: boolean;
          displayName: string;
        }[];
      }
    ).providers.find((p) => p.provider === "my-gateway");
    expect(row).toMatchObject({
      provider: "my-gateway",
      declared: true,
      settingsNs: "llm-pi-ai",
      settingsPath: ["providers", "my-gateway"],
      active: true,
      displayName: "My Gateway",
    });
    expect((row as { error?: string }).error).toBeUndefined();
  });

  it("llm.providers and llm.models honor llm-pi-ai.providerOrder", async () => {
    // DeepSeek 现在要凭证齐备才进目录；这里显式给一个 key，让排序断言
    // 覆盖 deepseek 与其它 provider 的相对位置。
    const poDir = await mkdtemp(path.join(tmpdir(), "xrk-provider-order-"));
    await writeFile(
      path.join(poDir, ".credentials.yaml"),
      "DEEPSEEK_API_KEY: sk-test-provider-order\n",
      "utf8",
    );
    const rt = runtime({ bootstrapApiKey: "", productDir: poDir });
    const mutate = await dispatchFaceMethod(rt, "settings.mutate", "po0", {
      ns: "llm-pi-ai",
      ops: [
        {
          op: "set",
          path: ["providers", "zeta"],
          value: {
            api: "openai-chat",
            baseURL: "https://zeta.example/v1",
            displayName: "Zeta",
            models: [{ id: "z1" }],
          },
        },
        {
          op: "set",
          path: ["providerOrder"],
          value: ["zeta", "deepseek-official", "ollama"],
        },
      ],
    });
    expect(mutate.result.ok).toBe(true);
    if (!mutate.result.ok) {
      expect.fail(mutate.result.error.message);
    }
    const listed = await dispatchFaceMethod(rt, "llm.providers", "po1", {});
    expect(listed.result.ok).toBe(true);
    if (!listed.result.ok) return;
    const ids = (
      listed.result.value as { providers: { provider: string }[] }
    ).providers.map((p) => p.provider);
    expect(ids.indexOf("zeta")).toBeLessThan(ids.indexOf("deepseek-official"));
    expect(ids.indexOf("deepseek-official")).toBeLessThan(ids.indexOf("ollama"));

    const catalog = await dispatchFaceMethod(rt, "llm.models", "po2", {});
    expect(catalog.result.ok).toBe(true);
    if (!catalog.result.ok) return;
    const groupIds = (
      catalog.result.value as { groups: { id: string }[] }
    ).groups.map((g) => g.id);
    // Catalog uses brand id `deepseek` (Settings row is `deepseek-official`).
    expect(groupIds.indexOf("zeta")).toBeLessThan(groupIds.indexOf("deepseek"));
    if (groupIds.includes("ollama")) {
      expect(groupIds.indexOf("deepseek")).toBeLessThan(groupIds.indexOf("ollama"));
    }
  });

  it("llm.models lists a self-routed plugin brand first and keeps unconfigured providers out", async () => {
    // 独立的 settings 文档 + productDir：不要读到本机全局 ~/.xrk/settings.yaml，
    // 否则 `agent-default-model` 会盖过目录首项，掩盖要验证的行为。
    const dir = await mkdtemp(path.join(tmpdir(), "xrk-self-routed-"));
    const settingsPath = path.join(dir, "settings.yaml");
    await writeFile(settingsPath, "{}\n", "utf8");
    const rt = runtime({
      bootstrapApiKey: "",
      productDir: dir,
      settingsDocumentPath: settingsPath,
    });
    // Host 侧 `wireCompositionLlm` 把插件 brand 注册进 Registry；这里直接
    // 调用同一个注册面，验证 catalog 对「自带完整路由」brand 的处理。
    rt.registry.registerBrand({
      id: "sunflower-test",
      displayName: "向日葵免费",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:9/v1",
      defaultModel: "free-model",
      models: [
        { id: "free-model", name: "Free", contextWindow: 131_072 },
        { id: "glm-flash", name: "GLM", contextWindow: 1_048_576 },
        "other-free",
      ],
      apiKeyEnv: "XRK_TEST_SIDECAR_KEY",
      autoCatalog: true,
    });
    const created = await dispatchFaceMethod(rt, "session.create", "sr0", {});
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    const sessionId = (created.result.value as { sessionId: string }).sessionId;
    const models = await dispatchFaceMethod(rt, "session.models", "sr1", {
      sessionId,
    });
    expect(models.result.ok).toBe(true);
    if (!models.result.ok) return;
    const catalog = models.result.value as {
      current: { provider: string; model: string };
      groups: {
        id: string;
        models: { id: string; contextWindow?: number }[];
      }[];
    };
    // 自带完整路由（autoCatalog + defaultModel）的插件 brand 不需要用户先配
    // `llm-pi-ai.providers.*` 就进目录，并排在第一位；出厂不再预置 ollama，
    // deepseek 没凭证也不进目录。brand.models 展开整表（不只挂 default）。
    expect(catalog.groups.map((g) => g.id)).toEqual(["sunflower-test"]);
    expect(catalog.groups[0]?.models.map((m) => m.id)).toEqual([
      "free-model",
      "glm-flash",
      "other-free",
    ]);
    expect(catalog.groups[0]?.models[0]?.contextWindow).toBe(131_072);
    expect(catalog.groups[0]?.models[1]?.contextWindow).toBe(1_048_576);
    // 默认选中跟着目录头走，不再写死 deepseek。
    expect(catalog.current).toEqual({
      provider: "sunflower-test",
      model: "free-model",
    });
  });

  it("llm.providers keeps a broken declared route with a diagnostic error", async () => {
    const rt = runtime({ bootstrapApiKey: "" });
    const mutate = await dispatchFaceMethod(rt, "settings.mutate", "c-broken", {
      ns: "llm-pi-ai",
      ops: [
        {
          op: "set",
          path: ["providers", "retired-route"],
          value: {},
        },
      ],
    });
    expect(mutate.result.ok).toBe(true);
    if (!mutate.result.ok) {
      expect.fail(mutate.result.error.message);
    }
    const listed = await dispatchFaceMethod(rt, "llm.providers", "c-broken-list", {});
    expect(listed.result.ok).toBe(true);
    if (!listed.result.ok) return;
    const row = (
      listed.result.value as {
        providers: {
          provider: string;
          declared?: boolean;
          error?: string;
          active: boolean;
        }[];
      }
    ).providers.find((p) => p.provider === "retired-route");
    expect(row).toMatchObject({
      provider: "retired-route",
      declared: true,
      active: false,
    });
    expect(row?.error).toContain("needs an api");
  });

  it("session.selectModel accepts settings-declared custom routes", async () => {
    const rt = runtime({ bootstrapApiKey: "" });
    const created = await dispatchFaceMethod(rt, "session.create", "cx0", {});
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    const sessionId = (created.result.value as { sessionId: string }).sessionId;

    const mutate = await dispatchFaceMethod(rt, "settings.mutate", "cx1", {
      ns: "llm-pi-ai",
      ops: [
        {
          op: "set",
          path: ["providers", "xyt"],
          value: {
            apiKeyEnv: "XYT_API_KEY",
            api: "openai-chat",
            baseURL: "https://xyt.example/v1",
            displayName: "小鱼源",
            models: [{ id: "gemini-3.5-flash", name: "gemini-3.5-flash" }],
          },
        },
      ],
    });
    expect(mutate.result.ok).toBe(true);
    if (!mutate.result.ok) {
      expect.fail(mutate.result.error.message);
    }

    const set = await dispatchFaceMethod(rt, "credentials.set", "cx2", {
      ref: "XYT_API_KEY",
      value: "sk-xyt-test",
    });
    expect(set.result.ok).toBe(true);

    const sel = await dispatchFaceMethod(rt, "session.selectModel", "cx3", {
      sessionId,
      provider: "xyt",
      model: "gemini-3.5-flash",
    });
    expect(sel.result.ok).toBe(true);
    if (!sel.result.ok) {
      expect.fail(sel.result.error.message);
    }
    expect(sel.result.value).toMatchObject({
      selected: { provider: "xyt", model: "gemini-3.5-flash" },
    });
  });

  it("session.selectModel publishes the catalog context window onto the occupancy projections", async () => {
    const rt = runtime({ bootstrapApiKey: "" });
    const created = await dispatchFaceMethod(rt, "session.create", "cw0", {});
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    const sessionId = (created.result.value as { sessionId: string }).sessionId;

    rt.store.append(sessionId, {
      type: "request/header",
      ts: 1,
      turnId: "t1",
      reason: "initial",
      header: {
        config: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
          contextWindow: 1_000_000,
        },
      },
    });
    expect(rt.projections.snapshot(sessionId).values.contextPressure).toMatchObject({
      contextWindow: 1_000_000,
    });

    const mutate = await dispatchFaceMethod(rt, "settings.mutate", "cw1", {
      ns: "llm-pi-ai",
      ops: [
        {
          op: "set",
          path: ["providers", "xyt"],
          value: {
            apiKeyEnv: "XYT_WINDOW_KEY",
            api: "openai-chat",
            baseURL: "https://xyt.example/v1",
            displayName: "小鱼源",
            models: [{
              id: "small-window",
              name: "small-window",
              contextWindow: 131_072,
            }],
          },
        },
      ],
    });
    expect(mutate.result.ok).toBe(true);

    const set = await dispatchFaceMethod(rt, "credentials.set", "cw2", {
      ref: "XYT_WINDOW_KEY",
      value: "sk-xyt-window",
    });
    expect(set.result.ok).toBe(true);

    const sel = await dispatchFaceMethod(rt, "session.selectModel", "cw3", {
      sessionId,
      provider: "xyt",
      model: "small-window",
    });
    expect(sel.result.ok).toBe(true);
    expect(rt.projections.snapshot(sessionId).values.contextPressure).toMatchObject({
      contextWindow: 131_072,
    });
    expect(rt.projections.snapshot(sessionId).values.contextTimeline).toMatchObject({
      contextWindow: 131_072,
      model: "small-window",
      provider: "xyt",
    });
  });

  it("Codex softBudget (not multiple of 1000) does not block creating another provider", async () => {
    // Regression: rc.2 wrote floor(window×0.9)=235929 into a catalog row; schema
    // step(1000) then failed every llm-pi-ai mutate (Create Provider) citing
    // $.providers.stt.models[0].softBudgetMaxTokens.
    const rt = runtime({ bootstrapApiKey: "" });
    const seed = await dispatchFaceMethod(rt, "settings.mutate", "sb-seed", {
      ns: "llm-pi-ai",
      ops: [
        {
          op: "set",
          path: ["providers", "stt"],
          value: {
            api: "openai-chat",
            baseURL: "https://stt.example/v1",
            models: [
              {
                id: "stt-large",
                contextWindow: 262_144,
                softBudgetMaxTokens: 235_929,
              },
            ],
          },
        },
      ],
    });
    expect(seed.result.ok).toBe(true);
    if (!seed.result.ok) expect.fail(seed.result.error.message);

    const create = await dispatchFaceMethod(rt, "settings.mutate", "sb-create", {
      ns: "llm-pi-ai",
      ops: [
        {
          op: "set",
          path: ["providers", "sangtang"],
          value: {
            api: "openai-chat",
            baseURL: "https://token.sensenova.cn/v1",
            displayName: "santang",
            models: [{ id: "sensenova-6.8-flash-lite" }],
          },
        },
      ],
    });
    expect(create.result.ok).toBe(true);
    if (!create.result.ok) expect.fail(create.result.error.message);
  });
});
