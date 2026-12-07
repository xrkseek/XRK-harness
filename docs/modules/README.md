# 模块地图

> **读者**：贡献者 · 维护者

包文件地图。规格在上一级 `docs/`；此处只标实现落点。身份标准见 [audiences.md](../audiences.md)。

## 怎么用

1. 先看 [status.md](../status.md) 该域是否「能跑」。  
2. 契约看规格列。  
3. 排障打开对应笔记（有则读文件表，无则读包 README + `src/index.ts`）。

## 有独立文件地图的包

| 包 | 笔记 | 规格 |
| --- | --- | --- |
| `@xrkseek/session-projection` | [session-projection.md](./session-projection.md) | 投影驱动缝（状态/视图；含 Face `turnOutline`） |
| `@xrkseek/server-face` | [server-face.md](./server-face.md) | [host-face.md](../host-face.md) |
| `@xrkseek/server-host` | [server-host.md](./server-host.md) | [host-preset.md](../host-preset.md) · [http-api.md](../http-api.md) |
| `@xrkseek/server-loader` | [server-loader.md](./server-loader.md) | [plugin-loader.md](../plugin-loader.md) |
| `@xrkseek/server-config` | env 见 host 笔记 | [http-api.md](../http-api.md) |
| `@xrkseek/mcp` | [mcp.md](./mcp.md) | [policy.md](../policy.md) |
| `@xrkseek/attachment` | [attachment.md](./attachment.md) | [protocol-events.md](../protocol-events.md) · [host-face.md](../host-face.md) |
| `@xrkseek/xrk-file-reference` 等 | [references.md](./references.md) | [host-face.md](../host-face.md) · `packages/context/*` |

## 全包索引（43）

路径相对 `packages/`。未单列笔记的包以 README + `src/index.ts` 为准。

| 路径 | npm | 规格 / 入口 |
| --- | --- | --- |
| `plug/` | `@xrkseek/plug` | [open-platform.md](../open-platform.md) · [plugin-surface-map.md](../plugin-surface-map.md) |
| `kernel/` | `@xrkseek/kernel` | [architecture.md](../architecture.md) |
| `protocol/` | `@xrkseek/protocol` | [protocol-events.md](../protocol-events.md) |
| `a2a/` | `@xrkseek/a2a` | A2A 出站：context 持久 · history · 环路上限；harness preset 默认挂工具 |
| `im-gateway-contract/` | `@xrkseek/im-gateway-contract` | IM Host↔sidecar 契约（health/relay/auth）；样板 mock；见 [im-gateway-sidecar](../im-gateway-sidecar.md) |
| `spill/` | `@xrkseek/spill` | 工具结果 spill：locator · LocalSpillStore · applySpillPolicy（策略≠存储） |
| `session-format/` | `@xrkseek/session-format` | 相邻迁移链 · 制品探测；sqlite schema 0→1→2→3；**互通≠Format V3**（ADR-0009） |
| `compose/` | `@xrkseek/compose` | [compose.md](../compose.md) |
| `session/session-projection/` | `@xrkseek/session-projection` | [session-projection.md](./session-projection.md) |
| `session/session-telemetry/` | `@xrkseek/session-telemetry` | [session-telemetry.md](../session-telemetry.md) |
| `core/session/` | `@xrkseek/core-session` | [session.md](../session.md) · [session-log.md](../session-log.md) · [session-compaction.md](../session-compaction.md) |
| `core/agent/` | `@xrkseek/core-agent` | [session-api.md](../session-api.md) |
| `core/agent-loop/` | `@xrkseek/core-agent-loop` | [tool-pipeline.md](../tool-pipeline.md) |
| `core/tools/` | `@xrkseek/core-tools` | [tool-pipeline.md](../tool-pipeline.md) · [tool-settlement.md](../tool-settlement.md) |
| `core/system-prompt/` | `@xrkseek/core-system-prompt` | [workspace-inject.md](../workspace-inject.md) |
| `llm/llm/` | `@xrkseek/llm` | [llm-provider-registry.md](../llm-provider-registry.md) |
| `llm/openai-compatible/` | `@xrkseek/llm-openai-compatible` | [llm-openai-compatible.md](../llm-openai-compatible.md) |
| `llm/openai-responses/` | `@xrkseek/llm-openai-responses` | [llm-provider-registry.md](../llm-provider-registry.md) |
| `llm/anthropic/` | `@xrkseek/llm-anthropic` | [llm-provider-registry.md](../llm-provider-registry.md) |
| `llm/gemini/` | `@xrkseek/llm-gemini` | [llm-provider-registry.md](../llm-provider-registry.md) |
| `llm/deepseek/` | `@xrkseek/llm-deepseek` | [llm-deepseek.md](../llm-deepseek.md) |
| `llm/replay/` | `@xrkseek/llm-replay` | 测试夹具 |
| `llm/registry/` | `@xrkseek/llm-registry` | [llm-provider-registry.md](../llm-provider-registry.md) |
| `mcp/` | `@xrkseek/mcp` | [mcp.md](./mcp.md) · [policy.md](../policy.md) |
| `attachment/` | `@xrkseek/attachment` | [attachment.md](./attachment.md) |
| `exec/fs/` | `@xrkseek/exec-fs` | [seams.md](../seams.md) |
| `exec/web/` | `@xrkseek/exec-web` | [web-tools.md](../web-tools.md) · [seams.md](../seams.md) |
| `exec/computer-use/` | `@xrkseek/exec-computer-use` | [computer-use.md](../computer-use.md) · [seams.md](../seams.md) |
| `exec/voice/` | `@xrkseek/exec-voice` | [voice.md](../voice.md) · [seams.md](../seams.md) |
| `exec/image-gen/` | `@xrkseek/exec-image-gen` | [image-gen.md](../image-gen.md) · [seams.md](../seams.md) |
| `exec/video-gen/` | `@xrkseek/exec-video-gen` | [video-gen.md](../video-gen.md) · [seams.md](../seams.md) |
| `exec/video-analyze/` | `@xrkseek/exec-video-analyze` | [video-analyze.md](../video-analyze.md) · [seams.md](../seams.md) |
| `exec/memory/` | `@xrkseek/exec-memory` | [curated-memory.md](../curated-memory.md) · [seams.md](../seams.md) |
| `exec/environment/` | `@xrkseek/exec-environment` | [sandbox.md](../sandbox.md) · [seams.md](../seams.md) |
| `exec/lsp/` | `@xrkseek/exec-lsp` | [lsp-tools.md](../lsp-tools.md) · [seams.md](../seams.md) |
| `exec/pty/` | `@xrkseek/exec-pty` | [pty-tools.md](../pty-tools.md) · [seams.md](../seams.md) |
| `exec/subprocess/` | `@xrkseek/exec-subprocess` | [seams.md](../seams.md) |
| `exec/ssh/` | `@xrkseek/exec-ssh` | [seams.md](../seams.md) · [configuration.md](../configuration.md) |
| `exec/shell/` | `@xrkseek/exec-shell` | [shell-jobs.md](../shell-jobs.md) |
| `exec/sandbox/` | `@xrkseek/exec-sandbox` | [sandbox.md](../sandbox.md) · [seams.md](../seams.md) |
| `workspace/` | `@xrkseek/workspace` | [workspace-inject.md](../workspace-inject.md) · [slash-recipes.md](../slash-recipes.md) |
| `policy/` | `@xrkseek/policy` | [policy.md](../policy.md) |
| `code-runtime/` | `@xrkseek/code-runtime` | [code-mode.md](../code-mode.md) |
| `runtime-diagnostics/invariants/` | `@xrkseek/runtime-invariants` | Face/Host 包自有不变量；`XRK_INVARIANTS_FAIL_FAST` |
| `context/context-fragments/` | `@xrkseek/context-fragments` | [context-fragments.md](../context-fragments.md) |
| `web-runtime/` | `@xrkseek/web-runtime` | 验证台算法（非产品壳） |
| `server/http/` | `@xrkseek/server-http` | [http-api.md](../http-api.md) |
| `server/loader/` | `@xrkseek/server-loader` | [server-loader.md](./server-loader.md) |
| `server/cron/` | `@xrkseek/server-cron` | [cron.md](../cron.md) |
| `server/host/` | `@xrkseek/server-host` | [server-host.md](./server-host.md) |
| `server/config/` | `@xrkseek/server-config` | [http-api.md](../http-api.md) |
| `server/face/` | `@xrkseek/server-face` | [server-face.md](./server-face.md) |
| `sdk/` | `@xrkseek/harness` | 包 README |
| `testkit/` | `@xrkseek/testkit` | [testing.md](../testing.md) |

Python 客户端不在本表：`sdks/python`（`HarnessClient`），见 [http-api.md](../http-api.md)。

apps：`cli` · `web`（产品壳）· `console`（Face 验证台）。`packages/client` 与 `apps/web` 成对。presets：`minimal` · `harness` · `server`。

## 术语

| 术语 | 含义（本仓） |
| --- | --- |
| Session 真源 | `SessionStore` 事件日志 |
| Face | Unary RPC + mux/host WS |
| Wire 投影 | 内部事件 → 壳协议 |
| Process 插件 | `server-loader` 的 `RegisteredPlugin` |
| soft 降级 | 空/null 成功形，不是 NI |
| NI | `ok:false` + `error.code: not-implemented`（或专用码） |

---

# Module Maps

> **Audience**: Contributors · Maintainers

Package file maps. Contracts live in parent `docs/`; this page only points to implementation. Audience standard: [audiences.md](../audiences.md).

## How to use

1. Check [status.md](../status.md) whether the domain is Working.  
2. Read the contract column.  
3. For triage, open the matching note (file table if present; else package README + `src/index.ts`).

## Packages with dedicated maps

| Package | Note | Spec |
| --- | --- | --- |
| `@xrkseek/session-projection` | [session-projection.md](./session-projection.md) | Projection drive seam (state/view; Face `turnOutline`) |
| `@xrkseek/server-face` | [server-face.md](./server-face.md) | [host-face.md](../host-face.md) |
| `@xrkseek/server-host` | [server-host.md](./server-host.md) | [host-preset.md](../host-preset.md) · [http-api.md](../http-api.md) |
| `@xrkseek/server-loader` | [server-loader.md](./server-loader.md) | [plugin-loader.md](../plugin-loader.md) |
| `@xrkseek/server-config` | env in host note | [http-api.md](../http-api.md) |
| `@xrkseek/mcp` | [mcp.md](./mcp.md) | [policy.md](../policy.md) |
| `@xrkseek/attachment` | [attachment.md](./attachment.md) | [protocol-events.md](../protocol-events.md) · [host-face.md](../host-face.md) |
| `@xrkseek/xrk-file-reference` etc. | [references.md](./references.md) | [host-face.md](../host-face.md) · `packages/context/*` |

## Full package index (43)

Paths relative to `packages/`. Packages without a dedicated note use README + `src/index.ts`.

| Path | npm | Spec · entry |
| --- | --- | --- |
| `plug/` | `@xrkseek/plug` | [open-platform.md](../open-platform.md) · [plugin-surface-map.md](../plugin-surface-map.md) |
| `kernel/` | `@xrkseek/kernel` | [architecture.md](../architecture.md) |
| `protocol/` | `@xrkseek/protocol` | [protocol-events.md](../protocol-events.md) |
| `a2a/` | `@xrkseek/a2a` | A2A outbound: context persistence · history · anti-loop; harness preset registers tools by default |
| `im-gateway-contract/` | `@xrkseek/im-gateway-contract` | IM Host↔sidecar contract (health/relay/auth); mock sample; see [im-gateway-sidecar](../im-gateway-sidecar.md) |
| `spill/` | `@xrkseek/spill` | Tool-result spill: locator · LocalSpillStore · applySpillPolicy (policy ≠ storage) |
| `session-format/` | `@xrkseek/session-format` | Adjacent migration chain · artifact detect; sqlite schema 0→1→2→3; **interop≠Format V3** (ADR-0009) |
| `compose/` | `@xrkseek/compose` | [compose.md](../compose.md) |
| `session/session-projection/` | `@xrkseek/session-projection` | [session-projection.md](./session-projection.md) |
| `session/session-telemetry/` | `@xrkseek/session-telemetry` | [session-telemetry.md](../session-telemetry.md) |
| `core/session/` | `@xrkseek/core-session` | [session.md](../session.md) · [session-log.md](../session-log.md) · [session-compaction.md](../session-compaction.md) |
| `core/agent/` | `@xrkseek/core-agent` | [session-api.md](../session-api.md) |
| `core/agent-loop/` | `@xrkseek/core-agent-loop` | [tool-pipeline.md](../tool-pipeline.md) |
| `core/tools/` | `@xrkseek/core-tools` | [tool-pipeline.md](../tool-pipeline.md) · [tool-settlement.md](../tool-settlement.md) |
| `core/system-prompt/` | `@xrkseek/core-system-prompt` | [workspace-inject.md](../workspace-inject.md) |
| `llm/llm/` | `@xrkseek/llm` | [llm-provider-registry.md](../llm-provider-registry.md) |
| `llm/openai-compatible/` | `@xrkseek/llm-openai-compatible` | [llm-openai-compatible.md](../llm-openai-compatible.md) |
| `llm/openai-responses/` | `@xrkseek/llm-openai-responses` | [llm-provider-registry.md](../llm-provider-registry.md) |
| `llm/anthropic/` | `@xrkseek/llm-anthropic` | [llm-provider-registry.md](../llm-provider-registry.md) |
| `llm/gemini/` | `@xrkseek/llm-gemini` | [llm-provider-registry.md](../llm-provider-registry.md) |
| `llm/deepseek/` | `@xrkseek/llm-deepseek` | [llm-deepseek.md](../llm-deepseek.md) |
| `llm/replay/` | `@xrkseek/llm-replay` | Test fixtures |
| `llm/registry/` | `@xrkseek/llm-registry` | [llm-provider-registry.md](../llm-provider-registry.md) |
| `mcp/` | `@xrkseek/mcp` | [mcp.md](./mcp.md) · [policy.md](../policy.md) |
| `attachment/` | `@xrkseek/attachment` | [attachment.md](./attachment.md) |
| `exec/fs/` | `@xrkseek/exec-fs` | [seams.md](../seams.md) |
| `exec/web/` | `@xrkseek/exec-web` | [web-tools.md](../web-tools.md) · [seams.md](../seams.md) |
| `exec/computer-use/` | `@xrkseek/exec-computer-use` | [computer-use.md](../computer-use.md) · [seams.md](../seams.md) |
| `exec/voice/` | `@xrkseek/exec-voice` | [voice.md](../voice.md) · [seams.md](../seams.md) |
| `exec/image-gen/` | `@xrkseek/exec-image-gen` | [image-gen.md](../image-gen.md) · [seams.md](../seams.md) |
| `exec/video-gen/` | `@xrkseek/exec-video-gen` | [video-gen.md](../video-gen.md) · [seams.md](../seams.md) |
| `exec/video-analyze/` | `@xrkseek/exec-video-analyze` | [video-analyze.md](../video-analyze.md) · [seams.md](../seams.md) |
| `exec/memory/` | `@xrkseek/exec-memory` | [curated-memory.md](../curated-memory.md) · [seams.md](../seams.md) |
| `exec/environment/` | `@xrkseek/exec-environment` | [sandbox.md](../sandbox.md) · [seams.md](../seams.md) |
| `exec/lsp/` | `@xrkseek/exec-lsp` | [lsp-tools.md](../lsp-tools.md) · [seams.md](../seams.md) |
| `exec/pty/` | `@xrkseek/exec-pty` | [pty-tools.md](../pty-tools.md) · [seams.md](../seams.md) |
| `exec/subprocess/` | `@xrkseek/exec-subprocess` | [seams.md](../seams.md) |
| `exec/ssh/` | `@xrkseek/exec-ssh` | [seams.md](../seams.md) · [configuration.md](../configuration.md) |
| `exec/shell/` | `@xrkseek/exec-shell` | [shell-jobs.md](../shell-jobs.md) |
| `exec/sandbox/` | `@xrkseek/exec-sandbox` | [sandbox.md](../sandbox.md) · [seams.md](../seams.md) |
| `workspace/` | `@xrkseek/workspace` | [workspace-inject.md](../workspace-inject.md) · [slash-recipes.md](../slash-recipes.md) |
| `policy/` | `@xrkseek/policy` | [policy.md](../policy.md) |
| `code-runtime/` | `@xrkseek/code-runtime` | [code-mode.md](../code-mode.md) |
| `runtime-diagnostics/invariants/` | `@xrkseek/runtime-invariants` | Face/Host package-owned invariants; `XRK_INVARIANTS_FAIL_FAST` |
| `context/context-fragments/` | `@xrkseek/context-fragments` | [context-fragments.md](../context-fragments.md) |
| `web-runtime/` | `@xrkseek/web-runtime` | Console algorithms (not product shell) |
| `server/http/` | `@xrkseek/server-http` | [http-api.md](../http-api.md) |
| `server/loader/` | `@xrkseek/server-loader` | [server-loader.md](./server-loader.md) |
| `server/cron/` | `@xrkseek/server-cron` | [cron.md](../cron.md) |
| `server/host/` | `@xrkseek/server-host` | [server-host.md](./server-host.md) |
| `server/config/` | `@xrkseek/server-config` | [http-api.md](../http-api.md) |
| `server/face/` | `@xrkseek/server-face` | [server-face.md](./server-face.md) |
| `sdk/` | `@xrkseek/harness` | Package README |
| `testkit/` | `@xrkseek/testkit` | [testing.md](../testing.md) |

The Python client is outside this table: `sdks/python` (`HarnessClient`). See [http-api.md](../http-api.md).

apps: `cli` · `web` (product shell) · `console` (Face verification bench). `packages/client` pairs with `apps/web`. presets: `minimal` · `harness` · `server`.

## Terms

| Term | Meaning (this repo) |
| --- | --- |
| Session source of truth | `SessionStore` event log |
| Face | Unary RPC + mux/host WS |
| Wire projection | Internal events → shell protocol |
| Process plugin | `server-loader` `RegisteredPlugin` |
| soft degrade | Empty/null success shape, not NI |
| NI | `ok:false` + `error.code: not-implemented` (or a dedicated code) |
