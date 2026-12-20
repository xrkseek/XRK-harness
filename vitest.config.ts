import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = path.dirname(fileURLToPath(import.meta.url));

/** Map workspace packages to TypeScript sources for Vitest. */
function pkg(name: string, rel: string): [string, string] {
  return [`@xrkseek/${name}`, path.join(root, rel)];
}

export default defineConfig({
  resolve: {
    alias: Object.fromEntries([
      pkg("kernel", "packages/kernel/src/index.ts"),
      pkg("compose", "packages/compose/src/index.ts"),
      pkg("protocol", "packages/protocol/src/index.ts"),
      pkg("a2a", "packages/a2a/src/index.ts"),
      ["@xrkseek/core-session/invariant", path.join(root, "packages/core/session/src/invariant.ts")],
      pkg("core-session", "packages/core/session/src/index.ts"),
      pkg("core-tools", "packages/core/tools/src/index.ts"),
      pkg("core-system-prompt", "packages/core/system-prompt/src/index.ts"),
      ["@xrkseek/core-agent-loop/invariant", path.join(root, "packages/core/agent-loop/src/invariant.ts")],
      pkg("core-agent-loop", "packages/core/agent-loop/src/index.ts"),
      pkg("core-agent", "packages/core/agent/src/index.ts"),
      pkg("runtime-invariants", "packages/runtime-diagnostics/invariants/src/index.ts"),
      pkg("llm", "packages/llm/llm/src/index.ts"),
      pkg("llm-replay", "packages/llm/replay/src/index.ts"),
      pkg("llm-openai-compatible", "packages/llm/openai-compatible/src/index.ts"),
      pkg("llm-openai-responses", "packages/llm/openai-responses/src/index.ts"),
      pkg("llm-anthropic", "packages/llm/anthropic/src/index.ts"),
      pkg("llm-gemini", "packages/llm/gemini/src/index.ts"),
      pkg("llm-deepseek", "packages/llm/deepseek/src/index.ts"),
      pkg("llm-registry", "packages/llm/registry/src/index.ts"),
      pkg("exec-fs", "packages/exec/fs/src/index.ts"),
      pkg("exec-web", "packages/exec/web/src/index.ts"),
      pkg("exec-lsp", "packages/exec/lsp/src/index.ts"),
      pkg("exec-pty", "packages/exec/pty/src/index.ts"),
      pkg("exec-subprocess", "packages/exec/subprocess/src/index.ts"),
      // DSH-compatibility layer (`packages/stubs/*`). These packages ship a
      // real `src/` but their `main` points at a `lib/` that only exists after
      // a build, so tests resolve the sources directly like the core/* set above.
      pkg("xrk-agent", "packages/stubs/xrk-agent/src/index.ts"),
      pkg("xrk-commands", "packages/stubs/xrk-commands/src/index.ts"),
      // xrk-llm / xrk-session: longer subpaths must land before package roots
      // (Object.fromEntries keeps first-key order; Vite alias is prefix-matched).
      pkg("xrk-scope", "packages/stubs/xrk-scope/src/index.ts"),
      pkg("xrk-session-projection", "packages/stubs/xrk-session-projection/src/index.ts"),
      pkg("xrk-token-meter", "packages/stubs/xrk-token-meter/src/index.ts"),
      pkg("xrk-tools", "packages/stubs/xrk-tools/src/index.ts"),
      pkg("xrk-typert-protocol", "packages/stubs/xrk-typert-protocol/src/index.ts"),
      pkg("exec-shell", "packages/exec/shell/src/index.ts"),
      pkg("exec-sandbox", "packages/exec/sandbox/src/index.ts"),
      // Subpath first: Vite aliases are prefix-matched in insertion order, so a
      // package-root entry would otherwise swallow `/browser` and point at the
      // DOM-free Node entry.
      pkg("exec-voice/capture", "packages/exec/voice/src/browser/wav-capture.ts"),
      pkg("exec-voice", "packages/exec/voice/src/index.ts"),
      ["@xrkseek/secrets/redact", path.join(root, "packages/util/secrets/src/redact.ts")],
      pkg("secrets", "packages/util/secrets/src/index.ts"),
      pkg("exec-environment", "packages/exec/environment/src/index.ts"),
      pkg("workspace", "packages/workspace/src/index.ts"),
      pkg("policy", "packages/policy/src/index.ts"),
      pkg("code-runtime", "packages/code-runtime/src/index.ts"),
      pkg("mcp", "packages/mcp/src/index.ts"),
      pkg("attachment", "packages/attachment/src/index.ts"),
      pkg("attachment-local", "packages/attachment-local/src/index.ts"),
      pkg("testkit", "packages/testkit/src/index.ts"),
      pkg("server-config", "packages/server/config/src/index.ts"),
      pkg("server-loader", "packages/server/loader/src/index.ts"),
      pkg("server-http/sidebar", "packages/server/http/src/sidebar/index.ts"),
      pkg("server-http", "packages/server/http/src/index.ts"),
      pkg("dsh-compat", "packages/dsh-compat/src/index.ts"),
      pkg("server-face", "packages/server/face/src/index.ts"),
      pkg("server-host", "packages/server/host/src/index.ts"),
      pkg("im-gateway-contract", "packages/im-gateway-contract/src/index.ts"),
      pkg("session-projection", "packages/session/session-projection/src/index.ts"),
      pkg("web-runtime", "packages/web-runtime/src/index.ts"),
      pkg("harness", "packages/sdk/src/index.ts"),
      pkg("client-ui-slots", "packages/client/ui-slots/src/index.ts"),
      pkg("client-ui-primitives", "packages/client/ui-primitives/src/index.ts"),
      pkg("preset-minimal", "presets/minimal/preset.ts"),
      pkg("preset-harness", "presets/harness/preset.ts"),
      pkg("preset-server", "presets/server/preset.ts"),
      ["@xrkseek/xrk-file-reference/types", path.join(root, "packages/context/file-reference/src/types.ts")],
      ["@xrkseek/xrk-file-reference/grammar", path.join(root, "packages/context/file-reference/src/grammar.ts")],
      ["@xrkseek/xrk-file-reference-local/search", path.join(root, "packages/context/file-reference-local/src/search.ts")],
      ["@xrkseek/xrk-session-reference/config", path.join(root, "packages/context/session-reference/src/config.ts")],
      ["@xrkseek/xrk-session-reference/uri", path.join(root, "packages/context/session-reference/src/uri.ts")],
      ["@xrkseek/xrk-session-reference/types", path.join(root, "packages/context/session-reference/src/types.ts")],
      // stubs lib/ is gitignored — keep Vitest on TypeScript sources.
      // Longer subpaths before package roots (Vite alias is prefix-matched;
      // Object.fromEntries keeps first-key insertion order on overwrite).
      ["@xrkseek/xrk-session/surface", path.join(root, "packages/stubs/xrk-session/src/surface.ts")],
      ["@xrkseek/xrk-session/types", path.join(root, "packages/stubs/xrk-session/src/types.ts")],
      ["@xrkseek/xrk-session", path.join(root, "packages/stubs/xrk-session/src/index.ts")],
      [
        "@xrkseek/xrk-host-apiproxy/api/events.schema",
        path.join(root, "packages/stubs/xrk-host-apiproxy/src/api/events.schema.ts"),
      ],
      [
        "@xrkseek/xrk-host-apiproxy/api/rpc.schema",
        path.join(root, "packages/stubs/xrk-host-apiproxy/src/api/rpc.schema.ts"),
      ],
      ["@xrkseek/xrk-host-apiproxy/api", path.join(root, "packages/stubs/xrk-host-apiproxy/src/api/index.ts")],
      ["@xrkseek/xrk-host-apiproxy/client", path.join(root, "packages/stubs/xrk-host-apiproxy/src/fetch/client.ts")],
      ["@xrkseek/xrk-host-apiproxy", path.join(root, "packages/stubs/xrk-host-apiproxy/src/index.ts")],
      ["@xrkseek/xrk-workflow", path.join(root, "packages/stubs/xrk-workflow/src/index.ts")],
      ["@xrkseek/xrk-llm/message", path.join(root, "packages/stubs/xrk-llm/src/message.ts")],
      ["@xrkseek/xrk-llm/src/error.ts", path.join(root, "packages/stubs/xrk-llm/src/error.ts")],
      ["@xrkseek/xrk-llm", path.join(root, "packages/stubs/xrk-llm/src/index.ts")],
      // Community Cordis host remaps (WorkBuddy lib/*) — mirror host-module-remap-hook.
      [
        "@deepseek-ai/dsh-atomic-write",
        path.join(root, "packages/stubs/xrk-atomic-write/src/index.ts"),
      ],
      [
        "@deepseek-ai/dsh-home-paths",
        path.join(root, "packages/util/home-paths/src/index.ts"),
      ],
      ["@deepseek-ai/dsh-llm", path.join(root, "packages/stubs/xrk-llm/src/index.ts")],
      [
        "@deepseek-ai/dsh-llm-pi-ai",
        path.join(root, "packages/stubs/xrk-llm-pi-ai/src/index.ts"),
      ],
      ["@deepseek-ai/schemastery", path.join(root, "packages/schemastery/src/index.ts")],
      ["@deepseek-ai/cordis", path.join(root, "packages/cordis/src/index.ts")],
      // Real pi-ai (stub re-exports it). Do not alias earendil → xrk-pi-ai or
      // the shim's `export * from "@earendil-works/pi-ai"` loops onto itself.
      [
        "@earendil-works/pi-ai/api/openai-completions.lazy",
        path.join(
          root,
          "packages/stubs/xrk-pi-ai/node_modules/@earendil-works/pi-ai/dist/api/openai-completions.lazy.js",
        ),
      ],
      [
        "@earendil-works/pi-ai",
        path.join(
          root,
          "packages/stubs/xrk-pi-ai/node_modules/@earendil-works/pi-ai/dist/index.js",
        ),
      ],
      ["@xrkseek/xrk-pi-ai", path.join(root, "packages/stubs/xrk-pi-ai/src/index.ts")],
      [
        "@xrkseek/xrk-pi-ai/api/openai-completions.lazy",
        path.join(root, "packages/stubs/xrk-pi-ai/src/openai-completions.ts"),
      ],
      [
        "@xrkseek/xrk-llm-pi-ai",
        path.join(root, "packages/stubs/xrk-llm-pi-ai/src/index.ts"),
      ],
      [
        "@xrkseek/xrk-atomic-write",
        path.join(root, "packages/stubs/xrk-atomic-write/src/index.ts"),
      ],
      ["@xrkseek/xrk-home-paths", path.join(root, "packages/util/home-paths/src/index.ts")],
    ]),
  },
  test: {
    include: [
      "packages/**/tests/**/*.test.ts",
      "presets/**/tests/**/*.test.ts",
      "apps/**/tests/**/*.test.ts",
      "extensions/**/tests/**/*.test.mjs",
      "scripts/**/*.test.ts",
      "evals/**/*.track.test.ts",
    ],
    globals: false,
    pool: "forks",
    // Full `pnpm check` parallel load: Host/git/shell cases often need >5s.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Cap forks so Windows under full suite does not starve pwsh/node (yield
    // tests return "still running" for a 1-line echo when the machine is busy).
    poolOptions: {
      forks: {
        maxForks: Math.max(2, Math.min(6, (os.cpus()?.length ?? 4) - 1)),
        minForks: 1,
      },
    },
  },
});
