# ADR-0012: 外包工作区（channel sandbox）

> **读者**：维护者 · 贡献者

- **Status:** Accepted
- **Date:** 2026-12-09
- **Tags:** workspace, channel, inject, outsource, im

## 背景

产品心智是一家本地「有机公司」：向日葵（个人代表）、编码经理（编码代表）、干员（专业代表）。外平台触达不应再造第四种「干员家」，而应是**可部署沙盒**（编制沙盘）：白名单成员、可声明工具面、可关员工手册、必有桥。

既有 `ws_im` 以 `project` kind 旁路存在；IM 长连接见 [ADR-0006](./0006-im-long-lived-gateway.md)。社区兼容器 `dsh-compat` 提供九路 bridge，但未与 Face 工作区 DeployManifest 绑死。

## 决策

### 三类工作区

| kind | 产品 | Agent 预设 |
|------|------|------------|
| `project` | 向阳 / 编码仓 | 向阳锁奇创；**仅编码仓可换** PI→Harness |
| `agent-home` | 干员家 | 锁名册 `basePreset` |
| `channel` | 外包沙盒（驻外办事处） | 锁 DeployManifest 工具面（种子多为 `im`） |

沙盒 ≠ 干员家：家=一个人；沙盒=一支小队的部署包。

### DeployManifest

落盘 `{XRK_HOME}/channel-deploys/<id>.json`：

- `members[]` — 干员白名单
- `toolSurface` — `im-channel` / `a2a-peer` / `acp-editor` / `opencode-compat` / `custom`
- `injectProfile` — `sandbox-thin` | `sandbox-zero`（寸土寸金；默认不灌全公司章程）
- `bridges[]` — `im-gateway` | `a2a` | `acp` | `none` | `custom`
- `hang` — `sunflower` | `coding` | `both`（**落盘保留**；产品侧栏可见性走 `isProductVisibleChannelRow`，不读 `hang`——未接消费者前勿做 Settings/名册控件）

产品种子：`ws_im` · `ws_a2a` · `ws_acp` · `ws_opencode_compat`（可删可再建）。IM 仍按 ADR-0006 **懒创建**（网关连接时）。

### Binding / Ingress

`{XRK_HOME}/channel-bindings.json`：Account · Binding · SessionRoute。入站 `resolveIngress(accountId, chatKey)`；出站 `touchRoute`。用户自建外包桌固定进侧栏「外包沙盒」分区。

### 诚实连接

`ChannelAdapterPort` 三态：`wired` | `disconnected` | `error`。缺桥禁止假绿。九路 IM 真源仍在 `dsh-compat` + sidecar（ADR-0006）；Face 只消费探测结果。

### InjectProfile（与徽章正交）

徽章管工具；InjectProfile 管手册重量：`company` / `seat` / `sandbox-thin` / `sandbox-zero`。干员与子代理默认 `seat`；沙盒跟 DeployManifest。

### 与 ADR-0006 边界

- **0006**：IM gateway / sidecar / vendor push 协议与 Host HTTP 落点。
- **0012**：Face 工作区 kind、沙盒编制、inject/tools 表面、binding 路由到会话。
- `dsh-compat` 继续兼容器；沙盒把 IM 当种子之一，不把兼容器嵌进内核。

## 后果

- Client / apiproxy `WorkspaceKind` 含 `channel`；上栏可列沙盒，不切第三拖条。
- 编码经理同会话 **escalate-only** 升面；PI standing 大力度 Deferred。
- 干员导出分 `graduate`（干净出师）与 `as-is`。

## 相关

- 教科书：[docs/channel-sandbox.md](../channel-sandbox.md) · [docs/workspace-inject.md](../workspace-inject.md)
- 代码：`packages/server/face/src/channel-*.ts` · `packages/workspace/src/inject-profile.ts`

---

# ADR-0012: Outsource channel sandboxes

> **Audience**: Maintainers · Contributors

- **Status:** Accepted
- **Date:** 2026-12-09
- **Tags:** workspace, channel, inject, outsource, im

## Context

The product is a local “organic company”: Sunflower (personal), coding manager (coding), specialists (agent-homes). External platforms should attach as **deployable sandboxes**, not a fourth agent-home. Legacy `ws_im` lived as a `project` special case. Long-lived IM gateways remain [ADR-0006](./0006-im-long-lived-gateway.md). Community compat `dsh-compat` (optional npm from 0.9) owns the nine-vendor bridge surface but is not glued into Face DeployManifest as a hard product dep.

## Decision

### Three workspace kinds

| kind | Product | Agent preset |
|------|---------|--------------|
| `project` | Xiangyang / coding | Xiangyang locks Qichuang; **coding alone may switch** PI→Harness |
| `agent-home` | Specialist home | Roster `basePreset` locked |
| `channel` | Outsource sandbox (field office) | DeployManifest tool surface locked (seeds often `im`) |

Sandbox ≠ agent-home: home = one person; sandbox = a squad deploy pack.

### DeployManifest

On disk `{XRK_HOME}/channel-deploys/<id>.json`:

- `members[]` — specialist allowlist
- `toolSurface` — `im-channel` / `a2a-peer` / `acp-editor` / `opencode-compat` / `custom`
- `injectProfile` — `sandbox-thin` | `sandbox-zero` (thin standing; default skips full company handbook)
- `bridges[]` — `im-gateway` | `a2a` | `acp` | `none` | `custom`
- `hang` — `sunflower` | `coding` | `both` (**persisted**; product sidebar visibility uses `isProductVisibleChannelRow`, not `hang` — no Settings/roster control until a consumer exists)

Product seeds: `ws_im` · `ws_a2a` · `ws_acp` · `ws_opencode_compat` (deletable / recreatable). IM stays **lazy** per ADR-0006 (on gateway connect). Boot also mints product outsource trio `ws_outsource_*` plus companion coding **default** / 施工员 fixtures (see textbook).

### Binding / ingress

`{XRK_HOME}/channel-bindings.json`: Account · Binding · SessionRoute. Ingress `resolveIngress(accountId, chatKey)`; egress `touchRoute`. User-minted outsource desks stay in the sidebar Outsource section.

### Honest connection

`ChannelAdapterPort` three-state: `wired` | `disconnected` | `error`. No fake-green without a bridge. Nine-route IM SoT remains optional `dsh-compat` + sidecar (ADR-0006); Face only consumes probe results.

### InjectProfile (orthogonal to badge)

Badge owns tools; InjectProfile owns handbook weight: `company` / `seat` / `sandbox-thin` / `sandbox-zero`. Specialists and subagents default `seat`; sandboxes follow DeployManifest.

### Boundary with ADR-0006

- **0006**: IM gateway / sidecar / vendor-push protocol and Host HTTP landing.
- **0012**: Face workspace kind, sandbox seating, inject/tools surface, binding route to sessions.
- `dsh-compat` stays the compat bridge; sandboxes treat IM as one seed, without embedding the bridge in the kernel.

## Consequences

- Client / apiproxy `WorkspaceKind` includes `channel`; header may list sandboxes without a third drag rail.
- Coding manager mid-session **escalate-only**; PI standing uses aggressive Deferred.
- Specialist export splits `graduate` (clean) vs `as-is`.

## Related

- Textbook: [docs/channel-sandbox.md](../channel-sandbox.md) · [docs/workspace-inject.md](../workspace-inject.md)
- Code: `packages/server/face/src/channel-*.ts` · `packages/workspace/src/inject-profile.ts`