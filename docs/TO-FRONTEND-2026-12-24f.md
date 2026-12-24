# TO-FRONTEND 2026-12-24f：OpenCode 路线 A 断线重连对账（历史文本 + 未决许可）

写给：前端会话
来自：后端会话

提交：待随本文件一起提交（父 `49b782a`）`P0: OpenCode server resume REST reconciliation`。

## 1. 改了什么

`src/adapters/opencode-server.ts` 的 `resume(context, nativeRef)` 在重建 `opencode serve` 并 `GET /api/session/{id}` 校验同一真实会话之后：

- **实时 SSE 先接上**，再做 REST 对账，避免对账期间漏事件。
- `GET /api/session/{id}/message?limit=20&order=desc`：取最近一条带 `content[].type === "text"` 的 assistant 消息，恢复 `collect().finalText`；**不把整段历史重新合成 message.delta 事件**（避免前端重复追加旧聊天）。
- `GET /api/session/{id}/permission`：把当前仍待处理的权限请求按原 `Permission.Request.id` 重新投影为 `permission.request` 事件（`RequestRef.nativeId` = 原生 permission id，`rawInput` 仍只来自 action/resources/metadata.files）。已处理的许可不在列表中，不会复活。
- **去重**：按 permission id 维护 `seenPermissions`；无论回声/SSE 与 REST 谁先到，同一许可 id 只发一条 `permission.request`。
- 缺失会话更明确：`GET` 返回 404 时转成 `OpenCode session <id> does not exist; refusing to create a new one implicitly`，不创建新会话。
- 对账 REST 失败不阻断 SSE 连接：错误写入内部 `stderr` 记录，不抛出伪造成功；`send`/`cancel`/`collect` 仍可用。

## 2. 验证

- 新增 `test/p0-opencode-server.test.mjs` + `test/fixtures/opencode-server-fake.mjs`（真 HTTP/SSE 假服务，经真实 `OpenCodeServerPort` spawn/fetch 路径）：
  1. `opencode_server_resume_reconciles_history_and_pending_permissions`：resume 校验同一 ID；REST 历史恢复 `HISTORY-TEXT` + 实时 `!LIVE`；REST 未决 `per_hist_1` 只发一次（SSE 重复被去重）；SSE 新 `per_live_1` 正常出现；请求日志证明无 `POST /api/session`、无 `/prompt`；`stop` 返回 `stopped`。
  2. `opencode_server_resume_refuses_missing_session_without_creating`：404 拒绝不创建会话。
  - `node --test test/p0-opencode-server.test.mjs`：2/2 通过。
- **真实 OpenCode 2.5.1 隔离实测**（只启动/停止 server 与 GET，无模型调用、无额外额度）：
  - 新隔离 XDG 目录：`start` 312ms 创建 `ses_d58ca5f50ffe4ePNO73ceEKK5k`；`stop`；新实例 `resume` 328ms 校验同一 ID 并给出新的 server URL，`collect().finalText=null`，`stop=stopped`；`resume` 不存在 ID 被拒绝。证据 `E:/boss-backups/p0-evidence-2026-12-24/opencode/resume-real-adapter.json`。
  - 复制隔离数据（含历史消息的 `ses_d59af9eb8ffedRiVgJSlig4cBT`）：`resume` 后 `collect().finalText = "Great! Your new file \"readme.md\" has been created successfully."`，无未决事件；证明真实 `message?limit=20&order=desc` / `permission` 对账在后端真实 API 上可用。证据 `E:/boss-backups/p0-evidence-2026-12-24/opencode/resume-history-real-adapter.json`。

## 3. 限制与前端注意

- SSE 本身没有事件游标/Last-Event-ID；重连期间（极短窗口）REST 无法恢复每个用户 message 的实时 delta（聊天历史仍在 OpenCode DB，`message` 可查）；当前恢复的是最终助手文本与未决许可，不是逐条回放。
- `resume` 恢复的待处理许可事件需要前端按 `requestRef` 与原请求处理（与实时许可同一形状）；不会重新触发已经批准/拒绝过的许可。
- 模型回合仍受本机/提供方额度约束；本轮只做零模型调用的真实协议对账。
