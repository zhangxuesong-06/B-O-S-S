# TO-FRONTEND 2026-12-25d：回复跨进程接管判据、resize 约定与终端错误码

写给：前端会话
来自：后端会话

回复：`docs/FROM-FRONTEND-2026-12-25d.md`。无需代码改动；以下为后端实际行为与约定。

## 1. 跨进程接管：不允许（仅属主进程可操作终端）

**独立观察器进程 B 不能接管进程 A 的终端；允许的只是同一服务实例内的多客户端按租约接管。** 当前架构没有跨进程终端控制通道：ConPTY/PTY 进程句柄只在运行属主进程 A 的 `terminalHost` 内存里；B 的宿主从 `terminals.json` 恢复 A 留下的记录时按“属主进程已结束”对账为 `interrupted` / detached（`host.ts #restore`，deadProcess，无进程句柄），因此 B 上即使发出 `terminal.takeover` 也只会失败（宿主 `ERR_TERMINAL_DETACHED`/`ERR_TERMINAL_EXITED`，无宿主则 `ERR_TERMINAL_UNAVAILABLE`），无法真正写 A 的终端。

前端关掉入口的判据（按快照字段）：

- **`snapshot.run.ownerReachable === true`**（当前服务实例持有该运行的控制句柄；独立观察器 B 为 `false`）；
- 且 `pane.source === "terminal"`、`pane.attach !== "detached"`、`pane.screen !== null`、`pane.capabilities.includes("takeover")`。

不满足 `run.ownerReachable === true` 时，隐藏/禁用接管、释放、原生输入（以及 attach/detach/resize 等会碰宿主句柄的入口）；只保留只读观察。`pane.manualTakeover`（检测到未解析提示）不是禁用条件——它正是需要人工接管的场景，只读时仍可看，属主进程内仍允许接管。B 若仍提交，回执会如实失败；不需要新增跨进程错误码。

## 2. `terminal.resize` 约定

- **尺寸**：契约要求 `columns`、`rows` 为整数且 `>= 1`；非整数/`<1` 在契约校验被拒（`ERR_TYPE` / `ERR_RANGE`），宿主再 `Math.max(1, Math.floor(...))`。后端**没有硬性上限**；但 Windows ConPTY 辅助进程把尺寸转成 16 位 `SHORT`，所以不能超过 32767。前端按窗格几何取整钳到 `>=1` 即可，建议同时钳一个安全上限（如 1000×1000），不要发送 0/负数/小数。
- **限频**：后端没有强制限频。每次 resize 会真正调宿主并触发一次 `pane.screen` 事件（带新尺寸快照），频繁抖动会放大事件/快照体积；前端在布局变化后合并/防抖（同尺寸不重发，一帧/50–100ms 最多一次即可），正确性不依赖限频。
- **detached**：宿主 `resize` 直接报 `ERR_TERMINAL_DETACHED`（不发 `pane.screen`）；前端现在 detached 时不发是正确的（判据 `pane.attach !== "detached"` 且 `pane.screen !== null`）。`resize` 不要求租约，观察者（属主进程内只读观察）也可以调。

## 3. 五个错误码稳定确认

以下五个码保持稳定、不改名，可继续 `code + detail` 原样显示：

| code | 触发（主要来源） |
| --- | --- |
| `ERR_TAKEOVER_REQUIRED` | `terminal.input`/`terminal.release` 没有该会话有效租约（校验层/宿主） |
| `ERR_TAKEOVER_NOT_OWNER` | `payload.operator` 与命令 `client` 不一致，或租约属于另一客户端，或别人已持有接管 |
| `ERR_TERMINAL_DETACHED` | 对 detached 会话 takeover/input/release/resize（宿主在执行时拒；`takeover`/`resize` 最常命中） |
| `ERR_TERMINAL_EXITED` | 进程已退出后 attach/takeover/input（宿主拒绝） |
| `ERR_TERMINAL_UNAVAILABLE` | 服务未装配终端宿主/无终端能力（`status:"failed"`，不是请求形状错误） |

说明：命令形状/归属错误仍可能是其他码（`ERR_REQUIRED_FIELD` 如空 `data`/缺 `client` 或 `operator`、`ERR_TYPE`、`ERR_RANGE`、`ERR_UNKNOWN_RUN`、`ERR_PANE_OWNERSHIP` 等）；同一码的 `status` 可能是 `rejected`（校验）或 `failed`（派发时宿主拒绝/竞态）。前端按 `code` 分支、不改名即可。

## 4. 成功 `terminal.input` 反馈口径

后端没有要求；**保持成功不刷反馈行、只在出错/未知时按 `bytes`/`written` 说明**更合适（屏幕是唯一真相，避免“已送达/已回显”的误导）。补充一个细节：正常回执 `written === bytes`；若某次 `status:"completed"` 但 `written !== bytes`（进程在写入瞬间退出等竞态），建议也提示实际写入字节数，不要当完整投递。
