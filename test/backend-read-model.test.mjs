/**
 * 快照读模型（Task 3）。
 *
 * 最重要的性质只有一条：**读模型造出的快照必须能通过契约校验**。校验器
 * 会交叉核对窗格 ↔ 会话 ↔ 节点 ↔ 授权 ↔ 配置，任何一处凭空捏造都会被拒。
 * 所以这些测试同时也是"读模型没有声称它没有证据的事"的证明。
 *
 * 第二类测试针对前端指出的具体缺陷：`failed` / `blocked` 必须能被表达，
 * 不能被压成 `running`。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { buildSnapshot, readRunView } from "../dist/backend/read-model.js";
import { assertBackendSnapshot } from "../dist/backend/contracts.js";

const now = () => "2026-12-09T10:00:00.000Z";

const graph = {
  graphId: "tg_1",
  revision: 1,
  objective: "实现 CSV 导出并写文档",
  state: "confirmed",
  hash: "hash_1",
  workspace: { root: "D:\\w", mode: "git" },
  constraints: {},
  routing: { mode: "auto", pool: "default" },
  delegation: { mode: "auto", minimumWorkers: 1, workerNodes: ["impl"], distinctOwners: [] },
  nodes: [
    {
      id: "impl",
      title: "实现导出",
      role: "worker",
      instruction: "写导出",
      inputs: [],
      outputs: [],
      requiredCapabilities: [],
      workspacePolicy: "worktree",
      permissionProfile: "standard",
      acceptance: ["导出结果包含表头"],
      readScopes: ["src"],
      writeScopes: ["src"],
      approvalOperations: [],
      tempDir: "tmp/impl",
    },
    {
      id: "cases",
      title: "梳理用例",
      role: "analysis",
      instruction: "列用例",
      inputs: [],
      outputs: [],
      requiredCapabilities: [],
      workspacePolicy: "readonly",
      permissionProfile: "read-only",
      acceptance: ["用例覆盖三种边界"],
      readScopes: ["."],
      writeScopes: [],
      approvalOperations: [],
      tempDir: "tmp/cases",
    },
  ],
  edges: [{ from: "cases", to: "impl", kind: "depends_on" }],
  finalAcceptance: { mode: "user", requiredEvidence: [] },
  blockers: [
    { code: "BLOCKER_OVERLAP", severity: "warning", message: "两个节点写同一目录", nodeId: "impl" },
  ],
};

const state = (overrides = {}) => ({
  version: 1,
  projectId: "proj_1",
  root: "D:\\w",
  dataDir: "D:\\d",
  settings: { filePolicy: "git", delegation: "required", memberInput: true, concurrency: 3 },
  daemon: { instanceId: "daemon_1", createdAt: now() },
  graphs: { tg_1: graph },
  runs: {
    run_1: {
      runId: "run_1",
      graphId: "tg_1",
      revision: 1,
      status: "running",
      pendingRequests: [],
      createdAt: "2026-12-09T09:00:00.000Z",
      mode: "live",
      viewPath: "D:\\d\\runs\\run_1\\view.json",
    },
  },
  agent: {
    candidateId: "cand_member",
    product: "OpenCode",
    executable: "C:\\bin\\opencode.exe",
    argv: [],
    transport: "acp",
    version: "1.2.3",
    profile: "default",
    identityHash: "hash_member",
    selectedAt: now(),
    requestedModel: "claude-sonnet",
  },
  leadAgent: {
    candidateId: "cand_lead",
    product: "DSH",
    executable: "C:\\bin\\dsh.exe",
    argv: [],
    transport: "acp",
    version: "0.9.0",
    profile: "default",
    identityHash: "hash_lead",
    selectedAt: now(),
    requestedModel: null,
  },
  ...overrides,
});

const pane = (overrides = {}) => ({
  id: "pane_impl",
  role: "worker",
  product: "OpenCode",
  nodeId: "impl",
  status: "running",
  entries: [],
  lastProgressAt: null,
  pendingApprovals: [],
  inputEnabled: false,
  canSend: true,
  scrollOffset: 0,
  search: "",
  expanded: false,
  ...overrides,
});

const view = (panes) => ({
  panes,
  activePaneId: panes[0]?.id ?? "",
  focus: "transcript",
  revision: 1,
});

const build = (overrides = {}) =>
  buildSnapshot({ state: state(), runId: "run_1", view: view([pane()]), configs: [], now, ...overrides });

test("the_read_model_produces_a_snapshot_the_contract_accepts", () => {
  // 校验器会交叉核对窗格、会话、节点、授权与配置；能通过就说明它们互相一致。
  const snapshot = assertBackendSnapshot(build());
  assert.equal(snapshot.projectId, "proj_1");
  assert.equal(snapshot.panes.length, 1);
  assert.equal(snapshot.sessions.length, 1);
  // 设置原样带出，界面不必读状态文件。
  assert.deepEqual(snapshot.project.settings, {
    filePolicy: "git",
    delegation: "required",
    memberInput: true,
    concurrency: 3,
  });
});

test("a_failed_run_is_not_displayed_as_running", () => {
  // 前端指出的阻塞项：视图里窗格仍是 running，但运行已经失败。界面必须
  // 看到 failed，而不是"正在运行"。
  const failed = state({
    runs: {
      run_1: {
        ...state().runs.run_1,
        status: "failed",
        reason: "tests failed: exit 1",
      },
    },
  });
  const snapshot = assertBackendSnapshot(build({ state: failed }));
  assert.equal(snapshot.panes[0].status, "failed");
  assert.equal(snapshot.nodes[0].status, "failed");
  // 失败原因是用户唯一能看到理由的地方。
  assert.equal(snapshot.run.reason, "tests failed: exit 1");
  assert.equal(snapshot.run.status, "failed");
});

test("a_blocked_run_is_expressed_as_blocked_not_failed", () => {
  const blocked = state({
    runs: {
      run_1: { ...state().runs.run_1, status: "blocked", reason: "write scope denied" },
    },
  });
  const snapshot = assertBackendSnapshot(build({ state: blocked }));
  assert.equal(snapshot.panes[0].status, "blocked");
  assert.equal(snapshot.nodes[0].status, "blocked");
});

test("a_pending_request_makes_the_pane_await_the_user", () => {
  const withRequest = state({
    runs: {
      run_1: {
        ...state().runs.run_1,
        status: "awaiting_user",
        pendingRequests: [
          {
            request: {
              projectId: "proj_1",
              runId: "run_1",
              revision: 1,
              nodeId: "impl",
              attemptId: "att_impl_1",
              sessionId: "sess_impl_1",
              kind: "permit",
              connectionEpoch: 1,
              nativeId: "7",
            },
            text: "运行 shell 命令",
            command: "npm test",
          },
        ],
      },
    },
  });
  const snapshot = assertBackendSnapshot(build({ state: withRequest }));
  assert.equal(snapshot.requests.length, 1);
  assert.equal(snapshot.requests[0].paneId, "pane_impl");
  assert.equal(snapshot.requests[0].kind, "permit");
  assert.equal(snapshot.panes[0].status, "awaiting_user");
});

test("a_read_only_node_is_never_offered_send_or_takeover", () => {
  // 能力由节点授权与配置证据共同决定；只读角色不因"有窗格"就获得写能力。
  const withReadOnly = view([pane({ id: "pane_cases", nodeId: "cases", role: "analysis" })]);
  const snapshot = assertBackendSnapshot(build({ view: withReadOnly }));
  const paneCaps = snapshot.panes[0].capabilities;
  assert.equal(paneCaps.includes("send"), false);
  assert.equal(paneCaps.includes("takeover"), false);
  // 但观察、停止、撤权是任何窗格都有的。
  assert.equal(paneCaps.includes("observe"), true);
  assert.equal(paneCaps.includes("stop"), true);
});

test("no_capability_is_granted_without_verified_evidence", () => {
  // 调用方没有给配置证据时，窗格仍然存在（视图里有），但不能因此获得
  // 需要证据的动作。这是"宁可少给，不给按下去没反应的动作"。
  const snapshot = assertBackendSnapshot(build({ configs: [] }));
  const caps = snapshot.panes[0].capabilities;
  for (const gated of ["send", "answer", "approve", "takeover", "retry"]) {
    assert.equal(caps.includes(gated), false, `${gated} must not be granted without evidence`);
  }
});

test("a_run_with_no_view_has_no_panes_and_still_validates", () => {
  // 运行还没写过视图：没有窗格，而不是"空窗格"。两者对用户是不同的信息。
  const snapshot = assertBackendSnapshot(build({ view: null }));
  assert.deepEqual(snapshot.panes, []);
  assert.deepEqual(snapshot.sessions, []);
  // 图仍然给出来：用户能看见任务结构，只是还没开始跑。
  assert.equal(snapshot.graph.graphId, "tg_1");
});

test("the_graph_carries_the_draft_blockers", () => {
  const snapshot = assertBackendSnapshot(build());
  assert.equal(snapshot.graph.blockers.length, 1);
  assert.equal(snapshot.graph.blockers[0].code, "BLOCKER_OVERLAP");
  // nodeId 给出时带上；没有给出的问题不带这个键。
  assert.equal(snapshot.graph.blockers[0].nodeId, "impl");
  assert.equal("path" in snapshot.graph.blockers[0], false);
});

test("selecting_an_older_run_gives_that_runs_state", () => {
  const twoRuns = state({
    runs: {
      run_1: { ...state().runs.run_1, createdAt: "2026-12-09T09:00:00.000Z", status: "completed" },
      run_2: {
        ...state().runs.run_1,
        runId: "run_2",
        createdAt: "2026-12-09T11:00:00.000Z",
        status: "failed",
        reason: "boom",
      },
    },
  });
  // 不指定时用最近创建的一次：这里显式不传 runId。
  const latest = assertBackendSnapshot(
    buildSnapshot({ state: twoRuns, view: null, configs: [], now }),
  );
  assert.equal(latest.run.runId, "run_2");
  // 指定旧的一次，看到的就是旧状态。
  const older = assertBackendSnapshot(
    build({ state: twoRuns, runId: "run_1", view: null }),
  );
  assert.equal(older.run.runId, "run_1");
  assert.equal(older.run.status, "completed");
  // 两次运行都在列表里，客户端可以切换。
  assert.deepEqual(
    older.runs.map((item) => item.runId).sort(),
    ["run_1", "run_2"],
  );
});

test("a_delivery_state_carries_the_items_it_counts", () => {
  const delivered = state({
    runs: {
      run_1: {
        ...state().runs.run_1,
        status: "completed",
        delivery: {
          previewPath: "D:\\d\\preview.json",
          pending: 2,
          deletions: 1,
          status: "pending",
          detail: "等待用户批准后写回",
        },
      },
    },
  });
  // pending 必须等于 ready 的条数（校验器会核对），所以清单要一起给出。
  const items = [
    { path: "src/a.ts", mode: "create", status: "ready" },
    { path: "src/b.ts", mode: "replace", status: "ready" },
    { path: "src/c.ts", mode: "replace", status: "conflict" },
  ];
  const snapshot = assertBackendSnapshot(build({ state: delivered, view: null, deliveryItems: items }));
  assert.equal(snapshot.delivery.status, "pending");
  // 两个 ready，一个 conflict：pending 只数 ready。
  assert.equal(snapshot.delivery.pending, 2);
  assert.equal(snapshot.delivery.deletions, 1);
  assert.equal(snapshot.delivery.items.length, 3);
  assert.equal(snapshot.delivery.items[2].status, "conflict");
});

test("an_applied_or_denied_delivery_has_no_pending_items", async () => {
  // preview.json 在写回后仍是预览时的 status: "ready"；已写回/已拒绝的交付
  // 不能再把它算成待应用项（否则界面显示 "已写回，待应用 1 项"）。
  const { mkdtemp, writeFile: write, rm: remove } = await import("node:fs/promises");
  const os = await import("node:os");
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-delivery-"));
  try {
    const previewPath = path.join(dir, "preview.json");
    await write(
      previewPath,
      JSON.stringify({
        items: [
          { relativePath: "hello.txt", mode: "replace", status: "ready" },
          { relativePath: "other.txt", mode: "create", status: "conflict" },
        ],
      }),
      "utf8",
    );
    const { readDeliveryItems } = await import("../dist/backend/read-model.js");
    for (const status of ["applied", "denied"]) {
      const items = await readDeliveryItems({
        runId: "run_1",
        graphId: "tg_1",
        revision: 1,
        status: "completed",
        pendingRequests: [],
        createdAt: now(),
        delivery: { previewPath, pending: 0, deletions: 0, status },
      });
      assert.deepEqual(items, []);
      const snapshot = assertBackendSnapshot(
        build({
          state: state({
            runs: {
              run_1: {
                ...state().runs.run_1,
                status: "completed",
                delivery: { previewPath, pending: 0, deletions: 0, status },
              },
            },
          }),
          view: null,
          deliveryItems: items,
        }),
      );
      assert.equal(snapshot.delivery.status, status);
      assert.equal(snapshot.delivery.pending, 0);
      assert.deepEqual(snapshot.delivery.items, []);
    }
    // 还在等批准的交付仍按清单里的 ready 项计数。
    const pendingItems = await readDeliveryItems({
      runId: "run_1",
      graphId: "tg_1",
      revision: 1,
      status: "completed",
      pendingRequests: [],
      createdAt: now(),
      delivery: { previewPath, pending: 1, deletions: 0, status: "pending" },
    });
    assert.equal(pendingItems.length, 2);
    assert.equal(
      assertBackendSnapshot(
        build({
          state: state({
            runs: {
              run_1: {
                ...state().runs.run_1,
                status: "completed",
                delivery: { previewPath, pending: 1, deletions: 0, status: "pending" },
              },
            },
          }),
          view: null,
          deliveryItems: pendingItems,
        }),
      ).delivery.pending,
      1,
    );
  } finally {
    await remove(dir, { recursive: true, force: true });
  }
});

test("pending_is_counted_from_the_items_not_taken_on_faith", () => {
  // 状态文件说 pending: 2，但清单里只有一个 ready。以清单为准——清单才是
  // 用户要批准的东西。声称有两个待写回、却只拿得出一个，比少说更误导。
  const delivered = state({
    runs: {
      run_1: {
        ...state().runs.run_1,
        status: "completed",
        delivery: {
          previewPath: "D:\\d\\preview.json",
          pending: 2,
          deletions: 0,
          status: "pending",
        },
      },
    },
  });
  const snapshot = assertBackendSnapshot(
    build({
      state: delivered,
      view: null,
      deliveryItems: [{ path: "src/a.ts", mode: "create", status: "ready" }],
    }),
  );
  assert.equal(snapshot.delivery.pending, 1);
});

test("reading_a_view_file_that_is_missing_returns_null_not_an_empty_view", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-view-"));
  try {
    const missing = { runId: "run_1", viewPath: path.join(dir, "nope.json") };
    assert.equal(await readRunView(missing), null);
    // 没有 viewPath 的运行也没有视图。
    assert.equal(await readRunView({ runId: "run_1" }), null);

    // 有文件时读出来。
    const file = path.join(dir, "view.json");
    await writeFile(file, JSON.stringify(view([pane()])), "utf8");
    const loaded = await readRunView({ runId: "run_1", viewPath: file });
    assert.equal(loaded.panes.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the_snapshot_has_no_functions_or_class_instances", () => {
  // 快照要能过 IPC；任何函数或类实例都会在序列化时变成空对象。
  const snapshot = build();
  const walk = (value, at) => {
    if (value === null) return;
    const type = typeof value;
    assert.notEqual(type, "function", `${at} is a function`);
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${at}[${index}]`));
      return;
    }
    if (type === "object") {
      const proto = Object.getPrototypeOf(value);
      assert.ok(proto === Object.prototype || proto === null, `${at} is not a plain object`);
      for (const [key, item] of Object.entries(value)) walk(item, `${at}.${key}`);
    }
  };
  walk(snapshot, "$");
});

test("a_broken_graph_reports_its_validation_issues", () => {
  // 前端会话指出它的 `task validate` 从快照读 `graph.issues`。读模型曾把
  // 这个字段写死成空数组，于是任何坏图都会显示"没问题"——比"没跑校验"
  // 更糟，因为它给出的是肯定的错误结论。
  // 坏在"节点没有验收条件"上：这是校验器会报的错，而快照结构仍然合法
  // （重复 nodeId 这类错在快照校验层就被拒了，轮不到 issues 表达）。
  const broken = state({
    graphs: {
      tg_1: {
        ...graph,
        nodes: graph.nodes.map((node) => ({ ...node, acceptance: [] })),
      },
    },
  });
  const snapshot = assertBackendSnapshot(build({ state: broken, view: null }));
  assert.ok(snapshot.graph.issues.length > 0, "a broken graph must report issues");
  assert.ok(
    snapshot.graph.issues.some((issue) => issue.severity === "error"),
    `expected an error-severity issue, got ${JSON.stringify(snapshot.graph.issues)}`,
  );
  // 每条问题都带稳定错误码，界面据此显示可读原因。
  for (const issue of snapshot.graph.issues) {
    assert.equal(typeof issue.code, "string");
    assert.ok(issue.code.length > 0);
  }
});

test("a_healthy_graph_reports_no_issues", () => {
  // 反向：好图不能被报出问题，否则用户会被告知有错却找不到错在哪。
  const snapshot = assertBackendSnapshot(build());
  assert.deepEqual(snapshot.graph.issues, []);
  // 但草稿阻塞项照旧带出——两者来源不同，互不影响。
  assert.equal(snapshot.graph.blockers.length, 1);
});

test("a_pending_request_whose_pane_is_not_in_the_snapshot_gets_a_null_pane", () => {
  // 运行刚启动、节点还没写视图文件时，`panes` 是空的，但 `pendingRequests`
  // 可能已经有内容。按 `pane_${nodeId}` 硬算一个 id 会让整份快照被拒——
  // 用户连任务图都打不开。声明 null 才是诚实的：这条请求此刻没有可归属
  // 的窗格。
  const pending = state({
    runs: {
      run_1: {
        ...state().runs.run_1,
        status: "awaiting_user",
        pendingRequests: [
          {
            request: {
              projectId: "proj_1",
              runId: "run_1",
              revision: 1,
              nodeId: "impl",
              attemptId: "att_impl_1",
              sessionId: "sess_impl_1",
              kind: "permit",
              connectionEpoch: 1,
              nativeId: "7",
            },
            text: "运行 shell 命令",
            command: "npm test",
          },
        ],
      },
    },
  });

  // 视图还没写：没有窗格，请求因此不归属任何窗格。
  const noView = assertBackendSnapshot(build({ state: pending, view: null }));
  assert.equal(noView.requests.length, 1);
  assert.equal(noView.requests[0].paneId, null);

  // 视图写了：窗格存在，请求挂在它上面。
  const withView = assertBackendSnapshot(build({ state: pending }));
  assert.equal(withView.requests[0].paneId, "pane_impl");
  // 而且必须同时出现在该窗格的待批列表里——否则用户在两处看到不同东西。
  assert.equal(withView.panes[0].pendingApprovals.length, 1);
  assert.equal(withView.panes[0].pendingApprovals[0].ref.nativeId, "7");
});

test("the_task_summary_separates_blockers_from_validation_issues", async () => {
  // `TaskSummary.issues` 历史上装的是 `blockers`——字段名与内容不符。前端
  // 已改成从快照读，但 CLI 的 `task show` 仍输出这个形状。为了不改变既有
  // 调用方，`issues` 保持原含义，另给 `blockers` 与 `validation`。
  const { showTask } = await import("../dist/cli/tasks.js");
  const graph = {
    graphId: "tg_sum",
    revision: 1,
    objective: "o",
    workspace: { root: "D:\w", mode: "git" },
    constraints: {},
    routing: { mode: "auto", pool: "default" },
    delegation: { mode: "auto", minimumWorkers: 1, workerNodes: ["a"], distinctOwners: [] },
    nodes: [
      {
        id: "a", title: "A", role: "worker", instruction: "i",
        inputs: [], outputs: [], requiredCapabilities: [],
        workspacePolicy: "w", permissionProfile: "standard",
        // 缺验收条件、tempDir 不合法：校验器会报两条错。
        acceptance: [], readScopes: ["."], writeScopes: ["."],
        approvalOperations: [], tempDir: "bad",
      },
    ],
    edges: [],
    finalAcceptance: { mode: "user", requiredEvidence: [] },
    state: "draft",
    hash: null,
    blockers: [{ code: "NEEDS_DECISION", severity: "warning", message: "要用户拍板的事" }],
  };
  const state = {
    version: 1, projectId: "proj_sum", root: "D:\w", dataDir: "D:\d",
    settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 },
    daemon: { instanceId: "d", createdAt: now() },
    graphs: { tg_sum: graph }, runs: {},
  };
  const summary = showTask(state, "tg_sum");

  // 草稿阻塞项：旧名与新名同值，都不含校验问题。
  assert.deepEqual(summary.issues.map((issue) => issue.code), ["NEEDS_DECISION"]);
  assert.deepEqual(summary.blockers.map((issue) => issue.code), ["NEEDS_DECISION"]);
  // 校验结果是另一回事：它说的是图本身哪里不合法。
  assert.ok(
    summary.validation.some((issue) => issue.code === "MISSING_ACCEPTANCE"),
    summary.validation.map((issue) => issue.code).join(","),
  );
  assert.ok(summary.validation.some((issue) => issue.code === "MALFORMED_TEMP_DIR"));
  // 两者不能混：阻塞项里不该出现校验错误，反之亦然。
  assert.equal(
    summary.blockers.some((issue) => issue.code === "MISSING_ACCEPTANCE"),
    false,
  );
});

test("a_query_can_pick_which_run_and_which_graph_to_show", () => {
  // 客户端在运行之间切换靠这个查询。没有它就只能看最近一次，用户点不回
  // 上一次运行的结果。
  const twoRuns = state({
    graphs: {
      tg_1: graph,
      tg_2: { ...graph, graphId: "tg_2", objective: "另一张图" },
    },
    runs: {
      run_old: {
        ...state().runs.run_1,
        runId: "run_old",
        createdAt: "2026-12-09T08:00:00.000Z",
        status: "completed",
      },
      run_new: {
        ...state().runs.run_1,
        runId: "run_new",
        createdAt: "2026-12-09T09:00:00.000Z",
        status: "running",
      },
    },
  });

  const build2 = (extra) =>
    buildSnapshot({ state: twoRuns, view: null, configs: [], now, ...extra });

  // 不给条件：最近一次。
  assert.equal(build2({}).run.runId, "run_new");
  // 点名旧运行：看到的是它的状态。
  const older = assertBackendSnapshot(build2({ runId: "run_old" }));
  assert.equal(older.run.runId, "run_old");
  assert.equal(older.run.status, "completed");
  // 查询点名了另一张图 → 取消选中运行，让快照自洽。
  //
  // 快照里 `run.graphId` 必须等于 `graph.graphId`，所以"选中运行 + 另一张图"
  // 是矛盾组合。原来的做法是让运行赢、忽略查询，结果 `task show <另一张图>`
  // 拿回运行那张图、客户端比对 id 后报 "unknown graph"——共享数据目录里必现。
  const anotherGraph = assertBackendSnapshot(build2({ runId: "run_new", graphId: "tg_2" }));
  assert.equal(anotherGraph.run, null, "a query for another graph must not carry the run");
  assert.equal(anotherGraph.graph.graphId, "tg_2");
  // 运行列表仍然完整给出，客户端可以自己再切回去。
  assert.deepEqual(
    anotherGraph.runs.map((item) => item.runId).sort(),
    ["run_new", "run_old"],
  );
  // 点名的是同一张图时，运行照旧带出。
  const sameGraph = assertBackendSnapshot(build2({ runId: "run_new", graphId: "tg_1" }));
  assert.equal(sameGraph.run.runId, "run_new");
  assert.equal(sameGraph.graph.graphId, "tg_1");
  // 没有运行时，查询的 graphId 才起作用——客户端可能先看图、还没跑。
  const noRun = assertBackendSnapshot(
    buildSnapshot({ state: { ...twoRuns, runs: {} }, graphId: "tg_2", view: null, configs: [], now }),
  );
  assert.equal(noRun.run, null);
  assert.equal(noRun.graph.graphId, "tg_2");
  assert.equal(noRun.graph.objective, "另一张图");
});

test("a_run_does_not_claim_a_workspace_it_has_no_evidence_for", () => {
  // 运行通常在 `<dataDir>/runs/<id>/` 下的副本里跑，那个路径没被记进状态。
  // 用 viewPath 的目录顶替会给出**运行目录**（不是工作副本），用项目根顶替
  // 会给出用户原目录——两个都是错的，而界面会当成"文件改在这里"显示。
  //
  // 按不变式"不得声称没有证据的事"，答案是 null：界面显示"不知道"。
  const snapshot = assertBackendSnapshot(build());
  assert.equal(snapshot.run.workspace, null);

  // 给了就必须是非空字符串——空串会被界面显示成一个空白的工作区。
  const withWorkspace = state({
    runs: { run_1: { ...state().runs.run_1 } },
  });
  const explicit = assertBackendSnapshot(
    buildSnapshot({
      state: withWorkspace,
      runId: "run_1",
      view: null,
      configs: [],
      now,
    }),
  );
  assert.equal(explicit.run.workspace, null);

  // 空字符串被拒：界面上那会是一个空白的工作区，看起来像"没有工作区"。
  assert.throws(
    () =>
      assertBackendSnapshot({
        ...build(),
        run: { ...build().run, workspace: "" },
      }),
    (error) => error.code === "ERR_REQUIRED_FIELD" && error.path === "run.workspace",
  );
});

test("a_failed_member_is_not_reported_as_done_in_the_snapshot", () => {
  // 窗格状态只有五档（UiPane.status），图运行收尾时把 failed 折成 done、
  // blocked 折成 awaiting_user。失败的成员因此在界面上显示"已完成"——
  // 那是肯定的错误结论。运行记下每个节点的真实结局，快照据此显示。
  const twoMembers = state({
    runs: {
      run_1: {
        ...state().runs.run_1,
        status: "failed",
        reason: "impl failed",
        // 一个失败、一个被挡住、一个完成：三种结局必须分开显示。
        nodeResults: [
          { nodeId: "impl", status: "failed", reason: "tests failed: exit 1" },
          { nodeId: "cases", status: "blocked", reason: "write scope denied" },
        ],
      },
    },
  });
  const snapshot = assertBackendSnapshot(
    build({ state: twoMembers, view: view([pane({ status: "done" })]) }),
  );
  const byId = Object.fromEntries(snapshot.nodes.map((node) => [node.nodeId, node.status]));
  // 窗格说 done，但运行记录说 failed——以记录为准。
  assert.equal(byId.impl, "failed");
  assert.equal(byId.cases, "blocked");
});

test("a_completed_member_is_reported_as_done", () => {
  // 反向：正常完成仍然是 done，别把一切都当成失败。
  const done = state({
    runs: {
      run_1: {
        ...state().runs.run_1,
        status: "completed",
        nodeResults: [
          { nodeId: "impl", status: "completed" },
          { nodeId: "cases", status: "completed" },
        ],
      },
    },
  });
  const snapshot = assertBackendSnapshot(build({ state: done, view: null }));
  assert.deepEqual(
    snapshot.nodes.map((node) => node.status),
    ["done", "done"],
  );
});

test("without_recorded_outcomes_the_pane_is_still_the_fallback", () => {
  // 运行还没收尾时没有记录，此时按窗格推断——不能因为新字段存在就把
  // 还在跑的节点报成 pending。
  const snapshot = assertBackendSnapshot(build());
  assert.equal(snapshot.nodes.find((node) => node.nodeId === "impl").status, "running");
});

test("an_unknown_recorded_outcome_falls_back_instead_of_guessing", () => {
  // 运行层将来加了新词（比如 cancelled），快照不该把它硬塞进某个已知状态。
  const odd = state({
    runs: {
      run_1: {
        ...state().runs.run_1,
        nodeResults: [{ nodeId: "impl", status: "cancelled-by-lead" }],
      },
    },
  });
  const snapshot = assertBackendSnapshot(build({ state: odd }));
  // 退回窗格推断（该窗格是 running）。
  assert.equal(snapshot.nodes.find((node) => node.nodeId === "impl").status, "running");
});

test("a_pending_request_gets_a_session_even_with_no_view_file", () => {
  // 合成运行（单节点 `task run`）不建 `runs/<runId>/` 目录，所以没有 view、
  // 没有窗格。但请求是从运行状态给出的——用户看得见一条待办，点批准却被
  // `ERR_UNKNOWN_SESSION` 拒，因为快照里没有那个会话。
  //
  // 请求引用自己带着 sessionId / connectionEpoch / 完整路由，足够补一条会话。
  const pending = state({
    runs: {
      run_1: {
        ...state().runs.run_1,
        status: "awaiting_user",
        pendingRequests: [
          {
            request: {
              projectId: "proj_1",
              runId: "run_1",
              revision: 1,
              nodeId: "impl",
              attemptId: "att_impl_1",
              sessionId: "sess_impl_1",
              kind: "permit",
              connectionEpoch: 2,
              nativeId: "7",
            },
            text: "运行 shell 命令",
            command: "npm test",
          },
        ],
      },
    },
  });

  const snapshot = assertBackendSnapshot(build({ state: pending, view: null }));
  assert.deepEqual(snapshot.panes, []);
  assert.equal(snapshot.sessions.length, 1);
  const session = snapshot.sessions[0];
  assert.equal(session.sessionId, "sess_impl_1");
  assert.equal(session.route.attemptId, "att_impl_1");
  // 代次必须用引用自己的：校验器要求它等于会话当前代次。
  assert.equal(session.connectionEpoch, 2);
  // 它有一条待决请求，所以状态是等待用户。
  assert.equal(session.state, "waiting");
  // 请求本身仍然不归属任何窗格（没有窗格可归属）。
  assert.equal(snapshot.requests[0].paneId, null);
});

test("a_decision_command_can_run_when_there_is_no_view_file", async () => {
  // 第一条的端到端后果：没有会话时，`request.approve` 会被
  // `ERR_UNKNOWN_SESSION` 拒——看得见却批不了。
  const { BackendService } = await import("../dist/backend/service.js");
  const pendingRun = state({
    graphs: {
      tg_1: {
        ...graph,
        nodes: graph.nodes.map((node) =>
          node.id === "impl"
            ? { ...node, approvalOperations: ["npm test"] }
            : node,
        ),
      },
    },
    runs: {
      run_1: {
        ...state().runs.run_1,
        status: "awaiting_user",
        pendingRequests: [
          {
            request: {
              projectId: "proj_1",
              runId: "run_1",
              revision: 1,
              nodeId: "impl",
              attemptId: "att_impl_1",
              sessionId: "sess_impl_1",
              kind: "permit",
              connectionEpoch: 1,
              nativeId: "7",
            },
            text: "运行 shell 命令",
            command: "npm test",
          },
        ],
      },
    },
  });
  const snapshotWithRequest = assertBackendSnapshot(
    build({ state: pendingRun, view: null }),
  );
  const service = new BackendService({
    root: "D:\w",
    now,
    snapshot: async () => snapshotWithRequest,
    loadState: async () => pendingRun,
    saveState: async () => {},
  });
  const receipt = await service.submit({
    commandId: "c_approve",
    type: "request.approve",
    projectId: "proj_1",
    payload: {
      runId: "run_1",
      request: snapshotWithRequest.requests[0].request,
    },
  });
  assert.equal(receipt.status, "completed", `${receipt.code} ${receipt.detail}`);
});

test("an_answer_receipt_keeps_ok_and_the_decision_file", async () => {
  // `answerRun` 返回 `{ ok, runId, answer, file }`。服务若只重建
  // `{ runId, answer }`，`file` 就丢了——用户不知道答案写到哪个文件，
  // 客户端也无法把它显示出来。与 `request.approve` 保持一致。
  const { BackendService } = await import("../dist/backend/service.js");
  const pendingRun = state({
    runs: {
      run_1: {
        ...state().runs.run_1,
        status: "awaiting_user",
        pendingRequests: [
          {
            request: {
              projectId: "proj_1",
              runId: "run_1",
              revision: 1,
              nodeId: "impl",
              attemptId: "att_impl_1",
              sessionId: "sess_impl_1",
              kind: "ask",
              connectionEpoch: 1,
              nativeId: "ask-1",
            },
            text: "用 CSV 还是 TSV？",
            command: null,
          },
        ],
      },
    },
  });
  const snapshotWithRequest = assertBackendSnapshot(
    build({ state: pendingRun, view: null }),
  );
  const service = new BackendService({
    root: "D:\w",
    now,
    snapshot: async () => snapshotWithRequest,
    loadState: async () => pendingRun,
    saveState: async () => {},
  });
  const receipt = await service.submit({
    commandId: "c_answer",
    type: "request.answer",
    projectId: "proj_1",
    payload: {
      runId: "run_1",
      request: snapshotWithRequest.requests[0].request,
      text: "用 CSV",
    },
  });
  assert.equal(receipt.status, "completed", `${receipt.code} ${receipt.detail}`);
  // 扁平形状，与 `request.approve` 一致——没有嵌套的 `result.result`。
  assert.equal("result" in receipt.result, false, "the receipt must not nest a result again");
  assert.equal(receipt.result.ok, true);
  assert.equal(receipt.result.answer, "用 CSV");
  // 决定文件路径必须带出。
  assert.equal(typeof receipt.result.file, "string");
  assert.match(receipt.result.file, /decisions\.json$/);
});

test("a_team_run_carries_the_evidence_the_user_needs_to_verify", () => {
  // 用户批准之后最该核对的三项：澄清请求是否真的收到了答案、决定来自哪里、
  // 实际执行了几次许可。它们原先只在项目状态里，快照不给——客户端读
  // `run.team` 恒为 undefined。完整的团队审计仍留在运行状态里，不进契约。
  const withTeam = state({
    runs: {
      run_1: {
        ...state().runs.run_1,
        status: "completed",
        teamEvidence: {
          askToolAnswer: "保留末尾换行",
          userDecisionSource: "cli-user",
          executions: 1,
        },
      },
    },
  });
  const snapshot = assertBackendSnapshot(build({ state: withTeam, view: null }));
  assert.deepEqual(snapshot.run.team, {
    askToolAnswer: "保留末尾换行",
    userDecisionSource: "cli-user",
    executions: 1,
  });
});

test("a_run_without_team_evidence_reports_null_not_a_guess", () => {
  // 单会话与图运行没有团队证据。给 null 而不是省略字段：与 reason /
  // verification 一致，客户端读 null 就知道"没有团队证据"。
  const snapshot = assertBackendSnapshot(build({ view: null }));
  assert.equal(snapshot.run.team, null);
});

test("team_evidence_with_an_empty_answer_is_refused", () => {
  // 空字符串与"没有证据"是两件事：后者应该整体为 null。
  const broken = {
    ...build({ view: null }),
    run: {
      ...build({ view: null }).run,
      team: { askToolAnswer: "", userDecisionSource: "cli-user", executions: 1 },
    },
  };
  assert.throws(
    () => assertBackendSnapshot(broken),
    (error) => error.code === "ERR_REQUIRED_FIELD" && error.path === "run.team.askToolAnswer",
  );
});

test("the_selected_agents_carry_their_launch_arguments", () => {
  // `agent show` 会打印"启动：<executable> <argv>"。快照只给可执行文件路径时，
  // 用户看不出这个入口是以什么模式启动的——`--profile acp` 与
  // `--profile headless` 是两种完全不同的运行模式。
  const snapshot = assertBackendSnapshot(build());
  assert.deepEqual(snapshot.agents.member.argv, []);
  // 空数组是合法的（没有额外参数）；缺字段才是生产者漏了。
  assert.deepEqual(snapshot.agents.lead.argv, []);
});

test("an_agent_ref_without_argv_is_refused", () => {
  const broken = build();
  broken.agents = {
    ...broken.agents,
    member: {
      agentId: "cfg_member",
      product: "Member",
      version: "1.0",
      model: null,
      executable: "member.exe",
    },
  };
  assert.throws(
    () => assertBackendSnapshot(broken),
    (error) => error.code === "ERR_REQUIRED_FIELD" && error.path === "agents.member.argv",
  );
});

test("a_result_only_entry_produces_a_result_only_pane", () => {
  // `command` 传输只产出最终结果与服务端拒绝文本。标成 `structured` 会让
  // 界面显示一个发不出消息的输入框——`capabilitiesFor` 会挡住 send，但把
  // 窗格说成结构化本身就是错的。
  const cliAgent = {
    candidateId: "cand_member",
    product: "Plain CLI",
    executable: "C:\bin\cli.exe",
    argv: [],
    transport: "command",
    version: "1.0.0",
    profile: "default",
    identityHash: "hash_member",
    selectedAt: now(),
    requestedModel: null,
  };
  const snapshot = assertBackendSnapshot(build({ state: state({ agent: cliAgent }) }));
  assert.equal(snapshot.panes[0].source, "result-only");
  // 只读/结果型窗格不该被授予 send 与 approve。
  assert.equal(snapshot.panes[0].capabilities.includes("send"), false);
  assert.equal(snapshot.panes[0].capabilities.includes("approve"), false);
  // 观察与停止仍然可以。
  assert.equal(snapshot.panes[0].capabilities.includes("observe"), true);
});

test("an_acp_entry_produces_a_structured_pane", () => {
  // 反向：双向通道仍然是结构化窗格，别把一切都降成只读。
  const snapshot = assertBackendSnapshot(build());
  assert.equal(snapshot.panes[0].source, "structured");
});

test("verified_evidence_actually_reaches_the_pane_capabilities", () => {
  // 这条钉的是一个曾经整条断掉的链：`authorisationsOf` 从窗格里找 `configId`，
  // 而构造窗格时又要授权，调用方只能传空数组进去 → 永远返回 [] → 每个窗格都
  // 落到"未验证只读"的默认授权。**即使有已验证的能力证据，也永远不会有
  // send / answer / approve。**
  //
  // 授权现在从"这个节点这次用哪个配置"直接推，不再依赖窗格。
  const evidence = (name) => ({
    state: "verified",
    source: "live",
    version: "1.0.0",
    profile: "default",
    checkedAt: now(),
    detail: name,
  });
  const configs = [
    {
      configId: "cfg_cand_member",
      capabilities: {
        "conversation.read": evidence("read"),
        "conversation.send": evidence("send"),
        "conversation.reply": evidence("reply"),
        "permission.native": evidence("permission"),
        cancel: evidence("cancel"),
      },
    },
  ];
  const withEvidence = state({
    // 节点声明一条逐次审批的操作——`approve` 的前提是"确实还有要决定的许可"。
    graphs: {
      tg_1: {
        ...graph,
        nodes: graph.nodes.map((node) =>
          node.id === "impl"
            ? { ...node, approvalOperations: ["edit tests/b-check.txt"] }
            : node,
        ),
      },
    },
    runs: {
      run_1: {
        ...state().runs.run_1,
        pendingRequests: [
          {
            request: {
              projectId: "proj_1",
              runId: "run_1",
              revision: 1,
              nodeId: "impl",
              attemptId: "att_impl_1",
              sessionId: "sess_impl_1",
              kind: "permit",
              connectionEpoch: 1,
              nativeId: "7",
            },
            text: "写文件",
            command: "edit",
          },
        ],
      },
    },
  });
  // 审批项必须存在，`approve` 才该出现（这是契约的规则，不是这次修的）。
  const snapshot = assertBackendSnapshot(
    build({
      state: withEvidence,
      configs,
      // 授权里的 approvalOperations 由 `authorisationsOf` 给空数组，所以这里
      // 只断言 send / answer 与 retry 的链路。
    }),
  );
  const capabilities = snapshot.panes[0].capabilities;
  assert.equal(capabilities.includes("send"), true, "verified send evidence must reach the pane");
  assert.equal(capabilities.includes("answer"), true, "verified reply evidence must reach the pane");
  assert.equal(capabilities.includes("approve"), true, "verified permission evidence must reach the pane");
});

test("attempt_stop_can_be_issued_before_a_view_exists", async () => {
  // 脚本化团队挂起在 awaiting_user 时**不写 view.json**，快照里没有窗格、
  // 节点的 attemptIds 也只是合成编号。而 `attempt.stop` 的路由曾经要求必填
  // `paneId`——客户端无处可取（快照没窗格、RequestRef 不带 paneId），于是
  // "只停止一个成员"这个动作根本发不出去。前端实测卡在这里。
  //
  // 现在 `attempt.stop` 不要求窗格，靠 运行 + 节点 + 尝试 定位；节点的
  // attemptIds 也并入了待决请求引用里的真实编号。
  const pendingRun = state({
    runs: {
      run_1: {
        ...state().runs.run_1,
        status: "awaiting_user",
        pendingRequests: [
          {
            request: {
              projectId: "proj_1",
              runId: "run_1",
              revision: 1,
              nodeId: "impl",
              attemptId: "att_impl_real",
              sessionId: "sess_impl_1",
              kind: "permit",
              connectionEpoch: 1,
              nativeId: "7",
            },
            text: "写文件",
            command: "edit",
          },
        ],
      },
    },
  });
  const snapshotNoView = assertBackendSnapshot(
    build({ state: pendingRun, view: null }),
  );
  // 前提：没有窗格；节点的 attemptIds 里必须有请求引用带来的真实编号。
  assert.deepEqual(snapshotNoView.panes, []);
  const node = snapshotNoView.nodes.find((item) => item.nodeId === "impl");
  assert.ok(
    node.attemptIds.includes("att_impl_real"),
    `node.attemptIds should include the ref's attemptId: ${node.attemptIds.join(",")}`,
  );

  const { BackendService } = await import("../dist/backend/service.js");
  const service = new BackendService({
    root: "D:\w",
    now,
    snapshot: async () => snapshotNoView,
    loadState: async () => pendingRun,
    saveState: async () => {},
  });
  const receipt = await service.submit({
    commandId: "c_stop",
    type: "attempt.stop",
    projectId: "proj_1",
    payload: { runId: "run_1", nodeId: "impl", attemptId: "att_impl_real" },
  });
  // 过校验了（没有 ERR_UNKNOWN_NODE / ERR_PANE_OWNERSHIP）。派发时因为本进程
  // 没有正在跑的控制器而失败，那是预期：这条命令证明的是"能发出去"。
  assert.notEqual(receipt.status, "completed");
  assert.equal(receipt.code, "ERR_DISPATCH_FAILED", `${receipt.code}: ${receipt.detail}`);
  assert.match(receipt.detail, /no running attempt for node impl in run run_1/);
});

test("a_solo_run_pane_takes_its_real_identity_and_owns_its_request", () => {
  // 真实 OpenCode 单会话运行：窗格 id 是 `pane_lead`（不是 `pane_<nodeId>`），
  // 请求引用用真实编号（att_solo / sess_solo）。读模型原先两处都按图运行的
  // 形状来：窗格身份合成 att_<node>_<rev>、请求按 `pane_${nodeId}` 找窗格 →
  // 快照被校验器拒（pendingApprovals ref 与窗格身份不符 / 请求声明 paneId
  // null 却嵌在窗格里）。
  const soloState = state({
    graphs: {
      tg_solo: {
        ...graph,
        graphId: "tg_solo",
        nodes: [graph.nodes[0]],
        edges: [],
      },
    },
    runs: {
      run_solo: {
        ...state().runs.run_1,
        runId: "run_solo",
        graphId: "tg_solo",
        revision: 1,
        status: "awaiting_user",
        pendingRequests: [
          {
            request: {
              projectId: "proj_1",
              runId: "run_solo",
              revision: 1,
              nodeId: "impl",
              attemptId: "att_solo",
              sessionId: "sess_solo",
              kind: "permit",
              connectionEpoch: 1,
              nativeId: "0",
            },
            text: "写 hello.txt",
            command: null,
          },
        ],
      },
    },
  });
  const snapshot = assertBackendSnapshot(
    build({
      state: soloState,
      runId: "run_solo",
      view: view([
        pane({
          id: "pane_lead",
          nodeId: "impl",
          role: "lead",
          status: "awaiting_permission",
        }),
      ]),
    }),
  );
  const onlyPane = snapshot.panes[0];
  assert.equal(onlyPane.paneId, "pane_lead");
  assert.equal(onlyPane.attemptId, "att_solo");
  assert.equal(onlyPane.sessionId, "sess_solo");
  assert.equal(snapshot.requests[0].paneId, "pane_lead");
  assert.equal(snapshot.sessions[0].sessionId, "sess_solo");
});

test("a_lead_node_with_workspace_write_policy_is_not_projected_read_only", () => {
  // single-edit：节点角色是 lead，但确认图里策略是 workspace-write、写范围
  // ["."]、allowFileApproval=true。读模型不能因为角色是 lead 就投成只读，否则
  // 合法的文件操作审批永远拿不到 approve 能力。
  const editNode = {
    ...graph.nodes[0],
    id: "edit",
    role: "lead",
    workspacePolicy: "files",
    permissionProfile: "workspace-write",
    readScopes: ["."],
    writeScopes: ["."],
    approvalOperations: [],
    allowFileApproval: true,
  };
  const withPolicy = state({
    graphs: { tg_edit: { ...graph, graphId: "tg_edit", nodes: [editNode], edges: [] } },
    runs: {
      run_1: {
        ...state().runs.run_1,
        graphId: "tg_edit",
        revision: 1,
        status: "awaiting_user",
        pendingRequests: [
          {
            request: {
              projectId: "proj_1",
              runId: "run_1",
              revision: 1,
              nodeId: "edit",
              attemptId: "att_edit_1",
              sessionId: "sess_edit_1",
              kind: "permit",
              connectionEpoch: 1,
              nativeId: "0",
            },
            text: "C:/workspace/hello.txt",
            command: null,
          },
        ],
      },
    },
  });
  const liveEvidence = {
    configId: "cfg_cand_lead",
    capabilities: {
      "permission.native": {
        state: "verified",
        source: "live",
        version: "1.2.3",
        profile: "default",
        checkedAt: now(),
      },
    },
  };
  const snapshot = assertBackendSnapshot(
    build({
      state: withPolicy,
      runId: "run_1",
      view: view([
        pane({ id: "pane_lead", nodeId: "edit", role: "lead", status: "awaiting_permission" }),
      ]),
      configs: [liveEvidence],
    }),
  );
  const auth = snapshot.authorisations.find((item) => item.nodeId === "edit");
  assert.ok(auth);
  assert.equal(auth.readOnly, false);
  assert.equal(auth.permissionProfile, "workspace-write");
  assert.equal(auth.allowFileApproval, true);
  assert.equal(auth.approvalOperations.length, 0);
  assert.ok(
    snapshot.panes[0].capabilities.includes("approve"),
    "verified permission.native plus allowFileApproval must grant approve",
  );
});
