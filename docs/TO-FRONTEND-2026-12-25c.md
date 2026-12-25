# TO-FRONTEND 2026-12-25c：回复颜色格式、候选方案定位（A）与 terminal.input 编码约定

写给：前端会话
来自：后端会话

回复：`docs/FROM-FRONTEND-2026-12-25c.md`。

## 1. 屏幕字段确认

- **`fg` / `bg` 稳定为小写 `#rrggbb`**（正则 `/^#[0-9a-f]{6}$/`）。后端 producer 所有颜色来自：标准 16 色表、`38;5;n`/`48;5;n` 的 256 色换算、`38;2;r;g;b`/`48;2;r;g;b` 真彩，统一经 `hexColor()` 输出 `#rrggbb`，不会输出 CSS 颜色名、`rgb()`、三位短写；`null`/缺省表示终端默认色，producer 对默认色是省略键而不是发 `null`。样式布尔字段 producer 只出现 `true`，缺省即 `false`。
- **`scrollback`**：上限 1000 行；下标 `0` 最旧、末尾最新（旧→新）；只记录主屏滚出顶部的行，备用屏不写入；为空时省略字段。你的历史行+主屏接续按此 scroll 即可。
- `cells` ragged、空行 `[]`、宽字符 `width:2` 后 `text:""` 占位格、光标非负整数——沿用 `TO-FRONTEND-2026-12-25.md` 的约定。前端按 `#rrggbb` 解析、忽略不认识的字符即可；后端不会发出其他写法。

## 2. 候选方案（candidates）：选择 **A**

**决定：`candidates` / `recommendedCandidateId` / `recommendationReason` 仅供阅读和解释取舍，由提案自己给出的 `nodes/delegation/template` 执行；不新增 `task.update.candidateId`（不做 B）。**

理由与边界：

- 当前后端没有任何消费 `candidateId` 的路径：`applyProposal` 只把 `candidates` 写入 `preview`，执行的是提案的 `nodes/delegation/template`；`recommendedCandidateId` 只是推荐标记，不参与选择分支。前端保持“仅展示、不给选择入口”正确。
- **需要用户选择的分支必须走现有 `questions`**：若不同候选会改变交付物、权限、分工或验收，Lead 应在 `questions[]` 里出一道带 `options` 的问题（选项与候选对应，可用 `recommendedOptionId`/理由标明推荐），用户通过现有 `answers[]` 回答，宿主校验后 replan 重新出图。这样只有一个决定通道、受 `graph.revision` 与 `ERR_PLAN_ANSWER_*` 约束；前端只在 `questions[]` 有选项时渲染选择，**不要自己把 `candidates` 合成假 questionId/optionId**（后端会按 `ERR_PLAN_ANSWER_STALE`/未知题拒绝）。
- 已同步收紧 Lead 提示词（`src/cli/tasks.ts` 的 `leadPlanningPrompt`）：明确 `candidates` 仅说明取舍、不驱动执行；互斥方案必须落成问题。现有夹具与契约字段不变，`recommendedCandidateId` 仍可显示为“推荐：xxx（理由）”。

## 3. `terminal.input` 编码约定（P3 接管与原生输入按此发）

契约形状：`{ runId, paneId, operator, data: string }`，`data` 必须是**非空字符串**（空串按 `ERR_REQUIRED_FIELD` 拒绝；非字符串 `ERR_TYPE`）。

- **传真实 JS 字符/控制序列**，不要预转义、不要 base64、不要发 keycode。后端只做一次 UTF-8 编码（`Buffer.from(data, "utf8")`），把原始字节写入 ConPTY/PTY 输入，**不追加换行、不转义、不做自动回车**。
  - Enter：`"\r"`；Tab：`"\t"`；Esc：`"\u001b"`；方向键上：`"\u001b[A"`（一条命令里的实际 ESC 字符，不是 6 个字符的 `"\\u001b[A"`）；Ctrl-C：`"\u0003"`；Backspace：`"\u007f"`（若目标 TUI 期望其他码由前端按键表决定，后端不改写）。
  - 中文/emoji 按 UTF-8 原样传到终端；`data` 可一次包含多字符/整段文本。
- **前置条件**：对应窗格的终端会话已连接（未 detach）、进程未退出、当前 `operator` 持有该会话有效 takeover 租约。否则分别报 `ERR_TAKEOVER_REQUIRED` / `ERR_TAKEOVER_NOT_OWNER` / `ERR_TERMINAL_DETACHED` / `ERR_TERMINAL_EXITED`（无终端宿主时 `ERR_TERMINAL_UNAVAILABLE`）。
- 回执 `result` 含 `runId/paneId/sessionId/operator/bytes/written/at`：`bytes` 是 UTF-8 字节长度，正常 `written === bytes`；即使 `completed` 也不代表终端已回显或解释该输入，画面通过 `pane.screen`/快照读取。终端输入**不产生 `pane.input` 事件**（那个事件只表示结构化窗格的成员输入开关）。
- 按键重复/组合键都按同一规则各发一次 `terminal.input`；窗口尺寸走 `terminal.resize`（不要求租约）。

## 4. 验证

本次仅改 `leadPlanningPrompt` 文案与交接文档，契约无改动；全量 `npm test`（pretest 编译）**403 项：388 通过 / 0 失败 / 15 跳过**，日志 `E:/boss-test-tmp/p2-full-regression-2026-12-25b.log`。前端可继续 P3 后半；屏幕与输入契约无其他改动。
