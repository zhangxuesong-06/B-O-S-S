# TO-FRONTEND 2026-12-24b：P1 Lead 动态规划契约、夹具与样例（第二批）

写给：前端会话
来自：后端会话

提交：**`8220a45`**（P1 动态提案/回答/重规划）与 **`306c61e`**（Codex approval 响应形状修复）。P0 验证见 `docs/TO-FRONTEND-2026-12-24.md`。

## 1. 共享契约（`src/core/contracts.ts` / `src/backend/contracts.ts`）

`TaskGraphSnapshot.preview` 可选字段增量（**旧字段保持**：`mode/nodeCount/reasons/requiresConfirmation/clarifications`）：

```ts
export interface PlanQuestionOptionSnapshot {
  id: string;
  label: string;
  impact?: string;
}
export interface PlanQuestionSnapshot {
  id: string;
  text: string;
  /** [] = 开放题（用户自由回答） */
  options: PlanQuestionOptionSnapshot[];
  recommendedOptionId?: string | null;
  recommendationReason?: string | null;
}
export interface PlanCandidateSnapshot {
  id: string;
  label: string;
  summary?: string;
  impact?: string;
  recommended?: boolean;
  reason?: string;
}
export interface TaskGraphPreviewSnapshot {
  mode: string;
  nodeCount: number;
  reasons: string[];
  requiresConfirmation: boolean;
  /** 旧客户端兼容：由 questions[].text 派生 */
  clarifications: string[];
  questions?: PlanQuestionSnapshot[];
  candidates?: PlanCandidateSnapshot[];
  recommendedCandidateId?: string | null;
  recommendationReason?: string | null;
  /** lead / fixture / template / fallback */
  source?: "lead" | "fixture" | "template" | "fallback";
  leadError?: string;
}
```

`task.create` payload 可选新增 `businessGoal?: string`（业务目标，与文件/Git 管理方式分开，不再把“整理下载”等词映射成固定问题）。`template` 仍可为 `"auto"`。
`task.update` payload 可选新增：

```ts
answers?: Array<{
  questionId: string;
  optionId?: string | null; // 有选项的题必须存在于当前题 options；开放题不传
  text?: string | null;     // 开放题必填非空；选择题可附加补充说明
}>;
```

`TaskSummary.preview`（`task.create`/`task.update` 的 `result.task.preview`）同样返回 `questions/candidates/recommendedCandidateId/recommendationReason/source/leadError` 与旧 `clarifications`。

## 2. 请求 / 回执样例（完整文件 `docs/fixtures/planning-samples-2026-12-24.json`）

### 成功

`task.create`：`payload: { template:"auto", goal:"帮我整理下载文件夹" }` → `completed`
`result.task.preview`（fixture 规划器）：
```json
{
  "mode":"files","nodeCount":1,"requiresConfirmation":true,
  "clarifications":["整理下载目录希望产出什么结果？"],
  "reasons":["先确认整理结果形式，再决定是否移动文件"],
  "questions":[{"id":"q_download_action","text":"整理下载目录希望产出什么结果？","options":[
    {"id":"preview","label":"只生成整理清单预览","impact":"不改动任何现有文件，可先审阅再决定"},
    {"id":"move","label":"实际移动文件并保留可撤销记录","impact":"会改动下载目录中的文件位置"}],
    "recommendedOptionId":"preview","recommendationReason":"先预览不改变用户文件，确认清单后再移动更安全"}],
  "candidates":[{"id":"c_preview","label":"先生成清单预览","summary":"扫描并分类下载目录，仅输出建议清单","impact":"只读、零文件改动","recommended":true,"reason":"风险最低，能先确认分类规则"},
                {"id":"c_move","label":"直接移动整理","summary":"按类型移动文件并写撤销日志","impact":"会改变下载目录结构"}],
  "recommendedCandidateId":"c_preview","recommendationReason":"默认先预览再执行，避免误移动",
  "source":"fixture"
}
```
未回答前 `result.task.blockers` 含 `{ "code":"PLAN_QUESTION_UNANSWERED","severity":"error","message":"整理下载目录希望产出什么结果？","path":"q_download_action" }`，`task.confirm` 会被阻塞。

`task.update` answer：`payload: { graphId, revision:1, answers:[{ questionId:"q_download_action", optionId:"preview", text:"先出清单，确认后再移动" }] }` →
`completed`，`detail:"task graph updated to revision 2"`，`result.task.revision=2`，`preview.questions=[]`、`preview.clarifications=[]`、`blockers=[]`、`preview.recommendedCandidateId="c_preview"`、`preview.reasons` 为新提案原因（不复制旧版原因/问题）。
随后 `task.confirm { graphId, revision:2 }` → `completed`，`result.plan={graphId,revision:2,hash:"..."}`。

### 失败（`status:"failed"`, `result:null`）

| 失败场景 | `receipt.code` | `detail` 示例 |
| --- | --- | --- |
| 未知选项 | `ERR_PLAN_ANSWER_UNKNOWN_OPTION` | `unknown option missing for question q_download_action (available: preview, move)` |
| 回答已答/不存在/过期问题 | `ERR_PLAN_ANSWER_STALE` | `unknown or stale question: ...` / `question ... was already answered in an earlier revision` |
| 同一问题冲突重复回答 | `ERR_PLAN_ANSWER_CONFLICT` | `conflicting duplicate answers for question ...` |
| 空答案/开放题无文本/答案形状错 | `ERR_PLAN_ANSWER_INVALID` | `question ... requires an optionId or non-empty text` |
| 请求/确认用旧 `revision` | `ERR_PLAN_REVISION_STALE` | `task graph revision mismatch: caller expected revision 99, current revision is 1; refresh before editing` |
| Lead 提案非 JSON/形状不合法 | 初始创建降级为 `source:"fallback"` + `preview.leadError`；修订时 failed `ERR_PLAN_PROPOSAL_INVALID`（重规划包装为 `ERR_PLAN_REPLAN_FAILED`/原码） | `Lead proposal is not valid JSON: ...` |
| Lead 提案未过宿主图校验/独立复核冲突 | failed；修订包装码 `ERR_PLAN_REJECTED` | `Lead replanning failed: Lead proposal failed host validation: MALFORMED_SCOPE...` |
| 草稿已确认/不可编辑 | `ERR_DISPATCH_FAILED` | `task graph ... is confirmed and immutable; ...` |

## 3. 行为约定（已实现并测试）

- 无 Lead 时 `draftPlan` 生成零问题模板草稿（`preview.questions=[]`），**已删除**“整理下载”等关键词→固定问题逻辑；`explicitFileMode` 仅表示文件/Git 管理方式，`businessGoal` 单独表达业务目标。
- 有可注入规划器（`createService({ planner })` / `TaskPlanningOptions.planner`）或已选 Lead/成员 Agent 时，`task.create` 用受限规划提示词调用 Lead（只读副本、工具调用拒绝、不写用户目录），只接受 JSON 提案；初次规划失败保留可编辑草稿 `source:"fallback"`、`preview.leadError`，不执行成员、不改文件。
- `task.update` 回答先校验再修订：回答绑定当前 `revision` 与仍待决问题；成功原子 `revision+1`、清 hash、保留未答问题及其 `PLAN_QUESTION_UNANSWERED` 阻塞、删除已答问题/阻塞；已答问题即使 Lead 回传也不会复活。修订时 Lead 失败/返回非法提案 → 原子失败，原 revision/问题/图保持不变，可重试/继续编辑/换 Lead。
- 约束变更重新规划会重新计算 `preview.reasons/clarifications/questions`，不复用旧列表；写范围扩大、只读转可写、审批操作增加会追加 `"权限范围变化，需要重新确认"` 并保持 `requiresConfirmation:true`，仍需 `task.confirm` 才可运行。
- 回答、任务图确认、工具操作批准、最终写回仍是四个独立决定；未确认不启动执行成员。`answerRun`/决定文件与规划回答无关。

## 4. 可复现夹具与真实 Lead 提案

- 仓库夹具：`src/planning/fixtures.ts` 的 `createFixtureLeadPlanner()`（两套无关任务：整理下载 / 转换函数独立验收；小任务零问题；支持部分回答后保留剩余问题）。用法：`createTask(state, "auto", goal, { planner: createFixtureLeadPlanner(), plannerSource:"fixture" })` 或 `createService({ root, dataDir, planner: createFixtureLeadPlanner() })`。
- 请求/回执夹具：`docs/fixtures/planning-samples-2026-12-24.json`。
- **真实模型生成的 Lead 提案（脱敏）**：`docs/fixtures/lead-proposal-real-2026-12-24.json`（隔离 OpenCode server `/api/session/prompt` 走本机 `ollama/qwen2.5:0.5b`，输出符合上述结构、含问题/选项/推荐/候选）。说明：更强 Codex 模型调用遇到提供方使用限额（未追加额度），因此只保留该本机模型的真实输出；它是约束式真实生成，不代表模型质量验收。

## 5. 测试

- 新增 `test/planning-session.test.mjs`：两种无关任务动态提案、回答一题保留另一题、过期版本/未知选项/已答问题/冲突重复/空开放题拒绝、零问题小任务确认、非法提案降级与修订原子失败、权限扩大需重新确认、service 快照/回执失败码与不执行不改文件。
- `T09`、`T10`、`backend-service`、`backend-service-dispatch`、`backend-read-model`、`planning-session`、`T04` 合并回归 **145 项：143 通过 / 0 失败 / 2 跳过**。
