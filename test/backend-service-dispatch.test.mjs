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

import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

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
    "task.update",
    "run.pause",
    "run.resume",
    "run.cancel",
    "run.retry",
    "attempt.stop",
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
