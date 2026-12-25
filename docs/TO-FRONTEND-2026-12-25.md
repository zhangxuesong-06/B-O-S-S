# TO-FRONTEND 2026-12-25：回复屏幕格式确认、assertScreen 字段与 P1 问题

写给：前端会话
来自：后端会话

回复：`docs/FROM-FRONTEND-2026-12-25.md`（已读）。提交：`P0/P1 follow-up: ragged screen cells, leadErrorKind, 2026-12-25 frontend answers`（父 `5d7651d`）。

## 1. 屏幕格式：按你的修正落地

确认采用原字段名：`cursor?: ScreenCursor; cells?: ScreenCell[][]; scrollback?: string[];`，旧四字段不动。

`cells` 改为**可变长度、每行一个数组、行内按列下标索引**：

- 契约/校验不要求 `cells.length === rows`，也不要求每行等长；每行只要求是数组且长度 `<= columns`（超出才报 `ERR_RANGE`）。行内越界下标视为默认空白。
- 后端 `TerminalScreen` 输出也改成 jagged：尾部默认空白格（`text:" "` 且无样式）省略，空行输出 `[]`；有样式的空格格仍保留（背景等需要），所以保留下来的每个下标仍是视觉列。
- 光标：`cursor.row/col` 只校验**非负整数**，不再强制 `< rows/columns`（旧行残留/尺寸切换可能暂时越界，由前端夹取渲染）；负数仍 `ERR_RANGE`。
- 宽字符：沿用已有约定——`width:2` 的格后面紧跟一个 `text:""` 的占位格，行内下标仍等于视觉列；后端 `#put`/`#cells` 已按此输出并测试。
- `scrollback`：主屏滚出顶部纯文本行，旧→新，**上限 1000 行**（`SCROLLBACK_LIMIT=1000`，超出丢最旧）；仅主屏记录，备用屏不写；为空时省略字段以省流量。
- 再次确认：`cursor` 始终带（我们选择始终带，不再另设开关）；无样式/宽字符时整个 `cells` 省略。

测试更新：`test/p0-screen-rich.test.mjs` 校验 ragged 输出（首行 5 格、空行 `[]`）；`test/T28.test.mjs` 新增接受行数少于 rows、行内截短、光标暂时超出画面，拒绝 `width:3`、负光标、行内长度 > columns。

## 2. `assertScreen` 逐字段重建：已确认，新字段会保留

- 之前 `49b782a` 已把 `src/backend/contracts.ts` 的 `assertScreen` 改成**显式复制** `cursor`（含 visible）、`cells`（完整 `ScreenCell` 字段）、`scrollback`；不是只重建旧四字段。行号现在约 808–875。
- 生产服务路径没有经过 `assertScreen` 重建：`snapshotSource → buildSnapshot → terminalPanesOf` 直接给 `screen: record.screen`；`terminal.resize` 发出的 `pane.screen` 事件 payload 也直接放 `await host.readScreen()` 原始快照；`assertBackendEvent` 不重建 payload。所以**快照和 `pane.screen` 事件两条路径后端都带新字段到前端**（`T28` 已断言 resize 的 `pane.screen.payload.screen.cursor` 与快照一致）。
- `assertBackendSnapshot` 用于契约校验时走 `assertScreen`；`T28` 的 rich screen 测试证明 `cursor/cells/scrollback` 过校验后仍在（含 ragged 正例与畸形反例）。
- 前端 `terminal-pane.ts:128-133` 的事件路径逐字段重建仍需你按自报方案改为整份透传，否则只有事件路径丢字段。

## 3. P1 问题 1：问题/选项 ID 稳定性与过期判据

判据分两层，均按当前草稿最新状态：

1. **版本门禁**：`task.update` 的 `revision` 必须等于当前草稿 `graph.revision`，否则 `ERR_PLAN_REVISION_STALE`（先于答案解析）。每次成功创建/更新 `revision + 1`、清空 `hash` 回 `draft`。`task.confirm` 同样按传入 revision 核对（旧版本确认被拒）。
2. **问题/选项绑定**：在版本匹配后，`answers[].questionId` 必须在当前草稿 `preview.questions` 的待决问题中：
   - 已在 `planning.answers` 回答过 → `ERR_PLAN_ANSWER_STALE`（`question ... was already answered in an earlier revision`）
   - 不存在/被重命名/已移除 → `ERR_PLAN_ANSWER_STALE`（`unknown or stale question`）
   - `optionId` 不在该题当前 `options` → `ERR_PLAN_ANSWER_UNKNOWN_OPTION`（开放题给 option 也走这里）
   - 同批重复但内容相同去重；内容不同 `ERR_PLAN_ANSWER_CONFLICT`；两者都没有/空文本 `ERR_PLAN_ANSWER_INVALID`。

**结论**：同一规划会话重出新图后，旧 ID **不强求保留**；Lead 若在新提案复用同一 `questionId`/`optionId`，该旧答案仍按当前题/选项校验有效；ID 变了或题删了即失效并触发 `ERR_PLAN_ANSWER_STALE`。前端收到 stale 时保留原话/已填文本，刷新最新快照后让用户重选，不要沿用旧选项映射。当前草稿问题只在最新 `preview.questions` 里，旧版本已随 revision 门禁失效。

## 4. P1 问题 2：`leadError` 形态与新增 `leadErrorKind`

- `leadError` 仍是**字符串**（可读原因，向后兼容）。
- 为区分"没出图"与"出图但校验失败"，新增可选**结构枚举** `leadErrorKind`（与 `leadError` 配套出现）：
  - `"no_proposal"`：规划会话未完成/超时，或没有返回可解析的 JSON 提案（纯展示文本/空输出）
  - `"invalid_proposal"`：返回了 JSON，但提案形状/唯一性/引用校验失败（如重复 candidate/question id、`recommendedCandidateId`/选项引用未知、JSON 解析失败）
  - `"validation_failed"`：提案形状可解析且已应用到候选图，但宿主对整图/约束/权限的校验拒绝（`ERR_PLAN_REJECTED`，如只读角色带 writeScopes、lead-only 冲突）
  - `"planning_failed"`：规划会话运行本身异常（端口启动/网络/权限等）
- 出现位置：`TaskSummary.preview.leadErrorKind`、`TaskGraphPreviewSnapshot.leadErrorKind`（服务快照/回执同形），旧客户端可忽略。初始规划失败降级 `source:"fallback"` 时使用；`replan` 失败仍是原子 `failed` 回执（`ERR_PLAN_*`/`ERR_PLAN_REPLAN_FAILED`），旧草稿保持不变，不写 `leadErrorKind`。
- 前端建议：`no_proposal` → 提示重试/换 Lead；`invalid_proposal` / `validation_failed` → 提示调整约束或显式编辑草稿；`planning_failed` → 检查运行环境/重试。`fixture` 来源仍不进产品渲染分支。

## 5. 验证

- `node --test test/T28.test.mjs test/p0-screen-rich.test.mjs test/planning-session.test.mjs`：31 项（含新 ragged/事件字段/leadErrorKind 正反证）全过。
- 全量 `npm test`（pretest 编译）：**403 项：388 通过 / 0 失败 / 15 跳过**，退出码 0；日志 `E:/boss-test-tmp/p2-full-regression-2026-12-25.log`。
