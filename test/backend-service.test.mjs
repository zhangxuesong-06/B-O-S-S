import assert from "node:assert/strict";
import test from "node:test";

// 前后端契约（前后端架构 Task 1）。
//
// 这里测的是“命令在到达任何 Agent 之前被后端拒绝”以及“快照自洽可渲染”。
// 输入全部是内存里的命令、快照与租约表，不启动进程，不读写数据库。

import {
  BACKEND_COMMAND_NAMES,
  BACKEND_CONTRACT_VERSION,
  CommandReceiptLedger,
  assertBackendCommand,
  assertBackendEvent,
  assertBackendSnapshot,
  assertPaneOwnership,
  assertRequestRefBinding,
  assertRouteComplete,
  assertTerminalTakeoverOwnership,
  capabilitiesFor,
} from "../dist/backend/contracts.js";
import { ContractError } from "../dist/core/validate.js";

/** 以 ContractError(code, path) 拒绝，并返回错误；其它异常直接让测试失败。 */
const rejection = (run) => {
  try {
    run();
  } catch (error) {
    if (!(error instanceof ContractError)) throw error;
    return { code: error.code, path: error.path };
  }
  assert.fail("expected a ContractError rejection");
};

const now = () => "2026-12-08T12:00:00.000Z";

const route = {
  projectId: "proj_1",
  runId: "run_1",
  revision: 1,
  nodeId: "cases",
  attemptId: "att_1",
  sessionId: "sess_A",
};

const permitRef = { ...route, kind: "permit", connectionEpoch: 1, nativeId: "7" };
const askRef = { ...route, kind: "ask", connectionEpoch: 1, nativeId: "7" };

const structuredRoute = { ...route };
const tuiRoute = {
  ...route,
  nodeId: "tui",
  attemptId: "att_tui",
  sessionId: "sess_T1",
};
const resultRoute = {
  ...route,
  nodeId: "verify",
  attemptId: "att_verify",
  sessionId: "sess_R1",
};

const session = (overrides = {}) => ({
  sessionId: "sess_A",
  route: { ...structuredRoute },
  configId: "cfg_lead",
  agentId: "cfg_lead",
  role: "lead",
  source: "structured",
  connectionEpoch: 1,
  state: "running",
  inputEnabled: false,
  ...overrides,
});

const pane = (overrides = {}) => ({
  id: "pane_lead",
  source: "structured",
  route: { ...structuredRoute },
  sessionId: "sess_A",
  runId: "run_1",
  nodeId: "cases",
  attemptId: "att_1",
  agentId: "cfg_lead",
  role: "lead",
  status: "running",
  entries: [],
  pendingRequests: [],
  inputEnabled: false,
  capabilities: capabilitiesFor("structured", false),
  terminal: null,
  resultText: null,
  ...overrides,
});

// 覆盖 source 或 inputEnabled 时，能力与终端状态也必须跟着变，否则夹具自相矛盾。
const paneWith = (changes) => {
  const merged = { ...pane(), ...changes };
  merged.capabilities = capabilitiesFor(merged.source, merged.inputEnabled);
  merged.terminal = merged.source === "terminal" ? { attachState: "observe", leasedBy: null } : null;
  return merged;
};

const tuiSession = (overrides = {}) =>
  session({
    sessionId: "sess_T1",
    route: { ...tuiRoute },
    configId: "cfg_tui",
    agentId: "cfg_tui",
    role: "member",
    source: "terminal",
    state: "running",
    ...overrides,
  });

const tuiPane = (overrides = {}) =>
  paneWith({
    id: "pane_tui",
    source: "terminal",
    route: { ...tuiRoute },
    sessionId: "sess_T1",
    nodeId: "tui",
    attemptId: "att_tui",
    agentId: "cfg_tui",
    role: "member",
    ...overrides,
  });

const resultPane = (overrides = {}) =>
  paneWith({
    id: "pane_result",
    source: "result-only",
    route: { ...resultRoute },
    sessionId: "sess_R1",
    nodeId: "verify",
    attemptId: "att_verify",
    agentId: "cfg_cli",
    role: "verifier",
    ...overrides,
  });

const resultSession = (overrides = {}) =>
  session({
    sessionId: "sess_R1",
    route: { ...resultRoute },
    configId: "cfg_cli",
    agentId: "cfg_cli",
    role: "verifier",
    source: "result-only",
    ...overrides,
  });

const terminalSession = (overrides = {}) => ({
  sessionId: "sess_T1",
  route: { ...tuiRoute },
  configId: "cfg_tui",
  columns: 24,
  rows: 80,
  attachState: "observe",
  leasedBy: null,
  ...overrides,
});

const lease = (overrides = {}) => ({
  sessionId: "sess_T1",
  owner: "client_alice",
  acquiredAt: now(),
  releasedAt: null,
  ...overrides,
});

/** 一份自洽的快照：三种来源的窗格、会话、终端会话与租约互相引用一致。 */
const snapshot = (overrides = {}) => ({
  contractVersion: BACKEND_CONTRACT_VERSION,
  projectId: "proj_1",
  revision: 7,
  lastSeq: 12,
  generatedAt: now(),
  graph: null,
  runs: [
    {
      runId: "run_1",
      graphId: "tg_1",
      graphRevision: 1,
      revision: 1,
      status: "running",
      panes: [pane(), tuiPane(), resultPane()],
      nodes: [],
      artifacts: [],
    },
  ],
  sessions: [session(), tuiSession(), resultSession()],
  terminals: [terminalSession()],
  pendingRequests: [],
  delivery: null,
  audit: { denials: 0, decisions: 0, stops: 0 },
  receipts: [],
  leases: [lease()],
  ...overrides,
});

const command = (overrides = {}) => ({
  commandId: "cmd_1",
  type: "member.send",
  projectId: "proj_1",
  expectedRevision: 7,
  client: "client_alice",
  payload: { route: { ...structuredRoute }, connectionEpoch: 1, text: "hello" },
  ...overrides,
});

test("command_names_come_from_the_spec_and_are_unique", () => {
  const spec = [
    "project.open", "agent.refresh", "agent.select",
    "task.create", "task.update", "task.confirm",
    "run.start", "run.pause", "run.resume", "run.cancel", "run.retry",
    "request.answer", "request.approve", "request.deny",
    "member.send", "member.input.enable", "member.revoke",
    "terminal.attach", "terminal.detach", "terminal.takeover", "terminal.input", "terminal.resize",
    "artifact.preview", "verification.run", "delivery.approve", "delivery.reject",
  ];
  // 设计文档 §4.3 的命令名一个不少，也没有计划之外的名字混进来。
  assert.deepEqual([...BACKEND_COMMAND_NAMES], spec);
  assert.equal(new Set(BACKEND_COMMAND_NAMES).size, BACKEND_COMMAND_NAMES.length);
  assert.equal(BACKEND_CONTRACT_VERSION, 1);
});

test("duplicate_command_id_replays_the_original_receipt", () => {
  const clock = { value: 0 };
  const tick = () => {
    clock.value += 1;
    return new Date(Date.UTC(2026, 11, 8, 12, 0, clock.value)).toISOString();
  };
  const ledger = new CommandReceiptLedger({ now: tick });
  const first = ledger.submit(command());

  // 首次提交：受理，不是重放。
  assert.equal(first.replayed, false);
  assert.equal(first.receipt.commandId, "cmd_1");
  assert.equal(first.receipt.status, "accepted");
  assert.equal(first.receipt.acceptedAt, "2026-12-08T12:00:01.000Z");
  assert.equal(first.receipt.completedAt, null);

  // 键的顺序不同、值完全相同：仍是同一条命令，返回原回执，不产生第二次副作用。
  const replayed = ledger.submit({
    projectId: "proj_1",
    type: "member.send",
    commandId: "cmd_1",
    expectedRevision: 7,
    client: "client_alice",
    payload: { text: "hello", connectionEpoch: 1, route: { ...structuredRoute } },
  });
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.receipt, first.receipt);
  assert.equal(replayed.receipt.acceptedAt, first.receipt.acceptedAt);

  // 回执完成后重放：仍返回同一张（已更新的）回执。
  ledger.settle("cmd_1", "completed");
  const afterSettle = ledger.submit(command());
  assert.equal(afterSettle.replayed, true);
  assert.equal(afterSettle.receipt, first.receipt);
  assert.equal(afterSettle.receipt.status, "completed");
  assert.equal(afterSettle.receipt.completedAt, "2026-12-08T12:00:02.000Z");

  // 不同 commandId 互不影响。
  const second = ledger.submit(command({ commandId: "cmd_2" }));
  assert.equal(second.replayed, false);
  assert.equal(second.receipt.commandId, "cmd_2");
});

test("duplicate_command_id_with_a_different_payload_is_rejected", () => {
  const ledger = new CommandReceiptLedger({ now });
  ledger.submit(command());

  // 同一 commandId、不同内容：不能静默当成重放，否则用户的第二次操作会被吞掉。
  const changedText = rejection(() =>
    ledger.submit(command({ payload: { route: { ...structuredRoute }, connectionEpoch: 1, text: "changed" } })),
  );
  assert.deepEqual(changedText, { code: "ERR_COMMAND_ID_REUSED", path: "commandId" });

  const changedType = rejection(() =>
    ledger.submit(command({ type: "run.cancel", payload: { runId: "run_1" } })),
  );
  assert.equal(changedType.code, "ERR_COMMAND_ID_REUSED");

  const changedProject = rejection(() => ledger.submit(command({ projectId: "proj_other" })));
  assert.equal(changedProject.code, "ERR_COMMAND_ID_REUSED");

  // 被拒绝的那次提交没有覆盖原回执。
  assert.equal(ledger.get("cmd_1").status, "accepted");
});

test("receipt_lifecycle_is_consistent_with_the_snapshot_contract", () => {
  let clock = 0;
  const ledger = new CommandReceiptLedger({
    now: () => new Date(Date.UTC(2026, 11, 8, 12, 0, ++clock)).toISOString(),
  });
  ledger.submit(command());
  ledger.submit(command({ commandId: "cmd_2" }));

  // 结束回执：记录状态、原因与稳定错误码。时钟每读一次加一：两次 submit
  // 用掉前两拍，所以这次 settle 落在第三拍。
  const rejected = ledger.settle("cmd_1", "rejected", "stale revision", "ERR_STALE_REVISION");
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.detail, "stale revision");
  assert.equal(rejected.code, "ERR_STALE_REVISION");
  assert.equal(rejected.completedAt, "2026-12-08T12:00:03.000Z");

  // 已结束的回执不能再改：不能把一次拒绝改写成完成。
  assert.deepEqual(
    rejection(() => ledger.settle("cmd_1", "completed")),
    { code: "ERR_RECEIPT_STATE", path: "status" },
  );
  assert.equal(ledger.get("cmd_1").status, "rejected");

  // 结束一张不存在的回执是一个错误，不能悄悄新建。
  assert.equal(rejection(() => ledger.settle("cmd_ghost", "completed")).code, "ERR_REQUIRED_FIELD");
  assert.equal(ledger.list().length, 2);

  // 账本里的回执放进快照后能通过快照校验：受理中的没有完成时间，
  // 已结束的带完成时间，两者都与 CommandReceipt 的状态规则一致。
  const withReceipts = assertBackendSnapshot(snapshot({ receipts: ledger.list() }));
  assert.equal(withReceipts.receipts.length, 2);
  assert.equal(withReceipts.receipts[0].code, "ERR_STALE_REVISION");
  assert.equal(withReceipts.receipts[1].status, "accepted");

  // 快照校验拒绝状态与时间自相矛盾的回执：未结束却有完成时间。
  assert.deepEqual(
    rejection(() =>
      assertBackendSnapshot(
        snapshot({ receipts: [{ ...withReceipts.receipts[1], completedAt: now() }] }),
      ),
    ),
    { code: "ERR_RECEIPT_STATE", path: "receipts[0].completedAt" },
  );
});

test("stale_revision_is_rejected", () => {
  const current = snapshot();
  const cancel = (overrides) =>
    assertBackendCommand(
      command({ type: "run.cancel", payload: { runId: "run_1" }, ...overrides }),
      { snapshot: current },
    );

  // 前端基于旧画面操作：断言的 revision 落后于快照，必须拒绝。
  const stale = rejection(() => cancel({ expectedRevision: 6 }));
  assert.deepEqual(stale, { code: "ERR_STALE_REVISION", path: "expectedRevision" });

  // 断言的 revision 超前于快照同样无效：客户端不可能看到未来的版本。
  const ahead = rejection(() => cancel({ expectedRevision: 8 }));
  assert.deepEqual(ahead, { code: "ERR_STALE_REVISION", path: "expectedRevision" });

  // 与当前 revision 一致则放行，并在收紧后的命令里原样保留。
  const accepted = cancel({ expectedRevision: 7 });
  assert.equal(accepted.type, "run.cancel");
  assert.equal(accepted.expectedRevision, 7);
});

test("wrong_pane_ownership_is_rejected", () => {
  const current = snapshot();

  // 终端输入指向结构化窗格的会话：结构化窗格没有终端输入通道。
  const intoStructured = rejection(() =>
    assertBackendCommand(
      command({
        type: "terminal.input",
        payload: { sessionId: "sess_A", data: "ls\r" },
      }),
      { snapshot: current, leases: [lease({ sessionId: "sess_A" })] },
    ),
  );
  assert.deepEqual(intoStructured, { code: "ERR_PANE_OWNERSHIP", path: "payload.sessionId" });

  // 普通消息指向终端窗格：结构化通道不存在，输入必须走 terminal.input（并先接管）。
  const messageIntoTerminal = rejection(() =>
    assertBackendCommand(
      command({
        payload: { route: { ...tuiRoute }, connectionEpoch: 1, text: "hello" },
      }),
      { snapshot: current },
    ),
  );
  assert.equal(messageIntoTerminal.code, "ERR_PANE_OWNERSHIP");

  // 结果型窗格既不接消息也不接终端输入。
  const intoResultOnly = rejection(() =>
    assertBackendCommand(
      command({
        type: "terminal.input",
        payload: { sessionId: "sess_R1", data: "ls\r" },
      }),
      { snapshot: current, leases: [lease({ sessionId: "sess_R1" })] },
    ),
  );
  assert.equal(intoResultOnly.code, "ERR_PANE_OWNERSHIP");

  const messageIntoResultOnly = rejection(() =>
    assertBackendCommand(
      command({
        payload: { route: { ...resultRoute }, connectionEpoch: 1, text: "hello" },
      }),
      { snapshot: current },
    ),
  );
  assert.equal(messageIntoResultOnly.code, "ERR_PANE_OWNERSHIP");

  // 窗格自己声明的会话与它的路由不一致：这份快照自身不可信，按归属错误拒绝。
  // 窗格仍声明 sess_A（所以不是“未知会话”），但它的路由指向别的会话。
  const inconsistentPane = rejection(() =>
    assertPaneOwnership("sess_A", "member.send", {
      ...current,
      runs: [
        {
          ...current.runs[0],
          panes: [pane({ route: { ...structuredRoute, sessionId: "sess_X" } })],
        },
      ],
    }),
  );
  assert.deepEqual(inconsistentPane, { code: "ERR_PANE_OWNERSHIP", path: "payload.sessionId" });
});

test("unknown_session_id_is_rejected", () => {
  const current = snapshot();
  const approve = (sessionId) =>
    assertBackendCommand(
      command({
        type: "request.approve",
        payload: {
          request: { ...permitRef, sessionId },
          connectionEpoch: 1,
        },
      }),
      { snapshot: current },
    );

  // 会话不存在：请求引用无法绑定到任何真实会话。
  const unknown = rejection(() => approve("sess_ghost"));
  assert.deepEqual(unknown, { code: "ERR_UNKNOWN_SESSION", path: "payload.request.sessionId" });

  // 终端输入指向不存在的会话，同样在到达 Agent 之前拒绝。
  const unknownTerminal = rejection(() =>
    assertBackendCommand(
      command({
        type: "terminal.input",
        payload: { sessionId: "sess_ghost", data: "ls\r" },
      }),
      { snapshot: current, leases: [lease({ sessionId: "sess_ghost" })] },
    ),
  );
  assert.deepEqual(unknownTerminal, { code: "ERR_UNKNOWN_SESSION", path: "payload.sessionId" });

  // 会话存在但没有待决请求：不能凭空批准一个不存在的请求。
  const notPending = rejection(() => approve("sess_A"));
  assert.equal(notPending.code, "ERR_REQUEST_NOT_PENDING");
});

test("terminal_input_requires_an_owned_lease_on_the_exact_session", () => {
  const current = snapshot();
  const input = (overrides) =>
    assertBackendCommand(
      command({
        type: "terminal.input",
        payload: { sessionId: "sess_T1", data: "ls\r" },
        ...overrides,
      }),
      overrides.context ?? { snapshot: current, leases: [lease()] },
    );
  const context = (overrides) => ({ snapshot: current, leases: [lease(overrides)] });

  // 本客户端持有本会话的活跃租约：放行。
  const accepted = input({});
  assert.equal(accepted.type, "terminal.input");
  assert.equal(accepted.payload.sessionId, "sess_T1");

  // 没有租约：只读观察不能向成员发送输入。
  assert.deepEqual(
    rejection(() => input({ context: { snapshot: current, leases: [] } })),
    { code: "ERR_TAKEOVER_REQUIRED", path: "payload.sessionId" },
  );

  // 别的客户端持有租约：同一会话也不能替它输入。
  assert.deepEqual(
    rejection(() => input({ context: context({ owner: "client_bob" }) })),
    { code: "ERR_TAKEOVER_NOT_OWNER", path: "client" },
  );

  // 本客户端持有另一个会话的租约：那个租约不能授权往这个会话写入。
  assert.deepEqual(
    rejection(() => input({ context: context({ sessionId: "sess_T9" }) })),
    { code: "ERR_TAKEOVER_REQUIRED", path: "payload.sessionId" },
  );

  // 租约已释放：等价于没有租约。
  assert.deepEqual(
    rejection(() => input({ context: context({ releasedAt: now() }) })),
    { code: "ERR_TAKEOVER_REQUIRED", path: "payload.sessionId" },
  );

  // 命令没有声明客户端身份：无从核对租约归属。
  assert.deepEqual(
    rejection(() => input({ client: undefined })),
    { code: "ERR_REQUIRED_FIELD", path: "client" },
  );
});

test("terminal_input_rejects_a_different_session_even_with_a_leased_neighbour", () => {
  const current = snapshot({
    sessions: [session(), tuiSession(), tuiSession({ sessionId: "sess_T2", route: { ...tuiRoute, sessionId: "sess_T2" }, agentId: "cfg_tui2", configId: "cfg_tui2" }), resultSession()],
    terminals: [
      terminalSession(),
      terminalSession({ sessionId: "sess_T2", route: { ...tuiRoute, sessionId: "sess_T2" }, agentId: "cfg_tui2", configId: "cfg_tui2" }),
    ],
    runs: [
      {
        ...snapshot().runs[0],
        panes: [
          pane(),
          tuiPane(),
          resultPane(),
          tuiPane({
            id: "pane_tui_b",
            sessionId: "sess_T2",
            route: { ...tuiRoute, sessionId: "sess_T2" },
            agentId: "cfg_tui2",
          }),
        ],
      },
    ],
    leases: [lease({ sessionId: "sess_T2" })],
  });

  // 持有 pane_tui_b 的租约，却把输入发往 pane_tui：另一个窗格的租约不能授权。
  assert.deepEqual(
    rejection(() =>
      assertBackendCommand(
        command({
          type: "terminal.input",
          payload: { sessionId: "sess_T1", data: "ls\r" },
        }),
        { snapshot: current, leases: current.leases },
      ),
    ),
    { code: "ERR_TAKEOVER_REQUIRED", path: "payload.sessionId" },
  );

  // 输入发往自己持有租约的那个会话：放行。
  const accepted = assertBackendCommand(
    command({
      type: "terminal.input",
      payload: { sessionId: "sess_T2", data: "ls\r" },
    }),
    { snapshot: current, leases: current.leases },
  );
  assert.equal(accepted.payload.sessionId, "sess_T2");
});

test("terminal_resize_and_takeover_follow_the_same_ownership_rules", () => {
  const current = snapshot();

  // 调整尺寸同样要写向终端会话，同样需要本会话的接管租约。
  assert.deepEqual(
    rejection(() =>
      assertBackendCommand(
        command({ type: "terminal.resize", payload: { sessionId: "sess_T1", columns: 100, rows: 30 } }),
        { snapshot: current, leases: [] },
      ),
    ),
    { code: "ERR_TAKEOVER_REQUIRED", path: "payload.sessionId" },
  );

  const resized = assertBackendCommand(
    command({ type: "terminal.resize", payload: { sessionId: "sess_T1", columns: 100, rows: 30 } }),
    { snapshot: current, leases: [lease()] },
  );
  assert.equal(resized.payload.columns, 100);

  // 申请接管只要求目标是一个真实终端会话，不要求事先持有租约。
  const takeover = assertBackendCommand(
    command({ type: "terminal.takeover", payload: { sessionId: "sess_T1" } }),
    { snapshot: current, leases: [] },
  );
  assert.equal(takeover.type, "terminal.takeover");

  // 结构化会话没有屏幕可接管。
  assert.deepEqual(
    rejection(() =>
      assertBackendCommand(
        command({ type: "terminal.takeover", payload: { sessionId: "sess_A" } }),
        { snapshot: current, leases: [] },
      ),
    ),
    { code: "ERR_PANE_OWNERSHIP", path: "payload.sessionId" },
  );
});

test("route_completeness_and_request_ref_binding", () => {
  // 路由六个字段缺一不可；缺 attemptId 就无法绑定到原调用。
  const { attemptId: _omitted, ...withoutAttempt } = route;
  assert.deepEqual(
    rejection(() => assertRouteComplete(withoutAttempt)),
    { code: "ERR_REQUIRED_FIELD", path: "route.attemptId" },
  );
  assert.deepEqual(
    rejection(() => assertRouteComplete({ ...route, runId: "" })),
    { code: "ERR_REQUIRED_FIELD", path: "route.runId" },
  );
  // revision 为 0、负数或非整数都无效。
  assert.equal(rejection(() => assertRouteComplete({ ...route, revision: 0 })).code, "ERR_RANGE");
  assert.equal(rejection(() => assertRouteComplete({ ...route, revision: 1.5 })).code, "ERR_TYPE");
  assert.equal(rejection(() => assertRouteComplete(null)).code, "ERR_TYPE");

  const complete = assertRouteComplete(route);
  assert.deepEqual(complete, route);

  // 请求引用必须与它所在的路由逐字段一致；错会话、错尝试的引用不能回到原调用。
  assert.deepEqual(
    rejection(() => assertRequestRefBinding(permitRef, { ...route, sessionId: "sess_B" }, 1)),
    { code: "ERR_REQUEST_SCOPE", path: "requestRef.sessionId" },
  );
  assert.equal(
    rejection(() => assertRequestRefBinding(permitRef, { ...route, attemptId: "att_2" }, 1)).code,
    "ERR_REQUEST_SCOPE",
  );
  // 请求属于别的项目：不能借本项目的路由投递。
  assert.equal(
    rejection(() => assertRequestRefBinding(permitRef, { ...route, projectId: "proj_2" }, 1)).code,
    "ERR_REQUEST_SCOPE",
  );

  // 连接代次由命令显式携带，必须等于请求引用里的代次：重连后的旧请求失效。
  const bound = assertRequestRefBinding(permitRef, route, 1);
  assert.equal(bound.nativeId, "7");
  // 命令给出的代次与引用里的不一致：出错的是引用自带的那个值。
  assert.deepEqual(
    rejection(() => assertRequestRefBinding(permitRef, route, 0)),
    { code: "ERR_CONNECTION_EPOCH", path: "requestRef.connectionEpoch" },
  );
  // 命令根本没带代次：出错的是命令的那一侧。
  assert.deepEqual(
    rejection(() => assertRequestRefBinding(permitRef, route, undefined)),
    { code: "ERR_REQUIRED_FIELD", path: "connectionEpoch" },
  );
});

test("request_commands_bind_to_the_pending_request_and_the_live_epoch", () => {
  const current = snapshot({
    sessions: [session({ connectionEpoch: 3 }), resultSession()],
    pendingRequests: [
      { request: { ...permitRef, connectionEpoch: 3 }, paneId: "pane_lead", title: "run tests", command: "npm test", scope: null },
      { request: { ...askRef, connectionEpoch: 3 }, paneId: "pane_lead", title: "which file?", command: null, scope: null },
    ],
  });
  const live = { connectionEpoch: 3 };
  const decide = (overrides) =>
    assertBackendCommand(
      command({ type: "request.approve", payload: { request: { ...permitRef, ...live }, connectionEpoch: 3 }, ...overrides }),
      { snapshot: current },
    );

  const approved = decide({});
  assert.equal(approved.type, "request.approve");
  assert.equal(approved.payload.request.connectionEpoch, 3);

  // 请求引用是旧连接代次的：重连后旧请求不得复活。命令自带的代次是对的，
  // 出错的是引用里的代次，所以拒绝落在 payload.request.connectionEpoch。
  assert.deepEqual(
    rejection(() => decide({ payload: { request: { ...permitRef, connectionEpoch: 1 }, connectionEpoch: 3 } })),
    { code: "ERR_CONNECTION_EPOCH", path: "payload.request.connectionEpoch" },
  );

  // 命令携带的代次与请求引用不一致。
  assert.deepEqual(
    rejection(() => decide({ payload: { request: { ...permitRef, ...live }, connectionEpoch: 1 } })),
    { code: "ERR_CONNECTION_EPOCH", path: "payload.connectionEpoch" },
  );

  // 拒绝与回答同样绑定。
  assert.equal(assertBackendCommand(command({ type: "request.deny", payload: { request: { ...permitRef, ...live }, connectionEpoch: 3 } }), { snapshot: current }).type, "request.deny");
  assert.equal(assertBackendCommand(command({ type: "request.answer", payload: { request: { ...askRef, ...live }, connectionEpoch: 3, text: "src/index.ts" } }), { snapshot: current }).type, "request.answer");

  // 回答必须带非空文本。
  assert.deepEqual(
    rejection(() => decide({ type: "request.answer", payload: { request: { ...askRef, ...live }, connectionEpoch: 3, text: "" } })),
    { code: "ERR_REQUIRED_FIELD", path: "payload.text" },
  );
});

test("pane_ownership_validator_distinguishes_the_three_sources", () => {
  const current = snapshot();

  // 普通消息可以进入结构化窗格。
  assert.deepEqual(assertPaneOwnership("sess_A", "member.send", current), {
    paneId: "pane_lead",
    source: "structured",
  });
  // 终端输入只能进入来源为 terminal 的窗格。
  assert.deepEqual(assertPaneOwnership("sess_T1", "terminal.input", current), {
    paneId: "pane_tui",
    source: "terminal",
  });
  assert.deepEqual(assertPaneOwnership("sess_T1", "terminal.resize", current).paneId, "pane_tui");
  assert.deepEqual(assertPaneOwnership("sess_T1", "terminal.takeover", current).paneId, "pane_tui");

  // 结构化窗格不提供终端输入。
  assert.deepEqual(
    rejection(() => assertPaneOwnership("sess_A", "terminal.input", current)),
    { code: "ERR_PANE_OWNERSHIP", path: "payload.sessionId" },
  );
  // 终端窗格与结果型窗格没有结构化消息通道。
  for (const sessionId of ["sess_T1", "sess_R1"]) {
    assert.deepEqual(
      rejection(() => assertPaneOwnership(sessionId, "member.send", current)),
      { code: "ERR_PANE_OWNERSHIP", path: "payload.sessionId" },
    );
  }
  // 结果型窗格不提供终端输入。
  assert.equal(
    rejection(() => assertPaneOwnership("sess_R1", "terminal.input", current)).code,
    "ERR_PANE_OWNERSHIP",
  );

  // 未登记的会话不属于任何窗格。
  assert.deepEqual(
    rejection(() => assertPaneOwnership("sess_ghost", "member.send", current)),
    { code: "ERR_UNKNOWN_SESSION", path: "payload.sessionId" },
  );

  // 同一个会话被两个窗格声明：归属有歧义，拒绝而不是挑一个。
  const ambiguous = {
    ...current,
    runs: [{ ...current.runs[0], panes: [pane(), pane({ id: "pane_dup" })] }],
  };
  assert.deepEqual(
    rejection(() => assertPaneOwnership("sess_A", "member.send", ambiguous)),
    { code: "ERR_PANE_OWNERSHIP", path: "payload.sessionId" },
  );
});

test("terminal_takeover_ownership_validator", () => {
  const tui = terminalSession();

  // 同一客户端、同一会话的活跃租约放行。
  assert.deepEqual(
    assertTerminalTakeoverOwnership("sess_T1", "client_alice", [lease()], [tui]),
    { sessionId: "sess_T1", owner: "client_alice" },
  );

  // 另一个会话的租约不授权本会话。
  assert.deepEqual(
    rejection(() => assertTerminalTakeoverOwnership("sess_T1", "client_alice", [lease({ sessionId: "sess_T2" })], [tui])),
    { code: "ERR_TAKEOVER_REQUIRED", path: "payload.sessionId" },
  );

  // 只有终端会话才能被接管。
  assert.deepEqual(
    rejection(() => assertTerminalTakeoverOwnership("sess_A", "client_alice", [lease({ sessionId: "sess_A" })], [])),
    { code: "ERR_UNKNOWN_SESSION", path: "payload.sessionId" },
  );
});

test("member_send_requires_the_pane_to_accept_input", () => {
  const current = snapshot();

  // 成员输入默认关闭：没有先 member.input.enable 就不能发消息。
  // member.* 的 payload 以完整路由定位会话，所以拒绝落在 payload.route.sessionId。
  const disabled = rejection(() =>
    assertBackendCommand(
      command({ payload: { route: { ...structuredRoute }, connectionEpoch: 1, text: "hello" } }),
      { snapshot: current },
    ),
  );
  assert.deepEqual(disabled, { code: "ERR_MEMBER_INPUT_DISABLED", path: "payload.route.sessionId" });

  // 窗格已开启输入：放行。
  const enabled = {
    ...current,
    runs: [{ ...current.runs[0], panes: [paneWith({ inputEnabled: true }), tuiPane(), resultPane()] }],
    sessions: [session({ inputEnabled: true }), tuiSession(), resultSession()],
  };
  assert.equal(
    assertBackendCommand(
      command({ payload: { route: { ...structuredRoute }, connectionEpoch: 1, text: "hello" } }),
      { snapshot: enabled },
    ).type,
    "member.send",
  );

  // 空消息没有意义，拒绝在到达 Agent 之前。
  assert.deepEqual(
    rejection(() =>
      assertBackendCommand(
        command({ payload: { route: { ...structuredRoute }, connectionEpoch: 1, text: "" } }),
        { snapshot: enabled },
      ),
    ),
    { code: "ERR_REQUIRED_FIELD", path: "payload.text" },
  );
});

test("member_commands_bind_the_full_route_and_the_live_epoch", () => {
  const current = snapshot();

  // 普通消息指向别的运行：窗格按完整路由归属，不能只比对 sessionId。
  const otherRun = rejection(() =>
    assertBackendCommand(
      command({ payload: { route: { ...structuredRoute, runId: "run_other" }, connectionEpoch: 1, text: "hello" } }),
      { snapshot: current, leases: [] },
    ),
  );
  assert.equal(otherRun.code, "ERR_PANE_OWNERSHIP");

  // 命令携带的连接代次落后于会话：旧连接上的命令不得生效。
  const inputEnabled = {
    ...current,
    runs: [{ ...current.runs[0], panes: [paneWith({ inputEnabled: true }), tuiPane(), resultPane()] }],
    sessions: [session({ inputEnabled: true }), tuiSession(), resultSession()],
  };
  const staleEpoch = rejection(() =>
    assertBackendCommand(
      command({ payload: { route: { ...structuredRoute }, connectionEpoch: 0, text: "hello" } }),
      { snapshot: inputEnabled },
    ),
  );
  assert.deepEqual(staleEpoch, { code: "ERR_CONNECTION_EPOCH", path: "payload.connectionEpoch" });
});

test("revoke_and_input_toggle_are_management_actions_independent_of_pane_source", () => {
  const current = snapshot();

  // 撤权针对终端窗格：终端窗格没有结构化消息通道，但停止与撤权与来源无关。
  const revoked = assertBackendCommand(
    command({
      type: "member.revoke",
      payload: { route: { ...tuiRoute }, connectionEpoch: 1 },
    }),
    { snapshot: current },
  );
  assert.equal(revoked.type, "member.revoke");
  assert.equal(revoked.payload.route.sessionId, "sess_T1");

  // 结果型窗格同样可以被撤权。
  assert.equal(
    assertBackendCommand(
      command({ type: "member.revoke", payload: { route: { ...resultRoute }, connectionEpoch: 1 } }),
      { snapshot: current },
    ).type,
    "member.revoke",
  );

  // 开启输入必须明确给出 enabled；缺失不能被当成 false。
  assert.deepEqual(
    rejection(() =>
      assertBackendCommand(
        command({ type: "member.input.enable", payload: { route: { ...structuredRoute }, connectionEpoch: 1 } }),
        { snapshot: current },
      ),
    ),
    { code: "ERR_REQUIRED_FIELD", path: "payload.enabled" },
  );

  const enabled = assertBackendCommand(
    command({
      type: "member.input.enable",
      payload: { route: { ...structuredRoute }, connectionEpoch: 1, enabled: true },
    }),
    { snapshot: current },
  );
  assert.equal(enabled.payload.enabled, true);

  // 撤权同样绑定当前连接代次：旧连接上的撤权命令不得生效。
  assert.deepEqual(
    rejection(() =>
      assertBackendCommand(
        command({ type: "member.revoke", payload: { route: { ...tuiRoute }, connectionEpoch: 0 } }),
        { snapshot: current },
      ),
    ),
    { code: "ERR_CONNECTION_EPOCH", path: "payload.connectionEpoch" },
  );
});

test("command_envelope_edge_cases", () => {
  const current = snapshot();
  // 取消运行的命令：payload 只需指出一个真实存在的运行。
  const base = (overrides) =>
    command({ type: "run.cancel", payload: { runId: "run_1" }, ...overrides });

  // 空 commandId 无法去重。
  assert.deepEqual(
    rejection(() => assertBackendCommand(base({ commandId: "" }), { snapshot: current })),
    { code: "ERR_REQUIRED_FIELD", path: "commandId" },
  );
  // 未知命令名：前端不能靠自造命令名绕过检查。
  assert.deepEqual(
    rejection(() => assertBackendCommand(base({ type: "agent.delete" }), { snapshot: current })),
    { code: "ERR_COMMAND_TYPE", path: "type" },
  );
  // 命令属于别的项目。
  assert.deepEqual(
    rejection(() => assertBackendCommand(base({ projectId: "proj_other" }), { snapshot: current })),
    { code: "ERR_PROJECT_MISMATCH", path: "projectId" },
  );
  // 缺少 payload、payload 不是对象。
  assert.equal(
    rejection(() =>
      assertBackendCommand(
        { commandId: "cmd_1", type: "run.cancel", projectId: "proj_1", expectedRevision: 7 },
        { snapshot: current },
      ),
    ).code,
    "ERR_REQUIRED_FIELD",
  );
  assert.equal(
    rejection(() => assertBackendCommand(base({ payload: "x" }), { snapshot: current })).code,
    "ERR_TYPE",
  );
  // 负数 revision。
  assert.equal(
    rejection(() => assertBackendCommand(base({ expectedRevision: -1 }), { snapshot: current })).code,
    "ERR_RANGE",
  );
  // 命令引用了快照里不存在的运行。
  assert.deepEqual(
    rejection(() => assertBackendCommand(base({ payload: { runId: "run_ghost" } }), { snapshot: current })),
    { code: "ERR_UNKNOWN_RUN", path: "payload.runId" },
  );
});

test("snapshot_is_renderable_without_storage_or_a_process_handle", () => {
  const valid = assertBackendSnapshot(snapshot());

  // 快照能整体按 JSON 往返：不含进程句柄、数据库连接或函数。
  const roundTrip = JSON.parse(JSON.stringify(valid));
  assert.deepEqual(roundTrip, snapshot());
  assert.equal(valid.revision, 7);
  assert.equal(valid.runs[0].panes.map((pane) => pane.source).join(","), "structured,terminal,result-only");

  const walk = (value, path) => {
    if (value === null) return;
    if (Array.isArray(value)) {
      value.forEach((child, index) => walk(child, `${path}[${index}]`));
      return;
    }
    if (typeof value === "object") {
      for (const [key, child] of Object.entries(value)) walk(child, `${path}.${key}`);
      return;
    }
    assert.ok(
      ["string", "number", "boolean"].includes(typeof value),
      `${path} carries a non-serializable value of type ${typeof value}`,
    );
  };
  walk(valid, "$");
});

test("snapshot_rejects_inconsistent_ownership", () => {
  // 窗格的 source 与它所属会话的 source 不一致。用 paneWith 让窗格自身
  // （能力、终端状态）是自洽的，只有它与会话的关系出错。
  const mismatchedSource = rejection(() =>
    assertBackendSnapshot({
      ...snapshot(),
      runs: [{ ...snapshot().runs[0], panes: [paneWith({ source: "terminal" }), tuiPane(), resultPane()] }],
    }),
  );
  assert.deepEqual(mismatchedSource, { code: "ERR_PANE_OWNERSHIP", path: "runs[0].panes[0].source" });

  // 窗格的 sessionId 与它自己的路由不一致。
  const mismatchedRoute = rejection(() =>
    assertBackendSnapshot({
      ...snapshot(),
      runs: [{ ...snapshot().runs[0], panes: [pane({ sessionId: "sess_X" }), tuiPane(), resultPane()] }],
    }),
  );
  assert.deepEqual(mismatchedRoute, { code: "ERR_PANE_OWNERSHIP", path: "runs[0].panes[0].sessionId" });

  // 窗格引用了快照里不存在的会话。
  const danglingSession = rejection(() =>
    assertBackendSnapshot({
      ...snapshot(),
      sessions: [tuiSession()],
    }),
  );
  assert.equal(danglingSession.code, "ERR_UNKNOWN_SESSION");

  // 终端窗格没有对应的终端会话。
  const noTerminal = rejection(() =>
    assertBackendSnapshot({ ...snapshot(), terminals: [] }),
  );
  assert.equal(noTerminal.code, "ERR_UNKNOWN_SESSION");

  // 终端会话指向的窗格不是终端来源。
  const terminalWithoutPane = rejection(() =>
    assertBackendSnapshot({
      ...snapshot(),
      runs: [{ ...snapshot().runs[0], panes: [pane(), resultPane()] }],
    }),
  );
  assert.equal(terminalWithoutPane.code, "ERR_PANE_OWNERSHIP");
});

test("snapshot_edge_cases", () => {
  const broken = (overrides) => rejection(() => assertBackendSnapshot({ ...snapshot(), ...overrides }));

  // 契约版本不匹配：前端必须拒绝不匹配的后端。
  assert.deepEqual(broken({ contractVersion: 2 }), { code: "ERR_CONTRACT_VERSION", path: "contractVersion" });
  // 修订号必须是非负整数。
  assert.equal(broken({ revision: -1 }).code, "ERR_RANGE");
  assert.equal(broken({ revision: 1.5 }).code, "ERR_TYPE");
  // 缺少必需字段。
  assert.deepEqual(broken({ projectId: undefined }), { code: "ERR_REQUIRED_FIELD", path: "projectId" });
  assert.equal(broken({ runs: "nope" }).code, "ERR_TYPE");
  assert.equal(broken({ generatedAt: "yesterday" }).code, "ERR_TIME");
  // 未知来源值。
  const badSource = rejection(() =>
    assertBackendSnapshot({
      ...snapshot(),
      runs: [{ ...snapshot().runs[0], panes: [pane({ source: "screen" }), tuiPane(), resultPane()] }],
    }),
  );
  assert.deepEqual(badSource, { code: "ERR_PANE_SOURCE", path: "runs[0].panes[0].source" });
  // 负数审计计数。
  assert.equal(broken({ audit: { denials: -1, decisions: 0, stops: 0 } }).code, "ERR_RANGE");
});

test("capabilities_follow_one_backend_rule_and_cannot_be_overclaimed", () => {
  // 结果型窗格只能观察、停止、撤权：没有消息通道，也没有请求通道。
  assert.deepEqual(capabilitiesFor("result-only", true), ["observe", "stop", "revoke"]);
  // 结构化窗格在输入关闭时不能发消息，但请求的决定不依赖输入开关。
  assert.deepEqual(capabilitiesFor("structured", false), ["observe", "stop", "revoke", "answer", "approve", "deny"]);
  assert.deepEqual(capabilitiesFor("structured", true), ["observe", "stop", "revoke", "answer", "approve", "deny", "send"]);
  // 终端窗格可以申请接管；输入权来自租约，不在这里授予。
  assert.deepEqual(capabilitiesFor("terminal", false), ["observe", "stop", "revoke", "takeover"]);

  // 快照不能声明规则之外的能力：结构化窗格声称可以接管终端。
  const overclaimed = rejection(() =>
    assertBackendSnapshot({
      ...snapshot(),
      runs: [{
        ...snapshot().runs[0],
        panes: [{ ...pane(), capabilities: [...pane().capabilities, "takeover"] }, tuiPane(), resultPane()],
      }],
    }),
  );
  assert.deepEqual(overclaimed, { code: "ERR_PANE_CAPABILITY", path: "runs[0].panes[0].capabilities" });

  // 输入关闭的结构化窗格声称可以发消息。
  const sendWhileDisabled = rejection(() =>
    assertBackendSnapshot({
      ...snapshot(),
      runs: [{
        ...snapshot().runs[0],
        panes: [{ ...pane(), capabilities: [...pane().capabilities, "send"] }, tuiPane(), resultPane()],
      }],
    }),
  );
  assert.deepEqual(sendWhileDisabled, { code: "ERR_PANE_CAPABILITY", path: "runs[0].panes[0].capabilities" });
});

test("event_carries_source_metadata_and_never_synthesises_a_request_from_a_terminal", () => {
  const base = {
    eventId: "evt_1",
    channel: { kind: "attempt", route: { ...structuredRoute } },
    seq: 13,
    time: now(),
    origin: "member",
    kind: "message",
    source: "structured",
    payload: { text: "hi" },
  };

  // 三种来源都能在事件上表达。
  for (const source of ["structured", "result-only", "terminal"]) {
    assert.equal(assertBackendEvent({ ...base, source }).source, source);
  }

  // 来源缺失或取值未知：事件无法被归到正确的窗格，拒绝。
  const { source: _omitted, ...withoutSource } = base;
  assert.deepEqual(rejection(() => assertBackendEvent(withoutSource)), { code: "ERR_REQUIRED_FIELD", path: "source" });
  assert.deepEqual(rejection(() => assertBackendEvent({ ...base, source: "screen" })), { code: "ERR_PANE_SOURCE", path: "source" });

  // 终端事件不得携带结构化请求引用：画面文字不能伪装成许可。
  const synthesised = rejection(() =>
    assertBackendEvent({
      ...base,
      source: "terminal",
      kind: "permission.request",
      payload: { requestRef: permitRef },
    }),
  );
  assert.equal(synthesised.code, "ERR_PANE_SOURCE");

  // 后端自身的状态变化也走同一条事件流，来源标为 backend。
  const backendEvent = assertBackendEvent({
    ...base,
    channel: { kind: "project", projectId: "proj_1" },
    source: "backend",
    origin: "scheduler",
    kind: "run.status",
    payload: { runId: "run_1", status: "running" },
  });
  assert.equal(backendEvent.source, "backend");

  // 结构化事件沿用 PublicEvent 的信封规则：请求引用必须重复所在路由。
  const crossed = rejection(() =>
    assertBackendEvent({
      ...base,
      kind: "permission.request",
      payload: { requestRef: { ...permitRef, sessionId: "sess_B" } },
    }),
  );
  assert.equal(crossed.code, "ERR_REQUEST_SCOPE");
});

test("event_requires_a_known_kind_origin_and_route", () => {
  const base = {
    eventId: "evt_1",
    channel: { kind: "attempt", route: { ...structuredRoute } },
    seq: 13,
    time: now(),
    origin: "member",
    kind: "message",
    source: "structured",
    payload: {},
  };

  assert.equal(rejection(() => assertBackendEvent({ ...base, seq: -1 })).code, "ERR_RANGE");
  assert.equal(rejection(() => assertBackendEvent({ ...base, time: "not-a-time" })).code, "ERR_TIME");
  assert.equal(rejection(() => assertBackendEvent({ ...base, origin: "terminal" })).code, "ERR_ORIGIN");
  // 来源为 structured 的项目级事件是合法的（任务图确认等），不强制带路由。
  assert.equal(
    assertBackendEvent({ ...base, channel: { kind: "project", projectId: "proj_1" }, origin: "user", kind: "task.confirmed" }).seq,
    13,
  );
});
