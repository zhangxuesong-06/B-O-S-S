# B-O-S-S Windows 原生单机版实施计划

> **给执行者。** 子智能体按单张任务卡工作，可采用 `superpowers:subagent-driven-development`。同一工程师连续执行可采用 `superpowers:executing-plans`。卡中复选框在真正实施、取得证据后勾选。每次派发同时携带本页的公共契约、对应卡片和上游交接记录。

**目标。** 用户在 Windows 上解压并打开一个文件夹，将目标交给真实 Lead。小事由 Lead 独做。需要分工时，同屏显示参与者的真实会话。用户经 Lead 澄清、在管理区决定许可，最终接收可验证、可选择应用的文件或 Git 差异。

**架构。** 每用户的本地后台负责发现、会话、调度与状态，前台是原生终端界面。协议适配器提供已验证的能力，工作区宿主隔离写入并交付成果，SQLite 保存任务及请求的来龙去脉。

**技术起点。** 建议 Node.js 24、TypeScript、npm、`node:test`、SQLite、Windows 命名管道和 Job Object，发行时随包提供 Node 和 MinGit。首个构建样本建议为 Windows x64。需要 Win32 句柄操作的部分建议采用小型 C++ 宿主。SQLite 先验证随包 Node 的 `node:sqlite`，接口不满足时在 T08 对同一套事务测试更换驱动。这些是本计划的工程选择，需用目标构建验证。[Node SQLite](https://nodejs.org/api/sqlite.html) · [Windows 命名管道访问控制](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights)

**设计依据。** [Windows 原生单机 v0.1 设计评审稿](../specs/2026-11-30-windows-agent-orchestrator-design.md)。该稿定义用户体验与 16 项验收。本文把它拆为 26 张首版卡和 4 张后续卡。2026-12-03 工作区内已有设计与 OpenRig 研究副本。下文的产品文件、脚本、可执行程序和测试命令是实施时要建立的交付物。

## 1. 派发入口与执行边界

1. 从下表选择前置交付齐备的一张卡。发给执行者的是具体任务号、负责文件、获准的测试环境和上游收据。角色按工作内容命名，可由任意具备所需能力的 agent 或工程师承担。
2. 执行者先复现卡里的缺失行为，再实现指定接口，跑正例、反例及要求的现场用例。评审者从正常入口复跑，以收据、原调用、磁盘状态或测试退出码验收。文档中的产品功能均待实现。
3. T01 负责共享契约和构建入口，功能卡维护自己的实现与测试。需要改变公共接口时给出字段差异、受影响卡号与迁移方法，由负责该接口的卡统一修改。涉及共用入口的变更顺序见第 3 节。
4. 产品项目、研究副本、用户选中的工作区分别处理。合成仓库、恢复演练与探测材料均使用独立测试目录。若未来开发工作区已纳入版本控制，交接附本卡提交或 diff。仍是普通目录时，可用文件清单、哈希和测试收据交接。

| 分册 | 可派发工作 |
| --- | --- |
| [开发基础、工具发现与真实协议](windows-agent-orchestrator/01-foundation-and-protocols.md) | T01–T08 |
| [任务图、调度、真实对话与续办](windows-agent-orchestrator/02-scheduling-and-conversations.md) | T09–T16 |
| [工作区、Windows 集成与发行验收](windows-agent-orchestrator/03-windows-delivery-and-release.md) | T17–T26 |
| [v0.1 以后的工作区、终端与平台扩展](windows-agent-orchestrator/04-platform-extensions.md) | T27–T30 |

### 项目共同约束

- 首版是 Windows 原生单机、每次一个所选文件夹。已有仓库、仓库内子目录和普通文件夹都可开工。文件管理方式和分工人数分别判定。
- 常规任务没有最低成员数。用户确认目标、依赖、权限和验收。已确认的必需委派由本地调度器执行。任何候选的宿主、配置模型和回合报告模型分别保存。
- 成员窗格默认可浏览，普通直发是可选设置和独立能力。成员提问与原生许可由真实 Lead 转问，管理区的决定必须送回原请求。公开摘要、单向输出、最终结果按实际能力展示。
- 导入偏好不能转移本机授权和凭据。发现安装记录、命令实际可运行、能干某项工作分别留证。恢复、取消、停止、文件写权限同样分别验证。
- 用户验收、应用到目录、Git 暂存、提交和推送是独立动作。默认交付产生未暂存修改。外部编辑、仓库锁或无法证明写回条件时保留用户现场和候选成果。
- 只在已获准账号、目录、网络及模型用量范围内做现场验证。P0 传输或 UI 模拟通过不等于真实协作通过。真实请求失败时给出可执行的降级路径和受影响的阶段出口。

### 优先复核的五种失败

| 容易误判的实际情形 | 应有结果与负责卡 |
| --- | --- |
| 同名启动器、失效快捷方式或 npm 残留看起来像可执行 agent | 找到真实引擎或明确缺项，换机后重新验证。T02、T03、T26。 |
| Lead 表示自己能做完，或新旧方案并发领取同一岗位 | 已确认的必需岗位仍被领取，旧版本和重复领取不能派新尝试。T09、T10、T15。 |
| 两条连接的请求号均为 7，用户夹入普通消息并倒序决定 | 澄清与原生许可各只送到原会话的原操作。T08、T12、T23。 |
| 启动器已退出而子进程仍在写，或工作树仍能改共用引用 | 显示待核实，写岗位要有实际隔离证明。T11、T17、T20。 |
| 跨轮待应用补丁遇上用户同文件的暂存和新编辑，或写到一半重启 | 依赖只算一次、已暂存内容保留、来源不明的第三种内容保留为冲突。T16、T19、T21、T24。 |

## 2. 任务依赖与阶段出口

**第一批。** 先做 T01。公共契约可用后，可分别派发 T04、T05 测两条实际通路，同时派 T02 做发现。T07、T08、T18 也只依赖 T01，可按人手与机器容量穿插。T18 虽在工作区分册中，目标是在 P0.2 即给草稿提供目录事实。T11 完成后优先做 T17，尽早得知哪些配置能安全承担写任务。只有一个执行者时也按前置关系顺序执行。

```mermaid
flowchart LR
  A[T01 公共契约] --> B[T04–T07 协议探测]
  A --> C[发现、工作区识别与调度]
  C --> D[会话路由与分屏]
  C --> E[T11、T17 进程和写入隔离]
  B --> F[T23 真实请求往返]
  D --> F
  E --> F
  E --> G[文件交付与 Git 组合验证]
  G --> H[T24 真实交付及续办]
  F --> H
  H --> I[T25 最终打包、T26 异机验收]
```

| 阶段 | 可交接的成果 | 通过条件及失败后的去向 |
| --- | --- | --- |
| P0.1 真实协议 | T04–T07 的逐配置能力与转录 | 能指出各岗位可用的原生或显式宿主调用，以及哪些能力仍缺。优先 Codex app-server、OpenCode ACP，再测 DSH。单个入口失败可关闭对应能力、换候补。所需组合未实证时保留 P1.1 缺口。 |
| P0.2 发现与调度 | T02、T03、T08–T12、T18 的基础能力 | 用独立清单核对异机发现，模拟 Lead 拒绝委派、重复领取和倒序投递。初期可向适配接口注入合成测试端。 |
| P0.3 可交互原型 | T13–T14 的单窗格与多窗格 | 从正常 CLI 打开，浏览无输入泄漏，重进可见原待办，成员普通消息与管理区决定分开。 |
| P1.1 真实成员 | T15–T16 的运行规则、T23 的真实往返 | 至少两款合格工具覆盖实际 Lead 与所需成员岗位。A 的澄清、B 的原生许可均在实际 Lead 中出现，倒序处理后均有原调用回执。T17 提前提供受控现场。 |
| P1.2 Windows v0.1 | T17、T19–T22、T24–T26 的文件交付及 ZIP | 实际通过独做、CSV、续办、用户原有改动保护、离线本地运行及全部适用验收。T25 可先组装试验包，最终用包含 T24 的同一构建由 T26 验证。 |
| P2、P3、P4 | T27 专用仓库、T28 纯 TUI、T29 Linux、T30 macOS | 各有独立的原生机器验收。与 v0.1 发布判断分开，可按产品优先级分别排期。 |

下面是可派发依赖。前置表示上游须有可复核的输出。协议探测卡可交有证据的“不支持”结论。进入 T23 另须有覆盖全部角色的真实配置组合。T06 在首选组合缺项时可提供替代，其经过验证的能力才可计入组合。 T26 核对 T06 的实际发现与能力等级，DSH 可以是双向、只读、仅结果或仍待授权。

| 任务卡 | 负责岗位 | 前置 |
| --- | --- | --- |
| [T01 冻结公共契约并跑通第一条开发用例](windows-agent-orchestrator/01-foundation-and-protocols.md#t01) | 协议与构建 | 起点 |
| [T02 从 Windows 安装来源定位实际入口](windows-agent-orchestrator/01-foundation-and-protocols.md#t02) | Windows 发现 | T01 |
| [T03 验证启动配置并支持换机重绑](windows-agent-orchestrator/01-foundation-and-protocols.md#t03) | 工具配置与兼容性 | T02 |
| [T04 探测 Codex app-server 的真实回合](windows-agent-orchestrator/01-foundation-and-protocols.md#t04) | Codex 适配 | T01 |
| [T05 用 OpenCode 验证 ACP 的双向会话](windows-agent-orchestrator/01-foundation-and-protocols.md#t05) | ACP 适配 | T01 |
| [T06 验证没有聊天 TUI 的 DeepSeek Harness](windows-agent-orchestrator/01-foundation-and-protocols.md#t06) | 跨产品 ACP 复核 | T05 |
| [T07 接入普通 CLI 和候补的结构化 agent 入口](windows-agent-orchestrator/01-foundation-and-protocols.md#t07) | 命令行适配 | T01 |
| [T08 持久保存项目运行、原请求与待投递事件](windows-agent-orchestrator/01-foundation-and-protocols.md#t08) | SQLite 与恢复 | T01 |
| [T09 把目标整理成可确认的任务图](windows-agent-orchestrator/02-scheduling-and-conversations.md#t09) | 任务设计与校验 | T08、T18 |
| [T10 选择 Lead、匹配成员并领取节点](windows-agent-orchestrator/02-scheduling-and-conversations.md#t10) | 调度 | T03、T08、T09 |
| [T11 建立当前用户后台、IPC 和进程生命周期](windows-agent-orchestrator/02-scheduling-and-conversations.md#t11) | Windows 进程宿主 | T01、T08 |
| [T12 让真实 Lead 转问并正确回传原调用](windows-agent-orchestrator/02-scheduling-and-conversations.md#t12) | 会话与请求路由 | T10、T11 |
| [T13 绘制可浏览、可控的同屏真实会话界面](windows-agent-orchestrator/02-scheduling-and-conversations.md#t13) | 终端交互 | T12 |
| [T14 接通设置向导、项目 CLI 和重入会话](windows-agent-orchestrator/02-scheduling-and-conversations.md#t14) | CLI 产品整合 | T03、T10、T11、T13、T18 |
| [T15 处理计划修正、中断与 Lead 交接](windows-agent-orchestrator/02-scheduling-and-conversations.md#t15) | 运行控制与恢复 | T10、T11、T12 |
| [T16 在原项目对话续办并保存跨轮依赖](windows-agent-orchestrator/02-scheduling-and-conversations.md#t16) | 交付与续办规则 | T08、T09、T10、T15 |
| [T17 实证 Windows 成员及其子进程的写入边界](windows-agent-orchestrator/03-windows-delivery-and-release.md#t17) | Windows 权限与隔离 | T11 |
| [T18 识别工作区并在写入前选择文件管理方式](windows-agent-orchestrator/03-windows-delivery-and-release.md#t18) | 工作区策略 | T01 |
| [T19 普通文件夹交付、冲突与中断恢复](windows-agent-orchestrator/03-windows-delivery-and-release.md#t19) | 文件交付 | T08、T17、T18 |
| [T20 建立 Git 任务基线与独立工作树](windows-agent-orchestrator/03-windows-delivery-and-release.md#t20) | Git 工作树 | T08、T17、T18 |
| [T21 组合、复验并把增量交到用户分支](windows-agent-orchestrator/03-windows-delivery-and-release.md#t21) | Git 集成与交付 | T16、T19、T20 |
| [T22 按授权建项目仓库并处理无首提交状态](windows-agent-orchestrator/03-windows-delivery-and-release.md#t22) | Git 初始化与兼容 | T18、T20 |
| [T23 实跑单人、单次委派和两个并发请求](windows-agent-orchestrator/03-windows-delivery-and-release.md#t23) | 跨工具集成验收 | T04、T05、T07、T14、T15、T17 |
| [T24 端到端串起真实 CSV、修正和验收后追加](windows-agent-orchestrator/03-windows-delivery-and-release.md#t24) | 产品集成 | T16、T19、T21、T22、T23 |
| [T25 制作离线可启动的 Windows 可解压包](windows-agent-orchestrator/03-windows-delivery-and-release.md#t25) | Windows 打包 | T11、T14、T20、T22 |
| [T26 在独立 Windows 环境决定是否达到 v0.1](windows-agent-orchestrator/03-windows-delivery-and-release.md#t26) | 独立发布验收 | T03、T06、T23、T24、T25 |
| [T27 用目录外专用仓库管理复杂普通文件夹](windows-agent-orchestrator/04-platform-extensions.md#t27) | 工作区扩展 | T26 |
| [T28 验证纯 TUI 的 ConPTY 观察与人工接管](windows-agent-orchestrator/04-platform-extensions.md#t28) | 终端兼容 | T26 |
| [T29 适配 Linux 单机宿主](windows-agent-orchestrator/04-platform-extensions.md#t29) | Linux 平台 | T26 |
| [T30 适配 macOS 单机宿主](windows-agent-orchestrator/04-platform-extensions.md#t30) | macOS 平台 | T26 |

## 3. 公共契约与文件边界

卡中路径均相对产品根。T01 定义传输中立的核心类型，先实现合成端验证字面约束。下列字段名是接口约定，适配器内部可保留各厂商原名。新增字段要同时更新生产者、消费者及回放样本。

| 类型 | 最少字段与使用规则 |
| --- | --- |
| `Candidate / LaunchConfig` | Candidate 保存 `id, product, sources[], launcher, entrypoint, entryState, version`。LaunchConfig 保存 `id, candidateId, executable, argv[], cwd, profile, version, identityHash, transport, requestedModel`。回合实际报告的模型存在事件中，可空。凭据只引用原工具的配置。 |
| `CapabilitySet / ScopeProof` | 能力独立分为 `conversation.read`（进行中的公开事件）、`conversation.send`（普通消息）、`conversation.reply`（回复显式待答）、`permission.native`、`cancel`、`resume`、`workspace.read/write`、`artifact.report`。每项有 `unknown/verified/failed`、证据来源、版本、profile、时间。仅元数据或 fixture 不授予真实配置能力。写入证明另含可写根、策略、强制边界与父子进程实测结果。 |
| `PlanRef / Assignment` | PlanRef 含 `graphId, revision, hash`，按设计附录 B 校验并冻结图。Assignment 含 `runId, revision, nodeId, attemptId, configId, role, inputArtifactIds[], permissionProfile`。已确认范围、能力和容量同时满足才能领取。 |
| `Route / RequestRef` | Route 含 `projectId, runId, revision, nodeId, attemptId, sessionId`。RequestRef 再含 `kind: ask 或 permit, connectionEpoch, nativeId`。原生编号不跨连接唯一。决定绑定完整引用及原操作，普通直发仅绑定原会话，不具有批准语义。 |
| `PublicEvent` | 含 `eventId, channel, seq, time, origin, kind, payload`。channel 为项目对话（只有 projectId 也可存第一条目标）或尝试会话（须有完整 Route）。原请求、答复和许可都属于尝试会话，必要时附上游事件 ID 和 RequestRef。seq 为后台分配的单项目单调序号。origin 区分用户、Lead、成员、调度器和宿主。仅记录公开消息、工具动作与实际返回的信息。 |
| `WorkspaceFacts / BaseRef` | 记录所选目录、授权根、Git 根和 commonDir（若有）、工作树、分支或分离状态、提交号和客户端绝对路径。BaseRef 保存选入的文件版本与指纹、相关暂存项、上游增量 ID。 |
| `ArtifactRef / ApplyReceipt` | 记录不可变产物 ID、产生的运行/节点/尝试、父产物、内容哈希、作用路径、存储位置和验收依据。ApplyReceipt 保存目标、应用授权、各路径操作前后指纹及状态。已验收、已应用分别记录。 |
| `RuntimePort / PlatformHost` | RuntimePort 对应设计的 `probe, start, send, events, cancel, resume, stop, collect`。send 区分普通消息、原请求答复和许可决定。PlatformHost 提供当前用户身份、受限 IPC、受管进程、作用域证明、文件操作和平台目录。UI 不直接持有进程标准输入。 |

**适配器调用约定。** T01 在 `src/core/contracts.ts` 固定以下 TypeScript 签名。每个会话独立保存原生连接与 ID 映射。`AdapterEvent` 是尚未分配本地序号的公开事件，后台入库后才成为 `PublicEvent`。`MemberInput` 的 `message` 绑定会话，`answer` 和 `decision` 还必须携带完整 `RequestRef`。

```ts
interface RuntimePort {
  probe(config: LaunchConfig): Promise<CapabilitySet>
  start(context: StartContext): Promise<RuntimeSession>
  send(session: RuntimeSession, input: MemberInput): Promise<DeliveryReceipt>
  events(session: RuntimeSession): AsyncIterable<AdapterEvent>
  cancel(session: RuntimeSession): Promise<DeliveryReceipt>
  resume(context: StartContext, nativeRef: string): Promise<RuntimeSession>
  stop(session: RuntimeSession): Promise<StopReport>
  collect(session: RuntimeSession): Promise<AttemptResult>
}
```

`StartContext` 带本轮路由预留、启动配置、工作目录、授权及对应范围证明。`RuntimeSession` 绑定实际连接、连接代次和原生会话。`DeliveryReceipt` 区分已排队、已送达、结果不明及不支持，`StopReport` 另列停止证据。`AttemptResult` 引用退出状态、产物和验证记录。适配器声明不支持的操作须给出原因，调度器据此选其他岗位或配置。

**写入所有权。** `src/core`、包清单及测试入口由 T01 建立。T11 建立 Windows 宿主和注册入口。T17 在注册表与构建文件加入作用域命令，T19 随后加入文件命令。三个任务按依赖交接该入口。`src/app/compose.ts` 依次由 T14、T23、T24 接手，分别接通开发入口、真实适配器和完整交付流程。其余产品与测试文件按各卡清单修改，`test/TNN.test.mjs` 归对应卡。T25 只组装已完成的构建，T26 从 ZIP 启动验收。

**技术验证依据。** ACP 的会话更新、许可与取消按实际协商的版本验证，OpenCode 和 DSH 各用自己的启动入口。Windows Job Object 提供进程归组，作用域另行证明。Git 工作树共享对象与部分引用，隔离测试必须实际检查用户文件及引用。在本次计划编写时，本机 Codex 的 `app-server --help` 可见 stdio 和生成协议 schema 的入口。[ACP 初始化](https://agentclientprotocol.com/protocol/initialization) · [ACP 回合](https://agentclientprotocol.com/protocol/prompt-turn) · [OpenCode ACP](https://opencode.ai/docs/cli/acp/) · [Windows Job Object](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) · [Windows AppContainer](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation) · [Git 工作树](https://git-scm.com/docs/git-worktree) · [MinGit](https://gitforwindows.org/mingit)

## 4. 如何验收和交接一张卡

**可执行入口。** T01 建立 `npm.cmd run build` 及 `npm.cmd run verify:task -- TNN`。后者编译后运行 `node --test test/TNN.test.mjs`，记录编译与用例两种失败。`--machine` 请求真实的本机操作系统、磁盘或 Git。`--live` 要求实际获准的 agent 与模型会话，真实协议样本同时保留版本。两者可组合。Linux/macOS 将 `npm.cmd` 换成 `npm`。T03 的异机和 T26 的 ZIP 测试须提供独立环境，不能用开发机自测替代。各卡中的 `assert.deepEqual(actual, …)` 给出具名测试的预期投影。`actual` 从实际接口、转录或文件状态计算，各卡可在测试内自由组织夹具。

**现场输入约定。** `BOSS_TEST_ROOT` 指向测试目录，缺省在当前用户临时目录下新建一次运行的目录。`BOSS_TEST_PROFILES` 指向由测试者通过设置导出的本机测试清单，含配置 ID、可用角色、允许目录、调用次数上限和超时。需要真实账号的用例从已获准的工具取凭据。`--live` 缺清单或超过预算时输出 blocked。T26 另接收 `BOSS_TEST_ZIP`（发行包）和 `BOSS_TEST_INVENTORY`（测试者的预期安装清单），对照数据只交给验收程序，发现器进程不接收这个变量或文件。

**测试材料。** 每次使用新建的测试根，另建用户侧的合成工作区与隔离交付目录。CSV 样本含中文表头、一个含逗号的字段和一个空字段。Git 样本同时保留已暂存、未暂存和未跟踪内容。现场使用项目方批准的两个或以上启动配置，记录角色、能力、一次测试的调用/时间预算。配置清单引用凭据来源，凭据不写入报告。预算耗尽记录停点。模拟数据、真实程序加固定应答、真实模型会话分别标注 `fixture / protocol / live`，Windows/Git/包环境标注 `machine`。

CSV 的固定演练以 `姓名,备注` 为表头，第一行记录王明与 `甲,乙`，第二行记录李华与空备注。约定 UTF-8 无 BOM、LF。用户在 A 的真实澄清请求中选择保留文件末尾换行后，预期字节按 JSON 字符串写作 `"姓名,备注\n王明,\"甲,乙\"\n李华,\n"`。这是集成夹具的约定，项目实际格式由各自任务确认。

**完成条件。** 每张卡在测试根 `evidence/<任务号>/<本次运行号>/` 下交 `report.json`，以及按需的公开 `events.ndjson`、补丁、哈希或终端记录。报告至少含 `taskId, case, buildId, platform, configFingerprint, mode, command, exitCode, expected, observed, status, evidencePaths, remainingGaps`。通过记 `pass`（退出 0），观察与预期不符记 `fail`（退出 1），缺少依赖、环境、授权或预算记 `blocked`（退出 2）。探测到确实不支持的能力可作为调查成果交接，但该能力仍标 failed。只有 end-to-end 的正常入口和原调用证据能满足真实发布用例。回报给下游时注明 changedFiles、已验证接口、测试命令与证据位置、仍缺能力和受影响的任务。

**可直接派发的示例。** 下段以 T12 为例。换任务时，同步更换任务号、上游交接和现场环境。

```text
请承担 T12 会话与请求路由。读总表第 3、4 节、分册二 T12 及产品设计第 3 节。
取得 T10 的派工记录和 T11 的会话连接接口，使用 T08 的持久请求与 outbox。
只负责卡里列出的 messaging 文件和 test/T12.test.mjs。
先建立 A、B 各自原生请求号都是 7 的用例。用户先拒绝 B 的许可，再回答 A 的澄清。
中途给 B 发一条普通消息。核对两次决定的连接、会话、原调用及回执，保留 Lead 的转问记录。
验收运行 npm.cmd run verify:task -- T12。回报改动文件、命令、证据目录、缺项及其下游影响。
本卡用合成输入可独立验收，真实两工具、三会话往返由 T23 另验。
```

## 5. 设计验收与负责卡

每行给出形成关键证据的任务和应交材料。T26 对最终同一 ZIP 作综合判断。完整边界和反例以设计附录 A 为准。

| 验收号 | 场景 | 主要负责卡 | 从哪里判断通过 |
| --- | --- | --- | --- |
| 1 | 首次启动与小任务 | [T14](windows-agent-orchestrator/02-scheduling-and-conversations.md#t14)、[T23](windows-agent-orchestrator/03-windows-delivery-and-release.md#t23)、[T24](windows-agent-orchestrator/03-windows-delivery-and-release.md#t24) | 首次目标保存、合格 Lead 单窗格，错字差异可退回。 |
| 2 | 按需分屏 | [T06](windows-agent-orchestrator/01-foundation-and-protocols.md#t06)、[T07](windows-agent-orchestrator/01-foundation-and-protocols.md#t07)、[T13](windows-agent-orchestrator/02-scheduling-and-conversations.md#t13)、[T23](windows-agent-orchestrator/03-windows-delivery-and-release.md#t23) | 不同能力的真实窗格和截图/转录，浏览动作未进入 agent 输入。 |
| 3 | 经 Lead 答复 | [T08](windows-agent-orchestrator/01-foundation-and-protocols.md#t08)、[T12](windows-agent-orchestrator/02-scheduling-and-conversations.md#t12)、[T23](windows-agent-orchestrator/03-windows-delivery-and-release.md#t23) | 真实 Lead 收到两种请求，倒序处理各回原调用，普通消息独立。 |
| 4 | 交付可核对 | [T20](windows-agent-orchestrator/03-windows-delivery-and-release.md#t20)、[T21](windows-agent-orchestrator/03-windows-delivery-and-release.md#t21)、[T24](windows-agent-orchestrator/03-windows-delivery-and-release.md#t24) | 工作树、原始补丁、组合后的测试命令及一次失败退回。 |
| 5 | 执行中修正 | [T15](windows-agent-orchestrator/02-scheduling-and-conversations.md#t15)、[T24](windows-agent-orchestrator/03-windows-delivery-and-release.md#t24) | 新旧图版本、受影响节点、独立节点继续、迟到结果归属。 |
| 6 | 验收后续办 | [T16](windows-agent-orchestrator/02-scheduling-and-conversations.md#t16)、[T21](windows-agent-orchestrator/03-windows-delivery-and-release.md#t21)、[T24](windows-agent-orchestrator/03-windows-delivery-and-release.md#t24) | 关联新运行、增量派工、A+B 去重及只选 B 的结果。 |
| 7 | 中断、取消与恢复 | [T08](windows-agent-orchestrator/01-foundation-and-protocols.md#t08)、[T11](windows-agent-orchestrator/02-scheduling-and-conversations.md#t11)、[T15](windows-agent-orchestrator/02-scheduling-and-conversations.md#t15)、[T19](windows-agent-orchestrator/03-windows-delivery-and-release.md#t19) | 重进、宿主重启、重复决定、未知副作用与文件写回记录。 |
| 8 | Lead 选择与交接 | [T03](windows-agent-orchestrator/01-foundation-and-protocols.md#t03)、[T10](windows-agent-orchestrator/02-scheduling-and-conversations.md#t10)、[T15](windows-agent-orchestrator/02-scheduling-and-conversations.md#t15)、[T23](windows-agent-orchestrator/03-windows-delivery-and-release.md#t23) | 自动/固定选择理由、接任来源和原成员请求绑定。 |
| 9 | 新电脑首次配置 | [T02](windows-agent-orchestrator/01-foundation-and-protocols.md#t02)、[T03](windows-agent-orchestrator/01-foundation-and-protocols.md#t03)、[T14](windows-agent-orchestrator/02-scheduling-and-conversations.md#t14)、[T26](windows-agent-orchestrator/03-windows-delivery-and-release.md#t26) | 独立对照表、各类入口的命中/漏检/误报、手动补录与换机授权。 |
| 10 | Lead 坚持独做 | [T09](windows-agent-orchestrator/02-scheduling-and-conversations.md#t09)、[T10](windows-agent-orchestrator/02-scheduling-and-conversations.md#t10)、[T24](windows-agent-orchestrator/03-windows-delivery-and-release.md#t24) | 拒绝出图时可编辑草稿、确认后非 Lead 成员的实际交付。 |
| 11 | 随包 Git 与工作区 | [T18](windows-agent-orchestrator/03-windows-delivery-and-release.md#t18)、[T22](windows-agent-orchestrator/03-windows-delivery-and-release.md#t22)、[T25](windows-agent-orchestrator/03-windows-delivery-and-release.md#t25) | 无系统 Git 的标准用户、子目录、空仓和首提交选版测试。 |
| 12 | 管理指定成员 | [T11](windows-agent-orchestrator/02-scheduling-and-conversations.md#t11)、[T12](windows-agent-orchestrator/02-scheduling-and-conversations.md#t12)、[T15](windows-agent-orchestrator/02-scheduling-and-conversations.md#t15)、[T17](windows-agent-orchestrator/03-windows-delivery-and-release.md#t17)、[T23](windows-agent-orchestrator/03-windows-delivery-and-release.md#t23) | 拒绝、撤权、子进程停止与负责目录/正式引用的保护证据。 |
| 13 | 从愿望到可验收任务 | [T09](windows-agent-orchestrator/02-scheduling-and-conversations.md#t09)、[T14](windows-agent-orchestrator/02-scheduling-and-conversations.md#t14)、[T24](windows-agent-orchestrator/03-windows-delivery-and-release.md#t24) | 预览/移动的澄清样例，用户确认的目标与验收，不超范围写文件。 |
| 14 | 两套 Git 与已有远端 | [T17](windows-agent-orchestrator/03-windows-delivery-and-release.md#t17)、[T20](windows-agent-orchestrator/03-windows-delivery-and-release.md#t20)、[T21](windows-agent-orchestrator/03-windows-delivery-and-release.md#t21)、[T25](windows-agent-orchestrator/03-windows-delivery-and-release.md#t25) | 差异与原暂存区、冲突保留、非默认远端及本机裸接收端的提交历史。 |
| 15 | 普通目录按任务选择 | [T18](windows-agent-orchestrator/03-windows-delivery-and-release.md#t18)、[T19](windows-agent-orchestrator/03-windows-delivery-and-release.md#t19)、[T22](windows-agent-orchestrator/03-windows-delivery-and-release.md#t22)、[T24](windows-agent-orchestrator/03-windows-delivery-and-release.md#t24) | 资料、小配置、同名文件、中断恢复和后来建仓的结果。 |
| 16 | 成员提交与用户分支 | [T20](windows-agent-orchestrator/03-windows-delivery-and-release.md#t20)、[T21](windows-agent-orchestrator/03-windows-delivery-and-release.md#t21)、[T24](windows-agent-orchestrator/03-windows-delivery-and-release.md#t24) | 依赖只叠加一次、同 OID 换分支、重建产物及用户分支历史。 |

