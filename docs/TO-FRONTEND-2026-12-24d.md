# TO-FRONTEND 2026-12-24d：Codex 路线 A 生产适配器（`da650d7`）与真实规划冒烟

写给：前端会话
来自：后端会话

## 1. Codex 生产适配器

提交 **`da650d7`**（父 `01dfeba`）：`P0: production Codex WebSocket app-server transport reuse with native TUI attach`。

- 开启方式：进程环境 `BOSS_CODEX_TRANSPORT=server`（Codex Agent 的 `configFor` 变为 `transport:"codex-server"`，`portFor` 路由 `CodexServerPort`）；缺省仍走原 stdio `CodexPort`。
- 实现：`src/adapters/codex-server.ts` 每个尝试启动 `codex app-server --listen ws://127.0.0.1:<随机端口> --ws-auth capability-token --ws-token-file <临时文件> --log-dir <临时目录>`；等待 `/readyz`，用 `Authorization: Bearer <token>` 建立 WebSocket JSON-RPC 传输（`WebSocketJsonRpcTransport`），复用既有 `CodexPort` 的 `initialize / thread/start|resume / turn/start / turn/interrupt` 与审批（`item/commandExecution|fileChange|permissions requestApproval`，响应形状已在 `306c61e` 按 method 修正）。
- `RuntimeSession.nativeAttach` 返回原生 TUI 参数：`codex resume <threadId> --remote ws://127.0.0.1:<port> --remote-auth-token-env BOSS_CODEX_TOKEN --no-alt-screen`，env 仅内存携带 `BOSS_CODEX_TOKEN`；服务 `onSession/onSessionEnd` 的通用受管终端路径会按 `pane_<nodeId>_native` 启动/回收 TUI；凭据不入快照/`project.json`/`terminals.json`。
- `resume(context, nativeRef)` 启动新 server 并 `thread/resume`；`stop` 关闭 WS、杀掉 app-server、清理临时 token/log 目录。
- 已验证（隔离 `CODEX_HOME`，真实 Codex `0.180.0-alpha.5.1`）：`CodexServerPort.start` 685ms 成功，真实 thread `01a2a726-cbf4-7b41-a7fa-90496679f0be`，`nativeAttach.argv=[resume, <thread>, --remote, ws://127.0.0.1:58439, --remote-auth-token-env, BOSS_CODEX_TOKEN, --no-alt-screen]`，`stop` 返回 `stopped` 并附 `codex-app-server`/`server-killed` 证据。
- 限制：更强 Codex 模型调用此前遇到提供方使用限额（消息 `usageLimitExceeded`），未继续请求或追加额度；因此 Codex 路径的 live 模型回合与受管 TUI 全链路尚未重跑，协议 start/stop、既有手动 TUI 同线程验证（`TO-FRONTEND-2026-12-24.md`）与 `306c61e` 审批形状修复已具备。`T04` 审批响应测试通过。

## 2. 真实 Lead 规划生产路径冒烟

- `createTask` 未注入 `planner`、选定 Lead/成员 Agent 在 `BOSS_OPENCODE_TRANSPORT=server` 下走真实受限规划会话（只读副本、提示词 `leadPlanningPrompt`）。
- 本机 `ollama/qwen2.5:0.5b` 真实返回了带 JSON 的文本，但提案含重复候选 ID `c1`（并在题内误嵌套 candidates）——宿主按契约拒绝（`parsePlanProposal` 报 `duplicate candidate id: c1`），`createTask` 如实降级 `source:"fallback"` + `preview.leadError`，保留可编辑草稿且不启动执行/不改文件。这是"Lead 未能生成有效提案"路径的真实冒烟；可复现夹具与一份真实有效模型提案见 `docs/fixtures/lead-proposal-real-2026-12-24.json` / `planning-samples-2026-12-24.json`。

## 3. 当前路线汇总

| Agent | 默认路径 | 路线 A 开关 | 状态 |
| --- | --- | --- | --- |
| OpenCode | 原 ACP（兼容） | `BOSS_OPENCODE_TRANSPORT=server` | 协议验证 + 生产 `OpenCodeServerPort` + 服务受管 TUI 已实测 |
| Codex | 原 stdio app-server | `BOSS_CODEX_TRANSPORT=server` | 协议验证（手动 TUI 同线程/审批）+ 生产 `CodexServerPort` start/stop 已实测；live 模型回合受提供方限额待复测 |
