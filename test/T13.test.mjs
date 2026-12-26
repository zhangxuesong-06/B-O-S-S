import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { makeRequestRef } from "../dist/messaging/ask-user.js";
import { requestKey } from "../dist/core/validate.js";
import { lineWidth } from "../dist/ui/text-width.js";
import { FrontendClient } from "../dist/frontend/client.js";
import { pickPendingRequest, startRun } from "../dist/frontend/cli-shell.js";
import { assertCommandRoutable as clientCommandCheck } from "../dist/frontend/contracts.js";
import {
  createTerminalPane,
  reduceTerminalPane,
  renderTerminalPane,
  terminalCommands,
} from "../dist/frontend/terminal-pane.js";
import { computeLayout } from "../dist/ui/layout.js";
import { findApproval, listApprovals, managementCommands } from "../dist/ui/management.js";
import {
  buildNodeRelationships,
  buildRelationships,
  renderRelationships,
} from "../dist/ui/relationships.js";
import {
  applyBackendEvent,
  createViewState,
  handleUiAction,
  reduceView,
  renderView,
  viewFromSnapshot,
} from "../dist/ui/transcript.js";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const route = (attemptId, sessionId, nodeId) => ({
  projectId: "proj_1",
  runId: "run_1",
  revision: 1,
  nodeId,
  attemptId,
  sessionId,
});

const pane = (id, role, status = "running") => ({
  id,
  role,
  product: "fixture",
  nodeId: role,
  status,
  entries: [],
  lastProgressAt: null,
  pendingApprovals: [],
  inputEnabled: false,
  canSend: true,
  scrollOffset: 0,
  search: "",
  expanded: false,
});

test("scroll_does_not_type", () => {
  const refA = makeRequestRef(route("att_A", "sess_A", "spec"), "ask", 1, "7");
  const refB = makeRequestRef(route("att_B", "sess_B", "cases"), "permit", 2, "7");

  let view = createViewState([pane("pane_A", "spec"), pane("pane_B", "cases")]);
  view = reduceView(view, {
    type: "message",
    paneId: "pane_A",
    text: "开始约定 CSV 格式",
    time: "10:00",
  });
  view = reduceView(view, {
    type: "permission.request",
    paneId: "pane_A",
    requestRef: refA,
    title: "要保留末尾换行吗？",
    time: "10:01",
  });
  view = reduceView(view, {
    type: "message",
    paneId: "pane_B",
    text: "正在写回归用例",
    time: "10:02",
  });
  view = reduceView(view, {
    type: "permission.request",
    paneId: "pane_B",
    requestRef: refB,
    title: "运行语法检查",
    command: "node --check test/csv.test.cjs",
    scope: "C:/work",
    time: "10:03",
  });

  const beforeHeartbeat = view.panes.find(
    (candidate) => candidate.id === "pane_A",
  ).lastProgressAt;
  view = reduceView(view, {
    type: "heartbeat",
    paneId: "pane_A",
    time: "10:04",
  });
  const heartbeatAdvancedProgress =
    view.panes.find((candidate) => candidate.id === "pane_A")
      .lastProgressAt !== beforeHeartbeat;
  assert.equal(heartbeatAdvancedProgress, false);

  // 滚动、搜索、展开三次都只改本地视图，不产生任何成员输入。
  const browsingCommands = [
    handleUiAction(view, { type: "scroll", paneId: "pane_A", delta: 3 }),
    handleUiAction(view, { type: "search", paneId: "pane_A", query: "CSV" }),
    handleUiAction(view, { type: "expand", paneId: "pane_A" }),
  ].flat();
  const inputBytesFromBrowsing = browsingCommands.filter(
    (command) =>
      command.kind === "send-member" || command.kind === "send-decision",
  ).length;
  assert.equal(inputBytesFromBrowsing, 0);

  // 焦点切到 B 后批准 A 的请求，仍必须绑定 A 的原 RequestRef。
  const focused = reduceView(view, { type: "focus", paneId: "pane_B" });
  const approveCommands = handleUiAction(focused, {
    type: "approve",
    requestRef: refA,
  });
  const decisionCommand = approveCommands.find(
    (command) => command.kind === "send-decision",
  );
  const approvalTarget =
    decisionCommand &&
    requestKey(decisionCommand.request) === requestKey(refA)
      ? "original-request"
      : "wrong-target";
  assert.equal(approvalTarget, "original-request");

  // 成员输入默认关闭；浏览动作不会打开输入框。
  const hiddenInput = handleUiAction(view, {
    type: "sendMember",
    paneId: "pane_A",
    text: "不应该发出",
  });
  assert.equal(hiddenInput.length, 0);
  const toggle = handleUiAction(view, {
    type: "toggleMemberInput",
    paneId: "pane_A",
  });
  assert.equal(toggle[0].kind, "set-member-input");
  const enabledView = reduceView(view, {
    type: "memberInput",
    paneId: "pane_A",
    enabled: true,
  });
  const send = handleUiAction(enabledView, {
    type: "sendMember",
    paneId: "pane_A",
    text: "只发普通补充",
  });
  assert.equal(send[0].kind, "send-member");

  // 窄窗仍能切回原会话；窗格数不因宽度丢失。
  const narrowFrame = renderView(view, { columns: 40, rows: 12 });
  assert.equal(narrowFrame.panes.length, 2);
  const narrowBack = handleUiAction(narrowFrame ? view : view, {
    type: "focusPane",
    paneId: "pane_A",
  }).some((command) => command.kind === "focus-pane" && command.paneId === "pane_A");
  assert.equal(narrowBack, true);
  assert.deepEqual(computeLayout(["a", "b"], { columns: 41, rows: 12 }), [
    { paneId: "a", x: 0, y: 1, width: 20, height: 8 },
    { paneId: "b", x: 20, y: 1, width: 21, height: 8 },
  ]);

  assert.equal(listApprovals(view).length, 2);
  const relationships = buildRelationships(
    {
      edges: [{ from: "spec", to: "cases", kind: "depends_on" }],
    },
    view,
  );
  assert.equal(relationships[0].jumpPaneId, "pane_A");

  const actual = {
    inputBytesFromBrowsing,
    approvalTarget,
    heartbeatAdvancedProgress,
  };
  assert.deepEqual(actual, {
    inputBytesFromBrowsing: 0,
    approvalTarget: "original-request",
    heartbeatAdvancedProgress: false,
  });
  console.log(
    resultLine(
      "scroll_does_not_type",
      {
        inputBytesFromBrowsing: 0,
        approvalTarget: "original-request",
        heartbeatAdvancedProgress: false,
      },
      actual,
      {
        panes: view.panes.length,
        pendingApprovals: listApprovals(view).length,
        narrowPanes: narrowFrame.panes.length,
        frameLines: narrowFrame.lines.length,
      },
    ),
  );
});

test("host_denial_shown_as_attributable_entry", () => {
  // 宿主拒绝要在对应成员窗格里显示成可归属条目，
  // 不能混成成员失败，也不能推进进展时间。
  const base = createViewState([
    {
      id: "pane-b",
      role: "test-author",
      product: "OpenCode",
      nodeId: "cases",
      status: "running",
      entries: [],
      lastProgressAt: "2026-01-01T00:00:00.000Z",
      pendingApprovals: [],
      inputEnabled: false,
      canSend: false,
      scrollOffset: 0,
      search: "",
      expanded: false,
    },
  ]);
  const denied = reduceView(base, {
    type: "scope.denied",
    paneId: "pane-b",
    nativeId: "call_7",
    operation: "write",
    target: "src/export/x.ts",
    reason: "write target is outside this attempt's writable scope",
    repeated: false,
    time: "2026-01-01T00:01:00.000Z",
  });
  const repeated = reduceView(denied, {
    type: "scope.denied",
    paneId: "pane-b",
    nativeId: "call_7",
    operation: "write",
    target: "src/export/x.ts",
    reason: "write target is outside this attempt's writable scope",
    repeated: true,
    time: "2026-01-01T00:02:00.000Z",
  });
  const pane = repeated.panes[0];
  const actual = {
    entries: pane.entries.length,
    kinds: pane.entries.map((entry) => entry.kind),
    sources: pane.entries.map((entry) => entry.source),
    firstText: pane.entries[0]?.text ?? "",
    repeatedMarked: pane.entries[1]?.text.includes("重复上报") === true,
    progressAdvanced: pane.lastProgressAt !== "2026-01-01T00:00:00.000Z",
    status: pane.status,
  };
  assert.deepEqual(actual, {
    entries: 2,
    kinds: ["denial", "denial"],
    sources: ["host:call_7", "host:call_7"],
    firstText:
      "宿主拒绝 write src/export/x.ts · write target is outside this attempt's writable scope",
    repeatedMarked: true,
    progressAdvanced: false,
    status: "running",
  });
  console.log(
    resultLine("host_denial_shown_as_attributable_entry", actual, actual),
  );
});
// ---- 前端客户端、后端契约与终端窗格（前后端架构 Task 6 / Task 8 前端侧） ----

const requestRef = (over = {}) => ({
  projectId: "proj_1",
  runId: "run_1",
  revision: 1,
  nodeId: "implement",
  attemptId: "att_impl_1",
  sessionId: "sess_impl",
  kind: "permit",
  connectionEpoch: 1,
  nativeId: "7",
  ...over,
});

const runHeader = (over = {}) => ({
  runId: "run_1",
  graphId: "tg_1",
  revision: 1,
  status: "running",
  workspace: "D:\\work",
  lead: { agentId: "cand_dsh", product: "DeepSeek Harness", model: null },
  member: { agentId: "cand_opencode", product: "OpenCode", model: "magpie/m" },
  unresolvedRequests: 0,
  mode: "live",
  ...over,
});

const paneSnapshot = (over = {}) => ({
  paneId: "pane_implement",
  runId: "run_1",
  nodeId: "implement",
  attemptId: "att_impl_1",
  sessionId: "sess_impl",
  agentId: "cand_opencode",
  role: "implementation",
  product: "OpenCode",
  source: "structured",
  status: "running",
  attach: "detached",
  capabilities: ["observe", "approve", "answer", "stop", "revoke", "retry"],
  inputEnabled: false,
  entries: [
    { id: "e1", kind: "message", text: "开始写导出", time: "10:00", source: "member", progress: true },
  ],
  pendingApprovals: [],
  lastProgressAt: "10:00",
  screen: null,
  manualTakeover: false,
  operator: null,
  ...over,
});

const snapshotFixture = (over = {}) => ({
  contractVersion: 1,
  revision: 3,
  lastSeq: 5,
  project: { projectId: "proj_1", root: "D:\\work", dataDir: "C:\\data\\proj_1" },
  agents: {
    member: {
      agentId: "cand_opencode",
      product: "OpenCode",
      version: "2.3.0",
      model: "magpie/m",
      executable: "C:\\opencode.exe",
    },
    lead: {
      agentId: "cand_dsh",
      product: "DeepSeek Harness",
      version: "1.0",
      model: null,
      executable: "C:\\dsh.exe",
    },
  },
  graph: {
    graphId: "tg_1",
    revision: 1,
    objective: "导出 CSV",
    state: "confirmed",
    hash: "abc",
    nodes: [
      { nodeId: "spec", title: "分析", role: "analysis", readScopes: ["."], writeScopes: [] },
      { nodeId: "implement", title: "实现", role: "implementation", readScopes: ["src/"], writeScopes: ["src/export/"] },
      { nodeId: "cases", title: "用例", role: "test-author", readScopes: ["src/"], writeScopes: ["tests/"] },
    ],
    edges: [
      { from: "spec", to: "implement", kind: "depends_on" },
      { from: "spec", to: "cases", kind: "depends_on" },
      { from: "implement", to: "cases", kind: "provides" },
    ],
  },
  run: runHeader(),
  nodes: [
    { nodeId: "spec", title: "分析", role: "analysis", status: "completed", dependsOn: [], attemptIds: ["att_spec_1"], artifactIds: [], paneIds: ["pane_spec"], writeScopes: [], readScopes: ["."] },
    { nodeId: "implement", title: "实现", role: "implementation", status: "running", dependsOn: ["spec"], attemptIds: ["att_impl_1"], artifactIds: ["art_1"], paneIds: ["pane_implement"], writeScopes: ["src/export/"], readScopes: ["src/"] },
    { nodeId: "cases", title: "用例", role: "test-author", status: "pending", dependsOn: ["spec"], attemptIds: [], artifactIds: [], paneIds: [], writeScopes: ["tests/"], readScopes: ["src/"] },
  ],
  panes: [paneSnapshot()],
  requests: [],
  artifacts: [
    { artifactId: "art_1", nodeId: "implement", attemptId: "att_impl_1", path: "src/export/a.ts", sha256: "deadbeef", verified: true },
  ],
  delivery: {
    status: "pending",
    pending: 1,
    deletions: 0,
    detail: "等待用户批准后写回",
    items: [{ path: "src/export/a.ts", status: "ready", mode: "replace" }],
  },
  audit: { denials: 0, decisions: 0, stops: 0 },
  ...over,
});

const backendEvent = (seq, kind, payload, over = {}) => ({
  eventId: `evt_${seq}`,
  seq,
  time: `2026-12-08T10:${String(seq).padStart(2, "0")}:00.000Z`,
  origin: "member",
  source: "structured",
  kind,
  payload,
  ...over,
});

/** 记录型传输：快照可替换、事件可排队、命令全部记下来。 */
const fakeTransport = (snapshot, events = []) => {
  const calls = { execute: [], subscribe: [], snapshots: [] };
  let current = null;
  let open;
  const opened = new Promise((resolve) => {
    open = resolve;
  });
  let receiptFor = () => ({ status: "completed" });
  const transport = {
    calls,
    snapshots: [snapshot],
    setReceipt(fn) {
      receiptFor = fn;
    },
    /** 事件闸门：没放行之前订阅停在初始事件上，测试可以先观察初始状态。 */
    deliver() {
      open();
    },
    push(event) {
      const sub = current;
      if (!sub || sub.closed) return;
      if (sub.waiting) {
        const resolve = sub.waiting;
        sub.waiting = null;
        resolve({ value: structuredClone(event), done: false });
      } else {
        sub.queue.push(event);
      }
    },
    async snapshot(runId) {
      calls.snapshots.push(runId);
      const next = transport.snapshots.length > 1 ? transport.snapshots.shift() : transport.snapshots[0];
      return structuredClone(next);
    },
    subscribe(afterSeq) {
      calls.subscribe.push(afterSeq);
      // 真实后端按 afterSeq 补齐：每次订阅都从这里之后的事件重放。
      const sub = {
        queue: events.filter((event) => event.seq > afterSeq).map((event) => structuredClone(event)),
        waiting: null,
        closed: false,
      };
      current = sub;
      const closeSub = () => {
        sub.closed = true;
        if (sub.waiting) {
          const resolve = sub.waiting;
          sub.waiting = null;
          resolve({ value: undefined, done: true });
        }
      };
      return {
        [Symbol.asyncIterator]() {
          return {
            async next() {
              await opened;
              if (sub.queue.length > 0) return { value: sub.queue.shift(), done: false };
              if (sub.closed) return { value: undefined, done: true };
              return new Promise((resolve) => {
                sub.waiting = resolve;
              });
            },
            return() {
              closeSub();
              return Promise.resolve({ value: undefined, done: true });
            },
          };
        },
      };
    },
    async execute(command) {
      calls.execute.push(structuredClone(command));
      return {
        commandId: command.commandId,
        type: command.type,
        acceptedAt: "2026-12-08T10:00:00.000Z",
        completedAt: "2026-12-08T10:00:01.000Z",
        detail: null,
        ...receiptFor(command),
      };
    },
    close() {
      if (current) current.closed = true;
      if (current && current.waiting) {
        const resolve = current.waiting;
        current.waiting = null;
        resolve({ value: undefined, done: true });
      }
      open();
    },
  };
  return transport;
};

test("find_approval_requires_the_full_route", () => {
  // 同一原生编号、同一会话标识，但属于不同运行：必须按完整路由区分。
  const refA = requestRef({ runId: "run_A", attemptId: "att_A", sessionId: "sess_same" });
  const refB = requestRef({ runId: "run_B", attemptId: "att_B", sessionId: "sess_same" });
  const view = createViewState(
    [
      { ...pane("pane_A", "spec"), pendingApprovals: [{ ref: refA, title: "A" }] },
      { ...pane("pane_B", "cases"), pendingApprovals: [{ ref: refB, title: "B" }] },
    ],
    runHeader(),
  );
  const found = findApproval(view, refB);
  assert.equal(found?.paneId, "pane_B");
  assert.equal(found?.request.runId, "run_B");
  assert.equal(
    findApproval(view, requestRef({ runId: "run_C", attemptId: "att_C", sessionId: "sess_same" })),
    null,
  );
});

test("management_commands_carry_the_original_request_ref", () => {
  const ask = requestRef({ kind: "ask", nodeId: "spec", attemptId: "att_spec_1", sessionId: "sess_spec" });
  const permit = requestRef({ kind: "permit" });
  const view = createViewState(
    [
      { ...pane("pane_spec", "spec"), runId: "run_1", attemptId: "att_spec_1", pendingApprovals: [{ ref: ask, title: "要保留末尾换行吗？" }] },
      { ...pane("pane_impl", "implementation"), runId: "run_1", attemptId: "att_impl_1", pendingApprovals: [{ ref: permit, title: "写入 src/export/a.ts", command: "edit src/export/a.ts" }] },
    ],
    runHeader({ status: "awaiting_user", unresolvedRequests: 2 }),
  );

  assert.deepEqual(managementCommands(view, { type: "answer", requestRef: ask, text: "保留末尾换行" }), [
    { type: "request.answer", runId: "run_1", request: ask, text: "保留末尾换行" },
  ]);
  assert.deepEqual(managementCommands(view, { type: "approve", requestRef: permit }), [
    { type: "request.approve", runId: "run_1", request: permit },
  ]);
  assert.deepEqual(managementCommands(view, { type: "reject", requestRef: permit }), [
    { type: "request.deny", runId: "run_1", request: permit },
  ]);

  // 同原生编号、不同会话：不得路由到任何窗格。
  const impostor = requestRef({ kind: "permit", sessionId: "sess_other", attemptId: "att_other" });
  assert.deepEqual(managementCommands(view, { type: "approve", requestRef: impostor }), []);
  // 澄清不能用批准/拒绝代替，许可不能用回答代替。
  assert.deepEqual(managementCommands(view, { type: "approve", requestRef: ask }), []);
  assert.deepEqual(managementCommands(view, { type: "answer", requestRef: permit, text: "x" }), []);

  // 副作用命令带完整路由；缺少路由的窗格不产生命令。
  const route = { runId: "run_1", nodeId: "implementation", attemptId: "att_impl_1", paneId: "pane_impl" };
  assert.deepEqual(managementCommands(view, { type: "stop", paneId: "pane_impl" }), [{ type: "attempt.stop", ...route }]);
  assert.deepEqual(managementCommands(view, { type: "revoke", paneId: "pane_impl" }), [{ type: "member.revoke", ...route }]);
  assert.deepEqual(managementCommands(view, { type: "retry", paneId: "pane_impl" }), [{ type: "attempt.retry", ...route }]);
  assert.deepEqual(managementCommands(view, { type: "stop", paneId: "pane_spec" }), [
    { type: "attempt.stop", runId: "run_1", nodeId: "spec", attemptId: "att_spec_1", paneId: "pane_spec" },
  ]);
  assert.deepEqual(managementCommands(view, { type: "stop", paneId: "pane_missing" }), []);
  assert.deepEqual(managementCommands(view, { type: "stop", paneId: "pane_A" }), []);

  // 浏览动作永远不产生命令。
  for (const action of [
    { type: "scroll", paneId: "pane_impl", delta: 1 },
    { type: "search", paneId: "pane_impl", query: "CSV" },
    { type: "expand", paneId: "pane_impl" },
    { type: "focusPane", paneId: "pane_impl" },
  ]) {
    assert.deepEqual(managementCommands(view, action), []);
  }
});

test("blank_text_never_becomes_a_command", () => {
  // 空白回答与空白补充不产生命令：它们在管理区就该被拦下，
  // 而不是生成命令后到命令出口才抛错（那样调用方拿到的会是异常）。
  const ask = requestRef({ kind: "ask", nodeId: "spec", attemptId: "att_spec_1", sessionId: "sess_spec" });
  const view = createViewState(
    [
      {
        ...pane("pane_spec", "spec"),
        runId: "run_1",
        attemptId: "att_spec_1",
        capabilities: ["observe", "answer", "send"],
        inputEnabled: true,
        pendingApprovals: [{ ref: ask, title: "要保留末尾换行吗？" }],
      },
    ],
    runHeader({ status: "awaiting_user", unresolvedRequests: 1 }),
  );

  const actual = {
    emptyAnswer: managementCommands(view, { type: "answer", requestRef: ask, text: "" }),
    blankAnswer: managementCommands(view, { type: "answer", requestRef: ask, text: "   " }),
    emptySend: managementCommands(view, { type: "sendMember", paneId: "pane_spec", text: "" }),
    blankSend: managementCommands(view, { type: "sendMember", paneId: "pane_spec", text: "   " }),
    // 有内容的回答与补充照常产生命令。
    realAnswer: managementCommands(view, { type: "answer", requestRef: ask, text: "保留" }),
    realSend: managementCommands(view, { type: "sendMember", paneId: "pane_spec", text: "补充" }),
  };
  assert.deepEqual(actual, {
    emptyAnswer: [],
    blankAnswer: [],
    emptySend: [],
    blankSend: [],
    realAnswer: [{ type: "request.answer", runId: "run_1", request: ask, text: "保留" }],
    realSend: [
      {
        type: "member.send",
        runId: "run_1",
        nodeId: "spec",
        attemptId: "att_spec_1",
        paneId: "pane_spec",
        text: "补充",
      },
    ],
  });
});

test("frontend_client_subscribes_from_snapshot_and_dedupes", async () => {
  const snapshot = snapshotFixture({ lastSeq: 5 });
  const permit = requestRef();
  const toolEntry = { id: "e2", kind: "tool", text: "读取 src/export/a.ts", time: "10:06", source: "member", progress: true };
  const events = [
    backendEvent(6, "pane.entry", { paneId: "pane_implement", entry: toolEntry }),
    // 同一 eventId 重复投递：必须去重。
    backendEvent(6, "pane.entry", { paneId: "pane_implement", entry: toolEntry }),
    backendEvent(7, "request.created", {
      paneId: "pane_implement",
      requestRef: permit,
      text: "写入 src/export/a.ts",
      command: "edit src/export/a.ts",
      scope: "D:\\work",
    }),
    backendEvent(
      8,
      "scope.denied",
      {
        paneId: "pane_implement",
        nativeId: "call_9",
        operation: "write",
        target: "src/other.ts",
        reason: "outside the node's write scope",
        repeated: false,
      },
      { origin: "host" },
    ),
    backendEvent(9, "run.status", { status: "awaiting_user" }, { origin: "scheduler", source: "backend" }),
    // 路由不完整的请求事件：计入 rejected，不进管理区，也不挡住后面的序号。
    backendEvent(10, "request.created", { paneId: "pane_implement", requestRef: requestRef({ nativeId: "" }), text: "坏请求" }),
    backendEvent(11, "run.finished", { runId: "run_1", status: "completed" }, { origin: "scheduler", source: "backend" }),
  ];
  const transport = fakeTransport(snapshot, events);
  const client = new FrontendClient(transport);

  const opened = await client.open();
  assert.equal(opened.lastSeq, 5);
  assert.deepEqual(transport.calls.subscribe, [5]);
  transport.deliver();
  // 以“运行已结束”为准：坏事件（序号 10）被拒后不计数，事件数不是稳定的等待条件。
  await client.waitFor(() => client.finished !== null);

  const view = client.view;
  const pane = view.panes[0];
  const actual = {
    entries: pane.entries.map((entry) => entry.text),
    lastKind: pane.entries.at(-1).kind,
    pending: listApprovals(view).length,
    runStatus: view.run.status,
    // 运行结束不清空管理区：请求只有被决定或过期才离开。
    unresolved: view.run.unresolvedRequests,
    viewLastSeq: view.lastSeq,
    finished: client.finished?.runId,
    duplicates: client.stats.duplicates,
    rejected: client.stats.rejected,
    commands: transport.calls.execute.length,
    source: pane.source,
  };
  assert.deepEqual(actual, {
    entries: [
      "开始写导出",
      "读取 src/export/a.ts",
      "宿主拒绝 write src/other.ts · outside the node's write scope",
    ],
    lastKind: "denial",
    pending: 1,
    runStatus: "completed",
    unresolved: 1,
    viewLastSeq: 11,
    finished: "run_1",
    duplicates: 1,
    rejected: 1,
    commands: 0,
    source: "structured",
  });
  await client.close();
});

test("browsing_and_subscribing_send_zero_commands", async () => {
  const transport = fakeTransport(snapshotFixture(), []);
  const client = new FrontendClient(transport);
  await client.open();

  client.browse({ type: "scroll", paneId: "pane_implement", delta: 2 });
  client.browse({ type: "search", paneId: "pane_implement", query: "导出" });
  client.browse({ type: "expand", paneId: "pane_implement" });
  client.browse({ type: "focusPane", paneId: "pane_implement" });
  const pane = client.view.panes[0];
  const afterBrowsing = {
    commands: transport.calls.execute.length,
    scrollOffset: pane.scrollOffset,
    search: pane.search,
    expanded: pane.expanded,
    inputEnabled: pane.inputEnabled,
  };
  assert.deepEqual(afterBrowsing, {
    commands: 0,
    scrollOffset: 2,
    search: "导出",
    expanded: true,
    inputEnabled: false,
  });

  // 成员输入默认关闭：直接发送不产生命令。
  const hidden = await client.act({ type: "sendMember", paneId: "pane_implement", text: "不应该发出" });
  assert.deepEqual(hidden, []);
  assert.equal(transport.calls.execute.length, 0);
  await client.close();
});

test("event_gap_forces_a_snapshot_reload", async () => {
  const first = snapshotFixture({ lastSeq: 5, revision: 3 });
  const reloaded = snapshotFixture({
    lastSeq: 8,
    revision: 4,
    // 快照是权威数据：序号 6 的消息已经包含在里面。
    panes: [
      paneSnapshot({
        entries: [
          { id: "e1", kind: "message", text: "开始写导出", time: "10:00", source: "member", progress: true },
          { id: "e2", kind: "message", text: "第一条", time: "10:06", source: "member", progress: true },
        ],
        lastProgressAt: "10:06",
      }),
      paneSnapshot({
        paneId: "pane_cases",
        nodeId: "cases",
        role: "test-author",
        source: "result-only",
        capabilities: ["observe"],
        entries: [],
        lastProgressAt: null,
      }),
    ],
  });
  const transport = fakeTransport(first, [
    backendEvent(6, "pane.entry", {
      paneId: "pane_implement",
      entry: { id: "e2", kind: "message", text: "第一条", time: "10:06", source: "member", progress: true },
    }),
    // 7、8 缺失：客户端不能把 9 直接接在 6 后面。
    backendEvent(9, "pane.status", { paneId: "pane_cases", status: "running" }),
  ]);
  transport.snapshots = [first, reloaded];
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();
  await client.waitFor(() => client.view.panes[1]?.status === "running");

  assert.equal(client.stats.reloads, 1);
  // 重连从新快照的序号开始，而不是从旧序号重放。
  assert.deepEqual(transport.calls.subscribe, [5, 8]);
  assert.equal(client.snapshot.revision, 4);
  assert.equal(client.view.panes.length, 2);
  assert.equal(client.view.panes[1].status, "running");
  assert.equal(client.view.panes[0].entries.at(-1).text, "第一条");
  await client.close();
});

test("duplicate_command_id_is_sent_once_and_rejection_keeps_the_view", async () => {
  const permit = requestRef();
  const snapshot = snapshotFixture({
    run: runHeader({ status: "awaiting_user", unresolvedRequests: 1 }),
    panes: [
      paneSnapshot({
        status: "awaiting_permission",
        pendingApprovals: [{ ref: permit, title: "写入 src/export/a.ts", command: "edit src/export/a.ts" }],
      }),
    ],
    requests: [
      {
        request: permit,
        paneId: "pane_implement",
        kind: "permit",
        text: "写入 src/export/a.ts",
        command: "edit src/export/a.ts",
        scope: null,
        status: "pending",
      },
    ],
  });
  const transport = fakeTransport(snapshot, []);
  transport.setReceipt(() => ({ status: "rejected", detail: "request is not pending" }));
  const client = new FrontendClient(transport);
  await client.open();

  const receipts = await client.act({ type: "approve", requestRef: permit });
  const again = await client.send({
    type: "request.approve",
    runId: "run_1",
    request: permit,
    commandId: receipts[0].commandId,
  });
  const actual = {
    executed: transport.calls.execute.length,
    status: receipts[0].status,
    sameReceipt: again.commandId === receipts[0].commandId,
    stillPending: listApprovals(client.view).length,
    routedRequest:
      requestKey(transport.calls.execute[0].payload.request) === requestKey(permit),
    envelope: {
      keys: Object.keys(transport.calls.execute[0]).sort(),
      type: transport.calls.execute[0].type,
      projectId: transport.calls.execute[0].projectId,
      sameCommandId: transport.calls.execute[0].commandId === receipts[0].commandId,
    },
  };
  assert.deepEqual(actual, {
    executed: 1,
    status: "rejected",
    sameReceipt: true,
    stillPending: 1,
    routedRequest: true,
    envelope: {
      keys: ["commandId", "payload", "projectId", "type"],
      type: "request.approve",
      projectId: "proj_1",
      sameCommandId: true,
    },
  });
  await client.close();
});

test("terminal_pane_requires_a_takeover_lease_for_input", () => {
  const terminal = paneSnapshot({
    paneId: "pane_term",
    nodeId: "cases",
    attemptId: "att_cases_1",
    sessionId: "sess_cases",
    role: "test-author",
    source: "terminal",
    attach: "observing",
    capabilities: ["observe", "takeover"],
    entries: [],
    lastProgressAt: null,
    screen: { columns: 40, rows: 3, lines: ["$ hello", "world", ""], alternateScreen: false },
  });

  let state = createTerminalPane(terminal);
  // 只读观察：任何输入都不产生命令。
  assert.deepEqual(terminalCommands(state, { type: "input", data: "ls\r" }), []);

  state = reduceTerminalPane(
    state,
    backendEvent(6, "terminal.takeover", { paneId: "pane_term", operator: "alice" }, { origin: "user", source: "terminal" }),
  );
  assert.deepEqual(terminalCommands(state, { type: "input", data: "ls\r" }), [
    { type: "terminal.input", runId: "run_1", paneId: "pane_term", operator: "alice", data: "ls\r" },
  ]);
  assert.deepEqual(terminalCommands(state, { type: "resize", columns: 80, rows: 10 }), [
    { type: "terminal.resize", runId: "run_1", paneId: "pane_term", columns: 80, rows: 10 },
  ]);

  state = reduceTerminalPane(
    state,
    backendEvent(7, "terminal.released", { paneId: "pane_term" }, { origin: "user", source: "terminal" }),
  );
  assert.deepEqual(terminalCommands(state, { type: "input", data: "ls\r" }), []);
  assert.deepEqual(terminalCommands(state, { type: "detach" }), [
    { type: "terminal.detach", runId: "run_1", paneId: "pane_term" },
  ]);
  // 租约释放后回到只读观察；只有断开连接才变成未连接。
  assert.equal(state.attach, "observing");
  assert.equal(state.operator, null);
  const detached = reduceTerminalPane(state, backendEvent(8, "terminal.detached", { paneId: "pane_term" }));
  assert.equal(detached.attach, "detached");
  // 其他窗格的事件不影响本窗格。
  const untouched = reduceTerminalPane(state, backendEvent(9, "terminal.takeover", { paneId: "pane_other", operator: "bob" }));
  assert.equal(untouched.attach, "observing");

  // 无法解析的终端提示只显示人工接管状态，不伪造结构化请求。
  const manual = createTerminalPane({ ...terminal, manualTakeover: true });
  const lines = renderTerminalPane(manual, { columns: 40, rows: 6 });
  const view = createViewState([{ ...pane("pane_term", "test-author"), source: "terminal", attach: "observing", manualTakeover: true }]);
  const actual = {
    // 接管提示必须看得见：窄窗格里状态行放不下时，正文首行给出同一条提示。
    banner: lines.some((line) => line.includes("人工接管")),
    showsScreen: lines.some((line) => line.includes("$ hello")),
    // 按显示宽度裁：任何一行都不许超出窗格列数（宽字符占 2 列）。
    widest: Math.max(...lines.map((line) => lineWidth(line))),
    inputBlocked: terminalCommands(manual, { type: "input", data: "y" }),
    synthesizedRequests: listApprovals(view).length,
  };
  assert.deepEqual(actual, {
    banner: true,
    showsScreen: true,
    widest: 40,
    inputBlocked: [],
    synthesizedRequests: 0,
  });
});

test("view_renders_header_identity_and_capability_limits", () => {
  const terminal = paneSnapshot({
    paneId: "pane_term",
    nodeId: "cases",
    attemptId: "att_cases_1",
    sessionId: "sess_cases",
    role: "test-author",
    source: "terminal",
    attach: "observing",
    capabilities: ["observe", "takeover"],
    entries: [],
    lastProgressAt: null,
    screen: { columns: 40, rows: 3, lines: ["$ hello", "world", ""], alternateScreen: false },
  });
  const resultOnly = paneSnapshot({
    paneId: "pane_spec",
    nodeId: "spec",
    attemptId: "att_spec_1",
    sessionId: "sess_spec",
    role: "analysis",
    source: "result-only",
    capabilities: ["observe"],
    entries: [],
    lastProgressAt: null,
  });
  const view = viewFromSnapshot(
    snapshotFixture({
      run: runHeader({ status: "awaiting_user", unresolvedRequests: 1 }),
      panes: [paneSnapshot(), resultOnly, { ...terminal, manualTakeover: true }],
    }),
  );
  const frame = renderView(view, { columns: 160, rows: 24 });
  const text = frame.lines.join("\n");
  const narrow = renderView(view, { columns: 40, rows: 12 });
  const legacy = renderView(createViewState([pane("pane_A", "spec")]), { columns: 40, rows: 12 });
  const legacyText = legacy.lines.join("\n");

  const actual = {
    headerRun: frame.lines[0].includes("run_1") && frame.lines[0].includes("awaiting_user"),
    headerPending: frame.lines[0].includes("未决请求 1"),
    headerWorkspace: frame.lines[1].includes("D:\\work"),
    headerLead: frame.lines[1].includes("DeepSeek Harness"),
    headerMember: frame.lines[1].includes("OpenCode") && frame.lines[1].includes("magpie/m"),
    sources: ["结构化", "仅结果", "终端"].every((label) => text.includes(label)),
    identity: ["run run_1", "node implement", "attempt att_impl_1", "agent cand_opencode"].every((id) => text.includes(id)),
    terminalObserve: text.includes("只读观察"),
    terminalScreen: text.includes("$ hello"),
    manualNotice: text.includes("未生成结构化请求"),
    structuredEntry: text.includes("开始写导出"),
    narrowKeepsPanes: narrow.panes.length,
    legacyUnknownIdentity: legacyText.includes("未知"),
    legacyHeader: legacy.lines[0].startsWith("B-O-S-S  panes=1"),
  };
  assert.deepEqual(actual, {
    headerRun: true,
    headerPending: true,
    headerWorkspace: true,
    headerLead: true,
    headerMember: true,
    sources: true,
    identity: true,
    terminalObserve: true,
    terminalScreen: true,
    manualNotice: true,
    structuredEntry: true,
    narrowKeepsPanes: 3,
    legacyUnknownIdentity: true,
    legacyHeader: true,
  });
});

test("relationships_show_lead_members_dependencies_attempts_and_artifacts", () => {
  const snapshot = snapshotFixture();
  const nodes = buildNodeRelationships(snapshot);
  const implement = nodes.find((node) => node.nodeId === "implement");
  const text = renderRelationships(snapshot).join("\n");
  const actual = {
    dependsOn: implement.dependsOn,
    attemptIds: implement.attemptIds,
    artifactIds: implement.artifactIds,
    mentionsLead: text.includes("DeepSeek Harness"),
    mentionsMember: text.includes("OpenCode"),
    mentionsEdge: text.includes("spec") && text.includes("implement") && text.includes("等待上游"),
    mentionsAttempt: text.includes("att_impl_1"),
    mentionsArtifact: text.includes("src/export/a.ts"),
  };
  assert.deepEqual(actual, {
    dependsOn: ["spec"],
    attemptIds: ["att_impl_1"],
    artifactIds: ["art_1"],
    mentionsLead: true,
    mentionsMember: true,
    mentionsEdge: true,
    mentionsAttempt: true,
    mentionsArtifact: true,
  });
});

test("expired_request_leaves_the_management_area", () => {
  const permit = requestRef();
  let view = createViewState(
    [{ ...pane("pane_impl", "implementation"), pendingApprovals: [{ ref: permit, title: "写入" }] }],
    runHeader({ status: "awaiting_user", unresolvedRequests: 1 }),
  );
  view = reduceView(view, {
    type: "request.expired",
    paneId: "pane_impl",
    requestRef: permit,
    reason: "连接已断开",
    time: "10:10",
  });
  const paneView = view.panes[0];
  assert.deepEqual(
    {
      pending: listApprovals(view).length,
      entry: paneView.entries.at(-1).text,
      source: paneView.entries.at(-1).source,
      status: paneView.status,
    },
    { pending: 0, entry: "请求已过期：连接已断开", source: "host", status: "running" },
  );
});

test("terminal_takeover_is_explicit_and_capability_gated", () => {
  const terminal = paneSnapshot({
    paneId: "pane_term",
    nodeId: "cases",
    attemptId: "att_cases_1",
    sessionId: "sess_cases",
    role: "test-author",
    source: "terminal",
    attach: "observing",
    capabilities: ["observe", "takeover"],
    entries: [],
    lastProgressAt: null,
    screen: { columns: 40, rows: 3, lines: ["$ hello", "world", ""], alternateScreen: false },
  });
  const observing = createTerminalPane(terminal);
  const held = reduceTerminalPane(
    observing,
    backendEvent(6, "terminal.takeover", { paneId: "pane_term", operator: "alice" }, { origin: "user", source: "terminal" }),
  );
  const detached = reduceTerminalPane(observing, backendEvent(7, "terminal.detached", { paneId: "pane_term" }));
  const observeOnly = createTerminalPane({ ...terminal, capabilities: ["observe"] });

  const actual = {
    requestTakeover: terminalCommands(observing, { type: "takeover", operator: "alice" }),
    takeoverWithoutOperator: terminalCommands(observing, { type: "takeover", operator: "" }),
    release: terminalCommands(held, { type: "release" }),
    secondTakeover: terminalCommands(held, { type: "takeover", operator: "bob" }),
    attach: terminalCommands(detached, { type: "attach" }),
    takeoverWhileDetached: terminalCommands(detached, { type: "takeover", operator: "alice" }),
    detachWhileDetached: terminalCommands(detached, { type: "detach" }),
    observeOnlyTakeover: terminalCommands(observeOnly, { type: "takeover", operator: "alice" }),
    browsing: terminalCommands(held, { type: "scroll", delta: 1 }),
    anonymousLeaseIgnored: reduceTerminalPane(
      observing,
      backendEvent(8, "terminal.takeover", { paneId: "pane_term" }, { origin: "user", source: "terminal" }),
    ).attach,
    releasedIdentity: [held.attach, held.operator],
  };
  assert.deepEqual(actual, {
    requestTakeover: [{ type: "terminal.takeover", runId: "run_1", paneId: "pane_term", operator: "alice" }],
    takeoverWithoutOperator: [],
    release: [{ type: "terminal.release", runId: "run_1", paneId: "pane_term", operator: "alice" }],
    secondTakeover: [],
    attach: [{ type: "terminal.attach", runId: "run_1", paneId: "pane_term" }],
    takeoverWhileDetached: [],
    detachWhileDetached: [],
    observeOnlyTakeover: [],
    browsing: [],
    anonymousLeaseIgnored: "observing",
    releasedIdentity: ["taken-over", "alice"],
  });
});

test("transport_failure_is_reported_as_unknown", async () => {
  const transport = fakeTransport(snapshotFixture(), []);
  transport.execute = async () => {
    throw new Error("pipe closed");
  };
  const client = new FrontendClient(transport);
  await client.open();

  const receipt = await client.send({ type: "delivery.approve", runId: "run_1" });
  assert.deepEqual(
    { type: receipt.type, status: receipt.status, detail: receipt.detail, completedAt: receipt.completedAt },
    { type: "delivery.approve", status: "unknown", detail: "pipe closed", completedAt: null },
  );
  await client.close();
});

test("client_rejects_a_snapshot_it_cannot_trust", async () => {
  // 契约版本不一致：拒绝连接。
  const wrongVersion = new FrontendClient(fakeTransport(snapshotFixture({ contractVersion: 2 }), []));
  await assert.rejects(wrongVersion.open(), /contractVersion/);

  // 请求的会话不属于它声称的窗格：拒绝连接。
  const crossed = snapshotFixture({
    requests: [
      {
        request: requestRef({ sessionId: "sess_other" }),
        paneId: "pane_implement",
        kind: "permit",
        text: "写入",
        command: null,
        scope: null,
        status: "pending",
      },
    ],
  });
  const wrongOwner = new FrontendClient(fakeTransport(crossed, []));
  await assert.rejects(wrongOwner.open(), /does not match owning pane/);

  // 窗格缺少尝试标识：没有完整路由就不能显示成可控会话。
  const noAttempt = snapshotFixture({ panes: [paneSnapshot({ attemptId: "" })] });
  const incomplete = new FrontendClient(fakeTransport(noAttempt, []));
  await assert.rejects(incomplete.open(), /panes\[0\]\.attemptId/);

  // 健康的快照可以打开，且不会自行发出任何命令。
  const healthy = fakeTransport(snapshotFixture(), []);
  const client = new FrontendClient(healthy);
  await client.open();
  assert.equal(healthy.calls.execute.length, 0);
  await client.close();
});

test("capability_limits_gate_commands", () => {
  const permit = requestRef();
  const observeOnly = createViewState(
    [
      {
        ...pane("pane_impl", "implementation"),
        runId: "run_1",
        attemptId: "att_impl_1",
        agentId: "cand_opencode",
        source: "result-only",
        capabilities: ["observe"],
        pendingApprovals: [{ ref: permit, title: "写入" }],
      },
    ],
    runHeader(),
  );
  const full = createViewState(
    [
      {
        ...pane("pane_impl", "implementation"),
        runId: "run_1",
        attemptId: "att_impl_1",
        agentId: "cand_opencode",
        source: "structured",
        capabilities: ["observe", "approve", "answer", "stop", "revoke", "retry", "send"],
        canSend: true,
      },
    ],
    runHeader(),
  );

  const actual = {
    observeOnlyApprove: managementCommands(observeOnly, { type: "approve", requestRef: permit }),
    observeOnlyStop: managementCommands(observeOnly, { type: "stop", paneId: "pane_impl" }),
    fullStop: managementCommands(full, { type: "stop", paneId: "pane_impl" }),
    sendWhileDisabled: managementCommands(full, { type: "sendMember", paneId: "pane_impl", text: "x" }),
    enableInput: managementCommands(full, { type: "toggleMemberInput", paneId: "pane_impl" }),
  };
  assert.deepEqual(actual, {
    observeOnlyApprove: [],
    observeOnlyStop: [],
    fullStop: [
      { type: "attempt.stop", runId: "run_1", nodeId: "implementation", attemptId: "att_impl_1", paneId: "pane_impl" },
    ],
    sendWhileDisabled: [],
    enableInput: [
      { type: "member.input.enable", runId: "run_1", nodeId: "implementation", attemptId: "att_impl_1", paneId: "pane_impl", enabled: true },
    ],
  });

  const enabled = reduceView(full, { type: "memberInput", paneId: "pane_impl", enabled: true });
  assert.deepEqual(managementCommands(enabled, { type: "sendMember", paneId: "pane_impl", text: "x" }), [
    { type: "member.send", runId: "run_1", nodeId: "implementation", attemptId: "att_impl_1", paneId: "pane_impl", text: "x" },
  ]);
  // 旧式窗格没有能力记录：仍按完整路由产生命令，由后端复核。
  const legacy = createViewState([
    { ...pane("pane_impl", "implementation"), runId: "run_1", attemptId: "att_impl_1" },
  ]);
  assert.equal(managementCommands(legacy, { type: "stop", paneId: "pane_impl" }).length, 1);

  // 路由不完整的命令在离开前端之前就被拦下。
  assert.throws(
    () => clientCommandCheck({ type: "attempt.stop", runId: "run_1", nodeId: "implementation", attemptId: "", paneId: "pane_impl" }),
    /attempt\.stop.*attemptId/,
  );
  assert.throws(
    () => clientCommandCheck({ type: "request.approve", runId: "run_1", request: requestRef({ nativeId: "" }) }),
    /request\.approve.*nativeId/,
  );
});

test("an_unknown_task_template_is_refused_before_it_leaves_the_frontend", () => {
  // 模板的权威列表在共享契约的 BackendPayloads["task.create"] 里。前端另有
  // 一份运行时数组用来拦未知模板——两者必须同时跟着契约走：类型从契约推，
  // 运行时数组也要与契约的三档一致，否则契约加了模板而前端仍拒。
  for (const template of ["single-edit", "literature", "change-and-verify"]) {
    clientCommandCheck({ type: "task.create", template, goal: "修正一个错字" });
  }
  assert.throws(
    () => clientCommandCheck({ type: "task.create", template: "no-such-template", goal: "x" }),
    /task\.create.*template/,
  );
});

test("client_routes_terminal_input_only_under_a_lease", async () => {
  const terminal = paneSnapshot({
    paneId: "pane_term",
    nodeId: "cases",
    attemptId: "att_cases_1",
    sessionId: "sess_cases",
    role: "test-author",
    source: "terminal",
    attach: "observing",
    capabilities: ["observe", "takeover"],
    entries: [],
    lastProgressAt: null,
    screen: { columns: 40, rows: 2, lines: ["$ ", ""], alternateScreen: false },
  });
  const transport = fakeTransport(snapshotFixture({ panes: [terminal] }), [
    backendEvent(6, "terminal.takeover", { paneId: "pane_term", operator: "alice" }, { origin: "user", source: "terminal" }),
    backendEvent(
      7,
      "pane.screen",
      { paneId: "pane_term", screen: { columns: 40, rows: 2, lines: ["$ ls", "a.txt"], alternateScreen: false } },
      { source: "terminal" },
    ),
  ]);
  const client = new FrontendClient(transport);
  await client.open();

  // 事件还没放行：此时只有快照里的只读观察状态。
  const before = await client.terminal("pane_term", { type: "input", data: "ls\r" });
  transport.deliver();
  await client.waitFor(() => client.stats.events === 2);
  const after = await client.terminal("pane_term", { type: "input", data: "ls\r" });
  const paneView = client.view.panes[0];
  const actual = {
    before: before.length,
    after: after.map((receipt) => receipt.type),
    executed: transport.calls.execute.length,
    operator: transport.calls.execute[0]?.payload.operator,
    screen: paneView.screen?.lines,
    attach: paneView.attach,
  };
  assert.deepEqual(actual, {
    before: 0,
    after: ["terminal.input"],
    executed: 1,
    operator: "alice",
    screen: ["$ ls", "a.txt"],
    attach: "taken-over",
  });
  await client.close();
});

test("terminal_commands_carry_the_client_identity_the_service_can_verify", async () => {
  // 契约要求终端命令的信封带 client，且 payload.operator 只能重复它：后端按
  // 信封核验身份，客户端自报的 operator 不作数（否则任何客户端都能冒名顶替
  // 租约持有者）。缺 client 会被 ERR_REQUIRED_FIELD 拒。
  const terminal = paneSnapshot({
    paneId: "pane_term",
    nodeId: "cases",
    attemptId: "att_cases_1",
    sessionId: "sess_cases",
    role: "test-author",
    source: "terminal",
    attach: "observing",
    capabilities: ["observe", "takeover"],
    entries: [],
    lastProgressAt: null,
    screen: { columns: 40, rows: 2, lines: ["$ ", ""], alternateScreen: false },
  });
  const transport = fakeTransport(snapshotFixture({ panes: [terminal] }), []);
  const client = new FrontendClient(transport, { client: "alice" });
  await client.open();

  // 接管：调用方给的 operator 必须与信封身份一致，否则不产生命令。
  const claimed = await client.terminal("pane_term", { type: "takeover", operator: "alice" });
  const impersonating = await client.terminal("pane_term", { type: "takeover", operator: "mallory" });
  const taken = transport.calls.execute[0];
  // 观察类命令同样带身份。窗格处于 observing，detach 合法（attach 只在
  // detached 时产生）。
  const detach = await client.terminal("pane_term", { type: "detach" });
  await client.close();

  assert.deepEqual(
    {
      claimed: claimed.map((receipt) => receipt.type),
      // 冒名不产生命令：一个客户端不能声称自己是别人。
      impersonating: impersonating.length,
      envelopeClient: taken?.client ?? null,
      payloadOperator: taken?.payload.operator ?? null,
      // 非终端命令不要求身份，但带上也无害。
      detachTypes: detach.map((receipt) => receipt.type),
      detachClient: transport.calls.execute[1]?.client ?? null,
    },
    {
      claimed: ["terminal.takeover"],
      impersonating: 0,
      envelopeClient: "alice",
      payloadOperator: "alice",
      detachTypes: ["terminal.detach"],
      detachClient: "alice",
    },
  );
});

test("request_events_keep_the_management_area_consistent", () => {
  const permit = requestRef();
  const ask = requestRef({ kind: "ask", nativeId: "9" });
  let view = viewFromSnapshot(snapshotFixture());
  const created = {
    eventId: "evt_6",
    seq: 6,
    time: "10:06",
    origin: "member",
    source: "structured",
    kind: "request.created",
    payload: {
      paneId: "pane_implement",
      requestRef: permit,
      text: "写入 src/export/a.ts",
      command: "edit src/export/a.ts",
      scope: null,
    },
  };
  const counts = () => ({
    pending: listApprovals(view).length,
    unresolved: view.run.unresolvedRequests,
  });

  // 同一请求被两条事件重复登记：管理区只出现一次，计数只加一次。
  view = applyBackendEvent(view, created);
  view = applyBackendEvent(view, { ...created, eventId: "evt_7", seq: 7 });
  const afterCreated = counts();

  view = applyBackendEvent(
    view,
    backendEvent(8, "request.decided", { paneId: "pane_implement", requestRef: permit, decision: "approve" }),
  );
  const afterDecided = counts();

  view = applyBackendEvent(
    view,
    backendEvent(9, "request.created", { paneId: "pane_implement", requestRef: ask, text: "要保留末尾换行吗？" }),
  );
  view = applyBackendEvent(
    view,
    backendEvent(10, "request.expired", { paneId: "pane_implement", requestRef: ask, reason: "连接已断开" }),
  );
  const afterExpired = counts();

  // 路由不完整的请求事件：视图原样返回，连本地修订号都不变。
  const incomplete = backendEvent(11, "request.created", {
    paneId: "pane_implement",
    requestRef: requestRef({ attemptId: "" }),
    text: "坏请求",
  });
  const unchanged = applyBackendEvent(view, incomplete) === view;
  // 旧字段名 payload.request 不再被读取：事件原样返回，不进管理区。
  const legacyField =
    applyBackendEvent(view, {
      ...created,
      eventId: "evt_legacy",
      seq: 99,
      payload: { paneId: "pane_implement", request: permit, text: "旧字段" },
    }) === view;

  // 后端在 run.status 里给出的未决数是权威值。
  view = applyBackendEvent(
    view,
    backendEvent(12, "run.status", { status: "completed", unresolvedRequests: 0 }, { origin: "scheduler", source: "backend" }),
  );
  const actual = {
    afterCreated,
    afterDecided,
    afterExpired,
    unchanged,
    legacyField,
    afterStatus: { ...counts(), status: view.run.status },
  };
  assert.deepEqual(actual, {
    afterCreated: { pending: 1, unresolved: 1 },
    afterDecided: { pending: 0, unresolved: 0 },
    afterExpired: { pending: 0, unresolved: 0 },
    unchanged: true,
    legacyField: true,
    afterStatus: { pending: 0, unresolved: 0, status: "completed" },
  });
});

test("event_dedupe_window_is_bounded", async () => {
  const events = Array.from({ length: 600 }, (_, index) =>
    backendEvent(index + 1, "pane.heartbeat", { paneId: "pane_implement" }),
  );
  const transport = fakeTransport(snapshotFixture({ lastSeq: 0 }), events);
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();
  await client.waitFor(() => client.stats.events === 600);

  // 最老的事件标识已被淘汰；重放它时由序号拦住，不会再次应用。
  transport.push(events[0]);
  await client.waitFor(() => client.stats.stale === 1);
  // 最新的事件仍在窗口内：按重复处理。
  transport.push(events[599]);
  await client.waitFor(() => client.stats.duplicates === 1);

  const actual = {
    events: client.stats.events,
    stale: client.stats.stale,
    duplicates: client.stats.duplicates,
    entries: client.view.panes[0].entries.length,
    lastSeq: client.view.lastSeq,
  };
  assert.deepEqual(actual, {
    events: 600,
    stale: 1,
    duplicates: 1,
    entries: 1,
    lastSeq: 600,
  });
  await client.close();
});

test("pane_entry_keeps_host_denial_kind", () => {
  const view = viewFromSnapshot(snapshotFixture());
  const denial = {
    id: "e9",
    kind: "denial",
    text: "宿主拒绝 write src/other.ts · outside the node's write scope",
    time: "10:09",
    source: "host:call_9",
    progress: false,
  };
  const next = applyBackendEvent(
    view,
    backendEvent(6, "pane.entry", { paneId: "pane_implement", entry: denial }, { origin: "host" }),
  );
  const entry = next.panes[0].entries.at(-1);
  assert.deepEqual(
    { kind: entry.kind, source: entry.source, id: entry.id, progress: entry.progress, status: next.panes[0].status },
    { kind: "denial", source: "host:call_9", id: "e9", progress: false, status: "running" },
  );
  // 没有来源的“拒绝”条目不能冒充宿主拒绝：原样返回，不进窗格。
  const unsigned = applyBackendEvent(
    view,
    backendEvent(7, "pane.entry", { paneId: "pane_implement", entry: { ...denial, source: undefined } }),
  );
  assert.equal(unsigned, view);
});

test("unowned_requests_stay_in_the_management_area", async () => {
  // Lead 转发或仅结果运行里的请求不属于任何窗格：仍然要能在管理区决定。
  const ask = requestRef({ kind: "ask", nodeId: "spec", attemptId: "att_spec_1", sessionId: "sess_spec", nativeId: "3" });
  const permit = requestRef();
  const snapshot = snapshotFixture({
    run: runHeader({ status: "awaiting_user", unresolvedRequests: 2 }),
    panes: [],
    requests: [
      { request: ask, paneId: null, kind: "ask", text: "要保留末尾换行吗？", command: null, scope: null, status: "pending" },
      { request: permit, paneId: null, kind: "permit", text: "运行一次语法检查", command: "node --check test/csv.test.cjs", scope: "C:/scripted", status: "pending" },
    ],
  });
  const transport = fakeTransport(snapshot, []);
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();
  const view = client.view;

  const answer = managementCommands(view, { type: "answer", requestRef: ask, text: "保留末尾换行" });
  const approve = managementCommands(view, { type: "approve", requestRef: permit });
  const wrongKind = managementCommands(view, { type: "approve", requestRef: ask });
  const impostor = managementCommands(view, { type: "approve", requestRef: requestRef({ attemptId: "att_other" }) });
  const receipts = await client.act({ type: "answer", requestRef: ask, text: "保留末尾换行" });

  transport.push(backendEvent(6, "request.decided", { paneId: "", requestRef: ask, decision: "answer" }));
  transport.push(backendEvent(7, "request.closed", { paneId: "", requestRef: permit, reason: "已由其他客户端处理" }, { origin: "host" }));
  await client.waitFor(() => client.stats.events === 2);

  assert.deepEqual(
    {
      panes: view.panes.length,
      paneIds: listApprovals(view).map((approval) => approval.paneId),
      answer,
      approve,
      wrongKind,
      impostor,
      receipts: receipts.map((receipt) => [receipt.type, receipt.status]),
      pendingAfter: listApprovals(client.view).length,
      unresolvedAfter: client.view.run.unresolvedRequests,
      commands: transport.calls.execute.length,
    },
    {
      panes: 0,
      paneIds: [null, null],
      answer: [{ type: "request.answer", runId: "run_1", request: ask, text: "保留末尾换行" }],
      approve: [{ type: "request.approve", runId: "run_1", request: permit }],
      wrongKind: [],
      impostor: [],
      receipts: [["request.answer", "completed"]],
      pendingAfter: 0,
      unresolvedAfter: 0,
      commands: 1,
    },
  );
  await client.close();
});

test("incomplete_pane_route_is_observe_only", async () => {
  // 路由不完整的窗格只能只读：可以显示，但不能产生任何副作用命令。
  const observeOnly = new FrontendClient(
    fakeTransport(
      snapshotFixture({
        panes: [paneSnapshot({ attemptId: "", sessionId: "", agentId: "", capabilities: ["observe"] })],
      }),
      [],
    ),
  );
  await observeOnly.open();
  assert.deepEqual(managementCommands(observeOnly.view, { type: "stop", paneId: "pane_implement" }), []);
  assert.deepEqual(managementCommands(observeOnly.view, { type: "revoke", paneId: "pane_implement" }), []);
  assert.equal(observeOnly.view.panes[0].attemptId, "");
  await observeOnly.close();

  // 声称可控却没有完整路由：拒绝打开。
  const controllable = new FrontendClient(
    fakeTransport(snapshotFixture({ panes: [paneSnapshot({ attemptId: "", capabilities: ["observe", "stop"] })] }), []),
  );
  await assert.rejects(controllable.open(), /panes\[0\]\.attemptId/);

  // 窗格里的请求不属于这个窗格的路由：拒绝打开。
  const crossed = snapshotFixture({
    panes: [paneSnapshot({ pendingApprovals: [{ ref: requestRef({ attemptId: "att_other" }), title: "写入" }] })],
  });
  await assert.rejects(new FrontendClient(fakeTransport(crossed, [])).open(), /panes\[0\]\.pendingApprovals\[0\]\.ref/);
});

test("snapshot_invalidation_reloads_and_resubscribes", async () => {
  const first = snapshotFixture({ lastSeq: 5, revision: 3 });
  const reloaded = snapshotFixture({
    lastSeq: 6,
    revision: 4,
    panes: [
      paneSnapshot(),
      paneSnapshot({
        paneId: "pane_cases",
        nodeId: "cases",
        attemptId: "att_cases_1",
        sessionId: "sess_cases",
        role: "test-author",
        entries: [],
        lastProgressAt: null,
      }),
    ],
  });
  const transport = fakeTransport(first, [
    backendEvent(6, "snapshot.invalidated", { runId: "run_1" }, { origin: "backend", source: "backend" }),
  ]);
  transport.snapshots = [first, reloaded];
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();
  await client.waitFor(() => client.stats.reloads === 1);
  transport.push(backendEvent(7, "pane.status", { paneId: "pane_cases", status: "running" }));
  await client.waitFor(() => client.view.panes[1]?.status === "running");

  assert.deepEqual(
    {
      subscribe: transport.calls.subscribe,
      revision: client.snapshot.revision,
      panes: client.view.panes.length,
      reloadFailures: client.stats.reloadFailures,
    },
    { subscribe: [5, 6], revision: 4, panes: 2, reloadFailures: 0 },
  );
  await client.close();
});

test("start_run_reports_started_then_final_through_receipts", async () => {
  const { startRun } = await import("../dist/frontend/cli-shell.js");
  const command = { type: "run.start", graphId: "tg_1", baseFrom: null };

  // (a) 完成回执：起始行来自 run.started 事件，结束状态来自回执。
  {
    const transport = fakeTransport(snapshotFixture(), [
      backendEvent(
        6,
        "run.started",
        { run: { runId: "run_2", graphId: "tg_1", revision: 1, status: "running", pendingRequests: [], createdAt: "2026-12-08T10:06:00.000Z" } },
        { origin: "scheduler", source: "backend" },
      ),
    ]);
    const inner = transport.execute.bind(transport);
    transport.execute = async (cmd) => {
      // 让订阅先把已排队的事件处理完，再回回执。
      await new Promise((resolve) => setTimeout(resolve, 20));
      return inner(cmd);
    };
    transport.setReceipt(() => ({
      status: "completed",
      result: { run: { runId: "run_2", graphId: "tg_1", revision: 1, daemonCount: 1, pendingRequests: [], status: "completed" } },
    }));
    const client = new FrontendClient(transport);
    await client.open();
    transport.deliver();
    const started = [];
    const outcome = await startRun(client, command, (run) => started.push(run));
    assert.deepEqual(
      {
        started: started.map((run) => [run.runId, run.status, run.createdAt]),
        runId: outcome.runId,
        status: outcome.status,
        executed: transport.calls.execute.length,
      },
      { started: [["run_2", "running", "2026-12-08T10:06:00.000Z"]], runId: "run_2", status: "completed", executed: 1 },
    );
    await client.close();
  }

  // (b) 正式后端：命令先被接受，结束状态随 run.finished 事件到达。
  {
    const transport = fakeTransport(snapshotFixture(), []);
    transport.setReceipt(() => ({ status: "accepted", completedAt: null }));
    const client = new FrontendClient(transport);
    await client.open();
    transport.deliver();
    const started = [];
    const pending = startRun(client, command, (run) => started.push(run.runId), 2_000);
    transport.push(
      backendEvent(6, "run.started", { run: { runId: "run_3", status: "running", pendingRequests: [] } }, { origin: "scheduler", source: "backend" }),
    );
    transport.push(backendEvent(7, "run.finished", { runId: "run_3", status: "blocked" }, { origin: "scheduler", source: "backend" }));
    const outcome = await pending;
    assert.deepEqual(
      { started, runId: outcome.runId, status: outcome.status },
      { started: ["run_3"], runId: "run_3", status: "blocked" },
    );
    await client.close();
  }

  // (c) 拒绝与未知：不产生起始行，直接报错。
  for (const [status, detail] of [
    ["rejected", "task graph must be confirmed before run"],
    ["unknown", "pipe closed"],
  ]) {
    const transport = fakeTransport(snapshotFixture(), []);
    transport.setReceipt(() => ({ status, detail }));
    const client = new FrontendClient(transport);
    await client.open();
    const started = [];
    await assert.rejects(
      startRun(client, command, (run) => started.push(run.runId)),
      new RegExp(detail),
    );
    assert.deepEqual(started, []);
    await client.close();
  }

  // (d) 同一个客户端连续启动两次：第二次的起始行与结束状态都必须来自新运行。
  {
    const transport = fakeTransport(snapshotFixture(), []);
    transport.setReceipt(() => ({ status: "accepted", completedAt: null }));
    const client = new FrontendClient(transport);
    await client.open();
    transport.deliver();
    const started = [];
    const startedEvent = (seq, runId) =>
      backendEvent(seq, "run.started", { run: { runId, status: "running", pendingRequests: [] } }, { origin: "scheduler", source: "backend" });
    const finishedEvent = (seq, runId, status) =>
      backendEvent(seq, "run.finished", { runId, status }, { origin: "scheduler", source: "backend" });

    const first = startRun(client, command, (run) => started.push(run.runId), 2_000);
    transport.push(startedEvent(6, "run_A"));
    transport.push(finishedEvent(7, "run_A", "completed"));
    const firstOutcome = await first;

    const second = startRun(client, command, (run) => started.push(run.runId), 2_000);
    transport.push(startedEvent(8, "run_B"));
    transport.push(finishedEvent(9, "run_B", "blocked"));
    const secondOutcome = await second;

    assert.deepEqual(
      {
        started,
        first: [firstOutcome.runId, firstOutcome.status],
        second: [secondOutcome.runId, secondOutcome.status],
      },
      { started: ["run_A", "run_B"], first: ["run_A", "completed"], second: ["run_B", "blocked"] },
    );
    await client.close();
  }
});

test("run_started_switches_the_view_to_the_new_run", () => {
  const permitB = requestRef({ runId: "run_2", attemptId: "att_2", sessionId: "sess_2", nativeId: "1" });
  const view = viewFromSnapshot(snapshotFixture());
  const switched = applyBackendEvent(
    view,
    backendEvent(
      6,
      "run.started",
      {
        run: {
          runId: "run_2",
          graphId: "tg_1",
          revision: 2,
          status: "running",
          pendingRequests: [{ request: permitB, text: "写入 b.ts", command: null }],
        },
      },
      { origin: "scheduler", source: "backend" },
    ),
  );
  // 同一事件重放：不重复登记请求，不重复计数。
  const replayed = applyBackendEvent(
    switched,
    backendEvent(
      7,
      "run.started",
      {
        run: {
          runId: "run_2",
          graphId: "tg_1",
          revision: 2,
          status: "running",
          pendingRequests: [{ request: permitB, text: "写入 b.ts", command: null }],
        },
      },
      { origin: "scheduler", source: "backend" },
    ),
  );
  const joined = applyBackendEvent(
    replayed,
    backendEvent(
      8,
      "pane.joined",
      {
        pane: paneSnapshot({
          paneId: "pane_2",
          runId: "run_2",
          nodeId: "cases",
          attemptId: "att_2",
          sessionId: "sess_2",
          agentId: "cand_opencode",
          role: "test-author",
          entries: [],
          lastProgressAt: null,
        }),
      },
      { origin: "scheduler", source: "backend" },
    ),
  );
  // 还没有运行的项目收到 run.started：建立头部，窗格为空。
  const fresh = applyBackendEvent(
    viewFromSnapshot(snapshotFixture({ run: null, panes: [], nodes: [], requests: [] })),
    backendEvent(6, "run.started", { run: { runId: "run_3", status: "running", pendingRequests: [] } }, { origin: "scheduler", source: "backend" }),
  );

  assert.deepEqual(
    {
      panesAfterStart: switched.panes.length,
      active: switched.activePaneId,
      header: [switched.run.runId, switched.run.graphId, switched.run.revision, switched.run.status, switched.run.unresolvedRequests],
      unowned: switched.unowned.map((approval) => approval.ref.runId),
      replayed: [replayed.unowned.length, replayed.run.unresolvedRequests],
      panesAfterJoin: joined.panes.map((pane) => [pane.id, pane.runId, pane.status]),
      approvals: listApprovals(joined).map((approval) => approval.paneId),
      fresh: [fresh.run.runId, fresh.run.status, fresh.panes.length],
    },
    {
      panesAfterStart: 0,
      active: "",
      header: ["run_2", "tg_1", 2, "running", 1],
      unowned: ["run_2"],
      replayed: [1, 1],
      panesAfterJoin: [["pane_2", "run_2", "running"]],
      approvals: [null],
      fresh: ["run_3", "running", 0],
    },
  );
});

test("goal_wizard_runs_everything_through_commands", async () => {
  const { runGoalWizard } = await import("../dist/cli/setup.js");
  const permit = requestRef();
  const delivered = snapshotFixture({
    run: runHeader({ runId: "run_new", status: "completed", unresolvedRequests: 0 }),
    panes: [],
    nodes: [],
    requests: [],
    delivery: {
      status: "pending",
      pending: 1,
      deletions: 0,
      detail: "等待用户批准后写回",
      items: [{ path: "a.ts", status: "ready", mode: "replace" }],
    },
  });
  const runOnce = async (autoApprove) => {
    const transport = fakeTransport(snapshotFixture(), []);
    transport.snapshots = [snapshotFixture(), delivered];
    const inner = transport.execute.bind(transport);
    transport.execute = async (envelope) => {
      if (envelope.type === "run.start") {
        // 运行中冒出一个许可请求；回执在它被处理之后才到。
        transport.push(
          backendEvent(6, "request.created", {
            paneId: "",
            requestRef: permit,
            text: "写入 a.ts",
            command: "edit a.ts",
            scope: null,
          }),
        );
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return inner(envelope);
    };
    transport.setReceipt((envelope) => {
      switch (envelope.type) {
        case "task.create":
          return { status: "completed", result: { task: { graphId: "tg_new", revision: 1, nodeCount: 1, state: "draft" } } };
        case "task.confirm":
          return { status: "completed", result: { plan: { graphId: "tg_new", revision: 1, hash: "h" } } };
        case "run.start":
          return { status: "completed", result: { run: { runId: "run_new", status: "completed", pendingRequests: [] } } };
        case "request.approve":
          return { status: "completed" };
        case "delivery.approve":
          return { status: "completed", result: { delivery: { status: "applied" } } };
        default:
          return { status: "rejected", detail: `unexpected ${envelope.type}` };
      }
    });
    const client = new FrontendClient(transport);
    await client.open();
    transport.deliver();
    const asked = [];
    const prompt = async (question, fallback) => {
      asked.push(question);
      // 交付提示现在是四项（全部就绪 / 勾选 / 暂不处理 / 拒绝），默认暂不处理。
      // 这条测的是"批准写回"路径，所以显式答 1。
      if (question.includes("写回方式")) return "1";
      return fallback === "n" ? "y" : "";
    };
    const log = console.log;
    console.log = () => {};
    try {
      await runGoalWizard(client, "修正一个错字", prompt, autoApprove, "single-edit");
    } finally {
      console.log = log;
    }
    const types = transport.calls.execute.map((envelope) => envelope.type);
    await client.close();
    return { types, asked: asked.length };
  };

  assert.deepEqual(
    { interactive: await runOnce(false), automatic: await runOnce(true) },
    {
      interactive: {
        types: ["task.create", "task.confirm", "run.start", "request.approve", "delivery.approve"],
        // 许可、是否重跑验收（默认不重跑）、写回方式：三问。
        asked: 3,
      },
      automatic: {
        types: ["task.create", "task.confirm", "run.start", "request.approve", "delivery.approve"],
        asked: 0,
      },
    },
  );
});

test("the_wizard_reads_the_real_service_receipt_shape", async () => {
  // 服务与过渡桥接的 task.create 回执都是嵌套的 { task: {...} }（服务的形状由
  // c308e9a 对齐）。这条钉住向导把同一个 graphId 与 revision 从创建一直传到
  // 确认——曾经向导读的是 result.task.graphId，而服务一度给扁平、回执里没有
  // task 这一层，向导会在发 task.confirm 之前退出。
  const { runGoalWizard } = await import("../dist/cli/setup.js");
  const permit = requestRef();
  const delivered = snapshotFixture({
    run: runHeader({ runId: "run_new", status: "completed", unresolvedRequests: 0 }),
    panes: [],
    nodes: [],
    requests: [],
    delivery: {
      status: "pending",
      pending: 1,
      deletions: 0,
      detail: "等待用户批准后写回",
      items: [{ path: "a.ts", status: "ready", mode: "replace" }],
    },
  });
  const transport = fakeTransport(snapshotFixture(), []);
  transport.snapshots = [snapshotFixture(), delivered];
  const inner = transport.execute.bind(transport);
  transport.execute = async (envelope) => {
    if (envelope.type === "run.start") {
      transport.push(
        backendEvent(6, "run.started", {
          run: { runId: "run_new", graphId: "tg_new", revision: 3, status: "running", pendingRequests: [] },
        }, { origin: "scheduler", source: "backend" }),
      );
      transport.push(
        backendEvent(7, "request.created", {
          paneId: "",
          requestRef: permit,
          text: "写入 a.ts",
          command: "edit a.ts",
          scope: null,
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      // 后台运行：回执只说"已启动"，结束状态随 run.finished 到达。
      transport.push(
        backendEvent(8, "run.finished", { runId: "run_new", status: "completed", reason: null }, { origin: "scheduler", source: "backend" }),
      );
    }
    return inner(envelope);
  };
  transport.setReceipt((envelope) => {
    switch (envelope.type) {
      case "task.create":
        // 服务与桥接现在都是 { task: {...} }（c308e9a 对齐）。
        return { status: "completed", result: { task: { graphId: "tg_new", revision: 3, state: "draft", nodeCount: 1, issues: [] }, daemonCount: 1 } };
      case "task.confirm":
        return { status: "completed", result: { graphId: "tg_new", revision: 3, hash: "h" } };
      case "run.start":
        return { status: "completed", result: { runId: "run_new", graphId: "tg_new", status: "running", background: true } };
      case "request.approve":
        return { status: "completed" };
      case "delivery.approve":
        return { status: "completed", result: { delivery: { status: "applied" } } };
      default:
        return { status: "rejected", detail: `unexpected ${envelope.type}` };
    }
  });
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();
  const log = console.log;
  console.log = () => {};
  try {
    // 交付提示现在是四项（全部就绪 / 勾选 / 暂不处理 / 拒绝），默认暂不处理。
    // 这条测的是"批准写回"这条路径，所以显式答 1。
    await runGoalWizard(
      client,
      "修正一个错字",
      async (question, fallback) =>
        question.includes("写回方式") ? "1" : fallback === "n" ? "y" : "",
      false,
      "single-edit",
    );
  } finally {
    console.log = log;
  }
  const confirm = transport.calls.execute.find((envelope) => envelope.type === "task.confirm");
  await client.close();

  assert.deepEqual(
    {
      // 断言存在性而非顺序：提示器在 run.start 期间处理请求，命令先后取决于
      // 事件到达时机，与"回执形状是否读对"无关。
      types: [...new Set(transport.calls.execute.map((envelope) => envelope.type))].sort(),
      // 创建回执给出的标识与修订号必须原样传给确认。
      confirm: confirm ? { graphId: confirm.payload.graphId, revision: confirm.payload.revision } : null,
    },
    {
      types: ["delivery.approve", "request.approve", "run.start", "task.confirm", "task.create"],
      confirm: { graphId: "tg_new", revision: 3 },
    },
  );
});

const withTempDir = async (prefix) => {
  const { mkdtemp } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  return mkdtemp(path.join(os.tmpdir(), prefix));
};
const legacyProjectState = (project, dataDir, runRoot) => {
  const createdAt = "2026-12-08T09:00:00.000Z";
  const permit = requestRef({
    projectId: "proj_bridge",
    runId: "run_legacy",
    nodeId: "edit",
    attemptId: "att_solo",
    sessionId: "sess_solo",
  });
  return {
    permit,
    state: {
      version: 1,
      projectId: "proj_bridge",
      root: project,
      dataDir,
      settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 },
      agent: {
        candidateId: "cand_opencode",
        product: "OpenCode",
        executable: "C:/opencode.exe",
        argv: ["acp"],
        transport: "acp",
        version: "2.3.0",
        profile: "default",
        identityHash: "cand_opencode",
        selectedAt: createdAt,
        requestedModel: "magpie/m",
      },
      leadAgent: null,
      daemon: { instanceId: "d1", createdAt },
      graphs: {
        tg_legacy: {
          graphId: "tg_legacy",
          revision: 1,
          objective: "修正一个错字",
          workspace: { root: project, mode: "files" },
          constraints: {},
          routing: { mode: "auto", pool: "" },
          delegation: { mode: "auto", minimumWorkers: 1, workerNodes: ["edit"], distinctOwners: [] },
          nodes: [
            {
              id: "edit",
              title: "修改",
              role: "lead",
              instruction: "只改错字",
              inputs: [],
              outputs: [],
              requiredCapabilities: [],
              workspacePolicy: "files",
              permissionProfile: "workspace-write",
              acceptance: ["差异可审阅"],
              readScopes: ["."],
              writeScopes: ["."],
              approvalOperations: [],
              tempDir: "tmp/edit",
            },
          ],
          edges: [],
          finalAcceptance: { mode: "user", requiredEvidence: [] },
          state: "confirmed",
          hash: "hash",
        },
      },
      runs: {
        run_legacy: {
          runId: "run_legacy",
          graphId: "tg_legacy",
          revision: 1,
          status: "awaiting_user",
          pendingRequests: [{ request: permit, text: "写入 readme.md", command: "edit readme.md" }],
          createdAt,
          mode: "live",
          viewPath: path.join(runRoot, "view.json"),
          fenceEvidence: ["fence:test"],
        },
      },
    },
  };
};

test("bridge_snapshot_of_a_legacy_run_is_valid_and_observe_only", async () => {
  const { createInProcessBackend } = await import("../dist/frontend/bridge.js");
  const { validateSnapshot } = await import("../dist/frontend/contracts.js");
  const { saveProjectState } = await import("../dist/cli/settings.js");
  const { mkdir, readFile, writeFile } = await import("node:fs/promises");
  const path = await import("node:path");
  const root = await withTempDir("boss-t13-bridge-");
  const project = path.join(root, "project");
  const dataDir = path.join(root, "data");
  const runRoot = path.join(root, "run");
  await mkdir(project, { recursive: true });
  await mkdir(runRoot, { recursive: true });
  const { permit, state } = legacyProjectState(project, dataDir, runRoot);
  await saveProjectState(state);
  // 旧式 view.json：窗格没有尝试、会话与 Agent 标识。
  await writeFile(
    path.join(runRoot, "view.json"),
    JSON.stringify({
      panes: [
        {
          id: "pane_lead",
          role: "lead",
          product: "OpenCode",
          nodeId: "edit",
          status: "awaiting_permission",
          entries: [
            { id: "pane_lead:1", kind: "message", text: "开始", time: "10:00", source: "member", progress: true },
            { id: "pane_lead:2", kind: "denial", text: "宿主拒绝 write x", time: "10:01", source: "host:call_1", progress: false },
            { id: "pane_lead:3", kind: "summary", text: "决定：approve", time: "10:02", source: "management", progress: true },
          ],
          lastProgressAt: "10:02",
          pendingApprovals: [{ ref: permit, title: "写入 readme.md", command: "edit readme.md" }],
          inputEnabled: false,
          canSend: false,
          scrollOffset: 0,
          search: "",
          expanded: false,
        },
      ],
      activePaneId: "pane_lead",
      focus: "transcript",
      revision: 7,
    }),
    "utf8",
  );

  const client = new FrontendClient(createInProcessBackend({ root: project, dataDir }));
  const snapshot = await client.open({ runId: "run_legacy" });
  const pane = snapshot.panes[0];
  const view = client.view;
  const actual = {
    problems: validateSnapshot(snapshot),
    pane: {
      source: pane.source,
      attach: pane.attach,
      capabilities: pane.capabilities,
      attemptId: pane.attemptId,
      agentId: pane.agentId,
      runId: pane.runId,
      pendingApprovals: pane.pendingApprovals.length,
      entries: pane.entries.length,
    },
    header: {
      runId: snapshot.run.runId,
      status: snapshot.run.status,
      unresolved: snapshot.run.unresolvedRequests,
      workspace: snapshot.run.workspace,
      member: snapshot.run.member?.product,
      mode: snapshot.run.mode,
    },
    requests: snapshot.requests.map((request) => [request.paneId, request.kind, request.status, request.text]),
    stop: managementCommands(view, { type: "stop", paneId: "pane_lead" }),
    approve: managementCommands(view, { type: "approve", requestRef: permit }),
    audit: snapshot.audit,
    node: [snapshot.nodes[0].nodeId, snapshot.nodes[0].status, snapshot.nodes[0].paneIds],
    project: [snapshot.project.projectId, snapshot.project.daemonCount],
  };
  assert.deepEqual(actual, {
    problems: [],
    pane: {
      source: "structured",
      attach: "detached",
      capabilities: ["observe"],
      attemptId: "",
      agentId: "",
      runId: "run_legacy",
      pendingApprovals: 0,
      entries: 3,
    },
    header: {
      runId: "run_legacy",
      status: "awaiting_user",
      unresolved: 1,
      workspace: project,
      member: "OpenCode",
      mode: "live",
    },
    requests: [[null, "permit", "pending", "写入 readme.md"]],
    stop: [],
    approve: [{ type: "request.approve", runId: "run_legacy", request: permit }],
    audit: { denials: 1, decisions: 1, stops: null },
    // 节点状态用契约的 NodeSnapshot 档位：成员在等用户决定时节点仍在运行
    // （真读模型 read-model.ts:579 也是这么给的）。
    node: ["edit", "running", ["pane_lead"]],
    // 契约的 ProjectSnapshot 不带 daemonCount。
    project: ["proj_bridge", undefined],
  });

  // 决定经命令回执落到决定文件；后端按完整 RequestRef 复核。
  const approved = await client.send({ type: "request.approve", runId: "run_legacy", request: permit });
  const decisions = JSON.parse(await readFile(path.join(dataDir, "runs", "run_legacy", "decisions.json"), "utf8"));
  const stale = await client.send({
    type: "request.approve",
    runId: "run_legacy",
    request: requestRef({ projectId: "proj_bridge", runId: "run_legacy", nodeId: "edit", attemptId: "att_other", sessionId: "sess_solo" }),
  });
  const unsupported = await client.send({ type: "attempt.stop", runId: "run_legacy", nodeId: "edit", attemptId: "att_solo", paneId: "pane_lead" });
  assert.deepEqual(
    {
      approved: approved.status,
      queue: decisions.permitQueue,
      stale: [stale.status, stale.detail],
      unsupported: [unsupported.status, unsupported.detail],
    },
    {
      approved: "completed",
      queue: ["approve"],
      stale: ["rejected", "request is not pending"],
      unsupported: ["rejected", "attempt.stop is not supported by the in-process backend"],
    },
  );
  await client.close();
});

test("bridge_keeps_a_failed_or_blocked_pane_from_showing_as_running", async () => {
  // 契约的 PaneStatus 有七档，其中 failed / blocked 是后端补的：失败必须能与
  // 成功区分，不得折叠。桥接读旧 view.json 时若只认前五档、把未知状态一律
  // 映射成 running，用户看到的会是"成员还在跑"，而它其实已经失败了。
  const { createInProcessBackend } = await import("../dist/frontend/bridge.js");
  const { validateSnapshot } = await import("../dist/frontend/contracts.js");
  const { saveProjectState } = await import("../dist/cli/settings.js");
  const { mkdir, writeFile } = await import("node:fs/promises");
  const path = await import("node:path");
  const root = await withTempDir("boss-t13-bridge-status-");
  const project = path.join(root, "project");
  const dataDir = path.join(root, "data");
  const runRoot = path.join(root, "run");
  await mkdir(project, { recursive: true });
  await mkdir(runRoot, { recursive: true });
  const { state } = legacyProjectState(project, dataDir, runRoot);
  await saveProjectState(state);
  const bare = (id, status) => ({
    id,
    role: "worker",
    product: "OpenCode",
    nodeId: "edit",
    status,
    entries: [],
    lastProgressAt: null,
    pendingApprovals: [],
    inputEnabled: false,
    canSend: false,
    scrollOffset: 0,
    search: "",
    expanded: false,
  });
  await writeFile(
    path.join(runRoot, "view.json"),
    JSON.stringify({
      panes: [bare("pane_failed", "failed"), bare("pane_blocked", "blocked")],
      activePaneId: "pane_failed",
      focus: "transcript",
      revision: 7,
    }),
    "utf8",
  );

  const client = new FrontendClient(createInProcessBackend({ root: project, dataDir }));
  const snapshot = await client.open({ runId: "run_legacy" });

  assert.deepEqual(
    {
      statuses: snapshot.panes.map((pane) => [pane.paneId, pane.status]),
      // 折叠成 running 会让失败看起来像"还在跑"。
      foldedToRunning: snapshot.panes.some((pane) => pane.status === "running"),
      problems: validateSnapshot(snapshot),
    },
    {
      statuses: [
        ["pane_failed", "failed"],
        ["pane_blocked", "blocked"],
      ],
      foldedToRunning: false,
      problems: [],
    },
  );
  await client.close();
});

test("bridge_runs_the_task_flow_through_commands", async () => {
  const { createInProcessBackend } = await import("../dist/frontend/bridge.js");
  const { startRun, legacyWatch } = await import("../dist/frontend/cli-shell.js");
  const { validateSnapshot } = await import("../dist/frontend/contracts.js");
  const { mkdir } = await import("node:fs/promises");
  const path = await import("node:path");
  const root = await withTempDir("boss-t13-flow-");
  const project = path.join(root, "project");
  const dataDir = path.join(root, "data");
  await mkdir(project, { recursive: true });

  const client = new FrontendClient(createInProcessBackend({ root: project, dataDir }));
  const opened = await client.open();
  const created = await client.send({ type: "task.create", template: "single-edit", goal: "修正一个错字" });
  const graphId = created.result.task.graphId;
  const stale = await client.send({ type: "task.confirm", graphId, revision: 99 });
  const confirmed = await client.send({ type: "task.confirm", graphId, revision: created.result.task.revision });
  const started = [];
  const outcome = await startRun(client, { type: "run.start", graphId, baseFrom: null }, (run) => started.push(run));
  const watched = legacyWatch(await client.reload({ runId: outcome.runId }));
  const other = await client.send({ type: "task.create", template: "single-edit", goal: "另一个任务" });
  const refused = await client.send({ type: "run.start", graphId: other.result.task.graphId, baseFrom: null });

  assert.deepEqual(
    {
      opened: [opened.run, opened.panes.length, validateSnapshot(opened).length],
      created: [created.status, created.result.daemonCount, created.result.task.nodeCount],
      stale: [stale.status, stale.detail],
      confirmed: [confirmed.status, confirmed.result.plan.graphId === graphId, confirmed.result.plan.hash.length],
      started: started.map((run) => [run.runId === outcome.runId, run.status, run.pendingRequests.length]),
      outcome: [outcome.runId.startsWith("run_"), outcome.status],
      watched: {
        runId: watched.runId === outcome.runId,
        status: watched.status,
        daemonCount: watched.daemonCount,
        pending: watched.pendingRequests.length,
        keys: Object.keys(watched).sort(),
      },
      refused: [refused.status, refused.detail],
      events: client.stats.events,
    },
    {
      opened: [null, 0, 0],
      created: ["completed", 1, 1],
      stale: ["rejected", "stale revision: expected 1, got 99"],
      confirmed: ["completed", true, 64],
      started: [[true, "awaiting_user", 1]],
      outcome: [true, "awaiting_user"],
      watched: {
        runId: true,
        status: "awaiting_user",
        daemonCount: 1,
        pending: 1,
        // team 现在总是存在：无证据时为 null。
        // 契约不带 daemonInstanceId：投影不再透传它。
        keys: ["createdAt", "daemonCount", "graphId", "lead", "member", "mode", "pendingRequests", "reason", "revision", "runId", "status", "team", "viewPath", "workspace"],
      },
      refused: ["rejected", "task graph must be confirmed before run"],
      events: 1,
    },
  );
  await client.close();
});

test("shell_projects_a_snapshot_to_the_legacy_watch_shape", async () => {
  const { legacyWatch } = await import("../dist/frontend/cli-shell.js");
  const permit = requestRef();
  const snapshot = snapshotFixture({
    run: runHeader({ status: "completed", unresolvedRequests: 1, reason: "ok" }),
    requests: [
      { request: permit, paneId: null, kind: "permit", text: "写入", command: "edit a.ts", scope: null, status: "pending" },
    ],
  });
  const watched = legacyWatch(snapshot);
  assert.deepEqual(
    {
      keys: Object.keys(watched).sort(),
      runId: watched.runId,
      pending: watched.pendingRequests,
      delivery: watched.delivery,
      panes: watched.view.panes,
      showsHeader: watched.view.lines[0].includes("run_1"),
      showsEntry: watched.view.lines.some((line) => line.includes("开始写导出")),
    },
    {
      // team 现在总是存在：无证据时为 null（契约用它表达"没有团队证据"）。
      keys: ["createdAt", "daemonCount", "delivery", "graphId", "lead", "member", "mode", "pendingRequests", "reason", "revision", "runId", "status", "team", "view", "viewPath", "workspace"],
      runId: "run_1",
      pending: [{ request: permit, text: "写入", command: "edit a.ts" }],
      delivery: { pending: 1, deletions: 0, status: "pending", detail: "等待用户批准后写回" },
      panes: 1,
      showsHeader: true,
      showsEntry: true,
    },
  );
});

test("commands_cross_the_transport_in_an_envelope", async () => {
  const permit = requestRef();
  const snapshot = snapshotFixture({
    run: runHeader({ status: "awaiting_user", unresolvedRequests: 1 }),
    panes: [
      paneSnapshot({
        status: "awaiting_permission",
        pendingApprovals: [{ ref: permit, title: "写入 src/export/a.ts" }],
      }),
    ],
    requests: [
      {
        request: permit,
        paneId: "pane_implement",
        kind: "permit",
        text: "写入 src/export/a.ts",
        command: null,
        scope: null,
        status: "pending",
      },
    ],
  });

  // 未打开快照：没有 projectId，不允许发送。
  const closed = new FrontendClient(fakeTransport(snapshot, []));
  await assert.rejects(closed.send({ type: "delivery.approve", runId: "run_1" }), /no project/);

  const transport = fakeTransport(snapshot, []);
  transport.setReceipt(() => ({ status: "failed", detail: "写回失败", code: "ERR_APPLY" }));
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();
  const [receipt] = await client.act({ type: "approve", requestRef: permit });
  const envelope = transport.calls.execute[0];

  // 重载失败后本地视图可能过期：拒绝发送，直到重新取到快照。
  const healthy = transport.snapshot;
  transport.snapshot = async () => {
    throw new Error("disk gone");
  };
  transport.push(backendEvent(9, "run.status", { status: "running" }, { origin: "scheduler", source: "backend" }));
  await client.waitFor(() => client.stale === true);
  const refused = await client.send({ type: "delivery.reject", runId: "run_1" });
  const executedWhileStale = transport.calls.execute.length;
  transport.snapshot = healthy;
  await client.reload();
  const afterReload = client.stale;
  const accepted = await client.send({ type: "delivery.reject", runId: "run_1" });

  assert.deepEqual(
    {
      envelope: {
        keys: Object.keys(envelope).sort(),
        type: envelope.type,
        projectId: envelope.projectId,
        commandId: envelope.commandId === receipt.commandId,
        payload: envelope.payload,
      },
      receipt: [receipt.status, receipt.detail, receipt.code],
      refused: [refused.status, refused.detail],
      executedWhileStale,
      afterReload,
      accepted: accepted.status,
      executed: transport.calls.execute.length,
    },
    {
      envelope: {
        keys: ["commandId", "payload", "projectId", "type"],
        type: "request.approve",
        projectId: "proj_1",
        commandId: true,
        payload: { runId: "run_1", request: permit },
      },
      receipt: ["failed", "写回失败", "ERR_APPLY"],
      refused: ["rejected", "snapshot is stale; reload required"],
      executedWhileStale: 1,
      afterReload: false,
      accepted: "failed",
      executed: 2,
    },
  );
  await client.close();
});

test("input_state_is_mirrored_from_the_backend", () => {
  // 后端决定 #3：允许开启输入（capabilities 含 send）与当前允许发送（inputEnabled）是两个事实。
  const on = paneSnapshot({ inputEnabled: true, capabilities: ["observe", "send"] });
  const off = paneSnapshot({ paneId: "pane_other", inputEnabled: false, capabilities: ["observe", "send"] });
  const view = viewFromSnapshot(snapshotFixture({ panes: [on, off] }));
  assert.deepEqual(
    {
      enabled: view.panes.map((pane) => pane.inputEnabled),
      sendToOn: managementCommands(view, { type: "sendMember", paneId: "pane_implement", text: "补充" }),
      sendToOff: managementCommands(view, { type: "sendMember", paneId: "pane_other", text: "补充" }),
      enableOff: managementCommands(view, { type: "toggleMemberInput", paneId: "pane_other" }),
    },
    {
      enabled: [true, false],
      sendToOn: [
        { type: "member.send", runId: "run_1", nodeId: "implement", attemptId: "att_impl_1", paneId: "pane_implement", text: "补充" },
      ],
      sendToOff: [],
      enableOff: [
        { type: "member.input.enable", runId: "run_1", nodeId: "implement", attemptId: "att_impl_1", paneId: "pane_other", enabled: true },
      ],
    },
  );
});

test("terminal_resize_needs_no_lease", () => {
  // 后端决定 #4：只有 terminal.input 需要租约；观察者也可以调整尺寸。
  const terminal = paneSnapshot({
    paneId: "pane_term",
    nodeId: "cases",
    attemptId: "att_cases_1",
    sessionId: "sess_cases",
    role: "test-author",
    source: "terminal",
    attach: "observing",
    capabilities: ["observe", "takeover"],
    entries: [],
    lastProgressAt: null,
    screen: { columns: 40, rows: 3, lines: ["$ hello", "world", ""], alternateScreen: false },
  });
  const observing = createTerminalPane(terminal);
  const detached = createTerminalPane({ ...terminal, attach: "detached" });
  const resize = { type: "terminal.resize", runId: "run_1", paneId: "pane_term", columns: 100, rows: 30 };
  assert.deepEqual(
    {
      observing: terminalCommands(observing, { type: "resize", columns: 100, rows: 30 }),
      detached: terminalCommands(detached, { type: "resize", columns: 100, rows: 30 }),
      invalid: terminalCommands(observing, { type: "resize", columns: 0, rows: 30 }),
      input: terminalCommands(observing, { type: "input", data: "ls\r" }),
    },
    { observing: [resize], detached: [], invalid: [], input: [] },
  );
});

test("bootstrap_commands_open_a_project", async () => {
  const { createInProcessBackend } = await import("../dist/frontend/bridge.js");
  const { mkdir } = await import("node:fs/promises");
  const path = await import("node:path");
  const root = await withTempDir("boss-t13-open-");
  const project = path.join(root, "project");
  const dataDir = path.join(root, "data");
  await mkdir(project, { recursive: true });

  const backend = createInProcessBackend({
    dataDir,
    discover: async () => [
      {
        id: "cand_test",
        product: "OpenCode",
        kind: "agent",
        sources: ["test"],
        launcher: "C:/opencode.exe",
        entrypoint: "C:/opencode.exe",
        entryState: "present",
        version: "2.3.0",
      },
    ],
  });
  const envelopes = [];
  const inner = backend.execute.bind(backend);
  backend.execute = async (envelope) => {
    envelopes.push(structuredClone(envelope));
    return inner(envelope);
  };
  const client = new FrontendClient(backend);

  // 未绑定项目：只有 project.open 与 agent.refresh 可以发送。
  await assert.rejects(
    client.send({ type: "task.create", template: "single-edit", goal: "x" }),
    /no project is open/,
  );
  const refreshed = await client.send({ type: "agent.refresh" });
  const opened = await client.send({ type: "project.open", root: project });
  const snapshot = await client.open();
  const after = await client.send({ type: "task.create", template: "single-edit", goal: "修正一个错字" });

  assert.deepEqual(
    {
      refreshed: refreshed.status,
      agents: refreshed.result.agents.map((agent) => [agent.candidateId, agent.launchable]),
      opened: opened.status,
      projectRoot: snapshot.project.root,
      projectId: snapshot.project.projectId.startsWith("proj_"),
      run: snapshot.run,
      after: [after.status, after.result.task.nodeCount],
      // 未绑定项目时信封省略 projectId（不写空字符串）。
      envelopes: envelopes.map((envelope) => [
        envelope.type,
        "projectId" in envelope ? envelope.projectId : null,
      ]),
    },
    {
      refreshed: "completed",
      agents: [["cand_test", true]],
      opened: "completed",
      projectRoot: project,
      projectId: true,
      run: null,
      after: ["completed", 1],
      // 引导命令在绑定项目之前发出：没有 projectId 这个键。
      envelopes: [
        ["agent.refresh", null],
        ["project.open", null],
        ["task.create", snapshot.project.projectId],
      ],
    },
  );
  await client.close();
});

test("view_sources_follow_a_run", async () => {
  const { fileViewSource, clientViewSource } = await import("../dist/cli/watch-tui.js");
  const { writeFile } = await import("node:fs/promises");
  const path = await import("node:path");
  const root = await withTempDir("boss-t13-tui-");
  const viewPath = path.join(root, "view.json");

  // 文件来源：读不到时返回 null，读到后原样返回。
  const file = fileViewSource(viewPath);
  await file.start();
  const missing = await file.read();
  await writeFile(
    viewPath,
    JSON.stringify({
      panes: [
        {
          ...pane("pane_A", "spec"),
          entries: [{ id: "1", kind: "message", text: "来自文件", time: "10:00", source: "member", progress: true }],
        },
      ],
      activePaneId: "pane_A",
      focus: "transcript",
      revision: 2,
    }),
    "utf8",
  );
  const fromFile = await file.read();
  file.close();

  // 事件来源：只读后端快照与事件，不碰 view.json。
  const transport = fakeTransport(snapshotFixture({ lastSeq: 0 }), []);
  const client = new FrontendClient(transport);
  const live = clientViewSource(client, "run_1");
  await live.start();
  transport.deliver();
  transport.push(
    backendEvent(1, "pane.entry", {
      paneId: "pane_implement",
      entry: { id: "e2", kind: "message", text: "来自事件", time: "10:01", source: "member", progress: true },
    }),
  );
  await client.waitFor(() => client.view.panes[0].entries.length === 2);
  const fromEvents = await live.read();
  live.close();

  assert.deepEqual(
    {
      missing,
      fileText: fromFile.panes[0].entries[0].text,
      liveText: fromEvents.panes[0].entries.at(-1).text,
      closed: client.stats.events,
    },
    { missing: null, fileText: "来自文件", liveText: "来自事件", closed: 1 },
  );
});

test("the_tui_prefers_events_even_before_a_view_file_exists", async () => {
  // 运行刚启动时节点还没写 view.json——那恰恰是最需要看进展的时刻。原先
  // 先要求 viewPath 再判断能否订阅，有事件源也会被挡在外面。
  //
  // 没有事件源时现在用快照轮询而不是文件来源：独立观察者要跟的是别的进程
  // 发起的运行，它那边连 view.json 都可能还没写出来。
  const { chooseViewSource } = await import("../dist/cli/watch-tui.js");
  const transport = fakeTransport(snapshotFixture({ lastSeq: 0 }), []);
  const client = new FrontendClient(transport);
  await client.open();

  const source = (streams, viewPath) =>
    chooseViewSource(client, "run_1", { streams, viewPath });

  // 事件源优先：没有 viewPath 也照样能用。
  const eventsNoFile = source(true, null);
  const eventsWithFile = source(true, "D:\\runs\\run_1\\view.json");
  // 没有事件源：退回快照轮询。
  const polled = source(false, "D:\\runs\\run_1\\view.json");
  const polledNoFile = source(false, null);

  const snapshotsBefore = transport.calls.snapshots.length;
  // 事件来源读的是当时的客户端视图；轮询会重取快照换掉它，所以先留引用。
  const viewBefore = client.view;
  const eventsNoFileRead = await eventsNoFile.read();
  const eventsWithFileRead = await eventsWithFile.read();
  const afterEvents = transport.calls.snapshots.length;
  const polledRead = await polled.read();
  const polledNoFileRead = await polledNoFile.read();
  const afterPolled = transport.calls.snapshots.length;
  await client.close();

  assert.deepEqual(
    {
      // 事件来源不读盘：read() 直接给客户端视图，也不重取快照。
      eventsNoFile: eventsNoFileRead === viewBefore,
      eventsWithFile: eventsWithFileRead === viewBefore,
      eventsTookNoSnapshot: afterEvents === snapshotsBefore,
      // 快照轮询确实重取快照，且不依赖 view.json：两者都给得回画面。
      polledReads: polledRead !== null,
      polledNoFileReads: polledNoFileRead !== null,
      polledTookSnapshots: afterPolled > afterEvents,
    },
    {
      eventsNoFile: true,
      eventsWithFile: true,
      eventsTookNoSnapshot: true,
      polledReads: true,
      polledNoFileReads: true,
      polledTookSnapshots: true,
    },
  );
});

test("decision_prompter_answers_each_request_once", async () => {
  const { createDecisionPrompter } = await import("../dist/frontend/cli-shell.js");
  const permit = requestRef();
  const ask = requestRef({ kind: "ask", nativeId: "9" });
  const transport = fakeTransport(snapshotFixture(), []);
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();

  const asked = [];
  const prompter = createDecisionPrompter(
    client,
    async (question, fallback) => {
      asked.push(question);
      return fallback === "n" ? "y" : "保留末尾换行";
    },
    false,
  );
  const created = (seq, requestRefValue, text, command) =>
    backendEvent(seq, "request.created", { paneId: "", requestRef: requestRefValue, text, command, scope: null });
  transport.push(created(6, permit, "写入 src/export/a.ts", "edit src/export/a.ts"));
  // 同一请求换事件编号再报一次：不重复提问。
  transport.push(created(7, permit, "写入 src/export/a.ts", "edit src/export/a.ts"));
  transport.push(created(8, ask, "要保留末尾换行吗？", null));
  await prompter.drain();

  const actual = {
    asked: asked.length,
    commands: transport.calls.execute.map((envelope) => [
      envelope.type,
      requestKey(envelope.payload.request),
      envelope.payload.text ?? null,
    ]),
    pending: listApprovals(client.view).length,
  };
  assert.deepEqual(actual, {
    asked: 2,
    commands: [
      ["request.approve", requestKey(permit), null],
      ["request.answer", requestKey(ask), "保留末尾换行"],
    ],
    pending: 2,
  });
  await client.close();
});

test("bridge_consumes_a_decided_request", async () => {
  // 后端是运行状态的唯一写入方：决定之后该请求必须离开待决列表并落盘。
  // 否则同一请求可以被无限次批准，决定队列里堆叠的条目会被下一个不相关的
  // 权限请求错误消费（waitForSoloDecision 是 shift 消费）。
  const { createInProcessBackend } = await import("../dist/frontend/bridge.js");
  const { saveProjectState } = await import("../dist/cli/settings.js");
  const { mkdir, readFile } = await import("node:fs/promises");
  const path = await import("node:path");
  const root = await withTempDir("boss-t13-consume-");
  const project = path.join(root, "project");
  const dataDir = path.join(root, "data");
  const runRoot = path.join(root, "run");
  await mkdir(project, { recursive: true });
  await mkdir(runRoot, { recursive: true });
  const { permit, state } = legacyProjectState(project, dataDir, runRoot);
  await saveProjectState(state);

  const client = new FrontendClient(createInProcessBackend({ root: project, dataDir }));
  await client.open({ runId: "run_legacy" });
  const before = (await client.reload({ runId: "run_legacy" })).requests.length;
  const first = await client.send({ type: "request.approve", runId: "run_legacy", request: permit });
  const afterSnapshot = await client.reload({ runId: "run_legacy" });
  // 同一请求再决定一次：后端按完整 RequestRef 复核，必须拒绝。
  const second = await client.send({ type: "request.approve", runId: "run_legacy", request: permit });
  const decisions = JSON.parse(
    await readFile(path.join(dataDir, "runs", "run_legacy", "decisions.json"), "utf8"),
  );
  const persisted = JSON.parse(await readFile(path.join(dataDir, "project.json"), "utf8"));

  assert.deepEqual(
    {
      before,
      first: first.status,
      after: afterSnapshot.requests.length,
      status: afterSnapshot.run.status,
      unresolved: afterSnapshot.run.unresolvedRequests,
      second: [second.status, second.detail],
      queue: decisions.permitQueue,
      persistedPending: persisted.runs.run_legacy.pendingRequests.length,
    },
    {
      before: 1,
      first: "completed",
      after: 0,
      // 队列已空：不再显示"等待用户"。
      status: "running",
      unresolved: 0,
      second: ["rejected", "request is not pending"],
      queue: ["approve"],
      persistedPending: 0,
    },
  );
  await client.close();
});

test("reload_that_does_not_advance_converges", async () => {
  // 重载不能保证消除不一致：快照的 lastSeq 不前进时，缺口判定会永远成立。
  // 客户端必须收敛（有限次重载后停止并标记 stale），否则会打满 CPU 并把
  // 后端用快照请求打爆。实测未加保护时 1.5 秒内 5000 次重载、堆耗尽。
  const stuck = snapshotFixture({ lastSeq: 2, revision: 3 });
  const transport = fakeTransport(stuck, [
    backendEvent(6, "pane.entry", {
      paneId: "pane_implement",
      entry: { id: "e6", kind: "message", text: "六", time: "10:06", source: "member", progress: true },
    }),
  ]);
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();
  // 给足时间：收敛后不应再有重载。
  await new Promise((resolve) => setTimeout(resolve, 300));
  const afterSettle = {
    reloads: client.stats.reloads,
    snapshots: transport.calls.snapshots.length,
    stale: client.stale,
  };
  // 收敛后命令被拒，直到调用方重新取快照。
  const refused = await client.send({ type: "delivery.approve", runId: "run_1" });
  await client.close();

  assert.deepEqual(
    { afterSettle, refused: [refused.status, refused.detail] },
    {
      afterSettle: { reloads: 3, snapshots: 4, stale: true },
      refused: ["rejected", "snapshot is stale; reload required"],
    },
  );
});

test("replayed_invalidation_does_not_reload_again", async () => {
  // snapshot.invalidated 也必须参与去重：同一个作废事件重放不能再次触发重载。
  const first = snapshotFixture({ lastSeq: 5, revision: 3 });
  const reloaded = snapshotFixture({ lastSeq: 6, revision: 4 });
  const transport = fakeTransport(first, [
    backendEvent(6, "snapshot.invalidated", { runId: "run_1" }, { origin: "backend", source: "backend" }),
  ]);
  transport.snapshots = [first, reloaded];
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();
  await client.waitFor(() => client.stats.reloads === 1);
  // 同一个 eventId 再投递一次。
  transport.push(
    backendEvent(6, "snapshot.invalidated", { runId: "run_1" }, { origin: "backend", source: "backend" }),
  );
  await new Promise((resolve) => setTimeout(resolve, 200));

  assert.deepEqual(
    {
      reloads: client.stats.reloads,
      // 序号不晚于当前快照：按"序号不前进"拦住（重载会清空去重窗口，
      // 所以这里不是 duplicates）。
      stale: client.stats.stale,
      subscribe: transport.calls.subscribe,
    },
    { reloads: 1, stale: 1, subscribe: [5, 6] },
  );
  await client.close();
});

test("a_throwing_subscriber_does_not_break_the_client", async () => {
  // 订阅者回调抛错（渲染 bug）不能杀掉事件流，也不能把客户端永久置为 stale：
  // 那会让此后所有命令被拒，而问题其实只在一个订阅者身上。
  const transport = fakeTransport(snapshotFixture(), [
    backendEvent(6, "pane.entry", {
      paneId: "pane_implement",
      entry: { id: "e6", kind: "message", text: "六", time: "10:06", source: "member", progress: true },
    }),
    backendEvent(7, "pane.entry", {
      paneId: "pane_implement",
      entry: { id: "e7", kind: "message", text: "七", time: "10:07", source: "member", progress: true },
    }),
  ]);
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();
  const seen = [];
  client.onChange(() => {
    throw new Error("渲染 bug");
  });
  client.onChange((_snapshot, view) => {
    seen.push(view.panes[0].entries.length);
  });
  await client.waitFor(() => client.view.panes[0].entries.length === 3);

  // 事件流没断：两个事件都应用了，另一个订阅者照常收到通知。
  assert.deepEqual(
    {
      entries: client.view.panes[0].entries.map((entry) => entry.text),
      seen: seen.at(-1),
      stale: client.stale,
      reconnects: client.stats.reconnects,
      reloadFailures: client.stats.reloadFailures,
      events: client.stats.events,
    },
    { entries: ["开始写导出", "六", "七"], seen: 3, stale: false, reconnects: 0, reloadFailures: 0, events: 2 },
  );
  await client.close();
});

test("commands_are_refused_after_close", async () => {
  // 关闭之后不再向传输提交命令：传输可能已经释放，提交结果不可信。
  const transport = fakeTransport(snapshotFixture(), []);
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();
  await client.close();
  const receipt = await client.send({ type: "delivery.approve", runId: "run_1" });

  assert.deepEqual(
    { status: receipt.status, executed: transport.calls.execute.length },
    { status: "unknown", executed: 0 },
  );
});

test("a_malformed_screen_buffer_is_rejected", async () => {
  // 不可信快照必须"拒绝打开"，而不是打开后静默损坏（字符串会被展开成字符）。
  const bad = snapshotFixture({
    panes: [
      paneSnapshot({
        source: "terminal",
        screen: { columns: 40, rows: 3, lines: "not-an-array", alternateScreen: false },
      }),
    ],
  });
  const client = new FrontendClient(fakeTransport(bad, []));
  await assert.rejects(client.open(), /backend snapshot rejected: panes\[0\]\.screen/);
});

test("an_empty_delivery_selection_writes_nothing", async () => {
  const { saveProjectState } = await import("../dist/cli/settings.js");

  // 冻结契约：selectedPaths 省略 = 交付全部就绪文件；空数组 = 不交付任何文件。
  // 两者是不同意图，不得折叠。
  //
  // 三处都修好了：桥接按"键是否存在"判断（不再用 length > 0）；`main.ts` 对解析
  // 不出文件名的 `--only` 报参数错误；后端 `deliverRun` 也按"键是否存在"判断
  // （`74fd6f6`）。零操作的状态是 blocked，不是 applied。
  const { createInProcessBackend } = await import("../dist/frontend/bridge.js");
  const { mkdir, writeFile, readFile } = await import("node:fs/promises");
  const path = await import("node:path");
  const crypto = await import("node:crypto");
  const root = await withTempDir("boss-t13-empty-delivery-");
  const project = path.join(root, "project");
  const workspace = path.join(root, "workspace");
  const dataDir = path.join(root, "data");
  for (const dir of [project, workspace, dataDir]) await mkdir(dir, { recursive: true });
  await writeFile(path.join(project, "a.txt"), "old\n", "utf8");
  await writeFile(path.join(project, "b.txt"), "old\n", "utf8");
  await writeFile(path.join(workspace, "a.txt"), "new-a\n", "utf8");
  await writeFile(path.join(workspace, "b.txt"), "new-b\n", "utf8");
  const sha = (text) =>
    crypto.createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
  const item = (name, after) => ({
    relativePath: name,
    targetPath: path.join(project, name),
    mode: "replace",
    beforeSha256: sha("old\n"),
    afterSha256: sha(after),
    status: "ready",
  });
  const previewFile = path.join(root, "preview.json");
  await writeFile(
    previewFile,
    JSON.stringify({
      root: project,
      workspace,
      deletions: [],
      skippedHostFiles: [],
      items: [item("a.txt", "new-a\n"), item("b.txt", "new-b\n")],
    }),
    "utf8",
  );
  const createdAt = new Date().toISOString();
  await saveProjectState({
    version: 1,
    projectId: "proj_empty_selection",
    root: project,
    dataDir,
    settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 },
    daemon: { instanceId: "d", createdAt },
    graphs: {},
    runs: {
      run_done: {
        runId: "run_done",
        graphId: "g",
        revision: 1,
        status: "completed",
        pendingRequests: [],
        createdAt,
        fenceEvidence: ["fence:test"],
        delivery: { previewPath: previewFile, pending: 2, deletions: 0, status: "pending" },
      },
    },
  });

  const client = new FrontendClient(createInProcessBackend({ root: project, dataDir }));
  await client.open({ runId: "run_done" });
  const files = async () => [
    await readFile(path.join(project, "a.txt"), "utf8"),
    await readFile(path.join(project, "b.txt"), "utf8"),
  ];

  // 显式空数组：不交付任何文件。
  const empty = await client.send({
    type: "delivery.approve",
    runId: "run_done",
    selectedPaths: [],
  });
  const afterEmpty = await files();

  await client.close();

  // 前端侧：桥接必须把空数组原样交给交付入口（不能丢成省略）。
  // 用一个只读探针确认这一点，与交付入口的折叠分开判断。
  const { createInProcessBackend: probeBackend } = await import("../dist/frontend/bridge.js");
  let delivered = "not called";
  const probe = probeBackend({ root: project, dataDir });
  const inner = probe.execute.bind(probe);
  probe.execute = async (envelope) => {
    delivered = envelope.payload.selectedPaths;
    return inner(envelope);
  };
  const probeClient = new FrontendClient(probe);
  await probeClient.open({ runId: "run_done" });
  await probeClient.send({ type: "delivery.approve", runId: "run_done", selectedPaths: [] });
  await probeClient.close();
  assert.deepEqual(delivered, [], "桥接必须把显式空数组原样交给交付入口");

  const applied = (empty.result?.result?.operations ?? []).filter(
    (op) => op.status === "applied",
  ).length;
  const deliveryStatus = empty.result?.result?.delivery?.status;

  assert.deepEqual(
    { status: empty.status, applied, files: afterEmpty, deliveryStatus },
    // 零操作不能显示成"已按批准写回"：后端零操作返回 blocked 并说明原因。
    { status: "completed", applied: 0, files: ["old\n", "old\n"], deliveryStatus: "blocked" },
  );
});

test("omitted_and_named_delivery_selections_still_write", async () => {
  const { saveProjectState } = await import("../dist/cli/settings.js");

  // 省略（全部就绪）与指定一个文件（只写那一个）不能被空选择的修复带坏。
  const { createInProcessBackend } = await import("../dist/frontend/bridge.js");
  const { mkdir, writeFile, readFile } = await import("node:fs/promises");
  const path = await import("node:path");
  const crypto = await import("node:crypto");
  const sha = (text) =>
    crypto.createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
  const prepare = async (label) => {
    const root = await withTempDir(`boss-t13-delivery-${label}-`);
    const project = path.join(root, "project");
    const workspace = path.join(root, "workspace");
    const dataDir = path.join(root, "data");
    for (const dir of [project, workspace, dataDir]) await mkdir(dir, { recursive: true });
    await writeFile(path.join(project, "a.txt"), "old\n", "utf8");
    await writeFile(path.join(project, "b.txt"), "old\n", "utf8");
    await writeFile(path.join(workspace, "a.txt"), "new-a\n", "utf8");
    await writeFile(path.join(workspace, "b.txt"), "new-b\n", "utf8");
    const item = (name, after) => ({
      relativePath: name,
      targetPath: path.join(project, name),
      mode: "replace",
      beforeSha256: sha("old\n"),
      afterSha256: sha(after),
      status: "ready",
    });
    const previewFile = path.join(root, "preview.json");
    await writeFile(
      previewFile,
      JSON.stringify({
        root: project,
        workspace,
        deletions: [],
        skippedHostFiles: [],
        items: [item("a.txt", "new-a\n"), item("b.txt", "new-b\n")],
      }),
      "utf8",
    );
    const createdAt = new Date().toISOString();
    await saveProjectState({
      version: 1,
      projectId: `proj_${label}`,
      root: project,
      dataDir,
      settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 },
      daemon: { instanceId: "d", createdAt },
      graphs: {},
      runs: {
        run_done: {
          runId: "run_done",
          graphId: "g",
          revision: 1,
          status: "completed",
          pendingRequests: [],
          createdAt,
          fenceEvidence: ["fence:test"],
          delivery: { previewPath: previewFile, pending: 2, deletions: 0, status: "pending" },
        },
      },
    });
    return { project, dataDir };
  };
  const files = async (project) => [
    await readFile(path.join(project, "a.txt"), "utf8"),
    await readFile(path.join(project, "b.txt"), "utf8"),
  ];

  const omitted = await prepare("omitted");
  const omittedClient = new FrontendClient(
    createInProcessBackend({ root: omitted.project, dataDir: omitted.dataDir }),
  );
  await omittedClient.open({ runId: "run_done" });
  const omittedReceipt = await omittedClient.send({
    type: "delivery.approve",
    runId: "run_done",
  });
  const omittedFiles = await files(omitted.project);
  await omittedClient.close();

  const named = await prepare("named");
  const namedClient = new FrontendClient(
    createInProcessBackend({ root: named.project, dataDir: named.dataDir }),
  );
  await namedClient.open({ runId: "run_done" });
  const namedReceipt = await namedClient.send({
    type: "delivery.approve",
    runId: "run_done",
    selectedPaths: ["a.txt"],
  });
  const namedFiles = await files(named.project);
  await namedClient.close();

  assert.deepEqual(
    {
      omitted: [omittedReceipt.status, omittedFiles],
      named: [namedReceipt.status, namedFiles],
    },
    {
      omitted: ["completed", ["new-a\n", "new-b\n"]],
      named: ["completed", ["new-a\n", "old\n"]],
    },
  );
});

test("decide_refuses_when_several_requests_of_the_same_kind_are_pending", () => {
  // 同一 kind 内有多条待办时，前端不能静默取第一条：用户以为在批准 A，
  // 实际批准了 B。必须拒绝并按快照 requests[] 的顺序列出候选。
  const first = requestRef({ nativeId: "11", attemptId: "att_A", sessionId: "sess_A" });
  const second = requestRef({ nativeId: "12", attemptId: "att_B", sessionId: "sess_B" });
  const snapshot = snapshotFixture({
    run: runHeader({ status: "awaiting_user", unresolvedRequests: 3 }),
    requests: [
      { request: first, paneId: null, kind: "permit", text: "写入 a.ts", command: "edit a.ts", scope: null, status: "pending" },
      { request: second, paneId: null, kind: "permit", text: "写入 b.ts", command: "edit b.ts", scope: null, status: "pending" },
      // 不同 kind：不能算进 permit 的歧义里。
      { request: requestRef({ kind: "ask", nativeId: "13", attemptId: "att_C", sessionId: "sess_C" }), paneId: null, kind: "ask", text: "保留换行吗？", command: null, scope: null, status: "pending" },
    ],
  });

  const permit = pickPendingRequest(snapshot, "run_1", "permit");
  const ask = pickPendingRequest(snapshot, "run_1", "ask");

  assert.deepEqual(
    {
      permit: { ok: permit.ok, candidates: permit.candidates?.map((entry) => [entry.requestKey, entry.text]) },
      // ask 只有一条：不歧义。
      ask: { ok: ask.ok, requestKey: ask.request ? requestKey(ask.request) : null },
    },
    {
      permit: {
        ok: false,
        // 顺序与快照 requests[] 一致。
        candidates: [
          [requestKey(first), "写入 a.ts"],
          [requestKey(second), "写入 b.ts"],
        ],
      },
      ask: { ok: true, requestKey: requestKey(requestRef({ kind: "ask", nativeId: "13", attemptId: "att_C", sessionId: "sess_C" })) },
    },
  );
});

test("an_explicit_request_key_picks_one_of_several", () => {
  // 多条同类待办时用户必须能指定哪一条：只列候选而不给选择，等于让用户
  // 猜。给了 key 就精确匹配，不再看数量；key 不在待决列表里要给出原因，
  // 不能静默落回"取第一条"。
  const first = requestRef({ nativeId: "11", attemptId: "att_A", sessionId: "sess_A" });
  const second = requestRef({ nativeId: "12", attemptId: "att_B", sessionId: "sess_B" });
  const decided = requestRef({ nativeId: "14", attemptId: "att_D", sessionId: "sess_D" });
  const snapshot = snapshotFixture({
    run: runHeader({ status: "awaiting_user", unresolvedRequests: 2 }),
    requests: [
      { request: first, paneId: null, kind: "permit", text: "写入 a.ts", command: "edit a.ts", scope: null, status: "pending" },
      { request: second, paneId: null, kind: "permit", text: "写入 b.ts", command: "edit b.ts", scope: null, status: "pending" },
      // 已决定的请求：即使 key 匹配也不再是待办。
      { request: decided, paneId: null, kind: "permit", text: "已处理", command: null, scope: null, status: "decided" },
    ],
  });

  const chosen = pickPendingRequest(snapshot, "run_1", "permit", requestKey(second));
  const unknown = pickPendingRequest(snapshot, "run_1", "permit", "no-such-key");
  const stale = pickPendingRequest(snapshot, "run_1", "permit", requestKey(decided));
  // 不给 key 时仍是原来的消歧行为。
  const ambiguous = pickPendingRequest(snapshot, "run_1", "permit");

  assert.deepEqual(
    {
      chosen: chosen.ok ? { requestKey: requestKey(chosen.request), text: chosen.text } : null,
      // 不存在的 key 与已过期的 key 都要拒绝并说明原因，且不列出候选充数。
      unknown: unknown.ok ? null : { reason: unknown.reason, candidates: unknown.candidates?.length ?? 0 },
      stale: stale.ok ? null : { reason: stale.reason, candidates: stale.candidates?.length ?? 0 },
      ambiguousOk: ambiguous.ok,
    },
    {
      chosen: { requestKey: requestKey(second), text: "写入 b.ts" },
      unknown: { reason: "no pending request matches that key", candidates: 0 },
      stale: { reason: "no pending request matches that key", candidates: 0 },
      ambiguousOk: false,
    },
  );
});

test("decide_takes_the_single_request_of_its_kind", () => {
  // 每种各一条（团队运行的常见形态）不算歧义：按 kind 区分维度。
  const permit = requestRef();
  const ask = requestRef({ kind: "ask", nativeId: "9", attemptId: "att_ask", sessionId: "sess_ask" });
  const snapshot = snapshotFixture({
    run: runHeader({ status: "awaiting_user", unresolvedRequests: 2 }),
    requests: [
      { request: permit, paneId: null, kind: "permit", text: "写入 a.ts", command: "edit a.ts", scope: null, status: "pending" },
      { request: ask, paneId: null, kind: "ask", text: "保留换行吗？", command: null, scope: null, status: "pending" },
    ],
  });

  assert.deepEqual(
    {
      permit: pickPendingRequest(snapshot, "run_1", "permit").ok,
      ask: pickPendingRequest(snapshot, "run_1", "ask").ok,
      // 已决定的请求不算待办。
      decided: pickPendingRequest(
        snapshotFixture({
          requests: [
            { request: permit, paneId: null, kind: "permit", text: "写入 a.ts", command: null, scope: null, status: "decided" },
          ],
        }),
        "run_1",
        "permit",
      ).ok,
      // 别的运行的请求不算。
      otherRun: pickPendingRequest(snapshot, "run_other", "permit").ok,
    },
    { permit: true, ask: true, decided: false, otherRun: false },
  );
});

test("decide_candidates_follow_the_snapshot_request_order", () => {
  // 后端约定歧义回执的 candidates 按快照 requests[] 排列。前端拦截时的列表
  // 必须同样取自 requests[]，不能经 listApprovals（那是窗格在前、未归属在后）。
  const owned = requestRef({ nativeId: "21", attemptId: "att_owned", sessionId: "sess_owned" });
  const unowned = requestRef({ nativeId: "22", attemptId: "att_unowned", sessionId: "sess_unowned" });
  const snapshot = snapshotFixture({
    run: runHeader({ status: "awaiting_user", unresolvedRequests: 2 }),
    // 快照里未归属的那条排在前面。
    requests: [
      { request: unowned, paneId: null, kind: "permit", text: "未归属", command: null, scope: null, status: "pending" },
      { request: owned, paneId: "pane_implement", kind: "permit", text: "窗格内", command: null, scope: null, status: "pending" },
    ],
    panes: [
      paneSnapshot({
        status: "awaiting_permission",
        pendingApprovals: [{ ref: owned, title: "窗格内" }],
      }),
    ],
  });

  const picked = pickPendingRequest(snapshot, "run_1", "permit");

  assert.deepEqual(
    picked.candidates?.map((entry) => entry.text),
    // 与 requests[] 同序，而不是 listApprovals 的"窗格在前"。
    ["未归属", "窗格内"],
  );
});

test("a_request_with_no_pane_can_still_be_picked_and_decided", () => {
  // 后端 444a20e 之后，运行刚启动、节点还没写视图文件时，前端会收到
  // `paneId: null` 的待批请求（此时快照里一个窗格都没有）。这种请求必须
  // 仍然挑得出、列得出、决定得了——否则用户看得见却批不了。
  // 钉住它：将来若有人给 pickPendingRequest 或管理区加上"按 paneId 找窗格"，
  // 这条会立刻失败。
  const orphan = requestRef({ nativeId: "31", attemptId: "att_orphan", sessionId: "sess_orphan" });
  const snapshot = snapshotFixture({
    run: runHeader({ status: "awaiting_user", unresolvedRequests: 1 }),
    requests: [
      { request: orphan, paneId: null, kind: "permit", text: "运行 shell 命令", command: "npm test", scope: null, status: "pending" },
    ],
    // 运行刚启动：没有任何窗格。
    panes: [],
  });

  const picked = pickPendingRequest(snapshot, "run_1", "permit");
  const view = viewFromSnapshot(snapshot);
  const approvals = listApprovals(view);

  assert.deepEqual(
    {
      pickedOk: picked.ok,
      pickedText: picked.ok ? picked.text : null,
      // 管理区要列出它，并且如实标成无窗格。
      listed: approvals.map((approval) => [approval.title, approval.paneId]),
      // 无窗格请求也能产生决定命令：契约允许未归属请求被决定。
      approve: managementCommands(view, { type: "approve", requestRef: orphan }).map((c) => c.type),
      deny: managementCommands(view, { type: "reject", requestRef: orphan }).map((c) => c.type),
    },
    {
      pickedOk: true,
      pickedText: "运行 shell 命令",
      listed: [["运行 shell 命令", null]],
      approve: ["request.approve"],
      deny: ["request.deny"],
    },
  );
});

test("a_background_run_waits_for_run_finished", async () => {
  // 后端把 run.start 改成后台：回执是 completed + result.background = true，
  // 2ms 内返回，不代表运行已结束。结束状态随 run.finished 事件到达。
  // 完成回执里没有结束状态时，startRun 必须等事件，不能把 "running" 当最终状态。
  const transport = fakeTransport(snapshotFixture(), []);
  transport.setReceipt(() => ({
    status: "completed",
    detail: "run started",
    result: { runId: "run_bg", graphId: "tg_1", status: "running", background: true },
  }));
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();

  const started = [];
  const pending = startRun(
    client,
    { type: "run.start", graphId: "tg_1", baseFrom: null },
    (run) => started.push([run.runId, run.status]),
    2_000,
  );
  transport.push(
    backendEvent(6, "run.started", { run: { runId: "run_bg", graphId: "tg_1", status: "running", pendingRequests: [] } }, { origin: "scheduler", source: "backend" }),
  );
  transport.push(
    backendEvent(7, "run.finished", { runId: "run_bg", status: "failed", reason: "成员启动失败" }, { origin: "scheduler", source: "backend" }),
  );
  const outcome = await pending;

  assert.deepEqual(
    {
      started,
      runId: outcome.runId,
      // 结束状态来自 run.finished，而不是回执里的 "running"。
      status: outcome.status,
      reason: outcome.reason,
    },
    {
      started: [["run_bg", "running"]],
      runId: "run_bg",
      status: "failed",
      reason: "成员启动失败",
    },
  );
  await client.close();
});

test("a_blocking_run_still_reports_its_receipt_status", async () => {
  // 旧的阻塞语义不能被后台路径带坏：回执里没有 background 标记时，
  // 完成回执就是最终状态。
  const transport = fakeTransport(snapshotFixture(), [
    backendEvent(
      6,
      "run.started",
      { run: { runId: "run_2", graphId: "tg_1", revision: 1, status: "running", pendingRequests: [], createdAt: "2026-12-08T10:06:00.000Z" } },
      { origin: "scheduler", source: "backend" },
    ),
  ]);
  const inner = transport.execute.bind(transport);
  transport.execute = async (cmd) => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return inner(cmd);
  };
  transport.setReceipt(() => ({
    status: "completed",
    result: { run: { runId: "run_2", graphId: "tg_1", revision: 1, daemonCount: 1, pendingRequests: [], status: "completed" } },
  }));
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();
  const started = [];
  const outcome = await startRun(client, { type: "run.start", graphId: "tg_1", baseFrom: null }, (run) => started.push([run.runId, run.status]));

  assert.deepEqual(
    { started, runId: outcome.runId, status: outcome.status },
    { started: [["run_2", "running"]], runId: "run_2", status: "completed" },
  );
  await client.close();
});

test("the_real_service_drives_the_client_through_service_transport", async () => {
  // CLI 从过渡桥接切到真后端：BackendService 的五个成员与 BackendTransport
  // 逐个对齐，只差 submit ↔ execute 一个名字。这条测试走真服务、真读模型、
  // 真文件系统，确认适配层接上之后客户端照样能取快照、发命令、收事件。
  const { serviceTransport } = await import("../dist/frontend/service-transport.js");
  const { createService } = await import("../dist/backend/service.js");
  const { EventStream } = await import("../dist/backend/event-stream.js");
  const { mkdir, writeFile } = await import("node:fs/promises");
  const dir = await withTempDir("boss-t13-svc-");
  const root = path.join(dir, "proj");
  const dataDir = path.join(dir, "data");
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, "readme.md"), "# demo\n", "utf8");

  const events = new EventStream();
  const service = createService({ root, dataDir, events });
  const transport = serviceTransport(service);
  const client = new FrontendClient(transport, { client: "boss-cli" });
  const snapshot = await client.open();
  const projectId = snapshot.project.projectId;

  // 命令经信封进服务：submit 就是 execute。
  const created = await client.send({
    type: "task.create",
    template: "single-edit",
    goal: "修正一个错字",
  });
  // 事件源可用：传了 events 给 createService，不带参的 streams() 为真。
  // 这条只建了任务、没启动运行，所以点名 run_1 必须为 false——它不是本通道
  // 发起过的运行，订阅它只会拿到空流。运行级的判断见
  // streams_is_scoped_to_runs_this_channel_started。
  const streams = transport.streams?.() === true;
  const streamsForUnstartedRun = transport.streams?.("run_1") === true;
  // 适配层不得改形状：回执仍是契约的形状，result 是对象或 null。
  await client.close();

  assert.deepEqual(
    {
      created: created.status,
      // 回执两种形状都认：扁平 { graphId } 与嵌套 { task: { graphId } }。
      // 服务给哪一种取决于版本，客户端不该只认一种。
      hasGraph:
        typeof created.result?.graphId === "string" ||
        typeof created.result?.task?.graphId === "string",
      streams,
      streamsForUnstartedRun,
      projectBound: typeof projectId === "string" && projectId.length > 0,
    },
    {
      created: "completed",
      hasGraph: true,
      streams: true,
      streamsForUnstartedRun: false,
      projectBound: true,
    },
  );
});

test("a_client_that_can_start_runs_still_sees_the_new_run_start", async () => {
  // 打开已有运行的项目后再启动一次新运行：新运行的 run.started / run.finished
  // 必须送到客户端，否则 startRun 等不到起始行，一直等到超时。
  // 订阅若按 open() 时选中的那次运行过滤，新运行的事件会被全部丢掉。
  const { serviceTransport } = await import("../dist/frontend/service-transport.js");
  const { createService } = await import("../dist/backend/service.js");
  const { EventStream } = await import("../dist/backend/event-stream.js");
  const { mkdir } = await import("node:fs/promises");
  const dir = await withTempDir("boss-t13-scope-");
  const project = path.join(dir, "proj");
  const dataDir = path.join(dir, "data");
  await mkdir(project, { recursive: true });

  const startOne = async (client, goal) => {
    const created = await client.send({ type: "task.create", template: "single-edit", goal });
    const task = created.result?.task ?? created.result;
    await client.send({ type: "task.confirm", graphId: task.graphId, revision: task.revision });
    return client.send({ type: "run.start", graphId: task.graphId, baseFrom: null });
  };

  // 第一个进程跑一次，留下已有运行。
  const first = new FrontendClient(
    serviceTransport(createService({ root: project, dataDir, events: new EventStream() })),
    { client: "boss-cli" },
  );
  await first.open();
  await startOne(first, "第一个");

  // 第二个进程：打开时已有运行，再启动新运行。
  const events = new EventStream();
  const second = new FrontendClient(
    serviceTransport(createService({ root: project, dataDir, events })),
    { client: "boss-cli" },
  );
  await second.open();
  const selectedAtOpen = second.runId;
  const started = await startOne(second, "第二个");
  await second.waitFor(() => second.stats.events > 0, 3_000);
  const received = second.stats.events;
  // 显式点名某次运行时才按运行过滤：run watch 不该被别的运行打断。
  await second.reload({ runId: selectedAtOpen });
  await second.close();

  assert.deepEqual(
    {
      // 打开时选中的是旧运行。
      hadPriorRun: typeof selectedAtOpen === "string",
      startedNewRun: typeof started.result?.runId === "string",
      // 新运行的事件必须送达，尽管订阅建立时选中的不是它。
      receivedNewRunEvents: received > 0,
      bufferedKinds: events.snapshotBuffer().map((event) => event.kind),
    },
    {
      hadPriorRun: true,
      startedNewRun: true,
      receivedNewRunEvents: true,
      bufferedKinds: ["run.started", "run.finished"],
    },
  );
});

test("retry_rejoin_keeps_pane_identity_and_swaps_the_attempt", () => {
  // 重试后的窗格用同一个 paneId、新的 attemptId 重新入列。
  const first = viewFromSnapshot(
    snapshotFixture({
      panes: [
        paneSnapshot({
          pendingApprovals: [
            {
              ref: requestRef(),
              title: "写入 src/export/a.ts",
              command: "write",
              scope: "src/export/",
            },
          ],
          entries: [
            { id: "e1", kind: "message", text: "第一次尝试", time: "10:00", source: "member", progress: true },
          ],
        }),
        paneSnapshot({ paneId: "pane_spec", nodeId: "spec", role: "analysis", attemptId: "att_spec_1", sessionId: "sess_spec" }),
      ],
    }),
  );
  // 用户在重试前翻过窗格：本地状态必须跨重试保留。
  // 浏览动作由 reduceView 改状态（handleUiAction 只返回命令）。
  let browsed = reduceView(first, { type: "scroll", paneId: "pane_implement", delta: 2 });
  browsed = reduceView(browsed, { type: "search", paneId: "pane_implement", query: "导出" });
  browsed = reduceView(browsed, { type: "expand", paneId: "pane_implement" });

  const rejoined = applyBackendEvent(
    browsed,
    backendEvent(
      9,
      "pane.joined",
      {
        pane: paneSnapshot({
          attemptId: "att_impl_2",
          sessionId: "sess_impl_2",
          status: "waiting",
          capabilities: ["observe"],
          entries: [
            { id: "e9", kind: "message", text: "第二次尝试", time: "10:30", source: "member", progress: true },
          ],
          lastProgressAt: "10:30",
        }),
      },
      { origin: "scheduler", source: "backend" },
    ),
  );
  const paneAfter = rejoined.panes.find((entry) => entry.id === "pane_implement");

  assert.deepEqual(
    {
      paneCount: rejoined.panes.length,
      position: rejoined.panes.map((entry) => entry.id),
      active: rejoined.activePaneId,
      // 新尝试的路由与能力取代旧尝试。
      attemptId: paneAfter.attemptId,
      sessionId: paneAfter.sessionId,
      status: paneAfter.status,
      capabilities: paneAfter.capabilities,
      entries: paneAfter.entries.map((entry) => entry.text),
      lastProgressAt: paneAfter.lastProgressAt,
      // 旧尝试的待决请求不能挂在新尝试上。
      pendingApprovals: paneAfter.pendingApprovals.length,
      canSend: paneAfter.canSend,
      // 本地浏览状态跨重试保留。
      local: [paneAfter.scrollOffset, paneAfter.search, paneAfter.expanded],
    },
    {
      paneCount: 2,
      position: ["pane_implement", "pane_spec"],
      active: "pane_implement",
      attemptId: "att_impl_2",
      sessionId: "sess_impl_2",
      status: "waiting",
      capabilities: ["observe"],
      entries: ["第二次尝试"],
      lastProgressAt: "10:30",
      pendingApprovals: 0,
      canSend: false,
      local: [2, "导出", true],
    },
  );
});

test("rejoin_with_an_incomplete_pane_leaves_the_view_untouched", () => {
  const view = viewFromSnapshot(snapshotFixture());
  const broken = applyBackendEvent(
    view,
    backendEvent(9, "pane.joined", { pane: { paneId: "pane_implement" } }, { origin: "scheduler", source: "backend" }),
  );
  // 新窗格照常追加，且不能改动已有窗格。
  const added = applyBackendEvent(
    view,
    backendEvent(
      9,
      "pane.joined",
      { pane: paneSnapshot({ paneId: "pane_new", attemptId: "att_new", status: "done" }) },
      { origin: "scheduler", source: "backend" },
    ),
  );
  const original = view.panes[0];

  assert.deepEqual(
    {
      untouched: broken === view,
      addedIds: added.panes.map((entry) => entry.id),
      originalUntouched: [
        added.panes[0].attemptId,
        added.panes[0].status,
        added.panes[0].entries.length,
        original.attemptId,
        original.status,
        original.entries.length,
      ],
    },
    {
      untouched: true,
      addedIds: ["pane_implement", "pane_new"],
      originalUntouched: ["att_impl_1", "running", 1, "att_impl_1", "running", 1],
    },
  );

  // 守卫要挡住 paneFromSnapshot 会解引用的每一处：漏掉一处，畸形事件就会
  // 抛错并打断订阅循环（客户端的 applyBackendEvent 外面没有 try/catch）。
  const malformed = {
    "screen 缺 lines": { screen: { columns: 40, rows: 3 } },
    "screen 是字符串": { screen: "oops" },
    "待决请求含 null": { pendingApprovals: [null] },
    "条目不是数组": { entries: "x" },
    "能力不是数组": { capabilities: "observe" },
    "状态不认识": { status: "exploded" },
  };
  const thrown = {};
  for (const [name, over] of Object.entries(malformed)) {
    try {
      const after = applyBackendEvent(
        view,
        backendEvent(
          9,
          "pane.joined",
          { pane: paneSnapshot({ paneId: "pane_bad", ...over }) },
          { origin: "scheduler", source: "backend" },
        ),
      );
      thrown[name] = after === view ? "untouched" : "applied";
    } catch (error) {
      thrown[name] = `threw:${error.constructor.name}`;
    }
  }

  assert.deepEqual(thrown, {
    "screen 缺 lines": "untouched",
    "screen 是字符串": "untouched",
    "待决请求含 null": "untouched",
    "条目不是数组": "untouched",
    "能力不是数组": "untouched",
    "状态不认识": "untouched",
  });
});

test("a_failed_or_blocked_pane_never_shows_as_running", () => {
  // 契约的 PaneStatus 有七档；failed / blocked 不能折叠成 done 或 running，
  // 否则用户看到的会是"成员还在跑"，而它其实已经失败了。
  const view = viewFromSnapshot(snapshotFixture());
  const seen = {};
  for (const status of ["failed", "blocked"]) {
    const after = applyBackendEvent(
      view,
      backendEvent(9, "pane.status", { paneId: "pane_implement", status }, { origin: "member" }),
    );
    seen[status] = [after.panes[0].status, after !== view];
  }
  // 重试回来的窗格带着失败状态：守卫不能因为状态不认识就整条丢弃。
  const rejoined = applyBackendEvent(
    view,
    backendEvent(
      9,
      "pane.joined",
      { pane: paneSnapshot({ attemptId: "att_impl_2", status: "blocked" }) },
      { origin: "scheduler", source: "backend" },
    ),
  );

  assert.deepEqual(
    { seen, rejoin: [rejoined.panes[0].attemptId, rejoined.panes[0].status] },
    {
      seen: { failed: ["failed", true], blocked: ["blocked", true] },
      rejoin: ["att_impl_2", "blocked"],
    },
  );
});

// ---- 提示器必须把回执状态告诉用户（指导文档 2026-12-15-opencode） ----

/** 一条带真实 paneId 的 request.created 事件。 */
const createdFor = (seq, ref, text, command, paneId) =>
  backendEvent(seq, "request.created", {
    paneId,
    requestRef: ref,
    text,
    command,
    scope: null,
  });

test("a_rejected_decision_is_reported_with_its_reason", async () => {
  const { createDecisionPrompter } = await import("../dist/frontend/cli-shell.js");
  const permit = requestRef();
  const transport = fakeTransport(snapshotFixture(), []);
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();
  transport.setReceipt(() => ({
    status: "rejected",
    code: "ERR_CAPABILITY_REQUIRED",
    detail: "pane_lead has no approve capability",
  }));
  transport.push(createdFor(6, permit, "写入 hello.txt", "write hello.txt", "pane_implement"));

  const asked = [];
  const shown = [];
  const prompter = createDecisionPrompter(
    client,
    async (question, fallback) => {
      asked.push(question);
      return "y";
    },
    false,
  );
  const originalLog = console.log;
  console.log = (...parts) => shown.push(parts.join(" "));
  try {
    await prompter.drain();
  } finally {
    console.log = originalLog;
  }
  const text = shown.join("\n");

  assert.deepEqual(
    {
      // 明确拒绝必须让用户看到：哪个节点、什么动作、为什么。
      mentionsCode: text.includes("ERR_CAPABILITY_REQUIRED"),
      mentionsReason: text.includes("pane_lead has no approve capability"),
      mentionsRequest: text.includes("写入 hello.txt"),
      commands: transport.calls.execute.length,
    },
    { mentionsCode: true, mentionsReason: true, mentionsRequest: true, commands: 1 },
  );
  await client.close();
});

test("a_decision_that_produces_no_command_is_reported_not_swallowed", async () => {
  // 窗格缺 approve 能力时 managementCommands 生成零条命令：这不是"成功"，
  // 也不是"用户没答"，必须如实说明。
  const { createDecisionPrompter } = await import("../dist/frontend/cli-shell.js");
  const permit = requestRef();
  const noApprove = paneSnapshot({ capabilities: ["observe"] });
  const transport = fakeTransport(snapshotFixture({ panes: [noApprove] }), []);
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();
  transport.push(createdFor(6, permit, "写入 hello.txt", "write hello.txt", "pane_implement"));

  const shown = [];
  const prompter = createDecisionPrompter(client, async () => "y", false);
  const originalLog = console.log;
  console.log = (...parts) => shown.push(parts.join(" "));
  try {
    await prompter.drain();
  } finally {
    console.log = originalLog;
  }
  const text = shown.join("\n");

  assert.deepEqual(
    {
      commands: transport.calls.execute.length,
      // 零条命令要说出来，不能静默。
      saysNothingSent: text.includes("没有发出") || text.includes("未发出") || text.includes("无法"),
      mentionsRequest: text.includes("写入 hello.txt"),
    },
    { commands: 0, saysNothingSent: true, mentionsRequest: true },
  );
  await client.close();
});

test("a_rejected_decision_does_not_loop_and_is_asked_again_only_after_a_refresh", async () => {
  const { createDecisionPrompter } = await import("../dist/frontend/cli-shell.js");
  const permit = requestRef();
  const transport = fakeTransport(snapshotFixture(), []);
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();
  transport.setReceipt(() => ({
    status: "rejected",
    code: "ERR_CAPABILITY_REQUIRED",
    detail: "no approve capability",
  }));
  transport.push(createdFor(6, permit, "写入 hello.txt", "write hello.txt", "pane_implement"));

  let asks = 0;
  const prompter = createDecisionPrompter(
    client,
    async () => {
      asks += 1;
      return "y";
    },
    false,
  );
  const originalLog = console.log;
  console.log = () => {};
  try {
    // 同一请求仍在待决列表里：反复 drain 不能自动重发。
    await prompter.drain();
    await prompter.drain();
    await prompter.drain();
  } finally {
    console.log = originalLog;
  }

  assert.deepEqual(
    {
      asks,
      commands: transport.calls.execute.length,
    },
    // 只问一次、只发一条：失败后不循环重发。
    { asks: 1, commands: 1 },
  );
  await client.close();
});

test("an_unknown_outcome_is_reported_as_unknown_not_as_success", async () => {
  const { createDecisionPrompter } = await import("../dist/frontend/cli-shell.js");
  const permit = requestRef();
  const transport = fakeTransport(snapshotFixture(), []);
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();
  // 传输失败或回执 commandId 不符：客户端合成 status "unknown"。
  transport.setReceipt(() => {
    throw new Error("transport down");
  });
  transport.push(createdFor(6, permit, "写入 hello.txt", "write hello.txt", "pane_implement"));

  const shown = [];
  const prompter = createDecisionPrompter(client, async () => "y", false);
  const originalLog = console.log;
  console.log = (...parts) => shown.push(parts.join(" "));
  try {
    await prompter.drain();
  } finally {
    console.log = originalLog;
  }
  const text = shown.join("\n");

  assert.deepEqual(
    {
      saysUnknown: text.includes("未知") || text.includes("unknown"),
      // 不能声称成功。
      claimsSuccess: text.includes("已批准") || text.includes("已记录"),
    },
    { saysUnknown: true, claimsSuccess: false },
  );
  await client.close();
});

test("a_concurrent_drain_does_not_ask_the_same_request_twice", async () => {
  // onChange 每次事件都会并发触发 `void prompter.drain()`：登记必须发生在
  // **提问前**，否则第一个 drain 还在等用户回答时，第二个会再问一遍。
  const { createDecisionPrompter } = await import("../dist/frontend/cli-shell.js");
  const permit = requestRef();
  const transport = fakeTransport(snapshotFixture(), []);
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();
  transport.push(createdFor(6, permit, "写入 hello.txt", "write hello.txt", "pane_implement"));

  let asks = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const prompter = createDecisionPrompter(
    client,
    async () => {
      asks += 1;
      // 第一次提问卡住：模拟用户还没回答。
      await gate;
      return "y";
    },
    false,
  );
  const first = prompter.drain();
  // 等第一个 drain 走到 prompt，再并发触发第二次。
  await new Promise((resolve) => setTimeout(resolve, 20));
  const second = prompter.drain();
  release();
  await Promise.all([first, second]);

  assert.deepEqual(
    { asks, commands: transport.calls.execute.length },
    { asks: 1, commands: 1 },
  );
  await client.close();
});

test("an_unowned_request_still_decides_when_the_pane_cannot_be_found", async () => {
  // 事件带的 paneId 与快照里的窗格对不上（单会话实际是 pane_lead，事件仍发
  // pane_edit）：请求被登记为未归属。未归属请求必须仍能决定（既有契约），所以
  // 本地找不到对应窗格时不能拦下——仍按未归属发出，由后端复核并由回执报告。
  const { createDecisionPrompter } = await import("../dist/frontend/cli-shell.js");
  const permit = requestRef();
  const transport = fakeTransport(snapshotFixture({ panes: [] }), []);
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();
  transport.push(createdFor(6, permit, "写入 hello.txt", "write hello.txt", "pane_edit"));

  const prompter = createDecisionPrompter(client, async () => "y", false);
  const originalLog = console.log;
  console.log = () => {};
  try {
    await prompter.drain();
  } finally {
    console.log = originalLog;
  }

  assert.deepEqual(
    { commands: transport.calls.execute.map((envelope) => envelope.type) },
    { commands: ["request.approve"] },
  );
  await client.close();
});

test("a_request_whose_pane_lacks_approve_is_not_sent", async () => {
  // 事件发的 paneId 在视图里找不到，但按 nodeId 能找到真实窗格（pane_lead），
  // 而它没有 approve 能力：不能发命令——未归属请求的 allowed() 恒为 true，
  // 不核验就会把注定被后端拒的命令发出去。
  const { createDecisionPrompter } = await import("../dist/frontend/cli-shell.js");
  const permit = requestRef();
  const readOnly = snapshotFixture({
    panes: [paneSnapshot({ paneId: "pane_lead", capabilities: ["observe"] })],
  });
  const transport = fakeTransport(readOnly, []);
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();
  transport.push(createdFor(6, permit, "写入 hello.txt", "write hello.txt", "pane_edit"));

  const shown = [];
  const prompter = createDecisionPrompter(client, async () => "y", false);
  const originalLog = console.log;
  console.log = (...parts) => shown.push(parts.join(" "));
  try {
    await prompter.drain();
  } finally {
    console.log = originalLog;
  }
  const text = shown.join(String.fromCharCode(10));

  assert.deepEqual(
    {
      commands: transport.calls.execute.length,
      namesThePane: text.includes("pane_lead"),
      namesTheCapability: text.includes("approve"),
    },
    { commands: 0, namesThePane: true, namesTheCapability: true },
  );
  await client.close();
});

test("watch_tui_leaves_stdin_paused_so_the_process_can_exit", async () => {
  // `input.resume()` 让 stdin 进入 flowing；finally 只 off('data') 不 pause 的话
  // 事件循环不空，进程一直挂着（后端用 ConPTY 实测 active handles: flowing=true）。
  const { watchTui } = await import("../dist/cli/watch-tui.js");
  const input = process.stdin;
  const out = process.stdout;
  const original = {
    inTTY: input.isTTY,
    outTTY: out.isTTY,
    columns: out.columns,
    rows: out.rows,
    setRawMode: input.setRawMode,
    write: out.write,
  };
  let rawAfter = null;
  try {
    input.isTTY = true;
    out.isTTY = true;
    out.columns = 80;
    out.rows = 24;
    input.setRawMode = (value) => {
      rawAfter = value;
      return input;
    };
    out.write = () => true;
    input.resume();

    const view = { async start() {}, async read() { return null; }, close() {} };
    const running = watchTui(view);
    setTimeout(() => input.emit("data", Buffer.from("q")), 120);
    await running;

    assert.deepEqual(
      { paused: input.isPaused(), raw: rawAfter },
      // stdin 归还为暂停、raw mode 关掉：进程才能自然退出。
      { paused: true, raw: false },
    );
  } finally {
    input.isTTY = original.inTTY;
    out.isTTY = original.outTTY;
    out.columns = original.columns;
    out.rows = original.rows;
    if (original.setRawMode) input.setRawMode = original.setRawMode;
    else delete input.setRawMode;
    out.write = original.write;
    input.pause();
  }
});

test("tui_lines_are_fitted_by_display_width_not_code_units", async () => {
  // CJK 在终端里占 2 列但 JS 里是 1 个码元：按 slice/padEnd 算会让每行超宽，
  // 真实 100 列终端里逐行折行错位。
  const { fitLine, lineWidth } = await import("../dist/cli/watch-tui.js");
  const cases = [
    // [输入, 目标列数, 期望结果]
    ["中文abc", 6, "中文ab"],
    ["中文abc", 7, "中文abc"],
    ["中文abc", 9, "中文abc  "],
    ["abc", 6, "abc   "],
    ["", 3, "   "],
    ["超长中文内容需要被裁掉", 8, "超长中文"],
    // 表情占 2 列：裁到 3 列时不能停在半个表情中间。
    ["a😀b", 3, "a😀"],
    ["a😀b", 4, "a😀b"],
  ];
  const actual = cases.map(([text, columns]) => {
    const fitted = fitLine(text, columns);
    return { fitted, width: lineWidth(fitted), columns };
  });

  assert.deepEqual(
    actual,
    cases.map(([, columns, expected]) => ({
      fitted: expected,
      width: columns,
      columns,
    })),
  );
});

test("tui_never_emits_a_line_wider_than_the_terminal", async () => {
  // 必须走 watchTui 的真实输出：只验 fitLine 等于自己验自己。
  // renderView 内部按码元补齐会产出超宽行，TUI 层要统一归一化到正好 columns 列。
  const { watchTui, lineWidth } = await import("../dist/cli/watch-tui.js");
  const input = process.stdin;
  const out = process.stdout;
  const original = {
    inTTY: input.isTTY, outTTY: out.isTTY,
    columns: out.columns, rows: out.rows,
    setRawMode: input.setRawMode, write: out.write,
  };
  try {
    input.isTTY = true; out.isTTY = true;
    out.columns = 40; out.rows = 12;
    input.setRawMode = () => input;
    const written = [];
    out.write = (chunk) => { written.push(String(chunk)); return true; };
    input.resume();

    const view = {
      async start() {},
      async read() {
        return viewFromSnapshot(
          snapshotFixture({
            panes: [
              paneSnapshot({
                role: "测试角色",
                product: "产品",
                entries: [
                  { id: "e1", kind: "message", text: "这是一段很长的中文内容用来测试宽度是否正确", time: "10:00", source: "member", progress: true },
                ],
              }),
            ],
          }),
        );
      },
      close() {},
    };
    const running = watchTui(view);
    setTimeout(() => input.emit("data", Buffer.from("q")), 150);
    await running;

    // 画面是光标归位之后那一整块写入（末尾的 "q 退出" 是另一次写入，不算）。
    const home = written.findIndex((chunk) => chunk.includes(String.fromCharCode(27) + "[H"));
    const frame = home >= 0 ? (written[home + 1] ?? "") : "";
    const lines = frame.split(String.fromCharCode(10));
    const widths = lines.map((line) => lineWidth(line));

    assert.deepEqual(
      {
        everyLineExact: widths.every((w) => w === 40),
        widest: Math.max(...widths),
        lineCount: lines.length,
      },
      { everyLineExact: true, widest: 40, lineCount: 12 },
    );
  } finally {
    input.isTTY = original.inTTY; out.isTTY = original.outTTY;
    out.columns = original.columns; out.rows = original.rows;
    if (original.setRawMode) input.setRawMode = original.setRawMode;
    else delete input.setRawMode;
    out.write = original.write;
    input.pause();
  }
});

test("render_view_output_is_exact_display_width_at_every_size", async () => {
  // 必须走 renderView 的真实输出：只验 fitColumns 等于自己验自己。
  // CJK 与表情在终端里占 2 列但 JS 里只有 1 个码元——按码元切会让每行超宽，
  // 真实终端里逐行折行错位。
  const { lineWidth } = await import("../dist/ui/text-width.js");

  // 先钉住量尺本身：量尺错了，渲染与断言会一起错。
  assert.deepEqual(
    {
      cjk: lineWidth("中文"),
      ascii: lineWidth("abc"),
      emoji: lineWidth("😀"),
      combining: lineWidth("e\u0301"),
      zeroWidth: lineWidth("\u200d"),
    },
    { cjk: 4, ascii: 3, emoji: 2, combining: 1, zeroWidth: 0 },
  );

  const terminal = paneSnapshot({
    paneId: "pane_term",
    nodeId: "cases",
    attemptId: "att_cases_1",
    sessionId: "sess_cases",
    role: "测试角色",
    source: "terminal",
    attach: "observing",
    capabilities: ["observe", "takeover"],
    entries: [],
    lastProgressAt: null,
    screen: {
      columns: 30,
      rows: 3,
      lines: ["$ 中文😀命令", "输出结果很长的中文行", ""],
      alternateScreen: false,
    },
  });
  const view = viewFromSnapshot(
    snapshotFixture({
      run: runHeader({ status: "awaiting_user", unresolvedRequests: 2 }),
      panes: [
        paneSnapshot({
          role: "实现角色",
          product: "产品名称",
          entries: [
            {
              id: "e1",
              kind: "message",
              text: "这是一段很长的中文内容用来测试宽度是否正确",
              time: "10:00",
              source: "member",
              progress: true,
            },
            {
              id: "e2",
              kind: "tool",
              text: "读取文件 src/导出/数据.csv 并校验😀",
              time: "10:01",
              source: "member",
              progress: true,
            },
          ],
        }),
        terminal,
      ],
    }),
  );

  const sizes = [
    [40, 12],
    [33, 10],
    [100, 30],
    [21, 8],
  ];
  const loneSurrogate = (line) =>
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
      line,
    );
  const actual = sizes.map(([columns, rows]) => {
    const frame = renderView(view, { columns, rows });
    const widths = frame.lines.map((line) => lineWidth(line));
    return {
      columns,
      lineCount: frame.lines.length,
      widest: Math.max(...widths),
      narrowest: Math.min(...widths),
      overWide: widths.filter((width) => width > columns).length,
      halfCharacter: frame.lines.some(loneSurrogate),
    };
  });

  assert.deepEqual(
    actual,
    sizes.map(([columns, rows]) => ({
      columns,
      lineCount: rows,
      widest: columns,
      narrowest: columns,
      overWide: 0,
      halfCharacter: false,
    })),
  );
});

test("render_view_truncates_by_display_width_without_splitting_a_wide_character", () => {
  // 单窗格 40 列：行文本是 " [message] "（11 列）加中文（每字 2 列），
  // 放得下 14 个字（39 列），第 15 个字放不下就停，再补 1 个空格到 40 列。
  const view = viewFromSnapshot(
    snapshotFixture({
      panes: [
        paneSnapshot({
          role: "实现角色",
          product: "产品名称",
          entries: [
            {
              id: "e1",
              kind: "message",
              text: "这是一段很长的中文内容用来测试宽度是否正确",
              time: "10:00",
              source: "member",
              progress: true,
            },
          ],
        }),
      ],
    }),
  );
  const frame = renderView(view, { columns: 40, rows: 12 });
  const row = frame.lines.find((line) => line.startsWith(" [message] "));

  assert.equal(row, " [message] 这是一段很长的中文内容用来测 ");
});

test("home_last_delivery_reports_business_status", async () => {
  // 命令完成 ≠ 交付成功：菜单 2 曾读 `result.result.delivery.status`（多一层），
  // 读不到就把命令状态 `completed` 当成交付状态显示给用户。
  const { formatDeliveryReceipt, readDeliveryReceipt } = await import(
    "../dist/frontend/cli-shell.js"
  );
  const receipt = (over = {}) => ({
    commandId: "c1",
    type: "delivery.approve",
    acceptedAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:00:01.000Z",
    status: "completed",
    detail: null,
    code: null,
    result: null,
    ...over,
  });

  const blocked = receipt({
    status: "completed",
    detail: "缺少前置文件 a.txt",
    result: {
      runId: "run_1",
      decision: "approve",
      status: "blocked",
      operations: [],
      applied: 0,
      conflicted: 0,
    },
  });
  const blockedText = formatDeliveryReceipt(blocked).join("\n");
  assert.match(blockedText, /blocked/);
  assert.doesNotMatch(blockedText, /交付：completed/);
  // 前置依赖缺什么要看得见，不能只说"失败"。
  assert.match(blockedText, /缺少前置文件 a\.txt/);

  const cases = {
    denied: receipt({
      result: { runId: "run_1", decision: "deny", status: "denied", operations: [], applied: 0, conflicted: 0 },
    }),
    conflict: receipt({
      result: {
        runId: "run_1",
        decision: "approve",
        status: "conflict",
        operations: [
          { path: "a.txt", status: "conflict" },
          { path: "b.txt", status: "applied" },
        ],
        applied: 1,
        conflicted: 1,
      },
    }),
    applied: receipt({
      result: {
        runId: "run_1",
        decision: "approve",
        status: "applied",
        operations: [{ path: "a.txt", status: "applied" }],
        applied: 1,
        conflicted: 0,
      },
    }),
    // 旧的嵌套形状已不再产出，但换接时读方不能断。
    legacyNested: receipt({ result: { delivery: { status: "applied" } } }),
    // 命令没完成：没有业务状态可读，不许把命令状态当交付状态显示。
    rejected: receipt({ status: "rejected", code: "ERR_RUN_UNKNOWN", detail: "unknown run" }),
    failed: receipt({ status: "failed", detail: "写入失败" }),
    unknown: receipt({ status: "unknown", detail: null, code: null }),
    // 命令完成但结果里没有交付状态：标未核实，调用方去重取该运行。
    noStatus: receipt({ result: { runId: "run_1" } }),
  };

  const actual = {
    denied: formatDeliveryReceipt(cases.denied).join("\n"),
    conflict: formatDeliveryReceipt(cases.conflict).join("\n"),
    applied: formatDeliveryReceipt(cases.applied).join("\n"),
    legacyNested: formatDeliveryReceipt(cases.legacyNested).join("\n"),
    rejected: formatDeliveryReceipt(cases.rejected).join("\n"),
    failed: formatDeliveryReceipt(cases.failed).join("\n"),
    unknown: formatDeliveryReceipt(cases.unknown).join("\n"),
    noStatus: formatDeliveryReceipt(cases.noStatus).join("\n"),
    unverified: readDeliveryReceipt(cases.noStatus).unverified,
    rejectedStatus: readDeliveryReceipt(cases.rejected).status,
    conflictOperations: readDeliveryReceipt(cases.conflict).operations,
  };

  assert.deepEqual(actual, {
    denied: "交付：denied\n已写入 0 个，冲突 0 个",
    conflict:
      "交付：conflict\n已写入 1 个，冲突 1 个\n  conflict a.txt\n  applied b.txt",
    applied: "交付：applied\n已写入 1 个，冲突 0 个\n  applied a.txt",
    legacyNested: "交付：applied",
    rejected: "交付命令被拒绝：unknown run",
    failed: "交付命令失败：写入失败",
    unknown: "交付命令结果未知：未说明原因",
    noStatus: "交付：结果未核实（回执里没有交付状态）",
    unverified: true,
    rejectedStatus: null,
    conflictOperations: [
      { path: "a.txt", status: "conflict" },
      { path: "b.txt", status: "applied" },
    ],
  });
  // 命令没完成时任何一行都不许出现"交付："。
  for (const key of ["rejected", "failed", "unknown"]) {
    assert.doesNotMatch(actual[key], /交付：/);
  }
});

test("streams_is_scoped_to_runs_this_channel_started", async () => {
  // `streams(runId)` 只看事件通道存在与否会在独立观察者那里说谎：它没有
  // 发起运行的进程的事件连接，订阅一个别处启动的运行只会得到空流，而
  // `clientViewSource.read()` 反复返回本进程的视图——画面永远不动。
  const { serviceTransport } = await import("../dist/frontend/service-transport.js");
  const { createService } = await import("../dist/backend/service.js");
  const { EventStream } = await import("../dist/backend/event-stream.js");
  const { mkdir, writeFile } = await import("node:fs/promises");
  const dir = await withTempDir("boss-t13-streams-");
  const root = path.join(dir, "proj");
  const dataDir = path.join(dir, "data");
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, "readme.md"), "# demo\n", "utf8");

  const service = createService({ root, dataDir, events: new EventStream() });
  const transport = serviceTransport(service);

  const actual = {
    // 不传参：本进程有事件通道。
    noArgument: transport.streams?.() === true,
    // 点名一个本通道从未启动过的运行：必须为 false，观察者退回轮询。
    neverStarted: transport.streams?.("run_1") === true,
    // 没有事件通道的服务：无论传不传都是 false。
    noChannel: serviceTransport(createService({ root, dataDir })).streams?.() === true,
  };

  assert.deepEqual(actual, {
    noArgument: true,
    neverStarted: false,
    noChannel: false,
  });
  service.close();
});

test("the_snapshot_observer_keeps_local_browsing_state_across_reloads", async () => {
  // `client.reload` 每次整份重建视图，焦点、搜索、展开和滚动位置都会归零。
  // 独立观察器每 250ms 重取一次——不保留的话，用户翻到的位置会被刷掉。
  const { snapshotViewSource } = await import("../dist/cli/watch-tui.js");
  const first = snapshotFixture({
    panes: [
      paneSnapshot({
        entries: [
          { id: "e1", kind: "message", text: "第一条", time: "10:00", source: "member", progress: true },
          { id: "e2", kind: "tool", text: "第二条", time: "10:01", source: "member", progress: true },
          { id: "e3", kind: "result", text: "第三条", time: "10:02", source: "member", progress: true },
        ],
      }),
    ],
  });
  const transport = fakeTransport(first, []);
  const client = new FrontendClient(transport);
  await client.open();

  const source = snapshotViewSource(client, "run_1");
  await source.start();
  const before = await source.read();
  // 用户翻阅：滚动到第二条、展开工具条目、搜索某个词。
  before.panes[0].scrollOffset = 1;
  before.panes[0].expanded = true;
  before.panes[0].search = "第二条";
  before.activePaneId = before.panes[0].id;

  // 下一帧：后端多了一条结果，其余不变。
  transport.snapshots = [
    {
      ...first,
      panes: [
        {
          ...first.panes[0],
          entries: [
            ...first.panes[0].entries,
            { id: "e4", kind: "result", text: "第四条", time: "10:03", source: "member", progress: true },
          ],
        },
      ],
    },
  ];
  const after = await source.read();

  assert.deepEqual(
    {
      keptScroll: after.panes[0].scrollOffset,
      keptExpanded: after.panes[0].expanded,
      keptSearch: after.panes[0].search,
      keptActive: after.activePaneId,
      // 后端的新内容照样看得到。
      sawNewEntry: after.panes[0].entries.at(-1).text,
      entryCount: after.panes[0].entries.length,
    },
    {
      keptScroll: 1,
      keptExpanded: true,
      keptSearch: "第二条",
      keptActive: before.panes[0].id,
      sawNewEntry: "第四条",
      entryCount: 4,
    },
  );
  source.close();
  await client.close();
});

test("the_snapshot_observer_reports_an_unknown_run_instead_of_waiting", async () => {
  // 后端对未知运行给 run: null 且不退回最近一次。把它画成"等待窗格"会让
  // 用户一直等一个永远不会来的运行。
  const { snapshotViewSource } = await import("../dist/cli/watch-tui.js");
  const transport = fakeTransport(snapshotFixture(), []);
  const client = new FrontendClient(transport);
  await client.open();

  // 问一条不存在的运行。
  const source = snapshotViewSource(client, "run_missing");
  await source.start();
  const state = await source.read();

  assert.deepEqual(
    { state, notice: source.notice?.() ?? null },
    { state: null, notice: "运行 run_missing 不存在（后端没有这次运行的记录）" },
  );
  source.close();
  await client.close();
});

test("dashboard_browsing_sends_zero_commands", async () => {
  // 同屏管理界面的基本性质：浏览只改本地状态，一个命令都不许发。
  // 两个窗格、两条待决请求；滚动、搜索、展开、切焦点之后命令数仍为 0。
  const { FrontendClient } = await import("../dist/frontend/client.js");
  const permitA = requestRef({ nodeId: "implement", attemptId: "att_impl_1", sessionId: "sess_impl", nativeId: "0" });
  const permitB = requestRef({ nodeId: "cases", attemptId: "att_cases_1", sessionId: "sess_cases", nativeId: "0" });
  const snapshot = snapshotFixture({
    run: runHeader({ status: "awaiting_user", unresolvedRequests: 2 }),
    panes: [
      paneSnapshot({
        paneId: "pane_impl",
        nodeId: "implement",
        attemptId: "att_impl_1",
        sessionId: "sess_impl",
        role: "implementation",
        entries: [
          { id: "e1", kind: "message", text: "开始写导出", time: "10:00", source: "member", progress: true },
          { id: "e2", kind: "tool", text: "读取 src/export/a.ts", time: "10:01", source: "member", progress: true },
        ],
        pendingApprovals: [{ ref: permitA, title: "写入 src/export/a.ts", command: "edit", scope: "src/export/" }],
      }),
      paneSnapshot({
        paneId: "pane_cases",
        nodeId: "cases",
        attemptId: "att_cases_1",
        sessionId: "sess_cases",
        role: "test-author",
        entries: [
          { id: "e3", kind: "message", text: "编写用例", time: "10:02", source: "member", progress: true },
        ],
        pendingApprovals: [{ ref: permitB, title: "写入 tests/a.test.ts", command: "edit", scope: "tests/" }],
      }),
    ],
    requests: [
      { request: permitA, paneId: "pane_impl", kind: "permit", text: "写入 src/export/a.ts", command: "edit", scope: "src/export/", status: "pending" },
      { request: permitB, paneId: "pane_cases", kind: "permit", text: "写入 tests/a.test.ts", command: "edit", scope: "tests/", status: "pending" },
    ],
  });

  const transport = fakeTransport(snapshot, []);
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();

  const before = transport.calls.execute.length;
  // 浏览四类动作：滚动、搜索、展开、切焦点。
  client.browse({ type: "scroll", paneId: "pane_impl", delta: 1 });
  client.browse({ type: "search", paneId: "pane_impl", query: "导出" });
  client.browse({ type: "expand", paneId: "pane_impl" });
  client.browse({ type: "focusPane", paneId: "pane_cases" });
  client.browse({ type: "focus", paneId: "pane_cases", focus: "management" });

  const actual = {
    sent: transport.calls.execute.length - before,
    // 本地状态确实变了。
    scrolled: client.view.panes.find((p) => p.id === "pane_impl").scrollOffset,
    searched: client.view.panes.find((p) => p.id === "pane_impl").search,
    expanded: client.view.panes.find((p) => p.id === "pane_impl").expanded,
    activePane: client.view.activePaneId,
    focus: client.view.focus,
    // 待决请求原样还在：浏览不消费请求。
    approvals: listApprovals(client.view).length,
  };

  assert.deepEqual(actual, {
    sent: 0,
    scrolled: 1,
    searched: "导出",
    expanded: true,
    activePane: "pane_cases",
    focus: "management",
    approvals: 2,
  });
  await client.close();
});

test("reverse_two_permissions_after_focus_change", async () => {
  // 两个成员同 nativeId（真实工具从 0 编号），用户先切窗格再倒序处理：
  // 每个决定必须回到它选中请求所属的那个引用上。
  const { FrontendClient } = await import("../dist/frontend/client.js");
  const keyA = requestRef({ nodeId: "implement", attemptId: "att_impl_1", sessionId: "sess_impl", nativeId: "0" });
  const keyB = requestRef({ nodeId: "cases", attemptId: "att_cases_1", sessionId: "sess_cases", nativeId: "0" });
  const snapshot = snapshotFixture({
    run: runHeader({ status: "awaiting_user", unresolvedRequests: 2 }),
    panes: [
      paneSnapshot({
        paneId: "pane_impl",
        nodeId: "implement",
        attemptId: "att_impl_1",
        sessionId: "sess_impl",
        role: "implementation",
        pendingApprovals: [{ ref: keyA, title: "写入 src/export/a.ts", command: "edit", scope: "src/export/" }],
      }),
      paneSnapshot({
        paneId: "pane_cases",
        nodeId: "cases",
        attemptId: "att_cases_1",
        sessionId: "sess_cases",
        role: "test-author",
        pendingApprovals: [{ ref: keyB, title: "写入 tests/a.test.ts", command: "edit", scope: "tests/" }],
      }),
    ],
    requests: [
      { request: keyA, paneId: "pane_impl", kind: "permit", text: "写入 src/export/a.ts", command: "edit", scope: "src/export/", status: "pending" },
      { request: keyB, paneId: "pane_cases", kind: "permit", text: "写入 tests/a.test.ts", command: "edit", scope: "tests/", status: "pending" },
    ],
  });

  const transport = fakeTransport(snapshot, []);
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();

  // 先切焦点到 B，再倒序：先批 B，后拒 A。
  client.browse({ type: "focusPane", paneId: "pane_cases" });
  await client.act({ type: "approve", requestRef: keyB });
  await client.act({ type: "reject", requestRef: keyA });

  const sent = transport.calls.execute
    .filter((envelope) => envelope.type === "request.approve" || envelope.type === "request.deny")
    .map((envelope) => [envelope.type, requestKey(envelope.payload.request)]);

  assert.deepEqual(sent, [
    ["request.approve", requestKey(keyB)],
    ["request.deny", requestKey(keyA)],
  ]);
  // 焦点切换本身不产生命令。
  assert.equal(transport.calls.execute.filter((e) => e.type === "focusPane").length, 0);
  await client.close();
});

test("start_run_ignores_another_run_finishing_first", async () => {
  // 同屏里多个运行并行是常态。旧实现读单个"最近结束"槽位并只排除启动前
  // 那一次运行——别的运行先结束时会被当成自己的终态。
  const { startRun } = await import("../dist/frontend/cli-shell.js");
  const transport = fakeTransport(snapshotFixture(), []);
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();

  // run.start 必须是后台运行：回执只说"已启动"，终态随事件到达。
  transport.setReceipt((envelope) =>
    envelope.type === "run.start"
      ? { status: "completed", result: { runId: "run_own", graphId: "tg_own", status: "running", background: true } }
      : { status: "completed" },
  );
  const started = [];
  const running = startRun(
    client,
    { type: "run.start", graphId: "tg_own", baseFrom: null },
    (line) => { started.push(line.runId); },
    2_000,
  );

  // 等 run.start 的回执回来。
  await client.sync();
  const ownRunId = "run_own";

  // 另一次运行先结束：它不是本次启动的。
  transport.push(
    backendEvent(6, "run.finished", { runId: "run_other", status: "failed", reason: "别的运行失败了" }, { origin: "scheduler", source: "backend" }),
  );
  await client.sync();
  const notYet = client.finishedOf(ownRunId);

  // 本次运行随后才结束。
  transport.push(
    backendEvent(7, "run.finished", { runId: ownRunId, status: "completed", reason: null }, { origin: "scheduler", source: "backend" }),
  );
  const outcome = await running;

  assert.deepEqual(
    {
      // 别的运行先结束时，本次运行还没到终态。
      notYet,
      // 拿到的终态是本次运行的，不是别人的。
      runId: outcome.runId,
      status: outcome.status,
      reason: outcome.reason ?? null,
      // 别的运行的终态没有被顶掉。
      otherStillRecorded: client.finishedOf("run_other")?.status ?? null,
      // 本次运行的终态被取走。
      ownTaken: client.finishedOf(outcome.runId),
    },
    {
      notYet: null,
      runId: ownRunId,
      status: "completed",
      reason: null,
      otherStillRecorded: "failed",
      ownTaken: null,
    },
  );
  await client.close();
});

test("a_terminal_state_stays_per_run_until_it_is_taken", async () => {
  // 终态按运行各自存一份，取走才消失。
  //
  // 单槽位会被别的运行覆盖，而同屏里多个运行并行是常态。跨视图重载这条我试过
  // 反证：终态到达后 startRun 的等待会先被 notify 唤醒取走，重载再来清空已经
  // 来不及——所以“跨重载不丢”不是这条实现能保证的性质，这里只钉住按运行保存
  // 与取走，不声称更多。
  const { FrontendClient } = await import("../dist/frontend/client.js");
  const transport = fakeTransport(snapshotFixture(), []);
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();

  transport.push(
    backendEvent(6, "run.finished", { runId: "run_a", status: "completed", reason: null }, { origin: "scheduler", source: "backend" }),
  );
  transport.push(
    backendEvent(7, "run.finished", { runId: "run_b", status: "failed", reason: "缺前置文件" }, { origin: "scheduler", source: "backend" }),
  );
  await client.sync();

  const actual = {
    a: client.finishedOf("run_a"),
    b: client.finishedOf("run_b"),
    unknown: client.finishedOf("run_missing"),
    takenA: client.takeFinished("run_a"),
    aAfterTake: client.finishedOf("run_a"),
    bAfterTakingA: client.finishedOf("run_b"),
  };

  assert.deepEqual(actual, {
    a: { runId: "run_a", status: "completed" },
    b: { runId: "run_b", status: "failed", reason: "缺前置文件" },
    unknown: null,
    takenA: { runId: "run_a", status: "completed" },
    aAfterTake: null,
    // 取走 A 不影响 B。
    bAfterTakingA: { runId: "run_b", status: "failed", reason: "缺前置文件" },
  });
  await client.close();
});

test("tui_arrow_keys_do_not_quit_the_observer", async () => {
  // 方向键的字节序列以 ESC 开头（`\u001b[A` / `\u001b[B`）。旧实现按
  // `text.includes(ESC)` 判断退出，于是每按一次方向键观察器就退出——同屏界面
  // 要用方向键翻阅，这条不修就没法用。
  const { watchTui } = await import("../dist/cli/watch-tui.js");
  const input = process.stdin;
  const out = process.stdout;
  const original = {
    inTTY: input.isTTY, outTTY: out.isTTY,
    columns: out.columns, rows: out.rows,
    setRawMode: input.setRawMode, write: out.write,
  };
  try {
    input.isTTY = true; out.isTTY = true;
    out.columns = 60; out.rows = 16;
    input.setRawMode = () => input;
    out.write = () => true;
    input.resume();

    let reads = 0;
    const view = {
      async start() {},
      async read() { reads += 1; return null; },
      close() {},
    };
    const running = watchTui(view);
    // 方向键、PageUp/PageDown、Home/End 都不该让它退出。
    for (const sequence of ["\u001b[A", "\u001b[B", "\u001b[C", "\u001b[D", "\u001b[5~", "\u001b[H"]) {
      input.emit("data", Buffer.from(sequence));
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    // 六个序列各等 120ms，已跨过多轮绘制：仍在运行说明方向键没有触发退出。
    const stillRunning = reads > 1;

    // 真正的退出键：`q`。
    input.emit("data", Buffer.from("q"));
    await running;

    assert.deepEqual(
      {
        // 方向键之后仍在循环里：跨过了不止一轮绘制。
        stillRunningAfterArrows: stillRunning,
        readsMoreThanOne: reads > 1,
      },
      { stillRunningAfterArrows: true, readsMoreThanOne: true },
    );
  } finally {
    input.isTTY = original.inTTY; out.isTTY = original.outTTY;
    out.columns = original.columns; out.rows = original.rows;
    if (original.setRawMode) input.setRawMode = original.setRawMode;
    else delete input.setRawMode;
    out.write = original.write;
    input.pause();
  }
});

test("dashboard_distinguishes_what_each_pane_is_waiting_for", async () => {
  // 等依赖、运行、等许可、等答复、待验收、失败、阻塞、结束是八件不同的事。
  // 笼统说"等待中"会让用户不知道该不该动手。
  const { stageOf, stageLabel } = await import("../dist/ui/dashboard.js");
  const node = (over = {}) => ({
    nodeId: "implement",
    title: "实现",
    role: "implementation",
    status: "running",
    dependsOn: [],
    attemptIds: [],
    artifactIds: [],
    paneIds: [],
    readScopes: [],
    writeScopes: [],
    ...over,
  });
  const paneWith = (over = {}) => ({
    ...pane("pane_impl", "implementation"),
    ...over,
  });

  const actual = {
    // 节点还没轮到它跑。
    waitingDependency: stageOf(paneWith({ status: "waiting" }), node({ status: "pending", dependsOn: ["spec"] })),
    // 窗格自己在等许可。
    awaitingPermission: stageOf(paneWith({ status: "awaiting_permission" }), node()),
    // 等的是澄清：只能靠回答处理。
    awaitingAnswer: stageOf(
      paneWith({ status: "awaiting_user", pendingApprovals: [{ ref: requestRef({ kind: "ask" }), title: "要不要保留换行" }] }),
      node(),
    ),
    // awaiting_user 但待决的是许可：仍按等许可说。
    awaitingPermissionViaUser: stageOf(
      paneWith({ status: "awaiting_user", pendingApprovals: [{ ref: requestRef({ kind: "permit" }), title: "写入" }] }),
      node(),
    ),
    running: stageOf(paneWith({ status: "running" }), node()),
    awaitingVerification: stageOf(paneWith({ status: "waiting" }), node({ status: "running" })),
    failed: stageOf(paneWith({ status: "failed" }), node()),
    blocked: stageOf(paneWith({ status: "blocked" }), node()),
    finished: stageOf(paneWith({ status: "done" }), node({ status: "done" })),
  };

  assert.deepEqual(actual, {
    waitingDependency: "waiting-dependency",
    awaitingPermission: "awaiting-permission",
    awaitingAnswer: "awaiting-answer",
    awaitingPermissionViaUser: "awaiting-permission",
    running: "running",
    awaitingVerification: "awaiting-verification",
    failed: "failed",
    blocked: "blocked",
    finished: "finished",
  });
  // 八种说法两两不同。
  const labels = Object.values(actual).map(stageLabel);
  assert.equal(new Set(labels).size, 8, `labels must be distinct: ${labels.join(",")}`);
  assert.deepEqual(labels, ["等依赖", "等许可", "等答复", "等许可", "运行", "待验收", "失败", "阻塞", "结束"]);
});

test("dashboard_pane_title_never_invents_an_identity", async () => {
  const { paneTitle, currentAction } = await import("../dist/ui/dashboard.js");
  const node = {
    nodeId: "implement", title: "实现导出", role: "implementation", status: "running",
    dependsOn: [], attemptIds: [], artifactIds: [], paneIds: [], readScopes: [], writeScopes: [],
  };
  const base = { ...pane("pane_impl", "implementation"), product: "OpenCode" };

  const actual = {
    // 模型没报告就写"模型未报告"，不拿配置值顶替。
    noModel: paneTitle(base, node, "running", null),
    withModel: paneTitle(base, node, "running", "magpie/m"),
    // 没登记的岗位/产品写"未知"，不补一个看起来合理的值。
    unknownIdentity: paneTitle(
      { ...base, role: "", product: "", nodeId: "" },
      undefined,
      "running",
      null,
    ),
    // 当前动作取最近一条工具或结果。
    toolAction: currentAction({
      ...base,
      entries: [
        { id: "e1", kind: "message", text: "开始", time: "10:00", source: "member", progress: true },
        { id: "e2", kind: "tool", text: "修改 lib/convert.js", time: "10:01", source: "member", progress: true },
      ],
    }),
    emptyAction: currentAction({ ...base, entries: [] }),
  };

  assert.deepEqual(actual, {
    noModel: "implementation · OpenCode · 模型未报告 · implement · 实现导出 · 运行",
    withModel: "implementation · OpenCode · magpie/m · implement · 实现导出 · 运行",
    unknownIdentity: "未知岗位 · 未知产品 · 模型未报告 · 未知节点 · 运行",
    toolAction: "工具  修改 lib/convert.js",
    emptyAction: "暂无动作",
  });
});

test("dashboard_management_area_shows_origin_node_scope_and_operation", async () => {
  // 待办区要能让用户确认"我批的是哪一条"：来源、原节点、范围、操作齐全，
  // 选中项按完整引用标出，不按标题或序号。
  const { renderManagementArea } = await import("../dist/ui/dashboard.js");
  const permit = requestRef({ nodeId: "implement", attemptId: "att_impl_1", sessionId: "sess_impl", nativeId: "0" });
  const ask = requestRef({ nodeId: "cases", attemptId: "att_cases_1", sessionId: "sess_cases", nativeId: "0", kind: "ask" });
  const view = createViewState(
    [
      {
        ...pane("pane_impl", "implementation"),
        pendingApprovals: [{ ref: permit, title: "写入 lib/convert.js", command: "edit", scope: "lib/" }],
      },
      {
        ...pane("pane_cases", "test-author"),
        pendingApprovals: [{ ref: ask, title: "要保留末尾换行吗", command: null, scope: null }],
      },
    ],
    runHeader({ status: "awaiting_user", unresolvedRequests: 2 }),
  );

  const none = renderManagementArea(view, null);
  const selected = renderManagementArea(view, listApprovals(view)[0]);

  assert.deepEqual(
    {
      header: none[0],
      counts: none.length,
      showsPermitKind: none.some((line) => line.includes("许可 · 写入 lib/convert.js")),
      showsAskKind: none.some((line) => line.includes("澄清 · 要保留末尾换行吗")),
      showsOrigin: none.some((line) => line.includes("来源 implementation（pane_impl）")),
      showsNode: none.some((line) => line.includes("节点 implement")),
      showsScope: none.some((line) => line.includes("范围 lib/")),
      showsOperation: none.some((line) => line.includes("操作 edit")),
      // 没声明范围就明说，不写成空串。
      undeclaredScope: none.some((line) => line.includes("范围 未声明范围")),
      showsRequestRef: none.some((line) => line.includes("请求 run_1 / att_impl_1 / 0")),
      // 选中项标出。
      selectedMarked: selected.filter((line) => line.startsWith("▶")).length,
    },
    {
      header: "管理区  2 个待决请求",
      counts: 8,
      showsPermitKind: true,
      showsAskKind: true,
      showsOrigin: true,
      showsNode: true,
      showsScope: true,
      showsOperation: true,
      undeclaredScope: true,
      showsRequestRef: true,
      selectedMarked: 1,
    },
  );
});

test("dashboard_decision_feedback_separates_recorded_from_delivered", async () => {
  // 后端回执只说"已记录"，送达由运行侧投递决定——把已记录说成已送达会让
  // 用户以为成员已经动手。五种反馈必须分开。
  const { describeDecision, describeDelivery } = await import(
    "../dist/ui/decision-feedback.js"
  );
  const receipt = (over = {}) => ({
    commandId: "c1",
    type: "request.approve",
    acceptedAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:00:01.000Z",
    status: "completed",
    detail: "approve recorded",
    code: null,
    result: null,
    ...over,
  });

  const actual = {
    noCommand: describeDecision("approve", "写入 lib/convert.js", null, "窗格 pane_impl 没有 approve 能力"),
    refused: describeDecision(
      "approve",
      "写入 lib/convert.js",
      receipt({ status: "rejected", code: "ERR_CAPABILITY_REQUIRED", detail: "no authorisation" }),
    ),
    unknown: describeDecision(
      "approve",
      "写入 lib/convert.js",
      receipt({ status: "unknown", detail: "transport closed" }),
    ),
    accepted: describeDecision("approve", "写入 lib/convert.js", receipt({ status: "accepted" })),
    recorded: describeDecision(
      "approve",
      "写入 lib/convert.js",
      receipt({ result: { runId: "run_1", decision: "approve", file: "D:\decisions\run_1.json" } }),
    ),
    // 送达只在待决条数真的下降时给。
    notDeliveredYet: describeDelivery("approve", "写入 lib/convert.js", 2, 2),
    delivered: describeDelivery("approve", "写入 lib/convert.js", 2, 1),
  };

  assert.deepEqual(actual, {
    noCommand: {
      feedback: "no-command",
      lines: ["「写入 lib/convert.js」批准没有发出命令：窗格 pane_impl 没有 approve 能力"],
    },
    refused: {
      feedback: "refused",
      lines: ["「写入 lib/convert.js」批准未被接受（ERR_CAPABILITY_REQUIRED）：no authorisation"],
    },
    unknown: {
      feedback: "unknown",
      lines: [
        "「写入 lib/convert.js」批准的结果未知：后端是否记录了这条决定无法确认（transport closed）。",
        "不要直接重试：先用同一 commandId 重放核验回执——重放返回原回执，不会重复执行。",
      ],
    },
    accepted: {
      feedback: "recorded",
      lines: ["「写入 lib/convert.js」批准已受理，结果稍后给出"],
    },
    recorded: {
      feedback: "recorded",
      lines: [
        "「写入 lib/convert.js」批准已记录（D:\decisions\run_1.json）",
        "成员是否已收到：以后端运行状态为准；界面此刻无法确认送达。",
      ],
    },
    notDeliveredYet: null,
    delivered: {
      feedback: "delivered",
      lines: ["「写入 lib/convert.js」批准已送达：待决请求从 2 条降到 1 条"],
    },
  });
  // "已记录"绝不能出现"已送达"字样。
  assert.doesNotMatch(actual.recorded.lines.join("\n"), /已送达/);
});

test("dashboard_input_keeps_q_literal_while_typing_a_search", async () => {
  // 输入文本时按字面收录 `q`：搜索框里打 q 不能退出观察器。
  const { handleKey, initialInputState } = await import("../dist/cli/dashboard-input.js");
  const context = {
    focus: "transcript",
    activePaneId: "pane_impl",
    approvals: [],
    paneEntryCount: 3,
  };

  // 浏览阶段：q 退出。
  const browse = handleKey(initialInputState(), "q", context);
  // 搜索阶段：q 是普通字符。
  const opened = handleKey(initialInputState(), "/", context);
  const typed = handleKey(opened.state, "q", context);
  const typedMore = handleKey(typed.state, "uery", context);
  const committed = handleKey(typedMore.state, "\r", context);

  assert.deepEqual(
    {
      browseQ: browse.effects,
      openedMode: opened.state.mode,
      typedQEffects: typed.effects,
      typedSearch: typed.state.draft,
      typedMoreSearch: typedMore.state.draft,
      committedMode: committed.state.mode,
      committedEffects: committed.effects,
    },
    {
      browseQ: [{ type: "quit" }],
      openedMode: "search",
      typedQEffects: [{ type: "searchUpdate", query: "q" }],
      typedSearch: "q",
      typedMoreSearch: "query",
      committedMode: "browse",
      committedEffects: [{ type: "searchEnd", query: "query" }],
    },
  );
});

test("dashboard_input_routes_keys_by_focus_and_never_quits_on_arrows", async () => {
  const { handleKey, initialInputState } = await import("../dist/cli/dashboard-input.js");
  const approval = {
    paneId: "pane_impl",
    role: "implementation",
    title: "写入 lib/convert.js",
    command: "edit",
    scope: "lib/",
    request: requestRef(),
  };
  const approvals = [approval, { ...approval, title: "写入 tests/a.test.js" }];

  const inPane = { focus: "transcript", activePaneId: "pane_impl", approvals, paneEntryCount: 9 };
  const inArea = { focus: "management", activePaneId: "pane_impl", approvals, paneEntryCount: 9 };

  // 方向键在窗格里滚动，不退出。
  const arrow = handleKey(initialInputState(), "\u001b[B", inPane);
  // Tab 切焦点。
  const tab = handleKey(initialInputState(), "\t", inPane);
  // 管理区里方向键移动选中项，不滚动窗格。
  const first = handleKey({ ...initialInputState(), selected: -1 }, "\u001b[B", inArea);
  const second = handleKey(first.state, "\u001b[B", inArea);
  // 不越界：停在最后一条。
  const third = handleKey(second.state, "\u001b[B", inArea);
  // Enter 在管理区查看选中项。
  const enter = handleKey(second.state, "\r", inArea);
  // 未知序列不退出、不猜。
  const unknown = handleKey(initialInputState(), "\u001b[H", inPane);

  assert.deepEqual(
    {
      arrowEffects: arrow.effects,
      tabEffects: tab.effects,
      firstSelected: first.state.selected,
      secondSelected: second.state.selected,
      thirdSelected: third.state.selected,
      enterEffects: enter.effects,
      unknownEffects: unknown.effects,
    },
    {
      arrowEffects: [{ type: "browse", action: { type: "scroll", paneId: "pane_impl", delta: 1 } }],
      tabEffects: [{ type: "focusToggle" }],
      firstSelected: 0,
      secondSelected: 1,
      thirdSelected: 1,
      enterEffects: [{ type: "activateApproval", approval: approvals[1] }],
      unknownEffects: [],
    },
  );
});

test("the_tui_drives_browsing_through_the_input_controller", async () => {
  // 接线：观察器的按键经控制器落成浏览动作，搜索提交后写进窗格，命令数为 0。
  // 输入输出用注入的假流：改动 process.stdin 会干扰同进程里其它测试的发现。
  const { PassThrough } = await import("node:stream");
  const { watchTui, clientViewSource } = await import("../dist/cli/watch-tui.js");
  const { FrontendClient } = await import("../dist/frontend/client.js");
  const transport = fakeTransport(snapshotFixture({ lastSeq: 0 }), []);
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();

  const input = new PassThrough();
  input.isTTY = true;
  let rawAfter = null;
  input.setRawMode = (value) => { rawAfter = value; return input; };
  const output = new PassThrough();
  output.isTTY = true;
  output.columns = 60;
  output.rows = 16;
  output.on("data", () => {});

  const source = clientViewSource(client, "run_1");
  const running = watchTui(source, { input, output });
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  await pause(120);

  const active = () => client.view.panes.find((p) => p.id === client.view.activePaneId);
  const DOWN = String.fromCharCode(27) + "[B";
  const TAB = String.fromCharCode(9);
  const ENTER = String.fromCharCode(13);

  // 方向键滚动当前窗格；Tab 切到管理区。
  input.write(DOWN);
  await pause(80);
  const scrolled = active()?.scrollOffset;
  input.write(TAB);
  await pause(80);
  const focusAfterTab = client.view.focus;

  // 进入搜索并输入含 q 的词：不退出，提交后写进窗格。
  input.write("/");
  await pause(80);
  for (const ch of ["q", "u", "e", "r", "y"]) {
    input.write(ch);
    await pause(40);
  }
  input.write(ENTER);
  await pause(150);
  const searchAfterCommit = active()?.search;

  input.write("q");
  await running;

  assert.deepEqual(
    {
      scrolled,
      focusAfterTab,
      searchAfterCommit,
      // 没有任何命令被发出：浏览只改本地状态。
      commandsSent: transport.calls.execute.length,
      // 退出时归还终端。
      rawAfter,
    },
    {
      scrolled: 1,
      focusAfterTab: "management",
      searchAfterCommit: "query",
      commandsSent: 0,
      rawAfter: false,
    },
  );
  await client.close();
});


test("dashboard_stop_entry_follows_owner_reachable_and_stable_codes", async () => {
  // 入口由 ownerReachable 与活跃状态决定；回执按稳定错误码分类，不靠 detail 文本。
  const { describeStop, canRequestStop, cancellablePanes } = await import("../dist/ui/stop-feedback.js");
  const receipt = (over = {}) => ({
    commandId: "c1",
    type: "run.cancel",
    acceptedAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:00:01.000Z",
    status: "completed",
    detail: null,
    code: null,
    result: null,
    ...over,
  });
  const runHeaderWith = (over = {}) => ({
    ...runHeader(),
    ownerReachable: true,
    ...over,
  });

  const reachable = createViewState(
    [
      { ...pane("pane_impl", "implementation"), capabilities: ["observe", "stop"] },
      { ...pane("pane_cases", "test-author"), capabilities: ["observe"] },
      { ...pane("pane_spec", "analysis") },
    ],
    runHeaderWith({ status: "running" }),
  );
  const unreachable = createViewState(
    [{ ...pane("pane_impl", "implementation"), capabilities: ["observe", "stop"] }],
    runHeaderWith({ status: "running", ownerReachable: false }),
  );
  const finished = createViewState(
    [{ ...pane("pane_impl", "implementation"), capabilities: ["observe", "stop"] }],
    runHeaderWith({ status: "completed" }),
  );

  const actual = {
    canStopImpl: canRequestStop(reachable.panes[0], reachable),
    cannotStopCases: canRequestStop(reachable.panes[1], reachable),
    // 没登记能力时按未登记处理，不替后端判断。
    unknownCapability: canRequestStop(reachable.panes[2], reachable),
    // 属主不可达：入口不给。
    unreachable: canRequestStop(unreachable.panes[0], unreachable),
    // 运行已结束：入口不给。
    finished: canRequestStop(finished.panes[0], finished),
    cancellable: cancellablePanes(reachable).map((p) => p.id),
    noCommand: describeStop("attempt", "实现", null, "窗格 pane_cases 没有 stop 能力"),
    stale: describeStop("attempt", "实现", receipt({ status: "rejected", code: "ERR_ATTEMPT_STALE", detail: "late stop refused" })),
    unavailable: describeStop("attempt", "实现", receipt({ status: "rejected", code: "ERR_ATTEMPT_CONTROL_UNAVAILABLE", detail: "owned by process 4242" })),
    ownerExited: describeStop("run", "run_1", receipt({ status: "failed", code: "ERR_RUN_OWNER_EXITED", detail: "owner exited" })),
    notRunning: describeStop("run", "run_1", receipt({ status: "rejected", code: "ERR_RUN_NOT_RUNNING", detail: "no running attempt" })),
    refused: describeStop("run", "run_1", receipt({ status: "rejected", code: "ERR_DISPATCH_FAILED", detail: "别的原因" })),
    unknown: describeStop("run", "run_1", receipt({ status: "unknown" })),
    requested: describeStop("run", "run_1", receipt({ result: { runId: "run_1", stopped: 2 } })),
  };

  assert.deepEqual(actual, {
    canStopImpl: true,
    cannotStopCases: false,
    unknownCapability: true,
    unreachable: false,
    finished: false,
    cancellable: ["pane_impl", "pane_spec"],
    noCommand: {
      feedback: "no-command",
      lines: ["停止 实现没有发出命令：窗格 pane_cases 没有 stop 能力"],
    },
    stale: {
      feedback: "stale",
      lines: ["停止 实现未生效：这个尝试已经不是当前尝试，或已经结束。", "请刷新后重新选择要停的成员。"],
    },
    unavailable: {
      feedback: "unavailable",
      lines: ["停止 实现不可用：运行由另一个进程持有，本窗口没有控制通道。", "请到发起它的那个窗口停止。"],
    },
    ownerExited: {
      feedback: "owner-exited",
      lines: ["取消运行 run_1不可用：持有它的进程已经退出，这次尝试无法再被停止。", "运行会被记为中断，不需要再手动停止。"],
    },
    notRunning: {
      feedback: "stale",
      lines: ["取消运行 run_1未生效：这个尝试已经不是当前尝试，或已经结束。", "请刷新后重新选择要停的成员。"],
    },
    refused: {
      feedback: "refused",
      lines: ["取消运行 run_1未被接受（ERR_DISPATCH_FAILED）：别的原因"],
    },
    unknown: {
      feedback: "unknown",
      lines: ["取消运行 run_1的结果未知：无法确认后端是否已请求停止。", "不要直接重试：先用同一 commandId 重放核验回执。"],
    },
    requested: {
      feedback: "requested",
      lines: ["取消运行 run_1已请求（中止 2 个尝试）", "停止是异步的：运行收尾后会显示为“阻塞（用户停止）”，不是失败。"],
    },
  });
});

test("the_tui_management_keys_send_decisions_by_full_reference", async () => {
  // 管理区的 y 发批准命令，按完整引用寻址；窗格焦点下按 y 不是决定。
  const { PassThrough } = await import("node:stream");
  const { watchTui, clientViewSource } = await import("../dist/cli/watch-tui.js");
  const { FrontendClient } = await import("../dist/frontend/client.js");
  const permit = requestRef({
    nodeId: "implement",
    attemptId: "att_impl_1",
    sessionId: "sess_impl",
    nativeId: "0",
  });
  const snapshot = snapshotFixture({
    run: runHeader({ status: "awaiting_user", unresolvedRequests: 1 }),
    panes: [
      paneSnapshot({
        paneId: "pane_impl",
        nodeId: "implement",
        attemptId: "att_impl_1",
        sessionId: "sess_impl",
        pendingApprovals: [
          { ref: permit, title: "写入 lib/convert.js", command: "edit", scope: "lib/" },
        ],
      }),
    ],
    requests: [
      {
        request: permit,
        paneId: "pane_impl",
        kind: "permit",
        text: "写入 lib/convert.js",
        command: "edit",
        scope: "lib/",
        status: "pending",
      },
    ],
  });
  const transport = fakeTransport(snapshot, []);
  transport.setReceipt(() => ({
    status: "completed",
    result: { runId: "run_1", decision: "approve", file: "decisions/run_1.json" },
  }));
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();

  const input = new PassThrough();
  input.isTTY = true;
  input.setRawMode = () => input;
  const output = new PassThrough();
  output.isTTY = true;
  output.columns = 60;
  output.rows = 16;
  const written = [];
  output.on("data", (chunk) => {
    written.push(String(chunk));
  });

  const source = clientViewSource(client, "run_1");
  const running = watchTui(source, { input, output });
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  await pause(120);

  const TAB = String.fromCharCode(9);
  const DOWN = String.fromCharCode(27) + "[B";
  // 窗格焦点下按 y：不是决定，不发命令。
  input.write("y");
  await pause(80);
  const beforeTab = transport.calls.execute.length;
  // 切到管理区，选中第一条，再批准。
  input.write(TAB);
  await pause(80);
  input.write(DOWN);
  await pause(80);
  input.write("y");
  await pause(250);

  const decisions = transport.calls.execute.filter((e) => e.type === "request.approve");
  input.write("q");
  await running;

  assert.deepEqual(
    {
      paneFocusSentNothing: beforeTab === 0,
      decisionCount: decisions.length,
      decisionCarriesFullRef: decisions[0]?.payload?.request ?? null,
      // 回执反馈画进画面，不靠 console.log。
      feedbackShown: written.some((chunk) => chunk.includes("已记录")),
    },
    {
      paneFocusSentNothing: true,
      decisionCount: 1,
      decisionCarriesFullRef: permit,
      feedbackShown: true,
    },
  );
  await client.close();
});

test("draft_requires_confirmation_before_team_start", async () => {
  // 多节点待确认、含澄清或用户取消时，绝不能直接发 run.start。
  // 旧向导创建后立刻确认并启动——用户看到的图只是通知，不是可审阅的草案。
  const { runGoalWizard } = await import("../dist/cli/setup.js");
  const draft = {
    graphId: "tg_team",
    revision: 1,
    state: "draft",
    nodeCount: 3,
    issues: [],
    preview: {
      mode: "team",
      nodeCount: 3,
      requiresConfirmation: true,
      clarifications: [],
      reasons: ["目标需要分工"],
    },
  };
  const withTeamGraph = snapshotFixture({
    graph: { ...snapshotFixture().graph, graphId: "tg_team", revision: 1 },
  });
  const runOnce = async (answer) => {
    const transport = fakeTransport(withTeamGraph, []);
    const inner = transport.execute.bind(transport);
    transport.execute = async (envelope) => {
      if (envelope.type === "run.start") {
        // 后台运行：起始行与终态都随事件到达，否则 startRun 一直等到超时。
        transport.push(
          backendEvent(6, "run.started", { runId: "run_new", graphId: "tg_team", revision: 1, status: "running" }, { origin: "scheduler", source: "backend" }),
        );
        transport.push(
          backendEvent(7, "run.finished", { runId: "run_new", status: "completed", reason: null }, { origin: "scheduler", source: "backend" }),
        );
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return inner(envelope);
    };
    transport.setReceipt((envelope) => {
      if (envelope.type === "task.create") {
        return { status: "completed", result: { task: draft, daemonCount: 1 } };
      }
      if (envelope.type === "task.confirm") {
        return { status: "completed", result: { plan: { graphId: "tg_team", revision: 1, hash: "h" } } };
      }
      if (envelope.type === "run.start") {
        return { status: "completed", result: { runId: "run_new", graphId: "tg_team", status: "running", background: true } };
      }
      return { status: "rejected", detail: `unexpected ${envelope.type}` };
    });
    const client = new FrontendClient(transport);
    await client.open();
    transport.deliver();
    const asked = [];
    const prompt = async (question, fallback) => {
      asked.push(question);
      for (const [needle, value] of answer) {
        if (question.includes(needle)) return value;
      }
      return fallback;
    };
    const log = console.log;
    console.log = () => {};
    try {
      await runGoalWizard(client, "为 lib/ 增加转换函数并独立验收", prompt, false, "change-and-verify");
    } finally {
      console.log = log;
    }
    const types = transport.calls.execute.map((envelope) => envelope.type);
    await client.close();
    return { types, askedConfirmation: asked.some((q) => q.includes("确认")) };
  };

  const cancelled = await runOnce([["确认", "n"]]);
  const confirmed = await runOnce([["确认", "y"]]);

  assert.deepEqual(
    {
      // 取消：不发 run.start，也不发 task.confirm。
      cancelledTypes: cancelled.types,
      cancelledAsked: cancelled.askedConfirmation,
      // 确认：先确认再启动。
      confirmedTypes: confirmed.types,
    },
    {
      cancelledTypes: ["task.create"],
      cancelledAsked: true,
      confirmedTypes: ["task.create", "task.confirm", "run.start"],
    },
  );
});

test("stale_graph_revision_requires_refresh", async () => {
  // 旧图版本确认会被后端拒；向导必须保留原需求与最新草案，不能拿旧 revision 去跑。
  const { runGoalWizard } = await import("../dist/cli/setup.js");
  const withStaleGraph = snapshotFixture({
    graph: { ...snapshotFixture().graph, graphId: "tg_stale", revision: 2 },
  });
  const transport = fakeTransport(withStaleGraph, []);
  transport.setReceipt((envelope) => {
    if (envelope.type === "task.create") {
      return {
        status: "completed",
        result: {
          task: {
            graphId: "tg_stale",
            revision: 2,
            state: "draft",
            nodeCount: 2,
            issues: [],
            preview: { mode: "team", nodeCount: 2, requiresConfirmation: true, clarifications: [], reasons: [] },
          },
          daemonCount: 1,
        },
      };
    }
    if (envelope.type === "task.confirm") {
      // 后端说这个 revision 已经过期。
      return { status: "failed", code: "ERR_DISPATCH_FAILED", detail: "revision 2 is stale; current is 3" };
    }
    return { status: "rejected", detail: `unexpected ${envelope.type}` };
  });
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();

  const asked = [];
  const prompt = async (question, fallback) => {
    asked.push(question);
    return question.includes("确认") ? "y" : fallback;
  };
  const log = console.log;
  console.log = () => {};
  let thrown = null;
  try {
    await runGoalWizard(client, "整理下载文件", prompt, false, "change-and-verify");
  } catch (error) {
    thrown = error instanceof Error ? error.message : String(error);
  } finally {
    console.log = log;
  }
  const types = transport.calls.execute.map((envelope) => envelope.type);
  const confirm = transport.calls.execute.find((e) => e.type === "task.confirm");
  await client.close();

  assert.deepEqual(
    {
      // 确认被拒后绝不能启动。
      noRunStart: !types.includes("run.start"),
      // 确认带的是后端刚给的 revision，不是别的。
      confirmRevision: confirm?.payload?.revision ?? null,
      // 失败原因要带得出来。
      thrown,
    },
    {
      noRunStart: true,
      confirmRevision: 2,
      thrown: "revision 2 is stale; current is 3",
    },
  );
});

test("draft_confirm_shows_the_plan_and_rejects_a_foreign_graph", async () => {
  // 确认页要把建议人数、理由、角色与配置、范围、审批、依赖、交付物、验收摊开；
  // 选图查询拿回旧图时必须拒绝，不能让用户确认一张不是刚生成的图。
  const { describeDraft } = await import("../dist/ui/draft-confirm.js");
  const base = snapshotFixture();
  const teamGraph = {
    ...base.graph,
    graphId: "tg_team",
    revision: 3,
    objective: "为 lib/ 增加转换函数并独立验收",
    state: "draft",
    nodes: [
      {
        nodeId: "spec",
        title: "约定",
        role: "analysis",
        readScopes: ["."],
        writeScopes: [],
        outputs: ["输入格式与示例"],
        acceptance: ["格式已发给两名成员"],
        approvalOperations: [],
      },
      {
        nodeId: "implement",
        title: "实现",
        role: "implementation",
        readScopes: ["lib/"],
        writeScopes: ["lib/"],
        outputs: ["lib/convert.js"],
        acceptance: ["转换函数通过用例"],
        approvalOperations: ["write"],
        allowFileApproval: true,
        suggestedConfig: {
          configId: "cfg_opencode",
          agentId: "cand_opencode",
          product: "OpenCode",
          model: "magpie/m",
        },
      },
      {
        nodeId: "cases",
        title: "独立测试",
        role: "test-author",
        readScopes: ["lib/", "checks/"],
        writeScopes: ["checks/"],
        outputs: ["checks/convert.test.cjs"],
        acceptance: ["用例覆盖边界"],
      },
    ],
    edges: [
      { from: "spec", to: "implement", kind: "depends_on" },
      { from: "implement", to: "cases", kind: "provides" },
    ],
    preview: {
      mode: "team",
      nodeCount: 3,
      requiresConfirmation: true,
      clarifications: [],
      reasons: ["目标需要分工", "指令要求独立复核"],
    },
    delegation: { mode: "required", minimumWorkers: 2, workerNodes: ["implement", "cases"], distinctOwners: [] },
    finalAcceptance: { mode: "user", requiredEvidence: ["差异可审阅"] },
    requiresIndependentReview: true,
  };
  const snapshot = { ...base, graph: teamGraph };
  const draft = describeDraft(snapshot, "tg_team");
  const text = draft.lines.join("\n");

  assert.deepEqual(
    {
      graphId: draft.graphId,
      revision: draft.revision,
      requiresConfirmation: draft.requiresConfirmation,
      headcount: text.includes("建议人数：3 个节点（team）"),
      reasons: text.includes("目标需要分工；指令要求独立复核"),
      delegation: text.includes("分工：required，最少 2 个成员（implement、cases）"),
      independentReview: text.includes("需要独立复核"),
      // 节点详情：范围、配置、审批、依赖、交付物、验收。
      scope: text.includes("可写 lib/"),
      config: text.includes("配置：OpenCode · magpie/m（cand_opencode）"),
      approval: text.includes("审批：write（含文件许可）"),
      dependency: text.includes("依赖：spec  交付物：lib/convert.js"),
      acceptance: text.includes("验收：转换函数通过用例"),
      chain: text.includes("spec → implement（等待上游）"),
      finalAcceptance: text.includes("验收方式：用户验收（差异可审阅）"),
      // 旧图顶替草案：必须拒绝。
      foreign: describeDraft(snapshot, "tg_other").blockers,
    },
    {
      graphId: "tg_team",
      revision: 3,
      requiresConfirmation: true,
      headcount: true,
      reasons: true,
      delegation: true,
      independentReview: true,
      scope: true,
      config: true,
      approval: true,
      dependency: true,
      acceptance: true,
      chain: true,
      finalAcceptance: true,
      foreign: ["拿到的图不是刚生成的草案"],
    },
  );
});

test("draft_adjustment_bumps_the_revision_and_confirms_the_shown_one", async () => {
  // 调整由后端生成新版本；确认必须用**刚显示的那个版本**。
  // 拿旧 revision 去确认会被后端拒，用户看到的草案与确认的图就不一致了。
  const { runGoalWizard } = await import("../dist/cli/setup.js");
  const { buildUpdate, revisionAfterUpdate } = await import("../dist/ui/draft-confirm.js");
  const base = snapshotFixture();
  const graphAt = (revision, mode) => ({
    ...base.graph,
    graphId: "tg_team",
    revision,
    state: "draft",
    preview: {
      mode: "team",
      nodeCount: 2,
      requiresConfirmation: true,
      clarifications: [],
      reasons: [],
    },
    delegation: { mode, minimumWorkers: 1, workerNodes: ["implement"], distinctOwners: [] },
  });

  // 第一次取图给 revision 1；调整后取图给 revision 2。
  const transport = fakeTransport({ ...base, graph: graphAt(1, "auto") }, []);
  let snapshotsServed = 0;
  const inner = transport.execute.bind(transport);
  transport.execute = async (envelope) => {
    if (envelope.type === "run.start") {
      transport.push(
        backendEvent(6, "run.started", { runId: "run_new", graphId: "tg_team", revision: 2, status: "running" }, { origin: "scheduler", source: "backend" }),
      );
      transport.push(
        backendEvent(7, "run.finished", { runId: "run_new", status: "completed", reason: null }, { origin: "scheduler", source: "backend" }),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return inner(envelope);
  };
  transport.snapshots = [
    { ...base, graph: graphAt(1, "auto") },
    { ...base, graph: graphAt(1, "auto") },
    { ...base, graph: graphAt(2, "required") },
  ];
  transport.setReceipt((envelope) => {
    if (envelope.type === "task.create") {
      return {
        status: "completed",
        result: {
          task: {
            graphId: "tg_team",
            revision: 1,
            state: "draft",
            nodeCount: 2,
            issues: [],
            preview: { mode: "team", nodeCount: 2, requiresConfirmation: true, clarifications: [], reasons: [] },
          },
          daemonCount: 1,
        },
      };
    }
    if (envelope.type === "task.update") {
      return {
        status: "completed",
        result: { task: { graphId: "tg_team", revision: 2, state: "draft", hash: null }, daemonCount: 1 },
      };
    }
    if (envelope.type === "task.confirm") {
      return { status: "completed", result: { plan: { graphId: "tg_team", revision: envelope.payload.revision, hash: "h" } } };
    }
    if (envelope.type === "run.start") {
      return { status: "completed", result: { runId: "run_new", graphId: "tg_team", status: "running", background: true } };
    }
    return { status: "rejected", detail: `unexpected ${envelope.type}` };
  });

  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();

  // 第一轮选"调整→改分工→必须委派"，第二轮确认。
  const answers = [
    ["确认这张任务图", "a"],
    ["调整什么", "2"],
    ["分工方式", "2"],
    ["确认这张任务图", "y"],
  ];
  // 确认问题出现两次：第一轮答 a（调整），第二轮答 y（确认）。
  let confirmAsks = 0;
  const prompt = async (question, fallback) => {
    if (question.includes("确认这张任务图")) {
      confirmAsks += 1;
      return confirmAsks === 1 ? "a" : "y";
    }
    if (question.includes("调整什么")) return "2";
    if (question.includes("分工方式")) return "2";
    return fallback;
  };
  const log = console.log;
  console.log = () => {};
  try {
    await runGoalWizard(client, "为 lib/ 增加转换函数", prompt, false, "change-and-verify");
  } finally {
    console.log = log;
  }

  const update = transport.calls.execute.find((e) => e.type === "task.update");
  const confirm = transport.calls.execute.find((e) => e.type === "task.confirm");
  await client.close();

  assert.deepEqual(
    {
      // 调整带的是刚显示的版本。
      updateRevision: update?.payload?.revision ?? null,
      updateDelegation: update?.payload?.delegation ?? null,
      // 确认用调整后**重新显示**的版本，不是创建时的。
      confirmRevision: confirm?.payload?.revision ?? null,
      revisionAfter: revisionAfterUpdate(1),
      // buildUpdate 只带用户改的那一项。
      goalOnly: buildUpdate({ graphId: "g", revision: 3, lines: [], requiresConfirmation: true, clarifications: [], blockers: [] }, { kind: "goal", goal: "新目标" }),
    },
    {
      updateRevision: 1,
      updateDelegation: "required",
      confirmRevision: 2,
      revisionAfter: 2,
      goalOnly: { type: "task.update", graphId: "g", revision: 3, goal: "新目标" },
    },
  );
});

test("node_edit_sends_only_the_fields_the_user_touched", async () => {
  // 未修改的节点与字段必须原样保护：只带用户碰过的键。
  // 带 undefined（明确清空）与不带（保持原样）是两种意图，不能折叠。
  const { buildUpdate, parseListInput } = await import("../dist/ui/draft-confirm.js");
  const draft = {
    graphId: "tg_1",
    revision: 4,
    lines: [],
    requiresConfirmation: true,
    clarifications: [],
    blockers: [],
    blockerDetails: [],
    nodes: [],
  };

  const actual = {
    // 只改写入范围：读取范围与验收不带。
    writeOnly: buildUpdate(draft, { kind: "node", nodeId: "implement", writeScopes: ["lib/"] }),
    // 明确清空写入范围：空数组要带出去。
    cleared: buildUpdate(draft, { kind: "node", nodeId: "implement", writeScopes: [] }),
    // 三项都改。
    all: buildUpdate(draft, {
      kind: "node",
      nodeId: "cases",
      readScopes: ["lib/", "checks/"],
      writeScopes: ["checks/"],
      acceptance: ["用例覆盖边界"],
    }),
    // 没碰任何字段：changes 里只有 nodeId。
    untouched: buildUpdate(draft, { kind: "node", nodeId: "spec" }),
    // 解析：中文逗号、顿号、分号、换行都切；空格不切。
    list: parseListInput("lib/, checks/，src/my files/、文档;说明\n第二行"),
    emptyList: parseListInput("   "),
  };

  assert.deepEqual(actual, {
    writeOnly: {
      type: "task.update",
      graphId: "tg_1",
      revision: 4,
      changes: [{ nodeId: "implement", writeScopes: ["lib/"] }],
    },
    cleared: {
      type: "task.update",
      graphId: "tg_1",
      revision: 4,
      changes: [{ nodeId: "implement", writeScopes: [] }],
    },
    all: {
      type: "task.update",
      graphId: "tg_1",
      revision: 4,
      changes: [
        {
          nodeId: "cases",
          readScopes: ["lib/", "checks/"],
          writeScopes: ["checks/"],
          acceptance: ["用例覆盖边界"],
        },
      ],
    },
    untouched: {
      type: "task.update",
      graphId: "tg_1",
      revision: 4,
      changes: [{ nodeId: "spec" }],
    },
    list: ["lib/", "checks/", "src/my files/", "文档", "说明", "第二行"],
    emptyList: [],
  });
});

test("draft_loop_never_confirms_without_an_explicit_yes", async () => {
  // 修订轮数耗尽、答非所问、取消——任何一种都不许进入 task.confirm。
  // 旧实现跑满 8 轮后无条件落到底下的确认，等于替用户确认一张他没点头的图。
  const { runGoalWizard } = await import("../dist/cli/setup.js");
  const base = snapshotFixture();
  const graphAt = (revision) => ({
    ...base.graph,
    graphId: "tg_team",
    revision,
    state: "draft",
    nodes: [
      {
        nodeId: "implement",
        title: "实现",
        role: "implementation",
        readScopes: ["lib/"],
        writeScopes: ["lib/"],
        acceptance: ["转换函数通过用例"],
      },
    ],
    edges: [],
    blockers: [],
    issues: [],
    preview: {
      mode: "team",
      nodeCount: 1,
      requiresConfirmation: true,
      clarifications: [],
      reasons: [],
    },
  });

  const runWith = async (answerFor) => {
    const transport = fakeTransport({ ...base, graph: graphAt(1) }, []);
    transport.snapshots = Array.from({ length: 12 }, () => ({ ...base, graph: graphAt(1) }));
    transport.setReceipt((envelope) => {
      if (envelope.type === "task.create") {
        return {
          status: "completed",
          result: {
            task: {
              graphId: "tg_team",
              revision: 1,
              state: "draft",
              nodeCount: 1,
              issues: [],
              preview: { mode: "team", nodeCount: 1, requiresConfirmation: true, clarifications: [], reasons: [] },
            },
            daemonCount: 1,
          },
        };
      }
      if (envelope.type === "task.update") {
        return { status: "completed", result: { task: { graphId: "tg_team", revision: 2, state: "draft", hash: null }, daemonCount: 1 } };
      }
      return { status: "rejected", detail: `unexpected ${envelope.type}` };
    });
    const client = new FrontendClient(transport);
    await client.open();
    transport.deliver();
    const prompt = async (question, fallback) => answerFor(question, fallback);
    const log = console.log;
    console.log = () => {};
    try {
      await runGoalWizard(client, "整理下载文件", prompt, false, "change-and-verify");
    } finally {
      console.log = log;
    }
    const types = transport.calls.execute.map((e) => e.type);
    await client.close();
    return types;
  };

  // 一路调整到耗尽：每轮都选"调整→改分工"。
  const exhausted = await runWith((question, fallback) => {
    if (question.includes("确认这张任务图")) return "a";
    if (question.includes("调整什么")) return "2";
    if (question.includes("分工方式")) return "2";
    return fallback;
  });
  // 答非所问：既不是 y 也不是 a。
  const nonsense = await runWith((question) =>
    question.includes("确认这张任务图") ? "随便" : "n",
  );
  // 取消。
  const cancelled = await runWith((question) =>
    question.includes("确认这张任务图") ? "n" : "n",
  );

  assert.deepEqual(
    {
      exhaustedConfirms: exhausted.filter((t) => t === "task.confirm").length,
      exhaustedStarted: exhausted.includes("run.start"),
      nonsenseConfirms: nonsense.filter((t) => t === "task.confirm").length,
      cancelledConfirms: cancelled.filter((t) => t === "task.confirm").length,
    },
    {
      exhaustedConfirms: 0,
      exhaustedStarted: false,
      nonsenseConfirms: 0,
      cancelledConfirms: 0,
    },
  );
});

test("answerable_blockers_do_not_end_the_confirm_page", async () => {
  // 可在确认页解决的阻塞（缺验收、范围不合规等）应当继续让用户输入；
  // 运行条件不足的阻塞才停下说明补救办法。
  // 旧实现先查 blockers 一律 return，用户明明能靠调整解除阻塞却被直接退出。
  const { runGoalWizard } = await import("../dist/cli/setup.js");
  const base = snapshotFixture();
  const graph = {
    ...base.graph,
    graphId: "tg_team",
    revision: 1,
    state: "draft",
    nodes: [
      {
        nodeId: "implement",
        title: "实现",
        role: "implementation",
        readScopes: ["lib/"],
        writeScopes: ["lib/"],
        acceptance: [],
      },
    ],
    edges: [],
    // 缺验收条件：用户可以在确认页补上。
    blockers: [{ code: "MISSING_ACCEPTANCE", severity: "error", message: "节点 implement 缺验收条件" }],
    issues: [],
    preview: { mode: "team", nodeCount: 1, requiresConfirmation: true, clarifications: [], reasons: [] },
  };

  const runWith = async (blockers) => {
    const transport = fakeTransport({ ...base, graph: { ...graph, blockers } }, []);
    transport.snapshots = Array.from({ length: 6 }, () => ({ ...base, graph: { ...graph, blockers } }));
    transport.setReceipt((envelope) => {
      if (envelope.type === "task.create") {
        return {
          status: "completed",
          result: {
            task: {
              graphId: "tg_team",
              revision: 1,
              state: "draft",
              nodeCount: 1,
              issues: [],
              preview: { mode: "team", nodeCount: 1, requiresConfirmation: true, clarifications: [], reasons: [] },
            },
            daemonCount: 1,
          },
        };
      }
      return { status: "rejected", detail: `unexpected ${envelope.type}` };
    });
    const client = new FrontendClient(transport);
    await client.open();
    transport.deliver();
    const asked = [];
    const prompt = async (question, fallback) => {
      asked.push(question);
      // 可回答阻塞时应当被问到确认问题；不可回答阻塞时直接停下、问不到。
      return question.includes("确认这张任务图") ? "n" : fallback;
    };
    const log = console.log;
    console.log = () => {};
    try {
      await runGoalWizard(client, "为 lib/ 增加转换函数", prompt, false, "change-and-verify");
    } finally {
      console.log = log;
    }
    await client.close();
    return asked.some((q) => q.includes("确认这张任务图"));
  };

  assert.deepEqual(
    {
      // 缺验收：继续问确认，用户可以选调整去补。
      answerable: await runWith([
        { code: "MISSING_ACCEPTANCE", severity: "error", message: "节点 implement 缺验收条件" },
      ]),
      // 缺角色：确认页里解决不了，停下说明。
      hard: await runWith([
        { code: "MISSING_ROLE", severity: "error", message: "图缺必需岗位" },
      ]),
    },
    { answerable: true, hard: false },
  );
});

test("pane_screen_events_pass_through_fields_the_contract_does_not_yet_declare", async () => {
  // 事件路径逐字段重建会把后端新增的字段静默丢掉——事件路径拿不到样式，
  // 只有快照路径能，两条路径会画出不同的屏幕。
  // 这条钉住"未知字段也透传"，不只是当前认识的那三个。
  const { createTerminalPane, reduceTerminalPane } = await import(
    "../dist/frontend/terminal-pane.js"
  );
  const base = {
    paneId: "pane_term",
    runId: "run_1",
    nodeId: "cases",
    attemptId: "att_cases_1",
    sessionId: "sess_cases",
    agentId: "cand_opencode",
    role: "test-author",
    source: "terminal",
    attach: "observing",
    capabilities: ["observe"],
    inputEnabled: false,
    entries: [],
    pendingApprovals: [],
    lastProgressAt: null,
    manualTakeover: false,
    operator: null,
  };
  const state = createTerminalPane({ ...base, screen: null });

  const screen = {
    columns: 40,
    rows: 6,
    lines: ["$ hello", "世界"],
    alternateScreen: false,
    cursor: { row: 1, col: 4, visible: true },
    cells: [
      [{ text: "$", width: 1 }, { text: " ", width: 1 }],
      [{ text: "世", width: 2 }, { text: "", width: 1 }],
    ],
    scrollback: ["旧行一", "旧行二"],
    // 契约与前端都还不认识的后端将来字段：也必须原样到达。
    futureField: { anything: [1, 2, 3] },
  };
  const next = reduceTerminalPane(
    state,
    backendEvent(9, "pane.screen", { paneId: "pane_term", sessionId: "sess_cases", screen }),
  );

  const kept = next.screen ?? {};
  assert.deepEqual(
    {
      lines: kept.lines,
      cursor: kept.cursor ?? null,
      scrollback: kept.scrollback ?? null,
      cellCount: Array.isArray(kept.cells) ? kept.cells.length : -1,
      futureField: kept.futureField ?? null,
      // 深拷贝：改动新对象不能影响事件载荷。
      copiedLines: kept.lines !== screen.lines,
      copiedCells: Array.isArray(kept.cells) && kept.cells[0] !== screen.cells[0],
    },
    {
      lines: ["$ hello", "世界"],
      cursor: { row: 1, col: 4, visible: true },
      scrollback: ["旧行一", "旧行二"],
      cellCount: 2,
      futureField: { anything: [1, 2, 3] },
      copiedLines: true,
      copiedCells: true,
    },
  );
});

test("rich_screen_fields_survive_both_the_snapshot_and_event_paths_in_the_view", async () => {
  // 视图归并器此前逐字段重建屏幕：事件路径会丢掉 cursor / cells / scrollback，
  // 与快照路径画出不同的屏幕。jagged 行（行数少于 rows、空行、行内短于 columns）
  // 原样保留；后端将来加的未知字段也必须透传；深拷贝后改载荷不影响视图。
  const snapshotScreen = {
    columns: 20,
    rows: 4,
    lines: ["$ hello", "世界"],
    alternateScreen: false,
    cursor: { row: 1, col: 4, visible: true },
    cells: [
      [{ text: "$" }, { text: " " }],
      [{ text: "世", width: 2 }, { text: "" }],
      [],
    ],
    scrollback: ["旧行一"],
    futureField: { anything: [1, 2, 3] },
  };
  const pane = paneSnapshot({
    paneId: "pane_term",
    nodeId: "cases",
    attemptId: "att_cases_1",
    sessionId: "sess_cases",
    source: "terminal",
    attach: "observing",
    capabilities: ["observe"],
    entries: [],
    lastProgressAt: null,
    screen: snapshotScreen,
  });
  const fromSnapshot = viewFromSnapshot(snapshotFixture({ panes: [pane] })).panes[0].screen;

  const eventScreen = {
    columns: 20,
    rows: 4,
    lines: ["$ ls", "a.txt"],
    alternateScreen: true,
    cursor: { row: 0, col: 5, visible: false },
    cells: [[{ text: "$", fg: "#ffffff" }], []],
    scrollback: ["更旧的一行"],
    futureField: { anything: [] },
  };
  const afterEvent = applyBackendEvent(
    viewFromSnapshot(snapshotFixture({ panes: [pane] })),
    backendEvent(9, "pane.screen", { paneId: "pane_term", screen: eventScreen }),
  ).panes[0].screen;

  const shape = (screen) => ({
    lines: screen.lines,
    cursor: screen.cursor ?? null,
    cellRows: Array.isArray(screen.cells) ? screen.cells.map((row) => row.length) : null,
    scrollback: screen.scrollback ?? null,
    futureField: screen.futureField ?? null,
  });

  // 改载荷：视图里的屏幕不能跟着变（否则两条路径共享同一份可变数组）。
  eventScreen.cells[0][0].text = "被改过";
  eventScreen.scrollback.push("后加的");
  snapshotScreen.lines.push("后加的行");
  snapshotScreen.cells[0][0].text = "也被改过";

  assert.deepEqual(
    {
      snapshot: shape(fromSnapshot),
      event: shape(afterEvent),
      eventCellText: afterEvent.cells[0][0].text,
      snapshotCellText: fromSnapshot.cells[0][0].text,
    },
    {
      snapshot: {
        lines: ["$ hello", "世界"],
        cursor: { row: 1, col: 4, visible: true },
        cellRows: [2, 2, 0],
        scrollback: ["旧行一"],
        futureField: { anything: [1, 2, 3] },
      },
      event: {
        lines: ["$ ls", "a.txt"],
        cursor: { row: 0, col: 5, visible: false },
        cellRows: [1, 0],
        scrollback: ["更旧的一行"],
        futureField: { anything: [] },
      },
      eventCellText: "$",
      snapshotCellText: "$",
    },
  );
});

test("terminal_pane_snapshot_path_deep_copies_rich_fields", async () => {
  // 快照路径此前只拷 lines：cells / scrollback / cursor 与来源共享引用，
  // 宿主再推一帧就会改到已经画出去的那一帧。
  const screen = {
    columns: 12,
    rows: 3,
    lines: ["$ ", ""],
    alternateScreen: false,
    cursor: { row: 0, col: 2, visible: true },
    cells: [[{ text: "$" }, { text: " " }], []],
    scrollback: ["历史一"],
  };
  const pane = createTerminalPane({ paneId: "pane_term", runId: "run_1", screen });

  screen.lines.push("后加的行");
  screen.cells[0][0].text = "被改过";
  screen.cells.push([{ text: "新行" }]);
  screen.scrollback.push("历史二");
  screen.cursor.row = 99;

  assert.deepEqual(
    {
      lines: pane.screen.lines,
      cellRows: pane.screen.cells.map((row) => row.length),
      cellText: pane.screen.cells[0][0].text,
      scrollback: pane.screen.scrollback,
      cursor: pane.screen.cursor,
    },
    {
      lines: ["$ ", ""],
      cellRows: [2, 0],
      cellText: "$",
      scrollback: ["历史一"],
      cursor: { row: 0, col: 2, visible: true },
    },
  );
});

const proposalQuestions = [
  {
    id: "q_form",
    text: "要产出什么形式？",
    options: [
      { id: "opt_a", label: "甲方案", impact: "只读，不改文件" },
      { id: "opt_b", label: "乙方案" },
    ],
    recommendedOptionId: "opt_a",
    recommendationReason: "风险最低",
  },
  { id: "q_open", text: "还有什么补充？", options: [] },
];

const graphWithProposal = (base, revision, questions, over = {}) => ({
  ...base.graph,
  graphId: "tg_q",
  revision,
  state: "draft",
  preview: {
    mode: "team",
    nodeCount: 2,
    requiresConfirmation: true,
    clarifications: questions.map((question) => question.text),
    reasons: [],
    questions,
    source: "lead",
    ...over,
  },
  blockers:
    questions.length > 0
      ? [
          {
            code: "PLAN_QUESTION_UNANSWERED",
            severity: "error",
            message: questions[0].text,
            path: questions[0].id,
          },
        ]
      : [],
});

test("draft_questions_and_candidates_come_from_the_proposal", async () => {
  // 问题、选项、候选、推荐与理由全部来自后端提案：前端不生成、不补全、
  // 不按任务类型写死。开放题（options 为空）如实标成开放题。
  const { describeDraft } = await import("../dist/ui/draft-confirm.js");
  const base = snapshotFixture();
  const draft = describeDraft(
    {
      ...base,
      graph: graphWithProposal(base, 1, proposalQuestions, {
        candidates: [
          { id: "c_1", label: "候选一", summary: "摘要一", impact: "影响一", recommended: true, reason: "理由一" },
          { id: "c_2", label: "候选二" },
        ],
        recommendedCandidateId: "c_1",
        recommendationReason: "默认先预览",
      }),
    },
    "tg_q",
  );

  // 旧快照：只有字符串澄清，没有结构化问题——只显示原文，不从字符串猜选项。
  const legacy = describeDraft(
    {
      ...base,
      graph: {
        ...base.graph,
        graphId: "tg_q",
        preview: {
          mode: "team",
          nodeCount: 2,
          requiresConfirmation: true,
          clarifications: ["只有一句话的澄清"],
          reasons: [],
        },
      },
    },
    "tg_q",
  );

  // 形状不对的提案字段不能让渲染抛错。
  const malformed = describeDraft(
    {
      ...base,
      graph: {
        ...base.graph,
        graphId: "tg_q",
        preview: {
          mode: "team",
          nodeCount: 2,
          requiresConfirmation: true,
          clarifications: [],
          reasons: [],
          questions: "oops",
          candidates: { nope: true },
        },
      },
    },
    "tg_q",
  );

  const has = (lines, needle) => lines.some((line) => line.includes(needle));

  assert.deepEqual(
    {
      questions: draft.questions,
      candidates: draft.candidates,
      source: draft.source,
      leadError: draft.leadError,
      leadErrorKind: draft.leadErrorKind,
      requiresConfirmation: draft.requiresConfirmation,
      blocker: draft.blockerDetails[0],
      showsQuestion: has(draft.lines, "要产出什么形式？（q_form）"),
      showsOptionImpact: has(draft.lines, "1. 甲方案 — 只读，不改文件"),
      showsRecommendation: has(draft.lines, "推荐：甲方案（风险最低）"),
      showsOpenQuestion: has(draft.lines, "开放题：没有选项，请直接输入你的回答。"),
      showsCandidates: has(draft.lines, "候选方案："),
      showsRecommendedCandidate: has(draft.lines, "推荐方案：候选一（默认先预览）"),
      showsSource: has(draft.lines, "提案来源：Lead 动态提案"),
      legacyQuestions: legacy.questions,
      legacyShowsRawText: has(legacy.lines, "只有一句话的澄清"),
      malformedQuestions: malformed.questions,
      malformedCandidates: malformed.candidates,
    },
    {
      questions: [
        {
          id: "q_form",
          text: "要产出什么形式？",
          options: [
            { id: "opt_a", label: "甲方案", impact: "只读，不改文件" },
            { id: "opt_b", label: "乙方案", impact: null },
          ],
          recommendedOptionId: "opt_a",
          recommendationReason: "风险最低",
        },
        {
          id: "q_open",
          text: "还有什么补充？",
          options: [],
          recommendedOptionId: null,
          recommendationReason: null,
        },
      ],
      candidates: [
        { id: "c_1", label: "候选一", summary: "摘要一", impact: "影响一", recommended: true, reason: "理由一" },
        { id: "c_2", label: "候选二", summary: null, impact: null, recommended: false, reason: null },
      ],
      source: "lead",
      leadError: null,
      leadErrorKind: null,
      requiresConfirmation: true,
      blocker: {
        code: "PLAN_QUESTION_UNANSWERED",
        message: "要产出什么形式？",
        answerable: true,
        path: "q_form",
      },
      showsQuestion: true,
      showsOptionImpact: true,
      showsRecommendation: true,
      showsOpenQuestion: true,
      showsCandidates: true,
      showsRecommendedCandidate: true,
      showsSource: true,
      legacyQuestions: [],
      legacyShowsRawText: true,
      malformedQuestions: [],
      malformedCandidates: [],
    },
  );
});

test("lead_error_kinds_tell_the_user_what_they_can_do", async () => {
  const { describeLeadError } = await import("../dist/ui/draft-confirm.js");
  assert.deepEqual(
    {
      noProposal: describeLeadError("no_proposal", "没有可解析的 JSON"),
      invalid: describeLeadError("invalid_proposal", "重复的 candidate id"),
      validation: describeLeadError("validation_failed", "只读角色带 writeScopes"),
      planning: describeLeadError("planning_failed", "端口启动失败"),
      unknownKind: describeLeadError(null, "后端没说哪一类"),
      nothing: describeLeadError(null, null),
    },
    {
      noProposal: ["Lead 没有给出可解析的提案：可以重试，或换一个 Lead。", "后端原因：没有可解析的 JSON"],
      invalid: ["Lead 的提案没通过形状校验：可以调整约束，或直接在下面编辑草案。", "后端原因：重复的 candidate id"],
      validation: ["Lead 的提案没通过整图校验：可以调整约束，或直接在下面编辑草案。", "后端原因：只读角色带 writeScopes"],
      planning: ["规划会话本身运行异常：检查运行环境后重试。", "后端原因：端口启动失败"],
      unknownKind: ["Lead 规划没有成功。", "后端原因：后端没说哪一类"],
      nothing: [],
    },
  );
});

test("answers_are_submitted_by_id_and_never_guess_options", async () => {
  // 回答按问题标识与选项标识提交；选项序号只是显示顺序，认不出的输入不猜。
  const { buildUpdate, checkAnswers } = await import("../dist/ui/draft-confirm.js");
  const draft = {
    graphId: "tg_q",
    revision: 3,
    lines: [],
    requiresConfirmation: true,
    clarifications: [],
    blockers: [],
    blockerDetails: [],
    nodes: [],
    questions: [
      {
        id: "q_form",
        text: "要产出什么形式？",
        options: [
          { id: "opt_a", label: "甲方案", impact: null },
          { id: "opt_b", label: "乙方案", impact: null },
        ],
        recommendedOptionId: "opt_a",
        recommendationReason: null,
      },
      {
        id: "q_open",
        text: "还有什么补充？",
        options: [],
        recommendedOptionId: null,
        recommendationReason: null,
      },
    ],
    candidates: [],
    recommendedCandidateId: null,
    recommendationReason: null,
    source: null,
    leadError: null,
    leadErrorKind: null,
  };

  const updated = buildUpdate(draft, {
    kind: "answers",
    answers: [
      { questionId: "q_form", optionId: "opt_b", text: "  先看清单  " },
      { questionId: "q_open", text: "我自己写一段" },
    ],
  });

  const throwsWith = (command) => {
    try {
      clientCommandCheck(command);
      return "no-throw";
    } catch (error) {
      return error.message;
    }
  };

  assert.deepEqual(
    {
      updated,
      ok: checkAnswers(draft, [
        { questionId: "q_form", optionId: "opt_b" },
        { questionId: "q_open", text: "我自己写一段" },
      ]),
      unknownQuestion: checkAnswers(draft, [{ questionId: "q_gone", text: "x" }]),
      unknownOption: checkAnswers(draft, [{ questionId: "q_form", optionId: "opt_z" }]),
      choiceWithoutOption: checkAnswers(draft, [{ questionId: "q_form", text: "我选甲" }]),
      openWithOption: checkAnswers(draft, [{ questionId: "q_open", optionId: "opt_a", text: "x" }]),
      openWithoutText: checkAnswers(draft, [{ questionId: "q_open", text: "   " }]),
      duplicate: checkAnswers(draft, [
        { questionId: "q_form", optionId: "opt_a" },
        { questionId: "q_form", optionId: "opt_b" },
      ]),
      empty: checkAnswers(draft, []),
      // 客户端命令校验：只带回答的更新可以通过；缺选项又缺文本的回答被拦下。
      routable: throwsWith({
        type: "task.update",
        graphId: "tg_q",
        revision: 3,
        answers: [{ questionId: "q_form", optionId: "opt_b" }],
      }),
      emptyAnswer: throwsWith({
        type: "task.update",
        graphId: "tg_q",
        revision: 3,
        answers: [{ questionId: "q_form" }],
      }),
      nothingAtAll: throwsWith({ type: "task.update", graphId: "tg_q", revision: 3 }),
    },
    {
      updated: {
        type: "task.update",
        graphId: "tg_q",
        revision: 3,
        answers: [
          { questionId: "q_form", optionId: "opt_b", text: "先看清单" },
          { questionId: "q_open", text: "我自己写一段" },
        ],
      },
      ok: [],
      unknownQuestion: [
        "问题「q_gone」不在当前草案里：可能已被回答或已随新版本失效，请重新审阅后再答。",
      ],
      unknownOption: [
        "选项「opt_z」不属于问题「要产出什么形式？」：请重新选择，不要沿用旧版本的选项。",
      ],
      choiceWithoutOption: ["问题「要产出什么形式？」需要先从选项里选一个。"],
      openWithOption: ["问题「还有什么补充？」是开放题，不能带选项。"],
      openWithoutText: ["问题「还有什么补充？」需要填写回答。"],
      duplicate: ["问题「要产出什么形式？」被回答了两次：请只保留一条。"],
      empty: ["没有可提交的回答。"],
      routable: "no-throw",
      emptyAnswer: "task.update: answer for q_form needs an optionId or non-empty text",
      nothingAtAll: "task.update: requires at least one of goal, delegation, changes or answers",
    },
  );
});

/** 向导测试共用的运行桩：run.start 时把起始行与终态事件推回去。 */
const wizardTransport = (base, snapshots) => {
  const transport = fakeTransport(snapshots[0], []);
  const inner = transport.execute.bind(transport);
  transport.execute = async (envelope) => {
    if (envelope.type === "run.start") {
      transport.push(
        backendEvent(6, "run.started", { runId: "run_new", graphId: "tg_q", revision: 1, status: "running" }, { origin: "scheduler", source: "backend" }),
      );
      transport.push(
        backendEvent(7, "run.finished", { runId: "run_new", status: "completed", reason: null }, { origin: "scheduler", source: "backend" }),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return inner(envelope);
  };
  transport.snapshots = snapshots;
  return transport;
};

test("wizard_answers_questions_by_id_and_confirms_the_new_revision", async () => {
  const { runGoalWizard } = await import("../dist/cli/setup.js");
  const base = snapshotFixture();
  const transport = wizardTransport(base, [
    { ...base, graph: graphWithProposal(base, 1, proposalQuestions) },
    { ...base, graph: graphWithProposal(base, 1, proposalQuestions) },
    { ...base, graph: graphWithProposal(base, 2, []) },
  ]);
  transport.setReceipt((envelope) => {
    if (envelope.type === "task.create") {
      return {
        status: "completed",
        result: {
          task: {
            graphId: "tg_q",
            revision: 1,
            state: "draft",
            nodeCount: 2,
            issues: [],
            preview: {
              mode: "team",
              nodeCount: 2,
              requiresConfirmation: true,
              clarifications: proposalQuestions.map((question) => question.text),
              reasons: [],
              questions: proposalQuestions,
            },
          },
          daemonCount: 1,
        },
      };
    }
    if (envelope.type === "task.update") {
      return {
        status: "completed",
        result: { task: { graphId: "tg_q", revision: 2, state: "draft", hash: null }, daemonCount: 1 },
      };
    }
    if (envelope.type === "task.confirm") {
      return { status: "completed", result: { plan: { graphId: "tg_q", revision: envelope.payload.revision, hash: "h" } } };
    }
    if (envelope.type === "run.start") {
      return { status: "completed", result: { runId: "run_new", graphId: "tg_q", status: "running", background: true } };
    }
    return { status: "rejected", detail: `unexpected ${envelope.type}` };
  });

  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();

  let confirmAsks = 0;
  const prompt = async (question, fallback) => {
    if (question.includes("确认这张任务图")) {
      confirmAsks += 1;
      return confirmAsks === 1 ? "q" : "y";
    }
    if (question.includes("选择 [1-")) return "2";
    if (question.includes("补充说明")) return "  先看清单  ";
    if (question.includes("你的回答")) return "我自己写一段";
    return fallback;
  };
  const log = console.log;
  console.log = () => {};
  try {
    await runGoalWizard(client, "整理一批资料", prompt, false, "change-and-verify");
  } finally {
    console.log = log;
  }

  const update = transport.calls.execute.find((envelope) => envelope.type === "task.update");
  const confirm = transport.calls.execute.find((envelope) => envelope.type === "task.confirm");
  await client.close();

  assert.deepEqual(
    {
      // 选的是第 2 项，发出去的是后端给的选项标识，不是序号也不是标签。
      answers: update?.payload?.answers ?? null,
      updateRevision: update?.payload?.revision ?? null,
      confirmRevision: confirm?.payload?.revision ?? null,
    },
    {
      answers: [
        { questionId: "q_form", optionId: "opt_b", text: "先看清单" },
        { questionId: "q_open", text: "我自己写一段" },
      ],
      updateRevision: 1,
      confirmRevision: 2,
    },
  );
});

test("wizard_refuses_to_confirm_while_questions_are_pending", async () => {
  const { runGoalWizard } = await import("../dist/cli/setup.js");
  const base = snapshotFixture();
  const transport = wizardTransport(base, [
    { ...base, graph: graphWithProposal(base, 1, proposalQuestions) },
  ]);
  transport.setReceipt((envelope) => {
    if (envelope.type === "task.create") {
      return {
        status: "completed",
        result: {
          task: {
            graphId: "tg_q",
            revision: 1,
            state: "draft",
            nodeCount: 2,
            issues: [],
            preview: {
              mode: "team",
              nodeCount: 2,
              requiresConfirmation: true,
              clarifications: proposalQuestions.map((question) => question.text),
              reasons: [],
              questions: proposalQuestions,
            },
          },
          daemonCount: 1,
        },
      };
    }
    return { status: "rejected", detail: `unexpected ${envelope.type}` };
  });

  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();

  let confirmAsks = 0;
  const prompt = async (question, fallback) => {
    if (question.includes("确认这张任务图")) {
      confirmAsks += 1;
      return confirmAsks === 1 ? "y" : "n";
    }
    return fallback;
  };
  const log = console.log;
  console.log = () => {};
  try {
    await runGoalWizard(client, "整理一批资料", prompt, false, "change-and-verify");
  } finally {
    console.log = log;
  }
  const types = transport.calls.execute.map((envelope) => envelope.type);
  await client.close();

  assert.deepEqual({ confirmAsks, types }, { confirmAsks: 2, types: ["task.create"] });
});

test("a_stale_answer_keeps_the_text_and_never_reuses_the_old_option", async () => {
  // 回答被拒（问题已随新版本失效）后：保留用户填的文字，但**不**沿用旧选项
  // 标识——新版本里同一个序号已经是另一个选项了。
  const { runGoalWizard } = await import("../dist/cli/setup.js");
  const base = snapshotFixture();
  const first = proposalQuestions.slice(0, 1);
  const renamed = [
    {
      id: "q_form",
      text: "要产出什么形式？",
      options: [
        { id: "opt_x", label: "新甲方案" },
        { id: "opt_y", label: "新乙方案" },
      ],
      recommendedOptionId: null,
      recommendationReason: null,
    },
  ];
  const transport = wizardTransport(base, [
    { ...base, graph: graphWithProposal(base, 1, first) },
    { ...base, graph: graphWithProposal(base, 1, first) },
    { ...base, graph: graphWithProposal(base, 2, renamed) },
    { ...base, graph: graphWithProposal(base, 2, renamed) },
  ]);
  let updateCount = 0;
  transport.setReceipt((envelope) => {
    if (envelope.type === "task.create") {
      return {
        status: "completed",
        result: {
          task: {
            graphId: "tg_q",
            revision: 1,
            state: "draft",
            nodeCount: 2,
            issues: [],
            preview: {
              mode: "team",
              nodeCount: 2,
              requiresConfirmation: true,
              clarifications: first.map((question) => question.text),
              reasons: [],
              questions: first,
            },
          },
          daemonCount: 1,
        },
      };
    }
    if (envelope.type === "task.update") {
      updateCount += 1;
      if (updateCount === 1) {
        return {
          status: "failed",
          code: "ERR_PLAN_ANSWER_STALE",
          detail: "unknown or stale question: q_form",
          result: null,
        };
      }
      return {
        status: "completed",
        result: { task: { graphId: "tg_q", revision: 3, state: "draft", hash: null }, daemonCount: 1 },
      };
    }
    return { status: "rejected", detail: `unexpected ${envelope.type}` };
  });

  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();

  const supplementFallbacks = [];
  let confirmAsks = 0;
  const prompt = async (question, fallback) => {
    if (question.includes("确认这张任务图")) {
      confirmAsks += 1;
      return confirmAsks <= 2 ? "q" : "n";
    }
    if (question.includes("选择 [1-")) return "1";
    if (question.includes("补充说明")) {
      supplementFallbacks.push(fallback);
      // 第一轮真的填一段文字；被拒后第二轮直接回车，沿用上一轮填的内容。
      return supplementFallbacks.length === 1 ? "保留这段话" : fallback;
    }
    return fallback;
  };
  const log = console.log;
  console.log = () => {};
  try {
    await runGoalWizard(client, "整理一批资料", prompt, false, "change-and-verify");
  } finally {
    console.log = log;
  }
  const updates = transport.calls.execute.filter((envelope) => envelope.type === "task.update");
  await client.close();

  assert.deepEqual(
    {
      first: updates[0]?.payload?.answers ?? null,
      second: updates[1]?.payload?.answers ?? null,
      // 第二轮的补充说明默认沿用上一轮填的文字。
      supplementFallbacks,
    },
    {
      first: [{ questionId: "q_form", optionId: "opt_a", text: "保留这段话" }],
      second: [{ questionId: "q_form", optionId: "opt_x", text: "保留这段话" }],
      supplementFallbacks: ["", "保留这段话"],
    },
  );
});

test("an_unrecognised_option_number_is_not_turned_into_a_choice", async () => {
  const { runGoalWizard } = await import("../dist/cli/setup.js");
  const base = snapshotFixture();
  const first = proposalQuestions.slice(0, 1);
  const transport = wizardTransport(base, [
    { ...base, graph: graphWithProposal(base, 1, first) },
  ]);
  transport.setReceipt((envelope) => {
    if (envelope.type === "task.create") {
      return {
        status: "completed",
        result: {
          task: {
            graphId: "tg_q",
            revision: 1,
            state: "draft",
            nodeCount: 2,
            issues: [],
            preview: {
              mode: "team",
              nodeCount: 2,
              requiresConfirmation: true,
              clarifications: first.map((question) => question.text),
              reasons: [],
              questions: first,
            },
          },
          daemonCount: 1,
        },
      };
    }
    return { status: "rejected", detail: `unexpected ${envelope.type}` };
  });

  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();

  let confirmAsks = 0;
  const prompt = async (question, fallback) => {
    if (question.includes("确认这张任务图")) {
      confirmAsks += 1;
      return confirmAsks === 1 ? "q" : "n";
    }
    // 超出范围的编号：既不当成第一项，也不当成"选中了"。
    if (question.includes("选择 [1-")) return "9";
    return fallback;
  };
  const log = console.log;
  console.log = () => {};
  try {
    await runGoalWizard(client, "整理一批资料", prompt, false, "change-and-verify");
  } finally {
    console.log = log;
  }
  const types = transport.calls.execute.map((envelope) => envelope.type);
  await client.close();

  assert.deepEqual({ types }, { types: ["task.create"] });
});

test("text_entry_edits_by_code_point_and_sanitises_pastes", async () => {
  // 文本输入（搜索与回答共用）：中文与粘贴按字面收录，光标按码点走——
  // 退格/删除/左右移动都不会把宽字符或代理对劈成两半；输入阶段不响应
  // Tab、q 等浏览键，唯一键盘焦点就在这行文本上。
  const { handleKey, initialInputState } = await import("../dist/cli/dashboard-input.js");
  const context = {
    focus: "transcript",
    activePaneId: "pane_impl",
    approvals: [],
    paneEntryCount: 3,
  };
  const opened = handleKey(initialInputState(), "/", context);
  const step = (state, chunk) => handleKey(state, chunk, context);

  const typed = step(opened.state, "世界");
  const emoji = step(typed.state, "😀");
  const left = step(emoji.state, "\u001b[D");
  const inserted = step(left.state, "x");
  const backspaced = step(inserted.state, "\u007f");
  const deleted = step(backspaced.state, "\u001b[3~");
  const home = step(deleted.state, "\u001b[H");
  const end = step(home.state, "\u001b[F");
  const pasted = step(end.state, "a\r\nb\u0007c");
  const literalQ = step(pasted.state, "q");
  const tabInInput = step(literalQ.state, "\t");

  const steps = [typed, emoji, left, inserted, backspaced, deleted, home, end, pasted, literalQ, tabInInput];
  const effectTypes = new Set(steps.flatMap((entry) => entry.effects.map((effect) => effect.type)));

  assert.deepEqual(
    {
      typed: [typed.state.draft, typed.state.cursor],
      emoji: [emoji.state.draft, emoji.state.cursor],
      leftCursor: left.state.cursor,
      inserted: [inserted.state.draft, inserted.state.cursor],
      backspaced: [backspaced.state.draft, backspaced.state.cursor],
      deleted: [deleted.state.draft, deleted.state.cursor],
      homeCursor: home.state.cursor,
      endCursor: end.state.cursor,
      pasted: [pasted.state.draft, pasted.state.cursor],
      literalQ: [literalQ.state.draft, literalQ.state.cursor],
      tabEffects: tabInInput.effects,
      tabDraft: tabInInput.state.draft,
      mode: tabInInput.state.mode,
      // 输入阶段只产生搜索更新：没有退出、切焦点、决定。
      effectTypes: [...effectTypes].sort(),
    },
    {
      typed: ["世界", 2],
      emoji: ["世界😀", 4],
      leftCursor: 2,
      inserted: ["世界x😀", 3],
      backspaced: ["世界😀", 2],
      deleted: ["世界", 2],
      homeCursor: 0,
      endCursor: 2,
      pasted: ["世界a bc", 6],
      literalQ: ["世界a bcq", 7],
      tabEffects: [],
      tabDraft: "世界a bcq",
      mode: "search",
      effectTypes: ["searchUpdate"],
    },
  );
});

test("answer_input_only_opens_for_questions_and_binds_the_original_request", async () => {
  // 回答只对提问开放，并绑住原请求的完整引用；许可请求上按 a 仍是"没有可回答
  // 的内容"，交回给决定路径如实说明。
  const { handleKey, initialInputState } = await import("../dist/cli/dashboard-input.js");
  const askApproval = {
    paneId: "pane_impl",
    role: "implementation",
    title: "要产出什么形式？",
    command: null,
    scope: null,
    request: requestRef({ kind: "ask" }),
  };
  const permitApproval = { ...askApproval, request: requestRef({ kind: "permit" }) };
  const inArea = {
    focus: "management",
    activePaneId: "pane_impl",
    approvals: [askApproval],
    paneEntryCount: 1,
  };
  const selected = { ...initialInputState(), selected: 0 };

  const started = handleKey(selected, "a", inArea);
  const typed = handleKey(started.state, "先看清单", inArea);
  const submitted = handleKey(typed.state, "\r", inArea);
  const cancelled = handleKey(started.state, "\u001b", inArea);
  const onPermit = handleKey(selected, "a", { ...inArea, approvals: [permitApproval] });

  assert.deepEqual(
    {
      startedMode: started.state.mode,
      startedEffects: started.effects,
      typedEffects: typed.effects,
      submittedEffects: submitted.effects,
      submittedMode: submitted.state.mode,
      cancelledEffects: cancelled.effects,
      onPermitMode: onPermit.state.mode,
      onPermitEffects: onPermit.effects,
    },
    {
      startedMode: "answer",
      startedEffects: [{ type: "answerStart", approval: askApproval }, { type: "redraw" }],
      typedEffects: [{ type: "answerUpdate", text: "先看清单" }],
      submittedEffects: [{ type: "answerEnd", approval: askApproval, text: "先看清单" }],
      submittedMode: "browse",
      cancelledEffects: [{ type: "answerEnd", approval: askApproval, text: null }],
      onPermitMode: "browse",
      onPermitEffects: [{ type: "decide", action: "answer", approval: permitApproval }, { type: "redraw" }],
    },
  );
});

/**
 * 跑一段观察器按键，返回实际发出的命令类型与首条命令的载荷。
 *
 * 每一步按键后按**可观察的条件**等待，不靠固定时延碰运气：观察器每轮循环才
 * 把焦点与选中项同步给控制器，按键抢在同步之前到就会被当成上一个阶段的键。
 */
const runTuiKeys = async (snapshot, steps) => {
  const { PassThrough } = await import("node:stream");
  const { watchTui, clientViewSource } = await import("../dist/cli/watch-tui.js");
  const transport = fakeTransport(snapshot, []);
  transport.setReceipt(() => ({
    status: "completed",
    detail: "answer recorded",
    result: { runId: "run_1", decision: "answer" },
  }));
  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();

  const input = new PassThrough();
  input.isTTY = true;
  let rawAfter = null;
  input.setRawMode = (value) => {
    rawAfter = value;
    return input;
  };
  const output = new PassThrough();
  output.isTTY = true;
  output.columns = 60;
  output.rows = 16;
  let painted = "";
  output.on("data", (chunk) => {
    painted += chunk.toString();
  });
  const running = watchTui(clientViewSource(client, "run_1"), { input, output });
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const until = async (predicate, timeout = 2000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (predicate()) return true;
      await pause(20);
    }
    return false;
  };
  const context = { client, painted: () => painted, transport };
  await pause(120);
  for (const step of steps) {
    input.write(step.key);
    if (step.until) await until(() => step.until(context));
    await pause(step.settle ?? 120);
  }
  await pause(300);
  input.write("q");
  await running;
  const sent = transport.calls.execute;
  await client.close();
  return {
    types: sent.map((envelope) => envelope.type),
    first: sent[0]?.payload ?? null,
    all: sent.map((envelope) => ({ type: envelope.type, payload: envelope.payload })),
    rawAfter,
  };
};

test("the_tui_answers_a_question_through_request_answer", async () => {
  // 回答走 request.answer，绑原请求的完整引用；搜索只改本地状态。
  const askRef = requestRef({ kind: "ask" });
  const snapshot = snapshotFixture({
    lastSeq: 0,
    panes: [
      paneSnapshot({
        pendingApprovals: [{ ref: askRef, title: "要产出什么形式？", command: null, scope: null }],
      }),
    ],
  });
  const TAB = String.fromCharCode(9);
  const DOWN = String.fromCharCode(27) + "[B";
  const ENTER = String.fromCharCode(13);

  const answered = await runTuiKeys(snapshot, [
    // 切焦点后要等观察器下一轮把焦点同步给控制器，否则下一个键还按旧焦点判。
    { key: TAB, until: (ctx) => ctx.client.view.focus === "management", settle: 320 },
    { key: DOWN, settle: 200 },
    { key: "a", until: (ctx) => ctx.painted().includes("回答「") },
    { key: "先看清单", until: (ctx) => ctx.painted().includes("先看清单") },
    { key: ENTER, until: (ctx) => ctx.transport.calls.execute.length > 0 },
  ]);
  const empty = await runTuiKeys(snapshot, [
    { key: TAB, until: (ctx) => ctx.client.view.focus === "management", settle: 320 },
    { key: DOWN, settle: 200 },
    { key: "a", until: (ctx) => ctx.painted().includes("回答「") },
    { key: ENTER, settle: 400 },
  ]);

  assert.deepEqual(
    {
      types: answered.types,
      request: answered.first?.request ?? null,
      text: answered.first?.text ?? null,
      // 空回答不发命令：空白不是"回答了"。
      emptyTypes: empty.types,
      rawAfter: answered.rawAfter,
    },
    {
      types: ["request.answer"],
      request: askRef,
      text: "先看清单",
      emptyTypes: [],
      rawAfter: false,
    },
  );
});

const stripAnsi = (text) => text.replace(/\u001b\[[0-9;?]*[ -\/]*[@-~]/g, "");

test("native_screen_cells_render_styles_cursor_and_scrollback", async () => {
  // 富屏幕字段（P0 屏幕格式）必须真的画出来：有 cells 就带样式与光标，
  // jagged 行与缺行照常处理，每行正好占满列数。
  const { renderScreenLines } = await import("../dist/ui/terminal-render.js");
  const screen = {
    columns: 10,
    rows: 3,
    lines: ["$ hello", "世界", ""],
    alternateScreen: false,
    cursor: { row: 1, col: 2, visible: true },
    cells: [
      [{ text: "$", fg: "#ff0000" }, { text: " " }, { text: "h" }],
      [
        { text: "世", width: 2 },
        { text: "" },
        { text: "界", width: 2 },
        { text: "" },
      ],
    ],
    scrollback: ["旧行一", "旧行二"],
  };

  const plain = renderScreenLines(screen, { rows: 3, columns: 10 });
  const scrolled = renderScreenLines(screen, { rows: 3, columns: 10, scrollOffset: 1 });
  const cursorPastCells = renderScreenLines(
    {
      columns: 10,
      rows: 1,
      lines: ["$ h"],
      alternateScreen: false,
      cursor: { row: 0, col: 8, visible: true },
      cells: [[{ text: "$" }, { text: " " }, { text: "h" }]],
    },
    { rows: 1, columns: 10 },
  );
  const missingRow = renderScreenLines(
    {
      columns: 6,
      rows: 2,
      lines: ["第一行", "第二行"],
      alternateScreen: false,
      cells: [[{ text: "第" }, { text: "一" }, { text: "行" }]],
    },
    { rows: 2, columns: 6 },
  );
  const broken = renderScreenLines(
    { columns: 5, rows: 2, lines: "oops", cells: "nope", cursor: 5, scrollback: 3 },
    { rows: 2, columns: 5 },
  );

  assert.deepEqual(
    {
      count: plain.length,
      widths: plain.map((line) => lineWidth(line)),
      // 颜色按格输出；光标所在格反显。
      row0Colour: plain[0].includes("\u001b[38;2;255;0;0m"),
      row0Text: stripAnsi(plain[0]).trimEnd(),
      row1Inverse: plain[1].includes("\u001b[7m"),
      row1Text: stripAnsi(plain[1]).trimEnd(),
      // 缺行退回纯文本 lines。
      missingRowText: missingRow.map((line) => stripAnsi(line).trimEnd()),
      // 往回翻先露出 scrollback 的历史行。
      scrolledFirst: stripAnsi(scrolled[0]).trimEnd(),
      // 光标落在没有格的列上：补一个反显空格，位置仍然对齐。
      cursorPastCellsInverse: cursorPastCells[0].includes("\u001b[7m"),
      cursorPastCellsWidth: lineWidth(cursorPastCells[0]),
      // 畸形字段不能让渲染抛错。
      brokenCount: broken.length,
      brokenWidths: broken.map((line) => lineWidth(line)),
      zeroRows: renderScreenLines(screen, { rows: 0, columns: 10 }).length,
    },
    {
      count: 3,
      widths: [10, 10, 10],
      row0Colour: true,
      row0Text: "$ h",
      row1Inverse: true,
      row1Text: "世界",
      missingRowText: ["第一行", "第二行"],
      scrolledFirst: "旧行二",
      cursorPastCellsInverse: true,
      cursorPastCellsWidth: 10,
      brokenCount: 2,
      brokenWidths: [5, 5],
      zeroRows: 0,
    },
  );
});

test("width_functions_treat_escape_sequences_as_zero_width_and_atomic", async () => {
  // 样式转义序列占 0 列且不能被切开：按字符算会把一整串转义算成十几列，
  // 裁剪还可能留下半截序列，终端会把剩下的当乱码或漏到别的窗格上。
  const { lineWidth, clipColumns, fitColumns, sliceColumns } = await import(
    "../dist/ui/text-width.js"
  );
  const styled = "\u001b[31m中文\u001b[0m";
  const clipped = clipColumns(styled, 3);
  const window = sliceColumns(styled, 2, 4);

  assert.deepEqual(
    {
      styledWidth: lineWidth(styled),
      clippedWidth: lineWidth(clipped),
      clippedText: stripAnsi(clipped),
      // 裁剪后不留半截序列，且补一个复位，样式不会漏到后面的窗格。
      clippedEndsWithReset: clipped.endsWith("\u001b[0m"),
      fittedWidth: lineWidth(fitColumns(styled, 6)),
      windowWidth: lineWidth(window),
      windowText: stripAnsi(window),
      // 纯文本行为不变。
      plainCjk: lineWidth("中文"),
      plainClip: clipColumns("中文", 3),
      plainFit: fitColumns("abc", 5),
      plainSlice: sliceColumns("中文abc", 2, 5),
    },
    {
      styledWidth: 4,
      clippedWidth: 2,
      clippedText: "中",
      clippedEndsWithReset: true,
      fittedWidth: 6,
      windowWidth: 2,
      windowText: "文",
      plainCjk: 4,
      plainClip: "中",
      plainFit: "abc  ",
      plainSlice: "文a",
    },
  );
});

test("candidates_are_display_only_and_never_become_answerable_ids", async () => {
  // 后端 2026-12-25c 定为 A：候选方案仅供阅读，不新增 candidateId，也不把候选
  // 合成假的问题/选项标识；需要用户选择的分支由 Lead 写成带 options 的问题。
  const { describeDraft, buildUpdate, checkAnswers } = await import(
    "../dist/ui/draft-confirm.js"
  );
  const base = snapshotFixture();
  const draft = describeDraft(
    {
      ...base,
      graph: graphWithProposal(base, 1, [], {
        candidates: [
          { id: "c_1", label: "候选一", recommended: true, reason: "理由一" },
          { id: "c_2", label: "候选二" },
        ],
        recommendedCandidateId: "c_1",
        recommendationReason: "默认先预览",
      }),
    },
    "tg_q",
  );

  const answerAttempt = checkAnswers(draft, [{ questionId: "c_1", optionId: "c_2" }]);
  const update = buildUpdate(draft, {
    kind: "answers",
    answers: [{ questionId: "c_1", optionId: "c_2" }],
  });

  assert.deepEqual(
    {
      questions: draft.questions,
      showsCandidates: draft.lines.some((line) => line.includes("候选方案：")),
      showsReadOnlyNote: draft.lines.some((line) => line.includes("仅供阅读")),
      answerAttempt,
      // 修订体里没有任何候选字段。
      updateKeys: Object.keys(update).sort(),
    },
    {
      questions: [],
      showsCandidates: true,
      showsReadOnlyNote: true,
      answerAttempt: [
        "问题「c_1」不在当前草案里：可能已被回答或已随新版本失效，请重新审阅后再答。",
      ],
      updateKeys: ["answers", "graphId", "revision", "type"],
    },
  );
});

test("terminal_input_carries_raw_key_sequences_unchanged", async () => {
  // 后端 2026-12-25c：data 必须是非空字符串，传真实字符/控制序列，不预转义、
  // 不 base64、不追加换行；没有有效租约就不发。
  const { createTerminalPane, terminalCommands } = await import(
    "../dist/frontend/terminal-pane.js"
  );
  const leased = createTerminalPane({
    paneId: "pane_term",
    runId: "run_1",
    attach: "taken-over",
    operator: "alice",
    capabilities: ["observe", "takeover"],
  });
  const observing = createTerminalPane({
    paneId: "pane_term",
    runId: "run_1",
    attach: "observing",
    operator: null,
    capabilities: ["observe", "takeover"],
  });
  const raw = ["\r", "\u001b[A", "\u0003", "\u007f", "中文😀", "ls -la\r"];

  assert.deepEqual(
    {
      sent: raw.map((data) => terminalCommands(leased, { type: "input", data })[0]?.data ?? null),
      empty: terminalCommands(leased, { type: "input", data: "" }),
      noLease: terminalCommands(observing, { type: "input", data: "\r" }),
    },
    {
      // 原样送达：不转义、不加换行、不改码点。
      sent: raw,
      empty: [],
      noLease: [],
    },
  );
});

test("terminal_takeover_release_and_native_input_routing", async () => {
  // 接管 / 释放 / 原生输入的路由：没有本客户端的租约就不进原生输入，按键也不转发；
  // 终端不可操作（属主不可达等）时一律只读，只给提示。
  const { handleKey, initialInputState } = await import("../dist/cli/dashboard-input.js");
  const observing = {
    paneId: "pane_term",
    attach: "observing",
    leased: false,
    canTakeover: true,
    operable: true,
    readonlyReason: null,
  };
  const leased = { ...observing, attach: "taken-over", leased: true };
  const readOnly = {
    ...observing,
    operable: false,
    readonlyReason: "这个运行由别的进程持有（属主不可达），终端句柄不在本进程",
  };
  const base = {
    focus: "transcript",
    activePaneId: "pane_term",
    approvals: [],
    paneEntryCount: 0,
  };

  const takeover = handleKey(initialInputState(), "t", { ...base, terminal: observing });
  const noLease = handleKey(initialInputState(), "i", { ...base, terminal: observing });
  const enter = handleKey(initialInputState(), "i", { ...base, terminal: leased });
  const forwardQ = handleKey(enter.state, "q", { ...base, terminal: leased });
  const forwardCtrlC = handleKey(enter.state, "\u0003", { ...base, terminal: leased });
  const forwardArrow = handleKey(enter.state, "\u001b[A", { ...base, terminal: leased });
  const exit = handleKey(enter.state, "\u001d", { ...base, terminal: leased });
  const release = handleKey(initialInputState(), "T", { ...base, terminal: leased });
  const releaseWithout = handleKey(initialInputState(), "T", { ...base, terminal: observing });
  // 只读：三个键都只给提示，不产生任何终端命令。
  const readOnlyT = handleKey(initialInputState(), "t", { ...base, terminal: readOnly });
  const readOnlyI = handleKey(initialInputState(), "i", { ...base, terminal: readOnly });
  const readOnlyRelease = handleKey(initialInputState(), "T", { ...base, terminal: readOnly });

  assert.deepEqual(
    {
      takeover: takeover.effects,
      noLeaseMode: noLease.state.mode,
      noLeaseFirstEffect: noLease.effects[0]?.type ?? null,
      enterMode: enter.state.mode,
      enterPane: enter.state.nativePaneId,
      // 原生输入阶段：q、Ctrl+C、方向键都原样转发，不退出、不当浏览键。
      forwardQ: forwardQ.effects,
      forwardCtrlC: forwardCtrlC.effects,
      forwardArrow: forwardArrow.effects,
      exitMode: exit.state.mode,
      exitEffects: exit.effects,
      release: release.effects,
      releaseWithoutFirstEffect: releaseWithout.effects[0]?.type ?? null,
      readOnly: [readOnlyT, readOnlyI, readOnlyRelease].map((entry) => ({
        mode: entry.state.mode,
        types: entry.effects.map((effect) => effect.type),
        hasTerminalEffect: entry.effects.some((effect) => effect.type.startsWith("terminal")),
      })),
    },
    {
      takeover: [{ type: "terminalTakeover", paneId: "pane_term" }, { type: "redraw" }],
      noLeaseMode: "browse",
      noLeaseFirstEffect: "notice",
      enterMode: "native",
      enterPane: "pane_term",
      forwardQ: [{ type: "terminalInput", paneId: "pane_term", data: "q" }],
      forwardCtrlC: [{ type: "terminalInput", paneId: "pane_term", data: "\u0003" }],
      forwardArrow: [{ type: "terminalInput", paneId: "pane_term", data: "\u001b[A" }],
      exitMode: "browse",
      exitEffects: [{ type: "redraw" }],
      release: [{ type: "terminalRelease", paneId: "pane_term" }, { type: "redraw" }],
      releaseWithoutFirstEffect: "notice",
      readOnly: [
        { mode: "browse", types: ["notice", "redraw"], hasTerminalEffect: false },
        { mode: "browse", types: ["notice", "redraw"], hasTerminalEffect: false },
        { mode: "browse", types: ["notice", "redraw"], hasTerminalEffect: false },
      ],
    },
  );
});

const terminalPaneSnapshot = (over = {}) =>
  paneSnapshot({
    paneId: "pane_term",
    nodeId: "cases",
    attemptId: "att_cases_1",
    sessionId: "sess_cases",
    role: "test-author",
    source: "terminal",
    capabilities: ["observe", "takeover"],
    entries: [],
    lastProgressAt: null,
    screen: { columns: 20, rows: 3, lines: ["$ "], alternateScreen: false },
    ...over,
  });

test("the_tui_takes_over_and_forwards_raw_keys_to_the_terminal", async () => {
  // 观察器里的接管与原生输入：按键原样发给 terminal.input（不转义、不加换行），
  // 操作者是本客户端；Ctrl+] 退出输入后不再转发。属主不可达时一律只读。
  const owned = (over = {}) => ({ ...runHeader(), ownerReachable: true, ...over });
  const leased = snapshotFixture({
    lastSeq: 0,
    run: owned(),
    panes: [terminalPaneSnapshot({ attach: "taken-over", operator: "boss-cli" })],
  });
  const observing = snapshotFixture({
    lastSeq: 0,
    run: owned(),
    panes: [terminalPaneSnapshot({ attach: "observing", operator: null })],
  });
  const foreign = snapshotFixture({
    lastSeq: 0,
    run: { ...runHeader(), ownerReachable: false },
    panes: [terminalPaneSnapshot({ attach: "observing", operator: null })],
  });

  const forwarded = await runTuiKeys(leased, [
    { key: "i", until: (ctx) => ctx.painted().includes("原生输入") },
    { key: "ls\r", until: (ctx) => ctx.transport.calls.execute.some((e) => e.type === "terminal.input") },
    { key: "\u001d", settle: 150 },
  ]);
  const withoutLease = await runTuiKeys(observing, [
    { key: "i", until: (ctx) => ctx.painted().includes("接管租约") },
    { key: "q", settle: 150 },
  ]);
  const takeover = await runTuiKeys(observing, [
    { key: "t", until: (ctx) => ctx.transport.calls.execute.some((e) => e.type === "terminal.takeover") },
  ]);
  const readOnly = await runTuiKeys(foreign, [
    { key: "t", until: (ctx) => ctx.painted().includes("只读观察") },
    { key: "i", settle: 150 },
  ]);

  const withoutResize = (result) => result.types.filter((type) => type !== "terminal.resize");
  const input = forwarded.all.find((entry) => entry.type === "terminal.input")?.payload ?? null;
  const resize = forwarded.all.filter((entry) => entry.type === "terminal.resize");
  const takeoverPayload =
    takeover.all.find((entry) => entry.type === "terminal.takeover")?.payload ?? null;

  assert.deepEqual(
    {
      forwardedTypes: withoutResize(forwarded),
      data: input?.data ?? null,
      operator: input?.operator ?? null,
      paneId: input?.paneId ?? null,
      // 尺寸跟随窗格几何：只发一次，且是 >=1 的整数（前端钳过）。
      resizeCount: resize.length,
      resizeSize: resize[0]
        ? {
            columns: Number.isInteger(resize[0].payload.columns),
            rows: Number.isInteger(resize[0].payload.rows),
            positive:
              resize[0].payload.columns >= 1 && resize[0].payload.rows >= 1,
          }
        : null,
      // 没有租约：只给提示，不发输入/接管命令（改尺寸仍可发）。
      withoutLeaseTypes: withoutResize(withoutLease),
      takeoverTypes: withoutResize(takeover),
      takeoverOperator: takeoverPayload?.operator ?? null,
      // 属主不可达：接管与输入都不发，连改尺寸也不发（句柄不在本进程）。
      readOnlyTypes: readOnly.types,
    },
    {
      forwardedTypes: ["terminal.input"],
      data: "ls\r",
      operator: "boss-cli",
      paneId: "pane_term",
      resizeCount: 1,
      resizeSize: { columns: true, rows: true, positive: true },
      withoutLeaseTypes: [],
      takeoverTypes: ["terminal.takeover"],
      takeoverOperator: "boss-cli",
      readOnlyTypes: [],
    },
  );
});

test("terminal_input_feedback_only_flags_incomplete_writes", async () => {
  // 后端 2026-12-25d：正常 written === bytes；completed 但没写满不能当完整投递。
  const { describeTerminal, isCleanInput } = await import("../dist/ui/terminal-feedback.js");
  const receipt = (result) => ({
    commandId: "c1",
    type: "terminal.input",
    acceptedAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:00:01.000Z",
    status: "completed",
    detail: null,
    code: null,
    result,
  });

  assert.deepEqual(
    {
      clean: isCleanInput(receipt({ bytes: 5, written: 5 })),
      partial: isCleanInput(receipt({ bytes: 5, written: 3 })),
      missingFields: isCleanInput(receipt({ runId: "run_1" })),
      failed: isCleanInput(null),
      partialLines: describeTerminal("input", "pane_term", receipt({ bytes: 5, written: 3 })),
      cleanLines: describeTerminal("input", "pane_term", receipt({ bytes: 5, written: 5 })),
    },
    {
      clean: true,
      partial: false,
      missingFields: true,
      failed: false,
      partialLines: [
        "终端 pane_term 输入未完整写入（已写入 3 / 应写 5 字节）",
        "字节是否被终端解释或回显：以后续屏幕为准，界面此刻无法确认。",
      ],
      cleanLines: [
        "终端 pane_term 输入已受理（已写入 5 / 应写 5 字节）",
        "字节是否被终端解释或回显：以后续屏幕为准，界面此刻无法确认。",
      ],
    },
  );
});


test("member_control_keys_route_only_when_the_pane_allows_them", async () => {
  // 后端 2026-12-26 起 member.send / member.input.enable / member.revoke 真生效；
  // 入口不满足就只给提示，不发命令。
  const { handleKey, initialInputState } = await import("../dist/cli/dashboard-input.js");
  const base = {
    focus: "transcript",
    activePaneId: "pane_impl",
    approvals: [],
    paneEntryCount: 0,
  };
  const ready = {
    paneId: "pane_impl",
    canStop: true,
    canRevoke: true,
    canToggleInput: true,
    inputEnabled: true,
    canSendMember: true,
  };
  const inputOff = { ...ready, inputEnabled: false, canSendMember: false };
  const noCaps = {
    ...ready,
    canStop: false,
    canRevoke: false,
    canToggleInput: false,
    inputEnabled: false,
    canSendMember: false,
  };

  const stop = handleKey(initialInputState(), "s", { ...base, pane: ready });
  const revoke = handleKey(initialInputState(), "x", { ...base, pane: ready });
  const toggle = handleKey(initialInputState(), "m", { ...base, pane: ready });
  const enterSend = handleKey(initialInputState(), "M", { ...base, pane: ready });
  const typed = handleKey(enterSend.state, "继续写", { ...base, pane: ready });
  const submitted = handleKey(typed.state, "\r", { ...base, pane: ready });
  const emptySubmit = handleKey(enterSend.state, "\r", { ...base, pane: ready });
  const cancelled = handleKey(enterSend.state, "\u001b", { ...base, pane: ready });
  const deniedSend = handleKey(initialInputState(), "M", { ...base, pane: inputOff });
  const deniedStop = handleKey(initialInputState(), "s", { ...base, pane: noCaps });
  const deniedRevoke = handleKey(initialInputState(), "x", { ...base, pane: noCaps });

  const firstType = (entry) => entry.effects[0]?.type ?? null;
  const hasMemberSend = (entry) =>
    entry.effects.some((effect) => effect.type === "memberSend");

  assert.deepEqual(
    {
      stop: stop.effects,
      revoke: revoke.effects,
      toggle: toggle.effects,
      enterMode: enterSend.state.mode,
      enterPane: enterSend.state.memberPaneId,
      submittedEffects: submitted.effects,
      submittedMode: submitted.state.mode,
      emptySubmitFirst: firstType(emptySubmit),
      emptySubmitSends: hasMemberSend(emptySubmit),
      cancelledMode: cancelled.state.mode,
      cancelledSends: hasMemberSend(cancelled),
      deniedSendFirst: firstType(deniedSend),
      deniedSendMode: deniedSend.state.mode,
      deniedStopFirst: firstType(deniedStop),
      deniedRevokeFirst: firstType(deniedRevoke),
    },
    {
      stop: [{ type: "paneStop", paneId: "pane_impl" }, { type: "redraw" }],
      revoke: [{ type: "paneRevoke", paneId: "pane_impl" }, { type: "redraw" }],
      toggle: [{ type: "memberInputToggle", paneId: "pane_impl" }, { type: "redraw" }],
      enterMode: "member",
      enterPane: "pane_impl",
      submittedEffects: [
        { type: "memberSend", paneId: "pane_impl", text: "继续写" },
        { type: "redraw" },
      ],
      submittedMode: "browse",
      emptySubmitFirst: "notice",
      emptySubmitSends: false,
      cancelledMode: "browse",
      cancelledSends: false,
      deniedSendFirst: "notice",
      deniedSendMode: "browse",
      deniedStopFirst: "notice",
      deniedRevokeFirst: "notice",
    },
  );
});

test("member_feedback_never_upgrades_delivered_into_executed", async () => {
  // `delivered` 只表示交到协议调用；跨进程/已结束没有活会话时后端 failed。
  const { describeMemberAction } = await import("../dist/ui/member-feedback.js");
  const receipt = (over = {}) => ({
    commandId: "c1",
    type: "member.send",
    acceptedAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:00:01.000Z",
    status: "completed",
    detail: null,
    code: null,
    result: null,
    ...over,
  });

  assert.deepEqual(
    {
      noCommand: describeMemberAction("send", "pane_impl", null, "窗格能力不满足"),
      disabled: describeMemberAction(
        "send",
        "pane_impl",
        receipt({ status: "rejected", code: "ERR_MEMBER_INPUT_DISABLED", detail: "member input disabled" }),
      ),
      noLiveSession: describeMemberAction(
        "send",
        "pane_impl",
        receipt({ status: "failed", code: "ERR_DISPATCH_FAILED", detail: "no live member session for node implement" }),
      ),
      revoke: describeMemberAction("revoke", "pane_impl", receipt({ result: { revoked: true } })),
      inputOn: describeMemberAction("input", "pane_impl", receipt({ result: { enabled: true } })),
      inputOff: describeMemberAction("input", "pane_impl", receipt({ result: { enabled: false } })),
      sent: describeMemberAction(
        "send",
        "pane_impl",
        receipt({ result: { delivery: { state: "delivered" } } }),
      ),
      queued: describeMemberAction(
        "send",
        "pane_impl",
        receipt({ result: { delivery: { state: "queued" } } }),
      ),
      uncertain: describeMemberAction(
        "send",
        "pane_impl",
        receipt({ result: { delivery: { state: "unknown", detail: "会话状态不明" } } }),
      ),
      unsupported: describeMemberAction(
        "send",
        "pane_impl",
        receipt({ result: { delivery: { state: "unsupported" } } }),
      ),
    },
    {
      noCommand: ["窗格 pane_impl 发给成员没有发出命令：窗格能力不满足"],
      disabled: ["窗格 pane_impl 发给成员被拒：成员输入还没开启，先开启再发。"],
      noLiveSession: [
        "窗格 pane_impl 发给成员不可用：本进程没有这个成员的活会话（跨进程观察或尝试已结束）。",
        "要到发起这次运行的那个窗口里操作。",
      ],
      revoke: [
        "窗格 pane_impl 撤销已完成：输入已关闭，并停止了当前这次尝试。",
        "撤销只影响当前活跃尝试：以后的新运行仍按项目配置与确认图重新授权。",
      ],
      inputOn: ["窗格 pane_impl 成员输入开关：成员输入已开启（按 M 发消息）。"],
      inputOff: ["窗格 pane_impl 成员输入开关：成员输入已关闭。"],
      sent: [
        "窗格 pane_impl 发给成员已受理：已交到协议调用。",
        "交到协议调用不代表成员已经执行或已读；结果以后续运行状态为准。",
      ],
      // queued / unknown / unsupported 各自的措辞已说清，不再重复"交到协议调用"那句。
      queued: ["窗格 pane_impl 发给成员已受理：已排队，尚未执行。"],
      uncertain: [
        "窗格 pane_impl 发给成员已受理：投递结果不确定，不要盲目重发（会话状态不明）。",
      ],
      unsupported: ["窗格 pane_impl 发给成员已受理：当前适配器不支持，未送达。"],
    },
  );
});

test("the_tui_sends_a_message_to_a_live_member", async () => {
  // 端到端：成员输入已开启时按 M 输入、回车发出 member.send；按 m 发开关命令。
  const owned = { ...runHeader(), ownerReachable: true };
  const member = paneSnapshot({
    paneId: "pane_impl",
    capabilities: ["observe", "approve", "answer", "stop", "revoke", "retry", "send"],
    inputEnabled: true,
    entries: [],
    lastProgressAt: null,
  });
  const snapshot = snapshotFixture({ lastSeq: 0, run: owned, panes: [member] });

  const sent = await runTuiKeys(snapshot, [
    { key: "M", until: (ctx) => ctx.painted().includes("发给成员") },
    { key: "继续写", until: (ctx) => ctx.painted().includes("继续写") },
    { key: "\r", until: (ctx) => ctx.transport.calls.execute.some((e) => e.type === "member.send") },
  ]);
  const toggled = await runTuiKeys(snapshot, [
    { key: "m", until: (ctx) => ctx.transport.calls.execute.some((e) => e.type === "member.input.enable") },
  ]);

  const sendPayload = sent.all.find((entry) => entry.type === "member.send")?.payload ?? null;
  const togglePayload =
    toggled.all.find((entry) => entry.type === "member.input.enable")?.payload ?? null;

  assert.deepEqual(
    {
      sendText: sendPayload?.text ?? null,
      sendPane: sendPayload?.paneId ?? null,
      sendAttempt: sendPayload?.attemptId ?? null,
      toggleEnabled: togglePayload?.enabled ?? null,
    },
    {
      sendText: "继续写",
      sendPane: "pane_impl",
      sendAttempt: "att_impl_1",
      // 开关是"取反"：当前已开启，发出去的是关闭。
      toggleEnabled: false,
    },
  );
});

test("artifact_preview_and_verification_readings_stay_honest", async () => {
  // 差异预览与验收重跑的读法：命令没完成不显示业务内容；`recorded` 不是"重跑成功"。
  const { readArtifactPreview, formatArtifactPreview, readVerification, formatVerification } =
    await import("../dist/frontend/cli-shell.js");
  const receipt = (type, over = {}) => ({
    commandId: "c1",
    type,
    acceptedAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:00:01.000Z",
    status: "completed",
    detail: null,
    code: null,
    result: null,
    ...over,
  });

  const textDiff = formatArtifactPreview(
    receipt("artifact.preview", {
      result: {
        path: "src/a.ts",
        mode: "replace",
        previewStatus: "ready",
        deliveryStatus: "pending",
        binary: false,
        truncated: false,
        added: 2,
        removed: 1,
        beforeBytes: 10,
        afterBytes: 12,
        diff: "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1,2 @@\n-old\n+new\n+more",
      },
    }),
  );
  const binary = formatArtifactPreview(
    receipt("artifact.preview", {
      result: {
        path: "logo.png",
        mode: "create",
        previewStatus: "ready",
        binary: true,
        truncated: false,
        beforeBytes: 0,
        afterBytes: 2048,
        note: "binary file: 0 -> 2048 bytes",
        diff: null,
      },
    }),
  );
  const rejected = formatArtifactPreview(
    receipt("artifact.preview", { status: "failed", code: "ERR_ARTIFACT_CHANGED", detail: "candidate changed" }),
  );
  const recorded = formatVerification(
    receipt("verification.run", {
      result: {
        runId: "run_1",
        source: "recorded",
        rerunnable: false,
        executedAt: "2026-01-01T00:00:00.000Z",
        command: null,
        exitCode: 1,
        stdout: "",
        stderr: "",
        attempts: 1,
      },
    }),
  );
  const rerun = formatVerification(
    receipt("verification.run", {
      detail: "verification re-run: exit 0",
      result: {
        runId: "run_1",
        source: "rerun",
        rerunnable: true,
        executedAt: "2026-01-02T00:00:00.000Z",
        command: null,
        exitCode: 0,
        stdout: "ok\n",
        stderr: "",
        attempts: 2,
        previous: { source: "run", executedAt: null, command: null, exitCode: 1, stdout: "", stderr: "", attempts: 1 },
      },
    }),
  );

  assert.deepEqual(
    {
      textDiffHead: textDiff[0],
      textDiffCounts: textDiff[1],
      textDiffHasHunk: textDiff.some((line) => line.includes("@@ -1 +1,2 @@")),
      binaryLine: binary[1],
      binaryNote: binary[2],
      rejected: rejected[0],
      recordedHead: recorded[0],
      recordedExit: recorded[1],
      rerunHead: rerun[0],
      rerunPrevious: rerun[2],
      readArtifactKeepsNulls: readArtifactPreview(receipt("artifact.preview")).diff === null,
      readVerificationSource: readVerification(rerun[0] ? receipt("verification.run", { result: { source: "rerun" } }) : receipt("verification.run")).source,
    },
    {
      textDiffHead: "差异预览：src/a.ts · 替换 · ready",
      textDiffCounts: "+2 / -1",
      textDiffHasHunk: true,
      binaryLine: "二进制文件，不给文本差异（0 → 2048 字节）",
      binaryNote: "说明：binary file: 0 -> 2048 bytes",
      rejected: "差异预览失败：candidate changed",
      recordedHead: "这次运行没有记录可重跑的测试文件：以下是原记录，没有重跑。",
      recordedExit: "退出码 1，第 1 次，2026-01-01T00:00:00.000Z",
      rerunHead: "已重跑验收（rerun）",
      rerunPrevious: "上一次：来源 run，退出码 1，第 1 次",
      readArtifactKeepsNulls: true,
      readVerificationSource: "rerun",
    },
  );
});

test("the_wizard_can_rerun_verification_after_the_run", async () => {
  // 向导在运行结束后问一次"重跑验收"；答 y 才发 verification.run，并把结果说给用户。
  const { runGoalWizard } = await import("../dist/cli/setup.js");
  const delivered = snapshotFixture({
    run: runHeader({ runId: "run_new", status: "completed", unresolvedRequests: 0 }),
    panes: [],
    nodes: [],
    requests: [],
    delivery: { status: "pending", pending: 0, deletions: 0, detail: "", items: [] },
  });
  const transport = fakeTransport(snapshotFixture(), []);
  transport.snapshots = [snapshotFixture(), delivered];
  const inner = transport.execute.bind(transport);
  transport.execute = async (envelope) => {
    if (envelope.type === "run.start") {
      transport.push(
        backendEvent(6, "run.started", {
          run: { runId: "run_new", graphId: "tg_new", revision: 1, status: "running", pendingRequests: [] },
        }, { origin: "scheduler", source: "backend" }),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      transport.push(
        backendEvent(7, "run.finished", { runId: "run_new", status: "completed", reason: null }, { origin: "scheduler", source: "backend" }),
      );
    }
    return inner(envelope);
  };
  transport.setReceipt((envelope) => {
    switch (envelope.type) {
      case "task.create":
        return { status: "completed", result: { task: { graphId: "tg_new", revision: 1, state: "draft", nodeCount: 1, issues: [] }, daemonCount: 1 } };
      case "task.confirm":
        return { status: "completed", result: { graphId: "tg_new", revision: 1, hash: "h" } };
      case "run.start":
        return { status: "completed", result: { runId: "run_new", graphId: "tg_new", status: "running", background: true } };
      case "verification.run":
        return {
          status: "completed",
          detail: "verification re-run: exit 0",
          result: {
            runId: "run_new",
            source: "rerun",
            rerunnable: true,
            executedAt: "2026-12-26T00:00:00.000Z",
            command: null,
            exitCode: 0,
            stdout: "ok\n",
            stderr: "",
            attempts: 2,
            previous: { source: "run", executedAt: null, command: null, exitCode: 1, stdout: "", stderr: "", attempts: 1 },
          },
        };
      default:
        return { status: "rejected", detail: `unexpected ${envelope.type}` };
    }
  });

  const client = new FrontendClient(transport);
  await client.open();
  transport.deliver();
  const printed = [];
  const log = console.log;
  console.log = (...args) => {
    printed.push(args.join(" "));
  };
  try {
    await runGoalWizard(
      client,
      "修正一个错字",
      async (question, fallback) =>
        question.includes("重跑验收") ? "y" : question.includes("写回方式") ? "3" : fallback,
      false,
      "single-edit",
    );
  } finally {
    console.log = log;
  }
  const types = transport.calls.execute.map((envelope) => envelope.type);
  await client.close();

  assert.deepEqual(
    {
      reran: types.includes("verification.run"),
      showsRerun: printed.some((line) => line.includes("已重跑验收")),
      showsPrevious: printed.some((line) => line.includes("上一次：来源 run，退出码 1，第 1 次")),
    },
    { reran: true, showsRerun: true, showsPrevious: true },
  );
});

test("dashboard_says_paused_without_hiding_answerable_requests", async () => {
  // 暂停（契约里节点与运行都有 `paused`）要说"已暂停"，但**不能**盖掉待决请求：
  // 暂停期间许可与澄清仍然可答，说成"已暂停"会让用户以为不用管了。
  // 窗格还在 running 时也不说暂停——进行中的回合不被打断。
  const { stageOf, stageLabel } = await import("../dist/ui/dashboard.js");
  const node = (over = {}) => ({
    nodeId: "implement",
    title: "实现",
    role: "implementation",
    status: "running",
    dependsOn: [],
    attemptIds: [],
    artifactIds: [],
    paneIds: [],
    readScopes: [],
    ...over,
  });
  const paneWith = (over = {}) => ({ ...pane("pane_impl", "implementation"), ...over });
  const paused = node({ status: "paused" });

  const actual = {
    waitingOnPausedNode: stageOf(paneWith({ status: "waiting" }), paused),
    runningTurnOnPausedNode: stageOf(paneWith({ status: "running" }), paused),
    permissionOnPausedNode: stageOf(paneWith({ status: "awaiting_permission" }), paused),
    answerOnPausedNode: stageOf(
      paneWith({
        status: "awaiting_user",
        pendingApprovals: [{ ref: requestRef({ kind: "ask" }), title: "要不要保留换行" }],
      }),
      paused,
    ),
    label: stageLabel("paused"),
  };

  assert.deepEqual(actual, {
    waitingOnPausedNode: "paused",
    runningTurnOnPausedNode: "running",
    permissionOnPausedNode: "awaiting-permission",
    answerOnPausedNode: "awaiting-answer",
    label: "已暂停",
  });
});

test("run_retry_is_offered_only_for_finished_runs", async () => {
  // 后端 2026-12-26d：活跃运行重试会被 ERR_RUN_STILL_RUNNING 拒，入口先按状态挡掉。
  const { handleKey, initialInputState } = await import("../dist/cli/dashboard-input.js");
  const base = {
    focus: "transcript",
    activePaneId: "pane_impl",
    approvals: [],
    paneEntryCount: 0,
  };
  const finished = { runId: "run_1", status: "failed", retryable: true };
  const active = { runId: "run_1", status: "running", retryable: false };

  const allowed = handleKey(initialInputState(), "R", { ...base, run: finished });
  const denied = handleKey(initialInputState(), "R", { ...base, run: active });
  const noRun = handleKey(initialInputState(), "R", base);

  assert.deepEqual(
    {
      allowed: allowed.effects,
      deniedFirst: denied.effects[0]?.type ?? null,
      deniedSendsRetry: denied.effects.some((effect) => effect.type === "runRetry"),
      noRunEffects: noRun.effects,
    },
    {
      allowed: [{ type: "runRetry", runId: "run_1" }, { type: "redraw" }],
      deniedFirst: "notice",
      deniedSendsRetry: false,
      noRunEffects: [],
    },
  );
});

test("run_retry_feedback_names_the_new_run_and_says_the_window_stays", async () => {
  // 新 runId 必须说清，且不能假装窗口已经跟过去（事件订阅按 runId 建立）。
  const { describeRunRetry } = await import("../dist/ui/run-retry-feedback.js");
  const receipt = (over = {}) => ({
    commandId: "c1",
    type: "run.retry",
    acceptedAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:00:01.000Z",
    status: "completed",
    detail: null,
    code: null,
    result: null,
    ...over,
  });

  assert.deepEqual(
    {
      noCommand: describeRunRetry("run_1", null, "当前来源不支持"),
      stillRunning: describeRunRetry(
        "run_1",
        receipt({ status: "failed", code: "ERR_RUN_STILL_RUNNING", detail: "run is active" }),
      ),
      unavailable: describeRunRetry(
        "run_1",
        receipt({ status: "rejected", code: "ERR_RUN_CONTROL_UNAVAILABLE" }),
      ),
      unknown: describeRunRetry("run_1", receipt({ status: "unknown", detail: "transport closed" })),
      created: describeRunRetry(
        "run_1",
        receipt({ result: { runId: "run_2", sourceRunId: "run_1", graphId: "tg_1", revision: 3 } }),
      ),
      missingRunId: describeRunRetry("run_1", receipt({ result: { sourceRunId: "run_1" } })),
    },
    {
      noCommand: ["重试运行 run_1 没有发出命令：当前来源不支持"],
      stillRunning: ["重试运行 run_1 被拒：运行还在进行。先等它结束，或取消后再重试。"],
      unavailable: ["重试运行 run_1 不可用：运行由另一个进程持有，本窗口没有控制通道。"],
      unknown: [
        "重试运行 run_1 的结果未知：后端是否已新建运行无法确认（transport closed）。",
        "不要直接重试：先用同一 commandId 重放核验回执。",
      ],
      created: [
        "重试运行 run_1 已受理：新建运行 run_2（同一图 tg_1 版本 3）",
        "旧运行与它的交付原样保留；本窗口仍显示旧运行——用 `run watch <新 runId>` 打开新运行。",
      ],
      missingRunId: [
        "重试运行 run_1 已受理，但回执没有给出新运行标识。",
        "旧运行与它的交付原样保留；本窗口仍显示旧运行——用 `run watch <新 runId>` 打开新运行。",
      ],
    },
  );
});

test("the_tui_retries_a_finished_run_and_refuses_an_active_one", async () => {
  // 端到端：已结束的运行按 R 发 run.retry；活跃运行按 R 不发命令。
  const finished = snapshotFixture({
    lastSeq: 0,
    run: { ...runHeader(), status: "failed", ownerReachable: true },
  });
  const active = snapshotFixture({
    lastSeq: 0,
    run: { ...runHeader(), status: "running", ownerReachable: true },
  });

  const retried = await runTuiKeys(finished, [
    { key: "R", until: (ctx) => ctx.transport.calls.execute.some((e) => e.type === "run.retry") },
  ]);
  const refused = await runTuiKeys(active, [
    { key: "R", until: (ctx) => ctx.painted().includes("还在进行") },
    { key: "q", settle: 150 },
  ]);

  const payload = retried.all.find((entry) => entry.type === "run.retry")?.payload ?? null;
  assert.deepEqual(
    {
      retriedTypes: retried.types,
      runId: payload?.runId ?? null,
      refusedTypes: refused.types,
    },
    { retriedTypes: ["run.retry"], runId: "run_1", refusedTypes: [] },
  );
});
