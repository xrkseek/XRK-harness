# 2026-12-16 · image offload 最老优先（DSH 对齐）

> DSH 参考仓已更新到 `5cbf6b8d61`（`dsh-v0.3.0-rc.2` 一带）。本轮只取证 **请求图预算 / `image/offload`**。

## 场景

长会话大量 `read_image` 后，模型说「图片额度满了」，工具侧实为 `(image omitted…)`。

## DSH（`5cbf6b8d61`）

| 点 | 证据 |
|----|------|
| 最老优先 | `packages/compaction/compaction-image-offload/src/image-offload.ts` · `offloadOldestImages` |
| 架构笔记 | `.agents/notes/implemented/architecture/2026-09-10-image-offload-events.zh.md` |
| 占位带身份 + 回收路径 | `packages/llm/llm/src/content.ts` `offloadedImageText` |
| 触发 | 适配器 `IMAGE_OFFLOAD_REQUIRED` → 插件记事件 → 同一步 retry |
| 增量 | `4b399c39a6..5cbf6b8d61` **无**改「卸谁」策略；仍是最老优先（pi-ai 像素预算另线） |

## 本仓（修前）

| 点 | 证据 |
|----|------|
| **最新优先**（为保 KV 前缀） | `packages/core/session/src/image-offload.ts` `planImageOffloadTargets` |
| 占位无 id | `REQUEST_IMAGE_OFFLOAD_PLACEHOLDER` 泛字符串 |
| wire 安全网其实最老优先 | `offloadRequestImages` 与 durable 规划 **不一致** |

判定：**真缺口 / 自伤 UX**（非账号额度）。卸最新图 → 刚 `read_image` 立刻 omitted → 模型看不见本轮图。

## 本仓（已改）

1. `planImageOffloadTargets` → **最老优先**（与 DSH / wire 安全网一致）。
2. `requestImageOffloadPlaceholder(ref)`：带 `attachmentId` + `read_image` 提示。
3. `docs/session-optimize.md` 记回撤「最新优先」。

## DSH 缓存口径（真 · 取证）

| 会不会砸缓存 | DSH 做法 |
|--------------|----------|
| **对话前缀** | **会** — README：「provider cache reuse ends at the first changed message」 |
| **system / tools 系列锚** | **不会** — `contentGeneration++`；配置未变时只追加 `request/header reason: series`（测例 `image-offload.spec.ts:302`） |
| **提供方 retry 预算** | **不花** — 插件 retry，不写 `llm/retry` |

本仓红线：**只接受**「改早期图槽 → 对话前缀从该消息起 miss」这一条。  
**禁止**为 offload 再 `breakSeriesBaseline` / `breakToolsBaseline` / `forceRequestHeader(reason:change)`（后者还会强制落盘整段 system，比 DSH 的 series 头更重）。

其余砸前缀路径（compact / overflow / 晚 prune rewrite）仍按 `session-optimize.md` 既有诚实重基线，不扩到 offload。

续篇（surface 作用域 / 静默丢弃 / 冗余）：[2026-12-16-image-context-audit.md](./2026-12-16-image-context-audit.md)。
