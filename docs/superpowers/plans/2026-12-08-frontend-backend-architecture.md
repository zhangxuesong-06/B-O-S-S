# B-O-S-S 前后端架构实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** 把 B-O-S-S 明确实现为后端权威的 Agent 协作控制面和多个可替换前端客户端，并为结构化会话与原生 TUI 终端建立统一运行契约。

**Architecture:** 继续复用当前 TypeScript、Node 24、SQLite、任务图、RuntimePort、受管工作区和结构化窗格。先把现有 src/app、src/messaging、src/host、src/workspace 收口为后端应用服务，再让当前 CLI 成为第一个前端客户端。原生 TUI 通过 PlatformTerminalHost 接入，Windows 使用 ConPTY，其他平台复用同一抽象。

**Tech Stack:** Node.js 24、TypeScript、SQLite WAL、Windows AppContainer/Job Object/ConPTY、JSONL 本地 IPC、ACP、app-server、JSON-RPC、NDJSON、系统或随包 Git。

**Spec:** docs/superpowers/specs/2026-12-08-frontend-backend-architecture-design.md

## Global Constraints

- 后端是任务、会话、权限、工作区、交付和审计状态的唯一写入方。
- 前端不直接启动 Agent，不直接读取成员管道，不直接修改工作区。
- 每个决定必须携带完整 RequestRef、连接代次和当前运行身份。
- 每个写成员必须拥有明确的 readScopes、writeScopes、approvalOperations 和 tempDir。
- 结构化事件窗格与原生终端窗格都必须显示 runId、nodeId、attemptId 和 agentId。
- 未经真实证据验证的能力保持 unknown，不得由产品名、模型名或 TUI 画面推断。
- 所有副作用命令必须可审计、可重放或明确标记为 unknown。
- Windows v0.1 继续支持普通用户、含空格路径、无系统 Git 和断网文件交付。

## Review Focus

- 前端浏览动作不能向成员发送输入。由 T13 的零输入断言覆盖。
- 同一原生编号在不同会话中不能串路由。由 T01、T05、T08 和 T23 覆盖。
- Lead 转发请求不能代替用户决定。由 T12、T15 和 T23 覆盖。
- 成员和子进程越界写必须被拒绝，重复拒绝不能无限增加计数。由 T17、T19 和新增终端围栏测试覆盖。
- 运行中必须能读取增量快照，不能只在图结束后生成窗格。由 T14、T24 和新增 IPC 流测试覆盖。
- 无法解析的终端提示只能进入人工接管状态。由 T28 覆盖。
- 外部用户改动、错分支、旧许可和缺少前置交付必须阻塞写回。由 T20、T21、T24 覆盖。

## Target File Map

### 后端

- Modify src/core/contracts.ts to add BackendSnapshot、BackendCommand、BackendEvent、TerminalSession and capability-source fields.
- Create src/backend/service.ts as the only application service entry for open project, task, run, request, terminal, verification and delivery commands.
- Create src/backend/read-model.ts to materialize snapshots from SQLite and in-memory live state.
- Create src/backend/event-stream.ts to append PublicEvent, assign seq and publish afterSeq subscriptions.
- Create src/backend/commands.ts to validate command authorization and route commands to existing app modules.
- Create src/backend/ipc.ts to expose an authenticated local JSONL request and event stream.
- Modify src/cli/tasks.ts, src/cli/home.ts and src/cli/setup.ts to call the backend service instead of owning orchestration rules.
- Modify src/store/sqlite.ts, src/store/outbox.ts and src/store/migrations.ts for terminal sessions, command receipts, quotas and event cursors.
- Modify src/core/platform-host.ts, src/host/windows.ts and native/win/host for job, ACL and child-process evidence.
- Create src/terminal/contracts.ts and src/terminal/host.ts for platform-independent terminal sessions.
- Create src/terminal/conpty.ts and native/win/conpty for Windows screen capture, resize, input and detach.
- Modify src/adapters and src/app/live-bindings.ts to register structured, result-only and terminal runtime modes.

### 前端

- Modify src/ui/transcript.ts, src/ui/relationships.ts and src/ui/management.ts to consume backend snapshots and events.
- Create src/frontend/client.ts as a transport-neutral frontend client.
- Create src/frontend/cli-shell.ts as the first client wrapper for the current PowerShell/terminal UI.
- Create src/frontend/terminal-pane.ts for screen buffer rendering and read-only or takeover state.
- Keep src/cli/watch-tui.ts as a compatibility surface that subscribes to the backend event stream.
- Add future desktop or web clients without changing backend command semantics.

### Tests and evidence

- Add test/backend-service.test.mjs.
- Add test/backend-ipc.test.mjs.
- Add test/terminal-contracts.test.mjs.
- Add test/T28.test.mjs or extend the existing file for native terminal observation and takeover.
- Extend T13, T14, T17, T19, T23, T24 and T26 with backend/frontend boundary assertions.

---

### Task 1: Freeze the backend and frontend contract

**Files**

- Modify src/core/contracts.ts
- Create src/backend/contracts.ts
- Test test/backend-service.test.mjs

**Steps**

- [ ] Add explicit types for BackendSnapshot, BackendCommand, BackendEvent, TerminalSession, PaneSource and FrontendCapability.
- [ ] Add source metadata to every pane and event. Values must distinguish structured, result-only and terminal.
- [ ] Add command receipts with commandId, acceptedAt, completedAt, status and detail.
- [ ] Add validators for route completeness, RequestRef binding, pane ownership and terminal takeover ownership.
- [ ] Write failing tests for duplicate command IDs, stale revisions, wrong pane ownership and unknown session IDs.
- [ ] Run the focused test and confirm the failures name the new contract behavior.
- [ ] Implement the smallest validators and run the focused test again.

**Acceptance**

The backend can reject a command before it reaches an Agent. A front end can render a snapshot without reading SQLite or a process handle.

### Task 2: Add the backend application service

**Files**

- Create src/backend/service.ts
- Create src/backend/commands.ts
- Modify src/app/graph-team.ts
- Modify src/app/solo-run.ts
- Modify src/cli/tasks.ts
- Test test/backend-service.test.mjs

**Steps**

- [ ] Define service methods for project open, agent refresh, task draft, task confirm, run start, pause, resume, cancel, retry, request answer, request decision, terminal attach, terminal detach, verification and delivery.
- [ ] Move command validation into the service. Existing app modules remain domain workers and do not receive raw UI actions.
- [ ] Make run start register viewPath, snapshot and node states before the first Agent process starts.
- [ ] Emit a backend event for each node state change and each pending request.
- [ ] Preserve current single-Lead path and multi-member graph path as service implementations.
- [ ] Write tests for Lead-only work, one-member delegation, multi-member dependencies, failed node, retry and appended follow-up.
- [ ] Run T14 and T24 focused tests.

**Acceptance**

The current CLI can perform the existing v0.1 flow by calling one backend service. The same service can be called by a future desktop client.

### Task 3: Add snapshot and event streaming

**Files**

- Create src/backend/read-model.ts
- Create src/backend/event-stream.ts
- Modify src/store/sqlite.ts
- Modify src/store/migrations.ts
- Test test/backend-ipc.test.mjs

**Steps**

- [ ] Materialize project, graph, run, node, pane, request, terminal, artifact and delivery state into one snapshot.
- [ ] Persist eventId and project seq in one transaction with business state.
- [ ] Implement afterSeq replay, eventId deduplication and subscriber disconnect recovery.
- [ ] Keep ViewState as a derived frontend model. Do not make the view file the only live source.
- [ ] Keep view.json as an export and compatibility artifact for run watch.
- [ ] Add a bounded event buffer and a slow-client policy that forces snapshot reload.
- [ ] Test restart during a pending request, duplicate event delivery, subscriber reconnect and stale snapshot revision.

**Acceptance**

A second client can attach while a run is active and receive the current snapshot followed by ordered events. A restart does not lose an unresolved request.

### Task 4: Separate structured runtime modes

**Files**

- Modify src/adapters/acp.ts
- Modify src/adapters/codex.ts
- Modify src/adapters/command.ts
- Modify src/adapters/dsh.ts
- Modify src/app/live-bindings.ts
- Create src/adapters/runtime-registry.ts
- Test test/T04.test.mjs, test/T05.test.mjs, test/T06.test.mjs, test/T07.test.mjs

**Steps**

- [ ] Register structured, result-only and terminal capabilities separately.
- [ ] Preserve exact configId, version, profile and identityHash binding in every capability record.
- [ ] Keep ordinary send, conversation reply, native permission, cancel and resume as separate capabilities.
- [ ] Return an explicit unsupported result for a capability that the current entry has not proved.
- [ ] Let the scheduler choose a runtime mode from required capabilities and the confirmed assignment.
- [ ] Ensure a TUI-only entry can be observed in terminal mode without being granted structured approval.

**Acceptance**

The scheduler can choose OpenCode ACP, DSH ACP or a result-only CLI from capability evidence. It never treats an unknown TUI prompt as a structured request.

### Task 5: Connect permissions, quotas and workspace boundaries

**Files**

- Modify src/planning/graph.ts
- Modify src/host/member-session.ts
- Modify src/host/member-runner.ts
- Modify src/messaging/scope-guard.ts
- Modify src/messaging/router.ts
- Modify src/store/sqlite.ts
- Test test/T17-fence.test.mjs, test/T19.test.mjs, test/T23.test.mjs

**Steps**

- [ ] Carry role, readScopes, writeScopes, approvalOperations, tempDir and allowed input modes into every Assignment.
- [ ] Add per-request, per-node and per-run quotas for ordinary messages, approvals, retries and repeated scope denials.
- [ ] On an out-of-scope call, persist one denial event for the original call, expose it to the front end, and apply node-local backoff.
- [ ] Pause only the offending node after repeated denials. Keep independent nodes running.
- [ ] Require verified ScopeProof for write roles. Unknown scope evidence downgrades to read-only or blocked.
- [ ] Keep host verification commands outside member write authority.
- [ ] Test member plus child process writes, same-target retries, user-directory writes, peer-attempt writes, revoke and resume.

**Acceptance**

A member cannot use repeated requests to expand its scope. The user sees the denial, the affected node and the next available action.

### Task 6: Make the current CLI a real frontend client

**Files**

- Create src/frontend/client.ts
- Create src/frontend/cli-shell.ts
- Modify src/cli/main.ts
- Modify src/cli/home.ts
- Modify src/cli/tasks.ts
- Modify src/ui/transcript.ts
- Modify src/ui/management.ts
- Modify src/ui/relationships.ts
- Test test/T13.test.mjs, test/T14.test.mjs

**Steps**

- [ ] Replace direct orchestration calls in the CLI with backend commands.
- [ ] Render a header with run status, selected workspace, Lead, model and unresolved request count.
- [ ] Render a relationship view with Lead, member nodes, dependencies, attempts and artifacts.
- [ ] Render one structured pane per active session, preserving messages, tools, results, progress and host denials.
- [ ] Keep member input disabled by default. Browsing, search and expansion must produce zero member input bytes.
- [ ] Route approve, reject, answer, stop, revoke, retry and deliver through command receipts.
- [ ] Keep run watch compatible with view.json while adding live event subscription when available.

**Acceptance**

The current terminal UI behaves as a frontend. It can be replaced by another client without changing task or permission behavior.

### Task 7: Add the terminal host and native TUI pane

**Files**

- Create src/terminal/contracts.ts
- Create src/terminal/host.ts
- Create src/terminal/screen.ts
- Create src/terminal/conpty.ts
- Create native/win/conpty/session.cpp
- Modify native/win/conpty/CMakeLists.txt
- Create src/frontend/terminal-pane.ts
- Test test/T28.test.mjs

**Steps**

- [ ] Define create, readScreen, writeInput, resize, attach, detach and stop operations.
- [ ] Start a known TUI sample under ConPTY and capture Unicode, ANSI colors, alternate screen and resize events.
- [ ] Store screen snapshots separately from structured transcript events.
- [ ] Make read-only browsing produce zero input bytes.
- [ ] Require a user-owned takeover lease before sending input.
- [ ] Record input target, operator, byte count, timestamp and release event.
- [ ] Display unparsed permission prompts as manual takeover. Do not synthesize RequestRef values.
- [ ] Test process exit, detach and reconnect, another pane isolation, and stop evidence.

**Acceptance**

An Agent with only a TUI can be observed in a B-O-S-S pane. User input reaches only the explicitly taken-over session. The task graph and delivery state still come from the backend.

### Task 8: Reconcile structured panes and terminal panes

**Files**

- Modify src/backend/read-model.ts
- Modify src/ui/transcript.ts
- Modify src/ui/layout.ts
- Modify src/frontend/terminal-pane.ts
- Test test/T13.test.mjs, test/T28.test.mjs

**Steps**

- [ ] Add pane source and attach state to the common pane model.
- [ ] Permit a run to contain structured panes and terminal panes at the same time.
- [ ] Keep approvals and delivery controls in the management area, independent of pane source.
- [ ] Show capability limitations for result-only, observe-only and manual-takeover sessions.
- [ ] Preserve pane identity across reconnects and retries while using a new attemptId for each retry.

**Acceptance**

The user can see Lead, ACP members and a TUI-only member in one task view. The UI does not imply that all panes have the same control capabilities.

### Task 9: Finish persistence, recovery and release evidence

**Files**

- Modify src/store/migrations.ts
- Modify src/store/outbox.ts
- Modify src/app/release-audit.ts
- Modify tools/package-internal.mjs
- Modify docs/T26-RUNBOOK.md and acceptance-template.json as needed
- Test test/T26.test.mjs and release audit fixtures

**Steps**

- [ ] Persist terminal session metadata, command receipts, takeover leases, quotas and unresolved decisions.
- [ ] On restart, reconcile process handles, terminal sessions, outbox items and file side effects before marking a run recovered.
- [ ] Include the exact frontend/backend contract version and terminal host version in package evidence.
- [ ] Add acceptance rows for snapshot reload, backend command authorization, structured plus terminal panes, and manual takeover.
- [ ] Run the current Windows VM tests with the exact package hash. Keep T26 independent of development-machine results.

**Acceptance**

The package can be audited from evidence. A restart does not grant old approvals, old takeover leases or stale write scopes.

### Task 10: Platform ports

**Files**

- Create src/platform/linux.ts
- Create src/platform/macos.ts
- Create src/terminal/pty.ts
- Create discovery adapters for each platform
- Add test/T29.test.mjs and test/T30.test.mjs

**Steps**

- [ ] Implement PlatformHost and PlatformTerminalHost without changing backend commands or public event shapes.
- [ ] Map Windows AppContainer and ConPTY evidence to Unix process groups, file permissions and PTY evidence.
- [ ] Re-run discovery, request routing, recovery, workspace and delivery scenarios on native targets.
- [ ] Keep platform-specific capability gaps explicit.

**Acceptance**

Linux and macOS clients use the same task, request, artifact and delivery contracts. Unsupported enforcement is marked unknown or blocked instead of being silently treated as verified.

## Delivery order

1. T26 Windows VM acceptance for the current structured v0.1 package.
2. Tasks 1–3 to establish the backend boundary and live event stream.
3. Tasks 4–6 to make the current CLI a replaceable frontend.
4. Tasks 5 and 9 in parallel with the service work, because permissions and recovery are release gates.
5. Task 7 and Task 8 for native TUI observation and controlled takeover.
6. Tasks 10 for Linux and macOS.

No source implementation is implied by this document. Each task requires its focused test, evidence record and review before the next dependent task begins.
