# @xrkseek/client-ui-plan

English | [中文](README.zh.md)

Status / Overview / Presence surface plugin. Package id `ui-plan` is **historical** — product `/plan` mode is retired. This package owns the session Status toggle, Presence ball on `conversation.input.dock`, and the details column (subagents · jobs · timeline · cost · channels · todos · Canvas · Office). The node half is an empty apply (roster row).

Old session logs may still fold a `plan` projection for Status cards; Face `/plan` only returns a migration hint and does not write `plan/mode`. There is no composer plan chip and no `/plan off` affordance.

Canvas **Build** steers an implement prompt from the canvas title (does not gate turns or require plan mode).

## Model Experience

None from this package. Status loads via Face unary; todos ride live projections; Office reads `/office` status. Spill rows open via Host `host.openPath`.

## Known Limitations and Deferred Work

- Package name `ui-plan` / locale namespace `plan` stay for compatibility; rename is out of scope.
- Presence ball tap is bounce-only; Overview opens from AppFrame 概况 / desktop Status.
