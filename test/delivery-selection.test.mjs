/**
 * 交付选择的三种形态（2026-12-09）。
 *
 * 契约与校验器都写明三种形态不得折叠：
 *   省略 selectedPaths → 交付全部就绪文件
 *   非空列表           → 只交付所列文件
 *   显式空数组         → 一个文件都不交付
 *
 * `deliverRun` 曾用 `selectedPaths.length > 0` 判断，把显式空数组折叠成
 * "全部就绪"，于是用户明确的不选择变成了全量写回。
 */

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { deliverRun } from "../dist/cli/tasks.js";
import { previewSoloChanges } from "../dist/workspace/solo-delivery.js";

const settings = {
  filePolicy: "auto",
  delegation: "auto",
  memberInput: false,
  concurrency: 2,
};

/**
 * 一个"两个就绪文件"的项目：project 是用户目录，work 是成员产物。
 * 每次调用都新建，避免测试之间互相影响。
 */
async function preparedRun(tag) {
  const root = await mkdtemp(path.join(os.tmpdir(), `boss-delivery-${tag}-`));
  const project = path.join(root, "project");
  const base = path.join(root, "base");
  const work = path.join(root, "work");
  for (const dir of [project, base, work]) await mkdir(dir, { recursive: true });

  for (const name of ["a.txt", "b.txt"]) {
    await writeFile(path.join(project, name), `old-${name}\n`, "utf8");
    await writeFile(path.join(base, name), `old-${name}\n`, "utf8");
    await writeFile(path.join(work, name), `new-${name}\n`, "utf8");
  }

  const preview = await previewSoloChanges({ baseRoot: base, workspace: work, userRoot: project });
  const previewFile = path.join(root, "preview.json");
  await writeFile(previewFile, JSON.stringify(preview), "utf8");

  const dataDir = path.join(root, "data");
  await mkdir(dataDir, { recursive: true });
  const state = {
    version: 1,
    projectId: `proj_${tag}`,
    root: project,
    dataDir,
    settings,
    daemon: { instanceId: "d", createdAt: new Date().toISOString() },
    graphs: {},
    runs: {
      run_ready: {
        runId: "run_ready",
        graphId: "g",
        revision: 1,
        status: "completed",
        pendingRequests: [],
        createdAt: new Date().toISOString(),
        fenceEvidence: ["fence:test"],
        delivery: { previewPath: previewFile, pending: 2, deletions: 0, status: "pending" },
      },
    },
  };
  return { root, project, state, preview };
}

const read = (file) => readFile(file, "utf8");

test("an_omitted_selection_writes_every_ready_file", async () => {
  const { project, state } = await preparedRun("omitted");
  const result = await deliverRun(state, "run_ready", { decision: "approve" });
  assert.equal(result.delivery.status, "applied");
  assert.equal(await read(path.join(project, "a.txt")), "new-a.txt\n");
  assert.equal(await read(path.join(project, "b.txt")), "new-b.txt\n");
});

test("a_named_selection_writes_only_that_file", async () => {
  const { project, state } = await preparedRun("named");
  const result = await deliverRun(state, "run_ready", {
    decision: "approve",
    selectedPaths: ["a.txt"],
  });
  assert.equal(result.delivery.status, "applied");
  assert.equal(await read(path.join(project, "a.txt")), "new-a.txt\n");
  // 没选中的文件保持原样。
  assert.equal(await read(path.join(project, "b.txt")), "old-b.txt\n");
  assert.deepEqual(
    result.operations.map((op) => path.relative(project, op.path)),
    ["a.txt"],
  );
});

test("an_explicit_empty_selection_writes_nothing", async () => {
  const { project, state } = await preparedRun("empty");
  const result = await deliverRun(state, "run_ready", {
    decision: "approve",
    selectedPaths: [],
  });
  // 零写入：用户明确什么都没选，就一个文件都不交付。
  assert.equal(await read(path.join(project, "a.txt")), "old-a.txt\n");
  assert.equal(await read(path.join(project, "b.txt")), "old-b.txt\n");
  assert.deepEqual(result.operations, []);
});

test("an_explicit_empty_selection_is_not_reported_as_applied", async () => {
  // 状态也不得声称"已按批准写回"：那会让用户以为文件已更新。
  const { state } = await preparedRun("empty-status");
  const result = await deliverRun(state, "run_ready", {
    decision: "approve",
    selectedPaths: [],
  });
  assert.equal(result.operations.length, 0);
  assert.notEqual(result.delivery.status, "applied");
});

test("the_service_receipt_carries_the_operation_list_not_just_a_count", async () => {
  // 客户端要按 `status` 逐条打印 applied / conflict；T14 也用
  // `operations.filter(op => op.status === "applied")` 区分真正写进去的文件
  // 与冲突项。压成计数两个都做不了。
  const { project, state } = await preparedRun("receipt");
  const { BackendService } = await import("../dist/backend/service.js");
  const { buildSnapshot } = await import("../dist/backend/read-model.js");

  const snapshot = buildSnapshot({
    state,
    runId: "run_ready",
    view: null,
    configs: [],
    now: () => new Date().toISOString(),
  });

  const service = new BackendService({
    root: project,
    loadState: async () => state,
    saveState: async () => {},
    snapshot: async () => snapshot,
  });

  const receipt = await service.submit({
    commandId: "c_deliver",
    type: "delivery.approve",
    projectId: state.projectId,
    payload: { runId: "run_ready", selectedPaths: ["a.txt"] },
  });

  assert.equal(receipt.status, "completed", `${receipt.code} ${receipt.detail}`);
  // 明细是数组，且带 path 与 status。
  assert.ok(Array.isArray(receipt.result.operations), "operations must be a list");
  assert.deepEqual(
    receipt.result.operations.map((op) => ({
      path: path.relative(project, op.path),
      status: op.status,
    })),
    [{ path: "a.txt", status: "applied" }],
  );
  // 计数与明细一致。
  assert.equal(receipt.result.applied, 1);
  assert.equal(receipt.result.conflicted, 0);
  assert.equal(receipt.result.status, "applied");
});

test("changed_target_detected_before_apply", async () => {
  const { project, state } = await preparedRun("changed-target");
  const changedPath = path.join(project, "a.txt");
  await writeFile(changedPath, "user edit before apply\n", "utf8");
  const blocked = await deliverRun(state, "run_ready", { decision: "approve" });
  assert.equal(blocked.operations.length, 0);
  assert.equal(await read(changedPath), "user edit before apply\n");
  // 整组预检失败：另一个就绪文件也不能先写一半。
  assert.equal(await read(path.join(project, "b.txt")), "old-b.txt\n");
  assert.equal(blocked.delivery.status, "conflict");
});

test("restart_repeats_delivery_receipt_without_second_write", async () => {
  const { project, state } = await preparedRun("restart-delivery");
  const { saveProjectState } = await import("../dist/cli/settings.js");
  const { createService } = await import("../dist/backend/service.js");
  await saveProjectState(state);
  const target = path.join(project, "a.txt");
  const service1 = createService({ root: project, dataDir: state.dataDir });
  const first = await service1.submit({
    commandId: "b8_deliver_once",
    type: "delivery.approve",
    projectId: state.projectId,
    payload: { runId: "run_ready", selectedPaths: ["a.txt"] },
  });
  assert.equal(first.status, "completed", first.detail ?? "");
  assert.equal(first.result.status, "applied");
  assert.equal(await read(target), "new-a.txt\n");
  service1.close();
  await service1.drain();

  const service2 = createService({ root: project, dataDir: state.dataDir });
  const replay = await service2.submit({
    commandId: "b8_deliver_once",
    type: "delivery.approve",
    projectId: state.projectId,
    payload: { runId: "run_ready", selectedPaths: ["a.txt"] },
  });
  assert.equal(replay.status, "completed", replay.detail ?? "");
  assert.deepEqual(replay.result, first.result);
  assert.equal(await read(target), "new-a.txt\n");
  assert.equal(await read(path.join(project, "b.txt")), "old-b.txt\n");
  service2.close();
  await service2.drain();
});
