# 任务图、调度、真实对话与续办

[实施总表与公共契约](../2026-12-03-windows-agent-orchestrator.md) · [产品设计稿](../../specs/2026-11-30-windows-agent-orchestrator-design.md)

T09–T16。卡片编号用于交接，依赖决定派发顺序。所有文件路径从产品工作区根计算，属于计划中的实现位置。勾选框供实施时使用。

<a id="t09"></a>

## T09　把目标整理成可确认的任务图

P0.2 · 负责岗位为任务设计与校验。前置任务为 [T08](01-foundation-and-protocols.md#t08)、[T18](03-windows-delivery-and-release.md#t18)。对应设计验收 1、10、13。

**输入与范围**　设计附录 B 的 CSV 图、T18 的工作区事实及文件管理建议、项目偏好和用户原话。

**负责文件**　`src/planning/graph.ts`、`src/planning/policy.ts`、`src/planning/templates/change-and-verify.json`、`src/planning/templates/single-edit.json`、`src/planning/templates/literature.json`。测试放在 `test/T09.test.mjs`。

**接口与交付物**　`draftPlan(goal, facts, preferences): Draft`、`validateGraph(graph): Issue[]`、`confirm(graph, expectedRevision): PlanRef`。确认产物含内容哈希、岗位、权限及获准配置集合。

**执行步骤**

- [ ] 在 `test/T09.test.mjs` 写 `lead_refuses_dag`。要求实现与独立复核、Lead 声称独做，断言未确认或仍有必需岗位。导入含环或引用不存在产物的图会返回具体节点。已知错字模板可生成一个授权节点。

  `assert.deepEqual(actual, {"cyclicGraphAccepted":false,"missingArtifactAccepted":false,"typoNodeCount":1})`

- [ ] 先运行 `npm.cmd run verify:task -- T09`，确认失败源于本卡缺失的行为。
- [ ] 实现模板、单节点、用户导入与草稿修改。校验节点 ID、岗位、无环依赖、输入产物确由上游产生、权限与验收字段、独立作者/审查者约束。确认时冻结本版。
- [ ] 将已知模板或用户明示单节点、目标/范围/验收可追溯及权限齐备作为独做直通条件。自动/必须委派/仅 Lead 单独计算。独立交付、写入冲突、依赖与容量进入理由。
- [ ] Lead 把“整理下载”擅自解释为移动文件时保留草稿并转问预览还是移动。Lead 拒绝出图时恢复模板必需岗位，或以用户列出的各项产物起草可编辑节点，待确认字段明确标出。
- [ ] 运行 `npm.cmd run verify:task -- T09`，核对具名断言，保存运行记录。

**交接与失败处理**　交三个可运行样例（单改、文献、CSV）及各自预览。推断不了依赖时留待用户澄清，调度器只接收 confirmed。

<a id="t10"></a>

## T10　选择 Lead、匹配成员并领取节点

P0.2 · 负责岗位为调度。前置任务为 [T03](01-foundation-and-protocols.md#t03)、[T08](01-foundation-and-protocols.md#t08)、[T09](#t09)。对应设计验收 1、8、10、13。

**输入与范围**　已确认图、合格配置及剩余容量、用户权限、上一轮负责人和同类交付验收记录。

**负责文件**　`src/scheduler/lead.ts`、`src/scheduler/assign.ts`、`src/scheduler/claim.ts`。测试放在 `test/T10.test.mjs`。

**接口与交付物**　`chooseLead(pool, preference, history): Selection`、`claimReady(runId): Assignment[]` 和 `recordDispatch(assignment, outcome)`。用事务关联节点、所有者、尝试及调度来源。

**执行步骤**

- [ ] 在 `test/T10.test.mjs` 写 `one_claim_per_attempt`。两个领取者同时请求同一节点，仅一条新尝试。自动 Lead 持续两轮相同。固定 Lead 不可用不自动换人。两项必需交付中少一项时整轮不能完成。

  `assert.deepEqual(actual, {"claimedAttempts":1,"fixedLeadReplaced":false,"emptyDeliveryAccepted":false})`

- [ ] 先运行 `npm.cmd run verify:task -- T10`，确认失败源于本卡缺失的行为。
- [ ] 先按权限、配置有效性和岗位必需能力过滤。Lead 须通过持续对话与转问验证。自动优先沿用前任，再比较同类验收证据、容量及稳定顺序，固定 Lead 缺席显示原因。同一机器只要一名 Lead 合格就能开小任务。两款工具的要求仅用于真实跨工具验收。
- [ ] 按已验收的依赖和产物释放节点。用事务领取并计入并发，处理并行调用和重试。同款工具可开不同会话，独立复核时不同成员身份须满足图的约束。
- [ ] 由调度器派发已确认的实质委派并写来源。拒绝、未启动、无合格人选、无实质产物或许可证失效分别显示状态，不能以 Lead 的自报完成替代证据。
- [ ] 运行 `npm.cmd run verify:task -- T10`，核对具名断言，保存运行记录。

**交接与失败处理**　交派工轨迹及每次入选/排除理由。权限或容量不足的节点应能等待或显式阻塞。

<a id="t11"></a>

## T11　建立当前用户后台、IPC 和进程生命周期

P0.2 · 负责岗位为 Windows 进程宿主。前置任务为 [T01](01-foundation-and-protocols.md#t01)、[T08](01-foundation-and-protocols.md#t08)。对应设计验收 7、12。

**输入与范围**　T01 启动参数与路由，T08 事件和游标，标准 Windows 用户测试环境。

**负责文件**　`src/daemon/main.ts`、`src/daemon/ipc.ts`、`src/host/windows.ts`、`native/win/host/main.cpp`、`native/win/host/process.cpp`、`native/win/host/pipe.cpp`、`native/win/host/CMakeLists.txt`。测试放在 `test/T11.test.mjs`。

**接口与交付物**　`startDaemon(dataDir)`、`client.connect(projectId, afterSeq)`、`spawnManaged(config, scope): ProcessHandle`、`stopManaged(handle): StopReport`。为 T12/T14/T17 提供可靠宿主。

**执行步骤**

- [ ] 在 `test/T11.test.mjs` 写 `launcher_exits_first`。父进程结束而受管子进程仍活时不能报已停止。核实整个尝试停止后才可改派。两个客户端断线重连后同一事件只显示一次。另一用户/远程客户端不能发管理命令。

  `assert.deepEqual(actual, {"orphanStillAliveMeansStopped":false,"secondDaemonCreated":false,"duplicateVisibleEvents":0})`

- [ ] 先运行 `npm.cmd run verify:task -- T11`，确认失败源于本卡缺失的行为。
- [ ] 用每用户命名管道，显式限制 DACL 和本机客户端。用实际登录身份标识实例、协商接口版本。并发启动两个前台仍只有一个后台写库。初次连接拟使用带长度上限的 UTF-8 JSON 消息，校验版本、请求 ID 和发送方角色后才交给调度器。
- [ ] 用受控参数和工作目录启动进程，将其置入 Job Object 后再运行，记录句柄、进程创建时间和归属。界面断开不终止后台。先请适配器取消，再核对受管子进程是否仍存活。受管句柄带进程创建时间，旧 PID 单独不构成存活证明。
- [ ] 演练后台异常退出、PID 复用、启动器先退子进程仍活、原会话可恢复或不可恢复。界面重连从游标继续。原进程或外部服务作用范围不明时保持“停止待核实”。
- [ ] 运行 `npm.cmd run verify:task -- T11` 验证合成用例，再运行 `npm.cmd run verify:task -- T11 --machine` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　交进程和管道的真实 Windows 记录。Job 测试只证明生命周期，写入或网络边界由 T17 独立验证。

<a id="t12"></a>

## T12　让真实 Lead 转问并正确回传原调用

P0.2 → P1.1 · 负责岗位为会话与请求路由。前置任务为 [T10](#t10)、[T11](#t11)。对应设计验收 3、7、12。

**输入与范围**　T01 RuntimePort、T08 幂等事务、T10 派工记录、T11 会话连接。测试使用 A/B 两个独立会话和一个 Lead。

**负责文件**　`src/messaging/router.ts`、`src/messaging/lead-mailbox.ts`、`src/messaging/member-channel.ts`、`src/messaging/ask-user.ts`。测试放在 `test/T12.test.mjs`。

**接口与交付物**　`receiveRequest(ref, original)`、`forwardToLead(ref)`、`answer(ref, decision)`、`sendMember(route, text)`。分别投递成员普通消息、澄清答复和原生许可。状态包括收到、待送达、已送达、已决定、结果不明和失效。

**执行步骤**

- [ ] 在 `test/T12.test.mjs` 写 `reverse_two_requests`。A 在连接 1 发 ask(7)，B 在连接 2 发 permit(7)。给 B 发普通补充，两个请求仍待答。先拒绝 B 再答 A，B 仅收一次 native deny，A 收原澄清文本，Lead 留两份带来源记录。

  `assert.deepEqual(actual, {"order":["B:permit:7:deny","A:ask:7:reply"],"duplicateNativeDecisions":0,"ordinaryTextGrantedPermission":false})`

- [ ] 先运行 `npm.cmd run verify:task -- T12`，确认失败源于本卡缺失的行为。
- [ ] 成员发生显式提问或原生许可时持久化原文、命令及范围，再将带来源的请求送入实际 Lead 会话。Lead 是真会话，不能由 UI 合成其转述。忙/离线时排队。后台先回派工收据，允许 Lead 结束当前回合再接收。
- [ ] 区分 ask、permit 和普通用户输入。无原生结构化澄清的入口可选用注册到该尝试的宿主提问工具，按其原工具调用回传，配置须实测。许可只凭绑定原操作的管理区决定发回。
- [ ] 同会话普通直发需单独能力及设置许可。挂起时可排到下回合，普通消息附发件人并同步 Lead。重复决定复用记录，过期请求拒绝，外部回执不详走 T08 对账。
- [ ] 运行 `npm.cmd run verify:task -- T12`，核对具名断言，保存运行记录。

**交接与失败处理**　交含完整关联键的顺序图或逐事件转录。只有自然语言日志或回执不可定位时该入口不得承担这类岗位。真实 Lead 往返由 T23 复跑。

<a id="t13"></a>

## T13　绘制可浏览、可控的同屏真实会话界面

P0.3 · 负责岗位为终端交互。前置任务为 [T12](#t12)。对应设计验收 2、3、12。

**输入与范围**　T12 带来源的事件、能力和操作接口。合成 1/2/3 会话、无 TUI、忙碌的 Lead 和挂起许可。

**负责文件**　`src/ui/layout.ts`、`src/ui/transcript.ts`、`src/ui/management.ts`、`src/ui/relationships.ts`。测试放在 `test/T13.test.mjs`。

**接口与交付物**　`renderView(state, size): Frame`、`reduceView(state, event): ViewState`、`handleUiAction(action): UiCommand[]`。供 CLI 与真实会话集成。

**执行步骤**

- [ ] 在 `test/T13.test.mjs` 写 `scroll_does_not_type`。依次滚动、搜索、展开三次，子进程收到的输入为 0。许可挂起时焦点切到另一窗格，批准仍绑定原请求。只有心跳不能前移有效进展。窄窗仍可切换回原会话。

  `assert.deepEqual(actual, {"inputBytesFromBrowsing":0,"approvalTarget":"original-request","heartbeatAdvancedProgress":false})`

- [ ] 先运行 `npm.cmd run verify:task -- T13`，确认失败源于本卡缺失的行为。
- [ ] Lead 独做全窗，实际成员加入才分屏。窗格显示原任务、公开消息、工具操作、结果、近期有效进展及时间。提供依赖、来源和下一接手者的跳转。成员多时分页。
- [ ] 使滚动、放大、搜索、复制、展开工具或公开摘要全在本地处理。新消息不打断向上回看。纯文本只回放有证据的内容。单向、单次和无 TUI 的协议端分别渲染。
- [ ] 成员输入默认关闭，开启后仍按 conversation.send 与当前回合可投递性显示输入框或排队。管理区单独处理许可、停止、撤权和改派。修改范围进入 Lead 的修订流程。
- [ ] 运行 `npm.cmd run verify:task -- T13`，核对具名断言，保存运行记录。

**交接与失败处理**　交固定事件转录、可重放的终端帧与按键断言。模拟内容显式标注。真实呈现的证明留给 T23。

<a id="t14"></a>

## T14　接通设置向导、项目 CLI 和重入会话

P0.3 · 负责岗位为CLI 产品整合。前置任务为 [T03](01-foundation-and-protocols.md#t03)、[T10](#t10)、[T11](#t11)、[T13](#t13)、[T18](03-windows-delivery-and-release.md#t18)。对应设计验收 1、2、8、9、13。

**输入与范围**　设置目录、用户选定工作区、T09 草稿/确认接口、T10 选择结果、后台管道和 T13 视图。

**负责文件**　`src/cli/main.ts`、`src/cli/tasks.ts`、`src/cli/settings.ts`、`src/app/compose.ts`。测试放在 `test/T14.test.mjs`。

**接口与交付物**　`node dist/cli/main.js` 是开发入口。实现设计附录 B 的 `task create/show/validate/confirm/run` 与 `run watch`、可供脚本消费的 `--json`。T25 封装为 boss.exe。

**执行步骤**

- [ ] 在 `test/T14.test.mjs` 写 `resume_same_project`。从含空格的目录启动、选模板、确认并运行、关界面再 watch，同一个 runId 的待答仍在，后台进程未重复。PowerShell、CMD 的 JSON 模式解析为相同字段。

  `assert.deepEqual(actual, {"sameRunAfterWatch":true,"daemonCount":1,"pendingRequestRestored":true})`

- [ ] 先运行 `npm.cmd run verify:task -- T14`，确认失败源于本卡缺失的行为。
- [ ] 从当前目录或用户所选目录开项目，可先存第一条目标再发现工具。向导可显示能力证据、登录/用量影响，编辑启动参数、profile、并发、Lead、分工、成员输入及文件/权限偏好。
- [ ] 连接现有后台或启动一份，按项目缓存复核入口。脚本创建的草稿在首次交互时绑定 Lead。run 返回 runId 并进入会话，watch 可按游标重入。
- [ ] 把确认、审批、撤权和停止编成明确动作。CLI 脚本模式返回同一对象。覆盖找不到 Lead 时保存目标、用户选择便携工具、重开后看到原待答项。
- [ ] 运行 `npm.cmd run verify:task -- T14` 验证合成用例，再运行 `npm.cmd run verify:task -- T14 --machine` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　交开发入口演示和命令退出码。无真实配置时该卡可用标识为合成的会话，产品不会把合成配置自动注册给用户。

<a id="t15"></a>

## T15　处理计划修正、中断与 Lead 交接

P1.1 · 负责岗位为运行控制与恢复。前置任务为 [T10](#t10)、[T11](#t11)、[T12](#t12)。对应设计验收 5、7、8、12。

**输入与范围**　当前版本、撤权或目标变化、T08 事务、T11 停止证据、T12 待答请求。

**负责文件**　`src/runs/revision.ts`、`src/runs/reconcile.ts`、`src/runs/handoff.ts`。测试放在 `test/T15.test.mjs`。

**接口与交付物**　`proposeRevision(runId, change)`、`activateRevision(runId, expectedRev)`、`reconcileRun(runId)`、`handoffLead(runId)`。产出受影响节点及可继续的证据。

**执行步骤**

- [ ] 在 `test/T15.test.mjs` 写 `late_permission_is_stale`。重写 A 的验收条件后到达旧许可，断言 A 新尝试未获授权、未受影响的 B 继续。模拟固定 Lead 离线，原请求仍绑定成员。自动接任后只能由当前 Lead 提案。

  `assert.deepEqual(actual, {"approvalInheritedByNewAttempt":false,"unaffectedB":"running","fixedLeadAutoReplaced":false})`

- [ ] 先运行 `npm.cmd run verify:task -- T15`，确认失败源于本卡缺失的行为。
- [ ] 按依赖、使用过的产物、目录、权限和验收变更确定受影响集合。暂缓相应派工、旧许可与交接，保留现场。只有停点可核实后才切换图版本。独立节点可继续。
- [ ] 修订在事务里发布。迟到输出归旧尝试，失效许可不可用于新回合。撤回未确认修订可从核实位置续做。“停止待核实”时不得在同工作区同时启用替补。
- [ ] Lead 失联先恢复。自动模式只从本轮获准配置选继任，固定模式保存目标和请求等用户决定。继任看到确认图、获验收产物及原绑定请求。
- [ ] 运行 `npm.cmd run verify:task -- T15`，核对具名断言，保存运行记录。

**交接与失败处理**　交前后版本差异、关联尝试和恢复决策日志。副作用未知保留恢复项。

<a id="t16"></a>

## T16　在原项目对话续办并保存跨轮依赖

P1.1 → P1.2 · 负责岗位为交付与续办规则。前置任务为 [T08](01-foundation-and-protocols.md#t08)、[T09](#t09)、[T10](#t10)、[T15](#t15)。对应设计验收 5、6、7。

**输入与范围**　原轮已交付/已验收/已应用状态、ArtifactRef、当前文件基线摘要和可恢复的会话配置。

**负责文件**　`src/runs/followup.ts`、`src/runs/lineage.ts`。测试放在 `test/T16.test.mjs`。

**接口与交付物**　`beginFollowup(parentRunId, intent): FollowupDraft`、`resolveInputs(selected, current): DependencyPreview`。给 T21/T24 返回去重的依赖闭包与按轮分组的差异来源。

**执行步骤**

- [ ] 在 `test/T16.test.mjs` 写 `followup_needs_pending_csv`。同一对话有两个 runId，B 依赖尚未写入的 A，只选 B 时没有写授权。A+B 各出现一次。再次只改默认文件名可由 Lead 独做。

  `assert.deepEqual(actual, {"runs":2,"dependsOn":["CSV"],"tsvOnlyCanApply":false,"duplicateInputs":0})`

- [ ] 先运行 `npm.cmd run verify:task -- T16`，确认失败源于本卡缺失的行为。
- [ ] 区分解释原决定、退回未验收节点、已验收后新开关联运行、失败后继续。重新判断人数、范围和文件模式，尽可能复用原成果与原作者。
- [ ] 用身份、配置、授权、工作区、基线和支持恢复的证据决定是否续用原生会话。不符时新开并移交产物、决定及测试。新调用重新判断许可。
- [ ] 把“已验收未应用的 CSV → 新增 TSV”存成产物依赖。按用户当前版本区分已应用、需应用、冲突，预览可一次选择 A+B。仅选 B 且前置缺失时保留待决定。
- [ ] 运行 `npm.cmd run verify:task -- T16`，核对具名断言，保存运行记录。

**交接与失败处理**　交跨轮关联、负责人/会话续用理由及预览。物理补丁是否可在当前目录应用要等 T21 复核。
