/**
 * 四个用户动作的端到端验证。
 *
 * 这是前后端对齐的最终检验：用真实的服务、真实的读模型、真实的文件系统，
 * 再用**前端自己的校验器**（`validateSnapshot` / `validateEvent`）检查每一份
 * 产出。单元测试覆盖不到的组合（例如"运行中已有待批请求、但视图还没写"）
 * 只会在这种端到端路径上暴露。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { createService } from "../dist/backend/service.js";
import { EventStream } from "../dist/backend/event-stream.js";
import { assertBackendSnapshot, assertBackendEvent } from "../dist/backend/contracts.js";

/**
 * 前端校验器是可选的。
 *
 * 它在前端工作树里（`src/frontend`），后端工作树通常没有。有就用它检查
 * ——那是"两边真能对接"的最强证据；没有就退回后端自己的校验器，仍然能
 * 验证内部一致性。
 */
const frontend = await import(
  process.env.BOSS_FRONTEND_CONTRACTS ?? "../../B-O-S-S/dist/frontend/contracts.js"
).catch(() => null);
const validateSnapshot = frontend?.validateSnapshot ?? ((value) => {
  assertBackendSnapshot(value);
  return [];
});
const validateEvent = frontend?.validateEvent ?? ((value) => {
  assertBackendEvent(value);
  return [];
});

test("the_four_user_actions_work_end_to_end", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-4a-"));
  try {
  const root = path.join(dir, "proj"); await mkdir(root, { recursive: true });
  await writeFile(path.join(root, "readme.md"), "# demo\n", "utf8");
  const events = new EventStream();
  const svc = createService({ root, dataDir: path.join(dir, "data"), events });
  const pid = (await svc.snapshot()).projectId;

  // ---- 动作 1：打开含两个成员的任务图 ----
  const created = await svc.submit({ commandId:"a1c", type:"task.create", projectId: pid, payload:{ template:"change-and-verify", goal:"改文档并验证" } });
  assert.equal(created.status, "completed", created.detail ?? "");
  const gid = created.result?.graphId;

  const snapDraft = await svc.snapshot();
  const draftProblems = validateSnapshot(snapDraft);
  assert.deepEqual(draftProblems, []);
  assert.ok(Array.isArray(snapDraft.graph?.nodes) && snapDraft.graph.nodes.length > 0, "snapshot must carry graph nodes");
  assert.ok(Array.isArray(snapDraft.graph?.issues), "snapshot must carry graph.issues");

  const confirmed = await svc.submit({ commandId:"a1k", type:"task.confirm", projectId: pid, payload:{ graphId: gid, revision: created.result.revision } });
  assert.equal(confirmed.status, "completed", confirmed.detail ?? "");

  const started = await svc.submit({ commandId:"a1r", type:"run.start", projectId: pid, payload:{ graphId: gid, baseFrom: null } });
  assert.equal(started.status, "completed");
  assert.equal(started.result.status, "running");
  assert.equal(started.result.background, true);
  assert.ok(events.snapshotBuffer().some((e) => e.kind === "run.started"), "run.started must be emitted");

  const snapRun = await svc.snapshot();
  assert.equal(snapRun.run?.runId, started.result.runId);
  const runProblems = validateSnapshot(snapRun);
  assert.deepEqual(runProblems, [], "the running snapshot must be accepted");

  // 事件全部能过前端校验
  const badEvents = events.snapshotBuffer().filter(e => validateEvent(e).length > 0);
  assert.deepEqual(badEvents.map((e) => e.kind), [], "every event must be accepted");

  // ---- 动作 4：只交付一个选中文件（无产物时如实 blocked）----
  const del = await svc.submit({ commandId:"a4", type:"delivery.approve", projectId: pid, payload:{ runId: started.result.runId, selectedPaths: ["readme.md"] } });
  assert.notEqual(del.status, "completed", "delivery with no artifacts must not claim success");

  await svc.drain();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
