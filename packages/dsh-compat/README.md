# `@xrkseek/dsh-compat` — 社区插件兼容器 / Community Host Adapter

> **读者 / Audience**：终端用户 · 集成者 · 维护者

XRK **自研** Host 侧兼容器：承接社区 `client.js` / 可选 `host.mjs` 的同源 HTTP/RPC，落盘与会话走 `~/.xrk`。

First-party Host-side community adapter for same-origin HTTP/RPC expected by community `client.js` (optional `host.mjs`). Persistence under `~/.xrk`.

## 安装 / Install（用户可选）

与 `xrkh-better-sidebar` 相同：**产品本体不附带**；设置 → 插件推荐一键装，或：

```bash
xrkh plugin add @xrkseek/dsh-compat
```

装完后 Host path-import + register `dsh-compat-host`；未装则社区桥跳过，平台其它能力不受影响。本仓 `extensions/dsh-compat` 仅维护者入口。

Same model as `xrkh-better-sidebar`: **not shipped** with the product core. Install from Settings → Plugins recommend, or `xrkh plugin add`. Host loads the staged package; skip when absent.

| | |
|--|--|
| npm | `@xrkseek/dsh-compat` |
| 插件入口 | `xrk.plugin.json` · `host.mjs`（`kind: host`） |
| 本仓开发入口 | `extensions/dsh-compat`（指向本包） |
| 发包 | `pnpm release:stage:compat` · `pnpm release:compat`（见 [PACKAGE.md](./PACKAGE.md)） |
| 教科书 | [community-plugins.md](../../docs/community-plugins.md) |

**侧栏不在此包。** `/sidebar/*` 由 Host 原生 `createSidebarPublicHandler`（`@xrkseek/server-http/sidebar`）挂载。

**Sidebar is not owned here.** Host mounts `/sidebar/*` via `@xrkseek/server-http/sidebar`.

矩阵真源 / Matrix source：`src/dsh-compat-matrix.ts`。
