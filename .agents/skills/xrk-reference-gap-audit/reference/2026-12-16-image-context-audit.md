# 2026-12-16 · DSH 图/上下文可学点 · 真漏洞 · 冗余

> DSH HEAD：`5cbf6b8d61`。同日总清单（含 Codex `809ed3d5e4`）：[2026-12-16-delta.md](./2026-12-16-delta.md)。  
> 范围：请求图预算、`image/offload`、压缩窗与上下文冗余。  
> 前置清单：[2026-12-16-image-offload-oldest.md](./2026-12-16-image-offload-oldest.md)（最老优先已收）。

## 1. DSH 可学点（证据）

| 点 | DSH 证据 | 本仓对照 | 判定 |
|----|----------|----------|------|
| 最老优先卸图 | `compaction-image-offload/src/image-offload.ts` `offloadOldestImages` | `planImageOffloadTargets` / `offloadRequestImages` | **已收** |
| **只扫当前 surface** | `index.ts:30` `offloadOldestImages(…, agent.session.surface.nodes, …)` | 曾扫全 durable log | **真缺口→已修** |
| 占位带 id + 回收路径 | `llm/src/content.ts` `offloadedImageText` | `requestImageOffloadPlaceholder` | **已收** |
| 触发形态 | 适配器 `IMAGE_OFFLOAD_REQUIRED` + 插件 retry（不花 provider retry） | 主动 `ensureDurableImageOffloads` + wire 安全网 | **形态差异**（本仓无 Cordis 插件缝；结果等价） |
| `maxRequestImages`（默认 50）+ quantum | `llm-pi-ai` `DEFAULT_MAX_REQUEST_IMAGES=50`；`request-images.ts` `requiredImageOffload` | `DEFAULT_MAX_REQUEST_IMAGES=50` + 最老卸（durable/wire）；无 quantum | **已收 count · quantum 未抄** |
| 缓存红线 | README：改早期图 → conversation-prefix 止于该消息；配置不变不砸 tools/series 锚 | 禁 `breakSeriesBaseline` / `forceRequestHeader` for offload | **已收** |
| 新 `read_image` 可再引入同附件 | README：「A new tool read may introduce a new occurrence」 | 同语义 | **定位一致**（非洞） |

## 2. 本仓真漏洞（本轮）

| ID | 洞 | 证据 | 修复 |
|----|----|------|------|
| **G-img-surface** | 压缩后仍按全日志计图字节 → 未上线的 shadowed 图挤占预算 → **误卸窗内仍够 20MiB 的图**；并多写无意义 `image/offload`（额外前缀 miss） | `planImageOffloadTargets` 曾 `for seq=0…`；`deriveMessages` 只投影 `compact.index+1` | 只扫 `latestCompactionIndex+1`；测「shadowed 重、窗内轻 → 目标空」 |
| **G-img-silent** | 适配器静默丢 `offloaded` | 曾在三适配器复制占位逻辑 | **撤回复制**：统一由 `offloadRequestImages` 先落占位；openai-compatible 保留防御投影即可 |
| **G-img-shadow-tool** | 压缩后 `read_image` 图无 id 列表 | `describeShadowedImages` 只扫 `user/message` | 含 `tool/result`；`attachmentId` 去重；短文案 |

## 3. 上下文冗余（非一律修）

| 现象 | 是否冗余 | 说明 |
|------|----------|------|
| 误卸窗内图 + 占位刷屏 | **真冗余（已修根因）** | 来自 G-img-surface |
| `describeShadowedImages` ≤8 唯一 id | **故意（已瘦身）** | 换窗回收索引；含 tool/result；去重；短文案降 token |
| offload 后模型再 `read_image` → 新出现位置 | **故意 / DSH 同款** | 预算再满再卸最老；循环成本在 vision，不是 bug |
| 非 offloaded：`requestImageHandleText` + 像素双段 | **产品约定** | 给模型可寻址 id；非缓存 cliff |
| soft-budget compact 砸 series/tools 锚 | **诚实重基线** | 与 offload 无关；见 `session-optimize` Compact cache 代价 |
| 曾无 `maxRequestImages` | **已收 count 硬顶** | 默认 50；仍可与 soft-budget 叠；quantum 未抄 |

## 4. 不要做

- 为 offload 再 `breakSeriesBaseline` / `breakToolsBaseline` / `forceRequestHeader(change)`
- 把 shadowed 像素重新贴回 wire「保视觉」
- 把账号/官方「额度满」文案当本仓 context bug（已证伪）

## 5. 验收

- `image-offload.test.ts`：surface-scope · oldest-first · shadowed tool/result + id 去重
- 压缩后：窗内图合计 ≤20MiB → `ensureDurableImageOffloads` 返回 false
- Wire 占位：只经 `offloadRequestImages`；适配器不重复投影 offloaded
