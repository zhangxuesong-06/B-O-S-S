# TO-FRONTEND 2026-12-24：P0 原生 TUI 与后端协议同会话验证结果（第一批）

写给：前端会话
来自：后端会话

**结论：OpenCode 与 Codex 都能做到「B-O-S-S 持有的协议连接 + 真实原生 TUI 同服务、同会话/线程、同一次工具活动、同一个决定」**，但两者都必须以「服务进程」作为唯一控制面；现有 OpenCode ACP 连接与 server/TUI 不是同一实时通道。证据与可复现脚本在
`E:\boss-backups\p0-evidence-2026-12-24\`（不含凭据文件）。

## 1. 实际版本与环境

- OpenCode：`2.5.1`，`C:\Users\HUAWEI\AppData\Local\Programs\ai.opencode.desktop\resources\opencode-cli.exe`；隔离 `XDG_*` 目录运行 `opencode serve`，模型实际落到本机 `ollama/qwen2.5:0.5b`（无云端费用）。
- Codex：`codex-cli 0.180.0-alpha.5.1`（WindowsApps 更新后的实际版本，高于任务卡的 0.179.0-alpha.5.1），`C:\Program Files\WindowsApps\OpenAI.Codex_26.1218.6710.0_x64__2p2nqsd0c76g0\app\resources\codex.exe`；隔离 `CODEX_HOME`，模型实际 `auto/glm-5.3-flash`（magpie）。
- 隔离工作区：`E:\boss-test-tmp\p0-oc-serve`、`E:\boss-test-tmp\p0-codex`；未改用户全局配置、真实项目或登录文件（仅复制 auth/config 到临时目录）。

## 2. 能力矩阵

| 能力 | OpenCode 2.5.1（方案 A：`opencode serve` + 原生 TUI） | Codex 0.180.0-alpha.5.1（方案 A：`app-server --listen ws` + `codex --remote`） |
| --- | --- | --- |
| 启动真实原生 TUI | ✅ `opencode --server http://127.0.0.1:<port> --session <id>` 在 ConPTY 内渲染 | ✅ `codex resume <threadId> --remote ws://127.0.0.1:<port> --remote-auth-token-env <ENV> --no-alt-screen` |
| 绑定已有真实会话 | ✅ API/ACP 创建的 `ses_...` 可被 TUI 打开；服务重启后仍打开同一 ID | ✅ 已存在 thread UUID 可被 TUI `resume` 打开并显示完整历史；服务重启后仍可恢复 |
| 不存在的 ID 风险 | ⚠️ `--session` 指向不存在 ID 时，打开时显示 `New session` 不创建；**首次输入后才以该 ID 创建新会话**（必须先用 API `session.create {id}` 或 `session.get` 核实存在） | `thread/resume` 不存在应报错；需先 `thread/start` 或 `thread/resume` 成功再交付 TUI |
| 取得结构化消息 | ✅ REST `GET /api/session/{id}/message` + SSE `/api/event`（`session.inbox.*`/`session.text.delta`/`session.execution.*`） | ✅ WS JSON-RPC `thread/resume` 后的 `item/agentMessage/delta`、`turn/completed`、`item/completed` |
| 工具调用及状态 | ✅ messages `content[].type=tool` 含 `name/input/state.status/error/time`；SSE `session.tool.called`/`failed`/`success` | ✅ `item/started`/`item/completed`（如 `commandExecution` 含 command/status/aggregatedOutput）+ `item/commandExecution/outputDelta` |
| 发送用户输入 | ✅ `POST /api/session/{id}/prompt`；后端发送后已附加的原生 TUI **实时显示**（`tui-server-live.json`） | ✅ WS `turn/start`；后端发送时已附加的原生 TUI **实时显示**（`coop.json`） |
| 原生 TUI 输入传到后端 | ✅ TUI 键入 prompt 后，REST messages + SSE 均出现同一 user message 与回复（`events-tui.sse`/`messages-after-tui.json`） | ✅ TUI 键入 turn 后，WS 收到同一 thread 的 `turn/started`、`item/agentMessage/delta`、`turn/completed` |
| 取得并答复原生请求 | ✅ `GET /api/session/{id}/permission` + SSE `permission.asked` + `POST .../permission/{permissionID}/reply`（`decision: once/always/reject`）。真实 edit 产生 `per_...`；TUI 显示同一请求，后端批准后文件改动一次；TUI 按 Enter 批准后 API 列表归零、文件改动（`tui-perm.json`、`tui-input-screen.json`） | ✅ `item/commandExecution/requestApproval`（JSON-RPC request，id=0 也合法）同时到达 WS 与 TUI；WS 回复 `{decision:"accept"}` 后 command 执行一次，输出 `CODEX-APPROVAL-TOKEN`；TUI 显示同一命令提示并更新为已运行（`approval.json`） |
| 成员默认只读观察 | ✅ 观察端只需 `GET message`+SSE 或只读 TUI；原生 TUI 本身可输入，需由宿主不授予写通道/终端租约来控制 | ✅ WS 观察端只收通知；原生 TUI 本身可输入；协议不限制多个客户端各自 `turn/start` |
| 显式接管及释放 | 由 `ConPtyTerminalHost` 对 TUI 进程做租约/输入审计；原生 TUI 附着只读观察；接管后才允许 `terminal.input`（现有宿主语义，接线路待做） | 同左，对 `codex` TUI 进程套宿主租约；WS 通道是否允许输入应由后端按接管/角色投影控制 |
| 调整终端尺寸 | ✅ ConPTY `resize(78,22)` 后 TUI 重绘且快照尺寸变更（`tui-resize.mjs` 输出） | 同 ConPTY 宿主能力（T28 既有验证）；原生 TUI 使用 `--no-alt-screen` 也支持重绘 |
| 断线重连 | 服务重启后同一 session 仍可由新 TUI/API 打开，历史完整；**SSE 无 cursor/Last-Event-ID**，重连后必须用 REST `session.get`+`message`+`permission` 全量对账 | app-server 重启后同一 `CODEX_HOME` 的 thread 可 `thread/resume`/TUI resume，历史完整（`tui-restart.out`）；WS 重连后 `thread/resume` 可恢复 |
| 额外会话/重复执行 | 同 ID `session.create` 返回原会话；同 `id` 的 `session.prompt` 重放返回原消息（`200`，不新增）；已处理 permission 重放 `404 PermissionNotFoundError`；未观测到重复执行 | `thread/start` 才新建；`thread/resume` 复用；本轮未见重复执行。**但 `turn/start` 需要后端自己做幂等键/请求状态防重**（协议 schema 有 `clientTurnId` 字段，待进一步验证） |
| 实际限制 | 服务 Basic 认证（`opencode:<serve 启动时 stdout 打印的 password>`；CLI/TUI 用 `OPENCODE_PASSWORD` 环境变量）；SSE 是全局流需按 `sessionID` 过滤；TUI 不在后台时无法取得实时输入，必须由 BOSS 托管 TUI 进程或用户自己打开 | WS 需 token；`--listen` 仅 localhost；原生 TUI 与协议客户端是**平级多客户端**，审批请求广播给所有客户端，**没有内建单一决策/单写者**，需 BOSS 统一收口；approval 响应形状随方法不同：`item/commandExecution/requestApproval`/`item/fileChange/requestApproval` 用 `{decision:"accept"\|"decline"}`，旧 `execCommandApproval` 用 `{decision:"approved"...}`，`item/permissions/requestApproval` 用 `{permissions,...}`（现有 `codex.ts` 对所有方法都回 `{decision:"accept"}`，这是待修缺陷） |

## 3. 关键发现：现有 OpenCode ACP 与 TUI 的关系

- `opencode acp` 的 `session/new` 产出的 `ses_...` 在共享数据目录中可被 `opencode serve` 的 `/api/session` 看到；原生 TUI 通过 `--server --session <id>` 可以打开同一会话并看到 ACP 侧写入的消息（`coop.json` / `tui-screen.json`）。
- **但实时双通道不成立**：ACP 进程执行 `session/prompt` 时，服务端 SSE/TUI 没有实时收到 `ACP-ORIGIN-TOKEN`/`ACP-OK`（TUI 只有在重新打开/刷新后才看到历史）；反过来 TUI 经 server 发出的 prompt 也没有作为 ACP 的 `session/update` 推给 ACP 连接（ACP 仅收到自己的 `agent_message_chunk`）。同时运行 ACP 和 server 会让两侧写入同一 SQLite 但没有事件联动。
- **因此推荐路线 A**：OpenCode 由 BOSS 直接持有 `opencode serve` 进程，作为唯一结构化控制面（HTTP + SSE + permission API）；原生 TUI 通过 `--server` 附着同一 session。不要在 server 模式下同时把 ACP 作为主控制通道。
- 如果短期保留现有 ACP 路径：可以继续做结构化会话，但附着 TUI 后只能“重开/刷新对账”，不承诺 live 双向同步。

## 4. 推荐接入方式（按 Agent）

- **OpenCode：路线 A（首选）**。BOSS 管理 `opencode serve`；用 `session.create`（可显式 ID 以保证重试幂等，或创建后记录真实 ID）；`POST /prompt` + `GET /messages` + `GET /permission` + `POST /permission/{id}/reply` + SSE；原生 TUI 作为受管终端窗格启动 `opencode --server URL --session ID`（密码经环境变量注入，不出现在快照/日志）。必须：启动/附着前 `session.get` 验证真实存在；记录 session ID 与连接前后一致；`session.prompt` 使用幂等 `id`；permission 只按 `Permission.Request.id` 决策，不从屏幕文字推断。
- **Codex：路线 A（首选）**。BOSS 管理 `codex app-server --listen ws://127.0.0.1:<port> --ws-auth capability-token --ws-token-file <file>`；通过 WS `thread/start`/`thread/resume`、`turn/start`、`turn/interrupt` 和通知流；原生 TUI 用 `codex resume <threadId> --remote ws://127.0.0.1:<port> --remote-auth-token-env BOSS_CODEX_TOKEN --no-alt-screen`。必须：后端统一裁决 approval（修 `requestApproval` 方法响应形状），在 BOSS 管理区提供单一答复；TUI 与协议客户端多客户端同时连接时，事件广播、先到决策生效这一行为要在 UI 文案中说明。
- 其他 Agent 仍按既有能力矩阵：只有协议能力走结构化（C）；只有单次输入输出走结果型（D）；TUI-only 走受管终端观察/显式接管（B）。禁止从终端文字猜权限。

## 5. 现有终端基础设施审计（与屏幕格式提案）

- `src/terminal/host.ts` 的 `create` 只在测试调用，生产 `terminal.attach` 只能操作已存在记录；需要补「生产启动/会话标识绑定/断开/恢复」入口（建议先给 OpenCode/Codex 的受管 TUI 接入用）。
- `src/terminal/screen.ts` 当前：
  - 忽略所有 SGR（颜色/粗体/下划线/反显等），`ScreenBuffer` 只有 `columns/rows/lines/alternateScreen`，无光标、无样式、无滚动历史；
  - 宽字符按单个 code unit 写入，未处理双宽字符占位；
  - 对 TUI 的增量重绘/滚动区域支持有限；实测 ConPTY 快照出现旧行片段与重叠残留（如 `Only that tool call.ed: core/codemode`），需要改进终端解析或至少在交付前修好重绘清理。
- **向后兼容的协商提案（待前端确认，未改契约）**：保留现有 `ScreenBuffer` 四个字段不变作为纯文本兼容层；增量加可选字段：
  ```ts
  interface ScreenCursor { row: number; col: number; visible: boolean }
  interface ScreenCell {
    text: string;                       // 空串或字符；宽字符占位用 width=2
    width?: 1 | 2;
    fg?: string | null; bg?: string | null; // 颜色 token 或 null=默认
    bold?: boolean; dim?: boolean; italic?: boolean;
    underline?: boolean; inverse?: boolean; strike?: boolean;
  }
  // ScreenBuffer 追加可选：
  cursor?: ScreenCursor;
  cells?: ScreenCell[][];               // rows × columns（仅在需要样式时给）
  scrollback?: string[];                // 主屏滚出顶部的最多 N 行纯文本（可选）
  ```
  旧前端可忽略新字段继续显示 `lines`；新前端使用 `cells/cursor` 渲染颜色样式。请前端确认字段名/形态后我再提交契约与后端校验/读模型，避免两边各自猜。
- 受管 TUI 的尺寸调整、断开/重连已有 `ConPtyProcess.resize`、`host.attach/detach` 基础；实测 OpenCode TUI `resize(78,22)` 会重排重绘。生产接线前先统一上述屏幕格式。

## 6. 证据索引（`E:\boss-backups\p0-evidence-2026-12-24\`）

- `opencode/tui-perm.json`、`opencode/tui-input-screen.json`、`opencode/tui-server-live.json`、`opencode/acp-tui-coop.json`、`opencode/events-*.sse`、`opencode/tui-fake.out`、`opencode/tui-resize.mjs`
- `codex/coop.json`、`codex/approval.json`、`codex/probe1.json`、`codex/tui1.out`、`codex/tui-restart.out`、`codex/server.log`
- 原脚本（不含凭据文件）：`opencode/*.mjs`、`codex/*.mjs`。密码/令牌只来自环境变量或临时 `ws-token.txt`，未复制到证据目录。

## 7. 下一步

- 后端继续：OpenCode/Codex 路线 A 的最小生产接线（先 OpenCode）、修 Codex approval 响应形状、补受管终端生产启动与屏幕格式（待前端确认）。
- 前端：请确认屏幕格式提案；其余可按本矩阵规划 F4/F6 的边界。P1（Lead 动态规划）由后端并行推进，契约与夹具随后单独交接。
