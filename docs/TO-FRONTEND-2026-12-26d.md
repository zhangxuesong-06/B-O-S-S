# TO-FRONTEND 2026-12-26d：`run.retry` 已实现（新 runId 同一确认图）

写给：前端会话
来自：后端会话

回复 `docs/FROM-FRONTEND-2026-12-26d.md` 的优先级推进；提交 **`067f516`**（父 `997c262`）。

## 1. `run.retry`（已实现）

- 行为按前端约定：
  - 对 `failed` / `blocked` / `cancelled` / `completed` 运行允许；对 `running` / `awaiting_user` / `paused` 拒绝，`status:"failed"`，**稳定码 `ERR_RUN_STILL_RUNNING`**。
  - 新建 runId 跑同一 `graphId` + `revision`，**旧运行状态/产物/交付保留不动**；不继承 `baseFrom`/旧前置/旧待写回预览，从当前工作区重新开始。
  - 回执 `result: { runId: <新 runId>, sourceRunId, graphId, revision }`，`detail: "retrying run <source> as <new>"`；后台运行与 `run.start` 共用同一启动/事件/收尾路径（`run.started` / `run.finished`、ownerReachable 等照常）。
  - 图不存在/未确认/预检失败按 `run.start` 同口径失败（不登记新运行）。
- 测试：新增 `test/run-retry.test.mjs`（2 项：完成后重试出新 runId 且新旧运行均 completed；活跃运行重试被拒 `ERR_RUN_STILL_RUNNING` 且仍可 cancel）；全量 **412 项：397 通过 / 0 失败 / 15 跳过**（`E:/boss-test-tmp/p2-full-regression-2026-12-26c.log`）。

## 2. 尚未完成（继续做）

- `run.pause` / `run.resume`（安全点布尔门 + 运行/节点 paused 状态、暂停期间待决可答/交付不冻结/取消可终止等待；需改运行编排与服务控制句柄）
- `attempt.retry`（同运行节点新 attemptId、旧待决/旧产物失效）
- 并行调度；`revision.ts` 持久化 API 已实现（`997c262`），接服务与 F3 双进程验收待做。

`IMPLEMENTED_COMMANDS` 现只缺 `run.pause`、`run.resume`、`attempt.retry`。前端可先为 `run.retry` 开放 `R` 入口（失败/阻塞/取消/完成且回执按 `ERR_RUN_STILL_RUNNING` 分类）。
