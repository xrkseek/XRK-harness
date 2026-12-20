---
name: xrk-local-artifacts
description: >-
  本机产物固定落点、≤5 版本地备份、subst 仅 X:、测试/验收隔离 XRK_HOME。
  打包 Desktop、pnpm release、清理 .release / .desktop-build、手工测 CLI/Desktop 时使用。
---

# 本机产物与验收隔离

规则（自动挂载）：`.cursor/rules/xrk-local-artifacts.mdc`。  
教科书：[docs/publishing.md](../../../docs/publishing.md)「本机产物」· [docs/testing.md](../../../docs/testing.md) §10。  
Desktop 打包 / GitHub Release 上传步骤：`.agents/skills/xrk-desktop-update-feed`。

## 何时用

- `pnpm package:desktop` / `upload:desktop` / `pnpm release` 前后
- `.release` 或 `.desktop-build` 体积膨胀、桌面根目录出现 exe
- 手工验收 CLI / Desktop，且本机已有日用 `xrkh` / `~/.xrk`
- 残留 `subst` 盘符（`subst` 命令有输出）

## 落点（唯一）

| 槽 | 路径 | 语义 |
|----|------|------|
| Desktop 当前包 | `apps/desktop/.desktop-build/targets/win-x64/unsigned-artifacts/` | 覆盖写；内含多版 exe 时靠 prune 裁到 ≤5 |
| 版本目录快照 | `unsigned-artifacts-<ver>/` · `upload-stage-<ver>/` | ≤5 |
| npm | `.release/xrkseek-harness(-cli)-<ver>.tgz` · `harness/` · `harness-cli/` | tgz ≤5；stage 树仅当前 |
| 手测 exe | `.release/desktop/<ver>/` | ≤5 |
| 给朋友 | 用户桌面一份 `xrk-harness-<ver>-win-x64.exe` | Desktop 公开发版后拷；见 `xrk-desktop-update-feed` |
| 开发壳 | `.desktop-build/development/home` | ≠ `~/.xrk` |
| CLI / Host smoke（**唯一手工槽**） | `XRK_HOME=%USERPROFILE%\.xrk-smoke` | 独立会话库；要干净就删重建，勿另开 TEMP 槽 |
| vitest | `mkdtemp` / `withIsolatedXrkHome` | 结束后删除 |

## 手工验收两类

| 类 | home | 做法 |
|----|------|------|
| 示例 Host / Web | `%USERPROFILE%\.xrk-smoke` | 复用同一槽；`web --port 17890`；测完停进程 |
| 示例 Desktop | `.desktop-build/development/home` | 开发投影；勿指到日用 `~/.xrk` |

**禁止**为每次冒烟新建 `%TEMP%\xrk-smoke-*`。日用 `~/.xrk` 默认不动；主人允许才用，且与 smoke 槽互斥（一次一个 Host）。

收尾：停听端口 → 必要时重建 `.xrk-smoke` → `pnpm clean:test-temp`。

## 流程

1. 打包前：优先 `C:\xrk-h`（已有结则直接用）。`subst` 应为空；不得在 `C:\` 建 `xrk-h-upload-*`。
2. 打包 / 上传：按 `xrk-desktop-update-feed`。
3. 手测 exe → `.release/desktop/<ver>/`；另按主人要求拷一份到桌面（仅公开桌面安装包，其它 tarball 仍禁散落桌面）。
4. 收尾：`pnpm prune:local`；若 `.release` 有杂文件再加 `--junk`。
5. 若用了 `subst X:`：结束后 `subst X: /d`，再查 `subst` 无输出。

## 验收 home

| 面 | 做法 |
|----|------|
| vitest | 不得依赖真实 `~/.xrk`；Host 测用 `withIsolatedXrkHome`（测后删） |
| CLI / 示例 Host | **只** `$env:XRK_HOME="$env:USERPROFILE\.xrk-smoke"`；禁 TEMP 并行槽 |
| Desktop 未打包 | 默认 development home |
| Desktop 已安装 | 另开测试用户或征得同意的临时 `XRK_HOME`，勿默动日用家目录 |

## 命令

```bash
pnpm prune:local
pnpm prune:local -- --keep 5 --junk
pnpm clean:desktop
pnpm clean:desktop -- --snapshots   # 连版本目录一并删
pnpm clean:test-temp                # %TEMP%/xrk-* vitest 残留
```
