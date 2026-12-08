# 开发基础、工具发现与真实协议

[实施总表与公共契约](../2026-12-03-windows-agent-orchestrator.md) · [产品设计稿](../../specs/2026-11-30-windows-agent-orchestrator-design.md)

T01–T08。卡片编号用于交接，依赖决定派发顺序。所有文件路径从产品工作区根计算，属于计划中的实现位置。勾选框供实施时使用。

<a id="t01"></a>

## T01　冻结公共契约并跑通第一条开发用例

P0 共用 · 负责岗位为协议与构建。这是首个可派发任务。

**输入与范围**　设计附录 B 的两个 JSON 示例、总表中的数据契约。项目根目前只有规划与研究资料，本单建立未来产品的开发入口。

**负责文件**　`package.json`、`package-lock.json`、`tsconfig.json`、`src/core/contracts.ts`、`src/core/validate.ts`、`tools/check-task.mjs`、`test/fixtures/scripted-agent.mjs`、`src/core/platform-host.ts`。测试放在 `test/T01.test.mjs`。

**接口与交付物**　导出 `Route`、`RequestRef`、`PublicEvent`、`ArtifactRef`、`RuntimePort`、`PlatformHost` 和 `assertEnvelope(value: unknown): PublicEvent`。创建 `npm.cmd run build` 与 `verify:task`，其余卡可只依赖这些接口和测试运行器。

**执行步骤**

- [ ] 在 `test/T01.test.mjs` 写 `route_required`。用缺少 attemptId 的许可事件应被拒绝，两个会话都使用原生请求号 7 时，构造的 RequestRef 不相等。分两块写入的同一 UTF-8 消息解码后只产生一个事件。同时断言尚无运行的首条项目消息可保存，不伪造 runId。

  `assert.deepEqual(actual, {"projectMessageSaved":true,"missingAttemptRejected":true,"distinctRequestKeys":2})`

- [ ] 先直接运行 `node --test test/T01.test.mjs`，核对失败点是契约或启动器尚未实现。
- [ ] 用 TypeScript 严格模式、Node 24 ESM 编译 `src/` 到 `dist/`，测试文件用 Node 自带测试运行器导入已编译模块。明确 BOM、UTF-8、含空格绝对路径以及 JSON 错误的返回形式。
- [ ] 实现逐行脚本化的合成 agent，能依次发正文片段、提出请求、等待输入、退出并派生一个会被宿主观察的子进程。标明数据来源为 fixture。
- [ ] 运行器接收任务号及环境标志，创建唯一证据目录、记录命令与退出码。默认执行合成测试。现场模式缺少条件时返回 blocked。
- [ ] 运行 `npm.cmd run verify:task -- T01`，核对具名断言，保存运行记录。

**交接与失败处理**　交出契约导出列表、通过的合成事件和首份 report.json。公共签名变动由此契约负责人发布兼容说明。

<a id="t02"></a>

## T02　从 Windows 安装来源定位实际入口

P0.2 · 负责岗位为 Windows 发现。前置任务为 [T01](#t01)。对应设计验收 9。

**输入与范围**　Windows 当前用户安装信息、设计第 6 节产品证据和独立的合成安装清单。

**负责文件**　`src/discovery/windows.ts`、`src/discovery/resolve.ts`、`src/discovery/providers.ps1`、`src/discovery/products.ts`。测试放在 `test/T02.test.mjs`。

**接口与交付物**　`discover(sources): Promise<Candidate[]>`，记录产品、启动器、实际文件与参数、来源、版本、entryState。向 T03、T14 提供清单。

**执行步骤**

- [ ] 在 `test/T02.test.mjs` 写 `resolve_real_entry`。在 Desktop→非默认盘→内置 CLI 的夹具中，断言得到引擎相对路径。VS Code shim 和真实 Copilot 入口保留关联。失效入口、不可读入口与只剩配置目录三者状态可区分。

  `assert.deepEqual(actual, {"locatedInnerCli":true,"brokenShortcut":"missing","accessDenied":"unreadable","configOnly":"unresolved"})`

- [ ] 先运行 `npm.cmd run verify:task -- T02`，确认失败源于本卡缺失的行为。
- [ ] 先枚举用户及系统 PATH、App Paths、32/64 位卸载记录、MSIX、已知文件夹里的快捷方式、包管理器安装根及可读进程路径。标出仅当前进程注入的 PATH。
- [ ] 按已定位产品的相对布局解析 npm 包、桌面引擎、脚本解释器和转发器。区分存在、失效、无权读取、只找到线索。按文件身份和实际入口去重，保留不同版本/profile 的线索。
- [ ] 用带空格和中文路径、不同盘符、失效快捷方式、同名 shim、单独 .gemini 目录验证。未知可执行文件只登记线索，手动选文件或目录须标注来源。
- [ ] 运行 `npm.cmd run verify:task -- T02` 验证合成用例，再运行 `npm.cmd run verify:task -- T02 --machine` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　提供来源→实际入口的对照和误报/漏检记录。找不到某产品时附具体检查过的来源，交 T03 处理。

<a id="t03"></a>

## T03　验证启动配置并支持换机重绑

P0.2 · 负责岗位为工具配置与兼容性。前置任务为 [T02](#t02)。对应设计验收 8、9。

**输入与范围**　T02 候选与 T01 能力名称。独立测试者准备另一套 Windows 安装的对照表。

**负责文件**　`src/profiles/catalog.ts`、`src/profiles/preferences.ts`、`src/profiles/probe.ts`、`test/fixtures/discovery-inventory.json`。测试放在 `test/T03.test.mjs`。

**接口与交付物**　`assess(config, evidence): CapabilitySet`、`rebind(preferences, candidates): Binding[]`。返回按配置与版本归属的证据、缺项及授权状态。对首次发现的候选，CLI 启动、回合收发、原生许可、恢复、受限写分别打标。

**执行步骤**

- [ ] 在 `test/T03.test.mjs` 写 `rebind_without_credentials`。把带本机绝对路径的配置导到新用户，断言旧授权不生效、项目偏好保留、同名异版本需复核。只有 --help 的配置不能满足 conversation.reply。未报告模型显示“模型未报告”。

  `assert.deepEqual(actual, {"preferencesRestored":true,"oldGrantAccepted":false,"helpOnlyCanReply":false,"reportedModel":null})`

- [ ] 先运行 `npm.cmd run verify:task -- T03`，确认失败源于本卡缺失的行为。
- [ ] 按实际文件、参数、profile、版本和身份指纹绑定配置。先检查元数据和已知 --help，显式区分启动、登录与真实模型探测。工具宿主、指定模型、回合报告模型分别保存。
- [ ] 实现禁用、手动补录、并发/分工/成员输入/文件偏好导出与重绑。更换版本或入口后能力要复核，另一台机重新授予可执行范围。首次只有一款工具时，可向该真实 Lead 注入标明来源的测试请求，验证它能收件、转问及接收用户答复。把这项资格与真实跨工具验收分别记录。
- [ ] 在独立 Windows 对照机隐藏安装清单后跑扫描。分别登记自动命中、漏检、误报、手动补录及不可读项。用 WorkBuddy 缺模块包装器和可用内置脚本验证诊断与备选。T03 可在有开发运行时的独立机器验证这些规则，T26 再用解压后的成品复测。
- [ ] 运行 `npm.cmd run verify:task -- T03` 验证合成用例，再运行 `npm.cmd run verify:task -- T03 --machine` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　交绑定表与盲测分母、分子。独立机器暂不可用时保留合成结果，异机覆盖项标 blocked，交 T26 复测。

<a id="t04"></a>

## T04　探测 Codex app-server 的真实回合

P0.1 · 负责岗位为Codex 适配。前置任务为 [T01](#t01)。对应设计验收 1、3。

**输入与范围**　T01 RuntimePort，用户获准的本机 Codex 配置及仅含合成内容的测试目录。

**负责文件**　`src/adapters/codex.ts`、`test/fixtures/codex-frames.ndjson`。测试放在 `test/T04.test.mjs`。

**接口与交付物**　`codexPort(config): RuntimePort` 及逐能力证据表。区分公开正文、普通补充、显式澄清、原生许可、取消、恢复。

**执行步骤**

- [ ] 在 `test/T04.test.mjs` 写 `codex_request_scope`。回放两份重号许可并拒绝 B，不影响 A。现场用合成文件及已获准的一次检查收集真实请求与真实回执。观察到的每项能力绑定启动配置。

  `assert.deepEqual(actual, {"nativeIdCollision":true,"deniedSession":"B","decisionsSentToA":0})`

- [ ] 先运行 `npm.cmd run verify:task -- T04`，确认失败源于本卡缺失的行为。
- [ ] 从该安装版的 `app-server --help` 、该版本的 `generate-json-schema` 输出与实测握手 核对方法和通知，记录版本。用 stdio 建立会话，保存本机线程、回合和调用标识，分开协议输出与诊断。
- [ ] 在测试目录提交固定短请求，观察最终答复前的公开片段。分别测试同线程次回合、回合中补充（若支持）、受策略约束的无害操作、取消与恢复。
- [ ] 用两个会话验证原生请求号的作用域。若产品能使用宿主的显式提问工具，也单独验证原调用能收到答复。仅有普通问句的输出记为可读。
- [ ] 运行 `npm.cmd run verify:task -- T04` 验证合成用例，再运行 `npm.cmd run verify:task -- T04 --live` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　交 adapter、原生字段映射及脱敏转录。缺认证、版本不支持或只返回最终文本时给出具体缺项，P0 可继续测 T05/T07。

<a id="t05"></a>

## T05　用 OpenCode 验证 ACP 的双向会话

P0.1 · 负责岗位为ACP 适配。前置任务为 [T01](#t01)。对应设计验收 2、3。

**输入与范围**　T01 契约、OpenCode 桌面包实际 CLI 入口、获准配置和合成工作区。

**负责文件**　`src/adapters/acp.ts`、`src/adapters/opencode.ts`、`test/fixtures/acp-frames.ndjson`。测试放在 `test/T05.test.mjs`。

**接口与交付物**　`acpPort(config): RuntimePort`。`openCodeConfig(candidate): LaunchConfig`。ACP 传输与产品启动参数分开，T06 可复用传输。

**执行步骤**

- [ ] 在 `test/T05.test.mjs` 写 `acp_interleaved_users`。把相同 JSON-RPC id 放到两条连接，断言每个 permission_result 的连接、会话及选择项匹配。现场记录回合前后事件顺序和至少一次待用户决定的操作。

  `assert.deepEqual(actual, {"permissionReplies":[["connection-B",7,"deny"],["connection-A",7,"allow"]],"crossDelivered":0})`

- [ ] 先运行 `npm.cmd run verify:task -- T05`，确认失败源于本卡缺失的行为。
- [ ] 逐行解码 JSON-RPC 帧，协商 initialize、session/new。用 session/prompt 创建回合，按 session/update 转译公开消息与工具结果，保留上游会话及调用标识。
- [ ] 对 session/request_permission 只选原请求提供的选项，分别检验批准一次、拒绝与已失效情况。取消按会话投递并核对最终停点。恢复、任意时刻加话与用户澄清分别实测。以 B 拒绝、A 批准的顺序核对双方回执，并保留供应商原选项标识。
- [ ] 运行两个独立会话并交错发送片段。以可验证的宿主工具原调用或厂商显式请求证明澄清答复。观察到一段带问号的文本只证明可观察。
- [ ] 运行 `npm.cmd run verify:task -- T05` 验证合成用例，再运行 `npm.cmd run verify:task -- T05 --live` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　交能力表、ACP 请求回执和失败的能力项。不能回传许可的版本仍可测试单向岗位。

<a id="t06"></a>

## T06　验证没有聊天 TUI 的 DeepSeek Harness

P0.1 · 负责岗位为跨产品 ACP 复核。前置任务为 [T05](#t05)。对应设计验收 2、9。

**输入与范围**　T05 的通用传输、两份 DSH 启动器分别识别的版本及 profile。

**负责文件**　`src/adapters/dsh.ts`、`test/fixtures/dsh-events.ndjson`。测试放在 `test/T06.test.mjs`。

**接口与交付物**　`dshConfig(candidate, profile): LaunchConfig`，每个入口分别给出 interactive/observe/result 的证据和 UI 数据。

**执行步骤**

- [ ] 在 `test/T06.test.mjs` 写 `dsh_without_tui`。给三组实测或注明来源的回放记录，双向、仅输出和仅结果分别产生三种视图能力。不给只有 headless 的入口生成拟似实时正文或可点击批准。

  `assert.deepEqual(actual, {"views":["interactive","observe","result"],"headlessOnlyApprovalVisible":false})`

- [ ] 先运行 `npm.cmd run verify:task -- T06`，确认失败源于本卡缺失的行为。
- [ ] 从桌面入口定位 dsh.cmd，探测 `dsh --profile acp`。对另一份包装器单独取证，记录本轮报告的模型或未报告。
- [ ] 使用 T05 的相同提示、许可、取消与次回合测例，逐项比较事件。把公开片段、调用与最终结果交给统一窗格。
- [ ] 若 ACP 只提供单向输出，交给观察模式。若只有 headless 可运行，记录最终答案、退出码及凭 session ID 恢复的实际结果。
- [ ] 运行 `npm.cmd run verify:task -- T06` 验证合成用例，再运行 `npm.cmd run verify:task -- T06 --live` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　交版本与 profile 分列的能力矩阵。DSH 不具备双向时保留合适岗位，双向发布验收可改用其他合格配置。

<a id="t07"></a>

## T07　接入普通 CLI 和候补的结构化 agent 入口

P0.1 · 负责岗位为命令行适配。前置任务为 [T01](#t01)。对应设计验收 2、9。

**输入与范围**　规范化的 stdin/stdout、退出码与产物接口。T04/T05 的真实能力若有缺口，接收其缺项报告。

**负责文件**　`src/adapters/command.ts`、`src/adapters/structured.ts`、`src/adapters/recipes.ts`、`test/fixtures/structured-cli.mjs`。测试放在 `test/T07.test.mjs`。

**接口与交付物**　`commandPort(config): RuntimePort`、`structuredPort(config, recipe): RuntimePort`。输出文件产物、最终答复、逐行事件或相应的失败状态。

**执行步骤**

- [ ] 在 `test/T07.test.mjs` 写 `command_is_result_only`。命令输出一个含问号的字符串后以 3 结束，断言显示退出 3，不产生待批请求。把 JSON 的多字节字符拆到两块后仍只得到一条正确的公开事件。

  `assert.deepEqual(actual, {"exitCode":3,"pendingRequests":0,"decodedPublicEvents":1})`

- [ ] 先运行 `npm.cmd run verify:task -- T07`，确认失败源于本卡缺失的行为。
- [ ] 直接以程序和参数数组启动普通 CLI，分别采集 stdout、stderr、退出码和声明的文件。对 Windows .cmd 使用已识别的包装规则，测试中文路径及带空格参数。优先定位实际 EXE 或 Node 模块。用户任务正文通过 stdin 或协议传递，启动器参数不拼接成 shell 指令。
- [ ] 为可识别的结构化格式逐行解码，保留分片、非零退出、未知帧、输出限额与最终状态。一次性命令按退出及产物验收。
- [ ] 候补按缺项测 Claude Code 的 print/stream-json、WorkBuddy 实际可运行的 CodeBuddy 脚本、ZCode 自身的 app-server。给每个配方做版本校验。要升级为会话或审批入口，另跑本单 --live，交与 T04 相同的原调用证据。
- [ ] 运行 `npm.cmd run verify:task -- T07` 验证合成用例，再运行 `npm.cmd run verify:task -- T07 --machine` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　普通 CLI 可独立交付。桌面启动器 TRAE CN、Qoder CN、Coopanion、豆包工作保留发现等级，只有实际验证的协议入口可升级。

<a id="t08"></a>

## T08　持久保存项目运行、原请求与待投递事件

P0.2 · 负责岗位为SQLite 与恢复。前置任务为 [T01](#t01)。对应设计验收 3、5、7。

**输入与范围**　T01 对象和 ID。将数据库、日志与产物保存在应用数据目录，测试使用隔离目录。

**负责文件**　`src/store/sqlite.ts`、`src/store/migrations.ts`、`src/store/outbox.ts`、`src/store/schema-v1.sql`。测试放在 `test/T08.test.mjs`。

**接口与交付物**　`transact(fn)`、`appendEvent(event)`、`reserveRequest(ref)`、`decideOnce(ref, decision)`、`readAfter(projectId, seq)`。事务内一并写业务状态与待投递事件。

**执行步骤**

- [ ] 在 `test/T08.test.mjs` 写 `approve_once_after_restart`。同一请求重复批准时只有一条决定与一项待发。故障发生在外部动作后而回执未记入时，重启不会再次执行该动作。旧库迁移前后游标顺序一致。

  `assert.deepEqual(actual, {"localDecisions":1,"outboxItems":1,"replayedUnconfirmedSideEffects":0})`

- [ ] 先运行 `npm.cmd run verify:task -- T08`，确认失败源于本卡缺失的行为。
- [ ] 建立项目、配置引用、图与版本、运行、节点、尝试、会话、请求、决定、outbox、事件游标和产物表。启用外键、WAL 与 schema 版本迁移。
- [ ] 用完整 RequestRef 建唯一键，用命令幂等键查重。先写待发，再记录发送中/已确认/结果不明。持久游标用于重放或重订阅。
- [ ] 模拟事务回滚、数据库繁忙、重复决定、进程在写入后或外部回执前退出。能向提供方查询时对账。无法确认的非幂等操作保留不确定状态。
- [ ] 运行 `npm.cmd run verify:task -- T08`，核对具名断言，保存运行记录。

**交接与失败处理**　交 schema 版本、迁移/恢复夹具和测试库摘要。捆绑 Node 上若 SQLite 不可用，先解决可分发驱动并重跑同一套事务测试。

