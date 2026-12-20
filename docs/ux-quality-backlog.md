# 壳 UI/UX 质量积攒清单（活文档）

> **读者**：维护者 · Coding Agent（质量取证；不是终端用户说明书）。
>
> **审计轮次**：2026-12-12（静态核证 + 本轮已修若干）；**示例 Host 真机**仍待对 P0 死面类逐条复现。
>
> **姊妹文**：[perf-ux-audit.md](./perf-ux-audit.md) · [shell-performance.md](./shell-performance.md) · [status.md](./status.md)。

---

## 0. 怎么读

| 标记 | 含义 |
|------|------|
| **verified** | 代码路径已复核，非推测 |
| **fixed** | 本轮或具名版本已修；保留编号防回潮 |
| **hazard** | 复发类契约风险，当前路径可能已缓 |
| **struck** | **误报**（有意 IA / 读错代码）；勿再开 |
| **debt** | 产品取舍型认知债，不是缺陷回归 |
| **P0–P3** | 严重度（仅对 verified / open） |

发版门禁：Chat / 壳 / runtime / 发送路径改动 → 示例 Host 验收（`xrk-release-quality`）。

---

## 1. 产品 IA 与误报（勿再当洞）

### 1.1 Plugins 在侧栏上方，不在齿轮 Settings nav — **有意设计**

- `PluginsHomeButton`（侧栏 compact，新建会话附近）打开 Plugins 全幅面。
- `SettingsRoot`：`HOME_ONLY_SECTIONS = {'plugins'}` 过滤齿轮 rail。
- General「MCP / Shell 在『插件』」= **侧栏「插件」**，不是齿轮里的页。

| ID | 结论 |
|----|------|
| ~~B1~~ | **struck**。最多 G7 文案写成「侧栏 · 插件」。 |

### 1.2 一次性子代理「模型锁」— **误报**

`InputBar.modelSeatLocked` 不含 `oneShot`，但 `ui-model-selection` 对**一切 addressed 子代理**设 `available: false` → 静态 locked chip（`ModelSelect.tsx`），并不能开选择器。Placeholder「锁定模型/权限」与芯片一致。

| ID | 结论 |
|----|------|
| ~~B3~~ | **struck**（模型面）。本轮另修：**语音钮曾误跟 `modelSeatLocked`**，one-shot 下仍可点 → 已改为跟 composer `locked`。 |

### 1.3 其它 struck / 降级

| ID | 原声称 | 结论 |
|----|--------|------|
| ~~A4 作活跃 P0~~ | turn-tail `return null` 冻聊 | **hazard**：现码已 hide-not-null（`turn-tail.ts` ~205–217）；禁止新 Definition 物化后 null |
| ~~A2 作「Chat 必死」~~ | SlotFailureFace 无 Retry | **fixed**（本轮）：失败脸带 Retry + `reviveEntry`；chat keyed 另有 JsonBlock fallback |
| ~~B6 作必修~~ | `openDetails` 空操作 | **debt**：注释写明 Detail 列降级；Status 在 `details` |
| ~~C1 作缺陷~~ | Stop/Send/Queue/Steer 同钮 | **debt**：有意单主钮；可产品拍板再拆视觉 |
| ~~E25 作缺陷~~ | Presence 点一下只 bounce | **debt**：点开概况走顶栏/概况入口；球可拖轨 |
| Hero 一言英文 | 「i18n 洞」 | **struck**：`hero-hitokoto-model.ts` 写明 Always English by product choice |
| ~~D4 Plan 退出英文~~ | 当活跃 P1 i18n | **struck**：产品 `/plan` 已退役（Face 只回迁移提示）；`ui-plan`=Status/概况，PlanChip 是旧 fold 残面 |

### 1.4 已缓解路径（勿重开）

Presence 双挂载（0.8.27–29）；子代理 Send 空白（0.8.22）；短回复 incomplete source（0.8.21）；具名 turn-tail abdicate（0.8.19–20）；U2 链接；U6 Menu 方向键；失败面/Settings redact（气泡仍见 B7）。

---

## 2. 本轮已修（fixed）

| ID | 修了什么 | 落点 |
|----|----------|------|
| **D3** | Skill 行标题硬编码 `"Skill"` → `t('row.title')` | `ui-skill` locales + `SkillRow.tsx` |
| **D5** | 触控无法打开子代理谱系树：coarse 下 click toggle | `SubagentHeaderLineage.tsx` |
| **C2** | 上传未就绪时主钮 hint 用 `file.uploading` | `InputBar.tsx` |
| **C3** | 历史 `openState===error` 增加 Retry → `session.open()` | `ChatView` + `apply` `retryOpen` |
| **E6** | `data-actions-reveal=always` + coarse 全不透明 | `MessageIconActions.module.css` |
| **D\* ja** | Models ja 文案 `\\u2026` 双转义 → 真省略号 | `ui-settings-models/locales.ts` |
| **B3′** | 语音钮跟 composer `locked`（含 one-shot） | `InputBar.tsx` VoiceInputButton |
| **B8** | 内容搜索失败时不再并排「无匹配」空态 | `WorkspaceBrowser` search results |
| **B9** | Fork 失败走 `showActionToast` | `WorkspaceBrowser` `runFork` |
| **B10** | 会话重排失败回滚乐观序 + toast；工作区重排 toast | `WorkspaceBrowser` + `onActionFailed` |
| **B11** | 窄轨始终挂 ConnectionIndicator（重连入口） | `SettingsRoot` |
| **B12** | 审批应答失败 `role=alert` + 重试 | `ApprovalPanel` |
| **B13** | load vs mark 分流文案（`errorKind`） | `ReleaseNotesStore` / `ReleaseNotesButton` |
| **B14** | ModBand press 失败 Toast | `ModBandDock` |
| **A1** | flush rebuild 抛错 → **一次** deferred 重试；粘性洞停转（禁无限环） | `notifier.ts` |
| **A2** | 无 fallback 槽 abdicate → `SlotFailureFace` + **Retry**（`reviveEntry`） | `web-react/scoped-slots` · `ui-slots` · `runtime` |
| **PlanChip 清残** | 卸 `conversation.input.plan` seat / PlanModeControl / Canvas `/plan off`；`hint.plan`→退役文案 | `ui-plan` · `ui-conversation` |

---

## 3. P0 · 仍开（verified / hazard）

| ID | 症状 | 证据 | 状态 |
|----|------|------|------|
| **A3** | 不稳定 uSES `getSnapshot` → #185 → abdicate | `xrk-overview-uses`；0.8.19–22 史 | hazard |
| **A4** | 物化后 `return null` 冻聊契约 | hide-not-null 已缓 | hazard |

**A1**（本轮 fixed）：终态事件抛错后无人再 dirty 时，Notifier 自调度一次 recovery flush；第二次仍失败则放下 `notifyPending`（保留 dirty），后续 `markDirty` 再给新预算。仍无产品错误面——粘性洞需 Host 真机确认表现。

**A2**（本轮 fixed）：干槽失败脸带 Retry；`reviveEntry` 取消 abdicate 后 remount。英文化文案仍可后续本地化（非 P0）。

---

## 4. P1 · 仍开（verified）

| ID | 症状 | 落点 | 状态 |
|----|------|------|------|
| **B2** | Settings 若干控件 `unavailable` → `return null`（消失） | PluginCard / PermissionRow / AgentPresetRow / ModelsSection | verified · 需产品：隐藏 vs 锁定芯片 |
| **B7** | 聊天气泡仍无密钥遮蔽 | `ui-conversation` 0 命中 mask | verified |
| **D1** | Trajectory 大量硬编码英文 | `TrajectoryTable` / Timeline | verified |
| **D2** | Diff/Read 工具条硬编码中文 | `DiffBlock` / `ReadBlock` | verified |
| ~~**D4**~~ | Plan 退出失败硬编码英文 | `PlanModeControl` | **struck**：产品 `/plan` **已退役**（status · Face slash 只回迁移提示、不写 `plan/mode`）。`ui-plan` = Status/概况栏包名，不是计划模式。PlanChip 仅旧日志 fold 可能闪一下，勿当活跃面再修 i18n |
| **D6** | Menu/Markdown 杀 focus-visible 环 | 对应 module.css | verified |
| **D7** | Presence `.stage { overflow:hidden }` 可裁弹跳 | `PresenceBall.module.css` | verified |
| **D8** | 启动语言 splash stamp vs LocaleRuntime provisional 闪一下 | `locale` / `boot-hints` | verified |

---

## 5. P2–P3 · 仍开（抽查 verified；未全量复测）

优先保留证据硬的：

| ID | 症状 | 状态 |
|----|------|------|
| **E1** | 多处 ellipsis 无 `title` | verified 抽样 |
| **E2** | ImageLightbox 失败空白台 | verified |
| **E3** | ProducedFiles「+N more」不可点 | verified |
| **E4** | Open-in-app 无 label → null | verified |
| **E7** | 压缩 disclosure hover 才显 | verified |
| **E8–E9** | 概况缩放 pill / 字号箭头 hover-only | verified |
| **E10** | Overview pending `pointer-events:none` | verified |
| **E20–E24** | Queue 图失败 / 分享静默 / 归档时间 / Unarchive busy / html lang | verified 抽样 |
| **B4–B5** | Agent preset 双家；Plugins 可配置卡无搜 | verified |
| **F1–F5** | Chat 无虚拟化等（见 perf-ux-audit） | open · 大刀 |

未再逐条复测的旧 E/G 条目：保留在 git 历史；追加前须重新 verified，否则标 `待取证`。

---

## 6. 建议下一刀（质量）

1. **i18n**：D1/D2（~~D4 struck~~）；可选本地化 `SlotFailureFace`。  
2. **B7** 气泡 redact（产品开关）。  
3. **B2** Settings unavailable → 锁定芯片 vs 隐藏（产品拍板）。  
4. **F1** 虚拟化（产品接受折叠旧 turn 后再动）。

---

## 7. 积攒规则

1. 先搜本文件；过 §1 struck。  
2. 必须 **路径 + 符号/行**；说不清标 `待取证`，不升 P0。  
3. 「读起来像洞」但代码有意 → **struck** 或 **debt**，写清理由。  
4. Host 钉死后才 `verified`→`fixed`/`closed`。

---

---

> **Audience**: Maintainers · Coding Agents (forensics; not end-user docs).
>
> **Pass**: 2026-12-12 (static verification + several fixes). Host re-prove still needed for P0 freeze classes.

## 0–1. Read + non-bugs

**Plugins belong in the sidebar strip**, not the gear Settings nav — intentional (`PluginsHomeButton`, `HOME_ONLY_SECTIONS`). Do not file as a bug.

**One-shot “unlocked model” was a false positive**: addressed subagents use `available: false` → locked chip. Voice incorrectly followed `modelSeatLocked` (fixed this pass).

Struck/downgraded: A4 as active P0 → hazard; A2 Chat-always-dead → narrowed; B6/C1/E25/hero hitokoto → debt or product choice.

## 2. Fixed this pass

D3 Skill title locale; D5 coarse lineage toggle; C2 upload hint; C3 history Retry; E6 actions-reveal CSS; Models ja `\u2026` escapes; voice follows composer `locked`; B8–B14 silent-failure sweep; A1 one-shot deferred recovery flush; A2 SlotFailureFace Retry + reviveEntry; PlanChip / plan seat / `/plan off` purged.

## 3–5. Still open (verified)

**A3/A4** hazards.

**P1**: B2 silent Settings null; B7 chat secrets; D1/D2/D6–D8 i18n/focus/overflow/locale flash. ~~D4~~ struck — product `/plan` retired.

**P2+**: truncation, lightbox, +N more, hover chrome, F1 virtualization — see Chinese tables.

## 6. Next slices

i18n (D1/D2) → chat redact → B2 unavailable UX → virtualization.
