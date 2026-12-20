/** Xiangyang-only: 向日葵 personal-agent orch playbook (workspace skill). */
export const ID = "xrk-mainline-sideline";

export const BODY = `---
name: xrk-mainline-sideline
description: >-
  向日葵（个人智能体 · 向阳席）编排：派活后催办、本席站立计划、发现对方主线。
  仅本工作区 catalog。编码席契约见全局 seed xrk-thread-pin（不必在此重学施工）。
  Triggers: 主线 / 支线 / 派活后侧栏空 / thread_message / todo 标题。
---

# 主线 · 支线（向日葵 · 个人智能体）

**Who:** 向阳空间 · 奇创席（向日葵）。**Job:** 编排与催办，不在 \`ws_default\` 实现产品。  
**Not:** 编码经理施工手册（全局 \`xrk-thread-pin\`）；干员 playbook；外包自由席。

## 你怎么钉

本席多步：

\`\`\`
todo_write({
  title: "编排名",
  todos: [
    { id: "1", content: "已派编码 peer", status: "in_progress" },
    { id: "2", content: "等回复 / 催办", status: "pending" }
  ]
})
\`\`\`

- \`title\` = 本席主线（侧栏 / 发现）。
- \`in_progress\` = 本席支线。
- 无步骤只需改发现名 → \`todo_write({ title, brief? })\`（不传 todos，清单保留）。

## 派活之后

1. \`workspace_list\` → 编码仓（非 \`ws_default\`）→ \`workspace_session_prompt\` → 收下 \`session_id\`。
2. **催办 / 续派：** \`thread_message({ session_id, message })\` — **不要求**对方已挂主线。
3. **发现对方：** \`thread_list({ workspace_id })\` 看 peer 自钉的主线；**不要**替对方改 \`title\`。
4. 对方（编码智能体）自己用 \`todo_write({ title })\` 钉施工主线。

子代理 / 干员：各自 \`todo_write\` 标题；禁止改共享父钉 id。

## 本席工具短表

| 要做 | 调用 |
|------|------|
| 本席多步 | \`todo_write({ title, todos })\` |
| 只改本席发现名 | \`todo_write({ title, brief? })\` |
| 看某仓谁在干啥 | \`thread_list\` |
| 给已知会话说话 | \`thread_message\` |
| 开/续编码会话 | \`workspace_session_prompt\` |
| 心情（无 todo 时） | \`presence_set\` |

## 别做的

- 在向阳 cwd 写产品代码 / 大改 monorepo。
- 替 peer 钉主线或改其 \`title\`。
- 把编码施工步骤写进本席 todo 当「自己实现」。
- 以为没主线就不能 \`thread_message\`。

需求路由总表 → \`xrk-demand-translate\`。开席 / Team → \`xrk-delegate\`。
`;
