# 通道底层缺陷 · A2A / ACP / IM（2026-12-16）

> **读者**：维护者 · Coding Agent  
> 范围：本仓入站 / 出站 / 外包桌 / 诚实矩阵 — **真漏洞与产品洞**，不是「还没抄 Hermes SSE」愿望单。  
> 参考仓当日 tip：DSH `5cbf6b8d61` · Codex `809ed3d5e4`（`0 0`，本轮 fetch 无前进）。

判定：

| 标签 | 含义 |
|------|------|
| **真漏洞** | 安全 / 多租户 / 会话落点错误；应修 |
| **产品洞** | 能跑但桌/桥/工具面断链；用户会踩 |
| **已诚实缺口** | status/docs 已写未做；勿当新洞 |
| **形态** | 故意薄 / 分职；不是缺陷 |

---

## 1. A2A

### CH-A1 · 入站会话不进 `ws_a2a` — **已修（2026-12-16）**

| | |
|--|--|
| **修法** | `ensureA2aWorkspace` + `session.create`/`attachSession` → `A2A_WORKSPACE_ID` + seed preset；与 `ws_im` 分席 |
| **验收** | 入站会话 membership = `ws_a2a`（a2a-peer），不是编码桌 / 不是 `ws_im` |

### CH-A2 · `contextId` 无 peer 命名空间 — **已修（默认）**

| | |
|--|--|
| **修法** | 默认 `a2a-<peer>-<contextId>`；钉死 session 仍为显式单租户（Settings 文案已改） |
| **仍软** | 钉死 pin 时跨 peer 共用 |

### CH-A3 · `tasks/*` 内存 + peer ACL（ACL 已修 · 持久化仍缺口）

| | |
|--|--|
| **证据** | `packages/a2a/src/task-store.ts` 进程内 Map；`handleTasksGet|List|Cancel` 现按 `auth.peer` 过滤（异 peer → 同「not found」） |
| **status** | `docs/status.md` 已写内存 TaskStore、无 SSE/push |
| **对话 JSONL** | `persistMessage` 可落盘；**任务句柄**重启即失 |
| **已做** | get/list/cancel peer ACL |
| **仍软** | 持久 TaskStore 另票 |

### CH-A4 · 出站工具在 harness 编码席，不在 `a2a-peer` 桌（形态 · 易踩）

| | |
|--|--|
| **证据** | `presets/harness/preset.ts` 默认 `createA2aTools()`；`tool-surface-profile.ts` `a2a-peer` = office-only + `preferPreset: "im"`，**无** `a2a_*` |
| **docs** | `channel-sandbox.md`：Shell 徽章也不挂 A2A 工具 |
| **判定** | **形态**（出站在公司编码席）；但侧栏「A2A 互联」坐上去不能 `a2a_call` → 产品易踩 |
| **建议** | 要么桌面挂薄 `a2a_*`，要么 UI/注入明示「出站去编码席」 |

### CH-A5 · AdapterPort `a2a` 永不翻绿（产品洞）

| | |
|--|--|
| **证据** | `channel-adapter-port.ts` 种子 `a2a`=`disconnected`；全仓 **零** Host 调用 `port.report({ id: "a2a", …})`（仅测里用 matrix） |
| **后果** | 入站已开、Agent Card 可打，侧栏桥仍灰 |
| **建议** | Host 启 A2A inbound 成功时 `report({ id:"a2a", state:"wired" })`；关时 disconnected |

### CH-A6 · 入站 framing / loopback / rate（假差距）

`wrapA2aInboundText` · 无 token 仅直连 loopback · share 头禁免票 · peer rate — **已扎实**；勿再开「缺注入防护」票。

SSE / push / `message/stream` — **已诚实缺口**（status）。

---

## 2. ACP

### CH-P1 · `xrkh acp` 内存店 + `loadSession:true`（已诚实缺口 · 协议易踩）

| | |
|--|--|
| **证据** | `apps/cli/src/commands/acp.ts`：`createMemorySessionStore()`；`acp-server.ts` `initialize` 广告 `loadSession: true`；`session/load` 只查进程内 `Map` |
| **docs** | `docs/acp.md` 已写「本进程仍持有」 |
| **后果** | 编辑器冷启再 `session/load` 必败；与 external-agent **client** 侧 sidecar 不对称 |
| **建议** | 广告改诚实（或 durable store + 用 ACP `sessionId` 作 harness `sessionId`）；冷恢复另票 |

### CH-P2 · ACP wire id ≠ harness session id（产品洞）

| | |
|--|--|
| **证据** | `session/new` → `acp_<uuid>`；`createAgent()` **不**传该 id → composition 自 mint 另一 session |
| **后果** | 即使改成磁盘 store，按 ACP id load 仍对不上事件流 |
| **建议** | `createHarnessComposition({ sessionId: acpWireId, sessionStore: durable })` |

### CH-P3 · `ws_acp` 无 Face 入站管道（形态）

| | |
|--|--|
| **事实** | `xrkh acp` = 独立 stdio 进程；Face `ws_acp` = 工具面种子（`acp-editor`：bash/skill/lsp/office） |
| **判定** | **形态**（编辑器 spawn ≠ Host channel admit）；勿当成「ACP 桌坏了」 |
| **洞** | AdapterPort `acp` 同样永不 `report` → 桥永灰（同 CH-A5） |

### CH-P4 · `authenticate` 空成功（形态 · stdio）

本地 spawn 合理；若有人把 stdio 桥到 TCP **无**外层鉴权 → fail-open。不在默认产品面；笔记即可。

Fork / image prompt — **已诚实缺口**（acp.md）。

---

## 3. IM

### CH-I1 · 入站无 untrusted framing — **已修（2026-12-16）**

| | |
|--|--|
| **修法** | Host `im-inbound-frame.ts`（**不**进 `@xrkseek/a2a`）→ `wrapImInboundText`；仅 `ws_im` admit 使用 |
| **分席** | IM / A2A framing 分模块；外包桌不串包 |

### CH-I2 / CH-X1 · AdapterPort 诚实矩阵 — **部分已修**

| | |
|--|--|
| **修法** | `reportChannelBridge`；A2A inbound on/off → `a2a`；IM admit hook 装/卸 → `im-gateway` |
| **仍缺** | 九厂 vendor probe 矩阵仍未 Host 接线；`acp` 仍种子灰（stdio 非 Face 桥） |

### CH-I3 · 出站仅 `im_send`（形态 · 易踩）

admit **不**自动回推 IM；模型忘调 `im_send` → 用户侧静音。docs/注释已写。产品可加「超时未 send 提醒」另票。

### CH-I4 · discover 桩 / 无 dsh-compat（已诚实缺口）

缺 `@xrkseek/dsh-compat` → admit 抛错；九厂矩阵靠社区包。status 诚实。

### CH-I5 · binding / chatKey（假差距）

`dsh.bindImSession` + `im_send` lookupBinding — 会话亲和已有；勿再开「IM 无 binding」票。

---

## 4. 跨切 · 外包桌

| ID | 洞 | 判定 |
|----|----|------|
| **CH-X1** | `a2a`/`acp`/`im-gateway` AdapterPort 无生产 `report` | **产品洞**（诚实矩阵空转） |
| **CH-X2** | A2A 入站不绑 `ws_a2a`；ACP stdio 不绑 `ws_acp` | A2A=真洞；ACP=形态 |
| **CH-X3** | 三桌工具面与活桥能力不对齐（A2A 无 `a2a_*`；ACP 桌≠stdio server） | 产品说明 / 或补挂 |

---

## 5. 建议下一刀（通道）

1. **CH-A1** A2A admit → `ws_a2a`（与 IM 同构）  
2. **CH-I1** IM inbound untrusted wrap  
3. **CH-A2** session 键含 peer（多租户）  
4. **CH-X1 / A5** Host 接线 AdapterPort report（im + a2a + acp）  
5. **CH-P1/P2** ACP durable id 对齐（编辑器冷恢复需要时）  

**不要做**：为对齐 Hermes 先上 SSE/push；删掉 `ws_acp`「只留 A2A」；把 A2A 出站工具从 harness 撕掉却不给桌面替代。

---

## 6. 验收（本轮审计）

- [x] 参考仓再 fetch：DSH/Codex 仍 `0 0`  
- [x] 每条带本仓 path 证据  
- [x] 分真漏洞 / 产品洞 / 已诚实 / 形态  
- [ ] 修码另开切片（本文件只取证）
