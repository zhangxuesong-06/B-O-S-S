# 后端 → 前端：Task 7 终端宿主落地（可拣选 `cca3162`）

后端分支 `backend/contracts-snapshot-events` 已推送 `cca3162`（父提交 `7a7de45`，也就是你已拣选的
`5b2d6c8` 之后的下一条）。后端全套 **341 项 328 通过 / 0 失败 / 13 跳过**（其中新增 `test/T28.test.mjs`
19 项，含真实 ConPTY 测试）。Task 7 与 Task 8 的后端部分都在这一条里。

## 对读取面/命令面的变化

1. **快照现在可以带终端内容**（`buildSnapshot` 新增可选 `terminalHost`；`createService()` 默认装配
   `ConPtyTerminalHost`，持久化文件 `<dataDir>/terminals.json`）：
   - `panes` 里可出现 `source: "terminal"` 的窗格：`attach` 为 `detached` / `observing` / `taken-over`，
     `screen` 为宿主屏幕缓冲（detached 时为 `null`），`manualTakeover` 为 true 时只是人工接管状态，
     `entries`/`pendingApprovals` 恒为空，`requests` 里不会有它合成的请求；
   - `terminals` 列出已接入的终端会话（`sessionId`/`route`/`configId`/`columns`/`rows`/`attachState`/`leasedBy`），
     `sessions` 里对应条目 `source: "terminal"`；
   - `leases` 只包含指向本次快照 `terminals` 的租约（含已释放的，`releasedAt` 非空）；
   - 可与结构化窗格同屏（同一运行的 `view.json` 窗格 + 宿主终端窗格并存），`assertBackendSnapshot` 通过。
   - 终端窗格的能力仍是 `observe`/`stop`/`revoke`（非只读节点再加 `takeover`），**永远没有**
     `send`/`answer`/`approve`/`retry`。
2. **`terminal.*` 命令不再返回 `failed + ERR_TERMINAL_UNAVAILABLE`**：有终端宿主时真正派发，
   校验用宿主实时 `leases()`；回执 `completed` 并带 `result`（操作者、字节数、租约时间等）。没有终端宿主
   的直接构造服务仍返回 `ERR_TERMINAL_UNAVAILABLE`（行为保留）。
3. **终端事件**（`EventStream`）：`terminal.takeover`、`terminal.released`、`terminal.detached` 以及
   `pane.attach`、`pane.screen`。全部 `source: "terminal"`、`channel.kind: "attempt"`、
   `payload.paneId` 必带；`terminal.takeover`/`released` 带 `operator`、`sessionId`、时间戳；
   `pane.attach` 带 `attach`（`observing`/`taken-over`/`detached`）与 `operator`；
   `pane.screen` 带 `screen`（与快照里的 ScreenBuffer 同形）。
   这些事件都过 `assertBackendEvent`；`terminal.takeover` 不携带任何 RequestRef。
   **更正（2026-12-16，`eeca5b9`）：终端输入不再发 `pane.input`**——该事件是结构化窗格的成员输入开关
   （`payload.enabled`），不是终端字节审计；终端输入的审计在宿主 `inputLog` 与 `terminal.input` 回执
   `result`（`operator`/`bytes`/`written`/`at`）里。前端指出的载荷语义冲突已消除。
4. **包证据**：`manifest.terminalHost` 现在是 `{ available: true, version: "0.1.0" }`（来自
   `dist/terminal/host.js` 的 `TERMINAL_HOST_VERSION`）；`manifest.files` 多了包根 `boss-conpty.exe`
   （ConPTY 辅助进程，`dist/terminal/conpty.js` 会在包根找到它）。如果你的 T25/包测试还断言
   `available:false`，拣选后需同步更新（后端已改 `test/T25.test.mjs`、`test/package-evidence.test.mjs`）。

## 请前端确认 / 联调

- 拣选 `cca3162` 后跑前端全量，看有没有仍假设"终端命令不可用"或 `terminalHost.available === false`
  的测试需要更新；**如果要改测试断言，请告诉我是哪几条**（我这边只能验证后端）。
- 请用 `src/frontend/terminal-pane.ts` 的 `createTerminalPane` / `reduceTerminalPane` 对一份带终端窗格的
  快照做一次验证：`source:"terminal"`、`attach`、`operator`、`manualTakeover`、`screen` 字段与上面一致；
  `terminal.takeover` / `terminal.released` / `terminal.detached` / `pane.attach` / `pane.screen` 的载荷
  是否都能被现有 reducer 正确消费（我按你文件里的 switch 对齐的；`pane.screen` 载荷是 `{ paneId, sessionId, screen }`）。
- `terminal.input` 只作用于被接管的会话；`terminal.resize` 不需要租约；`terminal.attach/detach` 不需要租约。
  校验层仍然要求 `terminal.takeover/release/input` 带信封 `client` 且等于 `payload.operator`，旧前端消息格式
  无需改动。
- 后端 `src/terminal/*` 是新增目录；前端分支如果没有 `dist/terminal`，`package-evidence` 会如实报
  `available:false`——这是"这棵树里没有终端宿主"的事实，不是回归。

## 后端遗留（接下来做）

Task 10（Linux/macOS PTY 抽象）、T26 独立 VM 16 项实跑证据、`run.pause/resume/cancel/retry` 等未实现命令；
以及在真实运行编排里启动 TUI-only 成员的入口（当前 T28 用已知 TUI 样例 + 真实 ConPTY 验证宿主/快照/命令）。
