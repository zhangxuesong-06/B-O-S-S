# 交接：前后端架构 Task 6（前端部分）未完

- 交接日期：2026-12-09
- 仓库：`D:\DSH WorkSpace\B-O-S-S`
- 分支：`frontend/task6-cli-client`（基于 `main` @ `6bb15a0`「bossv0.1（暂无前端）」）
- **工作区未提交**（用户没有要求提交）。`dist/` 在本仓库是被跟踪的，源码改动后必须连 `dist/` 一起看。
- 计划：[docs/superpowers/plans/2026-12-08-frontend-backend-architecture.md](superpowers/plans/2026-12-08-frontend-backend-architecture.md)（Task 6；Task 1 前端侧契约；Task 8 窗格来源模型）
- 设计基线：[docs/superpowers/specs/2026-12-08-frontend-backend-architecture-design.md](superpowers/specs/2026-12-08-frontend-backend-architecture-design.md)
- 裁定与挂起项台账：`.superpowers/sdd/2026-12-08-frontend-backend-architecture/progress.md`
- 工作记录：`WORKLOG.md` 顶部「2026-12-08 — 前后端架构 Task 6 前端部分…」

## 1. 一句话现状

契约、客户端、视图、终端窗格、前端外壳已落地并有测试；**CLI 还没有真正走前端客户端**——`main.ts` / `home.ts` / `setup.ts` 仍直接调 `src/cli/tasks.ts`，进程内后端桥接 `bridge.ts` 与 `run watch` 的双视图来源未写。因此 Task 6 的验收标准（"当前终端界面表现为前端，可被另一个客户端替换"）**尚未成立**。

## 2. 验证基线（2026-12-09 复核，与 12-08 收尾一致）

| 命令 | 结果 |
| --- | --- |
| `npx tsc --noEmit` | exit 0 |
| `npm run build` | exit 0 |
| `npm test` | 132 项，**112 通过、7 失败、13 跳过** |

7 个失败全部在 `test/T13.test.mjs` 与 `test/T14.test.mjs`，**没有波及任何既有测试**（T01–T26 中只有 T13/T14 有失败）。13 个跳过是既有的 live/machine 开关。

> `npm test` 退出码为 1（有失败），不要把它当成"回归"。

## 3. 已完成：可以直接依赖的 API

### `src/frontend/contracts.ts`（前端侧契约，Task 1 前端侧）

只从 `src/core/contracts.ts` 取 `Route` / `RequestRef` 两个既有稳定类型，其余自包含。

- `FRONTEND_CONTRACT_VERSION = 1`
- 窗格模型：`PaneSource`（`structured | result-only | terminal`）、`PaneAttach`（`detached | observing | taken-over`）、`FrontendCapability`（`observe | approve | answer | stop | revoke | retry | send | takeover`）、`PaneSnapshot`（含 `attemptId/sessionId/agentId/source/attach/capabilities/inputEnabled/screen/manualTakeover/operator`）
- 快照：`BackendSnapshot { contractVersion, revision, lastSeq, project, agents, graph, run, nodes, panes, requests, artifacts, delivery, audit }`；`RunHeader.unresolvedRequests: number | null`；`audit.stops: number | null`（null = 后端没记录，前端不得显示 0）
- 事件：`BackendEvent { eventId, seq, time, origin, source, kind, payload }`
- 命令：扁平的 `BackendCommand` 联合类型（31 个命令名，`commandId?` 可选，`run.start` 有 `awaitDecisions?`）：
  `project.open`、`agent.refresh`、`agent.models`、`agent.select`、`agent.add`、`preferences.export`、`preferences.import`、`workspace.init`、`release.audit`、`task.create`、`task.confirm`、`run.start`、`run.pause`、`run.resume`、`run.cancel`、`request.approve`、`request.deny`、`request.answer`、`attempt.stop`、`attempt.retry`、`member.revoke`、`member.input.enable`、`member.send`、`terminal.attach`、`terminal.detach`、`terminal.takeover`、`terminal.release`、`terminal.input`、`terminal.resize`、`delivery.approve`、`delivery.reject`
  （`run.pause|resume|cancel` 与 `request.approve|deny` 是合并声明的；`member.input.enable` 带 `enabled: boolean`；路由型命令用 `AttemptRoute { runId, nodeId, attemptId, paneId }`）
- 回执：`CommandReceipt`（状态 `accepted | completed | rejected | failed | unknown`，可选 `code`、`result`）
- 传输边界：`CommandEnvelope { commandId, type, projectId, payload }`
- `BackendTransport { snapshot(query?), subscribe(afterSeq, runId?), execute(envelope), streams?(runId?), close() }`
- 校验与守卫：`assertCommandRoutable`、`validateSnapshot`（返回问题列表）、`validateEvent`、`isKnownEventKind`、`isCompleteRoute`、`isCompleteRequestRef`

### `src/frontend/client.ts`

`class FrontendClient(transport)`：

- `open(query?)` / `reload(query?)` → 快照；快照不可信时抛错拒绝打开
- `onChange(fn)` → 取消函数；`waitFor(check, timeoutMs?)` → boolean（超时返回 false，不抛）
- `sync(turns?)`：把已到达的事件收齐（回执之前发布的事件按约定先于回执送达，回执到手时可能还在队列里）
- `browse(action)`：只改本地视图，**不发任何命令**
- `act(action)` / `terminal(paneId, action)` / `send(command)` → `CommandReceipt`
- getter：`snapshot`、`view`、`stats`、`finished`、`runId`、`stale`、`settled`
- 行为：eventId 去重（有界窗口 512）、序号缺口 → 重载快照、`snapshot.invalidated` → 重载、命令按 `commandId` 只发一次、未 `open()` 时发送抛 `no project is open: …`、`stale` 时返回 `rejected`（`"snapshot is stale; reload required"`）且不执行、回执 `commandId` 不匹配或传输抛错 → `unknown`
- `send()` 内部把扁平命令封装成信封（`payload` = 命令去掉 `type`/`commandId`，`projectId` 取自已打开的快照）

### `src/frontend/cli-shell.ts`

- `startRun(client, command, onStarted, timeoutMs = 600_000)`
  - 完成回执：起始行取自命令期间收到的 `run.started` 事件（回执里的运行已是结束状态），结束状态取回执
  - 接受回执：等到**这次启动的**运行结束（别的运行结束不算）
  - `rejected` / `failed` / `unknown`：不产生起始行，直接抛错（消息含回执 `detail`）
- `legacyWatch(snapshot)` → 旧 `run watch` 形状 `{ runId, graphId, revision, status, reason?, mode?, pendingRequests, view?, delivery?, daemonCount, daemonInstanceId? }`
- `createDecisionPrompter(client, prompt, autoApprove?)` → `{ drain(), awaitDecisions: true }`：每个待决请求只问一次（按完整 `requestKey` 去重），提问前先 `client.sync()`
- `decideDelivery(client, runId, prompt, autoApprove?)`

### `src/ui/transcript.ts`

`createViewState(panes, run = null)`、`viewFromSnapshot(snapshot)`、`reduceView(state, event)`、`applyBackendEvent(state, event)`（未知/载荷不完整/不属于任何窗格的事件原样返回同一对象）、`renderHeader`、`renderView`、`paneHeader`、`paneIdentity`、`handleUiAction`、`isPaneEntry`。

`ViewState` 有可选 `unowned?: PendingApproval[]`（**必须保持可选**：后端负责的 `src/app/graph-team.ts` 构造 `ViewState` 字面量时不带它），读取一律走 `?? []`。

### `src/ui/management.ts`

`listApprovals(state)`、`findApproval(state, ref)`（按完整 `requestKey`）、`managementCommands(state, action)` → `BackendCommand[]`。动作：`approve | reject | answer | stop | revoke | retry | toggleMemberInput | sendMember` 以及纯本地的 `scroll | search | expand | focusPane`。

### `src/ui/relationships.ts`

`buildRelationships`、`buildNodeRelationships(snapshot)`、`renderRelationships(snapshot)`。

### `src/frontend/terminal-pane.ts`

`createTerminalPane`、`reduceTerminalPane`、`terminalCommands(state, action)`、`terminalBodyLines`、`terminalStatusLine`、`renderTerminalPane`、`MANUAL_TAKEOVER_NOTICE`。
`terminal.input` 必须有接管租约；`terminal.resize` 不需要租约；接管要求 `takeover` 能力 + 操作者；释放只能由租约持有者。

### `src/ui/layout.ts`

`computeLayout(paneIds, size, headerRows = 1)`。

## 4. 未完成：7 个 RED 测试（按建议顺序）

### 4.1 `src/frontend/bridge.ts` 未写 —— 进程内后端适配器（3 项）

`createInProcessBackend({ root?, dataDir?, discover? })` 要实现 `BackendTransport`（`execute` 收信封），包装现有的 `src/cli/tasks.ts` / `agents.ts` / `preferences.ts` / `settings.ts` / `workspace.ts` / `release.ts` / `model-catalog.ts`，**不修改它们**。`src/backend/service.ts` 落地后整个文件删除。

测试与精确期望：

- `test/T13.test.mjs:1851` `bridge_snapshot_of_a_legacy_run_is_valid_and_observe_only`
  - 旧式 `view.json`（窗格没有 attemptId/sessionId/agentId）→ 快照 `validateSnapshot` 零问题；窗格 `source: "structured"`、`attach: "detached"`、`capabilities: ["observe"]`、`attemptId: ""`、`agentId: ""`、`runId: "run_legacy"`、`pendingApprovals: 0`、`entries: 3`
  - 头部 `status: "awaiting_user"`、`unresolvedRequests: 1`、`workspace: <项目根>`、`member.product: "OpenCode"`、`mode: "live"`
  - 请求 `[[null, "permit", "pending", "写入 readme.md"]]`（未归属）
  - `audit: { denials: 1, decisions: 1, stops: null }`；`nodes[0]: ["edit", "awaiting_user", ["pane_lead"]]`；`project: ["proj_bridge", 1]`
  - 命令：`request.approve` → `completed`，决定文件 `runs/run_legacy/decisions.json` 的 `permitQueue: ["approve"]`；路由不匹配的 `request.approve` → `["rejected", "request is not pending"]`；`attempt.stop` → `["rejected", "attempt.stop is not supported by the in-process backend"]`
- `test/T13.test.mjs:1982` `bridge_runs_the_task_flow_through_commands`
  - `open()` → `run: null`、`panes: 0`
  - `task.create` → `["completed", 1, 1]`（`result.daemonCount: 1`、`result.task.nodeCount: 1`）
  - `task.confirm` 过期修订 → `["rejected", "stale revision: expected 1, got 99"]`；正确修订 → `completed`、`result.plan.hash.length === 64`
  - `startRun` → 起始行 `[[true, "awaiting_user", 1]]`，结果 `status: "awaiting_user"`
  - `legacyWatch(await client.reload({ runId }))` → `status: "awaiting_user"`、`daemonCount: 1`、`pending: 1`，键集合恰为 `["daemonCount","daemonInstanceId","graphId","mode","pendingRequests","reason","revision","runId","status"]`
  - 未确认的图 `run.start` → `["rejected", "task graph must be confirmed before run"]`
  - `client.stats.events === 1`（即 `run.started` 必须在回执之前发布；桥接的 `run.start` 要在回执前发事件）
- `test/T13.test.mjs:2214` `bootstrap_commands_open_a_project`
  - **部分等后端**：未绑定项目时 `agent.refresh` / `project.open` 的信封 `projectId` 为空、之后的命令带 `projectId`——这是我的暂定假设，需要后端确认；**不确认就不要实现**，否则会按猜测写死语义
  - 其余期望：`agent.refresh` → `completed`，`result.agents` 映射为 `[["cand_test", true]]`（`discover` 可注入，避免每次跑 PowerShell）；`project.open` → `completed`；`open()` 后 `project.root`、运行 `null`；`task.create` → `["completed", 1]`
  - 信封序列：`[["agent.refresh",""],["project.open",""],["task.create",<projectId>]]`
  - 未 `open()` 时 `client.send(task.create)` 必须抛 `/no project is open/`

### 4.2 `src/cli/watch-tui.ts` 缺视图来源（1 项）

`test/T13.test.mjs:2286` `view_sources_follow_a_run`：导出 `fileViewSource(viewPath)` 与 `clientViewSource(client, runId)`，都返回 `{ start(), read(), close() }`。

- 文件来源：`read()` 读不到返回 `null`；读到后原样返回（`ViewState` 形状）
- 事件来源：只读后端快照与事件，**不碰 `view.json`**；`read()` 返回 `client.view`
- 现有 `watchTui(viewPath)` 是兼容性入口（每 250ms 读 `view.json`）；保留它，并让 `--tui` 在能用事件流时改用事件来源（Task 6 最后一步："`run watch` 保持 `view.json` 兼容，同时在可用时加事件订阅"）

### 4.3 `src/cli/setup.ts` 的 `runGoalWizard` 仍直接调 `tasks.ts`（1 项）

`test/T13.test.mjs:1675` `goal_wizard_runs_everything_through_commands`：

- 新签名：`runGoalWizard(client, goal, prompt, autoApprove, template)`（第一个参数从 `ProjectState` 换成 `FrontendClient`）
- 命令序列两种模式都是 `["task.create", "task.confirm", "run.start", "request.approve", "delivery.approve"]`
- 交互模式提问 2 次；`autoApprove` 模式 0 次
- 运行中冒出的许可请求要经 `createDecisionPrompter` 处理；交付走 `delivery.approve`/`delivery.reject`

### 4.4 `src/cli/main.ts` / `src/cli/home.ts` 仍直接调编排函数

Task 6 第 1 步在这两个文件里还没做。接线时必须保持这些 JSON 形状不变：

| 命令 | 形状 |
| --- | --- |
| `task create --json` | `{ ok, task, daemonCount }` |
| `agent list --json` | `{ ok, agents, candidates }` |
| `task run --json` | 首行 `{ ok, run }`，真实会话结束后再一行 `{ ok, final, run }`；`failed`/`blocked` 退出码 1 |
| `run watch --json` | `{ ok, run }` |
| `run decide/answer --json` | `{ ok, result }` |
| `run deliver --json` | `{ ok, result: { runId, decision, delivery, operations } }` |

### 4.5 T14 `run_decide_without_a_pending_request_is_refused`（`test/T14.test.mjs:1123`）

没有待决许可请求时 `run decide <runId> approve --json` 必须退出码 1、输出 `{"ok":false,"error":"no pending permission request for run <runId>"}`；`run answer` 保持 `{ ok: true, result: { ok: true, runId, answer, file } }`。

**做法**：拒绝完全做在前端（查快照里的待决许可请求），不需要改后端负责的 `src/cli/tasks.ts`。

### 4.6 T14 `cli_deliver_writes_only_what_was_approved`（`test/T14.test.mjs:1150`）—— 测试自身有两处错误

1. 局部辅助函数也叫 `cli`，遮蔽了模块级的 CLI 路径（`const cli = path.resolve("dist/cli/main.js")`），子进程根本没跑起来 → 报 `Unexpected end of JSON input`。改名即可。
2. "先部分批准再全量批准"的期望写错了。真实行为（已用脚本复现）：`--only a.txt` 写回 `a.txt` 后，再全量批准时 `a.txt` 与预览基线不符 → 报 `conflict` 且**不覆盖**，只写 `b.txt`。

应改成**三次独立运行**分别验证：拒绝 → 0 写且 `status: "denied"`；只批 `a.txt` → 只写 `a.txt`；全量批准 → 两个文件都写。另需断言未完成运行 `run_bad`（`failed`）→ 退出码 1、`{"ok":false,"error":"run run_bad cannot be delivered while status is failed"}`。

## 5. 挂起：需要后端信息，不要按猜测实现

后端会话 2026-12-08 额度不足被中断，工作树 `D:\DSH WorkSpace\B-O-S-S-backend`（分支 `backend/contracts-snapshot-events`，提交 `0083b71`，后端自述"契约未冻结"，停在五条 P1 修正中途）。

- **不要**把 `src/frontend/contracts.ts` 切到 `src/core/contracts.ts`，直到后端发来"共享类型可引用"的通知。
- 未绑定项目命令的语义（`project.open` / `agent.refresh` 的 `projectId`、是否需要 `openProject`）。
- 信封里除已约定的 `commandId` / `type` / `projectId` / `payload` 之外的细节（`expectedRevision`、`client`）。
- `failed` 回执到界面显示的精确映射。
- 四方样本联调。
- Tasks 2–5 / 7 / 9 / 10 全部属于后端，不在本分支范围。

**暂定形状**（来自转发的协调消息 + 一次只读查看 `0083b71`，冻结后必须复核）：命令信封 `{ commandId, type, projectId, payload }`；请求事件用 `payload.requestRef`（命令与快照里叫 `request`）；回执状态 `accepted | completed | rejected | failed`。

已与后端达成一致的四条（记录在台账）：快照按选中的运行组织；`FrontendCapability` 保持联合类型、窗格携带后端算出的动作；"允许开启输入"（`send` 在 capabilities）与"当前允许发送"（`inputEnabled`）是两个事实；`attempt.stop` / `attempt.retry` / `terminal.release` 存在，`terminal.resize` 不需要租约。

## 6. 边界：不要动的文件

后端负责：`src/core/contracts.ts`、`src/backend/**`、`src/cli/tasks.ts`、`src/app/**`、`src/adapters/**`、`src/host/**`、`src/messaging/**`、`src/workspace/**`、`src/store/**`、`src/terminal/**`、`native/**`、`tools/**`。

前端负责：`src/frontend/**`、`src/ui/**`、`src/cli/main.ts`、`src/cli/home.ts`、`src/cli/setup.ts`、`src/cli/watch-tui.ts`、`test/T13.test.mjs`、`test/T14.test.mjs`。

`src/cli/tasks.ts` 双方都会改，**留到联调时接线**。注意 `test/T14.test.mjs` 有两处直接 `import("../dist/cli/tasks.js")` 的 `deliverRun`（第 703、1027 行），所以 `tasks.ts` 的导出签名不能随便改。

## 7. 工作区陷阱

- **`core.autocrlf = true`**：`git status` 会把 `dist/core/contracts.d.ts`、`dist/core/contracts.js` 显示为已修改，但 `git diff` 内容为空——纯行尾假改动，**不要提交**。真实改动见 `git diff --stat`（当前 19 个文件、+4342/−120）。
- `src/frontend/` 与 `dist/frontend/` 目前是未跟踪的新目录。
- `.superpowers/sdd/.gitignore` 是 `*`，台账与日志不入库。
- `dist/` 被跟踪：`npm run build` 会改动 `dist/`，`npm test` 跑的是 `dist/**/*.js`（测试用 `../dist/...` 导入），所以**改完源码必须先 `npm run build` 再跑测试**。
- `npm test` = `node --test "test/*.test.mjs"`；单文件：`node --test test/T13.test.mjs`。
- Agent 发现在本机约 40 秒（PowerShell）：测试里用注入的 `discover`/`candidates`，不要在测试里跑真实发现。
- T14 的 `cli` 辅助函数用 `spawnSync(process.execPath, [cli, ...args])`，`cli` 是 `path.resolve("dist/cli/main.js")`，**依赖测试进程的 cwd 是仓库根**。
- 不对未确认的目录做递归删除（见记忆 `destructive-cleanup-incident`）。

## 8. 本轮做过、值得知道的行为修正

- 成员输入状态镜像后端：`inputEnabled && capabilities.includes("send")`。原先一律置 `false`，与后端决定 3 矛盾。
- `run.started`：清掉别的运行的窗格与未归属请求，保留同运行的窗格（重放同一事件不会抹掉已到的窗格），未决数按视图里实际登记的请求计（不累加）。
- `startRun` 的起始行取自 `run.started` 事件，不是回执（回执里的运行已是结束状态）；等待期间别的运行结束不算这次启动的结果。
- 客户端新增 `sync()`：命令回执之前发布的事件按约定先于回执送达，回执到手时可能还在队列里——提问或报起始行之前先收齐。
- `ViewState.unowned` 保持可选（后端 `graph-team.ts` 构造字面量时不带它）。

## 9. 过程中的教训

- Bash heredoc 过长会被截断：写大段测试用 Write 工具写片段再拼接，不要用 heredoc。
- 不要在跑测试之前改实现代码（有过一次整体回退）。
- 先确认测试自身的期望是否与真实行为一致，再改实现（`cli_deliver` 的 `conflict` 期望就是写错的一例）。

## 10. 建议的续做顺序

1. `src/frontend/bridge.ts`（先做不依赖后端的两个测试；`bootstrap_commands_open_a_project` 等后端确认）
2. `src/cli/watch-tui.ts` 的 `fileViewSource` / `clientViewSource`
3. `src/cli/setup.ts` 的 `runGoalWizard` 走命令
4. `src/cli/main.ts` / `src/cli/home.ts` 接线（保持上表 JSON 形状；让 `run_decide_without_a_pending_request_is_refused` 通过）
5. 修 T14 `cli_deliver_writes_only_what_was_approved` 的测试自身错误
6. `npm run build` + `npm test` 全绿后：整分支审查（**还没做过**）、更新台账与 `WORKLOG.md`、再向用户报告（用户没要求提交，不要自行提交）
