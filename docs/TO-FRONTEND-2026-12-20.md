# TO-FRONTEND 2026-12-20：B1–B4 完成与集成清单

后端分支 `backend/contracts-snapshot-events` 已完成 B1、B2、B3、B4 并推送。请按**父提交顺序**拣选：

| 顺序 | 提交 | 父提交 | 内容 |
| --- | --- | --- | --- |
| 1 | `e473713` | `1e0e9b9` | B1 启动预检与服务启动信号；B2 团队冷启动许可证据、`toolPaths` 与决定投递 |
| 2 | `7da06e0` | `e473713` | B1+B2 工作记录（文档） |
| 3 | `da7c3c1` | `7da06e0` | B3 `project.configure`：契约、校验、一次保存/显式解绑、严格项目状态加载 |
| 4 | `7ce5465` | `da7c3c1` | B4 `streams(runId?)`、未知运行快照、串行视图写入器、窗格/请求差量事件 |
| 5 | `6653429` | `7ce5465` | B3/B4 工作记录与计划文档 |

若分支上还没有后端文档提交 `1e0e9b9` 的同内容提交，先拣选 `cac605d..1e0e9b9` 中的文档提交再接上表；代码文件与父提交一致。

## 给 F1（配置向导）

新增命令 `project.configure`（共享契约与后端校验均已有提交 `da7c3c1`）：

```ts
type AgentChoice = { candidateId: string; model: string | null };
type ConfigurePayload = { member: AgentChoice; lead?: AgentChoice | null };
type ConfigureResult = {
  projectId: string;
  root: string;
  member: AgentRef;
  lead: AgentRef | null;
  remembered: boolean;
  rememberedError?: string;
};
```

- `member` 必填；`lead` **省略**沿用目标项目原绑定，显式 `null` 才解除绑定。
- 校验失败/候选失效返回失败回执，旧项目与最近工作区不变。
- 存在活动非合成运行时拒绝重配并说明原因。
- 项目状态已保存但最近工作区写入失败时回执成功且 `remembered: false`、带 `rememberedError`。
- `project.json` 损坏或根目录错配会保留原文件并返回诊断，不再静默清空。

## 给 F3 / F4（观察与请求管理）

- `BackendService.streams(runId?: string): boolean`：不传仍表示本进程有事件通道；传 `runId` 只在本通道启动过该运行时为 true，独立观察进程必须为 false 并退回快照轮询。
- `snapshot({ runId })` 对未知运行返回 `run: null`、空窗格与空请求（不会退回最近一次运行）。
- `run.start` 事件现为真实差量：
  - `pane.joined` 负载含完整 `pane`（与快照同形的 `PaneSnapshot`）；
  - `pane.entry` 只发新增条目，不重复历史；
  - `pane.status` 只在状态变化时发；
  - `request.created` 只在请求新增时发一次（`payload.requestRef` + `payload.paneId`）；
  - `request.decided` 在 `request.approve/deny/answer` 成功后按原引用发（`payload.decision`，answer 带 `text`）；
  - 未被决定而消失的请求发 `request.closed`；
  - 最终节点/待决/交付状态先持久化并补齐差量，再发 `run.finished`。
- `view.json` 写入改为串行原子发布（唯一临时文件 + 同目录替换），同屏与独立观察者不会读到半帧或旧帧覆盖终态。

## 验证

- B3 相关 100 项：98 通过 / 2 跳过。
- B4 相关 69 项与 B1–B4 合并回归 106 项：全通过。
- B4 目标测试已做反证：将 `streams(runId)` 退回只查事件通道后复现红灯，恢复后 sha256 一致。

后续按计划开始 B5（多成员并行前的请求隔离、重试身份与跨进程决定锁）。


## B5 完成（后续提交）

在原有清单后追加拣选：

| 顺序 | 提交 | 父提交 | 内容 |
| --- | --- | --- | --- |
| 6 | `b4ce060` | `4c4e7bb` | 视图写入器 Windows rename 瞬时失败短重试（B4 测试稳定性） |
| 7 | `c7b4956` | `b4ce060` | B5 请求按尝试隔离、重试新身份、跨进程决定锁与 SQLite 冲突判定、按尝试号停止 |

- B5 一般不改前端契约形状；行为上：重试（如实现节点失败重跑）会更换 attemptId/sessionId，旧尝试号停止/决定会被明确拒绝，不会命中新尝试；旧待决只清自己的键，不覆盖其他尝试。
- `decideRun/answerRun` 现在通过 SQLite 事务登记决定：相同答案重放返回原结果，相异答案冲突失败，已关闭/过期请求拒绝。
- 重试时会先持久化新绑定；快照节点 `attemptIds` 保留历史尝试，当前窗格身份取最新绑定。


## B6 完成（后续提交）

| 顺序 | 提交 | 父提交 | 内容 |
| --- | --- | --- | --- |
| 8 | `45514ec` | `343a0ab` | B6 版本化草稿修订、确认版本校验、草稿 preview 与图快照节点详情 |

### 给 F5 的接口/样本

- `task.create` 新增可选 `template: "auto"` 与可选 `delegation: "auto"|"required"|"lead-only"`；`result.task.preview` 现含 `mode/nodeCount/requiresConfirmation/clarifications/reasons`。
- `task.update`：`{ graphId, revision, goal?, delegation?, changes?: [{ nodeId, readScopes?, writeScopes?, acceptance? }] }`；成功返回 `{ task: TaskSummary, daemonCount: 1 }`（新 revision+1、state draft、hash null），detail 含新版本号。版本不匹配/空更新/越界范围/缺验收/未知节点/未知图/lead-only 冲突/已确认图均 failed 且不改图。
- `task.confirm` 必须带用户看到的 `revision`；旧版本确认 failed，detail 含 `revision`，图仍保留最新草稿。
- `snapshot({ graphId })` 的 `graph` 增加 `preview`、`delegation`、`finalAcceptance`、`requiresIndependentReview`；节点增加 `inputs/outputs/acceptance/approvalOperations/allowFileApproval/permissionProfile/workspacePolicy/tempDir/owner/suggestedConfig`（`suggestedConfig` 只含 configId/agentId/product/model，无凭据）。


## B7 完成（后续提交）

| 顺序 | 提交 | 父提交 | 内容 |
| --- | --- | --- | --- |
| 9 | `e47ebba` | `879641f` | B7 执行器按确认图角色/范围运行，支持非 CSV 任意路径与测试文件名，重试替换旧组合产物 |

- 前端 F5/F6 无需新接口形状；确认图的节点名不再需要固定为 spec/implement/cases，角色齐全即可执行。
- 测试文件目录从 tests/ 扩展为 test/tests/checks 或 *.test.* / *.spec.*；T24 新增 non_csv_paths_follow_confirmed_graph。


## B8 完成（后续提交）

| 顺序 | 提交 | 父提交 | 内容 |
| --- | --- | --- | --- |
| 10 | `793c2db` | `d93917e` | B8 交付整组预检零写入、拒绝/冲突种子隔离与 prerequisiteHashes、修订后迟到决定校验 |

- F6 续办样本：`delivery.approve` 选中的任一文件在预览后发生用户修改时，回执 `status: conflict`、`operations: []`，不写其他文件；`baseFrom` 指向 denied/conflict 运行会明确失败；approved 后重启重放同 commandId 只生效一次。
- 尚留待后续卡：artifact.preview、verification.run、并行调度、运行中 revision 持久化。


## 最终稳定性提交

| 顺序 | 提交 | 父提交 | 内容 |
| --- | --- | --- | --- |
| 11 | 见 `git log` 最新（fix: harden view rename retries...） | `661881f` | 视图写入重试窗口与 baseFrom 缺失兼容措辞 |

后端本树 `npm.cmd test` 全量：384 项，369 通过 / 0 失败 / 15 跳过。
