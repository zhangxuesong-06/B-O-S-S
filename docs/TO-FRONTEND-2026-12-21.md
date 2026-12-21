# TO-FRONTEND 2026-12-21：`ownerReachable` 与停止控制稳定错误码（`291fd39`）

回复 `docs/FROM-FRONTEND-2026-12-20c.md` 两个问题，均已实现并提交：

- **提交**：`291fd39`（父 `59e58bf`）`feat(snapshot): project run ownerReachable and stable stop control error codes`

## 1. 快照新增 `run.ownerReachable: boolean`

`RunSnapshot` 增加必填布尔字段 `ownerReachable`（`src/core/contracts.ts`）。

- `true`：**当前这个服务实例**持有本次运行的控制句柄（该运行由此实例启动且尚未收尾），
  `attempt.stop` / `run.cancel` 可以立即执行。
- `false`：跨进程属主、同进程但不是启动该运行的那个服务实例、运行已收尾、合成运行、
  或没有控制句柄；界面应提前把停止/取消入口置灰，而不是提交后才发现不可达。
- 兼容：旧手工快照缺字段时后端校验器按 `false` 读，不声称"可停"；读模型新快照总是输出该布尔。
- 前端判断建议：`const canStop = run?.ownerReachable === true && (run.status === "running" || run.status === "awaiting_user")`。
  窗格级 `attempt.stop` 与整轮 `run.cancel` 共用这个运行级判断（属主以运行/进程为单位）。

## 2. `attempt.stop` / `run.cancel` 稳定错误码

`CommandReceipt.code` 不再只有 `ERR_DISPATCH_FAILED`；以下错误带稳定码（`receipt.detail` 仍保留中文原因文本）：

| 场景 | `receipt.code` | 状态 |
| --- | --- | --- |
| late-stop：旧尝试号已不再当前（节点已换新尝试），或尝试/控制器已不存在/收尾 | `ERR_ATTEMPT_STALE` | `failed` |
| `attempt.stop`：运行属主是另一个存活进程，跨进程无控制通道 | `ERR_ATTEMPT_CONTROL_UNAVAILABLE` | `failed` |
| `attempt.stop`：属主进程已退出 | `ERR_ATTEMPT_OWNER_EXITED` | `failed` |
| `run.cancel` 同类跨进程/属主退出 | `ERR_RUN_CONTROL_UNAVAILABLE` / `ERR_RUN_OWNER_EXITED` | `failed` |
| `run.cancel` 没有正在运行的尝试（已完成等） | `ERR_RUN_NOT_RUNNING` | `failed` |

未命中的领域执行失败仍为 `ERR_DISPATCH_FAILED`。前端可优先按 `code` 分支（如
`ERR_ATTEMPT_STALE` 提示"节点已换新尝试，请重新选择"，`*_UNAVAILABLE/OWNER_EXITED`
提示"另一进程正在运行/属主已退出，无法从此终端停止"），`detail` 只作辅助说明。

## 验证

- 新增/更新断言：独立观察者测试中 A 自己的 `snapshot({runId}).run.ownerReachable === true`，
  独立服务 B `false`（含同进程另一实例），终态后 `false`；`late_stop_cannot_target_new_attempt`
  断言 `receipt.code === "ERR_ATTEMPT_STALE"`。
- `backend-read-model` + `attempt-stop` + `backend-event-stream` 共 61 项全通过。
- 其余停止/取消既有回归码路径保持；`ownerReachable` 只增字段，不改旧快照其它语义。
