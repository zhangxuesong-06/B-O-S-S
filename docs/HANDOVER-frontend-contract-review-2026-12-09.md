# 前端接手交接 · 冻结契约与 Task 6 审查

2026-12-09。契约可以按后端给的顺序接入。Task 6 仍有两个直接影响用户决定的问题：空文件选择会触发全量写回，同类审批在交给执行端时丢失原请求身份。先处理这两项，再验收终端界面。

## 工作位置和分工

| 工作内容 | Git 工作树 | 本次检查所见 |
| --- | --- | --- |
| 前端、CLI、视图和本交接 | `D:\DSH WorkSpace\B-O-S-S` | `frontend/task6-cli-client`，`HEAD=73682e6`，正在拣选 `63be729` |
| 后端、共享契约、运行与交付服务 | `D:\DSH WorkSpace\B-O-S-S-backend` | `backend/contracts-snapshot-events`，冻结版本 `ca4fe51` |

前端会话持有第一个工作树的索引。审查时已有未提交的 CLI、UI、测试和 `WORKLOG.md` 修改，`src/frontend/` 下的五个文件也尚未跟踪。冻结提交从第二个工作树核对。以下拣选由持有前端索引的会话执行。

`main.ts`、`home.ts`、`setup.ts` 已经调用 `FrontendClient`。进程内桥接 `bridge.ts`、文件和客户端两种 `watch` 来源均已存在。旧交接里的“桥接未写、7 项 RED”记录的是较早阶段。独立运行的 `release audit` 当前有单独的入口。[旧交接](HANDOVER-2026-12-09-task6-frontend.md) · [Task 6 验收要求](superpowers/plans/2026-12-08-frontend-backend-architecture.md#task-6-make-the-current-cli-a-real-frontend-client)

## 当前拣选如何继续

后端提交的父子顺序为 `6bb15a0 → 0083b71 → 63be729 → a3ea95e → 2e82ff5 → e7c810c → ca4fe51`。`git cherry` 已确认前端的 `73682e6` 与 `a3ea95e` 补丁等价。

**这次三处冲突都取 `63be729` 的完整文件。** `src/core/contracts.ts` 在前端 `HEAD` 和共同基线的 Git blob 相同。将现场唯一冲突块取来件后，整份文件与 `63be729` 相符。另两个冲突路径 `src/backend/contracts.ts` 和 `test/backend-service.test.mjs` 在前端 `HEAD` 缺失，磁盘上的来件也分别与该提交相符。正文比较统一了换行符。这样已取得 `0083b71` 的基础内容，不必另拣它，也不必回退重来。

1. 在**前端工作树**运行下面的只读检查。预期分支为 `frontend/task6-cli-client`，`HEAD` 为 `73682e6`，`CHERRY_PICK_HEAD` 为 `63be729`，未合并路径及当前暂存范围均只含下列三个文件。如现场已前进，按新位置核对，跳过已经完成的步骤。

   ```powershell
   Set-Location -LiteralPath 'D:\DSH WorkSpace\B-O-S-S'
   $contractPaths = @('src/core/contracts.ts', 'src/backend/contracts.ts', 'test/backend-service.test.mjs')
   git branch --show-current
   git rev-parse --short HEAD
   git rev-parse --short --verify CHERRY_PICK_HEAD
   git diff --name-only --diff-filter=U
   git diff --cached --name-only
   ```

2. 在上述现场条件成立时定向恢复并暂存这三个文件。第二条命令退出 `0` 表示三个暂存文件与本次来件一致。第三条输出应只有这三个路径。核对后单独运行 `git cherry-pick --continue`。

   ```powershell
   git restore --source=63be729 --staged --worktree -- $contractPaths
   git diff --cached --exit-code 63be729 -- $contractPaths
   git diff --cached --name-only
   ```

3. 此次为单提交拣选，检查时没有后续 `sequencer/todo`。依次单独执行 `git cherry-pick 2e82ff5`、`git cherry-pick e7c810c`、`git cherry-pick ca4fe51`，每次成功后再执行下一条。新的冲突按新内容检查。最后运行 `git diff --exit-code ca4fe51 HEAD -- $contractPaths`，预期退出 `0`。前端生成的新提交哈希会与后端不同。

## 审查发现与验收

| 优先级 | 本轮证据与用户影响 | 接手人和验收条件 |
| --- | --- | --- |
| **P1 文件交付** | 在只含两个合成文件的临时项目里，通过正常 CLI 传入会解析为空选择的 `--only` 参数。命令退出 `0`，两个文件均被写回。`main.ts` 生成 `[]`，`bridge.ts` 省掉空数组，`deliverRun` 即使收到 `[]` 也会回退到全部就绪文件。冻结契约明确区分空数组和省略。 | 前端保留显式选择，后端修正交付执行入口。分别验收省略选择、指定一个文件、显式 `[]`、不能解析出文件名的 `--only`。后两种必须是零写入，可用参数错误提示无效的 CLI 输入。[CLI](../src/cli/main.ts#L449) · [桥接](../src/frontend/bridge.ts#L683) · [执行入口](../src/cli/tasks.ts#L445) |
| **P1 请求归属** | 在同一运行登记 A、B 两条许可，保留不同的会话和尝试，先拒绝 B、再批准 A。桥接两次均回 `completed`，落盘只有 `permitQueue: ["deny", "approve"]` 和时间戳。原请求的身份在持久化时丢失。CLI 的 `run decide` 和 `run answer` 也只选同类待办的第一条。此次复现到决定文件，未观察真实成员错收。 | 前端在有多条同类待办时要求点选或指定请求。后端让完整 `RequestRef` 随决定回到原调用，记录实际投递结果。验收同类双请求倒序处理、重复决定、连接代次过期，分别核对 A、B 的回执。[CLI 选择](../src/cli/main.ts#L379) · [决定投递](../src/frontend/bridge.ts#L631) · [现有决定文件入口](../src/cli/tasks.ts#L775) |
| **P1 运行状态** | 后端校验器接受带 `failed` 或 `blocked` 窗格的快照。前端两次都以 `panes[1].status` 拒绝整份快照。旧文件桥接还会把这两种状态显示为 `running`。 | 前端共享状态定义，校验、投影、渲染和旧文件路径保留失败与受阻。验收一个成员失败时，同屏仍能查看其他成员。[前端校验](../src/frontend/contracts.ts#L425) · [旧文件映射](../src/frontend/bridge.ts#L90) |
| **P1 终端接管** | 使用冻结样例中的终端窗格发出合法接管意图。`FrontendClient` 只把 `operator` 放入 `payload`，冻结校验器因信封缺 `client` 返回 `ERR_REQUIRED_FIELD`。接管、输入和释放共用这项身份检查。 | 前端传输绑定实际客户端身份，后端按连接身份和租约复核。验收持有者输入与释放、旁观者调整尺寸以及另一个客户端被拒。保留只读浏览。[命令封装](../src/frontend/client.ts#L278) · [终端动作](../src/frontend/terminal-pane.ts#L150) |
| **P2 回执重放** | 用同一 `commandId` 先提交 `delivery.approve`，再提交 `delivery.reject`。前端返回第一次的 `completed / delivery.approve`，第二次意图没有到达传输。该实验用内存传输，没有执行文件交付。 | 前端对比原信封内容或交给后端回执账本判定。相同内容重放一次，不同内容返回冲突。跨传输核对回执的命令类型和 ID。[客户端缓存](../src/frontend/client.ts#L245) |
| **P2 标题和界面入口** | 冻结样例中已有 `project.root`、`agents.lead` 和 `agents.member`。前端显示 `工作区 undefined  Lead 未选择  成员 未选择`。`run watch --tui` 在选择事件源之前也要求 `viewPath`，会拦住只提供事件流的后端。关系图已有渲染函数，源码里尚未找到 CLI/TUI 对它的调用。 | 前端从快照顶层组成显示模型，统计所有待办，包括无窗格归属的请求。先按传输能力选视图源，只在文件回退路径要求文件名。用正常入口验收工作区、Lead、成员、任务关系以及运行中的窗格。[标题](../src/ui/transcript.ts#L863) · [观察入口](../src/cli/main.ts#L425) · [关系视图](../src/ui/relationships.ts#L84) |

## 与后端对齐的边界

- 冻结契约已使用 `paneId`、`pendingApprovals[].ref`、`requests[].request` 和事件 `payload.requestRef`。`attempt.stop` 与 `run.cancel` 均存在。前端可以保留扁平的本地操作对象，在传输前生成必填 `commandId` 并封装 `payload`。早先按 `0083b71` 列出的字段差异不能直接用于改名。
- 快照、事件、命令和回执以冻结的 `src/core/contracts.ts` 为依据。保留前端专用的显示模型、浏览状态和本地“结果未知”。冻结的服务端回执有 `accepted / completed / rejected / failed` 四种。未绑定项目的 `project.open`、`agent.refresh` 在实际后端校验中可省略 `projectId`，而 `BackendCommandEnvelope` 的静态声明当前仍写作必填。接入时让后端维护者处理这处类型差异。
- 临时桥接生成的事件缺少 `channel`，请求事件还使用空 `paneId`。冻结校验器要求有效通道以及请求所属的尝试和窗格。遗留数据确实缺归属时可经快照的 `requests[].paneId = null` 呈现。传输双方应用同一份真实样例覆盖快照、事件、命令和回执；权限和证据由后端判定，前端据返回的窗格能力显示操作。

## 验证记录和接手顺序

使用 Node `v24.19.0`。在独立临时目录复制前端当前源码，再放入后端冻结版的三个契约文件。TypeScript 编译通过，运行时资产已复制。在该副本运行 `test/backend-service.test.mjs` 和 `test/T13.test.mjs`，共 **94/94 通过**（52 + 42）。另选跑 T14 的无待决许可与交付选择、T26 的未绑定项目发行审计，共 **3/3 通过**。上表的跨端样例与空选择探测补充了现有测试。审查范围为合成验证，完整 `npm test`、真实模型会话及交互式终端未在本轮复跑。

接手顺序是完成契约拣选，给空交付和同类倒序审批补跨端回归，再接入快照投影与终端身份，最后在两个客户端验证同屏观察和管理区操作。后端会话负责服务端投递与写回，前端会话负责视图、选中项和命令发送。拣选和修复完成后，在前端工作树先 `npm run build` 再 `npm test`，测试加载的是 `dist/`。
