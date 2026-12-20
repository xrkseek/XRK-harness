# 产品面覆盖 + 成熟 Agent 可学点（2026-12-16）

> **读者**：维护者 · Coding Agent  
> 参考仓 tip：DSH `5cbf6b8d61` · Codex `809ed3d5e4` · Hermes `2062388b64` · OpenCode `57ef382843`（本轮只读抽样，未 ff）  
> 已有切片：图 offload · channel-defects · 本 delta 旧节 — **本篇补「整产品面」与成熟 agent 对照**，避免只盯通道/图。

判定同 channel-defects：真缺口 / 部分 / 假差距 / 形态 / 排除 / 未取证。

---

## 0. 产品面覆盖清单（今日审计完整度）

按 `docs/status.md` 主路径域拆面。✓ = 本轮已深挖；△ = 旧清单/status 已知、本轮只复核；○ = 仍空白（下次优先）。

| 产品面 | 覆盖 | 本轮落点 / 备注 |
|--------|------|-----------------|
| **图 / 上下文 / 压缩** | ✓ | `image-offload-*` · `image-context-audit` · delta D16/C16 |
| **通道 A2A / ACP / IM** | ✓ | `channel-defects`（真洞 CH-A1/A2/I1/X1） |
| **外包桌 / Binding / AdapterPort** | ✓ | 同上；诚实矩阵空转 |
| **子代理 / Teams / worktree** | △→本轮补 | 通信形态假差距；**linked worktree gitdir 授权**真缺口候选 |
| **权限 / Guardian / auto-review** | △→本轮补 | Auto 能跑；Guardian **inbox evidence 预算**缺；A8 claimUi 仍部分 |
| **MCP** | △→本轮补 | OAuth/热挂能跑；**catalog 跨 turn 复用**未取证→偏缺 |
| **External-agent / 冷 resume** | △ | status 能跑；与 ACP server 内存店不对称（channel CH-P1） |
| **Chat / 折叠 / 审批 UX** | △ | U2 部分；DSH 单驱动笔记仍强规格；收起时机设置 **未做**（status） |
| **Skills / 学习环** | ○ | 能跑；对照 Codex skill authorities 列表未深挖 |
| **Memory / 策展 / 外部导入** | ○→本轮点 | Codex external memory import **默认开**；本仓无对等迁移面 |
| **Desktop 更新 / 分享** | ○→本轮点 | DSH stable 收敛笔记；本仓 nightly.yml 形态不同 → 形态/排除 |
| **Cron / Goals** | ○ | status 能跑；未对照 |
| **Mobile / Voice / 多模态 gen** | ○ | status 能跑；非本轮 |
| **Sandbox / Windows 写隔离** | △ | G3 仍缺；Codex WFP ≠ G3 |
| **Presence / 舰队 / 成本** | ○ | 本仓偏强；勿开假差距票 |
| **OpenCode / 轻工具面种子** | ○ | `ws_opencode_compat` 是本机桌 demo，**不是**第三方 OpenCode Host |

结论：通道+图已齐；**成熟 agent 下一刀应落在「子代理沙箱授权 · Guardian 证据预算 · MCP catalog 复用 · 外部记忆导入 · Chat 折叠矩阵」**，不是再扩 SSE。

---

## 1. DSH（笔记优先）

| ID | 对方 | 本仓 | 判定 | 建议 |
|----|------|------|------|------|
| **D16-7** | `architecture/2026-11-18-linked-worktree-git-directory-grant`：校验后 `registerWritableRoot(common git dir)`，防伪造 `.git` 文件 | `face/linked-worktree-git-grant.ts` 校验挂载；Host `extraWritableRoots` + shell 活读（**非 Win**） | **已收（软·非 Win）** | Win 仍受 G3；伪造指针 / 已可写 admin 拒授 |
| **D16-8** | `architecture/2026-11-20-workspace-directory-links-outside-root`：`list`/`changes` 允许经工作区内链接展开根外目录（descent 写法） | fs 对 symlink **逃逸 deny**（`paths.ts` / `open-nofollow`）；host-directory 藏 Win junction；**无** descent 展开根外链目录 | **形态 / 待验** | 侧栏树若打不开「工作区内→根外」链接再抄；安全默认偏紧可保留 |
| **D16-9** | `architecture/2026-10-22-subagent-tool-owned-communication`：通信说明归工具所有者；`delivery:parent` 自动回传 | courier notice · `thread_message` · tool-owned 指导已有 | **假差距** | 勿重做 Symbol 通信 |
| **D16-10** | `architecture/2026-10-13-chat-single-fold-motion`：单 `InputFoldDriver`；删通用路径防整屏空白 | `useFoldDriver` + `ProcessGroupSeat`；全矩阵（排队/跨 tab/子会话）未抄满 | **部分 = U2** | 跟 U2；对照 fold-blank 矩阵手测 |
| **D16-11** | status / alpha：工作步骤「答完 / 下条消息」收起时机 | Details 无此设置（status **未做**） | **真缺口（产品）** | 小设置 + 接现有 fold |
| **D16-12** | `2026-11-25-desktop-channel-convergence`：stable 默认 · nightly 显式解锁 · 清单请求头分流 | 本仓 GH Release + `nightly.yml`/`latest.yml`；无 DSH 网关头模型 | **形态** | 勿抄网关；保持发版 skill |
| **D16-1..6** | 见 delta | — | 已表 | — |

账号 / browser auth / Desktop shared texture — **排除**。

---

## 2. Codex（`10873084..809ed3d5` 成熟 agent 切片）

| ID | 对方 | 本仓 | 判定 | 建议 |
|----|------|------|------|------|
| **C16-1** | `#68319` async compact `before_suffix`/`after_suffix` 框住摘要后新消息 | `compactNow` 有；delivery 压缩与 turn **互斥**（`compactBlockedByTurn`）；**无**压缩进行中仍收消息再成对框 | **形态 / 可学条件** | 仅当放开「compact 与 admit 并行」再抄 framing |
| **C16-2** | `#68315` 保留后缀剔除 `Reasoning` | `compaction.ts` 摘要路径**写入** `[Reasoning]:`；keep 窗仍可带 reasoning passback | **部分 / 可学** | soft-budget keep-tail 是否剥 reasoning 做专项 grep；异步后缀场景才硬抄 |
| **C16-6** | `#68229`/`#68232` Guardian inbox **证据预算** + 省略 notice；与 action 同保留跨 compact retry | `dsh-compat` auto-review 有；**零** inbox evidence budget / omission notice 命中 | **真缺口（软）** | Auto 长 inbox 时截断+notice；勿假 Guardian fragment |
| **C16-7** | `#68098` MCP tool catalog **跨 turn 复用**、与 live binding 分离 | MCP 热挂/OAuth 能跑；packages/mcp **无** catalog cache / weak-binding 分离实现命中 | **未取证→偏真缺口** | 量多 MCP 时 profile 重建成本；再定是否缓存 descriptions |
| **C16-8** | `#68286` external agent **memory import 默认开** | 无 `external_agent_memory_import`；策展/Mnemon 自有；技能可扫 `.claude` 目录 | **形态 / 可学产品** | 可选「从 Claude/Codex 项目记忆迁入」向导；非内核洞 |
| **C16-9** | `#68111` subagent media 经 **sender executor** 读附件 | 子代理继承父 cwd/附件面大体有；跨 executor 读未专项验 | **未取证** | 子代理 `read_image` 父附件 id 手测 |
| **C16-10** | `#68291`/`#68292` 新 TUI 线程 **server-confirmed permissions** | Face permissions + 会话 sidecar；TUI 薄 Face | **形态** | Web/Desktop 已 server 真源；勿为 TUI 再分叉 |
| **C16-3..5** | WFP / exec flags / 云 | — | 见 delta | — |

云任务 / ChatGPT token / Daybreak — **排除**。

---

## 3. Hermes（A2A / 入站成熟对照）

| ID | 对方 | 本仓 | 判定 | 建议 |
|----|------|------|------|------|
| **H16-1** | `plugins/platforms/a2a`：入站文案前缀 `[A2A inbound…]`；推荐 **per-peer tokens** | `wrapA2aInboundText` 已有；peer tokens 已有 | **假差距（framing）** | — |
| **H16-2** | `agent/turn_author.py`：`a2a:<bot id>` 作作者键 | 本仓 Face 会话键 **仅** `contextId`（CH-A2） | **真缺口**（与 CH-A2 同票） | session 键含 peer |
| **H16-3** | A2A toolset 默认可关；gateway 与 messaging 同命 | 出站默认挂 harness；桌面无 `a2a_*`（CH-A4） | **形态** | 产品说明或桌面薄挂 |
| **H16-4** | SSE/push / 完整 PTC | status 已写未做 | **已诚实** | 勿本轮开 |

---

## 4. OpenCode（仅定位）

本地 `57ef382843`：独立产品（`packages/` · permission 配置 · github agent mode）。本仓 `ws_opencode_compat` = **工具面样例**（ADR-0012），**不是**嵌入 OpenCode Host。

| ID | 判定 |
|----|------|
| **O16-1** 对照 OpenCode 内核大抄 | **定位差异 / 排除** |
| **O16-2** 轻工具面 bash/PTY 手感 | 已有种子桌；缺口归 Chat UX，不归「缺 OpenCode」 |

---

## 5. 建议下一刀（产品面完整后的优先级）

**仍优先通道真洞（channel-defects）：** CH-A1 → CH-I1 → CH-A2 → CH-X1。

**成熟 agent 补刀（本篇新增）：**

5. ~~**D16-7** linked worktree → 校验挂载 git common dir~~（已收 · 非 Win）  
6. **C16-6** Guardian/auto-review evidence 预算 + omission notice  
7. **D16-11 / U2** 收起时机设置 + 单驱动矩阵  
8. **C16-7** MCP catalog 复用（先量再建）  
9. **C16-2** keep-tail 是否剥 reasoning（小验）  
10. **C16-8** 外部记忆导入（产品可选，非 P0）

**不要做：** SessionData State Map；删 ACP 桌；Hermes SSE；OpenCode 内核嵌入；DSH Desktop 网关请求头照搬；为 async compact framing 先砸 turn↔compact 互斥。

---

## 6. 验收

- [x] 产品面覆盖表（§0）标清 ✓/△/○  
- [x] DSH 11–12 月笔记抽读 + 本仓 grep  
- [x] Codex 成熟 agent 提交切片（Guardian / MCP / memory / compact）  
- [x] Hermes A2A peer 键对照强化 CH-A2  
- [x] OpenCode 定位排除  
- [ ] 修码另切片  
