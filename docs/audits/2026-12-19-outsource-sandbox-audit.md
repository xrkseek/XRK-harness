# 外包沙盒（channel sandbox）+ 干员工作区 · 诊断与合理化方案

- 日期：2026-12-19
- 状态：**诊断轮**（只取证，不改代码；老板拍板后再施工）
- 环境：冒烟 Host `http://127.0.0.1:17890`（`xrkh web`，`XRK_HOME=~/.xrk-smoke`）
- 口径（老板原话要点）：外包沙盒 = 工具面 + 上下文工程面两个面都「像别家平台的 AI」；上下文面照 **CODEX** 的打法；工具面从公司工具列表里分开，单独一套**不带本地化**（主线/支线之类）的外包工具列表；经理可用 `subagent(channel_id=…)` 穿面调用；干员工作区底层也有问题，一并找漏洞、给优化。

---

## 0. 一句话结论

骨架方向对（DeployManifest / 独立路径 / 独立记忆 / 独立 MCP / outsource 工具 locale / 穿面调度），但**没闭合**：

1. **真漏洞 3 个 P0**：`workspace.createChannel` 接受任意绝对路径当 desk root（可指到 `~/.xrk`，jail 反成合法化敏感目录）；同 path 会把已有 project/agent-home 原地改 `kind=channel`；干员工作区「身份 playbook 热同步」无归属校验（任意能写盘的会话可篡改他人干员）。
2. **工具面不是真外包**：实测外包桌会话仍挂着 `settings_get` / `settings_mutate`（direct、onModel）与 `propose_skill`（deferred）；`a2a_*` 也在（来自 config-mount 保留）。
3. **上下文工程面自相矛盾**：`workspace.previewInject` 不按 DeployManifest 的 injectProfile 走（`sandbox-thin` 桌的预览里出现 `$XRK_HOME/SOUL.md · AGENTS.md · XRK.md · ~/XRK.md · Skills(15072 字)`）；host 子会话 inject 落成 `seat`；Settings 的 `workspaceInject extras` 仍透传进沙盒；穿面只约束一层、可经孙会话逃逸。
4. **UI/契约多处脱节**：模板 `seedSurfaces` 从未落地（实测 createChannel payload 无 `tools`）；hero 文案把 `opencode-compat` 写死成「注入 sandbox-zero」；编辑器把未知 injectProfile/toolSurface 静默显示成默认；工具策略 mode 不可编辑、保存固定写 allow（已有 deny 会被翻掉）。
5. **对照 CODEX**：我们还没有 Codex 那套 AGENTS 发现（override > AGENTS.md > fallback；root→cwd 逐层；字节预算/截断告警）与分层装配；工具面也还没有一份独立的「外包通用工具清单」——现在是 harness preset 全量上挂、事后裁剪，所以漏。

---

## 1. 方法 & 覆盖面

| 手段 | 内容 |
|---|---|
| 代码审计（6 个只读子代理，免费档） | A 工具面/派活面 · B inject+隔离 · C UI+RPC 契约 · D 安全漏洞 · E CODEX 参照 · F 干员工作区（agent-home/roster/member） |
| 浏览器实测（Playwright headless，Python） | 在 17890 冒烟 Host 上真实点：进站 → 「添加外包沙盒」→ 铸造 ws_7「烟测轻聊」→ 「打开外包沙盒」面板 → 改标题/工具面/提示词档/允许名单（触发 `workspace.patchChannel`，看 DeployManifest 落盘） |
| RPC 直查 | `session.tools`（ws_7/ws_4 会话真实工具面）、`workspace.previewInject`（ws_7 上下文块）、`workspace.list` |
| 证据落点 | `.tmp/audit-channel/`：A-tools.md / B-inject.md / C-ui.md / D-security.md / E-codex-ref.md / F-agent-home.md + 实测 JSON/PNG |

局限：未跑 build/测试；未真实发消息让模型跑一轮（工具面按 `session.tools` 读回的结果为准）；鼠标交互没测到的部分以代码证据标注「待验证」。

---

## 2. 实测记录（冒烟 Host，17890）

### 2.1 走通的链路（说明骨架能跑）

- 侧栏「外包沙盒」：已有 sandbox / sandbox-2 / sandbox-3 三个已添加桌；「＋」打开「添加外包沙盒」对话框：3 个预置球（轻聊 / 轻编码 / 自定义）+ 显示名称 + 添加。
- 铸造「烟测轻聊」：`POST /api/workspace.createChannel`
  payload = `{title:"烟测轻聊", injectProfile:"sandbox-thin", toolSurface:"opencode-compat", bridges:["none"]}`
  → 新 `ws_7`，目录 `~/.xrk-smoke/channel-sandboxes/烟测轻聊`，`channel-deploys/ws_7.json` 落盘；侧栏出现；随后自动 `session.create`（`{workspaceId:"ws_7", sessionId:"sess_mxu5147t_3c2e7d", inheritFrom:"sess_mxu4oc06_844f50"}`）并进入「新会话」。
- 「打开外包沙盒」面板（TeamRoster channel 区）：左列 预置 / 已添加 / 新建；右侧编辑器：昵称、外观、标题、工具面、提示词档、允许名单（27 个 general 工具 + 「通用 · MCP 默认挂载」组：cronjob / memory / tool_search）。
- 编辑生效：在 ws_4 上改 `toolSurface→custom`、`injectProfile→sandbox-zero`、勾 `apply_edit`、改标题 → 逐个发 `workspace.patchChannel`；`channel-deploys/ws_4.json` 即时落盘、sidebar/hero 刷新。**（测试后已把 ws_4 还原为原样：title sandbox · toolSurface opencode-compat · injectProfile sandbox-thin · 无 tools。）**
- 冒烟 home 里留下我铸造的 **ws_7「烟测轻聊」**（含会话 `sess_mxu5147t_3c2e7d`），供你查看，随时可删。

### 2.2 实测抓到的 bug（编号对应 §3）

- **实测-B1（=P1-1）外包桌会话仍挂公司工具**：`session.tools`（sess_mxu5147t_3c2e7d，ws_7/sandbox-thin）33 个工具里有 `settings_get`、`settings_mutate`（assignLocale=company，`direct`，`onModel=true`，占地约 1.7k chars）、`propose_skill`（company，deferred）。工具描述还写着「Xiangyang seat only」。ws_4（custom/harness）会话里还有 `a2a_call/a2a_discover/a2a_history/a2a_list`。
- **实测-B2（=P1-2）预置模板 seedSurfaces 从未落地**：`workspace.createChannel` 的请求体里**没有** `tools` 字段（轻聊模板定义 `seedSurfaces:['filesystem','web','media','ui']`，但 `seedToolNamesForMode` 仓内无调用）；ws_7 deploy 无 `tools` → 模板文案「读文件 / 读图 / 联网 · 薄提示词」与实际不符。
- **实测-B3（=P1-3）previewInject 不看 injectProfile**：`workspace.previewInject`（ws_7 会话）返回 6 个块：Workspace root(1451) / `$XRK_HOME/SOUL.md`(1148) / `$XRK_HOME/AGENTS.md`(3518) / `$XRK_HOME/XRK.md`(591) / `~/XRK.md`(528) / `Skills`(15072)。这与「sandbox 不灌公司站立/经理账本/干员 seat」直接矛盾；而运行时 Host 是走 `resolveSessionInjectProfile`→sandbox-thin 的。→ preview 接口没带 injectProfile（workspace-face.ts 的 previewInject 调 resolveWorkspaceInject 不传 injectProfile）。若 UI「上下文」页用它展示，会误导。
- **实测-B4（=P1-4）hero 文案/标题错乱**：ws_7 以「轻聊」模板铸造（→ toolSurface=opencode-compat、injectProfile=sandbox-thin）后，主区标题显示「轻工具面」而不是「烟测轻聊」，hero 里写着「注入：sandbox-zero · 工具：Shell（bash/PTY/skills）」。原因：`hintKey` 只由 toolSurface 派生（opencode-compat→lightTools），`ConversationRoot` 在 lightTools 时用 `t('channel.seed.lightTools')` 覆盖了 workspace title，`hero.channel.meta.lightTools` 文案写死了 sandbox-zero。
- **实测-B5（=P2）铸造后的新会话跨 workspace 继承 opener**：`session.create` 带 `inheritFrom=sess_mxu4oc06_844f50`（上一 workspace「sandbox-3」的旧会话），会 `rememberSessionOpener(...)`。语义待确认（是否会把上一桌的「委派方」带过来）。
- **实测-B6（=P1-13/P1-14/P2 群）allow 名单的直觉 ≠ 实际**：给 ws_4 设 `tools:{mode:"allow",names:["apply_edit"]}` 后，`session.tools` 仍列 17 个：apply_edit + `a2a_*`(4) + `settings_get`/`settings_mutate` + memory + tool_search + computer_use + desk_self + terminal_* (6) + cronjob。因为 config-mount（`CONFIG_MOUNT_EXACT` 含 settings_*、memory、cronjob、terminal_*、computer_use、tool_search；前缀 `mcp__/a2a_/example_`）不被允许名单裁。UI 文案却写成「允许名单」。

---

## 3. 问题清单（6 份子代理 + 实测，合并去重）

证据以 `path:line` 给出；详细推理见 `.tmp/audit-channel/*.md`。

### P0 — 真漏洞（先修）

| ID | 问题 | 证据 |
|---|---|---|
| P0-1 | `workspace.createChannel` 接受任意 fullyQualified 绝对路径为 desk root（可指到 `~/.xrk` / 其父/子敏感目录）；channel jail 把 sessionRoot 视为可读写根 → 「隔离」反过来合法化对敏感目录的读写 | `packages/server/face/src/workspace-face.ts:488-517,555-583`；`packages/server/host/src/index.ts:2064-2145` |
| P0-2 | `createChannel` 命中已有 path 只拦 built-in seed id；`WorkspaceRegistry.createChannel` 把已存在 project/agent-home 原地改成 `kind:"channel"` 并保留 `boundMemberId`（破坏不变量） | `workspace-face.ts:545-559`；`packages/server/face/src/workspace-registry.ts:148-179` |
| P0-3 | 干员 **身份 playbook 热同步无归属校验**：任意可 shell 写盘会话写 `{XRK_HOME}/agent-homes/<他人>/AGENTS.md` → 被上行为 roster/pack（跨成员身份篡改） | `packages/server/face/src/agent-identity-sync.ts:360-423,499-560`；`runtime.ts:1719-1765` |

### P1 — 明显 bug / 越权面 / 断链

| ID | 问题 | 证据 |
|---|---|---|
| P1-1 | 实测：外包桌会话仍挂 company 工具 `settings_get`/`settings_mutate`（direct onModel）、`propose_skill`（deferred）——outsource locale 没把 preset 层的 std/skill 工具裁掉 | `.tmp/audit-channel/session_tools_ws7.json`；`presets/harness/preset.ts:1097,1159-1163`；`packages/server/face/src/runtime.ts:1456-1467` |
| P1-2 | 实测：模板 `seedSurfaces` 未接入铸造 payload（轻聊/轻编码无工具白名单，文案承诺与实物不符） | `channel-create-presets.ts:47-55,142-163`；`WorkspaceBrowser.tsx:1256-1269`；`TeamRoster.tsx:2431-2440` |
| P1-3 | 实测：`workspace.previewInject` 不带 injectProfile（sandbox-thin 桌预览出现 `~/.xrk` 站立 + 公司 Skills 15072 字） | `.tmp/audit-channel/preview_inject_ws7.json`；`workspace-face.ts` previewInject（resolveWorkspaceInject 无 injectProfile） |
| P1-4 | 实测：hero 标题/meta 写死（轻聊桌显示「轻工具面」「注入：sandbox-zero」）；`hintKey` 仅由 toolSurface 派生 | `packages/client/ui-conversation/src/client/skeleton/ConversationRoot.tsx:403-409,451-486`；`ui-conversation/.../locales.ts:27-35`；`channel-workspace-view.ts:64-78` |
| P1-5 | host 子会话 inject 回落 `seat`，绕过 DeployManifest / worn-child injectProfile | `packages/server/host/src/index.ts:1964-2001`；`resolve-inject-profile.ts:25-36` |
| P1-6 | channelIsolated 仍透传 Settings `workspaceInject`（extraStandingRoots/extraSkillDirs/homeVendors）→ 公司/home 内容可漏进沙盒 | `host/src/index.ts:2329-2341`；`ecosystem-instructions.ts:551-576`；`standing-skill-dirs.ts:129-148` |
| P1-7 | 非 channel（含 worn child）路径合并 company/community Host skill dirs | `host/src/index.ts:2344-2368` |
| P1-8 | `workspace.patchChannel` 只失效桌面会话，不失效穿面 worn children（`desk_self` 会两者都扫） | `workspace-face.ts:712-721`；`channel-desk-tools.ts:90-116` |
| P1-9 | 穿面只约束一层：worn child 的 thin spawn 孙会话脱离 outsource locale（可能恢复 company 绑定） | `channel-predicates.ts:56-66`；`host/src/index.ts:2611-2648`；`subagent-tools.ts:986-1014` |
| P1-10 | `subagent(inherit_context=true)` fork 成功路径丢 `channel_id/member_id` 穿戴信息 | `subagent-tools.ts:1339-1378` |
| P1-11 | 「＋添加外包沙盒」误绑 `directoryFlowAvailable`（无目录流时入口消失） | `WorkspaceBrowser.tsx:2281-2306` |
| P1-12 | AddChannelPanel 铸造失败无反馈（先关面板再 await，`void` 丢异常） | `WorkspaceBrowser.tsx:1256-1269,2526-2528` |
| P1-13 | 工具策略 `mode` 不可编辑；保存固定 `mode:'allow'`（已有 deny 会被翻转） | `TeamRoster.tsx:684-686,715-716,970-986` |
| P1-14 | 工具保存无 in-flight 防护/失败回滚（乐观 UI 与服务端分叉） | `TeamRoster.tsx:717-738,978-986` |
| P1-15 | 编辑器 effect 依赖 title/channel → 外部刷新覆盖未提交标题与草稿 | `TeamRoster.tsx:696-709,917-921` |
| P1-16 | `patchChannel` 只锁 IM；`ws_a2a` / `ws_acp` / `ws_opencode_compat` 等协议 seed 可被改 DeployManifest | `workspace-face.ts:628-670`；`channel-workspace.ts:115-188` |
| P1-17 | worn child 绑目标桌 `desk_self` → 跨 desk 改 title/tools 并 invalidate（因果上形成管理面越权） | `subagent-tools.ts:813-827,961-988`；`runtime.ts:1494-1520`；`channel-desk-tools.ts:79-205` |
| P1-18 | `team_export` 的 `dir` 可任意绝对路径 → 写任意文件 | `agent-roster-tools.ts:1193-1213` |
| P1-19 | `member_id` 子会话的权限/沙箱仅 preamble 文本告知（非代码级强制），待验证 | `subagent-tools.ts:830-845,1516-1540` |
| P1-20 | `team_save/team_import` pack skills/files 接受任意绝对路径（读面宽、可外带） | `agent-roster-tools.ts:120-125,233-246,300-320`；`agent-member-pack.ts:319-345` |
| P1-21 | `team_remove` 只删 roster 记录，不解绑 agent-home/身份席（孤儿） | `agent-roster-tools.ts:1250-1285`；`agent-home.ts:82-96` |
| P1-22 | `agentHomeDir` 直接 `path.join(root,"agent-homes",memberId.trim())`（未 normalize） | `agent-home.ts:24-31` |
| P1-23 | `skill.list` / `skill.read` / `/skills` 不受 `skillCatalogEnabled` 门控（sandbox-zero durable 关了、入口还开） | `skill-list.ts:156-185`；`slash.ts:466-499`；`skill-read.ts:100-132` |

### P2 — 设计缺口 / 一致性（摘要，详见各子报告）

- D-05 穿面不降权：worn child 仍用父 cwd/路径/MCP/权限，只换工具面（易被误解成「变外包沙盒」）。
- D-06 `createChannel` / `patchChannel` RPC 无调用者归属校验/审计。
- D-08 deploy 文件名折叠碰撞（`fileFor` sanitize）；`members` 不校验存在性。
- A-4 `deny` 模式可剥离 config-mount/MCP（allow 有保护，deny 无）。
- A-5 `channel_id` 与 `workspace_id/cwd` 未互斥（穿面+换仓混合态）。
- A-6 `session.create` RPC 直接接受 `channelWorkspaceId`，绕过 `wearableChannelProblem`。
- A-7 `toolSurfaceProfile.tools` 与实际 badge/绑定漂移（双真源）。
- A-8 / C-8 tools 解析/sanitize 边界不一致（create 静默丢、patch 拒绝；通道路径比 roster 宽松）。
- B-4 sandbox-thin 含全部 home vendors（`~/.agents` `~/.claude` `~/.codex`）+ extra roots；home recipes 仍读。
- B-6 inject fingerprint 不含 profile/选项本身（改了若没重建 agent 可能复用旧 inject，待验证）。
- C-6 UI 对未知 injectProfile/toolSurface 强制回落显示（信息伪装）。
- C-7 DeployManifest 可编辑面不全：UI 无 bridges/members/hang；patch 也不支持 bridges/members。
- C-10 默认标题/slug 跨层不一致（Host 写死英文 `"Outsource desk"` / `"desk"`）。
- C-11 `patchChannel` 的 `workspace-name-conflict` 语义与 registry rename 不对齐。
- 实测-B5：铸造后新会话 `inheritFrom` 继承上一 workspace 会话的 opener。
- F-07 自定义干员 `team_self` 可清 deny/放开 image_generate（设计内，放大面）；F-09 seat skillCatalog 来源需确认；F-10 跨车道守卫分散。
- 正向确认（不是 bug）：sandbox 的 MCP 隔离主链成立（仅 desk mcp.json、不挂全局/干员家）；FS jail 主链成立（channel 强制 workspace-write、extraWritableRoots 清空、可读根=desk+spill+attachments）；记忆隔离主链成立（desk memoryRoot + 排除 global/agent）。

---

## 4. 合理化设计（奋斗方向，给老板拍板）

> 目标：外包沙盒 = **另一家公司的 AI**（工具面 + 上下文工程面都自成一套），而不是「公司 harness 上抠掉几个工具」。
> 参考：`E-codex-ref.md`（CODEX 源码取证）。

### 4.1 上下文工程面（照 CODEX 的打法）

- **AGENTS 发现/优先级**（Codex：`AGENTS.override.md` > `AGENTS.md` > fallback 候选；从 root（project_root_markers，默认 `.git`）逐层到 cwd，每层取首个命中，逐层串接；`project_doc_max_bytes` 默认 32KiB，超限截断并告警）——外包桌应支持 desk 根 `AGENTS.md`（可 override / fallback）+ desk `.xrk` + 业界家 `~/.agents`；**不**读公司 `~/.xrk` 站立 / 经理账本 / 干员 seat。
- **分层装配**：`user_instructions`（公司级，适用于外包＝可空）→ `thread_instructions` → project doc（desk）→ environment_context（工作路径/权限/沙箱）。我们已有 durable inject（anchor/workspace root 等）+ skill catalog 渐进披露，继续沿用；需要补「字节预算、截断告警、优先级/override」这套的代码。
- **两档 profile 保留**（sandbox-thin / sandbox-zero），但要修掉四处漏：① previewInject 不看 DeployProfile；② host 子会话 inject 落 seat；③ channelIsolated 透传 Settings extras；④ skill 入口不按 catalog 门控。另建议 sandbox-thin 的 home vendors 默认只 `~/.agents`（更像「别家平台」），并把 recipes 排除。
- **skills 渐进披露**：Codex 是 skills 发现/元数据先行、正文按需；我们已有 `skill`/`skill_search` 与 catalog 名册；确保 sandbox 的 `skill.list`/`/skills`/`skill.read` 与 profile 一致。
- **可诊断性**：像 Codex 的「为什么这个工具没挂 / MCP 被禁用原因」那样，可给外包桌/UI 一个「当前生效的 injectProfile / toolSurface / 被裁工具原因」只读视图。

### 4.2 工具面（独立一套「外包通用工具清单」）

- **独立的 outsource 工具目录**（不沿公司 harness preset 全量上挂再事后裁）：白名单式定义外包可用的通用工具：filesystem（read/write/apply/glob/grep/read_image）、shell（bash/pty 等）、web（web_search/fetch、browser?）、media、skills、MCP（本桌 mcp.json）、`desk_self`、thin `subagent`（若 maySpawn）。
- **公司本地化工具一律排除**：`team_*` / `thread_*` / `presence_*` / `propose_skill` / `settings_*` / `workspace_*` / `canvas_*` / `goal_*` / `agent_*` / `session_*` / `a2a_*`（外桥相关是否给由产品定）等。做法：要么在 preset 装配层按 `isOutsourceToolLocale` 不注册，要么建一份独立 outsourced registry/spec 由 Deploy manifest 取；并在测试里断言「外包 session.tools 的 assignLocale 只能是 general」。
- **预设档 = 模板球**：`轻聊`（读/图/网/媒体）、`轻编码`（bash/PTY/skills）、`custom`。把 `seedSurfaces` 真正接进铸造 payload（`tools:{mode:'allow', names:[…]}`）或删掉这套文案；模板的 toolSurface 与 injectProfile 要与文案一致。
- **allow/deny 语义统一**：UI 支持 mode 编辑；保存保留原 mode；allow 名单裁切与 config-mount 保护对齐（不要让 `settings_*` 这类靠 config-mount 混进来）；被丢弃的名字要显式反馈；create/patch/sanitize 同一套 parser。
- **`toolSurfaceProfile.tools` 收敛**：只留一个真源（现在声明与实际 badge 绑定漂移）。
- **穿面（`subagent(channel_id=…)`）**：
  - locale/inject 沿子树传播（或禁止 worn child 再 spawn）；
  - fork/inherit_context 分支补齐 `channel_id/member_id`；
  - `channel_id` 与 `workspace_id/cwd` 互斥；`session.create` 的 `channelWorkspaceId` 复用 `wearableChannelProblem`；
  - patchChannel `invalidate` 要含 worn children；
  - worn child 默认不给 `desk_self`（只读穿面），或只有 manager 态能写；
  - 定位上写清楚：穿面 = 换工具面/上下文（**不**换 cwd/权限）。

### 4.3 隔离 & 安全修补（按 P0→P1）

1. D-01：`createChannel` 的 path 必须限定于 `{XRK_HOME}/channel-sandboxes`（或受信 allowlist）；拒绝 `..`/symlink/XRK_HOME/已有 workspace root。→ 或者干脆不去支持手传 path（默认 mint）。
2. D-02：`createChannel` 命中已存在 path 必须拒绝（不再把其他 kind 改 channel）。
3. D-03：`patchChannel` 对协议/内置 seed（ws_im/ws_a2a/ws_acp/ws_opencode_compat）一律锁死（或白名单字段）。
4. F-01：身份 playbook 上行同步加「归属校验」（只有本 member 的 identity seat 或管理席可写；shell 启发式命中须同 member/受信）。
5. F-02/F-04/F-06/F-05：team_export 目录收敛到 cwd/白名单；pack skills/files 路径收敛 + 限额；agentHomeDir 过 `normalizeMemberId`；`team_remove` 解绑 agent-home。
6. D-06：Face RPC 加管理面鉴权/审计（owner/session 归属）。
7. D-05/P1-17：worn child 的 `desk_self`、穿面降权问题按产品拍板。

### 4.4 UI / 契约

- patchChannel / createChannel 统一校验与错误语义；`patchChannel` 对齐 `workspace-name-conflict`。
- 编辑器状态：字段草稿分离、in-flight 锁、失败回滚；标题 Enter 提交；提高刷新覆盖防护。
- hero 文案由真实 Deploy（injectProfile/surface/title）推导，不再写死；chip title 不覆盖用户命名；轻聊/轻编码模板与 toolSurface/inject 的关系理清楚。
- 未知 injectProfile/toolSurface 显示真值（或明确「未识别」），不要静默回落。
- 默认标题/slug 单一真源（中文本地化，不写死英文）。
- `AddChannelPanel` 与 TeamRoster 新建两条铸造入口能力对齐（昵称/look/surface/inject）。

### 4.5 干员工作区（老板追加；详见 F-agent-home.md）

- P0 F-01（同 P0-3）先做。
- P1：team_export/import 路径边界；`team_remove` 生命周期（unbind home）；member 子会话权限真正代码级继承（不是 preamble 文本）；`agentHomeDir` 规范化。
- P2：agent-home lane/refuse 统一成公共 helper + 清单测试（避免新工具漏拦）；seat inject 来源矩阵集成测试；对 `team_self` 自改做审计/标记。

---

## 5. 建议执行顺序（等拍板）

| 切片 | 内容 | 级别 |
|---|---|---|
| S1 止血 | D-01、D-02、D-03、F-01（+ 回归测试） | P0/P1 |
| S2 外包工具面 | 独立外包工具清单/装配；去掉 settings_*/propose_skill/a2a 泄漏；seedSurfaces 落地；allow/deny 统一 + UI mode | P1 |
| S3 外包上下文 | host 子会话 injectProfile 修正；Settings extras 透传封口；previewInject 走 Deploy；skill 入口门控；CODEX 式 AGENTS 发现/预算；fingerprint 纳入 profile | P1/P2 |
| S4 穿面 & 生命周期 | P1-8/9/10; P1-16/17; 互斥校验; session.create 校验; patchChannel 锁 seed | P1 |
| S5 UI/契约 | C 组 | P1/P2 |
| S6 干员工作区 | F-02..F-06 + 优化项 | P1/P2 |

---

## 6. 待老板拍板的问题

1. 外包桌 `createChannel` 的 `path`：**只许落在 channel-sandboxes 下**（推荐，能堵 D-01），还是保留「手选任意目录」？若要保留，需白名单+禁止敏感路径。
2. 外包工具面是否**完全独立列表**（我推荐）？其中 `a2a_*`、`memory`、`cronjob`、`computer_use` 是否算通用、该不该给外包？
3. `轻聊/轻编码` 预置模板：**让 seedSurfaces 真落地** 还是删掉「读文件/读图/联网」文案？
4. worn child（`subagent(channel_id=…)`）是否保留 `desk_self`、是否要「降权」（换父 cwd 为 desk 目录）？
5. `workspace_previewInject` 是我实测看到的「公司站立漏到 sandbox」，要不要把「预览=Deploy profile」纳入 S3？
6. 本轮只出了诊断 + 方案，**未改任何代码**。要不要按 S1 → S2 → S3 的顺序施工？

---

## 7. 附：证据与产物

- `.tmp/audit-channel/A-tools.md`（工具面/派活/desk_self/穿面 8 条 + 2 观察）
- `.tmp/audit-channel/B-inject.md`（inject/隔离 8 条）
- `.tmp/audit-channel/C-ui.md`（UI/RPC 契约 11 条）
- `.tmp/audit-channel/D-security.md`（安全隔离 8 条）
- `.tmp/audit-channel/E-codex-ref.md`（CODEX 参照 97 行）
- `.tmp/audit-channel/F-agent-home.md`（干员工作区 10 条 + 优化建议）
- 实测：`explore1..5.json`、`session_tools_ws7.json`、`ws4_tools.json`、`preview_inject_ws7.json`、`workspace_list.json`
- 截图：`shot1.png`（首屏）、`addChannel1.png`（添加外包沙盒面板）、`mint1.png`（铸造后 hero 错文案）、`roster1.png`（外包沙盒编辑面板）、`explore5_editor.png` / `explore5_after.png`
- 冒烟 Host：`http://127.0.0.1:17890`（HOME=`~/.xrk-smoke`）；遗留 ws_7「烟测轻聊」+ 会话 `sess_mxu5147t_3c2e7d`；ws_4 已还原。

---

## 8. 概念与命名（执行记录）

- **外包 = 「委托」**：产品概念上，`kind=channel` 的 workspace 是一份**委托**（一个委托桌 = 一个外包沙盒）；经理把任务委派给「别家公司的 AI」= 一份委托。与高级干员的「**公文包**」（agent-member-pack / `team_export`）成对：干员 ↔ 公文包；经理 ↔ 委托。代码里的 `channel` / `channel-sandbox` / `outsource` 是内部槽名；新增 UI 文案继续走 seat title 插值（`{outsource}沙盒`），本轮**未**全面改名（既有中文/日语断言与快捷键文案会大面积 churn，建议单列改名 slice）。
- **三工作区边界**（WorkspaceRegistry `kind` 三值，互斥）：
  - `project` — 普通工作区（代码项目 / 对话 cwd），权限跟随会话，可吃 Settings `permission.extraWritableRoots`；
  - `agent-home` — 干员工作区（每干员一个 home；roster / 公文包 / seat 注入归此面）；
  - `channel` — 委托（外包沙盒）桌：固定 workspace-write 上限 + 委托级白名单（`DeployManifest.extraWritableRoots`，**不**继承公司 Settings）、独立工具面 / inject / skill 面、有 `desk_self`。
- **不串味检查**：
  - 「席位 / seat」是跨面通用抽象（seat titles / seat member），非干员面专有，可保留；
  - `DeployManifest.members`（roster member ids）是显式的「委托可挂干员名单」，本轮未新增新的跨面字段；
  - 新加的 `extraWritableRoots` 只在 channel 面（DeployManifest），与 Settings `permission.extraWritableRoots` 不共键、不互读：host 两套独立 getter（公司走 `readPermissionExtraWritableRoots()`，委托走 `channelDeskWritableRoots(deskId)`）。
- **不冗余检查**：`toolSurface`（预设簇）/ `tools`（allow-deny 细调）/ `injectProfile`（上下文档）/ `extraWritableRoots`（写白名单）各司一职，无重复字段；公司 `permission.extraWritableRoots` 与委托白名单是双概念，文案已写明「不继承」。

---

## 9. 2026-12-19 经理能力矩阵：边界放开（老板拍板）

**拍板口径**：编码经理（harness）/ 向日葵经理（qichuang）都能：建干员工作区、进干员工作区会话、建外包工作区、进外包工作区会话、`subagent` 召唤成员并让其在经理自己的工作区干活。
旧边界（为省上下文设的 lane gate）让用户学习成本 > 节省成本，全部放开。

### 9.1 落地变更

| 项 | 改动 | 文件 |
|---|---|---|
| workspace_session_prompt → agent-home | 删 `fromHome || fromXy` 门（任何有该工具的经理席都能开干员身份会话；homeMemberId 校验保留） | `workspace-orchestrate-tools.ts` |
| workspace_session_prompt → channel | 删 `refuse channel sandbox` 块（session.create 会按 DeployManifest 锁 tool surface） | 同上 |
| channel_create（AI 建外包桌） | 新工具，所有经理席（含 coding）注册：title / toolSurface / injectProfile / hang / bridges / members / tools / extraWritableRoots → `workspace.createChannel` | 同上 |
| qichuang 子代理 | `subagents: {mode:"on"}`、`subagentRouting: true`、`delegation: "proactive"`；描述去掉 "no nested subagents" | `presets-catalog.ts` |
| 「调研」预置球 | CHANNEL_MINT_TEMPLATES 加 `research`（opencode-compat / sandbox-zero / seedSurfaces filesystem+web / gem+lilac）；三语 locale | `ui-workspace/channel-create-presets.ts`、`locales.ts` |
| seedSurfaces 落地 | mint 时（WorkspaceBrowser / TeamRoster）用 `seedToolNamesForMode(template, listSessionTools(sessionId))` → payload `tools {mode:'allow',names}` | `WorkspaceBrowser.tsx`、`TeamRoster.tsx` |

### 9.2 干员 vs 外包（必须拉开的差距）

- 干员工作区 = 团队协作重装：大量本地化工具 + roster/playbook/inject（上下文更重），写作用强；
- 外包沙盒 = 独狼：上下文极轻（sandbox-zero/thin）、独立工具面、无公司 roster/站立注入；不是「干员的低配」，是另一种工种。
- 「调研」= 轻量读文件 + 联网检索，不灌公司站立；与轻聊（sandbox-thin + media/ui）、轻编码（shell）三档真正拉开。

### 9.3 清理（删冗余）

- 删 `channel-create-presets.ts` 的 7 个 @deprecated 别名（ChannelCreateModeId/ChannelCreateMode/CHANNEL_CREATE_MODES/DEFAULT_CHANNEL_CREATE_MODE/ChannelCreatePreset/DEFAULT_CHANNEL_CREATE_PRESET/CHANNEL_CREATE_PRESETS）与 `channelCreateFromPreset()`；测试改用 CHANNEL_MINT_TEMPLATES / DEFAULT_CHANNEL_MINT_TEMPLATE。
- 更新过期注释（coding 经理「list + peer prompt only」→ 新矩阵）；session-tool-copy 文案按新语义重写（沿途修掉 4 条漂移断言）。

### 9.4 会话包诊断（zip sess_mx4bo75w_231ldr）

- 现象：主会话 Overview 委派方栈出现 2 个「经理形象」球；两个子会话自身是被委派方球是默认 blob/cream（无形象干员）。
- 根因：这两次 `subagent` 是匿名 spawn（没传 member_id）→ childLink 无 memberId/appearance。
  - 自身球：`session-status.ts:2197` `companionBallForMember(childLink)` → `DEFAULT_COMPANION_LOOK {blob,cream}`；
  - 父委派方栈：`lookForSourceSession()`（:1158-1200）对匿名 child 走 `memberId = linked || seat.memberId` → resolveChildParentSeat() 兜底 `mem_seed_manager` → 经理种子 look（squircle/slate/visor），与 `resolveDelegatedChildPaint()`（:1634-1658）明说「do NOT invent the parent's paint seat」矛盾。
- 已修（A）：`lookForSourceSession` 匿名 child 不再借 `seat.memberId`（只认 linked memberId / 自有 appearance）→ 父委派方栈不再把匿名子代画成经理皮，两侧统一默认干员球。B/C 未做（B 不推荐，childSeat=agent 冒充经理；C = spawn 传 `member_id` 才有 visible 干员身份）。

### 9.5 已知残余真问题（下一步）

- workspace.delete（channel 桌）：不清理 `channel-deploys/<ws>.json`、`channel-sandboxes/<dir>`、settings `ui-presence.channelLeads.<ws>` —— host 实测三处残留。
- `INJECT_PROFILES` 仍接受 company/seat 给 channel（串味口）；建议 channel_create/patch 收窄为 sandbox-*（UI 已只给两个）。
- `subagent` 描述说 worn child「may desk_self」，但 `channel-desk-tools.ts` 对 worn child 不绑 desk_self（文档/行为冲突）。
- UI：侧栏删除按钮 hover 后仍 `is_visible=false`（host smoke）；`#team-channel-tools-mode` 在 toolNames 为空时静默不保存。
