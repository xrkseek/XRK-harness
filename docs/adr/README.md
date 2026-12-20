# 架构决策记录

> **读者**：维护者 · 贡献者（重大决策）

| ID | 标题 | 状态 |
|----|------|------|
| [0001](./0001-typescript-only-host.md) | TypeScript-only host | Accepted |
| [0002](./0002-no-embed-upstream.md) | 内核边界 | Accepted |
| [0003](./0003-session-long-loop-short.md) | Session 长寿 · Loop 短寿 | Accepted |
| [0004](./0004-no-effect-runtime.md) | 无代数效应运行时内核 | Accepted |
| [0005](./0005-compose-leaf.md) | `@xrkseek/compose` 叶包 | Accepted |
| [0006](./0006-im-long-lived-gateway.md) | IM 长连接网关 | Accepted |
| [0007](./0007-taskflow-external-runtime.md) | 任务流外部运行时 | Accepted |
| [0008](./0008-desktop-shell-private-host.md) | Desktop 壳与私有 Host | Proposed |
| [0009](./0009-session-format-v3-vs-sqlite-schema-v3.md) | Session Format V3 ≠ SQLite schema v3 | Accepted |
| — | *0010 空缺（未曾存在，编号保留）* | — |
| [0011](./0011-tool-output-spill.md) | 子代理答案封顶 —— 落盘不截杀 | Accepted |
| [0012](./0012-channel-sandbox-workspaces.md) | 外包工作区（channel sandbox） | Accepted |

产品入口：[docs/README.md](../README.md) · [status.md](../status.md)。

---

# Architecture Decision Records

> **Audience**: Maintainers · Contributors (major decisions)

| ID | Title | Status |
|----|-------|--------|
| [0001](./0001-typescript-only-host.md) | TypeScript-only host | Accepted |
| [0002](./0002-no-embed-upstream.md) | Kernel boundary | Accepted |
| [0003](./0003-session-long-loop-short.md) | Session long-lived · Loop short-lived | Accepted |
| [0004](./0004-no-effect-runtime.md) | No algebraic-effect runtime in the kernel | Accepted |
| [0005](./0005-compose-leaf.md) | `@xrkseek/compose` leaf package | Accepted |
| [0006](./0006-im-long-lived-gateway.md) | IM long-lived gateway | Accepted |
| [0007](./0007-taskflow-external-runtime.md) | Task flow external runtime | Accepted |
| [0008](./0008-desktop-shell-private-host.md) | Desktop shell and private Host | Proposed |
| [0009](./0009-session-format-v3-vs-sqlite-schema-v3.md) | Session Format V3 ≠ SQLite schema v3 | Accepted |
| — | *0010 vacant (never existed; number reserved)* | — |
| [0011](./0011-tool-output-spill.md) | Child-answer bound — spill, don't kill | Accepted |
| [0012](./0012-channel-sandbox-workspaces.md) | Channel sandbox workspaces | Accepted |

Product entry: [docs/README.md](../README.md) · [status.md](../status.md).
