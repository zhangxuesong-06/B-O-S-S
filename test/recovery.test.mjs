/**
 * 持久化与重启对账（Task 9）。
 *
 * 两条真实缺陷：
 * 1. 命令账本只在内存里——重启后同一个 commandId 重发会被当成新命令再执行一次。
 * 2. "运行中"写在 project.json 里，跑它的进程却只在内存中——进程被杀死后
 *    快照仍然说"还在跑"，它的待决请求也仍然看起来可以批准。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { mkdtemp, mkdir, rm } from "node:fs/promises";
import path from "node:path";

import { testTmpRoot } from "./tmp-root.mjs";
import { createService } from "../dist/backend/service.js";
import { ReceiptStore } from "../dist/backend/receipt-store.js";
import { processAlive, reconcileRuns } from "../dist/backend/recovery.js";
import { loadProjectState, saveProjectState } from "../dist/cli/settings.js";

const now = () => "2026-12-15T10:00:00.000Z";

/** 一个确定已经退出的进程编号（从 3000000 往上找第一个不存在的）。 */
const deadPid = () => {
  let pid = 3_000_000;
  while (processAlive(pid)) pid += 1;
  return pid;
};

const tempProject = async (label) => {
  const dir = await mkdtemp(path.join(testTmpRoot(), `boss-recovery-${label}-`));
  const root = path.join(dir, "proj");
  await mkdir(root, { recursive: true });
  return { dir, root, dataDir: path.join(dir, "data") };
};

/** 造一个已确认图的项目，返回 graphId。 */
const confirmedGraph = async ({ root, dataDir }) => {
  const service = createService({ root, dataDir, now });
  try {
    const snapshot = await service.snapshot();
    const created = await service.submit({
      commandId: "c_create",
      type: "task.create",
      projectId: snapshot.projectId,
      payload: { template: "single-edit", goal: "改一处" },
    });
    assert.equal(created.status, "completed");
    const graphId = created.result.task.graphId;
    const confirmed = await service.submit({
      commandId: "c_confirm",
      type: "task.confirm",
      projectId: snapshot.projectId,
      payload: { graphId, revision: created.result.task.revision },
    });
    assert.equal(confirmed.status, "completed");
    return graphId;
  } finally {
    service.close();
  }
};

/* ---------- 命令回执持久化 ---------- */

test("a_replayed_commandId_survives_a_restart_without_executing_twice", async () => {
  const { dir, root, dataDir } = await tempProject("replay");
  try {
    const first = createService({ root, dataDir, now });
    const snapshot = await first.snapshot();
    const raw = {
      commandId: "c_create_1",
      type: "task.create",
      projectId: snapshot.projectId,
      payload: { template: "single-edit", goal: "改一处" },
    };
    const created = await first.submit(raw);
    assert.equal(created.status, "completed");
    const graphId = created.result.task.graphId;
    first.close();

    // 重启：新服务、同一 dataDir。同一个 commandId + 同样内容 → 原回执。
    const second = createService({ root, dataDir, now });
    const replay = await second.submit(raw);
    assert.equal(replay.status, "completed");
    assert.equal(replay.result.task.graphId, graphId);
    assert.equal(replay.acceptedAt, created.acceptedAt);
    assert.equal(replay.completedAt, created.completedAt);

    // graphCount 仍是 1——确实没有执行第二次。
    const opened = await second.submit({
      commandId: "c_open_1",
      type: "project.open",
      payload: { root },
    });
    assert.equal(opened.status, "completed");
    assert.equal(opened.result.graphCount, 1);

    // 同一 commandId 换内容 → 指纹也恢复了，仍按 ERR_COMMAND_ID_REUSED 拒绝。
    const reused = await second.submit({
      ...raw,
      payload: { template: "single-edit", goal: "另一件事" },
    });
    assert.equal(reused.status, "rejected");
    assert.equal(reused.code, "ERR_COMMAND_ID_REUSED");
    second.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an_accepted_receipt_left_by_a_dead_process_replays_as_interrupted", async () => {
  const { dir, root, dataDir } = await tempProject("interrupted");
  try {
    const first = createService({ root, dataDir, now });
    const snapshot = await first.snapshot();
    const raw = {
      commandId: "c_ghost",
      type: "task.create",
      projectId: snapshot.projectId,
      payload: { template: "single-edit", goal: "改一处" },
    };
    const done = await first.submit(raw);
    assert.equal(done.status, "completed");
    first.close();

    // 模拟派发中途崩掉：把已落盘的回执改回 accepted、属主是一个死进程。
    const store = new ReceiptStore(dataDir);
    const entry = store.load().find((item) => item.receipt.commandId === "c_ghost");
    assert.ok(entry, "the receipt must have been persisted");
    store.save(
      { ...entry.receipt, status: "accepted", completedAt: null, detail: null, code: null, result: null },
      entry.fingerprint ?? undefined,
      deadPid(),
    );

    const second = createService({ root, dataDir, now });
    const restored = second.receipts().find((item) => item.commandId === "c_ghost");
    assert.equal(restored.status, "failed");
    assert.equal(restored.code, "ERR_RECEIPT_INTERRUPTED");
    assert.match(restored.detail, /exited before this command finished/);

    // 重放同一 commandId：拿到中断回执，不再执行（图还是只有一个）。
    const replay = await second.submit(raw);
    assert.equal(replay.status, "failed");
    assert.equal(replay.code, "ERR_RECEIPT_INTERRUPTED");
    const opened = await second.submit({
      commandId: "c_open",
      type: "project.open",
      payload: { root },
    });
    assert.equal(opened.result.graphCount, 1);
    second.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an_accepted_receipt_owned_by_a_live_process_is_left_alone", async () => {
  const { dir, root, dataDir } = await tempProject("alive");
  try {
    const first = createService({ root, dataDir, now });
    const snapshot = await first.snapshot();
    const raw = {
      commandId: "c_live",
      type: "task.create",
      projectId: snapshot.projectId,
      payload: { template: "single-edit", goal: "改一处" },
    };
    await first.submit(raw);
    first.close();

    // 父进程（测试运行器）还活着：把 accepted 回执的属主指给它。
    assert.equal(processAlive(process.ppid), true, "the test runner must be alive");
    const store = new ReceiptStore(dataDir);
    const entry = store.load().find((item) => item.receipt.commandId === "c_live");
    store.save(
      { ...entry.receipt, status: "accepted", completedAt: null, detail: null, code: null, result: null },
      entry.fingerprint ?? undefined,
      process.ppid,
    );

    const second = createService({ root, dataDir, now });
    const restored = second.receipts().find((item) => item.commandId === "c_live");
    assert.equal(restored.status, "accepted", "a live owner's in-flight receipt must not be marked interrupted");
    assert.equal(restored.code, null);
    second.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/* ---------- 重启对账 ---------- */

const stateWith = (run) => ({
  version: 1,
  projectId: "proj_1",
  root: "/w",
  dataDir: "/d",
  settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 },
  daemon: { instanceId: "d1", createdAt: now() },
  graphs: {},
  runs: { [run.runId]: run },
});

const pendingRequest = {
  request: {
    projectId: "proj_1",
    runId: "run_1",
    revision: 1,
    nodeId: "edit",
    attemptId: "att_1",
    sessionId: "sess_1",
    kind: "permit",
    connectionEpoch: 1,
    nativeId: "7",
  },
  text: "写文件",
  command: "edit",
};

test("a_running_run_whose_owner_process_is_gone_is_marked_interrupted", () => {
  const state = stateWith({
    runId: "run_1",
    graphId: "g1",
    revision: 1,
    status: "running",
    pendingRequests: [pendingRequest],
    createdAt: now(),
    mode: "live",
    ownerPid: 4242,
  });
  const result = reconcileRuns(state, {
    now: "2026-12-15T10:01:00.000Z",
    selfPid: 1,
    isAlive: () => false,
  });
  assert.equal(result.changed, true);
  assert.equal(result.interrupted.length, 1);
  const run = state.runs.run_1;
  assert.equal(run.status, "failed");
  assert.match(run.reason, /pid 4242/);
  assert.match(run.reason, /interrupted/);
  // 待决请求随属主一起失效：没有人会来取它的决定。
  assert.equal(run.pendingRequests.length, 0);
  assert.equal(run.recovery.expiredRequests, 1);
  assert.equal(run.recovery.previousStatus, "running");
});

test("a_running_run_whose_owner_is_alive_is_left_alone", () => {
  const state = stateWith({
    runId: "run_1",
    graphId: "g1",
    revision: 1,
    status: "awaiting_user",
    pendingRequests: [pendingRequest],
    createdAt: now(),
    mode: "live",
    ownerPid: 4242,
  });
  const result = reconcileRuns(state, {
    now: "2026-12-15T10:01:00.000Z",
    selfPid: 1,
    isAlive: (pid) => pid === 4242,
  });
  assert.equal(result.changed, false);
  const run = state.runs.run_1;
  assert.equal(run.status, "awaiting_user");
  assert.equal(run.pendingRequests.length, 1);
  assert.equal(run.recovery, undefined);
});

test("a_synthetic_awaiting_user_run_is_never_reconciled", () => {
  // 未选 Agent 时的合成运行停在 awaiting_user 是它的终态（提示下一步），
  // 从来没有进程在跑它——不能把它标成中断。
  const state = stateWith({
    runId: "run_1",
    graphId: "g1",
    revision: 1,
    status: "awaiting_user",
    pendingRequests: [pendingRequest],
    createdAt: now(),
    mode: "synthetic",
  });
  const result = reconcileRuns(state, {
    now: "2026-12-15T10:01:00.000Z",
    selfPid: 1,
    isAlive: () => false,
  });
  assert.equal(result.changed, false);
  assert.equal(state.runs.run_1.status, "awaiting_user");
});

test("the_snapshot_reconciles_a_stale_run_and_writes_it_back", async () => {
  const { dir, root, dataDir } = await tempProject("snapshot");
  try {
    const graphId = await confirmedGraph({ root, dataDir });
    const state = await loadProjectState(root, dataDir);
    state.runs.run_dead = {
      runId: "run_dead",
      graphId,
      revision: 1,
      status: "running",
      pendingRequests: [],
      createdAt: "2026-12-15T09:00:00.000Z",
      mode: "live",
      ownerPid: deadPid(),
    };
    await saveProjectState(state);

    const service = createService({ root, dataDir, now });
    const snapshot = await service.snapshot();
    assert.equal(snapshot.run?.runId, "run_dead");
    assert.equal(snapshot.run.status, "failed");
    assert.match(snapshot.run.reason, /interrupted/);
    service.close();

    // 写回盘上：另一个服务不用再对账也读到同一个结论。
    const persisted = await loadProjectState(root, dataDir);
    assert.equal(persisted.runs.run_dead.status, "failed");
    assert.equal(persisted.runs.run_dead.recovery.expiredRequests, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a_run_owned_by_this_process_is_not_reconciled", async () => {
  // 同一进程里的后台运行（run.start 之后马上取快照）不能被当成陈旧运行标死。
  const { dir, root, dataDir } = await tempProject("self");
  try {
    const graphId = await confirmedGraph({ root, dataDir });
    const state = await loadProjectState(root, dataDir);
    state.runs.run_live = {
      runId: "run_live",
      graphId,
      revision: 1,
      status: "running",
      pendingRequests: [],
      createdAt: "2026-12-15T09:00:00.000Z",
      mode: "live",
      ownerPid: process.pid,
    };
    await saveProjectState(state);

    const service = createService({ root, dataDir, now });
    const snapshot = await service.snapshot();
    assert.equal(snapshot.run?.runId, "run_live");
    assert.equal(snapshot.run.status, "running");
    service.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
