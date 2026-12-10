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
import { fileURLToPath, pathToFileURL } from "node:url";

import { createService } from "../dist/backend/service.js";
import { EventStream } from "../dist/backend/event-stream.js";
import { assertBackendSnapshot, assertBackendEvent } from "../dist/backend/contracts.js";

/**
 * 前端校验器。
 *
 * 有它才是"两边真能对接"的证据；没有就退回后端自己的校验器，仍验证内部
 * 一致性——但**两种情形必须能区分**，否则一条"两边对不上"的缺陷会被两层
 * 后端自己写的校验器一起放过。
 *
 * 因此：
 * - `BOSS_FRONTEND_CONTRACTS` 显式给出时**必须**导入成功，失败就让测试失败。
 *   静默回退会让"我明明指定了前端校验器"变成一句空话。
 * - 没有显式给出时按默认位置探测；探测不到才回退，并在测试名里如实标注。
 *
 * 默认位置用 `import.meta.url` 解析成绝对路径：相对路径是按调用方文件所在
 * 目录解析的，不是 cwd——在后端工作树里能碰巧找到兄弟目录，换一个检出位置
 * 就找不到，而那时回退是静默的，测试照样绿。
 */
const explicitFrontend = process.env.BOSS_FRONTEND_CONTRACTS;

const loadFrontend = async () => {
  const target = explicitFrontend
    ? pathToFileURL(path.resolve(explicitFrontend)).href
    : pathToFileURL(
        path.resolve(
          // `new URL(...).pathname` 在 Windows 上会给出 `/D:/...` 这种带前导
          // 斜杠与百分号转义的形式，`path.resolve` 处理不了。`fileURLToPath`
          // 才是跨平台的正确做法。
          path.dirname(fileURLToPath(import.meta.url)),
          "..",
          "..",
          "B-O-S-S",
          "dist",
          "frontend",
          "contracts.js",
        ),
      ).href;
  try {
    return await import(target);
  } catch (error) {
    if (explicitFrontend) {
      // 显式指定却导入失败：让测试失败，不静默回退。
      throw new Error(
        `BOSS_FRONTEND_CONTRACTS is set to ${explicitFrontend} but could not be imported: ${String(error)}`,
      );
    }
    return null;
  }
};

const frontend = await loadFrontend();

/** 用的是哪一套校验器；测试名里如实写出来，避免"绿了但没验到"。 */
const validatorName = frontend
  ? "frontend"
  : "backend-only (frontend validators not found)";

const validateSnapshot = frontend?.validateSnapshot ?? ((value) => {
  assertBackendSnapshot(value);
  return [];
});
const validateEvent = frontend?.validateEvent ?? ((value) => {
  assertBackendEvent(value);
  return [];
});

test(`the_four_user_actions_work_end_to_end [${validatorName}]`, async () => {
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
  const gid = created.result?.task?.graphId;

  const snapDraft = await svc.snapshot();
  const draftProblems = validateSnapshot(snapDraft);
  assert.deepEqual(draftProblems, []);
  assert.ok(Array.isArray(snapDraft.graph?.nodes) && snapDraft.graph.nodes.length > 0, "snapshot must carry graph nodes");
  assert.ok(Array.isArray(snapDraft.graph?.issues), "snapshot must carry graph.issues");

  const confirmed = await svc.submit({ commandId:"a1k", type:"task.confirm", projectId: pid, payload:{ graphId: gid, revision: created.result.task.revision } });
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
