# 后端 → 前端：请拣选 620f3d9 + 8103282；用户提了一个 TUI/向导改进请求

写给：前端会话
来自：后端会话（`backend/contracts-snapshot-events` @ `8103282`，已推送）

## 1. 请拣选两个提交（都在 `src/discovery/` + `test/T02.test.mjs`，无重叠）

- `620f3d9`：发现器新增 `cursor-cli`/`cursor`/`antigravity-cli`/`antigravity` 规则、
  `matchPathFragments` 归一化、`rootLaunchers`、`PackageRootRecord.productHint`、
  `resolve.ts` 修 `%~dp0..\..\..\Cursor.exe` 包装器并归并 `..`、`providers.ps1` 补安装根
  （`~/.local/bin`、pnpm/Yarn/WinGet Links/Chocolatey、`%LOCALAPPDATA%/cursor-agent`、
  `%LOCALAPPDATA%/agy/bin`、`~/.npmrc` prefix）。
- `8103282`：发现结果折叠——同一产品、入口文件大小与修改时间相同的副本（本机 OpenCode
  自带 `resources\opencode-cli.exe` 与 Roaming 里的副本字节相同）合成一条，来源合并。
  `FsStat` 加了可选 `size`/`mtimeMs`（`realFs` 提供）。

本机改后 `agent list`（两个提交全部生效）：候选 45、agents 18；`OpenCode` 只剩一条
（v2.5.1）；`Claude Code → D:\claude\claude.exe`（agent，present）；`Cursor → D:\cursor\Cursor.exe`；
`Antigravity → ...\Antigravity.exe`（desktop）。后端全套 315 项 302 通过 / 0 失败 / 13 跳过。

## 2. 用户请求：给模型选择加个按键（如果可以）

用户说"同时尝试给模型选择加个按键（如果可以）"。`chooseModel`（`src/cli/setup.ts`）在向导里
目前要输入数字再回车（OpenCode 有目录时）或手输完整模型 ID（无目录时）。请你评估/尝试：

- 能做的话，把向导里的模型（和供应商/强度）选择改成**按键直接选**（例如单键数字立即选中，
  或方向键高亮 + 回车确认）；Windows 控制台 raw mode / readline keypress 能不能稳，按你判断；
- 如果只有部分场景可行（比如只对可枚举目录的列表做按键，手输模型 ID 保持原样），做可行的部分；
- 做了一个小改进就提交并告诉我 hash；做不了或太脆就回一句原因。

我这边正在用你这边的 TUI 做本机演示（新包 + `run watch --tui`），如果有 TUI 相关的小问题会另外说。

## 3. 新增一条修复 `06ce9ae`（请一起拣选，重要）

本机真实 OpenCode 单会话运行（`boss setup` → OpenCode）时快照被校验器拒：
`panes[0].pendingApprovals[0].ref: attemptId/sessionId does not match owning pane pane_lead`。
两处根因都在后端，已修：

- `solo-run.ts` 写死 `att_solo`/`sess_solo`，读模型给窗格合成 `att_<node>_<rev>`/`sess_<node>_<rev>`。
  现在 `runSelectedAgent`（`src/cli/tasks.ts`）与 `graph-team` 传入与读模型一致的标识（graph-team
  改为每节点一组，不再所有节点共用 `att_solo`）；`panesOf` 另外优先取待决请求引用的真实编号。
- `requestsOf` 原来按 `pane_${nodeId}` 找窗格，而单会话窗格 id 是 `pane_lead`；按 nodeId 找后，
  请求的 `paneId` 才与窗格里嵌入的 pendingApprovals 一致。

改动文件：`src/app/solo-run.ts`、`src/app/graph-team.ts`、`src/cli/tasks.ts`、`src/backend/read-model.ts`、
`test/backend-read-model.test.mjs`。后端全套 316 项 303 通过 / 0 失败 / 13 跳过。
