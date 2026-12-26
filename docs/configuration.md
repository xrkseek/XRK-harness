# 配置参考

> **读者**：终端用户 · 集成者

日常调参走 **Web 设置**（写入 `~/.xrk/settings.yaml` / `.credentials.yaml`）。本页后半列出 Host / CLI **环境变量与落盘路径**——给启动、CI、无头用，不是终端用户主路径。实现真源在代码；契约细节仍以各专题文档为准。

## 产品设置优先（推荐）

启动 `xrkh web` 后：

| 目标 | 壳内路径 |
|------|----------|
| 模型 | **设置 → 模型** |
| API 密钥 | **设置 → 凭据**（日常使用经设置页配置；无需先 export env） |
| 默认权限档 | **设置 → 权限**；会话 Access 芯片 / `/permission` |
| Git 共同作者 · 命令行 xrkh | **设置 → 通用**（`git-attribution` 热生效；xrkh PATH 默认关）；远程工作区请挂 MCP |
| MCP · 网页搜索 · 终端 · Agent 循环 · 工作区注入 | **侧栏「插件」 → 插件配置** |
| 打开 yaml | 设置页「打开配置文件」→ `{XRK_HOME}/settings.yaml`（常用 `~/.xrk/settings.yaml`） |

Agent 循环卡：软请求预算 · keep/buffer · **压缩策略** · 自动续写 · 工具结果 spill。终端卡：超时 · 单流输出上限。工作区注入卡：rules/skills 字符预算。

## 密钥与凭据

**gitignore 兜底**：`.env`、`.xrk/.credentials.yaml`、`.xrk/settings.yaml`、`.xrk/workspaces.json` 均在 `.gitignore`。仓库只提供 `.env.example` 与 `.xrk/*.example` 模板。

| 来源 | 用途 | 优先级（高 → 低） |
|------|------|-------------------|
| 进程 **env** | Host 鉴权 `XRK_API_KEY`；LLM brand `apiKeyEnv`（CI/无头旁路） | 覆盖同名文件键 |
| `~/.xrk/.credentials.yaml` | Face `credentials.set` 落盘；**设置 → 凭据** | 用户主目录（`XRK_HOME` 可改） |
| `~/.xrk/settings.yaml` | 模型选择、preset、MCP desired、agent-loop 等 | 与 credentials 分离 |
| **Settings UI** | 同上，经 Face RPC 写文件 | **推荐终端用户路径** |

**开发**：`XRK_API_KEY` 留空 → HTTP/Face **免鉴权**（仅本机调试）。  
**生产**：设非空 `XRK_API_KEY`，并收紧 `XRK_CORS_ORIGIN`（[security-checklist.md](./security-checklist.md)）。

从零安装步骤：[getting-started.md](./getting-started.md)。

## 落盘路径（两盘根）

| 根 | 代码解析 | 用途 |
|----|----------|------|
| **Harness home** `~/.xrk`（`XRK_HOME` / `XRK_DSH_HOME` / `DSH_HOME`） | `resolveHarnessHome` / `resolveXrkHome`（Face 测试覆盖字段名历史叫 `productDir`；`resolveProductHome` 是同义别名） | 用户设置、凭据、会话、`workspaces.json`、MCP desired、plugins |
| **Workspace overlay** `{workspace}/.xrk` | `resolveWorkspaceOverlayDir`（旧名 `resolveProductDir`，易与 harness home 混淆） | 可选：项目 assistant / context / rules / recipes；**不强制创建** |

**同名陷阱**：`WorkspaceInjectorOptions.productDir` / Face wire `workspace.describe.productDir` 指的是 **站立/overlay 根**（常是 `{workspace}/.xrk`，harness preset 也可传 harness home），**不是** `FaceRuntime.productDir`。改 inject 落点用 inject 选项；改设置盘根用 `XRK_HOME` / Face harness-home 覆盖。
| **Skills** | 多根 | `.agents/skills` · `.xrk/skills` · `.claude/skills` 等（见 [skills-layers.md](./skills-layers.md)） |

**勿混**：把设置写进 `{workspace}/.xrk` 会污染项目树且跨端读不到；把项目注入写进 `XRK_HOME` 会变成全局人格。笔记 rule `xrk-runtime-surface`。

| 路径 | 用途 | 入库 |
|------|------|------|
| `~/.xrk/sessions/` | CLI `serve`/`web` 默认 Session 仓（`sessions.db` · `--no-persist` 关） | 否 |
| `~/.xrk/logs/startup-*.log` | Host 启动失败完整诊断（终端只打摘要；含 Failed / Waiting 分类） | 否 |
| `~/.xrk/settings.yaml` | Face 设置真源（模型 / 预设 / 插件 / 权限等） | **否**（仓内有 `.example`） |
| `~/.xrk/.credentials.yaml` | API 密钥（write-only；`credentials.set` 落盘） | **否** |
| `~/.xrk/workspaces.json` | 侧栏工作区列表 | 否 |
| `~/.xrk/host-settings.json` | Face MCP desired；文件真源时可热挂载（须无 BOM UTF-8 JSON） | 否 |
| `~/.xrk/session-models.json` | 会话级 `/model` 选择；Host 重启回灌 | 否 |
| `~/.xrk/cron/jobs.json` | Cron 任务目录（Plugins → Cron 总开关） | 否 |
| `~/.xrk/cron/executions.jsonl` | Cron 跑史账本（≤1000；`cronjob` action=`runs`） | 否 |
| `~/.xrk/mcp-tokens/<server>.json` | `xrkh mcp login` / Settings MCP 卡 OAuth 的设备码令牌（access/refresh/到期）；尽量 0600 | 否（明文，仅本机权限保护） |
| `{workspace}/.xrk/skills/` · `recipes/` | 可选项目 inject；skills 也从 `.claude` / `.cursor` 等导入 | 否 |
| `XRK_POLICY_FILE` | 显式 policy（`.json` / `.yaml` / `.yml` / `.toml` 同构 v1）；优先于默认路径 | 否（含密钥的 policy 不入库） |

旁路文件（与 sessions 同目录时常有）：`subagents.json` · `goals.json`。

热更新契约（DSH settings-file）：`settings.yaml` / `host-settings.json` **解析失败时保留上一份有效配置**（warn，不静默清空）；落盘合并若磁盘已损坏则 **拒绝覆盖** 并回滚内存 mutate（`settings-persist-failed`），禁止半生效后静默继续。读盘会剥 UTF-8 BOM（PowerShell `Set-Content` 常见）；手改请仍用无 BOM UTF-8。

### Agent 写哪里

| 目标 | 行为 |
|------|------|
| 当前会话 **workspace 根内** | fs / bash / PTY / LSP 可读写（受权限预设与 path jail） |
| **`~/.xrk`**（设置、凭据、会话库、工作区列表） | Face / Host 进程写；**模型工具默认碰不到**（除非 workspace 就是该目录） |
| 产品仓 `packages/*` · `extensions/*` | 仅当 `--workspace` / 侧栏工作区指向该树时，与改普通项目一样 |

Path jail：`exec-fs` `resolveWithinRoot`（[security-checklist.md](./security-checklist.md)）。

## 监听与鉴权

| 变量 | 含义 | 默认 / 备注 |
|------|------|-------------|
| `XRK_HOST` | 绑定地址 | 常用 `127.0.0.1`；允许 `0.0.0.0`（非回环须 `XRK_API_KEY` + 显式 `XRK_CORS_ORIGIN`，否则拒绝启动；旁路 `XRK_ALLOW_INSECURE_BIND=1`；另武装访问 PIN）。公网暴露**不保证**安全——宜反代 + TLS |
| `XRK_PORT` | 端口 | 常用 `8787`；测例可用 `0` |
| `XRK_API_KEY` | Face/HTTP 鉴权 | 空 = **开发免鉴权**（仅回环）；产品壳同源回环可无头 |
| `XRK_CORS_ORIGIN` | CORS | 默认 `*`（仅回环）；非回环须显式设置 |
| `XRK_ALLOW_INSECURE_BIND` | 非回环旁路 | `1`/`true` 跳过 API key / CORS 硬闸（仅故意调试） |
| `XRK_RATE_LIMIT` | 每 IP 每分钟请求上限 | 见 http 实现 |
| `XRK_LOG` / `XRK_LOG_LEVEL` | CLI Host 日志级别：`silent` \| `error` \| `warn` \| `info` \| `debug` | 默认 `info`；CLI `--verbose` = debug，`--quiet` = warn |

## Preset · Workspace · 静态壳

| 变量 | 含义 |
|------|------|
| `XRK_PRESET` | Host 入口默认徽章：`minimal` \| `shell` \| `frugal` \| `plan` \| `shallow` \| `harness` \| `server`（`server` = harness 工具 + Host factory；会话徽章见 [profiles.md](./profiles.md)） |
| `XRK_WORKSPACE` | workspace 根 |
| `XRK_SURFACE` | 运行壳形态：`desktop`（Electron）\| `web`（浏览器，`xrkh web` / `serve`）\| `mobile`（Android guest）\| `tui` \| `acp` \| `cli`；决定模型 `## Runtime surface` 与 Host listen-first / 快退谓词。CLI / Desktop Host / 手机 `XrkProcess` 自动声明，一般不用手设 |
| `XRK_HOME` | **Harness home**（设置 · 凭证 · `workspaces.json` · sessions · plugins）。与工作区 `{workspace}/.xrk` **不是同一盘根** — 见下「两盘根」 |
| `XRK_WEB_DIST` | 产品壳静态根。默认：CLI 包内 `product-web/`，或 monorepo `apps/web/dist`。设了则需已存在 |
| `XRK_SESSIONS_DIR` | 会话持久化目录（`sessions.db` · WAL · 独占 `sessions.write.lock`）；另一仍像 Host 的存活进程拒绝抢写；死 PID / 非 Host 身份（POSIX cmdline · Windows tasklist）则清过期锁再开 | Host 省略 = 内存（CLI serve 另有默认） |
| `XRK_SESSIONS_LOCK_RECLAIM` | `1`：手机 guest 单写者捷径——短等后强制清一次残留锁。Desktop / 多 Host **勿开** | 手机壳注入 |
| `XRK_INVARIANTS_FAIL_FAST` | `1` / `true`：包装 SessionStore，挂 core-session / core-agent-loop 包自有 invariant 伴侣；关系违规抛 `InvariantError` 并阻止 append | 默认关（可选诊断） |
| `XRK_A2A_AGENTS` | A2A 对等体 JSON：`{ "name": { "url", "auth?", "timeout?", "capabilities?" } }`；亦可 `{XRK_HOME}/a2a_agents.json` | 出站 `a2a_*`（harness preset 默认开） |
| `XRK_A2A_INBOUND` | `1` / `true`：启用入站 Agent Card + `POST /a2a` `message/send`（Face 会话注入）。非空为 CI 旁路（`0` 强制关）。产品路径：Plugins → **A2A 入站**（`a2a-inbound`） | 默认关 |
| `XRK_A2A_INBOUND_SESSION` | 入站钉死到该 Face `sessionId`（单租户，所有 peer 共用）；未设则读 Settings `a2a-inbound.sessionId`，再否则落在 **`ws_a2a`** 上 `a2a-<peer>-<contextId>` | 可选 |
| `XRK_A2A_INBOUND_TIMEOUT_MS` | 等待助手正文上限（默认 120000，最小 1000，硬顶 600000）；Settings `a2a-inbound.timeoutMs`（`0`=默认） | 可选 |
| `XRK_A2A_MAX_PINGPONG_TURNS` | 每 `context_id` 环路上限（默认 5，硬顶 20） | 防乒乓 |
| `XRK_A2A_CONVERSATIONS_DIR` | A2A 对话 JSONL 根；默认 `{XRK_HOME}/a2a_conversations` | 持久 / `a2a_history` |
| `XRK_MEMORY_PROVIDER` | 策展记忆后端：`file`（默认）· `http` · `sqlite` | 见 [curated-memory.md](./curated-memory.md) |
| `XRK_TIME_CONTEXT_REFRESH_MS` | Follow-up 时间注入间隔（毫秒）。未设默认 `60000`；`0`=每步；`off`/负数=关闭 | 见 [cron.md](./cron.md) |
| `XRK_PLUGINS_DIR` | 进程插件根；`web/` 子目录为客户端叠加。未设时：若 `{XRK_HOME}/plugins` 已存在（`xrkh plugin add` 会创建）则用该目录 |
| `XRK_SKILLS_DIR` | 工作区 skills 根（`xrkh skill` add/list/remove/path 落点）。未设 = `{workspace}/.agents/skills`；相对路径按工作区解析 — 见 [skills-layers.md](./skills-layers.md) |
| `XRK_DUMP_SESSION` | 非空时 CLI `run` 向 stderr dump session JSONL（与 `--json` 互斥：已开 `--json` 时不再二次 dump） |

### SSH 远端工作区（CI / 无头 · 非产品 UI）

产品面**不再**提供 Settings「远程」卡；日常远程请挂 **MCP**。本地 Host + 远端 cwd 仍可通过 env 启用 OpenSSH（无模型侧 `ssh_*` 工具）：非空 `XRK_SSH_HOST` 时 Host 在启动时换接 fs / bash / `run_code`，`workspaceRoot` 取远端绝对路径；Web 目录浏览经 SSH；交互式 PTY 与本机 `openPath` / OS 选目录关闭（见 `host.describe.remoteExecution`）。

| 变量 | 含义 |
|------|------|
| `XRK_SSH_HOST` | OpenSSH 主机或 `user@host` 别名（非空即启用） |
| `XRK_SSH_WORKSPACE` | 远端绝对 cwd（以 `/` 开头） |
| `XRK_SSH_USER` | 可选用户（host 已含 `user@` 时可省略） |
| `XRK_SSH_PORT` | 可选端口 |
| `XRK_SSH_KEY` | 可选私钥路径 |
| `XRK_SSH_NODE` | 远端 `run_code` 用的 Node（默认 `node`） |
| `XRK_SSH_SKIP_PROBE` | `1` 时跳过 Host 启动 BatchMode 连通预检（CI mock） |

Host 启用 SSH 时会先跑 `true` 预检（失败则拒绝启动）；`xrkh doctor` 有 `ssh-remote` 行（仅反映 env）。云任务 / Codex Noise `exec-server` **未做**（见 [status](./status.md)）。

### 工作区 MCP 叠加（`.xrk/mcp.json`）

每个工作区根下可选 `{workspace}/.xrk/mcp.json`（与五档无关）：

```json
{
  "servers": { "local-docs": { "command": "npx", "args": ["-y", "mcp-server-docs"] } },
  "denyGlobal": ["playwright"]
}
```

- `servers` / `mcpServers`：增补或同名覆盖全局 Host MCP  
- `denyGlobal`：本叠加生效时隐藏所列全局 server 名  
- **配置**：Settings / `settings_*` 在向阳（奇创）  
- **使用**：看各席 `mcp_mount`（全局 + 会话工作区 + 在席干员家；同名会话赢）。干员私用写该干员家 `workspaceId`，勿进全局  
Fingerprint 变化会重建相关 agent。

### Git 共同作者（General）

Face ns `git-attribution`：Settings → 通用 → **Git 共同作者**（默认开）。开 = 系统提示要求 agent 在提交说明末尾追加固定 `Co-authored-by: xrkseek <…>`；关 = 不注入该段。**不**改 `git config` / commit Author（仍是用户本机身份）。开关热生效（下次 agent 重建 / 下一 turn）。

### 可插拔 ExecEnvironment（HTTP sidecar）

与 SSH 互斥：配置了 SSH 时 Host **优先 SSH**，忽略 `XRK_EXEC_ENVIRONMENT=http|memory`。

| 变量 | 含义 |
|------|------|
| `XRK_EXEC_ENVIRONMENT` | `local`（默认）· `memory` · `http` |
| `XRK_EXEC_ENVIRONMENT_URL` | HTTP sidecar base URL（`/health` · 文件/进程 RPC） |
| `XRK_EXEC_ENVIRONMENT_TOKEN` | 可选 Bearer |

用户插件 CLI：`xrkh plugin add|remove|list|path|reconcile`（亦 `xrk-harness plugin …`；见 [plugin-loader.md](./plugin-loader.md)）。

Preset 选型：[profiles.md](./profiles.md)。

## LLM

| 变量 | 含义 |
|------|------|
| `XRK_LLM_PRESET` | Provider Registry brand id（`openrouter` · `deepseek` · `custom` …） |
| `XRK_LLM_MODEL` | 可选模型覆盖 |
| `XRK_LLM_BASE_URL` | 可选 baseUrl（`custom` 等常需） |
| brand `apiKeyEnv` | 如 `OPENROUTER_API_KEY` · `DEEPSEEK_API_KEY` · `OPENAI_API_KEY`（见 presets 表；**不是**统一的 `XRK_LLM_API_KEY`） |
| `XRK_SUNFLOWER_BUN` | 可选；向日葵免费 OpenCode sidecar 用的 Bun 绝对路径 |
| `XRK_SUNFLOWER_FREE_ROOT` | 可选；覆盖内置 `xrk-sunflower-free` 插件目录（绝对路径） |

### 向日葵免费（OpenCode + Kilo）

内置插件 `xrk-sunflower-free`（模型目录里的 **向日葵免费**）。**Desktop** 与 **全局 CLI**（`@xrkseek/harness-cli`）均随包带 `extensions/xrk-sunflower-free`；Host 启动时 `ensureSunflowerFreePlugin` 从安装位发现。可选覆盖：`XRK_SUNFLOWER_FREE_ROOT`（插件目录绝对路径）。

| 车道 | Bun |
|------|-----|
| OpenCode（`sunflower-free`） | **需要**本机 Bun（产品不随包 Bun 二进制；官方安装 → `~/.bun/bin`，或 `XRK_SUNFLOWER_BUN`）。无 Bun 则静默省略 OpenCode，**Kilo 仍可** |
| Kilo（`sunflower-kilo`，仅 Kilo 时并入 `sunflower-free`） | **不需要**；Host 直连 `api.kilo.ai` |

用户面配置入口只有一个：**设置 → 模型 → 向日葵免费**（`sunflower-free` 命名空间的 `openCodeProxy` / `kiloProxy`）。插件面板不再重复挂一张同命名空间的卡。

落点与探测细节见 [extensions/xrk-sunflower-free/README.md](../extensions/xrk-sunflower-free/README.md)。

[llm-provider-registry.md](./llm-provider-registry.md) · [llm-openai-compatible.md](./llm-openai-compatible.md) · [llm-deepseek.md](./llm-deepseek.md)。

## Policy · MCP

| 变量 | 含义 |
|------|------|
| `XRK_POLICY_FILE` | policy ruleset（JSON / YAML / TOML；tool / provider / mcp …） |
| `XRK_MCP_SERVERS` | 可选；非空则赢过文件（CI）。产品路径用 Plugins → MCP |
| `XRK_MCP_ALLOW` | 可选；强制 allow（CI/无头）。产品路径用 MCP 卡片头总开关 |
| `XRK_MCP_OAUTH_URL` · `XRK_MCP_OAUTH_CLIENT_ID` | `xrkh mcp login` 的目标 URL 与 OAuth client id（`--url` / `--client-id` 优先） |
| `XRK_MCP_OAUTH_DEVICE_AUTHORIZATION_URL` · `XRK_MCP_OAUTH_TOKEN_URL` | 显式设备码端点；**两者齐备**才跳过发现 |
| `XRK_MCP_OAUTH_SCOPES` · `XRK_MCP_OAUTH_AUDIENCE` | 请求 scope（空格或逗号分隔）· `audience` |
| `XRK_MCP_OAUTH_TOKEN_DIR` | 令牌目录；默认 `~/.xrk/mcp-tokens`（`--token-dir` 优先） |
| `XRK_MCP_OAUTH_SERVERS_FILE` | 读 `mcp.servers` 的文件；默认 `~/.xrk/host-settings.json`（`--servers-file` 优先） |

行为要点：

- `mcp.connect` 默认 deny；产品路径下 MCP 卡片头总开关（`allowConnect`）默认开（可关），或 `XRK_MCP_ALLOW`；`servers[].enabled === false` 跳过该台
- env/config **空**时读 `~/.xrk/host-settings.json`（`servers` + `allowConnect`），Face mutate 后 **热挂载**；单台开关亦可经插件列表 / `setFaceMcpServerEnabled`
- HTTP MCP 的 `Authorization` 只来自 `xrkh mcp login` 或 Plugins → MCP 经 Face `mcp.oauth.*` 写入 `<token-dir>/<server>.json` 的令牌（tmp+rename 原子写 · 尽量 0600 · 到期前 60s 自动 refresh）；未登录则匿名连接，包内不猜端点
- 端点未知时按 RFC 9728（`/.well-known/oauth-protected-resource`）→ RFC 8414 / OIDC authorization-server metadata 发现；显式 flag / env **永远**赢过发现，`--no-discovery` 可关闭
- 令牌是明文本机密钥：不进 `mcp.servers.env`、不进 session log、不入库

[policy.md](./policy.md) · [modules/mcp.md](./modules/mcp.md) · [host-face.md](./host-face.md)。

## 工具相关

| 变量 | 含义 |
|------|------|
| `XRK_TAVILY_API_KEY` / `XRK_BRAVE_SEARCH_API_KEY` | 可选 env；产品路径用 Credentials |
| `XRK_PARALLEL_FREE_MCP_URL` | 可选 Parallel 免费 MCP URL（默认 `https://search.parallel.ai/mcp`） |
| `XRK_WEB_SEARCH_PROVIDER` | 可选钉死提供方；产品路径用 Plugins → Web search |
| `XRK_BROWSER_CDP_URL` | CI 旁路 Settings：Chrome DevTools 地址（`http://host:9222` 或 `ws://…/devtools/browser/…`）— 产品路径用 Plugins → Browser；默认 `agent-browser`；HTTP 快照为可选 |
| `XRK_AGENT_BROWSER` | 覆盖 `agent-browser` 可执行文件路径（Desktop 默认用 Host `node_modules`） |
| `XRK_AGENT_DESKTOP` | 覆盖 `agent-desktop` 可执行文件路径（Desktop 默认用 Host `node_modules`） |
| `XRK_WEB_SEARCH_REGION` | 可选 DuckDuckGo `kl`；产品路径用 Web search → region |
| `XRK_LSP_COMMAND` / `XRK_LSP_ARGS` | `lsp` stdio 语言服务器 |
| `XRK_SANDBOX_BACKEND` | CI 旁路 Settings：`workspace`（默认）· `docker` · `bwrap` · `windows` — 产品路径用 Plugins → Sandbox；见 [sandbox.md](./sandbox.md) |
| `XRK_SANDBOX_BWRAP_BIN` | bubblewrap 二进制（默认 `bwrap`） |
| `XRK_SANDBOX_BWRAP_MODE` | `workspace-write`（默认）· `read-only` |
| `XRK_SANDBOX_BWRAP_NETWORK` | `none`（默认，禁网）· `bridge` / `on` |
| `XRK_SANDBOX_DOCKER_IMAGE` | Docker 后端镜像（`backend=docker` 时必填） |
| `XRK_SANDBOX_DOCKER_NETWORK` | `none`（默认）或 `bridge` |
| `XRK_SANDBOX_WINDOWS_HELPER` | Windows 后端 helper 二进制（`backend=windows` 时必填，缺则失败关闭）；`xrkh doctor` 探测 |
| `XRK_WEB_FETCH_ALLOWLIST` | 可选 `web_fetch` 出站主机 allowlist（逗号分隔；空=开放仍拦私网）；审计环见 [web-tools](./web-tools.md) |
| `XRK_SANDBOX_WINDOWS_MODE` | `workspace-write`（默认）· `read-only` · `danger-full-access` |
| `XRK_SANDBOX_WINDOWS_NETWORK` | `none`（默认）或 `bridge` / `on` |
| `XRK_COMPUTER_USE` | CI 旁路 Settings：`agent-desktop` · `uia` · `memory` · `background` · `off`；裸 `1`/`true`/`on` 仅软开启（有 Settings 模式则跟 Settings）。**产品路径用 Plugins → Computer use**，不要写进用户环境变量；见 [computer-use.md](./computer-use.md) |
| `XRK_COMPUTER_USE_BACKGROUND` | Background 助手路径（也可用 Credentials 槽；`mode=background` 时需要） |
| `XRK_CURATED_MEMORY` | CI 旁路 Settings：`0` 强制关 · 非空其它强制开 — 产品路径用 Plugins → 策展记忆；见 [curated-memory.md](./curated-memory.md) |
| `XRK_CURATED_MEMORY_PHASE2` | CI 旁路：`1` / `true` 强制开 Phase2 LLM 巩固（产品路径用 Settings `curated-memory.phase2Llm`） |
| `XRK_CRON` | CI 旁路 Settings：`0` 强制关 · 非空其它强制开 — 产品路径用 Plugins → Cron；见 [cron.md](./cron.md) |
| `XRK_ACP_AGENT` | CI 旁路 Settings：`subagent.runtime=acp` spawn 命令（如 `xrkh acp`）— 产品路径用 Plugins → 外部 Agent；见 [external-agent.md](./external-agent.md) |
| `XRK_CODEX_APP_SERVER` | CI 旁路 Settings：`runtime=app-server` 命令；默认 `codex app-server` |
| `XRK_CLAUDE_CODE` | CI 旁路 Settings：`runtime=claude-code` 命令；默认 `claude`（加 `-p`） |
| `XRK_VOICE` | CI 旁路 Settings：`memory` 或 `1`（+ OpenAI key）— 产品路径用 Plugins → Voice；见 [voice.md](./voice.md) |
| `XRK_VOICE_OPENAI_KEY` / `OPENAI_API_KEY` | Voice openai 模式密钥（也可用 Credentials 槽） |
| `XRK_VOICE_BASE_URL` | 可选兼容端点（也可用 Settings `baseUrl`；默认 `https://api.openai.com/v1`） |
| `XRK_IMAGE_GEN` | CI 旁路 Settings：`memory` 或 `1`/`openai`/`fal`/`xai`（+ 对应密钥）— 产品路径用 Plugins → Image gen；见 [image-gen.md](./image-gen.md) |
| `XRK_IMAGE_GEN_OPENAI_KEY` / `OPENAI_API_KEY` | Image-gen openai 模式密钥（也可用 Credentials 槽） |
| `XRK_IMAGE_GEN_FAL_KEY` / `FAL_KEY` | Image-gen fal 模式密钥 |
| `XRK_IMAGE_GEN_XAI_KEY` / `XAI_API_KEY` | Image-gen xai 模式密钥 |
| `XRK_IMAGE_GEN_BASE_URL` | 可选兼容端点（也可用 Settings） |
| `XRK_IMAGE_GEN_MODEL` | 可选模型（也可用 Settings；默认按模式：`dall-e-3` / FAL endpoint / `grok-imagine-image`） |
| `XRK_VIDEO_GEN` | CI 旁路 Settings：`memory` 或 `1`/`openai`/`fal`/`xai`（+ 对应密钥）— 产品路径用 Plugins → Video gen；见 [video-gen.md](./video-gen.md) |
| `XRK_VIDEO_GEN_OPENAI_KEY` / `OPENAI_API_KEY` | Video-gen openai 模式密钥（也可用 Credentials 槽） |
| `XRK_VIDEO_GEN_FAL_KEY` / `FAL_KEY` | Video-gen fal 模式密钥 |
| `XRK_VIDEO_GEN_XAI_KEY` / `XAI_API_KEY` | Video-gen xai 模式密钥 |
| `XRK_VIDEO_GEN_BASE_URL` | 可选兼容端点（也可用 Settings） |
| `XRK_VIDEO_GEN_MODEL` | 可选模型 / FAL family（也可用 Settings；默认 `sora-2` / `pixverse-v6` / `grok-imagine-video`） |
| `XRK_VIDEO_ANALYZE` | CI 旁路 Settings：`memory` 或 `1`（+ OpenAI key）— 产品路径用 Plugins → Video analyze；见 [video-analyze.md](./video-analyze.md) |
| `XRK_VIDEO_ANALYZE_OPENAI_KEY` / `OPENAI_API_KEY` | Video-analyze openai 模式密钥（也可用 Credentials 槽） |
| `XRK_VIDEO_ANALYZE_BASE_URL` | 可选兼容 chat 端点（须接受 `video_url`；也可用 Settings） |
| `XRK_VIDEO_ANALYZE_MODEL` | 可选视频能力模型（也可用 Settings；默认 `gemini-2.0-flash`） |
| `XRK_TELEMETRY` | CI 旁路 Settings：`0` 关闭 · `memory` · `1`/`otlp`（需 endpoint）— 产品路径用 Plugins → Session telemetry；见 [session-telemetry.md](./session-telemetry.md) |
| `XRK_TELEMETRY_OTLP_ENDPOINT` | OTLP logs URL（优先于标准 OTEL_*） |
| `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | 标准 OTel 端点；可单独作 opt-in |
| `OTEL_EXPORTER_OTLP_HEADERS` | 可选 `k=v,k2=v2` |
| `XRK_SHELL` 等 | PTY/shell 显式覆盖（见 [pty-tools.md](./pty-tools.md)；子进程会 scrub 凭据形环境变量） |
| `XRK_SECRETS_BACKEND` | 可选密钥后端：`file`（默认，仅 `~/.xrk/.credentials.yaml`）· `memory`（CI）· `keyring`（OS keyring，需可选依赖 `keytar`；缺失则诚实 unavailable）。CLI 日志经 `redactSecrets` 统一脱敏 |
| `XRK_SECURITY_GUIDANCE_BLOCK` | `1` 时写路径内容 pattern 命中则 **拒绝** 写入（默认仅在 tool result 追加提示） |
| `XRK_SECURITY_GUIDANCE_DISABLE` | `1` 关闭写路径安全提示 / 敏感路径地板（hardline argv 仍生效） |

无 Tavily/Brave 密钥时：`web_search` 默认 **parallel-free**，失败回退 DuckDuckGo（DeepSeek Search 需在 Settings 钉选，不进 Auto）。无 LSP 命令时：`lsp` 仍可能登记，**execute 诚实失败**。

## Plugins 设置（端到端）

壳内路径：**侧栏「插件」 → 插件配置**（不是「会话导入」）。展开 **MCP 服务器** · **网页搜索** · **Browser**（`browser`）· **Voice** · **图像生成**（`image-gen`，文生 + 图生/参考编辑）· **视频生成**（`video-gen`，文生/图生/catalog）· **视频理解**（`video-analyze`，整段多模态；与 `browser_vision` 分界）· **策展记忆**（`curated-memory`）· **外部 Agent**（`external-agent`）· **终端**（`bash`）· **Agent 循环**（`agent-loop`）· **工作区注入**（`workspace-inject`）· **沙箱**（`sandbox`）· **Computer use**（`computer-use`）· **Cron**（`cron`）· **会话遥测**（`session-telemetry`）。「高级」含 Auto-review classifier。亦可点「打开配置文件」编辑 `~/.xrk/settings.yaml`。

用户主目录种子（skills / standing / recipes → `~/.xrk`）见 [skills-layers.md](./skills-layers.md)；与 Settings Face `base` 默认值无关——多模态默认仍关（`image-gen` / `video-gen` / `video-analyze` mode=off），由 Settings 或 env 旁路打开。

Plugins 里会动到运行时的命名空间：

| Face ns | 字段 | 生效 |
|---------|------|------|
| `mcp` | `servers`（含可选 `enabled`）· `allowConnect` | 热挂载（文件源）；关总开关则 park；`enabled: false` 跳过该台 |
| `web-search` | `provider` · `region`（密钥走 Credentials） | 下次 agent 重建后作用于 `web_search` |
| `bash` | `timeoutMs` · `maxOutputBytes`（默认 **64_000**） | 下次 agent 重建后作用于 `bash` 捕获上限 |
| `agent-loop` | `maxParallelToolCalls` | 同一步并行 settle 池上限（默认 **5**；下次 agent 重建后生效） |
| `agent-loop` | `maxSteps` | 单次用户 turn 的 LLM 步数上限（默认 **1000**） |
| `agent-loop` | `autoContinueOnMaxTokens` · `autoContinueMaxRounds` | 达输出 token 上限时是否自动续写（**默认开**）及每 turn 续写上限（默认 4） |
| `agent-loop` | `toolSettle` | `parallel`（默认，按 `isConcurrencySafe`）或 `serial` |
| `agent-loop` | `llmRetryMaxRetries` | 步内 provider 重试上限（默认 8；`0` 关闭） |
| `agent-loop` | `toolOrder` | 工具线序（yaml / Host；恰好一个 `' '` rest）；留空 = 字典序。Plugins 卡不暴露 |
| `agent-loop` | `compactionStrategy` | 超限策略（软压 **与** overflow）：`prune-summary`（默认）· `prune-only` · `summary-only` · `off`；软上限见下方 Models |
| Models（`llm-deepseek` / `llm-pi-ai` 模型行） | `softBudgetMaxTokens`（可选 keep/buffer） | 按模型的主动压缩软预算；与 `contextWindow` 正交；**留空 = `floor(窗 × 90%)` 仍主动压**（Codex，窗 &lt;8k 不推导）。从「获取模型」采纳且列表带了窗：同样按 90% 填空白软预算；再拉取只补空白，手填不覆盖。有提供方圆环时有效软上限再与窗的 90% 取更紧 |
| `agent-loop` | `toolResultMaxInlineBytes` | 工具正文 spill 上限（默认 **64_000**；`0` 同时关闭 pipeline bound 与 loop spill；全文只写 `~/.xrk/spill/tool-outputs/`） |
| `agent-loop` | `maxRequestImages` · `maxRequestImageLowWater` | 请求级图片软顶（默认 **50**）与张数越顶后保留的最新张数（默认 **15**；不超过高水位）；最老优先卸到低水位 |
| `agent-loop` | `maxConcurrentModelSessions` | 同一供应商/模型路由上**进行中**会话上限（默认 **5**；主会话与子代理同等计数；blank / 闲置历史不计） |
| Models（`llm-deepseek` / `llm-pi-ai` 模型行） | `maxConcurrentSessions`（可选） | 覆盖该模型的进行中会话上限；省略 → `agent-loop.maxConcurrentModelSessions` |
| `agent-loop` | （已删除 `subagentModel`） | 子代理默认继承父会话模型；换模型在 `subagent` 的 `provider`/`model` 上指定 |
| `workspace-inject` | `injectMaxChars` | 下次 agent 重建后作用于 rules/skills 注入预算（默认 **32_000**） |
| `session-telemetry` | `mode` · `endpoint` | **重启 Host** 后挂 sink（关 / memory / OTLP）；`XRK_TELEMETRY` 可 CI 旁路 |
| `sandbox` | `backend` · `dockerImage` · `dockerNetwork` · `windowsMode` | **下次 agent 重建**后热切换 confine Provider；helper / bins 仍仅 env；`XRK_SANDBOX_BACKEND` 可 CI 旁路 |
| `computer-use` | `mode`（默认 **agent-desktop** / 关 / uia / background） | **下次 agent 重建**后热切换；关 = 卸载工具；卡片头开关即时保存；助手路径走 Credentials `XRK_COMPUTER_USE_BACKGROUND`；`XRK_COMPUTER_USE` 可 CI 旁路 |
| `cron` | `enabled` | **热启停** Host ticker 并重建 agent（挂/卸 `cronjob`）；`XRK_CRON` 可 CI 旁路 |
| `browser` | `mode`（**agent-browser** / http / cdp）· `headed`（默认开）· `restore`（默认开）· `profile` · `proxy` · `autoConnect` · `statePath` · `executablePath` · `cdpUrl` | **下次 agent 重建**后热切换；`XRK_BROWSER_CDP_URL` 可 CI 强制 CDP；`XRK_AGENT_BROWSER` 覆盖 CLI |
| `voice` | `mode`（关 / openai）· `baseUrl` | **下次 agent 重建**后热切换；密钥走 Credentials `XRK_VOICE_OPENAI_KEY`；`XRK_VOICE` 可 CI 旁路 |
| `image-gen` | `mode`（关 / openai / fal / xai）· `baseUrl` · `model` | **下次 agent 重建**后热切换；密钥走 Credentials（`XRK_IMAGE_GEN_OPENAI_KEY` / `XRK_IMAGE_GEN_FAL_KEY` / `XRK_IMAGE_GEN_XAI_KEY`）；`XRK_IMAGE_GEN` 可 CI 旁路 |
| `video-gen` | `mode`（关 / openai / fal / xai）· `baseUrl` · `model` | **下次 agent 重建**后热切换；密钥走 Credentials（`XRK_VIDEO_GEN_OPENAI_KEY` / `XRK_VIDEO_GEN_FAL_KEY` / `XRK_VIDEO_GEN_XAI_KEY`）；`XRK_VIDEO_GEN` 可 CI 旁路 |
| `video-analyze` | `mode`（关 / openai）· `baseUrl` · `model` | **下次 agent 重建**后热切换；密钥走 Credentials `XRK_VIDEO_ANALYZE_OPENAI_KEY`；`XRK_VIDEO_ANALYZE` 可 CI 旁路；见 [video-analyze.md](./video-analyze.md) |
| `curated-memory` | `enabled` · `phase2Llm` | **下次 agent 重建**后挂/卸 `memory` 工具与系统提示冻结段；`phase2Llm` 开 Phase2 LLM 巩固；`XRK_CURATED_MEMORY` / `XRK_CURATED_MEMORY_PHASE2` 可 CI 旁路 |
| `external-agent` | `acpAgent` · `codexAppServer` · `claudeCode` | **下次外部 subagent 回合**解析 spawn；对应 env 非空可 CI 旁路 |
| `auto-review` | `enabled` · `classifierUrl`（token 走 Credentials） | **下次工具调用 / classify**；三档 **启发式 · HTTP · 会话 LLM**；会话 `/permission auto` = **无沙箱 + 每调用评审**；`/auto-review` 与 HTTP 面板同源；`XRK_AUTO_REVIEW_CLASSIFIER_URL` 可 CI 旁路（Plugins → 高级）。Host `createAutoReviewToolPre`：`resolveDenyAction` 管评审员 **deny 裁决**（默认 ask→审批）；`onClassifierError: 'ask' \| 'deny'` 管 **技术失败**（默认 **ask**；`deny`=fail-closed `AUTO_REVIEW_DENIED`） |
| `memory-embed` | `url` · `collection`（token 走 Credentials） | **下次 embedding.search**；`XRK_MEMORY_EMBED_URL` 可 CI 旁路（Plugins → 高级） |

Tavily / Brave / DeepSeek Search 密钥：Plugins → Web search 卡或 Settings → Credentials（槽 `XRK_TAVILY_API_KEY` / `XRK_BRAVE_SEARCH_API_KEY` / `XRK_DEEPSEEK_SEARCH_API_KEY`；DeepSeek 也可复用对话密钥，且须钉选提供方 DeepSeek 才会用）。

## 社区插件 Host（可选 env）

联调 [community-plugins.md](./community-plugins.md) 社区 client 时；Host 核心不嵌入 sidecar / 厂商 SDK。日常仍优先 **Plugins**；下列供 CI / 无头。

| 变量 | 含义 |
|------|------|
| `XRK_IM_GATEWAY_URL` | 外接 IM relay 基址（HTTP health；WS `/ws` 可推导） |
| `XRK_IM_GATEWAY_WS_URL` | 显式 IM WebSocket 网关（优先于 URL 推导） |
| `XRK_IM_GATEWAY_TOKEN` | relay / local WS / public IM ingress Bearer；非回环必设 |
| `XRK_IM_WEBHOOK_TOKEN` | 可选；与 gateway token 等价，闸 `/api/im/*/webhook|send|stream` |
| `XRK_MEMORY_EMBED_URL` | 外接向量库 HTTP（如 Qdrant）；非空即旁路 Settings「高级」；未设且无产品 URL 则用 embedded host |
| `XRK_MEMORY_EMBED_TOKEN` | 向量库 API key（可选；亦可经 Plugins → 高级 / Credentials 落盘） |
| `XRK_MEMORY_EMBED_COLLECTION` | 集合名（可选；亦可 Settings `memory-embed.collection`） |
| `XRK_AUTO_REVIEW_CLASSIFIER_URL` | 外接 auto-review **http** 档（POST JSON，回 `verdict` 或 `decision`）；非空即旁路 Settings「高级」；未设时 Host 可走 **会话 LLM**，再否则 **启发式** |
| `XRK_AUTO_REVIEW_CLASSIFIER_TOKEN` | classifier Bearer（可选；亦可经 Plugins → 高级 / Credentials 落盘） |
| `XRK_GENUI_NPM_ALLOWLIST` | 逗号分隔 npm 包，合并进 GenUI component registry |
| `XRK_TONGFLOW_PYTHON` | 用户 Python 解释器（`/tongflow/scan` · `kind:python` 节点） |
| `XRK_TONGFLOW_PYTHON_SCAN` | 自定义 scan 脚本路径 |
| `XRK_TONGFLOW_PYTHON_RUNNER` | 自定义 Python 节点 runner 脚本 |

落盘：`~/.xrk/tongflow/python.json`（`command` · `scanScript` · `nodeRunner`）· `~/.xrk/genui/npm-components.json`。Host boot（`prewarmDshCompatAdapters`）会重建 embedded 向量索引并按 env 启动 IM WS。

## CLI 常用标志

```text
xrkh run|serve|web|doctor|dump-config   # 亦 xrk-harness …
  --preset · --workspace · --host · --port · --open
  serve/web: --no-persist
```

细节：`apps/cli` README · `node apps/cli/dist/bin.js --help`。

## 相关

- HTTP 端点与 SSE：[http-api.md](./http-api.md)
- Host 接线文件地图：[modules/server-host.md](./modules/server-host.md)
- 发包与 private：[publishing.md](./publishing.md)

---

# Configuration Reference

> **Audience**: End users · Integrators

Day-to-day knobs live in **Web Settings** (written to `~/.xrk/settings.yaml` / `.credentials.yaml`). Later sections list Host / CLI **environment variables and on-disk paths** for boot, CI, and headless use — not the primary end-user path. Implementation truth is in code; contract details remain in the topic documents.

## Product Settings first (recommended)

After `xrkh web`:

| Goal | In-shell path |
|------|---------------|
| Model | **Settings → Models** |
| API keys | **Settings → Credentials** (do not `export` env for routine use) |
| Default permission preset | **Settings → Permissions**; session Access chip / `/permission` |
| Git co-author · command-line xrkh | **Settings → General** (`git-attribution` is live; xrkh PATH off by default); remote workspaces → attach MCP |
| MCP · web search · browser · voice · image-gen · video-gen · video-analyze · curated-memory · external-agent · shell · agent loop · workspace inject · sandbox · computer use · cron · session telemetry · auto-review · memory-embed (Advanced) | **Plugins** |
| Open yaml | Settings “Open configuration file” → `{XRK_HOME}/settings.yaml` (usually `~/.xrk/settings.yaml`) |

Agent loop card: soft request budget · keep/buffer · **compaction strategy** · auto-continue · tool-result spill. Shell card: timeout · per-stream output cap. Workspace inject card: rules/skills character budget.

## Secrets and credentials

**Never commit**: `.env`, `.xrk/.credentials.yaml`, `.xrk/settings.yaml`, and `.xrk/workspaces.json` are all gitignored. The repository ships only `.env.example` and `.xrk/*.example` templates.

| Source | Purpose | Precedence (high → low) |
|------|------|-------------------|
| Process **env** | Host auth `XRK_API_KEY`; LLM brand `apiKeyEnv` (CI/headless bypass) | Overrides same-named file keys |
| `~/.xrk/.credentials.yaml` | Face `credentials.set` persistence; **Settings → Credentials** | User home (`XRK_HOME` may override) |
| `~/.xrk/settings.yaml` | Model selection, preset, MCP desired, agent-loop, etc. | Separate from credentials |
| **Settings UI** | Same; written via Face RPC | **Recommended end-user path** |

**Development**: Leave `XRK_API_KEY` empty for local unauthenticated HTTP/Face debugging.  
**Production**: Requires a non-empty `XRK_API_KEY` and a tightened `XRK_CORS_ORIGIN` ([security-checklist.md](./security-checklist.md)).

From-scratch install: [getting-started.md](./getting-started.md).

## On-disk paths (two roots)

| Root | Code | Purpose |
|------|------|---------|
| **Harness home** `~/.xrk` (`XRK_HOME` / `XRK_DSH_HOME` / `DSH_HOME`) | `resolveHarnessHome` / `resolveXrkHome` (Face test override historically named `productDir`; `resolveProductHome` is the same alias) | User settings, credentials, sessions, `workspaces.json`, MCP desired, plugins |
| **Workspace overlay** `{workspace}/.xrk` | `resolveWorkspaceOverlayDir` (legacy alias `resolveProductDir` — easy to confuse with harness home) | Optional project assistant / context / rules / recipes; **not required** |

**Name trap**: `WorkspaceInjectorOptions.productDir` / Face wire `workspace.describe.productDir` mean the **standing/overlay root** (often `{workspace}/.xrk`; harness preset may pass harness home) — **not** `FaceRuntime.productDir`. Change inject roots via inject options; change the settings disk root via `XRK_HOME` / Face harness-home override.
| **Skills** | Multi-root | `.agents/skills` · `.xrk/skills` · `.claude/skills` and peers ([skills-layers.md](./skills-layers.md)) |

**Do not mix**: writing settings into `{workspace}/.xrk` pollutes the project tree and breaks cross-surface reads; writing project inject into `XRK_HOME` makes it global persona. Notes rule `xrk-runtime-surface`.

| Path | Purpose | In git |
|------|------|------|
| `~/.xrk/sessions/` | Default Session store for CLI `serve`/`web` (`sessions.db`; disable with `--no-persist`) | No |
| `~/.xrk/logs/startup-*.log` | Full Host startup failure diagnostics (terminal shows summary; Failed / Waiting sections) | No |
| `~/.xrk/settings.yaml` | Face settings source of truth (models / presets / plugins / permissions, etc.) | **No** (`.example` in repo) |
| `~/.xrk/.credentials.yaml` | API keys (write-only; persisted by `credentials.set`) | **No** |
| `~/.xrk/workspaces.json` | Sidebar workspace list | No |
| `~/.xrk/host-settings.json` | Face MCP desired; hot-mount when file-backed (UTF-8 JSON without BOM) | No |
| `~/.xrk/session-models.json` | Per-session `/model` selection; rehydrated on Host restart | No |
| `~/.xrk/cron/jobs.json` | Cron job catalog (Plugins → Cron master switch) | No |
| `~/.xrk/cron/executions.jsonl` | Cron run ledger (≤1000; `cronjob` action=`runs`) | No |
| `~/.xrk/mcp-tokens/<server>.json` | Device-code token written by `xrkh mcp login` or Settings MCP OAuth (access/refresh/expiry); best-effort 0600 | No (plaintext; protected by file permissions only) |
| `{workspace}/.xrk/skills/` · `recipes/` | Optional project inject; skills also import from `.claude` / `.cursor` peers | No |
| `XRK_POLICY_FILE` | Explicit policy (`.json` / `.yaml` / `.yml` / `.toml` isomorphic v1); wins over default paths | No (do not commit policies that contain secrets) |

Sidecar files often beside sessions: `subagents.json` · `goals.json`.

Hot-reload contract (DSH settings-file): on `settings.yaml` / `host-settings.json` **parse failure, keep the last good document** (warn; never silently empty). Persist merge **refuses to overwrite** a corrupt on-disk file and rolls back in-memory mutate (`settings-persist-failed` → `settings-rejected`); no half-apply then silent continue. Readers strip a leading UTF-8 BOM (common after PowerShell `Set-Content`); prefer BOM-free UTF-8 when editing by hand.

### Where the Agent may write

| Target | Behavior |
|------|------|
| Inside the session **workspace root** | Readable/writable via fs / bash / PTY / LSP (permission presets and path jail) |
| **`~/.xrk`** (settings, credentials, session store, workspace list) | Written by Face / Host; **model tools cannot reach it by default** (unless the workspace is that directory) |
| Product tree `packages/*` · `extensions/*` | Same as editing a normal project only when `--workspace` / the sidebar workspace points at that tree |

Path jail: `exec-fs` `resolveWithinRoot` ([security-checklist.md](./security-checklist.md)).

## Listen and auth

| Variable | Meaning | Default / Notes |
|------|------|-------------|
| `XRK_HOST` | Bind address | Typically `127.0.0.1`; `0.0.0.0` allowed (non-loopback requires `XRK_API_KEY` + explicit `XRK_CORS_ORIGIN` or refuse start; escape hatch `XRK_ALLOW_INSECURE_BIND=1`; also arms access PIN). **No security guarantee** on the public internet — prefer reverse proxy + TLS |
| `XRK_PORT` | Port | Typically `8787`; tests may use `0` |
| `XRK_API_KEY` | Face/HTTP auth | Empty = **dev unauthenticated** (loopback only); same-origin product-shell loopback may omit the header |
| `XRK_CORS_ORIGIN` | CORS | Default `*` (loopback); must be set explicitly off-loopback |
| `XRK_ALLOW_INSECURE_BIND` | Off-loopback escape | `1`/`true` skips the API key / CORS hard gate (intentional debug only) |
| `XRK_RATE_LIMIT` | Per-IP requests per minute | See HTTP implementation |
| `XRK_LOG` / `XRK_LOG_LEVEL` | CLI Host log level: `silent` \| `error` \| `warn` \| `info` \| `debug` | Default `info`; CLI `--verbose` = debug, `--quiet` = warn |

## Preset · Workspace · static shell

| Variable | Meaning |
|------|------|
| `XRK_PRESET` | Host entry default badge: `minimal` \| `shell` \| `frugal` \| `plan` \| `shallow` \| `harness` \| `server` (`server` = harness tools + Host factory; session badge: [profiles.md](./profiles.md)) |
| `XRK_WORKSPACE` | Workspace root |
| `XRK_SURFACE` | Hosting shell surface: `desktop` (Electron) \| `web` (browser, `xrkh web` / `serve`) \| `tui` \| `acp` \| `cli`; drives the model's `## Runtime surface` inject. Declared by the CLI / Desktop Host — not user config |
| `XRK_HOME` | **Harness home** (settings · credentials · `workspaces.json` · sessions · plugins). Not the same root as `{workspace}/.xrk` — see “two roots” above |
| `XRK_WEB_DIST` | Product-shell static root. Default: `product-web/` inside the CLI package, or monorepo `apps/web/dist`. If set, the path must already exist |
| `XRK_SESSIONS_DIR` | Session persistence directory (`sessions.db` · WAL · exclusive `sessions.write.lock`); another Host-shaped live process refuses; a dead PID / non-Host identity (POSIX cmdline · Windows tasklist) clears the stale lock then re-acquires | Host omit = in-memory (CLI serve has its own default) |
| `XRK_SESSIONS_LOCK_RECLAIM` | `1`: phone-guest single-writer shortcut — short wait then one forced clear of a leftover lock. **Do not** enable on Desktop / multi-Host | Injected by the phone shell |
| `XRK_INVARIANTS_FAIL_FAST` | `1` / `true`: wrap SessionStore with core-session / core-agent-loop package-owned invariant companions; relational violations throw `InvariantError` and block append | Off by default (opt-in diagnostics) |
| `XRK_A2A_AGENTS` | A2A peers JSON: `{ "name": { "url", "auth?", "timeout?", "capabilities?" } }`; or `{XRK_HOME}/a2a_agents.json` | Outbound `a2a_*` (harness preset on by default) |
| `XRK_A2A_INBOUND` | `1` / `true`: enable inbound Agent Card + `POST /a2a` `message/send` (Face session inject). Non-empty is CI bypass (`0` force off). Product path: Plugins → **A2A inbound** (`a2a-inbound`) | Off by default |
| `XRK_A2A_INBOUND_SESSION` | Pin inbound to this Face `sessionId` (single-tenant, all peers share); else Settings `a2a-inbound.sessionId`; else **`ws_a2a`** session `a2a-<peer>-<contextId>` | Optional |
| `XRK_A2A_INBOUND_TIMEOUT_MS` | Wait for assistant body (default 120000, min 1000, hard max 600000); Settings `a2a-inbound.timeoutMs` (`0` = default) | Optional |
| `XRK_A2A_MAX_PINGPONG_TURNS` | Per-`context_id` anti-loop turn cap (default 5, hard max 20) | Ping-pong guard |
| `XRK_A2A_CONVERSATIONS_DIR` | A2A conversation JSONL root; default `{XRK_HOME}/a2a_conversations` | Persistence / `a2a_history` |
| `XRK_MEMORY_PROVIDER` | Curated-memory backend: `file` (default) · `http` · `sqlite` | See [curated-memory.md](./curated-memory.md) |
| `XRK_TIME_CONTEXT_REFRESH_MS` | Follow-up time injection interval (ms). Unset defaults to `60000`; `0` = every step; `off` / negative = off | See [cron.md](./cron.md) |
| `XRK_PLUGINS_DIR` | Process plugin root; `web/` subdirectory is client overlay. When unset: use `{XRK_HOME}/plugins` if it already exists (`xrkh plugin add` creates it) |
| `XRK_SKILLS_DIR` | Workspace skills root for `xrkh skill` add/list/remove/path. Unset = `{workspace}/.agents/skills`; a relative value resolves against the workspace — see [skills-layers.md](./skills-layers.md) |
| `XRK_DUMP_SESSION` | When non-empty, CLI `run` dumps session JSONL to stderr (skipped when `--json` already streams the turn) |

### SSH remote workspace (CI / headless · not product UI)

The product **no longer** ships a Settings Remote card; day-to-day remotes go through **MCP**. Local Host + remote cwd can still be enabled via env OpenSSH (no model-facing `ssh_*` tools): non-empty `XRK_SSH_HOST` swaps fs / bash / `run_code` at Host spawn, `workspaceRoot` becomes the remote absolute path; Web directory browse rides SSH; interactive PTY and host-local `openPath` / OS folder picker are off (see `host.describe.remoteExecution`).

| Variable | Meaning |
|------|------|
| `XRK_SSH_HOST` | OpenSSH host or `user@host` alias (non-empty enables) |
| `XRK_SSH_WORKSPACE` | Absolute remote cwd (must start with `/`) |
| `XRK_SSH_USER` | Optional user (omit when host already has `user@`) |
| `XRK_SSH_PORT` | Optional port |
| `XRK_SSH_KEY` | Optional identity file |
| `XRK_SSH_NODE` | Remote Node for `run_code` (default `node`) |
| `XRK_SSH_SKIP_PROBE` | `1` skips Host BatchMode connect probe (CI mocks) |

When SSH is enabled, Host probes with remote `true` before serving (fail-closed); `xrkh doctor` reports an `ssh-remote` row (env only). Cloud tasks / Codex Noise `exec-server` are **not done** (see [status](./status.md)).

### Workspace MCP overlay (`.xrk/mcp.json`)

Optional per-workspace file `{workspace}/.xrk/mcp.json` (orthogonal to coding badges):

```json
{
  "servers": { "local-docs": { "command": "npx", "args": ["-y", "mcp-server-docs"] } },
  "denyGlobal": ["playwright"]
}
```

- `servers` / `mcpServers`: add or same-name override global Host MCP  
- `denyGlobal`: hide listed global names wherever this overlay applies  
- **Config**: Settings / `settings_*` on Xiangyang (奇创)  
- **Usage**: each seat’s `mcp_mount` (global + session workspace + seated member home; session wins). Member-private → agent-home `workspaceId`, not global  
Fingerprint changes rebuild related agents.

### Git co-author (General)

Face ns `git-attribution`: Settings → General → **Git co-author** (default on). On = system prompt asks the agent to append a fixed `Co-authored-by: xrkseek <…>` trailer; off = no such section. Does **not** change `git config` or commit Author (stays the user's local identity). Live on next agent rebuild / turn.

### Pluggable ExecEnvironment (HTTP sidecar)

Mutually exclusive with SSH: when SSH is configured, Host **prefers SSH** and ignores `XRK_EXEC_ENVIRONMENT=http|memory`.

| Variable | Meaning |
|------|------|
| `XRK_EXEC_ENVIRONMENT` | `local` (default) · `memory` · `http` |
| `XRK_EXEC_ENVIRONMENT_URL` | HTTP sidecar base URL (`/health` · file/process RPC) |
| `XRK_EXEC_ENVIRONMENT_TOKEN` | Optional Bearer |

User plugin CLI: `xrkh plugin add|remove|list|path|reconcile` (also `xrk-harness plugin …`; see [plugin-loader.md](./plugin-loader.md)).

Preset selection: [profiles.md](./profiles.md).

## LLM

| Variable | Meaning |
|------|------|
| `XRK_LLM_PRESET` | Provider Registry brand id (`openrouter` · `deepseek` · `custom` …) |
| `XRK_LLM_MODEL` | Optional model override |
| `XRK_LLM_BASE_URL` | Optional baseUrl (often required for `custom`) |
| brand `apiKeyEnv` | e.g. `OPENROUTER_API_KEY` · `DEEPSEEK_API_KEY` · `OPENAI_API_KEY` (see presets table; **not** a unified `XRK_LLM_API_KEY`) |
| `XRK_SUNFLOWER_BUN` | Optional absolute path to Bun for the sunflower-free OpenCode sidecar |
| `XRK_SUNFLOWER_FREE_ROOT` | Optional absolute path overriding the bundled `xrk-sunflower-free` plugin directory |

### Sunflower free (OpenCode + Kilo)

Built-in plugin `xrk-sunflower-free` (**向日葵免费** in the model catalog). **Desktop** and **global CLI** (`@xrkseek/harness-cli`) both ship `extensions/xrk-sunflower-free`; Host boots via `ensureSunflowerFreePlugin` from the install tree. Optional override: `XRK_SUNFLOWER_FREE_ROOT`.

The only user-facing configuration entry is **Settings → Models → Sunflower free** (`openCodeProxy` / `kiloProxy` in the `sunflower-free` namespace). The Plugins page no longer mirrors a second card over the same namespace.

| Lane | Bun |
|------|-----|
| OpenCode (`sunflower-free`) | **Requires** local Bun (Bun binary is not shipped; official installer → `~/.bun/bin`, or `XRK_SUNFLOWER_BUN`). Absent → OpenCode omitted silently; **Kilo still loads** |
| Kilo (`sunflower-kilo`; merges into `sunflower-free` when Kilo-only) | **Not required**; Host → `api.kilo.ai` direct |

Details: [extensions/xrk-sunflower-free/README.md](../extensions/xrk-sunflower-free/README.md).

[llm-provider-registry.md](./llm-provider-registry.md) · [llm-openai-compatible.md](./llm-openai-compatible.md) · [llm-deepseek.md](./llm-deepseek.md).

## Policy · MCP

| Variable | Meaning |
|------|------|
| `XRK_POLICY_FILE` | policy ruleset (JSON / YAML / TOML; tool / provider / mcp …) |
| `XRK_MCP_SERVERS` | Optional; when non-empty wins over file (CI). Product path: Plugins → MCP |
| `XRK_MCP_ALLOW` | Optional; force allow (CI/headless). Product path: MCP card-header master switch |
| `XRK_MCP_OAUTH_URL` · `XRK_MCP_OAUTH_CLIENT_ID` | Target URL and OAuth client id for `xrkh mcp login` (`--url` / `--client-id` win) |
| `XRK_MCP_OAUTH_DEVICE_AUTHORIZATION_URL` · `XRK_MCP_OAUTH_TOKEN_URL` | Explicit device-code endpoints; discovery is skipped only when **both** are set |
| `XRK_MCP_OAUTH_SCOPES` · `XRK_MCP_OAUTH_AUDIENCE` | Requested scopes (space- or comma-separated) · `audience` |
| `XRK_MCP_OAUTH_TOKEN_DIR` | Token directory; default `~/.xrk/mcp-tokens` (`--token-dir` wins) |
| `XRK_MCP_OAUTH_SERVERS_FILE` | File read for `mcp.servers`; default `~/.xrk/host-settings.json` (`--servers-file` wins) |

Behavior notes:

- `mcp.connect` defaults to deny; product path MCP card-header master switch (`allowConnect`) defaults on (can turn off), or `XRK_MCP_ALLOW`; `servers[].enabled === false` skips that server
- When env/config is **empty**, read `~/.xrk/host-settings.json` (`servers` + `allowConnect`) and **hot-mount** after Face mutate; per-server toggles also via Plugin list / `setFaceMcpServerEnabled`
- HTTP MCP `Authorization` comes only from the token `xrkh mcp login` or Plugins → MCP (`mcp.oauth.*`) writes to `<token-dir>/<server>.json` (atomic tmp+rename · best-effort 0600 · refreshed 60s before expiry); with no token the client connects anonymously and the package never guesses endpoints
- When endpoints are unknown, discover via RFC 9728 (`/.well-known/oauth-protected-resource`) → RFC 8414 / OIDC authorization-server metadata; explicit flags / env **always** win over discovery, `--no-discovery` disables it
- Tokens are plaintext local secrets: never in `mcp.servers.env`, never in session logs, never committed

[policy.md](./policy.md) · [modules/mcp.md](./modules/mcp.md) · [host-face.md](./host-face.md).

## Tool-related

| Variable | Meaning |
|------|------|
| `XRK_TAVILY_API_KEY` / `XRK_BRAVE_SEARCH_API_KEY` | Optional env; product path uses Credentials |
| `XRK_PARALLEL_FREE_MCP_URL` | Optional Parallel free MCP URL (default `https://search.parallel.ai/mcp`) |
| `XRK_WEB_SEARCH_PROVIDER` | Optional pinned provider; product path: Plugins → Web search |
| `XRK_BROWSER_CDP_URL` | CI bypass over Settings: Chrome DevTools URL (`http://host:9222` or `ws://…/devtools/browser/…`) — product path: Plugins → Browser; default is `agent-browser`; HTTP snapshot is optional |
| `XRK_AGENT_BROWSER` | Override `agent-browser` binary path (Desktop defaults to Host `node_modules`) |
| `XRK_AGENT_DESKTOP` | Override `agent-desktop` binary path (Desktop defaults to Host `node_modules`) |
| `XRK_WEB_SEARCH_REGION` | Optional DuckDuckGo `kl`; product path: Web search → region |
| `XRK_LSP_COMMAND` / `XRK_LSP_ARGS` | `lsp` stdio language server |
| `XRK_SANDBOX_BACKEND` | CI bypass over Settings: `workspace` (default) · `docker` · `bwrap` · `windows` — product path: Plugins → Sandbox; see [sandbox.md](./sandbox.md) |
| `XRK_SANDBOX_BWRAP_BIN` | bubblewrap binary (default `bwrap`) |
| `XRK_SANDBOX_BWRAP_MODE` | `workspace-write` (default) · `read-only` |
| `XRK_SANDBOX_BWRAP_NETWORK` | `none` (default, no net) · `bridge` / `on` |
| `XRK_SANDBOX_DOCKER_IMAGE` | Docker backend image (required when `backend=docker`) |
| `XRK_SANDBOX_DOCKER_NETWORK` | `none` (default) or `bridge` |
| `XRK_SANDBOX_WINDOWS_HELPER` | Windows backend helper binary (required when `backend=windows`; fail closed without it); probed by `xrkh doctor` |
| `XRK_WEB_FETCH_ALLOWLIST` | Optional `web_fetch` outbound host allowlist (comma-separated; empty = open, private still blocked); audit ring — see [web-tools](./web-tools.md) |
| `XRK_SANDBOX_WINDOWS_MODE` | `workspace-write` (default) · `read-only` · `danger-full-access` |
| `XRK_SANDBOX_WINDOWS_NETWORK` | `none` (default) or `bridge` / `on` |
| `XRK_COMPUTER_USE` | CI bypass over Settings: `agent-desktop` · `uia` · `memory` · `background` · `off`; bare `1`/`true`/`on` soft-enables (follows Settings when set). **Product path: Plugins → Computer use** — do not put this in the user environment; see [computer-use.md](./computer-use.md) |
| `XRK_COMPUTER_USE_BACKGROUND` | Background helper path (also via Credentials; required when `mode=background`) |
| `XRK_CURATED_MEMORY` | CI bypass over Settings: `0` force off · any other non-empty force on — product path: Plugins → Curated memory; see [curated-memory.md](./curated-memory.md) |
| `XRK_CURATED_MEMORY_PHASE2` | CI bypass: `1` / `true` force Phase2 LLM consolidation (product path: Settings `curated-memory.phase2Llm`) |
| `XRK_CRON` | CI bypass over Settings: `0` force off · any other non-empty force on — product path: Plugins → Cron; see [cron.md](./cron.md) |
| `XRK_ACP_AGENT` | CI bypass over Settings: spawn command when `subagent.runtime=acp` (e.g. `xrkh acp`) — product path: Plugins → External agents; see [external-agent.md](./external-agent.md) |
| `XRK_CODEX_APP_SERVER` | CI bypass over Settings: command for `runtime=app-server`; default `codex app-server` |
| `XRK_CLAUDE_CODE` | CI bypass over Settings: command for `runtime=claude-code`; default `claude` (plus `-p`) |
| `XRK_VOICE` | CI bypass over Settings: `memory` or `1` (+ OpenAI key) — product path: Plugins → Voice; see [voice.md](./voice.md) |
| `XRK_VOICE_OPENAI_KEY` / `OPENAI_API_KEY` | Voice openai-mode key (also via Credentials) |
| `XRK_VOICE_BASE_URL` | Optional compatible endpoint (also Settings `baseUrl`; default `https://api.openai.com/v1`) |
| `XRK_IMAGE_GEN` | CI bypass over Settings: `memory` or `1`/`openai`/`fal`/`xai` (+ matching key) — product path: Plugins → Image generation; see [image-gen.md](./image-gen.md) |
| `XRK_IMAGE_GEN_OPENAI_KEY` / `OPENAI_API_KEY` | Image-gen openai-mode key (also via Credentials) |
| `XRK_IMAGE_GEN_FAL_KEY` / `FAL_KEY` | Image-gen fal-mode key |
| `XRK_IMAGE_GEN_XAI_KEY` / `XAI_API_KEY` | Image-gen xai-mode key |
| `XRK_IMAGE_GEN_BASE_URL` | Optional compatible endpoint (also Settings) |
| `XRK_IMAGE_GEN_MODEL` | Optional model (also Settings; defaults by mode) |
| `XRK_VIDEO_GEN` | CI bypass over Settings: `memory` or `1`/`openai`/`fal`/`xai` (+ matching key) — product path: Plugins → Video generation; see [video-gen.md](./video-gen.md) |
| `XRK_VIDEO_GEN_OPENAI_KEY` / `OPENAI_API_KEY` | Video-gen openai-mode key (also via Credentials) |
| `XRK_VIDEO_GEN_FAL_KEY` / `FAL_KEY` | Video-gen fal-mode key |
| `XRK_VIDEO_GEN_XAI_KEY` / `XAI_API_KEY` | Video-gen xai-mode key |
| `XRK_VIDEO_GEN_BASE_URL` | Optional compatible endpoint (also Settings) |
| `XRK_VIDEO_GEN_MODEL` | Optional model / FAL family (also Settings) |
| `XRK_VIDEO_ANALYZE` | CI bypass over Settings: `memory` or `1` (+ OpenAI key) — product path: Plugins → Video analyze; see [video-analyze.md](./video-analyze.md) |
| `XRK_VIDEO_ANALYZE_OPENAI_KEY` / `OPENAI_API_KEY` | Video-analyze openai-mode key (also via Credentials) |
| `XRK_VIDEO_ANALYZE_BASE_URL` | Optional compatible chat endpoint that accepts `video_url` (also Settings) |
| `XRK_VIDEO_ANALYZE_MODEL` | Optional video-capable model (also Settings; default `gemini-2.0-flash`) |
| `XRK_TELEMETRY` | CI bypass over Settings: `0` off · `memory` · `1`/`otlp` (needs endpoint) — product path: Plugins → Session telemetry; see [session-telemetry.md](./session-telemetry.md) |
| `XRK_TELEMETRY_OTLP_ENDPOINT` | OTLP logs URL (preferred over standard OTEL_*) |
| `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | Standard OTel endpoints; either alone is opt-in |
| `OTEL_EXPORTER_OTLP_HEADERS` | Optional `k=v,k2=v2` |
| `XRK_SHELL` and peers | Explicit PTY/shell overrides ([pty-tools.md](./pty-tools.md); child processes scrub credential-shaped env vars) |
| `XRK_SECRETS_BACKEND` | Optional secret backend: `file` (default, `~/.xrk/.credentials.yaml` only) · `memory` (CI) · `keyring` (OS keyring via optional `keytar`; unavailable when missing). CLI logs use unified `redactSecrets` |
| `XRK_SECURITY_GUIDANCE_BLOCK` | When `1`, matching write-path content patterns **refuse** the write (default: append advisory to the tool result) |
| `XRK_SECURITY_GUIDANCE_DISABLE` | When `1`, disable write-path guidance / sensitive-path floor (hardline argv still applies) |

Without Tavily/Brave keys: `web_search` defaults to **parallel-free**, then falls back to DuckDuckGo (DeepSeek Search is pin-only, not Auto). Without an LSP command: `lsp` may still register and **execute fails honestly**.

## Plugins settings (end-to-end)

In the shell: **Plugins → Plugin configuration** (not the Session Import tab). Expand **MCP servers**, **Web search**, **Browser** (`browser`), **Voice**, **Image generation** (`image-gen`; text-to-image + image-to-image / reference edit), **Video generation** (`video-gen`; text/image-to-video + catalog), **Video analyze** (`video-analyze`; whole-clip multimodal; distinct from `browser_vision`), **Curated memory** (`curated-memory`), **External agents** (`external-agent`), **Shell** (`bash`), **Agent loop** (`agent-loop`), **Workspace inject** (`workspace-inject`), **Sandbox** (`sandbox`), **Computer use** (`computer-use`), **Cron** (`cron`), and **Session telemetry** (`session-telemetry`). **Advanced** holds the auto-review classifier and memory-embed vector sidecar. Or use **Open configuration file** for `~/.xrk/settings.yaml`.

User-home seeds (skills / standing / recipes → `~/.xrk`) are documented in [skills-layers.md](./skills-layers.md). They are unrelated to Face `base` defaults — multimodal stays off (`image-gen` / `video-gen` / `video-analyze` mode=off) until Settings or an env bypass enables them.

Plugins mutates these runtime namespaces:

| Face ns | Fields | Takes effect |
|---------|------|------|
| `mcp` | `servers` (optional `enabled`) · `allowConnect` | Hot-mount (file-backed); park when master off; `enabled: false` skips that server |
| `web-search` | `provider` · `region` (keys via Credentials) | Applies to `web_search` after the next agent rebuild |
| `bash` | `timeoutMs` · `maxOutputBytes` (default **64_000**) | Applies to bash capture cap after the next agent rebuild |
| `agent-loop` | `maxParallelToolCalls` | Caps the parallel settle pool for one step (default **5**; after next agent rebuild) |
| `agent-loop` | `maxSteps` | Max LLM steps per user turn (default **1000**) |
| `agent-loop` | `autoContinueOnMaxTokens` · `autoContinueMaxRounds` | Auto-resume when the model hits its output token cap (**default on**) and per-turn continuation cap (default 4) |
| `agent-loop` | `toolSettle` | `parallel` (default, by `isConcurrencySafe`) or `serial` |
| `agent-loop` | `llmRetryMaxRetries` | In-step provider retry cap (default 8; `0` disables) |
| `agent-loop` | `toolOrder` | Tool line order (advanced; hand-edit settings — Plugins card no longer exposes it; exactly one `' '` rest); blank = lexicographic |
| `agent-loop` | `compactionStrategy` | Over-budget strategy (soft budget **and** overflow): `prune-summary` (default) · `prune-only` · `summary-only` · `off`; soft ceiling is per model (below) |
| Models (`llm-deepseek` / `llm-pi-ai` model rows) | `softBudgetMaxTokens` (optional keep/buffer) | Per-model proactive soft compact budget; orthogonal to `contextWindow`; **blank = `floor(window × 90%)` and still proactive** (Codex; window &lt;8k does not derive). **Fetch models** fills blank soft the same 90% way; later fetch only fills blanks; hand-tuned values stay. With a provider ring, effective soft is also `min`’d to 90% of the window |
| `agent-loop` | `toolResultMaxInlineBytes` | Tool-result spill ceiling (default **64_000**; `0` disables both pipeline bound and loop spill; one full body under `~/.xrk/spill/tool-outputs/`) |
| `agent-loop` | `maxRequestImages` · `maxRequestImageLowWater` | Request-level image soft cap (default **50**) and newest count kept after a trip (default **15**; clamped to high-water); oldest-first drain to low-water |
| `agent-loop` | `maxConcurrentModelSessions` | Running sessions on one provider/model route (default **5**; parent + subagent count equally; blank / idle history do not count) |
| Models (`llm-deepseek` / `llm-pi-ai` model rows) | `maxConcurrentSessions` (optional) | Override the live-session ceiling for that model; omit → `agent-loop.maxConcurrentModelSessions` |
| `agent-loop` | (`subagentModel` removed) | Children inherit the parent model; pin a different route on the `subagent` call's `provider`/`model` |
| `workspace-inject` | `injectMaxChars` | Rules/skills inject budget after the next agent rebuild (default **32_000**) |
| `session-telemetry` | `mode` · `endpoint` | **Host restart** mounts the sink (off / memory / OTLP); `XRK_TELEMETRY` may CI-bypass |
| `sandbox` | `backend` · `dockerImage` · `dockerNetwork` · `windowsMode` | **Live** on next agent rebuild (confine Provider); helper / bins stay env-only; `XRK_SANDBOX_BACKEND` may CI-bypass |
| `computer-use` | `mode` (default **agent-desktop** / off / uia / background) | **Live** on next agent rebuild; off unregisters the tool; header switch saves immediately; helper path via Credentials `XRK_COMPUTER_USE_BACKGROUND`; `XRK_COMPUTER_USE` may CI-bypass |
| `cron` | `enabled` | **Live** Host ticker start/stop + agent rebuild (mount/unmount `cronjob`); `XRK_CRON` may CI-bypass |
| `browser` | `mode` (**agent-browser** / http / cdp) · `headed` (default on) · `restore` (default on) · `profile` · `proxy` · `autoConnect` · `statePath` · `executablePath` · `cdpUrl` | **Live** on next agent rebuild; `XRK_BROWSER_CDP_URL` may force CDP; `XRK_AGENT_BROWSER` overrides the CLI |
| `voice` | `mode` (off / openai) · `baseUrl` | **Live** on next agent rebuild; key via Credentials `XRK_VOICE_OPENAI_KEY`; `XRK_VOICE` may CI-bypass |
| `image-gen` | `mode` (off / openai / fal / xai) · `baseUrl` · `model` | **Live** on next agent rebuild; keys via Credentials (`XRK_IMAGE_GEN_OPENAI_KEY` / `XRK_IMAGE_GEN_FAL_KEY` / `XRK_IMAGE_GEN_XAI_KEY`); `XRK_IMAGE_GEN` may CI-bypass |
| `video-gen` | `mode` (off / openai / fal / xai) · `baseUrl` · `model` | **Live** on next agent rebuild; keys via Credentials (`XRK_VIDEO_GEN_OPENAI_KEY` / `XRK_VIDEO_GEN_FAL_KEY` / `XRK_VIDEO_GEN_XAI_KEY`); `XRK_VIDEO_GEN` may CI-bypass |
| `video-analyze` | `mode` (off / openai) · `baseUrl` · `model` | **Live** on next agent rebuild; key via Credentials `XRK_VIDEO_ANALYZE_OPENAI_KEY`; `XRK_VIDEO_ANALYZE` may CI-bypass; see [video-analyze.md](./video-analyze.md) |
| `curated-memory` | `enabled` · `phase2Llm` | **Live** on next agent rebuild (mount/unmount `memory` tool + frozen system prompt); `phase2Llm` enables Phase2 LLM consolidation; `XRK_CURATED_MEMORY` / `XRK_CURATED_MEMORY_PHASE2` may CI-bypass |
| `external-agent` | `acpAgent` · `codexAppServer` · `claudeCode` | **Live** on next external subagent turn; matching env non-empty may CI-bypass |
| `auto-review` | `enabled` · `classifierUrl` (token via Credentials) | **Live** on next tool call / classify; tiers **heuristic · HTTP · session LLM**; session `/permission auto` = **no sandbox + per-call review**; `/auto-review` + HTTP panel share enable; `XRK_AUTO_REVIEW_CLASSIFIER_URL` may CI-bypass (Plugins → Advanced). Host `createAutoReviewToolPre`: `resolveDenyAction` covers reviewer **deny verdicts** (default ask→approval); `onClassifierError: 'ask' \| 'deny'` covers **technical failures** (default **ask**; `deny` = fail-closed `AUTO_REVIEW_DENIED`) |
| `memory-embed` | `url` · `collection` (token via Credentials) | **Live** on next embedding.search; `XRK_MEMORY_EMBED_URL` may CI-bypass (Plugins → Advanced) |

Tavily / Brave / DeepSeek Search keys: Plugins → Web search card or Settings → Credentials (slots `XRK_TAVILY_API_KEY` / `XRK_BRAVE_SEARCH_API_KEY` / `XRK_DEEPSEEK_SEARCH_API_KEY`; DeepSeek may reuse the chat key and is used only when the provider is pinned to DeepSeek).

## Community plugin Host (optional env)

For [community-plugins.md](./community-plugins.md) clients; the Host core does not embed sidecars or vendor SDKs. Prefer **Plugins** for day-to-day use; these are for CI / headless.

| Variable | Meaning |
|------|------|
| `XRK_IM_GATEWAY_URL` | External IM relay base (HTTP health; WS `/ws` may be inferred) |
| `XRK_IM_GATEWAY_WS_URL` | Explicit IM WebSocket gateway (overrides URL inference) |
| `XRK_IM_GATEWAY_TOKEN` | Bearer for relay / local WS / public IM ingress; required off-loopback |
| `XRK_IM_WEBHOOK_TOKEN` | Optional alias of gateway token; gates `/api/im/*/webhook|send|stream` |
| `XRK_MEMORY_EMBED_URL` | External vector HTTP (e.g. Qdrant); non-empty bypasses Settings Advanced; embedded host when unset and no product URL |
| `XRK_MEMORY_EMBED_TOKEN` | Vector API key (optional; also via Plugins → Advanced / Credentials) |
| `XRK_MEMORY_EMBED_COLLECTION` | Collection name (optional; also Settings `memory-embed.collection`) |
| `XRK_AUTO_REVIEW_CLASSIFIER_URL` | External auto-review **http** tier (POST JSON, `verdict` or `decision`); non-empty bypasses Settings Advanced; else Host may use **session LLM**, else **heuristic** |
| `XRK_AUTO_REVIEW_CLASSIFIER_TOKEN` | Classifier Bearer (optional; also via Plugins → Advanced / Credentials) |
| `XRK_GENUI_NPM_ALLOWLIST` | Comma-separated npm packages merged into GenUI registry |
| `XRK_TONGFLOW_PYTHON` | User Python interpreter (`/tongflow/scan` · `kind:python` nodes) |
| `XRK_TONGFLOW_PYTHON_SCAN` | Custom scan script path |
| `XRK_TONGFLOW_PYTHON_RUNNER` | Custom Python node runner script |

On disk: `~/.xrk/tongflow/python.json` (`command` · `scanScript` · `nodeRunner`) · `~/.xrk/genui/npm-components.json`. Host boot (`prewarmDshCompatAdapters`) rebuilds the embedded vector index and starts IM WS when env is set.

## Common CLI flags

```text
xrkh run|serve|web|doctor|dump-config   # also xrk-harness …
  --preset · --workspace · --host · --port · --open
  serve/web: --no-persist
```

Details: `apps/cli` README · `node apps/cli/dist/bin.js --help`.

## Related

- HTTP endpoints and SSE: [http-api.md](./http-api.md)
- Host wiring file map: [modules/server-host.md](./modules/server-host.md)
- Publishing and private packages: [publishing.md](./publishing.md)
