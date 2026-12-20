# Skills 与 Rules 分层

> **读者**：集成者 · 终端用户（高级）

运行中的产品 Agent 从**全局**与**工作区**两层读取 rules 与 skills。同名时工作区覆盖全局。Inject 细节见 [workspace-inject.md](./workspace-inject.md)。

## 一览

| 种类 | 典型路径 | 进模型方式 |
|----|------|------------|
| **Rules / 站立说明** | `~/.agents/` · **`~/.xrk/`（产品数据根 / system data）** · `{workspace}/.agents/`（AGENTS/rules；**不含** `context/`） · `{workspace}/.xrk/` · 工作区 `.cursor/rules/**`（经理席） | 持久 `user/message` · `source: agent-instructions` |
| **Skill 渐进披露** | 站立 catalog **仅名** → `skill_search` blurb → `skill` 正文 | 与 `tool_search`（延迟工具）对称；种子 17 skill 实测站立 catalog 相对「名+描述」约省 **90% 字节**，正文合计约 **56 KB** 离线（见 [workspace-inject.md](./workspace-inject.md)「渐进披露省量」） |
| **Skills** | 工作区 `skills/<name>/SKILL.md`；产品家 `{XRK_HOME}/skills`（种子 + 用户安装）；可选其它 home（**不含** `~/.cursor/skills`） | 站立 `skill-catalog`（仅名）≡ `skill_search` / `skill` ≡ Face `skill.list` / `/skills`（`standingCatalogSkillDirCandidates`） |

### 权限边界（产品 vs 用户）

| 谁 | 可以 | 不可以 |
|----|------|--------|
| **产品（XRKH）** | 在 **system data**（`XRK_HOME` / `~/.xrk`：会话库、设置、**启动时种子 `skills/`**）落盘 | **无权**在用户工作区自动 `mkdir` `.xrk` / `.agents` |
| **用户** | 自愿在工作区建 `.xrk/skills` 或 `.agents/skills` | — |

会话 / 聊天历史落在 system data（如 `~/.xrk/sessions`），不写入项目树。

## 站立文件（`.xrk/` 与 `.agents/`）

可选目录，**不强制创建**。常用文件：

| 文件 | 含义 |
|------|------|
| `AGENTS.md` | 工作区角色与边界（产品家种子薄 `~/.xrk/AGENTS.md` + `SOUL.md`；**不**自动种 IDENTITY） |
| `SOUL.md` · `IDENTITY.md` · `TOOLS.md` | 家种子有 `SOUL.md`（fingerprint）；工作区 **`.xrk/`** overlay 可覆盖；`IDENTITY`/`TOOLS` 用户手写才有；业界 `.agents/` 不注入 SOUL |
| `USER.md`（站立） | **可选**人格草稿；**不是**策展 `{XRK_HOME}/memories/USER.md` |
| `assistant.md` | 站立说明 |
| `rules.md` | 项目规则 |
| `context/*` | 附加上下文 |
| `subagents.md` | 子代理说明 |
| `recipes/*.yaml` | `/id` 斜杠配方 |
| `skills/*/SKILL.md` | Skill 目录 |

**Identity 产品决策（保持薄）**：家目录种 `AGENTS.md` + `SOUL.md`（均 fingerprint 随产品刷新；**全席**可见）。用户自定人设写工作区 **`.xrk/SOUL.md` / `IDENTITY.md`**（覆盖注入）；业界 `.agents/` 只承载 AGENTS/rules/context/skills。「用户是谁」的事实真源是策展 `memories/USER.md`（见 [curated-memory.md](./curated-memory.md)）。不自动种 Honcho 式用户建模，也不自动种匿名用户 id 文件。

## Skills（运行时）

| 机制 | 行为 |
|------|------|
| 多根导入 | 已存在的目录自动扫；缺则跳过（不 mkdir） |
| **CLI 用户种子** | **`xrkh web` / `serve` 启动时**镜像到 **`{XRK_HOME}`**：bundled `skills/*`、人格向薄 **`AGENTS.md`**、`recipes/*`。与 bundled 指纹不一致或缺文件 → **仅覆盖同名种子目录**。用户安装的 **其它名字** skill 可放在 `{XRK_HOME}/skills/`（入 catalog）；勿改种子同名目录（fingerprint 会刷掉）。**家目录业界树** `~/.agents/skills`（及 `.claude` / `.codex`）默认进 standing catalog（与家约定同挂；`includeUserHomeSkills: false` 可关）。工作区自建也可写 **`.agents/skills`** / **`.xrk/skills`**。工作区不自动 mkdir `.xrk` |
| `disable-model-invocation: true` | 不进 catalog、`skill` 工具拒绝 |
| `user-invocable: false` | `/skill-name` 不展开 |
| 非法布尔 frontmatter | **整 skill 丢弃**（fail-closed） |
| 优先级 | 工作区 > 用户主目录；同层内 **`.xrk` 原生优先**：`.xrk` → `.agents` → `.cursor` → `.claude` → `.codex`（**home 层无 `.cursor/skills`**） |

产品默认 playbook 在 **`apps/cli/seeds/`**（`skills/` · `standing/AGENTS.md` · `recipes/` → `xrkh web` 写入 `~/.xrk`）；写法**对标 Cursor** `create-skill`，落点见 **`xrk-create-skill`**。本仓 `.agents/skills/` **只**放 overlay，不抄 seeds 同名。

## 安装 skills（`xrkh skill`）

除手写 `SKILL.md` 外，可从本地目录或 git 仓库安装到工作区 skills 根（默认 **`.agents/skills`**，或 `XRK_SKILLS_DIR` / `--dir`）：

| 命令 | 行为 |
|------|------|
| `xrkh skill add <spec…>` | 校验后安装；`--force` 覆盖，`--ref <git-ref>` 选分支 / 标签 |
| `xrkh skill remove <name…>` | 删除已安装 skill（不存在时报 `missing`，不算错误） |
| `xrkh skill list [--json]` | 列出 skills 根内的 skill 与描述 |
| `xrkh skill path` | 打印解析后的 skills 根 |

Spec 形态：`./path` · `file:` / `link:` 本地目录；`github:owner/repo` · `git:https://…` · `git+https://…` · `https://…` · `ssh://…` · `git@…` git 远端；`<spec>#subdir` 在含多个 skill 的仓库里选一个。

安装**失败关闭**：缺 `SKILL.md`、frontmatter 布尔非法、名字越界（含路径分隔符）一律拒绝，且写入**永不出** skills 根。多 skill 仓库必须用 `#subdir` 指明，否则报 `SKILL_AMBIGUOUS`。这与上文「产品 vs 用户」边界一致：安装是**用户主动**动作，只在工作区落盘，不自动 `mkdir`。

## 学习环（`propose_skill`）

复杂任务后，模型可调用 **`propose_skill`** 提交一份 class-level `SKILL.md` 草案（When to Use / Procedure / Pitfalls，不是聊天日志）。Face 弹出确认（`Write skill` / `Reject`，详情展示全文）；**只有用户批准后**才校验并写入。`scope=workspace`（默认）写**当前会话工作区** `.agents/skills/<name>/`，`scope=global` 写用户主目录 `~/.agents/skills/<name>/`（复用 `installSkillFromLocalDir` 失败关闭路径）。这不是 Agent Team 干员；干员走 `team_save`。复杂多工具回合结束后，下一回合 turn-start 可能注入一条 `context-fragment` 提示调用该工具（对标 Hermes write_approval；本切片**不做** background review fork）。

**Skill curator**（确定性）：`runSkillCurator` 按 `SKILL.md` mtime 把过期工作区 skill 移到 `.agents/skills/.archive/`（可 pin、dry-run；**不删除**、无 aux LLM）。

## 能力挂载（与人格分工）

| 层 | 管什么 | 典型落点 |
|----|--------|----------|
| **人格 / 站立** | 像谁、边界、语气 | `.xrk/` 的 `IDENTITY` · `SOUL` · `TOOLS`；约定角色用 `.agents/AGENTS.md` |
| **MCP 挂载（默认）** | 模型可调外部工具 | **配置**在向阳（奇创）Settings / `xrk-home-config`（全局薄种子 `xrk-capability-attach`）；**使用**看各席 `mcp_mount` — [modules/mcp.md](./modules/mcp.md) |
| **进程插件** | 仓库内自有 tools/prompt/commands | `extensions/<id>/` + `plugin add` + restart |

给 Agent 新工具时 **先 MCP Settings**，再考虑脚手架插件。薄剧本 **`xrk-capability-attach`**；奇创深配 **`xrk-home-config`**。

## Harness 源码仓写插件

以本仓库为工作区时，插件写在 **`extensions/<plugin-id>/`**。产品 Agent 读 **`.agents/`**（非仓库根 `AGENTS.md`），并叠 **`~/.xrk/`** 种子。本仓 `.agents/skills` **只**放增量，不复写 CLI seeds 同名 skill。

| 本仓 overlay（`.agents/skills/`） | 用途 |
|------------|------|
| **`xrk-harness-monorepo`** | monorepo 总控 |
| **`xrk-harness-architecture`** | 仓结构地图 |

产品默认剧本（`xrk-capability-attach` · `xrk-plugin-*` · `xrk-delegate` · `xrk-craft` 等）只在 **`apps/cli/seeds/skills/`** → `~/.xrk/skills/`，经 `skill` 工具加载。

本仓产品面落点：`extensions/`（对照示例 `example-tools`）。

## 相关

- [workspace-inject.md](./workspace-inject.md) · [slash-recipes.md](./slash-recipes.md) · [plugin-development.md](./plugin-development.md) · [modules/mcp.md](./modules/mcp.md)
- Face：`skill.list`（`modelInvocable` · `userInvocable`）

---

# Skills and Rules Layers

> **Audience**: Integrators · End users (advanced)

The product Agent reads rules and skills from **global** and **workspace** layers. The workspace layer wins on clashes. Inject details: [workspace-inject.md](./workspace-inject.md).

## Overview

| Kind | Typical paths | How it reaches the model |
|----|------|------------|
| **Rules / standing instructions** | `~/.agents/` · **`~/.xrk/` (product system data)** · `{workspace}/.agents/` (AGENTS/rules; **not** `context/`) · `{workspace}/.xrk/` · workspace `.cursor/rules/**` (manager seats) | Durable `user/message` · `source: agent-instructions` |
| **Skill progressive disclosure** | Standing catalog = **names only** → `skill_search` blurbs → `skill` body | Symmetric with `tool_search` (deferred tools); 17 seed skills: standing catalog saves ~**90% bytes** vs name+description; bodies ~**56 KB** stay offline (see [workspace-inject.md](./workspace-inject.md) “Progressive disclosure savings”) |
| **Skills** | Workspace `skills/<name>/SKILL.md`; product-home `{XRK_HOME}/skills` (seeds + user installs); optional other home (**excludes** `~/.cursor/skills`) | Standing `skill-catalog` (names) ≡ `skill_search` / `skill` ≡ Face `skill.list` / `/skills` (`standingCatalogSkillDirCandidates`) |

### Authority boundary (product vs user)

| Who | May | Must not |
|----|------|----------|
| **Product (XRKH)** | Write under **system data** (`XRK_HOME` / `~/.xrk`: sessions, settings, **`skills/` seeded on app start**) | **Auto-`mkdir`** `.xrk` / `.agents` inside the user’s workspace |
| **User** | Freely create workspace `.xrk/skills` or `.agents/skills` | — |

Chat / session history lives in system data (e.g. `~/.xrk/sessions`), not the project tree.

## Standing files (`.xrk/` and `.agents/`)

Optional directories; **never auto-created**. Common files:

| File | Meaning |
|------|------|
| `AGENTS.md` | Workspace role and boundaries (product seeds only a thin `~/.xrk/AGENTS.md`; **does not** auto-seed SOUL/IDENTITY) |
| `SOUL.md` · `IDENTITY.md` · `TOOLS.md` | **Optional** persona / tone / tool notes (user-authored under **`.xrk/`**; injected when present; industry `.agents/` does not inject SOUL) |
| `USER.md` (standing) | **Optional** persona draft; **not** curated `{XRK_HOME}/memories/USER.md` |
| `assistant.md` | Standing instructions |
| `rules.md` | Project rules |
| `context/*` | Extra context |
| `subagents.md` | Subagent notes |
| `recipes/*.yaml` | `/id` slash recipes |
| `skills/*/SKILL.md` | Skill trees |

**Identity product decision (stay thin)**: home seeds `AGENTS.md` + `SOUL.md` (both fingerprint-refreshed; **every audience**). User-authored persona lives in workspace **`.xrk/SOUL.md` / `IDENTITY.md`** (overlay wins); industry `.agents/` carries AGENTS/rules/context/skills only. Factual “who the user is” lives in curated `memories/USER.md` ([curated-memory.md](./curated-memory.md)). No automatic Honcho-style user modeling and no auto-seeded anonymous-user-id file.

## Skills (runtime)

| Mechanism | Behavior |
|------|------|
| Multi-root import | Scan existing dirs; skip missing (no mkdir) |
| **CLI user seeds** | On **`xrkh web` / `serve`**, mirror under **`{XRK_HOME}`**: bundled `skills/*`, a thin persona-shaped `AGENTS.md`, and `recipes/*`. Rewrite **only same-named seed dirs** when the bundled fingerprint differs or the home copy is missing. User-installed skills with **other names** may live under `{XRK_HOME}/skills/` (they enter the catalog); do not edit seed-named dirs (fingerprint refresh overwrites them). **Industry home trees** `~/.agents/skills` (plus `.claude` / `.codex`) enter the standing catalog by default (same posture as home convention; `includeUserHomeSkills: false` turns them off). Workspace installs may also use **`.agents/skills`** / **`.xrk/skills`**. **Never** mkdir workspace `.xrk` |
| `disable-model-invocation: true` | Out of catalog; `skill` tool rejects |
| `user-invocable: false` | `/skill-name` does not expand |
| Illegal boolean frontmatter | **Whole skill discarded** (fail-closed) |
| Priority | Workspace > user home; within a layer **`.xrk` native wins**: `.xrk` → `.agents` → `.cursor` → `.claude` → `.codex` (**home layer has no `.cursor/skills`**) |

Default playbooks: **`apps/cli/seeds/`** (`skills/` · `standing/AGENTS.md` · `recipes/`) → `~/.xrk` on `xrkh web`. Same skill shape as Cursor **`create-skill`**; XRK paths in **`xrk-create-skill`**. This repo’s `.agents/skills/` is overlay-only (no seed-name copies).

## Installing skills (`xrkh skill`)

Beyond hand-written `SKILL.md` files, skills install into the workspace skills root (default **`.agents/skills`**, or `XRK_SKILLS_DIR` / `--dir`) from a local directory or a git repository:

| Command | Behavior |
|------|------|
| `xrkh skill add <spec…>` | Validate then install; `--force` overwrites, `--ref <git-ref>` picks a branch / tag |
| `xrkh skill remove <name…>` | Delete an installed skill (`missing` is reported, not an error) |
| `xrkh skill list [--json]` | List skills in the root with descriptions |
| `xrkh skill path` | Print the resolved skills root |

Spec shapes: `./path` · `file:` / `link:` for local directories; `github:owner/repo` · `git:https://…` · `git+https://…` · `https://…` · `ssh://…` · `git@…` for git remotes; `<spec>#subdir` selects one skill inside a multi-skill repository.

Installs **fail closed**: a missing `SKILL.md`, illegal boolean frontmatter, or an out-of-bounds name (one containing a path separator) is rejected, and writes **never** escape the skills root. A repository holding several skills must name one with `#subdir`, else it reports `SKILL_AMBIGUOUS`. This matches the “product vs user” boundary above: installing is a **deliberate user** action that writes only inside the workspace and never auto-`mkdir`s.

## Learning loop (`propose_skill`)

After a complex task, the model may call **`propose_skill`** with a class-level `SKILL.md` draft (When to Use / Procedure / Pitfalls — not a chat log). Face asks for confirmation (`Write skill` / `Reject`, detail shows the full markdown); **only after approval** does the Host validate and write. `scope=workspace` (default) writes the **current session workspace** `.agents/skills/<name>/`; `scope=global` writes the user-home `~/.agents/skills/<name>/` (same fail-closed path as `installSkillFromLocalDir`). An Agent Team member is `team_save`, not this tool. After enough complex multi-tool turns, the next turn-start may inject a `context-fragment` nudge to call the tool (Hermes-style write_approval; this slice has **no** background review fork).

**Skill curator** (deterministic): `runSkillCurator` archives stale workspace skills by `SKILL.md` mtime into `.agents/skills/.archive/` (pin + dry-run; **never deletes**; no aux LLM).

## Capability attach (vs persona)

| Layer | Owns | Typical landing |
|----|------|----------|
| **Persona / standing** | Voice and boundaries | `.xrk/` `IDENTITY` · `SOUL` · `TOOLS`; convention role via `.agents/AGENTS.md` |
| **MCP attach (default)** | External model-callable tools | **Config** on Xiangyang (奇创) Settings / `xrk-home-config` (thin global seed `xrk-capability-attach`); **usage** is each seat’s `mcp_mount` — [modules/mcp.md](./modules/mcp.md) |
| **Process plugins** | In-repo tools/prompt/commands | `extensions/<id>/` + `plugin add` + restart |

Prefer **MCP Settings** before scaffolding a process plugin. Thin playbook **`xrk-capability-attach`**; deep on 奇创 **`xrk-home-config`**.

## Plugin authoring in this repo

When this repository is the workspace, plugins live under **`extensions/<plugin-id>/`**. The product Agent reads **`.agents/`** (not the repository-root `AGENTS.md`) **on top of** `~/.xrk/` seeds. This repo’s `.agents/skills` is overlay-only — do not copy CLI seed skill names here.

| Overlay (`.agents/skills/`) | Purpose |
|------------|------|
| **`xrk-harness-monorepo`** | Monorepo router |
| **`xrk-harness-architecture`** | Repo map |

Default product playbooks (`xrk-capability-attach`, `xrk-plugin-*`, `xrk-delegate`, `xrk-craft`, …) live only in **`apps/cli/seeds/skills/`** → `~/.xrk/skills/` and load via the `skill` tool.

Product surface in this repo: `extensions/` (see `example-tools`).

## Related

- [workspace-inject.md](./workspace-inject.md) · [slash-recipes.md](./slash-recipes.md) · [plugin-development.md](./plugin-development.md) · [modules/mcp.md](./modules/mcp.md)
- Face: `skill.list` (`modelInvocable` · `userInvocable`)
