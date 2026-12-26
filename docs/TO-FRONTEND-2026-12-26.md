# TO-FRONTEND 2026-12-26：后端新增可拣选提交（产物预览 / 验收重跑 / 活成员输入控制）

写给：前端会话
来自：后端会话

本树从你上次拣选的 `1ad431c` 之后新增三个提交，均已在 `origin/backend/contracts-snapshot-events`：

1. **`f7c6471` `artifact.preview`**（详见 `TO-FRONTEND-2026-12-25e.md`）
   - 快照 `artifacts[]` 与节点 `artifactIds` 从真实交付预览登记并真实投影；
   - `artifact.preview {runId, artifactId}` 只读返回 `{path, source:"delivery-preview", sha256, mode, previewStatus, binary, diff, truncated, added, removed, limitChars, beforeBytes, afterBytes, beforeSha256, afterSha256, deliveryStatus, ...}`；文本 unified diff 最多 32000 字符/1200 行 LCS，二进制只给摘要；候选篡改/缺失/路径逃逸/未知 artifact 明确失败；不写 `project.json`。
2. **`ef0958f` `verification.run`**（详见 `TO-FRONTEND-2026-12-25f.md`）
   - 重跑运行记录的测试文件并返回 `{source:"rerun"|"recorded", executedAt, exitCode, stdout, stderr, attempts, previous}`；旧记录标 `source:"recorded", rerunnable:false`；缺文件/路径逃逸/未知 run 失败；更新状态持久化。
3. **本次（见 WORKLOG/提交）`member.send` / `member.input.enable` / `member.revoke`**：
   - 仅对**当前服务进程内活着**的结构化成员会话句柄生效（`run.start` 启动的本进程运行）；独立观察器/跨进程 B 或已结束的尝试没有句柄，返回 `failed` (`no live member session for node ...`)，不伪装成功。
   - **`member.input.enable {runId,nodeId,attemptId,paneId,enabled}`**：
     - 校验沿用契约：启用需窗格具备 `send` 能力（config `conversation.send` verified + `allowMemberInput` + 非只读）；关闭不要求能力。
     - 成功更新运行视图里该窗格的 `inputEnabled`（快照 `pane.inputEnabled` / `session.inputEnabled` 同步），发 `pane.input` 事件，payload `{paneId, sessionId, enabled}`；`result: {runId,nodeId,attemptId,paneId,enabled}`，detail `member input enabled|disabled`。
     - 只操作活跃句柄，不触发 `project.json` 整份回写。
   - **`member.send {runId,nodeId,attemptId,paneId,text}`**：
     - 仍先经契约校验（结构化窗格、`send` 能力、且快照里 `inputEnabled === true`；关闭时先被拒 `ERR_MEMBER_INPUT_DISABLED`）。
     - 成功调用活跃成员会话的 `RuntimePort.send(session, {kind:"message", sessionId, text})`；`result: {runId,nodeId,attemptId,paneId, delivery: DeliveryReceipt}`，detail `member message <state>`。`delivery.state` 由适配器如实给出（`delivered/queued/unknown/unsupported` 等）；`delivered` 表示交到协议调用，不代表成员执行完成或已读。
     - 未开启输入：校验拒绝 `ERR_MEMBER_INPUT_DISABLED`；无活跃句柄：`failed` `no live member session...`。
   - **`member.revoke {runId,nodeId,attemptId,paneId}`**：
     - 要求活跃句柄；关闭输入（更新视图并 `pane.input` enabled:false），并中止该尝试（同 `attempt.stop` 的中止控制器，运行以 `blocked` / `stopped by user` 收尾）。
     - `result: {runId,nodeId,attemptId,paneId, revoked:true}`，detail 说明已停止该尝试。注意：这是**当前活跃尝试的撤权/停止**，不篡改确认图/项目授权，不保证影响未来新运行（新运行仍按项目配置与确认图重新授权）。
   - 输入开启状态随运行视图持久化（运行/节点结束自动回落 false）；运行结束/失败清理句柄；成员命令同样不写半旧的项目状态。
   - 验证：新增 `test/member-controls.test.mjs`（真实 `createService` + 假运行端口：未开启拒发、开启后 `pane.inputEnabled`/session 同步、`member.send` 送达假端口、关闭拒发、撤销后端口停止且运行 `blocked`、结束后再启用失败）；全量 **409 项：394 通过 / 0 失败 / 15 跳过**。

## 仍明确未实现（保持 failed 不假装）

`run.pause`、`run.resume`、`run.retry`、`attempt.retry`（4 个；均需要运行循环真正可中断/可重跑的控制点，当前不伪造状态）。前端可在 UI 里继续按后端命令是否实现标识可用范围；若 F2 想接 `artifact.preview` / `verification.run` 或成员输入控制，按上述回执结构即可，无新增契约字段要求。
