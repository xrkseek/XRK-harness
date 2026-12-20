# XRK 品牌美术资产（Plan A）

> **读者**：维护者 · 其它 XRK 项目复用图标时。

单一几何真源：**Plan A** 对称 Bezier 四瓣 + 黄冠 +（季节）帽。  
**禁止**混用 refined 包里的 optical-small 光标（路径以 `M 163.35` 开头，中缝故意加宽）。

## 目录

| 路径 | 用途 |
|------|------|
| `master/logo-mark.svg` | 矢量真源（无限清晰） |
| `master/logo-mark.png` | 4096 透明深瓣（resvg 从矢量渲出） |
| `master/logo-mark-invert.png` | 4096 透明米色瓣（手机 / 深色 UI） |
| `master/logo-plate.png` | 4096 奶油板 + 深瓣（Desktop / 浅色） |
| `export/` | 给其它项目整包拷贝的派生套件 |
| `tools/` | `@resvg/resvg-js` 本地渲图（`node_modules` 不入库） |

## 一键生成

```powershell
# 系统 Node ≥26；首次会 npm install brand/tools
python brand/generate.py
# 只要 master+export，不同步本仓壳：
python brand/generate.py --no-harness
```

会写出：反色 mark、奶油板、favicon / apple-touch / cursor（含 @2x）、Android mipmap 样例，并默认灌进本仓 `apps/web/public` · 官网 · 手机 `res/`。

然后：

```bash
pnpm --filter @xrkseek/harness-desktop prepare:icons
pnpm client:bundle && pnpm web:assemble
```

应用内路径仍须与 `packages/client/ui-primitives/src/brand-mark-paths.tsx` **逐 path** 对齐 `master/logo-mark.svg`。

## 其它项目怎么用

1. 拷贝整个 `brand/`（或至少 `master/` + `export/`）。
2. 浅色窗标 / 网站板 → `logo-plate.png`  
   深色 / 手机启动前景 → `logo-mark-invert.png`（黑底）  
   矢量 / 可换色 → `logo-mark.svg`  
   浏览器光标 → `export/logo-cursor*.svg|png`（不要自己再缩 optical-small）。
3. 换季节：替换 `master/logo-mark.svg`（仍须 Plan A 瓣径）后重跑 `generate.py`。

兼容入口：`apps/web/scripts/sync-brand-plan-a.py` → 转调本脚本。
