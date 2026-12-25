# 兼容器发包边界 / Adapter Package Boundary

> **读者 / Audience**：维护者 / Maintainers

**状态 / Status**：**已迁出** — npm 包 **`@xrkseek/dsh-compat@0.9.0+`**（独立 stage/publish；**不**并入 `pnpm release` 主链）。  
原生壳扩展（槽位 · `useModelSelection` · `ThemeRuntime`）**不**经本包；见 [client-plugin-development.md](../../docs/client-plugin-development.md)。

实现位于 [`packages/dsh-compat`](.)；进程入口 [`extensions/dsh-compat`](../../extensions/dsh-compat)。

**用户可选（对标 `xrkh-better-sidebar`）**：`harness-cli` / Desktop / 第一方平台插件 **不**依赖本包。只进设置 → 插件**推荐**；用户 `xrkh plugin add @xrkseek/dsh-compat` 后 Host path-import + register，未装则跳过。

**User-optional (same model as `xrkh-better-sidebar`)**: not a dependency of `harness-cli` / Desktop / first-party plugins. Listed under Settings → Plugins **recommend**; after `xrkh plugin add @xrkseek/dsh-compat`, Host path-imports and registers; skips when missing.

## 自包含 / Self-Contained

| 模块 / Module | 说明 / Notes |
|------|------|
| `underlying/` | http-json · http-kit · json-store · doc-store · public-handler — **must not** import `server-http` root |
| `xrk-json-store` · `honest-envelope` · `meta` | Persistence and honest responses |
| `adapter-*` · registry · capability table · matrix | Composition |
| `pocket*` | Cordis bridge → platform `@xrkseek/server-http` mobile-access（PIN / 分享由 Host 拥有） |

## Peer / 注入 / Peers

| 依赖 / Dep | 策略 / Strategy |
|------|------|
| `@xrkseek/server-http`（sidebar · mobile-access · xrk plugin surface · `HostPolicyError`） | dependency |
| `@xrkseek/server-loader` | `peerDependency` |
| Face bridges（wallet · tokenledger · sidebar） | Host-side injection |
| Face 面板 `dynamicCordisRunner/*` | Stays in `@xrkseek/server-face` |

## 单独 publish / Separate publish

```bash
pnpm release:stage:compat
pnpm release:compat
```

Stage 落点：`.release/dsh-compat` · `.release/xrkseek-dsh-compat-<ver>.tgz`。  
**禁止**并入 `scripts/release.mjs`（harness-cli / sdk）。

## Host 挂载 / Host wiring

- `xrkh plugin add @xrkseek/dsh-compat` 落盘 `{XRK_HOME}/plugins/@xrkseek/dsh-compat`（process · `xrk.plugin.json`），并 stage runtime deps，供 Host **path-import**（产品图无硬依赖）。  
- Host：`tryLoadDshCompat`（裸 import → staged pluginsDir；可选 `XRK_DSH_COMPAT_MONOREPO=1`）→ `ensureDshCompatHostPlugin` **只** `loader.register` 同一模块实例（不扫 `extensions/`、不二次 `load(host.mjs)`）。  
- Mid-session install / uninstall：`syncManagedProcessPlugins` 在 ensure **前**采样是否已装，再 `rewire` / `detach`（community upgrades · wallet ports · pocket）；**不**接管 PIN / Desktop 临时分享。  
- **PIN / 同网门 / Desktop 临时分享**由平台 Host（`@xrkseek/server-http` mobile-access）常驻挂载；**未装**本包也有同能力。本包 `pocket` 仅桥接 Cordis RPC → 平台 API。  
- `extensions/dsh-compat`：本仓维护者入口，**不**自动挂载。  
- 缺失 → 跳过；`xrkh doctor` 查裸解析或 staged 完整性（缺 deps 则失败）。进程 teardown **不得**再 `tryLoad`（避免半截模块回填进程缓存）。

- After `plugin add`, Host path-imports the staged tree and registers one module instance (no `extensions/` auto-scan, no second `host.mjs` graph).  
- Mid-session install/uninstall samples “had compat” **before** ensure, then rewires or detaches community surfaces only.  
- PIN / temporary share always live on the platform Host — optional compat is not required.  
- Teardown must not `tryLoad` again (would repopulate a process-wide cache after detach).

## 红线 / Hard Rules

- Do not import `apps/`, Face runtime, or per-package forks into `underlying/`.  
- Panel Face (`dynamicCordisRunner/*`) stays in `server-face`.  
- New capabilities extend the capability table plus named modules.  
- Community clients install on the user’s machine; this package only provides the **community Host bridge**.  
- Product Host must not hard-depend on this package; optional load only.  
- Do not re-own PIN / LAN share / access gate — those are platform Host contracts.
