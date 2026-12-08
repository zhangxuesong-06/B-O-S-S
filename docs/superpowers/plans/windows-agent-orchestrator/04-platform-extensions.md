# v0.1 以后的工作区、终端与平台扩展

[实施总表与公共契约](../2026-12-03-windows-agent-orchestrator.md) · [产品设计稿](../../specs/2026-11-30-windows-agent-orchestrator-design.md)

T27–T30。卡片编号用于交接，依赖决定派发顺序。所有文件路径从产品工作区根计算，属于计划中的实现位置。勾选框供实施时使用。

**启用时机。** 下列事项在 Windows v0.1 发布验收后按优先级派发。Linux 与 macOS 复用已定契约，可分别排期。

<a id="t27"></a>

## T27　用目录外专用仓库管理复杂普通文件夹

P2 · 负责岗位为工作区扩展。前置任务为 [T26](03-windows-delivery-and-release.md#t26)。

**输入与范围**　已通过 v0.1 的文件日志、基线、组合验证与发布入口。用户要求保留原目录为普通文件夹，同时需要合并或跨轮检查点。

**负责文件**　`src/workspace/private-repo.ts`、`src/workspace/batch-operations.ts`、`test/scenarios/private-folder.mjs`。测试放在 `test/T27.test.mjs`。

**接口与交付物**　`openPrivateRepo(root, allowedPaths): PrivateWorkspace`、`prepareBatch(moves, deletes): DeliveryPreview`。沿用文件交付的 ApplyReceipt。

**执行步骤**

- [ ] 在 `test/T27.test.mjs` 写 `private_history_stays_local`。完成两个并行修改后原目录没有 .git。随后在原目录正式建仓并推送本机裸仓库，接收端只含选中文件的正式历史。半途断电的批量移动能区分已做、待做和冲突。

  `assert.deepEqual(actual, {"originalFolderHasGitBeforePromotion":false,"privateCommitsInRemote":0,"onlySelectedFilesPublished":true})`

- [ ] 先运行 `npm.cmd run verify:task -- T27`，确认失败源于本卡缺失的行为。
- [ ] 在应用数据目录按项目身份建立专用仓库，仅导入批准的文件，记录输入指纹和基线。排除嵌套仓库元数据和指向外部的链接，使用应用的本地试验提交身份。
- [ ] 成员按尝试在专用仓库工作，经验证后回到 T19 的逐项写回。批量移动/删除同时复核源、目标、重名和用户的原内容，恢复根据实际状态进行。
- [ ] 用户后续想正式建仓时只选择当前项目文件，复核在途操作、待应用补丁和新基线，再由普通发布客户端处理。
- [ ] 运行 `npm.cmd run verify:task -- T27` 验证合成用例，再运行 `npm.cmd run verify:task -- T27 --machine` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　交迁移前后文件指纹、两套 Git 历史及恢复收据。触发条件不足时沿用 v0.1 按文件交付。

<a id="t28"></a>

## T28　验证纯 TUI 的 ConPTY 观察与人工接管

P3 · 负责岗位为终端兼容。前置任务为 [T26](03-windows-delivery-and-release.md#t26)。

**输入与范围**　只提供原生交互终端的受检样本、T13 的窗口和 T11 的受管进程控制。

**负责文件**　`src/adapters/conpty.ts`、`native/win/conpty/session.cpp`、`native/win/conpty/CMakeLists.txt`、`test/scenarios/native-tui.mjs`。测试放在 `test/T28.test.mjs`。

**接口与交付物**　`conptyPort(config): RuntimePort` 和带能力限制的观察/接管模式。

**执行步骤**

- [ ] 在 `test/T28.test.mjs` 写 `viewer_sends_zero_keys`。浏览、复制和搜索无输入字节送入实际应用。显式接管后的输入只到目标会话，退出接管即恢复浏览。另一窗格不受影响。

  `assert.deepEqual(actual, {"browseInputBytes":0,"inputDeliveredOnlyToTakenSession":true,"inputAfterRelease":0})`

- [ ] 先运行 `npm.cmd run verify:task -- T28`，确认失败源于本卡缺失的行为。
- [ ] 用 Windows 伪控制台承载一个已知 TUI，记录屏幕更新、Unicode、尺寸变化、备用屏幕及进程退出。比较直接 Win32 封装与 node-pty 的分发依赖，保留通过正常打包路径的一种。
- [ ] 浏览键由本地视图处理。单独的人工接管状态显示当前操作者和输入去向，可终止接管。进程按键与结构化成员普通消息分别记录。
- [ ] 原应用只给画面时展示捕获内容和观察限制。回答绑定原问题、审批、取消等能力逐项验证，不能可靠关联就只作观察或显式人工操作。
- [ ] 运行 `npm.cmd run verify:task -- T28` 验证合成用例，再运行 `npm.cmd run verify:task -- T28 --machine` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　交样本录像/转录、控制证据和打包成本。支持观察并不自动获得 Lead 或受管审批资格。

<a id="t29"></a>

## T29　适配 Linux 单机宿主

P4 · 负责岗位为Linux 平台。前置任务为 [T26](03-windows-delivery-and-release.md#t26)。

**输入与范围**　T01 的跨平台契约、已发布 Windows 行为和同组验收夹具。在原生 Linux 的普通用户环境运行。

**负责文件**　`src/platform/linux.ts`、`src/discovery/linux.ts`、`packaging/linux/build.sh`、`test/scenarios/linux-host.mjs`。测试放在 `test/T29.test.mjs`。

**接口与交付物**　`linuxHost(): PlatformHost` 和 Linux 单机发行候选。复用图、调度、UI、SQLite、请求和工作区逻辑。

**执行步骤**

- [ ] 在 `test/T29.test.mjs` 写 `linux_same_contract`。两次同号请求仍按原会话路由。用户选定范围之外的合成文件不被成员写入。守护进程重开后恢复原待办。

  `assert.deepEqual(actual, {"matchesOriginalCalls":true,"outsideFileModified":false,"pendingRestored":true})`

- [ ] 先运行 `npm run verify:task -- T29`，确认失败源于本卡缺失的行为。
- [ ] 基于当前用户的 PATH、包管理器记录和实际 launcher 查找候选。将本地 IPC 映射为有用户权限边界的 Unix 域套接字，记录进程组、取消及孤儿子进程核对方式。
- [ ] 验证真实系统上的子进程文件/网络边界、权限、符号链接、Git 工作树和终端显示，按能力标注差异。在原生 Linux 运行相同的单人、倒序答复和续办用例。
- [ ] 制作可在选定发行版解压运行的包，把发行版、架构、依赖、权限及不支持场景列入测试记录。
- [ ] 运行 `npm run verify:task -- T29` 验证合成用例，再运行 `npm run verify:task -- T29 --machine --live` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　交该平台的独立兼容表。仅有 WSL 或模拟终端结果时继续标明原生平台待实测。

<a id="t30"></a>

## T30　适配 macOS 单机宿主

P4 · 负责岗位为macOS 平台。前置任务为 [T26](03-windows-delivery-and-release.md#t26)。

**输入与范围**　与 T29 相同的 PlatformHost 契约及发布行为，在普通 macOS 登录用户和实际授权的工具环境验证。

**负责文件**　`src/platform/macos.ts`、`src/discovery/macos.ts`、`packaging/macos/build.sh`、`test/scenarios/macos-host.mjs`。测试放在 `test/T30.test.mjs`。

**接口与交付物**　`macosHost(): PlatformHost` 和可本地安装/解压启动的 macOS 候选包。

**执行步骤**

- [ ] 在 `test/T30.test.mjs` 写 `macos_same_contract`。GUI 启动也能定位已支持的入口，手动工具标注来源。请求倒序准确、用户已有暂存差异不变，失效权限在重启后不会自动恢复。

  `assert.deepEqual(actual, {"registeredToolFoundFromGui":true,"indexUnchanged":true,"invalidGrantReused":false})`

- [ ] 先运行 `npm run verify:task -- T30`，确认失败源于本卡缺失的行为。
- [ ] 枚举用户 PATH、包管理器、应用包中的可执行入口和便携路径，区分 GUI 启动环境与交互 shell 的路径差异。按实际权限处理不可读位置。
- [ ] 实现每用户本地 IPC、进程取消与文件权限边界。以含空格路径、符号链接、大小写语义差异和关联工作树重跑用户现场保护与恢复。
- [ ] 在候选包上验证所声明的机型/架构和首次打开流程。复跑真实 Lead 及两成员请求、普通目录交付、Git 合并验证和跨轮续办。
- [ ] 运行 `npm run verify:task -- T30` 验证合成用例，再运行 `npm run verify:task -- T30 --machine --live` 验证现场。记录两次的结果、退出码和证据目录。

**交接与失败处理**　交机型、架构、系统版本、实际终端和跨工具证据。多机协作留待另外定义需求与验收。
