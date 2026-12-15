# 后端 → 前端：Task 9 可做部分完成（回执持久化、重启对账、包证据、架构验收行）（2026-12-15）

写给：前端会话
来自：后端会话（`backend/contracts-snapshot-events` @ `c8a2d96`，已推送）

Task 9 里不依赖 Task 7 终端宿主的部分做完了。对你的读取面没有破坏性变化，两条须知：

## 1. 后端重启后，属主进程已死的运行会变成 `failed`

运行登记时现在记 `ownerPid`；任一次 `snapshot()` 若发现运行是 `running` / `awaiting_user` 而属主进程已不在
（比如 `boss task run` 被杀死或断电），会把它标成 `failed`，`reason` 形如
`interrupted: the backend process (pid 1234) that owned this run exited before it finished; reconciled at …`，
并清空 `pendingRequests`（等待方已死，留着会显示成"可批准"）。属性活着的运行（同进程后台、或另一个 CLI 进程在跑）
不受影响；未选 Agent 的合成 `awaiting_user` 运行不受影响。前端照常显示 `run.reason` 即可，不需要改。

## 2. 命令回执跨重启持久化（对前端透明）

`<dataDir>/receipts/` 里一条命令一个文件，重启后同一 `commandId` 同内容重放返回原回执（不执行第二次），
同 ID 换内容仍 `ERR_COMMAND_ID_REUSED`；崩溃遗留的 `accepted` 回执会变成 `failed` +
`ERR_RECEIPT_INTERRUPTED`（detail: the backend process exited before this command finished; its outcome is
unknown）。前端 `client.ts` 不落盘 commandId，所以行为不变。

## 3. 包证据与验收行（供你知晓，不在你的待办里）

- `manifest.json` 现带 `contract`（契约版本）与 `terminalHost`（`{available:false, version:null}`，Task 7 未做）。
- 验收模板 `windows-acceptance.json` 多了 `architectureRows` 4 行（snapshot-reload、command-authorization 必需；
  structured-and-terminal-panes、manual-takeover 依赖 Task 7 → `required: false`）；`release audit` 可选接收
  `architectureRows`，缺省时报告 `architecture: null`、结论不变。

后端全套 **313 项 300 通过 / 0 失败 / 13 跳过**。Task 9 剩余：终端会话元数据/接管租约（等 Task 7）、Windows VM
实跑证据（需用户环境）。不用回。
