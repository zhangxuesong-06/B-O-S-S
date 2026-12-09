# 前后端契约变更清单（2026-12-09）

后端会话写给前端会话，用于整分支审查与切换到共享类型时逐条核对。
依据：`src/core/contracts.ts` 在 `6bb15a0`（基线）到 `f4d1c42` 之间的实际差异，以及前端 `src/frontend/contracts.ts` 与它的导出对照。
**每一行都从代码核出，不是凭记忆。** 前端若发现与实际代码不符，请指出——以代码为准。

## 1. 契约版本

`BACKEND_CONTRACT_VERSION = 1`（后端）、`FRONTEND_CONTRACT_VERSION = 1`（前端）。两者数值相同但**不是同一个常量**：切换后应只保留后端的那个，前端自己的常量删掉或改为 re-export。

## 2. 共享类型：只增不改

从 `6bb15a0` 到 `f4d1c42`，`src/core/contracts.ts` 的改动**全部是新增**，没有删除或重命名任何既有类型。既有类型（`Route`、`RequestRef`、`PublicEvent`、`CapabilitySet`、`Assignment`、`RuntimePort` 等）保持原样，`Route` / `RequestRef` 是前端目前唯一引用的两个。

## 3. 切换时必须对齐的字段

### 3.1 `PaneStatus` 多了两档

```ts
"running" | "waiting" | "awaiting_user" | "awaiting_permission" | "done" | "failed" | "blocked"
```

前端目前只有前五档。切换后必须处理后两档，否则 TypeScript 的穷尽检查会报错（或者更糟：失败显示成 `running`）。

**语义**：`failed` = 尝试失败；`blocked` = 被宿主或权限边界挡住（不是成员失败，但也没完成）。`done` 只表示成功完成。

### 3.2 `RunSnapshot` 两个必填字段

```ts
interface RunSnapshot {
  // ...既有字段
  mode: "live" | "synthetic" | "team";
  verification: VerificationSnapshot | null;
}
```

- `mode`：对应前端 `RunHeader.mode`，语义相同
- `verification`：对应前端 `RunHeader.verification`，形状也一致（`command` / `exitCode` / `stdout` / `stderr` / `attempts`），但**允许为 null**（尚未执行）

前端若直接把自己的 `RunHeader` 换成后端的 `RunSnapshot`，注意后端**没有** `reason`、`viewPath`、`createdAt` 之外的运行目录字段——`reason` 目前不在快照里，这是已知缺口（见 §6）。

### 3.3 `CommandReceipt` 新增 `result`

```ts
interface CommandReceipt {
  commandId: string;
  type: BackendCommandName;
  acceptedAt: string;
  completedAt: string | null;
  status: "accepted" | "completed" | "rejected" | "failed";
  detail: string | null;
  code: string | null;
  result: Record<string, unknown> | null;   // 新增
}
```

前端读的 `receipt.result` 现在有数据通路。注意后端的 `status` **没有** `"unknown"`——前端把异常与回执不匹配记为 `unknown` 是客户端行为，不是契约状态。

### 3.4 `RunStatus` 补了两档

```ts
"starting" | "running" | "awaiting_user" | "paused" | "completed" | "failed" | "blocked" | "cancelled"
```

`awaiting_user` 是运行记录实际会写的状态（`src/cli/tasks.ts`），此前后端类型里缺失。`cancelled` 对应 `run.cancel` 的结果。

### 3.5 终端命令的身份

`terminal.input` / `terminal.takeover` / `terminal.release` 的 `payload.operator` 只能**重复**信封上的 `client`，不能替代它：

- 缺 `client` → `ERR_REQUIRED_FIELD` at `client`
- `operator !== client` → `ERR_TAKEOVER_NOT_OWNER` at `payload.operator`

非终端命令不要求 `client`，缺失不会被拒。

## 4. 前端有、后端没有的类型

这些在前端契约里存在，后端契约里**没有对应物**。切换时每一个都要处理：

| 前端类型 | 处理建议 |
| --- | --- |
| `AttemptRoute` | 后端叫 `AttemptTarget`（`runId` + `nodeId` + `attemptId` + `paneId`），字段相同、名字不同。改用后端名。 |
| `BackendTransport` | 传输接口属于前端；后端只提供实现（`src/backend/service.ts`）。**保留在前端**。 |
| `CommandEnvelope` | 后端叫 `BackendCommandEnvelope`（`commandId` / `type` / `projectId` / `payload` / 可选 `expectedRevision` / 可选 `client`）。改用后端名，注意 `projectId` 在后端**可选**（引导命令）。 |
| `CommandStatus` | 后端叫 `CommandReceiptStatus`，且不含 `"unknown"`。 |
| `ContractProblem` | 校验问题列表是前端自己的形状；后端抛 `ContractError { code, path }`。保留在前端，或改成 `{ code, path }`。 |
| `EntryKind` | 后端用 `PaneEntry.kind` 的内联联合，没有导出独立类型。 |
| `FRONTEND_CONTRACT_VERSION` | 用后端的 `BACKEND_CONTRACT_VERSION`。 |
| `GraphSnapshot` | 后端叫 `TaskGraphSnapshot`（`graphId` / `revision` / `objective` / `state` / `hash` / `workspace` / `nodes` / `edges` / `blockers` / `issues`）。 |
| `IssueSnapshot` | 后端叫 `GraphIssueSnapshot`，字段逐字段一致（见 §6.1）。 |
| `ProjectSettingsSnapshot` | 后端同名，字段一致（见 §6.2）。 |
| `RunHeader` | 后端叫 `RunSnapshot`，但字段集不同（见 §3.2）。 |
| `SnapshotQuery` | 后端 `snapshot(query?: { runId?: string })`，形状相同。 |
| `StartedRun` | 后端没有。`run.start` 的结果走 `receipt.result`。 |
| `TaskTemplate` | 后端用 `BackendPayloads["task.create"].template` 的内联联合。 |

## 5. 后端有、前端没有的类型

切换后前端会多出这些名字。大多不必用，但几个值得知道：

- `NodeAuthorisation` — 节点授权（`readOnly` / `allowMemberInput` / `allowAnswer` / `approvalOperations`）。窗格能力由它和配置证据共同算出。
- `TakeoverLease` — 接管租约（`sessionId` / `owner` / `acquiredAt` / `releasedAt`）。
- `TerminalSession` — 终端会话（尺寸、`attachState`、`leasedBy`），不含屏幕缓冲。
- `VerificationSnapshot` — 见 §3.2。
- `RunListItem` — 运行列表项（`runId` / `graphId` / `revision` / `status`），供切换运行。
- `BackendPayloads` / `BackendCommandOf<K>` — 每种命令的 payload 类型映射。写命令构造时比扁平联合更有用。
- `CAPABILITY_NAMES` / `CapabilitySet` / `ScopeProof` — 发现与能力证据，前端目前不涉及。
- `ArtifactRef` / `ApplyReceipt` / `DeliveryReceipt` — 产物与交付回执，目前只在后端内部使用。

## 6. 已知缺口（后端尚未提供，前端不要假设存在）

这些是审查中发现、但**尚未**进入契约的：

1. ~~**`RunSnapshot.reason`**~~ — **已补**（`793096b`）。运行失败或阻塞时给出原因，正常运行为 `null`；给空字符串会被拒。
2. ~~**草稿阻塞项与图校验问题**~~ — **已补**（`f22c57a`）。见 §6.1。
3. ~~**项目设置**~~ — **已补**（`f22c57a`）。见 §6.2。
4. **候选列表** — `Candidate` 类型在后端有，但快照里不携带；`agent.refresh` 的结果走 `receipt.result`。
5. **`verification.run` 的结果落点** — 命令存在，但结果只能进 `receipt.result`，快照里的 `RunSnapshot.verification` 由运行本身写入。

### 6.1 `TaskGraphSnapshot` 的两个新数组（`f22c57a`）

```ts
interface GraphIssueSnapshot {
  code: string;
  severity: "error" | "warning";
  message: string;
  nodeId?: string;   // 只在能定位到某个节点时出现
  path?: string;     // 只在能定位到某个工作区路径时出现
}

interface TaskGraphSnapshot {
  // ...既有字段
  blockers: GraphIssueSnapshot[];
  issues: GraphIssueSnapshot[];
}
```

- **必填，不是可选**。空数组表示"没有"，缺字段表示生产者漏了——两者不能混。切换后前端的 `IssueSnapshot` 换成后端的 `GraphIssueSnapshot`，字段逐字段一致。
- **`blockers` 与 `issues` 的区别**：`blockers` 是生成草稿时就知道、确认时必须让用户拍板的事；`issues` 是后端对整张图的校验结果。
- **`nodeId` / `path` 缺席而不是空字符串**：给出空串会被拒（`ERR_REQUIRED_FIELD`），因为客户端无法区分"指向某个节点"和"没有指向"。
- `severity` 只有 `error` / `warning` 两档；`info` 会被拒。

### 6.2 `ProjectSnapshot.settings`（`f22c57a`）

```ts
interface ProjectSettingsSnapshot {
  filePolicy: "auto" | "files" | "git";
  delegation: "auto" | "required" | "lead-only";
  memberInput: boolean;
  concurrency: number;   // >= 1
}
```

必填。前端的 `ProjectSettingsSnapshot` 字段逐字段一致，切换时直接换名即可。`concurrency` 为 0 会被拒（`ERR_RANGE`）——0 会让调度器永远排不出节点。

若其中某项对前端是阻塞的，告诉后端，按优先级补进契约——**不要在前端自行扩展类型**，那会让两边再次分叉。

## 7. 已冻结、不应再改的部分

以下已经过三轮独立审查并修复，视为稳定：

- 快照按**选中的运行**组织（`project` / `agents` / `graph` / `run` / `nodes` / `panes` / `requests` / `artifacts` + `runs[]`）
- 请求事件的原始引用只在 **`payload.requestRef`**
- 交付选择的三种形态不折叠（省略 = 全部就绪；非空 = 所列；空数组 = 零写入）
- 无窗格请求（`paneId: null`）可以决定
- 只读节点不获 `send` 与终端 `takeover`
- 引导命令（`project.open` / `agent.refresh`）**省略** `projectId`，不用空字符串

## 8. 命令名清单

后端 35 个（规格 §4.3 的 26 个 + 9 个前端已在用的扩展）：

```
project.open  agent.refresh  agent.select  agent.add  agent.models
task.create  task.update  task.confirm
run.start  run.pause  run.resume  run.cancel  run.retry
attempt.stop  attempt.retry
request.answer  request.approve  request.deny
member.send  member.input.enable  member.revoke
terminal.attach  terminal.detach  terminal.takeover  terminal.release  terminal.input  terminal.resize
artifact.preview  verification.run
delivery.approve  delivery.reject
preferences.export  preferences.import  release.audit  workspace.init
```

前端 **31 个**命令名，**全部包含于**后端 35 个；后端多出 4 个：

```
artifact.preview  run.retry  task.update  verification.run
```

> **2026-12-09 更正**：本节初稿写"前端 24 个、后端多 11 个"，是错的。前端把若干命令**合并声明**在同一行（`run.pause | run.resume | run.cancel`、`request.approve | request.deny`、`attempt.stop | attempt.retry | member.revoke`、`terminal.attach | terminal.detach`、`terminal.takeover | terminal.release`），初稿的解析只取了每条声明的首个名字，于是把 `attempt.retry`、`member.revoke`、`request.deny`、`run.cancel`、`run.resume`、`terminal.detach`、`terminal.release` 误判为前端缺失。
>
> 正确结论：前端**只缺 4 个**（上列）。前端会话核对后指出此错误，后端重新解析源码确认。切换时无需为那 7 个命令做任何工作。
