# Client 插件开发（原生壳扩展）

> **读者**：集成者 · 贡献者

在产品壳上加 UI、改输入框、叠主题 token，走 **XRK Plug** 原生 **`xrk.client`**（`@xrkseek/plug`）。进程工具仍见 [plugin-development.md](./plugin-development.md)。开放面总览见 [open-platform.md](./open-platform.md)；表面分类见 [plugin-surface-map.md](./plugin-surface-map.md)。

## 选型

| 目标 | 选 | 文档 / 金样 |
|------|----|-------------|
| 给模型新工具 | 进程 `kind: tools` | [plugin-development](./plugin-development.md) · `extensions/example-tools` |
| 追加 system 段 | 进程 `kind: prompt` | 同上 |
| 斜杠 / 命令面 | 进程 `kind: commands` | 同上 |
| **改输入框 / 槽位 UI** | **`xrk.client`** | 本文 · `extensions/example-composer-action` |
| **改配色 token** | **`xrk.client` + `ThemeRuntime`** | 本文 · `extensions/example-theme-tokens` |
| **浮动工作台让位** | **`xrk.client` + `ctx.layout`** | 本文 · `extensions/example-workbench-push` · [sidebar-workbench](./sidebar-workbench.md) |
| 接外部 MCP 服务器 | Settings → MCP | [modules/mcp.md](./modules/mcp.md) |
| 装第一方原生（侧栏 / 手机桥 / 向日葵） | **侧栏「插件」** 或 `xrkh plugin add <npm>` | 下文「第一方原生产品插件」 |
| 装社区已有壳包 | `xrkh plugin add <npm>` | [community-plugins](./community-plugins.md) |

**不要**用 `tools` 插件改 UI；**不要**把「读当前模型」做成 Host 私有猜测 API——用会话标准工具包。

## 第一方原生产品插件

下列为本仓 / `@xrkseek` 体系**第一方产品插件**：

| 插件 | 作用 |
|------|------|
| **`xrk-sunflower-free`** | 向日葵免费模型车道（进程插件；Host 内置发现） |
| **`@xrkseek/xrk-phone-bridge`** | 远程 `phone_*` 桥（Host HTTP + client + 技能物化） |
| **`xrkh-better-sidebar`** | 标准浮动工作台（文件 / 预览 / 终端 / git / 浏览器；Host 拥有 `/sidebar/*`） |
| **`xrkh-better-sidebar-plugin-office`** | 侧栏 Office 预览扩展（docx / xlsx / pptx） |

金样（`extensions/example-*`）只教写法；上表是产品面真插件。侧栏契约见 [sidebar-workbench.md](./sidebar-workbench.md)。

### 浮动工作台作者要点

- **底栏高度**：`ctx.layout.reserveBottom(px)`（`0` = 关）。壳写入 `--xrk-layout-inset-bottom` 并戳兼容 `--xrkh-workbench-height`。
- **侧栏宽度**：`ctx.layout.reserveSide(px)`（`0` = 关）。壳戳 `--xrkh-workbench-width` 并对整框 `margin-right` 让位——**不要**假定 Host 自带社区 `layout.css`。
- **底条左右边**：`left: var(--xrk-layout-inset-sidebar)`；`right: calc(var(--xrk-layout-inset-details) + var(--xrkh-workbench-width, 0px))`。勿依赖 `--xrkh-center-*`。
- **手机**：`insets.phone` 时底/侧 push 为 0；概况开时收 FAB / 抽屉。
- **键盘**：宽屏 `--xrk-keyboard-inset = 0`；Flutter 壳自管时 binder 强制 0。
- 推挤地板用 `xrkPlugPushFloor({ shellOccupied: xrkPlugShellOccupied(insets) })`；视口已小于该底则 **push 0（浮层）**。
- 入口：`@xrkseek/plug`（`XRK_PLUG` · `xrkPlugPushFloor`）。金样：`extensions/example-workbench-push`。细节：[sidebar-workbench.md](./sidebar-workbench.md) · [open-platform.md](./open-platform.md)。

## 最小 client 包

```text
my-composer-action/
  package.json          # name · xrk.client · exports["./client"]
  lib/client.js         # window.__ModuleLoader__.load({ id, factory })
```

`package.json` 要点：

```json
{
  "name": "my-composer-action",
  "version": "0.1.0",
  "exports": { "./client": "./lib/client.js" },
  "xrk": {
    "client": {
      "inject": [
        "@xrkseek/client-runtime",
        "@xrkseek/client-ui-conversation",
        "@xrkseek/client-ui-model-selection"
      ],
      "platform": "web"
    }
  }
}
```

`lib/client.js` 用 ModuleLoader 登记工厂；工厂返回 `{ name, inject, apply(ctx) }`。`apply` 里 `ctx.slots.register(...)`。金样：[extensions/example-composer-action](../extensions/example-composer-action/)。

### 安装

```bash
xrkh plugin add ./my-composer-action
```

Client 半部写入 `~/.xrk/plugins/web/`（可用 `XRK_HOME` / `XRK_PLUGINS_DIR`）。**不必**为 client 半部先 `xrkh restart`：若 Host 已在跑，Plugins列表 **安装 / 启停 / 更新 / 重载 / 删除** 会 soft remount 或 soft unload 叠加层；CLI `plugin add` 后也可在同页点「重载」或等 Host reconcile 发 `boot-changed`。

### 作者开发循环（client）

| 步骤 | 做什么 |
|------|--------|
| 1 | 改 `lib/client.js`（或本地包） |
| 2 | Plugins → 该包 **重载**（或再装同一路径）→ soft remount |
| 3 | 槽位 / 主题未亮起 → **硬刷新**一次；停用 / 删除通常 soft unload，失败时再硬刷新（产品仍省略完整 HMR） |
| 4 | 仅进程半部（`tools` / `prompt` / …）改完 → `xrkh restart` 或 Settings 启停触发 Host reconcile |

源码仓快速试跑也可：`XRK_PLUGINS_DIR=./extensions` 起 `web`，仍建议用 Settings 重载验证 soft remount 路径。

## 会话标准工具包（作者真源）

每个 **session 作用域**槽位组件由壳注入同一套 props（与产品内置插件相同），不必 `ctx.inject(['modelDirectories'])`：

| 成员 | 含义 |
|------|------|
| `sessionId` | 当前会话 |
| `useSession` | 会话快照选择器 |
| `useInput` | 输入机状态（含 `draft`） |
| `inputActions` | `setDraft` · `submit` · `addImages` / `removeImage` / `pruneImages` |
| **`useModelSelection`** | 与 composer 模型座位**同一份**目录：`current` · `routable` · `status` · `groups` · `failures` |
| **`modelSelectionActions`** | 与座位同路径的换模面：`available` · `select(selection)` · `reload()` |

典型读法：

```js
const current = props.useModelSelection((s) => s.current);
const draft = props.useInput((s) => s.draft);
props.inputActions.setDraft(nextText);
// 可选：换模（子代理已寻址时 available=false，select 返回 false）
if (props.modelSelectionActions?.available) {
  await props.modelSelectionActions.select({ provider, model });
}
```

`useModelSelection` / `modelSelectionActions` 由 `@xrkseek/client-ui-model-selection` 经 `sessions.provide` 挂上；**不要**再 `inject(['modelDirectories'])` 去猜私有服务。子代理已寻址会话：目录可读展示，换模不可用。

Owner 份额（父级 `renderSlot` 传入）另有 `InputZone`：`{ session, input }`，与标准工具包并存。

槽位注册可声明 `locale: 'my-ns'`，组件会收到标准 `t`；字典用 `ctx.locale.register(ns, { zh, en, … })`。

作者面运行时名：**XRK Plug**（`@xrkseek/plug`）。表面分类见 [plugin-surface-map.md](./plugin-surface-map.md)。

## 常用槽位

| 槽位 | 用途 |
|------|------|
| `shell.overlay` | 全屏叠加（壁纸 / 宠物等；list；默认穿透点击） |
| `conversation.input.left` | 工具行左侧（一行高度） |
| `conversation.input.right` | 发送钮左侧（提示词优化类控件放这里） |
| `conversation.input.dock` | 卡片上方整行（如 Goal） |
| `conversation.composer.dock` | 卡片下方（统计等） |
| `conversation.input.overlay` | 浮层（菜单 / 对话框） |
| `conversation.session.header.actions` | 会话头标题旁按钮（list；负 `order` 留给静态上下文） |
| `conversation.session.header.utilities` | 会话头右侧工具（list） |
| `conversation.input.model` | **具名**模型座位（产品占用；勿抢） |
| `conversation.input.plan` | 具名 plan 座位 |
| `settings.plugin.item` | 插件配置卡行（list） |

完整 SlotMap 以 `packages/client/ui-conversation` 契约为准；未声明槽位 `register` 会失败。

### Header / 窄列自保

`SlotOutlet` 默认仍是 `display: contents`（布局中立地址）。下列座位在宿主侧升为真 flex 盒子，并带 `data-slot-layout="row"|"column"`（见 `web-react` `SLOT_ANCHOR_LAYOUT`）：

| 槽位 | `data-slot-layout` |
|------|-------------------|
| `conversation.session.header.actions` / `.utilities` | `row` |
| `conversation.input.left` / `.right` | `row` |
| `settings.general.item` | `column` |

宿主 CSS 用 `[data-slot-layout='row']` 约束子项（`nowrap` 基线等），**不要**硬编码每个槽位 key。挂在这些座位上的控件仍应自带：

- `flex: none`（或明确的 flex 策略）
- `white-space: nowrap`（中文否则会竖排）
- 一条窄列降级（藏字留图标，或读列宽变量）

列宽 ≠ 视口宽。对话列实时宽写在 **`--dsh-conversation-column-width`**（`ConversationRoot` 发布；侧栏收起会变宽而窗口不变）。

稳定容器名（非 module 全局表 `ui-theme/styles/containers.css`）：

| 属性 | 容器名 |
|------|--------|
| `[data-conversation-header]` | `xrk-conversation-header` |
| `[data-overview-header]` | `xrk-overview-header` |
| `[data-composer-tool-row]` | `xrk-composer-tool-row` |
| `[data-trajectory-table]` | `xrk-trajectory-table` |

`.module.css` 会哈希 `@container` 名字——具名查询请用**非 module** CSS，或直接读列宽变量 / 视口 `@media`。

浮层（菜单 / 弹层）必须 **portal 到 `document.body`** 并用 `position: fixed` + 视口 clamp（产品内 `useAnchoredPosition` / `ModelSelect` / `ContextMeter` 同款）——祖先的 `overflow: hidden` / `clip` 会裁掉绝对定位面板。

壳层 z-index 阶梯（`interaction.css`，勿自造裸数字）：

| Token | 量级 | 用途 |
|-------|------|------|
| `--ds-z-chrome-*` | 2–32 | AppFrame 栏 / 手柄 / 手机抽屉 |
| `--ds-z-column-*` | 5–10 | 对话列内 sticky / composer / 宽度手柄 / turn rail |
| `--ds-z-desktop-chrome` | 55 | Desktop 标题栏 |
| `--ds-z-popover` / `--ds-z-popover-nested` | 100 / 101 | 菜单、卡片、tooltip |
| `--ds-z-boot-chrome` | 110 | 启动 splash 标题栏 |
| `--ds-z-scrim` / `--ds-z-surface` | 1000 / 1100 | 遮罩 / 对话框与 toast |

组件**内部**局部堆叠（同 stacking context 的 0–3）可保留裸数字；跨层浮层与 sticky 必须用上表 token。

键盘 focus 环也只在 `interaction.css`（`--ds-focus-outline-color` / `-width` / `-offset`）：**仅** `:focus-visible`（Tab），鼠标点击不画环。组件 sheet **不要**再写 `outline: none` + 自造 `box-shadow` 光晕；输入框可用 `:focus` 改边框颜色，但别盖掉 outline。

## 侧栏扩展点（第一方）

装了 **`xrkh-better-sidebar`** 后，其它 client 可 `inject: ['betterSidebar']`，调用：

- `ctx.betterSidebar.registerTab(...)` — 新侧栏页
- `ctx.betterSidebar.registerFileViewer(...)` — 文件预览（Office 插件即此路径）

服务只在 **client 半部**；Host 仍拥有 `/sidebar/*`。细节见侧栏包 `docs/external-plugin-guide.md`（包名以 `xrkh-better-sidebar` 为准）。

## 主题 / 美化（原生）

产品主题服务：`ctx.theme`（`@xrkseek/client-ui-theme`）。

- **`overrideTokens(source, tokens)`**：叠一层 `--dsw-alias-*`（每项须同时给 `light` 与 `dark`）。金样：[extensions/example-theme-tokens](../extensions/example-theme-tokens/)。
- **`register(definition)`**：注册可选主题 id（非 `system`）。
- 基表与别名见包 README；滚动条等消费方读同一套 token。

## Settings 配置卡（原生）

要在 **侧栏「插件」 → 插件配置** 挂一张卡，注册 keyed 槽位 `settings.plugin.item`（`key` = 命名空间；可选 `store` / `locale` / `inject`）。产品会在 Host `describe` 后派发全部已注册键。

```js
ctx.slots.inject("settings.plugin.item", () =>
  ctx.slots.register(
    { name: "settings.plugin.item", key: "my-plugin", order: 50, locale: "my-ns" },
    MySettingsCard,
  ),
);
```

第一方参考：`packages/client/ui-plan`（Presence 卡）· [plugin-surface-map.md](./plugin-surface-map.md)。

### 第一方手测清单（client）

装 → 用 → 停用 → 启用 → 重载 → 删除：`xrkh-better-sidebar` · `xrkh-better-sidebar-plugin-office` · `xrk-sunflower-free`（Web + Desktop 各一条）。列表仅在 unload/remount **失败**时标 `needsRestart`。

## 边界

- 禁止依赖 `apps/*` 私有路径；公开面用 `@xrkseek/client-*` · `@xrkseek/xrk-*` · `@xrkseek/plug`。
- 无完整 HMR；Settings 对叠加层 soft remount（装 / 启 / 更 / 重载）与 soft unload（停用 / 删除）。改源码后优先 **重载**；仍不亮或 unload 失败再硬刷新。

## 相关

- [open-platform.md](./open-platform.md) — 开放平台总览（可玩面）  
- [plugin-development.md](./plugin-development.md) — 进程插件  
- [plugin-loader.md](./plugin-loader.md) — discover · `plugin add` · `web/` 叠加  
- [plugin-surface-map.md](./plugin-surface-map.md) — P0–P3 表面  
- [sidebar-workbench.md](./sidebar-workbench.md) — 浮动工作台几何  
- [status.md](./status.md) — 能力诚实  

---

# Client plugin development (native shell)

> **Audience**: Integrators · Contributors

To add UI, composer controls, or theme tokens on the product shell, use a native **`xrk.client`** package under **XRK Plug** (`@xrkseek/plug`). Process tools remain in [plugin-development.md](./plugin-development.md). Open-platform map: [open-platform.md](./open-platform.md). Surface classes: [plugin-surface-map.md](./plugin-surface-map.md).

## Choose a kind

| Goal | Choose | Docs / sample |
|------|--------|---------------|
| Model-callable tool | Process `kind: tools` | [plugin-development](./plugin-development.md) · `extensions/example-tools` |
| Extra system sections | Process `kind: prompt` | Same |
| Slash / command surface | Process `kind: commands` | Same |
| **Composer / slot UI** | **`xrk.client`** | This page · `extensions/example-composer-action` |
| **Palette tokens** | **`xrk.client` + `ThemeRuntime`** | This page · `extensions/example-theme-tokens` |
| **Floating workbench yield** | **`xrk.client` + `ctx.layout`** | This page · `extensions/example-workbench-push` · [sidebar-workbench](./sidebar-workbench.md) |
| External MCP server | Settings → MCP | [modules/mcp.md](./modules/mcp.md) |
| Install first-party native (sidebar / phone bridge / sunflower) | **Plugins** or `xrkh plugin add <npm>` | “First-party native product plugins” below |
| Install an existing community shell package | `xrkh plugin add <npm>` | [community-plugins](./community-plugins.md) |

Do **not** use a `tools` plugin to change UI. Do **not** invent a private Host API to read the selected model — use the session standard kit.

## First-party native product plugins

These are **first-party product plugins** in the XRK / `@xrkseek` line:

| Plugin | Role |
|--------|------|
| **`xrk-sunflower-free`** | Sunflower free LLM lane (process plugin; Host built-in discovery) |
| **`@xrkseek/xrk-phone-bridge`** | Remote `phone_*` bridge (Host HTTP + client + skill materialize) |
| **`xrkh-better-sidebar`** | Standard floating workbench (files / preview / terminal / git / browser; Host owns `/sidebar/*`) |
| **`xrkh-better-sidebar-plugin-office`** | Sidebar Office preview add-on (docx / xlsx / pptx) |

`extensions/example-*` gold samples teach the shape; the table above is product surface. Sidebar contract: [sidebar-workbench.md](./sidebar-workbench.md).

### Floating workbench author notes

- **Bottom height:** `ctx.layout.reserveBottom(px)` (`0` = closed). Shell writes `--xrk-layout-inset-bottom` and stamps compat `--xrkh-workbench-height`.
- **Side width:** `ctx.layout.reserveSide(px)` (`0` = closed). Shell stamps `--xrkh-workbench-width` and yields the whole frame via `margin-right` — do **not** assume a community `layout.css` on Host.
- **Bottom strip edges:** `left: var(--xrk-layout-inset-sidebar)`; `right: calc(var(--xrk-layout-inset-details) + var(--xrkh-workbench-width, 0px))`. Do not require `--xrkh-center-*`.
- **Phone:** when `insets.phone`, bottom/side push are 0; hide FABs / drawers while Overview is open.
- **Keyboard:** wide / desktop keeps `--xrk-keyboard-inset` at 0; Flutter shells force the binder to 0.
- Cap with `xrkPlugPushFloor({ shellOccupied: xrkPlugShellOccupied(insets) })`; if the viewport is already below that floor, **push 0 (float)**.
- Entry: `@xrkseek/plug` (`XRK_PLUG` · `xrkPlugPushFloor`). Gold sample: `extensions/example-workbench-push`. Details: [sidebar-workbench.md](./sidebar-workbench.md) · [open-platform.md](./open-platform.md).

## Minimal client package

```text
my-composer-action/
  package.json          # name · xrk.client · exports["./client"]
  lib/client.js         # window.__ModuleLoader__.load({ id, factory })
```

`package.json` essentials:

```json
{
  "name": "my-composer-action",
  "version": "0.1.0",
  "exports": { "./client": "./lib/client.js" },
  "xrk": {
    "client": {
      "inject": [
        "@xrkseek/client-runtime",
        "@xrkseek/client-ui-conversation",
        "@xrkseek/client-ui-model-selection"
      ],
      "platform": "web"
    }
  }
}
```

`lib/client.js` registers a ModuleLoader factory that returns `{ name, inject, apply(ctx) }`. Inside `apply`, call `ctx.slots.register(...)`. Gold sample: [extensions/example-composer-action](../extensions/example-composer-action/).

### Install

```bash
xrkh plugin add ./my-composer-action
```

The client half lands under `~/.xrk/plugins/web/` (`XRK_HOME` / `XRK_PLUGINS_DIR` may override). You usually **do not** need `xrkh restart` for the client half: with Host already running, Plugins **install / enable / disable / update / reload / delete** soft-remounts or soft-unloads the overlay; after CLI `plugin add`, use **Reload** on that row (or wait for Host `boot-changed`).

### Author loop (client)

| Step | Action |
|------|--------|
| 1 | Edit `lib/client.js` (or your local package) |
| 2 | Plugins → **Reload** that package (or re-add the path) → soft remount |
| 3 | If the slot / theme did not light up → **hard refresh** once; disable / delete usually soft-unload — hard-refresh only on failure (product still omits full HMR) |
| 4 | Process-half only (`tools` / `prompt` / …) → `xrkh restart` or Settings enable/disable for Host reconcile |

Monorepo smoke: `XRK_PLUGINS_DIR=./extensions` + `web` still benefits from Settings Reload to exercise soft remount.

## Session standard kit (author contract)

Every **session-scoped** slot component receives the same props the product plugins use. You do not need `ctx.inject(['modelDirectories'])`:

| Member | Meaning |
|--------|---------|
| `sessionId` | Current session |
| `useSession` | Session snapshot selector |
| `useInput` | Input-machine state (includes `draft`) |
| `inputActions` | `setDraft` · `submit` · `addImages` / `removeImage` / `pruneImages` |
| **`useModelSelection`** | The **same** directory as the composer model seat: `current` · `routable` · `status` · `groups` · `failures` |
| **`modelSelectionActions`** | Same-path write face: `available` · `select(selection)` · `reload()` |

Typical reads:

```js
const current = props.useModelSelection((s) => s.current);
const draft = props.useInput((s) => s.draft);
props.inputActions.setDraft(nextText);
if (props.modelSelectionActions?.available) {
  await props.modelSelectionActions.select({ provider, model });
}
```

`useModelSelection` / `modelSelectionActions` come from `@xrkseek/client-ui-model-selection` via `sessions.provide`. Do **not** inject `ctx.modelDirectories` for ordinary authoring. Addressed subagent sessions: directory may paint; switch stays unavailable.

The owner share from the parent `renderSlot` may also pass `InputZone` (`{ session, input }`) alongside the standard kit.

Slot registration may declare `locale: 'my-ns'` so the entry receives the standard `t` seat; register dictionaries with `ctx.locale.register(ns, { zh, en, … })`.

Author runtime name: **XRK Plug** (`@xrkseek/plug`). Surface map: [plugin-surface-map.md](./plugin-surface-map.md).

## Common slots

| Slot | Use |
|------|-----|
| `shell.overlay` | Full-bleed overlays (wallpaper / pets; list; click-through by default) |
| `conversation.input.left` | Left tool-row (one-row height) |
| `conversation.input.right` | Left of send (prompt-optimizer-style controls) |
| `conversation.input.dock` | Full-width row above the card (e.g. Goal) |
| `conversation.composer.dock` | Band under the card (stats) |
| `conversation.input.overlay` | Floating UI (menus / dialogs) |
| `conversation.session.header.actions` | Buttons beside the session title (list; negative `order` reserved for static context) |
| `conversation.session.header.utilities` | Right-side session utilities (list) |
| `conversation.input.model` | **Named** model seat (product-owned; do not steal) |
| `conversation.input.plan` | Named plan seat |
| `settings.plugin.item` | Plugin settings card row (list) |

The full SlotMap lives in `packages/client/ui-conversation`; registering an undeclared slot fails.

### Header / narrow-column self-defense

`SlotOutlet` defaults to `display: contents` (layout-neutral address). These seats are real flex boxes with `data-slot-layout="row"|"column"` (`web-react` `SLOT_ANCHOR_LAYOUT`):

| Slot | `data-slot-layout` |
|------|-------------------|
| `conversation.session.header.actions` / `.utilities` | `row` |
| `conversation.input.left` / `.right` | `row` |
| `settings.general.item` | `column` |

Host CSS constrains children via `[data-slot-layout='row']` (nowrap baseline, etc.) — **do not** hard-code every slot key. Controls on these seats should still ship:

- `flex: none` (or an explicit flex strategy)
- `white-space: nowrap` (CJK otherwise stacks vertically)
- one narrow-column fallback (icon-only, or read the column-width variable)

Column width ≠ viewport width. The live conversation column is published as **`--dsh-conversation-column-width`** (`ConversationRoot`; collapsing the sidebar widens the column without resizing the window).

Stable container names (non-module sheet `ui-theme/styles/containers.css`):

| Attribute | Name |
|-----------|------|
| `[data-conversation-header]` | `xrk-conversation-header` |
| `[data-overview-header]` | `xrk-overview-header` |
| `[data-composer-tool-row]` | `xrk-composer-tool-row` |
| `[data-trajectory-table]` | `xrk-trajectory-table` |

`.module.css` hashes `@container` names — use **non-module** CSS for named queries, or read the column-width variable / viewport `@media`.

Floating UI (menus / panels) must **portal to `document.body`** with `position: fixed` + viewport clamp (`useAnchoredPosition` / product `ModelSelect` / `ContextMeter`) — ancestor `overflow: hidden` / `clip` crops absolute panels.

Shell z-index ladder (`interaction.css`; do not invent naked integers):

| Token | Magnitude | Use |
|-------|-----------|-----|
| `--ds-z-chrome-*` | 2–32 | AppFrame columns / handles / phone drawer |
| `--ds-z-column-*` | 5–10 | In-column sticky / composer / width handles / turn rail |
| `--ds-z-desktop-chrome` | 55 | Desktop titlebar |
| `--ds-z-popover` / `--ds-z-popover-nested` | 100 / 101 | Menus, cards, tooltips |
| `--ds-z-boot-chrome` | 110 | Splash-time titlebar |
| `--ds-z-scrim` / `--ds-z-surface` | 1000 / 1100 | Scrim / dialogs & toasts |

Local stacking inside one component (0–3 in the same stacking context) may stay naked; cross-layer floats and sticky chrome must use the table above.

Keyboard focus rings also live only in `interaction.css` (`--ds-focus-outline-color` / `-width` / `-offset`): **`:focus-visible` only** (Tab). Do not invent `outline: none` + soft `box-shadow` glows in component sheets; text fields may change `border-color` on `:focus` without killing the outline.

## Sidebar extension points (first-party)

With **`xrkh-better-sidebar`** installed, other clients may `inject: ['betterSidebar']` and call:

- `ctx.betterSidebar.registerTab(...)` — new sidebar page
- `ctx.betterSidebar.registerFileViewer(...)` — file preview (Office uses this)

The service exists on the **client half** only; Host still owns `/sidebar/*`. Details: the sidebar package’s `docs/external-plugin-guide.md` (package id `xrkh-better-sidebar`).

## Theme / styling (native)

Product theme service: `ctx.theme` (`@xrkseek/client-ui-theme`).

- **`overrideTokens(source, tokens)`**: stack `--dsw-alias-*` overrides (each value needs both `light` and `dark`). Sample: [extensions/example-theme-tokens](../extensions/example-theme-tokens/).
- **`register(definition)`**: register an optional theme id (not `system`).
- Base sheets and aliases: package README; scrollbars and other surfaces consume the same tokens.

## Settings config card (native)

To show a card under **Plugins → Configurable**, register the keyed slot `settings.plugin.item` (`key` = namespace; optional `store` / `locale` / `inject`). The product dispatches every registered key after Host `describe`.

```js
ctx.slots.inject("settings.plugin.item", () =>
  ctx.slots.register(
    { name: "settings.plugin.item", key: "my-plugin", order: 50, locale: "my-ns" },
    MySettingsCard,
  ),
);
```

First-party reference: `packages/client/ui-plan` (Presence card) · [plugin-surface-map.md](./plugin-surface-map.md).

### First-party hand-test (client)

Install → use → disable → enable → reload → delete for `xrkh-better-sidebar` · office · `xrk-sunflower-free` (Web + Desktop). Mark `needsRestart` only when unload/remount **fails**.

## Boundaries

- Do not import private `apps/*` paths; use `@xrkseek/client-*` · `@xrkseek/xrk-*` · `@xrkseek/plug`.
- No full HMR; Settings soft-remounts the overlay on install / enable / update / reload and soft-unloads on disable / delete. Prefer **Reload** after source edits; hard-refresh if UI stays dark or unload fails.

## Related

- [open-platform.md](./open-platform.md) — open platform map (play surfaces)  
- [plugin-development.md](./plugin-development.md) — process plugins  
- [plugin-loader.md](./plugin-loader.md) — discover · `plugin add` · `web/` overlay  
- [plugin-surface-map.md](./plugin-surface-map.md) — P0–P3 surfaces  
- [sidebar-workbench.md](./sidebar-workbench.md) — floating workbench geometry  
- [status.md](./status.md) — capability honesty  
