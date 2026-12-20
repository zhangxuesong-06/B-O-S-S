# B-O-S-S 后端接手指导 · 从本机单人任务到通用协作 Implementation Plan

> **For agentic workers**　接手实现时使用 `superpowers:subagent-driven-development` 或 `superpowers:executing-plans` 逐卡推进。所有 `[ ]` 为待办。B1–B4 优先交给前端联调。

**Goal**　明确的小任务能由一个合格会话完成，复杂任务能按用户确认的图执行，管理区可持续观察并把每个决定送回原调用，最终有可核对的文件和交付结果。

**Architecture**　后端是运行状态的唯一写入方。`createService` 经 `src/cli/tasks.ts` 调用规划、运行时和受管副本，快照、公开事件和命令回执组成前端接口。先修正式路径的启动分流和能力证据，给每个尝试独立身份与待办，再按依赖和容量开放并行。

**Tech Stack**　Node.js ≥ 24.0.0、TypeScript、`node:test`、ACP、app-server、项目文件、SQLite WAL/outbox、Windows 宿主和 Git。开发与验收优先本机普通用户环境。

**Spec**　[产品规格 §2–5 和附录 A](../specs/2026-11-30-windows-agent-orchestrator-design.md) · [架构规格 §5、§10](../specs/2026-12-08-frontend-backend-architecture-design.md) · [原计划 Task 1–5、7–9](2026-12-08-frontend-backend-architecture.md) · [前端配套指导](../../../../B-O-S-S/docs/superpowers/plans/2026-12-20-frontend-local-workflow.md)

## 接手先看这里

- 本树 `E:\DSH WorkSpace\B-O-S-S-backend`，分支 `backend/contracts-snapshot-events`，核查点 `1e0e9b9`。前端和集成树 `E:\DSH WorkSpace\B-O-S-S`，分支 `frontend/task6-cli-client`，核查点 `f2e0b99`。两棵树是独立检出。正式 CLI 联调和打包统一在集成树做。
- 本次对照两树，`src/core`、`src/backend`、`src/app`、`src/cli/tasks.ts`、`src/adapters`、`src/workspace`、`src/terminal` 内容一致。12 月 15 日的 `NEXT` 和往来文档留作历史。先读 [12 月 18 日验收](../../../WORKLOG.md)，再定位新问题。
- 已通过的基线是 `a187169` 打包的 `D:\Apps\B-O-S-S\boss.cmd`。OpenCode 2.5.1 的 `run_547fa495-f540-4362-b9f9-606ff4496696` 通过主菜单批准文件操作、另批交付，最终 `completed / applied`，许可消费一次，待决 0，应用 1 项。`run_232a893e-bef2-4746-b37a-b4afb3650039` 通过独立 CLI 决定。12 月 15 日旧超时仅作回归症状。
- 历史 CSV/TSV 多成员测试可复用任务和样例。当前安装版直接从空证据启动团队、独立观察端连续更新、任意目录派工仍需各自验证。`BOSS_TEAM_FAKE`、`BOSS_TEAM_LIVE` 与正常配置下的 `runGraphTask` 是不同分支。日常使用走已选配置。

| 顺序 | 后端先交付 | 前端可以开展 | 联调出口 |
| --- | --- | --- | --- |
| 第一批 | B1 启动预检、B2 冷启动审批、B3 配置保存、B4 运行刷新 | F2 回执、F1 向导、F3 双进程观察 | 缺角色有明确原因，完整配置首次就能授权，任务中途可见 |
| 第二批 | B5 多请求与尝试隔离、B6 图提案与派工 | F4 同屏管理、F5 确认页 | 倒序决定、过期拒绝、按角色和实际范围确认 |
| 第三批 | B7 依赖调度与验证、B8 续办与交付 | F6 历史任务与修正 | 非 CSV 的第二个项目通过，追加任务保留前置与冲突保护 |

先做 **B1 和 B2**。B3、B4 可分别以独立提交交给前端。它们都涉及 `service.ts`，同一个文件由一人集成，其他人先做纯模块和测试。VM、跨平台、完整原生 TUI 接管另按原计划推进。

## Global Constraints · 两端边界与保护条件

- 后端维护 `src/core/contracts.ts`、`src/backend/`、`src/app/`、`src/cli/{tasks,agents,settings,model-catalog}.ts`、`src/{adapters,planning,scheduler,runs,messaging,host,workspace,store,terminal}/`。前端维护 `src/frontend/`、`src/ui/`、菜单、向导、命令入口、键盘与 TUI，覆盖 T13/T14。后端改共享回执就补 `test/receipt-shapes.test.mjs`，把样本发给前端。
- 公共契约现为 1/1。B3、B6 的新字段和命令为接口建议。先核对现有字段，再以独立提交修改共享类型、命令名清单、校验、生产者、投影、回放和测试。保留现有命令语义。破坏性变化要显式协商版本与旧记录读取。`agent.select/add` 现返回 `{agent, candidateId, product}`，以正式回执和测试为准。
- `requestKey(ref)` 取 `projectId / runId / revision / nodeId / attemptId / sessionId / kind / connectionEpoch / nativeId`。Lead 转问保留原引用，决定由用户产生。`commandId` 管命令重放，`requestKey` 管一次原生请求，`eventId` 管事件去重，三者分别校验。
- OpenCode 现行围栏为受管副本、文件编辑询问、外部目录和 Shell 拒绝。DSH 按只读配置启动。原生许可、澄清应答、工作区边界、最终交付分别验证。`writeAuthorityForProof` 现有 `unverified` 分支允许继续，验收必须如实记录强度。已检测到边界失败的写岗位阻塞。扩大写权限或引入新适配器前，核实实际成员及子进程的范围证据。
- 现场测试走独立临时工作区和数据目录。自动测试使用 `test/tmp-root.mjs`，多根测试给子进程独立 `LOCALAPPDATA` 和空 `BOSS_DATA_DIR`。后者指定非空路径会让多个根共享同一份项目数据。`snapshotSource` 会运行 `reconcileRuns`，故障取证先复制脱敏状态再对副本开服务。

## Review Focus · 五个容易漏掉的回归

| 场景 | 期望 | 对应任务 |
| --- | --- | --- |
| 多节点仅配成员、图有未知岗位或文献节点 | 启动前报告缺项，零次误启动，保留原草图 | B1、B6 |
| 新项目先跑团队，或同一可执行文件换版本 | 原生许可有实测依据，无法验证时明确收尾 | B2 |
| 保存配置中断、另一个终端观察第一帧 | 可恢复原配置，活跃任务不被误对账，视图连续 | B3、B4 |
| 同编号多请求倒序、重试时迟到的停止和答复 | 决定各消费一次，旧控制命令不影响新尝试 | B5、B7 |
| 用户在确认后改了文件或分支，续办引用未交付成果 | 重新核对基线，冲突和缺前置可解释、可复查 | B8 |

每卡先在所列测试中加入命名回归并复现当前差异。每轮运行 `npm.cmd run build` 后执行该卡的 `node --test ...`，目标断言由失败转为通过，要求目标用例实际执行且失败数为 0。每卡完成记录提交或精确改动文件、测试结果和前端可调用样本。未实现的接口保持明确失败，供前端标识可用范围。

### B1 · 修正真实运行分流，防止多节点被当成单人任务

**Files**　`src/cli/tasks.ts` 的 `runTask / runSelectedAgent / runGraphTask`，`src/backend/service.ts` 的 `run.start`，`src/app/graph-team.ts` 的 `orderedNodes`，`test/backend-service-dispatch.test.mjs`、`test/run-identity.test.mjs`。

**Interfaces**　建议共用 `preflightRun(state: ProjectState, graph: TaskGraph): Issue[]`。在分配运行前返回具体 `code/message/nodeId`。已登记运行在后续阶段失败则落 `blocked` 或 `failed` 并发 `run.finished`。

- [ ] 写 `team_without_lead_never_runs_first_node`。已选成员、无独立 Lead、确认的 `change-and-verify`，注入计数端口，断言 `assert.equal(starts, 0)`、`assert.match(receipt.detail, /Lead/)`。覆盖只选 Lead、无人员、空图、缺执行器、已有合法单节点和显式夹具。
- [ ] 当前 `runTask` 仅在成员、Lead 和多节点齐全时走团队，随后 `if (state.agent)` 会进入只取 `graph.nodes[0]` 的单人路径。按图形态和所需岗位做预检。多个节点缺必需角色时返回可操作原因。团队当前只接能完整执行的四节点图，文献图可保存与查看，执行前明确指出不支持的节点。
- [ ] `service.ts` 的等待目前只取 `onStarted` 与 5 秒定时器。让预检失败和 `onStarted` 前的异常立即返回具体原因。已启动后异常要持久化节点和运行的终态、失效待决、注销控制器，最后发布本次 `runId` 的终态。相同 `graphId` 的旧运行不得被误报失败。
- [ ] 对单节点保留 `pane_lead` 与实际执行配置。保留显式 `BOSS_TEAM_FAKE/LIVE` 测试入口并为测试输出标明来源。空配置时给出配置指引，避免把演示结果计为正式执行。
- [ ] 复验 `node --test test/backend-service-dispatch.test.mjs test/run-identity.test.mjs test/team-decisions.test.mjs test/run-control.test.mjs`。给前端 F5 一份缺角色和一份不支持模板的真实回执。

### B2 · 首次直接启动团队也能处理文件许可

**Files**　`src/cli/tasks.ts`、`src/app/{capability-probe,graph-team,solo-run}.ts`、`src/backend/{capability-evidence,contracts,read-model}.ts`、`src/profiles/probe.ts`，测试见本卡末尾。

**Interfaces**　从 `runSelectedAgent` 提炼许可预检，输入为项目、实际选中的 `SelectedAgent`、该节点绑定和可注入的 `permissionProbe`，返回 `Promise<{ permissionCapabilityVerified: boolean; permissionBlockReason?: string }>`。把预检作为 `runGraphTeam` 的节点启动依赖，由 `runGraphTask` 提供。

- [ ] 在 `test/capability-evidence.test.mjs` 补 `team_first_write_probes_before_permission`。全新 `dataDir`、已选双配置、走 `runTask` 和受控端口。断言 `assert.equal(probes, 1)`、`assert.ok(writer.capabilities.includes("approve"))`、`assert.equal(deliveriesForKey, 1)`。同一精确配置第二岗位命中缓存。换版本、profile 或指纹后必须重新核实。另测探测失败立即给出原因且待决归零。
- [ ] 单人已做 `hasVerifiedCapability → probePermissionNative → recordCapabilityEvidence`。团队现有 `qualifyScope` 管范围，`runSoloAgent` 对显式 `false` 才拦授权。统一两条入口，在需要原生许可的写岗位启动前传明确结论。探测只在受管临时副本中做一次拒绝往返，按实际 `configId/version/profile/identityHash` 重新评估。并发探测对同一身份合并，写证据按项目串行合并，防止旧配置证据被新配置继承。
- [ ] 只读、文件写、命令审批三条策略分开。`allowFileApproval` 允许空命令清单下的合法文件操作。每个实际目标都要落在本尝试的 `writeScopes` 内。参数无法解析、越界、未列命令、只读写入按现有拒绝规则处理。没有视图时按原绑定复核。许可探测失败的请求立即拒绝并给出阻塞原因，避免等待 180/240 秒。
- [ ] 单人 `request.created` 归属 `pane_lead`，团队取 `bindings[nodeId].paneId`。检查事件和快照的能力、审批项和运行身份一致。通过 `waitForSoloDecision(..., requestKey(ref), signal)` 消费，检查 `port.send` 结果后登记投递状态。`unknown` 保留待核实，禁止重复投递。
- [ ] `conversation.reply` 另用 `src/app/ask-mcp.ts` 和 `src/messaging/ask-*` 的真实问答往返取证。问答有证据才授 `answer`，许可有证据才授 `approve`。B2 先交文件审批，问答用另一条用例和独立结果交给 F4。
- [ ] 复验 `node --test test/capability-evidence.test.mjs test/request-addressing.test.mjs test/scope-gate.test.mjs test/write-authority.test.mjs test/T12.test.mjs`。最后用全新项目直接跑团队，记录探测、批准和拒绝，确保现场没有先跑单人预热。

### B3 · 配置变更由后端一次保存，允许显式解绑

**Files**　`src/core/contracts.ts`、`src/backend/{contracts,service}.ts`、`src/cli/{agents,settings}.ts`、`test/backend-service-dispatch.test.mjs`、`test/receipt-shapes.test.mjs`。

**Interfaces**　建议新增 `project.configure`。根由服务构造参数绑定，负载与正常 `receipt.result` 如下。F1 在用户选定 B 后为 B 建立客户端。

```ts
type AgentChoice = { candidateId: string; model: string | null }
type ConfigurePayload = { member: AgentChoice; lead?: AgentChoice | null }
type ConfigureResult = { projectId: string; root: string; member: AgentRef; lead: AgentRef | null; remembered: boolean }
```

- [ ] 补 `configure_clears_lead_only_on_explicit_null` 和 `invalid_second_choice_keeps_previous_project`。断言 `assert.equal(after.leadAgent, null)`、`assert.deepEqual(afterFailure.agent, before.agent)`、`assert.equal(await lastWorkspace(), rootA)`。复测旧项目没有 `leadAgent`。
- [ ] 省略 `lead` 沿用目标项目原值，`null` 解除绑定，对象重新选择。`project.open` 当前只报告已绑定根。`agent.refresh` 返回 `result.agents`，`agent.models` 返回 `result.providers`。让前端先选择并校验，再一次提交。现有 `agent.select/add` 供 CLI 继续使用。
- [ ] 从 `selectAgent` 拆出只构造候选配置的逻辑。核对候选身份、实际入口、角色和模型，全部通过后持久化一份完整项目状态，再更新最近工作区。正在运行时冻结原绑定，首批可拒绝会破坏活动运行的重配并说明原因。保存失败保留旧项目，最近目录单独写失败时返回 `remembered:false` 与原因，重试只补最近目录。
- [ ] `loadProjectState` 当前对所有读取异常创建空状态。只在明确不存在时初始化。损坏 JSON、访问被拒、数据根错配要保留原文件并返回诊断。验证两个目录配置独立，最近目录更新使用同目录临时文件和替换。跨进程竞争按 B5 串行或校验旧版本。
- [ ] 复验 `node --test test/backend-service.test.mjs test/backend-service-dispatch.test.mjs test/receipt-shapes.test.mjs test/T02.test.mjs test/T03.test.mjs`。给 F1 三个样本，分别是保留、清空和候选失效。

### B4 · 让同屏与独立观察端拿到真实进展

**Files**　`src/backend/{service,event-stream,read-model,recovery}.ts`、`src/cli/tasks.ts`、`src/app/{solo-run,graph-team}.ts`、`test/backend-event-stream.test.mjs`、`test/backend-read-model.test.mjs`。

**Interfaces**　建议 `BackendService.streams(runId?: string): boolean`。未指定运行时报告进程内启动订阅能力。指定运行时只在当前通道能持续收到该运行事件时返回真。`snapshot({runId})` 返回指定运行，未知 ID 明确报告缺失。F3 传递原参数并负责轮询兜底。

- [ ] 写 `independent_observer_sees_new_frames_before_finish`，对同一项目建独立服务 A 和 B，A 启动，B 没有 A 的事件连接。断言 `assert.equal(b.streams(runId), false)`，A 等许可时 B 的快照有对应 `requestKey` 和刚产生的工具消息。与 F3 再做两个真实进程的验收。
- [ ] 目前 `streams()` 只查 `#events`，单人 `onView` 和团队 `writeView` 都有异步落盘路径。让每个运行串行发布不可变视图版本，临时文件唯一、同目录替换，结束时等待写队列排空。失败写入保留上一份好视图并记诊断，防止旧帧覆盖终态。间隔查询拿到空图、半帧和错运行都要测试。
- [ ] 补齐 `run.start` 到 `pane.joined / pane.entry / pane.status` 的正式路径，按实际绑定投影，不重复发送整段历史。请求按新增、决定、关闭或过期发布差量。初次订阅能取到已登记的窗格和授权，丢事件用 `snapshot.invalidated` 促使重读，心跳独立于有效进展。`run.finished` 前保证最终节点、待决和交付状态已经持久化。
- [ ] `snapshotSource` 的 `revision` 是实例内计数，跨进程读快照不要用它判断图版本、抢锁或比较两个进程的事件游标。恢复时核对运行属主，第二个观察者读取活跃运行不应写出中断状态。重复恢复对已标 `unknown` 的请求保持待核实。
- [ ] 复验 `node --test test/backend-event-stream.test.mjs test/backend-read-model.test.mjs test/event-persistence.test.mjs test/recovery.test.mjs`。第一批允许独立进程通过快照跟随。真正共享事件流可在后续认证 IPC 接通后启用，届时再验断线、补齐和去重。

### B5 · 多成员并发前，隔离待决请求、重试身份和停止句柄

**Files**　`src/cli/{tasks,settings}.ts`、`src/app/{graph-team,solo-run}.ts`、`src/backend/{service,contracts,read-model,receipt-store}.ts`、`src/store/{sqlite,outbox}.ts`、`src/messaging/scope-guard.ts`。建议分成身份、决定、停止三次独立评审。

**Interfaces**　沿用 `PlanRef`、`Assignment`、`Route` 和 `RequestRef`。建议内部待决回调改为 `onPending(route: Route, pending: SoloPending[]): Promise<void>`，明确空数组只清理该尝试。对旧单节点回调保留适配。命令仍按 `attempt.stop {runId,nodeId,attemptId,paneId?}` 和 `run.cancel {runId}` 提交。

- [ ] `test/run-identity.test.mjs` 增加 `revision_two_and_retry_get_new_routes`。同一节点第二次执行需 `assert.notEqual(first.attemptId, retry.attemptId)` 且 `sessionId` 更新。`solo-run.ts` 当前构造 `tg_solo / hash-solo / revision:1 / tmp/solo`。正式路径传真实确认图、哈希、版本、输入、权限档和独立目录。`runGraphTask` 与 `runGraphTeam` 共享一次分配的配置和路由，重试先换绑定再启动，保留历史尝试。
- [ ] `test/request-addressing.test.mjs` 补 `clearing_b_keeps_a_pending`。A、B 都是 `nativeId=0`，先决定 B 后快照只剩 A，A 决定后为零。当前 `onPending` 全量覆盖，`onNode(running)` 清空整个列表。按尝试维护待办并聚合，状态按所有活跃节点计算。`request.created` 仅发布新键，终结按原键关闭。
- [ ] 两个 CLI 同时决定时，`decisionLocks` 只能保护单进程，JSON 的读改写可能丢更新。用现有 `openStore`、`decideOnce` 和 outbox 事务登记、占用、投递和确认。保证同一运行只有一条决定消费路径，旧记录按版本从旧文件读取。重复相同答案返回原结果，相异答案冲突，已过期拒绝，未知回执保留待核实。项目状态同样采用单写者或有版本校验的合并，避免全量保存覆盖其他运行。
- [ ] `test/attempt-stop.test.mjs` 加 `late_stop_cannot_target_new_attempt`。校验器已有定位检查，实际 `#aborts` 仍按 `runId:nodeId` 寻址。注册、执行、注销均核对尝试号，异常走 `finally`。跨进程没有属主控制通道时明确返回不可用。请求停止与确认进程已退出分别记录。达到范围配额只阻塞触发者，保留其余待办。`member.revoke`、`member.send` 等接入真实会话句柄后再开放。
- [ ] 复验 `node --test test/run-identity.test.mjs test/request-addressing.test.mjs test/attempt-stop.test.mjs test/run-control.test.mjs test/scope-quota-runtime.test.mjs test/team-decisions.test.mjs test/T08.test.mjs`。另用两个独立进程倒序提交不同决定，在原调用端核对各一次。夹具通过只证明回归路径。

### B6 · 由目标生成可解释、可修改、能真正确认的分工

**Files**　`src/planning/graph.ts`、`src/planning/templates/`、`src/cli/tasks.ts`、`src/scheduler/{lead,assign}.ts`、`src/adapters/runtime-registry.ts`、`src/core/contracts.ts`、`src/backend/{contracts,service,read-model}.ts`。

**Interfaces**　沿用 `draftPlan / validateGraph / confirm`。提议 `task.create` 扩展 `template` 值 `auto`，在后端解析为明确的草图策略，旧模板保留。`task.update` 目前只有 ID 与版本，校验器和服务同步扩展为以下草稿修订输入。新增字段先交前端 F5 一份可渲染样本。

```ts
type DraftEdit = {
  graphId: string
  revision: number
  goal?: string
  delegation?: "auto" | "required" | "lead-only"
  changes?: Array<{
    nodeId: string
    readScopes?: string[]
    writeScopes?: string[]
    acceptance?: string[]
  }>
}
```

- [ ] 在 `test/T09.test.mjs`、`test/backend-service-dispatch.test.mjs` 补 `confirm_rejects_old_graph_revision`。更新草稿到版本 2 后提交版本 1，断言 `assert.match(receipt.detail, /revision/i)`，重读仍为草稿。补 `lead_claim_cannot_remove_required_review` 和 `small_document_change_uses_one_session`。给出明确输入，覆盖跨项目图、环、越界路径、缺验收、空更新。
- [ ] 优先修现有确认路径。`task.confirm` 收到了 `revision`，当前 `confirmTask` 却拿现有图版本调用 `confirm`。将调用者所见版本传到底层，在同一写入边界检查版本和状态。`expectedRevision` 是快照版本，另行处理。确认时冻结岗位、范围、验收、配置集合和哈希，运行前核对。修订产生新草稿、清旧哈希，旧运行继续引用当时的不可变版本。
- [ ] 让 `createTask` 保存 `draft.preview` 中的 `clarifications / reasons / requiresConfirmation / mode`，让 `TaskGraphSnapshot` 可选返回预览。节点补 `inputs / outputs / acceptance / approvalOperations / allowFileApproval` 和建议的执行配置，不能泄露配置凭据。快照按 `graphId` 看新草图时，不能被最近一次旧运行覆盖。旧图缺字段显示未知或明确需要补全。
- [ ] 目标先解析交付物、独立验收、互相依赖、写入重叠、用户硬性要求。只追问改变成果、权限或大量返工的问题。例如“整理下载文件”先确认只出清单或移动。小型明确编辑可直接走已获授权的单节点，独立复核必须有独立会话。Lead 只提案，模型自称能独做无法取消已要求岗位，拒绝出图时按模板或用户列出的交付物生成待确认草稿。
- [ ] `auto` 综合独立交付、依赖、权限与容量。`required` 至少一名非 Lead 有实质成果，要求独立复核时分别绑定作者和复核者。`lead-only` 与独立复核冲突时列明两项约束。当前 `draftPlan` 用项目默认覆盖模板模式，需要保留必需岗位。`chooseLead / chooseConfig / configCanTake` 优先核对固定选择、证据、角色、可用容量，固定人选离线时提示重选。允许同一工具不同会话。单人 `lead` 角色也可能是可写的 OpenCode，DSH 当前配置只读。
- [ ] 统一 `runGraphTask` 的绑定和 `runGraphTeam` 的实际执行配置，避免按角色名称各选一遍。`isProven` 对新岗位需要真实来源的能力。先列出现有 `requiredCapabilities` 与可获得证据的差距，单人文件修改沿用 B2 已验证入口。只在需要主动提问的岗位要求 `conversation.reply`。能力缺失保留 `unknown`，辅助程序/未适配入口仅显示发现线索。
- [ ] 复验 `node --test test/T09.test.mjs test/T10.test.mjs test/runtime-registry.test.mjs test/backend-service-dispatch.test.mjs test/backend-read-model.test.mjs`。给 F5 小任务、待澄清、强制委派缺人、图版本冲突四份快照和回执。

### B7 · 让执行器服从依赖、写范围与验收方式

**Files**　`src/app/{graph-team,solo-run,compose}.ts`、`src/scheduler/{claim,assign}.ts`、`src/planning/{graph.ts,templates/}`、`src/cli/tasks.ts`、`src/workspace/{mode,combine,worktrees}.ts`、`src/host/`。B5、B6 具备后先串行跑通第二类目录，再开放并行。

**Interfaces**　输入是确认的 `TaskGraph`、当前 `Assignment` 和已验收上游产物，输出是每个尝试的文件清单、测试证据或明确阻塞。复用 `registerRun / claimReady / recordDispatch` 的依赖和占用逻辑，运行中绑定写入持久状态。宿主验收节点单独标来源。

- [ ] 在 `test/T24.test.mjs` 增加 `non_csv_paths_follow_confirmed_graph`。放置 `lib/convert.js` 与 `checks/convert.test.cjs`，节点名改成 `design/build/checks/accept`。断言 `assert.deepEqual(changed.sort(), ["checks/convert.test.cjs", "lib/convert.js"])`。工作区内没有 `src/export/`。首轮用受控端口，后续用同一正式入口实跑。
- [ ] 当前 `ORDER`、`runNode("spec"/"implement"/"cases")`、模板 `src/export/` 与 `tests/`、测试文件正则彼此绑定。模板还将 `node --check` 的目标写成单数目录 `test/` 下的 `csv.test.cjs`，与测试岗位获准的复数目录 `tests/` 不一致。把 CSV 限定放回样例，按确认范围生成实现和测试指令，按边传递实际产物。宿主用已登记的验证器、明确相对路径、参数和超时，受管验证副本执行。没有匹配验证器、超时或无测试文件都给具体原因。先支持 JS 目录泛化，再加只读分析与文件验收，最后接文献检索、来源和综述。
- [ ] 从 `chooseMode` 的建议落实真正工作区方式。普通文件夹按本轮意图、项目偏好和交付需求选择，文献、分析及简单改动默认文件副本。需要版本管理时先展示范围并确认初始化。已有仓库识别授权子目录、当前分支、HEAD 和暂存状态。需要工作树时使用已验证的受管路径，记录实际选用方式。每次尝试有独立目录和读写范围。
- [ ] 先测容量为 1 及验收依赖上游产物的串行情况，再测容量为 2 的独立节点。以两个可控端口都到达“已启动”同步点证明重叠。写入冲突、依赖未满足、配置超容量时等待或串行，避免用无条件 `Promise.all` 启动整图。停止或越界超额只影响目标及依赖它的下游。组合验证使用最新有效尝试，失败重试保留其他通过节点，旧产物退出组合。
- [ ] 复验 `node --test test/T10.test.mjs test/T17.test.mjs test/T18.test.mjs test/T20.test.mjs test/T24.test.mjs test/scope-quota-runtime.test.mjs`。保留原 CSV/TSV 回归。两名会话同时发许可，确认反序决定均到正确调用。自动化跳过的现场项单独报告。

### B8 · 交付预览、运行中修正和结束后续办

**Files**　`src/cli/tasks.ts` 的 `deliverRun / seedFromRun`，`src/backend/{service,read-model}.ts`、`src/workspace/{solo-delivery,apply-git,write-journal}.ts`、`src/runs/{revision,followup,lineage,handoff}.ts`、`src/core/contracts.ts`。涉及丢改动风险的交付检查发现失败即提前修复。

**Interfaces**　沿用 `delivery.approve {runId, selectedPaths?}`、`delivery.reject`、`artifact.preview {runId,artifactId}`、`run.start {graphId,baseFrom}`。`receipt.result` 返回 `status/operations/applied/conflicted`，`receipt.detail` 给原因。`task.update` 仅编辑草稿，运行中修正从受影响图派生新草稿并由用户确认。

- [ ] 增加 `denied_seed_never_enters_followup`、`changed_target_detected_before_apply`、`late_decision_after_revision_is_rejected`。断言 `assert.equal(blocked.operations.length, 0)`、`assert.equal(await readFile(changedPath,"utf8"), userText)`。重启服务后重复执行相同命令，核对磁盘与回执都只有一次生效记录。
- [ ] 交付前核实原图、预览来源、相对路径、工作区归属、候选内容哈希、现有目标哈希、权限与前置闭包。省略选择代表全部就绪，显式空数组零操作，非空只应用所列就绪项。先检查整组选中项，已知冲突或缺前置时在写入前阻塞。落盘时逐项复核，若中途发生并发修改，写入日志必须能说明已完成、冲突和待恢复项。拒绝交付后旧批准不得复活。删除只单列报告。
- [ ] Git 路径复用 `previewGit / applyGit`，检查基线和符号分支，包括同一提交切到另一分支、detached HEAD、无首提交与授权子目录。比较用户 index 字节和工作树原有改动。批准写回只应用本轮选中差异，建首提交、发起提交及推送分别需要用户意图。
- [ ] `artifact.preview` 目前直接报未实现。先从真实预览登记 `ArtifactSnapshot`，再按该运行的 `artifactId` 输出相对路径、来源、哈希和受限大小的文本差异。二进制仅摘要。`verification.run` 接受重新执行前要能提供新的退出码与执行时间，旧结果标清来源。前端 F2 可先用现有 `delivery.items`。
- [ ] `seedFromRun` 当前读取全部 `preview.items`。校验来源属于同项目且已完成、允许复用、无冲突、产物仍匹配哈希。已写回从当前目录取，已拒绝或失效的旧文件禁止复用。未写回的已验收文件作为前置，按实际输入计算依赖。A 未交付时追加 B，单交 B 缺 A 必须阻塞，A+B 合选只应用一次。
- [ ] 运行中修正复用 `proposeRevision / activateRevision` 的影响分析，冻结受影响节点、失效相关旧请求、保留未受影响工作并持久化历史映射。完成后续办用 `beginFollowup / resolveInputs` 生成新图、新运行，按本轮复杂度重新分配。内存登记跨进程恢复时从持久记录重建。新尝试默认关闭直接输入。暂停、恢复、撤权及重试后续按真实句柄、可中断点和停止证据分别开放。
- [ ] 复验 `node --test test/delivery-selection.test.mjs test/T15.test.mjs test/T16.test.mjs test/T19.test.mjs test/T21.test.mjs test/T24.test.mjs test/recovery.test.mjs`。给 F6 成功续办、遗漏依赖、原文件冲突、过期请求四个样本。

## 交给前端的最小验收包

1. 在本树运行 `git status --short --branch`、`npm.cmd test`，列明生成的提交和父子顺序、基线分支、改动路径、依赖、真实的测试统计。交接一个完整依赖链，前端先按文件和等价改动核实已有内容。后端树中的旧 UI 仅供本树回归，集成树执行正式入口。
2. **A 单人**　独立临时普通目录中用 OpenCode 编辑 `hello.txt`。快照 `pane_lead` 有 `approve`，原生请求仅收到一次决定，终态零待决，交付前后分别核对原文件。另测一次明确拒绝。留下 `graphId/revision/runId`、配置与版本、脱敏请求键、回执、投递状态和文件哈希。
3. **B 团队冷启动**　DSH 只读 Lead 与 OpenCode 成员，新项目首次直接进入实现和验收。第二窗口在运行中跟随，记录第一帧、许可、决定、验证结果和实际交付状态。同一测试再用无 Lead 和能力失败配置验证清晰的错误信息。真实问答缺证据时单独记录。
4. **C 通用协作**　第二组目录 `lib/` 与 `checks/`，独立会话倒序审批、停一个尝试、运行中更正和未交付成果续办。记录复用节点、前置清单、用户并发改动和暂存区。`completed` 与 `applied` 分别核验。由前端集成树提供候选包 SHA-256，双方引用同一包和同一组运行编号。
5. 失败时记录首个拒绝码、节点、请求归属、可复现命令和具体缺口。回写本树 `WORKLOG.md` 的第一处“工作记录”顶部，给出下一张未完成卡。独立 VM 验收与其他平台移植另行记录。
