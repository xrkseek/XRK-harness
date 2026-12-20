# @xrkseek/client-ui-plan

[English](README.md) | 中文

Status / 概况 / Presence 表面插件。包名 `ui-plan` 是**历史遗留**——产品 `/plan` 模式已退役。本包负责会话 Status 开关、挂在 `conversation.input.dock` 的 Presence 球，以及详情栏（子代理 · 任务 · 时间线 · 费用 · 频道 · todos · Canvas · Office）。node 侧是空 apply（roster 行）。

旧会话日志仍可能折叠 `plan` 投影供 Status 卡片展示；Face `/plan` 只回迁移提示、不写 `plan/mode`。没有 composer 计划徽章，也没有 `/plan off` 控件。

Canvas **Build** 按画布标题发出实现 steer（不闸 turn，不依赖计划模式）。

## 模型体验

本包不注入模型可见内容。Status 走 Face unary；todos 骑 live 投影；Office 读 `/office` status。Spill 行经 Host `host.openPath` 打开。

## 已知限制与延后

- 包名 `ui-plan` / locale 命名空间 `plan` 为兼容保留；重命名不在本切片。
- Presence 球点击仅 bounce；概况从 AppFrame「概况」/ 桌面 Status 打开。
