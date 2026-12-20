---
name: xrk-presence
description: >-
  Overview emotion ball via presence_set. Use when setting mood only, or a
  支线 caption when there is no standing todo. Multi-step 支线 follows
  todo_write in_progress — do not dual-write tips.
---

# presence_set

Tool: **`presence_set`** when on your catalog. Multi-step work: mood may ride on `todo_write` (`emotionId` on the in_progress step); tips come from that step — skip a second `presence_set` tips write.

| Field | Role |
|-------|------|
| **`emotionId`** | Overview ball mood (catalog id) or `"auto"` to clear sticky. |
| **`tips`** | 支线 caption when there is **no** open todo beat. |

**Ball off ≠ tips off** — tips still update sidebar chrome.

```
presence_set({ emotionId: "30" })                 # mood only
presence_set({ emotionId: "35", tips: "等你拍板" }) # no-todo caption
presence_set({ emotionId: "auto" })               # clear sticky mood
```

- tips ≤ ~40 chars preferred (hard cap 200).
- Do not use `38` to decline work.
- Do not spam every sentence.

## Related

- Standing plan / 主线: `todo_write({ title, todos })` — skill `xrk-thread-pin`.
- 装扮: skill `xrk-presence-dressing`.
