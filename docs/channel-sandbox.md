# 外包沙盒（channel sandbox）

> **读者**：集成者 · 维护者

外包沙盒是 **kind=`channel`** 的编制沙盒：限定谁进、用哪套工具面、接哪座桥。它是**驻外独立席**——有自己的目录、DeployManifest 与工具本地化；与干员家（`agent-home`）、编码经理的 `project` 席并列，各司其职。

## 有机公司三代表

| 代表 | 工作区 | Agent 预设 |
|------|--------|------------|
| 向日葵 | 向阳空间 | 锁奇创 — 不可换 |
| 编码经理 | 编码 / 项目 `project` | **独享可换**（PI→Harness，同会话 escalate-only） |
| 干员 | `agent-home` | 锁名册 basePreset |
| 驻外 | `channel` 沙盒 | 锁 DeployManifest 工具面 |

## 侧栏里出现的，是「已落座的桌」

产品侧栏「外包」列的是**人已经（或马上）能坐进去干活的地方**：

| 出现在侧栏「外包」 | 何时 · 为什么 |
|--------------------|----------------|
| **产品默认三桌**（轻聊 / 调研 / 轻编码） | Face 冷启动 / `workspace.list` 幂等铸造（稳定 id `ws_outsource_*`，落 `{XRK_HOME}/channel-sandboxes/`）——可删，下次启动缺席再补 |
| **用户自建** `kind=channel` | 「添加外包沙盒」/「外包沙盒 → 新建」选模板球铸造之后——桌有路径、有隔离边界，才值得占一格 |
| **IM** `ws_im` | 网关已接线（或已有会话）时懒创建——这是入站编排席，活着才有意义 |

铸造与编辑和干员同形：「外包沙盒」左侧仍有**预置球**（再铸同款模板）与 **「新建」**（自定义）——右侧先编标题 / 装扮 / 工具面 / 提示词档再「添加」。已添加桌可继续全量编辑。默认家目录在 `{XRK_HOME}/channel-sandboxes/<slug>/`。**编辑**在「外包沙盒」面板——工具面、提示词档（inject）、白名单、装扮可改（不像干员绑公司手册碎片）。产品面铸造模板不含 ACP / A2A（协议锚点，不是货架预置）。DeployManifest 可带 `hang` 字段，但**壳侧栏不读它**（外包桌固定在「外包沙盒」分区；可见性走 `isProductVisibleChannelRow`）。Face `workspace.createChannel` / `workspace.patchChannel`（IM 桌标题可改，工具面由网关编排锁定；注入档只收 `sandbox-thin` / `sandbox-zero`，`company` / `seat` 被 `invalid-payload` 拒）。`workspace.delete` 一并清掉该桌 DeployManifest、`channel-sandboxes` 下铸出的目录与 `channelLeads` 装扮。沙盒席可用 Deferred `desk_self`（模板桌除外）。桥未通时 UI / doctor 显 `disconnected`（诚实灰，不假绿）。

干员侧：目录种仍在名册；**首启默认铸一座施工员家**（`mem_seed_worker`）。经理侧：向阳空间之外，首启再补一座编码工作区标题 **default**（`ws_coding_default`）。铸成的外包桌是**正常的异平台席**——提示词工程面（inject）与工具面由 DeployManifest 自管。

## 协议 id 与工具面：能力种子，不是空桌清单

`ws_a2a` / `ws_acp` / `ws_opencode_compat` 这类 id 是**协议或工具面的稳定锚点**，让 admit、stdio 入口、以及自建桌选 `toolSurface` 时有固定名字可绑——不是「预装三张空外包桌给人点」。

| 预留 id · 工具面 | 设计角色 |
|------------------|----------|
| `ws_a2a` · `a2a-peer` | A2A 对端 `message/send` 入站时懒建；席随连接而现 |
| `ws_acp` · `acp-editor` | `xrkh acp` / 编辑器协作的工具面种子；进程入口另开，不是侧栏货架 |
| `ws_opencode_compat` · `opencode-compat` | 轻编码面（bash / PTY / skills）的样例名；自建桌可选用该面 |

与干员侧「目录种子先进名册、家要用户添加才进侧栏」同一理念：侧栏列**已添加的工作面**，不列能力目录。`workspace.list` 产品面因此只汇自建桌与活 IM；预留 id 在需要时由协议/铸造路径物化，旧安装若残留会话也不当作「又多了一张外包产品桌」。

## Binding / 入站

落盘 `~/.xrk/channel-bindings.json`。入站用 `accountId` + `chatKey` 解析到 `workspaceId` / `sessionId`；出站写 SessionRoute。

各外包桌**分席**，不要串桌：

| 入站 | Face 工作区 | 工具面 |
|------|-------------|--------|
| IM gateway / admit | **`ws_im`** | `im-channel` |
| A2A `message/send` | **`ws_a2a`** | `a2a-peer`（会话 id 默认 `a2a-<peer>-<contextId>`） |
| `xrkh acp` stdio | 独立进程（非 Face 入站）；产品桌 **`ws_acp`** 是 ACP 协作工具面种子 | `acp-editor` |

## InjectProfile · 工具面落实

见 [workspace-inject.md](./workspace-inject.md)。沙盒默认不灌全公司站立手册：`sandbox-zero`（轻工具面）不灌 skill-catalog / 站立 AGENTS；`sandbox-thin` 仅可选工作区根说明。

`toolSurface` 决定 Face 绑什么：`im-channel` / `a2a-peer` 走编排席（team / workspace / thread）；`opencode-compat` / `acp-editor` / `custom` 走编码席（随徽章 `shell`/`frugal`），不挂 IM 编排目录。Shell 徽章也不挂 A2A 工具。

## 子代理派外包（穿面 · 同 cwd）

编码席 / 带 `subagent` 的干员可 `subagent(channel_id=<已添加外包桌>)`：**人来调用人工作区干活**，只换 DeployManifest 工装（薄 inject · toolSurface · tools）；穿面只读——不绑 `desk_self`（`desk_self` 属坐在桌本席的会话）。与 `member_id` 互斥。`workspace_id` / `cwd` 仍只给 IM 等 channel 父**换仓**到编码项目——不要与 `channel_id` 混用。

穿面要的是**用户已铸、带路径与隔离边界的 DeployManifest**；协议预留 id 只是面种子，没有这张「用户桌」可穿。需要某工具面时，先「添加外包」并选该 `toolSurface`，再 `channel_id` 派活。

**穿面分层（勿当成全桌隔离）：**

| 层 | 跟谁 |
|----|------|
| tools / inject / 徽章 / outsource locale | **桌** DeployManifest |
| cwd · MCP · 策展记忆 | **父**项目（工地） |
| FS jail / extraWritable / 禁 danger-full | **仍按外包夹**（不把公司 danger-full 借给穿面） |

侧栏**坐在**外包本席才是全桌隔离（desk MCP / desk memories / 无全局 Host MCP）。

## 工具本地化（公司 ≠ 外包桌）

外包本席 / 穿面子会话走 **outsource locale**（`isOutsourceToolLocale`）：

- **不挂**公司编排：`team_*` · 主线/支线 · `propose_skill` · 名册味 spawn
- **可挂**通用能力：bash / 图生 / web… · **MCP**（随 toolSurface + DeployManifest.tools；见下表隔离）
- **若** DeployManifest `maySpawn`：挂 **thin** `subagent`（无 `member_id`/`channel_id`，persona 写在 prompt）+ 续聊动词；无 `team_graph`

目标手感：平台上的「另一家 AI」（工具面可偏 Codex / OpenCode），不是公司内部员工手册换皮。

**经理分配列表必须分开**（`session.tools.assignLocale`）：「干员团队」= `company`+`general`；「外包沙盒」= 仅 `general`。写入 DeployManifest 的 tools 策略会剥掉公司名。MCP 属通用能力：公司席默认挂全局 Host MCP，并可按工作区 `{path}/.xrk/mcp.json` 增删；外包桌仅本桌 mcp.json（不下灌全局）。

## MCP · 记忆 · 路径隔离

外包席与公司层**硬隔离**：

| 面 | 公司席 | 外包 `kind=channel`（非 IM） |
|----|--------|------------------------------|
| MCP | Host 全局 + 工作区 `.xrk/mcp.json` +（有席位时）干员家 overlay | **仅**桌面 `{path}/.xrk/mcp.json`；Face `mcp.workspace.*` 可写；不挂全局、不挂 agent-home |
| 策展记忆 | `{XRK_HOME}/memories` 分层 | **落在** `{desk}/.xrk/memories`（workspace + session）；排除公司 `global` / `agent` |
| 可读 / 可写根 | `{XRK_HOME}` + Settings extra | 桌面 + spill + attachments；**不**继承 Settings `extraWritableRoots` |
| 路径权限 | 按会话 sandbox | **强制** workspace jail（即使旧 pin 是 danger-full-access） |
| Inject | 公司 `~/.xrk` · 经理 ledger · 干员 seat | **独立公司**：本桌工作区约定 / `{desk}/.xrk` / 根 AGENTS + 全局 `~/.agents`；**不**灌公司站立、经理手册、干员家、社区 Host skill dirs；子代理不抬成 `seat` |

例外：**向阳**与 **IM（`ws_im`）** 仍锁 danger-full-access / path-open（网关编排）。ACP / 轻工具面 / A2A / 用户自建外包走隔离。

自建 MCP / 本桌记忆写在外包目录下，不进公司全局清单。

## 与 IM 网关

长连接与 sidecar 仍按 [ADR-0006](./adr/0006-im-long-lived-gateway.md)；本篇只管 Face 编制与路由。决策真源：[ADR-0012](./adr/0012-channel-sandbox-workspaces.md)。

---

# Channel sandboxes (outsource workspaces)

> **Audience**: Integrators · Maintainers

A channel sandbox is a deployable squad desk (`kind=channel`): who may sit, which tool surface, which inject profile, which bridges. It is a **field office** — own path, DeployManifest, and tool locale — alongside agent-homes and coding-manager `project` seats, not a substitute for either.

## Three organic-company representatives (+ field office)

| Seat | Workspace | Agent preset |
|------|-----------|--------------|
| Sunflower | Xiangyang | Qichuang — locked |
| Coding manager | Coding / project | **Alone may switch** (PI→Harness, escalate-only mid-session) |
| Specialist | `agent-home` | Roster `basePreset` locked |
| Field office | `channel` sandbox | DeployManifest tool surface locked |

## What the sidebar Outsource rail lists — seated desks only

| On the Outsource rail | When · why |
|-----------------------|------------|
| **Product default trio** (轻聊 / 调研 / 轻编码) | Face cold boot / `workspace.list` idempotent mint (stable `ws_outsource_*`, under `{XRK_HOME}/channel-sandboxes/`) — deletable; recreated when absent |
| **User-minted** `kind=channel` | After Add Outsource / Outsource → New from a template ball — desk has path + isolation bounds before it earns a slot |
| **IM** `ws_im` | Lazily when the gateway is wired (or a session already exists) — inbound orch seat, only while alive |

Mint / edit mirrors the agent roster: left rail still has **preset balls** (mint another template) and **New** (custom); right editor sets title / look / tool surface / inject before Add. Existing desks stay fully editable. Default root `{XRK_HOME}/channel-sandboxes/<slug>/`. **Edit** lives in the Outsource panel — tool surface, inject profile, allowlist, look (unlike agents bound to company playbook fragments). Product mint templates exclude ACP / A2A (protocol anchors, not shelf presets). DeployManifest may carry `hang`, but the **shell sidebar ignores it** (channel desks stay in Outsource; visibility uses `isProductVisibleChannelRow`). Face `workspace.createChannel` / `workspace.patchChannel` (IM title editable; tool surface locked by gateway orch; inject accepts only `sandbox-thin` / `sandbox-zero` — `company` / `seat` → `invalid-payload`). `workspace.delete` drops that desk's DeployManifest, minted `channel-sandboxes` dir, and `channelLeads` dressing. Sandbox seats may bind Deferred `desk_self` (template desks excluded). Bridges / doctor show `disconnected` grey when unwired (never fake-green).

Agent side: catalog seeds stay on the roster; **first boot mints one 施工员 home** (`mem_seed_worker`). Manager side: beside Xiangyang, first boot also mints coding workspace titled **default** (`ws_coding_default`). Minted outsource desks are **foreign-platform seats** — inject + tools owned by DeployManifest.

## Protocol ids / tool surfaces: capability seeds, not empty desks

Ids such as `ws_a2a` / `ws_acp` / `ws_opencode_compat` are **stable anchors** for admit, stdio entry, and self-mint `toolSurface` names — not “three preinstalled empty outsource desks.”

| Reserved id · surface | Role |
|-----------------------|------|
| `ws_a2a` · `a2a-peer` | Lazily on A2A peer `message/send`; seat appears with the connection |
| `ws_acp` · `acp-editor` | Tool-surface seed for `xrkh acp` / editor collab; process entry is separate |
| `ws_opencode_compat` · `opencode-compat` | Sample light-coding surface (bash / PTY / skills); self-mint may pick it |

Same idea as agent catalog seeds: the sidebar lists **added work surfaces**, not a capability catalog. Product `workspace.list` therefore gathers user-minted desks + live IM; reserved ids materialize on protocol / mint paths (legacy installs with leftover sessions are not treated as extra product outsource desks).

## Binding / ingress

On disk: `~/.xrk/channel-bindings.json`. Ingress resolves `accountId` + `chatKey` → `workspaceId` / `sessionId`; egress writes SessionRoute.

Keep desks separate:

| Ingress | Face workspace | Tool surface |
|---------|----------------|--------------|
| IM gateway / admit | **`ws_im`** | `im-channel` |
| A2A `message/send` | **`ws_a2a`** | `a2a-peer` (session id default `a2a-<peer>-<contextId>`) |
| `xrkh acp` stdio | Separate process (not Face ingress); product desk **`ws_acp`** is the ACP collab surface seed | `acp-editor` |

## InjectProfile · tool-surface bind

See [workspace-inject.md](./workspace-inject.md). Sandboxes default away from full company standing: `sandbox-zero` (light tools) skips skill-catalog / standing AGENTS; `sandbox-thin` may take optional workspace-root notes only.

`toolSurface` chooses Face bind: `im-channel` / `a2a-peer` → orch seats (team / workspace / thread); `opencode-compat` / `acp-editor` / `custom` → coding seats (follow badge `shell`/`frugal`), not the IM orch catalog. Shell badge also skips A2A tools.

## Subagent wear (same cwd)

Coding seats / agents with `subagent` may `subagent(channel_id=<minted outsource desk>)`: **work on the caller's site**, only swap DeployManifest kit (thin inject · toolSurface · tools). Wear is read-only — no `desk_self` (`desk_self` belongs to sessions seated on the desk). Mutually exclusive with `member_id`. `workspace_id` / `cwd` remain IM (and similar) channel-parent **retarget** into coding projects — do not overload as `channel_id`.

Wear needs a **user-minted DeployManifest with path + isolation**. Protocol reserved ids are surface seeds only. To use a surface, add an outsource desk with that `toolSurface`, then wear via `channel_id`.

**Wear layers (not full-desk isolation):**

| Layer | Follows |
|-------|---------|
| tools / inject / badge / outsource locale | **Desk** DeployManifest |
| cwd · MCP · curated memory | **Parent** project (the site) |
| FS jail / extraWritable / no danger-full | **Still outsource clamp** (no borrowed company danger-full) |

Sidebar **seating** on the outsource desk is full desk isolation (desk MCP / desk memories / no global Host MCP).

## Tool locale (company ≠ outsource desk)

Sitting outsource / wear children use **outsource locale** (`isOutsourceToolLocale`):

- **No** company orch: `team_*` · 主线/支线 · `propose_skill` · roster-flavored spawn
- **Yes** general tools: bash / image gen / web… · **MCP** (per toolSurface + DeployManifest.tools; see isolation table)
- **If** DeployManifest `maySpawn`: **thin** `subagent` (no `member_id`/`channel_id`; persona in prompt) + follow-up verbs; no `team_graph`

Feel target: another platform's AI (Codex / OpenCode-leaning surfaces), not a re-skinned company handbook.

**Manager assign catalogs must stay split** (`session.tools.assignLocale`): Agent Team = `company`+`general`; Outsource panel = `general` only. DeployManifest `tools` policies strip company names. MCP is general: company seats default-mount global Host MCP plus optional workspace `{path}/.xrk/mcp.json`; sitting outsource desks use **desk** mcp.json only (no global cascade).

## MCP · memory · path isolation

Hard split between company and outsource:

| Surface | Company seat | Outsource `kind=channel` (non-IM) |
|---------|--------------|-----------------------------------|
| MCP | Host global + workspace `.xrk/mcp.json` + (when seated) agent-home overlay | **Only** desk `{path}/.xrk/mcp.json`; Face `mcp.workspace.*` writable; no global / agent-home |
| Curated memory | `{XRK_HOME}/memories` layers | **Under** `{desk}/.xrk/memories` (workspace + session); excludes company `global` / `agent` |
| Readable / writable roots | `{XRK_HOME}` + Settings extra | Desk + spill + attachments; **does not** inherit Settings `extraWritableRoots` |
| Path policy | Per-session sandbox | **Forced** workspace jail (even if an old pin was danger-full-access) |
| Inject | Company `~/.xrk` · manager ledger · agent seat | **Independent company**: desk workspace conventions / `{desk}/.xrk` / root AGENTS + global `~/.agents`; **no** company standing, manager ledger, agent-home, community Host skill dirs; subagents do not promote to `seat` |

Exceptions: **Xiangyang** and **IM (`ws_im`)** stay danger-full-access / path-open (gateway orch). ACP / light tools / A2A / user-minted outsource stay jailed.

Self-minted MCP / desk memory live under the outsource tree, not the company global catalog.

## vs IM gateway

Long-lived gateway + sidecar remain [ADR-0006](./adr/0006-im-long-lived-gateway.md); this page owns Face seating and routing. Decision SoT: [ADR-0012](./adr/0012-channel-sandbox-workspaces.md).