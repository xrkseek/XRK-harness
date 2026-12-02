# UX holes backlog（近两会话取证）

> **读者**：维护者 · Coding Agent。不是教科书。

更新日期：2026-12-02

| # | 洞 | 状态 | 落点 |
|---|-----|------|------|
| 1 | 归档卡顿：RPC 等 offload/reclaim/cancel | **已修** | 乐观 UI · persist `flush:true` · 空闲父/子孙 cancel+offload 后台 · force 仍同步 |
| 2 | Desktop 冷启动被日用 `~/.xrk` 拖死 | **底层已修** | defer hydrate · diskGate · list cache 禁落 history |
| 3 | 老板→子代理镜像无「转发」· 误叫醒 | **已修** | `via: parent-inbox` · UI「转发」· 不 idle wake |
| 4 | 侧栏标题闪 `sess_*` / `会话 ·` | **已修** | seed sticky · list `reconcileTitleSticky` · `title:null` 不抹 |
| 5 | 模型列表卡「正在刷新…」 | **已修** | reset 丢弃 hung inflight · `session.models` 12s 超时 → error/Retry |

## 本轮安全底层续修

| 项 | 状态 |
|----|------|
| Face unarchive/pin/unpin + workspace pin 先发帧 + `flush:true` | **已修** |
| client session/workspace pin 乐观 + generation | **已修** |
| 空闲归档父+子孙 cancel 后台；force 同步 | **已修** |
| ModelDirectory hung coalesce + timeout | **已修** |
| `session.list` 已 hydrate 跳过 75ms | **已修** |

## 仍开着（本版不做）

| 优先级 | 问题 |
|--------|------|
| P2 | `sessions.write.lock` 第二实例硬失败 |
| P2 | 壳侧冷启动墙钟（Electron/插件）单独测 |
