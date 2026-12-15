import assert from "node:assert/strict";
import test from "node:test";

// 前后端契约（前后端架构 Task 1，修订第 1 轮）。
//
// 快照按“选中的那一次运行”组织，字段名与语义对齐前端真实读取代码
// （src/frontend/contracts.ts 的 validateSnapshot、src/ui/transcript.ts 的
// applyBackendEvent 与 handleUiAction）。这里测的是：
//   - 后端能在命令到达任何 Agent 之前拒绝它；
//   - 前端只凭快照就能渲染任务图与窗格，不读数据库、不持有进程句柄。
// 输入全部是内存里的命令、快照与租约表，不启动进程，不读写数据库。

import {
  BACKEND_COMMAND_NAMES,
  BACKEND_CONTRACT_VERSION,
  BACKEND_EVENT_KINDS,
  CommandReceiptLedger,
  assertBackendCommand,
  assertBackendEvent,
  assertBackendSnapshot,
  assertPaneOwnership,
  assertRequestRefBinding,
  assertRouteComplete,
  assertTerminalTakeoverOwnership,
  capabilitiesFor,
  executeCommand,
} from "../dist/backend/contracts.js";
import { CAPABILITY_NAMES } from "../dist/core/contracts.js";
import { ContractError, requestKey } from "../dist/core/validate.js";

/** 以 ContractError(code, path) 拒绝，并返回错误；其它异常直接让测试失败。 */
/** 以 ContractError(code, path) 拒绝，并返回 { code, path }；其它异常直接让测试失败。 */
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

/**
 * 窗格能力的真实输入：配置证据、节点授权、输入状态，加上窗格来源。
 * 能力不看“此刻有没有待决请求”，所以这里没有那个参数。
 */
const caps = (config, auth, inputEnabled, source) =>
  capabilitiesFor({ config, auth, inputEnabled, ...(source ? { source } : {}) });

const projectId = "proj_1";

/* ---------- 路由与请求引用 ---------- */

const leadRoute = {
  projectId,
  runId: "run_1",
  revision: 1,
  nodeId: "cases",
  attemptId: "att_cases_1",
  sessionId: "sess_cases",
};

const memberARoute = {
  projectId,
  runId: "run_1",
  revision: 1,
  nodeId: "impl",
  attemptId: "att_impl_1",
  sessionId: "sess_impl",
};

const memberBRoute = {
  projectId,
  runId: "run_1",
  revision: 1,
  nodeId: "docs",
  attemptId: "att_docs_1",
  sessionId: "sess_docs",
};

const permitA = { ...memberARoute, kind: "permit", connectionEpoch: 2, nativeId: "7" };
const askB = { ...memberBRoute, kind: "ask", connectionEpoch: 1, nativeId: "3" };

/* ---------- 能力证据 ---------- */

const evidence = (state) => ({ state, source: "live", version: "1.0", profile: null, checkedAt: now() });

/** 什么都已证实的配置。 */
const verifiedConfig = {
  configId: "cfg_lead",
  candidateId: "cand_lead",
  product: "Lead",
  version: "1.0",
  profile: null,
  identityHash: "h_lead",
  capabilities: {
    "conversation.read": evidence("verified"),
    "conversation.send": evidence("verified"),
    "conversation.reply": evidence("verified"),
    "permission.native": evidence("verified"),
    cancel: evidence("verified"),
    resume: evidence("verified"),
    "workspace.read": evidence("verified"),
    "workspace.write": evidence("verified"),
    "artifact.report": evidence("verified"),
  },
};

/** 成员使用的配置：证据齐全，所以它的窗格可以处理原生许可。 */
const memberConfig = {
  ...verifiedConfig,
  configId: "cfg_member",
  candidateId: "cand_member",
  product: "Member",
  identityHash: "h_member",
};

/** 能收普通消息，但原生许可能力仍是 unknown 的配置。 */
const unknownPermissionConfig = {
  ...memberConfig,
  configId: "cfg_member_unknown",
  identityHash: "h_member_unknown",
  capabilities: {
    ...verifiedConfig.capabilities,
    "permission.native": evidence("unknown"),
  },
};

/** 根本没有 conversation.send 证据的配置。 */
const noSendConfig = {
  ...verifiedConfig,
  configId: "cfg_tui",
  candidateId: "cand_tui",
  product: "Tui",
  identityHash: "h_tui",
  capabilities: {
    ...verifiedConfig.capabilities,
    "conversation.send": evidence("failed"),
    "permission.native": evidence("unknown"),
  },
};

/* ---------- 任务图（可画出关系图） ---------- */

const graph = {
  graphId: "tg_1",
  revision: 1,
  objective: "实现 CSV 导出并写文档",
  state: "confirmed",
  hash: "hash_1",
  workspace: { root: "D:\\work\\demo", mode: "git" },
  nodes: [
    { nodeId: "cases", title: "梳理用例", role: "reviewer", readScopes: ["."], writeScopes: [] },
    { nodeId: "impl", title: "实现导出", role: "worker", readScopes: ["src"], writeScopes: ["src"] },
    { nodeId: "docs", title: "写文档", role: "writer", readScopes: ["src", "docs"], writeScopes: ["docs"] },
  ],
  edges: [
    { from: "cases", to: "impl", kind: "provides" },
    { from: "impl", to: "docs", kind: "provides" },
    { from: "docs", to: "impl", kind: "depends_on" },
  ],
  blockers: [],
  issues: [],
};

/* ---------- 快照条目 ---------- */

const nodeState = (overrides = {}) => ({
  nodeId: "impl",
  title: "实现导出",
  role: "worker",
  status: "running",
  dependsOn: [],
  attemptIds: ["att_impl_1"],
  artifactIds: [],
  paneIds: ["pane_impl"],
  readScopes: ["src"],
  writeScopes: ["src"],
  ...overrides,
});

/** 每个节点允许什么：决定成员窗格能提供哪些动作。 */
const nodeAuth = (overrides = {}) => ({
  nodeId: "impl",
  configId: "cfg_member",
  /** 节点要求的权限档；只读节点不得被授予写或终端接管。 */
  permissionProfile: "workspace-write",
  readOnly: false,
  /** 范围内仍需逐次审批的命令；为空表示没有需要用户决定的许可。 */
  approvalOperations: ["npm test"],
  /** 节点策略是否允许用户向它发送普通消息。 */
  allowMemberInput: true,
  /** 节点策略是否允许用户回答澄清。 */
  allowAnswer: true,
  ...overrides,
});

const pane = (overrides = {}) => ({
  paneId: "pane_impl",
  runId: "run_1",
  nodeId: "impl",
  attemptId: "att_impl_1",
  sessionId: "sess_impl",
  agentId: "cfg_member",
  role: "worker",
  product: "Member",
  source: "structured",
  status: "running",
  attach: "detached",
  capabilities: [],
  inputEnabled: false,
  entries: [],
  pendingApprovals: [],
  lastProgressAt: null,
  screen: null,
  manualTakeover: false,
  operator: null,
  ...overrides,
});

const leadPane = (overrides = {}) =>
  pane({
    paneId: "pane_cases",
    nodeId: "cases",
    attemptId: "att_cases_1",
    sessionId: "sess_cases",
    agentId: "cfg_lead",
    role: "reviewer",
    product: "Lead",
    ...overrides,
  });

const tuiPane = (overrides = {}) =>
  pane({
    paneId: "pane_docs",
    nodeId: "docs",
    attemptId: "att_docs_1",
    sessionId: "sess_docs",
    agentId: "cfg_tui",
    role: "writer",
    product: "Tui",
    source: "terminal",
    attach: "observing",
    screen: { columns: 80, rows: 24, lines: [""], alternateScreen: false },
    ...overrides,
  });

const request = (overrides = {}) => ({
  request: permitA,
  paneId: "pane_impl",
  kind: "permit",
  text: "运行 shell 命令",
  command: "npm test",
  scope: "src",
  status: "pending",
  ...overrides,
});

/** 一份自洽的快照：一次运行、三个窗格（结构化 Lead、结构化成员、终端成员）。 */
const snapshot = (overrides = {}) => {
  // 每个窗格的能力都按后端规则、用它自己的真实依据算出来（终端窗格要带上来源）。
  const capabilities = {
    "pane_cases": caps(verifiedConfig, nodeAuth({ nodeId: "cases", configId: "cfg_lead", approvalOperations: [] }), false),
    "pane_impl": caps(memberConfig, nodeAuth(), false),
    "pane_docs": caps(noSendConfig, nodeAuth({ nodeId: "docs", configId: "cfg_tui", allowMemberInput: false }), false, "terminal"),
  };
  return {
    contractVersion: BACKEND_CONTRACT_VERSION,
    revision: 7,
    lastSeq: 12,
    generatedAt: now(),
    projectId,
    project: {
      projectId,
      root: "D:\\work\\demo",
      dataDir: "D:\\data\\proj_1",
      settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 },
    },
    agents: {
      lead: { agentId: "cfg_lead", product: "Lead", version: "1.0", model: "gpt-5", executable: "lead.exe", argv: ["--profile", "acp"] },
      member: { agentId: "cfg_member", product: "Member", version: "1.0", model: "claude", executable: "member.exe", argv: [] },
    },
    configs: [verifiedConfig, memberConfig, unknownPermissionConfig, noSendConfig],
    graph,
    run: {
      runId: "run_1",
      graphId: "tg_1",
      graphRevision: 1,
      revision: 1,
      status: "running",
      mode: "team",
      createdAt: now(),
      // 运行实际改动文件的工作区；没记下来时为 null（不是项目根）。
      workspace: "D:\work\demo",
      member: { agentId: "cfg_member", product: "Member", model: "claude" },
      lead: { agentId: "cfg_lead", product: "Lead", model: "gpt-5" },
      unresolvedRequests: 1,
      viewPath: "D:\data\proj_1\runs\run_1\view.json",
      verification: null,
    },
    runs: [{ runId: "run_1", graphId: "tg_1", revision: 1, status: "running" }],
    nodes: [
      // 运行态节点的读写范围与任务图里它的定义一致（后端不得凭快照扩大授权）。
      nodeState({ nodeId: "cases", title: "梳理用例", role: "reviewer", attemptIds: ["att_cases_1"], paneIds: ["pane_cases"], readScopes: ["."], writeScopes: [] }),
      nodeState(),
      nodeState({ nodeId: "docs", title: "写文档", role: "writer", attemptIds: ["att_docs_1"], paneIds: ["pane_docs"], readScopes: ["src", "docs"], writeScopes: ["docs"] }),
    ],
    authorisations: [
      nodeAuth({ nodeId: "cases", configId: "cfg_lead", approvalOperations: [], writeScopes: [] }),
      nodeAuth(),
      nodeAuth({ nodeId: "docs", configId: "cfg_tui", allowMemberInput: false }),
    ],
    panes: [
      leadPane({ capabilities: capabilities["pane_cases"] }),
      pane({ capabilities: capabilities["pane_impl"], pendingApprovals: [{ ref: permitA, title: "运行 shell 命令", command: "npm test", scope: "src" }] }),
      tuiPane({ capabilities: capabilities["pane_docs"] }),
    ],
    sessions: [
      { sessionId: "sess_cases", route: { ...leadRoute }, configId: "cfg_lead", agentId: "cfg_lead", role: "reviewer", source: "structured", connectionEpoch: 1, state: "running", inputEnabled: false },
      { sessionId: "sess_impl", route: { ...memberARoute }, configId: "cfg_member", agentId: "cfg_member", role: "worker", source: "structured", connectionEpoch: 2, state: "waiting", inputEnabled: false },
      { sessionId: "sess_docs", route: { ...memberBRoute }, configId: "cfg_tui", agentId: "cfg_tui", role: "writer", source: "terminal", connectionEpoch: 1, state: "running", inputEnabled: false },
    ],
    terminals: [
      { sessionId: "sess_docs", route: { ...memberBRoute }, configId: "cfg_tui", columns: 80, rows: 24, attachState: "observe", leasedBy: null },
    ],
    requests: [request()],
    artifacts: [],
    delivery: null,
    audit: { denials: 0, decisions: 0, stops: 0 },
    receipts: [],
    leases: [],
    ...overrides,
  };
};

/** 把某个节点的权限改掉，并同步重算它窗格的能力（否则快照自相矛盾）。 */
const withAuth = (overrides) => {
  const nodeId = overrides.nodeId ?? "impl";
  const base = snapshot();
  const auth = { ...nodeAuth(), ...overrides };
  const config = base.configs.find((item) => item.configId === auth.configId);
  const paneId = base.nodes.find((node) => node.nodeId === nodeId).paneIds[0];
  const owner = base.panes.find((item) => item.paneId === paneId);
  const pending = base.requests.filter((item) => item.request.nodeId === nodeId).map((item) => item.request);
  return {
    ...base,
    authorisations: base.authorisations.map((item) => (item.nodeId === nodeId ? auth : item)),
    panes: base.panes.map((item) =>
      item.paneId === paneId
        ? { ...item, capabilities: caps(config, auth, item.inputEnabled) }
        : item,
    ),
  };
};

const lease = (overrides = {}) => ({
  sessionId: "sess_docs",
  owner: "client_alice",
  acquiredAt: now(),
  releasedAt: null,
  ...overrides,
});

/* ---------- 命令 ---------- */

const attemptTarget = { runId: "run_1", nodeId: "impl", attemptId: "att_impl_1", paneId: "pane_impl" };

/**
 * 构造一条前端会发送的命令：传输边界上的**信封**——`commandId`、`type`、
 * `projectId`，加上 `payload`；该命令自己的字段全部在 payload 里。
 * 这正是前端 client 封装后交给 transport.execute 的形状。
 */
const command = (overrides = {}) => ({
  commandId: "cmd_1",
  type: "member.send",
  projectId,
  expectedRevision: 7,
  client: "client_alice",
  payload: { ...attemptTarget, text: "hello" },
  ...overrides,
});

/** 一条校验后的命令里，属于该命令自己的字段（即它的 payload）。 */
const fields = (checked) => checked.payload;

const context = (overrides = {}) => ({ snapshot: snapshot(), leases: [], ...overrides });

/* ================================================================== */
/* P1-1 交付不得丢掉用户选中的文件                                      */
/* ================================================================== */

test("delivery_approve_preserves_exactly_the_selected_paths", () => {
  const current = snapshot();
  const approve = (payload) =>
    assertBackendCommand(
      command({ type: "delivery.approve", payload: { runId: "run_1", ...payload } }),
      { snapshot: current },
    );

  // 只选了一个文件：回写范围必须恰好是这一个，不能扩大成“全部就绪文件”。
  const one = approve({ selectedPaths: ["src/export.ts"] });
  assert.deepEqual(fields(one).selectedPaths, ["src/export.ts"]);

  // 多个文件的顺序原样保留。
  const many = approve({ selectedPaths: ["b.md", "a.md"] });
  assert.deepEqual(fields(many).selectedPaths, ["b.md", "a.md"]);

  // 空字符串、非字符串、非数组都不是合法的选择。
  assert.deepEqual(
    rejection(() => approve({ selectedPaths: [""] })),
    { code: "ERR_REQUIRED_FIELD", path: "payload.selectedPaths[0]" },
  );
  assert.equal(rejection(() => approve({ selectedPaths: "src" })).code, "ERR_TYPE");
});

test("delivery_distinguishes_an_explicit_empty_selection_from_an_omitted_one", () => {
  const current = snapshot();
  const approve = (payload) =>
    assertBackendCommand(
      command({ type: "delivery.approve", payload: { runId: "run_1", ...payload } }),
      { snapshot: current },
    );

  // 省略 selectedPaths：意图是“交付全部就绪文件”。
  const omitted = approve({});
  assert.equal("selectedPaths" in fields(omitted), false);

  // 显式空选择：意图是“不交付任何文件”。它与省略是两种意图，
  // 校验后必须仍然是一个空数组，不能被折叠成“全部”。
  const explicitEmpty = approve({ selectedPaths: [] });
  assert.deepEqual(fields(explicitEmpty).selectedPaths, []);

  // 两者必须不同：JSON 往返后也不会混同。
  assert.notEqual(JSON.stringify(fields(omitted)), JSON.stringify(fields(explicitEmpty)));

  // null 不是合法的“没选”：省略就真的不要带这个字段。把 null 当成“省略”
  // 会让它变成“交付全部就绪文件”，正是必须避免的折叠，所以拒绝。
  assert.deepEqual(
    rejection(() => approve({ selectedPaths: null })),
    { code: "ERR_REQUIRED_FIELD", path: "payload.selectedPaths" },
  );

  // delivery.reject 不带选择。
  const rejected = assertBackendCommand(
    command({ type: "delivery.reject", payload: { runId: "run_1" } }),
    { snapshot: current },
  );
  assert.deepEqual(fields(rejected), { runId: "run_1" });
});

/* ================================================================== */
/* P1-2 可以只停止或重试一次尝试                                        */
/* ================================================================== */

test("attempt_stop_targets_one_member_and_leaves_the_other_running", () => {
  const current = snapshot();
  const stop = (payload) =>
    assertBackendCommand(
      command({ type: "attempt.stop", payload: { runId: "run_1", ...payload } }),
      { snapshot: current },
    );

  // 只停止成员 A（impl）：命令绑定到它的节点、尝试与窗格。
  const stopped = stop({ nodeId: "impl", attemptId: "att_impl_1", paneId: "pane_impl" });
  assert.deepEqual(fields(stopped), { runId: "run_1", nodeId: "impl", attemptId: "att_impl_1", paneId: "pane_impl" });

  // 归属必须自洽：不能拿成员 B 的尝试去停成员 A 的窗格。
  assert.deepEqual(
    rejection(() => stop({ nodeId: "impl", attemptId: "att_docs_1", paneId: "pane_impl" })),
    { code: "ERR_PANE_OWNERSHIP", path: "payload.attemptId" },
  );
  // 指向成员 B 的窗格、却声称是成员 A 的节点：第一处对不上的是节点。
  assert.deepEqual(
    rejection(() => stop({ nodeId: "impl", attemptId: "att_impl_1", paneId: "pane_docs" })),
    { code: "ERR_PANE_OWNERSHIP", path: "payload.nodeId" },
  );
  // 就算节点与尝试都写成成员 B 的，也仍然是停成员 B：A 不受影响。
  const stopB = stop({ nodeId: "docs", attemptId: "att_docs_1", paneId: "pane_docs" });
  assert.deepEqual(fields(stopB), { runId: "run_1", nodeId: "docs", attemptId: "att_docs_1", paneId: "pane_docs" });
  // 别的运行里的尝试不存在。
  assert.deepEqual(
    rejection(() => stop({ runId: "run_other", nodeId: "impl", attemptId: "att_impl_1", paneId: "pane_impl" })),
    { code: "ERR_UNKNOWN_RUN", path: "payload.runId" },
  );
  assert.deepEqual(
    rejection(() => stop({ nodeId: "ghost", attemptId: "att_impl_1", paneId: "pane_impl" })),
    { code: "ERR_UNKNOWN_NODE", path: "payload.nodeId" },
  );
});

test("attempt_retry_follows_the_same_attempt_binding", () => {
  const current = snapshot();
  const retry = (payload) =>
    assertBackendCommand(
      command({ type: "attempt.retry", payload: { runId: "run_1", ...payload } }),
      { snapshot: current },
    );

  assert.equal(retry({ nodeId: "impl", attemptId: "att_impl_1", paneId: "pane_impl" }).type, "attempt.retry");
  assert.equal(
    rejection(() => retry({ nodeId: "impl", attemptId: "att_docs_1", paneId: "pane_impl" })).code,
    "ERR_PANE_OWNERSHIP",
  );
  // 运行级的命令仍然保留。
  assert.equal(
    assertBackendCommand(command({ type: "run.cancel", payload: { runId: "run_1" } }), { snapshot: current }).type,
    "run.cancel",
  );
});

test("a_failed_member_can_actually_be_retried_from_its_pane", () => {
  // 端到端的前提：前端只在窗格能力里有 retry 时才生成 attempt.retry
  // （src/ui/management.ts：allows(pane, "retry")）。如果后端从不提供 retry，
  // 用户就永远重试不了一个失败的成员——命令再合法也没人发得出来。
  const impl = snapshot().panes.find((pane) => pane.paneId === "pane_impl");
  assert.equal(impl.capabilities.includes("retry"), true, "a pane must offer retry or the UI can never emit attempt.retry");

  // 快照校验要求能力与证据一致，所以“提供了 retry”与“重试被受理”必须同时成立。
  const current = assertBackendSnapshot(snapshot());
  const checked = assertBackendCommand(
    command({ type: "attempt.retry", payload: { ...attemptTarget } }),
    { snapshot: current },
  );
  assert.deepEqual(fields(checked), attemptTarget);

  // 结果型窗格也能重试：失败成员常常只剩结果可看，但没有消息通道。
  const resultOnly = caps(verifiedConfig, nodeAuth(), false, "result-only");
  assert.equal(resultOnly.includes("retry"), true);
  assert.equal(resultOnly.includes("send"), false);
});

/* ================================================================== */
/* P1-3 只凭快照就能画出任务图                                          */
/* ================================================================== */

test("snapshot_carries_enough_to_draw_the_task_graph", () => {
  const valid = assertBackendSnapshot(snapshot());

  // 工作区根：表头显示的路径，原样保留（含 Windows 路径里的反斜杠）。
  assert.equal(valid.project.root, "D:\\work\\demo");
  assert.equal(valid.graph.workspace.root, "D:\\work\\demo");

  // 图节点：编号、标题、角色、读写范围。
  const impl = valid.graph.nodes.find((node) => node.nodeId === "impl");
  assert.deepEqual(impl, { nodeId: "impl", title: "实现导出", role: "worker", readScopes: ["src"], writeScopes: ["src"] });

  // 依赖边：from / to / depends_on|provides。
  assert.deepEqual(valid.graph.edges, [
    { from: "cases", to: "impl", kind: "provides" },
    { from: "impl", to: "docs", kind: "provides" },
    { from: "docs", to: "impl", kind: "depends_on" },
  ]);

  // 每个节点的运行态，含它依赖谁。
  assert.deepEqual(valid.nodes.find((node) => node.nodeId === "docs"), {
    nodeId: "docs",
    title: "写文档",
    role: "writer",
    status: "running",
    dependsOn: [],
    attemptIds: ["att_docs_1"],
    artifactIds: [],
    paneIds: ["pane_docs"],
    readScopes: ["src", "docs"],
    writeScopes: ["docs"],
  });

  // 选中的模型：成员与 Lead 各一个。
  assert.equal(valid.agents.member.model, "claude");
  assert.equal(valid.agents.lead.model, "gpt-5");
  assert.equal(valid.agents.member.agentId, "cfg_member");

  // 用快照自己就能把关系图画出来：每条边都指向图里真实存在的节点。
  const ids = new Set(valid.graph.nodes.map((node) => node.nodeId));
  for (const edge of valid.graph.edges) {
    assert.ok(ids.has(edge.from), `edge from unknown node ${edge.from}`);
    assert.ok(ids.has(edge.to), `edge to unknown node ${edge.to}`);
  }
  // 每个运行态节点都能在图里找到定义，并且指向真实存在的窗格。
  const paneIds = new Set(valid.panes.map((pane) => pane.paneId));
  for (const node of valid.nodes) {
    assert.ok(ids.has(node.nodeId), `node ${node.nodeId} is not in the graph`);
    for (const paneId of node.paneIds) assert.ok(paneIds.has(paneId), `node ${node.nodeId} points at unknown pane ${paneId}`);
  }
});

test("snapshot_is_organised_by_the_selected_run", () => {
  const valid = assertBackendSnapshot(snapshot());

  // 顶层只有一次运行；窗格、节点、请求都属于它。
  assert.equal(valid.run.runId, "run_1");
  assert.ok(valid.panes.every((pane) => pane.runId === "run_1"));
  assert.ok(valid.requests.every((item) => item.request.runId === "run_1"));

  // 另有一份全部运行的列表，供客户端切换运行。
  assert.deepEqual(valid.runs, [{ runId: "run_1", graphId: "tg_1", revision: 1, status: "running" }]);

  // 窗格属于别的运行：快照自相矛盾，拒绝。
  assert.deepEqual(
    rejection(() => assertBackendSnapshot(snapshot({ panes: [pane({ runId: "run_other" })] }))),
    { code: "ERR_PANE_OWNERSHIP", path: "panes[0].runId" },
  );
  // 没有运行时不得带窗格（前端 validateSnapshot 同样拒绝）。
  assert.deepEqual(
    rejection(() => assertBackendSnapshot(snapshot({ run: null, panes: [pane()] }))),
    { code: "ERR_PANE_OWNERSHIP", path: "panes[0]" },
  );
});

test("snapshot_without_a_run_is_valid_and_draws_the_draft_graph", () => {
  // 刚建好任务、还没开始跑：没有运行，也没有窗格，但任务图可以看。
  const empty = assertBackendSnapshot(
    snapshot({ run: null, runs: [], panes: [], sessions: [], terminals: [], requests: [], nodes: [], authorisations: [] }),
  );
  assert.equal(empty.run, null);
  assert.deepEqual(empty.panes, []);
  assert.equal(empty.graph.nodes.length, 3);
});

test("an_unrecorded_stop_count_stays_null_instead_of_becoming_zero", () => {
  // 后端没有记录停止次数：快照里带 null，校验后仍然是 null。前端据此显示
  // “未记录”，而不是伪造一个 0。“没记过”和“一次都没停”是两件事。
  const unrecorded = assertBackendSnapshot(snapshot({ audit: { denials: 0, decisions: 1, stops: null } }));
  assert.equal(unrecorded.audit.stops, null);
  assert.equal(unrecorded.audit.decisions, 1);
  // JSON 往返之后仍然是 null，不会被序列化成 0 或丢掉。
  assert.equal(JSON.parse(JSON.stringify(unrecorded)).audit.stops, null);

  // 确实记录过 0 次时，0 原样保留：它与 null 必须能区分。
  assert.equal(
    assertBackendSnapshot(snapshot({ audit: { denials: 0, decisions: 0, stops: 0 } })).audit.stops,
    0,
  );

  // 记录过的次数必须是非负整数。
  assert.deepEqual(
    rejection(() => assertBackendSnapshot(snapshot({ audit: { denials: 0, decisions: 0, stops: -1 } }))),
    { code: "ERR_RANGE", path: "audit.stops" },
  );
  assert.deepEqual(
    rejection(() => assertBackendSnapshot(snapshot({ audit: { denials: 0, decisions: 0, stops: 1.5 } }))),
    { code: "ERR_TYPE", path: "audit.stops" },
  );
  // 干脆不给这个字段同样是“未记录”，不是 0；但字段本身缺失视为没写清楚，拒绝。
  assert.deepEqual(
    rejection(() => assertBackendSnapshot(snapshot({ audit: { denials: 0, decisions: 0 } }))),
    { code: "ERR_REQUIRED_FIELD", path: "audit.stops" },
  );
});

/* ================================================================== */
/* P1-5 能力来自真实证据与节点授权，不随“此刻有没有待决请求”闪现          */
/* ================================================================== */

test("unknown_native_permission_is_never_offered_as_approve", () => {
  // 成员配置的原生许可能力是 unknown：永远不提供批准，哪怕它正等着一条许可。
  // 拒绝是用户对一条“已提供的批准”做出的决定，所以没有单独的 deny 动作。
  const unknown = caps(unknownPermissionConfig, nodeAuth(), false);
  assert.equal(unknown.includes("approve"), false);

  // 同一份配置的澄清答复能力是已证实的：它可以回答澄清，只是不能决定原生许可。
  // 两种能力各自看自己的证据，不互相顶替。
  assert.equal(unknown.includes("answer"), true);
  assert.deepEqual(unknown, ["observe", "stop", "revoke", "retry", "send", "answer"]);

  // 证据齐全的配置：approve 与 answer 是**长期能力**，与此刻有没有待决请求无关。
  // 它们能不能真的被用上，由管理区里是否有一条对应种类的待决请求决定。
  assert.deepEqual(caps(verifiedConfig, nodeAuth(), false), [
    "observe",
    "stop",
    "revoke",
    "retry",
    "send",
    "answer",
    "approve",
  ]);

  // 节点策略不允许回答：不提供 answer，但许可能力仍然证实，approve 保留。
  const noAnswer = caps(verifiedConfig, nodeAuth({ allowAnswer: false }), false);
  assert.equal(noAnswer.includes("answer"), false);
  assert.equal(noAnswer.includes("approve"), true);

  // 回复能力未证实时同样不提供 answer。
  const noReply = { ...verifiedConfig, capabilities: { ...verifiedConfig.capabilities, "conversation.reply": evidence("unknown") } };
  assert.equal(caps(noReply, nodeAuth(), false).includes("answer"), false);
});

test("may_enable_input_and_may_send_now_are_separate_facts", () => {
  // 输入当前关闭，但这个窗格允许开启输入：send 必须在能力里，
  // 否则前端的“开启输入”按钮根本不会生成命令。
  const off = caps(unknownPermissionConfig, nodeAuth(), false);
  assert.equal(off.includes("send"), true);

  // 配置没有 conversation.send 证据（failed）：不允许开启输入。
  const noEvidence = caps(noSendConfig, nodeAuth({ configId: "cfg_tui" }), false);
  assert.equal(noEvidence.includes("send"), false);

  // 证据为 unknown 同样不算：未经证实的能力不得呈现为可用。
  const unknownSend = caps(
    { ...unknownPermissionConfig, capabilities: { ...unknownPermissionConfig.capabilities, "conversation.send": evidence("unknown") } },
    nodeAuth(),
    false,
  );
  assert.equal(unknownSend.includes("send"), false);

  // 完全没有证据条目也不算。
  const noEntry = caps({ ...unknownPermissionConfig, capabilities: {} }, nodeAuth(), false);
  assert.equal(noEntry.includes("send"), false);

  // 节点策略不允许成员输入：配置有证据也不提供。
  assert.equal(
    caps(unknownPermissionConfig, nodeAuth({ allowMemberInput: false }), false).includes("send"),
    false,
  );

  // “现在能不能发”是另一个事实：由 inputEnabled 表达，不靠增删 send 体现。
  assert.deepEqual(
    caps(unknownPermissionConfig, nodeAuth(), true),
    caps(unknownPermissionConfig, nodeAuth(), false),
  );
});

test("result_only_and_terminal_panes_offer_only_what_they_can_do", () => {
  // 结果型窗格：没有消息通道、没有请求通道，但重试是编排动作，
  // 一个失败的成员正需要从它的结果窗格里重试。
  assert.deepEqual(caps(unknownPermissionConfig, nodeAuth(), false, "result-only"), [
    "observe",
    "stop",
    "revoke",
    "retry",
  ]);

  // 配置不能恢复会话时，连重试也不提供。
  const noResume = {
    ...unknownPermissionConfig,
    capabilities: { ...unknownPermissionConfig.capabilities, resume: evidence("unknown") },
  };
  assert.equal(caps(noResume, nodeAuth(), false, "result-only").includes("retry"), false);

  // 终端窗格可以申请接管；是否能输入由租约决定，不在这里授予。
  // 终端画面里没有可重试的结构化尝试，所以也没有 retry。
  assert.deepEqual(caps(noSendConfig, nodeAuth({ nodeId: "docs" }), false, "terminal"), [
    "observe",
    "stop",
    "revoke",
    "takeover",
  ]);
  // 终端窗格绝不被提供结构化的批准：画面文字不能变成许可。
  assert.equal(
    caps(verifiedConfig, nodeAuth(), false, "terminal").includes("approve"),
    false,
  );
});

/* ================================================================== */
/* P1-4 成员的请求要能到达管理区，答复要能回到原调用                     */
/* ================================================================== */

/** 后端发出的一条 request.created 事件：引用在 payload.requestRef。 */
const requestCreated = (overrides = {}) => ({
  eventId: "evt_20",
  channel: { kind: "attempt", route: { ...memberARoute } },
  seq: 20,
  time: now(),
  origin: "member",
  kind: "request.created",
  source: "structured",
  payload: {
    paneId: "pane_impl",
    requestRef: permitA,
    kind: "permit",
    text: "运行 shell 命令",
    command: "npm test",
    scope: "src",
  },
  ...overrides,
});

test("request_event_carries_the_original_call_reference_on_payload_requestRef", () => {
  const event = assertBackendEvent(requestCreated());

  // 原调用引用在 payload.requestRef——与 assertEnvelope 的要求是同一个字段。
  const ref = event.payload.requestRef;
  assert.equal(ref.nativeId, "7");
  assert.equal(ref.kind, "permit");
  assert.equal(ref.connectionEpoch, 2);
  assert.equal(ref.sessionId, "sess_impl");
  assert.equal(ref.attemptId, "att_impl_1");
  // 这个字段是唯一承载引用的地方：不再另有 payload.request。
  assert.equal("request" in event.payload, false);

  // 事件自带足够的身份，前端据此把它放进正确的窗格。
  assert.equal(event.payload.paneId, "pane_impl");
  assert.equal(event.channel.route.nodeId, "impl");
  assert.equal(event.channel.route.attemptId, "att_impl_1");
  assert.equal(event.channel.route.runId, "run_1");
});

test("a_request_event_uses_exactly_one_field_for_the_original_call_reference", () => {
  // 请求事件的原调用引用只有一个字段名：payload.requestRef。
  // 既有的事件信封校验（core/validate.ts 的 assertEnvelope）已经要求它，
  // 所以后端不可能合法地发出只带 payload.request 的事件。
  // 这里再往前走一步：同时带 payload.request 的事件也被拒绝。“只用一个字段”
  // 必须是真的——两个名字并存只会让读错字段的那一方继续静默丢请求。
  const full = requestCreated().payload;
  const { requestRef: _dropped, ...onlyRequest } = full;

  // 只带 payload.request：信封校验就通不过，并且指名缺的是 requestRef。
  const misplaced = rejection(() =>
    assertBackendEvent(requestCreated({ payload: { ...onlyRequest, request: permitA } })),
  );
  assert.equal(misplaced.path, "payload.requestRef");
  assert.equal(misplaced.code, "ERR_TYPE");

  // 两个都带：拒绝，指名多出来的是 payload.request，读错字段不会被悄悄放行。
  const duplicated = rejection(() =>
    assertBackendEvent(requestCreated({ payload: { ...full, request: permitA } })),
  );
  assert.deepEqual(duplicated, { code: "ERR_REQUEST_FIELD", path: "payload.request" });

  // 正确的形状：只有 requestRef。
  assert.equal("request" in assertBackendEvent(requestCreated()).payload, false);
});

test("request_event_without_a_pane_cannot_be_placed_and_is_rejected", () => {
  const { paneId: _dropped, ...noPane } = requestCreated().payload;

  // 没有 paneId：前端找不到窗格，这条请求就永远到不了管理区。后端不得发出。
  // 这是事件，所以路径在 payload 里（事件自己的载荷）；命令才是扁平的。
  assert.deepEqual(
    rejection(() => assertBackendEvent(requestCreated({ payload: noPane }))),
    { code: "ERR_REQUIRED_FIELD", path: "payload.paneId" },
  );
  // paneId 为空同理。
  assert.deepEqual(
    rejection(() => assertBackendEvent(requestCreated({ payload: { ...requestCreated().payload, paneId: "" } }))),
    { code: "ERR_REQUIRED_FIELD", path: "payload.paneId" },
  );
});

test("answer_goes_back_bound_to_the_same_request_ref_and_connection_epoch", () => {
  // 事件到达前端、用户在管理区做出答复：命令携带的就是事件里那一个引用。
  const event = assertBackendEvent(requestCreated());
  const answer = assertBackendCommand(
    command({
      type: "request.approve",
      payload: { runId: "run_1", request: event.payload.requestRef },
    }),
    { snapshot: snapshot() },
  );

  // 逐字段相同：后端送回原调用的就是同一个引用。
  assert.deepEqual(fields(answer).request, permitA);
  assert.equal(fields(answer).request.connectionEpoch, permitA.connectionEpoch);
  assert.equal(requestKey(fields(answer).request), requestKey(permitA));

  // 澄清的答复同样带着原引用与文本。澄清来自 Lead（配置证据齐全）。
  const leadAsk = { ...leadRoute, kind: "ask", connectionEpoch: 1, nativeId: "3" };
  const base = snapshot();
  const leadPaneId = "pane_cases";
  const current = snapshot({
    requests: [request({ request: leadAsk, paneId: leadPaneId, kind: "ask", text: "导出哪种编码？", command: null, scope: null })],
    panes: base.panes.map((item) =>
      item.paneId === leadPaneId
        ? {
            ...item,
            // 能力随“当前确实待决的请求”重算：现在有一条澄清，所以多出 answer。
            capabilities: caps(verifiedConfig, nodeAuth({ nodeId: "cases", configId: "cfg_lead" }), false),
            pendingApprovals: [{ ref: leadAsk, title: "导出哪种编码？" }],
          }
        : item,
    ),
  });
  const answered = assertBackendCommand(
    command({
      type: "request.answer",
      payload: { runId: "run_1", request: leadAsk, text: "UTF-8" },
    }),
    { snapshot: current },
  );
  assert.deepEqual(fields(answered), { runId: "run_1", request: leadAsk, text: "UTF-8" });
  assert.equal(requestKey(fields(answered).request), requestKey(leadAsk));
});

test("a_request_from_a_previous_connection_cannot_be_decided", () => {
  // 会话已经重连到代次 3，而请求引用还是代次 2 的：旧请求不得复活。
  const reconnected = snapshot({
    sessions: snapshot().sessions.map((session) =>
      session.sessionId === "sess_impl" ? { ...session, connectionEpoch: 3 } : session,
    ),
  });
  assert.deepEqual(
    rejection(() =>
      assertBackendCommand(
        command({ type: "request.approve", payload: { runId: "run_1", request: permitA } }),
        { snapshot: reconnected },
      ),
    ),
    // 命令是扁平的，所以出错的位置是顶层的 request.connectionEpoch。
    { code: "ERR_CONNECTION_EPOCH", path: "payload.request.connectionEpoch" },
  );
});

test("two_requests_can_be_handled_in_reverse_order", () => {
  // 两个成员各有一条请求：先处理 B，再处理 A，互不影响。
  const current = snapshot({
    requests: [
      request(),
      request({ request: askB, paneId: "pane_docs", kind: "ask", text: "文档放在哪？", command: null, scope: null }),
    ],
    panes: snapshot().panes.map((pane) =>
      pane.paneId === "pane_docs"
        ? { ...pane, source: "structured", attach: "detached", screen: null, capabilities: caps(verifiedConfig, nodeAuth({ nodeId: "docs", configId: "cfg_member" }), false) }
        : pane,
    ),
    sessions: snapshot().sessions.map((session) =>
      session.sessionId === "sess_docs" ? { ...session, source: "structured", configId: "cfg_member", agentId: "cfg_member" } : session,
    ),
    terminals: [],
    authorisations: snapshot().authorisations.map((auth) =>
      auth.nodeId === "docs" ? nodeAuth({ nodeId: "docs", configId: "cfg_member" }) : auth,
    ),
  });

  const second = assertBackendCommand(
    command({ commandId: "cmd_b", type: "request.answer", payload: { runId: "run_1", request: askB, text: "放到 docs/" } }),
    { snapshot: current },
  );
  assert.equal(fields(second).request.nativeId, "3");

  const first = assertBackendCommand(
    command({ commandId: "cmd_a", type: "request.approve", payload: { runId: "run_1", request: permitA } }),
    { snapshot: current },
  );
  assert.equal(fields(first).request.nativeId, "7");
  // 两条请求的引用不同，回执也各自独立。
  assert.notEqual(requestKey(fields(second).request), requestKey(fields(first).request));
});

/* ================================================================== */
/* 终端：释放租约；调整尺寸不需要租约，输入需要                          */
/* ================================================================== */

const terminalCommand = (type, payload, overrides = {}) =>
  command({ type, payload: { runId: "run_1", paneId: "pane_docs", ...payload }, ...overrides });

test("resize_is_allowed_for_an_observer_without_a_lease", () => {
  // 观察者调整尺寸：没有任何租约，也必须放行。
  const resized = assertBackendCommand(
    terminalCommand("terminal.resize", { columns: 120, rows: 40 }),
    { snapshot: snapshot(), leases: [] },
  );
  assert.deepEqual(fields(resized), { runId: "run_1", paneId: "pane_docs", columns: 120, rows: 40 });

  // 别的客户端持有租约时，观察者照样可以调整尺寸。
  assert.equal(
    assertBackendCommand(terminalCommand("terminal.resize", { columns: 120, rows: 40 }), {
      snapshot: snapshot(),
      leases: [lease({ owner: "client_bob" })],
    }).type,
    "terminal.resize",
  );
  // 尺寸必须是正整数。
  assert.equal(
    rejection(() => assertBackendCommand(terminalCommand("terminal.resize", { columns: 0, rows: 40 }), { snapshot: snapshot() })).code,
    "ERR_RANGE",
  );
});

test("input_without_a_lease_is_rejected_while_resize_is_not", () => {
  const input = (overrides) => terminalCommand("terminal.input", { operator: "client_alice", data: "ls\r" }, overrides);

  // 同一个会话：没有租约时输入被拒，尺寸调整放行。
  const observeOnly = { snapshot: snapshot(), leases: [] };
  assert.deepEqual(
    rejection(() => assertBackendCommand(input(), observeOnly)),
    { code: "ERR_TAKEOVER_REQUIRED", path: "payload.paneId" },
  );
  assert.equal(
    assertBackendCommand(terminalCommand("terminal.resize", { columns: 100, rows: 30 }), observeOnly).type,
    "terminal.resize",
  );

  // 持有本会话的租约：输入放行。
  const accepted = assertBackendCommand(input(), { snapshot: snapshot(), leases: [lease()] });
  assert.deepEqual(fields(accepted), { runId: "run_1", paneId: "pane_docs", operator: "client_alice", data: "ls\r" });

  // 别的客户端的租约、别的会话的租约、已释放的租约都不授权输入。
  assert.deepEqual(
    rejection(() => assertBackendCommand(input(), { snapshot: snapshot(), leases: [lease({ owner: "client_bob" })] })),
    { code: "ERR_TAKEOVER_NOT_OWNER", path: "payload.operator" },
  );
  assert.deepEqual(
    rejection(() => assertBackendCommand(input(), { snapshot: snapshot(), leases: [lease({ sessionId: "sess_other" })] })),
    { code: "ERR_TAKEOVER_REQUIRED", path: "payload.paneId" },
  );
  assert.deepEqual(
    rejection(() => assertBackendCommand(input(), { snapshot: snapshot(), leases: [lease({ releasedAt: now() })] })),
    { code: "ERR_TAKEOVER_REQUIRED", path: "payload.paneId" },
  );
});

test("terminal_input_identity_comes_from_the_envelope_not_the_payload", () => {
  // 安全回归：operator 是客户端自报的字段。若后端只信它，任何客户端都能
  // 自称租约持有者并向别人的终端写入。
  const leases = [lease({ owner: "client_alice" })];
  const base = { snapshot: snapshot(), leases };

  // 自报持有者，但信封里的客户端是别人：拒绝。
  assert.deepEqual(
    rejection(() =>
      assertBackendCommand(
        terminalCommand("terminal.input", { operator: "client_alice", data: "rm -rf /\r" }, {
          client: "client_bob",
        }),
        base,
      ),
    ),
    { code: "ERR_TAKEOVER_NOT_OWNER", path: "payload.operator" },
  );

  // 完全不声明客户端身份：拒绝，不能默认成租约持有者。
  const anonymous = command({
    type: "terminal.input",
    payload: { runId: "run_1", paneId: "pane_docs", operator: "client_alice", data: "ls\r" },
  });
  delete anonymous.client;
  assert.deepEqual(rejection(() => assertBackendCommand(anonymous, base)), {
    code: "ERR_REQUIRED_FIELD",
    path: "client",
  });

  // 身份一致才放行。
  assert.equal(
    assertBackendCommand(
      terminalCommand("terminal.input", { operator: "client_alice", data: "ls\r" }, {
        client: "client_alice",
      }),
      base,
    ).type,
    "terminal.input",
  );

  // 释放接管同样按信封身份核对。
  assert.deepEqual(
    rejection(() =>
      assertBackendCommand(
        terminalCommand("terminal.release", { operator: "client_alice" }, { client: "client_bob" }),
        base,
      ),
    ),
    { code: "ERR_TAKEOVER_NOT_OWNER", path: "payload.operator" },
  );
});

test("a_detached_terminal_pane_is_a_state_the_snapshot_can_express", () => {
  // terminal.detach 之后窗格是 detached：快照必须能表达这个状态，
  // 否则用户一点“分离”，下一次取快照就会被前端拒收。
  const detached = snapshot({
    panes: snapshot().panes.map((pane) =>
      pane.paneId === "pane_docs"
        ? { ...pane, attach: "detached", operator: null, screen: null }
        : pane,
    ),
    terminals: [],
    sessions: snapshot().sessions.filter((session) => session.sessionId !== "sess_docs"),
  });
  assert.equal(assertBackendSnapshot(detached).panes.length, 3);

  // 已分离却仍挂着终端会话：自相矛盾，拒绝。
  assert.deepEqual(
    rejection(() =>
      assertBackendSnapshot(
        snapshot({
          panes: snapshot().panes.map((pane) =>
            pane.paneId === "pane_docs" ? { ...pane, attach: "detached", operator: null } : pane,
          ),
        }),
      ),
    ),
    { code: "ERR_PANE_OWNERSHIP", path: "panes[2].attach" },
  );

  // 非终端窗格仍然不能声称观察或接管。
  assert.deepEqual(
    rejection(() =>
      assertBackendSnapshot(
        snapshot({
          panes: snapshot().panes.map((pane) =>
            pane.paneId === "pane_impl" ? { ...pane, attach: "observing" } : pane,
          ),
        }),
      ),
    ),
    { code: "ERR_PANE_OWNERSHIP", path: "panes[1].attach" },
  );
});

test("delivery_pending_counts_ready_items_not_conflicts", () => {
  // 带冲突的真实预览是正常状态；pending 数的是还能写回几个。
  const withConflict = snapshot({
    delivery: {
      status: "pending",
      pending: 1,
      deletions: 0,
      items: [
        { path: "src/a.ts", mode: "replace", status: "ready" },
        { path: "src/b.ts", mode: "replace", status: "conflict" },
      ],
    },
  });
  assert.equal(assertBackendSnapshot(withConflict).delivery.pending, 1);

  // 把冲突也数进去就不再是 pending 的含义。
  assert.deepEqual(
    rejection(() => assertBackendSnapshot({ ...withConflict, delivery: { ...withConflict.delivery, pending: 2 } })),
    { code: "ERR_RANGE", path: "delivery.pending" },
  );
});

test("a_read_only_node_is_never_offered_send_or_terminal_takeover", () => {
  // 只读是用户要求的权限档：证据再完整也不能突破它。
  const current = snapshot();
  const readOnlyAuth = current.authorisations.map((item) =>
    item.nodeId === "impl" ? { ...item, readOnly: true } : item,
  );
  const implCaps = capabilitiesFor({
    config: current.configs.find((config) => config.configId === "cfg_member"),
    auth: { ...current.authorisations.find((item) => item.nodeId === "impl"), readOnly: true },
    inputEnabled: false,
    source: "structured",
  });
  assert.ok(!implCaps.includes("send"), "a read-only node must not be offered send");
  assert.ok(implCaps.includes("answer"), "read-only does not remove answer");

  // 只读终端节点不授予接管。
  const tuiCaps = capabilitiesFor({
    config: current.configs.find((config) => config.configId === "cfg_tui"),
    auth: { ...current.authorisations.find((item) => item.nodeId === "docs"), readOnly: true },
    inputEnabled: false,
    source: "terminal",
  });
  assert.ok(!tuiCaps.includes("takeover"), "a read-only node must not be offered takeover");

  // 快照里声明了 send 的只读窗格自相矛盾。
  assert.ok(readOnlyAuth.length > 0);
  assert.deepEqual(
    rejection(() =>
      assertBackendSnapshot({
        ...current,
        authorisations: readOnlyAuth,
        panes: current.panes.map((pane) =>
          pane.paneId === "pane_impl"
            ? { ...pane, capabilities: [...pane.capabilities, "send"] }
            : pane,
        ),
      }),
    ),
    { code: "ERR_PANE_CAPABILITY", path: "panes[1].capabilities" },
  );
});

test("approve_is_not_offered_when_the_node_has_no_approval_operations", () => {
  const current = snapshot();
  const auth = { ...current.authorisations.find((item) => item.nodeId === "impl"), approvalOperations: [] };
  const caps = capabilitiesFor({
    config: current.configs.find((config) => config.configId === "cfg_member"),
    auth,
    inputEnabled: false,
    source: "structured",
  });
  assert.ok(!caps.includes("approve"), "nothing is under approval, so there is nothing to approve");
});

test("releasing_a_lease", () => {
  const release = (overrides) =>
    terminalCommand("terminal.release", { operator: "client_alice" }, overrides);

  // 持有者释放自己的租约：放行。
  const released = assertBackendCommand(release(), { snapshot: snapshot(), leases: [lease()] });
  assert.deepEqual(fields(released), { runId: "run_1", paneId: "pane_docs", operator: "client_alice" });

  // 没有租约可释放。
  assert.deepEqual(
    rejection(() => assertBackendCommand(release(), { snapshot: snapshot(), leases: [] })),
    { code: "ERR_TAKEOVER_REQUIRED", path: "payload.paneId" },
  );
  // 不能释放别人的租约。
  assert.deepEqual(
    rejection(() => assertBackendCommand(release(), { snapshot: snapshot(), leases: [lease({ owner: "client_bob" })] })),
    { code: "ERR_TAKEOVER_NOT_OWNER", path: "payload.operator" },
  );
  // 不能释放别的会话的租约。
  assert.deepEqual(
    rejection(() => assertBackendCommand(release(), { snapshot: snapshot(), leases: [lease({ sessionId: "sess_other" })] })),
    { code: "ERR_TAKEOVER_REQUIRED", path: "payload.paneId" },
  );
  // 结构化窗格没有租约可释放。
  assert.equal(
    rejection(() =>
      assertBackendCommand(
        terminalCommand("terminal.release", { paneId: "pane_impl", operator: "client_alice" }),
        { snapshot: snapshot(), leases: [lease({ sessionId: "sess_impl" })] },
      ),
    ).code,
    "ERR_PANE_OWNERSHIP",
  );
});

test("takeover_and_attach_target_a_real_terminal_pane", () => {
  // 申请接管不要求事先持有租约。
  assert.equal(
    assertBackendCommand(terminalCommand("terminal.takeover", { operator: "client_alice" }), { snapshot: snapshot(), leases: [] }).type,
    "terminal.takeover",
  );
  assert.equal(
    assertBackendCommand(terminalCommand("terminal.attach", {}), { snapshot: snapshot(), leases: [] }).type,
    "terminal.attach",
  );
  // 结构化窗格没有屏幕可接管、可接入。
  for (const type of ["terminal.takeover", "terminal.attach", "terminal.detach", "terminal.release"]) {
    assert.equal(
      rejection(() =>
        assertBackendCommand(terminalCommand(type, { paneId: "pane_impl", operator: "client_alice" }), { snapshot: snapshot() }),
      ).code,
      "ERR_PANE_OWNERSHIP",
    );
  }
});

/* ================================================================== */
/* 信封：commandId 必填；命令是扁平的；按命令类型定义字段                  */
/* ================================================================== */

test("commandId_is_required_because_the_client_generates_it_at_transport_time", () => {
  // 前端的 send() 总是在传输前生成 commandId，所以后端可以要求它。
  const { commandId: _dropped, ...withoutId } = command();
  assert.deepEqual(
    rejection(() => assertBackendCommand(withoutId, { snapshot: snapshot() })),
    { code: "ERR_REQUIRED_FIELD", path: "commandId" },
  );
  assert.deepEqual(
    rejection(() => assertBackendCommand(command({ commandId: "" }), { snapshot: snapshot() })),
    { code: "ERR_REQUIRED_FIELD", path: "commandId" },
  );
});

test("a_command_is_the_transport_envelope_the_frontend_sends", () => {
  // 前端在传输边界把便利命令封装成信封：commandId、type、projectId 在顶层，
  // 该命令自己的字段全部在 payload 里。后端必须按这个形状接收。
  const sent = {
    commandId: "cmd_flat",
    type: "attempt.stop",
    projectId,
    payload: { runId: "run_1", nodeId: "impl", attemptId: "att_impl_1", paneId: "pane_impl" },
  };
  const checked = assertBackendCommand(sent, { snapshot: snapshot() });
  assert.equal(checked.type, "attempt.stop");
  assert.deepEqual(fields(checked), { runId: "run_1", nodeId: "impl", attemptId: "att_impl_1", paneId: "pane_impl" });
  // 信封字段不会被误当成命令字段：校验后的命令与原信封同形。
  assert.equal(checked.commandId, "cmd_flat");
  assert.equal(checked.projectId, projectId);

  // 校验后的命令可以原样再提交一次（重放），不必重新包装。
  const replayed = assertBackendCommand(JSON.parse(JSON.stringify(checked)), { snapshot: snapshot() });
  assert.deepEqual(replayed, checked);

  // 把字段摊在顶层而不是放进 payload，是另一种（错误的）形状：后端看不到它们。
  const { payload: _nested, ...flat } = sent;
  const spread = { ...flat, runId: "run_1", nodeId: "impl", attemptId: "att_impl_1", paneId: "pane_impl" };
  assert.deepEqual(
    rejection(() => assertBackendCommand(spread, { snapshot: snapshot() })),
    { code: "ERR_REQUIRED_FIELD", path: "payload" },
  );

  // payload 里缺字段时，报的是 payload 内部的路径。用 `attempt.retry`：
  // 它仍需要窗格（要按窗格的 retry 能力把关）。
  assert.deepEqual(
    rejection(() =>
      assertBackendCommand(
        {
          ...sent,
          commandId: "cmd_retry_missing_pane",
          type: "attempt.retry",
          payload: { runId: "run_1", nodeId: "impl", attemptId: "att_impl_1" },
        },
        { snapshot: snapshot() },
      ),
    ),
    { code: "ERR_REQUIRED_FIELD", path: "payload.paneId" },
  );
});

test("attempt_stop_does_not_need_a_pane", () => {
  // 运行 + 节点 + 尝试已经唯一定位一次尝试；窗格只是显示载体。
  //
  // 要求窗格会让客户端在"运行中但视图还没写"时无处可取：快照里没有窗格，
  // 而待决请求的引用也不带窗格编号。编一个进来与真实窗格不符（脚本化运行
  // 的窗格是 pane_A / pane_B，节点编号是 spec / cases）。
  const withoutPane = {
    commandId: "cmd_stop_no_pane",
    type: "attempt.stop",
    projectId,
    payload: { runId: "run_1", nodeId: "impl", attemptId: "att_impl_1" },
  };
  const checked = assertBackendCommand(withoutPane, { snapshot: snapshot() });
  assert.equal(checked.type, "attempt.stop");
  assert.deepEqual(fields(checked), { runId: "run_1", nodeId: "impl", attemptId: "att_impl_1" });
  // 给了窗格仍然核对：它必须真是这个尝试的窗格。
  const withPane = assertBackendCommand(
    {
      commandId: "cmd_stop_with_pane",
      type: "attempt.stop",
      projectId,
      payload: { runId: "run_1", nodeId: "impl", attemptId: "att_impl_1", paneId: "pane_impl" },
    },
    { snapshot: snapshot() },
  );
  assert.equal(withPane.payload.paneId, "pane_impl");
});

test("the_transport_boundary_adds_projectId_to_the_envelope", () => {
  // 前端的便利命令不带 projectId；传输边界补上之后后端才接收。
  const convenience = { commandId: "cmd_1", type: "run.cancel", payload: { runId: "run_1" } };
  assert.deepEqual(
    rejection(() => assertBackendCommand(convenience, { snapshot: snapshot() })),
    { code: "ERR_REQUIRED_FIELD", path: "projectId" },
  );
  const atBoundary = assertBackendCommand({ ...convenience, projectId }, { snapshot: snapshot() });
  assert.deepEqual(fields(atBoundary), { runId: "run_1" });

  // 项目对不上：信封带着另一个 projectId，命令不得落到本项目上。
  assert.deepEqual(
    rejection(() => assertBackendCommand({ ...convenience, projectId: "proj_other" }, { snapshot: snapshot() })),
    { code: "ERR_PROJECT_MISMATCH", path: "projectId" },
  );
});

test("each_command_type_has_its_own_fields_at_the_top_level", () => {
  // 前端发送的每一种命令都能被后端识别，并按它自己的形状收紧。
  // 命令是扁平的：字段与 type、commandId 并列，不嵌套在 payload 里。
  const current = snapshot();
  const cases = [
    [{ type: "project.open", payload: { root: "D:/work/demo" } }, { root: "D:/work/demo" }],
    [{ type: "agent.refresh", payload: {} }, {}],
    [{ type: "agent.select", payload: { candidateId: "cand_1", model: "gpt-5", role: "lead" } }, { candidateId: "cand_1", model: "gpt-5", role: "lead" }],
    [{ type: "task.create", payload: { template: "single-edit", goal: "加一个 CSV 导出" } }, { template: "single-edit", goal: "加一个 CSV 导出" }],
    [{ type: "task.confirm", payload: { graphId: "tg_1", revision: 1 } }, { graphId: "tg_1", revision: 1 }],
    [{ type: "run.start", payload: { graphId: "tg_1", baseFrom: null } }, { graphId: "tg_1", baseFrom: null }],
    [{ type: "workspace.init", payload: { root: "D:/work/demo", branch: "main", include: ["src"], approve: true } }, { root: "D:/work/demo", branch: "main", include: ["src"], approve: true }],
    [{ type: "release.audit", payload: { acceptance: "a.json", zip: null, out: "out.json" } }, { acceptance: "a.json", zip: null, out: "out.json" }],
  ];
  for (const [overrides, expected] of cases) {
    const checked = assertBackendCommand(command({ ...overrides, payload: { runId: "run_1", ...overrides.payload } }), { snapshot: current });
    assert.deepEqual(fields(checked), expected, overrides.type);
  }

  // 命令里多出来的、该命令没有定义的字段不会被带进可执行的命令。
  const pruned = assertBackendCommand(
    command({ type: "run.cancel", payload: { runId: "run_1", extra: "ignored" } }),
    { snapshot: current },
  );
  assert.deepEqual(fields(pruned), { runId: "run_1" });

  // 前端发送的每一种命令名都在后端的名单里。
  const sent = [
    "project.open", "agent.refresh", "agent.models", "agent.select", "agent.add",
    "preferences.export", "preferences.import", "workspace.init", "release.audit",
    "task.create", "task.confirm", "run.start", "run.pause", "run.resume", "run.cancel",
    "request.approve", "request.deny", "request.answer",
    "attempt.stop", "attempt.retry", "member.revoke", "member.input.enable", "member.send",
    "terminal.attach", "terminal.detach", "terminal.takeover", "terminal.release", "terminal.input", "terminal.resize",
    "delivery.approve", "delivery.reject",
  ];
  for (const type of sent) assert.ok(BACKEND_COMMAND_NAMES.includes(type), `frontend sends ${type} but the backend does not know it`);
  // 设计文档 §4.3 的命令也都在。
  for (const type of ["task.update", "run.retry", "artifact.preview", "verification.run"]) {
    assert.ok(BACKEND_COMMAND_NAMES.includes(type), `spec command ${type} is missing`);
  }
});

/* ================================================================== */
/* 执行时重新核对能力（不只是建快照时）                                  */
/* ================================================================== */

test("a_permit_on_a_pane_with_unknown_permission_cannot_be_approved", () => {
  // 许可能力仍是 unknown 的成员，却等着一条许可：请求可以显示在管理区，
  // 但后端不得批准它——未经证实的能力不能被当成可用。
  const base = snapshot();
  const current = snapshot({
    configs: base.configs,
    authorisations: base.authorisations.map((auth) => (auth.nodeId === "impl" ? { ...auth, configId: "cfg_member_unknown" } : auth)),
    panes: base.panes.map((item) =>
      item.paneId === "pane_impl"
        ? { ...item, capabilities: caps(unknownPermissionConfig, nodeAuth(), false) }
        : item,
    ),
    sessions: base.sessions.map((session) =>
      session.sessionId === "sess_impl" ? { ...session, configId: "cfg_member_unknown" } : session,
    ),
  });
  assert.equal(current.panes.find((pane) => pane.paneId === "pane_impl").capabilities.includes("approve"), false);

  assert.deepEqual(
    rejection(() =>
      assertBackendCommand(
        command({ type: "request.approve", payload: { runId: "run_1", request: permitA } }),
        { snapshot: current },
      ),
    ),
    { code: "ERR_CAPABILITY_REQUIRED", path: "payload.paneId" },
  );
});

test("authorisation_is_rechecked_when_the_command_runs_not_only_when_the_snapshot_is_built", () => {
  // 用户的画面是旧的：那个窗格当时提供 approve。但此刻授权已经收回
  // （配置换成原生许可仍为 unknown 的成员配置）。后端按**当前**状态核对，所以拒绝。
  const stale = snapshot();
  const live = withAuth({ configId: "cfg_member_unknown" });
  assert.deepEqual(
    rejection(() =>
      assertBackendCommand(
        command({ type: "request.approve", payload: { runId: "run_1", request: permitA } }),
        { snapshot: { ...live, revision: stale.revision } },
      ),
    ),
    { code: "ERR_CAPABILITY_REQUIRED", path: "payload.paneId" },
  );

  // 反过来：快照里没有待决请求，approve 仍然是这个窗格的长期能力——
  // 否则经事件到达的请求会在拿到新快照之前显示成无法批准。
  const before = snapshot({
    requests: [],
    panes: snapshot().panes.map((pane) =>
      pane.paneId === "pane_impl" ? { ...pane, pendingApprovals: [] } : pane,
    ),
  });
  assert.equal(
    before.panes.find((pane) => pane.paneId === "pane_impl").capabilities.includes("approve"),
    true,
    "approve is a standing capability and must not vanish when nothing is pending",
  );

  // 能力没问题，但请求此刻并不待决：拒绝，并且给出的是真正的原因，
  // 不是伪装成能力不足。
  assert.deepEqual(
    rejection(() =>
      assertBackendCommand(
        command({ type: "request.approve", payload: { runId: "run_1", request: permitA } }),
        { snapshot: before },
      ),
    ),
    { code: "ERR_REQUEST_NOT_PENDING", path: "payload.request" },
  );

  // 请求确实待决时，同一个命令被受理；返回的是同一个引用，能回到原调用。
  const accepted = assertBackendCommand(
    command({ type: "request.approve", payload: { runId: "run_1", request: permitA } }),
    { snapshot: snapshot() },
  );
  assert.equal(accepted.type, "request.approve");
  assert.equal(requestKey(fields(accepted).request), requestKey(permitA));
});

test("a_stale_pane_that_still_claims_approve_is_rejected_on_live_authorisation", () => {
  // 与上一条的区别：窗格**仍然声明** approve（用户画面是旧的），而当前
  // 授权已指向原生许可为 unknown 的配置。只信任 pane.capabilities 的
  // 实现会放行；只有按 authorisations + configs 重算的才拒绝。
  const current = snapshot();
  const impl = current.panes.find((pane) => pane.paneId === "pane_impl");
  assert.equal(impl.capabilities.includes("approve"), true, "the stale pane still claims approve");

  const revoked = {
    ...current,
    authorisations: current.authorisations.map((item) =>
      item.nodeId === "impl" ? { ...item, configId: "cfg_member_unknown" } : item,
    ),
  };
  assert.equal(
    revoked.panes.find((pane) => pane.paneId === "pane_impl").capabilities.includes("approve"),
    true,
    "the stale pane declaration is deliberately left untouched",
  );

  assert.deepEqual(
    rejection(() =>
      assertBackendCommand(
        command({ type: "request.approve", payload: { runId: "run_1", request: permitA } }),
        { snapshot: revoked },
      ),
    ),
    { code: "ERR_CAPABILITY_REQUIRED", path: "payload.paneId" },
  );
});

test("retry_requires_verified_resume_evidence_not_just_the_pane_list", () => {
  const current = snapshot();
  const impl = current.panes.find((pane) => pane.paneId === "pane_impl");
  assert.equal(impl.capabilities.includes("retry"), true);

  const control = (type, snap) =>
    command({
      type,
      payload: { runId: "run_1", nodeId: "impl", attemptId: impl.attemptId, paneId: impl.paneId },
    });

  assert.equal(
    assertBackendCommand(control("attempt.retry", current), { snapshot: current }).type,
    "attempt.retry",
  );

  // 撤掉 resume 证据（其余能力保持 verified）：retry 不再可用。
  const noResume = {
    ...current,
    configs: current.configs.map((config) =>
      config.configId === "cfg_member"
        ? {
            ...config,
            capabilities: { ...config.capabilities, resume: evidence("unknown") },
          }
        : config,
    ),
  };
  assert.equal(
    noResume.configs
      .find((config) => config.configId === "cfg_member")
      .capabilities.resume.state,
    "unknown",
  );
  assert.deepEqual(
    rejection(() => assertBackendCommand(control("attempt.retry", noResume), { snapshot: noResume })),
    { code: "ERR_CAPABILITY_REQUIRED", path: "payload.paneId" },
  );

  // 停止与撤权是收紧权限，不需要证据：同一份快照上仍然受理。
  for (const type of ["attempt.stop", "member.revoke"]) {
    assert.equal(
      assertBackendCommand(control(type, noResume), { snapshot: noResume }).type,
      type,
    );
  }
});

test("a_non_pending_decision_is_reported_as_not_pending_even_when_capability_is_absent", () => {
  // 两个条件同时不满足时报的必须是“请求不待决”。报成能力不足会把用户
  // 引向换配置，而真正的原因是这条请求已经不在管理区里了。
  const current = snapshot();
  const both = {
    ...current,
    requests: [],
    authorisations: current.authorisations.map((item) =>
      item.nodeId === "impl" ? { ...item, configId: "cfg_member_unknown" } : item,
    ),
  };
  assert.deepEqual(
    rejection(() =>
      assertBackendCommand(
        command({ type: "request.approve", payload: { runId: "run_1", request: permitA } }),
        { snapshot: both },
      ),
    ),
    { code: "ERR_REQUEST_NOT_PENDING", path: "payload.request" },
  );
});

test("a_validated_snapshot_carries_no_handles_functions_or_class_instances", () => {
  // 验收要求：前端只凭快照就能渲染，不读数据库、不持有进程句柄。
  const walk = (value, at, seen) => {
    if (value === null) return;
    const kind = typeof value;
    if (kind === "function" || kind === "symbol" || kind === "bigint") {
      assert.fail(`${at} carries a ${kind}`);
    }
    if (kind !== "object") return;
    assert.ok(!seen.has(value), `${at} contains a cycle`);
    seen.add(value);
    const proto = Object.getPrototypeOf(value);
    assert.ok(
      proto === Object.prototype || proto === Array.prototype || proto === null,
      `${at} is not a plain object or array`,
    );
    for (const [key, child] of Object.entries(value)) walk(child, `${at}.${key}`, seen);
  };

  const current = assertBackendSnapshot(snapshot());
  walk(current, "$", new Set());
  const round = JSON.parse(JSON.stringify(current));
  assert.deepEqual(assertBackendSnapshot(round), current);
});

test("route_and_request_binding_validators_reject_incomplete_or_mismatched_refs", () => {
  // 这两个导出的校验器是路由完整性与引用绑定的唯一入口，必须有用例。
  assert.equal(assertRouteComplete(leadRoute).sessionId, leadRoute.sessionId);
  for (const field of ["projectId", "runId", "nodeId", "attemptId", "sessionId"]) {
    assert.deepEqual(rejection(() => assertRouteComplete({ ...leadRoute, [field]: "" })), {
      code: "ERR_REQUIRED_FIELD",
      path: `route.${field}`,
    });
  }
  assert.deepEqual(rejection(() => assertRouteComplete({ ...leadRoute, revision: 0 })), {
    code: "ERR_RANGE",
    path: "route.revision",
  });

  assert.equal(
    assertRequestRefBinding(permitA, memberARoute, 2).nativeId,
    permitA.nativeId,
  );
  assert.deepEqual(
    rejection(() =>
      assertRequestRefBinding({ ...permitA, sessionId: "sess_other" }, memberARoute, 2),
    ),
    { code: "ERR_REQUEST_SCOPE", path: "requestRef.sessionId" },
  );
  assert.deepEqual(
    rejection(() => assertRequestRefBinding(permitA, memberARoute, 1)),
    { code: "ERR_CONNECTION_EPOCH", path: "requestRef.connectionEpoch" },
  );
});

test("input_can_be_enabled_on_a_pane_that_may_even_while_input_is_off", () => {
  // 输入关闭，但窗格的能力里有 send：这正是前端生成“开启输入”命令的前提。
  const current = snapshot();
  const impl = current.panes.find((pane) => pane.paneId === "pane_impl");
  assert.equal(impl.inputEnabled, false);
  assert.equal(impl.capabilities.includes("send"), true);

  // 开启输入：放行。输入此刻是关着的，这不妨碍把它打开。
  const enabled = assertBackendCommand(
    command({ type: "member.input.enable", payload: { ...attemptTarget, enabled: true } }),
    { snapshot: current },
  );
  assert.deepEqual(fields(enabled), { ...attemptTarget, enabled: true });

  // 输入还关着就发消息：拒绝。两个事实是分开的。
  assert.deepEqual(
    rejection(() => assertBackendCommand(command({ payload: { ...attemptTarget, text: "hello" } }), { snapshot: current })),
    { code: "ERR_MEMBER_INPUT_DISABLED", path: "payload.paneId" },
  );

  // 输入开启之后才能发消息。
  const inputOn = snapshot({
    panes: snapshot().panes.map((pane) => (pane.paneId === "pane_impl" ? { ...pane, inputEnabled: true } : pane)),
    sessions: snapshot().sessions.map((session) => (session.sessionId === "sess_impl" ? { ...session, inputEnabled: true } : session)),
  });
  assert.equal(
    assertBackendCommand(command({ payload: { ...attemptTarget, text: "hello" } }), { snapshot: inputOn }).type,
    "member.send",
  );

  // 不允许开启输入的窗格（配置没有 conversation.send 证据）：开启被拒，关闭照旧允许。
  const noSend = withAuth({ configId: "cfg_tui", nodeId: "impl" });
  assert.deepEqual(
    rejection(() =>
      assertBackendCommand(
        command({ type: "member.input.enable", payload: { ...attemptTarget, enabled: true } }),
        { snapshot: noSend },
      ),
    ),
    { code: "ERR_CAPABILITY_REQUIRED", path: "payload.paneId" },
  );
  assert.equal(
    fields(
      assertBackendCommand(
        command({ type: "member.input.enable", payload: { ...attemptTarget, enabled: false } }),
        { snapshot: noSend },
      ),
    ).enabled,
    false,
  );
});

test("the_snapshot_cannot_offer_a_capability_the_evidence_does_not_support", () => {
  // 快照里声称这个窗格可以批准，但它的配置没有证实原生许可：快照自相矛盾，拒绝。
  const base = snapshot();
  const overclaimed = snapshot({
    panes: base.panes.map((pane) =>
      pane.paneId === "pane_impl"
        ? { ...pane, capabilities: [...pane.capabilities, "answer"] }
        : pane,
    ),
  });
  assert.deepEqual(
    rejection(() => assertBackendSnapshot(overclaimed)),
    { code: "ERR_PANE_CAPABILITY", path: "panes[1].capabilities" },
  );
  // 声称的能力比规则少同样不行：否则前端会少显示一个本来可用的动作。
  const underclaimed = snapshot({
    panes: base.panes.map((pane) =>
      pane.paneId === "pane_impl" ? { ...pane, capabilities: pane.capabilities.filter((item) => item !== "approve") } : pane,
    ),
  });
  assert.equal(rejection(() => assertBackendSnapshot(underclaimed)).code, "ERR_PANE_CAPABILITY");
  // 结构化窗格声称可以接管终端。
  const takeoverOnStructured = snapshot({
    panes: base.panes.map((pane) => (pane.paneId === "pane_impl" ? { ...pane, capabilities: [...pane.capabilities, "takeover"] } : pane)),
  });
  assert.equal(rejection(() => assertBackendSnapshot(takeoverOnStructured)).code, "ERR_PANE_CAPABILITY");
});

/* ================================================================== */
/* executeCommand：拒绝走回执，不抛异常                                  */
/* ================================================================== */

test("a_rejected_command_comes_back_as_a_rejected_receipt_with_the_same_commandId", () => {
  const ledger = new CommandReceiptLedger({ now });
  const stale = command({ commandId: "cmd_stale", type: "run.cancel", expectedRevision: 6, payload: { runId: "run_1" } });

  const result = executeCommand(stale, context(), ledger);
  // 不是异常，是一张回执：前端 client 把异常一律记为 unknown，那样用户看不到原因。
  assert.equal(result.replayed, false);
  assert.equal(result.command, null);
  assert.equal(result.receipt.commandId, "cmd_stale");
  assert.equal(result.receipt.status, "rejected");
  assert.equal(result.receipt.code, "ERR_STALE_REVISION");
  assert.equal(typeof result.receipt.detail, "string");
  assert.equal(result.receipt.completedAt !== null, true);
});

/** 一条在基础快照里一定合法的命令：取消运行。它不需要任何窗格能力。 */
const cancel = (overrides = {}) =>
  command({ commandId: "cmd_1", type: "run.cancel", payload: { runId: "run_1" }, ...overrides });

/** 取出可以执行的命令；被拒绝时让测试失败。 */
const runnable = (result) => {
  assert.ok(result.command, "expected a command to run");
  return result.command;
};

test("an_accepted_command_comes_back_with_a_receipt_and_the_checked_command", () => {
  const ledger = new CommandReceiptLedger({ now });
  const result = executeCommand(cancel(), context(), ledger);

  assert.equal(result.replayed, false);
  assert.equal(result.receipt.status, "accepted");
  assert.equal(result.receipt.commandId, "cmd_1");
  assert.equal(result.receipt.completedAt, null);
  assert.equal(result.receipt.type, "run.cancel");
  assert.equal(runnable(result).commandId, "cmd_1");
  assert.equal(runnable(result).type, "run.cancel");
  assert.deepEqual(fields(runnable(result)), { runId: "run_1" });
});

test("replaying_an_accepted_command_returns_the_original_receipt_without_running_it_again", () => {
  const ledger = new CommandReceiptLedger({ now });
  const first = executeCommand(cancel(), context(), ledger);
  const second = executeCommand(cancel(), context(), ledger);

  assert.equal(first.replayed, false);
  assert.equal(second.replayed, true);
  assert.equal(second.receipt, first.receipt);
  // 重放不返回可执行的命令：调用方不得再产生一次副作用。
  assert.equal(second.command, null);
  assert.equal(ledger.list().length, 1);
});

test("a_replay_is_a_replay_even_after_the_snapshot_moved_on", () => {
  const ledger = new CommandReceiptLedger({ now });
  // 命令在修订号 7 时受理。
  executeCommand(cancel(), context(), ledger);
  // 网络重发到达时快照已经到修订号 8：同一条命令仍是重放，不能因为“过期”被拒。
  const later = executeCommand(cancel(), context({ snapshot: snapshot({ revision: 8 }) }), ledger);
  assert.equal(later.replayed, true);
  assert.equal(later.receipt.status, "accepted");
  assert.equal(later.command, null);
});

test("a_reused_commandId_with_different_content_is_a_rejected_receipt", () => {
  const ledger = new CommandReceiptLedger({ now });
  executeCommand(cancel(), context(), ledger);
  const reused = executeCommand(cancel({ type: "run.pause" }), context(), ledger);

  // 以回执返回，而不是异常：前端 client 把异常一律记为 unknown。
  assert.equal(reused.replayed, false);
  assert.equal(reused.command, null);
  assert.equal(reused.receipt.commandId, "cmd_1");
  assert.equal(reused.receipt.status, "rejected");
  assert.equal(reused.receipt.code, "ERR_COMMAND_ID_REUSED");
  // 原回执没有被覆盖：这个 commandId 仍然指向最先受理的那条命令。
  assert.equal(ledger.get("cmd_1").status, "accepted");
  assert.equal(ledger.get("cmd_1").type, "run.cancel");
});

test("a_rejected_command_does_not_consume_its_commandId", () => {
  const ledger = new CommandReceiptLedger({ now });
  // 第一次因为修订号过期被拒。
  const rejected = executeCommand(cancel({ expectedRevision: 6 }), context(), ledger);
  assert.equal(rejected.receipt.status, "rejected");
  assert.equal(rejected.receipt.code, "ERR_STALE_REVISION");

  // 客户端用同一个 commandId、修正后的内容重发：必须能被重新受理。
  const retried = executeCommand(cancel(), context(), ledger);
  assert.equal(retried.replayed, false);
  assert.equal(retried.receipt.status, "accepted");
  assert.equal(runnable(retried).type, "run.cancel");
  assert.equal(ledger.get("cmd_1").status, "accepted");
});

test("a_receipt_from_the_ledger_passes_snapshot_validation", () => {
  const ledger = new CommandReceiptLedger({ now });
  executeCommand(cancel({ commandId: "cmd_1" }), context(), ledger);
  executeCommand(cancel({ commandId: "cmd_2" }), context(), ledger);
  executeCommand(cancel({ commandId: "cmd_3", expectedRevision: 6 }), context(), ledger);
  // 受理中的回执可以结束；已拒绝的回执已经是终态，不能再改。
  ledger.settle("cmd_2", "completed");
  assert.throws(
    () => ledger.settle("cmd_3", "completed"),
    (error) => error instanceof ContractError && error.code === "ERR_RECEIPT_STATE",
  );

  // 账本里的回执放进快照后能通过快照校验：回执与快照用同一套状态规则。
  const withReceipts = assertBackendSnapshot(snapshot({ receipts: ledger.list() }));
  assert.deepEqual(
    withReceipts.receipts.map((receipt) => [receipt.commandId, receipt.status]),
    [["cmd_1", "accepted"], ["cmd_2", "completed"], ["cmd_3", "rejected"]],
  );
});


test("bootstrap_commands_may_omit_projectId_but_nothing_else_may", () => {
  // 项目尚未绑定时只有这两条引导命令可以发；省略是唯一表达，空字符串不是。
  const open = command({ type: "project.open", payload: { root: "D:/work/demo" } });
  delete open.projectId;
  const checkedOpen = assertBackendCommand(open, context());
  assert.equal(checkedOpen.type, "project.open");
  assert.equal("projectId" in checkedOpen, false, "an unbound command carries no projectId");

  const refresh = command({ type: "agent.refresh", payload: {} });
  delete refresh.projectId;
  assert.equal(assertBackendCommand(refresh, context()).type, "agent.refresh");

  // 空字符串不是"未绑定"：它与真实但为空的标识无法区分。
  assert.deepEqual(
    rejection(() =>
      assertBackendCommand({ ...command({ type: "project.open", payload: { root: "D:/w" } }), projectId: "" }, context()),
    ),
    { code: "ERR_REQUIRED_FIELD", path: "projectId" },
  );

  // 其余命令仍然必须带 projectId。
  const task = command({ type: "task.create", payload: { template: "single-edit", goal: "x" } });
  delete task.projectId;
  assert.deepEqual(rejection(() => assertBackendCommand(task, context())), {
    code: "ERR_REQUIRED_FIELD",
    path: "projectId",
  });
});

test("a_failed_pane_is_expressible_and_is_not_collapsed_into_done", () => {
  // 失败必须能与成功区分：旧类型只有 done，失败只能伪装成成功。
  for (const status of ["failed", "blocked", "done"]) {
    const pane = { ...snapshot().panes.find((item) => item.paneId === "pane_impl"), status };
    const snap = assertBackendSnapshot(
      snapshot({
        panes: snapshot().panes.map((item) => (item.paneId === "pane_impl" ? pane : item)),
      }),
    );
    assert.equal(snap.panes.find((item) => item.paneId === "pane_impl").status, status);
  }
  // 未知状态仍然被拒。
  assert.deepEqual(
    rejection(() =>
      assertBackendSnapshot(
        snapshot({
          panes: snapshot().panes.map((item) =>
            item.paneId === "pane_impl" ? { ...item, status: "succeeded" } : item,
          ),
        }),
      ),
    ),
    { code: "ERR_TYPE", path: "panes[1].status" },
  );
});

test("an_unowned_request_can_still_be_decided", () => {
  // Lead 转发或仅结果运行里的请求不属于任何窗格，但用户仍必须能处理它。
  const unowned = snapshot({
    requests: snapshot().requests.map((item) => ({ ...item, paneId: null })),
  });
  const decided = assertBackendCommand(
    command({ type: "request.approve", payload: { runId: "run_1", request: permitA } }),
    { snapshot: unowned },
  );
  assert.equal(decided.type, "request.approve");

  // 归属与连接代次照样核对：重连后的旧请求不得复活。
  const stale = snapshot({
    requests: snapshot().requests.map((item) => ({ ...item, paneId: null })),
    sessions: snapshot().sessions.map((item) =>
      item.sessionId === permitA.sessionId ? { ...item, connectionEpoch: 9 } : item,
    ),
  });
  assert.deepEqual(
    rejection(() =>
      assertBackendCommand(
        command({ type: "request.approve", payload: { runId: "run_1", request: permitA } }),
        { snapshot: stale },
      ),
    ),
    { code: "ERR_CONNECTION_EPOCH", path: "payload.request.connectionEpoch" },
  );
});

test("a_run_carries_its_mode_and_verification_result", () => {
  const withVerification = snapshot({
    run: {
      ...snapshot().run,
      mode: "team",
      verification: {
        command: "node test/csv.test.cjs",
        exitCode: 0,
        stdout: "ok",
        stderr: "",
        attempts: 1,
      },
    },
  });
  const checked = assertBackendSnapshot(withVerification);
  assert.equal(checked.run.mode, "team");
  assert.equal(checked.run.verification.exitCode, 0);
  assert.equal(checked.run.verification.command, "node test/csv.test.cjs");

  // 未知 mode 被拒。
  assert.deepEqual(
    rejection(() => assertBackendSnapshot({ ...withVerification, run: { ...withVerification.run, mode: "batch" } })),
    { code: "ERR_TYPE", path: "run.mode" },
  );
});

test("a_completed_receipt_can_carry_result_data", () => {
  const ledger = new CommandReceiptLedger({ now });
  const accepted = executeCommand(
    command({ type: "agent.refresh", payload: {}, commandId: "cmd_refresh" }),
    context(),
    ledger,
  );
  assert.equal(accepted.receipt.status, "accepted");
  const completed = ledger.settle(accepted.receipt.commandId, "completed", null, null, {
    candidates: 2,
  });
  assert.equal(completed.status, "completed");
  assert.deepEqual(completed.result, { candidates: 2 });
  const snap = assertBackendSnapshot(snapshot({ receipts: ledger.list() }));
  assert.deepEqual(snap.receipts[0].result, { candidates: 2 });
});
test("a_run_reports_why_it_failed", () => {
  // 只有 status: "failed" 说不出原因；reason 是用户唯一能看到失败理由的地方。
  const failed = snapshot({
    run: { ...snapshot().run, status: "failed", reason: "tests failed: exit 1" },
  });
  assert.equal(assertBackendSnapshot(failed).run.reason, "tests failed: exit 1");

  // 正常运行没有原因：null，不是空字符串。
  assert.equal(assertBackendSnapshot(snapshot()).run.reason ?? null, null);

  // 给了原因就不能是空字符串——空字符串会被界面显示成一个空白的原因。
  assert.deepEqual(
    rejection(() => assertBackendSnapshot({ ...failed, run: { ...failed.run, reason: "" } })),
    { code: "ERR_REQUIRED_FIELD", path: "run.reason" },
  );
});
test("the_graph_carries_its_blockers_and_validation_issues", () => {
  // 客户端要能凭快照显示草稿阻塞项和图校验结果，不必自己再校验一遍图。
  const withIssues = snapshot({
    graph: {
      ...graph,
      blockers: [
        { code: "BLOCKER_SCOPE_OVERLAP", severity: "warning", message: "两个节点写同一目录", nodeId: "impl", path: "src" },
      ],
      issues: [{ code: "ISSUE_MISSING_ACCEPTANCE", severity: "error", message: "缺少验收证据" }],
    },
  });
  const checked = assertBackendSnapshot(withIssues);
  assert.deepEqual(checked.graph.blockers, [
    { code: "BLOCKER_SCOPE_OVERLAP", severity: "warning", message: "两个节点写同一目录", nodeId: "impl", path: "src" },
  ]);
  // 没有 nodeId / path 时字段应当缺席，而不是空字符串——空串会让客户端以为
  // 有一条指向空位置的定位信息。
  assert.deepEqual(checked.graph.issues, [
    { code: "ISSUE_MISSING_ACCEPTANCE", severity: "error", message: "缺少验收证据" },
  ]);
  assert.equal("nodeId" in checked.graph.issues[0], false);

  // 空数组是"没有问题"，与缺字段不是一回事：缺字段说明生产者漏了。
  assert.deepEqual(assertBackendSnapshot(snapshot()).graph.blockers, []);
  assert.deepEqual(
    rejection(() => assertBackendSnapshot(snapshot({ graph: { ...graph, blockers: undefined } }))),
    { code: "ERR_REQUIRED_FIELD", path: "graph.blockers" },
  );
  // 严重程度只有两档：客户端据此决定是警告还是挡住确认。
  assert.deepEqual(
    rejection(() =>
      assertBackendSnapshot(
        snapshot({ graph: { ...graph, issues: [{ code: "X", severity: "info", message: "m" }] } }),
      ),
    ),
    { code: "ERR_TYPE", path: "graph.issues[0].severity" },
  );
});

test("the_project_carries_the_settings_the_settings_page_shows", () => {
  const settings = { filePolicy: "git", delegation: "required", memberInput: true, concurrency: 3 };
  const checked = assertBackendSnapshot(snapshot({ project: { ...snapshot().project, settings } }));
  assert.deepEqual(checked.project.settings, settings);

  // 设置是必填的：缺了它设置页只能显示空白，而空白看起来像"全部默认"。
  assert.deepEqual(
    rejection(() =>
      assertBackendSnapshot(snapshot({ project: { projectId, root: "D:\w", dataDir: "D:\d" } })),
    ),
    { code: "ERR_REQUIRED_FIELD", path: "project.settings" },
  );
  // 枚举之外的取值必须被拒，否则设置页会显示一个它无法渲染的值。
  assert.deepEqual(
    rejection(() =>
      assertBackendSnapshot(snapshot({ project: { ...snapshot().project, settings: { ...settings, filePolicy: "magic" } } })),
    ),
    { code: "ERR_TYPE", path: "project.settings.filePolicy" },
  );
  // 并发上限至少 1；0 会让调度器永远排不出任何节点。
  assert.deepEqual(
    rejection(() =>
      assertBackendSnapshot(snapshot({ project: { ...snapshot().project, settings: { ...settings, concurrency: 0 } } })),
    ),
    { code: "ERR_RANGE", path: "project.settings.concurrency" },
  );
});
test("an_event_kind_the_frontend_does_not_know_is_refused", () => {
  // 前端遇到不认识的 kind 会静默丢弃。后端若照发不误，那条事件等于从未
  // 发生，而且两边都不会报错——比发错更糟。所以未知种类必须当场拒绝。
  assert.deepEqual(
    rejection(() => assertBackendEvent(requestCreated({ kind: "pane.exploded" }))),
    { code: "ERR_TYPE", path: "kind" },
  );

  // 清单里的每一种都应当能通过校验的形状检查。逐个试，避免清单里混进
  // 一个永远不会被接受的名字。
  for (const kind of BACKEND_EVENT_KINDS) {
    const runScoped = ["run.started", "run.status", "run.finished", "snapshot.invalidated", "node.status"];
    const base = runScoped.includes(kind)
      ? { ...requestCreated(), kind, payload: {} }
      : requestCreated({ kind });
    assert.doesNotThrow(() => assertBackendEvent(base), `kind ${kind} should validate`);
  }
});
