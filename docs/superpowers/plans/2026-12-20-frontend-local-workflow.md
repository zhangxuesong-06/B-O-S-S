# B-O-S-S 前端接手指导 · 本机任务、同屏管理与交付 Implementation Plan

> **For agentic workers**　接手实现时使用 `superpowers:subagent-driven-development` 或 `superpowers:executing-plans` 逐卡推进。每个 `[ ]` 都是待做事项。

**Goal**　用户双击 B-O-S-S 后，能选对工作区、看懂派工、持续看到各 Agent 的进展，在同一管理区处理请求，最后只交付自己选中的文件。

**Architecture**　CLI、菜单和终端界面共享 `FrontendClient`。后端拥有任务、会话、工作区和交付状态，前端渲染快照与公开事件、保存浏览状态并发送命令。默认使用结构化窗格，原生终端只消费后端提供的受管屏幕。

**Tech Stack**　Node.js ≥ 24.0.0、TypeScript、`node:test`、PowerShell、进程内 `serviceTransport`。本轮验收环境为本机普通 Windows 用户。

**Spec**　[产品规格 §2–5](../specs/2026-11-30-windows-agent-orchestrator-design.md) · [架构规格 §5、§10](../specs/2026-12-08-frontend-backend-architecture-design.md) · [原计划 Task 3、6、8、9](2026-12-08-frontend-backend-architecture.md) · [后端配套指导](../../../../B-O-S-S-backend/docs/superpowers/plans/2026-12-20-backend-local-workflow.md)

## 接手先看这里

- 本树 `E:\DSH WorkSpace\B-O-S-S`，分支 `frontend/task6-cli-client`，核查点 `f2e0b99`。它是包含后端的集成树，也是打包入口。后端树 `E:\DSH WorkSpace\B-O-S-S-backend`，核查点 `1e0e9b9`。两树同级时可直接打开配套链接。
- 12 月 18 日安装验收见 [WORKLOG](../../../WORKLOG.md)。`a187169` 构建的安装版由 `D:\Apps\B-O-S-S\boss.cmd` 启动。`run_547fa495-f540-4362-b9f9-606ff4496696` 验证了 OpenCode 2.5.1 主菜单单人修改、一次文件审批、另一次交付批准和菜单回看。`run_232a893e-bef2-4746-b37a-b4afb3650039` 验证了独立 CLI 决定与交付。原始超时已转为回归项。
- 当前菜单 1 只在配置独立 Lead 后才提供团队选项。团队按 `spec → implement → cases → verify` 顺序运行，实现限 `src/export/`，测试限 `tests/`，宿主执行 JS 测试。旧 CSV/TSV 成功记录可用于复验。当前安装版团队冷启动、跨进程连续刷新仍待验证。
- 旧日志里的“前端无待办”对应当时的契约迁移。12 月 15 日 `NEXT` 与 `TO/FROM` 文件留作历史定位。已集成的后端提交以两树文件比较为准。

| 顺序 | 前端可独立动手 | 接入后端的条件 | 用户验收 |
| --- | --- | --- | --- |
| 第一批 | F1 配置草稿、F2 回执、F3 双进程复现 | B1 启动预检、B2 冷启动许可、B3 配置保存、B4 数据刷新 | 能换目录、回看和交付，第二个窗口能跟上进度，失败原因可见 |
| 第二批 | F4 正式运行接入管理区、F5 用现有图画确认页 | B4 事件、B5 并发身份、B6 图提案与派工 | 同一窗口显示关系、窗格和待办，用户能批准正确的请求 |
| 第三批 | F6 续办、修正和成员操作 | B7 按依赖调度、B8 续办和产物 | 换一个项目也能分工，追加工作能说明沿用了哪些成果 |

第一批从 **F2** 开始，已有回执可直接回归。F1 的输入和 F3 的独立观察器可同时开发。配套指导中标为提案的接口等共享定义和样本到位再接生产入口。

## Global Constraints · 文件归属与兼容性

- 前端维护 `src/cli/{home,setup,main,key-pick,watch-tui}.ts`、`src/frontend/`、`src/ui/`、`test/T13.test.mjs`、`test/T14.test.mjs`、`test/key-pick.test.mjs`。后端维护 `src/core/contracts.ts`、`src/backend/`、`src/app/`、`src/cli/{tasks,agents,settings,model-catalog}.ts` 和共享回执测试。跨界需求给出输入、期待输出和失败样例，由文件负责人修改。
- 共享契约现为 1/1。`src/frontend/contracts.ts` 复用共享类型并保留客户端扁平命令，`FrontendClient.send()` 封装 `commandId / projectId / type / payload`。协议改动同时核对共享类型、后端校验、真实结果、前端校验、回放夹具及旧记录兼容性。`bridge.ts` 只作兼容参考。
- 终端内容只取公开消息、工具调用和可见结果。默认成员输入关闭。浏览只改变本地状态。Lead 可以解释与转发问题，审批目标始终取后端给出的原请求。
- 区分发现候选、可启动入口、已验证能力与当前岗位授权。显示产品、入口、配置模型和实际报告模型。未报告就显示“模型未报告”。DSH 是宿主工具名，模型取自配置和会话回报。当前写岗位优先复验 OpenCode，DSH 按只读 Lead 使用。
- 兼容 `setup --workspace`、`--goal`、`--yes`、`--approve`、`--json`、非 TTY、旧运行及中文含空格路径。普通交互默认拒绝权限和写回。窗口退出、取消任务、拒绝一次工具操作、拒绝最终交付是四种独立意图。

## Review Focus · 五个容易误判的结果

| 输入 | 正确结果 | 归属 |
| --- | --- | --- |
| A 有 Lead，切到 B 后取消，或 B 选定入口已消失 | 默认目录与 A 的人员不变，B 没有半套配置 | F1 |
| 命令完成但交付 `blocked`，或明确全不选 | 显示业务原因和实际写入数，零选择零写入 | F2 |
| 另开窗口，第一帧尚未生成，任务中途收到许可 | 观察者可见等待、工具、待批和终态，退出观察不会停止任务 | F3 |
| 两个成员同 `nativeId`，用户切换窗格后倒序处理 | 每次只返回到选中请求，方向键和搜索零输入 | F4 |
| 旧图确认页收到新版本，或上一轮的批准迟到 | 刷新新图并重新确认，旧决定不能推进新尝试 | F5、F6 |

## 执行方法

先运行 `git status --short --branch`。每卡先在标出的测试文件写下命名回归。每次改动后从本树执行 `npm.cmd run build`，成功后运行该卡 `node --test ...`。红灯要命中所列断言，绿灯要求目标用例实际执行且失败数为 0。一个可独立审查的改动对应一条提交或明确的未提交文件清单。完成一张卡就把命令、结果、剩余依赖写到本树日志。

### F1 · 菜单 3 能真正换目录、保存配置和解除 Lead

**Files**　`src/cli/home.ts` 的 `runHome`，`src/cli/setup.ts` 的 `SetupOptions / runSetup / chooseFromCatalog`，`src/frontend/contracts.ts`，`test/T14.test.mjs`、`test/key-pick.test.mjs`。

**Interfaces**　为 `SetupOptions` 增加 `defaultWorkspace?: string` 与 `configureOnly?: boolean`。固定参数仍为 `workspace?: string`。对接 B3 提议的 `project.configure`。`member` 与新选 `lead` 传 `{candidateId, model}`。省略 `lead` 沿用目标项目，显式 `null` 解除绑定。列表读取 `agent.refresh → result.agents` 和 `agent.models → result.providers`。

- [ ] 先补 `home_reconfigure_switches_root_without_starting_task`。以真实子进程从 A 选菜单 3，输入带空格的 B，仅保存。断言 `assert.equal(reopened.project.root, rootB)`、`assert.equal(reopened.runs.length, 0)`，重启后显示 B。补 `cancel_reconfigure_preserves_previous_lead` 和 `explicit_clear_removes_lead`，分别核对 A 的原 `agentId` 和显式清空后的 `null`。
- [ ] 复现旧行为。`home.ts` 把 `state.root` 当作固定 `workspace` 传入，`setup.ts` 跳过问目录、提前记住根目录，选 0 时也可能保留原 Lead，保存后还会进入首任务。
- [ ] 菜单 3 传可编辑的当前根目录作默认值。先选目标目录，再向目标项目读取成员与 Lead。成员、供应商、模型、强度和 Lead 都先暂存在向导里。Lead 提供“沿用当前项目 / 解除绑定 / 另选”。整次取消直接返回原菜单。无可枚举模型时允许手输或使用工具默认。
- [ ] 对新根构造绑定该根的客户端并 `open()`。现有 `project.open` 仅报告服务已绑定的根。保存交给 B3，一次成功后重读项目并关闭旧客户端。若保存失败，展示原因并保留原菜单。若项目已保存而 `result.remembered === false`，显示“项目已保存，重启仍会打开旧目录”，仅重试记录最近目录。向导重配允许只保存。首次配置仍可明确选择立即开始任务。
- [ ] 把 `setup.ts` 中直接发现、枚举模型、选择成员和写最近目录的调用逐步收回服务。B3 前可先交付可取消的选择器和输入测试。选择列表提示入口状态和能力缺口，排除 Codex 内部辅助进程。
- [ ] 复验 `node --test test/T14.test.mjs test/key-pick.test.mjs`。覆盖同目录重配、换目录、取消、无效路径、固定 `--workspace`、显式清空 Lead 和旧项目缺 `leadAgent`。

### F2 · 把任务结果、交付预览和写回结果分开显示

**Files**　`src/frontend/cli-shell.ts` 的 `decideDelivery / legacyWatch`，`src/cli/home.ts` 菜单 2，`src/cli/setup.ts` 的 `runGoalWizard`，`src/cli/main.ts` 的 `run deliver`，`test/T13.test.mjs`、`test/T14.test.mjs`。

**Interfaces**　复用 `BackendSnapshot.delivery.items` 与 `ClientReceipt`。建议新增 `formatDeliveryReceipt(receipt: ClientReceipt): string[]`，所有交互入口共用。保留脚本的 JSON 字段。差异正文等 B8 的 `artifact.preview`。

- [ ] 补 `home_last_delivery_reports_business_status`，构造 `receipt.status = completed`、`result.status = blocked` 和前置文件提示，断言 `assert.match(output, /blocked/)`、`assert.doesNotMatch(output, /交付：completed/)`。再覆盖 `denied/conflict/applied`、未知回执和旧嵌套结果。
- [ ] 修正菜单 2 多取一层 `result.result.delivery.status` 的问题。先处理命令 `rejected/failed/unknown`，仅完成后读 `result.status`，兼容 `result.delivery.status`。展示 `receipt.detail`、`result.applied/conflicted` 与 `operations[]`，缺数据时重取指定运行并标注未核实。
- [ ] 交付前显示相对路径、创建/替换、冲突、待应用数和单列删除数。删除条目只报告。提供全部就绪、勾选文件、暂不处理、拒绝交付。暂缓零命令，拒绝才发 `delivery.reject`。无明细但有待应用数量时先刷新，提示预览无法读取。
- [ ] `delivery.approve` 省略 `selectedPaths` 代表全部就绪，传数组只处理所选，空数组代表零文件。全不选默认留在预览。冲突时显示每个文件实际结果。后端仍在处理前置依赖时展示具体缺项。
- [ ] 复验 `node --test test/T13.test.mjs test/T14.test.mjs test/receipt-shapes.test.mjs test/delivery-selection.test.mjs`。真实验收另做一次只选 A、B 保持原值，以及批准前用户手改 A 的冲突场景。

### F3 · 第二个终端能跟随同一个运行

**Files**　`src/cli/main.ts`、`src/cli/watch-tui.ts`、`src/frontend/service-transport.ts`、`src/frontend/client.ts`、`test/T13.test.mjs`、`test/T14.test.mjs`。

**Interfaces**　沿用 `BackendTransport.streams?(runId?: string): boolean` 和 `ViewSource.start/read/close`。建议新增 `snapshotViewSource(client: FrontendClient, runId: string): ViewSource` 给独立观察器。B4 提供按运行判断推送可达性的服务方法。

- [ ] 补 `watch_second_process_follows_pending_and_finish`。进程 A 经正式服务启动可控会话，在输出第一条工具事件前等待测试信号。进程 B 启动 `run watch <id> --tui`。放行 A，等 B 看见工具和待批，再由 A 决定。断言 B 在关闭前收到终态和零待决。使用同步信号和有限超时。
- [ ] 当前每次 CLI 都新建 `EventStream`，`streams` 仅检查实例，`clientViewSource.read()` 反复返回本进程的 `client.view`。B4 前，独立 `run watch` 优先按运行串行刷新后端快照，同进程启动器继续用订阅。
- [ ] B4 后把 `runId` 透传给服务。真实可达时订阅，否则轮询 `client.reload({runId})`。沿用约 250 ms 绘制间隔，同一观察者只允许一个未完成的读取。短暂失败保留上次画面并显示过期，恢复时校验 `projectId/runId`。未知运行不能跳到最新一次。旧文件来源限兼容旧记录。
- [ ] 观察器独立于持有 `startRun` 的客户端。`reload` 会重建视图、清空 `finished` 和重订阅。保留本地焦点、搜索、展开和滚动位置，丢弃已关闭或切换运行前的迟到结果。`q` 退出观察，恢复终端并关闭本观察器。
- [ ] 复验 `node --test test/T13.test.mjs test/T14.test.mjs test/backend-event-stream.test.mjs`。加入无第一帧、另一次运行同时结束、观察中断再打开、窄屏中文、观察退出后 A 仍运行。

### F4 · 新建任务后进入同屏界面，管理区统一接收请求

**Files**　`src/cli/{setup,watch-tui}.ts`、`src/frontend/{client,cli-shell}.ts`、`src/ui/{relationships,layout,transcript,management}.ts`、`test/T13.test.mjs`、`test/T14.test.mjs`。

**Interfaces**　复用 `startRun`、`client.onChange/browse/act/send`、`listApprovals/findApproval/managementCommands`、`renderRelationships`、`renderView`。B4 发布窗格事件，B5 保证多请求独立。非 TTY 继续使用逐条 `createDecisionPrompter`。

- [ ] 写 `dashboard_browsing_sends_zero_commands`、`reverse_two_permissions_after_focus_change`。两窗格同原生编号，滚动搜索后 `assert.equal(sent.length, 0)`，先批 B 后拒 A，`assert.deepEqual(sent.map(c => requestKey(c.payload.request)), [keyB, keyA])`。重复事件只显示一次。
- [ ] 在 `run.started` 后取得这次运行的初始快照，展示目标与依赖、Lead 和成员窗格、集中待办区。标题显示岗位、工具/实际模型、节点、当前动作、最后有效进展。区分等依赖、运行、等许可、等答复、待验收、失败、阻塞、结束。仅心跳时维持原进度时间。验证由宿主执行时标“宿主验收”。
- [ ] `startRun` 以本次 `result.runId` 锁定完成事件。测试另一运行先结束、本次 `run.finished` 早于回执和视图重载覆盖 `finished` 三种时序。按运行保存终态直到调用方取走。优先复用现有订阅，持续事件缺口才重取快照。
- [ ] 把键盘交给唯一输入控制器。菜单 `readline`、全屏 raw mode、回答文本编辑按阶段交接，异常和退出一律恢复。用完整键序列处理方向键，修掉 `includes(ESC)` 使方向键退出的问题。建议 Tab 切焦点、方向键翻阅、`/` 搜索、Enter 展开或查看选中待办、`q` 离开观察。输入文本时按字面收录 `q`。交互式全屏与逐条提示器互斥。
- [ ] 管理区显示转问来源、原节点、范围和操作。选中后以完整 `RequestRef` 重新定位并检查能力，开启决定前再次核对当前尝试。批准、拒绝和回答各发一条原请求命令。`0` 条命令、拒绝、未知、已记录、已送达分别反馈。遇未知先核回执。未验证 `conversation.reply` 时显示原因。
- [ ] 停单成员走 `attempt.stop`，停止整轮走 `run.cancel`，只在后端能触达该执行进程时开放。提交后等待停止证据。`member.revoke`、重试、输入开关和暂停恢复等服务尚未接通，按后端执行能力逐个开放。终端接管须有有效租约。
- [ ] 复验 `node --test test/T13.test.mjs test/T14.test.mjs test/run-control.test.mjs test/attempt-stop.test.mjs`，包括快速启动并结束、切焦点、未知回执、同一请求收到两次、Ctrl+C 清理和退出后回主菜单。

目标布局示例，名称和进度取真实运行。单节点时全宽，窄屏保留当前会话、待办计数和切换入口。

```text
目标  为 lib/ 增加转换函数     约定 ✓ → 实现 + 独立测试 → 宿主验收
Lead · DSH · 约定已交付       │ 实现 · OpenCode · 等文件许可
输入格式与示例已发给两名成员    │ 工具  修改 lib/convert.js
                              ├────────────────────────────
                              │ 测试 · OpenCode · 编写用例
                              │ 最近进展  已读取边界样例
管理区  实现请求写入 lib/convert.js       查看范围   本次批准   拒绝
```

### F5 · 从一句目标进入可确认的任务图

**Files**　`src/cli/{home,setup,main}.ts`、`src/frontend/{contracts,cli-shell}.ts`、`src/ui/relationships.ts`、`test/T13.test.mjs`、`test/T14.test.mjs`。

**Interfaces**　先读 `task.create` 的 `result.task.graphId/revision/preview`，再按 `graphId` 获取 `TaskGraphSnapshot`。使用 B6 扩展的 `task.update` 与图字段。确认发送 `task.confirm {graphId, revision}`。运行用 `run.start {graphId, baseFrom}`。

- [ ] 写 `draft_requires_confirmation_before_team_start`、`stale_graph_revision_requires_refresh`。多节点待确认、含澄清或用户取消时，`assert.equal(calls.some(c => c.type === "run.start"), false)`。旧图拒绝后保留原需求和最新草案。
- [ ] 解决 `runGoalWizard` 创建后立刻确认的问题。明确小修改且后端判定可直接开始时保留短路径。需要分工、存在权限变化或目标含糊时，显示建议人数、理由、角色与配置、读写目录、审批操作、依赖、交付物、验收方式。阻塞项给出补配、改目标、调整范围的动作。
- [ ] 用户选择自动、必须委派或仅 Lead。按 B6 提案，自动选模板对应 `task.create.template = auto`，分工约束使用草稿的 `delegation`。旧服务保留原模板选择。指令要求独立复核时，保留独立岗位。用户改动经后端生成新图版本，确认使用刚显示的图版本。`snapshot.revision` 与 `graph.revision` 分开处理。
- [ ] 在 B6 前明确标注当前 JS 模板范围。文献任务可展示规划，缺执行器时展示阻塞。选图查询要校验返回的 `graphId`，已有旧运行时尤其要验证当前草稿没有被旧图替换。
- [ ] 复验 `node --test test/T09.test.mjs test/T13.test.mjs test/T14.test.mjs`。用“只改 README 的标题”“整理下载文件”“为 lib/ 增加转换函数并独立验收”三条输入对照。

### F6 · 从结果继续工作，区分追加和运行中修正

**Files**　`src/cli/{home,setup,main}.ts`、`src/frontend/{contracts,cli-shell}.ts`、`src/ui/{relationships,management}.ts`、`test/T14.test.mjs`。依赖 B8。

**Interfaces**　复用 `snapshot.runs`、`reload({runId})` 和 CLI 的 `--base-from`。历史选择器围绕 `runId` 工作，修正影响与前置文件以服务投影为准。

- [ ] 补 `followup_keeps_selected_run_and_explicit_prerequisites`。打开较早 A 后产生新运行 B，点击续办仍引用 A。已拒绝的前置不能使用，已写回的内容从当前目录获取，未写回但通过验收的内容列出依赖。
- [ ] 从运行详情提供“基于此结果继续”，说明复用、重做、前置与冲突。运行中更正先显示受影响节点和新权限，用户确认后按 B8 切换版本。旧待办从管理区失效，同一任务窗口保留历史。
- [ ] 成员默认只读。待服务接入 `member.input.enable/member.send` 后提供显式开关，显示接收者、会话和审计来源。切换尝试后恢复只读。结果型 CLI 显示命令结果与状态，终端窗格只对接有租约的输入。
- [ ] 复验 `node --test test/T14.test.mjs test/T15.test.mjs test/T16.test.mjs test/T24.test.mjs`，旧许可重放应被拒绝，追加一处小改可以缩回单节点。

## 联调与交接清单

1. 用相同基线交换后端提交清单、父提交、变更文件、契约版本、正常与拒绝样本、测试输出。先做 `git diff --name-status backend/contracts-snapshot-events frontend/task6-cli-client -- src test`，逐项比对共享模块。遇同名不同内容先比语义，按依赖次序集成。用明确文件名暂存本卡，保持别人的交接文件各自独立。
2. 自动化用 `test/tmp-root.mjs` 创建临时根。A/B 两个目录测试为子进程指定临时 `LOCALAPPDATA`，清空该子进程的 `BOSS_DATA_DIR`，让根目录各自映射项目。单项目复现时两个进程可共享该轮独立的 `BOSS_DATA_DIR`。`last-workspace.json` 单独受 `LOCALAPPDATA` 控制。现场联调用独立临时配置和测试项目，保留用户日常目录与快捷方式。测试 CLI 从对应项目目录启动。
3. 先在集成树执行 `npm.cmd test`，记录通过、失败、跳过及原因。再用 `node tools/package-internal.mjs --out dist-package/boss-local-review.zip` 构建新候选包，已有同名包时另起唯一文件名，核对 `Get-FileHash -Algorithm SHA256`。从新目录解压后运行其 `boss.cmd`。主菜单与独立终端都使用同一个候选包。
4. **验收 A**　普通文件夹 `hello.txt` 从 `hello` 改成 `BOSS local`。首次许可后原文件仍为 `hello`，最终交付后才改变。再测拒绝工具、拒绝交付，回菜单 2 核对每次最新状态和待决数。菜单 3 从 A 切 B 后重开核对。
5. **验收 B**　新项目直接选 DSH 与 OpenCode，跳过单人预热。先用原 JS 任务验证审批、进度、宿主测试与写回。第二个终端从同一项目运行 `boss.cmd run watch <run-id> --tui`。在任务未结束时看见实际输出，关闭观察后主任务继续。记录两个进程各自看到的请求与终态。
6. **验收 C**　B6/B7 后用 `lib/convert.js` 和 `checks/convert.test.cjs`。并行时倒序决定两个同编号请求，检查停止只影响目标尝试。B8 后在前一轮未写回时追加一项，单选缺前置应阻塞。用户同时改动一个目标文件，核对该文件原文与 Git 暂存区。每一批只按实际跑过的场景报结论。
7. **给后端的回报**　写明集成提交、包 SHA-256、入口、配置版本、`graphId/revision/runId`、现场动作、预期与实测、回执业务状态、剩余待决和实际写回文件。失败附最短复现，先保存脱敏现场再触发恢复。优先定位第一个错误回执。日志记录实际验证环境，独立 VM 和其他操作系统另排。
