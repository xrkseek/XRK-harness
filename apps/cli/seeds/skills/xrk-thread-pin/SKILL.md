---
name: xrk-thread-pin
description: >-
  Company / coding seats: session 主线 + standing plan. Multi-step →
  todo_write({ title, todos }). Discovery via thread_list; mail via
  thread_message. Not the 向阳 orch-only playbook (that is workspace skill
  xrk-mainline-sideline). Triggers: 主线 / 支线 / todo 标题 / 侧栏名 / collab board.
---

# 主线 · 站立计划（公司 · 编码智能体）

**Who:** 编码经理席、其它公司父会话、干员若 catalog 挂到本 skill。  
**Not:** 向日葵编排差量（见向阳工作区 `xrk-mainline-sideline`）；外包席无公司 `thread_*`。

## 语义

| 概念 | 真源 |
|------|------|
| **主线** | 本会话发现名 / 侧栏标题 = `todo_write` 的 `title` |
| **支线** | 当前 `in_progress` 步骤（无 todo 时才用 `presence_set` tips） |
| **步骤** | `todo_write` 的 `todos[]`（turn 尾 standing plan 投影；`<session_lanes>` 只报 chrome） |
| **发现** | 同工作区 `thread_list` / collab board — 各会话自钉，互不改标题 |
| **协作** | `thread_message({ session_id })` — **不要求**先挂主线 |

一会话一条主线。工作区里多会话 = 多条不同主线。

## 起手（编码）

```
todo_write({
  title: "短任务名",
  todos: [
    { id: "1", content: "当前步", status: "in_progress", emotionId?: "30" },
    { id: "2", content: "下一步", status: "pending" }
  ]
})
```

- 同轮结一步 → 标 `completed`，下一项变 `in_progress`。
- 换使命 → 新 `title` + 新清单（sole-owned 钉就地改；fork 共享钉会自动 mint 本席钉）。
- 无步骤（只改发现名）→ `todo_write({ title, brief? })`（不传 todos）。
- 卸钉 → `thread_delete({ id })`（仅 sole-owned）。

## 别做的

- 给别的 `session_id` 钉主线（无此参数；对方自钉）。
- 把主线当进度板 / 一步一钉。
- 有 open todo 时再用 `presence_set` tips 双写支线（心情可走 todo `emotionId`）。
- 以为没主线就不能 `thread_message`。

Mood-only / 无 todo 的 caption → skill `xrk-presence`。委派 → `xrk-delegate`。
