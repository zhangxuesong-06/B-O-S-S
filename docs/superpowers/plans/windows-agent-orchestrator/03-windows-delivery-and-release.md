# 工作区、Windows 集成与发行验收

[实施总表与公共契约](../2026-12-03-windows-agent-orchestrator.md) · [产品设计稿](../../specs/2026-11-30-windows-agent-orchestrator-design.md)

T17–T26。卡片编号用于交接，依赖决定派发顺序。所有文件路径从产品工作区根计算，属于计划中的实现位置。勾选框供实施时使用。

**排程提示。** T18 可在 T01 后立即派发。T17 可在 T11 后提前做隔离实验。T25 可以先验证打包工具链，最终交付要用包含 T24 的构建重新打包。

<a id="t17"></a>

## T17　实证 Windows 成员及其子进程的写入边界

P1.2 风险前置 · 负责岗位为 Windows 权限与隔离。前置任务为 [T11](02-scheduling-and-conversations.md#t11)。对应设计验收 12、14、16。

**输入与范围**　T11 宿主、合成项目与相邻目录、当前登录的标准用户、已声明的可读/可写路径和允许操作。

**负责文件**　`native/win/host/scope.cpp`、`src/host/scope.ts`、`src/host/scope-evidence.ts`、`src/host/member-session.ts`、`src/host/member-runner.ts`。原生命令在 `native/win/host/main.cpp`、`native/win/host/CMakeLists.txt` 注册。测试放在 `test/T17.test.mjs`。

**接口与交付物**　`qualifyScope(config, policy, facts): ScopeProof`。按入口、宿主版本、策略与工作区模式证明只读、受限写、命令和网络边界，供调度及工作区宿主检查。

**执行步骤**

- [ ] 在 `test/T17.test.mjs` 写 `child_cannot_write_project`。受管父子都可写指定副本，越界及共享引用的写入失败，用户文件及引用哈希一致。另测禁网工具与额外的允许路径，在真实入口上复跑后才授予写岗位。

  `assert.deepEqual(actual, {"insideWrite":true,"outsideWrite":false,"childOutsideWrite":false,"userRefUnchanged":true})`

- [ ] 先运行 `npm.cmd run verify:task -- T17`，确认失败源于本卡缺失的行为。
- [ ] 先给一个只访问合成文件的 CLI 和其子进程同样的目录限制，尝试写获准文件、同级用户目录、Git 引用/配置、钩子及穿出根的重解析点。记录真实磁盘状态。单独核实取消后全部受管进程已停止。再让该受管测试成员从其尝试通道发送一次模拟管理动作，核对被拒绝且原请求仍待决定，受限身份也不能打开管理凭据。
- [ ] 按实际执行方式登记权限来源。受管 CLI 可走 AppContainer 与 ACL 或把文件操作交宿主执行。OpenCode、DSH 的 ACP 入口优先评估供应商自身策略，分别记录可强制的只读、写入、派生进程及命令限制。模型传输与任务工具联网分别取证，Job Object 用于进程管理。
- [ ] Git 关联工作树共享仓库元数据，先限制对 commonDir 和原目录的写入。失败时换独立对象库副本再测，仍失败则该配置只接已验证可完成的岗位。普通文件副本也通过同一组范围测试。
- [ ] 真实入口消费 T10 确认的 `Assignment`，按 run 和 attempt 建独立副本，映射读写范围、逐次审批操作与私有临时目录。对 ACP 核对实际生效的供应商策略和派生进程边界。证据绑定可执行入口、版本、配置、策略指纹、工作区模式及本次尝试。所需能力未知或失败时阻塞该岗位，调度可改选已获准且有证明的配置。T19、T21 在应用前复核产物来源、获准范围、基线及用户选择。
- [ ] 保留两个无模型测试成员的宿主回归。再从要派工的真实配置启动，在合成普通项目和 Git 项目分别验证只读、合法写入与越界拒绝。B 及其实际子进程分别访问同伴目标、模拟的用户原目录和共享 Git 数据，检查进程身份、操作结果及磁盘指纹，同时取得 A 随后一次合法写入。宿主 `member_workspaces` 已有独立父子写入记录；暂停与继续须从 T15 的实际运行状态取证。
- [ ] 分别记录“强制写入边界”和“可观察越界重试”的能力。对宿主代办请求，保留原调用 ID 并返回决定。直接文件访问按可归属的系统事件关联尝试、进程实例、目标、操作和拒绝结果。证据面板对缺失的父子写入结果显示“未验证”，逐次拒绝缺少来源时显示“重试次数未知”。分别在所选仓库子目录、普通目录留证，交 T23 复验纠正和暂停。
- [ ] 运行 `npm.cmd run verify:task -- T17` 验证合成用例，再运行 `npm.cmd run verify:task -- T17 --machine` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　交按实际配置区分的 ScopeProof 及失败动作。真实供应商进程或子进程范围未知时标记未验证，T24 至少要有能完成其写入岗位的受控配置。

<a id="t18"></a>

## T18　识别工作区并在写入前选择文件管理方式

P0.2 · 负责岗位为工作区策略。前置任务为 [T01](01-foundation-and-protocols.md#t01)。对应设计验收 1、11、13、15。

**输入与范围**　所选目录、用户本轮明确要求、项目偏好和交付物类型。开发可注入已核实的 Git 绝对路径。

**负责文件**　`src/workspace/inspect.ts`、`src/workspace/mode.ts`、`src/workspace/git-client.ts`。测试放在 `test/T18.test.mjs`。

**接口与交付物**　`inspectWorkspace(selected): WorkspaceFacts`、`chooseMode(facts, intent, preferences): ModeProposal`、`selectGit(project, candidates): GitClient`。返回获准范围、所属工作树、管理方式、理由及待确认动作。

**执行步骤**

- [x] 在 `test/T18.test.mjs` 写 `mode_is_not_headcount`。两个检索成员收集 PDF 返回 files，一人要求可推送历史返回 init-project。父仓库子目录返回其真实根与较窄写入范围。无权限识别时不产生建仓动作。

  `assert.deepEqual(actual, {"literature":"files","onePersonWantsHistory":"init-project","inaccessibleRepoAutoInit":false})`

- [x] 先运行 `npm.cmd run verify:task -- T18`，确认失败源于本卡缺失的行为。
- [x] 用 rev-parse 识别根、当前工作树、commonDir、分支或分离状态、HEAD/无首提交。支持 .git 为文件和选中子目录。访问失败与确实无仓库分状态。 Git 缺失且存在仓库标记时保留待核实状态，先提供用户可选的客户端。
- [x] 判定优先级为本轮要求、项目偏好、所需交付。读答、收资料或小改可走文件模式。需要项目分支、历史或重叠改动可提议在原目录建仓。预览列明 .git 位置、分支及待选首提交文件。
- [x] 解析包内 Git 绝对路径和可选系统 Git，限制环境只传给对应子进程。仓库需要特定过滤器/签名/钩子时检查兼容性，提示选经核实的客户端。本单只给出提案。
- [x] 运行 `npm.cmd run verify:task -- T18` 验证合成用例，再运行 `npm.cmd run verify:task -- T18 --machine` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　交目标目录、候选 Git 路径、模式与理由的样例，供 T09 作预览、T19/T20/T22 在确认后执行。

<a id="t19"></a>

## T19　普通文件夹交付、冲突与中断恢复

P1.2 · 负责岗位为文件交付。前置任务为 [T08](01-foundation-and-protocols.md#t08)、[T17](#t17)、[T18](#t18)。对应设计验收 1、7、15。

**输入与范围**　通过的 ScopeProof、合成普通目录、所选目标及来源、原先缺失状态或文件指纹。

**负责文件**　`src/workspace/files.ts`、`src/workspace/write-journal.ts`、`native/win/host/files.cpp`，并在 `native/win/host/main.cpp`、`native/win/host/CMakeLists.txt` 注册本卡命令。测试放在 `test/T19.test.mjs`。

**接口与交付物**　`stageFiles(attempt, input): ArtifactRef[]`、`previewFiles(selection)`、`applyFiles(preview, approval): ApplyReceipt`、`recoverWrites(runId)`。T21 复用受保护的写回流程。

**执行步骤**

- [ ] 在 `test/T19.test.mjs` 写 `same_filename_and_crash`。两成员交同名 PDF，选择一份不覆盖同名已有文件。改配置时外部用户先保存，原字节不变。三份交付中断重启后已应用项不重复，未知内容不被回滚。

  `assert.deepEqual(actual, {"externalEditPreserved":true,"alreadyAppliedRepeated":0,"unknownContentRolledBack":false})`

- [ ] 先运行 `npm.cmd run verify:task -- T19`，确认失败源于本卡缺失的行为。
- [ ] 读取获准输入并记录路径、内容哈希和文件身份。每次尝试写自己的交付目录。将新增与修订、二进制/文本、同名候选及部分选择呈现给用户。
- [ ] 宿主先预检整批，再逐项核对。新增独占创建。替换在能排除并发写入/替换的句柄保护下核对身份与内容，先持久化备份与意图，再完成写入、刷新及登记。锁、重解析点变化或无法安全替换时给出冲突与另存选项。
- [ ] 在第 2 项写入前和写入后分别制造中断。恢复时比较实际文件与原始/目标指纹，只对明确状态继续。第三种内容留给用户。撤回也先核对后续编辑。
- [ ] 运行 `npm.cmd run verify:task -- T19` 验证合成用例，再运行 `npm.cmd run verify:task -- T19 --machine` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　交逐项收据、冲突副本和恢复前后指纹。用户目录及应用目录都无需为这类任务创建 Git 仓库。

<a id="t20"></a>

## T20　建立 Git 任务基线与独立工作树

P1.2 · 负责岗位为Git 工作树。前置任务为 [T08](01-foundation-and-protocols.md#t08)、[T17](#t17)、[T18](#t18)。对应设计验收 4、12、14、16。

**输入与范围**　T18 确认的既有仓库、用户选择纳入的本地修改、T17 对该模式的写入证明。

**负责文件**　`src/workspace/git-baseline.ts`、`src/workspace/worktrees.ts`、`src/workspace/artifacts.ts`。测试放在 `test/T20.test.mjs`。

**接口与交付物**　`captureBase(facts, selection): BaseRef`、`openAttempt(base, approvedInputs, proof): WorkArea`、`sealAttempt(area): ArtifactRef`、`releaseAttempt(area, receipt)`。

**执行步骤**

- [ ] 在 `test/T20.test.mjs` 写 `detached_history_and_binary`。从同一提交开两个尝试，用户分支 OID 及原索引不变。B 建在 A 已验收改动上，B 补丁只含 B。释放尝试后在新目录重建文本和二进制，哈希相同。

  `assert.deepEqual(actual, {"userHeadUnchanged":true,"userIndexUnchanged":true,"childContainsParentDeltaTwice":false,"restoredBinaryMatches":true})`

- [ ] 先运行 `npm.cmd run verify:task -- T20`，确认失败源于本卡缺失的行为。
- [ ] 记录工作目录、目标分支、提交、相关暂存项、用户选入的暂存及磁盘版本、未跟踪文件和指纹。构造不可变的任务基线，保留试验记录，保护原目录和原索引。
- [ ] 写节点按尝试建分离 HEAD 工作树，必要时用已验证的独立副本。只读审查共享不可写快照。后继节点叠加已验收依赖，记录自己的父产物与有效起点。
- [ ] 导出相对本尝试起点的差异，包含新增/删除、二进制与必要元数据。保存可重建基线、产物和验证记录后，并且写进程停止，才清理宿主创建的工作树。
- [ ] 运行 `npm.cmd run verify:task -- T20` 验证合成用例，再运行 `npm.cmd run verify:task -- T20 --machine` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　交基线说明、补丁摘要、提交号与重建证据。无法取得一致快照或路径权限时保留诊断和原现场。

<a id="t21"></a>

## T21　组合、复验并把增量交到用户分支

P1.2 · 负责岗位为Git 集成与交付。前置任务为 [T16](02-scheduling-and-conversations.md#t16)、[T19](#t19)、[T20](#t20)。对应设计验收 4、6、14、16。

**输入与范围**　T16 的依赖闭包、T20 初始现场及节点补丁、T19 写入日志、用户本次选择的交付与授权。

**负责文件**　`src/workspace/combine.ts`、`src/workspace/apply-git.ts`、`src/workspace/publish-view.ts`。测试放在 `test/T21.test.mjs`。

**接口与交付物**　`verifyCombination(base, artifacts, checks): Verification`、`previewGit(target, selected): DeliveryPreview`、`applyGit(preview, approval): ApplyReceipt`。交付状态独立于 git commit/push。

**执行步骤**

- [ ] 在 `test/T21.test.mjs` 写 `staged_line_preserved`。同一文件第 2 行暂存、第 11 行未暂存、成员改第 20 行，应用后 index 差异逐字节一致。外部改第 20 行、同 OID 换分支、A+B 仅选 B 三种情况都须阻止错误交付。

  `assert.deepEqual(actual, {"indexBytesUnchanged":true,"appliedMemberLines":[20],"sameOidWrongBranchAccepted":false})`

- [ ] 先运行 `npm.cmd run verify:task -- T21`，确认失败源于本卡缺失的行为。
- [ ] 按依赖拓扑顺序在验证工作树应用唯一的产物，不要把父增量重复打入。运行允许的测试，保存命令、目录、退出码和组合差异。冲突或失败时保留两方并退回相关节点。
- [ ] 相对当前用户目录生成最终差异。应用前复核所选目录、分支、提交、相关索引项及文件指纹，核对 Git 锁及过滤器。预检补丁，再按 T19 的保护和恢复规则仅写磁盘内容，保留用户暂存项。对未验证的特殊文件操作显示冲突。
- [ ] 展示已绑定的远端、推送 URL、上游及目标分支，隐去凭据。用独立客户端向本机裸仓库演练用户自行提交和推送、非默认远端与非快进拒绝。产品发布入口仍沿用用户现有 Git/IDE。
- [ ] 运行 `npm.cmd run verify:task -- T21` 验证合成用例，再运行 `npm.cmd run verify:task -- T21 --machine` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　交组合测试、工作目录 diff、原索引核对、接收端分支历史。应用成功不代表已经提交或推送。

<a id="t22"></a>

## T22　按授权建项目仓库并处理无首提交状态

P1.2 · 负责岗位为Git 初始化与兼容。前置任务为 [T18](#t18)、[T20](#t20)。对应设计验收 11、14、15。

**输入与范围**　T18 显式建仓提案、用户选择的路径及其版本、项目级身份/签名/钩子要求。

**负责文件**　`src/workspace/init-project.ts`、`src/workspace/first-commit.ts`。测试放在 `test/T22.test.mjs`。

**接口与交付物**　`initProject(proposal, approval): WorkspaceFacts`、`prepareFirstCommit(facts, selectedVersions)`、`commitFirst(preview, approval): CommitReceipt`。

**执行步骤**

- [ ] 在 `test/T22.test.mjs` 写 `unborn_index_survives`。路径 x 的暂存版为 A、磁盘版 B，另有已暂存 y。分别选择 A 和 B 建首提交，检查该树只含选择的 x，y 仍暂存且工作目录现状保留。只授权 init 时没有提交。

  `assert.deepEqual(actual, {"firstTreePaths":["x"],"unselectedYStaged":true,"initOnlyCommitCount":0})`

- [ ] 先运行 `npm.cmd run verify:task -- T22`，确认失败源于本卡缺失的行为。
- [ ] 写入前重新识别目录与父仓库，防止刚被外部初始化时重复建仓。只授权初始化时停在 unborn。预览初始分支、身份及将纳入的内容。
- [ ] 暂存版与磁盘版不同时展示两版，用户选哪一份就使用哪一份。用隔离临时索引准备选择并核对树对象，更新正式分支时验证旧状态，保留其他暂存项。沿用已核实的项目规则。配置要求的签名/钩子无法满足时停在预览。若正式提交后暂存文件的现场已变，报告并保留记录，以核对后的状态恢复。
- [ ] 从普通目录过渡时先核实在途写入、再更新 WorkspaceFacts。先前未应用产物按新基线复核。用户远端已有独立历史时展示从克隆目录导入选定成果的方法。
- [ ] 运行 `npm.cmd run verify:task -- T22` 验证合成用例，再运行 `npm.cmd run verify:task -- T22 --machine` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　交初始化前后事实、首提交内容及 git status。遇到并发分支变化、锁或项目要求无法满足时不推进引用。

<a id="t23"></a>

## T23　实跑单人、单次委派和两个并发请求

P1.1 出口 · 负责岗位为跨工具集成验收。前置任务为 [T04](01-foundation-and-protocols.md#t04)、[T05](01-foundation-and-protocols.md#t05)、[T07](01-foundation-and-protocols.md#t07)、[T14](02-scheduling-and-conversations.md#t14)、[T15](02-scheduling-and-conversations.md#t15)、[T17](#t17)。对应设计验收 1、2、3、7、8、12。

**输入与范围**　T04/T05/T07 的实测报告和可选的 T06。从获准集合选至少两款能覆盖岗位的工具。同款多会话要有不同原生会话 ID。

**负责文件**　`src/app/live-bindings.ts`、`src/app/team-run.ts`、`src/cli/tasks.ts`、`test/scenarios/live-team.mjs`、`src/app/compose.ts`。测试放在 `test/T23.test.mjs`。

**接口与交付物**　`attachLivePorts(configs, capabilities)`，以及独做、一个委派、两成员倒序处理三份真实转录。T24、T26 复用此场景。

**执行步骤**

- [ ] 在 `test/T23.test.mjs` 保留固定应答和同会话续答用例，另设 `strict_user_reverse_roundtrip`。记录两种工具身份、三个真实会话、两个原调用同时挂起的时间段、B 的原生许可响应和 A 的显式澄清结果，含最终回复之前的公开事件。逐条匹配原调用标识、用户决定、对端回执及随后进展。

  `assert.deepEqual(actual, {"toolsAtLeastTwo":true,"overlapObserved":true,"realLeadForwardedBoth":true,"matchedNativeReceipts":2})`

- [ ] 先运行 `npm.cmd run verify:task -- T23`，确认失败源于本卡缺失的行为。
- [ ] 从 `task create → confirm → run → run watch` 验证真实团队入口。用固定应答端先覆盖含空格的普通项目、启动异常、预算阻塞及再次运行。源目录和副本目标分离，配置样本只写入私有副本，每次尝试使用独立标识。检查用户原文件、运行状态及失败原因。让返回阻塞和抛出异常都能在重新打开后读出正确状态。
- [ ] 分阶段验收真实适配器启动。先单进程、空 MCP 取得原生会话 ID，再验证尝试副本、A 的宿主 MCP 和双会话共存。每阶段设期限，失败后核实本次传输及子进程退出，记录失败阶段与脱敏诊断。建会话检查只发握手请求；模型回合留给严格往返。
- [ ] 启动实际 Lead，先独做一个小任务，再派一个独立审查。记录用户原话、确认图、开始及结束前的公开事件。至少一个会话能收普通成员消息并单独验证显示/排队状态。在 T14 的 compose 中注册真实适配器和路由，走正式 CLI 客户端。
- [ ] 并行场景指定 A 经原调用询问“末行要不要换行”，B 对合成文件发起 `node --check test/csv.test.cjs` 的原生许可。任务图、夹具路径和逐次审批操作保持一致，管理区从实际原生请求取命令与目标并与授权核对。两份都待答后向一个成员发普通补充，再先处理 B、后回答 A。核实转问出现在真实 Lead 会话、两人从原调用继续。若供应商直接放行或其策略无法配置，记为未见原生许可，由合格候补承担岗位。
- [ ] 移除 `test/scenarios/live-team.mjs` 的预设决定和解析失败后的默认批准、默认澄清答案。走 T14 管理入口，用户决定前断言 B 待答、发回许可决定数及命令执行数均为 0。随后用户批准一次或拒绝 B，再在 Lead 处回答 A。A 可用厂商显式提问或已验证的宿主 `ask_user`。自动化经同一入口输入时标注模拟用户，报告以对端回执核实结果，单独保存同会话普通续答的证据。
- [ ] 另跑拒绝一次、Lead 正在忙、取消单个成员、断开并重进窗口。普通消息不得解除许可，控制只影响目标尝试。核对真实 ID、时间、退出与文档所称的进展。
- [ ] 按设计验收 12 用 T17 的配置，从正常入口复跑 B 收到纠正后仍越界写 A 模块。T12 只对可归属的独立拒绝计数，重传去重，T13 向 Lead 汇总一项，T15 暂停 B 并核实停点。用实际磁盘、待办队列、Lead 收件与两个节点的后续事件核对越界写入 0 次、由此产生的用户审批 0 条、Lead 阻塞摘要 1 项、独立的 A 继续。范围内需逐次询问的命令仍各有用户决定。只有 ACL 拒写证据时，保留隔离结果，自动暂停项待验。
- [ ] 运行 `npm.cmd run verify:task -- T23` 验证合成用例，再运行 `npm.cmd run verify:task -- T23 --machine --live` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　可由任意合格组合完成，不指定品牌主持。如果首选失败，先用 T06 或 T07 经同样验证的备选。仍无组合则报告缺哪个能力，界面和文件交付可独立继续。

<a id="t24"></a>

## T24　端到端串起真实 CSV、修正和验收后追加

P1.2 集成 · 负责岗位为产品集成。前置任务为 [T16](02-scheduling-and-conversations.md#t16)、[T19](#t19)、[T21](#t21)、[T22](#t22)、[T23](#t23)。对应设计验收 1、2、3、4、5、6、7、10、13、15、16。

**输入与范围**　设计附录 B 的 CSV 图、T23 合格配置、临时 Git 项目与普通资料目录。通过应用正常入口运行。

**负责文件**　`src/app/workflow.ts`、`test/scenarios/csv-project.mjs`、`test/scenarios/folder-delivery.mjs`、`src/app/compose.ts`。测试放在 `test/T24.test.mjs`。

**接口与交付物**　`runWorkflow(confirmedPlan, bindings)` 接通阶段产品，并交真实完整运行记录、已验收产物和跨轮差异。

**执行步骤**

- [ ] 在 `test/T24.test.mjs` 写 `csv_three_rounds`。用应用入口取得格式约定、两份补丁及可重跑的测试命令。依赖增量各应用一次，用户原暂存差异不变。普通目录的资料场景核对项目及应用数据目录均未为这项任务建仓。

  `assert.deepEqual(actual, {"csvFixtureBytesMatch":true,"duplicateAppliedArtifacts":0,"originalIndexPreserved":true,"lastSmallTaskWorkers":0})`

- [ ] 先运行 `npm.cmd run verify:task -- T24`，确认失败源于本卡缺失的行为。
- [ ] 用小配置走一次 Lead 独做。用简单文献夹具交付资料、来源表和综述。再用图示 CSV 要求实现/测试分别交补丁，组合验证中文表头、带逗号字段、空字段，显示实际结果。在 T23 的真实绑定上装配工作区与交付服务，发布包复用同一入口。
- [ ] 执行中改默认文件名，观察受影响节点暂停并复验、独立检查继续。一次运行让测试失败后退回原节点。检查此前许可不通用、旧结果不覆盖新尝试。
- [ ] CSV 先验收且尚未应用，在原对话追加 TSV。人工核对单选 TSV 的结果，随后一次选择 A+B，对比当前工作目录和用户 index。再追加小改，验证岗位数可降至 Lead 一人。
- [ ] 运行 `npm.cmd run verify:task -- T24` 验证合成用例，再运行 `npm.cmd run verify:task -- T24 --machine --live` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　交任务图版本、会话关联、差异和最终收据。报告明确指出哪些实例来自真实模型。直接拼接离线转录只能用作回归。

<a id="t25"></a>

## T25　制作离线可启动的 Windows 可解压包

P1.2 发行工程 · 负责岗位为 Windows 打包。前置任务为 [T11](02-scheduling-and-conversations.md#t11)、[T14](02-scheduling-and-conversations.md#t14)、[T20](#t20)、[T22](#t22)。对应设计验收 1、9、11、14。

**输入与范围**　已编译 CLI/宿主、通过测试的 Node 24 运行时与标准 MinGit、可分发依赖及对应来源。

**负责文件**　`native/win/launcher/main.cpp`、`packaging/windows/build.ps1`、`packaging/windows/manifest.json`、`packaging/windows/third-party.md`。测试放在 `test/T25.test.mjs`。

**接口与交付物**　ZIP 根含 `boss.exe`、应用程序、私有 runtime、MinGit、宿主、许可证和版本/哈希清单。输出散列及可复现构建指令。

**执行步骤**

- [ ] 在 `test/T25.test.mjs` 写 `portable_no_system_git`。移动整个解压目录后仍能启动，在该进程中解析到包内 Git，外部新终端的 git 路径和全局设置前后一致。程序不需要管理员或 WSL。

  `assert.deepEqual(actual, {"startsAfterMove":true,"chosenGitInsideZip":true,"externalPathChanged":false,"requiresSystemNode":false})`

- [ ] 先运行 `npm.cmd run verify:task -- T25`，确认失败源于本卡缺失的行为。
- [ ] boss.exe 按自身目录定位 Node 与程序，工作目录仍由用户选。固定并核验架构、版本和 SHA-256。打包 SQLite 所需组件、原生宿主和提供来源的第三方材料。构建机入口约定为 `pwsh -File packaging/windows/build.ps1 -BuildId <构建号> -OutDir <发行目录>`，产物清单同时列出启动器、Node、宿主、MinGit 和应用文件的哈希。
- [ ] 只给子进程设置必需的私有环境和 Git 绝对路径。从快捷方式、PowerShell、CMD 及含空格和中文的安装目录启动。验证不依赖系统 Node/Git，已有 Git 的 PATH 和配置保持用户原值。
- [ ] 在无系统 Git 且离线的标准账户上跑本地文件、SQLite 重开和 MinGit 任务。核实计划支持的 hooks、过滤器、LFS 或签名需要的外部依赖，项目可改用系统 Git。打包候选交 T26 时注明所用产品构建号。
- [ ] 运行 `npm.cmd run verify:task -- T25` 验证合成用例，再运行 `npm.cmd run verify:task -- T25 --machine` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　交可识别的 ZIP 候选、解压启动记录、许可证/来源及散列清单。最终发行测试须对包含 T24 的同一构建重新打包取证。

<a id="t26"></a>

## T26　在独立 Windows 环境决定是否达到 v0.1

P1.2 发布出口 · 负责岗位为独立发布验收。前置任务为 [T03](01-foundation-and-protocols.md#t03)、[T06](01-foundation-and-protocols.md#t06)、[T23](#t23)、[T24](#t24)、[T25](#t25)。对应设计验收 1、2、3、4、5、6、7、8、9、10、11、12、13、14、15、16。

**输入与范围**　基于 T24 构建并由 T25 打包的同一 ZIP 与 SHA-256、设计附录 A 的 16 项、独立人员保管的已安装样本对照表。同时接收 T06 的无 TUI 能力报告。某一品牌仅支持观察时如实展示，关键岗位由通过实测的配置覆盖。

**负责文件**　`test/scenarios/release-audit.mjs`、`test/fixtures/windows-acceptance.json`。测试放在 `test/T26.test.mjs`。

**接口与交付物**　`release-report.json` 按验收号列 pass/fail/blocked、构建 hash、环境和证据位置，并给出允许发布或仍待验证的结论。

**执行步骤**

- [ ] 在 `test/T26.test.mjs` 写 `audit_requires_live_and_hash`。将任一决定性真实用例换成回放，或把测试报告换成另一 ZIP 的哈希，发布出口必须显示未通过。只有全部 v0.1 适用用例及真实关键路径有证据才通过。

  `assert.deepEqual(actual, {"allSixteenAccountedFor":true,"acceptReplayAsLive":false,"acceptOtherZipHash":false})`

- [ ] 先运行 `npm.cmd run verify:task -- T26`，确认失败源于本卡缺失的行为。
- [ ] 使用干净标准用户档案验证发现和设置，覆盖有/无系统 Git、非默认盘和带空格地址、同名转发器、卸载残留、无 TUI、便携程序补录及跨机重绑。离线本地用例和已获授权的在线模型用例分别运行。
- [ ] 使用发行包的正常入口复跑单人、跨工具倒序、人工作用域、CSV 交付与续办。按主文覆盖表补跑其余用例，包括用户现场保护、切分支、崩溃恢复与附录 A 各细项。核对两套 Git 和本机裸接收端历史。
- [ ] 逐项锁定实测产物，不同构建的可复用资料只能作佐证。记录未覆盖平台、认证/扩展、具体工具能力与失效项。修复后重跑关联用例及同构建的发布关键路径。
- [ ] 运行 `npm.cmd run verify:task -- T26` 验证合成用例，再运行 `npm.cmd run verify:task -- T26 --machine --live` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　交 16 行验收表与清晰的缺口归属。未验证的可选品牌功能按实际能力展示。影响必需岗位的缺口阻塞发行。
