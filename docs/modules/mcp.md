# Module: `@xrkseek/mcp`

> **读者**：贡献者 · 维护者（文件地图）；集成门禁见 [policy.md](../policy.md)

MCP **client**（stdio + streamable-http）。规格门禁：[policy.md](../policy.md)。包 README：[packages/mcp/README.md](../../packages/mcp/README.md)。

## 职责边界

| 做 | 不做 |
|----|------|
| 连 MCP server · list/call tools · list/read resources · URI templates | 不做 MCP server（本仓角色） |
| 命名 `mcp__<server>__<raw>` | 不静默覆盖 ToolRegistry 同名 |
| `connect` 前 `assertPolicyAllow(mcp.connect)` | 默认 deny；UI 在 Face/Host，不在本包。Host reconcile：**deny 时 park**（保留 desired、不 spawn、不记 warn failure） |
| resources 前 `assertPolicyAllow(mcp.resource)` | 默认 allow；ruleset `deny` + server names |
| Host 共享工具 `list_mcp_resources` / `list_mcp_resource_templates` / `read_mcp_resource` | 无已连 server 时卸 `mcp-resources` 插件 |
| `transport: "http"` → SDK `StreamableHTTPClientTransport` | SSE 走 SDK `reconnectionOptions`；进程级 supervisor 默认开（与 stdio 同策；可 `reconnect.enabled: false`） |
| `onToolsListChanged` / `registerMcpTools` 默认 watch | 拉表失败保留上一代；gave-up 才卸工具 |
| initialize 协商协议版本 · 空 client capabilities | 无 `tools` 能力 → 空表（不调 `tools/list`）；MethodNotFound 同空表 |
| `listTools` 分页排空 | 重复 cursor / 超 `MAX_TOOLS_LIST_PAGES` 拒绝 |
| stdio / HTTP `Client.onclose` 有界退避重连 | 首次 `connect()` 失败 fail-closed；disabled / 帽满 → `gave-up` |
| HTTP 设备码 OAuth（RFC 8628）：登录 · 落盘 · 到期 refresh | 不在包内开 UI；CLI 入口在 `apps/cli`（`xrkh mcp`）。Settings MCP 卡经 Face `mcp.oauth.*` 同路径（pending：取消 / 复制码 / 自动打开验证页；已登录：到期与 refresh 徽标；IdP 无 `device_authorization_endpoint` → 诚实错误，**不**冒充 auth-code+PKCE）。stdio 无 `auth`；未登录则匿名连接，不猜端点 |
| 端点缺失时按 RFC 9728 / RFC 8414 发现（`oauth-discovery.ts`） | 显式 flag / env 永远赢过发现；发现失败抛 `McpOAuthDiscoveryError`（不静默回退） |

`McpHttpOptions.reconnectionOptions` 原样传给 SDK（SSE 流恢复）。Host HTTP MCP 默认 `maxRetries: 2`。stdio/HTTP 默认 `reconnect.enabled: true`（`initialDelayMs` 500 · `maxDelayMs` 30s · `maxAttempts` 10）；稳定窗口 = `maxDelayMs`。Host `loadMcpToolPlugins` 在 list_changed / health 后就地更新 `plugin.tools` 并 `invalidateAll`；文件真源下 Face mutate → `reconcileMcpToolPlugins` 热挂载（`gave-up` 同 fingerprint 也会 replace）；health / 有界并行 `onConnectProgress` 推 `settings/document-updated`（行上 `connecting` → connected/failed；多台可交错）。**Spawn 不 await MCP**：HTTP/Face 先就绪；**env/config** 规格再后台 `reconcileMcpToolPlugins`；**文件真源**：`allowConnect` 产品默认开（Face schema base；无 `host-settings.json` 时 Host 同默认）→ Face `ensureMcpLiveIfIdle`（Host 就绪 / `settings.describe` / `/mcp`）热重挂，无需重启桌面；显式关 → 不自动拉起，需再打开 MCP 卡片头总开关并保存。Host 在 listen 后设约 **2.5s** `mcpBootQuietUntilMs`，idle ensure（含 splash `describe`）等窗口结束再 spawn，避免与首屏抢 CPU；显式 mutate / `syncMcpServers` 不受此门。`servers[].enabled === false` 的行保留在列表但不进入 `mcpDraftsToSpecs`（不连接）；单台开关走插件列表 `mcp:*` / Face `setFaceMcpServerEnabled`。

## 文件地图

| 文件 | 作用 | 关键契约 |
|------|------|----------|
| `index.ts` | 导出面 | |
| `client.ts` | `createMcpClient` · `parseMcpToolAnnotations` | 先 policy；stdio 代际 supervisor；initialize 协商协议 + 空 client capabilities；无 `tools` 能力 → 空表；`listResources` / `listResourceTemplates` / `readResource` + `mcp.resource`；`onToolsListChanged` / `onConnectionState`；可选 `imageAdmission`；listTools 透传 annotations |
| `types.ts` | `McpClient` · `McpToolInfo` · `McpResourceInfo` · `McpToolAnnotations` · `McpStdioOptions` · `McpHttpOptions` · `McpConnectionState` · 结果形 | |
| `list-tools.ts` | `drainToolsListPages` · `MAX_TOOLS_LIST_PAGES` · `isResourcesUnsupported` | 分页排空；重复 cursor / 超页硬顶拒绝 |
| `resources.ts` | `createMcpResourceTools` · `renderResourceResult` · `MCP_RESOURCES_PLUGIN_ID` | 三共享工具；blob 不进模型文案 |
| `project-content.ts` | 有序块投影；公开 barrel：`mapMcpCallContent` · `McpImageAdmission`；`projectMcpContent` 等为模块内实现 | image → AttachmentStore 或 diagnostic text；禁 JSON dump base64 |
| `oauth-device.ts` | `startDeviceAuthorization` · `pollDeviceToken` · `loginWithDeviceCode` · `refreshDeviceToken` · `McpDeviceTokenStore` · `mergeAuthHeaders` · `isTokenExpired` · `McpDeviceCodeError` | RFC 8628 表单请求；`authorization_pending` / `slow_down` 续等（interval 只增不减），`access_denied` / `expired_token` / 超 `expires_in` 立即失败；`fetch` · `now` · `sleep` · `signal` 全注入，测试不起真定时器；令牌写盘 tmp+rename 原子 + best-effort 0600；refresh 提前 60s |
| `oauth-discovery.ts` | `discoverDeviceCodeEndpoints` · `discoverProtectedResource` · `discoverAuthorizationServerMetadata` · `parseResourceMetadataChallenge` · `McpOAuthDiscoveryError` | RFC 9728 `/.well-known/oauth-protected-resource` → `authorization_servers` → RFC 8414 / OIDC metadata；只接受 https（localhost http 例外）；无 `device_authorization_endpoint` → `no-device-authorization-endpoint`（**不**冒充别的 grant） |
| `register.ts` | `registerMcpTools` · `mcpToolDefinition` | 显式同名 → skip；默认 watch；gave-up 卸工具；`annotations.readOnlyHint === true` → `isConcurrencySafe`；挂表时 **`exposure: deferred`**（进 LLM wire 须经 `tool_search`，见 [tool-pipeline.md](../tool-pipeline.md)） |

## 标准用法

```ts
const client = createMcpClient({
  serverName: "fs",
  command: "npx",
  args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
  policy, // 须 allow mcp.connect
});
await client.connect();
const wired = await registerMcpTools(registry, client);
// …
wired.dispose();
await client.dispose();
```

HTTP：

```ts
createMcpClient({
  transport: "http",
  serverName: "remote",
  url: "https://example.com/mcp",
  policy,
  auth, // 可选 McpHttpAuthProvider（设备码令牌）；stdio 忽略
});
```

Host 批量接线见 [server-host.md](./server-host.md)（`XRK_MCP_*`；条目可 `command` 或 `url`；空 env 时读 `~/.xrk/host-settings.json` 的 `mcp.servers`）。Face `settings.mutate` 写 desired `servers`（`env` 仅允许代理键 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `NO_PROXY`）；文件真源时 Host `reconcileMcpToolPlugins` 热挂载（`applies: live`）；`XRK_MCP_SERVERS` / config 非空则仍赢过文件且 mutate 为 `applies: restart`。stdio 未写 `cwd` 时默认 `~/.xrk/mcp-cwd/<serverName>`（避免 `@playwright/mcp` 等在工作区落 `.playwright-mcp`）。Settings 显式 `cwd` 优先生效；若解析后落在 Host 工作区内，设 `cwdAllowWorkspace: true`（设置卡勾选「允许工作区 cwd」），否则连接失败并提示风险。

**工作区叠加**：`{workspace}/.xrk/mcp.json` 可写 `servers` / `mcpServers` 与 `denyGlobal`。**配置**在向阳（奇创）；**使用**看各席 `mcp_mount`（全局 + 会话工作区 + 在席干员家；同名会话赢）。见 [configuration.md](../configuration.md)。

## 终端用户如何挂能力

产品壳：**`settings_get` / `settings_mutate`**（与 Settings UI 同路径；`ns=mcp` 本进程 remount）。或 **侧栏「插件」 → MCP**：粘贴 Trae/Cursor JSON；卡片头 **总开关**（`allowConnect`，产品默认开；即时保存热挂载/卸载全部），按需改工作区叠加。单台启停：**侧栏「插件」 → 插件列表** 的 `mcp:*` 行（或 `servers[].enabled`）。运行时跟 `mcp_mount`。总开关为开则启动后重连；Host **有界并行**挂载时行显示「连接中」（非一台接一台）。**`/mcp`** 看状态；deny → park。密钥走 Credentials。分层见 [skills-layers.md](../skills-layers.md)。进程插件仍走 `extensions/`（Settings 可装/重载/更新/删；client 半部可能要刷新）。

## 不变量（防 bug）

1. **始终走 policy**：测试注入 transport 时同样调用 `assertPolicyAllow`。  
2. **工具名稳定**：模型可见名只来自 `publicToolName`；改命名规则 = 破坏会话可重放。  
3. **dispose 成对**：Host `loader.unregister` / plugin `dispose` 成对关闭子进程 / HTTP session。回合进行中的 `settings_mutate` 热挂载走 **soft-detach**（`loader.detach` + 回合结束后再 dispose），避免 mid-drain 工具被掐断。  
4. **显式优先**：registry 已有同名 → skip（与 loader tools 纪律一致）。  
5. **代际不交错**：每次重连新 `Client`；`isCurrent` 让旧代 `onclose` inert。失败帽耗尽才卸工具。  
6. **富结果**：非 text 块按结构化块传递（不经 `JSON.stringify`）；image 经 `imageAdmission` 进模型可见 ContentBlock；否则固定 diagnostic 文案（raw bytes 不进 session log）。  
7. **park / connectFailures**：policy deny 或 MCP 总开关（`allowConnect`）关闭 → `parked`；`servers[].enabled === false` 不进连接规格；spawn/握手失败 → `connectFailures`。Face 只读 Host overlay 的 `parked`（**不**把「尚未挂载」合成 parked）。有界并行连接中推 `connecting`（多台可交错）。  
8. **auth 只加头，不改门禁**：`auth.headers()` 在 `openTransport` 里 await，抛错即连接失败——**不**降级成匿名重试；`auth` 也不绕过 `mcp.connect` policy。合并头大小写不敏感，同名以 auth 为准，调用方原有 header 保留。

## 测试

| 测 | 覆盖 |
|----|------|
| `oauth-device.test.ts` · `oauth-discovery.test.ts` | 设备码全流程（注入 fetch / now / sleep）· 四种错误码 · deadline · refresh · 令牌原子落盘 · 合并头大小写 · RFC 9728 / 8414 发现与失败码 |
| `apps/cli/tests/mcp-command.test.ts` | `xrkh mcp` 端到端：显式端点 · 发现回退 · 配置 URL 解析 · 0600 落盘 · status/logout/list/path · `--json` · 失败时不写令牌 |
| `packages/mcp/tests/mcp.test.ts` | 命名 · 默认 deny · InMemory ping · http 选项形 · register/dispose · list_changed 热同步 |
| `packages/mcp/tests/resources.test.ts` | list/templates/read · 无 capability · policy deny · 共享工具 / blob 脱敏 |
| `packages/mcp/tests/project-content.test.ts` | 有序投影 · image 准入 / 拒绝 · 禁 dump base64 |
| `packages/mcp/tests/reconnect.test.ts` | 代际重连 · 失败帽 · disabled→gave-up · HTTP 默认督 · dispose 竞态 · 稳定窗口 |
| `packages/server/host/tests/mcp-wire.test.ts` | env / host-settings · fingerprint · reconcile keep/remove/gave-up replace/fail · mcp-resources 插件 |
| `packages/server/host/tests/mcp-deferred-dispose.test.ts` | mid-drain soft-detach · 空闲后再 dispose |
| Face `settings-credentials` | mutate 落盘 · `applies: live` · `connectFailures` · describe overlay |
| Face `mcp-oauth.test.ts` | `mcp.oauth.status/login/logout` · 无 URL 失败 · IdP 无设备码诚实映射 · 非法 server 名 |

本模块本切片能力已接；更长尾缺口见 [status.md](../status.md)。

---

# Module: `@xrkseek/mcp`

> **Audience**: Contributors · Maintainers (file map); integrator gates: [policy.md](../policy.md)

MCP **client** (stdio + streamable-http). Spec gates: [policy.md](../policy.md). Package README: [packages/mcp/README.md](../../packages/mcp/README.md).

## Responsibility boundary

| Does | Does not |
|----|------|
| Connect MCP servers · list/call tools · list/read resources · URI templates | Act as an MCP server (this repo’s role) |
| Name tools `mcp__<server>__<raw>` | Silently overwrite same-named ToolRegistry entries |
| `assertPolicyAllow(mcp.connect)` before `connect` | Default deny; UI lives in Face/Host, not this package. Host reconcile: **park on deny** (keep desired, no spawn, no warn failure) |
| `assertPolicyAllow(mcp.resource)` before resource ops | Default allow; ruleset may `deny` by server name |
| Host shared tools `list_mcp_resources` / `list_mcp_resource_templates` / `read_mcp_resource` | Unload `mcp-resources` plugin when no live servers |
| `transport: "http"` → SDK `StreamableHTTPClientTransport` | SSE uses SDK `reconnectionOptions`; process-level supervisor on by default (same policy as stdio; `reconnect.enabled: false` to disable) |
| `onToolsListChanged` / `registerMcpTools` watch by default | Keep previous generation on list failure; unload tools only on gave-up |
| Initialize negotiates protocol version · empty client capabilities | No `tools` capability → empty list (skip `tools/list`); MethodNotFound same |
| `listTools` drains pagination | Reject repeated cursor / over `MAX_TOOLS_LIST_PAGES` |
| Bounded backoff reconnect on stdio / HTTP `Client.onclose` | First `connect()` failure is fail-closed; disabled / cap exhausted → `gave-up` |
| Device-code OAuth for HTTP servers (RFC 8628): login · persisted token · refresh before expiry | No UI in this package; the CLI entry is `xrkh mcp` in `apps/cli`. Settings MCP card uses Face `mcp.oauth.*` on the same path (pending: cancel / copy code / auto-open verify URI; signed-in: expiry + refresh badge; IdP missing `device_authorization_endpoint` → honest error, **does not** pretend auth-code+PKCE works). stdio ignores `auth`; no token → anonymous connect, never endpoint guessing |
| Discover missing endpoints per RFC 9728 / RFC 8414 (`oauth-discovery.ts`) | Explicit flags / env always win over discovery; discovery failures throw `McpOAuthDiscoveryError` (no silent fallback) |

`McpHttpOptions.reconnectionOptions` pass through to the SDK (SSE stream recovery). Host HTTP MCP defaults `maxRetries: 2`. stdio/HTTP default `reconnect.enabled: true` (`initialDelayMs` 500 · `maxDelayMs` 30s · `maxAttempts` 10); stability window = `maxDelayMs`. Host `loadMcpToolPlugins` updates `plugin.tools` in place after list_changed / health and `invalidateAll`; under file source of truth, Face mutate → `reconcileMcpToolPlugins` hot-mounts (`gave-up` same fingerprint also replaces); health changes push `settings/document-updated` to refresh overlay badges. **Spawn does not await MCP**: HTTP/Face come up first, then background `reconcileMcpToolPlugins` for env/config specs; file-sourced lists remount via Face `ensureMcpLiveIfIdle` when `allowConnect` is on (product default on; Host ready / `settings.describe` / `/mcp` — no Desktop restart). Host sets ~**2.5s** `mcpBootQuietUntilMs` after listen so idle ensure (including splash `describe`) waits before spawning, keeping first paint off the MCP CPU contention path; explicit mutate / `syncMcpServers` bypasses the quiet gate. Explicit off → turn the MCP card-header master switch back on and save. Rows with `servers[].enabled === false` stay listed but are omitted from `mcpDraftsToSpecs` (no connect); per-server toggles live on Plugin list `mcp:*` / Face `setFaceMcpServerEnabled`.

## File map

| File | Role | Key contracts |
|------|------|----------|
| `index.ts` | Export surface | |
| `client.ts` | `createMcpClient` · `parseMcpToolAnnotations` | Policy first; stdio generational supervisor; initialize negotiates protocol + empty client capabilities; no `tools` capability → empty list; `listResources` / `listResourceTemplates` / `readResource` + `mcp.resource`; `onToolsListChanged` / `onConnectionState`; optional `imageAdmission`; listTools passes annotations through |
| `types.ts` | `McpClient` · `McpToolInfo` · `McpResourceInfo` · `McpToolAnnotations` · `McpStdioOptions` · `McpHttpOptions` · `McpConnectionState` · result shapes | |
| `list-tools.ts` | `drainToolsListPages` · `MAX_TOOLS_LIST_PAGES` · `isResourcesUnsupported` | Drain pagination; reject repeated cursor / page-cap overflow |
| `resources.ts` | `createMcpResourceTools` · `renderResourceResult` · `MCP_RESOURCES_PLUGIN_ID` | Three shared tools; blob redacted from model text |
| `project-content.ts` | Ordered block projection; public barrel: `mapMcpCallContent` · `McpImageAdmission`; `projectMcpContent` etc. are module-internal | image → AttachmentStore or diagnostic text; no JSON dump of base64 |
| `oauth-device.ts` | `startDeviceAuthorization` · `pollDeviceToken` · `loginWithDeviceCode` · `refreshDeviceToken` · `McpDeviceTokenStore` · `mergeAuthHeaders` · `isTokenExpired` · `McpDeviceCodeError` | RFC 8628 form requests; keeps waiting on `authorization_pending` / `slow_down` (interval never shrinks), fails fast on `access_denied` / `expired_token` / past `expires_in`; `fetch` · `now` · `sleep` · `signal` are injected so tests start no real timers; atomic tmp+rename token write + best-effort 0600; refresh 60s before expiry |
| `oauth-discovery.ts` | `discoverDeviceCodeEndpoints` · `discoverProtectedResource` · `discoverAuthorizationServerMetadata` · `parseResourceMetadataChallenge` · `McpOAuthDiscoveryError` | RFC 9728 `/.well-known/oauth-protected-resource` → `authorization_servers` → RFC 8414 / OIDC metadata; https only (localhost http excepted); no `device_authorization_endpoint` → `no-device-authorization-endpoint` (**does not** pretend another grant works) |
| `register.ts` | `registerMcpTools` · `mcpToolDefinition` | Explicit name clash → skip; watch by default; gave-up unloads tools; `annotations.readOnlyHint === true` → `isConcurrencySafe`; tools register with **`exposure: deferred`** (LLM wire via `tool_search`; see [tool-pipeline.md](../tool-pipeline.md)) |

## Standard usage

```ts
const client = createMcpClient({
  serverName: "fs",
  command: "npx",
  args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
  policy, // must allow mcp.connect
});
await client.connect();
const wired = await registerMcpTools(registry, client);
// …
wired.dispose();
await client.dispose();
```

HTTP:

```ts
createMcpClient({
  transport: "http",
  serverName: "remote",
  url: "https://example.com/mcp",
  policy,
  auth, // optional McpHttpAuthProvider (device-code token); ignored by stdio
});
```

Host batch wiring: [server-host.md](./server-host.md) (`XRK_MCP_*`; entries may use `command` or `url`; empty env reads `mcp.servers` from `~/.xrk/host-settings.json`). Face `settings.mutate` writes desired `servers` (`env` allows proxy keys only: `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `NO_PROXY`); with file source of truth, Host `reconcileMcpToolPlugins` hot-mounts (`applies: live`); non-empty `XRK_MCP_SERVERS` / config still wins over file and mutate is `applies: restart`. When stdio omits `cwd`, Host defaults to `~/.xrk/mcp-cwd/<serverName>` (so `@playwright/mcp` does not drop `.playwright-mcp` into the workspace). An explicit Settings `cwd` wins; if it resolves under the Host workspace, set `cwdAllowWorkspace: true` (Settings checkbox **Allow workspace cwd**) or connect fails with a risk notice.

**Workspace overlay**: `{workspace}/.xrk/mcp.json` may set `servers` / `mcpServers` and `denyGlobal`. **Config** on Xiangyang (奇创); **usage** is each seat’s `mcp_mount` (global + session workspace + seated member home; session wins) — see [configuration.md](../configuration.md).

## How end users attach capabilities

Product shell: **`settings_get` / `settings_mutate`** (same path as Settings UI; `ns=mcp` remounts in-process). Or **Plugins → MCP**: paste Trae/Cursor JSON; card-header **master switch** (`allowConnect`, product default on; saves immediately and hot-mounts/unloads all), edit overlays. Per-server on/off: **Plugins → Plugin list** `mcp:*` rows (or `servers[].enabled`). Runtime follows `mcp_mount`. Master on → reconnect on Host start; rows show Connecting while Host mounts with **bounded concurrency** (not one-by-one). **`/mcp`** for status; deny → park. Secrets → Credentials. Layers: [skills-layers.md](../skills-layers.md). Process plugins still use `extensions/` (Settings install/reload/update/remove; client half may need a reload).

## Invariants (bug prevention)

1. **Never skip policy**: even with test-injected transport, run `assertPolicyAllow`.  
2. **Stable tool names**: model-visible names come only from `publicToolName`; renaming breaks session replay.  
3. **Paired dispose**: Host `loader.unregister` / plugin `dispose` must close child processes / HTTP sessions. Mid-turn `settings_mutate` remounts **soft-detach** (`loader.detach`, dispose after the drain) so in-flight MCP tools are not killed.  
4. **Explicit wins**: existing registry name → skip (same discipline as loader tools).  
5. **No generation interleave**: each reconnect gets a new `Client`; `isCurrent` makes prior-generation `onclose` inert. Unload tools only after the failure cap.  
6. **Rich results**: do not `JSON.stringify` non-text blocks; images need `imageAdmission` to enter model-visible ContentBlocks; otherwise fixed diagnostic copy (raw bytes stay out of the session log).  
7. **park / connectFailures**: policy deny or MCP master switch (`allowConnect`) off → `parked`; `servers[].enabled === false` is omitted from connect specs; spawn/handshake failure → `connectFailures`. Face reads Host overlay `parked` only (does **not** synthesize parked for not-yet-mounted). Bounded-parallel connect pushes `connecting` (phases for different servers may interleave).  
8. **Auth only adds headers; it never relaxes gates**: `auth.headers()` is awaited inside `openTransport` and a throw fails the connection — it does **not** fall back to an anonymous retry, and `auth` never bypasses the `mcp.connect` policy. Header merge is case-insensitive: auth wins on collision, caller headers are preserved.

## Tests

| Test | Coverage |
|----|------|
| `oauth-device.test.ts` · `oauth-discovery.test.ts` | Full device flow with injected fetch / now / sleep · the four error codes · deadline · refresh · atomic token persist · case-insensitive header merge · RFC 9728 / 8414 discovery and its failure codes |
| `packages/mcp/tests/mcp.test.ts` | Naming · default deny · InMemory ping · http option shape · register/dispose · list_changed hot sync |
| `packages/mcp/tests/resources.test.ts` | list/templates/read · no capability · policy deny · shared tools / blob redact |
| `packages/mcp/tests/project-content.test.ts` | Ordered projection · image admit/reject · no base64 dump |
| `packages/mcp/tests/reconnect.test.ts` | Generational reconnect · failure cap · disabled→gave-up · HTTP default supervisor · dispose races · stability window |
| `packages/server/host/tests/mcp-wire.test.ts` | env / host-settings · fingerprint · reconcile keep/remove/gave-up replace/fail · mcp-resources plugin |
| `packages/server/host/tests/mcp-deferred-dispose.test.ts` | mid-drain soft-detach · flush after idle |
| `apps/cli/tests/mcp-command.test.ts` | `xrkh mcp` end to end: explicit endpoints · discovery fallback · config URL resolution · 0600 persist · status/logout/list/path · `--json` · safe failure with no token written |
| Face `settings-credentials` | mutate persistence · `applies: live` · `connectFailures` · describe overlay |
| Face `mcp-oauth.test.ts` | `mcp.oauth.status/login/logout` · missing URL fails closed · honest no-device IdP mapping · invalid server names |

This slice is wired; longer-tail gaps: [status.md](../status.md).
