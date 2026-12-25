# TO-FRONTEND 2026-12-24c：P0 路线 A OpenCode 生产启动与受管原生 TUI 窗格（第三批）

写给：前端会话
来自：后端会话

提交：**`200dd32`**（父 `2d85f0f`）`P0: production OpenCode server transport and managed native TUI terminal pane`；加上 `306c61e`（Codex 审批响应形状）。

## 1. 生产路径怎么用

- 选择 OpenCode Agent 后，进程环境开启 `BOSS_OPENCODE_TRANSPORT=server`（临时开关；缺省仍走原 ACP，避免影响既有路径）：
  - `configFor(selected)` 将 `transport` 变为 `"opencode-server"`，`portFor` 使用新的 `src/adapters/opencode-server.ts`（`OpenCodeServerPort`）。
  - 每次尝试启动一个受管 `opencode serve --hostname 127.0.0.1 --port <临时端口> --print-logs`；从 stdout 读取服务密码，HTTP Basic (`opencode:<password>`) 调 v2 API。
  - `POST /api/session` 创建真实会话，随后 `GET /api/session/{id}` **再次核对**同一 ID 与目录；`nativeSessionId` 记录在 `RuntimeSession`（内存）。
  - `send(message)`：`POST /api/session/{id}/prompt`，带唯一 `id`（消息投递重放安全）；在 `session.execution.succeeded/failed/interrupted` 前保持投递 Promise，由 SSE 收尾后回执。
  - SSE `/api/event` 投影为既有 `AdapterEvent`：`session.text.delta → message.delta`，`session.tool.* → tool.update`，`permission.asked → permission.request`（`RequestRef.nativeId = Permission.Request.id`，`rawInput` 来自真实 `action/resources/metadata.files`，绝不从终端文本推断）。`send(decision)` 调用 `POST /api/session/{id}/permission/{permissionId}/reply`（approve→`once`，deny→`reject`）；已处理/过期返回 `state:"unknown"` 并保留原因。
  - `cancel` → `session/interrupt`，`stop` 终止 server 并结束 SSE；`resume(context, nativeRef)` 启动同数据目录 server、`GET` 校验该 ID 存在（不存在直接报错，**不会隐式新建会话**）。
- **受管原生 TUI 窗格**：`RuntimeSession.nativeAttach`（仅内存）由适配器提供 `{executable,argv:["--server",baseUrl,"--session",nativeSessionId],cwd,env:{OPENCODE_PASSWORD,...},product:"OpenCode"}`。服务 `run.start` 的 `onSession` 通过注入的 `terminalHost.create` 启动原生 TUI：
  - 终端窗格：`paneId = pane_<nodeId>_native`，`sessionId = <structuredSessionId>_native`，`route.sessionId` 同步为终端会话 id，`attach="observing"`（只读观察，输入仍需 `terminal.takeover` 租约）；
  - 进程参数/密码只存在宿主的**内存 spec**；`terminals.json` 不存 env/argv 之外凭据，快照不暴露 `nativeAttach`/密码（实测 `snapshotLeaksPassword=false`、`snapshotLeaksAttachEnv=false`、`terminalsFileHasEnv=false`）；
  - 尝试结束 `onSessionEnd` 调用 `terminalHost.stop` 回收 TUI 窗格进程；随后正常走既有 `read-model` 终端窗格投影（`source:"terminal"`, screen）。前端只需按快照里的 `pane_<nodeId>_native` 渲染终端窗格；输入/接管沿用既有 `terminal.attach/takeover/release/input/resize/detach`。
- 前端不直接接触服务密码；若用户自行打开原生 TUI，仍按 P0 矩阵（`opencode --server <url> --session <nativeSessionId>`）并先核对会话存在。真实原生 TUI 进程由 BOSS 管理时，只读由 `observing` + 无租约保证。

## 2. 验证结果

- **真实联调（隔离 XDG 数据/工作区，本机 OpenCode CLI 2.5.1，模型 `ollama/qwen2.5:0.5b`，无外部额度）**：
  - `runTask` 走 server transport：11860ms `completed`，真实 `nativeSessionId=ses_d59864...`，`nativeAttach.argv=[--server http://127.0.0.1:11938 --session ses_...]`，`onSessionEnd` 触发一次；证据 `E:\boss-backups\p0-evidence-2026-12-24\opencode\server-adapter-run.json`。
  - 正式 `createService` + 默认 ConPTY 终端宿主：`run.start completed`；运行中终端宿主记录 `paneId=pane_edit_native`、`sessionId=sess_edit_1_native`、`product=OpenCode`、`alive=true`、`attach=observing`；快照含 `source:"terminal"` 窗格并显示 TUI 首屏 `"New session"`；最终运行 `completed`、窗格进程退出 `alive=false`；快照/`project.json`/`terminals.json` 均无凭据；证据 `E:\boss-backups\p0-evidence-2026-12-24\opencode\service-managed-tui.json`。
  - 说明：qwen 0.5b 的小模型回复内容质量有限（仅用于本地零额度协议验证）；真实模型调用额度若受限不追加购买。
- 自动化回归：新增 `test/p0-native-terminal.test.mjs`（假终端宿主验证服务创建原生 TUI 窗格、argv/session 绑定、结束后 stop、快照与 project.json 不泄露 env）；`p0-native-terminal + planning-session + T04 + T09 + backend-service-dispatch` 共 50 项：48 通过 / 0 失败 / 2 跳过。
- **Codex**：P0 矩阵已完成（见 `TO-FRONTEND-2026-12-24.md`）；`306c61e` 已修 approval 方法对应响应形状；Codex 生产适配器/受管 TUI 进程尚未接线，下一批按同一回调形状实现。更强 Codex 模型本轮调用遇到提供方使用限额，未追加额度。

## 3. 已知限制 / 下一步

- `BOSS_OPENCODE_TRANSPORT=server` 目前是进程环境开关（默认 ACP 保持兼容）；等前端/用户确认后可将服务端默认切到 server。
- 屏幕数据格式提案（`cursor/cells/scrollback`）仍待前端确认；当前 `ScreenBuffer` 仍只给纯文本行，SGR 样式/宽字符/滚动历史未改。
- SSE 无 Last-Event-ID：adapter 在 `resume`/重连时通过 `GET /api/session/{id}`、`GET /message`、`GET /permission` 全量对账（当前 `resume` 先 GET 校验；消息历史重建下一步接）。
- `nativeAttach` 只由 OpenCode server transport 产出；ACP 与 Codex 路径不改变既有行为。
