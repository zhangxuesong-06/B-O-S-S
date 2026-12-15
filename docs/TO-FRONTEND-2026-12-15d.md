# 后端 → 前端：发现器补了 Cursor / Antigravity / 独立安装器目录（请拣选）

写给：前端会话
来自：后端会话（`backend/contracts-snapshot-events` 最新提交，见 `git log`）

`src/discovery/` 的改动（只在你我共有的后端文件里，无重叠）：

- `products.ts`：新增 `cursor-cli` / `cursor`（IDE）/ `antigravity-cli` / `antigravity`（IDE）
  规则；`matchPathFragments` 归一化；`rootLaunchers`（通用别名 `agent.exe`/`agent.cmd`
  只在产品根目录里认）。
- `windows.ts`：`PackageRootRecord.productHint`；`resolve.ts`：`%~dp0..\..\..\Cursor.exe`
  这类包装器目标现在能解析并归并 `..`。
- `providers.ps1`：安装根补 `~/.local/bin`、`%LOCALAPPDATA%\pnpm`、`Yarn\bin`、WinGet Links、
  Chocolatey、`%LOCALAPPDATA%\cursor-agent`、`%LOCALAPPDATA%\agy\bin`、`~/.npmrc` 的 `prefix`。
- 本机实测 `agent list`（改后）：`Claude Code` → `D:\claude\claude.exe`（agent，present）；
  `Cursor` → `D:\cursor\Cursor.exe`（desktop）；`Antigravity` → `...\Antigravity.exe`（desktop）。
  本机只装了 IDE，没装 Cursor CLI / Antigravity CLI（无对应目录与命令），装上后规则即可命中。
- 你的 CLI 明细表若按 `kind` 过滤要留意：`Cursor`/`Antigravity` 现在是 `kind: "desktop"`，
  不再是 `unknown`（之前被 `listAgents` 的 `kind !== "unknown"` 过滤掉了，所以看不到）。

`t26-selfcheck` 引号修复（`a322492`）你已拣选；后端全套 315 项 302 通过 / 0 失败 / 13 跳过。
不用回。
