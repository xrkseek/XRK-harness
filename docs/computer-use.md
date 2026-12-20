# 桌面 computer-use

> **读者**：集成者 · 贡献者

`@xrkseek/exec-computer-use`：桌面无障碍树 + 键鼠 Provider，与页面级 `browser_*`（`@xrkseek/exec-web`）分开。

Harness 在 Settings **开启**时登记模型工具 `computer_use`；`mode=off` 时**不登记**（保存后 agent 重建热卸载）。

**产品路径**：Settings → Plugins → **Computer use**（Face ns `computer-use`：新 home 默认 **`agent-desktop`**，亦可关 / uia / background）。卡片头开关即时写入（不必展开再点保存）；打开落到 `agent-desktop`（Vercel Labs CLI；**Desktop 安装包**经 Host `node_modules` 同梱；**纯 CLI** 用 `xrkh prepare-tools` 装到 `{XRK_HOME}/tools/`，或 `npm i -g agent-desktop`；可用 `XRK_AGENT_DESKTOP` 覆盖路径）。Background 助手路径经 Credentials `XRK_COMPUTER_USE_BACKGROUND`（不进 settings.yaml）。变更后 Host `invalidateAgents` 热切换。非空 `XRK_COMPUTER_USE` 为 CI 旁路。`xrkh doctor` 会探测 CLI 与系统 Chrome/Edge。

## 缝

| 层 | 内容 |
|----|------|
| Definition | `ComputerUseService`（`capture` · `act` · `listWindows` · 可选 `find`） |
| Provider | `agent-desktop` · `memory` · Windows `uia`（Settings `mode=uia` 或 CI `XRK_COMPUTER_USE=uia`）· `background`（`XRK_COMPUTER_USE=background`，助手未安装则 `unavailable`）；或 Host 注入。同一注册表同时只占一个名字 |
| Consumer | `createComputerUseTools` → `computer_use`。**工具 `action` enum 与系统 guidance 均按 Provider delivery 收窄**：`agent-desktop` 为全量面；`uia` / `background` / `memory` 只挂各自能跑的动作（避免模型把 UIA 上的 launch/overlay 失败写成「空壳」）。环：list_windows → focus_window\|launch → capture\|find → click/type/key/scroll/clipboard_* → 再 capture；`mode=vision|som` 经 `saveScreenshot` 内联图。不登记到 `browser_*` |

## 启用

| 方式 | 效果 |
|------|------|
| Settings `mode=agent-desktop` 或 `XRK_COMPUTER_USE=agent-desktop` | 调用 [agent-desktop](https://github.com/vercel-labs/agent-desktop) CLI（**1.x**，AX + **快照限定 ref** `@<snapshot_id>:eN`；Windows/macOS/Linux）。Host **每个聊天**开独立 CLI session（不同 `--name`；**不开** `session start --cursor` / 默认不开 `--multi-agent`）。演示光标：有可点 AX 时才 `cursor-overlay enable --label xrkh`（约 1.15×）；空洞树（≤2 节点）不启叠层；headed 后仅重绘已亮的层。Windows 上 Host 会把 npm 的 `agent-desktop-win32-*.exe` 物化为同目录 `agent-desktop.exe`（叠层渲染器要求 exe stem 为 `agent-desktop`，否则 `rendered:false`）。状态根钉 `%LOCALAPPDATA%/xrk-harness-agent-desktop`（Windows）或 `$XDG_DATA_HOME/xrk-harness-agent-desktop`（macOS/Linux），显式 `AGENT_DESKTOP_HOME` 仍优先；启动时尽力清 `ProgramData/agent-desktop` 交互租约。组合 `dispose` 会 `close()`（先关 overlay 再 `session end`），避免残留光标层白窗。动作面含 observe / act / windows / notifications / mouse_move|wheel / wait(--event) / overlay；`get`/`is` 走 `--property`，窗口缩放走 `--width/--height`，拖拽走 `--from/--to`。**默认 headless**（叠层跟语义 ref 走；`headed=true` 才动真鼠标）。缺二进制时失败并提示 / `XRK_AGENT_DESKTOP`。勿以管理员身份跑 Cursor / Harness；提权进程会把状态根或租约写成 Administrators 属主，普通完整性级别 Host 随后会失败 |
| `XRK_COMPUTER_USE=1` / `true` / `on` | **软开启**：若 Settings 已选 `agent-desktop`/`uia`/`background` 则跟 Settings；Settings 未开时软默认 **`agent-desktop`**（不再默默落到 UIA）。硬钉 UIA 请写 `XRK_COMPUTER_USE=uia` |
| `XRK_COMPUTER_USE=memory` | 内存假树（CI / 演示） |
| `XRK_COMPUTER_USE=background` | 后台输入。`XRK_COMPUTER_USE_BACKGROUND` 指向已安装助手才真正发送；否则每次调用 `unavailable`。不改 UIA，也不走 `browser_*` |
| `computerUseTools: service` | 注入自定义 Provider |
| Settings `mode=off` 或 `computerUseTools: false` | **不登记**工具（热卸载） |

### 输入契约（产品）

- **元素点击 / set-value / press**：headless（CLI 默认）。Windows 上 **演示光标叠层只跟无头语义 ref 动作走**（`click` / `set_value` / …）；`focus_window`、剪贴板、`headed=true` 会跳过叠层轨迹——要让用户看见光标移动，优先 AX `click`/`set_value`。
- **能力阶梯**（场景无关）：`focus_window`/`launch` → AX 元素 → `find` → clipboard →（**多模态**）vision/som → `headed=true` 坐标（须用户同意）→ 仍不可用则如实说明或 Background。**禁止** bash / PowerShell / `.ps1` / `Add-Type` / `SetForegroundWindow` / `EnumWindows` / `GetWindowRect` / `SetCursorPos` 做桌面控制——窗口与键鼠一律走 `computer_use`。**文本模型**跳过像素路径（vision/som 软降级），见 `<session_capability>` 的 `modality=`。
- **坐标点击 / 物理鼠标**：必须显式 `headed=true`（会移动真实光标）；否则工具拒绝。
- **CJK 文本**：优先 `set_value`；失败再 `clipboard_set` + `key=ctrl+v`（剪贴板路径不带动叠层）。
- **空洞 AX 树**（≤2 且无 button/textbox 等可操作角色，如自定义绘制聊天客户端）：**键盘优先** — `focus_window` → `key` / `clipboard_set`+`ctrl+v` → `return`；`type` 不带 element 时自动粘贴到已聚焦应用。仅在键盘够不着且用户同意时再用 `headed=true` 坐标点击。不要用脚本补窗口焦点或 DPI。
- agent-desktop **1.4.0**：`clipboard_set`/`clipboard_clear` 会改写系统剪贴板，Host 自动带 `--headed`（CLI **不接受** `--app`；无 headed 则 `POLICY_DENIED`，粘贴菜单会一直灰）。`press`/`key` 仍需 `app=` 且进程在前台（**无后台按键路由**）。`click` 可带 `predicate=role:text` 走 CLI `--wait-for`。工具失败带 `tool/result.error.code`（`COMPUTER_USE_*`）；`SESSION_ENDED` 时 Provider 会清会话并重试一次。
- **后台 / 沙箱**：agent-desktop `sandbox` **Windows 尚不可用**（macOS VM）。产品 Settings `mode=background` 是独立助手（`XRK_COMPUTER_USE_BACKGROUND`），不是 CLI sandbox，也不是「虚拟小屏」。
- 不要与同一 Chrome 并行使用 `computer_use` 与 `browser_*`；也不要 shell 出 `agent-desktop` / PowerShell 代控。

Windows UIA 走 Invoke / ValuePattern / SendKeys（`key`）/ ScrollPattern；物理回退需 `headed=true`。`mode=background` 把 `act` 交给 `XRK_COMPUTER_USE_BACKGROUND` 助手；`capture` 仍用 UIA。

`capture` 的 `mode`：`ax`（默认，仅无障碍树）· `vision`（窗口 PNG + AX）· `som`（PNG 上叠加 1-based 元素序号 + AX）。真截图由 Provider 产出；Harness 经 `AttachmentStore.saveImage` 与 `browser_vision` 同缝把图交给多模态模型。无附件仓时若已有 PNG，工具诚实失败。

## 与 browser_* 分工

| 场景 | 工具 |
|------|------|
| HTTP 页面读写 / 点链填表 / 页面截图 | `browser_open` · `browser_snapshot` · `browser_act` · `browser_vision` |
| 本机原生 GUI（无障碍树 + 键鼠） | `computer_use` |

系统提示：`COMPUTER_USE_PROMPT_TEXT` 与 `formatBrowserGuidance` 互相指明边界——网页走 `browser_*`，原生桌面应用才用 `computer_use`；二者不要并行驱动同一浏览器窗口。

---

# Desktop computer-use

> **Audience**: Integrators · Contributors

`@xrkseek/exec-computer-use` provides a desktop accessibility-tree + input Provider, separate from page-level `browser_*` (`@xrkseek/exec-web`).

Harness registers the model tool `computer_use` when Settings has it **on**; `mode=off` **does not register** it (hot unload on the next agent rebuild after save).

**Product path**: Settings → Plugins → **Computer use** (Face ns `computer-use`: new homes default **`agent-desktop`**; also off / uia / background). The Desktop installer ships the CLI under Host `node_modules`; bare CLI installs use `xrkh prepare-tools` (into `{XRK_HOME}/tools/`) or `npm i -g agent-desktop` (`XRK_AGENT_DESKTOP` overrides). Background helper path via Credentials `XRK_COMPUTER_USE_BACKGROUND` (not settings.yaml). After save, Host `invalidateAgents` hot-swaps. Non-empty `XRK_COMPUTER_USE` is the CI bypass. `xrkh doctor` probes the CLI.

## Seams

| Layer | Content |
|-------|---------|
| Definition | `ComputerUseService` (`capture` · `act` · `listWindows` · optional `find`) |
| Provider | `agent-desktop` · `memory` · Windows `uia` (Settings `mode=uia` or CI `XRK_COMPUTER_USE=uia`) · `background` (`XRK_COMPUTER_USE=background`; missing helper returns `unavailable`); or Host inject. The registry holds one name at a time |
| Consumer | `createComputerUseTools` → `computer_use`. **Action enum and system guidance are scoped by Provider delivery**: full surface for `agent-desktop`; narrower for `uia` / `background` / `memory` (so models do not treat UIA refusals as "empty shells"). Loop: list_windows → focus_window\|launch → capture\|find → click/type/key/scroll/clipboard_* → capture again; `mode=vision|som` via `saveScreenshot`. Not registered on `browser_*` |

## Enable

| How | Effect |
|-----|--------|
| Settings `mode=agent-desktop` or `XRK_COMPUTER_USE=agent-desktop` | Shells [agent-desktop](https://github.com/vercel-labs/agent-desktop) (**1.x**, AX + **snapshot-qualified refs** `@<snapshot_id>:eN`; Win/macOS/Linux). Host opens a **per-chat CLI session** (distinct `--name`; **no** `session start --cursor`; no default `--multi-agent`). Presentation cursor turns on only when AX can travel (`cursor-overlay enable --label xrkh`, ~1.15×); hollow trees (≤2 nodes) keep it off; headed ops only re-paint an already-on layer. On Windows the Host materializes npm’s `agent-desktop-win32-*.exe` as sibling `agent-desktop.exe` (the overlay renderer requires exe stem `agent-desktop`, else `rendered:false`). State root is `%LOCALAPPDATA%/xrk-harness-agent-desktop` (Windows) or `$XDG_DATA_HOME/xrk-harness-agent-desktop` (macOS/Linux); explicit `AGENT_DESKTOP_HOME` still wins. Startup best-effort clears the `ProgramData/agent-desktop` interaction lease. Composition `dispose` calls `close()` (disable overlay, then `session end`) so orphan cursor-overlay white windows do not linger. Surface covers observe / act / windows / notifications / mouse_move|wheel / wait(--event) / overlay; `get`/`is` use `--property`, resize uses `--width/--height`, drag uses `--from/--to`. **Headless by default** (overlay follows semantic refs; `headed=true` moves the real mouse). Missing binary fails with install / `XRK_AGENT_DESKTOP`. Do not run Cursor or Harness elevated; an elevated process can leave Administrators-owned state or lease that fails under a medium-IL Host |
| `XRK_COMPUTER_USE=1` / `true` / `on` | Soft enable: follows Settings when `agent-desktop`/`uia`/`background` is set; otherwise soft-defaults to **`agent-desktop`** (not silent UIA). Pin UIA with `XRK_COMPUTER_USE=uia` |
| `XRK_COMPUTER_USE=memory` | In-memory fake tree (CI / demos) |
| `XRK_COMPUTER_USE=background` | Background input. Sends only when `XRK_COMPUTER_USE_BACKGROUND` points at an installed helper; otherwise every call is `unavailable`. Does not replace UIA and does not use `browser_*` |
| `computerUseTools: service` | Inject a custom Provider |
| Settings `mode=off` or `computerUseTools: false` | **Do not register** the tool (hot unload) |

### Input contract

- Element click / set-value / press: headless (CLI default). On Windows the **presentation cursor travels only on headless semantic ref actions** (`click` / `set_value` / …); `focus_window`, clipboard, and `headed=true` skip overlay travel — prefer AX `click`/`set_value` so the user sees the cursor move.
- Escalation: `focus_window`/`launch` → AX → `find` → clipboard → (**multimodal**) vision/som → `headed=true` coordinate (user consent) → hollow/unavailable: report or Background. **Never** bash / PowerShell / `.ps1` / `Add-Type` / `SetForegroundWindow` / `EnumWindows` / `GetWindowRect` / `SetCursorPos` for desktop control — use `computer_use` only. **Text-only** routes skip pixels; see `<session_capability>` `modality=`.
- Coordinate / physical mouse: requires explicit `headed=true` (moves the real cursor); otherwise refused.
- CJK text: prefer `set_value`; on failure `clipboard_set` + `key=ctrl+v` (clipboard path does not move the overlay).
- Hollow AX (≤2 nodes with no actionable roles, e.g. custom-drawn chat clients): **keyboard first** — `focus_window` → `key` (action=`press` aliases to `key`; `key=` aliases `keys=`) / `clipboard_set`+`ctrl+v` → `return`; `type` without an element pastes into the focused app. `headed=true` coordinate click only with user consent after keyboard fails. Do not script window focus or DPI.
- agent-desktop **1.4.0**: `clipboard_set`/`clipboard_clear` rewrite the OS clipboard — Host always passes `--headed` (CLI rejects `--app`; headless → `POLICY_DENIED` and Paste stays grey). `key` needs `app=` and a foreground process (**no background key route**). `click` may pass `predicate=role:text` for CLI `--wait-for`. Failures carry `tool/result.error.code` (`COMPUTER_USE_*`); `SESSION_ENDED` resets the CLI session and retries once.
- **Background / sandbox**: agent-desktop `sandbox` is **not available on Windows** (macOS VM). Product Settings `mode=background` is a separate helper (`XRK_COMPUTER_USE_BACKGROUND`), not CLI sandbox and not a virtual small screen.
- Do not drive the same Chrome with `computer_use` and `browser_*` in parallel; do not shell out to `agent-desktop` / PowerShell.

Windows UIA uses Invoke / ValuePattern / SendKeys (`key`) / ScrollPattern; physical fallback needs `headed=true`. `mode=background` sends `act` to the helper; `capture` stays on UIA.

`capture` `mode`: `ax` (default) · `vision` · `som`. Screenshots go through `AttachmentStore.saveImage` like `browser_vision`. Missing attachment store with PNG fails honestly.

## vs browser_*

| Scenario | Tools |
|----------|-------|
| HTTP page read / link / form / page screenshot | `browser_open` · `browser_snapshot` · `browser_act` · `browser_vision` |
| Native host GUI (accessibility tree + input) | `computer_use` |

System prompts: `COMPUTER_USE_PROMPT_TEXT` and `formatBrowserGuidance` cross-reference the boundary — web pages use `browser_*`; native desktop apps use `computer_use`; do not parallel both on the same browser window.
