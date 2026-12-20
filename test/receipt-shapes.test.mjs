/**
 * 回执形状与客户端读取的键必须一致。
 *
 * 回执的 `result` 是 `Record<string, unknown>`，契约不约束内容——于是后端
 * 换个形状、前端不知道，界面只会显示 `undefined` 而不报错。这一组测试把
 * 客户端实际读取的键钉住：后端改形状必须同时改这里，改的时候就会想到前端。
 *
 * 读取方：`src/cli/main.ts` 与 `src/frontend/cli-shell.ts`（前端边界内的
 * 文件，我不改；这份测试只记录它们读什么）。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { createService } from "../dist/backend/service.js";

const withProject = async (body) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-receipt-"));
  try {
    const root = path.join(dir, "proj");
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "readme.md"), "# demo\n", "utf8");
    const service = createService({ root, dataDir: path.join(dir, "data") });
    const projectId = (await service.snapshot()).projectId;
    await body({ service, projectId, root });
    service.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test("task_create_returns_the_task_object_the_wizard_reads", () =>
  // main.ts: `const task = result.task`；打印 graphId / revision / state。
  // T14 还读 `task.nodeCount`。
  withProject(async ({ service, projectId }) => {
    const receipt = await service.submit({
      commandId: "c_create",
      type: "task.create",
      projectId,
      payload: { template: "single-edit", goal: "改一处文档" },
    });
    assert.equal(receipt.status, "completed", receipt.detail ?? "");
    const task = receipt.result.task;
    assert.equal(typeof task, "object");
    for (const key of ["graphId", "revision", "state", "nodeCount"]) {
      assert.ok(key in task, `result.task.${key} is read by the client`);
    }
    assert.equal(typeof receipt.result.daemonCount, "number");
  }));

test("task_confirm_returns_the_plan_object_the_wizard_reads", () =>
  // main.ts: `emit({ ok: true, plan: result.plan, daemonCount: result.daemonCount })`
  withProject(async ({ service, projectId }) => {
    const created = await service.submit({
      commandId: "c_create",
      type: "task.create",
      projectId,
      payload: { template: "single-edit", goal: "改一处文档" },
    });
    const graphId = created.result.task.graphId;
    const confirmed = await service.submit({
      commandId: "c_confirm",
      type: "task.confirm",
      projectId,
      payload: { graphId, revision: created.result.task.revision },
    });
    assert.equal(confirmed.status, "completed", confirmed.detail ?? "");
    const plan = confirmed.result.plan;
    assert.equal(typeof plan, "object");
    for (const key of ["graphId", "revision", "hash"]) {
      assert.ok(key in plan, `result.plan.${key} is read by the client`);
    }
    assert.equal(typeof confirmed.result.daemonCount, "number");
  }));

test("agent_refresh_returns_the_agents_array_the_list_command_prints", () =>
  // main.ts: `result.agents` 逐项读 launchable / product / version / entry / reason
  withProject(async ({ service, projectId }) => {
    const receipt = await service.submit({
      commandId: "c_refresh",
      type: "agent.refresh",
      projectId,
      payload: {},
    });
    assert.equal(receipt.status, "completed", receipt.detail ?? "");
    assert.ok(Array.isArray(receipt.result.agents), "result.agents must be an array");
    assert.equal(typeof receipt.result.candidates, "number");
    // 即使一个都没找到，也必须是空数组而不是缺席——缺席会让界面显示成
    // "结果里没有这个字段"，而不是"没有候选"。
    assert.equal(receipt.result.agents.length, receipt.result.candidates);
  }));

test("preferences_import_returns_bindings_and_restored_the_client_reads", () =>
  // main.ts: `result.bindings`、`result.restored.discarded`、`result.applied`
  withProject(async ({ service, projectId, root }) => {
    const out = path.join(root, "..", "prefs.json");
    const exported = await service.submit({
      commandId: "c_export",
      type: "preferences.export",
      projectId,
      payload: { out },
    });
    assert.equal(exported.status, "completed", exported.detail ?? "");
    assert.equal(typeof exported.result.file, "string");

    const imported = await service.submit({
      commandId: "c_import",
      type: "preferences.import",
      projectId,
      payload: { file: exported.result.file },
    });
    assert.equal(imported.status, "completed", imported.detail ?? "");
    assert.ok(Array.isArray(imported.result.bindings), "result.bindings must be an array");
    assert.ok(Array.isArray(imported.result.applied), "result.applied must be an array");
    assert.ok(
      Array.isArray(imported.result.restored.discarded),
      "result.restored.discarded must be an array",
    );
  }));

test("run_start_returns_the_run_id_at_the_top_level_the_shell_reads", () =>
  // cli-shell.ts 的 `startedRunOf` 从**顶层**读 runId 与 status。
  withProject(async ({ service, projectId }) => {
    const created = await service.submit({
      commandId: "c_create",
      type: "task.create",
      projectId,
      payload: { template: "single-edit", goal: "改一处文档" },
    });
    const graphId = created.result.task.graphId;
    await service.submit({
      commandId: "c_confirm",
      type: "task.confirm",
      projectId,
      payload: { graphId, revision: created.result.task.revision },
    });
    const started = await service.submit({
      commandId: "c_run",
      type: "run.start",
      projectId,
      payload: { graphId, baseFrom: null },
    });
    assert.equal(started.status, "completed", started.detail ?? "");
    // 起始行的 runId 必须在顶层：嵌进 result.run 里就读不到。
    assert.equal(typeof started.result.runId, "string");
    assert.equal(started.result.status, "running");
    assert.equal(started.result.background, true);
  }));

test("project_configure_returns_member_lead_refs_and_remembered", async () => {
  // F1 读 result.member / result.lead（AgentRef）/ result.remembered。
  const dir = await mkdtemp(path.join(os.tmpdir(), "boss-receipt-config-"));
  const previousLocal = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = path.join(dir, "appdata");
  try {
    const root = path.join(dir, "proj");
    await mkdir(root, { recursive: true });
    const entry = path.join(dir, "opencode.exe");
    await writeFile(entry, "member binary", "utf8");
    const service = createService({
      root,
      dataDir: path.join(dir, "data"),
      discoverCandidates: async () => [
        {
          id: "cand_receipt_member",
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
      commandId: "c_configure",
      type: "project.configure",
      projectId,
      payload: { member: { candidateId: "cand_receipt_member", model: null } },
    });
    assert.equal(receipt.status, "completed", receipt.detail ?? "");
    const result = receipt.result;
    assert.equal(typeof result.projectId, "string");
    assert.equal(typeof result.root, "string");
    assert.equal(typeof result.remembered, "boolean");
    for (const key of ["agentId", "product", "version", "model", "executable", "argv"]) {
      assert.ok(key in result.member, `result.member.${key} is read by the client`);
    }
    assert.equal(result.lead, null);
    service.close();
  } finally {
    if (previousLocal === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previousLocal;
    await rm(dir, { recursive: true, force: true });
  }
});
