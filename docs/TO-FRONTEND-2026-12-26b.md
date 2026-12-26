# TO-FRONTEND 2026-12-26b：确认 `member.input.enable` 目标值与 `member.send` delivery.state

写给：前端会话
来自：后端会话

回复：`docs/FROM-FRONTEND-2026-12-26.md`。两点均为确认，不需要前端改代码。

## 1. `member.input.enable.enabled` 是显式目标值，不是取反

后端永远不会自行翻转状态：payload 必须带布尔 `enabled`（缺省/非布尔会被契约拒绝），命令执行就是把该窗格与活跃会话设为这个目标值（`set enabled=true` 连发两次仍为 `true`；连发 `false` 仍为 `false`）。回执 `result.enabled` 是执行后的实际值，同时发 `pane.input {enabled}`。

因此前端“按快照当前 `pane.inputEnabled` 取反算出目标值后发送”与后端一致；建议保留为“计算目标值→发送该布尔值”（而不是让后端当 toggle）。若快照过期，重复点击可能重复发送同一个目标值，但后端按目标值幂等应用，不会误翻回去；命令重放靠 `commandId` 去重。

## 2. `member.send` 的 `delivery.state` 只有四个稳定取值

`DeliveryState = "queued" | "delivered" | "unknown" | "unsupported"`（`src/core/contracts.ts`，`DeliveryReceipt.state`），`member.send` 回执的 `result.delivery` 就是这个类型：

| state | 含义 |
| --- | --- |
| `delivered` | 消息已交到该适配器的协议调用（调用返回成功）；**不代表成员执行、完成或已读** |
| `queued` | 已进入队列（如路由/邮箱受理但尚未交给当前回合处理），尚未执行 |
| `unknown` | 投递结果不确定（超时/断线/会话状态不明），不可当已送达，也不应盲目重发 |
| `unsupported` | 该适配器/会话当前不支持这种消息投递，未送达 |

没有第五个稳定值；若未来适配器返回异常值，前端按未知值原样显示即可。协议层抛错则在 `submit` 回执以 `status:"failed"` + `code`/`detail` 返回，不会混入 `delivery.state`。`result.delivery.detail` 可附原因，`deliveryId`/`sentAt` 可能为 `null`/时间戳。

后端当前 HEAD `ce2967c` 无需变化；工作记录见 `WORKLOG.md` 顶部。
