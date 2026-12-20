import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasOurFreeModelEntry,
  ofmChannelPackFaceProviders,
  ofmFaceSyncGate,
  isOurFreeModelFaceProvider,
  isOurFreeModelPackage,
  ofmProfileName,
  ofmRoutableModelIds,
  tryApplyOurFreeModelHost,
  waitForOfmForwardThenSync,
} from "../src/our-free-model-host.js";
import type { CordisHttpRow } from "../src/cordis-connection-bridge.js";
import { resetHostApplyRegistry } from "../src/host-apply-registry.js";
import { resetLiveHostApply } from "../src/live-host-apply.js";

const temps: string[] = [];

afterEach(() => {
  resetLiveHostApply();
  resetHostApplyRegistry();
  delete (globalThis as { __ofmExpandModels?: boolean }).__ofmExpandModels;
  delete (globalThis as { __ofmTestEmit?: () => void }).__ofmTestEmit;
  for (const d of temps.splice(0)) {
    rmSync(d, { recursive: true, force: true });
  }
});

describe("our-free-model-host", () => {
  it("maps desktop surface onto OFM web-desktop profile", () => {
    expect(ofmProfileName({ XRK_SURFACE: "desktop" })).toBe("web-desktop");
    expect(ofmProfileName({})).toBe("web");
    // Phone guest stays sealed `web` until OFM documents a mobile profile.
    expect(ofmProfileName({ XRK_SURFACE: "mobile" })).toBe("web");
  });

  it("detects package name and staged entry", () => {
    expect(isOurFreeModelPackage("dsh-our-free-model")).toBe(true);
    expect(isOurFreeModelPackage("@anyone/dsh-our-free-model")).toBe(true);
    expect(isOurFreeModelPackage("other")).toBe(false);
    expect(isOurFreeModelPackage("@anyone/dsh-other")).toBe(false);
    const root = mkdtempSync(path.join(tmpdir(), "ofm-entry-"));
    temps.push(root);
    expect(hasOurFreeModelEntry(root)).toBe(false);
    writeFileSync(path.join(root, "index.js"), "export function apply() {}");
    expect(hasOurFreeModelEntry(root)).toBe(true);
  });

  it("Face-sync allowlist is only free-lane routes (not channel-pack ids)", () => {
    expect(isOurFreeModelFaceProvider("our-free-model")).toBe(true);
    expect(isOurFreeModelFaceProvider("our-free-model-region")).toBe(true);
    expect(isOurFreeModelFaceProvider(" gemini ")).toBe(false);
    expect(isOurFreeModelFaceProvider("zcode")).toBe(false);
    expect(isOurFreeModelFaceProvider("trae")).toBe(false);
  });

  it("Face-sync gate admits a channel-pack id only while a login credential exists", () => {
    const home = mkdtempSync(path.join(tmpdir(), "ofm-gate-"));
    temps.push(home);
    const packageName = "@ebony-vinyl/dsh-our-free-model";
    expect([...ofmChannelPackFaceProviders({ xrkHome: home, packageName })]).toEqual(
      [],
    );
    let now = 0;
    const gate = ofmFaceSyncGate({
      xrkHome: home,
      packageName,
      now: () => now,
      ttlMs: 1_000,
    });
    expect(gate("our-free-model")).toBe(true);
    expect(gate("qodercn")).toBe(false);

    mkdirSync(path.join(home, "channel-pack"), { recursive: true });
    writeFileSync(
      path.join(home, "channel-pack", "state.json"),
      JSON.stringify({
        accounts: [
          {
            id: "qodercn-1",
            provider: "qodercn",
            enabled: true,
            credentialRef: "QODERCN_ACCOUNT_1",
          },
          {
            id: "trae-1",
            provider: "trae",
            enabled: true,
            credentialRef: "TRAE_ACCOUNT_1",
          },
          {
            id: "zcode-1",
            provider: "zcode",
            enabled: false,
            credentialRef: "ZCODE_ACCOUNT_1",
          },
        ],
      }),
    );
    const storeDir = path.join(
      home,
      "community-credentials",
      "@ebony-vinyl_dsh-our-free-model",
    );
    mkdirSync(storeDir, { recursive: true });
    writeFileSync(
      path.join(storeDir, "store.json"),
      JSON.stringify({ QODERCN_ACCOUNT_1: '{"access_token":"t"}' }),
    );

    // TTL still holds the gate at its previous answer until 1s elapses.
    expect(gate("qodercn")).toBe(false);
    now = 2_000;
    expect(gate("qodercn")).toBe(true);
    expect(gate("trae")).toBe(false);
    expect(gate("zcode")).toBe(false);
    expect([
      ...ofmChannelPackFaceProviders({ xrkHome: home, packageName }),
    ]).toEqual(["qodercn"]);
  });

  it("waitForOfmForwardThenSync fires onReady when summary has actualPort+key", async () => {
    const ready: string[] = [];
    const http = [
      {
        match: (p: string) => p.startsWith("/api/our-free-model"),
        async handle(_req, res) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              settings: {
                forward: {
                  enabled: true,
                  running: true,
                  host: "127.0.0.1",
                  port: 0,
                  actualPort: 41234,
                },
                forwardKey: "boot-key",
              },
            }),
          );
          return true;
        },
      },
    ] as CordisHttpRow[];
    await waitForOfmForwardThenSync({
      http,
      attempts: 3,
      intervalMs: 1,
      onReady: (ep) => {
        ready.push(`${ep.baseUrl}|${ep.apiKey}`);
      },
    });
    expect(ready).toEqual(["http://127.0.0.1:41234/v1|boot-key"]);
  });

  it("reads forward's routable roster from /summary models", async () => {
    const http = [
      {
        match: (p: string) => p.startsWith("/api/our-free-model"),
        async handle(_req, res) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ models: ["qfmodel", " qmodel ", ""] }));
          return true;
        },
      },
    ] as CordisHttpRow[];
    expect([...((await ofmRoutableModelIds(http)) ?? [])]).toEqual([
      "qfmodel",
      "qmodel",
    ]);
  });

  it("treats an empty or missing /summary roster as no reading", async () => {
    const empty = [
      {
        match: (p: string) => p.startsWith("/api/our-free-model"),
        async handle(_req, res) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ models: [] }));
          return true;
        },
      },
    ] as CordisHttpRow[];
    expect(await ofmRoutableModelIds(empty)).toBeUndefined();
    expect(await ofmRoutableModelIds([])).toBeUndefined();
  });

  it("applies staged Cordis host half and syncs llm provider via forward", async () => {
    const pkgRoot = mkdtempSync(path.join(tmpdir(), "ofm-apply-"));
    const xrkHome = mkdtempSync(path.join(tmpdir(), "ofm-home-"));
    temps.push(pkgRoot, xrkHome);
    writeFileSync(
      path.join(pkgRoot, "index.js"),
      `export function apply(ctx) {
  ctx.llm.registerAdapter(["our-free-model"], {
    async listModels() {
      return [{
        id: "muse-spark",
        name: "Muse Spark",
        contextWindow: 128000,
        vision: true,
      }];
    },
    async resolveModel(_provider, model) {
      return {
        id: model,
        name: "Muse Spark",
        context: { contextWindow: 128000 },
        reasoning: {
          efforts: [
            { id: "light", name: "Light" },
            { id: "balanced", name: "Balanced" },
            { id: "deep", name: "Deep" },
          ],
          defaultEffort: "balanced",
        },
      };
    },
    async resolveApiKey() { return "ofm-forward-key"; },
  });
  ctx.webServer.register({
    kind: "prefix",
    path: "/api/our-free-model",
    methods: ["GET"],
    handler: async (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    },
  });
}
`,
    );
    // Seed forward port the same way Host does after the real listener binds.
    mkdirSync(path.join(xrkHome, "our-free-model"), { recursive: true });
    writeFileSync(
      path.join(xrkHome, "our-free-model", "settings.json"),
      JSON.stringify({
        version: 1,
        enabled: true,
        forward: { enabled: true, host: "127.0.0.1", port: 18899 },
        forwardKey: "ofm-forward-key",
      }),
    );

    const syncCommunityLlmProvider = vi.fn(async () => undefined);
    const contribution = await tryApplyOurFreeModelHost(
      pkgRoot,
      "dsh-our-free-model",
      { syncCommunityLlmProvider, xrkHome },
    );

    expect(contribution?.meta.id).toBe("dsh-our-free-model-host");
    expect(contribution?.http?.length).toBe(1);
    await vi.waitFor(() => {
      expect(syncCommunityLlmProvider).toHaveBeenCalled();
    });
    expect(syncCommunityLlmProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: "our-free-model",
        displayName: "Our Free Model",
        baseUrl: "http://127.0.0.1:18899/v1",
        apiKey: "ofm-forward-key",
        models: [
          expect.objectContaining({
            id: "muse-spark",
            name: "Muse Spark",
            contextWindow: 128000,
            inputModalities: ["text", "image"],
            reasoning: {
              efforts: [
                { id: "light", name: "Light" },
                { id: "balanced", name: "Balanced" },
                { id: "deep", name: "Deep" },
              ],
              defaultEffort: "balanced",
            },
          }),
        ],
      }),
    );
  });

  it("publishes only the ids forward will route (drops a stale picker row)", async () => {
    const pkgRoot = mkdtempSync(path.join(tmpdir(), "ofm-routable-"));
    const xrkHome = mkdtempSync(path.join(tmpdir(), "ofm-home-routable-"));
    temps.push(pkgRoot, xrkHome);
    writeFileSync(
      path.join(pkgRoot, "index.js"),
      `export function apply(ctx) {
  ctx.llm.registerAdapter(["our-free-model"], {
    async listModels() {
      return [
        { id: "muse-spark", name: "Muse Spark", contextWindow: 128000 },
        { id: "qfmodel", name: "Qwen3.8-Flash", contextWindow: 1000000 },
      ];
    },
    async resolveApiKey() { return "ofm-forward-key"; },
  });
  ctx.webServer.register({
    kind: "prefix",
    path: "/api/our-free-model",
    methods: ["GET"],
    handler: async (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      // forward's own roster: qfmodel fell out of it after a catalog rebuild.
      res.end(JSON.stringify({ models: ["muse-spark"] }));
    },
  });
}
`,
    );
    mkdirSync(path.join(xrkHome, "our-free-model"), { recursive: true });
    writeFileSync(
      path.join(xrkHome, "our-free-model", "settings.json"),
      JSON.stringify({
        version: 1,
        enabled: true,
        forward: { enabled: true, host: "127.0.0.1", port: 18898 },
        forwardKey: "ofm-forward-key",
      }),
    );

    const syncCommunityLlmProvider = vi.fn(async () => undefined);
    await tryApplyOurFreeModelHost(pkgRoot, "dsh-our-free-model", {
      syncCommunityLlmProvider,
      xrkHome,
    });
    await vi.waitFor(() => {
      expect(syncCommunityLlmProvider).toHaveBeenCalled();
    });
    const published = syncCommunityLlmProvider.mock.calls.map(
      (call) => call[0] as { readonly models: readonly { id: string }[] },
    );
    const modelIds = published.flatMap((args) =>
      args.models.map((model) => model.id),
    );
    expect(modelIds).toContain("muse-spark");
    expect(modelIds).not.toContain("qfmodel");
  });

  it("Face-syncs via /summary actualPort when settings keep ephemeral port:0", async () => {
    const pkgRoot = mkdtempSync(path.join(tmpdir(), "ofm-ephemeral-"));
    const xrkHome = mkdtempSync(path.join(tmpdir(), "ofm-home-ephemeral-"));
    temps.push(pkgRoot, xrkHome);
    const { createServer } = await import("node:http");
    const forwardServer = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    const boundPort = await new Promise<number>((resolve, reject) => {
      forwardServer.once("error", reject);
      forwardServer.listen(0, "127.0.0.1", () => {
        const addr = forwardServer.address();
        if (!addr || typeof addr === "string") reject(new Error("no-port"));
        else resolve(addr.port);
      });
    });
    writeFileSync(
      path.join(pkgRoot, "index.js"),
      `export function apply(ctx) {
  const port = ${boundPort};
  ctx.llm.registerAdapter(["our-free-model"], {
    async listModels() {
      return [{ id: "muse-spark", name: "Muse Spark", contextWindow: 128000 }];
    },
  });
  ctx.webServer.register({
    kind: "prefix",
    path: "/api/our-free-model",
    methods: ["GET"],
    handler: async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (!url.pathname.endsWith("/summary")) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "missing" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        settings: {
          forward: {
            enabled: true,
            host: "127.0.0.1",
            port: 0,
            running: true,
            actualPort: port,
          },
          forwardKey: "ofm-ephemeral-key",
        },
      }));
    },
  });
}
`,
    );
    mkdirSync(path.join(xrkHome, "our-free-model"), { recursive: true });
    writeFileSync(
      path.join(xrkHome, "our-free-model", "settings.json"),
      JSON.stringify({
        version: 1,
        enabled: true,
        forward: { enabled: true, host: "127.0.0.1", port: 0 },
        forwardKey: "ofm-ephemeral-key",
      }),
    );

    const syncCommunityLlmProvider = vi.fn(async () => undefined);
    try {
      await tryApplyOurFreeModelHost(pkgRoot, "dsh-our-free-model", {
        syncCommunityLlmProvider,
        xrkHome,
      });
      await vi.waitFor(() => {
        expect(syncCommunityLlmProvider).toHaveBeenCalled();
      });
      expect(syncCommunityLlmProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: "our-free-model",
          baseUrl: `http://127.0.0.1:${boundPort}/v1`,
          apiKey: "ofm-ephemeral-key",
          models: [
            expect.objectContaining({ id: "muse-spark", name: "Muse Spark" }),
          ],
        }),
      );
    } finally {
      await new Promise<void>((resolve) => forwardServer.close(() => resolve()));
    }
  });

  it("keeps Face sync baseUrl when forward settings briefly lose the port", async () => {
    const pkgRoot = mkdtempSync(path.join(tmpdir(), "ofm-cache-"));
    const xrkHome = mkdtempSync(path.join(tmpdir(), "ofm-home-cache-"));
    temps.push(pkgRoot, xrkHome);
    writeFileSync(
      path.join(pkgRoot, "index.js"),
      `export function apply(ctx) {
  const adapter = {
    async listModels() {
      if (globalThis.__ofmExpandModels) {
        return [
          { id: "m1", name: "M1", contextWindow: 8000 },
          { id: "m2", name: "M2", contextWindow: 8000 },
        ];
      }
      return [{ id: "m1", name: "M1", contextWindow: 8000 }];
    },
  };
  ctx.llm.registerAdapter(["our-free-model"], adapter);
  globalThis.__ofmTestEmit = () => ctx.emit("llm/adapters-updated");
}
`,
    );
    mkdirSync(path.join(xrkHome, "our-free-model"), { recursive: true });
    const settingsPath = path.join(xrkHome, "our-free-model", "settings.json");
    writeFileSync(
      settingsPath,
      JSON.stringify({
        version: 1,
        enabled: true,
        forward: { enabled: true, host: "127.0.0.1", port: 19991 },
        forwardKey: "k1",
      }),
    );

    const syncCommunityLlmProvider = vi.fn(async () => undefined);
    await tryApplyOurFreeModelHost(pkgRoot, "dsh-our-free-model", {
      syncCommunityLlmProvider,
      xrkHome,
    });
    await vi.waitFor(() => {
      expect(syncCommunityLlmProvider).toHaveBeenCalled();
    });
    expect(syncCommunityLlmProvider.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        baseUrl: "http://127.0.0.1:19991/v1",
      }),
    );

    // Simulate forward rebind writing port:0 before the bound port is persisted.
    writeFileSync(
      settingsPath,
      JSON.stringify({
        version: 1,
        enabled: true,
        forward: { enabled: true, host: "127.0.0.1", port: 0 },
      }),
    );
    const before = syncCommunityLlmProvider.mock.calls.length;
    (
      globalThis as { __ofmExpandModels?: boolean; __ofmTestEmit?: () => void }
    ).__ofmExpandModels = true;
    (
      globalThis as { __ofmTestEmit?: () => void }
    ).__ofmTestEmit?.();
    await vi.waitFor(() => {
      expect(syncCommunityLlmProvider.mock.calls.length).toBeGreaterThan(before);
    });
    const last =
      syncCommunityLlmProvider.mock.calls[
        syncCommunityLlmProvider.mock.calls.length - 1
      ]?.[0];
    expect(last).toEqual(
      expect.objectContaining({
        providerId: "our-free-model",
        baseUrl: "http://127.0.0.1:19991/v1",
        models: expect.arrayContaining([
          expect.objectContaining({ id: "m2" }),
        ]),
      }),
    );
  });

  it("exposes connection.admit so OFM trust fence does not 503", async () => {
    const pkgRoot = mkdtempSync(path.join(tmpdir(), "ofm-admit-"));
    temps.push(pkgRoot);
    writeFileSync(
      path.join(pkgRoot, "index.js"),
      `export function apply(ctx) {
  const connection = ctx.connection ?? ctx.get("connection");
  if (typeof connection?.admit !== "function") {
    throw new Error("connection.admit missing");
  }
  // Same unwrap as OFM src/trust.js rejectionFor.
  const admission = connection.admit({});
  const status =
    admission && typeof admission === "object" ? admission.rejection : undefined;
  if (status !== undefined) throw new Error("admit unexpectedly rejected");
  ctx.webServer.register({
    kind: "prefix",
    path: "/api/our-free-model",
    methods: ["GET"],
    handler: async (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, admission: "pass" }));
    },
  });
}
`,
    );
    const contribution = await tryApplyOurFreeModelHost(
      pkgRoot,
      "dsh-our-free-model",
      {},
    );
    expect(contribution?.http?.length).toBe(1);
  });

  it("bridges connection.fetch.register onto HTTP contribution", async () => {
    const pkgRoot = mkdtempSync(path.join(tmpdir(), "ofm-fetch-"));
    temps.push(pkgRoot);
    writeFileSync(
      path.join(pkgRoot, "index.js"),
      `export function apply(ctx) {
  const connection = ctx.connection ?? ctx.get("connection");
  connection.fetch.register({
    path: "/api/channel-pack",
    methods: ["POST"],
    async fetch(request) {
      const msg = await request.json();
      return Response.json({
        type: "server-response",
        rpcId: msg.rpcId,
        result: { ok: true, value: { method: msg.payload?.method } },
      });
    },
  });
}
`,
    );

    const contribution = await tryApplyOurFreeModelHost(
      pkgRoot,
      "dsh-our-free-model",
      {},
    );
    expect(contribution?.meta.httpPrefixes).toContain("/api/channel-pack");
    expect(contribution?.http?.length).toBe(1);
    const row = contribution!.http![0]!;
    expect(row.match("/api/channel-pack")).toBe(true);
    expect(row.match("/api/channel-pack/captcha-carrier")).toBe(false);

    const { createServer } = await import("node:http");
    const body = JSON.stringify({
      type: "client-request",
      rpcId: "t1",
      method: "channel-pack",
      payload: { method: "provider.status", payload: { providers: ["codearts"] } },
    });
    await new Promise<void>((resolve, reject) => {
      const server = createServer(async (req, res) => {
        try {
          const handled = await row.handle(req, res, "/api/channel-pack");
          expect(handled).toBe(true);
        } catch (err) {
          reject(err);
        }
      });
      server.listen(0, "127.0.0.1", async () => {
        try {
          const addr = server.address();
          if (!addr || typeof addr === "string") throw new Error("no-port");
          const response = await fetch(
            `http://127.0.0.1:${addr.port}/api/channel-pack`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body,
            },
          );
          expect(response.status).toBe(200);
          const json = (await response.json()) as {
            rpcId: string;
            result: { ok: boolean; value: { method: string } };
          };
          expect(json.rpcId).toBe("t1");
          expect(json.result).toEqual({
            ok: true,
            value: { method: "provider.status" },
          });
          // POST-only route must claim GET (405) — not fall through incomplete.
          const getRes = await fetch(
            `http://127.0.0.1:${addr.port}/api/channel-pack`,
            { method: "GET" },
          );
          expect(getRes.status).toBe(405);
          const getBody = (await getRes.json()) as {
            ok: boolean;
            error: string;
            allow: string[];
          };
          expect(getBody).toEqual({
            ok: false,
            error: "method not allowed",
            allow: ["POST"],
          });
          resolve();
        } catch (err) {
          reject(err);
        } finally {
          server.close();
        }
      });
    });
  });

  it("returns undefined for non-ofm packages", async () => {
    const pkgRoot = mkdtempSync(path.join(tmpdir(), "ofm-skip-"));
    temps.push(pkgRoot);
    writeFileSync(path.join(pkgRoot, "index.js"), "export function apply() {}");
    expect(
      await tryApplyOurFreeModelHost(pkgRoot, "dsh-something-else", {}),
    ).toBeUndefined();
  });

  it("provides profileContext, credentials, and attachments for channel-pack", async () => {
    const pkgRoot = mkdtempSync(path.join(tmpdir(), "ofm-profile-"));
    const xrkHome = mkdtempSync(path.join(tmpdir(), "ofm-home-profile-"));
    temps.push(pkgRoot, xrkHome);
    writeFileSync(
      path.join(pkgRoot, "index.js"),
      `export async function apply(ctx) {
  const profile = ctx.get("profileContext");
  if (!profile || (profile.name !== "web" && profile.name !== "web-desktop") || typeof profile.home !== "string") {
    throw new Error("profileContext missing");
  }
  const att = ctx.get("attachments");
  if (typeof att?.imageHostPath !== "function" || typeof att?.readImage !== "function" || typeof att?.saveImage !== "function") {
    throw new Error("attachments missing");
  }
  const settings = ctx.get("settings");
  if (typeof settings?.configure !== "function" || typeof settings?.register === "function") {
    throw new Error("settings seat should configure without legacy register");
  }
  const creds = ctx.get("credentials");
  await creds.set("CH_TEST", "v1");
  const desc = await creds.describe("CH_TEST");
  if (!desc?.configured || desc.source !== "local") {
    throw new Error("credentials.describe failed");
  }
  await creds.unset("CH_TEST");
  const after = await creds.describe("CH_TEST");
  if (after?.configured) throw new Error("credentials.unset failed");
  ctx.llm.registerAdapter(["our-free-model"], {
    async listModels() { return []; },
  });
}
`,
    );
    const contribution = await tryApplyOurFreeModelHost(
      pkgRoot,
      "dsh-our-free-model",
      { xrkHome },
    );
    expect(contribution?.meta.id).toBe("dsh-our-free-model-host");
  });

  it("seeds forward settings with distribution managed", async () => {
    const pkgRoot = mkdtempSync(path.join(tmpdir(), "ofm-managed-"));
    const xrkHome = mkdtempSync(path.join(tmpdir(), "ofm-home-managed-"));
    temps.push(pkgRoot, xrkHome);
    writeFileSync(
      path.join(pkgRoot, "index.js"),
      `export function apply(ctx) {
  ctx.llm.registerAdapter(["our-free-model"], {
    async listModels() { return []; },
  });
}
`,
    );
    mkdirSync(path.join(xrkHome, "our-free-model"), { recursive: true });
    writeFileSync(
      path.join(xrkHome, "our-free-model", "settings.json"),
      JSON.stringify({
        version: 1,
        distribution: "self",
        forward: { enabled: false, host: "127.0.0.1", port: 0 },
      }),
    );

    await tryApplyOurFreeModelHost(pkgRoot, "dsh-our-free-model", { xrkHome });
    const seeded = JSON.parse(
      readFileSync(
        path.join(xrkHome, "our-free-model", "settings.json"),
        "utf8",
      ),
    ) as {
      distribution?: string;
      forward?: { enabled?: boolean };
    };
    expect(seeded.distribution).toBe("managed");
    expect(seeded.forward?.enabled).toBe(true);
  });
});
