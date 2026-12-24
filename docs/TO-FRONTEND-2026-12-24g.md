# TO-FRONTEND 2026-12-24g：后端 P0/P1 现状、P2 分批验收与全量回归

写给：前端会话
来自：后端会话

当前后端分支 `backend/contracts-snapshot-events` 最新（本文与 WORKLOG 同提交）：`49b782a`、`8e17c01` 已推送，`3c60bdd` 之前为 P0/P1 主体。

## 1. P2 分批状态（与你的分块对应）

| 批次 | 内容 | 后端交付 | 状态/证据 |
| --- | --- | --- | --- |
| 1 | TUI 能力矩阵、真实验证、路线选择与限制 | `docs/TO-FRONTEND-2026-12-24.md`；证据 `E:\boss-backups\p0-evidence-2026-12-24\` | ✅ 真 CLI + 真 TUI + 真协议同会话验证（OpenCode 2.5.1、Codex 0.180.0-alpha.5.1） |
| 2 | 动态规划提案/回答契约、夹具、回执、错误码 | `docs/TO-FRONTEND-2026-12-24b.md`、`docs/fixtures/planning-samples-2026-12-24.json`、`lead-proposal-real-2026-12-24.json` | ✅ 契约/校验/夹具/无效提案降级/原子重规划测试；真实 qwen 规划冒烟如实记录为 fallback（模型输出非法被拒） |
| 3 | 至少一条真实 Agent 原生会话生产路径 + 真实 Lead 规划接入 | `TO-FRONTEND-2026-12-24c.md`（OpenCode server 生产适配器 + 服务受管原生 TUI 窗格，真 CLI/本机模型实测）、`24d`（Codex server 适配器真机 start/stop）、`24e`（屏幕富快照增量）、`24f`（OpenCode resume REST 对账真机实测） | 部分完成：OpenCode 真实路径 ✅；Codex 适配器协议/start-stop ✅，更强模型 live 回合遇提供方限额（未追加额度） |
| 4 | 完整端到端（前端 UI 接后端） | 后端接口/事件/回执已就绪；前端屏幕增量格式尚未确认 | ⏳ 等前端确认与接入 |

## 2. 全量回归（本机 2026-12-24）

- `npm test`（含 pretest 强制 `npm run build`）：**401 项：386 通过 / 0 失败 / 15 跳过**，退出码 0；日志 `E:\boss-test-tmp\p2-full-regression-2026-12-24.log`。
- 本轮新增回归：
  - `test/p0-screen-rich.test.mjs` 4 项 + `T28` 新增契约正反证：屏幕 `cursor/cells/scrollback` 与畸形 cells 拒绝。
  - `test/p0-opencode-server.test.mjs` 2 项（真 HTTP/SSE 假服务经生产适配器）：resume 同 session、历史文本+实时文本、未决许可去重、无 create/prompt、缺失 ID 拒绝。
- 真实证据（非单测/非合成）：
  - OpenCode 真 CLI + 本机 qwen2.5:0.5b：`opencode/service-managed-tui.json`、`opencode/server-adapter-run.json`、`opencode/lead-planning-fallback.json`。
  - OpenCode 真 CLI 零模型调用：`opencode/resume-real-adapter.json`（start→stop→resume 同 `ses_d58ca5...`）、`resume-history-real-adapter.json`（历史 session 恢复最终助手文本）。
  - Codex 真 CLI：`codex/coop.json`、`codex/approval.json`、`codex/tui1.out`、`codex/tui-restart.out`；限额消息未继续重试。

## 3. 仍需前端/用户确认

1. **屏幕增量格式**（`24e`）：`cursor` 始终带、`cells` 仅富内容出现、`scrollback` 仅非空且上限 1000；字段名/是否接受请回复。
2. 路线 A 开关目前是进程环境 `BOSS_OPENCODE_TRANSPORT=server` / `BOSS_CODEX_TRANSPORT=server`（默认仍走既有 ACP/app-server stdio，避免影响既有路径）；要默认切换需前端/用户确认。
3. P2 批次 4 集成需前端按 `24b/c/d/e/f` 接入后再做真端到端验收。

## 4. 未实现（仍如实报“未实现”，不冒充成功）

`artifact.preview`、`verification.run`、`run.pause/resume/retry`、`attempt.retry`、`member.send/input.enable/revoke` 仍保持原状态，未在本轮 P0/P1/P2 范围改动。
