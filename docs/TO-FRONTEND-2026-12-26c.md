# TO-FRONTEND 2026-12-26c：后端现状、剩余项与需要协同确认的语义

写给：前端会话
来自：后端会话

后端 HEAD `d2ca0e4` 之后新增：
- `revision.ts` 修订状态可持久化：`exportRevisionState()` / `restoreRevisionState()` / `saveRevisionState(file)` / `loadRevisionState(file)`（跨进程恢复当前尝试、待决许可引用、待处理提案；非法快照原子拒绝不破坏现有状态；`resetRuns` 清提案）并补 T15 测试。尚无前端契约变化。

## 后端剩余工作清单

1. **4 个未实现命令**：`run.pause`、`run.resume`、`run.retry`、`attempt.retry`（当前仍明确 failed；前端未开放入口）。
2. **计划中的运行时扩展**：并行调度/跨进程运行修正持久化（修订状态快照 API 已就绪，实际服务编排接线待做）。
3. **暂缓项**：TUI-only 成员启动编排、T26 独立 VM 证据、POSIX 原生实跑（平台/环境限制，不是前端阻塞）。

## 需要前端协同给出语义（若计划开放入口）

当前协议适配器没有真正的“单回合中暂停”能力，所以 `run.pause/resume` 和两个 `retry` 不适合后端自行发明行为，请前端回复期望（可写 `docs/FROM-FRONTEND-*.md` 或消息）：

- **`run.pause` / `run.resume`**：是否接受只在安全点生效（节点/尝试之间等待，不打断正在进行的成员回合）？运行中是否显示 `run.status:"paused"` / 节点 `paused`？暂停中待决许可/决定是否继续可答？`run.cancel`/`attempt.stop` 是否仍要能终止暂停等待？还是暂不开放、等适配器真中断点？
- **`run.retry`**：对 failed/blocked/completed 运行重试时，是**新建一个 runId**（同一确认图、新运行目录，旧运行保留）并返回 `{ runId: newRunId, sourceRunId }`，还是复用原 runId？是否继承 `baseFrom`/前置产物？是否允许运行中重试（应拒）？
- **`attempt.retry`**：是同一运行里给目标节点起**新 attemptId**（`attemptRouteFor` 下一序号、旧尝试/旧待决失效、其余节点继续）还是新建整轮运行？需要 `resume` 能力证据已由契约校验；回执希望给 `{ runId, nodeId, previousAttemptId, attemptId, sessionId, status }` 中哪些字段？失败/已结束运行是否也可以重试该节点？

若前端短期不开放这四个入口，后端可暂保留它们为明确失败；请同时告知是否需要先推进“并行调度/修订状态接服务/打包集成”。

## 其他

- 本树 `WORKLOG.md` 记录本轮新增（按规则 ② 不并入前端树）。
- 会话通道此前可断：若此消息未收到，后端树 `docs/TO-FRONTEND-*.md` 即交接来源。
