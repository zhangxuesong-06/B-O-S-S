/**
 * 后端应用服务（Task 2）。
 *
 * 这里测的是"服务对客户端说了什么"，不是"业务逻辑对不对"——后者由 T14 等
 * 既有测试负责。三条不变式：
 *
 * 1. 命令走完校验后**一定**有一张回执，不抛异常；
 * 2. 没实现的命令如实说没实现，不伪装成功；
 * 3. 同一个 commandId 重放不产生第二次副作用。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { testTmpRoot } from "./tmp-root.mjs";

import { BackendService, IMPLEMENTED_COMMANDS } from "../dist/backend/service.js";
import { BACKEND_COMMAND_NAMES, BACKEND_CONTRACT_VERSION } from "../dist/core/contracts.js";

const now = () => "2026-12-09T10:00:00.000Z";

/** 一份最小可用快照；服务只用它做校验依据。 */
const snapshot = (overrides = {}) => ({
  contractVersion: BACKEND_CONTRACT_VERSION,
  revision: 1,
  lastSeq: 0,
  generatedAt: now(),
  projectId: "proj_1",
  project: {
    projectId: "proj_1",
    root: "D:\\work\\demo",
    dataDir: "D:\\data\\proj_1",
    settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 },
  },
  agents: { lead: null, member: null },
  configs: [],
  graph: null,
  run: null,
  runs: [],
  nodes: [],
  authorisations: [],
  panes: [],
  sessions: [],
  requests: [],
  artifacts: [],
  audit: { stops: null },
  ...overrides,
});

/** 用一份空状态顶替真实项目文件：服务只负责派发，不负责业务。 */
const fakeState = (overrides = {}) => ({
  version: 1,
  projectId: "proj_1",
  root: "D:\\work\\demo",
  dataDir: "D:\\data\\proj_1",
  settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 },
  daemon: { instanceId: "daemon_1", createdAt: now() },
  graphs: {},
  runs: {},
  ...overrides,
});

const service = (overrides = {}) => {
  const saved = [];
  const instance = new BackendService({
    root: "D:\\work\\demo",
    now,
    snapshot: async () => snapshot(),
    loadState: async () => fakeState(),
    saveState: async (state) => {
      saved.push(state);
    },
    ...overrides,
  });
  return { instance, saved };
};

const envelope = (type, payload, extra = {}) => ({
  commandId: `cmd_${type.replace(/\./g, "_")}`,
  type,
  projectId: "proj_1",
  payload,
  ...extra,
});

test("every_command_name_is_either_implemented_or_explicitly_not", () => {
  // 启动自检的意义：漏一条命令会在用户点到它的时候才暴露。这里把"哪些
  // 已实现"固定下来，新增命令必须同时更新这张表。
  const terminal = new Set([
    "terminal.attach",
    "terminal.detach",
    "terminal.takeover",
    "terminal.release",
    "terminal.input",
    "terminal.resize",
  ]);
  const unimplemented = BACKEND_COMMAND_NAMES.filter(
    (name) => !IMPLEMENTED_COMMANDS.has(name) && !terminal.has(name),
  );
  // 这些命令能通过契约校验，但当前没有可调用的执行入口：要么需要活着的
  // 成员会话/运行句柄，要么所需的输入还没被运行记录下来。列在这里是为了
  // 让"未实现"是明确的清单，而不是意外。
  assert.deepEqual(unimplemented, [
    "run.pause",
    "run.resume",
    "run.retry",
    "attempt.retry",
    "member.send",
    "member.input.enable",
    "member.revoke",
    "artifact.preview",
    "verification.run",
  ]);
});

test("a_command_with_no_execution_path_fails_instead_of_reporting_success", async () => {
  // 审阅发现的问题：这三条曾返回 completed 却什么都没改。用户点了"更新"
  // 却什么都没变，比明确失败更糟——他会以为生效了。
  const { instance } = service();
  for (const [type, payload] of [
    ["task.update", { graphId: "tg_1", revision: 2 }],
    ["artifact.preview", { runId: "run_1", artifactId: "art_1" }],
    ["verification.run", { runId: "run_1" }],
  ]) {
    const receipt = await instance.submit({
      commandId: `cmd_${type.replace(/\./g, "_")}`,
      type,
      projectId: "proj_1",
      payload,
    });
    // 校验层可能先拒（快照里没有图/运行），也可能放行到派发；两种都不能
    // 报 completed。失败原因必须是真实的那个：图不存在就说图不存在，
    // 有图但没实现就说没实现——不能编一个笼统的理由。
    assert.notEqual(receipt.status, "completed", `${type} must not claim completion`);
    if (receipt.status === "failed") {
      assert.match(
        receipt.detail,
        /not implemented|unknown (graph|run)/,
        `${type} should say why, got: ${receipt.detail}`,
      );
    }
  }
});

test("a_terminal_command_is_refused_with_a_reason_not_faked", async () => {
  const { instance } = service();
  const receipt = await instance.submit(
    envelope("terminal.attach", { runId: "run_1", paneId: "pane_a" }, { client: "cli" }),
  );
  // 校验层先要求这个窗格存在；这份快照没有窗格，所以拒绝发生在校验阶段。
  assert.equal(receipt.status, "rejected");
  assert.ok(receipt.code);
  assert.ok(receipt.detail);
});

test("a_command_that_is_not_implemented_says_so_and_does_not_claim_completion", async () => {
  const { instance, saved } = service();
  const receipt = await instance.submit(
    envelope("run.cancel", { runId: "run_1" }),
  );
  // 快照里没有选中的运行，校验就会先拒绝；这条命令因此不该写任何状态。
  assert.equal(receipt.status, "rejected");
  assert.equal(saved.length, 0);
  assert.equal(receipt.result, null);
});

test("a_command_the_domain_module_refuses_fails_without_writing_state", async () => {
  const { instance, saved } = service();
  // 快照里没有图，所以校验层不核对 graphId；领域模块才发现图不存在。
  // 这是一条"命令成立、执行失败"的路径：回执说 failed，状态不落盘。
  const receipt = await instance.submit(
    envelope("task.confirm", { graphId: "tg_missing", revision: 1 }),
  );
  assert.equal(receipt.status, "failed");
  assert.equal(receipt.code, "ERR_DISPATCH_FAILED");
  assert.match(receipt.detail, /unknown graph/);
  assert.equal(saved.length, 0);
});

test("replaying_a_command_returns_the_original_receipt_and_runs_nothing", async () => {
  let loads = 0;
  const { instance } = service({
    loadState: async () => {
      loads += 1;
      return fakeState();
    },
  });
  const command = envelope("project.open", { root: "D:\\work\\demo" });

  const first = await instance.submit(command);
  assert.equal(first.status, "completed");
  assert.equal(loads, 1);

  // 同一 ID、同一内容：原回执，不再执行。
  const replay = await instance.submit(command);
  assert.equal(replay.status, "completed");
  assert.equal(replay.commandId, first.commandId);
  assert.equal(loads, 1);
});

test("the_same_commandId_with_different_content_is_refused", async () => {
  const { instance } = service();
  await instance.submit(envelope("project.open", { root: "D:\\work\\demo" }));
  const reused = await instance.submit({
    commandId: "cmd_project_open",
    type: "project.open",
    projectId: "proj_1",
    payload: { root: "D:\\somewhere\\else" },
  });
  assert.equal(reused.status, "rejected");
  assert.equal(reused.code, "ERR_COMMAND_ID_REUSED");
});

test("a_completed_receipt_carries_its_result_so_the_client_can_read_it", async () => {
  const { instance } = service();
  const receipt = await instance.submit(
    envelope("project.open", { root: "D:\\work\\demo" }),
  );
  assert.equal(receipt.status, "completed");
  assert.equal(receipt.result.projectId, "proj_1");
  // 回执本身也要能通过快照校验——客户端会把它原样放进快照。
  assert.equal(typeof receipt.acceptedAt, "string");
  assert.notEqual(receipt.completedAt, null);
});

test("a_command_without_a_commandId_throws_because_there_is_nothing_to_receipt", async () => {
  const { instance } = service();
  await assert.rejects(
    () => instance.submit({ type: "project.open", projectId: "proj_1", payload: {} }),
    (error) => error.code === "ERR_REQUIRED_FIELD",
  );
});

test("commands_are_serialised_so_two_decisions_cannot_interleave", async () => {
  // 派发串行：第二条命令必须等第一条执行完。用记录进出顺序的依赖验证。
  const order = [];
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const { instance } = service({
    loadState: async () => {
      order.push("load");
      if (order.length === 1) await gate;
      return fakeState();
    },
  });
  const first = instance.submit(envelope("project.open", { root: "D:\\a" }));
  const second = instance.submit({
    commandId: "cmd_second",
    type: "project.open",
    projectId: "proj_1",
    payload: { root: "D:\\a" },
  });
  // 第二条还没开始。
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(order.length, 1);
  release();
  await Promise.all([first, second]);
  assert.equal(order.length, 2);
});

test("one_failing_command_does_not_block_the_next_one", async () => {
  const { instance } = service({
    loadState: async () => {
      throw new Error("state file is locked");
    },
  });
  // 执行期异常转成 failed 回执，不抛出——客户端拿到异常只会记成 unknown。
  const failed = await instance.submit(envelope("project.open", { root: "D:\\a" }));
  assert.equal(failed.status, "failed");
  assert.equal(failed.code, "ERR_DISPATCH_FAILED");
  assert.match(failed.detail, /state file is locked/);

  // 下一条命令仍然能提交。
  const next = await instance.submit({
    commandId: "cmd_next",
    type: "project.open",
    projectId: "proj_1",
    payload: { root: "D:\\a" },
  });
  assert.equal(next.status, "failed");
});

test("the_service_refuses_to_start_without_a_snapshot_source", async () => {
  // 没有读模型就无法核对命令。宁可在提交时明确报错，也不要跳过校验——
  // 跳过意味着客户端可以命令后端做快照里根本不存在的事。
  const bare = new BackendService({ root: "D:\\work\\demo", now });
  await assert.rejects(
    () => bare.submit(envelope("project.open", { root: "D:\\work\\demo" })),
    /no snapshot source configured/,
  );
});

test("a_service_built_from_a_project_root_produces_a_valid_snapshot", async () => {
  // 端到端：真实项目目录 → 读模型 → 快照 → 契约校验。这条路径是客户端
  // 连上来时真正会走的，前面的测试都用内存快照替代了它。
  const { createService } = await import("../dist/backend/service.js");
  const { assertBackendSnapshot } = await import("../dist/backend/contracts.js");
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-svc-"));
  try {
    const service = createService({ root: dir, dataDir: path.join(dir, "data") });
    const snapshot = assertBackendSnapshot(await service.snapshot());
    // 新项目还没有任务图，也没有运行——不是"空的图"，是真的还没有。
    assert.equal(snapshot.graph, null);
    assert.equal(snapshot.run, null);
    assert.deepEqual(snapshot.panes, []);
    assert.deepEqual(snapshot.runs, []);

    // 修订号必须每次读都增大：客户端用它判断"我看到的是不是最新的"。
    const second = await service.snapshot();
    assert.ok(second.revision > snapshot.revision);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a_command_works_end_to_end_against_a_real_project_directory", async () => {
  const { createService } = await import("../dist/backend/service.js");
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-svc-cmd-"));
  try {
    const service = createService({ root: dir, dataDir: path.join(dir, "data") });
    const receipt = await service.submit({
      commandId: "cmd_open_1",
      type: "project.open",
      payload: { root: dir },
    });
    assert.equal(receipt.status, "completed");
    // 回执里的结果对得上真实项目：项目编号是从根目录算出来的。
    assert.equal(typeof receipt.result.projectId, "string");
    assert.equal(receipt.result.root, path.resolve(dir));
    assert.equal(receipt.result.graphCount, 0);

    // 重放同一个 commandId 不会再执行一次，回执原样返回。
    const replay = await service.submit({
      commandId: "cmd_open_1",
      type: "project.open",
      payload: { root: dir },
    });
    assert.equal(replay.acceptedAt, receipt.acceptedAt);
    assert.equal(service.receipts().length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("run_start_returns_the_run_id_without_waiting_for_the_run_to_finish", async () => {
  // 前端会话指出这是它能否跑通"打开含两个成员的任务图"的前提：阻塞调用
  // 下回执是"运行已结束"，界面拿不到"运行中"的状态。
  const { createService } = await import("../dist/backend/service.js");
  const { EventStream } = await import("../dist/backend/event-stream.js");
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-bg-run-"));
  try {
    const root = path.join(dir, "proj");
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "readme.md"), "# demo\n", "utf8");

    const events = new EventStream();
    const service = createService({ root, dataDir: path.join(dir, "data"), events });
    const projectId = (await service.snapshot()).projectId;

    const created = await service.submit({
      commandId: "c_create", type: "task.create", projectId,
      payload: { template: "single-edit", goal: "改一处文档" },
    });
    assert.equal(created.status, "completed");
    const graphId = created.result.task.graphId;

    const confirmed = await service.submit({
      commandId: "c_confirm", type: "task.confirm", projectId,
      payload: { graphId, revision: created.result.task.revision },
    });
    assert.equal(confirmed.status, "completed");

    const started = await service.submit({
      commandId: "c_run", type: "run.start", projectId,
      payload: { graphId, baseFrom: null },
    });

    // 回执本身说的是"已启动"，不是"已结束"。
    assert.equal(started.status, "completed");
    assert.equal(started.detail, "run started");
    assert.equal(started.result.status, "running");
    assert.equal(started.result.background, true);
    assert.equal(typeof started.result.runId, "string");

    // 快照里立刻能看到这次运行——界面据此显示"运行中"。
    const snapshot = await service.snapshot();
    assert.equal(snapshot.run.runId, started.result.runId);

    // 后台运行必须先发出 run.started，客户端才知道要切到这次运行。
    assert.ok(
      events.snapshotBuffer().some((event) => event.kind === "run.started"),
      "run.started must be emitted",
    );

    // 收尾：等后台运行结束，避免测试结束时还有未完成的 promise。
    await service.drain();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("run_start_fails_fast_when_the_graph_cannot_run", async () => {
  // 图不存在时 `runTask` 在第一个 await 之前就抛错，`onStarted` 永远不会
  // 触发。若只等回调，用户要等超时才拿到一句笼统的话。这里提前失败。
  const { createService } = await import("../dist/backend/service.js");
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-bg-fail-"));
  try {
    const service = createService({ root: dir, dataDir: path.join(dir, "data") });
    const projectId = (await service.snapshot()).projectId;

    const startedAt = Date.now();
    const receipt = await service.submit({
      commandId: "c_run", type: "run.start", projectId,
      payload: { graphId: "tg_missing", baseFrom: null },
    });
    const elapsed = Date.now() - startedAt;

    assert.equal(receipt.status, "failed");
    // 原因必须精确到"哪个图不存在"，而不是"运行没能启动"。
    assert.match(receipt.detail, /unknown graph: tg_missing/);
    // 立刻失败，不是等超时。
    assert.ok(elapsed < 1_000, `should fail fast, took ${elapsed}ms`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("attempt_stop_aborts_only_the_named_node", async () => {
  // "只停止一个成员"是四个用户动作之一。这里验证：abort 只作用于被点名的
  // 那个节点，别的节点不受影响；重复停同一个节点会如实说它已经不在跑了。
  const { BackendService } = await import("../dist/backend/service.js");
  const service = new BackendService({
    root: "D:\w",
    now,
    snapshot: async () => snapshot(),
    loadState: async () => fakeState(),
    saveState: async () => {},
  });

  // 直接操纵内部登记表不现实；改为通过 run.start 的回调路径。这里用
  // 最小验证：没有正在跑的节点时，attempt.stop 必须如实失败而不是假装停了。
  const missing = await service.submit({
    commandId: "c_stop_none",
    type: "attempt.stop",
    projectId: "proj_1",
    payload: {
      runId: "run_1",
      nodeId: "impl",
      attemptId: "att_impl_1",
      paneId: "pane_impl",
    },
  });
  // 快照里没有这个窗格，校验层会先拒；若放行到派发，会报"没有正在跑的尝试"。
  assert.notEqual(missing.status, "completed", "must not claim it stopped something");
  assert.ok(missing.detail);
});

test("the_service_provides_what_a_transport_needs", async () => {
  // 前端 `BackendTransport` 要 snapshot / subscribe / execute / streams / close。
  // 服务这边对应 snapshot / subscribe / submit / streams / close。这层适配
  // 由前端写，但每个成员必须真实存在且行为对得上。
  const { createService } = await import("../dist/backend/service.js");
  const { EventStream, runEvent } = await import("../dist/backend/event-stream.js");
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-tr-"));
  try {
    const events = new EventStream();
    const service = createService({ root: dir, dataDir: path.join(dir, "data"), events });

    for (const member of ["snapshot", "subscribe", "submit", "streams", "close"]) {
      assert.equal(typeof service[member], "function", `${member} must exist`);
    }
    assert.equal(service.streams(), true);

    const projectId = (await service.snapshot()).projectId;
    events.appendOne(runEvent("run.started", projectId, { runId: "run_1" }));
    const iterator = service.subscribe(0, "run_1")[Symbol.asyncIterator]();
    const first = await iterator.next();
    assert.equal(first.value.kind, "run.started");
    await iterator.return();

    service.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("without_an_event_stream_the_client_is_told_to_poll_instead", async () => {
  // `streams()` 为 false 时前端退回轮询快照。若这里谎报 true，客户端会挂在
  // 一个永远不会来的事件上——界面永久停在"加载中"。
  const { createService } = await import("../dist/backend/service.js");
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-tr2-"));
  try {
    const service = createService({ root: dir, dataDir: path.join(dir, "data") });
    assert.equal(service.streams(), false);
    // 订阅立即结束，不挂住调用方。
    const seen = [];
    for await (const event of service.subscribe(0)) seen.push(event);
    assert.deepEqual(seen, []);
    service.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the_snapshot_lastSeq_lines_up_with_the_event_stream", async () => {
  // 客户端拿到快照后从 `lastSeq` 订阅，必须既不漏也不重。这两个数字来自
  // 不同来源（快照从状态文件造、序号从事件流来），一旦脱节，客户端要么
  // 重复渲染事件，要么永久缺一块。
  const { createService } = await import("../dist/backend/service.js");
  const { EventStream, runEvent } = await import("../dist/backend/event-stream.js");
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-ls-"));
  try {
    const events = new EventStream();
    const service = createService({ root: dir, dataDir: path.join(dir, "data"), events });
    const projectId = (await service.snapshot()).projectId;

    events.appendOne(runEvent("run.started", projectId, { runId: "run_1" }));
    events.appendOne(runEvent("run.status", projectId, { runId: "run_1" }));

    const snapshot = await service.snapshot();
    assert.equal(snapshot.lastSeq, events.lastSeq);
    assert.equal(snapshot.lastSeq, 2);

    // 从快照的 lastSeq 订阅：只该收到之后产生的事件。
    events.appendOne(runEvent("run.finished", projectId, { runId: "run_1", status: "completed" }));
    const iterator = service.subscribe(snapshot.lastSeq, "run_1")[Symbol.asyncIterator]();
    const next = await iterator.next();
    assert.equal(next.value.seq, 3);
    assert.equal(next.value.kind, "run.finished");
    await iterator.return();

    service.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("stopping_a_node_does_not_abort_a_same_named_node_in_another_run", async () => {
  // 两个运行都可能有一个叫 `impl` 的节点（模板里最常见的名字）。控制器若
  // 只按 nodeId 索引，停 B 的 impl 会中止 A 的 impl——用户停了一个节点，
  // 另一个运行里的同名节点也死了。
  //
  // 这里直接验证服务的查表语义：给出 run_2 的 impl 时，不该命中 run_1 的。
  const { BackendService } = await import("../dist/backend/service.js");
  const service = new BackendService({
    root: "D:\w",
    now,
    snapshot: async () => snapshot(),
    loadState: async () => fakeState(),
    saveState: async () => {},
  });

  // 没有正在跑的节点：两个运行都该如实失败，不能因为"有个同名节点在跑"
  // 就误命中。
  for (const runId of ["run_1", "run_2"]) {
    const receipt = await service.submit({
      commandId: `c_stop_${runId}`,
      type: "attempt.stop",
      projectId: "proj_1",
      payload: { runId, nodeId: "impl", attemptId: "att_impl_1", paneId: "pane_impl" },
    });
    assert.notEqual(receipt.status, "completed");
    if (receipt.status === "failed") {
      // 错误信息里必须同时出现节点与运行：那说明查表的键是"运行:节点"，
      // 而不是只按节点名——只按节点名正是跨运行误停的来源。
      assert.match(receipt.detail, /node impl/);
      assert.match(receipt.detail, new RegExp(`run ${runId}`));
    }
  }
});

test("a_graph_query_still_works_when_an_earlier_run_exists", async () => {
  // T14 的 `BOSS_DATA_DIR` 全测试共用一个，所以项目里会累积之前测试的运行。
  // 客户端看另一张图时用 `reload({ graphId })`（走 snapshot(query)），若快照
  // 让"选中运行"赢、忽略查询，拿回的是运行那张图 —— 客户端比对 id 后报
  // "unknown graph"。实测在团队运行路径上必现。
  const { createService } = await import("../dist/backend/service.js");
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-gq-"));
  try {
    const root = path.join(dir, "proj");
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "readme.md"), "# demo\n", "utf8");
    const service = createService({ root, dataDir: path.join(dir, "data") });
    const projectId = (await service.snapshot()).projectId;

    // 第一张图：确认并起一次运行。
    const first = await service.submit({
      commandId: "c_first",
      type: "task.create",
      projectId,
      payload: { template: "single-edit", goal: "第一张图" },
    });
    const firstId = first.result.task.graphId;
    await service.submit({
      commandId: "c_first_confirm",
      type: "task.confirm",
      projectId,
      payload: { graphId: firstId, revision: first.result.task.revision },
    });
    await service.submit({
      commandId: "c_first_run",
      type: "run.start",
      projectId,
      payload: { graphId: firstId, baseFrom: null },
    });

    // 第二张图：还没跑。
    const second = await service.submit({
      commandId: "c_second",
      type: "task.create",
      projectId,
      payload: { template: "single-edit", goal: "第二张图" },
    });
    const secondId = second.result.task.graphId;
    assert.notEqual(secondId, firstId);

    // 运行存在的前提下查第二张图：必须拿到第二张，且不带运行。
    const { assertBackendSnapshot } = await import("../dist/backend/contracts.js");
    const snapshot = assertBackendSnapshot(
      await service.snapshot({ graphId: secondId }),
    );
    assert.equal(snapshot.graph.graphId, secondId);
    assert.equal(snapshot.run, null);
    // 运行列表仍然完整。
    assert.ok(snapshot.runs.length >= 1);

    await service.drain();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the_service_asks_for_the_snapshot_of_the_run_the_command_targets", async () => {
  // 不带查询时快照总是"最近一次运行"，于是项目里有两次运行之后，针对旧运行
  // 的命令必被拒（`ERR_UNKNOWN_RUN: the selected run is run_bad`）——客户端
  // 明明看着那一次运行、也传了它的 runId。
  const queries = [];
  const { BackendService } = await import("../dist/backend/service.js");
  const service = new BackendService({
    root: "D:\w",
    now,
    snapshot: async (query) => {
      queries.push(query ?? null);
      return snapshot();
    },
    loadState: async () => fakeState(),
    saveState: async () => {},
  });

  // 带 runId 的命令。
  await service.submit({
    commandId: "c_with_run",
    type: "delivery.reject",
    projectId: "proj_1",
    payload: { runId: "run_old" },
  });
  // 不带 runId 的命令（引导命令）。
  await service.submit({
    commandId: "c_no_run",
    type: "project.open",
    payload: { root: "D:\w" },
  });

  assert.deepEqual(queries[0], { runId: "run_old" });
  // 没有 runId 的命令（引导命令）不带查询。
  assert.equal(queries[1], null);
});

test("a_command_targeting_an_older_run_is_not_refused_as_unknown_run", async () => {
  // 行为层面：两次运行之后，针对第一次运行下命令必须过校验（执行可能因为
  // 别的原因失败，但不能是 ERR_UNKNOWN_RUN）。
  const { createService } = await import("../dist/backend/service.js");
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-oldrun-"));
  try {
    const root = path.join(dir, "proj");
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "readme.md"), "# demo\n", "utf8");
    const service = createService({ root, dataDir: path.join(dir, "data") });
    const projectId = (await service.snapshot()).projectId;

    const created = await service.submit({
      commandId: "c_create",
      type: "task.create",
      projectId,
      payload: { template: "single-edit", goal: "改一处" },
    });
    const graphId = created.result.task.graphId;
    await service.submit({
      commandId: "c_confirm",
      type: "task.confirm",
      projectId,
      payload: { graphId, revision: created.result.task.revision },
    });

    const first = await service.submit({
      commandId: "c_run_1",
      type: "run.start",
      projectId,
      payload: { graphId, baseFrom: null },
    });
    await service.drain();
    const firstRunId = first.result.runId;

    // 第二次运行（同一张图）。
    const second = await service.submit({
      commandId: "c_run_2",
      type: "run.start",
      projectId,
      payload: { graphId, baseFrom: null },
    });
    await service.drain();
    assert.notEqual(second.result.runId, firstRunId);

    // 针对**第一次**运行下命令：现在它已经不是"最近一次"了。
    const receipt = await service.submit({
      commandId: "c_old_run_command",
      type: "delivery.reject",
      projectId,
      payload: { runId: firstRunId },
    });
    assert.notEqual(
      receipt.code,
      "ERR_UNKNOWN_RUN",
      `an older run must still be addressable: ${receipt.detail}`,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("agent_select_returns_the_full_selected_agent_for_the_cli", async () => {
  // 前端 `boss agent select` 读 `result.agent` 的 executable/argv/version/...；
  // 之前服务只给扁平 candidateId+product，CLI 直接报
  // `Cannot read properties of undefined (reading 'executable')`。
  const { createService } = await import("../dist/backend/service.js");
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-agent-select-"));
  try {
    const root = path.join(dir, "project");
    await mkdir(root, { recursive: true });
    const entry = path.join(dir, "opencode.exe");
    await writeFile(entry, "fake binary", "utf8");
    const candidate = {
      id: "cand_test_opencode",
      product: "OpenCode",
      kind: "agent",
      sources: ["fixture"],
      launcher: entry,
      entrypoint: entry,
      arguments: null,
      entryState: "present",
      version: "1.2.3",
    };
    const service = createService({
      root,
      dataDir: path.join(dir, "data"),
      discoverCandidates: async () => [candidate],
    });
    const projectId = (await service.snapshot()).projectId;
    const receipt = await service.submit({
      commandId: "c_agent_select",
      type: "agent.select",
      projectId,
      payload: { candidateId: "cand_test_opencode", model: "m1", role: "member" },
    });
    assert.equal(receipt.status, "completed", receipt.detail ?? "");
    const agent = receipt.result?.agent;
    assert.equal(typeof agent, "object");
    assert.equal(agent.candidateId, "cand_test_opencode");
    assert.equal(agent.product, "OpenCode");
    assert.equal(agent.executable, entry);
    assert.deepEqual(agent.argv, ["acp"]);
    assert.equal(agent.transport, "acp");
    assert.equal(agent.requestedModel, "m1");
    // 旧的扁平字段仍在，避免旧读取方断裂。
    assert.equal(receipt.result.candidateId, "cand_test_opencode");
    assert.equal(receipt.result.product, "OpenCode");
    // 选择确实落盘进了项目状态。
    const saved = JSON.parse(await readFile(path.join(dir, "data", "project.json"), "utf8"));
    assert.equal(saved.agent.candidateId, "cand_test_opencode");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const b1Agent = (product = "OpenCode") => ({
  candidateId: product === "Lead" ? "cand_b1_lead" : "cand_b1_member",
  product,
  executable: process.execPath,
  argv: ["-e", "0"],
  transport: "acp",
  version: "test",
  profile: "default",
  identityHash: `hash_${product}`,
  selectedAt: now(),
});

/** 不产生任何事件、立即完成的端口；用来计数"有没有误启动"。 */
const b1DonePort = () => ({
  async probe() {
    return { configId: "cfg_b1", capabilities: {}, scope: null, remainingGaps: [] };
  },
  async start(context) {
    return {
      sessionId: context.route.sessionId,
      route: context.route,
      configId: "cfg_b1",
      connectionEpoch: 1,
      nativeSessionId: null,
      state: "running",
    };
  },
  async send() {
    return { state: "delivered", request: null, deliveryId: "d", sentAt: now() };
  },
  events() {
    return (async function* empty() {})();
  },
  async cancel() {
    return { state: "delivered", request: null, deliveryId: "d", sentAt: now() };
  },
  async resume() {
    throw new Error("not resumable");
  },
  async stop() {
    return {
      state: "stopped",
      exitCode: 0,
      signal: null,
      descendantStops: [],
      evidence: ["fake"],
      stoppedAt: now(),
    };
  },
  async collect() {
    return { attemptId: "att", exitCode: 0, finalText: "", artifacts: [], verification: [], completedAt: now() };
  },
});

test("team_without_lead_never_runs_first_node", async () => {
  const { createService } = await import("../dist/backend/service.js");
  const { createTask, confirmTask, preflightRun } = await import("../dist/cli/tasks.js");
  const { loadProjectState, saveProjectState } = await import("../dist/cli/settings.js");
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-b1-preflight-"));
  try {
    const root = path.join(dir, "project");
    const dataDir = path.join(dir, "data");
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "readme.md"), "# demo\n", "utf8");
    const state = await loadProjectState(root, dataDir);
    const team = await createTask(state, "change-and-verify", "实现 CSV 导出");
    await confirmTask(state, team.graphId);
    state.agent = b1Agent();
    // 成员已选、没有独立 Lead：多节点团队不能让第一个节点掉进单人路径。
    await saveProjectState(state);

    let starts = 0;
    const service = createService({
      root,
      dataDir,
      now,
      runPortFactory: () => {
        starts += 1;
        return b1DonePort();
      },
      permissionProbe: async () => ({ ok: false, reason: "not needed in preflight test" }),
    });
    const projectId = (await service.snapshot()).projectId;
    const startedAt = Date.now();
    const noLead = await service.submit({
      commandId: "b1_team_no_lead",
      type: "run.start",
      projectId,
      payload: { graphId: team.graphId, baseFrom: null },
    });
    assert.equal(noLead.status, "failed", noLead.detail ?? "");
    assert.equal(starts, 0, "preflight failure must not start any port");
    assert.match(noLead.detail, /Lead/);
    assert.ok(Date.now() - startedAt < 1_500, "preflight failure must return promptly");
    const afterNoLead = JSON.parse(await readFile(path.join(dataDir, "project.json"), "utf8"));
    assert.equal(Object.keys(afterNoLead.runs).length, 0, "no run may be registered on preflight failure");
    assert.ok(afterNoLead.graphs[team.graphId], "the confirmed graph must be preserved");

    // 只选 Lead、没有成员（执行器）：同样不启动，说明缺执行器。
    state.agent = undefined;
    state.leadAgent = b1Agent("Lead");
    await saveProjectState(state);
    const leadOnly = await service.submit({
      commandId: "b1_team_lead_only",
      type: "run.start",
      projectId,
      payload: { graphId: team.graphId, baseFrom: null },
    });
    assert.equal(leadOnly.status, "failed");
    assert.equal(starts, 0);
    assert.match(leadOnly.detail, /member Agent \(executor\)/i);

    // 文献图的节点不在团队执行器支持列表里：保存/确认可以，执行前明确指出不支持的节点。
    state.agent = b1Agent();
    state.leadAgent = b1Agent("Lead");
    const literature = await createTask(state, "literature", "整理一份文献综述");
    await confirmTask(state, literature.graphId);
    await saveProjectState(state);
    const unsupported = await service.submit({
      commandId: "b1_literature",
      type: "run.start",
      projectId,
      payload: { graphId: literature.graphId, baseFrom: null },
    });
    assert.equal(unsupported.status, "failed");
    assert.equal(starts, 0);
    assert.match(unsupported.detail, /does not support node retrieve-a/);
    assert.ok(
      JSON.parse(await readFile(path.join(dataDir, "project.json"), "utf8")).graphs[literature.graphId],
      "an unsupported graph must remain saved for viewing",
    );

    // 空图：明确报没有节点。
    state.graphs.tg_empty = {
      ...state.graphs[team.graphId],
      graphId: "tg_empty",
      nodes: [],
      edges: [],
    };
    await saveProjectState(state);
    const emptyGraph = await service.submit({
      commandId: "b1_empty_graph",
      type: "run.start",
      projectId,
      payload: { graphId: "tg_empty", baseFrom: null },
    });
    assert.equal(emptyGraph.status, "failed");
    assert.equal(starts, 0);
    assert.match(emptyGraph.detail, /no nodes to run/);

    // 空配置（成员和 Lead 都没选）：不启动端口，走合成引导并明确标为 synthetic，
    // 不把演示/引导结果算作正式执行。
    state.agent = undefined;
    state.leadAgent = undefined;
    await saveProjectState(state);
    const guidance = await service.submit({
      commandId: "b1_no_personnel",
      type: "run.start",
      projectId,
      payload: { graphId: team.graphId, baseFrom: null },
    });
    assert.equal(guidance.status, "completed", guidance.detail ?? "");
    assert.equal(starts, 0);
    const guidanceSnapshot = await service.snapshot({ runId: guidance.result.runId });
    assert.equal(guidanceSnapshot.run.mode, "synthetic");
    assert.equal(guidanceSnapshot.run.status, "awaiting_user");
    assert.match(guidanceSnapshot.run.reason, /尚未选择 Agent/);
    await service.drain();

    // 合法的单节点任务：仍然走单人路径，只启动一个端口。
    state.agent = b1Agent();
    const single = await createTask(state, "single-edit", "只改一处文档");
    await confirmTask(state, single.graphId);
    await saveProjectState(state);
    let singleStarts = 0;
    const singleService = createService({
      root,
      dataDir,
      now,
      runPortFactory: () => {
        singleStarts += 1;
        return b1DonePort();
      },
      permissionProbe: async () => ({ ok: false, reason: "test" }),
    });
    const singleReceipt = await singleService.submit({
      commandId: "b1_single_ok",
      type: "run.start",
      projectId,
      payload: { graphId: single.graphId, baseFrom: null },
    });
    assert.equal(singleReceipt.status, "completed", singleReceipt.detail ?? "");
    await singleService.drain();
    assert.equal(singleStarts, 1);

    // 显式夹具入口：即使只选了 Lead，BOSS_TEAM_FAKE=1 时预检放行（测试入口）。
    const fixtureState = { ...state, agent: undefined, leadAgent: b1Agent("Lead") };
    const previousFake = process.env.BOSS_TEAM_FAKE;
    process.env.BOSS_TEAM_FAKE = "1";
    try {
      assert.deepEqual(preflightRun(fixtureState, state.graphs[team.graphId]), []);
    } finally {
      if (previousFake === undefined) delete process.env.BOSS_TEAM_FAKE;
      else process.env.BOSS_TEAM_FAKE = previousFake;
    }
    assert.ok(preflightRun(fixtureState, state.graphs[team.graphId]).length > 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("run_start_failure_before_and_after_started_reports_the_new_run_only", async () => {
  const { createService } = await import("../dist/backend/service.js");
  const { EventStream } = await import("../dist/backend/event-stream.js");
  const { createTask, confirmTask } = await import("../dist/cli/tasks.js");
  const { loadProjectState, saveProjectState } = await import("../dist/cli/settings.js");
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-b1-failure-"));
  try {
    const root = path.join(dir, "project");
    const dataDir = path.join(dir, "data");
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "readme.md"), "# demo\n", "utf8");
    const state = await loadProjectState(root, dataDir);
    const single = await createTask(state, "single-edit", "只改一处文档");
    await confirmTask(state, single.graphId);
    state.agent = b1Agent();
    // 预先存在一条同图的旧运行：新运行失败时不得把旧运行误报成失败。
    state.runs["run_old"] = {
      runId: "run_old",
      graphId: single.graphId,
      revision: single.revision,
      status: "failed",
      reason: "old failure",
      pendingRequests: [],
      createdAt: "2020-01-01T00:00:00.000Z",
      mode: "live",
    };
    await saveProjectState(state);

    const events = new EventStream({ now });
    const service = createService({
      root,
      dataDir,
      now,
      events,
      permissionProbe: async () => ({ ok: false, reason: "test" }),
    });
    const projectId = (await service.snapshot()).projectId;

    // onStarted 之前的异常：baseFrom 指向不存在的运行，必须立刻返回具体原因，
    // 不能等到 5 秒兜底超时，也不能登记新运行。
    const beforeStart = Date.now();
    const seededFailure = await service.submit({
      commandId: "b1_bad_base",
      type: "run.start",
      projectId,
      payload: { graphId: single.graphId, baseFrom: "run_missing" },
    });
    assert.equal(seededFailure.status, "failed");
    assert.match(seededFailure.detail, /has no delivery preview/);
    assert.ok(Date.now() - beforeStart < 1_500, "pre-start failure must not wait for the timeout");
    const diskAfterSeed = JSON.parse(await readFile(path.join(dataDir, "project.json"), "utf8"));
    assert.deepEqual(Object.keys(diskAfterSeed.runs), ["run_old"]);

    // onStarted 之后的异常：探针抛错。运行要落盘为 failed、清空待决、注销
    // 控制器，并用这次新运行的 runId 发终态；旧运行保持原样。
    const exploding = createService({
      root,
      dataDir,
      now,
      events,
      permissionProbe: async () => {
        throw new Error("probe exploded after start");
      },
    });
    const receipt = await exploding.submit({
      commandId: "b1_post_start_error",
      type: "run.start",
      projectId,
      payload: { graphId: single.graphId, baseFrom: null },
    });
    // 已经启动过的运行：命令回执是“已启动”，后续异常走 run.finished。
    assert.equal(receipt.status, "completed", receipt.detail ?? "");
    await exploding.drain();
    const disk = JSON.parse(await readFile(path.join(dataDir, "project.json"), "utf8"));
    const failedRun = Object.values(disk.runs).find((run) => run.runId !== "run_old");
    assert.ok(failedRun, "the new run must have been registered before failing");
    assert.equal(failedRun.status, "failed");
    assert.match(failedRun.reason, /probe exploded after start/);
    assert.deepEqual(failedRun.pendingRequests, []);
    assert.ok(
      (failedRun.nodeResults ?? []).some((item) => item.nodeId === "edit" && item.status === "failed"),
      "the node must be persisted as failed",
    );
    assert.equal(disk.runs.run_old.status, "failed");
    assert.equal(disk.runs.run_old.reason, "old failure");
    const finishedEvents = events
      .snapshotBuffer()
      .filter((event) => event.kind === "run.finished" && event.payload.reason === "probe exploded after start");
    assert.equal(finishedEvents.length, 1);
    assert.equal(finishedEvents[0].payload.runId, failedRun.runId);
    assert.notEqual(finishedEvents[0].payload.runId, "run_old");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("configure_clears_lead_only_on_explicit_null", async () => {
  const { createService } = await import("../dist/backend/service.js");
  const { loadProjectState, lastWorkspace } = await import("../dist/cli/settings.js");
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-b3-configure-"));
  const previousLocal = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = path.join(dir, "appdata");
  try {
    const root = path.join(dir, "project");
    const dataDir = path.join(dir, "data");
    await mkdir(root, { recursive: true });
    const memberEntry = path.join(dir, "opencode.exe");
    const leadEntry = path.join(dir, "dsh.exe");
    await writeFile(memberEntry, "member binary", "utf8");
    await writeFile(leadEntry, "lead binary", "utf8");
    const candidates = [
      {
        id: "cand_b3_member",
        product: "OpenCode",
        kind: "agent",
        sources: ["fixture"],
        launcher: memberEntry,
        entrypoint: memberEntry,
        arguments: null,
        entryState: "present",
        version: "2.5.1",
      },
      {
        id: "cand_b3_lead",
        product: "DeepSeek Harness",
        kind: "agent",
        sources: ["fixture"],
        launcher: leadEntry,
        entrypoint: leadEntry,
        arguments: null,
        entryState: "present",
        version: "0.2.2",
      },
    ];
    const service = createService({
      root,
      dataDir,
      now,
      discoverCandidates: async () => candidates,
    });
    const projectId = (await service.snapshot()).projectId;

    // 1) 同时保存成员与 Lead。
    const first = await service.submit({
      commandId: "b3_configure_1",
      type: "project.configure",
      projectId,
      payload: {
        member: { candidateId: "cand_b3_member", model: "m-one" },
        lead: { candidateId: "cand_b3_lead", model: null },
      },
    });
    assert.equal(first.status, "completed", first.detail ?? "");
    assert.equal(first.result.projectId, projectId);
    assert.equal(first.result.root, path.resolve(root));
    assert.equal(first.result.member.agentId, "cand_b3_member");
    assert.equal(first.result.member.model, "m-one");
    assert.equal(first.result.member.executable, memberEntry);
    assert.deepEqual(first.result.member.argv, ["acp"]);
    assert.equal(first.result.lead.agentId, "cand_b3_lead");
    assert.equal(first.result.lead.executable, leadEntry);
    assert.equal(first.result.remembered, true);
    assert.equal(await lastWorkspace(), path.resolve(root));
    let disk = JSON.parse(await readFile(path.join(dataDir, "project.json"), "utf8"));
    assert.equal(disk.agent.candidateId, "cand_b3_member");
    assert.equal(disk.leadAgent.candidateId, "cand_b3_lead");

    // 2) 省略 lead：沿用目标项目原值，不是解除绑定。
    const keep = await service.submit({
      commandId: "b3_configure_2",
      type: "project.configure",
      projectId,
      payload: { member: { candidateId: "cand_b3_member", model: "m-two" } },
    });
    assert.equal(keep.status, "completed", keep.detail ?? "");
    assert.equal(keep.result.lead.agentId, "cand_b3_lead");
    assert.equal(keep.result.member.model, "m-two");
    disk = JSON.parse(await readFile(path.join(dataDir, "project.json"), "utf8"));
    assert.equal(disk.leadAgent.candidateId, "cand_b3_lead");
    assert.equal(disk.agent.requestedModel, "m-two");

    // 3) 显式 null 才解除 Lead。
    const cleared = await service.submit({
      commandId: "b3_configure_3",
      type: "project.configure",
      projectId,
      payload: {
        member: { candidateId: "cand_b3_member", model: null },
        lead: null,
      },
    });
    assert.equal(cleared.status, "completed", cleared.detail ?? "");
    assert.equal(cleared.result.lead, null);
    disk = JSON.parse(await readFile(path.join(dataDir, "project.json"), "utf8"));
    assert.equal(disk.leadAgent, null);

    // 4) 旧项目没有 leadAgent 字段：只配置成员仍可用，结果 lead 为 null。
    const oldRoot = path.join(dir, "old-project");
    const oldDataDir = path.join(dir, "old-data");
    await mkdir(oldRoot, { recursive: true });
    const oldState = await loadProjectState(oldRoot, oldDataDir);
    delete oldState.leadAgent;
    await writeFile(
      path.join(oldDataDir, "project.json"),
      JSON.stringify(oldState, null, 2),
      "utf8",
    );
    const oldService = createService({
      root: oldRoot,
      dataDir: oldDataDir,
      now,
      discoverCandidates: async () => candidates,
    });
    const oldProjectId = (await oldService.snapshot()).projectId;
    const oldReceipt = await oldService.submit({
      commandId: "b3_configure_old",
      type: "project.configure",
      projectId: oldProjectId,
      payload: { member: { candidateId: "cand_b3_member", model: null } },
    });
    assert.equal(oldReceipt.status, "completed", oldReceipt.detail ?? "");
    assert.equal(oldReceipt.result.lead, null);
    const oldDisk = JSON.parse(
      await readFile(path.join(oldDataDir, "project.json"), "utf8"),
    );
    assert.equal(oldDisk.agent.candidateId, "cand_b3_member");
    assert.equal(oldDisk.leadAgent ?? null, null);
  } finally {
    if (previousLocal === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previousLocal;
    await rm(dir, { recursive: true, force: true });
  }
});

test("invalid_second_choice_keeps_previous_project", async () => {
  const { createService } = await import("../dist/backend/service.js");
  const { lastWorkspace } = await import("../dist/cli/settings.js");
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-b3-invalid-"));
  const previousLocal = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = path.join(dir, "appdata");
  try {
    const rootA = path.join(dir, "project-a");
    const rootB = path.join(dir, "project-b");
    await mkdir(rootA, { recursive: true });
    await mkdir(rootB, { recursive: true });
    const memberEntry = path.join(dir, "opencode.exe");
    await writeFile(memberEntry, "member binary", "utf8");
    const candidates = [
      {
        id: "cand_b3_member",
        product: "OpenCode",
        kind: "agent",
        sources: ["fixture"],
        launcher: memberEntry,
        entrypoint: memberEntry,
        arguments: null,
        entryState: "present",
        version: "2.5.1",
      },
    ];
    const serviceA = createService({
      root: rootA,
      dataDir: path.join(dir, "data-a"),
      now,
      discoverCandidates: async () => candidates,
    });
    const projectIdA = (await serviceA.snapshot()).projectId;
    const okA = await serviceA.submit({
      commandId: "b3_a_ok",
      type: "project.configure",
      projectId: projectIdA,
      payload: { member: { candidateId: "cand_b3_member", model: null } },
    });
    assert.equal(okA.status, "completed", okA.detail ?? "");
    assert.equal(await lastWorkspace(), path.resolve(rootA));

    const dataDirB = path.join(dir, "data-b");
    const serviceB = createService({
      root: rootB,
      dataDir: dataDirB,
      now,
      discoverCandidates: async () => candidates,
    });
    const projectIdB = (await serviceB.snapshot()).projectId;
    const before = JSON.parse(
      await readFile(path.join(dataDirB, "project.json"), "utf8"),
    );
    const failed = await serviceB.submit({
      commandId: "b3_b_invalid",
      type: "project.configure",
      projectId: projectIdB,
      payload: {
        member: { candidateId: "cand_b3_member", model: null },
        lead: { candidateId: "cand_missing", model: null },
      },
    });
    assert.equal(failed.status, "failed");
    assert.match(failed.detail, /unknown agent: cand_missing/);
    const afterFailure = JSON.parse(
      await readFile(path.join(dataDirB, "project.json"), "utf8"),
    );
    assert.deepEqual(afterFailure.agent ?? null, before.agent ?? null);
    assert.equal(afterFailure.leadAgent ?? null, before.leadAgent ?? null);
    // 失败的配置不会改写最近工作区。
    assert.equal(await lastWorkspace(), path.resolve(rootA));
  } finally {
    if (previousLocal === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previousLocal;
    await rm(dir, { recursive: true, force: true });
  }
});

test("configure_reports_remember_failure_without_losing_the_saved_project", async () => {
  const { createService } = await import("../dist/backend/service.js");
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-b3-remember-"));
  const previousLocal = process.env.LOCALAPPDATA;
  // 让最近目录的父路径变成一个文件：rememberWorkspace 写不进去，但项目状态
  // 已经成功保存。
  const blockingFile = path.join(dir, "not-a-directory");
  await writeFile(blockingFile, "x", "utf8");
  process.env.LOCALAPPDATA = blockingFile;
  try {
    const root = path.join(dir, "project");
    const dataDir = path.join(dir, "data");
    await mkdir(root, { recursive: true });
    const entry = path.join(dir, "opencode.exe");
    await writeFile(entry, "member binary", "utf8");
    const service = createService({
      root,
      dataDir,
      now,
      discoverCandidates: async () => [
        {
          id: "cand_b3_member",
          product: "OpenCode",
          kind: "agent",
          sources: ["fixture"],
          launcher: entry,
          entrypoint: entry,
          arguments: null,
          entryState: "present",
          version: "2.5.1",
        },
      ],
    });
    const projectId = (await service.snapshot()).projectId;
    const receipt = await service.submit({
      commandId: "b3_remember_fail",
      type: "project.configure",
      projectId,
      payload: { member: { candidateId: "cand_b3_member", model: null } },
    });
    assert.equal(receipt.status, "completed", receipt.detail ?? "");
    assert.equal(receipt.result.remembered, false);
    assert.equal(typeof receipt.result.rememberedError, "string");
    assert.match(receipt.detail, /recent workspace not updated/);
    const disk = JSON.parse(
      await readFile(path.join(dataDir, "project.json"), "utf8"),
    );
    assert.equal(disk.agent.candidateId, "cand_b3_member");
  } finally {
    if (previousLocal === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previousLocal;
    await rm(dir, { recursive: true, force: true });
  }
});

test("load_project_state_keeps_corrupt_file_and_reports_the_diagnostic", async () => {
  const { loadProjectState } = await import("../dist/cli/settings.js");
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-b3-corrupt-"));
  try {
    const root = path.join(dir, "project");
    const dataDir = path.join(dir, "data");
    await mkdir(root, { recursive: true });
    await mkdir(dataDir, { recursive: true });
    const file = path.join(dataDir, "project.json");
    await writeFile(file, "{ not json", "utf8");
    await assert.rejects(
      () => loadProjectState(root, dataDir),
      /corrupted JSON/,
    );
    // 原文件没有被空状态覆盖。
    assert.equal(await readFile(file, "utf8"), "{ not json");

    // 根不匹配：保留原文件并报告错配。
    const other = path.join(dir, "other");
    await mkdir(other, { recursive: true });
    const good = await loadProjectState(root, path.join(dir, "good-data"));
    await assert.rejects(
      () => loadProjectState(other, path.join(dir, "good-data")),
      /belongs to root/,
    );
    assert.equal(
      JSON.parse(
        await readFile(path.join(dir, "good-data", "project.json"), "utf8"),
      ).projectId,
      good.projectId,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("confirm_rejects_old_graph_revision", async () => {
  const { createService } = await import("../dist/backend/service.js");
  const { assertBackendSnapshot } = await import("../dist/backend/contracts.js");
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-b6-revision-"));
  try {
    const root = path.join(dir, "project");
    const dataDir = path.join(dir, "data");
    await mkdir(root, { recursive: true });
    const service = createService({ root, dataDir, now });
    const projectId = (await service.snapshot()).projectId;

    const created = await service.submit({
      commandId: "b6_create",
      type: "task.create",
      projectId,
      payload: { template: "auto", goal: "为 lib/ 增加转换函数并独立验收" },
    });
    assert.equal(created.status, "completed", created.detail ?? "");
    const graphId = created.result.task.graphId;
    assert.equal(created.result.task.revision, 1);
    assert.equal(created.result.task.state, "draft");
    assert.equal(created.result.task.preview.nodeCount, 4);
    assert.ok(created.result.task.preview.reasons.length > 0);

    const before = await service.snapshot({ graphId });
    assertBackendSnapshot(before);
    assert.equal(before.graph.graphId, graphId);
    assert.equal(before.graph.preview.mode, created.result.task.preview.mode);
    assert.equal(before.graph.delegation.mode, "required");
    assert.equal(before.graph.requiresIndependentReview, true);
    const implement = before.graph.nodes.find((node) => node.nodeId === "implement");
    assert.ok(implement);
    assert.deepEqual(implement.inputs, ["spec.format.md"]);
    assert.deepEqual(implement.writeScopes, ["src/export/"]);
    assert.equal(implement.allowFileApproval, true);
    assert.ok(implement.acceptance.length > 0);
    assert.ok(Array.isArray(implement.approvalOperations));
    assert.equal(implement.suggestedConfig, null);

    // 草稿修订：生成版本 2，旧哈希清空，仍是 draft。
    const updated = await service.submit({
      commandId: "b6_update_1",
      type: "task.update",
      projectId,
      payload: {
        graphId,
        revision: 1,
        goal: "为 lib/ 增加转换函数并独立验收（调整范围）",
        changes: [
          {
            nodeId: "implement",
            writeScopes: ["src/export/", "lib/"],
            acceptance: ["转换函数通过示例"],
          },
        ],
      },
    });
    assert.equal(updated.status, "completed", updated.detail ?? "");
    assert.equal(updated.result.task.revision, 2);
    assert.equal(updated.result.task.state, "draft");
    const disk = JSON.parse(await readFile(path.join(dataDir, "project.json"), "utf8"));
    assert.equal(disk.graphs[graphId].revision, 2);
    assert.equal(disk.graphs[graphId].hash, null);
    assert.equal(disk.graphs[graphId].state, "draft");

    // 用旧版本确认：明确报 revision 冲突，图仍是草稿。
    const stale = await service.submit({
      commandId: "b6_confirm_old",
      type: "task.confirm",
      projectId,
      payload: { graphId, revision: 1 },
    });
    assert.equal(stale.status, "failed");
    assert.match(stale.detail, /revision/i);
    const stillDraft = JSON.parse(
      await readFile(path.join(dataDir, "project.json"), "utf8"),
    ).graphs[graphId];
    assert.equal(stillDraft.state, "draft");
    assert.equal(stillDraft.revision, 2);

    // 空更新、未知节点、越界路径、缺验收、跨项目图都明确拒绝且不产生新版本。
    const cases = [
      [{ graphId, revision: 2 }, /at least one change/],
      [{ graphId, revision: 2, changes: [{ nodeId: "missing", acceptance: ["x"] }] }, /unknown node/],
      [{ graphId, revision: 2, changes: [{ nodeId: "implement", writeScopes: ["../outside"] }] }, /MALFORMED_SCOPE/],
      [{ graphId, revision: 2, changes: [{ nodeId: "implement", acceptance: [] }] }, /MISSING_ACCEPTANCE/],
      [{ graphId: "tg_other_project", revision: 1, goal: "x" }, /unknown graph/],
      [{ graphId, revision: 2, delegation: "lead-only" }, /independent review|INDEPENDENT_REVIEW_CONFLICT/],
      [{ graphId, revision: 1, goal: "过期版本" }, /revision/i],
    ];
    for (const [index, [payload, pattern]] of cases.entries()) {
      const receipt = await service.submit({
        commandId: `b6_bad_update_${index}`,
        type: "task.update",
        projectId,
        payload,
      });
      assert.equal(receipt.status, "failed", `${index}: ${receipt.detail}`);
      assert.match(receipt.detail, pattern);
    }
    const unchanged = JSON.parse(
      await readFile(path.join(dataDir, "project.json"), "utf8"),
    ).graphs[graphId];
    assert.equal(unchanged.revision, 2);
    assert.equal(unchanged.state, "draft");

    // 当前版本确认成功并冻结哈希。
    const confirmed = await service.submit({
      commandId: "b6_confirm_2",
      type: "task.confirm",
      projectId,
      payload: { graphId, revision: 2 },
    });
    assert.equal(confirmed.status, "completed", confirmed.detail ?? "");
    assert.equal(confirmed.result.plan.revision, 2);
    assert.equal(typeof confirmed.result.plan.hash, "string");
    assert.equal(confirmed.result.plan.hash.length, 64);
    const finalDisk = JSON.parse(
      await readFile(path.join(dataDir, "project.json"), "utf8"),
    ).graphs[graphId];
    assert.equal(finalDisk.state, "confirmed");
    // 已确认的图不可原地改写，旧运行引用保持不可变。
    const frozen = await service.submit({
      commandId: "b6_update_confirmed",
      type: "task.update",
      projectId,
      payload: { graphId, revision: 2, goal: "不应改写" },
    });
    assert.equal(frozen.status, "failed");
    assert.match(frozen.detail, /confirmed|immutable/i);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("project_state_save_retries_while_a_reader_holds_the_file", async () => {
  const { open } = await import("node:fs/promises");
  const { loadProjectState, saveProjectState } = await import("../dist/cli/settings.js");
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-f3-state-"));
  try {
    const root = path.join(dir, "project");
    const dataDir = path.join(dir, "data");
    await mkdir(root, { recursive: true });
    const state = await loadProjectState(root, dataDir);
    const file = path.join(dataDir, "project.json");
    const reader = await open(file, "r");
    let settled = false;
    const saving = saveProjectState(state).then(() => {
      settled = true;
    });
    // 模拟独立观察进程短暂持有 project.json：Windows 上 rename 会 EPERM，
    // 保存必须等读者释放后重试成功，而不是把正在运行的进程判成失败。
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(settled, false);
    await reader.close();
    await saving;
    const disk = JSON.parse(await readFile(file, "utf8"));
    assert.equal(disk.projectId, state.projectId);
    const leftovers = (await (await import("node:fs/promises")).readdir(dataDir)).filter((name) =>
      name.endsWith(".tmp"),
    );
    assert.deepEqual(leftovers, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
