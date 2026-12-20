# 工作区注入

> **读者**：集成者 · 贡献者

产品上下文以**持久** `user/message` 事件注入，**不**写入三层 **system** 字符串。System 保留 persona / plugin `promptSections`，以稳定 prompt cache。

回合级 / 可重算的 ephemeral 上下文走 **[context-fragments](./context-fragments.md)**（`additional_context` · recap · …），与本文 inject **分层**，不要混进 skill-catalog / agent-instructions。

## 两层模型

**用户主目录 = 全局养 AI**，**工作区 = 项目覆盖**。

| 层 | 路径 | 优先级 |
|----|------|--------|
| **全局 · 产品家** | `{XRK_HOME}/`（默认同 `~/.xrk/`；可迁到 `.xrk-smoke` 等，一机可多份；Desktop 可在设置里改路径，偏好写在 Electron userData，**重启后生效**） | 低 |
| **全局 · 业界家** | `~/.agents/` · `~/.claude/` · `~/.codex/`（**始终** OS 家目录，不跟 `XRK_HOME` 迁） | 低 |
| **工作区** | `{workspace}/` 下同厂商路径 + `.xrk/`（含 `.cursor/rules`；家目录 `~/.cursor` **不**注） | 高 |

Inject 按节顺序追加；同名正文 dedupe；**后出现的节更接近当轮任务**。Skills catalog 同样：home 低优先级，项目内高优先级。节渲染带 `> source: <path>` 溯源行（压缩后仍可辨来源）。

**InjectProfile（0.9 寸土寸金）**：徽章只管工具面；手册重量由 `InjectProfile` 决定（真源 `packages/workspace/src/inject-profile.ts`）。

| Profile | 何时 | 家站立 `~/.xrk` | 家约定 `~/.agents` | 经理 XRK.md | 工作区约定 / rules | skill catalog |
|---------|------|-----------------|---------------------|-------------|-------------------|---------------|
| `company` | 编码经理 / 向阳 | 是 | 是 | 是 | 是 | 是 |
| `seat` | 干员家 / 子代理 | 否 | 否 | 否 | 是（无 `.cursor/rules`） | 是 |
| `sandbox-thin` | 外包沙盒（独立公司） | 否 | 是（`~/.agents`） | 否 | 是（本桌） | 是（本桌，无公司 skills） |
| `sandbox-zero` | 轻工具面外包（真·零） | 否 | **否** | 否 | 是（本桌，有文件才灌） | 否 |

遗留 `audience=subagent|minimal` 映射到 `seat`。外包沙盒见 [channel-sandbox.md](./channel-sandbox.md)。渐进披露：catalog 仅名 → `skill_search` → `skill` 正文。权威车道 `<instruction_authority>`；席位 / MCP / ask 看 `<seat_identity>` · `<session_capability>`（含 `mcp_mount`）。

**真源**：`inject-profile.ts` · `inject-sources.ts` · `ecosystem-instructions.ts` · `workspace-anchor.ts`。

## 注入策略（Codex 对齐）

与 Codex 相同的核心原则：**instructions 窄、skills 渐进披露**（站立 catalog **仅名** → `skill_search` 取 blurb → `skill` 拉正文；`tool_search` 只服务延迟工具）。Catalog 截断头序：**公文包**（干员/其子会话）→ **工作区 + 种子 `xrk-*`** → 其它全局；同名冲突公文包赢。

| 种类 | 全局 `~/…` | 工作区 `{root}/…` |
|------|------------|-------------------|
| **产品站立** | **`~/.xrk/`**（AGENTS/SOUL/USER/IDENTITY/TOOLS · `rules.md` · **`rules/**`** …；**仅 `company`**；`seat`/`sandbox-*` 见上表） | `{workspace}/.xrk/` 同形 overlay |
| **约定 Instructions** | `.codex/AGENTS.md` · `.claude/*` · `.agents` AGENTS/rules（**`company` + sandbox 家约定；`seat` 跳过家约定**） | **存在都尝试注入**（多智能体同仓）：`.codex/` · `CODEX.md` · `.claude/` · `.agents/` AGENTS+rules · `.cursor/rules/**`（经理席；`seat` 跳过） · `.github/*` · 根 `AGENTS.md`/`CLAUDE.md` · 与 `.xrk/` **并行**（内容去重；单文件 `xrk-inject: false` 跳过）。**`.agents/context/**` 不站立注入**（按需 `skill` / AGENTS 指针，对齐 Codex 渐进披露） |
| **经理 ledger `XRK.md`** | **`~/.xrk/XRK.md`**（站立种子 · fingerprint，同 AGENTS；仅 `audience=user`）· 遗留 **`~/XRK.md`** | **`{workspace}/.xrk/XRK.md`**（同 AGENTS overlay）· 遗留根 **`XRK.md`**；干员家 / 委派子会话不注 |
| **`~/.cursor/**`** | **永不注入**（Cursor IDE 维护树） | — |
| **`{root}/.cursor/rules/**`** | — | **注入**（单文件 `xrk-inject: false` 可跳过） |
| **Skill catalog / `skill_search` / `skill` / `skill.list` / `/skills`** | 产品家 `{XRK_HOME}/skills`（随 `includeUserHome` / profile）；业界家 `~/.agents/skills` 等（默认开，**不**跟 `XRK_HOME` 迁；`includeUserHomeSkills: false` 可关） | 候选同形；**截断/展示头序**：公文包 → 工作区+`xrk-*` → 全局。同名公文包赢。站立 catalog **仅名**（渐进披露）；`skill_search` 取 blurb · `skill` 拉正文 |

跨项目人格写 **`~/.xrk/`**（或工作区 `.xrk/`）；业界约定写 **`~/.agents/`**（AGENTS/rules/context/skills）。不要放 **`~/.cursor/`**。

## 产品目录

assistant / context / rules / recipes 默认：`{workspaceRoot}/.xrk`（**不强制 mkdir**）。

**Skills 不强制该目录。** Inject / `skill` / `skill.list` 自动导入已有 skill 树；缺目录则跳过。

工作区里各厂商约定目录 **存在都尝试注入**（不是互斥二选一）：`.agents/` · `.claude/` · `.cursor/rules/` · `.codex/` · `CODEX.md` · `.github/` · 根 `AGENTS.md`/`CLAUDE.md` · `.xrk/` 站立——方便 Cursor / Claude / Codex / 本产品 Agent 同仓协作。内容去重；同一份手册只留一处；维护者笔记用 `xrk-inject: false`。家目录 `~/.cursor/**` 仍不注（IDE 维护树）。分层说明：[skills-layers.md](./skills-layers.md)。

## 持久注入（会话日志）

每轮开始（`turn/start` 之后、人类 `user/message` 之前），presets 调用 `appendWorkspaceInjectsIfChanged`：

| 载荷 | `user/message.source` | 模型侧正文 |
|------|----------------------|------------|
| Skill catalog（**仅名**） | `skill-catalog` · `form: catalog` | `<available_skills>` 名列表 + 一行 how-to |
| 多厂商约定 + `.xrk` 站立说明 | `agent-instructions` · `form: instructions` + `changes[]` | Markdown sections（`## path`） |

每条 inject（及人类 prompt）有唯一 `messageId`。Face wire `data.id` 使用该 id — **不是**裸 `turnId` — 以便同 turn 同时展示 inject 行与人类行而不挤掉对话。

Digest last-wins：未变 → 不新开行；已变 → **再追加**一行（catalog 上 `update: true`；`foldChat` 按时间序堆叠，**不**回写早期行）。盘未变且会话已有 instructions **或** skill-catalog → `appendWorkspaceInjectsIfChanged` **整段跳过**（不重扫）。Skill **正文**仍经 `skill` 工具或 `/skill-name` 加载（见 [slash-recipes.md](./slash-recipes.md)）。

### 渐进披露省量（本机实测 · 产品种子）

口径：soft-budget 文本密度（CJK≈1 tok/char，ASCII≈chars/4）；日期以仓内脚本复测为准。

| 面 | 对照 | 站立可见 | 省下 |
|----|------|----------|------|
| **Skill catalog** | 17 个 `apps/cli/seeds/skills` | 仅名 ≈ **0.5 KB / ~130 tok** | 相对「名+description」≈ **5.4 KB / ~1.4k tok** → **约 90% 字节**；全文 SKILL.md 合计 ≈ **56 KB** 仍离线，仅 `skill` / slash 拉入 |
| **`tools[]` wire** | 合成 7 Direct + 12 Deferred（浏览器/MCP 量级 schema）+ `tool_search` | 渐进 wire **8** 项 ≈ **4.2 KB / ~1.0k tok** | 相对全表上线 **20** 项 ≈ **22 KB / ~5.4k tok** → **约 81% 字节**；展开 2 个 Deferred 后 ≈ 7.3 KB（尾追加） |

工具数字是「典型 Deferred schema」合成对照，不是某次 Host 实机 dump；MCP 挂得多时，全表路径会更胖，渐进收益更大。复测：`node .tmp/measure-progressive.mjs`（开发机；不入库）。

### 与提供方 KV 前缀（别击穿）

| 路径 | 会不会砸前缀 | 为什么 |
|------|--------------|--------|
| 站立 skill catalog | **否（设计上）** | 走 durable `user/message`，不进三层 **system**；digest 变了只在日志**尾部追加**，左侧对话前缀不动（见 `foldChat` 注释） |
| `skill` / `skill_search` 结果 | **否** | 普通 `tool/result`，落在当前 turn 尾部 |
| `tool_search` 浏览 `list` | **否** | 结果在 tool 消息；`tool_search` 的 **description 不含活目录**（防每步改 tools 声明） |
| `tool_search` **expand** | **尾部 miss，不整段撞** | `stabilizeToolsForSeries`：幸存者/ghost 保序 + **冻结**旧 `description`/`parameters`；新工具只 **append** 到 `tools[]` 尾；live 少名不缩表 |
| 压缩 / 换路由 | **会重基线** | `breakToolsBaseline` / `breakSeriesBaseline` — 预期行为，见 [session-optimize.md](./session-optimize.md) §5 |

**不要做的事**：把 skill 正文或 Deferred 全 schema 塞回 system / 站立 catalog；在 `dynamicSchema` / `tool_search.description` 里塞活名册（会改 tools 前缀字节）。

Face 聊天将非 `user` source 渲染为折叠的**上下文注入**行；Trajectory 按 producer 列出。

预算与约定厂商勾选（**侧栏「插件」 → 插件配置 → 工作区注入**，或 Settings `workspace-inject.*`）：

| 字段 | 默认 | 作用 |
|------|------|------|
| `injectMaxChars` | 32000 | rules + skills catalog 字符上限 → durable inject 上的 `source.budgetTruncations[]` |
| `homeVendors` | `["agents","claude","codex"]` | 业界家路径白名单：`~/.agents` · `~/.claude` · `~/.codex`（说明 + skills；**不**跟 `XRK_HOME` 迁）。显式空数组 = 全关 |
| `workspaceVendors` | `["agents","claude","codex","cursor","github"]` | 工作区厂商树白名单：`.agents` · `.claude` · `.codex` · `.cursor/rules` · `.github`（**不**关 `.xrk/` / 根 `AGENTS.md`）。显式空数组 = 全关 |
| `extraStandingRoots` | `[]` | 额外站立根：`{ scope: "home"\|"workspace", path }`。`home` → `~/path`（OS 家目录，**不**跟 `XRK_HOME`）；`workspace` → `{workspace}/path`。形态同 `.xrk`；含 `{root}/skills`。禁绝对路径 / `..` / `.xrk` 本身 |
| `extraWorkspaceRoots` | `[]` | **已弃用**：仅工作区相对字符串；hydrate 会提升为 `extraStandingRoots`（`scope: workspace`） |

白名单仍与 `InjectProfile` 对应层 **AND**（座位/沙盒 profile 关的层，Settings 勾上也注不进）。旧布尔 `homeConvention` / `workspaceConvention` 仅作兼容读：`false` 且未写数组时等价空白名单；hydrate 会改写为显式数组并落盘。解析以 **user 层是否携带数组** 为准（Face `base` 的全开默认只供 Settings 绘制，不会盖住 user 层的「全关」）。

`workspace.previewInject` 仍返回 markdown `blocks`（含 skill 卡片）仅供 UI 预览 — **不**拷进 system。

## 顺序（instruction 节）

低 → 高优先级（后列更接近当轮任务）。**Skills 正文**仍为独立 catalog inject，不在此列表。

1. **产品站立**（`homeProductStanding`；**仅 `company`**）`~/.xrk/` AGENTS/SOUL/… · `rules.md` · **`rules/**`**（`includeUserHome` 默认开；**不含** `.agents/context/**`）
2. **家约定**（`HOME_CONVENTION_INJECT`；**`company` + `sandbox-thin`；`seat` / `sandbox-zero` 跳过**）：`~/.codex/AGENTS.md` · `~/.claude/*` · `~/.agents` AGENTS/rules（**不含** `context/**`）
3. Settings `extraStandingRoots` 中 `scope: home`（若有）：每个 `~/path` 同形站立 + `skills/`（在业界家约定之后、经理 ledger 之前）
4. **经理 ledger**（仅 `audience=user`）：站立 `~/.xrk/XRK.md`（+ 遗留 `~/XRK.md`）
5. **工作区约定**（`WORKSPACE_CONVENTION_INJECT`；**存在都注**）：`.codex/AGENTS.md` · `CODEX.md` · `.claude/CLAUDE.md`+`rules/` · `.agents` AGENTS/rules（**不含** `context/`） · `.cursor/rules/**`（子代理/`minimal` 跳过） · `.github/*`
6. `{workspace}/.xrk/`：`SOUL.md` · `USER.md` · `IDENTITY.md` · `TOOLS.md` · `AGENTS.md` · `assistant.md` · `context/*` · `rules.md` · `subagents.md`；同档 **`XRK.md`**（仅 user）
7. Settings `extraStandingRoots` 中 `scope: workspace`（及遗留 `extraWorkspaceRoots`）：每个相对根同形站立 + `skills/`（例 `.xrkk`；在 `.xrk` 之后、根 `AGENTS.md` 之前）
8. 工作区根 `AGENTS.md`（始终尝试；`xrk-inject: false` 跳过）；遗留根 `XRK.md`（仅 user，顺序在约定层）
9. 工作区根 `CLAUDE.md`（仅 `@AGENTS.md` 单行时跳过）
10. Skills → 独立 catalog inject（见上表；产品家 `{XRK_HOME}/skills` 始终入表）

锚点段（`resolveWorkspaceInject`）：`## Workspace root` → 可选 `## Product home`（绝对路径）→ 可选 `## Runtime surface` → 可选 `## Session policy`。

## 运行形态（Runtime surface）

工作区根锚点（`## Workspace root`）同一节内还会追加 `## Product home`（产品数据根绝对路径）与 `## Runtime surface` 段 —— 后者**仅当**入口声明了形态，让模型知道人在看哪种壳：

| `XRK_SURFACE` | 壳 |
|---------------|----|
| `desktop` | Electron 桌面端（原生选文件/目录 · `host.openPath` · framed pipes，无浏览器标签） |
| `web` | 浏览器标签（`xrkh web` / `serve`） |
| `mobile` | Android 手机 App（Flutter 壳 + guest `xrkh serve`；可有 `phone_*` / 本机 ASR） |
| `tui` · `acp` · `cli` | 终端 TUI · ACP 会话 · 无头 `run` |

由各入口自动声明（CLI `serve`/`web` → `web`、`run` → `cli`、`acp` → `acp`；Desktop Host `boot.ts` → `desktop`；手机 guest `XrkProcess` → `mobile`），**不覆盖**已存在的值；未知则不注入该段。Host 冷启动 / 快退谓词走同文件的 `isListenFirstSurface` · `isFastQuitSurface` · `isDesktopShellSurface`——**禁止**在 Host 里再手写 `=== "desktop"` 分叉。真源 `packages/workspace/src/workspace-anchor.ts`。`tui` **不**声明：它 attach 到已运行的 Host，形态跟随 Host。

## 养 AI 放哪

| 目的 | 放哪 |
|------|------|
| 跨项目默认偏好（产品种子） | `~/.xrk/AGENTS.md` · `SOUL.md`（`xrkh web` 写入；fingerprint 刷新；**`company` 可见**；`seat` 不灌） |
| 跨项目规则（产品家） | `~/.xrk/rules.md` 或 **`~/.xrk/rules/*.md(c)`**（与 `.agents/rules` 同形；向日葵 / 经理席会注入） |
| 本仓人格 / 语气（可选） | **`{workspace}/.xrk/SOUL.md` · `IDENTITY.md`**（推荐）；业界 `.agents/` **不**注入 SOUL |
| 跨项目约定草稿 | `~/.agents/AGENTS.md` · `rules/` · `context/`（父席；干员/子代理跳过） |
| 跨项目「用户是谁」事实 | **策展** `{XRK_HOME}/memories/USER.md`（`memory` 工具；**不是**站立 `~/.xrk/USER.md`） |
| 站立可选 `USER.md` | 仅人格草稿 inject；与策展 `memories/USER.md` 分文件，勿混写 |
| 跨项目 skill | **`{XRK_HOME}/skills/<name>/`**（入 catalog / `skill` / `skill.list`；勿与产品种子同名）；**`~/.agents/skills/`**（及 `~/.claude/skills` · `~/.codex/skills`）默认进 catalog，与家约定同姿态；hermetic 可 `includeUserHomeSkills: false` |
| 单项目规则（含 Cursor 格式） | `{workspace}/.cursor/rules/*.mdc`（**不是** `~/.cursor/rules`） |
| 单项目插件开发 / 架构 | 仓库内 `.agents/AGENTS.md` · `.agents/context/` · `.agents/skills/`（**只写增量**；勿抄 `apps/cli/seeds/`） |
| 本机私密偏好（不进 git） | `~/.xrk/` 或 `~/.agents/` |

## API

```ts
import {
  createWorkspaceInjector,
  resolveWorkspaceInject,
  appendWorkspaceInjectsIfChanged,
  listSkillsFromWorkspace,
  HOME_CONVENTION_INJECT,
  WORKSPACE_CONVENTION_INJECT,
} from "@xrkseek/workspace";

const { blocks, durable, events } = await resolveWorkspaceInject({
  root: workspaceRoot,
  surface: "web", // 可省略 → 读 XRK_SURFACE；仍无则不注入该段
});

await appendWorkspaceInjectsIfChanged({
  store,
  sessionId,
  turnId,
  now: Date.now,
  injectOptions: { root: workspaceRoot },
});
```

## Presets

`minimal` / `harness` 在 `assemble !== false` 时默认开启：

| 选项 | 含义 |
|------|------|
| omit / `true` | turn 开始时 durable inject + 多根 skill catalog |
| `false` | 跳过 inject |
| `{ productDir, maxChars }` | 调 **站立/recipes overlay** 与预算。`productDir` 默认 `{workspace}/.xrk`；harness preset 常传 **Harness home**（`XRK_HOME`）。**不是** FaceRuntime.`productDir`（那是设置/凭证的 harness-home 测试覆盖）— 见 [configuration.md](./configuration.md)「两盘根」 |
| `includeUserHomeSkills: false` | standing catalog **跳过**业界家目录 `~/…/skills`（默认 **true**，与家约定一致） |

Composition 暴露 `composition.workspace`（`WorkspaceInjector`）供手动 inject。

斜杠：`{workspace}/.agents/recipes` 与 inject `productDir`/`recipes` 加 `/skill-name`（多根 skills）— 见 [slash-recipes.md](./slash-recipes.md)。`slashRecipes: false` 仅跳过 recipes。

参见：[host-preset.md](./host-preset.md) · [skills-layers.md](./skills-layers.md)

---

# Workspace Inject

> **Audience**: Integrators · Contributors

Product context is injected as **durable** `user/message` events, not into the three-layer **system** string. System keeps persona / plugin `promptSections` for prompt-cache stability.

Turn-scoped / recomputable ephemeral context uses **[context-fragments](./context-fragments.md)** (`additional_context` · recap · …), layered **apart** from this inject path — do not fold it into skill-catalog / agent-instructions.

## Two-layer model

**User home = global persona**; **workspace = project overlay**.

| Layer | Paths | Priority |
|-------|-------|----------|
| **Global · product home** | `{XRK_HOME}/` (defaults to `~/.xrk/`; relocatable — many may exist on one machine; Desktop can set the path in Settings — pref under Electron userData, **restart to apply**) | Low |
| **Global · industry home** | `~/.agents/` · `~/.claude/` · `~/.codex/` (**always** OS home; never follows `XRK_HOME`) | Low |
| **Workspace** | Same vendor paths under `{workspace}/` + `.xrk/` (includes `.cursor/rules`; home `~/.cursor` is **never** injected) | High |

Sections append in order; duplicate bodies dedupe; **later sections are closer to the turn**. Skill catalog follows the same rule: home is lower priority than project trees. Each rendered section carries a `> source: <path>` provenance line.

**InjectProfile (0.9)**: badges own tools; handbook weight is `company` | `seat` | `sandbox-thin` | `sandbox-zero` (`packages/workspace/src/inject-profile.ts`). Legacy `audience=subagent|minimal` maps to `seat`. Outsource desks are independent companies: desk `{ws}/.xrk` / conventions; `sandbox-thin` also keeps OS-home `~/.agents` (never remapped by `XRK_HOME`); `sandbox-zero` skips home convention + skill-catalog. Never company product-home / manager ledger / 干员 seat — [channel-sandbox.md](./channel-sandbox.md). Progressive disclosure: catalog names → `skill_search` blurbs → `skill` bodies. Authority: `<instruction_authority>`; seat / MCP / ask: `<seat_identity>` · `<session_capability>` (incl. honest `mcp_mount`).

**Source of truth**: `packages/workspace/src/inject-sources.ts` (`HOME_CONVENTION_INJECT` · `WORKSPACE_CONVENTION_INJECT` · skill root lists) · `ecosystem-instructions.ts` · `workspace-anchor.ts`.

## Inject policy (Codex-aligned)

Same core principle as Codex: **narrow instructions, progressive skill disclosure** (standing catalog = **names only** → `skill_search` for blurbs → `skill` loads body; `tool_search` is for deferred tools only). Catalog truncate head: **公文包** (干员 / their children) → **workspace + seed `xrk-*`** → other globals; briefcase wins name clashes.

| Kind | Global `~/…` | Workspace `{root}/…` |
|------|--------------|----------------------|
| **Product standing** | **`~/.xrk/`** (AGENTS/SOUL/USER/IDENTITY/TOOLS · `rules.md` · **`rules/**`** …; **`company` only**; see profile table for `seat`/`sandbox-*`) | Same shape under `{workspace}/.xrk/` |
| **Convention instructions** | `.codex/AGENTS.md` · `.claude/*` · `.agents` AGENTS/rules (**`company` + sandbox home convention; `seat` skips home convention**) | **All present vendors attempted** (multi-agent same workspace): `.codex/` · `CODEX.md` · `.claude/` · `.agents/` AGENTS+rules · `.cursor/rules/**` (manager seats; skipped for `seat`) · `.github/*` · root `AGENTS.md`/`CLAUDE.md` **alongside** `.xrk/` (content-deduped; per-file `xrk-inject: false` skips). **`.agents/context/**` is not standing-injected** (on-demand via `skill` / AGENTS pointers — Codex progressive disclosure) |
| **Manager ledger `XRK.md`** | **`~/.xrk/XRK.md`** (standing seed · fingerprint, same as AGENTS; `audience=user` only) · legacy **`~/XRK.md`** | **`{workspace}/.xrk/XRK.md`** (same overlay shape as AGENTS) · legacy root **`XRK.md`**; not 干员家 / delegated children |
| **`~/.cursor/**`** | **Never injected** (Cursor IDE maintainer tree) | — |
| **`{root}/.cursor/rules/**`** | — | **Injected** (per-file opt-out via `xrk-inject: false`) |
| **Skill catalog / `skill_search` / `skill` / `skill.list` / `/skills`** | Product-home `{XRK_HOME}/skills` (via `includeUserHome` / profile); industry-home `~/.agents/skills` etc. (default on, **never** remapped by `XRK_HOME`; `includeUserHomeSkills: false` to skip) | Shared roots; **truncate/display head**: briefcase → workspace+`xrk-*` → globals. Briefcase wins clashes. Standing catalog = **names only** (progressive disclosure); `skill_search` blurbs · `skill` body |

Put cross-project persona under **`~/.xrk/`** (or workspace `.xrk/`); industry convention under **`~/.agents/`** (AGENTS/rules/context/skills). Not **`~/.cursor/`**.

## Product dir

assistant / context / rules / recipes default to `{workspaceRoot}/.xrk` (**no forced mkdir**).

**Skills do not require that directory.** Inject / `skill` / `skill.list` import existing skill trees automatically; missing dirs are skipped.

Workspace convention vendors are **additive when present** (not mutually exclusive): `.agents/` · `.claude/` · `.cursor/rules/` · `.codex/` · `CODEX.md` · `.github/` · root `AGENTS.md`/`CLAUDE.md` · `.xrk/` standing — so Cursor / Claude / Codex / product Agents can share one repo. Content-deduped; keep one handbook copy; maintainer notes use `xrk-inject: false`. Home `~/.cursor/**` is still never injected (IDE maintainer tree). Layering: [skills-layers.md](./skills-layers.md).

## Durable inject (session log)

At each turn start (after `turn/start`, before the human `user/message`), presets call `appendWorkspaceInjectsIfChanged`:

| Payload | `user/message.source` | Model-facing body |
|---------|----------------------|-------------------|
| Skill catalog (**names only**) | `skill-catalog` · `form: catalog` | `<available_skills>` name list + one how-to line |
| Multi-vendor conventions + `.xrk` standing text | `agent-instructions` · `form: instructions` + `changes[]` | Markdown sections (`## path`) |

Each inject (and the human prompt) has a unique `messageId`. Face wire `data.id` uses that id — **not** a bare `turnId` — so inject rows and the human row can show in the same turn without crowding the dialogue.

Digest last-wins: unchanged → no new row; changed → **append** another row (`update: true` on catalog; `foldChat` stacks by time and **does not** rewrite earlier rows). When disk is unchanged and the session already has instructions **or** a skill-catalog, `appendWorkspaceInjectsIfChanged` **skips entirely** (no rescan). Skill **bodies** still load via the `skill` tool or `/skill-name` ([slash-recipes.md](./slash-recipes.md)).

### Progressive disclosure savings (measured · product seeds)

Density: soft-budget text estimate (CJK ≈ 1 tok/char, ASCII ≈ chars/4). Re-measure locally when seeds change.

| Surface | Baseline | Standing visible | Saved |
|---------|----------|------------------|-------|
| **Skill catalog** | 17 `apps/cli/seeds/skills` | names only ≈ **0.5 KB / ~130 tok** | vs name+description ≈ **5.4 KB / ~1.4k tok** → **~90% bytes**; full SKILL.md bodies ≈ **56 KB** stay offline until `skill` / slash |
| **`tools[]` wire** | synthetic 7 Direct + 12 Deferred (browser/MCP-sized schemas) + `tool_search` | progressive wire **8** ≈ **4.2 KB / ~1.0k tok** | vs full dump **20** ≈ **22 KB / ~5.4k tok** → **~81% bytes**; after expanding 2 Deferred ≈ 7.3 KB (tail append) |

Tool figures are synthetic schema sizes for typical deferred surfaces, not a live Host dump; more MCP tools make the full-dump path fatter and progressive savings larger. Re-run: `node .tmp/measure-progressive.mjs` (dev machine; not checked in).

### Provider KV prefix (do not bust it)

| Path | Busts prefix? | Why |
|------|---------------|-----|
| Standing skill catalog | **No (by design)** | Durable `user/message`, not three-layer **system**; digest changes **append** at the log tail; left conversation prefix stays put (`foldChat`) |
| `skill` / `skill_search` results | **No** | Normal `tool/result` at the current turn tail |
| `tool_search` browse `list` | **No** | Lives in the tool message; `tool_search` **description has no live catalog** |
| `tool_search` **expand** | **Tail miss only** | `stabilizeToolsForSeries`: survivors/ghosts keep order + **frozen** prior `description`/`parameters`; newcomers **append** to `tools[]`; live removals do not shrink the table |
| Compaction / route change | **Re-baselines** | `breakToolsBaseline` / `breakSeriesBaseline` — expected; see [session-optimize.md](./session-optimize.md) §5 |

**Do not:** put skill bodies or full Deferred schemas back into system / standing catalog; stuff live rosters into `dynamicSchema` / `tool_search.description` (rewrites the tools prefix).

Face chat renders non-`user` sources as folded **context inject** rows; Trajectory lists them by producer.

Budget and per-vendor convention allowlists (**Plugins → Plugin configuration → Workspace inject**, or Settings `workspace-inject.*`):

| Field | Default | Effect |
|-------|---------|--------|
| `injectMaxChars` | 32000 | Cap for rules + skills catalog → `source.budgetTruncations[]` on durable inject |
| `homeVendors` | `["agents","claude","codex"]` | Industry-home path allowlist: `~/.agents` · `~/.claude` · `~/.codex` (instructions + skills; **never** remapped by `XRK_HOME`). Explicit `[]` = none |
| `workspaceVendors` | `["agents","claude","codex","cursor","github"]` | Workspace vendor-tree allowlist: `.agents` · `.claude` · `.codex` · `.cursor/rules` · `.github` (does **not** turn off `.xrk/` / root `AGENTS.md`). Explicit `[]` = none |
| `extraStandingRoots` | `[]` | Extra standing roots: `{ scope: "home"\|"workspace", path }`. `home` → `~/path` (OS home, **never** remapped by `XRK_HOME`); `workspace` → `{workspace}/path`. Same shape as `.xrk`; includes `{root}/skills`. No absolute paths / `..` / `.xrk` itself |
| `extraWorkspaceRoots` | `[]` | **Deprecated**: workspace-relative strings only; hydrate lifts them to `extraStandingRoots` (`scope: workspace`) |

Allowlists are still **AND**’d with the matching `InjectProfile` layers (a seat/sandbox profile that turns a layer off stays off even when Settings checks a vendor). Legacy booleans `homeConvention` / `workspaceConvention` remain read-compatible: `false` with no array equals an empty allowlist; hydrate rewrites them to explicit arrays and persists. Resolution uses **user-layer presence** of the arrays (Face `base` full-list defaults are for Settings paint only and must not mask a user-layer “none”).

`workspace.previewInject` still returns markdown `blocks` (including skill cards) for UI preview only — **not** copied into system.

## Order (instruction sections)

Low → high priority (later rows closer to the turn). Skill **bodies** remain a separate catalog inject, not in this list.

1. **Product standing** (`homeProductStanding`; **`company` only**) `~/.xrk/` AGENTS/SOUL/… · `rules.md` · **`rules/**`** (`includeUserHome` default on; **no** `.agents/context/**`)
2. **Home convention** (`HOME_CONVENTION_INJECT`; **`company` + `sandbox-thin`; `seat` / `sandbox-zero` skip**): `~/.codex/AGENTS.md` · `~/.claude/*` · `~/.agents` AGENTS/rules (**no** `context/**`)
3. Settings `extraStandingRoots` with `scope: home` (when set): same standing shape + `skills/` under each `~/path` (after industry home convention, before manager ledger)
4. **Manager ledger** (`audience=user` only): standing `~/.xrk/XRK.md` (+ legacy `~/XRK.md`)
5. **Workspace convention** (`WORKSPACE_CONVENTION_INJECT`; **all present**): `.codex/AGENTS.md` · `CODEX.md` · `.claude/CLAUDE.md`+`rules/` · `.agents` AGENTS/rules (**not** `context/`) · `.cursor/rules/**` (skipped for `subagent`/`minimal`) · `.github/*`
6. `{workspace}/.xrk/`: `SOUL.md` · `USER.md` · `IDENTITY.md` · `TOOLS.md` · `AGENTS.md` · `assistant.md` · `context/*` · `rules.md` · `subagents.md`; plus **`XRK.md`** (user only)
7. Settings `extraStandingRoots` with `scope: workspace` (and legacy `extraWorkspaceRoots`): same standing shape + `skills/` per relative root (e.g. `.xrkk`; after `.xrk`, before root `AGENTS.md`)
8. Workspace-root `AGENTS.md` (always attempted; `xrk-inject: false` skips); legacy root `XRK.md` (user only, earlier with ledger)
9. Workspace-root `CLAUDE.md` (skipped when it is only a single `@AGENTS.md` line)
10. Skills → separate catalog inject (see table; product-home `{XRK_HOME}/skills` always listed)

Anchor block (`resolveWorkspaceInject`): `## Workspace root` → optional `## Product home` (absolute path) → optional `## Runtime surface` → optional `## Session policy`.

## Runtime surface

| `XRK_SURFACE` | Shell |
|---------------|-------|
| `desktop` | Electron desktop (native pickers · `host.openPath` · framed pipes) |
| `web` | Browser tab (`xrkh web` / `serve`) |
| `mobile` | Android phone app (Flutter shell + guest `xrkh serve`; may expose `phone_*` / on-device ASR) |
| `tui` · `acp` · `cli` | Terminal TUI · ACP session · headless `run` |

Declared by each entry (CLI `serve`/`web` → `web`, `run` → `cli`, `acp` → `acp`; Desktop Host → `desktop`; phone guest `XrkProcess` → `mobile`); never overrides an existing value. Host listen-first / fast-quit / desktop-shell predicates live beside the inject helpers in `packages/workspace/src/workspace-anchor.ts` — do not re-fork string compares in Host. `tui` does **not** declare: it attaches to a running Host and inherits that surface.

## Where to put persona

| Goal | Location |
|------|----------|
| Cross-project defaults (product seed) | `~/.xrk/AGENTS.md` · `SOUL.md` (`xrkh web`; fingerprint refresh; every audience) |
| Cross-project rules (product home) | `~/.xrk/rules.md` or **`~/.xrk/rules/*.md(c)`** (same shape as `.agents/rules`; injected for 向日葵 / manager seats) |
| Workspace persona / tone (optional) | **`{workspace}/.xrk/SOUL.md` · `IDENTITY.md`** (preferred); industry `.agents/` does **not** inject SOUL |
| Cross-project convention drafts | `~/.agents/AGENTS.md` · `rules/` · `context/` (parents; skipped for 干员/subagents) |
| Cross-project “who the user is” facts | **Curated** `{XRK_HOME}/memories/USER.md` (`memory` tool; **not** standing `~/.xrk/USER.md`) |
| Standing optional `USER.md` | Persona-draft inject only; separate file from curated `memories/USER.md` |
| Cross-project skill | **`{XRK_HOME}/skills/<name>/`** (catalog / `skill` / `skill.list`; avoid seed names); **`~/.agents/skills/`** (plus `~/.claude/skills` · `~/.codex/skills`) on catalog by default — same posture as home convention; hermetic desks set `includeUserHomeSkills: false` |
| Project rules (including Cursor format) | `{workspace}/.cursor/rules/*.mdc` (**not** `~/.cursor/rules`) |
| Single-project plugin / architecture | In-repo `.agents/AGENTS.md` · `.agents/context/` · `.agents/skills/` (**overlay only**; do not copy `apps/cli/seeds/`) |
| Local private preferences (not in git) | `~/.xrk/` or `~/.agents/` |

## API

```ts
import {
  createWorkspaceInjector,
  resolveWorkspaceInject,
  appendWorkspaceInjectsIfChanged,
  listSkillsFromWorkspace,
  HOME_CONVENTION_INJECT,
  WORKSPACE_CONVENTION_INJECT,
} from "@xrkseek/workspace";

const { blocks, durable, events } = await resolveWorkspaceInject({
  root: workspaceRoot,
});

await appendWorkspaceInjectsIfChanged({
  store,
  sessionId,
  turnId,
  now: Date.now,
  injectOptions: { root: workspaceRoot },
});
```

## Presets

`minimal` / `harness` enable by default when `assemble !== false`:

| Option | Meaning |
|--------|---------|
| omit / `true` | Durable inject + multi-root skill catalog at turn start |
| `false` | Skip inject |
| `{ productDir, maxChars }` | Tune **standing/recipes overlay** and budget. `productDir` defaults to `{workspace}/.xrk`; harness preset often passes **Harness home** (`XRK_HOME`). **Not** FaceRuntime.`productDir` (harness-home test override for settings/credentials) — see [configuration.md](./configuration.md) “two roots” |
| `includeUserHomeSkills: false` | Standing catalog **skips** industry-home `~/…/skills` (default **true**, aligned with home convention) |

Composition exposes `composition.workspace` (`WorkspaceInjector`) for manual inject.

Slash: `{workspace}/.agents/recipes` and inject `productDir`/`recipes` plus `/skill-name` (multi-root skills) — see [slash-recipes.md](./slash-recipes.md). `slashRecipes: false` skips recipes only.

See also: [host-preset.md](./host-preset.md) · [skills-layers.md](./skills-layers.md)
