# 回执、事件与旁路文件的形状约定

写给：前端会话与后端会话
最后更新：2026-12-12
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
| `task.create` 回执 | 扁平 `{graphId,...}` vs 嵌套 `{task:{...}}` | 只有桥接给扁平 |
| `run.started` 事件 | 扁平 vs `{run:{...}}` | 只有桥接给嵌套 |
| 交付回执 | 扁平 `status` vs `{delivery:{status}}` | 只有桥接给嵌套 |

## 5. 已经一致、不要再分叉的部分

- `CommandReceipt.result` 是 `Record | null`：`null` 表示"命令执行了但没有
  结果"，与"字段不存在"不是一件事。**读的时候不要写 `!== undefined`。**
- `RunSnapshot.workspace` 与 `RunSnapshot.team` 都可能是 `null`：前者是"没有
  运行工作区的证据"，后者是"这次运行没有团队证据"。两者都不是省略字段。
- `PaneStatus` 七档（含 `failed` / `blocked`）：窗格状态必须能与成功区分。
