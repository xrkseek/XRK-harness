# Skill 索引（XRK-Harness 本仓库）

Coding Agent / 克隆本仓改**内核**：根 [`AGENTS.md`](../../AGENTS.md) · rule [`xrk-workspace-mode`](../rules/xrk-workspace-mode.mdc)。  
**本仓作工作区写插件**（对标 AGT 写 Core）：仓库 [`.agents/`](../../.agents/) · skill **`xrk-harness-monorepo`**。

| 读者 | 放哪 | 写什么 |
|------|------|--------|
| **Coding Agent** | `.cursor/skills/xrk-*` · `AGENTS.md` | 改 loader / preset / Face / extensions |
| **产品 Agent** | 本仓 overlay `.agents/skills/*`；产品默认 `~/.xrk/skills/*`（CLI seeds） | 写插件、验证、kind 选型 |
| **契约** | `docs/*` | 行为真源；skill 只索引 |

## 一眼锁定（任务 → Skill）

| 你在做什么 | 先读 |
|------------|------|
| **本仓作工作区写插件**（产品 UI） | 产品 **`xrk-harness-monorepo`** → `xrk-plugin-*` |
| **写 / 审进程插件**（Cursor 改金样/loader） | `xrk-plugin-dev` → `xrk-extensions` |
| **原生 client 壳**（槽位 · `useModelSelection` · 主题） | [docs/client-plugin-development.md](../../docs/client-plugin-development.md) · `xrk-extensions` · 金样 `example-composer-action` |
| **kind 选型**（tools / prompt / commands / client） | `xrk-extensions` · 产品 `xrk-plugin`（kind 段） |
| **MCP vs 进程插件** | `xrk-mcp-plugins` · [docs/modules/mcp.md](../../docs/modules/mcp.md) |
| **社区 client / host.mjs / dsh-compat** | `xrk-community-plugins` · [docs/community-plugins.md](../../docs/community-plugins.md) |
| **写产品 SKILL.md** | `xrk-workspace-skills`（对标 Cursor create-skill / create-rule） |
| **改 loader / discover / inventory** | `xrk-plugin-dev` · [docs/plugin-loader.md](../../docs/plugin-loader.md) |
| **改 preset 接线** | `xrk-plugin-dev` · [docs/profiles.md](../../docs/profiles.md) |
| **Settings / 模型 / MCP 设置 UI** | rule `xrk-client-face-ui` |
| **壳动效 / 概况·侧栏掉帧** | [docs/shell-performance.md](../../docs/shell-performance.md) · rule **`xrk-shell-motion`** |
| **Overview / details soft faces（uSES #185）** | rule `xrk-overview-uses` |
| **Face wire ↔ client Zod / session.list** | rule `xrk-face-client-wire` |
| Session / meter / compaction | `xrk-meter-session` |
| **Desktop / Web 事件载波**（host SSE · MCP/子代理实时） | `xrk-desktop-events` · rule `xrk-desktop-events` · [host-face](../../docs/host-face.md) |
| **Desktop 测包 / 自动更新源 / 发新版上 GitHub Release** | 本仓 `.agents/skills/xrk-desktop-update-feed` · 发包链 `xrk-release-chain` |
| **本机产物落点 · ≤5 版备份 · 测试隔离 home** | rule **`xrk-local-artifacts`** · skill **`xrk-local-artifacts`** · [publishing](../../docs/publishing.md) · [testing](../../docs/testing.md) |
| **三生态总控**（CLI · Desktop · Mobile 打包/隔离验收；前台命令） | `.agents/skills/xrk-dev-surfaces` · rule `xrk-dev-surfaces` |
| **手机 APK / 真机**（ASCII 拷贝、arm64+runtime 门禁、**ENGINE_TGZ**、**禁 MuMu**、壳≠机内 xrkh） | `.agents/skills/xrk-mobile-apk` · rule `xrk-mobile-apk` · `pack-local-engine.ps1` · 总控 `xrk-dev-surfaces` |
| **手机本机 ASR**（原生录音 · guest SenseVoice · sherpa 硬装 · 模型 `{XRK_HOME}/voice/sensevoice`） | `.agents/skills/xrk-mobile-voice` · rule `xrk-mobile-voice` · [docs/voice.md](../../docs/voice.md) |
| **安卓发行版**（同号必做：`release_assets.py` → `gh release` @ mobile · **本机 out APK ≠ 发行**） | `xrk-mobile-apk`「发行版」· `xrk-release-flow` 步骤 6–7 · mobile `docs/release.md` |
| 写 / 改文档 | `xrk-docs-audience` |
| 发行说明 | `xrk-release-notes` |
| **发版流水线**（预备 → tgz → release → **再**桌面+APK → **桌面 GH** → **安卓 GH** → site push → 清理；**禁止并行 stage**） | rule **`xrk-release-flow`** · `.agents/skills/xrk-release-chain` · `xrk-desktop-update-feed` · `xrk-mobile-apk` |
| **npm 打包选源**（官方 registry + Clash；**禁淘宝/npmmirror**） | `.agents/skills/xrk-github-npm-net` |
| 项目知识总索引（发版/网络/手机/踩坑） | `.agents/skills/xrk-harness-knowledge-map` |
| Node ≥26 / 门禁 | rule `xrk-node26` |
| **三端表面 / 两盘根**（禁 Host 手写 `XRK_SURFACE` 分叉；`productDir` 同名陷阱；Desktop/CLI 双 cold） | rule **`xrk-runtime-surface`** · [workspace-inject](../../docs/workspace-inject.md) · [configuration](../../docs/configuration.md)「两盘根」 |
| 文档身份 / 双语 | rule `xrk-product-identity` |

## 维护向技能（Coding · `xrk-*`）

| Skill | 用途 |
|-------|------|
| **`xrk-plugin-dev`** | 插件体系总览：loader → preset → Face；改仓内 `extensions/` |
| **`xrk-extensions`** | `tools` / `prompt` / `commands` 契约与金样 |
| **`xrk-mcp-plugins`** | MCP 包 vs 进程插件；policy · 热挂载 |
| **`xrk-community-plugins`** | 社区 client · `xrk.host.json` · dsh-compat 层级 |
| **`xrk-workspace-skills`** | 产品 skill 写法 · frontmatter |
| `xrk-meter-session` | Meter / compaction / TokenUsage |
| **`xrk-desktop-events`** | Web vs Desktop mux/host 载波；禁 stub host SSE |
| **`xrk-desktop-update-feed`**（`.agents/skills`） | 未签名测包、GitHub Release（exe+yml）、N-1 装 / N 喂；AGT harness-download 已退役 |
| **`xrk-local-artifacts`** | 固定落点、`pnpm prune:local`、`subst` 仅 X:、`XRK_HOME` 隔离 |
| rule `xrk-local-artifacts` | 同上红线（alwaysApply） |
| rule `xrk-face-client-wire` | Face 发射字段与 apiproxy Zod 同批扩展；list 按行容错 |
| rule `xrk-desktop-events` | Desktop 必须开 `xrk-app://stream` host SSE |
| `xrk-docs-audience` | 教科书身份与双语 |
| `xrk-release-notes` | `docs/releases/**` 文体 |

## 产品向技能

本仓 `.agents/skills/` **只**增量。跨工作区剧本在 `apps/cli/seeds/skills/` → `~/.xrk/skills/`。

| Skill | 落点 | 触发语 |
|-------|------|--------|
| **`xrk-harness-monorepo`** | 本仓 overlay | harness 源码仓作工作区、写 extensions 插件、monorepo 总控 |
| **`xrk-harness-architecture`** | 本仓 overlay | 本仓架构总览 |
| **`xrk-plugin`**（三合一：kind → author → verify） | CLI seeds | 写插件 / 选型 / 验证 |
| **`xrk-create-skill`** · **`xrk-models-settings`** · **`xrk-capability-attach`** | CLI seeds | 写 skill / 配模型 / 挂 MCP |
| **`xrk-delegate`** · **`xrk-code-review`** · **`xrk-craft`** | CLI seeds | 委派 / 只读审 diff / 工艺阶梯（大活走站立同会话 outline→todo） |

会话徽章用 **XRK Harness**（`harness`）或 **Frugal**（省钱）；全局人格可放 `~/.xrk/`。见 [`.agents/README.md`](../../.agents/README.md)。

## 与 XRK-AGT 对照

| XRK-AGT | XRK-Harness |
|---------|-------------|
| 工作区写 `core/workspace-Core/` | 工作区写 **`extensions/<plugin-id>/`** |
| `agents/workspace/AGENTS.md` | **`.agents/AGENTS.md`**（**替代**根 AGENTS inject） |
| `agents/rules/workspace-dev.mdc` | `.agents/context/workspace-plugin-dev.md` |
| `agent-core` · `agent-core-dev` | **`xrk-harness-monorepo`** · `xrk-plugin-*` |
| 根 `AGENTS.md`（框架维护） | 根 `AGENTS.md`（Cursor only；Host 跳过） |
| `core/*/plugin/*.js` + PluginBase | `extensions/*` + `createPlugin()` |
