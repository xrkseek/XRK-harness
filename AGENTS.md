---
xrk-inject: false
---

# AGENTS.md — XRK-Harness

> **读者**：维护者 · Coding Agent（**笔记**，不是终端用户手册）。

> **Host inject**：本文件带 `xrk-inject: false`，产品 Agent **不注入**（Cursor 改内核仍读）。工作区产品层用 `.agents/` / `.xrk/` 增量；根与 overlay **可同时注入**（无同文重复即可）。

面向**克隆本仓、改代码 / 写测 / 同步教科书**的人。

| 读什么 | 角色 |
|--------|------|
| 根 [README.md](./README.md) · [docs/](./docs/README.md) | **教科书**（产品与契约） |
| [docs/audiences.md](./docs/audiences.md) · [docs/maintainer.md](./docs/maintainer.md) | 身份标准 · 交接 |
| 本文件 · `.cursor/rules` · `.cursor/skills` | **笔记**（改码红线与流程；勿与产品 skills 混用 — [skills-layers](./docs/skills-layers.md)） |
| Cursor Canvas | **本机草稿**（不入库） |

冲突时以**代码**为准；能力是否可依赖以 [docs/status.md](./docs/status.md) 为准。**不要**把笔记里的禁令抄进教科书。

---

## 产品站立种子 vs 本文件

| 载体 | 读者 | 写什么 |
|------|------|--------|
| **`apps/cli/seeds/standing/`** → `~/.xrk/AGENTS.md` · `SOUL.md` | **终端用户产品 Agent**（全席员工手册） | 怎么干活、听谁的、路由到哪本 skill；**禁止**塞注入图层 / 指纹刷新 / 本仓改码红线 |
| **本文件（根 `AGENTS.md`）** | 维护者 · Cursor Coding Agent | 改本仓；Host **不**把本文件注入产品 Agent（有工作区 `.agents/AGENTS.md` 时更是） |

注入分层、audience、`XRK.md` 仅父会话、指纹覆盖等：**教科书** [docs/workspace-inject.md](./docs/workspace-inject.md) · [docs/skills-layers.md](./docs/skills-layers.md)；改口径落点用笔记 skill **`xrk-inject-layer`**。手改 `~/.xrk/AGENTS.md` 会被 establish 指纹盖掉——改 seed 源再建立。

---

## 角色边界

| 你是谁 | 改哪里 | 不要做 |
|--------|--------|--------|
| **集成试用** | 本地 env · workspace · 扩展插件目录 | 为「先跑起来」改内核契约；勿把密钥提交进仓 |
| **能力叶作者** | `packages/exec-*` · `packages/mcp` · `packages/llm-*` · `packages/workspace` · `packages/policy` 等 | 从 `apps/*` 反向依赖；在 preset 里写业务逻辑 |
| **内核维护者** | `packages/kernel` · `protocol` · `compose` · `core-*` | `kernel` → `compose`；引入 Go / 多语言宿主树；全局 Proxy / 裸名上帝对象 |
| **Host / Face** | `packages/server/*` · Face wire | server → 具体 llm 适配实现；把 Cordis Host 嵌进内核 |
| **产品壳** | `apps/web` · `packages/client/*` · 品牌 `apps/web/public` | 当 GitHub Fork 向上游 deepseek-ai 提 PR；vendor / 捕获目录；用裸 Vite 当产品入口 |
| **Preset** | `presets/minimal\|harness\|server` | 业务逻辑、密钥、绕过 policy 的默认放行 |
| **进程插件** | `extensions/*`（`kind: tools\|prompt\|commands`） | 依赖 `apps` 内部私有路径 |
| **文档 / 发布** | `docs/*`（教科书）· `CONTRIBUTING` · `publishing` | 把未实现写成规格；本机路径进教科书；把笔记红线写进 `docs/` |
| **Coding Agent** | 用户指定切片 | 擅自 commit / push；跳过 `pnpm check` |

---

## 栈与启动

- **Node ≥ 26** · **pnpm** 精确版钉在根 `packageManager`（当前 **11.22.0**）：本机 `npm install -g pnpm@…`；CI `pnpm/action-setup`；勿随手升大版本
- **禁止**用 Cursor 自带 `helpers/node.exe`（常为 Node 22）跑门禁 / 发版；Windows 上先把**本机 `where.exe node` 探测到的**系统 Node 目录插到 `PATH` 最前（见笔记 rule `xrk-node26`，**勿写死 C: 或其它盘符**）
- 构建：`pnpm install` → `pnpm build`（或 `pnpm check`）
- CLI：`node apps/cli/dist/bin.js run|serve|web|doctor|dump-config`
- 首读（按任务）：

| 任务 | 先读 |
|------|------|
| 任意改动 | [docs/status.md](./docs/status.md) · 本文件角色表 |
| Session / 事件 | 教科书 [session.md](./docs/session.md) · [protocol-events](./docs/protocol-events.md) · [session-compaction](./docs/session-compaction.md)；改 meter 开笔记 `.cursor/skills/xrk-meter-session` |
| 写 / 改文档 | [docs/audiences.md](./docs/audiences.md) · 笔记 skill `xrk-docs-audience` |
| 工具 | [docs/tool-pipeline.md](./docs/tool-pipeline.md) · [seams](./docs/seams.md) |
| Host / Face | [docs/host-face.md](./docs/host-face.md) · [http-api](./docs/http-api.md) |
| Face → client wire / Zod | 笔记 rule **`xrk-face-client-wire`**（扩展枚举须同批改 apiproxy） |
| MCP | [docs/modules/mcp.md](./docs/modules/mcp.md) · [policy](./docs/policy.md) |
| **进程插件 / extensions** | [docs/plugin-development.md](./docs/plugin-development.md) · 笔记 **`xrk-plugin-dev`** · **`xrk-extensions`** |
| **社区 Host / client** | [docs/community-plugins.md](./docs/community-plugins.md) · 笔记 **`xrk-community-plugins`** |
| **产品 skill（插件教练）** | [`.agents/skills/`](./.agents/skills/) · 笔记 **`xrk-workspace-skills`** |
| 壳 UI | [docs/host-face.md](./docs/host-face.md) · [shell-performance](./docs/shell-performance.md) · `apps/web` · `packages/client`；笔记 rule **`xrk-shell-motion`** |
| **Desktop / Web 事件载波** | [host-face](./docs/host-face.md)「Web / Desktop 载波」· 笔记 **`xrk-desktop-events`** |
| 包落点 | [docs/modules/](./docs/modules/README.md) |
| 门禁 | [docs/testing.md](./docs/testing.md) · [CONTRIBUTING.md](./CONTRIBUTING.md) |
| **Skill 索引** | [`.cursor/skills/SKILL_INDEX.md`](./.cursor/skills/SKILL_INDEX.md) |
| 教科书 vs 笔记 | [docs/audiences.md](./docs/audiences.md) · [docs/README.md](./docs/README.md) · `.cursor/rules/xrk-product-identity.mdc` |
| 交接 / 发版 | [docs/maintainer.md](./docs/maintainer.md) · [docs/publishing.md](./docs/publishing.md)「流水线顺序」· rule **`xrk-release-flow`** · skill `xrk-release-notes` · `xrk-release-chain` |
| **本机产物 / 验收隔离** | [publishing](./docs/publishing.md)「本机产物」· [testing](./docs/testing.md) §10 · rule/skill **`xrk-local-artifacts`** · 总控 **`xrk-dev-surfaces`** · `pnpm prune:local` · `pnpm clean:test-temp`（Host 只复用 `.xrk-smoke`，禁 TEMP 并行槽） |

全索引：[docs/README.md](./docs/README.md)。

---

## 目录真源

以本仓树与 [docs/architecture.md](./docs/architecture.md) 为准。**改路径先改规格再改代码。**

```text
apps/          → sdk | server | presets
presets/sdk/server → core* | llm | mcp | attachment | exec* | workspace | policy | compose
core* / 能力叶 → kernel | protocol | compose
compose        → 零或薄依赖（禁止 kernel → compose）
```

禁止边（摘要）：

- `server` → 具体 llm 适配包
- `core-agent` → 具体 exec 实现
- `extensions` → `apps` 内部
- presets 写业务逻辑

---

## 按域放码

| 域 | 落点 | 备注 |
|----|------|------|
| CLI | `apps/cli` | bin **`xrkh`**（亦 `xrk-harness`） |
| 产品壳 | `apps/web` + `packages/client/*` | serve 用 `apps/web/dist`（gitignore）；组装 `web:build` · `client:bundle` · `web:assemble` |
| Desktop 壳 | `apps/desktop`（`@xrkseek/harness-desktop`，**private**） | 不进公共 npm；决策 [ADR-0008](./docs/adr/0008-desktop-shell-private-host.md)；根脚本 `build:desktop` / `dev:desktop` / `start:desktop`；能力未做完前勿当产品入口 |
| Desktop Host | `apps/desktop-host`（`@xrkseek/harness-desktop-host`，**private**） | 上游 Node 子进程入口；组合本仓 Host / Face / Web dist；**禁止** Cordis boot/overlay |
| Face 验证台 | `apps/console` | `?console=1`；维护者接线工具，**不是** `serve` 缺 dist 时的产品替代 |
| SDK 表面 | `packages/sdk`（`@xrkseek/harness`） | 对外组合入口 |
| Host 接线 | `packages/server/host` · `face` · `http` · `config` · `loader` | Face 只对接 wire |
| Session / Agent / Tools | `packages/core-*` | 事件可重建；turn 短寿 |
| LLM | `packages/llm-*` · `llm/registry` | 密钥仅运行时；Registry 单路径 |
| MCP | `packages/mcp` | 默认 deny；Host `XRK_MCP_*` 或文件真源热挂载 |
| Exec | `packages/exec-*` | Definition / Provider / Consumer 缝 |
| Preset | `presets/*` | 只 `create*Composition` 接线 |
| 示例插件 | `extensions/example-tools` | `XRK_PLUGINS_DIR` |
| 规格 | `docs/*.md` · `docs/modules/` · `docs/adr/` | 只写已有行为 |
| 本机对照 | Cursor Canvas | **不入库** |

---

## 红线

| 红线 | 含义 |
|------|------|
| 宿主仅 TypeScript | 无 Go / 多语言宿主树（[ADR-0001](./docs/adr/0001-typescript-only-host.md)） |
| Session 长寿 · loop 短寿 | 模型可见输入必须可从 session 事件重建（[ADR-0003](./docs/adr/0003-session-long-loop-short.md)） |
| 无全局 Proxy | 组合用 `@xrkseek/compose`（[ADR-0005](./docs/adr/0005-compose-leaf.md)） |
| 外壳 / 内核 | 壳可二次创作；内核不可让；不对 deepseek-ai 提 PR；无 vendor（[ADR-0002](./docs/adr/0002-no-embed-upstream.md)） |
| presets | 无业务逻辑 |
| 密钥 | 不入库；`.xrk/.credentials.yaml` · `.xrk/settings.yaml` · `.env` 已 gitignore；仓内仅 `*.example` 模板 |
| 文档诚实 | 未实现 → `status`「未做」；勿写成假 API / 路线清单当规格 |
| 本机泄漏 | 绝对路径、固定代理端口 → Canvas，不进 `docs/` / README |
| 本机产物 | Desktop/exe/tgz 只落固定目录；版本备份 **≤5**；`pnpm prune:local`；禁止污染日用 `~/.xrk`；手工 Host 唯一槽 `.xrk-smoke`（rule **`xrk-local-artifacts`**） |

产品身份细则：`.cursor/rules/xrk-product-identity.mdc`。

---

## 完成定义（切片）

**代码 + 测试 +（若改契约）对应规格同步 + `pnpm check` 绿。**

| 改动 | 必须同步 |
|------|----------|
| SessionEvent / HTTP body | `docs/session*.md` · `http-api.md` · protocol |
| 工具管道 / settle | `docs/tool-*.md` |
| Preset 选项 | `docs/profiles.md` · preset README |
| 新能力是否可依赖 | `docs/status.md` |
| Face / MCP 产品面 | `host-face.md` · `modules/mcp.md` · status |
| Face LLM 提供方（含 Custom） | `docs/llm-provider-registry.md` 完成清单（列 · 解析 · 凭据 · 测 · 构建） |
| Face LLM 手写路由 | [llm-provider-registry.md](./docs/llm-provider-registry.md)「Settings 手写路由」完成清单 |

空壳能力：实现前 **只** 更新 status「未做」。

用户未明确要求时：**不要** `git commit` / `push`。

---

## 常见扩展路径

1. **工具**：`ToolDefinition` + `createToolRegistry`；IO 走 `@xrkseek/exec-*` Provider  
2. **守卫**：`pipeline.onGuard`；可选 `policy` → `createPolicyToolPre`  
3. **Preset**：组合现有包；参考 `presets/minimal/preset.ts`  
4. **进程插件**：`extensions/*` + `kind: tools|prompt|commands`；`XRK_PLUGINS_DIR`  
5. **测例**：`packages/**/tests`；LLM 用 `@xrkseek/llm-replay`；无密钥  

---

## 相关入口

| 读者 | 入口 |
|------|------|
| 所有人（安装 / 产品） | [README.md](./README.md) |
| 贡献者 | [CONTRIBUTING.md](./CONTRIBUTING.md) |
| 规格索引 | [docs/README.md](./docs/README.md) |
| 能力诚实 | [docs/status.md](./docs/status.md) |
| 包地图 | [docs/modules/README.md](./docs/modules/README.md) |
