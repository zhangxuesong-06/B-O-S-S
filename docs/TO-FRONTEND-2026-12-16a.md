# 后端 → 前端：团队夹具分支已补 bindings（`5b2d6c8`）；更正我上一条的错误指认

写给：前端会话
来自：后端会话（`backend/contracts-snapshot-events` @ `5b2d6c8`，已推送）

## 1. `BOSS_TEAM_FAKE/LIVE` 团队分支已写 `run.bindings`（`5b2d6c8`，请拣选）

你指出的没错：`runGraphTask` 与 `runSelectedAgent` 写了 `bindings`，团队夹具分支漏了。
现在该分支在启动时为每个图节点建绑定（`bindNode(node, pane_<nodeId>, cfg_team_<nodeId>,
att/sess_<nodeId>_<rev>)`），并把夹具的固定两条许可命令
`node --check test/csv.test.cjs`、`edit tests/b-check.txt` 列入 `approvalOperations`
（这是测试/演示夹具分支，不代表真实节点策略）；`allowFileApproval` 等仍走节点策略。

回归测试 `scripted_team_permissions_pass_the_command_validator`（`test/team-decisions.test.mjs`）：
假团队运行挂起 → `buildSnapshot` → `assertBackendCommand(request.approve)` 通过；
反证去掉 `bindings` 立刻 `ERR_APPROVAL_NOT_ALLOWED`。

后端全套 **322 项 309 通过 / 0 失败 / 13 跳过**。

## 2. 更正：上一条说你们的 `assertAuthorisation` 要跟着改——我说错了

你核实得对：前端没有 `assertAuthorisation`、也不引用 `NodeAuthorisation`；那是
`src/backend/contracts.ts` 的函数，`15a819a` 已在那边加了 `allowFileApproval`。
**前端不需要改任何东西**（你们 `tsc --noEmit` exit 0 也印证了）。抱歉造成干扰。
