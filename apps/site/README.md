# XRK Harness 下载页

> **读者**：维护者

Cloudflare **Worker**（不是 Pages 静态站）：`GET /` 渲染产品壳。

| 安装包 | 来源 |
|--------|------|
| Windows x64 | GitHub Release **`xrkseek/XRK-harness`** |
| Android arm64 | GitHub Release **`xrkseek/XRK-harness-mobile`**（`releases.json` 的 `android-arm64` + `githubRepo`） |
| macOS | 页上合并为一条 `xrkh web` 提示（无安装包按钮） |

**中国时区**（或 CF 国家 CN·HK·MO·TW）默认中文页 + 镜像加速（GitHub 直连为第二按钮）；**其它时区**默认英文页 + 原生 GitHub。桌面 **electron-updater** 与官网下载同源：主仓 GitHub Release（`nightly.yml` + exe；国内走 gh-proxy / ghfast 梯子，见 `desktop-update-mirrors.ts`）。手机应用内更新读 mobile 仓 `update.json`，不经本 Worker。旧 `/api/harness/*`（AGT harness-download）已退役 → **410**。

发版后改 [`releases.json`](./releases.json) 的 `version` / `filename`（桌面与手机同号时两边都改），**push 到本仓 `main`** 即可——Worker **跟随 GitHub**（Cloudflare 连仓自动部署），日常发版**不必**本机 `wrangler deploy`。

控制台选 **Workers**，项目名 `xrk-harness`（`wrangler.toml` 的 `name`）；构建根目录 `apps/site`。可选 env：`GITHUB_PROXY_PREFIX`（默认 `https://gh-proxy.com/`）、`OPERATORS_SITE`（干员分享站，默认 `https://xrk-operators.pages.dev`）。
版心与顶栏真源：`public/site-foundation.css`（与 `apps/operators-site/public/site-foundation.css` 同文）；跨站链接触发时带 `theme` + `lang`。

干员分享站是 **另一套** Cloudflare **Pages**（`apps/operators-site`），不经本 Worker。

---

# XRK Harness download page

> **Audience**: Maintainers

Cloudflare **Worker** (not Pages).

| Installer | Source |
|-----------|--------|
| Windows x64 | GitHub Release **`xrkseek/XRK-harness`** |
| Android arm64 | GitHub Release **`xrkseek/XRK-harness-mobile`** (`android-arm64` + `githubRepo` in `releases.json`) |
| macOS | One tip row pointing at `xrkh web` (no installer button) |

**China-ish TZ / CF CN·HK·MO·TW**: Chinese page + mirror primary (GitHub secondary). **Everyone else**: English page + native GitHub. Desktop **electron-updater** shares SoT with the download page: main-repo GitHub Release (`nightly.yml` + exe; CN/SEA use the gh-proxy / ghfast ladder in `desktop-update-mirrors.ts`). The phone App reads `update.json` from the mobile repo — not this Worker. Legacy `/api/harness/*` (AGT harness-download) is retired → **410**.

After a release, bump `version` / `filename` in [`releases.json`](./releases.json) (desktop and phone when they share a number) and **push `main`**. The Worker **tracks this GitHub repo** (Cloudflare connected deploy); day-to-day releases do **not** need a local `wrangler deploy`.

Workers project name `xrk-harness`. Build root `apps/site`. Optional env: `GITHUB_PROXY_PREFIX` (default `https://gh-proxy.com/`), `OPERATORS_SITE` (operators Pages site, default `https://xrk-operators.pages.dev`).
Shared page chrome: `public/site-foundation.css` (keep identical to `apps/operators-site/public/site-foundation.css`); cross-site links carry `theme` + `lang`.

The operators share site is a separate Cloudflare **Pages** app (`apps/operators-site`), not this Worker.
