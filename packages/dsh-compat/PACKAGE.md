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
| `underlying/` | http-json · http-kit · json-store · doc-store · mobile-gate-kit · public-handler — **must not** import `server-http` root |
| `xrk-json-store` · `honest-envelope` · `meta` | Persistence and honest responses |
| `adapter-*` · registry · capability table · matrix | Composition |
| `mobile-access*` · `pocket*` | Mobile-access Host contract (generic) |

## Peer / 注入 / Peers

| 依赖 / Dep | 策略 / Strategy |
|------|------|
| `@xrkseek/server-http`（sidebar · xrk plugin surface · `HostPolicyError`） | dependency |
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
- Mid-session install / uninstall：`syncManagedProcessPlugins` 在 ensure **前**采样是否已装，再 `rewire` / `detach`（PIN · upgrades · IM · wallet ports）；listen-first 表面 post-listen 也会全量 rewire。  
- Desktop **未装**本包：Host `desktop-access-fallback` **fail-closed**（仅本机 / shell mark；header 真源 `@xrkseek/server-http`）；装上并 rewire 后才有临时分享 / LAN·WAN PIN。CLI/web 无本包时不武装 PIN 面（历史开放面）。  
- `extensions/dsh-compat`：本仓维护者入口，**不**自动挂载。  
- 缺失 → 跳过；`xrkh doctor` 查裸解析或 staged 清单（optional-ok）。进程 teardown **不得**再 `tryLoad`（避免半截模块回填进程缓存）。

- After `plugin add`, Host path-imports the staged tree and registers one module instance (no `extensions/` auto-scan, no second `host.mjs` graph).  
- Mid-session install/uninstall samples “had compat” **before** ensure, then rewires or detaches (PIN · upgrades · IM · wallet). Listen-first surfaces also full-rewire after listen.  
- Desktop **without** this package: PIN plane **fail-closed** (local / shell mark only). CLI/web without it keep the historical open surface.  
- Teardown must not `tryLoad` again (would repopulate a process-wide cache after detach).

## 红线 / Hard Rules

- Do not import `apps/`, Face runtime, or per-package forks into `underlying/`.  
- Panel Face (`dynamicCordisRunner/*`) stays in `server-face`.  
- New capabilities extend the capability table plus named modules.  
- Community clients install on the user’s machine; this package only provides the **XRK Host contract**.  
- Product Host must not hard-depend on this package; optional load only.
