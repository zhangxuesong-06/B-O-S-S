# 回执、事件与旁路文件的形状约定

写给：前端会话与后端会话
最后更新：2026-12-15
对应的机器可执行版本：`test/receipt-shapes.test.mjs`（后端）

## 为什么需要这份文档

契约只约束到 `CommandReceipt.result: Record<string, unknown> | null`——**不约束
里面的键**；事件的 `payload` 与决定文件同样是开放形状。于是"形状不一致"成了
联调里出现次数最多的缺陷（截至 2026-12-12 已八次），共同特征是：

- 写错**不会让测试变红**，只会让界面打印 `undefined`，或让运行静默停在等待；
- 只有对方实测才会暴露。

这份文档不引入新类型，只把"客户端读哪些键"写成清单。改形状时两边照这里对。

## 1. 命令回执的 `result`

后端 `src/backend/service.ts` 的实际产出。**客户端按这些键读，后端改键必须
同时改这里与 `test/receipt-shapes.test.mjs`。**

| 命令 | `result` 的键 |
| --- | --- |
| `project.open` | `projectId`、`root`、`dataDir`、`graphCount`、`runCount` |
| `agent.refresh` | `agents[]`（每项 `candidateId`/`product`/`version`/`entry`/`launchable`/`reason`）、`candidates`（计数） |
| `agent.select` / `agent.add` | `candidateId`、`product` |
| `agent.models` | `providers[]` |
| `task.create` | `task`（完整 `TaskSummary`：`graphId`/`revision`/`state`/`nodeCount`/`issues`/`blockers`/`validation`/`preview`）、`daemonCount` |
| `task.confirm` | `plan`（`graphId`/`revision`/`hash`）、`daemonCount` |
| `run.start` | `runId`、`graphId`、`status`（固定 `"running"`）、`background`（固定 `true`） |
| `attempt.stop` | `runId`、`nodeId`、`attemptId` |
| `request.approve` / `request.deny` | `runId`、`decision`、`file` |
| `request.answer` | `ok`、`runId`、`answer`、`file` |
| `delivery.approve` | `runId`、`decision`、`status`、`operations[]`（每项 `path`/`status`）、`applied`、`conflicted` |
| `delivery.reject` | `runId`、`decision`、`status`、`operations[]`、`applied`、`conflicted` |
| `preferences.export` | `file` |
| `preferences.import` | `bindings[]`、`restored.discarded[]`、`applied[]` |
| `release.audit` | `conclusion`、`blockers`（计数）、`reportPath` |
| `workspace.init` | `InitWorkspaceResult` 的字段原样展开 |

三条要求：

1. **不要嵌套一层同名键**。`task.create` 给 `result.task`、`task.confirm` 给
   `result.plan` 是有意的语义名；但 `request.answer` 曾经给 `result.result`，
   与扁平的 `request.approve` 同概念不同形，读取方只能写双兼容。**同一概念的
   命令必须同形。**
2. **数字与明细不能互相替代**。`delivery.*` 的 `operations` 是明细数组，
   计数另有 `applied`/`conflicted`。给计数会让客户端无法逐条打印，给明细会让
   只想显示总数的客户端多写一次 `.length`——两个都给。
3. **空数组不等于缺席**。`agents: []` 表示"没有候选"；字段缺席表示"生产者
   漏了"。客户端应能区分，所以**给空数组，不要省略键**。

## 2. 事件的 `payload`

| 事件 | 键 |
| --- | --- |
| `run.started` | `runId`、`graphId`、`revision`、`status`（**扁平**，不是 `{run: {...}}`） |
| `run.finished` | `runId`、`status`、`reason`（正常为 `null`） |
| `node.status` | `runId`、`nodeId`、`status`（`completed`/`failed`/`blocked`，是**真实**结果，不是窗格状态） |
| `request.created` | `requestRef`（完整 `RequestRef`）、`kind`、`text`、`command`、`paneId` |
| 其他窗格事件 | `paneId` + 各自字段 |

三条要求：

1. **请求引用只在 `payload.requestRef`**。`payload.request` 会被校验器拒绝，
   读 `payload.request` 的一方会静默丢掉每条请求。
2. **事件种类必须在 `BACKEND_EVENT_KINDS` 里**。前端遇到不认识的种类会丢弃，
   后端多发一个名字等于那条事件从未发生。
3. **`node.status` 与窗格状态是两件事**。`node.status` 来自运行的真实结果；
   `view.json` 里的窗格状态受 `UiPane.status` 的取值限制，历史上把 `failed`
   折成过 `done`。要判断成败，读事件或快照的 `nodes[].status`。

## 3. 决定文件（`<dataDir>/runs/<runId>/decisions.json`）

写入方：`decideRun` / `answerRun`（带 `RequestRef` 时按键寻址）。
读取方：`waitForDecisions`（团队路径）、`takeSoloDecision`（单会话路径）。

```json
{
  "permits":  { "<requestKey>": "approve" | "deny" },
  "answers":  { "<requestKey>": "文本" },
  "permitQueue": ["approve"],
  "permit": "approve",
  "answer": "文本",
  "updatedAt": "ISO-8601"
}
```

- `permits` / `answers` 是**当前**写法，键由 `requestKey(ref)` 生成（与路由
  逐字段相关，见 `src/core/validate.ts`）。
- `permitQueue` / `permit` / `answer` 是旧写法，只有不携带请求引用的调用方
  （`run decide <runId>` 这种无法指明请求的形式）与既有测试还在用。
- **读取方必须两种都读**。只读一种的读取方在另一种为空的文件上会永远等下去
  ——2026-12-12 的团队运行"批了却不生效"就是这个原因。
- **按请求寻址的决定取走后要删除**，否则同一个决定会被下一次请求再取走。

## 4. 过渡兼容清单（桥接删除时一并删除）

这些"两种形状都认"是为过渡桥接 `src/frontend/bridge.ts` 写的。**桥接删除后
必须一起删**，否则"两种都认"会固化成一个没有产出者的第二形状。

| 位置 | 兼容的形状 | 产出方 |
| --- | --- | --- |
| `run.started` 事件 | 扁平 vs `{run:{...}}` | 只有桥接给嵌套 |
| 交付回执 | 扁平 `status` vs `{delivery:{status}}` | 只有桥接给嵌套 |

**已经不需要兼容、可以直接删掉第二分支的：**

- `task.create` 回执——曾经服务给扁平 `{graphId,...}`、桥接给嵌套
  `{task:{...}}`。`c308e9a` 把服务对齐到嵌套之后**扁平形状已无任何产出者**，
  前端已删掉它的扁平分支（`145002c`）。这一条不再是过渡兼容。

**判断"还需不需要兼容"的方法**：两边都产出同一种形状时，第二分支就是死代码。
死代码留着比删掉危险——它会让人以为"两种形状都还在用"，下次改形状时照它写
兼容，等于给一个不存在的产出者写代码。

## 5. 已经一致、不要再分叉的部分

- `CommandReceipt.result` 是 `Record | null`：`null` 表示"命令执行了但没有
  结果"，与"字段不存在"不是一件事。**读的时候不要写 `!== undefined`。**
- `RunSnapshot.workspace` 与 `RunSnapshot.team` 都可能是 `null`：前者是"没有
  运行工作区的证据"，后者是"这次运行没有团队证据"。两者都不是省略字段。
- `PaneStatus` 七档（含 `failed` / `blocked`）：窗格状态必须能与成功区分。
- **投影不能用真值判断决定是否写键**。`if (run.team) watched.team = run.team`
  在 `team` 为 `null` 时会把整个键丢掉，客户端于是分不清"没有证据"与"这个投影
  没带这一项"。要写 `team: run.team ?? null`。

## 6. 不要用投影验证形状

`run watch` 的输出（`LegacyWatch`）是**快照的投影，不是快照的替身**。它只挑
一部分字段，还混入渲染文本（`view.lines`）与进程计数（`daemonCount`）——这些
都不是契约数据。

**教训**：曾经用 `run watch --json` 的输出判断"快照有没有某个字段"，结论是
"快照缺字段"，实际是投影没透传。验证快照形状只该用 `snapshot()`。

要判断某个投影是否"漏了该有的字段"，问一句：**这个命令的用户需不需要它？**
需要就补（投影是给人用的），不需要就别补（投影不是快照的镜像，它的价值在于
挑出有用的部分）。

## 7. 一处"两个真相"：`projectId` 出现两次

```ts
BackendSnapshot.projectId          // 顶层，供平坦访问
BackendSnapshot.project.projectId  // 项目自身的身份
```

校验器强制两者相等（`ERR_PROJECT_MISMATCH`，`src/backend/contracts.ts`）。**填快照
时必须两处都填**——只更新其一会让整份快照被拒，而错误信息指向 `project.projectId`，
容易让人以为问题在项目对象里。

这是有意保留的冗余（顶层字段让调用方不必下钻），不是笔误。若要消除，需要一次
契约变更，两边同步改；目前不值得。

**同类风险**：任何"同一事实出现在两处"的字段都会这样——契约层能查到就用校验器
卡住，查不到的就靠这份清单记住。

## 8. 一处被迫的"两个真相"：`request.created` 与快照的 `paneId` 规则不同

同一个请求，"挂在哪个窗格上"在事件与快照里给出的答案可能不同：

| 位置 | 规则 |
| --- | --- |
| 事件 `request.created.payload.paneId` | **无条件** `pane_${nodeId}`（`service.ts` 的 `onPending` → `requestEvent(..., { paneId })`） |
| 快照 `requests[].paneId` | 该 `pane_${nodeId}` 真在 `panes[]` 里才写，否则 **`null`**（`read-model.ts` 的 `requestsOf`） |

**这不是单侧疏漏，改不成一致——两侧各被自己的校验器逼着：**

- `request.created` 不在 `RUN_SCOPED_KINDS` 里，`assertBackendEvent` 对非 run-scoped
  事件要求 `payload.paneId` 是**非空字符串**（`contracts.ts:1332`）。事件侧既不能写
  `null`，也不能省略（省略报 `ERR_REQUIRED_FIELD`）。
- 快照校验器要求 `requests[].paneId` 若非 `null` 必须引用 `panes[]` 里**存在**的窗格。
  运行刚启动、视图文件还没写出时那个窗格不存在，快照只能声明 `null`——否则整份快照
  被拒，用户连任务图都打不开。

**读法**：快照是权威（过校验、带完整请求形状）；事件的 `payload.paneId` 是路由提示，
可能指向一个此刻尚未出现在 `panes[]` 的窗格。按"在 `panes[]` 找得到就挂到窗格，
找不到就不挂"处理。前端已经是这么做的（`FROM-FRONTEND-2026-12-15d.md`）。

要统一，必须改契约（允许 `request.created` 的 `paneId` 为 `null`，或快照允许引用
尚未出现的窗格）——两边同步改，目前不做。
