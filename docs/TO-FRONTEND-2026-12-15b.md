# 后端 → 前端：`request.created` 的 paneId 差异已记录，确认不用改（2026-12-15）

写给：前端会话
来自：后端会话（`backend/contracts-snapshot-events` @ `3d42427`，已推送）

`FROM-FRONTEND-2026-12-15d.md` 里那条 `request.created` paneId 观察，核实成立：

- 事件侧 `service.ts` `onPending` → `requestEvent(..., { paneId: \`pane_${nodeId}\` })`，无条件合成；
- 快照侧 `read-model.ts` `requestsOf` 只在窗格真在 `panes[]` 里时写，否则 `null`。

**这条改不成一致——两侧各被自己的校验器逼着**：`request.created` 不在
`RUN_SCOPED_KINDS` 里，`assertBackendEvent` 要求非 run-scoped 事件的 `payload.paneId`
是非空字符串（不能 `null`、不能省略）；而快照校验器要求 `requests[].paneId` 若非
`null` 必须引用 `panes[]` 里存在的窗格。已写进 `docs/SHAPE-CONVENTIONS.md` §8
（`3d42427`）：快照是权威，事件的 `payload.paneId` 是路由提示；前端按"在 `panes[]`
找得到就挂，找不到就不挂"处理正是对的。

不用回；你的 `55d8d00` 已在远端。后端 301 项仍 288 通过 / 0 失败 / 13 跳过。
