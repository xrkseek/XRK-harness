# 发版

> **读者**：维护者

对外发两类产物：

| 包                         | 用途                                             |
| -------------------------- | ------------------------------------------------ |
| **`@xrkseek/harness-cli`** | 含组装好的 `product-web/`；终端用户 `xrkh`       |
| **`@xrkseek/harness`**     | 嵌入式 SDK（`createAgent` 等）；XRK-AGT 等集成方 |

workspace 其余包保持 **`private`**，经 `pnpm deploy` 打进上述两包的 `bundleDependencies`。

版本真源：`apps/cli/package.json` → `version`（SDK stage 会同步 `packages/sdk`）。发行说明：`docs/releases/vX.Y.Z.md`。

## 双通道

| #   | 产物                                                          | 去向               | 用户怎么用                                                    |
| --- | ------------------------------------------------------------- | ------------------ | ------------------------------------------------------------- |
| 1   | npm pack                                                      | **npmjs.org**      | `npm i -g @xrkseek/harness-cli` · `pnpm add @xrkseek/harness` |
| 2   | `xrkseek-harness-cli-<ver>.tgz` · `xrkseek-harness-<ver>.tgz` | GitHub **Release** | 下载离线包 / `pnpm add <tarball-url>`                         |

不发 GitHub Packages。发布页：https://github.com/xrkseek/XRK-harness/releases

## 本机认证

```bash
npm login --registry=https://registry.npmjs.org   # 或 User env NPM_TOKEN
npm whoami
gh auth status

# 账号开启 write 2FA 时：6 位认证器码，或单条 64 字符 recovery code
export NPM_CONFIG_OTP=123456   # PowerShell: $env:NPM_CONFIG_OTP="123456"
```

`pnpm release` 会把 `NPM_CONFIG_OTP` / `NPM_OTP` 传给 `npm publish --otp`。发版脚本**不改写** workspace `package.json`（SDK 版本号除外，与 CLI 对齐）。

## 流水线顺序

1. bump · 发行说明 · `pnpm check` · **commit · push**
2. **先** `pnpm release:stage` · `pnpm release:stage:sdk` → `CI=true pnpm install --frozen-lockfile`
   - 社区兼容器 **另发**：`pnpm release:stage:compat` · `pnpm release:compat`（`@xrkseek/dsh-compat`，**不**并入本步）
3. **`pnpm release`**（GitHub + npmjs）→ 再装回根 `devDeps`
4. **再** `pnpm package:desktop`（`XRK_DESKTOP_PACKAGE=1`；**禁止**与 stage/release 并行）
5. 桌面包完成后 **把 exe + blockmap + nightly.yml（相对文件名）挂到主仓 GitHub Release**（应用内更新与官网下载同源；细节见 skill `xrk-desktop-update-feed`）。**不要**再上 AGT harness-download。然后改 `apps/site/releases.json`（`win-x64`；若同发手机再改 `android-arm64` 的 `version`/`filename`，指向 `XRK-harness-mobile` Release）并 **push main**（下载页 Worker 跟随本仓 GitHub，连仓自动部署）
6. `pnpm prune:local -- --junk`（可选 `pnpm clean:test-temp`）

笔记红线：rule `xrk-release-flow` · skill `xrk-release-chain` · `xrk-desktop-update-feed` · `xrk-local-artifacts` · `xrk-github-npm-net`。

## 命令

```bash
pnpm release:stage                              # CLI → .release/
pnpm release:stage:sdk                          # SDK → .release/harness + tgz
pnpm release                                    # GitHub Release + npmjs（CLI + SDK）
XRK_RELEASE_SKIP_SDK=1 pnpm release             # 仅 CLI
XRK_RELEASE_SKIP_NPM=1 pnpm release             # 仅 GitHub
XRK_RELEASE_SKIP_GH_RELEASE=1 pnpm release      # 仅 npmjs
node scripts/npm-prune-withdrawn.mjs            # 撤中间版（保留当前正式 + 预览末号 0.2.7；去掉 preview tag）
```

## 本机产物（gitignore）

| 用途 | 路径 | 保留 |
|------|------|------|
| npm stage / tarball | `.release/harness` · `.release/harness-cli` · `.release/xrkseek-harness(-cli)-<ver>.tgz` | 每系列 **≤5** 个版本 |
| Desktop 当前包 | `apps/desktop/.desktop-build/targets/win-x64/unsigned-artifacts/` | 覆盖写 |
| Desktop 版本快照 / stage | 同级 `unsigned-artifacts-<ver>/` · `upload-stage-<ver>/` | **≤5** |
| 手测 exe | `.release/desktop/<ver>/` | **≤5**；勿放用户桌面根目录 |
| 开发壳 home | `apps/desktop/.desktop-build/development/home` | 与 `~/.xrk` 隔离 |
| CLI / Host 手工 smoke | `%USERPROFILE%\.xrk-smoke`（`XRK_HOME`） | **唯一**手工槽；勿再开 `%TEMP%\xrk-smoke-*` |

```bash
pnpm prune:local                 # 按上表裁到 ≤5
pnpm prune:local -- --junk       # 另删 .release 一次性日志/脚本
pnpm clean:desktop               # 清当前工作槽（不动版本快照）
pnpm clean:test-temp             # 清 %TEMP%/xrk-*（vitest 残留；不是再建 smoke home）
```

Windows NSIS：仓库路径含非 ASCII 时，固定 `subst X:` → 仓库根，结束后 `subst X: /d`。细节见笔记 skill `xrk-desktop-update-feed`。

## 发版前核对

- [ ] `apps/cli` 版本已 bump；`docs/releases/v…md` 已写
- [ ] 根 **README.md**「现在能用到什么程度」与 FAQ 已与 [status.md](./status.md) 对齐（版本号 · 能跑/未稳）
- [ ] `NPM_TOKEN` / `npm whoami`；`gh auth status`
- [ ] `pnpm check` 绿；status / 契约已同步
- [ ] stage 日志含 `sharp platform packages`；`.release/harness-cli/node_modules/@img/sharp-linux-x64` 存在
- [ ] `.release/harness/dist/index.js` 与 `xrkseek-harness-<ver>.tgz` 存在（未 `SKIP_SDK`）
- [ ] 密钥未进产物 / git
- [ ] Desktop 若本版要上测试源：产物在固定落点；`pnpm prune:local` 已跑

## 版本线

约定：`MAJOR.MINOR.PATCH` 的 **MINOR（第二位）**——**奇数正式**（`0.3.x`）、**偶数预览**（`0.2.x` · `0.4.x`）。**勿**用 PATCH 奇偶判档；正式线补丁顺序递增（`0.3.10` → `0.3.11`）。

**例外**：预览线**收口号**（去掉 `-rc.N` 后缀的那一个）**接管 `@latest`**。`MINOR=4` 线即如此：`rc.1`–`rc.4` 为过程号，**0.4.0** 收口并接管 `@latest`；下一档进 `MINOR=5` 正式线（`0.5.0`）。

| 档                  | 版本       | 用途                                                           |
| ------------------- | ---------- | -------------------------------------------------------------- |
| **当前（@latest）** | **0.9.7** | `0.9.x` 壳剪贴板 · 选区滚动 · 侧栏乐观；`npm i -g @xrkseek/harness-cli@latest` |
| **上一补丁**        | **0.9.0** | `0.9.x` 正式线首发；仍可精确安装 |
| **上一线终点**      | **0.8.29** | `0.8.x` 收官；仍可精确安装 |
| **上一补丁**        | **0.8.28** | `0.8.x` 补丁，仍可精确安装 |
| **上一补丁**        | **0.8.27** | `0.8.x` 补丁，仍可精确安装 |
| **上一补丁**        | **0.8.15** | `0.8.x` 补丁，仍可精确安装 |
| **上一补丁**        | **0.8.14** | `0.8.x` 补丁，仍可精确安装 |
| **上一补丁**        | **0.8.2** | `0.8.x` 补丁，仍可精确安装（**0.8.3** 仅 Desktop / 手机，未发 npm） |
| **上一补丁**        | **0.8.1** | `0.8.x` 补丁，仍可精确安装 |
| **上一补丁**        | **0.8.0** | `0.8.x` 正式线首发，仍可精确安装 |
| **过程号（@rc 留档）** | **0.8.0-rc.2** | `0.8.x` rc；`npm i -g @xrkseek/harness-cli@0.8.0-rc.2` 或 `@rc` |
| **上一正式线**      | **0.7.22** | `0.7.x` 收官补丁，仍可精确安装 |
| **上一预览收官**    | **0.6.23** | `0.6.x` 预览线终点，仍可精确安装 |
| **本线收口号（0.6）** | **0.6.0** | `0.6.x` 预览线收口并曾首次接管 `@latest` |
| **过程号（历史）**  | **0.8.0-rc.1** · **0.7.0-rc.3** · **0.7.0-rc.2** · **0.7.0-rc.1** · **0.6.0-rc.2** | 仅留档 |
| **回退钉**          | **0.3.11** | npm 另留此号供回退                                           |

`0.6.x` 以 **0.6.0** 收口、**0.6.23** 收官；**0.7.0** 正式线首发至 **0.7.22**；**0.8.0** 开 `0.8.x` 至 **0.8.29** 收官；**0.9.0** 开 `0.9.x` 并接管 `@latest`（外包沙盒 · todo 主线 · 冷开 · Plan A · 可选 dsh-compat）。GitHub Release 文稿可保留历史号。

npm **不能**同号重发；改坏包就升修订号。清理用 `npm-prune-withdrawn.mjs`（先 unpublish，Granular token 失败则 deprecate）。deprecate 消息不得含空格 / 未配对引号；清除弃用须传真正的空字符串（脚本经 `npm-cli.js`）。

预发布号（`-rc.N`）由 `release.mjs` 自动附 `--tag`；收口号与正式版无后缀 ⇒ 落 `@latest`。

GitHub Release 公开页保留 **v0.9.7**（当前 `@latest`）、**v0.9.6**、**v0.9.5**、**v0.9.4**、**v0.9.3**、**v0.9.2**、**v0.9.1**、**v0.9.0**、**v0.8.29**（上一线终点）、**v0.8.28**、**v0.8.27**、**v0.8.15**、**v0.8.14**、**v0.8.13**、**v0.8.3**（Desktop / 手机）、**v0.8.2**、**v0.8.0**、**v0.8.0-rc.2** / **v0.8.0-rc.1**（过程号留档）、**v0.7.22** … **v0.7.0**、**v0.7.0-rc.3**、**v0.6.23**（上一预览收官）与 **v0.3.11**（回退钉）；其余历史 Release 可不删。

完整交接：[maintainer](./maintainer.md)。发行说明索引：[releases/](./releases/)。

---

# Publishing

> **Audience**: Maintainers

Two public packages:

| Package                    | Role                                                             |
| -------------------------- | ---------------------------------------------------------------- |
| **`@xrkseek/harness-cli`** | Assembled `product-web/`; end-user `xrkh`                        |
| **`@xrkseek/harness`**     | Embeddable SDK (`createAgent`, …); XRK-AGT and other integrators |

Other workspace packages stay **`private`** and ship via `pnpm deploy` `bundleDependencies`.

Version source of truth: `apps/cli/package.json` → `version` (SDK stage syncs `packages/sdk`). Release notes: `docs/releases/vX.Y.Z.md`.

## Dual channels

| #   | Artifact                                                      | Destination        | How users consume                                             |
| --- | ------------------------------------------------------------- | ------------------ | ------------------------------------------------------------- |
| 1   | npm pack                                                      | **npmjs.org**      | `npm i -g @xrkseek/harness-cli` · `pnpm add @xrkseek/harness` |
| 2   | `xrkseek-harness-cli-<ver>.tgz` · `xrkseek-harness-<ver>.tgz` | GitHub **Release** | Offline tarball / `pnpm add <tarball-url>`                    |

Do not publish to GitHub Packages. Releases: https://github.com/xrkseek/XRK-harness/releases

## Local auth

```bash
npm login --registry=https://registry.npmjs.org   # or User env NPM_TOKEN
npm whoami
gh auth status

# When the account has write 2FA: 6-digit authenticator code, or a single 64-char recovery code
export NPM_CONFIG_OTP=123456   # PowerShell: $env:NPM_CONFIG_OTP="123456"
```

`pnpm release` forwards `NPM_CONFIG_OTP` / `NPM_OTP` to `npm publish --otp`. The release script does **not** rewrite workspace `package.json` (except SDK version aligned to CLI).

## Pipeline order

1. bump · release notes · `pnpm check` · **commit · push**
2. **First** `pnpm release:stage` · `pnpm release:stage:sdk` → `CI=true pnpm install --frozen-lockfile`
   - Community adapter **separate**: `pnpm release:stage:compat` · `pnpm release:compat` (`@xrkseek/dsh-compat`, **not** folded into this step)
3. **`pnpm release`** (GitHub + npmjs) → restore root `devDeps`
4. **Then** `pnpm package:desktop` (`XRK_DESKTOP_PACKAGE=1`; **never** parallel with stage/release)
5. After the desktop build: **attach exe + blockmap + nightly.yml (relative filenames) to the main-repo GitHub Release** (in-app updates and the download page share that SoT; see skill `xrk-desktop-update-feed`). **Do not** upload to AGT harness-download. Then update `apps/site/releases.json` (`win-x64`; also bump `android-arm64` `version`/`filename` when shipping the phone APK from `XRK-harness-mobile`) and **push main** (the download-page Worker tracks this GitHub repo and deploys from the connected build)
6. `pnpm prune:local -- --junk` (optional `pnpm clean:test-temp`)

Agent notes: rule `xrk-release-flow` · skills `xrk-release-chain` · `xrk-desktop-update-feed` · `xrk-local-artifacts` · `xrk-github-npm-net`.

## Commands

```bash
pnpm release:stage                              # CLI → .release/
pnpm release:stage:sdk                          # SDK → .release/harness + tgz
pnpm release                                    # GitHub Release + npmjs (CLI + SDK)
XRK_RELEASE_SKIP_SDK=1 pnpm release             # CLI only
XRK_RELEASE_SKIP_NPM=1 pnpm release             # GitHub only
XRK_RELEASE_SKIP_GH_RELEASE=1 pnpm release      # npmjs only
node scripts/npm-prune-withdrawn.mjs            # deprecate intermediate versions (keep current formal + last preview 0.2.7; drop preview tag)
```

## Local artifacts (gitignored)

| Purpose | Path | Retention |
|---------|------|-----------|
| npm stage / tarball | `.release/harness` · `.release/harness-cli` · `.release/xrkseek-harness(-cli)-<ver>.tgz` | **≤5** versions per series |
| Desktop current build | `apps/desktop/.desktop-build/targets/win-x64/unsigned-artifacts/` | overwrite |
| Desktop version snapshots / stage | sibling `unsigned-artifacts-<ver>/` · `upload-stage-<ver>/` | **≤5** |
| Hand-test exe | `.release/desktop/<ver>/` | **≤5**; do not drop on the user Desktop root |
| Dev shell home | `apps/desktop/.desktop-build/development/home` | isolated from `~/.xrk` |
| CLI / Host manual smoke | `%USERPROFILE%\.xrk-smoke` (`XRK_HOME`) | **sole** manual slot; do not spawn `%TEMP%\xrk-smoke-*` |

```bash
pnpm prune:local                 # enforce ≤5
pnpm prune:local -- --junk       # also delete one-off .release logs/scripts
pnpm clean:desktop               # clear current working slots (keeps version snapshots)
pnpm clean:test-temp             # remove %TEMP%/xrk-* vitest leftovers (not a new smoke home)
```

Windows NSIS: if the repo path is non-ASCII, use a fixed `subst X:` to the repo root and always `subst X: /d` afterward. See skill `xrk-desktop-update-feed`.

## Pre-release checklist

- [ ] `apps/cli` version bumped; `docs/releases/v…md` written
- [ ] Root **README.md** maturity table + FAQ aligned with [status.md](./status.md) (version · Working/Unstable)
- [ ] `NPM_TOKEN` / `npm whoami`; `gh auth status`
- [ ] `pnpm check` green; status / contracts synced
- [ ] stage log includes `sharp platform packages`; `.release/harness-cli/node_modules/@img/sharp-linux-x64` exists
- [ ] `.release/harness/dist/index.js` and `xrkseek-harness-<ver>.tgz` exist (unless `SKIP_SDK`)
- [ ] secrets not in artifacts / git
- [ ] if this Desktop build ships to the test feed: artifacts under the fixed paths; `pnpm prune:local` run

## Version line

Rule: in `MAJOR.MINOR.PATCH`, **MINOR (second component) parity** — **odd = formal** (`0.3.x`), **even = preview** (`0.2.x` · `0.4.x`). **Not** PATCH parity; formal-line patches increment in order (`0.3.10` → `0.3.11`).

**Exception**: the **closing number** of a preview line (the one without a `-rc.N` suffix) **takes over `@latest`**. The `MINOR=4` line works exactly that way: `rc.1`–`rc.4` were process numbers, **0.4.0** closes the line and owns `@latest`; the next line moves to the odd `MINOR=5` formal train (`0.5.0`).

| Line                      | Version    | Use                                                                          |
| ------------------------- | ---------- | ---------------------------------------------------------------------------- |
| **Current (@latest)**     | **0.9.7** | `0.9.x` shell clipboard · selection scroll · sidebar optimism; `npm i -g @xrkseek/harness-cli@latest` |
| **Previous patch**        | **0.9.0** | Opens `0.9.x` formal; still installable by exact version |
| **Prior line end**        | **0.8.29** | End of `0.8.x`; still installable by exact version |
| **Previous patch**        | **0.8.28** | `0.8.x` patch; still installable by exact version |
| **Previous patch**        | **0.8.27** | `0.8.x` patch; still installable by exact version |
| **Previous patch**        | **0.8.15** | `0.8.x` patch; still installable by exact version |
| **Previous patch**        | **0.8.14** | `0.8.x` patch; still installable by exact version |
| **Previous patch**        | **0.8.2** | `0.8.x` patch; still installable by exact pin (**0.8.3** Desktop / phone only — no npm) |
| **Previous patch**        | **0.8.1** | `0.8.x` patch; still installable by exact pin |
| **Previous patch**        | **0.8.0** | Opens `0.8.x` formal; still installable by exact pin |
| **Process (@rc archive)** | **0.8.0-rc.2** | `0.8.x` rc; `npm i -g @xrkseek/harness-cli@0.8.0-rc.2` or `@rc` |
| **Prior formal line**     | **0.7.22** | End of `0.7.x` patches; still installable by exact pin |
| **Prior preview close**   | **0.6.23** | End of `0.6.x` preview; still installable by exact pin |
| **0.6 line closing number** | **0.6.0** | `0.6.x` preview closed here and first took `@latest` |
| **Process numbers (past)**| **0.8.0-rc.1** · **0.7.0-rc.3** · **0.7.0-rc.2** · **0.7.0-rc.1** · **0.6.0-rc.2** | Archive only |
| **Rollback pin**          | **0.3.11** | Only other npm pin kept for rollback                                         |

`0.6.x` took `@latest` at **0.6.0** and closed at **0.6.23**; **0.7.0** opened the formal line through **0.7.22**; **0.8.0** opened `0.8.x` through **0.8.29**; **0.9.0** opens `0.9.x` and owns `@latest` (channel sandboxes · todo 主线 · cold listen · Plan A · optional dsh-compat). GitHub Release notes may retain historical tags.

npm **cannot** republish the same version; bump the patch if a bad pack ships. Clean with `npm-prune-withdrawn.mjs` (unpublish first; deprecate when Granular tokens block). Deprecation messages must not contain spaces / unbalanced quotes; clearing a deprecation requires a real empty string (script uses `npm-cli.js`).

Prereleases (`-rc.N`) get an automatic `--tag` from `release.mjs`; suffix-free versions land on `@latest`.

The GitHub Releases page keeps **v0.9.7** (current `@latest`), **v0.9.6**, **v0.9.5**, **v0.9.4**, **v0.9.3**, **v0.9.2**, **v0.9.1**, **v0.9.0**, **v0.8.29** (prior line end), **v0.8.28**, **v0.8.27**, **v0.8.15**, **v0.8.14**, **v0.8.13**, **v0.8.3** (Desktop / phone), **v0.8.2**, **v0.8.0**, **v0.8.0-rc.2** / **v0.8.0-rc.1** (process archive), **v0.7.22** … **v0.7.0**, **v0.7.0-rc.3**, **v0.6.23** (prior preview close), and **v0.3.11** (rollback pin); other historical Releases need not be deleted.

Full handoff: [maintainer](./maintainer.md). Release notes index: [releases/](./releases/).
