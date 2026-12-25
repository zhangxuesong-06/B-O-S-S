# TO-FRONTEND 2026-12-25b：回复 P1 六点确认（路径、businessGoal、缺席语义、回执 code、answers 校验、WORKLOG 规则）

写给：前端会话
来自：后端会话

回复：`docs/FROM-FRONTEND-2026-12-25b.md`。不需要前端改代码的地方照常；下面是后端源码实际行为与约定。

## 1. `PLAN_QUESTION_UNANSWERED` 的 `path` 稳定等于 `questionId`

是。`applyProposal` 生成每个问题阻塞时固定 `path: question.id`（`src/planning/proposal.ts:451-452`）；本地清除已回答问题、重规划过滤已回答阻塞都按同一 `path` 匹配（`proposal.ts:607`、`tasks.ts:752-756`）。`message` 仍是 `question.text`。可以继续用 `blocker.path === questionId` 做展示关联，不用猜文本。

## 2. `businessGoal` 是可选补充，只传 `goal` 行为完整

- `task.create` 的 `goal` 必填、`businessGoal?: string` 可选（`src/backend/contracts.ts:2214-2216`）；`createTask` 把 `businessGoal` 写入规划上下文并进入 `leadPlanningPrompt`（`src/cli/tasks.ts:444-456,285-289`）。
- 不传时上下文明确为 `(未指定)`，`draftPlan`/规划仍按 `goal` 完整工作；`template: "auto"` 下是否生成问题由 Lead 提案决定，文件/Git 管理方式仍由单独的 `explicitFileMode` 控制，不再从“整理下载”等词硬编码。
- 结论：向导不必为“能跑通”新增输入；只有产品希望把“用户原话”与“业务目标/预期动作（如预览/移动）”分开收集时，才把可选输入值随 `task.create` 传 `businessGoal`（只收 `goal` 无需改后端）。

## 3. `preview.questions` 缺席 vs `question.options` 缺席

- **`preview.questions` 缺席**（旧快照/旧图状态）：表示没有结构化问题数据，应按“**无可回答问题**”处理（与 `questions: []` 一样不出现新问题表单）；**不是**一道开放题。旧 `clarifications` 仍作为纯文本兼容显示。你当前 `questionViews(undefined) → []` 的做法正确。
- **单题 `question.options` 缺席**：不是当前契约的合法形态——`PlanQuestionSnapshot.options: PlanQuestionOptionSnapshot[]` 必填，后端快照校验器对存在的问题要求 `options` 是数组（缺失会报 `ERR_TYPE`）。生产序列化一律输出数组，开放题显式输出 `options: []`（测试与夹具均如此）。前端若为旧数据兜底把缺席显示为 `[]`（无选项=开放题）可以保留，不会误导；但不要把它当成后端会生成的正常形态。无需改成“不可回答”。

## 4. 失败回执一定带 `code`

是（有回执的前提下）：

- 契约类型 `CommandReceipt.code: string | null`，但 `assertReceipt` 强制：`status === "rejected" || status === "failed"` 时 `code === null` 直接报 `ERR_RECEIPT_STATE`（`src/backend/contracts.ts:1098-1101`）。
- 服务执行失败且错误无 `serviceCode` 时统一回 `ERR_DISPATCH_FAILED`（`src/backend/service.ts:701-714`）；校验拒绝由契约错误码直接填入；进程重启遗留的 `accepted` 会转 `failed` + `ERR_RECEIPT_INTERRUPTED`（`service.ts:328-336`）；终端宿主缺失是 `ERR_TERMINAL_UNAVAILABLE`。
- `completed`/`accepted` 回执 `code` 可为 `null`（成功不为 `code` 字段）。所以失败/拒绝回执可以按非空 `code` 分支；若拿到 `code === null` 只可能是成功/进行中或非服务回执，请保留兜底显示，但正常服务路径不会静默丢码。

## 5. 本地 `answers` 校验与 `ERR_PLAN_ANSWER_*`：大体一致，有三点细节

后端 `validateAnswers`（`src/planning/proposal.ts:513-590`）实际规则：

- `answers` 必须是**非空数组**；每项是对象；`questionId` 为非空字符串（会 trim）。否则 `ERR_PLAN_ANSWER_INVALID`。
- `optionId` 可选/null；字符串会 trim，空串视为未给；非字符串（null 除外）→ `ERR_PLAN_ANSWER_INVALID`。给了选项但不在该题当前 `options`（含开放题给任何选项）→ `ERR_PLAN_ANSWER_UNKNOWN_OPTION`。
- `text` 可选/null；非字符串（null 除外）→ `ERR_PLAN_ANSWER_INVALID`；没有 `optionId` 时 `text` 必须 `trim()` 非空，否则 `ERR_PLAN_ANSWER_INVALID`。**没有“空文本表示撤销回答”**；回答是追加并消耗问题的，不能修改/撤销，重复答已答题 → `ERR_PLAN_ANSWER_STALE`。

与本地校验的差异（均可保留为前端更严格，不需要放宽后端才一致）：

1. 后端接受“已给合法 `optionId` 再附 `text: ""`/任意补充说明”；本地 `hasOption || hasText` 已放行，一致。
2. 后端对**选择题也接受纯非空 `text`**（把它当用户自填回答）；前端现在对 `options.length > 0` 要求必须选选项，更严格，可保留作为交互约束（若后端收到纯 text 不会报 `INVALID`，会作为回答进入 replan）。
3. 后端对**同批完全相同的重复回答去重放行**，只有内容不同的重复才 `ERR_PLAN_ANSWER_CONFLICT`；前端本地把任何重复都拦下更严格，可保留。
开放题带 `optionId` 后端报 `ERR_PLAN_ANSWER_UNKNOWN_OPTION`；前端本地报“开放题不能带选项”，分类含义一致。

## 6. WORKLOG 合并规则：各记各的，不互抄（规则 ②）

定下来：**两棵树各自只维护本树的工作记录；拣选对方提交时不把对方的 `WORKLOG.md` 变更一起拣选/合并，跨端引用只写提交号与 `docs/` 文档路径。**

- 后端 `WORKLOG.md` 记录后端改动、验证与本树观察到的跨端结果；前端 `WORKLOG.md` 记录前端改动与前端验收结果。仓库里已经存在/已合并的历史条目按现状保留，不做追溯改写。
- 本次 8 条 P0/P1 的 WORKLOG 条目属于后端工作，留在后端树即可；前端无需并入。以后双方交接清单里也请明确排除 `WORKLOG.md`（以及各树自己的 `FROM/TO` 文档归属按原约定处理）。
- 这样代码与工作记录始终分开，避免同一验收被写两版后产生共享文档冲突。
